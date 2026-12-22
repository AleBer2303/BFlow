/**
 * src/features/budget/store/slices/createBudgetSlice.ts
 *
 * Concepts, movements/entries, monthly closure and rollover slice.
 */

import {
  ensureStandardSavingsBuckets,
} from '../../../../data/repositories/budgetRepository';
import {
  addMonthsToMonthKey,
  applyEntryAccountLink,
  buildDebtPaymentsForInstallment,
  closeMonthAndRollover,
  deleteMovement,
  ensureMonthPlan,
  extractDayOfMonthFromIsoDate,
  getMonthNumberFromMonthKey,
  normalizeIsoDate,
  propagateConceptChangeToLaterMonths,
  registerMovement,
  toAppIsoDate,
  toAppMonthKey,
  toggleMovementStatus,
  toSlugId,
  withConceptAccountDefaults,
  withConceptDueDayDefault,
  withoutSkippedMonth,
  withSkippedMonth,
  type Concept,
  type DebtPayment,
  type MonthEntry,
} from '../../../../domain';
import { savePersistedSession } from '../../../../platform/auth/authAdapter';
import { clearPersistedAccount } from '../../../../platform/storage/accountCache';
import { executeOptimisticCloudWrite } from '../../../../platform/storage/offlineWriteQueue';
import {
  getBudgetRepository,
  applyConceptLinkageUpdates,
  getStoreInitialState,
  buildSampleWorkspaceState,
  isRealAuthUser,
  resolveDefaultInitialAuthUser,
  triggerWidgetSync,
  type BudgetSlice,
  type SliceCreator,
} from './sliceTypes';
import {
  hasLaterMonthsChanges,
  listOpenMonthKeys,
  persistLaterMonthsChange,
  type LaterMonthsChange,
} from './laterMonthsSync';

export const createBudgetSlice: SliceCreator<BudgetSlice> = (set, get) => {
  const initial = getStoreInitialState();
  return {
    concepts: initial.concepts,
    entries: initial.entries,
    closedSnapshots: initial.closedSnapshots,

  toggleEntryStatus: async (entryId, completedAtDateIso = toAppIsoDate()) => {
    const state = get();
    const target = state.entries.find((e) => e.id === entryId);
    if (!target) return;

    const previousEntries = state.entries;
    const previousDebtPayments = state.debtPayments;

    const nextEntries = toggleMovementStatus(state.entries, entryId, {
      completedAt: completedAtDateIso,
    });

    const updatedEntry = nextEntries.find((e) => e.id === entryId);
    const concept = state.concepts.find((c) => c.id === target.conceptId);

    let nextDebtPayments = state.debtPayments;
    if ((concept?.linkedDebtGroup || concept?.defaultTargetDebtId) && updatedEntry) {
      const monthDebts =
        state.debtsByMonth[updatedEntry.monthKey] ?? [];
      const cascadedPayments = buildDebtPaymentsForInstallment(
        updatedEntry,
        monthDebts,
        undefined,
        concept.defaultTargetDebtId
      );
      nextDebtPayments = [
        ...state.debtPayments.filter((dp) => dp.entryId !== updatedEntry.id),
        ...cascadedPayments,
      ];
    }

    set({
      entries: nextEntries,
      debtPayments: nextDebtPayments,
    });
    triggerWidgetSync(get());

    const authUser = state.authUser;
    if (updatedEntry && isRealAuthUser(authUser)) {
      await executeOptimisticCloudWrite({
        uid: authUser.uid,
        getCurrentUid: () => get().authUser?.uid,
        operation: {
          type: 'save_or_update_entry',
          payload: {
            entry: updatedEntry,
            concept,
            debtPayments: nextDebtPayments.filter((dp) => dp.entryId === entryId),
          },
        },
        performCloudWrite: async () => {
          const repo = getBudgetRepository();
          await repo.saveOrUpdateEntry(
            authUser.uid,
            updatedEntry,
            concept,
            nextDebtPayments.filter((dp) => dp.entryId === entryId)
          );
        },
        rollback: () => {
          set({
            entries: previousEntries,
            debtPayments: previousDebtPayments,
          });
        },
        friendlyErrorMessage: 'Error de sincronización. No se pudo guardar el cambio en la nube.',
        setStoreState: set,
        onWidgetSync: () => triggerWidgetSync(get()),
      });
    }
  },

  addOrCompleteMovement: async (input) => {
    const state = get();
    const previousConcepts = state.concepts;
    const previousEntries = state.entries;
    const previousDebtPayments = state.debtPayments;

    const monthDebts =
      state.debtsByMonth[input.monthKey] ?? [];
    let concept = state.concepts.find((c) => c.id === input.conceptId);
    let nextConcepts = state.concepts;

    // ADR 0045 §2.9: registering it again in a month deleted "Solo de <mes>" plans it there again.
    if (concept && !concept.allowMultiplePerMonth) {
      const unskipped = withoutSkippedMonth(concept, input.monthKey);
      if (unskipped !== concept) {
        concept = unskipped;
        nextConcepts = state.concepts.map((c) => (c.id === unskipped.id ? unskipped : c));
      }
    }

    if (
      concept &&
      (input.targetDebtId !== undefined || input.savingsBucketId !== undefined)
    ) {
      concept = applyConceptLinkageUpdates(concept, input.monthKey, monthDebts, {
        targetDebtId: input.targetDebtId,
        savingsBucketId: input.savingsBucketId,
      });
      nextConcepts = nextConcepts.map((c) => (c.id === concept!.id ? concept! : c));
    }

    const registeredEntries = registerMovement(state.entries, nextConcepts, input);
    const registeredEntry = registeredEntries.find(
      (e) =>
        e.monthKey === input.monthKey &&
        e.conceptId === input.conceptId &&
        (!state.entries.some((prev) => prev.id === e.id && prev.status === 'completed') ||
          !concept?.allowMultiplePerMonth)
    );
    // ADR 0034: the card or account the movement went through.
    const updatedEntry = registeredEntry
      ? applyEntryAccountLink(
          registeredEntry,
          { accountId: input.accountId, accountRole: input.accountRole },
          state.financialAccounts
        )
      : undefined;
    const registeredWithLink =
      updatedEntry && updatedEntry !== registeredEntry
        ? registeredEntries.map((e) => (e === registeredEntry ? updatedEntry : e))
        : registeredEntries;

    // ADR 0045 & ADR 0047: the card and timely payment day chosen now become the concept's
    // defaults and reach the pending movements the next open months already have.
    let laterChange: LaterMonthsChange | null = null;
    let nextEntries = registeredWithLink;
    const linkGiven = input.accountId !== undefined || input.accountRole !== undefined;
    const dueDateGiven = input.dueDate !== undefined;
    if (concept && updatedEntry && (linkGiven || dueDateGiven) && !concept.allowMultiplePerMonth) {
      const conceptBeforeDefaults = concept;
      let conceptWithDefaults = linkGiven
        ? withConceptAccountDefaults(concept, updatedEntry)
        : concept;
      if (dueDateGiven) {
        conceptWithDefaults = withConceptDueDayDefault(conceptWithDefaults, updatedEntry.dueDate);
      }
      const accountChanged =
        conceptWithDefaults.defaultAccountId !== conceptBeforeDefaults.defaultAccountId ||
        conceptWithDefaults.defaultAccountRole !== conceptBeforeDefaults.defaultAccountRole;
      const dueDayChanged =
        conceptWithDefaults.defaultDueDay !== conceptBeforeDefaults.defaultDueDay;
      if (accountChanged || dueDayChanged) {
        concept = conceptWithDefaults;
        nextConcepts = nextConcepts.map((c) =>
          c.id === conceptWithDefaults.id ? conceptWithDefaults : c
        );
        const propagated = propagateConceptChangeToLaterMonths({
          entries: registeredWithLink,
          concept: conceptWithDefaults,
          previousConcept: conceptBeforeDefaults,
          fromMonthKey: addMonthsToMonthKey(input.monthKey, 1),
          openMonthKeys: listOpenMonthKeys(state),
          changes: {
            ...(accountChanged
              ? {
                  accountLink: {
                    accountId: updatedEntry.accountId,
                    accountRole: updatedEntry.accountRole,
                  },
                }
              : {}),
            ...(dueDayChanged ? { dueDay: conceptWithDefaults.defaultDueDay ?? null } : {}),
          },
        });
        nextEntries = propagated.entries;
        laterChange = {
          concept: conceptWithDefaults,
          savedEntries: propagated.updatedEntries,
          removedEntries: propagated.removedEntries,
          removedPayments: [],
          previousEntries: state.entries,
        };
      }
    }

    let nextDebtPayments = state.debtPayments;
    if ((concept?.linkedDebtGroup || concept?.defaultTargetDebtId) && updatedEntry) {
      const cascadedPayments = buildDebtPaymentsForInstallment(
        updatedEntry,
        monthDebts,
        undefined,
        concept.defaultTargetDebtId
      );
      nextDebtPayments = [
        ...state.debtPayments.filter((dp) => dp.entryId !== updatedEntry.id),
        ...cascadedPayments,
      ];
    }

    set({
      concepts: nextConcepts,
      entries: nextEntries,
      debtPayments: nextDebtPayments,
    });
    triggerWidgetSync(get());

    const authUser = state.authUser;
    if (updatedEntry && isRealAuthUser(authUser)) {
      const entryPayments = nextDebtPayments.filter((dp) => dp.entryId === updatedEntry.id);
      const primary = await executeOptimisticCloudWrite({
        uid: authUser.uid,
        getCurrentUid: () => get().authUser?.uid,
        operation: {
          type: 'save_or_update_entry',
          payload: {
            entry: updatedEntry,
            concept,
            debtPayments: entryPayments,
          },
        },
        performCloudWrite: async () => {
          const repo = getBudgetRepository();
          await repo.saveOrUpdateEntry(
            authUser.uid,
            updatedEntry,
            concept,
            entryPayments
          );
        },
        rollback: () => {
          set({
            concepts: previousConcepts,
            entries: previousEntries,
            debtPayments: previousDebtPayments,
          });
        },
        friendlyErrorMessage: 'Error de conexión. No se pudo registrar el movimiento en la nube.',
        setStoreState: set,
        onWidgetSync: () => triggerWidgetSync(get()),
      });
      if (primary.status !== 'rejected' && laterChange && hasLaterMonthsChanges(laterChange)) {
        await persistLaterMonthsChange(set, get, laterChange);
      }
    }
  },

  createCustomConceptAndMovement: async (input) => {
    const state = get();
    const previousConcepts = state.concepts;
    const previousEntries = state.entries;
    const previousDebtPayments = state.debtPayments;

    const rawAmount = input.amount ?? input.amountCop ?? 0;
    const safeAmount = Math.max(0, Math.round(rawAmount));
    const trimmedName = input.name.trim();
    if (!trimmedName || safeAmount <= 0) return;

    const monthDebts =
      state.debtsByMonth[input.monthKey] ?? [];
    const slug = toSlugId(trimmedName);
    const customConceptId = `${input.type === 'income' ? 'inc' : 'exp'}_custom_${slug}_${Date.now().toString(36)}`;
    const baseConcept: Concept = {
      id: customConceptId,
      name: trimmedName,
      type: input.type,
      group: input.group,
      defaultAmount: safeAmount,
      recurrence:
        input.persistMonthly === false
          ? { kind: 'specific_months', months: [getMonthNumberFromMonthKey(input.monthKey)] }
          : { kind: 'monthly' },
      allowMultiplePerMonth: false,
      archived: false,
      order: state.concepts.length + 1,
    };

    const newConcept = applyConceptLinkageUpdates(
      baseConcept,
      input.monthKey,
      monthDebts,
      {
        targetDebtId: input.targetDebtId,
        savingsBucketId: input.savingsBucketId,
        persistMonthly: input.persistMonthly,
      }
    );

    // ADR 0047: new movements start pending unless a payment date (`completedAt`) is given
    // or `markCompleted: true` is passed explicitly.
    const dueDate = normalizeIsoDate(input.dueDate);
    const completedAt = normalizeIsoDate(input.completedAt);
    const isCompleted = completedAt !== undefined || input.markCompleted === true;
    const newEntry: MonthEntry = applyEntryAccountLink(
      {
        id: `${input.monthKey}_${customConceptId}`,
        monthKey: input.monthKey,
        conceptId: customConceptId,
        conceptName: trimmedName,
        type: input.type,
        group: input.group,
        plannedAmount: safeAmount,
        actualAmount: safeAmount,
        status: isCompleted ? 'completed' : 'pending',
        ...(dueDate ? { dueDate } : {}),
        ...(isCompleted ? { completedAt: completedAt ?? toAppIsoDate() } : {}),
        ...(input.note?.trim() ? { note: input.note.trim() } : {}),
      },
      { accountId: input.accountId, accountRole: input.accountRole },
      state.financialAccounts
    );

    // ADR 0045 & ADR 0047: the card and timely payment day of the first movement become the
    // concept's defaults, and recurring concepts get planned in later open months with them.
    const conceptToSave = withConceptDueDayDefault(
      withConceptAccountDefaults(newConcept, newEntry),
      dueDate
    );
    const laterPlannedEntries = listOpenMonthKeys(state)
      .filter((monthKey) => monthKey > input.monthKey)
      .flatMap((monthKey) => ensureMonthPlan(monthKey, [conceptToSave], []));

    let createdPayments: DebtPayment[] = [];
    let nextDebtPayments = state.debtPayments;
    if (newConcept.linkedDebtGroup || newConcept.defaultTargetDebtId) {
      createdPayments = buildDebtPaymentsForInstallment(
        newEntry,
        monthDebts,
        undefined,
        newConcept.defaultTargetDebtId
      );
      nextDebtPayments = [
        ...state.debtPayments.filter((dp) => dp.entryId !== newEntry.id),
        ...createdPayments,
      ];
    }

    set({
      concepts: [...state.concepts, conceptToSave],
      entries: [...state.entries, newEntry, ...laterPlannedEntries],
      debtPayments: nextDebtPayments,
    });
    triggerWidgetSync(get());

    const authUser = state.authUser;
    if (isRealAuthUser(authUser)) {
      const primary = await executeOptimisticCloudWrite({
        uid: authUser.uid,
        getCurrentUid: () => get().authUser?.uid,
        operation: {
          type: 'save_custom_concept_and_entry',
          payload: {
            concept: conceptToSave,
            entry: newEntry,
            createdPayments,
          },
        },
        performCloudWrite: async () => {
          const repo = getBudgetRepository();
          await repo.saveCustomConceptAndEntry(
            authUser.uid,
            conceptToSave,
            newEntry,
            createdPayments
          );
        },
        rollback: () => {
          set({
            concepts: previousConcepts,
            entries: previousEntries,
            debtPayments: previousDebtPayments,
          });
        },
        friendlyErrorMessage: 'No se pudo guardar el concepto personalizado en la nube.',
        setStoreState: set,
        onWidgetSync: () => triggerWidgetSync(get()),
      });
      if (primary.status !== 'rejected' && laterPlannedEntries.length > 0) {
        await persistLaterMonthsChange(set, get, {
          concept: conceptToSave,
          savedEntries: laterPlannedEntries,
          removedEntries: [],
          removedPayments: [],
          previousEntries: state.entries,
        });
      }
    }
  },

  updateConcept: async (conceptId, updates) => {
    const state = get();
    const previousConcepts = state.concepts;
    const previousEntries = state.entries;
    const previousDebtPayments = state.debtPayments;

    const target = state.concepts.find((c) => c.id === conceptId);
    if (!target) return;

    const monthDebts =
      state.debtsByMonth[state.activeMonthKey] ?? [];
    const baseUpdated: Concept = {
      ...target,
      ...(updates.name?.trim() ? { name: updates.name.trim() } : {}),
      ...(updates.defaultAmount !== undefined
        ? { defaultAmount: Math.max(0, Math.round(updates.defaultAmount)) }
        : {}),
      ...(updates.group ? { group: updates.group } : {}),
    };

    const updatedConcept = applyConceptLinkageUpdates(
      baseUpdated,
      state.activeMonthKey,
      monthDebts,
      {
        targetDebtId: updates.targetDebtId,
        savingsBucketId: updates.savingsBucketId,
        persistMonthly: updates.persistMonthly,
      }
    );

    const nextConcepts = state.concepts.map((c) => (c.id === conceptId ? updatedConcept : c));
    const nextEntries = state.entries.map((entry) => {
      if (entry.conceptId !== conceptId) return entry;
      return {
        ...entry,
        conceptName: updatedConcept.name,
        group: updatedConcept.group,
        ...(entry.status === 'pending' && updates.defaultAmount !== undefined
          ? {
              plannedAmount: updatedConcept.defaultAmount,
              actualAmount: updatedConcept.defaultAmount,
            }
          : {}),
      };
    });

    let nextDebtPayments = state.debtPayments;
    const activeEntry = nextEntries.find(
      (e) => e.conceptId === conceptId && e.monthKey === state.activeMonthKey
    );
    if (activeEntry && updates.targetDebtId !== undefined) {
      if (updatedConcept.linkedDebtGroup || updatedConcept.defaultTargetDebtId) {
        const cascaded = buildDebtPaymentsForInstallment(
          activeEntry,
          monthDebts,
          undefined,
          updatedConcept.defaultTargetDebtId
        );
        nextDebtPayments = [
          ...state.debtPayments.filter((dp) => dp.entryId !== activeEntry.id),
          ...cascaded,
        ];
      } else {
        nextDebtPayments = state.debtPayments.filter((dp) => dp.entryId !== activeEntry.id);
      }
    }

    set({
      concepts: nextConcepts,
      entries: nextEntries,
      debtPayments: nextDebtPayments,
    });
    triggerWidgetSync(get());

    const updateAuthUser = state.authUser;
    if (isRealAuthUser(updateAuthUser)) {
      await executeOptimisticCloudWrite({
        uid: updateAuthUser.uid,
        getCurrentUid: () => get().authUser?.uid,
        operation: activeEntry
          ? {
              type: 'save_or_update_entry',
              payload: {
                entry: activeEntry,
                concept: updatedConcept,
                debtPayments: nextDebtPayments.filter((dp) => dp.entryId === activeEntry.id),
              },
            }
          : { type: 'save_concept', payload: { concept: updatedConcept } },
        performCloudWrite: async () => {
          const repo = getBudgetRepository();
          if (activeEntry) {
            await repo.saveOrUpdateEntry(
              updateAuthUser.uid,
              activeEntry,
              updatedConcept,
              nextDebtPayments.filter((dp) => dp.entryId === activeEntry.id)
            );
          } else {
            await repo.saveConcept(updateAuthUser.uid, updatedConcept);
          }
        },
        rollback: () => {
          set({
            concepts: previousConcepts,
            entries: previousEntries,
            debtPayments: previousDebtPayments,
          });
        },
        friendlyErrorMessage: 'No se pudo actualizar el concepto en la nube.',
        setStoreState: set,
        onWidgetSync: () => triggerWidgetSync(get()),
      });
    }
  },

  deleteConcept: async (conceptId) => {
    const state = get();
    const previousConcepts = state.concepts;
    const previousEntries = state.entries;

    const nextConcepts = state.concepts.filter((c) => c.id !== conceptId);
    const nextEntries = state.entries.filter(
      (e) => !(e.conceptId === conceptId && e.status === 'pending')
    );

    set({
      concepts: nextConcepts,
      entries: nextEntries,
    });
    triggerWidgetSync(get());

    const deleteAuthUser = state.authUser;
    if (isRealAuthUser(deleteAuthUser)) {
      await executeOptimisticCloudWrite({
        uid: deleteAuthUser.uid,
        getCurrentUid: () => get().authUser?.uid,
        operation: {
          type: 'delete_concept',
          payload: { conceptId },
        },
        performCloudWrite: async () => {
          const repo = getBudgetRepository();
          await repo.deleteConcept(deleteAuthUser.uid, conceptId);
        },
        rollback: () => {
          set({
            concepts: previousConcepts,
            entries: previousEntries,
          });
        },
        friendlyErrorMessage: 'No se pudo eliminar el concepto en la nube.',
        setStoreState: set,
        onWidgetSync: () => triggerWidgetSync(get()),
      });
    }
  },

  editEntry: async (entryId, updates) => {
    const state = get();
    const previousEntries = state.entries;
    const previousConcepts = state.concepts;
    const previousDebtPayments = state.debtPayments;

    const target = state.entries.find((e) => e.id === entryId);
    if (!target) return;

    const safeActual = Math.max(0, Math.round(updates.actualAmount));
    const safePlanned =
      updates.plannedAmount !== undefined
        ? Math.max(0, Math.round(updates.plannedAmount))
        : safeActual;
    const nextName = updates.conceptName.trim() || target.conceptName;
    const trimmedNote = updates.note?.trim();

    const editedEntry: MonthEntry = {
      ...target,
      conceptName: nextName,
      actualAmount: safeActual,
      plannedAmount: safePlanned,
      ...(trimmedNote ? { note: trimmedNote } : {}),
    };
    if (!trimmedNote && 'note' in editedEntry) {
      delete (editedEntry as { note?: string }).note;
    }
    if (updates.dueDate !== undefined) {
      const normalizedDueDate = normalizeIsoDate(updates.dueDate);
      if (normalizedDueDate) {
        editedEntry.dueDate = normalizedDueDate;
      } else {
        delete (editedEntry as { dueDate?: string }).dueDate;
      }
    }
    if (updates.completedAt !== undefined) {
      const normalizedCompletedAt = normalizeIsoDate(updates.completedAt);
      if (normalizedCompletedAt) {
        editedEntry.status = 'completed';
        editedEntry.completedAt = normalizedCompletedAt;
      } else {
        editedEntry.status = 'pending';
        delete (editedEntry as { completedAt?: string }).completedAt;
      }
    }
    const updatedEntry = applyEntryAccountLink(
      editedEntry,
      { accountId: updates.accountId, accountRole: updates.accountRole },
      state.financialAccounts
    );

    const monthDebts =
      state.debtsByMonth[updatedEntry.monthKey] ?? [];
    const existingConcept = state.concepts.find((c) => c.id === target.conceptId);
    const linkedConcept = existingConcept
      ? applyConceptLinkageUpdates(
          {
            ...existingConcept,
            name: nextName,
            defaultAmount: safePlanned,
          },
          updatedEntry.monthKey,
          monthDebts,
          {
            targetDebtId: updates.targetDebtId,
            savingsBucketId: updates.savingsBucketId,
            persistMonthly: updates.persistMonthly,
          }
        )
      : undefined;

    // ADR 0045 & ADR 0047: the card and timely payment day of the edited movement become defaults.
    const linkGiven = updates.accountId !== undefined || updates.accountRole !== undefined;
    const dueDateGiven = updates.dueDate !== undefined;
    let updatedConcept =
      linkedConcept && linkGiven
        ? withConceptAccountDefaults(linkedConcept, updatedEntry)
        : linkedConcept;
    if (updatedConcept && dueDateGiven) {
      updatedConcept = withConceptDueDayDefault(updatedConcept, updatedEntry.dueDate);
    }

    const entriesWithEdit = state.entries.map((e) => (e.id === entryId ? updatedEntry : e));
    const nextConcepts = state.concepts.map((c) =>
      c.id === target.conceptId && updatedConcept ? updatedConcept : c
    );

    // ADR 0045 & ADR 0047: what changed reaches the pending movements of the next open months; a
    // month where the concept stops ("Mantener cada mes" off) loses its pending movement.
    let laterChange: LaterMonthsChange | null = null;
    let nextEntries = entriesWithEdit;
    if (existingConcept && updatedConcept && !existingConcept.allowMultiplePerMonth) {
      const shownAmount = target.actualAmount > 0 ? target.actualAmount : target.plannedAmount;
      const accountLinkChanged =
        updatedEntry.accountId !== target.accountId ||
        updatedEntry.accountRole !== target.accountRole;
      const previousDueDay =
        extractDayOfMonthFromIsoDate(target.dueDate) ?? existingConcept.defaultDueDay;
      const nextDueDay = extractDayOfMonthFromIsoDate(updatedEntry.dueDate);
      const dueDayChanged = dueDateGiven && nextDueDay !== previousDueDay;
      const propagated = propagateConceptChangeToLaterMonths({
        entries: entriesWithEdit,
        concept: updatedConcept,
        previousConcept: existingConcept,
        fromMonthKey: addMonthsToMonthKey(target.monthKey, 1),
        openMonthKeys: listOpenMonthKeys(state),
        changes: {
          ...(nextName !== target.conceptName ? { conceptName: nextName } : {}),
          ...(safeActual !== shownAmount ? { amount: safePlanned } : {}),
          ...(accountLinkChanged
            ? {
                accountLink: {
                  accountId: updatedEntry.accountId,
                  accountRole: updatedEntry.accountRole,
                },
              }
            : {}),
          ...(dueDayChanged ? { dueDay: nextDueDay ?? null } : {}),
        },
      });
      nextEntries = propagated.entries;
      const removedIds = new Set(propagated.removedEntries.map((e) => e.id));
      laterChange = {
        concept: updatedConcept,
        savedEntries: propagated.updatedEntries,
        removedEntries: propagated.removedEntries,
        removedPayments: state.debtPayments.filter((dp) => removedIds.has(dp.entryId)),
        previousEntries: state.entries,
      };
    }

    let nextDebtPayments = state.debtPayments;
    let entryPaymentsForCloud: DebtPayment[] | undefined;

    if (updatedConcept?.linkedDebtGroup || updatedConcept?.defaultTargetDebtId) {
      const cascadedPayments = buildDebtPaymentsForInstallment(
        updatedEntry,
        monthDebts,
        undefined,
        updatedConcept.defaultTargetDebtId
      );
      nextDebtPayments = [
        ...state.debtPayments.filter((dp) => dp.entryId !== updatedEntry.id),
        ...cascadedPayments,
      ];
      entryPaymentsForCloud = cascadedPayments;
    } else if (updates.targetDebtId === null || updates.targetDebtId === '') {
      nextDebtPayments = state.debtPayments.filter((dp) => dp.entryId !== updatedEntry.id);
      entryPaymentsForCloud = [];
    }
    if (laterChange && laterChange.removedPayments.length > 0) {
      const removedPaymentIds = new Set(laterChange.removedPayments.map((dp) => dp.id));
      nextDebtPayments = nextDebtPayments.filter((dp) => !removedPaymentIds.has(dp.id));
    }

    set({
      entries: nextEntries,
      concepts: nextConcepts,
      debtPayments: nextDebtPayments,
    });
    triggerWidgetSync(get());

    const authUser = state.authUser;
    if (isRealAuthUser(authUser)) {
      const uid = authUser.uid;
      const paymentsForSync =
        entryPaymentsForCloud ?? nextDebtPayments.filter((dp) => dp.entryId === entryId);
      const primary = await executeOptimisticCloudWrite({
        uid,
        getCurrentUid: () => get().authUser?.uid,
        operation: {
          type: 'save_or_update_entry',
          payload: {
            entry: updatedEntry,
            concept: updatedConcept,
            debtPayments: paymentsForSync,
          },
        },
        performCloudWrite: async () => {
          const repo = getBudgetRepository();
          await repo.saveOrUpdateEntry(
            uid,
            updatedEntry,
            updatedConcept,
            paymentsForSync
          );
        },
        rollback: () => {
          set({
            entries: previousEntries,
            concepts: previousConcepts,
            debtPayments: previousDebtPayments,
          });
        },
        friendlyErrorMessage: 'Error de sincronización. No se pudo editar el movimiento en la nube.',
        setStoreState: set,
        onWidgetSync: () => triggerWidgetSync(get()),
      });
      if (primary.status !== 'rejected' && laterChange && hasLaterMonthsChanges(laterChange)) {
        await persistLaterMonthsChange(set, get, laterChange);
      }
    }
  },

  deleteEntryById: async (entryId, options) => {
    const state = get();
    const target = state.entries.find((e) => e.id === entryId);
    if (!target) return;

    const previousEntries = state.entries;
    const previousDebtPayments = state.debtPayments;
    const previousConcepts = state.concepts;

    const entriesWithoutTarget = state.entries.filter((e) => e.id !== entryId);
    let nextEntries = entriesWithoutTarget;
    let nextConcepts = state.concepts;
    let laterChange: LaterMonthsChange | null = null;

    // ADR 0045, "Este y los siguientes": the concept stops in this month, and the next open
    // months lose its pending movement (paid ones are history and stay).
    const concept = state.concepts.find((c) => c.id === target.conceptId);
    if (options?.scope === 'following' && concept && !concept.allowMultiplePerMonth) {
      const inactiveFromMonthKey =
        concept.inactiveFromMonthKey !== undefined && concept.inactiveFromMonthKey < target.monthKey
          ? concept.inactiveFromMonthKey
          : target.monthKey;
      const stoppedConcept: Concept = { ...concept, inactiveFromMonthKey };
      nextConcepts = state.concepts.map((c) => (c.id === concept.id ? stoppedConcept : c));
      const propagated = propagateConceptChangeToLaterMonths({
        entries: entriesWithoutTarget,
        concept: stoppedConcept,
        previousConcept: concept,
        fromMonthKey: target.monthKey,
        openMonthKeys: listOpenMonthKeys(state),
        changes: {},
      });
      nextEntries = propagated.entries;
      const removedIds = new Set(propagated.removedEntries.map((e) => e.id));
      laterChange = {
        concept: stoppedConcept,
        previousConcept: concept,
        savedEntries: [],
        removedEntries: propagated.removedEntries,
        removedPayments: state.debtPayments.filter((dp) => removedIds.has(dp.entryId)),
        previousEntries: state.entries,
      };
    } else if (concept) {
      // ADR 0045 §2.9, "Solo de <mes>" (and a movement that does not repeat): the concept
      // remembers the month, so planning it again (deleting the month and closing the one before)
      // does not bring the movement back.
      const skippingConcept = withSkippedMonth(concept, target.monthKey);
      if (skippingConcept !== concept) {
        nextConcepts = state.concepts.map((c) => (c.id === concept.id ? skippingConcept : c));
        laterChange = {
          concept: skippingConcept,
          previousConcept: concept,
          savedEntries: [],
          removedEntries: [],
          removedPayments: [],
          previousEntries: state.entries,
        };
      }
    }

    const removedPaymentIds = new Set(laterChange?.removedPayments.map((dp) => dp.id) ?? []);
    const nextDebtPayments = state.debtPayments.filter(
      (dp) => dp.entryId !== entryId && !removedPaymentIds.has(dp.id)
    );

    set({
      entries: nextEntries,
      concepts: nextConcepts,
      debtPayments: nextDebtPayments,
    });
    triggerWidgetSync(get());

    const authUser = state.authUser;
    if (isRealAuthUser(authUser)) {
      const uid = authUser.uid;
      const primary = await executeOptimisticCloudWrite({
        uid,
        getCurrentUid: () => get().authUser?.uid,
        operation: {
          type: 'delete_entry_completely',
          payload: {
            entryId,
            conceptId: target.conceptId,
            monthKey: target.monthKey,
          },
        },
        performCloudWrite: async () => {
          const repo = getBudgetRepository();
          await repo.deleteEntryCompletely(uid, entryId);
        },
        rollback: () => {
          set({
            entries: previousEntries,
            concepts: previousConcepts,
            debtPayments: previousDebtPayments,
          });
        },
        friendlyErrorMessage: 'Error de conexión. No se pudo eliminar la entrada en la nube.',
        setStoreState: set,
        onWidgetSync: () => triggerWidgetSync(get()),
      });
      if (primary.status !== 'rejected' && laterChange) {
        await persistLaterMonthsChange(set, get, laterChange);
      }
    }
  },

  removeOrResetEntry: async (entryId) => {
    const state = get();
    const target = state.entries.find((e) => e.id === entryId);
    if (!target) return;
    const previousEntries = state.entries;
    const previousDebtPayments = state.debtPayments;

    const nextEntries = deleteMovement(state.entries, state.concepts, entryId);
    const concept = state.concepts.find((c) => c.id === target.conceptId);

    let nextDebtPayments = state.debtPayments;
    if (concept?.linkedDebtGroup || concept?.defaultTargetDebtId) {
      nextDebtPayments = state.debtPayments.map((dp) => {
        if (dp.entryId !== entryId) return dp;
        const { completedAt: _removed, ...restPayment } = dp;
        return {
          ...restPayment,
          principalAmount: target.plannedAmount,
          totalApplied: target.plannedAmount + dp.interestAmount,
          active: false,
        };
      });
    }

    set({
      entries: nextEntries,
      debtPayments: nextDebtPayments,
    });
    triggerWidgetSync(get());

    const authUser = state.authUser;
    if (isRealAuthUser(authUser)) {
      const uid = authUser.uid;
      await executeOptimisticCloudWrite({
        uid,
        getCurrentUid: () => get().authUser?.uid,
        operation: {
          type: 'delete_or_reset_entry',
          payload: {
            entryId,
            conceptId: target.conceptId,
            monthKey: target.monthKey,
            entry: target,
            ...(concept ? { concept } : {}),
          },
        },
        performCloudWrite: async () => {
          const repo = getBudgetRepository();
          await repo.deleteOrResetEntry(uid, entryId, {
            entry: target,
            concept,
          });
        },
        rollback: () => {
          set({
            entries: previousEntries,
            debtPayments: previousDebtPayments,
          });
        },
        friendlyErrorMessage: 'Error de conexión. No se pudo restablecer la entrada en la nube.',
        setStoreState: set,
        onWidgetSync: () => triggerWidgetSync(get()),
      });
    }
  },

  closeCurrentMonth: async (closedAtIso = new Date().toISOString()) => {
    const state = get();
    const currentMonthKey = state.activeMonthKey;
    const currentDebts = state.debtsByMonth[currentMonthKey] ?? [];
    const currentBuckets = ensureStandardSavingsBuckets(
      state.savingsBucketsByMonth[currentMonthKey] ?? []
    );
    const currentDebtPayments = state.debtPayments.filter(
      (dp) => dp.monthKey === currentMonthKey
    );

    const previousClosedSnapshots = state.closedSnapshots;
    const previousMonthKey = state.activeMonthKey;
    const previousAvailableMonths = state.availableMonths;
    const previousEntries = state.entries;
    const previousDebtsByMonth = state.debtsByMonth;
    const previousSavingsBucketsByMonth = state.savingsBucketsByMonth;

    // ADR 0045: closing again a reopened month keeps the next month as it is (its deleted and
    // edited movements, its own debts and buckets); only its opening balances are rolled again.
    const nextMonthKey = addMonthsToMonthKey(currentMonthKey, 1);
    const nextMonthExists =
      state.availableMonths.includes(nextMonthKey) &&
      state.entries.some((e) => e.monthKey === nextMonthKey);

    const result = closeMonthAndRollover({
      closingMonthKey: currentMonthKey,
      closedAtIso,
      concepts: state.concepts,
      entries: state.entries,
      debts: currentDebts,
      debtPayments: currentDebtPayments,
      savingsBuckets: currentBuckets,
      financialAccounts: state.financialAccounts,
      ...(nextMonthExists
        ? {
            existingNextMonth: {
              debts: state.debtsByMonth[nextMonthKey] ?? [],
              savingsBuckets: state.savingsBucketsByMonth[nextMonthKey] ?? [],
            },
          }
        : {}),
    });

    const otherMonthsEntries = state.entries.filter((e) => e.monthKey !== result.nextMonthKey);
    const updatedUser = state.authUser
      ? { ...state.authUser, activeMonthKey: result.nextMonthKey }
      : null;

    set({
      activeMonthKey: result.nextMonthKey,
      availableMonths: state.availableMonths.includes(result.nextMonthKey)
        ? state.availableMonths
        : [...state.availableMonths, result.nextMonthKey],
      entries: [...otherMonthsEntries, ...result.nextMonthEntries],
      debtsByMonth: {
        ...state.debtsByMonth,
        [result.nextMonthKey]: result.nextMonthDebts,
      },
      savingsBucketsByMonth: {
        ...state.savingsBucketsByMonth,
        [result.nextMonthKey]: result.nextMonthSavingsBuckets,
      },
      closedSnapshots: {
        ...state.closedSnapshots,
        [currentMonthKey]: result.snapshot,
      },
      ...(updatedUser ? { authUser: updatedUser } : {}),
    });
    if (updatedUser && process.env.NODE_ENV !== 'test') {
      savePersistedSession(updatedUser);
    }
    triggerWidgetSync(get());

    const authUser = state.authUser;
    if (isRealAuthUser(authUser)) {
      const uid = authUser.uid;
      await executeOptimisticCloudWrite({
        uid,
        getCurrentUid: () => get().authUser?.uid,
        operation: {
          type: 'persist_month_close',
          payload: { monthKey: currentMonthKey, result },
        },
        performCloudWrite: async () => {
          const repo = getBudgetRepository();
          await repo.persistMonthCloseResult(uid, currentMonthKey, result);
        },
        rollback: () => {
          const latestUser = get().authUser;
          if (!latestUser || latestUser.uid !== uid) {
            return;
          }
          set({
            activeMonthKey: previousMonthKey,
            availableMonths: previousAvailableMonths,
            entries: previousEntries,
            debtsByMonth: previousDebtsByMonth,
            savingsBucketsByMonth: previousSavingsBucketsByMonth,
            closedSnapshots: previousClosedSnapshots,
            authUser: { ...latestUser, activeMonthKey: previousMonthKey },
          });
        },
        friendlyErrorMessage: 'No se pudo registrar el cierre del mes en la nube.',
        setStoreState: set,
        onWidgetSync: () => triggerWidgetSync(get()),
      });
    }

    return result;
  },

  reopenClosedMonth: async (monthKey) => {
    const state = get();
    const previousClosedSnapshots = state.closedSnapshots;
    const previousActiveMonth = state.activeMonthKey;

    const nextClosedSnapshots = { ...state.closedSnapshots };
    delete nextClosedSnapshots[monthKey];

    set({
      activeMonthKey: monthKey,
      closedSnapshots: nextClosedSnapshots,
    });
    triggerWidgetSync(get());

    const authUser = state.authUser;
    if (isRealAuthUser(authUser)) {
      const uid = authUser.uid;
      await executeOptimisticCloudWrite({
        uid,
        getCurrentUid: () => get().authUser?.uid,
        operation: {
          type: 'reopen_month',
          payload: { monthKey },
        },
        performCloudWrite: async () => {
          const repo = getBudgetRepository();
          await repo.reopenMonthInCloud(uid, monthKey);
        },
        rollback: () => {
          set({
            activeMonthKey: previousActiveMonth,
            closedSnapshots: previousClosedSnapshots,
          });
        },
        friendlyErrorMessage: 'No se pudo reabrir el mes en la nube.',
        setStoreState: set,
        onWidgetSync: () => triggerWidgetSync(get()),
      });
    }
  },

  deleteOrRevertMonth: async (monthKey) => {
    const state = get();
    const previousState = {
      activeMonthKey: state.activeMonthKey,
      availableMonths: state.availableMonths,
      entries: state.entries,
      debtsByMonth: state.debtsByMonth,
      savingsBucketsByMonth: state.savingsBucketsByMonth,
      debtPayments: state.debtPayments,
      closedSnapshots: state.closedSnapshots,
    };

    const sortedMonths = [...state.availableMonths].sort();

    if (sortedMonths.length <= 1) {
      const nextSnapshots = { ...state.closedSnapshots };
      delete nextSnapshots[monthKey];
      set({
        activeMonthKey: monthKey,
        closedSnapshots: nextSnapshots,
      });
      triggerWidgetSync(get());
      const authUser = state.authUser;
      if (isRealAuthUser(authUser)) {
        const uid = authUser.uid;
        await executeOptimisticCloudWrite({
          uid,
          getCurrentUid: () => get().authUser?.uid,
          operation: {
            type: 'reopen_month',
            payload: { monthKey },
          },
          performCloudWrite: async () => {
            const repo = getBudgetRepository();
            await repo.reopenMonthInCloud(uid, monthKey);
          },
          rollback: () => {
            set(previousState);
          },
          friendlyErrorMessage: 'No se pudo restablecer el mes en la nube.',
          setStoreState: set,
          onWidgetSync: () => triggerWidgetSync(get()),
        });
      }
      return;
    }

    const remainingMonths = sortedMonths.filter((m) => m !== monthKey);
    const targetIndex = sortedMonths.indexOf(monthKey);
    const fallbackMonth =
      remainingMonths[Math.max(0, targetIndex - 1)] ?? remainingMonths[0] ?? toAppMonthKey();

    const nextDebtsByMonth = { ...state.debtsByMonth };
    delete nextDebtsByMonth[monthKey];

    const nextSavingsByMonth = { ...state.savingsBucketsByMonth };
    delete nextSavingsByMonth[monthKey];

    const nextSnapshots = { ...state.closedSnapshots };
    delete nextSnapshots[monthKey];
    delete nextSnapshots[fallbackMonth];

    set({
      activeMonthKey: fallbackMonth,
      availableMonths: remainingMonths,
      entries: state.entries.filter((e) => e.monthKey !== monthKey),
      debtsByMonth: nextDebtsByMonth,
      savingsBucketsByMonth: nextSavingsByMonth,
      debtPayments: state.debtPayments.filter((dp) => dp.monthKey !== monthKey),
      closedSnapshots: nextSnapshots,
    });
    triggerWidgetSync(get());

    const authUser = state.authUser;
    if (isRealAuthUser(authUser)) {
      const uid = authUser.uid;
      await executeOptimisticCloudWrite({
        uid,
        getCurrentUid: () => get().authUser?.uid,
        operation: {
          type: 'delete_month',
          payload: { monthKey, fallbackMonth },
        },
        performCloudWrite: async () => {
          const repo = getBudgetRepository();
          await repo.deleteMonthInCloud(uid, monthKey, fallbackMonth);
        },
        rollback: () => {
          set(previousState);
        },
        friendlyErrorMessage: 'No se pudo revertir el mes en la nube.',
        setStoreState: set,
        onWidgetSync: () => triggerWidgetSync(get()),
      });
    }
  },

  resetToSampleWorkspace: () => {
    const currentUser = get().authUser;
    if (currentUser?.uid) {
      clearPersistedAccount(currentUser.uid);
    }
    set(buildSampleWorkspaceState(currentUser ?? resolveDefaultInitialAuthUser()));
    triggerWidgetSync(get());
  },
};
};

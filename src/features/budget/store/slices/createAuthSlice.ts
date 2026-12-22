/**
 * src/features/budget/store/slices/createAuthSlice.ts
 *
 * Authentication, profile management and initial onboarding slice.
 */

import {
  EMPTY_PROVISION_PLAN,
  ensureStandardSavingsBuckets,
  type InitialAccountSetupPayload,
} from '../../../../data/repositories/budgetRepository';
import {
  addMonthsToMonthKey,
  annualToMonthlyRate,
  applyEntryAccountLink,
  buildDebtPaymentsForInstallment,
  extractDayOfMonthFromIsoDate,
  getMonthNumberFromMonthKey,
  monthlyToAnnualRate,
  normalizeIsoDate,
  toAppIsoDate,
  toAppMonthKey,
  toSlugId,
  type Concept,
  type Debt,
  type DebtInterestRateType,
  type DebtPayment,
  type FinancialAccount,
  type MonthEntry,
  type ProvisionItemSpec,
  type SavingsBucket,
} from '../../../../domain';
import { cancelCloudWidgetSnapshotWrite } from '../../../../data/repositories/widgetSnapshotRepository';
import {
  PROFILE_DISPLAY_NAME_MAX_LENGTH,
  PROFILE_FINANCIAL_GOAL_MAX_LENGTH,
  reauthenticateAndDeleteCurrentUser,
  savePersistedSession,
  syncAuthDisplayName,
  type BFlowAuthUser,
} from '../../../../platform/auth/authAdapter';
import { sanitizeProfilePhotoUrl } from '../../../../platform/media/profilePhotoValidation';
import { isDemoModeEnabled } from '../../../../platform/mode/demoMode';
import {
  cancelPendingPersistedAccountSave,
  clearPersistedAccount,
  loadPersistedAccount,
} from '../../../../platform/storage/accountCache';
import {
  clearOfflineWriteQueue,
  executeOptimisticCloudWrite,
} from '../../../../platform/storage/offlineWriteQueue';
import { rotateDeviceSecretToken } from '../../../../platform/storage/persistentStorageAdapter';
import { clearWidgetData } from '../../../../platform/widgets';
import {
  cancelPendingWidgetSync,
  getBudgetRepository,
  buildCleanEmptyWorkspaceState,
  buildHydratedWorkspaceState,
  buildInitialState,
  getStoreInitialState,
  isRealAuthUser,
  isSampleWorkspaceUser,
  recalculateProvisionPlan,
  triggerWidgetSync,
  type AuthSlice,
  type SliceCreator,
} from './sliceTypes';
import { buildFinancialAccount } from './createAccountsSlice';

export const createAuthSlice: SliceCreator<AuthSlice> = (set, get) => {
  const initial = getStoreInitialState();
  return {
    authUser: initial.authUser,
    needsOnboarding: initial.needsOnboarding,

  setAuthUser: (user) => {
    const prevUser = get().authUser;
    if (!user) {
      set(buildCleanEmptyWorkspaceState(null));
      return;
    }
    const isSwitchingAccount =
      !prevUser ||
      prevUser.uid !== user.uid ||
      (prevUser.email ?? '').trim().toLowerCase() !== (user.email ?? '').trim().toLowerCase();

    const cachedAccount =
      user.uid && user.uid !== 'local-demo'
        ? loadPersistedAccount(user.uid)
        : null;

    if (isSwitchingAccount) {
      if (cachedAccount) {
        set(buildHydratedWorkspaceState(user, cachedAccount));
      } else if (
        (process.env.NODE_ENV === 'test' || isDemoModeEnabled()) &&
        isSampleWorkspaceUser(user)
      ) {
        set(buildInitialState(user));
      } else {
        const isLiveRuntime = process.env.NODE_ENV !== 'test' && !isDemoModeEnabled();
        set({
          ...buildCleanEmptyWorkspaceState(user),
          isAccountHydrated: !isLiveRuntime,
          isSyncing: isLiveRuntime,
        });
      }
      return;
    }

    if (!get().isAccountHydrated && cachedAccount) {
      set(buildHydratedWorkspaceState(user, cachedAccount));
      return;
    }

    set({ authUser: user });
  },

  updateAuthUserProfile: async (updates) => {
    const current = get().authUser;
    if (!current) return 'local';

    const displayName =
      updates.displayName?.trim().slice(0, PROFILE_DISPLAY_NAME_MAX_LENGTH) ||
      current.displayName ||
      '';
    const financialGoal =
      updates.financialGoal !== undefined
        ? updates.financialGoal.trim().slice(0, PROFILE_FINANCIAL_GOAL_MAX_LENGTH)
        : current.financialGoal ?? '';

    const hasPhotoUpdate = updates.photoUrl !== undefined;
    let nextPhotoUrl: string | undefined = current.photoUrl;
    if (hasPhotoUpdate) {
      const sanitized = sanitizeProfilePhotoUrl(updates.photoUrl);
      if (sanitized === undefined) {
        return 'rejected';
      }
      nextPhotoUrl = sanitized === '' ? undefined : sanitized;
    }

    const applyProfile = (profile: {
      displayName: string | null;
      financialGoal?: string;
      photoUrl?: string;
    }) => {
      // Se aplica sobre la sesión vigente: el correo o su verificación pudieron cambiar.
      const latest = get().authUser;
      if (!latest || latest.uid !== current.uid) return;
      const nextUser: BFlowAuthUser = {
        ...latest,
        displayName: profile.displayName,
        financialGoal: profile.financialGoal,
        photoUrl: profile.photoUrl,
      };
      if (!nextUser.photoUrl) {
        delete nextUser.photoUrl;
      }
      savePersistedSession(nextUser);
      set({ authUser: nextUser });
    };

    applyProfile({ displayName, financialGoal, photoUrl: nextPhotoUrl });

    if (!isRealAuthUser(current)) {
      return 'local';
    }

    const uid = current.uid;
    const profile = {
      displayName,
      financialGoal,
      ...(hasPhotoUpdate ? { photoUrl: nextPhotoUrl ?? '' } : {}),
    };
    const { status } = await executeOptimisticCloudWrite({
      uid,
      getCurrentUid: () => get().authUser?.uid,
      operation: { type: 'save_user_profile', payload: profile },
      performCloudWrite: async () => {
        await getBudgetRepository().saveUserProfile(uid, profile);
      },
      rollback: () => {
        applyProfile({
          displayName: current.displayName,
          financialGoal: current.financialGoal,
          photoUrl: current.photoUrl,
        });
      },
      friendlyErrorMessage: 'No se pudo guardar tu perfil en la nube.',
      setStoreState: set,
    });

    if (status === 'synced' && displayName !== current.displayName && get().authUser?.uid === uid) {
      void syncAuthDisplayName(displayName);
    }
    return status;
  },

  clearWorkspaceSession: () => {
    const prevUid = get().authUser?.uid;
    if (prevUid) {
      clearPersistedAccount(prevUid);
      clearOfflineWriteQueue(prevUid);
    }
    set(buildCleanEmptyWorkspaceState(null));
  },

  requireAuthenticationGate: () => set(buildCleanEmptyWorkspaceState(null)),

  setNeedsOnboarding: (needsOnboarding) => set({ needsOnboarding }),

  completeInitialAccountSetup: async (input) => {
    const state = get();
    const monthKey = /^\d{4}-(0[1-9]|1[0-2])$/.test(input.monthKey)
      ? input.monthKey
      : `${toAppMonthKey().slice(0, 4)}-01`;

    // 1. Build savings buckets (always ensuring standard buckets)
    const rawBuckets: SavingsBucket[] = input.savingsBuckets
      .filter((b) => b.name.trim().length > 0)
      .map((b, idx) => {
        const slug = toSlugId(b.name);
        return {
          id: b.id ?? `bucket_${slug || idx}_${idx + 1}`,
          name: b.name.trim(),
          openingBalance: Math.max(0, Math.round(b.openingBalanceCop)),
          monthKey,
        };
      });
    const savingsBuckets = ensureStandardSavingsBuckets(rawBuckets);

    // 2. Build debts
    const debtIdByKey = new Map<string, Debt>();
    const debts: Debt[] = input.debts
      .filter((d) => d.name.trim().length > 0 && d.openingBalanceCop > 0)
      .map((d, idx) => {
        const slug = toSlugId(d.name);
        const id = d.key || `debt_${slug || 'personal'}_${idx + 1}`;
        const rateType: DebtInterestRateType = d.interestRateType ?? 'monthly';
        const rawRate = d.interestRate ?? 0;
        const monthlyInterestRate =
          rateType === 'annual' ? annualToMonthlyRate(rawRate) : rawRate;
        const annualInterestRate =
          rateType === 'annual' ? rawRate : monthlyToAnnualRate(rawRate);
        const monthlyInstallment = Math.max(0, Math.round(d.monthlyInstallmentCop ?? 0));

        const built: Debt = {
          id,
          groupKey: 'PERSONAL',
          name: d.name.trim(),
          lender: d.lender.trim() || 'Entidad',
          openingBalance: Math.max(0, Math.round(d.openingBalanceCop)),
          monthKey,
          interestRateType: rateType,
          monthlyInterestRate,
          annualInterestRate,
          ...(monthlyInstallment > 0 ? { monthlyInstallment } : {}),
        };
        if (d.key) {
          debtIdByKey.set(d.key, built);
        }
        debtIdByKey.set(id, built);
        return built;
      });

    // 2b. Build credit cards and debit accounts (ADR 0034): the balance given is the one at
    // the start of the setup month. Same rules as createFinancialAccount: name and entity.
    const financialAccounts: FinancialAccount[] = [];
    const accountIdByKey = new Map<string, string>();
    (input.financialAccounts ?? []).forEach((a, idx) => {
      if (!a.name.trim() || !a.institution.trim()) return;
      const fallbackId = `acc_${toSlugId(a.name) || a.type}_${idx + 1}`;
      const id =
        a.key && !financialAccounts.some((acc) => acc.id === a.key) ? a.key : fallbackId;
      financialAccounts.push(buildFinancialAccount(id, monthKey, a));
      if (a.key && !accountIdByKey.has(a.key)) accountIdByKey.set(a.key, id);
    });
    const linkEntryToAccount = (
      entry: MonthEntry,
      accountKey: string | null | undefined,
      accountRole?: 'purchase' | 'payment'
    ): MonthEntry => {
      const accountId = accountKey ? accountIdByKey.get(accountKey) : undefined;
      if (!accountId) return entry;
      return applyEntryAccountLink(entry, { accountId, accountRole }, financialAccounts);
    };

    // 3. Build income and expense concepts & entries
    const concepts: Concept[] = [];
    const entries: MonthEntry[] = [];
    const debtPayments: DebtPayment[] = [];
    let orderCounter = 1;

    for (const inc of input.incomes) {
      const trimmedName = inc.name.trim();
      const safeAmount = Math.max(0, Math.round(inc.amountCop));
      if (!trimmedName || safeAmount <= 0) continue;

      const slug = toSlugId(trimmedName);
      const conceptId = `inc_${slug || orderCounter}_${orderCounter}`;
      const dueDate = normalizeIsoDate(inc.dueDate);
      const defaultDueDay = extractDayOfMonthFromIsoDate(dueDate);
      const completedAt = normalizeIsoDate(inc.completedAt);
      const concept: Concept = {
        id: conceptId,
        name: trimmedName,
        type: 'income',
        group: inc.group,
        defaultAmount: safeAmount,
        recurrence: inc.persistMonthly
          ? { kind: 'monthly' }
          : { kind: 'specific_months', months: [getMonthNumberFromMonthKey(monthKey)] },
        allowMultiplePerMonth: false,
        archived: false,
        order: orderCounter++,
        ...(defaultDueDay !== undefined ? { defaultDueDay } : {}),
      };
      concepts.push(concept);

      const isCompleted = completedAt !== undefined || inc.completed === true;
      entries.push(
        linkEntryToAccount(
          {
            id: `${monthKey}_${conceptId}`,
            monthKey,
            conceptId,
            conceptName: trimmedName,
            type: 'income',
            group: inc.group,
            plannedAmount: safeAmount,
            actualAmount: safeAmount,
            status: isCompleted ? 'completed' : 'pending',
            ...(dueDate ? { dueDate } : {}),
            ...(isCompleted ? { completedAt: completedAt ?? toAppIsoDate() } : {}),
          },
          inc.accountKey
        )
      );
    }

    const explicitlyLinkedDebtIds = new Set<string>();

    for (const exp of input.expenses) {
      const trimmedName = exp.name.trim();
      const safeAmount = Math.max(0, Math.round(exp.amountCop));
      if (!trimmedName || safeAmount <= 0) continue;

      const slug = toSlugId(trimmedName);
      const conceptId = `exp_${slug || orderCounter}_${orderCounter}`;

      const linkedDebt = exp.targetDebtKey ? debtIdByKey.get(exp.targetDebtKey) : undefined;
      if (linkedDebt) {
        explicitlyLinkedDebtIds.add(linkedDebt.id);
      }

      const dueDate = normalizeIsoDate(exp.dueDate);
      const defaultDueDay = extractDayOfMonthFromIsoDate(dueDate);
      const completedAt = normalizeIsoDate(exp.completedAt);
      const concept: Concept = {
        id: conceptId,
        name: trimmedName,
        type: 'expense',
        group: exp.group,
        defaultAmount: safeAmount,
        recurrence: exp.persistMonthly
          ? { kind: 'monthly' }
          : { kind: 'specific_months', months: [getMonthNumberFromMonthKey(monthKey)] },
        allowMultiplePerMonth: false,
        archived: false,
        order: orderCounter++,
        ...(defaultDueDay !== undefined ? { defaultDueDay } : {}),
        ...(linkedDebt
          ? {
              linkedDebtGroup: linkedDebt.groupKey,
              defaultTargetDebtId: linkedDebt.id,
            }
          : {}),
        ...(exp.savingsBucketKey
          ? {
              savingsContribution: {
                bucketId: exp.savingsBucketKey,
                onlyWhenCompleted: true,
              },
            }
          : {}),
      };
      concepts.push(concept);

      const isCompleted = completedAt !== undefined || exp.completed === true;
      const entry: MonthEntry = linkEntryToAccount(
        {
          id: `${monthKey}_${conceptId}`,
          monthKey,
          conceptId,
          conceptName: trimmedName,
          type: 'expense',
          group: exp.group,
          plannedAmount: safeAmount,
          actualAmount: safeAmount,
          status: isCompleted ? 'completed' : 'pending',
          ...(dueDate ? { dueDate } : {}),
          ...(isCompleted ? { completedAt: completedAt ?? toAppIsoDate() } : {}),
        },
        exp.accountKey,
        exp.accountRole
      );
      entries.push(entry);

      if (linkedDebt) {
        const payments = buildDebtPaymentsForInstallment(
          entry,
          debts,
          undefined,
          linkedDebt.id
        );
        debtPayments.push(...payments);
      }
    }

    // 4. Auto-create installment expenses for debts with monthlyInstallment > 0
    for (const debt of debts) {
      if (
        debt.monthlyInstallment &&
        debt.monthlyInstallment > 0 &&
        !explicitlyLinkedDebtIds.has(debt.id)
      ) {
        const conceptId = `exp_cuota_${debt.id}`;
        const conceptName = `Cuota ${debt.name}`;
        const concept: Concept = {
          id: conceptId,
          name: conceptName,
          type: 'expense',
          group: 'fixed',
          defaultAmount: debt.monthlyInstallment,
          recurrence: { kind: 'monthly' },
          allowMultiplePerMonth: false,
          archived: false,
          order: orderCounter++,
          linkedDebtGroup: debt.groupKey,
          defaultTargetDebtId: debt.id,
        };
        concepts.push(concept);

        const entry: MonthEntry = {
          id: `${monthKey}_${conceptId}`,
          monthKey,
          conceptId,
          conceptName,
          type: 'expense',
          group: 'fixed',
          plannedAmount: debt.monthlyInstallment,
          actualAmount: debt.monthlyInstallment,
          status: 'pending',
        };
        entries.push(entry);

        const payments = buildDebtPaymentsForInstallment(entry, debts, undefined, debt.id);
        debtPayments.push(...payments);
      }
    }

    // 5. Build provisions plan
    const provisionItems: ProvisionItemSpec[] = (input.provisions ?? [])
      .filter((p) => p.name.trim().length > 0 && p.amountCop > 0)
      .map((p, idx) => {
        const safeAmount = Math.max(0, Math.round(p.amountCop));
        const safeMonths = Math.max(1, Math.round(p.periodMonths));
        const monthlyContribution = Math.ceil(safeAmount / safeMonths);
        const trimmedName = p.name.trim();
        return {
          id: `prov_${idx + 1}_${Date.now().toString(36)}`,
          displayName: trimmedName,
          monthlyAmountCop: monthlyContribution,
          cycleCostCop: safeAmount,
          periodMonths: safeMonths,
          ceilMonthlyCop: monthlyContribution,
          ...(p.kind === 'target_goal'
            ? {
                targetAmountCop: safeAmount,
                targetMonthKey: addMonthsToMonthKey(monthKey, safeMonths),
              }
            : {}),
          kind: p.kind === 'target_goal' ? 'target_goal' : 'recurring_provision',
          ...(p.notes?.trim() ? { notes: p.notes.trim() } : {}),
        };
      });
    const provisionPlan = recalculateProvisionPlan(provisionItems);

    const payload: InitialAccountSetupPayload = {
      monthKey,
      concepts,
      entries,
      debts,
      debtPayments,
      savingsBuckets,
      provisionPlan,
      financialAccounts,
    };

    const previousState = {
      activeTab: state.activeTab,
      activeMonthKey: state.activeMonthKey,
      availableMonths: state.availableMonths,
      concepts: state.concepts,
      entries: state.entries,
      debtsByMonth: state.debtsByMonth,
      debtPayments: state.debtPayments,
      savingsBucketsByMonth: state.savingsBucketsByMonth,
      provisionPlan: state.provisionPlan,
      closedSnapshots: state.closedSnapshots,
      financialAccounts: state.financialAccounts,
      savingsPockets: state.savingsPockets,
      needsOnboarding: state.needsOnboarding,
    };

    const updatedUser = state.authUser
      ? { ...state.authUser, activeMonthKey: monthKey }
      : null;

    set({
      activeTab: 'summary',
      activeMonthKey: monthKey,
      availableMonths: [monthKey],
      concepts,
      entries,
      debtsByMonth: {
        [monthKey]: debts,
      },
      debtPayments,
      savingsBucketsByMonth: {
        [monthKey]: savingsBuckets,
      },
      provisionPlan: provisionPlan,
      closedSnapshots: {},
      financialAccounts,
      savingsPockets: [],
      isAccountHydrated: true,
      needsOnboarding: false,
      ...(updatedUser ? { authUser: updatedUser } : {}),
    });
    if (updatedUser && process.env.NODE_ENV !== 'test') {
      savePersistedSession(updatedUser);
    }
    triggerWidgetSync(get());

    const setupUser = state.authUser;
    if (isRealAuthUser(setupUser)) {
      const uid = setupUser.uid;
      // BUG-03: same path as every other write, so an offline setup is queued and replayed.
      await executeOptimisticCloudWrite({
        uid,
        getCurrentUid: () => get().authUser?.uid,
        operation: { type: 'save_initial_account_setup', payload },
        performCloudWrite: async () => {
          await getBudgetRepository().saveInitialAccountSetup(uid, payload);
        },
        rollback: () => {
          set(previousState);
        },
        friendlyErrorMessage: 'No se pudo guardar la configuración inicial en la nube.',
        setStoreState: set,
        onWidgetSync: () => triggerWidgetSync(get()),
      });
    }
  },

  resetFullAccount: async (newStartMonthKey) => {
    const state = get();
    const previousState = {
      activeTab: state.activeTab,
      activeMonthKey: state.activeMonthKey,
      availableMonths: state.availableMonths,
      concepts: state.concepts,
      entries: state.entries,
      debtsByMonth: state.debtsByMonth,
      debtPayments: state.debtPayments,
      savingsBucketsByMonth: state.savingsBucketsByMonth,
      provisionPlan: state.provisionPlan,
      closedSnapshots: state.closedSnapshots,
      financialAccounts: state.financialAccounts,
      savingsPockets: state.savingsPockets,
      needsOnboarding: state.needsOnboarding,
    };

    const startMonth =
      newStartMonthKey && /^\d{4}-(0[1-9]|1[0-2])$/.test(newStartMonthKey)
        ? newStartMonthKey
        : `${toAppMonthKey().slice(0, 4)}-01`;
    const emptyBuckets = ensureStandardSavingsBuckets([]);
    const updatedUser = state.authUser
      ? { ...state.authUser, activeMonthKey: startMonth }
      : null;

    if (state.authUser?.uid) {
      clearPersistedAccount(state.authUser.uid);
      clearOfflineWriteQueue(state.authUser.uid);
    }

    set({
      activeTab: 'summary',
      activeMonthKey: startMonth,
      availableMonths: [startMonth],
      concepts: [],
      entries: [],
      debtsByMonth: {
        [startMonth]: [],
      },
      debtPayments: [],
      savingsBucketsByMonth: {
        [startMonth]: emptyBuckets,
      },
      provisionPlan: { ...EMPTY_PROVISION_PLAN, items: [] },
      closedSnapshots: {},
      financialAccounts: [],
      savingsPockets: [],
      isAccountHydrated: true,
      needsOnboarding: true,
      ...(updatedUser ? { authUser: updatedUser } : {}),
    });
    if (updatedUser && process.env.NODE_ENV !== 'test') {
      savePersistedSession(updatedUser);
    }
    triggerWidgetSync(get());
    if (state.authUser?.uid) {
      clearPersistedAccount(state.authUser.uid);
      clearOfflineWriteQueue(state.authUser.uid);
    }

    if (isRealAuthUser(state.authUser)) {
      const uid = state.authUser.uid;
      try {
        const repo = getBudgetRepository();
        await repo.resetFullAccountInCloud(uid, startMonth);
      } catch {
        if (get().authUser?.uid !== uid) {
          return;
        }
        set({
          ...previousState,
          syncMessage: 'El reseteo total de la cuenta requiere conexión a internet.',
        });
        triggerWidgetSync(get());
      }
    }
  },

  deleteUserAccount: async (options) => {
    const currentUser = get().authUser;
    if (!currentUser) {
      return;
    }
    if (!isRealAuthUser(currentUser)) {
      throw new Error('Esta acción solo está disponible con una cuenta real de BFlow.');
    }

    const uid = currentUser.uid;
    cancelCloudWidgetSnapshotWrite();
    cancelPendingWidgetSync();
    cancelPendingPersistedAccountSave(uid);

    await reauthenticateAndDeleteCurrentUser({
      ...options,
      deleteCloudData: (targetUid) => getBudgetRepository().deleteAllUserCloudData(targetUid),
    });

    cancelCloudWidgetSnapshotWrite();
    cancelPendingWidgetSync();
    cancelPendingPersistedAccountSave(uid);
    clearWidgetData();
    clearPersistedAccount(uid);
    clearOfflineWriteQueue(uid);
    savePersistedSession(null);
    rotateDeviceSecretToken();
    get().clearWorkspaceSession();
  },
  };
};

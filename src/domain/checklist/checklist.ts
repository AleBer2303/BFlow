/**
 * src/domain/checklist/checklist.ts
 *
 * Pure functions implementing the core "Monthly Checklist" rules:
 * - Deterministic entry IDs `${monthKey}_${conceptId}` for single-occurrence concepts.
 * - Idempotent `ensureMonthPlan` respecting `recurrence` and excluding `allowMultiplePerMonth`.
 * - `getAvailableConcepts`: hides completed single-occurrence concepts for that month,
 *   keeps pending concepts and `allowMultiplePerMonth` concepts available.
 * - `calculateChecklistProgress`: counts only non-repeatable concepts.
 */

import {
  addMonthsToMonthKey,
  assertValidMonthKey,
  extractDayOfMonthFromIsoDate,
  normalizeIsoDate,
  resolveIsoDateInMonth,
  toBogotaIsoDate,
} from '../date/monthKey';
import {
  AccountMovementRole,
  ChecklistProgress,
  Concept,
  ConceptGroup,
  ConceptType,
  MonthEntry,
  MonthNumber,
} from '../models/types';
import { assertSafeMoneyInteger } from '../money/money';

export function getDeterministicEntryId(monthKey: string, conceptId: string): string {
  assertValidMonthKey(monthKey);
  if (!conceptId.trim()) {
    throw new TypeError('conceptId must be a non-empty string');
  }
  return `${monthKey}_${conceptId}`;
}

export function getMonthNumberFromMonthKey(monthKey: string): MonthNumber {
  assertValidMonthKey(monthKey);
  const monthPart = Number(monthKey.split('-')[1]);
  return monthPart as MonthNumber;
}

export function isConceptActiveInMonth(concept: Concept, monthKey: string): boolean {
  assertValidMonthKey(monthKey);
  if (concept.archived) {
    return false;
  }
  // ADR 0045: "Este y los siguientes" stops the concept from this month on.
  if (concept.inactiveFromMonthKey !== undefined && monthKey >= concept.inactiveFromMonthKey) {
    return false;
  }
  if (concept.recurrence.kind === 'monthly') {
    return true;
  }
  const monthNum = getMonthNumberFromMonthKey(monthKey);
  return concept.recurrence.months.includes(monthNum);
}

/**
 * Idempotently ensures a `pending` MonthEntry exists for every active concept
 * whose `recurrence` includes `monthKey` and where `allowMultiplePerMonth === false`.
 * Also deduplicates concurrent/offline entries sharing the same deterministic ID
 * (keeping `completed` status if one replica was already completed).
 * A planned movement starts with the card or account of the same concept in
 * `previousMonthEntries` (the month before); without one there, with the concept's default.
 */
export function ensureMonthPlan(
  monthKey: string,
  concepts: readonly Concept[],
  existingEntries: readonly MonthEntry[],
  previousMonthEntries: readonly MonthEntry[] = []
): MonthEntry[] {
  assertValidMonthKey(monthKey);

  // ADR 0045 §2.8: a planned movement starts with the card its concept had in the previous month.
  // ADR 0047: recurring concepts also inherit their timely payment day (`dueDate` / `defaultDueDay`).
  const previousLinkByConcept = new Map<string, Pick<MonthEntry, 'accountId' | 'accountRole'>>();
  const previousDueDayByConcept = new Map<string, number>();
  for (const entry of previousMonthEntries) {
    previousLinkByConcept.set(entry.conceptId, entryAccountLink(entry));
    const prevDueDay = extractDayOfMonthFromIsoDate(entry.dueDate);
    if (prevDueDay !== undefined) {
      previousDueDayByConcept.set(entry.conceptId, prevDueDay);
    }
  }

  // Deduplicate existing entries by ID (if offline sync produced duplicates, completed wins)
  const byId = new Map<string, MonthEntry>();
  for (const entry of existingEntries) {
    const prev = byId.get(entry.id);
    if (!prev || (prev.status === 'pending' && entry.status === 'completed')) {
      byId.set(entry.id, entry);
    }
  }

  const sortedConcepts = [...concepts].sort((a, b) => a.order - b.order);

  for (const concept of sortedConcepts) {
    if (concept.allowMultiplePerMonth) {
      continue;
    }
    if (!isConceptActiveInMonth(concept, monthKey)) {
      continue;
    }
    // ADR 0045 §2.9: deleted from this month only ("Solo de <mes>"); planning again keeps it out.
    if (isConceptSkippedInMonth(concept, monthKey)) {
      continue;
    }

    const deterministicId = getDeterministicEntryId(monthKey, concept.id);
    const hasEntryForConceptInMonth = Array.from(byId.values()).some(
      (e) => e.monthKey === monthKey && e.conceptId === concept.id
    );

    if (!hasEntryForConceptInMonth) {
      const inheritedDueDay = previousDueDayByConcept.get(concept.id) ?? concept.defaultDueDay;
      const dueDate =
        inheritedDueDay !== undefined &&
        Number.isInteger(inheritedDueDay) &&
        inheritedDueDay >= 1 &&
        inheritedDueDay <= 31
          ? resolveIsoDateInMonth(monthKey, inheritedDueDay)
          : undefined;
      byId.set(deterministicId, {
        id: deterministicId,
        monthKey,
        conceptId: concept.id,
        conceptName: concept.name,
        type: concept.type,
        group: concept.group,
        plannedAmount: assertSafeMoneyInteger(concept.defaultAmount, 'defaultAmount'),
        actualAmount: assertSafeMoneyInteger(concept.defaultAmount, 'defaultAmount'),
        status: 'pending',
        ...(dueDate ? { dueDate } : {}),
        ...(previousLinkByConcept.get(concept.id) ?? conceptAccountLink(concept)),
      });
    }
  }

  return Array.from(byId.values());
}

/**
 * Whether the movement of `concept` in `monthKey` comes back in later months (ADR 0045): then
 * deleting it asks between "Solo este mes" and "Este y los siguientes". A concept of a single
 * specific month counts as a one-off.
 */
export function conceptRepeatsAfterMonth(concept: Concept, monthKey: string): boolean {
  assertValidMonthKey(monthKey);
  if (concept.archived || concept.allowMultiplePerMonth) return false;
  const nextMonthKey = addMonthsToMonthKey(monthKey, 1);
  if (concept.inactiveFromMonthKey !== undefined && concept.inactiveFromMonthKey <= nextMonthKey) {
    return false;
  }
  return concept.recurrence.kind === 'monthly' || concept.recurrence.months.length > 1;
}

/** Most months a concept remembers as deleted "Solo de <mes>"; the oldest are forgotten. */
export const MAX_SKIPPED_MONTH_KEYS = 36;

/** Whether the movement of `concept` was deleted from `monthKey` only (ADR 0045 §2.9). */
export function isConceptSkippedInMonth(concept: Concept, monthKey: string): boolean {
  return concept.skippedMonthKeys?.includes(monthKey) ?? false;
}

/**
 * The concept after deleting its movement from `monthKey` only (ADR 0045 §2.9). Returns the same
 * object when nothing changes: a concept that would not plan that month anyway (multi per month,
 * archived, stopped or outside its recurrence), or one that already skips it. Keeps the
 * `MAX_SKIPPED_MONTH_KEYS` most recent months.
 */
export function withSkippedMonth(concept: Concept, monthKey: string): Concept {
  assertValidMonthKey(monthKey);
  if (concept.allowMultiplePerMonth || !isConceptActiveInMonth(concept, monthKey)) return concept;
  if (isConceptSkippedInMonth(concept, monthKey)) return concept;
  const skippedMonthKeys = [...(concept.skippedMonthKeys ?? []), monthKey]
    .sort()
    .slice(-MAX_SKIPPED_MONTH_KEYS);
  return { ...concept, skippedMonthKeys };
}

/** The concept after registering its movement again in a skipped month: it plans it again. */
export function withoutSkippedMonth(concept: Concept, monthKey: string): Concept {
  if (!isConceptSkippedInMonth(concept, monthKey)) return concept;
  const remaining = (concept.skippedMonthKeys ?? []).filter((m) => m !== monthKey);
  const next: Concept = { ...concept };
  if (remaining.length > 0) next.skippedMonthKeys = remaining;
  else delete next.skippedMonthKeys;
  return next;
}

/** The card or account of a movement, without empty fields. */
function entryAccountLink(entry: MonthEntry): Pick<MonthEntry, 'accountId' | 'accountRole'> {
  if (!entry.accountId) return {};
  return {
    accountId: entry.accountId,
    ...(entry.accountRole ? { accountRole: entry.accountRole } : {}),
  };
}

/** The card or account a new movement of `concept` starts with (ADR 0045). */
function conceptAccountLink(
  concept: Concept
): Pick<MonthEntry, 'accountId' | 'accountRole'> {
  if (!concept.defaultAccountId) return {};
  return {
    accountId: concept.defaultAccountId,
    ...(concept.defaultAccountRole ? { accountRole: concept.defaultAccountRole } : {}),
  };
}

/**
 * The defaults a concept keeps from the movement just saved (ADR 0045): its card or account,
 * so the months planned later start with it. Without a link, the defaults are removed.
 */
export function withConceptAccountDefaults(
  concept: Concept,
  entry: Pick<MonthEntry, 'accountId' | 'accountRole'>
): Concept {
  const {
    defaultAccountId: _previousId,
    defaultAccountRole: _previousRole,
    ...rest
  } = concept;
  if (!entry.accountId) return rest;
  return {
    ...rest,
    defaultAccountId: entry.accountId,
    ...(entry.accountRole ? { defaultAccountRole: entry.accountRole } : {}),
  };
}

/**
 * Updates `concept.defaultDueDay` from a movement's timely payment date (`dueDate`, ADR 0047).
 * Passing `null` or `undefined` clears the default day so future months plan without a due date.
 */
export function withConceptDueDayDefault(
  concept: Concept,
  dueDate: string | null | undefined
): Concept {
  const { defaultDueDay: _previousDueDay, ...rest } = concept;
  const dueDay = extractDayOfMonthFromIsoDate(dueDate);
  if (dueDay === undefined) return rest;
  return { ...rest, defaultDueDay: dueDay };
}

/** What changed in a movement of a recurring concept, to carry to the next months (ADR 0045). */
export interface RecurringEntryChanges {
  conceptName?: string;
  group?: ConceptGroup;
  /** New planned amount of the pending movements. */
  amount?: number;
  /** Present when the card or account changed; an empty object removes the link. */
  accountLink?: { accountId?: string; accountRole?: AccountMovementRole };
  /** New timely payment day (`1..31`) to apply to later pending entries, or `null` to clear (ADR 0047). */
  dueDay?: number | null;
}

export interface PropagateConceptChangeInput {
  entries: readonly MonthEntry[];
  /** The concept as it is after the change. */
  concept: Concept;
  /** The concept before the change: a movement is removed only if the change stopped its month. */
  previousConcept: Concept;
  /** First month the change reaches (inclusive). */
  fromMonthKey: string;
  /** Months that already exist and are open: closed months and their history never change. */
  openMonthKeys: readonly string[];
  changes: RecurringEntryChanges;
}

export interface PropagateConceptChangeResult {
  entries: MonthEntry[];
  /** Pending movements rewritten with the change. */
  updatedEntries: MonthEntry[];
  /** Pending movements removed because the concept no longer applies in their month. */
  removedEntries: MonthEntry[];
}

/**
 * Carries a change of a recurring concept to the movements that the next open months already
 * have (ADR 0045). Only pending movements change: a paid or received movement is history.
 * A pending movement is removed when the change stops the concept in its month ("Este y los
 * siguientes", or "Mantener cada mes" turned off); one that was already outside its recurrence
 * (a bonus kept pending) is left alone. A month without the movement stays without
 * it: it may have been deleted on purpose ("Solo este mes").
 */
export function propagateConceptChangeToLaterMonths(
  input: PropagateConceptChangeInput
): PropagateConceptChangeResult {
  assertValidMonthKey(input.fromMonthKey);
  const { concept, previousConcept, changes } = input;
  const openMonths = new Set(input.openMonthKeys);
  const updatedEntries: MonthEntry[] = [];
  const removedEntries: MonthEntry[] = [];
  const nextEntries: MonthEntry[] = [];

  for (const entry of input.entries) {
    const reached =
      entry.conceptId === concept.id &&
      entry.status === 'pending' &&
      entry.monthKey >= input.fromMonthKey &&
      openMonths.has(entry.monthKey);
    if (!reached) {
      nextEntries.push(entry);
      continue;
    }
    const stoppedByChange =
      !concept.allowMultiplePerMonth &&
      isConceptActiveInMonth(previousConcept, entry.monthKey) &&
      !isConceptActiveInMonth(concept, entry.monthKey);
    if (stoppedByChange) {
      removedEntries.push(entry);
      continue;
    }
    const updated = applyRecurringEntryChanges(entry, changes);
    if (updated !== entry) updatedEntries.push(updated);
    nextEntries.push(updated);
  }

  return { entries: nextEntries, updatedEntries, removedEntries };
}

function applyRecurringEntryChanges(entry: MonthEntry, changes: RecurringEntryChanges): MonthEntry {
  let next: MonthEntry = entry;
  if (changes.conceptName !== undefined && changes.conceptName !== entry.conceptName) {
    next = { ...next, conceptName: changes.conceptName };
  }
  if (changes.group !== undefined && changes.group !== entry.group) {
    next = { ...next, group: changes.group };
  }
  if (
    changes.amount !== undefined &&
    (changes.amount !== entry.plannedAmount || changes.amount !== entry.actualAmount)
  ) {
    const amount = assertSafeMoneyInteger(changes.amount, 'amount');
    next = { ...next, plannedAmount: amount, actualAmount: amount };
  }
  if (changes.accountLink) {
    const { accountId, accountRole } = changes.accountLink;
    if (accountId !== entry.accountId || accountRole !== entry.accountRole) {
      const { accountId: _id, accountRole: _role, ...rest } = next;
      next = {
        ...rest,
        ...(accountId ? { accountId } : {}),
        ...(accountId && accountRole ? { accountRole } : {}),
      };
    }
  }
  if (changes.dueDay !== undefined) {
    if (changes.dueDay === null) {
      if (next.dueDate !== undefined) {
        const { dueDate: _removedDueDate, ...rest } = next;
        next = rest;
      }
    } else if (
      Number.isInteger(changes.dueDay) &&
      changes.dueDay >= 1 &&
      changes.dueDay <= 31
    ) {
      const resolvedDueDate = resolveIsoDateInMonth(entry.monthKey, changes.dueDay);
      if (resolvedDueDate !== next.dueDate) {
        next = { ...next, dueDate: resolvedDueDate };
      }
    }
  }
  return next;
}

/**
 * Returns the concepts available to select in "Add Movement" for a given month and type.
 * A concept is available if:
 * - It is not archived, matches `type`, and its recurrence is active in `monthKey`
 *   (or it already has a pending entry in `monthKey`, e.g. a bonus kept from an earlier month), AND
 * - Either `allowMultiplePerMonth === true`, OR it has NO `completed` entry in `monthKey`.
 */
export function getAvailableConcepts(
  concepts: readonly Concept[],
  entries: readonly MonthEntry[],
  monthKey: string,
  type: ConceptType
): Concept[] {
  assertValidMonthKey(monthKey);

  const monthEntries = entries.filter((e) => e.monthKey === monthKey);

  return [...concepts]
    .filter((concept) => {
      if (concept.archived || concept.type !== type) {
        return false;
      }
      if (concept.allowMultiplePerMonth) {
        return true;
      }

      const conceptEntriesInMonth = monthEntries.filter((e) => e.conceptId === concept.id);
      const hasCompleted = conceptEntriesInMonth.some((e) => e.status === 'completed');
      if (hasCompleted) {
        return false;
      }

      const hasPendingInMonth = conceptEntriesInMonth.some((e) => e.status === 'pending');
      return hasPendingInMonth || isConceptActiveInMonth(concept, monthKey);
    })
    .sort((a, b) => a.order - b.order);
}

export interface RegisterOrCompleteMovementInput {
  monthKey: string;
  conceptId: string;
  actualAmount?: number;
  completedAt: string;
  dueDate?: string | null;
  note?: string;
  customEntryId?: string;
}

/**
 * Registers or completes a movement for `monthKey`:
 * - For standard (`!allowMultiplePerMonth`) concepts: updates existing pending entry (or creates
 *   deterministic entry) as `completed` with `actualAmount` (defaulting to `plannedAmount`).
 * - For `allowMultiplePerMonth` concepts: appends a new `completed` entry (or updates an existing
 *   zero-amount placeholder row if one was imported).
 */
export function registerMovement(
  entries: readonly MonthEntry[],
  concepts: readonly Concept[],
  input: RegisterOrCompleteMovementInput
): MonthEntry[] {
  assertValidMonthKey(input.monthKey);
  const concept = concepts.find((c) => c.id === input.conceptId);
  if (!concept) {
    throw new Error(`Concept "${input.conceptId}" not found`);
  }

  const resolvedAmount = assertSafeMoneyInteger(
    input.actualAmount ?? concept.defaultAmount,
    'movement actualAmount'
  );

  if (!concept.allowMultiplePerMonth) {
    const existingCompleted = entries.find(
      (e) =>
        e.monthKey === input.monthKey &&
        e.conceptId === concept.id &&
        e.status === 'completed'
    );
    if (existingCompleted) {
      throw new Error(
        `Concept "${concept.name}" is already completed in ${input.monthKey} and does not allow multiple entries per month.`
      );
    }

    const deterministicId = getDeterministicEntryId(input.monthKey, concept.id);
    const existingPendingIdx = entries.findIndex(
      (e) => e.monthKey === input.monthKey && e.conceptId === concept.id
    );

    const normalizedDueDate = normalizeIsoDate(input.dueDate);

    if (existingPendingIdx >= 0) {
      return entries.map((entry, idx) => {
        if (idx !== existingPendingIdx) return entry;
        const { dueDate: prevDueDate, ...rest } = entry;
        const resolvedDueDate =
          input.dueDate === null
            ? undefined
            : normalizedDueDate ?? prevDueDate;
        return {
          ...rest,
          actualAmount: resolvedAmount,
          status: 'completed',
          completedAt: input.completedAt,
          ...(resolvedDueDate ? { dueDate: resolvedDueDate } : {}),
          ...(input.note !== undefined ? { note: input.note } : {}),
        };
      });
    }

    const fallbackDueDate =
      input.dueDate === null
        ? undefined
        : normalizedDueDate ??
          (concept.defaultDueDay !== undefined
            ? resolveIsoDateInMonth(input.monthKey, concept.defaultDueDay)
            : undefined);

    return [
      ...entries,
      {
        id: deterministicId,
        monthKey: input.monthKey,
        conceptId: concept.id,
        conceptName: concept.name,
        type: concept.type,
        group: concept.group,
        plannedAmount: concept.defaultAmount,
        actualAmount: resolvedAmount,
        status: 'completed',
        completedAt: input.completedAt,
        ...(fallbackDueDate ? { dueDate: fallbackDueDate } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
      },
    ];
  }

  // allowMultiplePerMonth === true:
  const normalizedDueDate = normalizeIsoDate(input.dueDate);
  const entryId =
    input.customEntryId ?? `${input.monthKey}_${concept.id}_${entries.length + 1}`;
  return [
    ...entries,
    {
      id: entryId,
      monthKey: input.monthKey,
      conceptId: concept.id,
      conceptName: concept.name,
      type: concept.type,
      group: concept.group,
      plannedAmount: resolvedAmount,
      actualAmount: resolvedAmount,
      status: 'completed',
      completedAt: input.completedAt,
      ...(normalizedDueDate ? { dueDate: normalizedDueDate } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
    },
  ];
}

/**
 * Unchecks a completed movement back to `pending` (restoring its availability in the checklist).
 * Preserves the original planned or actual amount so toggling back does not wipe out or alter the amount.
 */
export function uncompleteMovement(
  entries: readonly MonthEntry[],
  entryId: string
): MonthEntry[] {
  return entries.map((entry) => {
    if (entry.id !== entryId) return entry;
    const { completedAt: _removed, ...rest } = entry;
    const preservedAmount =
      entry.plannedAmount > 0 ? entry.plannedAmount : entry.actualAmount;
    return {
      ...rest,
      plannedAmount: preservedAmount,
      actualAmount: preservedAmount,
      status: 'pending',
    };
  });
}

/**
 * Completes an existing movement in-place without duplicating it or creating new entries.
 */
export function completeExistingMovement(
  entries: readonly MonthEntry[],
  entryId: string,
  options?: {
    actualAmount?: number;
    completedAt?: string;
  }
): MonthEntry[] {
  return entries.map((entry) => {
    if (entry.id !== entryId) return entry;
    const resolvedActual =
      options?.actualAmount !== undefined
        ? assertSafeMoneyInteger(options.actualAmount, 'actualAmount')
        : entry.actualAmount > 0
        ? entry.actualAmount
        : entry.plannedAmount;
    return {
      ...entry,
      actualAmount: resolvedActual,
      status: 'completed' as const,
      completedAt: options?.completedAt ?? toBogotaIsoDate(),
    };
  });
}

/**
 * Toggles an existing movement between completed and pending in-place.
 * Preserves the exact entry ID and NEVER duplicates an entry under any condition.
 */
export function toggleMovementStatus(
  entries: readonly MonthEntry[],
  entryId: string,
  options?: {
    actualAmount?: number;
    completedAt?: string;
  }
): MonthEntry[] {
  const target = entries.find((e) => e.id === entryId);
  if (!target) return [...entries];
  if (target.status === 'completed') {
    return uncompleteMovement(entries, entryId);
  }
  return completeExistingMovement(entries, entryId, options);
}

/**
 * Deletes a movement:
 * - If the concept is repeatable (`allowMultiplePerMonth`), removes the entry completely.
 * - If the concept is part of the monthly checklist (`!allowMultiplePerMonth`), resets it to `pending`
 *   so the checklist item remains trackable and becomes available again.
 */
export function deleteMovement(
  entries: readonly MonthEntry[],
  concepts: readonly Concept[],
  entryId: string
): MonthEntry[] {
  const target = entries.find((e) => e.id === entryId);
  if (!target) return [...entries];

  const concept = concepts.find((c) => c.id === target.conceptId);
  if (concept?.allowMultiplePerMonth) {
    return entries.filter((e) => e.id !== entryId);
  }
  return uncompleteMovement(entries, entryId);
}

/**
 * Calculates checklist progress for a given month.
 * Rule: Only concepts with `allowMultiplePerMonth === false` count toward checklist progress.
 */
export function calculateChecklistProgress(
  concepts: readonly Concept[],
  entries: readonly MonthEntry[],
  monthKey: string
): ChecklistProgress {
  assertValidMonthKey(monthKey);
  const nonRepeatableIds = new Set(
    concepts.filter((c) => !c.archived && !c.allowMultiplePerMonth).map((c) => c.id)
  );

  const trackableEntries = entries.filter(
    (e) => e.monthKey === monthKey && nonRepeatableIds.has(e.conceptId)
  );

  const totalTrackableCount = trackableEntries.length;
  const completedCount = trackableEntries.filter((e) => e.status === 'completed').length;
  const pendingCount = totalTrackableCount - completedCount;
  const completionRatio = totalTrackableCount === 0 ? 1 : completedCount / totalTrackableCount;
  const completionPercentage = Math.round(completionRatio * 100);

  return {
    monthKey,
    completedCount,
    totalTrackableCount,
    pendingCount,
    completionRatio,
    completionPercentage,
    isMonthComplete: totalTrackableCount > 0 && completedCount === totalTrackableCount,
  };
}

/**
 * src/features/budget/store/slices/laterMonthsSync.ts
 *
 * ADR 0045: a change to a recurring movement also reaches the pending movements that the next
 * open months already have. The slices compute it with `propagateConceptChangeToLaterMonths`
 * (domain) and persist it here, after their own write, as one `save_concept_and_later_entries`.
 */

import type { Concept, DebtPayment, MonthEntry } from '../../../../domain';
import { executeOptimisticCloudWrite } from '../../../../platform/storage/offlineWriteQueue';
import {
  getBudgetRepository,
  isRealAuthUser,
  triggerWidgetSync,
  type BudgetStoreState,
} from './sliceTypes';

/** Months that exist and are open: the only ones a change of a recurring concept reaches. */
export function listOpenMonthKeys(
  state: Pick<BudgetStoreState, 'availableMonths' | 'closedSnapshots'>
): string[] {
  return state.availableMonths.filter((monthKey) => !state.closedSnapshots[monthKey]);
}

export interface LaterMonthsChange {
  /** The concept as saved now. */
  concept: Concept;
  /** The concept before the change, restored if the cloud refuses it. */
  previousConcept?: Concept;
  /** Movements written (rewritten or newly planned) in the next months. */
  savedEntries: readonly MonthEntry[];
  /** Movements removed from the next months. */
  removedEntries: readonly MonthEntry[];
  /** Debt payments of the removed movements, restored with them. */
  removedPayments: readonly DebtPayment[];
  /** Every movement before the change, to restore the saved ones. */
  previousEntries: readonly MonthEntry[];
}

export function hasLaterMonthsChanges(change: Pick<LaterMonthsChange, 'savedEntries' | 'removedEntries'>): boolean {
  return change.savedEntries.length > 0 || change.removedEntries.length > 0;
}

/**
 * Writes the concept and the movements of the next months in one batch (queued offline like any
 * other write). If the cloud refuses it, only this change is undone: the movement edited in the
 * month itself was saved by its own write.
 */
export async function persistLaterMonthsChange(
  set: (partial: Partial<BudgetStoreState>) => void,
  get: () => BudgetStoreState,
  change: LaterMonthsChange
): Promise<void> {
  const authUser = get().authUser;
  if (!isRealAuthUser(authUser)) return;
  const uid = authUser.uid;
  const savedEntries = [...change.savedEntries];
  const deletedEntryIds = change.removedEntries.map((entry) => entry.id);

  await executeOptimisticCloudWrite({
    uid,
    getCurrentUid: () => get().authUser?.uid,
    operation: {
      type: 'save_concept_and_later_entries',
      payload: { concept: change.concept, savedEntries, deletedEntryIds },
    },
    performCloudWrite: async () => {
      await getBudgetRepository().saveConceptAndLaterEntries(
        uid,
        change.concept,
        savedEntries,
        deletedEntryIds
      );
    },
    rollback: () => {
      const current = get();
      const previousById = new Map(change.previousEntries.map((entry) => [entry.id, entry]));
      const savedIds = new Set(savedEntries.map((entry) => entry.id));
      const restoredEntries: MonthEntry[] = [];
      for (const entry of current.entries) {
        if (!savedIds.has(entry.id)) {
          restoredEntries.push(entry);
          continue;
        }
        const previous = previousById.get(entry.id);
        if (previous) restoredEntries.push(previous);
      }
      const previousConcept = change.previousConcept;
      set({
        entries: [...restoredEntries, ...change.removedEntries],
        debtPayments: [...current.debtPayments, ...change.removedPayments],
        ...(previousConcept
          ? {
              concepts: current.concepts.map((c) =>
                c.id === previousConcept.id ? previousConcept : c
              ),
            }
          : {}),
      });
    },
    friendlyErrorMessage: 'No se pudo aplicar el cambio a los meses siguientes en la nube.',
    setStoreState: set,
    onWidgetSync: () => triggerWidgetSync(get()),
  });
}

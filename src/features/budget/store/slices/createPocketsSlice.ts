/**
 * src/features/budget/store/slices/createPocketsSlice.ts
 *
 * Yield pockets inside savings accounts and funds (ADR 0048). One list, not per month: balance
 * and yield are derived (`calculateSavingsPocketSummary`). Every change builds the whole next
 * pocket and checks it with `findSavingsPocketIssue` before touching the store, so removing a
 * deposit cannot leave an older withdrawal without money. Cloud writes follow the store pattern:
 * optimistic `set`, widget sync, cloud write with rollback on a permanent error.
 */

import {
  findSavingsPocketIssue,
  MAX_SINGLE_MONEY_AMOUNT,
  toAppIsoDate,
  withPocketRate,
  type SavingsPocket,
  type SavingsPocketParentType,
} from '../../../../domain';
import { executeOptimisticCloudWrite } from '../../../../platform/storage/offlineWriteQueue';
import {
  getBudgetRepository,
  getStoreInitialState,
  isRealAuthUser,
  triggerWidgetSync,
  type PocketsSlice,
  type SavingsPocketInput,
  type SliceCreator,
} from './sliceTypes';

const RATE_DECIMALS = 4;

function createId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

/** The pockets left once their savings account or fund is deleted. */
export function withoutPocketsOf(
  pockets: SavingsPocket[],
  parentType: SavingsPocketParentType,
  parentId: string
): SavingsPocket[] {
  const remaining = pockets.filter(
    (pocket) => pocket.parentType !== parentType || pocket.parentId !== parentId
  );
  return remaining.length === pockets.length ? pockets : remaining;
}

/** Applies the form to a pocket: the texts and opening data, and the rate only if it changed. */
export function buildSavingsPocket(
  id: string,
  input: SavingsPocketInput,
  current?: SavingsPocket
): SavingsPocket {
  const rate = Number(input.rate.toFixed(RATE_DECIMALS));
  const latestRate = current?.rates[current.rates.length - 1];
  const isSameRate = latestRate?.rate === rate && latestRate.period === input.ratePeriod;

  // Moving the opening date keeps the history of rates: the one in force that day opens it.
  const keptRates = (current?.rates ?? []).filter(
    (item, index, all) => (all[index + 1]?.fromDate ?? '9999-12-31') > input.openedOn
  );
  const rebasedRates = keptRates.map((item, index) =>
    index === 0 ? { ...item, fromDate: input.openedOn } : item
  );
  const rates =
    current && isSameRate
      ? rebasedRates
      : withPocketRate(
          rebasedRates,
          { fromDate: input.rateFromDate ?? input.openedOn, rate, period: input.ratePeriod },
          input.openedOn
        );

  return {
    id,
    name: input.name.trim(),
    parentType: input.parentType,
    parentId: input.parentId,
    openedOn: input.openedOn,
    openingBalance: input.openingBalance,
    ...(input.priorYield ? { priorYield: input.priorYield } : {}),
    rates,
    movements: current?.movements ?? [],
  };
}

export const createPocketsSlice: SliceCreator<PocketsSlice> = (set, get) => {
  const initial = getStoreInitialState();

  /** Validates `pocket`, puts it in the store and saves it. */
  const commitPocket = (pocket: SavingsPocket) => {
    const issue = findSavingsPocketIssue(pocket, toAppIsoDate());
    if (issue) return issue;

    const state = get();
    const previousPockets = state.savingsPockets;
    const exists = previousPockets.some((p) => p.id === pocket.id);
    set({
      savingsPockets: exists
        ? previousPockets.map((p) => (p.id === pocket.id ? pocket : p))
        : [...previousPockets, pocket],
    });
    triggerWidgetSync(get());

    const authUser = state.authUser;
    if (isRealAuthUser(authUser)) {
      const uid = authUser.uid;
      void executeOptimisticCloudWrite({
        uid,
        getCurrentUid: () => get().authUser?.uid,
        operation: { type: 'save_savings_pocket', payload: { pocket } },
        performCloudWrite: async () => {
          await getBudgetRepository().saveSavingsPocket(uid, pocket);
        },
        rollback: () => set({ savingsPockets: previousPockets }),
        friendlyErrorMessage: 'No se pudo guardar la cajita en la nube.',
        setStoreState: set,
        onWidgetSync: () => triggerWidgetSync(get()),
      });
    }
    return null;
  };

  const findPocket = (pocketId: string): SavingsPocket | undefined =>
    get().savingsPockets.find((pocket) => pocket.id === pocketId);

  return {
    savingsPockets: initial.savingsPockets,

    createSavingsPocket: (input) => commitPocket(buildSavingsPocket(createId('pocket'), input)),

    updateSavingsPocket: (pocketId, input) => {
      const current = findPocket(pocketId);
      return current ? commitPocket(buildSavingsPocket(pocketId, input, current)) : null;
    },

    saveSavingsPocketMovement: (pocketId, input) => {
      const current = findPocket(pocketId);
      if (!current) return null;
      if (input.amount > MAX_SINGLE_MONEY_AMOUNT) return 'invalid_amount';
      const movement = {
        id: input.id ?? createId('mov'),
        kind: input.kind,
        date: input.date,
        amount: input.amount,
      };
      return commitPocket({
        ...current,
        movements: input.id
          ? current.movements.map((item) => (item.id === input.id ? movement : item))
          : [...current.movements, movement],
      });
    },

    deleteSavingsPocketMovement: (pocketId, movementId) => {
      const current = findPocket(pocketId);
      return current
        ? commitPocket({
            ...current,
            movements: current.movements.filter((item) => item.id !== movementId),
          })
        : null;
    },

    deleteSavingsPocket: async (pocketId) => {
      const state = get();
      const previousPockets = state.savingsPockets;
      if (!previousPockets.some((pocket) => pocket.id === pocketId)) return;

      set({ savingsPockets: previousPockets.filter((pocket) => pocket.id !== pocketId) });
      triggerWidgetSync(get());

      const authUser = state.authUser;
      if (isRealAuthUser(authUser)) {
        const uid = authUser.uid;
        await executeOptimisticCloudWrite({
          uid,
          getCurrentUid: () => get().authUser?.uid,
          operation: { type: 'delete_savings_pocket', payload: { pocketId } },
          performCloudWrite: async () => {
            await getBudgetRepository().deleteSavingsPocket(uid, pocketId);
          },
          rollback: () => set({ savingsPockets: previousPockets }),
          friendlyErrorMessage: 'No se pudo eliminar la cajita en la nube.',
          setStoreState: set,
          onWidgetSync: () => triggerWidgetSync(get()),
        });
      }
    },
  };
};

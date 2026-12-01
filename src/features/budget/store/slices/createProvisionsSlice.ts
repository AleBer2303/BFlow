/**
 * src/features/budget/store/slices/createProvisionsSlice.ts
 *
 * Provision plan, recurring funds and target goals slice.
 */

import {
  addMonthsToMonthKey,
  isValidSingleMoneyAmount,
  MAX_MONTH_KEY_YEAR,
  MAX_PROJECTION_MONTHS,
  toSlugId,
  type ProvisionItemSpec,
} from '../../../../domain';
import { executeOptimisticCloudWrite } from '../../../../platform/storage/offlineWriteQueue';
import {
  getBudgetRepository,
  getStoreInitialState,
  isRealAuthUser,
  recalculateProvisionPlan,
  type ProvisionsSlice,
  type SliceCreator,
} from './sliceTypes';

export const createProvisionsSlice: SliceCreator<ProvisionsSlice> = (set, get) => {
  const initial = getStoreInitialState();
  return {
    provisionPlan: initial.provisionPlan,

  saveProvisionItem: async (input) => {
    const state = get();
    const trimmedName = input.name.trim();
    const safeAmount = Math.max(0, Math.round(input.amount));
    const safePeriodMonths = Math.min(
      MAX_PROJECTION_MONTHS,
      Math.max(1, Math.round(input.periodMonths))
    );
    if (!trimmedName || !isValidSingleMoneyAmount(safeAmount)) return;

    const monthlyContribution = Math.ceil(safeAmount / safePeriodMonths);
    let targetMonthKey: string | undefined;
    if (input.kind === 'target_goal') {
      const [yStr, mStr] = state.activeMonthKey.split('-');
      const projectedYear = Math.floor(
        (Number(yStr) * 12 + (Number(mStr) - 1) + safePeriodMonths) / 12
      );
      if (projectedYear <= MAX_MONTH_KEY_YEAR) {
        targetMonthKey = addMonthsToMonthKey(state.activeMonthKey, safePeriodMonths);
      }
    }
    const itemId =
      input.id ??
      `prov_${toSlugId(trimmedName)}_${Date.now().toString(36)}`;

    const nextItem: ProvisionItemSpec = {
      id: itemId,
      displayName: trimmedName,
      monthlyAmountCop: monthlyContribution,
      cycleCostCop: safeAmount,
      periodMonths: safePeriodMonths,
      ceilMonthlyCop: monthlyContribution,
      ...(input.kind === 'target_goal'
        ? { targetAmountCop: safeAmount, targetMonthKey }
        : {}),
      kind: input.kind === 'target_goal' ? 'target_goal' : 'recurring_provision',
      ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
    };

    const existingItems = state.provisionPlan.items;
    const previousPlan = state.provisionPlan;
    const exists = existingItems.some((i) => i.id === itemId);
    const nextItems = exists
      ? existingItems.map((i) => (i.id === itemId ? nextItem : i))
      : [...existingItems, nextItem];

    const nextPlan = recalculateProvisionPlan(nextItems);
    set({ provisionPlan: nextPlan });

    const authUser = state.authUser;
    if (isRealAuthUser(authUser)) {
      const uid = authUser.uid;
      await executeOptimisticCloudWrite({
        uid,
        getCurrentUid: () => get().authUser?.uid,
        operation: {
          type: 'save_provision_plan',
          payload: { plan: nextPlan },
        },
        performCloudWrite: async () => {
          const repo = getBudgetRepository();
          await repo.saveProvisionPlan(uid, nextPlan);
        },
        rollback: () => {
          set({ provisionPlan: previousPlan });
        },
        friendlyErrorMessage: 'No se pudo guardar la provisión en la nube.',
        setStoreState: set,
      });
    }
  },

  deleteProvisionItem: async (itemId) => {
    const state = get();
    const previousPlan = state.provisionPlan;
    const nextItems = state.provisionPlan.items.filter((i) => i.id !== itemId);
    const nextPlan = recalculateProvisionPlan(nextItems);
    set({ provisionPlan: nextPlan });

    const authUser = state.authUser;
    if (isRealAuthUser(authUser)) {
      const uid = authUser.uid;
      await executeOptimisticCloudWrite({
        uid,
        getCurrentUid: () => get().authUser?.uid,
        operation: {
          type: 'save_provision_plan',
          payload: { plan: nextPlan },
        },
        performCloudWrite: async () => {
          const repo = getBudgetRepository();
          await repo.saveProvisionPlan(uid, nextPlan);
        },
        rollback: () => {
          set({ provisionPlan: previousPlan });
        },
        friendlyErrorMessage: 'No se pudo eliminar la provisión en la nube.',
        setStoreState: set,
      });
    }
  },
};
};

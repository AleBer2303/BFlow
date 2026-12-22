/**
 * src/features/budget/store/slices/createSavingsSlice.ts
 *
 * Savings buckets, opening balances and savings contribution linkages slice.
 */

import {
  ensureStandardSavingsBuckets,
} from '../../../../data/repositories/budgetRepository';
import { toSlugId, type SavingsBucket } from '../../../../domain';
import { executeOptimisticCloudWrite } from '../../../../platform/storage/offlineWriteQueue';
import { withoutPocketsOf } from './createPocketsSlice';
import {
  getBudgetRepository,
  getStoreInitialState,
  isRealAuthUser,
  triggerWidgetSync,
  type SavingsSlice,
  type SliceCreator,
} from './sliceTypes';

export const createSavingsSlice: SliceCreator<SavingsSlice> = (set, get) => {
  const initial = getStoreInitialState();
  return {
    savingsBucketsByMonth: initial.savingsBucketsByMonth,

  updateSavingsOpeningBalance: async (monthKey, bucketId, newBalanceCop, bucketName) => {
    const state = get();
    const previousSavings = state.savingsBucketsByMonth;
    const safeAmount = Math.max(0, Math.round(newBalanceCop));
    const monthBuckets = ensureStandardSavingsBuckets(
      state.savingsBucketsByMonth[monthKey] ?? []
    );
    const targetBucket = monthBuckets.find((b) => b.id === bucketId);
    const resolvedName = bucketName?.trim() || targetBucket?.name || bucketId;
    const nextBuckets = targetBucket
      ? monthBuckets.map((b) =>
          b.id === bucketId
            ? { ...b, name: resolvedName, openingBalance: safeAmount, monthKey }
            : b
        )
      : [
          ...monthBuckets,
          { id: bucketId, name: resolvedName, openingBalance: safeAmount, monthKey },
        ];

    const nextSavingsByMonth: Record<string, SavingsBucket[]> = {
      ...state.savingsBucketsByMonth,
      [monthKey]: nextBuckets,
    };
    for (const [mk, list] of Object.entries(nextSavingsByMonth)) {
      if (mk === monthKey) continue;
      if (!list.some((b) => b.id === bucketId)) continue;
      nextSavingsByMonth[mk] = list.map((b) =>
        b.id === bucketId ? { ...b, name: resolvedName } : b
      );
    }

    set({
      savingsBucketsByMonth: nextSavingsByMonth,
    });
    triggerWidgetSync(get());

    const authUser = state.authUser;
    if (isRealAuthUser(authUser)) {
      const uid = authUser.uid;
      await executeOptimisticCloudWrite({
        uid,
        getCurrentUid: () => get().authUser?.uid,
        operation: {
          type: 'save_savings_bucket',
          payload: {
            bucketId,
            openingBalanceCop: safeAmount,
            monthKey,
            name: resolvedName,
          },
        },
        performCloudWrite: async () => {
          const repo = getBudgetRepository();
          await repo.saveSavingsBucket(
            uid,
            bucketId,
            safeAmount,
            monthKey,
            resolvedName
          );
        },
        rollback: () => {
          set({ savingsBucketsByMonth: previousSavings });
        },
        friendlyErrorMessage: 'No se pudo actualizar el saldo de ahorro en la nube.',
        setStoreState: set,
        onWidgetSync: () => triggerWidgetSync(get()),
      });
    }
  },

  createSavingsBucket: async (monthKey, name, openingBalanceCop) => {
    const state = get();
    const previousSavings = state.savingsBucketsByMonth;
    const trimmedName = name.trim();
    if (!trimmedName) return null;

    const safeAmount = Math.max(0, Math.round(openingBalanceCop));
    const slug = toSlugId(trimmedName);
    const bucketId = `bucket_${slug || 'ahorro'}_${Date.now().toString(36)}`;
    const newBucket: SavingsBucket = {
      id: bucketId,
      name: trimmedName,
      openingBalance: safeAmount,
      monthKey,
    };

    const monthBuckets = ensureStandardSavingsBuckets(
      state.savingsBucketsByMonth[monthKey] ?? []
    );
    const nextBuckets = [...monthBuckets, newBucket];

    set({
      savingsBucketsByMonth: {
        ...state.savingsBucketsByMonth,
        [monthKey]: nextBuckets,
      },
    });
    triggerWidgetSync(get());

    const authUser = state.authUser;
    if (isRealAuthUser(authUser)) {
      const uid = authUser.uid;
      await executeOptimisticCloudWrite({
        uid,
        getCurrentUid: () => get().authUser?.uid,
        operation: {
          type: 'save_savings_bucket',
          payload: {
            bucketId,
            openingBalanceCop: safeAmount,
            monthKey,
            name: trimmedName,
          },
        },
        performCloudWrite: async () => {
          const repo = getBudgetRepository();
          await repo.saveSavingsBucket(
            uid,
            bucketId,
            safeAmount,
            monthKey,
            trimmedName
          );
        },
        rollback: () => {
          set({ savingsBucketsByMonth: previousSavings });
        },
        friendlyErrorMessage: 'No se pudo crear el bolsillo de ahorro en la nube.',
        setStoreState: set,
        onWidgetSync: () => triggerWidgetSync(get()),
      });
    }

    return newBucket;
  },

  deleteSavingsBucket: async (monthKey, bucketId) => {
    const state = get();
    const previousSavings = state.savingsBucketsByMonth;
    const previousConcepts = state.concepts;
    const previousPockets = state.savingsPockets;

    const nextSavingsByMonth: Record<string, SavingsBucket[]> = {};
    for (const [mk, list] of Object.entries(state.savingsBucketsByMonth)) {
      nextSavingsByMonth[mk] = list.filter((b) => b.id !== bucketId);
    }
    if (!nextSavingsByMonth[monthKey]) {
      nextSavingsByMonth[monthKey] = [];
    }

    const nextConcepts = state.concepts.map((c) => {
      if (c.savingsContribution?.bucketId !== bucketId) return c;
      const { savingsContribution: _removed, ...rest } = c;
      return rest;
    });

    set({
      concepts: nextConcepts,
      savingsBucketsByMonth: nextSavingsByMonth,
      savingsPockets: withoutPocketsOf(state.savingsPockets, 'bucket', bucketId),
    });
    triggerWidgetSync(get());

    const authUser = state.authUser;
    if (isRealAuthUser(authUser)) {
      const uid = authUser.uid;
      await executeOptimisticCloudWrite({
        uid,
        getCurrentUid: () => get().authUser?.uid,
        operation: {
          type: 'delete_savings_bucket',
          payload: { bucketId },
        },
        performCloudWrite: async () => {
          const repo = getBudgetRepository();
          await repo.deleteSavingsBucket(uid, bucketId);
        },
        rollback: () => {
          set({
            concepts: previousConcepts,
            savingsBucketsByMonth: previousSavings,
            savingsPockets: previousPockets,
          });
        },
        friendlyErrorMessage: 'No se pudo eliminar el bolsillo de ahorro en la nube.',
        setStoreState: set,
        onWidgetSync: () => triggerWidgetSync(get()),
      });
    }
  },
};
};

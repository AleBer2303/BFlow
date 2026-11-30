/**
 * src/features/budget/store/__tests__/sessionIsolation.test.ts
 *
 * SEC-03 & SEC-05: Tests de integración del store para aislamiento multi-sesión:
 * - Mutación lenta + cierre de sesión (rechazo permanente y timeout)
 * - Mutación lenta + cambio rápido User A -> User B
 * - closeCurrentMonth + cierre de sesión + rechazo permanente
 * - resetFullAccount + cierre de sesión / cambio de cuenta + fallo de red
 * - updateAuthUserProfile + cambio de cuenta + resolución tardía
 * - Revocación pasiva (onAuthStateChanged(null) con prevUser activo vs arranque en frío)
 */

import { FirestoreBudgetRepository } from '../../../../data/repositories/budgetRepository';
import * as widgetSnapshotRepository from '../../../../data/repositories/widgetSnapshotRepository';
import * as accountEmailActions from '../../../../platform/auth/accountEmailActions';
import * as authAdapter from '../../../../platform/auth/authAdapter';
import type { BFlowAuthUser } from '../../../../platform/auth/authAdapter';
import * as accountCache from '../../../../platform/storage/accountCache';
import {
  clearOfflineWriteQueue,
  enqueueOfflineWrite,
  hasPendingOfflineWrites,
} from '../../../../platform/storage/offlineWriteQueue';
import {
  getStorageGeneration,
  persistentStorage,
} from '../../../../platform/storage/persistentStorageAdapter';
import * as widgetAdapter from '../../../../platform/widgets/widgetAdapter';
import { handleAuthStateUpdate } from '../../../auth/sessionLifecycle';
import * as sliceTypes from '../slices/sliceTypes';
import { useBudgetStore } from '../useBudgetStore';

const userA: BFlowAuthUser = {
  uid: 'uid_cloud_test_user_a',
  email: 'user.a@bflow.example',
  displayName: 'Usuario A',
  authProvider: 'password',
  activeMonthKey: '2026-10',
  provider: 'firebase',
};

const userB: BFlowAuthUser = {
  uid: 'uid_cloud_test_user_b',
  email: 'user.b@bflow.example',
  displayName: 'Usuario B',
  authProvider: 'password',
  activeMonthKey: '2026-10',
  provider: 'firebase',
};

describe('Store multi-session isolation (SEC-03 & SEC-05)', () => {
  beforeEach(() => {
    persistentStorage.clear();
    clearOfflineWriteQueue(userA.uid);
    clearOfflineWriteQueue(userB.uid);
    accountCache.clearPersistedAccount(userA.uid);
    accountCache.clearPersistedAccount(userB.uid);
    useBudgetStore.getState().resetToSampleWorkspace();
    useBudgetStore.setState({ authUser: userA });
  });

  afterEach(() => {
    clearOfflineWriteQueue(userA.uid);
    clearOfflineWriteQueue(userB.uid);
    jest.restoreAllMocks();
  });

  it('SEC-03: slow mutation rejected with permission-denied after sign-out does NOT restore entries, syncMessage, or queue', async () => {
    const entry = useBudgetStore.getState().entries[0];
    if (!entry) throw new Error('Expected sample entry');

    let rejectWrite: (err: unknown) => void = () => {};
    jest.spyOn(FirestoreBudgetRepository.prototype, 'saveOrUpdateEntry').mockImplementation(
      () =>
        new Promise<void>((_, reject) => {
          rejectWrite = reject;
        })
    );

    const pendingMutation = useBudgetStore.getState().toggleEntryStatus(entry.id);

    // User A signs out while Firestore write is still in flight
    useBudgetStore.getState().clearWorkspaceSession();
    expect(useBudgetStore.getState().authUser).toBeNull();
    expect(useBudgetStore.getState().entries).toEqual([]);

    const permErr = Object.assign(new Error('Missing or insufficient permissions.'), {
      code: 'permission-denied',
    });
    rejectWrite(permErr);
    await pendingMutation;

    const afterState = useBudgetStore.getState();
    expect(afterState.authUser).toBeNull();
    expect(afterState.entries).toEqual([]);
    expect(afterState.syncMessage).toBe('');
    expect(hasPendingOfflineWrites(userA.uid)).toBe(false);
  });

  it('SEC-03: slow mutation rejected after fast User A -> User B switch does NOT contaminate User B state', async () => {
    const entryA = useBudgetStore.getState().entries[0];
    if (!entryA) throw new Error('Expected sample entry');

    let rejectWrite: (err: unknown) => void = () => {};
    jest.spyOn(FirestoreBudgetRepository.prototype, 'saveOrUpdateEntry').mockImplementation(
      () =>
        new Promise<void>((_, reject) => {
          rejectWrite = reject;
        })
    );

    const pendingMutation = useBudgetStore.getState().toggleEntryStatus(entryA.id);

    // Fast switch to User B with their own clean account data
    useBudgetStore.getState().setAuthUser(userB);
    useBudgetStore.getState().applyFullCloudAccount({
      activeMonthKey: '2026-11',
      availableMonths: ['2026-11'],
      concepts: [],
      entries: [],
      debtsByMonth: { '2026-11': [] },
      debtPayments: [],
      savingsBucketsByMonth: { '2026-11': [] },
      provisionPlan: { items: [], recurringMonthlyTotalCop: 0, totalWithTargetGoalCop: 0 },
      closedSnapshots: {},
      financialAccounts: [],
    });

    const permErr = Object.assign(new Error('Permission denied'), { code: 'permission-denied' });
    rejectWrite(permErr);
    await pendingMutation;

    const stateB = useBudgetStore.getState();
    expect(stateB.authUser?.uid).toBe(userB.uid);
    expect(stateB.activeMonthKey).toBe('2026-11');
    expect(stateB.entries).toEqual([]);
    expect(stateB.syncMessage).toBe('');
  });

  it('SEC-03: slow mutation timing out after sign-out does NOT enqueue into User A offlineWriteQueue', async () => {
    jest.useFakeTimers();
    try {
      const entry = useBudgetStore.getState().entries[0];
      if (!entry) throw new Error('Expected sample entry');

      jest
        .spyOn(FirestoreBudgetRepository.prototype, 'saveOrUpdateEntry')
        .mockImplementation(() => new Promise<void>(() => undefined));

      const pendingMutation = useBudgetStore.getState().toggleEntryStatus(entry.id);

      useBudgetStore.getState().clearWorkspaceSession();
      jest.advanceTimersByTime(4000);
      await pendingMutation;

      expect(hasPendingOfflineWrites(userA.uid)).toBe(false);
      expect(useBudgetStore.getState().pendingOfflineWritesCount).toBe(0);
      expect(useBudgetStore.getState().syncMessage).toBe('');
    } finally {
      jest.useRealTimers();
    }
  });

  it('SEC-03: closeCurrentMonth rollback after sign-out does NOT restore authUser back into workspace', async () => {
    let rejectClose: (err: unknown) => void = () => {};
    jest.spyOn(FirestoreBudgetRepository.prototype, 'persistMonthCloseResult').mockImplementation(
      () =>
        new Promise<void>((_, reject) => {
          rejectClose = reject;
        })
    );

    const pendingClose = useBudgetStore.getState().closeCurrentMonth('2026-10-31T23:59:00.000Z');

    // User signs out while closeCurrentMonth is in flight
    useBudgetStore.getState().clearWorkspaceSession();
    expect(useBudgetStore.getState().authUser).toBeNull();

    rejectClose(
      Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' })
    );
    await pendingClose;

    const afterState = useBudgetStore.getState();
    expect(afterState.authUser).toBeNull();
    expect(afterState.entries).toEqual([]);
    expect(afterState.syncMessage).toBe('');
  });

  it('SEC-03: resetFullAccount network failure after sign-out or user switch does NOT roll back previousState', async () => {
    let rejectReset: (err: unknown) => void = () => {};
    jest.spyOn(FirestoreBudgetRepository.prototype, 'resetFullAccountInCloud').mockImplementation(
      () =>
        new Promise<void>((_, reject) => {
          rejectReset = reject;
        })
    );

    const pendingReset = useBudgetStore.getState().resetFullAccount('2026-11');

    // Switch to User B before cloud reset fails
    useBudgetStore.getState().setAuthUser(userB);
    useBudgetStore.setState({ activeMonthKey: '2026-12', needsOnboarding: false, entries: [] });

    rejectReset(new Error('Network offline'));
    await pendingReset;

    const stateB = useBudgetStore.getState();
    expect(stateB.authUser?.uid).toBe(userB.uid);
    expect(stateB.activeMonthKey).toBe('2026-12');
    expect(stateB.entries).toEqual([]);
    expect(stateB.syncMessage).toBe('');
  });

  it('SEC-03: updateAuthUserProfile late resolution after User A -> User B switch does NOT call syncAuthDisplayName for User A', async () => {
    let resolveSave: () => void = () => {};
    jest.spyOn(FirestoreBudgetRepository.prototype, 'saveUserProfile').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveSave = resolve;
        })
    );
    const syncDisplayNameSpy = jest
      .spyOn(authAdapter, 'syncAuthDisplayName')
      .mockResolvedValue(undefined);

    const pendingUpdate = useBudgetStore
      .getState()
      .updateAuthUserProfile({ displayName: 'Nuevo Nombre A' });

    useBudgetStore.getState().setAuthUser(userB);
    resolveSave();
    await pendingUpdate;

    expect(syncDisplayNameSpy).not.toHaveBeenCalled();
  });

  it('SEC-05: passive session revocation (null with active prevUser) cleans caches, queues, widgets, pendingEmailChange and rotates memoryStore', () => {
    const cancelCloudSpy = jest
      .spyOn(widgetSnapshotRepository, 'cancelCloudWidgetSnapshotWrite')
      .mockImplementation(() => undefined);
    const cancelPendingWidgetSpy = jest
      .spyOn(sliceTypes, 'cancelPendingWidgetSync')
      .mockImplementation(() => undefined);
    const clearWidgetSpy = jest
      .spyOn(widgetAdapter, 'clearWidgetData')
      .mockImplementation(() => undefined);
    const clearPendingEmailSpy = jest
      .spyOn(accountEmailActions, 'clearPendingEmailChange')
      .mockImplementation(() => undefined);

    accountCache.savePersistedAccount(userA.uid, {
      activeMonthKey: '2026-10',
      availableMonths: ['2026-10'],
      concepts: [],
      entries: [],
      debtsByMonth: {},
      debtPayments: [],
      savingsBucketsByMonth: {},
      provisionPlan: { items: [], recurringMonthlyTotalCop: 0, totalWithTargetGoalCop: 0 },
      closedSnapshots: {},
    });
    enqueueOfflineWrite(userA.uid, {
      type: 'delete_concept',
      payload: { conceptId: 'c1' },
    });
    persistentStorage.setItem('sensitive_ram_key', { balance: 1_080_000 });
    const generationBefore = getStorageGeneration();

    handleAuthStateUpdate(null, jest.fn());

    expect(cancelCloudSpy).toHaveBeenCalledTimes(1);
    expect(cancelPendingWidgetSpy).toHaveBeenCalledTimes(1);
    expect(clearWidgetSpy).toHaveBeenCalledTimes(1);
    expect(clearPendingEmailSpy).toHaveBeenCalledTimes(1);
    expect(accountCache.loadPersistedAccount(userA.uid)).toBeNull();
    expect(hasPendingOfflineWrites(userA.uid)).toBe(false);
    expect(getStorageGeneration()).toBe(generationBefore + 1);
    expect(persistentStorage.getItem('sensitive_ram_key')).toBeNull();
    expect(useBudgetStore.getState().authUser).toBeNull();
  });

  it('SEC-05: cold boot with null user (no prevUser) does NOT rotate device secret token', () => {
    useBudgetStore.setState({ authUser: null });
    persistentStorage.setItem('bflow.preferences.amounts_hidden.v1', true);
    const generationBefore = getStorageGeneration();

    handleAuthStateUpdate(null, jest.fn());

    expect(getStorageGeneration()).toBe(generationBefore);
    expect(persistentStorage.getItem<boolean>('bflow.preferences.amounts_hidden.v1')).toBe(true);
  });
});

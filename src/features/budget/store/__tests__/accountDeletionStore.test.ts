/**
 * src/features/budget/store/__tests__/accountDeletionStore.test.ts
 *
 * SEC-04 (Fase 2, ADR 0041):
 * - `deleteUserAccount` cancela temporizadores pendientes, delega la eliminación autenticada
 *   al authAdapter + repositorio, limpia widgets, caché de cuenta, cola offline, sesión y
 *   token secreto del dispositivo, y vacía el workspace.
 * - Si la eliminación autenticada falla, conserva el estado local y propaga el error.
 */

import * as widgetSnapshotRepo from '../../../../data/repositories/widgetSnapshotRepository';
import * as authAdapter from '../../../../platform/auth/authAdapter';
import * as accountCache from '../../../../platform/storage/accountCache';
import * as offlineWriteQueue from '../../../../platform/storage/offlineWriteQueue';
import * as persistentStorageAdapter from '../../../../platform/storage/persistentStorageAdapter';
import { clearWidgetData } from '../../../../platform/widgets';
import { __setBudgetRepositoryForTests } from '../slices/sliceTypes';
import { useBudgetStore } from '../useBudgetStore';

jest.mock('../../../../platform/widgets', () => ({
  ...jest.requireActual('../../../../platform/widgets'),
  clearWidgetData: jest.fn(),
}));

const CLOUD_UID = 'uid_cloud_test_delete_01';

const CLOUD_USER: authAdapter.BFlowAuthUser = {
  uid: CLOUD_UID,
  email: 'delete@bflow.app',
  displayName: 'Usuario Borrar',
  authProvider: 'password',
  emailVerified: true,
  provider: 'firebase',
};

describe('createAuthSlice.deleteUserAccount (SEC-04)', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    (clearWidgetData as jest.Mock).mockClear();
    useBudgetStore.getState().clearWorkspaceSession();
  });

  afterEach(() => {
    __setBudgetRepositoryForTests(null);
  });

  it('cancels timers, deletes cloud & auth, and performs full local cleanup', async () => {
    const deleteAllUserCloudData = jest.fn().mockResolvedValue(undefined);
    __setBudgetRepositoryForTests({ deleteAllUserCloudData } as unknown as never);

    const cancelCloudWidgetSpy = jest.spyOn(
      widgetSnapshotRepo,
      'cancelCloudWidgetSnapshotWrite'
    );
    const cancelPersistedSaveSpy = jest.spyOn(
      accountCache,
      'cancelPendingPersistedAccountSave'
    );
    const clearPersistedSpy = jest.spyOn(accountCache, 'clearPersistedAccount');
    const clearQueueSpy = jest.spyOn(offlineWriteQueue, 'clearOfflineWriteQueue');
    const saveSessionSpy = jest.spyOn(authAdapter, 'savePersistedSession');
    const rotateTokenSpy = jest.spyOn(persistentStorageAdapter, 'rotateDeviceSecretToken');

    const reauthSpy = jest
      .spyOn(authAdapter, 'reauthenticateAndDeleteCurrentUser')
      .mockImplementation(async (opts) => {
        await opts?.deleteCloudData?.(CLOUD_UID);
      });

    useBudgetStore.getState().setAuthUser(CLOUD_USER);
    await useBudgetStore.getState().deleteUserAccount({ currentPassword: 'Password#2026' });

    expect(cancelCloudWidgetSpy).toHaveBeenCalled();
    expect(cancelPersistedSaveSpy).toHaveBeenCalledWith(CLOUD_UID);
    expect(reauthSpy).toHaveBeenCalledWith(
      expect.objectContaining({ currentPassword: 'Password#2026' })
    );
    expect(deleteAllUserCloudData).toHaveBeenCalledWith(CLOUD_UID);
    expect(clearWidgetData).toHaveBeenCalled();
    expect(clearPersistedSpy).toHaveBeenCalledWith(CLOUD_UID);
    expect(clearQueueSpy).toHaveBeenCalledWith(CLOUD_UID);
    expect(saveSessionSpy).toHaveBeenCalledWith(null);
    expect(rotateTokenSpy).toHaveBeenCalled();
    expect(useBudgetStore.getState().authUser).toBeNull();
  });

  it('preserves active workspace session if reauthentication or cloud deletion fails', async () => {
    const rotateTokenSpy = jest.spyOn(persistentStorageAdapter, 'rotateDeviceSecretToken');
    jest
      .spyOn(authAdapter, 'reauthenticateAndDeleteCurrentUser')
      .mockRejectedValue(new Error('La contraseña actual no es correcta.'));

    useBudgetStore.getState().setAuthUser(CLOUD_USER);

    await expect(
      useBudgetStore.getState().deleteUserAccount({ currentPassword: 'wrong' })
    ).rejects.toThrow('La contraseña actual no es correcta.');

    expect(useBudgetStore.getState().authUser?.uid).toBe(CLOUD_UID);
    expect(clearWidgetData).not.toHaveBeenCalled();
    expect(rotateTokenSpy).not.toHaveBeenCalled();
  });

  it('rejects local demo accounts without touching Firebase', async () => {
    const reauthSpy = jest.spyOn(authAdapter, 'reauthenticateAndDeleteCurrentUser');
    useBudgetStore.getState().setAuthUser(authAdapter.DEMO_USER);

    await expect(useBudgetStore.getState().deleteUserAccount()).rejects.toThrow(
      'Esta acción solo está disponible con una cuenta real de BFlow.'
    );
    expect(reauthSpy).not.toHaveBeenCalled();
  });
});

/**
 * Cerrar un mes cuyo saldo de "Ahorros" queda en negativo no debe revertirse (ADR 0044).
 *
 * Antes, el bolsillo del mes siguiente (que abre con ese saldo) no pasaba
 * `serializeSavingsBucketForFirestore`: el `ZodError` se trataba como rechazo permanente, el store
 * deshacía el cierre al instante y mostraba "No se pudo registrar el cierre del mes en la nube.".
 */

import { FirestoreBudgetRepository } from '../../../../data/repositories/budgetRepository';
import type { BFlowAuthUser } from '../../../../platform/auth/authAdapter';
import { clearOfflineWriteQueue } from '../../../../platform/storage/offlineWriteQueue';
import { persistentStorage } from '../../../../platform/storage/persistentStorageAdapter';
import { useBudgetStore } from '../useBudgetStore';

const cloudUser: BFlowAuthUser = {
  uid: 'uid_cloud_test_negative_savings',
  email: 'ahorros@bflow.example',
  displayName: 'Usuario Ahorros',
  authProvider: 'password',
  activeMonthKey: '2026-10',
  provider: 'firebase',
};

type BatchBuilder = (batch: { set: jest.Mock }, updatedAt: string) => void;

describe('closeCurrentMonth con ahorros en negativo', () => {
  beforeEach(() => {
    persistentStorage.clear();
    clearOfflineWriteQueue(cloudUser.uid);
    useBudgetStore.getState().resetToSampleWorkspace();
    useBudgetStore.setState({ authUser: cloudUser });
  });

  afterEach(() => {
    clearOfflineWriteQueue(cloudUser.uid);
    jest.restoreAllMocks();
  });

  it('serializa el lote completo del cierre y no revierte el mes', async () => {
    const state = useBudgetStore.getState();
    const closingMonthKey = state.activeMonthKey;
    const buckets = state.savingsBucketsByMonth[closingMonthKey] ?? [];
    useBudgetStore.setState({
      savingsBucketsByMonth: {
        ...state.savingsBucketsByMonth,
        [closingMonthKey]: [
          ...buckets.filter((b) => b.id !== 'savings'),
          { id: 'savings', name: 'Ahorros', openingBalance: -900_000_000, monthKey: closingMonthKey },
        ],
      },
    });

    const batchSet = jest.fn();
    // Ejecuta el armado real del lote (serializadores incluidos) sin tocar Firestore.
    jest
      .spyOn(
        FirestoreBudgetRepository.prototype as unknown as {
          commitUserDataMutationBatch: (uid: string, build: BatchBuilder) => Promise<string>;
        },
        'commitUserDataMutationBatch'
      )
      .mockImplementation(async (_uid, build) => {
        build({ set: batchSet }, '2026-10-31T23:59:00.000Z');
        return 'rev_test';
      });

    const result = await useBudgetStore.getState().closeCurrentMonth('2026-10-31T23:59:00.000Z');

    const nextSavings = result.nextMonthSavingsBuckets.find((b) => b.id === 'savings');
    expect(nextSavings?.openingBalance).toBeLessThan(0);
    expect(batchSet).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'savings', openingBalance: nextSavings?.openingBalance })
    );

    const after = useBudgetStore.getState();
    expect(after.activeMonthKey).toBe(result.nextMonthKey);
    expect(after.closedSnapshots[closingMonthKey]).toBeDefined();
    expect(after.syncMessage).not.toBe('No se pudo registrar el cierre del mes en la nube.');
  });
});

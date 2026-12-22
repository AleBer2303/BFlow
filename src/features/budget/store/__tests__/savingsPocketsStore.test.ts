/**
 * Yield pockets in the store (ADR 0048): create, edit, movements, cascades with their account or
 * fund, and the rollback / offline queue of their cloud writes.
 */

import { FirestoreBudgetRepository } from '../../../../data/repositories/budgetRepository';
import { DEMO_USER, type BFlowAuthUser } from '../../../../platform/auth/authAdapter';
import {
  cancelPendingPersistedAccountSave,
  clearPersistedAccount,
  flushPendingPersistedAccount,
} from '../../../../platform/storage/accountCache';
import {
  clearOfflineWriteQueue,
  loadOfflineWriteQueue,
} from '../../../../platform/storage/offlineWriteQueue';
import { useBudgetStore, type SavingsPocketInput } from '../useBudgetStore';

const CLOUD_USER: BFlowAuthUser = {
  uid: 'uid_cloud_test_pockets',
  email: 'demo@bflow.example',
  displayName: 'Demo',
  authProvider: 'password',
  provider: 'firebase',
};

const INPUT: SavingsPocketInput = {
  name: '  Cajita viaje ',
  parentType: 'bucket',
  parentId: 'savings',
  openedOn: '2026-10-01',
  openingBalance: 1_000_000,
  priorYield: 0,
  rate: 9.25,
  ratePeriod: 'annual',
};

const store = () => useBudgetStore.getState();
const denied = () => Object.assign(new Error('denied'), { code: 'permission-denied' });
const flushWrites = () => new Promise((resolve) => setTimeout(resolve, 0));

function createPocket(overrides: Partial<SavingsPocketInput> = {}) {
  expect(store().createSavingsPocket({ ...INPUT, ...overrides })).toBeNull();
  const pocket = store().savingsPockets[store().savingsPockets.length - 1];
  if (!pocket) throw new Error('Expected the pocket to be created');
  return pocket;
}

function clearCloudUserStorage() {
  cancelPendingPersistedAccountSave(CLOUD_USER.uid);
  clearPersistedAccount(CLOUD_USER.uid);
  clearOfflineWriteQueue(CLOUD_USER.uid);
}

beforeEach(() => {
  clearCloudUserStorage();
  useBudgetStore.setState({ authUser: DEMO_USER, needsOnboarding: false });
  store().resetToSampleWorkspace();
});

afterEach(() => {
  clearCloudUserStorage();
  jest.restoreAllMocks();
});

describe('store/pockets — local changes', () => {
  it('creates a pocket with a clean name and its first rate from the opening day', () => {
    const pocket = createPocket();
    expect(pocket).toMatchObject({
      name: 'Cajita viaje',
      rates: [{ fromDate: '2026-10-01', rate: 9.25, period: 'annual' }],
      movements: [],
    });
    expect(pocket.id).toMatch(/^pocket_/);
    expect(pocket).not.toHaveProperty('priorYield');
  });

  it('returns the problem and changes nothing when the pocket is not valid', () => {
    expect(store().createSavingsPocket({ ...INPUT, name: ' ' })).toBe('missing_name');
    expect(store().createSavingsPocket({ ...INPUT, rate: 0 })).toBe('invalid_rate');
    expect(store().createSavingsPocket({ ...INPUT, openedOn: '2999-01-01' })).toBe('future_date');
    expect(store().savingsPockets).toEqual([]);
  });

  it('keeps the rate history when only the name changes and adds a rate from its date', () => {
    const { id } = createPocket();
    store().updateSavingsPocket(id, { ...INPUT, name: 'Otra' });
    expect(store().savingsPockets[0]).toMatchObject({ name: 'Otra' });
    expect(store().savingsPockets[0]?.rates).toHaveLength(1);

    store().updateSavingsPocket(id, { ...INPUT, rate: 8, rateFromDate: '2026-10-20' });
    expect(store().savingsPockets[0]?.rates).toEqual([
      { fromDate: '2026-10-01', rate: 9.25, period: 'annual' },
      { fromDate: '2026-10-20', rate: 8, period: 'annual' },
    ]);
  });

  it('moves the first rate with the opening date', () => {
    const { id } = createPocket();
    store().updateSavingsPocket(id, { ...INPUT, rate: 8, rateFromDate: '2026-10-20' });
    const later = { ...INPUT, rate: 8 };

    store().updateSavingsPocket(id, { ...later, openedOn: '2026-10-05' });
    expect(store().savingsPockets[0]?.rates.map((r) => r.fromDate)).toEqual([
      '2026-10-05',
      '2026-10-20',
    ]);
    store().updateSavingsPocket(id, { ...later, openedOn: '2026-10-25' });
    expect(store().savingsPockets[0]?.rates).toEqual([
      { fromDate: '2026-10-25', rate: 8, period: 'annual' },
    ]);
  });

  it('adds, edits and deletes movements, and protects a later withdrawal', () => {
    const { id } = createPocket({ openingBalance: 100_000 });
    const save = store().saveSavingsPocketMovement;
    expect(save(id, { kind: 'deposit', date: '2026-10-05', amount: 500_000 })).toBeNull();
    expect(save(id, { kind: 'withdrawal', date: '2026-10-10', amount: 400_000 })).toBeNull();
    const [deposit, withdrawal] = store().savingsPockets[0]?.movements ?? [];
    if (!deposit || !withdrawal) throw new Error('Expected two movements');

    expect(store().deleteSavingsPocketMovement(id, deposit.id)).toBe('overdrawn');
    expect(save(id, { ...deposit, amount: 100_000 })).toBe('overdrawn');
    expect(store().savingsPockets[0]?.movements).toEqual([deposit, withdrawal]);

    expect(save(id, { ...withdrawal, amount: 50_000 })).toBeNull();
    expect(store().savingsPockets[0]?.movements[1]).toEqual({ ...withdrawal, amount: 50_000 });
    expect(store().deleteSavingsPocketMovement(id, deposit.id)).toBeNull();
    expect(store().savingsPockets[0]?.movements).toHaveLength(1);
    expect(save(id, { kind: 'deposit', date: '2026-10-05', amount: 1e15 })).toBe('invalid_amount');
  });

  it('ignores a pocket that no longer exists', async () => {
    expect(store().updateSavingsPocket('gone', INPUT)).toBeNull();
    expect(
      store().saveSavingsPocketMovement('gone', { kind: 'deposit', date: '2026-10-05', amount: 1 })
    ).toBeNull();
    expect(store().deleteSavingsPocketMovement('gone', 'x')).toBeNull();
    await store().deleteSavingsPocket('gone');
    expect(store().savingsPockets).toEqual([]);
  });

  it('deletes the pockets with their fund or account, and all of them on reset', async () => {
    const account = await store().createFinancialAccount('2026-10', {
      type: 'debit',
      debitKind: 'savings',
      name: 'Ahorros',
      institution: 'Banco',
      openingBalance: 5_000_000,
    });
    if (!account) throw new Error('Expected the account');
    const inFund = createPocket();
    const inAccount = createPocket({ parentType: 'account', parentId: account.id });

    await store().deleteFinancialAccount(account.id);
    expect(store().savingsPockets).toEqual([inFund]);
    expect(inAccount.parentId).toBe(account.id);
    await store().deleteSavingsBucket('2026-10', 'savings');
    expect(store().savingsPockets).toEqual([]);

    createPocket({ parentId: 'reserve' });
    await store().resetFullAccount('2027-01');
    expect(store().savingsPockets).toEqual([]);
  });
});

describe('store/pockets — cloud writes', () => {
  const save = () => jest.spyOn(FirestoreBudgetRepository.prototype, 'saveSavingsPocket');
  const remove = () => jest.spyOn(FirestoreBudgetRepository.prototype, 'deleteSavingsPocket');

  beforeEach(() => {
    store().setAuthUser(CLOUD_USER);
  });

  it('saves the whole pocket and deletes it', async () => {
    const saveSpy = save().mockResolvedValue();
    const removeSpy = remove().mockResolvedValue();
    const pocket = createPocket();
    await flushWrites();
    expect(saveSpy).toHaveBeenCalledWith(CLOUD_USER.uid, pocket);
    await store().deleteSavingsPocket(pocket.id);
    expect(removeSpy).toHaveBeenCalledWith(CLOUD_USER.uid, pocket.id);
    expect(store().savingsPockets).toEqual([]);
  });

  it('rolls back a change and a delete rejected by the cloud', async () => {
    const saveSpy = save().mockResolvedValue();
    const pocket = createPocket();
    await flushWrites();

    saveSpy.mockRejectedValue(denied());
    store().updateSavingsPocket(pocket.id, { ...INPUT, name: 'Otra' });
    await flushWrites();
    expect(store().savingsPockets).toEqual([pocket]);
    expect(store().syncMessage).toContain('cajita');

    remove().mockRejectedValue(denied());
    await store().deleteSavingsPocket(pocket.id);
    expect(store().savingsPockets).toEqual([pocket]);
  });

  it('restores the pockets when the cloud rejects deleting their fund', async () => {
    save().mockResolvedValue();
    const pocket = createPocket();
    jest
      .spyOn(FirestoreBudgetRepository.prototype, 'deleteSavingsBucket')
      .mockRejectedValue(denied());
    await store().deleteSavingsBucket('2026-10', 'savings');
    expect(store().savingsPockets).toEqual([pocket]);
  });

  it('keeps the pocket and queues the write while offline', async () => {
    save().mockRejectedValue(new Error('Firestore write timeout'));
    const pocket = createPocket();
    await flushWrites();
    expect(store().savingsPockets).toEqual([pocket]);
    expect(loadOfflineWriteQueue(CLOUD_USER.uid).map((op) => op.type)).toEqual([
      'save_savings_pocket',
    ]);
  });

  it('restores the pockets from the device cache', async () => {
    save().mockResolvedValue();
    const pocket = createPocket();
    await flushWrites();
    flushPendingPersistedAccount();
    useBudgetStore.setState({ authUser: DEMO_USER, savingsPockets: [] });
    store().setAuthUser(CLOUD_USER);
    expect(store().savingsPockets).toEqual([pocket]);
  });
});

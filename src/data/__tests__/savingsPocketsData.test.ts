/**
 * Data layer of the yield pockets (ADR 0048): Zod mappers, security rules, cascades of both
 * repositories, a denied read before the rules are deployed, and the offline queue.
 */

import { getDocs, writeBatch } from 'firebase/firestore';
import type { SavingsPocket } from '../../domain';
import { isEquivalentCloudAccount } from '../../platform/storage/accountCache';
import {
  clearOfflineWriteQueue,
  drainOfflineWriteQueue,
  enqueueOfflineWrite,
  loadOfflineWriteQueue,
} from '../../platform/storage/offlineWriteQueue';
import {
  parseSavingsPocketFromFirestore,
  serializeSavingsPocketForFirestore,
} from '../mappers/firestoreSchemas';
import {
  FirestoreBudgetRepository,
  InMemoryBudgetRepository,
} from '../repositories/budgetRepository';

jest.mock('firebase/firestore', () => ({
  collection: jest.fn((_db, ...segments: string[]) => ({ path: segments.join('/') })),
  doc: jest.fn((_db, ...segments: string[]) => ({ path: segments.join('/') })),
  query: jest.fn((col: { path: string }, ...constraints: unknown[]) => ({
    path: col.path,
    constraints,
  })),
  where: jest.fn((field: string, op: string, value: unknown) => ({ field, op, value })),
  getDocs: jest.fn(),
  getDoc: jest.fn(),
  writeBatch: jest.fn(),
  deleteField: jest.fn(() => ({ __op: 'deleteField' })),
}));

jest.mock('../firebase/firebaseConfig', () => ({
  getFirebaseDb: jest.fn(() => ({})),
  getFirebaseAuth: jest.fn(() => ({})),
}));

const POCKET: SavingsPocket = {
  id: 'pocket_1',
  name: 'Cajita viaje',
  parentType: 'account',
  parentId: 'acc_1',
  openedOn: '2026-10-01',
  openingBalance: 1_000_000,
  priorYield: 45_000,
  rates: [{ fromDate: '2026-10-01', rate: 9.25, period: 'annual' }],
  movements: [{ id: 'mov_1', kind: 'deposit', date: '2026-10-05', amount: 100_000 }],
};

const uid = 'uid_pockets_data';

describe('data/pockets — Firestore mappers and rules (ADR 0048)', () => {
  it('serializes and parses a valid pocket, stripping undefined fields', () => {
    expect(parseSavingsPocketFromFirestore(serializeSavingsPocketForFirestore(POCKET))).toEqual(
      POCKET
    );
    expect(
      'priorYield' in serializeSavingsPocketForFirestore({ ...POCKET, priorYield: undefined })
    ).toBe(false);
  });

  it.each([
    ['negative balance', { openingBalance: -1 }],
    ['decimal balance', { openingBalance: 1.5 }],
    ['more earlier yield than balance', { priorYield: 1_000_001 }],
    ['unknown parent type', { parentType: 'debt' }],
    ['impossible opening date', { openedOn: '2026-02-30' }],
    ['no rates', { rates: [] }],
    ['rate out of range', { rates: [{ fromDate: '2026-10-01', rate: 101, period: 'annual' }] }],
    ['unknown movement', { movements: [{ ...POCKET.movements[0], kind: 'fee' }] }],
    ['decimal movement', { movements: [{ ...POCKET.movements[0], amount: 0.5 }] }],
  ])('rejects a pocket with %s', (_label, overrides) => {
    expect(() => serializeSavingsPocketForFirestore({ ...POCKET, ...overrides } as never)).toThrow();
  });

  it('declares the collection in firestore.rules with every field the schema writes', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs') as { readFileSync: (p: string, enc: string) => string };
    const rules = fs.readFileSync('firestore.rules', 'utf8');
    const start = rules.indexOf('function isValidSavingsPocket(data, pocketId)');
    const validator = rules.slice(start, rules.indexOf('function isValidDebt(', start));
    expect(rules).toContain('match /savingsPockets/{pocketId}');
    expect(validator).toContain("data.parentType in ['account', 'bucket']");
    expect(validator).toContain('data.rates.size() <= 60');
    expect(validator).toContain('data.movements.size() <= 500');
    for (const field of [...Object.keys(POCKET), 'updatedAt']) {
      expect(validator).toContain(`'${field}'`);
    }
  });
});

describe('data/pockets — FirestoreBudgetRepository', () => {
  let batches: Array<Array<{ kind: string; path: string; data?: unknown }>>;

  function pocketDoc(id: string, parentType: string, parentId: string) {
    return {
      id,
      ref: { path: `users/${uid}/savingsPockets/${id}` },
      data: () => ({ id, parentType, parentId }),
    };
  }

  beforeEach(() => {
    batches = [];
    (writeBatch as jest.Mock).mockImplementation(() => {
      const ops: (typeof batches)[number] = [];
      return {
        set: (ref: { path: string }, data: unknown) => ops.push({ kind: 'set', path: ref.path, data }),
        update: (ref: { path: string }) => ops.push({ kind: 'update', path: ref.path }),
        delete: (ref: { path: string }) => ops.push({ kind: 'delete', path: ref.path }),
        commit: async () => {
          batches.push(ops);
        },
      };
    });
    const docs = [pocketDoc('p_account', 'account', 'same'), pocketDoc('p_fund', 'bucket', 'same')];
    (getDocs as jest.Mock).mockImplementation(async (q: { path: string }) => ({
      docs: q.path.endsWith('/savingsPockets') ? docs : [],
    }));
  });

  it('writes the whole pocket with updatedAt and deletes it', async () => {
    const repo = new FirestoreBudgetRepository();
    await repo.saveSavingsPocket(uid, POCKET);
    await repo.deleteSavingsPocket(uid, POCKET.id);

    const path = `users/${uid}/savingsPockets/${POCKET.id}`;
    expect(batches[0]).toContainEqual({
      kind: 'set',
      path,
      data: { ...POCKET, updatedAt: expect.any(String) },
    });
    expect(batches[1]).toContainEqual({ kind: 'delete', path });
  });

  it('deletes only the pockets of the deleted account or fund, in the same batch', async () => {
    const repo = new FirestoreBudgetRepository();
    await repo.deleteFinancialAccount(uid, 'same');
    await repo.deleteSavingsBucket(uid, 'same');

    const deleted = batches.map((ops) =>
      ops.filter((op) => op.kind === 'delete').map((op) => op.path.split('/').slice(2).join('/'))
    );
    expect(deleted).toEqual([
      ['savingsPockets/p_account', 'financialAccounts/same'],
      ['savingsPockets/p_fund', 'savingsBuckets/same'],
    ]);
  });

  it('still deletes the account while the rules of the collection are not deployed', async () => {
    (getDocs as jest.Mock).mockRejectedValue(
      Object.assign(new Error('denied'), { code: 'permission-denied' })
    );
    await new FirestoreBudgetRepository().deleteFinancialAccount(uid, 'acc_1');
    expect(batches[0]).toContainEqual({
      kind: 'delete',
      path: `users/${uid}/financialAccounts/acc_1`,
    });

    (getDocs as jest.Mock).mockRejectedValue(new Error('offline'));
    await expect(
      new FirestoreBudgetRepository().deleteFinancialAccount(uid, 'acc_1')
    ).rejects.toThrow('offline');
  });
});

describe('data/pockets — in-memory repository, cache and offline queue', () => {
  afterEach(() => {
    clearOfflineWriteQueue(uid);
    jest.restoreAllMocks();
  });

  const pocketsOf = async (repo: InMemoryBudgetRepository) =>
    (await repo.loadFullCloudAccount('local-demo')).savingsPockets;

  it('saves, lists, cascades and clears the pockets', async () => {
    const repo = new InMemoryBudgetRepository();
    const inFund: SavingsPocket = {
      ...POCKET,
      id: 'pocket_2',
      parentType: 'bucket',
      parentId: 'savings',
    };
    await repo.saveSavingsPocket(uid, POCKET);
    await repo.saveSavingsPocket(uid, inFund);
    expect(await pocketsOf(repo)).toEqual([POCKET, inFund]);

    await repo.deleteFinancialAccount(uid, 'acc_1');
    expect(await pocketsOf(repo)).toEqual([inFund]);
    await repo.deleteSavingsBucket(uid, 'savings');
    expect(await pocketsOf(repo)).toEqual([]);

    await repo.saveSavingsPocket(uid, POCKET);
    await repo.deleteSavingsPocket(uid, POCKET.id);
    expect(await pocketsOf(repo)).toEqual([]);

    await repo.saveSavingsPocket(uid, POCKET);
    await repo.resetFullAccountInCloud('local-demo', '2027-01');
    expect(await pocketsOf(repo)).toEqual([]);
  });

  it('merges repeated saves, lets a delete replace them and replays the rest', async () => {
    enqueueOfflineWrite(uid, { type: 'save_savings_pocket', payload: { pocket: POCKET } });
    enqueueOfflineWrite(uid, {
      type: 'save_savings_pocket',
      payload: { pocket: { ...POCKET, name: 'Otra' } },
    });
    expect(loadOfflineWriteQueue(uid)).toHaveLength(1);

    const other = { ...POCKET, id: 'pocket_2' };
    enqueueOfflineWrite(uid, { type: 'save_savings_pocket', payload: { pocket: other } });
    enqueueOfflineWrite(uid, {
      type: 'delete_savings_pocket',
      payload: { pocketId: 'pocket_2' },
    });
    expect(loadOfflineWriteQueue(uid).map((op) => op.type)).toEqual([
      'save_savings_pocket',
      'delete_savings_pocket',
    ]);

    const save = jest
      .spyOn(FirestoreBudgetRepository.prototype, 'saveSavingsPocket')
      .mockResolvedValue();
    const remove = jest
      .spyOn(FirestoreBudgetRepository.prototype, 'deleteSavingsPocket')
      .mockResolvedValue();
    const repo = Object.create(FirestoreBudgetRepository.prototype) as FirestoreBudgetRepository;
    expect(await drainOfflineWriteQueue(uid, repo)).toEqual({
      processed: 2,
      remaining: 0,
      discarded: 0,
    });
    expect(save).toHaveBeenCalledWith(uid, expect.objectContaining({ name: 'Otra' }));
    expect(remove).toHaveBeenCalledWith(uid, 'pocket_2');
  });

  it('treats a cache written before the pockets as equal to one with none', () => {
    const base = {
      activeMonthKey: '2026-10',
      availableMonths: ['2026-10'],
      concepts: [],
      entries: [],
      debtsByMonth: {},
      debtPayments: [],
      savingsBucketsByMonth: {},
      provisionPlan: { items: [], recurringMonthlyTotalCop: 0, totalWithTargetGoalCop: 0 },
      closedSnapshots: {},
    };
    expect(isEquivalentCloudAccount(base, { ...base, savingsPockets: [] })).toBe(true);
    expect(isEquivalentCloudAccount(base, { ...base, savingsPockets: [POCKET] })).toBe(false);
    expect(
      isEquivalentCloudAccount(
        { ...base, savingsPockets: [POCKET] },
        { ...base, savingsPockets: [{ ...POCKET, movements: [] }] }
      )
    ).toBe(false);
  });
});

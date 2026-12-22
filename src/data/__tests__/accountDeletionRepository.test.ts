/**
 * src/data/__tests__/accountDeletionRepository.test.ts
 *
 * SEC-04 (Fase 2, ADR 0041):
 * - `resetFullAccountInCloud` borra las 9 subcolecciones incluyendo `widgetSnapshots`.
 * - `deleteAllUserCloudData` borra las 9 subcolecciones y `users/{uid}` en lotes `writeBatch`
 *   crudos de hasta 450 operaciones (nunca usa `set`/`update` sobre `users/{uid}`).
 * - `InMemoryBudgetRepository.deleteAllUserCloudData` limpia todos los datos y el perfil.
 */

import { getDocs, writeBatch } from 'firebase/firestore';
import {
  FirestoreBudgetRepository,
  InMemoryBudgetRepository,
} from '../repositories/budgetRepository';

jest.mock('firebase/firestore', () => ({
  collection: jest.fn((_db, ...segments: string[]) => ({ path: segments.join('/') })),
  doc: jest.fn((_db, ...segments: string[]) => ({
    path: segments.join('/'),
    id: segments[segments.length - 1],
  })),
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

jest.mock('../../platform/storage/accountCache', () => ({
  ...jest.requireActual('../../platform/storage/accountCache'),
  updatePersistedAccountRevision: jest.fn(),
}));

interface RecordedOp {
  kind: 'set' | 'update' | 'delete';
  path: string;
}

const UID = 'uid_delete_repo';
let collections: Map<string, Array<{ id: string }>>;
let batches: RecordedOp[][];

beforeEach(() => {
  collections = new Map();
  batches = [];
  (getDocs as jest.Mock).mockImplementation(async (q: { path: string }) => {
    const docs = collections.get(q.path) ?? [];
    return {
      docs: docs.map((d) => ({
        id: d.id,
        ref: { path: `${q.path}/${d.id}`, id: d.id },
        data: () => ({}),
      })),
    };
  });
  (writeBatch as jest.Mock).mockImplementation(() => {
    const ops: RecordedOp[] = [];
    return {
      set: (ref: { path: string }) => ops.push({ kind: 'set', path: ref.path }),
      update: (ref: { path: string }) => ops.push({ kind: 'update', path: ref.path }),
      delete: (ref: { path: string }) => ops.push({ kind: 'delete', path: ref.path }),
      commit: async () => {
        batches.push(ops);
      },
    };
  });
});

describe('SEC-04 repository account reset & deletion', () => {
  it('resetFullAccountInCloud deletes widgetSnapshots/current alongside the other 8 subcollections', async () => {
    collections.set(`users/${UID}/concepts`, [{ id: 'c1' }]);
    collections.set(`users/${UID}/widgetSnapshots`, [{ id: 'current' }]);

    const repo = new FirestoreBudgetRepository();
    await repo.resetFullAccountInCloud(UID, '2026-11');

    const deletedPaths = batches.flat().filter((op) => op.kind === 'delete').map((op) => op.path);
    expect(deletedPaths).toContain(`users/${UID}/concepts/c1`);
    expect(deletedPaths).toContain(`users/${UID}/widgetSnapshots/current`);
  });

  it('deleteAllUserCloudData deletes all 10 subcollections and users/{uid} using raw delete batches only', async () => {
    const subcollections = [
      'concepts',
      'entries',
      'debts',
      'debtPayments',
      'savingsBuckets',
      'provisionPlans',
      'monthSnapshots',
      'financialAccounts',
      'savingsPockets',
      'widgetSnapshots',
    ];
    for (const sub of subcollections) {
      collections.set(`users/${UID}/${sub}`, [{ id: `${sub}_doc` }]);
    }

    const repo = new FirestoreBudgetRepository();
    await repo.deleteAllUserCloudData(UID);

    expect(batches).toHaveLength(1);
    const ops = batches[0] ?? [];
    expect(ops.every((op) => op.kind === 'delete')).toBe(true);
    const deletedPaths = ops.map((op) => op.path);
    for (const sub of subcollections) {
      expect(deletedPaths).toContain(`users/${UID}/${sub}/${sub}_doc`);
    }
    expect(deletedPaths).toContain(`users/${UID}`);
  });

  it('deleteAllUserCloudData chunks more than 450 operations without recreating users/{uid}', async () => {
    const manyEntries = Array.from({ length: 500 }, (_, i) => ({ id: `entry_${i}` }));
    collections.set(`users/${UID}/entries`, manyEntries);

    const repo = new FirestoreBudgetRepository();
    await repo.deleteAllUserCloudData(UID);

    expect(batches).toHaveLength(2);
    expect(batches[0]).toHaveLength(450);
    expect(batches[1]).toHaveLength(51);
    expect(batches.flat().every((op) => op.kind === 'delete')).toBe(true);
    expect(batches[1]?.at(-1)?.path).toBe(`users/${UID}`);
  });

  it('deleteAllUserCloudData deletes users/{uid} even when all subcollections are empty', async () => {
    const repo = new FirestoreBudgetRepository();
    await repo.deleteAllUserCloudData(UID);

    expect(batches).toHaveLength(1);
    expect(batches[0]).toEqual([{ kind: 'delete', path: `users/${UID}` }]);
  });

  it('InMemoryBudgetRepository.deleteAllUserCloudData clears all stored user data and profile', async () => {
    const repo = new InMemoryBudgetRepository();
    await repo.saveUserProfile(UID, { displayName: 'Test User', financialGoal: 'Meta' });
    await repo.saveActiveMonthKey(UID, '2026-11');

    await repo.deleteAllUserCloudData(UID);

    expect(repo.getUserProfile(UID)).toBeUndefined();
    const loaded = await repo.loadFullCloudAccount(UID);
    expect(loaded.concepts).toEqual([]);
    expect(loaded.entries).toEqual([]);
  });
});

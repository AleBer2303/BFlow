import type { FullCloudAccountData } from '../../../data/repositories/budgetRepository';
import {
  ACCOUNT_CACHE_MAX_AGE_MS,
  ACCOUNT_CACHE_SCHEMA_VERSION,
  clearPersistedAccount,
  flushPendingPersistedAccount,
  getAccountCacheKey,
  getLegacyAccountCacheKeyV1,
  isCacheFreshWithin24Hours,
  isEquivalentCloudAccount,
  loadPersistedAccount,
  loadPersistedAccountEnvelope,
  savePersistedAccount,
  schedulePersistedAccountSave,
  updatePersistedAccountRevision,
  type PersistedAccountEnvelope,
} from '../accountCache';
import {
  __resetMemoryCacheForTests,
  __setStorageBackendForTests,
  decryptRawStringFromStorage,
  persistentStorage,
  type RawStorageBackend,
} from '../persistentStorageAdapter';
import { isEncryptedStoragePayload } from '../storageCipher';

function createDiskBackend(): {
  backend: RawStorageBackend;
  disk: Map<string, string>;
} {
  const disk = new Map<string, string>();
  return {
    disk,
    backend: {
      getItem: (key) => disk.get(key) ?? null,
      setItem: (key, value) => {
        disk.set(key, value);
      },
      removeItem: (key) => {
        disk.delete(key);
      },
      clear: () => {
        disk.clear();
      },
    },
  };
}

describe('accountCache', () => {
  const uid = 'test-user-offline-123';
  const mockAccount: FullCloudAccountData = {
    activeMonthKey: '2026-10',
    availableMonths: ['2026-10'],
    concepts: [],
    entries: [],
    debtsByMonth: {},
    debtPayments: [],
    savingsBucketsByMonth: {},
    provisionPlan: {
      items: [],
      recurringMonthlyTotalCop: 0,
      totalWithTargetGoalCop: 0,
    },
    closedSnapshots: {},
  };

  let disk: Map<string, string>;

  beforeEach(() => {
    const sim = createDiskBackend();
    disk = sim.disk;
    __setStorageBackendForTests(sim.backend);
    persistentStorage.clear();
  });

  afterEach(() => {
    __setStorageBackendForTests(null);
    persistentStorage.clear();
  });

  it('persists account data inside an AES-256 encrypted versioned envelope and survives resetting the in-memory Map', () => {
    savePersistedAccount(uid, mockAccount, '2026-11-10T15:00:00.000Z');

    const cacheKey = getAccountCacheKey(uid);
    const rawStored = disk.get(cacheKey);
    expect(rawStored).toBeDefined();
    expect(isEncryptedStoragePayload(rawStored!)).toBe(true);
    expect(rawStored).not.toContain('2026-10');

    const decryptedJson = decryptRawStringFromStorage(rawStored!, cacheKey);
    expect(decryptedJson).not.toBeNull();
    const parsedEnvelope = JSON.parse(decryptedJson!) as PersistedAccountEnvelope;
    expect(parsedEnvelope).toEqual({
      schemaVersion: ACCOUNT_CACHE_SCHEMA_VERSION,
      uid,
      savedAt: '2026-11-10T15:00:00.000Z',
      data: mockAccount,
    });

    // Wipe in-memory Map to simulate app restart
    __resetMemoryCacheForTests();

    const loaded = loadPersistedAccount(uid);
    expect(loaded).toEqual(mockAccount);
  });

  it('returns null for missing cache', () => {
    expect(loadPersistedAccount('nonexistent-uid')).toBeNull();
  });

  it('discards legacy v1 format (bare FullCloudAccountData without envelope) and purges the v1 key', () => {
    // Store bare v1 data under both the legacy v1 key and the v2 key
    persistentStorage.setItem(getLegacyAccountCacheKeyV1(uid), mockAccount);
    persistentStorage.setItem(getAccountCacheKey(uid), mockAccount);
    __resetMemoryCacheForTests();

    expect(loadPersistedAccount(uid)).toBeNull();
    expect(disk.has(getLegacyAccountCacheKeyV1(uid))).toBe(false);
    expect(disk.has(getAccountCacheKey(uid))).toBe(false);
  });

  it('discards envelopes with a mismatched schemaVersion and removes the corrupt entry', () => {
    persistentStorage.setItem(getAccountCacheKey(uid), {
      schemaVersion: 1,
      uid,
      savedAt: '2026-11-10T15:00:00.000Z',
      data: mockAccount,
    });
    __resetMemoryCacheForTests();

    expect(loadPersistedAccount(uid)).toBeNull();
    expect(disk.has(getAccountCacheKey(uid))).toBe(false);

    persistentStorage.setItem(getAccountCacheKey(uid), {
      schemaVersion: 999,
      uid,
      savedAt: '2026-11-10T15:00:00.000Z',
      data: mockAccount,
    });
    __resetMemoryCacheForTests();

    expect(loadPersistedAccount(uid)).toBeNull();
    expect(disk.has(getAccountCacheKey(uid))).toBe(false);
  });

  it('discards envelopes whose uid does not match the requested uid', () => {
    persistentStorage.setItem(getAccountCacheKey(uid), {
      schemaVersion: ACCOUNT_CACHE_SCHEMA_VERSION,
      uid: 'different-user-999',
      savedAt: '2026-11-10T15:00:00.000Z',
      data: mockAccount,
    });
    __resetMemoryCacheForTests();

    expect(loadPersistedAccount(uid)).toBeNull();
    expect(disk.has(getAccountCacheKey(uid))).toBe(false);
  });

  it('discards malformed envelopes missing savedAt or valid account data structure', () => {
    persistentStorage.setItem(getAccountCacheKey(uid), {
      schemaVersion: ACCOUNT_CACHE_SCHEMA_VERSION,
      uid,
      savedAt: '',
      data: mockAccount,
    });
    __resetMemoryCacheForTests();
    expect(loadPersistedAccount(uid)).toBeNull();

    persistentStorage.setItem(getAccountCacheKey(uid), {
      schemaVersion: ACCOUNT_CACHE_SCHEMA_VERSION,
      uid,
      savedAt: '2026-11-10T15:00:00.000Z',
      data: { activeMonthKey: '' },
    });
    __resetMemoryCacheForTests();
    expect(loadPersistedAccount(uid)).toBeNull();
  });

  it('clears persisted account data (both v2 and legacy v1 keys)', () => {
    persistentStorage.setItem(getLegacyAccountCacheKeyV1(uid), mockAccount);
    savePersistedAccount(uid, mockAccount);
    __resetMemoryCacheForTests();
    expect(loadPersistedAccount(uid)).not.toBeNull();

    clearPersistedAccount(uid);
    __resetMemoryCacheForTests();
    expect(loadPersistedAccount(uid)).toBeNull();
    expect(disk.has(getAccountCacheKey(uid))).toBe(false);
    expect(disk.has(getLegacyAccountCacheKeyV1(uid))).toBe(false);
  });

  it('correctly compares equivalent and non-equivalent cloud account payloads (R-18)', () => {
    expect(isEquivalentCloudAccount(mockAccount, mockAccount)).toBe(true);
    expect(isEquivalentCloudAccount(mockAccount, { ...mockAccount })).toBe(true);

    // Mismatched monthKey
    expect(isEquivalentCloudAccount(mockAccount, { ...mockAccount, activeMonthKey: '2026-11' })).toBe(false);

    // Mismatched concepts
    const withConcepts: FullCloudAccountData = {
      ...mockAccount,
      concepts: [
        {
          id: 'c1',
          name: 'Sueldo',
          type: 'income',
          group: 'fixed',
          defaultAmount: 5000000,
          recurrence: { kind: 'monthly' },
          allowMultiplePerMonth: false,
          archived: false,
          order: 1,
        },
      ],
    };
    expect(isEquivalentCloudAccount(mockAccount, withConcepts)).toBe(false);
  });

  it('debounces rapid saves and immediately flushes with flushPendingPersistedAccount (R-06)', async () => {
    jest.useFakeTimers();
    try {
      schedulePersistedAccountSave(uid, mockAccount, 200);
      expect(disk.has(getAccountCacheKey(uid))).toBe(false);

      // Fast forward less than delay
      jest.advanceTimersByTime(100);
      expect(disk.has(getAccountCacheKey(uid))).toBe(false);

      // Immediate flush writes right away
      flushPendingPersistedAccount();
      expect(disk.has(getAccountCacheKey(uid))).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('cancels pending debounced saves on clearPersistedAccount', () => {
    jest.useFakeTimers();
    try {
      schedulePersistedAccountSave(uid, mockAccount, 200);
      clearPersistedAccount(uid);

      jest.advanceTimersByTime(300);
      expect(disk.has(getAccountCacheKey(uid))).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('persists dataRevision in the envelope, preserves it across schedulePersistedAccountSave, and updates it via updatePersistedAccountRevision (R-13)', () => {
    savePersistedAccount(uid, mockAccount, '2026-11-10T15:00:00.000Z', 'rev_initial_001');

    const envelope1 = loadPersistedAccountEnvelope(uid);
    expect(envelope1).not.toBeNull();
    expect(envelope1?.dataRevision).toBe('rev_initial_001');

    // Update revision on own write
    updatePersistedAccountRevision(uid, 'rev_after_write_002', '2026-11-10T16:00:00.000Z');
    __resetMemoryCacheForTests();

    const envelope2 = loadPersistedAccountEnvelope(uid);
    expect(envelope2?.dataRevision).toBe('rev_after_write_002');
    expect(envelope2?.savedAt).toBe('2026-11-10T16:00:00.000Z');
    expect(envelope2?.data.dataRevision).toBe('rev_after_write_002');

    // Debounced store save without explicit dataRevision preserves the existing revision
    schedulePersistedAccountSave(uid, { ...mockAccount, activeMonthKey: '2026-11' }, 10);
    flushPendingPersistedAccount();
    __resetMemoryCacheForTests();

    const envelope3 = loadPersistedAccountEnvelope(uid);
    expect(envelope3?.data.activeMonthKey).toBe('2026-11');
    expect(envelope3?.dataRevision).toBe('rev_after_write_002');
  });

  it('validates cache freshness within 24 hours (isCacheFreshWithin24Hours)', () => {
    const nowMs = Date.parse('2026-11-10T20:00:00.000Z');
    const oneHourAgo = new Date(nowMs - 60 * 60 * 1000).toISOString();
    const exactly24hAgo = new Date(nowMs - ACCOUNT_CACHE_MAX_AGE_MS).toISOString();
    const futureTime = new Date(nowMs + 5 * 60 * 1000).toISOString();

    expect(isCacheFreshWithin24Hours(oneHourAgo, nowMs)).toBe(true);
    expect(isCacheFreshWithin24Hours(exactly24hAgo, nowMs)).toBe(false);
    expect(isCacheFreshWithin24Hours(futureTime, nowMs)).toBe(false);
    expect(isCacheFreshWithin24Hours(undefined, nowMs)).toBe(false);
    expect(isCacheFreshWithin24Hours('invalid-date', nowMs)).toBe(false);
  });

  describe('isEquivalentCloudAccount short-circuits (Auditoría, Fase 4)', () => {
    const snapshot = { monthKey: '2026-09' } as unknown as FullCloudAccountData['closedSnapshots'][string];

    it('rejects payloads of a different shape without serializing them', () => {
      const stringify = jest.spyOn(JSON, 'stringify');
      try {
        const cases: FullCloudAccountData[] = [
          { ...mockAccount, availableMonths: ['2026-09', '2026-10'] },
          { ...mockAccount, debtsByMonth: { '2026-10': [] } },
          { ...mockAccount, savingsBucketsByMonth: { '2026-10': [] } },
          { ...mockAccount, closedSnapshots: { '2026-09': snapshot } },
          { ...mockAccount, needsOnboarding: true },
        ];
        for (const other of cases) {
          expect(isEquivalentCloudAccount(mockAccount, other)).toBe(false);
        }
        expect(stringify).not.toHaveBeenCalled();
      } finally {
        stringify.mockRestore();
      }
    });

    it('accepts two payloads of the same shape and the same dataRevision without serializing them', () => {
      const stringify = jest.spyOn(JSON, 'stringify');
      try {
        const a = { ...mockAccount, dataRevision: 'rev_same' };
        const b = { ...mockAccount, availableMonths: ['2026-10'], dataRevision: 'rev_same' };
        expect(isEquivalentCloudAccount(a, b)).toBe(true);
        expect(stringify).not.toHaveBeenCalled();
      } finally {
        stringify.mockRestore();
      }
    });

    it('still compares the content when the revisions differ or are missing', () => {
      const a = { ...mockAccount, dataRevision: 'rev_1' };
      expect(isEquivalentCloudAccount(a, { ...mockAccount, dataRevision: 'rev_2' })).toBe(true);
      expect(
        isEquivalentCloudAccount(a, { ...mockAccount, availableMonths: ['2026-11'], dataRevision: 'rev_2' })
      ).toBe(false);
      expect(isEquivalentCloudAccount(mockAccount, { ...mockAccount, availableMonths: ['2026-11'] })).toBe(
        false
      );
    });

    it('a different shape wins over an equal dataRevision', () => {
      const a = { ...mockAccount, dataRevision: 'rev_same' };
      const b = { ...mockAccount, availableMonths: ['2026-09', '2026-10'], dataRevision: 'rev_same' };
      expect(isEquivalentCloudAccount(a, b)).toBe(false);
    });
  });

  it('keeps the historySyncedAt marker of the last cloud load across saves made from the store (ADR 0028)', () => {
    savePersistedAccount(uid, { ...mockAccount, historySyncedAt: '2026-11-10T15:00:00.000Z' });

    // A store save carries no marker: the stored one stays.
    schedulePersistedAccountSave(uid, { ...mockAccount, activeMonthKey: '2026-11' }, 10);
    flushPendingPersistedAccount();
    __resetMemoryCacheForTests();
    expect(loadPersistedAccount(uid)?.activeMonthKey).toBe('2026-11');
    expect(loadPersistedAccount(uid)?.historySyncedAt).toBe('2026-11-10T15:00:00.000Z');

    // A new cloud load replaces it.
    savePersistedAccount(uid, { ...mockAccount, historySyncedAt: '2026-11-12T09:00:00.000Z' });
    __resetMemoryCacheForTests();
    expect(loadPersistedAccount(uid)?.historySyncedAt).toBe('2026-11-12T09:00:00.000Z');

    // Clearing the account drops it.
    clearPersistedAccount(uid);
    savePersistedAccount(uid, mockAccount);
    expect(loadPersistedAccount(uid)?.historySyncedAt).toBeUndefined();
  });

  it('SEC-03: never inherits pendingSaveEntry.dataRevision across different users', () => {
    jest.useFakeTimers();
    try {
      schedulePersistedAccountSave('uid_user_a', mockAccount, 200, 'rev_user_a');
      schedulePersistedAccountSave('uid_user_b', { ...mockAccount, activeMonthKey: '2026-11' }, 200);
      flushPendingPersistedAccount();
      __resetMemoryCacheForTests();

      const envelopeB = loadPersistedAccountEnvelope('uid_user_b');
      expect(envelopeB?.uid).toBe('uid_user_b');
      expect(envelopeB?.dataRevision).toBeUndefined();
      expect(envelopeB?.data.dataRevision).toBeUndefined();
    } finally {
      clearPersistedAccount('uid_user_a');
      clearPersistedAccount('uid_user_b');
      jest.useRealTimers();
    }
  });
});

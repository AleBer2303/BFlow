import { getDoc, getDocs, writeBatch, type Firestore } from 'firebase/firestore';
import {
  DEFAULT_DEBT_LENDER_FALLBACK,
  reconstructClosedMonthBalances,
} from '../repositories/budgetRepositoryShared';
import { FirestoreBudgetRepository } from '../repositories/budgetRepository';
import {
  conceptSchema,
  debtPaymentSchema,
  debtSchema,
  monthEntrySchema,
  monthSnapshotSchema,
  provisionPlanSchema,
  serializeProvisionPlanForFirestore,
} from '../mappers/firestoreSchemas';
import { buildSampleWorkspace } from '../sample/sampleWorkspace';
import { closeMonthAndRollover } from '../../domain/month-close/monthClose';
import { MAX_SINGLE_MONEY_AMOUNT } from '../../domain/money/money';
import type { ProvisionPlan } from '../../domain/models/types';

jest.mock('firebase/firestore', () => ({
  collection: jest.fn((_db, ...segments: string[]) => ({ path: segments.join('/') })),
  doc: jest.fn((_db, ...segments: string[]) => ({ path: segments.join('/') })),
  query: jest.fn((col: { path: string }) => col),
  where: jest.fn(() => ({})),
  getDoc: jest.fn(),
  getDocs: jest.fn(),
  writeBatch: jest.fn(),
  deleteField: jest.fn(() => ({ __op: 'deleteField' })),
}));
jest.mock('../firebase/firebaseConfig', () => ({ getFirebaseDb: jest.fn(() => ({})) }));
jest.mock('../../platform/storage/accountCache', () => ({
  ...jest.requireActual('../../platform/storage/accountCache'),
  updatePersistedAccountRevision: jest.fn(),
}));

interface RecordedSet {
  path: string;
  data: Record<string, unknown>;
  options: unknown;
}

describe('Phase 5 (SEC-09 / SEC-10): Zod bounds, repository writes, and firestore.rules contract', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('enforces SEC-09 and SEC-10 bounds on Zod schemas and strips legacy totals from provisionPlan', () => {
    const sample = buildSampleWorkspace();

    expect(() =>
      monthEntrySchema.parse({
        ...sample.entries[0]!,
        plannedAmount: MAX_SINGLE_MONEY_AMOUNT + 1,
      })
    ).toThrow(/non-negative safe integer/);

    expect(() =>
      monthEntrySchema.parse({
        ...sample.entries[0]!,
        note: 'x'.repeat(501),
      })
    ).toThrow();

    expect(() =>
      conceptSchema.parse({
        ...sample.concepts[0]!,
        id: 'c'.repeat(121),
      })
    ).toThrow();

    expect(() =>
      conceptSchema.parse({
        ...sample.concepts[0]!,
        order: 10_001,
      })
    ).toThrow();

    expect(() =>
      conceptSchema.parse({
        ...sample.concepts[0]!,
        recurrence: {
          kind: 'specific_months',
          months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 1] as unknown as never,
        },
      })
    ).toThrow();

    expect(() =>
      debtSchema.parse({
        ...sample.debts[0]!,
        id: 'd'.repeat(121),
      })
    ).toThrow();

    expect(() =>
      debtPaymentSchema.parse({
        ...sample.debtPayments[0]!,
        id: 'p'.repeat(286),
      })
    ).toThrow();

    expect(() =>
      provisionPlanSchema.parse({
        ...sample.provisionPlan,
        items: Array.from({ length: 51 }, (_, i) => ({
          ...sample.provisionPlan.items[0]!,
          id: `prov_${i}`,
        })),
      })
    ).toThrow();

    expect(() =>
      provisionPlanSchema.parse({
        ...sample.provisionPlan,
        items: [
          {
            ...sample.provisionPlan.items[0]!,
            periodMonths: 1201,
          },
        ],
      })
    ).toThrow();

    // Aggregate totals in provisionPlan and monthSnapshot allow > MAX_SINGLE_MONEY_AMOUNT within MAX_SAFE_INTEGER
    const planWithAliases: ProvisionPlan = {
      items: [
        {
          id: 'prov_big',
          displayName: 'Provisión alta',
          monthlyAmountCop: MAX_SINGLE_MONEY_AMOUNT,
          monthlyAmount: MAX_SINGLE_MONEY_AMOUNT,
          cycleCostCop: MAX_SINGLE_MONEY_AMOUNT,
          cycleCost: MAX_SINGLE_MONEY_AMOUNT,
          ceilMonthlyCop: MAX_SINGLE_MONEY_AMOUNT,
          ceilMonthly: MAX_SINGLE_MONEY_AMOUNT,
          periodMonths: 1,
          kind: 'recurring_provision',
        },
      ],
      recurringMonthlyTotalCop: MAX_SINGLE_MONEY_AMOUNT + 100,
      recurringMonthlyTotal: MAX_SINGLE_MONEY_AMOUNT + 100,
      totalWithTargetGoalCop: MAX_SINGLE_MONEY_AMOUNT + 200,
      totalWithTargetGoal: MAX_SINGLE_MONEY_AMOUNT + 200,
    };

    const serializedPlan = serializeProvisionPlanForFirestore(planWithAliases);
    expect(serializedPlan).not.toHaveProperty('recurringMonthlyTotal');
    expect(serializedPlan).not.toHaveProperty('totalWithTargetGoal');
    const serializedItem = (serializedPlan.items as Array<Record<string, unknown>>)[0]!;
    expect(serializedItem).not.toHaveProperty('monthlyAmount');
    expect(serializedItem).not.toHaveProperty('cycleCost');
    expect(serializedItem).not.toHaveProperty('ceilMonthly');
    expect(serializedItem).not.toHaveProperty('targetAmount');

    const closed = closeMonthAndRollover({
      closingMonthKey: '2026-10',
      closedAtIso: '2026-11-01T00:00:00.000Z',
      concepts: sample.concepts,
      entries: sample.entries,
      debts: sample.debts,
      debtPayments: sample.debtPayments,
      savingsBuckets: sample.savingsBuckets,
    });
    const signedAndLargeSnapshot = {
      ...closed.snapshot,
      budget: {
        ...closed.snapshot.budget,
        plannedIncome: MAX_SINGLE_MONEY_AMOUNT + 500,
        netCashFlow: -250_000,
        projectedNetFlow: -100_000,
      },
      totalClosingDebt: MAX_SINGLE_MONEY_AMOUNT + 500,
      closingSavings: {
        ...closed.snapshot.closingSavings,
        savingsClosingBalance: -250_000,
        totalClosingSavings: -100_000,
      },
    };
    expect(() => monthSnapshotSchema.parse(signedAndLargeSnapshot)).not.toThrow();
  });

  it('reconstructClosedMonthBalances falls back to non-empty lender when missing in snapshot', () => {
    const sample = buildSampleWorkspace();
    const closed = closeMonthAndRollover({
      closingMonthKey: '2026-10',
      closedAtIso: '2026-11-01T00:00:00.000Z',
      concepts: sample.concepts,
      entries: sample.entries,
      debts: sample.debts,
      debtPayments: sample.debtPayments,
      savingsBuckets: sample.savingsBuckets,
    });
    const snapshotWithoutLender = {
      ...closed.snapshot,
      closingDebts: closed.snapshot.closingDebts.map(({ lender: _lender, ...rest }) => rest),
    };
    const reconstructed = reconstructClosedMonthBalances(
      snapshotWithoutLender,
      sample.concepts,
      sample.entries,
      [],
      sample.savingsBuckets
    );
    expect(reconstructed.debts[0]?.lender).toBe(DEFAULT_DEBT_LENDER_FALLBACK);
    expect(() => debtSchema.parse(reconstructed.debts[0])).not.toThrow();
  });

  it('uses full overwrites without merge:true in saveConcept, saveDebt, saveSavingsBucket, saveProvisionPlan and validates bucket via Zod', async () => {
    const sets: RecordedSet[] = [];
    (writeBatch as jest.Mock).mockImplementation(() => ({
      set: (ref: { path: string }, data: Record<string, unknown>, options?: unknown) =>
        sets.push({ path: ref.path, data, options }),
      delete: jest.fn(),
      commit: async () => {},
    }));

    const repo = new FirestoreBudgetRepository({} as Firestore);
    const sample = buildSampleWorkspace();

    await repo.saveConcept('uid_1', sample.concepts[0]!);
    await repo.saveDebt('uid_1', sample.debts[0]!);
    await repo.saveSavingsBucket('uid_1', 'reserve', 500_000, '2026-10', 'Reserva');
    await repo.saveProvisionPlan('uid_1', sample.provisionPlan);

    const subcollectionSets = sets.filter((s) => s.path !== 'users/uid_1');
    expect(subcollectionSets).toHaveLength(4);
    for (const op of subcollectionSets) {
      expect(op.options).toBeUndefined();
    }

    // saveSavingsBucket rejects oversized amounts via serializeSavingsBucketForFirestore
    await expect(
      repo.saveSavingsBucket('uid_1', 'reserve', MAX_SINGLE_MONEY_AMOUNT + 1, '2026-10', 'Reserva')
    ).rejects.toThrow(/non-negative safe integer/);
  });

  it('handles malformed documents in toggleEntryCompletion, addMonthEntry, and deleteOrResetEntry without throwing raw ZodError', async () => {
    const sets: RecordedSet[] = [];
    (writeBatch as jest.Mock).mockImplementation(() => ({
      set: (ref: { path: string }, data: Record<string, unknown>, options?: unknown) =>
        sets.push({ path: ref.path, data, options }),
      delete: jest.fn(),
      commit: async () => {},
    }));

    const sample = buildSampleWorkspace();
    const repo = new FirestoreBudgetRepository({} as Firestore);

    // 1. toggleEntryCompletion with invalid entry throws controlled Error (not ZodError)
    (getDoc as jest.Mock).mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ id: 'bad_entry', plannedAmount: -5 }),
    });
    await expect(repo.toggleEntryCompletion('uid_1', 'bad_entry', '2026-10')).rejects.toThrow(
      /invalid data/
    );

    // 2. deleteOrResetEntry with malformed entry returns cleanly without throwing ZodError
    (getDoc as jest.Mock).mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ id: 'bad_entry', plannedAmount: -5 }),
    });
    await expect(repo.deleteOrResetEntry('uid_1', 'bad_entry')).resolves.toBeUndefined();

    // 3. addMonthEntry skips malformed docs in entries and concepts collections
    (getDocs as jest.Mock)
      .mockResolvedValueOnce({
        docs: [
          { data: () => ({ id: 'corrupt_entry', plannedAmount: 'NaN' }) },
          { data: () => sample.entries[0] },
        ],
      })
      .mockResolvedValueOnce({
        docs: [
          { data: () => ({ id: 'corrupt_concept', defaultAmount: -1 }) },
          ...sample.concepts.map((c) => ({ data: () => c })),
        ],
      });

    const created = await repo.addMonthEntry('uid_1', {
      monthKey: '2026-10',
      conceptId: 'exp_other',
      actualAmount: 25_000,
      completedAt: '2026-10-15',
    });
    expect(created.conceptId).toBe('exp_other');
    expect(created.actualAmount).toBe(25_000);
  });

  it('verifies firestore.rules contains all SEC-09 and SEC-10 hardening rules with ADR 0039 deferred', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs') as { readFileSync: (p: string, enc: string) => string };
    const rules = fs.readFileSync('firestore.rules', 'utf8');

    // ADR 0039 deferred: isOwner remains simple uid check
    expect(rules).toContain('return isAuthenticated() && request.auth.uid == uid;');
    expect(rules).not.toContain('isVerifiedOrExempt');

    // Integer caps
    expect(rules).toContain('val is int && val >= 0 && val <= 9999999999999;');
    expect(rules).toContain('function isNonNegativeTotalInt(val)');
    expect(rules).toContain('function isSignedSafeInt(val)');

    // CompletedAt regex and ID length caps
    expect(rules).toContain('function isOptionalIsoDate(data, field)');
    expect(rules).toContain("isOptionalIsoDate(data, 'completedAt')");
    expect(rules).toContain('isNonEmptyString(data.id, 120)');
    expect(rules).toContain('isNonEmptyString(data.id, 160)');
    expect(rules).toContain('isNonEmptyString(data.id, 285)');

    // Recurrence, provisionPlans, monthSnapshots, widgetSnapshots
    expect(rules).toContain("planId in ['default', 'moto_ideal']");
    expect(rules).toContain('function isValidProvisionItem(item)');
    expect(rules).toContain('function isValidSnapshotBudget(budget, expectedMonthKey)');
    expect(rules).toContain('function isValidSnapshotChecklist(checklist, expectedMonthKey)');
    expect(rules).toContain('function isValidSnapshotClosingDebt(item)');
    expect(rules).toContain('function isValidSnapshotClosingSavings(closingSavings)');
    expect(rules).toMatch(/data\.schemaVersion is int &&\s+data\.schemaVersion == 2/);
  });
});

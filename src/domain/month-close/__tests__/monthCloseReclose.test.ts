/**
 * ADR 0045: closing again a reopened month whose next month already exists keeps that month as
 * it is (a deleted movement stays deleted, its own debts and buckets stay) and only rolls the
 * opening balances again.
 */

import {
  closeMonthAndRollover,
  type Concept,
  type Debt,
  type MonthEntry,
  type SavingsBucket,
} from '../../index';

const concepts: Concept[] = [
  {
    id: 'exp_netflix',
    name: 'Netflix',
    type: 'expense',
    group: 'fixed',
    defaultAmount: 40_000,
    allowMultiplePerMonth: false,
    recurrence: { kind: 'monthly' },
    archived: false,
    order: 1,
  },
  {
    id: 'exp_rent',
    name: 'Arriendo',
    type: 'expense',
    group: 'fixed',
    defaultAmount: 1_000_000,
    allowMultiplePerMonth: false,
    recurrence: { kind: 'monthly' },
    archived: false,
    order: 2,
  },
];

function entry(monthKey: string, conceptId: string, overrides: Partial<MonthEntry> = {}): MonthEntry {
  const concept = concepts.find((c) => c.id === conceptId)!;
  return {
    id: `${monthKey}_${conceptId}`,
    monthKey,
    conceptId,
    conceptName: concept.name,
    type: concept.type,
    group: concept.group,
    plannedAmount: concept.defaultAmount,
    actualAmount: concept.defaultAmount,
    status: 'pending',
    ...overrides,
  };
}

const octoberDebt: Debt = {
  id: 'debt_car',
  groupKey: 'PERSONAL',
  name: 'Carro',
  lender: 'Banco',
  openingBalance: 5_000_000,
  monthKey: '2026-10',
};

const octoberBuckets: SavingsBucket[] = [{ id: 'reserve', name: 'Fondo de Reserva', openingBalance: 300_000 }];

describe('domain/month-close — closing a reopened month again (ADR 0045)', () => {
  // November already exists: Netflix was deleted there, and Arriendo was paid with a card.
  const entries: MonthEntry[] = [
    entry('2026-10', 'exp_netflix', { status: 'completed', completedAt: '2026-10-02' }),
    entry('2026-10', 'exp_rent', { status: 'completed', completedAt: '2026-10-01' }),
    entry('2026-11', 'exp_rent', { accountId: 'acc_visa', accountRole: 'purchase', actualAmount: 1_100_000 }),
  ];
  const novemberDebts: Debt[] = [
    { ...octoberDebt, openingBalance: 4_000_000, monthKey: '2026-11' },
    { id: 'debt_phone', groupKey: 'PERSONAL', name: 'Celular', lender: 'Tienda', openingBalance: 900_000, monthKey: '2026-11' },
  ];
  const novemberBuckets: SavingsBucket[] = [
    { id: 'reserve', name: 'Fondo de Reserva', openingBalance: 1 },
    { id: 'bucket_trip', name: 'Viaje', openingBalance: 50_000, monthKey: '2026-11' },
  ];

  const result = closeMonthAndRollover({
    closingMonthKey: '2026-10',
    closedAtIso: '2026-12-04T10:00:00.000Z',
    concepts,
    entries,
    debts: [octoberDebt],
    savingsBuckets: octoberBuckets,
    existingNextMonth: { debts: novemberDebts, savingsBuckets: novemberBuckets },
  });

  it('keeps the next month movements exactly as they are', () => {
    expect(result.nextMonthKey).toBe('2026-11');
    expect(result.nextMonthEntries).toEqual([entries[2]]);
    expect(result.nextMonthEntries.some((e) => e.conceptId === 'exp_netflix')).toBe(false);
  });

  it('rolls the balances of the closed month and keeps what was created in the next one', () => {
    const car = result.nextMonthDebts.find((d) => d.id === 'debt_car');
    expect(car?.openingBalance).toBe(5_000_000);
    expect(result.nextMonthDebts.find((d) => d.id === 'debt_phone')).toMatchObject({
      openingBalance: 900_000,
      monthKey: '2026-11',
    });
    expect(result.nextMonthSavingsBuckets.find((b) => b.id === 'reserve')?.openingBalance).toBe(300_000);
    expect(result.nextMonthSavingsBuckets.find((b) => b.id === 'bucket_trip')?.openingBalance).toBe(50_000);
  });

  it('still plans the next month when it does not exist yet', () => {
    const firstClose = closeMonthAndRollover({
      closingMonthKey: '2026-10',
      closedAtIso: '2026-12-04T10:00:00.000Z',
      concepts,
      entries: entries.slice(0, 2),
      debts: [octoberDebt],
      savingsBuckets: octoberBuckets,
    });
    expect(firstClose.nextMonthEntries.map((e) => e.id).sort()).toEqual([
      '2026-11_exp_netflix',
      '2026-11_exp_rent',
    ]);
    expect(firstClose.nextMonthDebts.map((d) => d.id)).toEqual(['debt_car']);
  });

  it('plans the next month with the cards of the closed month (ADR 0045 §2.8)', () => {
    const linked = closeMonthAndRollover({
      closingMonthKey: '2026-10',
      closedAtIso: '2026-12-04T10:00:00.000Z',
      concepts,
      entries: [
        entry('2026-10', 'exp_netflix', { accountId: 'acc_visa', accountRole: 'purchase' }),
        entry('2026-10', 'exp_rent', { status: 'completed', completedAt: '2026-10-01' }),
      ],
      debts: [octoberDebt],
      savingsBuckets: octoberBuckets,
    });
    const byId = new Map(linked.nextMonthEntries.map((e) => [e.id, e]));
    expect(byId.get('2026-11_exp_netflix')).toMatchObject({
      accountId: 'acc_visa',
      accountRole: 'purchase',
      status: 'pending',
    });
    expect(byId.get('2026-11_exp_rent')).not.toHaveProperty('accountId');
  });
});

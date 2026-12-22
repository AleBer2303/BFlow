/**
 * Yield pockets ("cajitas", ADR 0048): daily compound yield, movements, corrections, validation
 * and the yield layer over accounts, funds, charts and the monthly curve.
 */

import { buildSampleWorkspace } from '../../../data/sample/sampleWorkspace';
import { calculateFinancialAccountsSummary } from '../../accounts/financialAccounts';
import { buildMonthlyHistory } from '../../analytics/chartSeries';
import { calculateMonthlyBudgetSummary } from '../../budget/budgetCalculator';
import { calculateDebtsSummary } from '../../debts/debtCalculator';
import type {
  FinancialAccount,
  SavingsBucket,
  SavingsPocket,
  SavingsPocketMovement,
} from '../../models/types';
import { MAX_SINGLE_MONEY_AMOUNT } from '../../money/money';
import { closeMonthAndRollover } from '../../month-close/monthClose';
import { buildMonthlyCurve } from '../../overview/monthlyCurve';
import { calculateMonthlySavingsSummary } from '../savingsCalculator';
import {
  addDaysToIsoDate,
  buildPocketDailyYields,
  buildPocketLedger,
  buildPocketMonthlyYields,
  calculatePocketBalanceOn,
  calculatePocketTotalsByParent,
  calculatePocketYieldUntil,
  calculateSavingsPocketSummary,
  equivalentPocketRate,
  estimatePocketYield,
  findSavingsPocketIssue,
  MAX_POCKET_MOVEMENTS,
  MAX_POCKET_RATES,
  resolvePocketCutoffDate,
  withPocketRate,
  withPocketYieldInAccounts,
  withPocketYieldInSavings,
} from '../savingsPockets';

function pocketWith(overrides: Partial<SavingsPocket> = {}): SavingsPocket {
  return {
    id: 'pocket_1',
    name: 'Cajita viaje',
    parentType: 'bucket',
    parentId: 'savings',
    openedOn: '2026-10-01',
    openingBalance: 1_000_000,
    rates: [{ fromDate: '2026-10-01', rate: 10, period: 'annual' }],
    movements: [],
    ...overrides,
  };
}

function movement(
  kind: SavingsPocketMovement['kind'],
  date: string,
  amount: number,
  id = `${kind}_${date}`
): SavingsPocketMovement {
  return { id, kind, date, amount };
}

/** Reference: one multiplication per day, without closed form. */
function compoundDayByDay(balance: number, annualRate: number, days: number): number {
  let current = balance;
  for (let day = 0; day < days; day += 1) current *= Math.pow(1 + annualRate / 100, 1 / 365);
  return Math.floor(current + 1e-6);
}

describe('domain/savings/pockets — daily yield', () => {
  it('earns nothing on the opening day and the first yield is credited the next day', () => {
    const pocket = pocketWith();
    expect(calculatePocketBalanceOn(pocket, '2026-09-30')).toBeNull();
    expect(calculatePocketYieldUntil(pocket, '2026-09-30')).toBe(0);
    expect(calculatePocketBalanceOn(pocket, '2026-10-01')).toBe(1_000_000);
    // 1.000.000 * (1.10^(1/365) - 1) = 261,157...
    expect(calculatePocketYieldUntil(pocket, '2026-10-02')).toBe(261);
  });

  it('compounds to exactly the effective annual rate after 365 days', () => {
    expect(calculatePocketYieldUntil(pocketWith(), '2027-10-01')).toBe(100_000);
  });

  it('compounds an effective monthly rate to its twelve-month equivalent', () => {
    const pocket = pocketWith({ rates: [{ fromDate: '2026-10-01', rate: 1, period: 'monthly' }] });
    // 1,01^12 - 1 = 12,6825 %
    expect(calculatePocketYieldUntil(pocket, '2027-10-01')).toBe(126_825);
  });

  it('matches a day-by-day calculation', () => {
    for (const days of [1, 7, 30, 90, 364]) {
      const date = addDaysToIsoDate('2026-10-01', days);
      expect(calculatePocketBalanceOn(pocketWith(), date)).toBe(
        compoundDayByDay(1_000_000, 10, days)
      );
    }
  });

  it('applies a rate change from its date without touching what was already earned', () => {
    const base = pocketWith();
    const changed = pocketWith({
      rates: withPocketRate(
        base.rates,
        { fromDate: '2026-10-16', rate: 5, period: 'annual' },
        base.openedOn
      ),
    });
    expect(changed.rates).toHaveLength(2);
    expect(calculatePocketYieldUntil(changed, '2026-10-16')).toBe(
      calculatePocketYieldUntil(base, '2026-10-16')
    );
    expect(calculatePocketYieldUntil(changed, '2026-10-31')).toBeLessThan(
      calculatePocketYieldUntil(base, '2026-10-31')
    );
  });

  it('replaces the later rates, or the whole history from the opening date', () => {
    const rates = [
      { fromDate: '2026-10-01', rate: 10, period: 'annual' as const },
      { fromDate: '2026-10-20', rate: 8, period: 'annual' as const },
    ];
    const next = { fromDate: '2026-10-10', rate: 9, period: 'annual' as const };
    expect(withPocketRate(rates, next, '2026-10-01').map((r) => r.rate)).toEqual([10, 9]);
    expect(withPocketRate(rates, { ...next, fromDate: '2026-09-01' }, '2026-10-01')).toEqual([
      { fromDate: '2026-10-01', rate: 9, period: 'annual' },
    ]);
  });

  it('converts an effective rate between annual and monthly', () => {
    expect(equivalentPocketRate(10.2, 'annual')).toBe(0.81);
    expect(equivalentPocketRate(1, 'monthly')).toBe(12.68);
    expect(equivalentPocketRate(10.2, 'monthly')).toBe(220.76);
  });

  it('accepts a monthly rate above 6 %', () => {
    const pocket = pocketWith({ rates: [{ fromDate: '2026-10-01', rate: 10.2, period: 'monthly' }] });
    expect(findSavingsPocketIssue(pocket, '2026-10-31')).toBeNull();
  });

  it('estimates the yield of a balance before the pocket exists', () => {
    expect(estimatePocketYield(1_000_000, 10, 'annual', 1)).toBe(261);
    expect(estimatePocketYield(1_000_000, 10, 'annual', 365)).toBe(100_000);
    expect(estimatePocketYield(0, 10, 'annual', 30)).toBe(0);
  });

  it('never grows past the largest amount the app accepts', () => {
    const pocket = pocketWith({ openingBalance: MAX_SINGLE_MONEY_AMOUNT });
    expect(calculatePocketBalanceOn(pocket, '2030-10-01')).toBe(MAX_SINGLE_MONEY_AMOUNT);
  });

  it('rejects an invalid date when moving days', () => {
    expect(addDaysToIsoDate('2026-12-31', 1)).toBe('2027-01-01');
    expect(() => addDaysToIsoDate('2026-02-30', 1)).toThrow(RangeError);
  });
});

describe('domain/savings/pockets — movements', () => {
  const pocket = pocketWith({
    movements: [
      movement('withdrawal', '2026-10-21', 200_000),
      movement('deposit', '2026-10-11', 500_000),
    ],
  });

  it('counts deposits and withdrawals as money moved, never as yield', () => {
    const summary = calculateSavingsPocketSummary(pocket, '2026-10', '2026-10-21');
    expect(summary?.contributed).toBe(1_300_000);
    expect(summary?.balance).toBe(1_300_000 + (summary?.trackedYield ?? 0));
    expect(summary?.trackedYield).toBeGreaterThan(0);
  });

  it('earns on the day balance after its movements', () => {
    const before = calculatePocketYieldUntil(pocket, '2026-10-11');
    const nextDay = calculatePocketYieldUntil(pocket, '2026-10-12');
    // 1.502.6xx at the daily rate, not 1.002.6xx.
    expect(nextDay - before).toBeGreaterThanOrEqual(392);
    expect(nextDay - before).toBeLessThanOrEqual(393);
  });

  it('takes the balance of the bank and counts the difference as yield', () => {
    const checked = pocketWith({ movements: [movement('balance_check', '2026-10-11', 1_004_000)] });
    expect(calculatePocketBalanceOn(checked, '2026-10-11')).toBe(1_004_000);
    expect(calculatePocketYieldUntil(checked, '2026-10-11')).toBe(4_000);

    const [row] = buildPocketLedger(checked, '2026-10-31');
    const calculated = calculatePocketBalanceOn(pocketWith(), '2026-10-11') ?? 0;
    expect(row).toMatchObject({ balanceAfter: 1_004_000, yieldAdjustment: 1_004_000 - calculated });
  });

  it('keeps the order of registration within a day', () => {
    const sameDay = pocketWith({
      movements: [
        movement('balance_check', '2026-10-05', 1_001_000),
        movement('deposit', '2026-10-05', 100_000),
      ],
    });
    expect(calculatePocketBalanceOn(sameDay, '2026-10-05')).toBe(1_101_000);
    expect(calculatePocketYieldUntil(sameDay, '2026-10-05')).toBe(1_000);
  });

  it('keeps the yield after withdrawing everything', () => {
    const balance = calculatePocketBalanceOn(pocketWith(), '2026-10-31') ?? 0;
    const emptied = pocketWith({ movements: [movement('withdrawal', '2026-10-31', balance)] });
    expect(findSavingsPocketIssue(emptied, '2026-12-01')).toBeNull();
    expect(calculatePocketBalanceOn(emptied, '2026-12-01')).toBe(0);
    expect(calculatePocketYieldUntil(emptied, '2026-12-01')).toBe(balance - 1_000_000);
    expect(calculateSavingsPocketSummary(emptied, '2026-12', '2026-12-01')?.dailyYield).toBe(0);
  });

  it('lists the movements newest first and only up to the date', () => {
    expect(buildPocketLedger(pocket, '2026-10-31').map((r) => r.movement.kind)).toEqual([
      'withdrawal',
      'deposit',
    ]);
    expect(buildPocketLedger(pocket, '2026-10-15')).toHaveLength(1);
    expect(buildPocketLedger(pocket, '2026-10-31')[0]).not.toHaveProperty('yieldAdjustment');
  });
});

describe('domain/savings/pockets — summary and history', () => {
  it('returns null before the pocket exists', () => {
    expect(calculateSavingsPocketSummary(pocketWith(), '2026-09', '2026-10-20')).toBeNull();
  });

  it('sees a past month on its last day and the current one today', () => {
    expect(resolvePocketCutoffDate('2026-10', '2026-12-22')).toBe('2026-10-31');
    expect(resolvePocketCutoffDate('2026-12', '2026-12-22')).toBe('2026-12-22');
    expect(resolvePocketCutoffDate('2027-02', '2026-12-22')).toBe('2026-12-22');
    expect(calculateSavingsPocketSummary(pocketWith(), '2026-10', '2026-12-22')?.asOfDate).toBe(
      '2026-10-31'
    );
  });

  it('adds the earlier yield only to the accumulated figure', () => {
    const pocket = pocketWith({ priorYield: 45_000 });
    const summary = calculateSavingsPocketSummary(pocket, '2026-10', '2026-10-02');
    expect(summary).toMatchObject({
      balance: 1_000_261,
      contributed: 955_000,
      trackedYield: 261,
      yieldThisMonth: 261,
      accumulatedYield: 45_261,
      dailyYield: 261,
    });
  });

  it('splits the accumulated yield in months and days that add up', () => {
    const pocket = pocketWith({ movements: [movement('deposit', '2026-11-10', 300_000)] });
    const total = calculatePocketYieldUntil(pocket, '2026-12-22');

    const months = buildPocketMonthlyYields(pocket, '2026-12-22', 12);
    expect(months.map((p) => p.key)).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(months.reduce((sum, p) => sum + p.amount, 0)).toBe(total);
    expect(months[2]?.accumulated).toBe(total);
    expect(months[2]?.amount).toBe(
      calculateSavingsPocketSummary(pocket, '2026-12', '2026-12-22')?.yieldThisMonth
    );

    const days = buildPocketDailyYields(pocket, '2026-12-22', 400);
    expect(days[0]).toEqual({ key: '2026-10-01', amount: 0, accumulated: 0 });
    expect(days.reduce((sum, p) => sum + p.amount, 0)).toBe(total);
    expect(buildPocketDailyYields(pocket, '2026-12-22', 14)).toHaveLength(14);
  });
});

describe('domain/savings/pockets — validation', () => {
  const TODAY = '2026-10-31';

  it('accepts a valid pocket', () => {
    expect(findSavingsPocketIssue(pocketWith({ openingBalance: 0 }), TODAY)).toBeNull();
  });

  it.each<[string, Partial<SavingsPocket>, string]>([
    ['no name', { name: '  ' }, 'missing_name'],
    ['no parent', { parentId: '' }, 'missing_parent'],
    ['an impossible opening date', { openedOn: '2026-02-30' }, 'invalid_date'],
    ['a future opening date', { openedOn: '2026-11-01' }, 'future_date'],
    ['a decimal balance', { openingBalance: 10.5 }, 'invalid_amount'],
    ['a negative earlier yield', { priorYield: -1 }, 'invalid_amount'],
    ['more earlier yield than balance', { priorYield: 1_000_001 }, 'prior_yield_above_balance'],
    ['no rate', { rates: [] }, 'invalid_rate'],
    [
      'a rate of zero',
      { rates: [{ fromDate: '2026-10-01', rate: 0, period: 'annual' }] },
      'invalid_rate',
    ],
    [
      'a rate above 100 %',
      { rates: [{ fromDate: '2026-10-01', rate: 100.1, period: 'monthly' }] },
      'invalid_rate',
    ],
    [
      'an invalid rate date',
      { rates: [{ fromDate: 'x', rate: 1, period: 'monthly' }] },
      'invalid_date',
    ],
    [
      'a future rate',
      { rates: [{ fromDate: '2026-11-01', rate: 1, period: 'monthly' }] },
      'future_date',
    ],
    ['an invalid movement date', { movements: [movement('deposit', 'x', 1)] }, 'invalid_date'],
    ['a future movement', { movements: [movement('deposit', '2026-11-01', 1)] }, 'future_date'],
    [
      'a movement before the opening',
      { movements: [movement('deposit', '2026-09-30', 1)] },
      'before_opening',
    ],
    ['an empty deposit', { movements: [movement('deposit', '2026-10-05', 0)] }, 'invalid_amount'],
    [
      'a withdrawal above the balance',
      { movements: [movement('withdrawal', '2026-10-05', 2_000_000)] },
      'overdrawn',
    ],
    [
      'a balance above the limit',
      { movements: [movement('deposit', '2026-10-05', MAX_SINGLE_MONEY_AMOUNT)] },
      'invalid_amount',
    ],
    [
      'too many movements',
      {
        movements: Array.from({ length: MAX_POCKET_MOVEMENTS + 1 }, (_, i) =>
          movement('deposit', '2026-10-05', 1, `m${i}`)
        ),
      },
      'too_many_records',
    ],
    [
      'too many rates',
      {
        rates: Array.from({ length: MAX_POCKET_RATES + 1 }, () => ({
          fromDate: '2026-10-01',
          rate: 1,
          period: 'annual' as const,
        })),
      },
      'too_many_records',
    ],
  ])('rejects %s', (_label, overrides, issue) => {
    expect(findSavingsPocketIssue(pocketWith(overrides), TODAY)).toBe(issue);
  });

  it('finds a withdrawal left without money although a later deposit covers it', () => {
    const pocket = pocketWith({
      movements: [
        movement('withdrawal', '2026-10-05', 1_500_000),
        movement('deposit', '2026-10-10', 2_000_000),
      ],
    });
    expect(findSavingsPocketIssue(pocket, TODAY)).toBe('overdrawn');
  });

  it('accepts a pocket the bank shows empty', () => {
    const pocket = pocketWith({ movements: [movement('balance_check', '2026-10-05', 0)] });
    expect(findSavingsPocketIssue(pocket, TODAY)).toBeNull();
  });
});

describe('domain/savings/pockets — yield layer', () => {
  const sample = buildSampleWorkspace();
  const MONTH = '2026-10';
  const TODAY = '2026-10-27';
  const budget = calculateMonthlyBudgetSummary(sample.entries, MONTH);
  const CUSTOM: SavingsBucket = {
    id: 'bucket_viaje',
    name: 'Viaje',
    openingBalance: 800_000,
  } as SavingsBucket;
  const buckets = [...sample.savingsBuckets, CUSTOM];
  const base = calculateMonthlySavingsSummary(
    buckets,
    sample.concepts,
    sample.entries,
    budget,
    MONTH
  );
  const reserveId = base.reserve.bucketId;
  const pockets = [
    pocketWith({ id: 'p_reserve', parentId: reserveId }),
    pocketWith({ id: 'p_savings', parentId: 'savings' }),
    pocketWith({ id: 'p_custom', parentId: CUSTOM.id }),
    pocketWith({ id: 'p_account', parentType: 'account', parentId: 'acc_1' }),
    pocketWith({ id: 'p_unborn', openedOn: '2026-12-01' }),
  ];
  const yieldEach = calculatePocketYieldUntil(pocketWith(), TODAY);

  it('adds only the yield to each fund and to the totals', () => {
    const totals = calculatePocketTotalsByParent(pockets, 'bucket', MONTH, TODAY);
    const layered = withPocketYieldInSavings(base, totals);

    expect(yieldEach).toBeGreaterThan(0);
    expect(layered.reserve.currentBalance).toBe(base.reserve.currentBalance + yieldEach);
    expect(layered.savings.currentBalance).toBe(base.savings.currentBalance + yieldEach);
    expect(layered.savings.projectedFullMonthBalance).toBe(
      base.savings.projectedFullMonthBalance + yieldEach
    );
    expect(layered.customBuckets[0]?.currentBalance).toBe(800_000 + yieldEach);
    expect(layered.totalCurrentSavings).toBe(base.totalCurrentSavings + 3 * yieldEach);
    expect(layered.totalProjectedAfterPendingExpenses).toBe(
      base.totalProjectedAfterPendingExpenses + 3 * yieldEach
    );
    expect(layered.savings.pockets?.pocketsBalance).toBe(1_000_000 + yieldEach);
    // Opening balances and the cash flow stay as they were.
    expect(layered.reserve.openingBalance).toBe(base.reserve.openingBalance);
    expect(layered.savings.netCashFlowContribution).toBe(base.savings.netCashFlowContribution);
  });

  it('returns the same summary without pockets, and ignores a fund that does not exist', () => {
    expect(withPocketYieldInSavings(base, new Map())).toBe(base);
    expect(calculatePocketTotalsByParent(undefined, 'bucket', MONTH, TODAY).size).toBe(0);
    const orphan = calculatePocketTotalsByParent(
      [pocketWith({ parentId: 'gone' })],
      'bucket',
      MONTH,
      TODAY
    );
    expect(withPocketYieldInSavings(base, orphan).totalCurrentSavings).toBe(
      base.totalCurrentSavings
    );
  });

  it('adds the earlier yield of an account to its opening and this month to its closing', () => {
    const account: FinancialAccount = {
      id: 'acc_1',
      type: 'debit',
      debitKind: 'savings',
      name: 'Ahorros',
      institution: 'Banco',
      openingBalance: 5_000_000,
      openingMonthKey: '2026-10',
    };
    const other: FinancialAccount = { ...account, id: 'acc_2' };
    const pocket = pocketWith({ parentType: 'account', parentId: 'acc_1' });
    const accountPockets = [pocket, { ...pocket, id: 'pocket_2' }];
    const summary = calculateFinancialAccountsSummary([account, other], [], '2026-11', '2026-11-20');
    const totals = calculatePocketTotalsByParent(accountPockets, 'account', '2026-11', '2026-11-20');
    const layered = withPocketYieldInAccounts(summary, totals);

    const untilOctober = 2 * calculatePocketYieldUntil(pocket, '2026-10-31');
    const untilToday = 2 * calculatePocketYieldUntil(pocket, '2026-11-20');
    expect(layered.accounts[0]).toMatchObject({
      openingBalance: 5_000_000 + untilOctober,
      closingBalance: 5_000_000 + untilToday,
      pockets: {
        trackedYield: untilToday,
        yieldThisMonth: untilToday - untilOctober,
        pocketsBalance: 2_000_000 + untilToday,
      },
    });
    expect(layered.accounts[1]).toBe(summary.accounts[1]);
    expect(layered.debit.closingBalance).toBe(10_000_000 + untilToday);
    expect(layered.debit.paidThisMonth).toBe(0);
    expect(withPocketYieldInAccounts(summary, new Map())).toBe(summary);
  });

  it('reports no yield for a month that has not started', () => {
    const totals = calculatePocketTotalsByParent([pocketWith()], 'bucket', '2026-12', TODAY);
    expect(totals.get('savings')).toMatchObject({ trackedYield: yieldEach, yieldThisMonth: 0 });
  });

  it('adds the yield to open and closed months of the charts, without changing the snapshot', () => {
    const closed = closeMonthAndRollover({
      closingMonthKey: MONTH,
      closedAtIso: '2026-10-31T23:00:00.000Z',
      concepts: sample.concepts,
      entries: sample.entries,
      debts: sample.debts,
      debtPayments: sample.debtPayments,
      savingsBuckets: buckets,
    });
    const input = {
      monthKeys: [MONTH, '2026-11'],
      activeMonthKey: '2026-11',
      concepts: sample.concepts,
      entries: sample.entries,
      debtsByMonth: { [MONTH]: sample.debts, '2026-11': sample.debts },
      debtPayments: sample.debtPayments,
      savingsBucketsByMonth: { [MONTH]: buckets, '2026-11': buckets },
      closedSnapshots: { [MONTH]: closed.snapshot },
      todayIso: '2026-11-20',
    } as unknown as Parameters<typeof buildMonthlyHistory>[0];

    const plain = buildMonthlyHistory(input);
    const layered = buildMonthlyHistory({ ...input, savingsPockets: pockets });
    const october = calculatePocketYieldUntil(pocketWith(), '2026-10-31');
    const november = calculatePocketYieldUntil(pocketWith(), '2026-11-20');
    [october, november].forEach((earned, index) => {
      const before = plain[index];
      const after = layered[index];
      if (!before || !after) throw new Error('Expected both months');
      expect(after.totalSavings).toBe(before.totalSavings + 3 * earned);
      expect(after.reserveBalance).toBe(before.reserveBalance + earned);
      expect(after.savingsBalance).toBe(before.savingsBalance + earned);
      expect(after.otherSavingsBalance).toBe(before.otherSavingsBalance + earned);
      expect(after.netCashFlow).toBe(before.netCashFlow);
      const stacked = after.savingsBuckets.reduce((sum, bucket) => sum + bucket.balance, 0);
      expect(stacked).toBe(after.totalSavings);
    });
  });

  it('makes the savings curve end at the total that includes the yield', () => {
    const savings = withPocketYieldInSavings(
      base,
      calculatePocketTotalsByParent(pockets, 'bucket', MONTH, TODAY)
    );
    const input = {
      monthKey: MONTH,
      todayIso: TODAY,
      entries: sample.entries,
      concepts: sample.concepts,
      debtPayments: sample.debtPayments,
      budget,
      debts: calculateDebtsSummary(sample.debts, sample.entries, MONTH, sample.debtPayments),
    } as unknown as Omit<Parameters<typeof buildMonthlyCurve>[0], 'savings'>;
    const curve = buildMonthlyCurve({ ...input, savings, savingsPockets: pockets });
    const plain = buildMonthlyCurve({ ...input, savings: base });
    // Same opening value; every day closes higher by what the three funds' pockets earned.
    const earnedUntil = (day: number): number =>
      3 * calculatePocketYieldUntil(pocketWith(), addDaysToIsoDate('2026-09-30', day));
    expect(curve.series.savings.values).toEqual(
      plain.series.savings.values.map((value, day) => value + earnedUntil(day))
    );
    expect(curve.series.savings.values[curve.cutoffDay]).toBe(savings.totalCurrentSavings);
    expect(curve.series.flow).toEqual(plain.series.flow);
  });
});

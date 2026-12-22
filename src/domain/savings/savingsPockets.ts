/**
 * src/domain/savings/savingsPockets.ts
 *
 * Yield pockets ("cajitas", ADR 0048). Pure functions: a pocket stores its opening balance, its
 * rates and its movements, and every figure is derived from them.
 *
 * - The pocket is part of its parent (a savings account or fund): moving money in or out does not
 *   change the parent's total, only the yield does.
 * - The yield compounds daily: what a day earns is credited the next day. Fractions are kept
 *   while calculating and dropped only in the balance, so every figure is a safe integer and the
 *   daily yields always add up to the accumulated one.
 * - The yield is a layer on top of the parent's own balance. It never enters the month close, the
 *   snapshots or the cash flow, so correcting an old rate cannot leave a closed month out of date.
 */

import type { FinancialAccountsSummary } from '../accounts/financialAccounts';
import {
  addMonthsToMonthKey,
  assertValidMonthKey,
  isValidIsoDate,
  resolveIsoDateInMonth,
  toAppIsoDate,
} from '../date/monthKey';
import type {
  SavingsPocket,
  SavingsPocketMovement,
  SavingsPocketParentType,
  SavingsPocketRate,
  SavingsPocketRatePeriod,
} from '../models/types';
import {
  assertSafeMoneyInteger,
  isValidSingleMoneyAmount,
  MAX_SINGLE_MONEY_AMOUNT,
  sumMoneyIntegers,
} from '../money/money';
import type { MonthlySavingsSummary } from './savingsCalculator';

export const MAX_POCKET_MOVEMENTS = 500;
export const MAX_POCKET_RATES = 60;
/** Highest rate accepted, annual or monthly. */
export const MAX_POCKET_RATE = 100;

const DAYS_PER_YEAR = 365;
const MONTHS_PER_YEAR = 12;
const MS_PER_DAY = 86_400_000;
/** Hides the error of floating point: 999.9999999 is 1000. */
const FRACTION_TOLERANCE = 1e-6;

// ---------------------------------------------------------------------------
// Dates and rates
// ---------------------------------------------------------------------------

function toDayNumber(isoDate: string): number {
  return Date.parse(`${isoDate}T00:00:00Z`) / MS_PER_DAY;
}

export function addDaysToIsoDate(isoDate: string, days: number): string {
  if (!isValidIsoDate(isoDate)) {
    throw new RangeError(`Invalid ISO date "${isoDate}" (expected YYYY-MM-DD)`);
  }
  return new Date((toDayNumber(isoDate) + days) * MS_PER_DAY).toISOString().slice(0, 10);
}

function lastDateOfMonth(monthKey: string): string {
  return resolveIsoDateInMonth(monthKey, 31);
}

/** The day a month is seen on: its last day, or today while it has not ended. */
export function resolvePocketCutoffDate(monthKey: string, todayIso: string): string {
  const monthEnd = lastDateOfMonth(monthKey);
  return monthEnd < todayIso ? monthEnd : todayIso;
}

export function isValidPocketRate(rate: number): boolean {
  return Number.isFinite(rate) && rate > 0 && rate <= MAX_POCKET_RATE;
}

/** Same effective rate in the other period, in percent with two decimals: 10,2 % E.A. is 0,81 % monthly. */
export function equivalentPocketRate(rate: number, period: SavingsPocketRatePeriod): number {
  const exponent = period === 'annual' ? 1 / MONTHS_PER_YEAR : MONTHS_PER_YEAR;
  return Math.round((Math.pow(1 + rate / 100, exponent) - 1) * 10_000) / 100;
}

/** Daily growth factor equivalent to an effective annual or monthly rate. */
function dailyFactor({ rate, period }: SavingsPocketRate): number {
  const periodsPerYear = period === 'annual' ? 1 : MONTHS_PER_YEAR;
  return Math.pow(1 + rate / 100, periodsPerYear / DAYS_PER_YEAR);
}

/** What `balance` earns in `days` days at a rate, before opening the pocket. */
export function estimatePocketYield(
  balance: number,
  rate: number,
  period: SavingsPocketRatePeriod,
  days: number
): number {
  const factor = dailyFactor({ fromDate: '', rate, period });
  return Math.round(balance * (Math.pow(factor, days) - 1));
}

function rateOn(rates: readonly SavingsPocketRate[], isoDate: string): SavingsPocketRate | undefined {
  let current = rates[0];
  for (const rate of rates) {
    if (rate.fromDate <= isoDate) current = rate;
  }
  return current;
}

/**
 * New rate from `next.fromDate` on: the earlier ones stay, so the yield already earned does not
 * change. From the opening date (or before it) the new rate replaces the whole history.
 */
export function withPocketRate(
  rates: readonly SavingsPocketRate[],
  next: SavingsPocketRate,
  openedOn: string
): SavingsPocketRate[] {
  if (next.fromDate <= openedOn) return [{ ...next, fromDate: openedOn }];
  return [...rates.filter((rate) => rate.fromDate < next.fromDate), next];
}

// ---------------------------------------------------------------------------
// Ledger
// ---------------------------------------------------------------------------

export interface SavingsPocketLedgerRow {
  movement: SavingsPocketMovement;
  /** Balance right after the movement. */
  balanceAfter: number;
  /** `balance_check` only: what the correction added to (or took from) the yield. */
  yieldAdjustment?: number;
}

interface PocketState {
  exactBalance: number;
  /** Money put in minus money taken out, opening balance included. */
  netContributed: number;
}

function toWholeBalance(exactBalance: number): number {
  return Math.floor(exactBalance + FRACTION_TOLERANCE);
}

/** Movements up to `untilIso` by date; within a day, in the order they were registered. */
function sortedMovements(pocket: SavingsPocket, untilIso: string): SavingsPocketMovement[] {
  return pocket.movements
    .filter((movement) => movement.date <= untilIso)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Runs the pocket day by day in closed form (one step per rate change or movement). */
function runPocket(
  pocket: SavingsPocket,
  untilIso: string,
  onMovement?: (movement: SavingsPocketMovement, before: number, after: number) => void
): PocketState | null {
  if (untilIso < pocket.openedOn) return null;

  let exactBalance = pocket.openingBalance;
  let netContributed = pocket.openingBalance;
  let cursor = pocket.openedOn;

  const accrueUntil = (isoDate: string): void => {
    while (cursor < isoDate) {
      const rate = rateOn(pocket.rates, cursor);
      const nextChange = pocket.rates.find((r) => r.fromDate > cursor)?.fromDate;
      const stop = nextChange && nextChange < isoDate ? nextChange : isoDate;
      if (rate && exactBalance > 0) {
        const days = toDayNumber(stop) - toDayNumber(cursor);
        exactBalance = Math.min(
          exactBalance * Math.pow(dailyFactor(rate), days),
          MAX_SINGLE_MONEY_AMOUNT
        );
      }
      cursor = stop;
    }
  };

  for (const movement of sortedMovements(pocket, untilIso)) {
    accrueUntil(movement.date);
    const before = exactBalance;
    if (movement.kind === 'balance_check') {
      exactBalance = movement.amount;
    } else {
      const signedAmount = movement.kind === 'deposit' ? movement.amount : -movement.amount;
      exactBalance += signedAmount;
      netContributed += signedAmount;
    }
    onMovement?.(movement, before, exactBalance);
  }
  accrueUntil(untilIso);
  return { exactBalance, netContributed };
}

/** Yield earned since `openedOn`, credited up to `isoDate`; 0 before the pocket exists. */
export function calculatePocketYieldUntil(pocket: SavingsPocket, isoDate: string): number {
  const state = runPocket(pocket, isoDate);
  return state ? toWholeBalance(state.exactBalance) - state.netContributed : 0;
}

/** Balance at the end of `isoDate`, or null before the pocket exists. */
export function calculatePocketBalanceOn(pocket: SavingsPocket, isoDate: string): number | null {
  const state = runPocket(pocket, isoDate);
  return state ? toWholeBalance(state.exactBalance) : null;
}

/** Every movement up to `untilIso`, newest first, with the balance it left. */
export function buildPocketLedger(
  pocket: SavingsPocket,
  untilIso: string
): SavingsPocketLedgerRow[] {
  const rows: SavingsPocketLedgerRow[] = [];
  runPocket(pocket, untilIso, (movement, before, after) => {
    rows.push({
      movement,
      balanceAfter: toWholeBalance(after),
      ...(movement.kind === 'balance_check'
        ? { yieldAdjustment: toWholeBalance(after) - toWholeBalance(before) }
        : {}),
    });
  });
  return rows.reverse();
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export type SavingsPocketIssue =
  | 'missing_name'
  | 'missing_parent'
  | 'invalid_date'
  | 'future_date'
  | 'before_opening'
  | 'invalid_amount'
  | 'prior_yield_above_balance'
  | 'invalid_rate'
  | 'too_many_records'
  | 'overdrawn';

/** First problem that makes a pocket impossible, or null when it can be saved. */
export function findSavingsPocketIssue(
  pocket: SavingsPocket,
  todayIso: string
): SavingsPocketIssue | null {
  if (!pocket.name.trim()) return 'missing_name';
  if (!pocket.parentId) return 'missing_parent';
  if (!isValidIsoDate(pocket.openedOn)) return 'invalid_date';
  if (pocket.openedOn > todayIso) return 'future_date';
  if (!isValidSingleMoneyAmount(pocket.openingBalance, { allowZero: true })) return 'invalid_amount';
  const priorYield = pocket.priorYield ?? 0;
  if (!isValidSingleMoneyAmount(priorYield, { allowZero: true })) return 'invalid_amount';
  if (priorYield > pocket.openingBalance) return 'prior_yield_above_balance';

  if (pocket.rates.length === 0) return 'invalid_rate';
  if (pocket.rates.length > MAX_POCKET_RATES || pocket.movements.length > MAX_POCKET_MOVEMENTS) {
    return 'too_many_records';
  }
  for (const rate of pocket.rates) {
    if (!isValidPocketRate(rate.rate)) return 'invalid_rate';
    if (!isValidIsoDate(rate.fromDate)) return 'invalid_date';
    if (rate.fromDate > todayIso) return 'future_date';
  }

  for (const movement of pocket.movements) {
    if (!isValidIsoDate(movement.date)) return 'invalid_date';
    if (movement.date > todayIso) return 'future_date';
    if (movement.date < pocket.openedOn) return 'before_opening';
    const allowZero = movement.kind === 'balance_check';
    if (!isValidSingleMoneyAmount(movement.amount, { allowZero })) return 'invalid_amount';
  }

  let isOverdrawn = false;
  let exceedsLimit = false;
  runPocket(pocket, todayIso, (_movement, _before, after) => {
    if (after < -FRACTION_TOLERANCE) isOverdrawn = true;
    if (after > MAX_SINGLE_MONEY_AMOUNT) exceedsLimit = true;
  });
  if (isOverdrawn) return 'overdrawn';
  return exceedsLimit ? 'invalid_amount' : null;
}

// ---------------------------------------------------------------------------
// Summaries
// ---------------------------------------------------------------------------

export interface SavingsPocketSummary {
  pocketId: string;
  name: string;
  parentType: SavingsPocketParentType;
  parentId: string;
  /** Day the figures are for: today, or the last day of a month that already ended. */
  asOfDate: string;
  balance: number;
  /** Money put in minus money taken out, without the yield earned before `openedOn`. */
  contributed: number;
  /** What the balance earns in one day at the current rate. */
  dailyYield: number;
  yieldThisMonth: number;
  /** Every yield, the one earned before `openedOn` included. */
  accumulatedYield: number;
  /** Yield since `openedOn`: what the pocket adds to its parent's balance. */
  trackedYield: number;
  currentRate: SavingsPocketRate | null;
}

/** The pocket as seen in `monthKey`, or null when it did not exist yet. */
export function calculateSavingsPocketSummary(
  pocket: SavingsPocket,
  monthKey: string,
  todayIso: string = toAppIsoDate()
): SavingsPocketSummary | null {
  assertValidMonthKey(monthKey);
  const asOfDate = resolvePocketCutoffDate(monthKey, todayIso);
  const state = runPocket(pocket, asOfDate);
  if (!state) return null;

  const balance = assertSafeMoneyInteger(toWholeBalance(state.exactBalance), 'pocket balance');
  const trackedYield = balance - state.netContributed;
  const priorYield = pocket.priorYield ?? 0;
  const currentRate = rateOn(pocket.rates, asOfDate) ?? null;
  const previousMonthEnd = addDaysToIsoDate(`${asOfDate.slice(0, 7)}-01`, -1);

  return {
    pocketId: pocket.id,
    name: pocket.name,
    parentType: pocket.parentType,
    parentId: pocket.parentId,
    asOfDate,
    balance,
    contributed: state.netContributed - priorYield,
    dailyYield: currentRate
      ? Math.round(Math.max(0, state.exactBalance) * (dailyFactor(currentRate) - 1))
      : 0,
    yieldThisMonth: trackedYield - calculatePocketYieldUntil(pocket, previousMonthEnd),
    accumulatedYield: trackedYield + priorYield,
    trackedYield,
    currentRate,
  };
}

export interface PocketYieldPoint {
  /** `YYYY-MM-DD` or `YYYY-MM`. */
  key: string;
  amount: number;
  /** Every yield up to then, the one earned before `openedOn` included. */
  accumulated: number;
}

function toYieldPoint(
  pocket: SavingsPocket,
  key: string,
  fromIso: string,
  untilIso: string
): PocketYieldPoint {
  const yieldUntil = calculatePocketYieldUntil(pocket, untilIso);
  return {
    key,
    amount: yieldUntil - calculatePocketYieldUntil(pocket, fromIso),
    accumulated: yieldUntil + (pocket.priorYield ?? 0),
  };
}

/** Yield credited on each of the last `days` days up to `endIso`, from the opening day on. */
export function buildPocketDailyYields(
  pocket: SavingsPocket,
  endIso: string,
  days: number
): PocketYieldPoint[] {
  const points: PocketYieldPoint[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = addDaysToIsoDate(endIso, -offset);
    if (date < pocket.openedOn) continue;
    points.push(toYieldPoint(pocket, date, addDaysToIsoDate(date, -1), date));
  }
  return points;
}

/** Yield credited in each of the last `months` months up to the month of `endIso`. */
export function buildPocketMonthlyYields(
  pocket: SavingsPocket,
  endIso: string,
  months: number
): PocketYieldPoint[] {
  const endMonthKey = endIso.slice(0, 7);
  const points: PocketYieldPoint[] = [];
  for (let offset = months - 1; offset >= 0; offset -= 1) {
    const monthKey = addMonthsToMonthKey(endMonthKey, -offset);
    if (monthKey < pocket.openedOn.slice(0, 7)) continue;
    points.push(
      toYieldPoint(
        pocket,
        monthKey,
        addDaysToIsoDate(`${monthKey}-01`, -1),
        resolvePocketCutoffDate(monthKey, endIso)
      )
    );
  }
  return points;
}

// ---------------------------------------------------------------------------
// Yield layer over the parents
// ---------------------------------------------------------------------------

/** What the pockets of one savings account or fund add to it in a month. */
export interface PocketParentTotals {
  /** Yield credited since each pocket opened: what the parent's balance grows by. */
  trackedYield: number;
  yieldThisMonth: number;
  /** Part of the parent's balance that is inside its pockets. */
  pocketsBalance: number;
}

export type PocketTotalsByParent = ReadonlyMap<string, PocketParentTotals>;

/** Totals per parent id of the pockets linked to a savings account or to a fund. */
export function calculatePocketTotalsByParent(
  pockets: readonly SavingsPocket[] | undefined,
  parentType: SavingsPocketParentType,
  monthKey: string,
  todayIso: string = toAppIsoDate()
): PocketTotalsByParent {
  const totals = new Map<string, PocketParentTotals>();
  for (const pocket of pockets ?? []) {
    if (pocket.parentType !== parentType) continue;
    const summary = calculateSavingsPocketSummary(pocket, monthKey, todayIso);
    if (!summary) continue;
    const current = totals.get(pocket.parentId);
    const previousMonthEnd = addDaysToIsoDate(`${monthKey}-01`, -1);
    const openingYield = calculatePocketYieldUntil(
      pocket,
      previousMonthEnd < todayIso ? previousMonthEnd : todayIso
    );
    totals.set(pocket.parentId, {
      trackedYield: (current?.trackedYield ?? 0) + summary.trackedYield,
      yieldThisMonth: (current?.yieldThisMonth ?? 0) + summary.trackedYield - openingYield,
      pocketsBalance: (current?.pocketsBalance ?? 0) + summary.balance,
    });
  }
  return totals;
}

/** Adds the yield of their pockets to the funds and to the savings totals. */
export function withPocketYieldInSavings(
  summary: MonthlySavingsSummary,
  totals: PocketTotalsByParent
): MonthlySavingsSummary {
  if (totals.size === 0) return summary;
  let addedYield = 0;
  const take = (bucketId: string, exists: boolean): PocketParentTotals | undefined => {
    const found = exists ? totals.get(bucketId) : undefined;
    addedYield += found?.trackedYield ?? 0;
    return found;
  };

  const reserveTotals = take(summary.reserve.bucketId, summary.hasReserveBucket);
  const savingsTotals = take('savings', summary.hasSavingsBucket);
  const reserve = reserveTotals
    ? {
        ...summary.reserve,
        currentBalance: summary.reserve.currentBalance + reserveTotals.trackedYield,
        projectedBalanceIfAllPaid:
          summary.reserve.projectedBalanceIfAllPaid + reserveTotals.trackedYield,
        pockets: reserveTotals,
      }
    : summary.reserve;
  const savings = savingsTotals
    ? {
        ...summary.savings,
        currentBalance: summary.savings.currentBalance + savingsTotals.trackedYield,
        projectedAfterPendingExpenses:
          summary.savings.projectedAfterPendingExpenses + savingsTotals.trackedYield,
        projectedFullMonthBalance:
          summary.savings.projectedFullMonthBalance + savingsTotals.trackedYield,
        pockets: savingsTotals,
      }
    : summary.savings;
  const customBuckets = summary.customBuckets.map((bucket) => {
    const bucketTotals = take(bucket.bucketId, true);
    return bucketTotals
      ? {
          ...bucket,
          currentBalance: bucket.currentBalance + bucketTotals.trackedYield,
          projectedBalanceIfAllPaid: bucket.projectedBalanceIfAllPaid + bucketTotals.trackedYield,
          pockets: bucketTotals,
        }
      : bucket;
  });

  return {
    ...summary,
    reserve,
    savings,
    customBuckets,
    totalCurrentSavings: sumMoneyIntegers([summary.totalCurrentSavings, addedYield]),
    totalProjectedAfterPendingExpenses: sumMoneyIntegers([
      summary.totalProjectedAfterPendingExpenses,
      addedYield,
    ]),
  };
}

/** Adds the yield of their pockets to the savings accounts and to the debit total. */
export function withPocketYieldInAccounts(
  summary: FinancialAccountsSummary,
  totals: PocketTotalsByParent
): FinancialAccountsSummary {
  if (totals.size === 0) return summary;
  let addedYield = 0;
  const accounts = summary.accounts.map((account) => {
    const accountTotals = account.type === 'debit' ? totals.get(account.accountId) : undefined;
    if (!accountTotals) return account;
    addedYield += accountTotals.trackedYield;
    return {
      ...account,
      openingBalance:
        account.openingBalance + accountTotals.trackedYield - accountTotals.yieldThisMonth,
      closingBalance: account.closingBalance + accountTotals.trackedYield,
      pockets: accountTotals,
    };
  });
  return {
    ...summary,
    accounts,
    debit: {
      ...summary.debit,
      closingBalance: sumMoneyIntegers([summary.debit.closingBalance, addedYield]),
    },
  };
}

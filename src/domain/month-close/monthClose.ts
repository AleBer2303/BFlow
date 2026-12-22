/**
 * src/domain/month-close/monthClose.ts
 *
 * Universal month-close and balance rollover calculator:
 * - Freezes an immutable `MonthSnapshot` for `closingMonthKey`.
 * - Automatically rolls over closing debt balances as the `openingBalance` of `nextMonthKey`.
 * - Automatically rolls over closing savings and reserve balances as the `openingBalance` of `nextMonthKey`.
 * - Idempotently initializes the checklist for `nextMonthKey` via `ensureMonthPlan`.
 * - Closing again a reopened month whose next month already exists (ADR 0045) keeps that month's
 *   movements as they are (a movement deleted there stays deleted) and its own debts and savings
 *   buckets; only the opening balances that come from the closed month change.
 */

import { calculateMonthlyBudgetSummary } from '../budget/budgetCalculator';
import { calculateChecklistProgress, ensureMonthPlan } from '../checklist/checklist';
import { addMonthsToMonthKey, assertValidMonthKey } from '../date/monthKey';
import { calculateDebtsSummary } from '../debts/debtCalculator';
import {
  Concept,
  Debt,
  DebtPayment,
  FinancialAccount,
  MonthEntry,
  MonthSnapshot,
  SavingsBucket,
} from '../models/types';
import { calculateMonthlySavingsSummary } from '../savings/savingsCalculator';

export interface CloseMonthInput {
  closingMonthKey: string;
  closedAtIso: string;
  concepts: readonly Concept[];
  entries: readonly MonthEntry[];
  debts: readonly Debt[];
  debtPayments?: readonly DebtPayment[];
  savingsBuckets: readonly SavingsBucket[];
  financialAccounts?: readonly FinancialAccount[];
  /**
   * The next month as it is today, when it already exists (the closed month was reopened).
   * Without it, the next month is planned from the recurring concepts.
   */
  existingNextMonth?: {
    debts: readonly Debt[];
    savingsBuckets: readonly SavingsBucket[];
  };
}

export interface CloseMonthResult {
  snapshot: MonthSnapshot;
  nextMonthKey: string;
  nextMonthDebts: Debt[];
  nextMonthSavingsBuckets: SavingsBucket[];
  nextMonthEntries: MonthEntry[];
}

export function closeMonthAndRollover(input: CloseMonthInput): CloseMonthResult {
  assertValidMonthKey(input.closingMonthKey);

  const budget = calculateMonthlyBudgetSummary(
    input.entries,
    input.closingMonthKey,
    input.financialAccounts
  );
  const checklist = calculateChecklistProgress(
    input.concepts,
    input.entries,
    input.closingMonthKey
  );
  const debtSummary = calculateDebtsSummary(
    input.debts,
    input.entries,
    input.closingMonthKey,
    input.debtPayments
  );
  const savingsSummary = calculateMonthlySavingsSummary(
    input.savingsBuckets,
    input.concepts,
    input.entries,
    budget,
    input.closingMonthKey
  );

  const reserveBucket = input.savingsBuckets.find((b) => b.id === 'reserve');
  const closingSavingsBuckets = [
    ...(savingsSummary.hasReserveBucket
      ? [
          {
            id: reserveBucket?.id ?? 'reserve',
            name: reserveBucket?.name || 'Fondo de Reserva',
            closingBalance: savingsSummary.reserve.currentBalance,
          },
        ]
      : []),
    ...(savingsSummary.hasSavingsBucket
      ? [
          {
            id: 'savings' as const,
            name: input.savingsBuckets.find((b) => b.id === 'savings')?.name || 'Ahorros',
            closingBalance: savingsSummary.savings.currentBalance,
          },
        ]
      : []),
    ...savingsSummary.customBuckets.map((cb) => ({
      id: cb.bucketId,
      name: cb.name,
      closingBalance: cb.currentBalance,
    })),
  ];

  const snapshot: MonthSnapshot = {
    monthKey: input.closingMonthKey,
    closedAtIso: input.closedAtIso,
    budget,
    checklist,
    closingDebts: debtSummary.debts.map((d) => {
      const origDebt = input.debts.find((orig) => orig.id === d.debtId);
      return {
        debtId: d.debtId,
        name: d.name,
        ...(d.lender ? { lender: d.lender } : {}),
        ...(origDebt?.groupKey ? { groupKey: origDebt.groupKey } : {}),
        openingBalance: d.openingBalance,
        paidPrincipal: d.appliedPrincipalThisMonth,
        closingBalance: d.remainingBalance,
        ...(d.monthlyInterestRate !== undefined
          ? { monthlyInterestRate: d.monthlyInterestRate }
          : origDebt?.monthlyInterestRate !== undefined
            ? { monthlyInterestRate: origDebt.monthlyInterestRate }
            : {}),
        ...(d.annualInterestRate !== undefined
          ? { annualInterestRate: d.annualInterestRate }
          : origDebt?.annualInterestRate !== undefined
            ? { annualInterestRate: origDebt.annualInterestRate }
            : {}),
        ...(d.interestRateType ?? origDebt?.interestRateType
          ? { interestRateType: d.interestRateType ?? origDebt?.interestRateType }
          : {}),
        ...(d.monthlyInstallment !== undefined
          ? { monthlyInstallment: d.monthlyInstallment }
          : origDebt?.monthlyInstallment !== undefined
            ? { monthlyInstallment: origDebt.monthlyInstallment }
            : {}),
      };
    }),
    totalClosingDebt: debtSummary.totalRemainingDebt,
    closingSavings: {
      reserveClosingBalance: savingsSummary.reserve.currentBalance,
      savingsClosingBalance: savingsSummary.savings.currentBalance,
      totalClosingSavings: savingsSummary.totalCurrentSavings,
      buckets: closingSavingsBuckets,
    },
  };

  const nextMonthKey = addMonthsToMonthKey(input.closingMonthKey, 1);

  const nextMonthDebts: Debt[] = debtSummary.debts.map((d) => {
    const origDebt = input.debts.find((orig) => orig.id === d.debtId);
    const interestRate =
      d.monthlyInterestRate ??
      origDebt?.monthlyInterestRate ??
      (origDebt?.annualInterestRate !== undefined
        ? Math.round((origDebt.annualInterestRate / 12) * 10000) / 10000
        : 0);
    const accruedInterest =
      interestRate > 0 && d.remainingBalance > 0
        ? Math.round(d.remainingBalance * (interestRate / 100))
        : 0;
    const nextOpeningBalance = Math.max(0, d.remainingBalance + accruedInterest);

    return {
      id: d.debtId,
      groupKey: origDebt?.groupKey ?? 'General',
      name: d.name,
      lender: d.lender,
      openingBalance: nextOpeningBalance,
      monthKey: nextMonthKey,
      ...(origDebt?.monthlyInterestRate !== undefined || d.monthlyInterestRate !== undefined
        ? { monthlyInterestRate: interestRate }
        : {}),
      ...(origDebt?.annualInterestRate !== undefined
        ? { annualInterestRate: origDebt.annualInterestRate }
        : d.annualInterestRate !== undefined
          ? { annualInterestRate: d.annualInterestRate }
          : {}),
      ...(d.interestRateType ?? origDebt?.interestRateType
        ? { interestRateType: d.interestRateType ?? origDebt?.interestRateType }
        : {}),
      ...(d.monthlyInstallment !== undefined
        ? { monthlyInstallment: d.monthlyInstallment }
        : origDebt?.monthlyInstallment !== undefined
          ? { monthlyInstallment: origDebt.monthlyInstallment }
          : {}),
    };
  });

  const nextMonthSavingsBuckets: SavingsBucket[] = closingSavingsBuckets.map((bucket) => ({
    id: bucket.id,
    name: bucket.name,
    openingBalance: bucket.closingBalance,
  }));

  const existingNextMonthEntries = input.entries.filter((e) => e.monthKey === nextMonthKey);
  const existingNextMonth = input.existingNextMonth;
  if (existingNextMonth) {
    // ADR 0045: the next month keeps its movements, and the debts and buckets created there.
    const rolledDebtIds = new Set(nextMonthDebts.map((d) => d.id));
    const rolledBucketIds = new Set(nextMonthSavingsBuckets.map((b) => b.id));
    return {
      snapshot,
      nextMonthKey,
      nextMonthDebts: [
        ...nextMonthDebts,
        ...existingNextMonth.debts
          .filter((d) => !rolledDebtIds.has(d.id))
          .map((d) => ({ ...d, monthKey: nextMonthKey })),
      ],
      nextMonthSavingsBuckets: [
        ...nextMonthSavingsBuckets,
        ...existingNextMonth.savingsBuckets
          .filter((b) => !rolledBucketIds.has(b.id))
          .map((b) => ({ ...b })),
      ],
      nextMonthEntries: [...existingNextMonthEntries],
    };
  }

  const nextMonthEntries = ensureMonthPlan(
    nextMonthKey,
    input.concepts,
    existingNextMonthEntries,
    input.entries.filter((e) => e.monthKey === input.closingMonthKey)
  );

  return {
    snapshot,
    nextMonthKey,
    nextMonthDebts,
    nextMonthSavingsBuckets,
    nextMonthEntries,
  };
}

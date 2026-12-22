/**
 * src/domain/budget/budgetCalculator.ts
 *
 * Pure monthly budget metrics: what came in and went out (completed entries) next to what was
 * planned, by group, and the resulting cash flow (ADR 0004 resolves the ambiguous metrics).
 */

import { entryAffectsMonthlyCashFlow } from '../accounts/financialAccounts';
import { assertValidMonthKey } from '../date/monthKey';
import {
  FinancialAccount,
  GroupBudgetBreakdown,
  MonthlyBudgetSummary,
  MonthEntry,
} from '../models/types';
import { sumMoneyIntegers } from '../money/money';

function computeGroupBreakdown(entries: readonly MonthEntry[]): GroupBudgetBreakdown {
  const planned = sumMoneyIntegers(entries.map((e) => e.plannedAmount));
  const paid = sumMoneyIntegers(
    entries.filter((e) => e.status === 'completed').map((e) => e.actualAmount)
  );
  const pending = sumMoneyIntegers(
    entries.filter((e) => e.status === 'pending').map((e) => e.plannedAmount)
  );

  return { planned, paid, pending };
}

/**
 * Calculates all monthly income, expense, and cash flow metrics for `monthKey`.
 *
 * - `receivedIncome` / `paidExpenses`: completed incomes / expenses (`actualAmount`).
 * - `plannedIncome` / `plannedExpenses`: every entry of the month (`plannedAmount`).
 * - `pendingIncome` / `pendingExpenses`: what is still pending.
 * - `netCashFlow` = `receivedIncome - paidExpenses`.
 * - `projectedNetFlow` = `plannedIncome - plannedExpenses`.
 * - `expensesByGroup`: the same split for fixed and variable expenses.
 *
 * When `financialAccounts` are provided (ADR 0046), movements that only move a card or bank
 * account (credit card purchases/refunds, debit/savings expenses) are excluded from budget
 * totals and projections, while credit card payments and debit/savings incomes remain included.
 * The parity with the original spreadsheet is checked by `domain/__tests__/golden-october-2026.test.ts`.
 */
export function calculateMonthlyBudgetSummary(
  entries: readonly MonthEntry[],
  monthKey: string,
  financialAccounts?: readonly FinancialAccount[]
): MonthlyBudgetSummary {
  assertValidMonthKey(monthKey);

  const accountsById =
    financialAccounts && financialAccounts.length > 0
      ? new Map(financialAccounts.map((account) => [account.id, account]))
      : undefined;

  const monthEntries = entries.filter(
    (e) => e.monthKey === monthKey && entryAffectsMonthlyCashFlow(e, accountsById)
  );

  const incomeEntries = monthEntries.filter((e) => e.type === 'income');
  const expenseEntries = monthEntries.filter((e) => e.type === 'expense');

  const fixedIncomes = computeGroupBreakdown(incomeEntries.filter((e) => e.group === 'fixed'));
  const variableIncomes = computeGroupBreakdown(
    incomeEntries.filter((e) => e.group === 'variable')
  );

  const fixedExpenses = computeGroupBreakdown(expenseEntries.filter((e) => e.group === 'fixed'));
  const variableExpenses = computeGroupBreakdown(
    expenseEntries.filter((e) => e.group === 'variable')
  );

  const plannedIncome = sumMoneyIntegers([fixedIncomes.planned, variableIncomes.planned]);
  const receivedIncome = sumMoneyIntegers([fixedIncomes.paid, variableIncomes.paid]);
  const pendingIncome = sumMoneyIntegers([fixedIncomes.pending, variableIncomes.pending]);

  const plannedExpenses = sumMoneyIntegers([fixedExpenses.planned, variableExpenses.planned]);
  const paidExpenses = sumMoneyIntegers([fixedExpenses.paid, variableExpenses.paid]);
  const pendingExpenses = sumMoneyIntegers([fixedExpenses.pending, variableExpenses.pending]);

  const netCashFlow = sumMoneyIntegers([receivedIncome, -paidExpenses]);
  const projectedNetFlow = sumMoneyIntegers([plannedIncome, -plannedExpenses]);

  return {
    monthKey,
    plannedIncome,
    receivedIncome,
    pendingIncome,
    incomeByGroup: {
      fixed: fixedIncomes,
      variable: variableIncomes,
    },
    plannedExpenses,
    paidExpenses,
    pendingExpenses,
    expensesByGroup: {
      fixed: fixedExpenses,
      variable: variableExpenses,
    },
    netCashFlow,
    projectedNetFlow,
  };
}

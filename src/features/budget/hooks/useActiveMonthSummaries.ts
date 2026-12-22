/**
 * src/features/budget/hooks/useActiveMonthSummaries.ts
 *
 * Fine-grained selectors and derived summaries of the active month. Each tab container
 * subscribes only to the slices of the store it shows, so a change elsewhere in the store
 * (sync message, another tab's data) does not re-render it, and each summary is computed
 * only where it is used (PERFORMANCE_AUDIT_2026-11-09, R-15).
 */

import { useMemo } from 'react';
import { ensureStandardSavingsBuckets } from '../../../data/repositories/budgetRepository';
import {
  buildMonthlyCurve,
  calculateChecklistProgress,
  calculateDebtsSummary,
  calculateFinancialAccountsSummary,
  calculateMonthlyBudgetSummary,
  calculateMonthlySavingsSummary,
  calculatePocketTotalsByParent,
  calculateProvisionPlanSummary,
  filterFinancialAccountsByScope,
  toAppIsoDate,
  withPocketYieldInAccounts,
  withPocketYieldInSavings,
  type ChecklistProgress,
  type Debt,
  type FinancialAccount,
  type FinancialAccountScope,
  type FinancialAccountsSummary,
  type MonthlyBudgetSummary,
  type MonthlyCurve,
  type MonthlySavingsSummary,
  type SavingsBucket,
} from '../../../domain';
import { useTabStore } from './useTabStore';

type DebtsSummary = ReturnType<typeof calculateDebtsSummary>;
type ProvisionPlanSummary = ReturnType<typeof calculateProvisionPlanSummary>;

const EMPTY_DEBTS: Debt[] = [];

export function useActiveMonthKey(): string {
  return useTabStore((state) => state.activeMonthKey);
}

export function useActiveDebts(): readonly Debt[] {
  return useTabStore((state) => state.debtsByMonth[state.activeMonthKey] ?? EMPTY_DEBTS);
}

export function useActiveSavingsBuckets(): readonly SavingsBucket[] {
  const rawBuckets = useTabStore((state) => state.savingsBucketsByMonth[state.activeMonthKey]);
  return useMemo(() => ensureStandardSavingsBuckets(rawBuckets ?? []), [rawBuckets]);
}

export function useBudgetSummary(): MonthlyBudgetSummary {
  const monthKey = useActiveMonthKey();
  const entries = useTabStore((state) => state.entries);
  const financialAccounts = useTabStore((state) => state.financialAccounts);
  return useMemo(
    () => calculateMonthlyBudgetSummary(entries, monthKey, financialAccounts),
    [entries, monthKey, financialAccounts]
  );
}

export function useChecklistProgress(): ChecklistProgress {
  const monthKey = useActiveMonthKey();
  const concepts = useTabStore((state) => state.concepts);
  const entries = useTabStore((state) => state.entries);
  return useMemo(
    () => calculateChecklistProgress(concepts, entries, monthKey),
    [concepts, entries, monthKey]
  );
}

function useActiveDebtPayments() {
  const monthKey = useActiveMonthKey();
  const debtPayments = useTabStore((state) => state.debtPayments);
  return useMemo(
    () => debtPayments.filter((payment) => payment.monthKey === monthKey),
    [debtPayments, monthKey]
  );
}

export function useDebtSummary(): DebtsSummary {
  const monthKey = useActiveMonthKey();
  const entries = useTabStore((state) => state.entries);
  const debts = useActiveDebts();
  const payments = useActiveDebtPayments();
  return useMemo(
    () => calculateDebtsSummary(debts, entries, monthKey, payments),
    [debts, entries, monthKey, payments]
  );
}

export function useSavingsSummary(budget: MonthlyBudgetSummary): MonthlySavingsSummary {
  const monthKey = useActiveMonthKey();
  const concepts = useTabStore((state) => state.concepts);
  const entries = useTabStore((state) => state.entries);
  const buckets = useActiveSavingsBuckets();
  const savingsPockets = useTabStore((state) => state.savingsPockets);
  const todayIso = toAppIsoDate();
  return useMemo(
    () =>
      withPocketYieldInSavings(
        calculateMonthlySavingsSummary(buckets, concepts, entries, budget, monthKey),
        calculatePocketTotalsByParent(savingsPockets, 'bucket', monthKey, todayIso)
      ),
    [buckets, concepts, entries, budget, monthKey, savingsPockets, todayIso]
  );
}

export function useProvisionPlanSummary(
  savingsSummary: MonthlySavingsSummary
): ProvisionPlanSummary {
  const monthKey = useActiveMonthKey();
  const entries = useTabStore((state) => state.entries);
  const plan = useTabStore((state) => state.provisionPlan);
  const paidThisMonth = savingsSummary.reserve.paidContributionsThisMonth;
  return useMemo(
    () => calculateProvisionPlanSummary(plan, entries, paidThisMonth, monthKey),
    [plan, entries, paidThisMonth, monthKey]
  );
}

export function useMonthlyCurve(
  budget: MonthlyBudgetSummary,
  savings: MonthlySavingsSummary,
  debts: DebtsSummary
): MonthlyCurve {
  const monthKey = useActiveMonthKey();
  const concepts = useTabStore((state) => state.concepts);
  const entries = useTabStore((state) => state.entries);
  const financialAccounts = useTabStore((state) => state.financialAccounts);
  const savingsPockets = useTabStore((state) => state.savingsPockets);
  const todayIso = toAppIsoDate();
  const payments = useActiveDebtPayments();
  return useMemo(
    () =>
      buildMonthlyCurve({
        monthKey,
        todayIso,
        entries,
        concepts,
        debtPayments: payments,
        budget,
        savings,
        debts,
        financialAccounts,
        savingsPockets,
      }),
    [
      monthKey,
      todayIso,
      entries,
      concepts,
      payments,
      budget,
      savings,
      debts,
      financialAccounts,
      savingsPockets,
    ]
  );
}

/**
 * Credit cards and debit accounts (ADR 0034); one list for every month. `debts` keeps the
 * cards and checking accounts (Deudas), `savings` the savings accounts (Ahorros) and `all`
 * every account (Cierre, movements).
 */
export function useFinancialAccounts(
  scope: FinancialAccountScope = 'all'
): readonly FinancialAccount[] {
  const accounts = useTabStore((state) => state.financialAccounts);
  return useMemo(
    () => (scope === 'all' ? accounts : filterFinancialAccountsByScope(accounts, scope)),
    [accounts, scope]
  );
}

/** Each account's balance and what was spent and paid with it in the active month. */
export function useFinancialAccountsSummary(
  scope: FinancialAccountScope = 'all'
): FinancialAccountsSummary {
  const monthKey = useActiveMonthKey();
  const entries = useTabStore((state) => state.entries);
  const accounts = useFinancialAccounts(scope);
  const savingsPockets = useTabStore((state) => state.savingsPockets);
  const todayIso = toAppIsoDate();
  return useMemo(
    () =>
      withPocketYieldInAccounts(
        calculateFinancialAccountsSummary(accounts, entries, monthKey, todayIso),
        calculatePocketTotalsByParent(savingsPockets, 'account', monthKey, todayIso)
      ),
    [accounts, entries, monthKey, savingsPockets, todayIso]
  );
}

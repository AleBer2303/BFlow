/**
 * src/domain/models/types.ts
 *
 * Pure domain entities and value objects for BFlow.
 * Universal and agnostic of specific vehicles, debts, currencies or regional contexts.
 * Zero dependencies on UI, React Native, Expo, or Firebase.
 */

export type ConceptType = 'income' | 'expense';
export type ConceptGroup = 'fixed' | 'variable';
export type EntryStatus = 'pending' | 'completed';
export type SavingsBucketId = 'reserve' | 'savings' | (string & {});
export type DebtInterestRateType = 'monthly' | 'annual';

export type MonthNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;

export type ConceptRecurrence =
  | { kind: 'monthly' }
  | { kind: 'specific_months'; months: readonly MonthNumber[] };

export interface SavingsContributionRule {
  bucketId: SavingsBucketId;
  onlyWhenCompleted: boolean;
}

export interface Concept {
  id: string;
  name: string;
  type: ConceptType;
  group: ConceptGroup;
  defaultAmount: number;
  icon?: string;
  color?: string;
  allowMultiplePerMonth: boolean;
  recurrence: ConceptRecurrence;
  linkedDebtGroup?: string;
  defaultTargetDebtId?: string;
  savingsContribution?: SavingsContributionRule;
  provisionCategoryKey?: string;
  /**
   * Card or bank account the movements of this concept go through by default (ADR 0045): the
   * months planned from the concept start with it. Saved from the last edit of a movement.
   */
  defaultAccountId?: string;
  /** Role that goes with `defaultAccountId` (only for an expense on a credit card). */
  defaultAccountRole?: AccountMovementRole;
  /**
   * Day of the month (`1..31`) inherited as the timely payment/due date (`dueDate`) when
   * planning future months for recurring concepts (ADR 0047).
   */
  defaultDueDay?: number;
  /**
   * First month in which the concept no longer applies (ADR 0045, "Este y los siguientes"):
   * from this month on it plans no movements and is not offered when adding one.
   */
  inactiveFromMonthKey?: string;
  /**
   * Months whose movement was deleted only from that month (ADR 0045 §2.9, "Solo de <mes>"):
   * planning that month again (after deleting and re-closing it) does not bring it back.
   */
  skippedMonthKeys?: string[];
  archived: boolean;
  order: number;
}

export interface MonthEntry {
  id: string;
  monthKey: string;
  conceptId: string;
  conceptName: string;
  type: ConceptType;
  group: ConceptGroup;
  plannedAmount: number;
  actualAmount: number;
  status: EntryStatus;
  /** Timely payment / expected date in `YYYY-MM-DD` (ADR 0047), optional for expenses and incomes. */
  dueDate?: string;
  /** Effective payment / receipt date in `YYYY-MM-DD` (ADR 0047). */
  completedAt?: string;
  note?: string;
  /** Card or bank account the movement went through (ADR 0034). */
  accountId?: string;
  /**
   * Only for an expense on a credit card: `purchase` (bought with the card, default) or
   * `payment` (money paid to the card). Other links ignore it.
   */
  accountRole?: AccountMovementRole;
}

export type FinancialAccountType = 'credit' | 'debit';
export type DebitAccountKind = 'savings' | 'checking';
export type AccountMovementRole = 'purchase' | 'payment';

/**
 * Credit card or debit (bank) account (ADR 0034). Its balance is never stored: it is derived
 * from `openingBalance` plus the completed movements linked to it from `openingMonthKey` on.
 */
export interface FinancialAccount {
  id: string;
  type: FinancialAccountType;
  name: string;
  institution: string;
  /** Last four digits of the card or account, for display only. */
  lastFourDigits?: string;
  /**
   * Debit: balance at the start of `openingMonthKey`. Credit: amount owed on the card at the
   * start of `openingMonthKey`.
   */
  openingBalance: number;
  openingMonthKey: string;
  /** Credit: total credit line (cupo). */
  creditLimit?: number;
  /** Credit: statement closing day (día de corte), 1..31. */
  statementDay?: number;
  /** Credit: payment due day (fecha límite de pago), 1..31. */
  paymentDueDay?: number;
  /** Credit: monthly interest rate in percent, informational. */
  monthlyInterestRate?: number;
  /** Debit: savings or checking account. */
  debitKind?: DebitAccountKind;
}

export interface Debt {
  id: string;
  groupKey: string;
  name: string;
  lender: string;
  openingBalance: number;
  monthKey: string;
  monthlyInterestRate?: number;
  annualInterestRate?: number;
  interestRateType?: DebtInterestRateType;
  monthlyInstallment?: number;
}

export interface DebtPayment {
  id: string;
  entryId: string;
  monthKey: string;
  debtId: string;
  principalAmount: number;
  interestAmount: number;
  totalApplied: number;
  completedAt?: string;
  active: boolean;
}

export interface SavingsBucket {
  id: SavingsBucketId;
  name: string;
  openingBalance: number;
  monthKey?: string;
}

export type SavingsPocketParentType = 'account' | 'bucket';
export type SavingsPocketRatePeriod = 'annual' | 'monthly';
export type SavingsPocketMovementKind = 'deposit' | 'withdrawal' | 'balance_check';

/** Effective rate of a pocket, in percent, in force from `fromDate` until the next one. */
export interface SavingsPocketRate {
  /** `YYYY-MM-DD`. */
  fromDate: string;
  rate: number;
  /** `annual`: effective annual (E.A.). `monthly`: effective monthly. */
  period: SavingsPocketRatePeriod;
}

export interface SavingsPocketMovement {
  id: string;
  kind: SavingsPocketMovementKind;
  /** `YYYY-MM-DD`. */
  date: string;
  /**
   * `deposit` / `withdrawal`: money moved from or back to the parent. `balance_check`: the real
   * balance the bank shows; the difference with the calculated one is counted as yield.
   */
  amount: number;
}

/**
 * Yield pocket ("cajita", ADR 0048): part of the money of a savings account or fund, set apart
 * at a rate. Neither its balance nor its yield is stored: both are derived from these fields.
 */
export interface SavingsPocket {
  id: string;
  name: string;
  parentType: SavingsPocketParentType;
  /** `FinancialAccount.id` or `SavingsBucket.id`. */
  parentId: string;
  /** `YYYY-MM-DD` the tracking starts. */
  openedOn: string;
  /** Balance on `openedOn`, `priorYield` included. */
  openingBalance: number;
  /** Yield earned before `openedOn`; only shown in the accumulated figure. */
  priorYield?: number;
  /** Ascending by `fromDate`; the first one starts on `openedOn`. */
  rates: SavingsPocketRate[];
  /** In the order they were registered: it breaks ties within a day. */
  movements: SavingsPocketMovement[];
}
export interface ProvisionItemSpec {
  id: string;
  displayName: string;
  monthlyAmountCop: number;
  monthlyAmount?: number;
  cycleCostCop?: number;
  cycleCost?: number;
  periodMonths?: number;
  ceilMonthlyCop?: number;
  ceilMonthly?: number;
  linkedConceptId?: string;
  targetAmountCop?: number;
  targetAmount?: number;
  targetMonthKey?: string;
  targetDateIso?: string;
  kind: 'recurring_provision' | 'target_goal';
  notes?: string;
}

export interface ProvisionPlan {
  items: readonly ProvisionItemSpec[];
  recurringMonthlyTotalCop: number;
  recurringMonthlyTotal?: number;
  totalWithTargetGoalCop: number;
  totalWithTargetGoal?: number;
}


export interface GroupBudgetBreakdown {
  planned: number;
  paid: number;
  pending: number;
}

export interface MonthlyBudgetSummary {
  monthKey: string;
  plannedIncome: number;
  receivedIncome: number;
  pendingIncome: number;
  incomeByGroup: {
    fixed: GroupBudgetBreakdown;
    variable: GroupBudgetBreakdown;
  };
  plannedExpenses: number;
  paidExpenses: number;
  pendingExpenses: number;
  expensesByGroup: {
    fixed: GroupBudgetBreakdown;
    variable: GroupBudgetBreakdown;
  };
  netCashFlow: number;
  projectedNetFlow: number;
}

export interface ChecklistProgress {
  monthKey: string;
  completedCount: number;
  totalTrackableCount: number;
  pendingCount: number;
  completionRatio: number;
  completionPercentage: number;
  isMonthComplete: boolean;
}

export interface MonthSnapshot {
  monthKey: string;
  closedAtIso: string;
  budget: MonthlyBudgetSummary;
  checklist: ChecklistProgress;
  closingDebts: ReadonlyArray<{
    debtId: string;
    name: string;
    lender?: string;
    groupKey?: string;
    openingBalance: number;
    paidPrincipal: number;
    closingBalance: number;
    monthlyInterestRate?: number;
    annualInterestRate?: number;
    interestRateType?: DebtInterestRateType;
    monthlyInstallment?: number;
  }>;
  totalClosingDebt: number;
  closingSavings: {
    reserveClosingBalance: number;
    savingsClosingBalance: number;
    totalClosingSavings: number;
    buckets?: ReadonlyArray<{
      id: SavingsBucketId;
      name: string;
      closingBalance: number;
    }>;
  };
}

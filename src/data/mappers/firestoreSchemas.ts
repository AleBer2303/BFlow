/**
 * src/data/mappers/firestoreSchemas.ts
 *
 * Strict Zod validation schemas and Firestore document mappers for BFlow.
 * Enforces safe non-negative integers, valid monthKeys,
 * and strips undefined fields before sending payloads to Cloud Firestore.
 */

import { z } from 'zod';
import { isValidIsoDate, MAX_HORIZON_MONTHS } from '../../domain/date/monthKey';
import { MAX_SINGLE_MONEY_AMOUNT } from '../../domain/money/money';
import { MAX_SKIPPED_MONTH_KEYS } from '../../domain/checklist/checklist';
import {
  isValidPocketRate,
  MAX_POCKET_MOVEMENTS,
  MAX_POCKET_RATES,
} from '../../domain/savings/savingsPockets';
import {
  migrateRawConcept,
  migrateRawMonthSnapshot,
  migrateRawSavingsBucket,
} from '../migrations/legacyFieldMigration';
import type {
  ChecklistProgress,
  Concept,
  Debt,
  DebtPayment,
  FinancialAccount,
  MonthEntry,
  MonthNumber,
  MonthSnapshot,
  MonthlyBudgetSummary,
  ProvisionItemSpec,
  ProvisionPlan,
  SavingsBucket,
  SavingsPocket,
} from '../../domain/models/types';

export const nonNegativeIntSchema = z
  .number()
  .refine(
    (val) => Number.isSafeInteger(val) && val >= 0 && val <= MAX_SINGLE_MONEY_AMOUNT,
    {
      message: 'Amount must be a non-negative safe integer (max 9,999,999,999,999)',
    }
  );

export const nonNegativeTotalIntSchema = z
  .number()
  .refine((val) => Number.isSafeInteger(val) && val >= 0, {
    message: 'Amount must be a non-negative safe integer',
  });

export const signedIntSchema = z
  .number()
  .refine((val) => Number.isSafeInteger(val), {
    message: 'Amount must be a safe integer',
  });

/** A single signed money amount, capped like `nonNegativeIntSchema` on both sides. */
export const signedMoneyIntSchema = z
  .number()
  .refine(
    (val) =>
      Number.isSafeInteger(val) &&
      val >= -MAX_SINGLE_MONEY_AMOUNT &&
      val <= MAX_SINGLE_MONEY_AMOUNT,
    {
      message: 'Amount must be a safe integer between -9,999,999,999,999 and 9,999,999,999,999',
    }
  );

/** @deprecated use nonNegativeIntSchema */
export const nonNegativeCopIntSchema = nonNegativeIntSchema;
/** @deprecated use signedIntSchema */
export const signedCopIntSchema = signedIntSchema;

export const monthKeyStringSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Invalid monthKey format (expected YYYY-MM)');

const monthNumberSchema = z.custom<MonthNumber>(
  (val) => typeof val === 'number' && Number.isInteger(val) && val >= 1 && val <= 12,
  { message: 'Month number must be an integer between 1 and 12' }
);

const conceptRecurrenceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('monthly'),
  }),
  z.object({
    kind: z.literal('specific_months'),
    months: z.array(monthNumberSchema).min(1).max(12),
  }),
]);

const savingsContributionRuleSchema = z.object({
  bucketId: z.string().min(1).max(120),
  onlyWhenCompleted: z.boolean(),
});

const dayOfMonthSchema = z.number().int().min(1).max(31);

export const conceptSchema: z.ZodType<Concept, unknown> = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(120),
  type: z.enum(['income', 'expense']),
  group: z.enum(['fixed', 'variable']),
  defaultAmount: nonNegativeIntSchema,
  icon: z.string().min(1).max(64).optional(),
  color: z.string().min(1).max(32).optional(),
  allowMultiplePerMonth: z.boolean(),
  recurrence: conceptRecurrenceSchema,
  linkedDebtGroup: z.string().min(1).max(64).optional(),
  defaultTargetDebtId: z.string().min(1).max(120).optional(),
  savingsContribution: savingsContributionRuleSchema.optional(),
  provisionCategoryKey: z.string().min(1).max(64).optional(),
  // ADR 0045: default card or account and the month the concept stops.
  defaultAccountId: z.string().min(1).max(120).optional(),
  defaultAccountRole: z.enum(['purchase', 'payment']).optional(),
  // ADR 0047: timely payment day inherited by recurring movements.
  defaultDueDay: dayOfMonthSchema.optional(),
  inactiveFromMonthKey: monthKeyStringSchema.optional(),
  skippedMonthKeys: z.array(monthKeyStringSchema).max(MAX_SKIPPED_MONTH_KEYS).optional(),
  archived: z.boolean(),
  order: z.number().int().min(0).max(10000),
});

export const monthEntrySchema: z.ZodType<MonthEntry> = z.object({
  id: z.string().min(1).max(160),
  monthKey: monthKeyStringSchema,
  conceptId: z.string().min(1).max(120),
  conceptName: z.string().min(1).max(120),
  type: z.enum(['income', 'expense']),
  group: z.enum(['fixed', 'variable']),
  plannedAmount: nonNegativeIntSchema,
  actualAmount: nonNegativeIntSchema,
  status: z.enum(['pending', 'completed']),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'dueDate must be YYYY-MM-DD')
    .optional(),
  completedAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'completedAt must be YYYY-MM-DD')
    .optional(),
  note: z.string().max(500).optional(),
  accountId: z.string().min(1).max(120).optional(),
  accountRole: z.enum(['purchase', 'payment']).optional(),
});

const accountDaySchema = dayOfMonthSchema;

export const financialAccountSchema: z.ZodType<FinancialAccount> = z.object({
  id: z.string().min(1).max(120),
  type: z.enum(['credit', 'debit']),
  name: z.string().min(1).max(120),
  institution: z.string().min(1).max(120),
  lastFourDigits: z
    .string()
    .regex(/^\d{4}$/, 'lastFourDigits must be 4 digits')
    .optional(),
  openingBalance: nonNegativeIntSchema,
  openingMonthKey: monthKeyStringSchema,
  creditLimit: nonNegativeIntSchema.optional(),
  statementDay: accountDaySchema.optional(),
  paymentDueDay: accountDaySchema.optional(),
  monthlyInterestRate: z.number().min(0).max(100).optional(),
  debitKind: z.enum(['savings', 'checking']).optional(),
});

const isoDateSchema = z
  .string()
  .refine((value) => isValidIsoDate(value), 'must be a real YYYY-MM-DD date');

/** ADR 0048: the rules check the lists' size and Zod every element. */
export const savingsPocketSchema: z.ZodType<SavingsPocket> = z
  .object({
    id: z.string().min(1).max(120),
    name: z.string().min(1).max(120),
    parentType: z.enum(['account', 'bucket']),
    parentId: z.string().min(1).max(120),
    openedOn: isoDateSchema,
    openingBalance: nonNegativeIntSchema,
    priorYield: nonNegativeIntSchema.optional(),
    rates: z
      .array(
        z
          .object({
            fromDate: isoDateSchema,
            rate: z.number(),
            period: z.enum(['annual', 'monthly']),
          })
          .refine((value) => isValidPocketRate(value.rate), 'rate out of range')
      )
      .min(1)
      .max(MAX_POCKET_RATES),
    movements: z
      .array(
        z.object({
          id: z.string().min(1).max(120),
          kind: z.enum(['deposit', 'withdrawal', 'balance_check']),
          date: isoDateSchema,
          amount: nonNegativeIntSchema,
        })
      )
      .max(MAX_POCKET_MOVEMENTS),
  })
  .refine((pocket) => (pocket.priorYield ?? 0) <= pocket.openingBalance, {
    message: 'priorYield is part of openingBalance',
  });

export const debtSchema: z.ZodType<Debt> = z.object({
  id: z.string().min(1).max(120),
  groupKey: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  lender: z.string().min(1).max(120),
  openingBalance: nonNegativeIntSchema,
  monthKey: monthKeyStringSchema,
  monthlyInterestRate: z.number().min(0).max(100).optional(),
  annualInterestRate: z.number().min(0).max(1000).optional(),
  interestRateType: z.enum(['monthly', 'annual']).optional(),
  monthlyInstallment: nonNegativeIntSchema.optional(),
});

export const debtPaymentSchema: z.ZodType<DebtPayment> = z
  .object({
    id: z.string().min(1).max(285),
    entryId: z.string().min(1).max(160),
    monthKey: monthKeyStringSchema,
    debtId: z.string().min(1).max(120),
    principalAmount: nonNegativeIntSchema,
    interestAmount: nonNegativeIntSchema,
    totalApplied: nonNegativeIntSchema,
    completedAt: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    active: z.boolean(),
  })
  .refine((val) => val.totalApplied === val.principalAmount + val.interestAmount, {
    message: 'totalApplied must equal principalAmount + interestAmount',
  });

export const savingsBucketSchema: z.ZodType<SavingsBucket> = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(120),
  // ADR 0044: signed, like `closingSavings` in the snapshot. Closing a month opens the next
  // month's bucket with the closing balance, which is negative after spending more than received.
  openingBalance: signedMoneyIntSchema,
  monthKey: monthKeyStringSchema.optional(),
});

export const provisionItemSpecSchema: z.ZodType<ProvisionItemSpec> = z.object({
  id: z.string().min(1).max(120),
  displayName: z.string().min(1).max(120),
  monthlyAmountCop: nonNegativeIntSchema,
  monthlyAmount: nonNegativeIntSchema.optional(),
  cycleCostCop: nonNegativeIntSchema.optional(),
  cycleCost: nonNegativeIntSchema.optional(),
  periodMonths: z.number().int().min(1).max(MAX_HORIZON_MONTHS).optional(),
  ceilMonthlyCop: nonNegativeIntSchema.optional(),
  ceilMonthly: nonNegativeIntSchema.optional(),
  linkedConceptId: z.string().min(1).max(120).optional(),
  targetAmountCop: nonNegativeIntSchema.optional(),
  targetAmount: nonNegativeIntSchema.optional(),
  targetMonthKey: monthKeyStringSchema.optional(),
  targetDateIso: z.string().min(1).max(64).optional(),
  kind: z.enum(['recurring_provision', 'target_goal']),
  notes: z.string().max(500).optional(),
});

export const provisionPlanSchema: z.ZodType<ProvisionPlan> = z.object({
  items: z.array(provisionItemSpecSchema).max(50),
  recurringMonthlyTotalCop: nonNegativeTotalIntSchema,
  recurringMonthlyTotal: nonNegativeTotalIntSchema.optional(),
  totalWithTargetGoalCop: nonNegativeTotalIntSchema,
  totalWithTargetGoal: nonNegativeTotalIntSchema.optional(),
});


const groupBudgetBreakdownSchema = z.object({
  planned: nonNegativeTotalIntSchema,
  paid: nonNegativeTotalIntSchema,
  pending: nonNegativeTotalIntSchema,
});

export const monthlyBudgetSummarySchema: z.ZodType<MonthlyBudgetSummary> = z.object({
  monthKey: monthKeyStringSchema,
  plannedIncome: nonNegativeTotalIntSchema,
  receivedIncome: nonNegativeTotalIntSchema,
  pendingIncome: nonNegativeTotalIntSchema,
  incomeByGroup: z.object({
    fixed: groupBudgetBreakdownSchema,
    variable: groupBudgetBreakdownSchema,
  }),
  plannedExpenses: nonNegativeTotalIntSchema,
  paidExpenses: nonNegativeTotalIntSchema,
  pendingExpenses: nonNegativeTotalIntSchema,
  expensesByGroup: z.object({
    fixed: groupBudgetBreakdownSchema,
    variable: groupBudgetBreakdownSchema,
  }),
  netCashFlow: signedIntSchema,
  projectedNetFlow: signedIntSchema,
});

export const checklistProgressSchema: z.ZodType<ChecklistProgress> = z.object({
  monthKey: monthKeyStringSchema,
  completedCount: z.number().int().min(0).max(10000),
  totalTrackableCount: z.number().int().min(0).max(10000),
  pendingCount: z.number().int().min(0).max(10000),
  completionRatio: z.number().min(0).max(1),
  completionPercentage: z.number().min(0).max(100),
  isMonthComplete: z.boolean(),
});

export const monthSnapshotSchema: z.ZodType<MonthSnapshot> = z.object({
  monthKey: monthKeyStringSchema,
  closedAtIso: z.string().min(1).max(64),
  budget: monthlyBudgetSummarySchema,
  checklist: checklistProgressSchema,
  closingDebts: z
    .array(
      z.object({
        debtId: z.string().min(1).max(120),
        name: z.string().min(1).max(120),
        lender: z.string().max(120).optional(),
        groupKey: z.string().max(64).optional(),
        openingBalance: nonNegativeIntSchema,
        paidPrincipal: nonNegativeIntSchema,
        closingBalance: nonNegativeIntSchema,
        monthlyInterestRate: z.number().min(0).max(100).optional(),
        annualInterestRate: z.number().min(0).max(1000).optional(),
        interestRateType: z.enum(['monthly', 'annual']).optional(),
        monthlyInstallment: nonNegativeIntSchema.optional(),
      })
    )
    .max(50),
  totalClosingDebt: nonNegativeTotalIntSchema,
  closingSavings: z.object({
    reserveClosingBalance: signedIntSchema,
    savingsClosingBalance: signedIntSchema,
    totalClosingSavings: signedIntSchema,
    buckets: z
      .array(
        z.object({
          id: z.string().min(1).max(120),
          name: z.string().min(1).max(120),
          closingBalance: signedIntSchema,
        })
      )
      .max(50)
      .optional(),
  }),
});

export function stripUndefinedFields(obj: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      if (Array.isArray(value)) {
        clean[key] = value.map((item) =>
          item && typeof item === 'object' && !Array.isArray(item)
            ? stripUndefinedFields(item as Record<string, unknown>)
            : item
        );
      } else if (value && typeof value === 'object') {
        clean[key] = stripUndefinedFields(value as Record<string, unknown>);
      } else {
        clean[key] = value;
      }
    }
  }
  return clean;
}

export function serializeConceptForFirestore(concept: Concept): Record<string, unknown> {
  const validated = conceptSchema.parse(migrateRawConcept(concept));
  return stripUndefinedFields({ ...validated }) as Record<string, unknown>;
}

export function parseConceptFromFirestore(raw: unknown): Concept {
  return conceptSchema.parse(migrateRawConcept(raw));
}

export function serializeMonthEntryForFirestore(entry: MonthEntry): Record<string, unknown> {
  const validated = monthEntrySchema.parse(entry);
  return stripUndefinedFields({ ...validated }) as Record<string, unknown>;
}

export function parseMonthEntryFromFirestore(raw: unknown): MonthEntry {
  return monthEntrySchema.parse(raw);
}

export function serializeDebtForFirestore(debt: Debt): Record<string, unknown> {
  const validated = debtSchema.parse(debt);
  return stripUndefinedFields({ ...validated }) as Record<string, unknown>;
}

export function parseDebtFromFirestore(raw: unknown): Debt {
  return debtSchema.parse(raw);
}

export function serializeFinancialAccountForFirestore(
  account: FinancialAccount
): Record<string, unknown> {
  const validated = financialAccountSchema.parse(account);
  return stripUndefinedFields({ ...validated }) as Record<string, unknown>;
}

export function parseFinancialAccountFromFirestore(raw: unknown): FinancialAccount {
  return financialAccountSchema.parse(raw);
}

export function serializeSavingsPocketForFirestore(pocket: SavingsPocket): Record<string, unknown> {
  const validated = savingsPocketSchema.parse(pocket);
  return stripUndefinedFields({ ...validated }) as Record<string, unknown>;
}

export function parseSavingsPocketFromFirestore(raw: unknown): SavingsPocket {
  return savingsPocketSchema.parse(raw);
}

export function serializeDebtPaymentForFirestore(payment: DebtPayment): Record<string, unknown> {
  const validated = debtPaymentSchema.parse(payment);
  return stripUndefinedFields({ ...validated }) as Record<string, unknown>;
}

export function parseDebtPaymentFromFirestore(raw: unknown): DebtPayment {
  return debtPaymentSchema.parse(raw);
}

export function serializeSavingsBucketForFirestore(bucket: SavingsBucket): Record<string, unknown> {
  const validated = savingsBucketSchema.parse(migrateRawSavingsBucket(bucket));
  return stripUndefinedFields({ ...validated }) as Record<string, unknown>;
}

export function parseSavingsBucketFromFirestore(raw: unknown): SavingsBucket {
  return savingsBucketSchema.parse(migrateRawSavingsBucket(raw));
}

export function serializeProvisionPlanForFirestore(plan: ProvisionPlan): Record<string, unknown> {
  const validated = provisionPlanSchema.parse(plan);
  const {
    recurringMonthlyTotal: _omitRecurring,
    totalWithTargetGoal: _omitTotal,
    items,
    ...rest
  } = validated;
  const canonicalItems = items.map(
    ({
      monthlyAmount: _omitMonthly,
      cycleCost: _omitCycle,
      ceilMonthly: _omitCeil,
      targetAmount: _omitTarget,
      ...itemRest
    }) => itemRest
  );
  return stripUndefinedFields({ ...rest, items: canonicalItems });
}

export function parseProvisionPlanFromFirestore(raw: unknown): ProvisionPlan {
  return provisionPlanSchema.parse(raw);
}


export function serializeMonthSnapshotForFirestore(snapshot: MonthSnapshot): Record<string, unknown> {
  const validated = monthSnapshotSchema.parse(migrateRawMonthSnapshot(snapshot));
  return stripUndefinedFields({ ...validated }) as Record<string, unknown>;
}

export function parseMonthSnapshotFromFirestore(raw: unknown): MonthSnapshot {
  return monthSnapshotSchema.parse(migrateRawMonthSnapshot(raw));
}

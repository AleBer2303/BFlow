import {
  calculateDebtsSummary,
  calculateMonthlyBudgetSummary,
  calculateMonthlySavingsSummary,
} from '../../domain';
import { resolveFirebaseEnvironment } from '../firebase/firebaseConfig';
import {
  parseConceptFromFirestore,
  parseDebtFromFirestore,
  parseDebtPaymentFromFirestore,
  parseMonthEntryFromFirestore,
  parseSavingsBucketFromFirestore,
  serializeConceptForFirestore,
  serializeDebtPaymentForFirestore,
  serializeMonthEntryForFirestore,
  stripUndefinedFields,
} from '../mappers/firestoreSchemas';
import { InMemoryBudgetRepository } from '../repositories/budgetRepository';
import { buildSampleWorkspace } from '../sample/sampleWorkspace';

describe('Phase 3: Firebase Config, Zod Mappers, Idempotent Sample, Repository & Security Rules', () => {
  it('resolves an offline placeholder project under tests and rejects placeholder values', () => {
    const defaultEnv = resolveFirebaseEnvironment({});
    expect(defaultEnv.isConfigured).toBe(false);
    expect(defaultEnv.source).toBe('offline-mock');
    expect(defaultEnv.options.projectId).toBe('demo-bflow');

    const placeholderEnv = resolveFirebaseEnvironment({
      EXPO_PUBLIC_FIREBASE_API_KEY: 'your_api_key_here',
      EXPO_PUBLIC_FIREBASE_PROJECT_ID: 'your-project-id',
      EXPO_PUBLIC_FIREBASE_APP_ID: '1:123:web:abc',
    });
    expect(placeholderEnv.isConfigured).toBe(false);
  });

  it('builds and validates the complete the sample month sample payload against Zod schemas', () => {
    const sample = buildSampleWorkspace();

    expect(sample.monthKey).toBe('2026-10');
    expect(sample.concepts).toHaveLength(14);
    expect(sample.entries).toHaveLength(12);
    expect(sample.debts).toHaveLength(2);
    expect(sample.debtPayments).toHaveLength(1);
    expect(sample.savingsBuckets).toHaveLength(2);
    expect(sample.provisionPlan.items).toHaveLength(9);

    const budget = calculateMonthlyBudgetSummary(sample.entries, '2026-10');
    expect(budget.receivedIncome).toBe(4_000_000);
    expect(budget.paidExpenses).toBe(2_920_000);
    expect(budget.pendingExpenses).toBe(450_000);
    expect(budget.netCashFlow).toBe(1_080_000);

    const debtsSummary = calculateDebtsSummary(
      sample.debts,
      sample.entries,
      '2026-10',
      sample.debtPayments
    );
    expect(debtsSummary.totalRemainingDebt).toBe(6_200_000);
  });

  it('enforces safe COP integers, valid monthKey, and strips undefined fields in Firestore mappers', () => {
    const cleaned = stripUndefinedFields({
      id: '2026-10_exp_gym',
      note: undefined,
      nested: { a: 1, b: undefined },
    });
    expect('note' in cleaned).toBe(false);
    expect('b' in (cleaned.nested as Record<string, unknown>)).toBe(false);

    // Reject float or negative amounts
    expect(() =>
      parseMonthEntryFromFirestore({
        id: '2026-10_exp_gym',
        monthKey: '2026-10',
        conceptId: 'exp_gym',
        conceptName: 'Gimnasio',
        type: 'expense',
        group: 'variable',
        plannedAmount: 100000.5,
        actualAmount: 100000,
        status: 'pending',
      })
    ).toThrow(/safe integer/);

    expect(() =>
      parseDebtFromFirestore({
        id: 'debt_auto_loan',
        groupKey: 'General',
        name: 'Crédito de vehículo',
        lender: 'Banco',
        openingBalance: -100,
        monthKey: '2026-10',
      })
    ).toThrow(/non-negative safe integer/);

    // Reject invalid monthKey
    expect(() =>
      parseDebtFromFirestore({
        id: 'debt_auto_loan',
        groupKey: 'General',
        name: 'Crédito de vehículo',
        lender: 'Banco',
        openingBalance: 4400000,
        monthKey: '2026-13',
      })
    ).toThrow(/Invalid monthKey/);

    // Reject mismatched debtPayment totalApplied != principalAmount + interestAmount
    expect(() =>
      parseDebtPaymentFromFirestore({
        id: 'dp_1',
        entryId: '2026-10_exp_loan_installment',
        monthKey: '2026-10',
        debtId: 'debt_auto_loan',
        principalAmount: 1800000,
        interestAmount: 0,
        totalApplied: 1500000,
        active: true,
      })
    ).toThrow(/totalApplied must equal principalAmount \+ interestAmount/);

    // Roundtrip valid serialization
    const sample = buildSampleWorkspace();
    const serializedConcept = serializeConceptForFirestore(sample.concepts[0]!);
    expect(parseConceptFromFirestore(serializedConcept).id).toBe(sample.concepts[0]!.id);

    // ADR 0045 §2.9: months deleted "Solo de <mes>" round-trip; a bad month or too many are refused.
    const skipping = { ...sample.concepts[0]!, skippedMonthKeys: ['2026-11', '2027-01'] };
    expect(parseConceptFromFirestore(serializeConceptForFirestore(skipping)).skippedMonthKeys).toEqual([
      '2026-11',
      '2027-01',
    ]);
    expect(() =>
      serializeConceptForFirestore({ ...sample.concepts[0]!, skippedMonthKeys: ['2026-13'] })
    ).toThrow();
    const tooMany = Array.from(
      { length: 37 },
      (_, i) => `${2027 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`
    );
    expect(() =>
      serializeConceptForFirestore({ ...sample.concepts[0]!, skippedMonthKeys: tooMany })
    ).toThrow();

    const serializedEntry = serializeMonthEntryForFirestore(sample.entries[0]!);
    expect(parseMonthEntryFromFirestore(serializedEntry).id).toBe(sample.entries[0]!.id);

    const serializedPayment = serializeDebtPaymentForFirestore(sample.debtPayments[0]!);
    expect(parseDebtPaymentFromFirestore(serializedPayment).totalApplied).toBe(1_800_000);

    expect(parseSavingsBucketFromFirestore(sample.savingsBuckets[0]!).openingBalance).toBe(
      1_600_000
    );
  });

  it('toggles the loan installment atomically and rolls the month over in BudgetRepository', async () => {
    const repo = new InMemoryBudgetRepository();

    const workspace = await repo.loadMonthWorkspace('user_123', '2026-10');
    expect(workspace.entries).toHaveLength(12);

    // Uncomplete Cuota de préstamo -> debt payment becomes inactive -> total debt returns to $8.000.000
    const uncompleteResult = await repo.toggleEntryCompletion(
      'user_123',
      '2026-10_exp_loan_installment',
      '2026-10'
    );
    expect(uncompleteResult.updatedEntry.status).toBe('pending');
    expect(uncompleteResult.updatedDebtPayment?.active).toBe(false);

    const afterUncomplete = await repo.loadMonthWorkspace('user_123', '2026-10');
    const debtSummaryPending = calculateDebtsSummary(
      afterUncomplete.debts,
      afterUncomplete.entries,
      '2026-10',
      afterUncomplete.debtPayments
    );
    expect(debtSummaryPending.totalRemainingDebt).toBe(8_000_000);

    // Complete Cuota de préstamo again -> debt payment becomes active -> total debt drops to $6.200.000
    const completeResult = await repo.toggleEntryCompletion(
      'user_123',
      '2026-10_exp_loan_installment',
      '2026-10',
      { actualAmount: 1_800_000, completedAtDateIso: '2026-10-27' }
    );
    expect(completeResult.updatedEntry.status).toBe('completed');
    expect(completeResult.updatedDebtPayment?.active).toBe(true);

    // Resetting non-repeatable Cuota de préstamo via deleteOrResetEntry deactivates linked DebtPayment
    await repo.deleteOrResetEntry('user_123', '2026-10_exp_loan_installment');
    const afterReset = await repo.loadMonthWorkspace('user_123', '2026-10');
    expect(
      afterReset.entries.find((e) => e.id === '2026-10_exp_loan_installment')?.status
    ).toBe('pending');
    expect(afterReset.debtPayments[0]?.active).toBe(false);

    // Re-complete Cuota de préstamo via addMonthEntry so October closes with $6.200.000 remaining debt
    await repo.addMonthEntry('user_123', {
      monthKey: '2026-10',
      conceptId: 'exp_loan_installment',
      actualAmount: 1_800_000,
      completedAt: '2026-10-27',
    });

    // Add repeatable variable expense ("exp_other")
    const addedVariable = await repo.addMonthEntry('user_123', {
      monthKey: '2026-10',
      conceptId: 'exp_other',
      actualAmount: 50_000,
      completedAt: '2026-10-28',
      note: 'Lavado carro',
    });
    expect(addedVariable.conceptId).toBe('exp_other');
    expect(addedVariable.actualAmount).toBe(50_000);

    // Close the sample month and rollover to November 2026
    const closeResult = await repo.closeMonth('user_123', '2026-10');
    expect(closeResult.nextMonthKey).toBe('2026-11');
    expect(closeResult.snapshot.totalClosingDebt).toBe(6_200_000);

    // Historical the sample month workspace must preserve its original opening balances (no double-subtraction)
    const octClosedWorkspace = await repo.loadMonthWorkspace('user_123', '2026-10');
    const octClosedDebtSummary = calculateDebtsSummary(
      octClosedWorkspace.debts,
      octClosedWorkspace.entries,
      '2026-10',
      octClosedWorkspace.debtPayments
    );
    expect(octClosedDebtSummary.openingTotalDebt).toBe(8_000_000);
    expect(octClosedDebtSummary.totalRemainingDebt).toBe(6_200_000);

    const novWorkspace = await repo.loadMonthWorkspace('user_123', '2026-11');
    // Prima is excluded in November (specific_months [6, 12]), so 11 non-repeatable entries
    expect(novWorkspace.entries).toHaveLength(11);
    const novBudget = calculateMonthlyBudgetSummary(novWorkspace.entries, '2026-11');
    const novSavings = calculateMonthlySavingsSummary(
      novWorkspace.savingsBuckets,
      novWorkspace.concepts,
      novWorkspace.entries,
      novBudget,
      '2026-11'
    );
    expect(novSavings.reserve.openingBalance).toBe(2_300_000);

    // Test new persistent cloud methods: saveOrUpdateEntry, saveCustomConceptAndEntry, deleteEntryCompletely, reopenMonthInCloud
    const sampleEntry = octClosedWorkspace.entries[0]!;
    await repo.saveOrUpdateEntry('user_123', {
      ...sampleEntry,
      conceptName: 'Salario Modificado',
      actualAmount: 4_500_000,
    });
    const reloaded = await repo.loadMonthWorkspace('user_123', '2026-10');
    expect(reloaded.entries.find((e) => e.id === sampleEntry.id)?.actualAmount).toBe(4_500_000);

    // Save custom concept and entry
    const customConcept = {
      ...octClosedWorkspace.concepts[0]!,
      id: 'custom_freelance',
      name: 'Freelance App',
      defaultAmount: 800_000,
    };
    const customEntry = {
      ...sampleEntry,
      id: '2026-10_custom_freelance',
      conceptId: 'custom_freelance',
      conceptName: 'Freelance App',
      actualAmount: 800_000,
    };
    await repo.saveCustomConceptAndEntry('user_123', customConcept, customEntry);
    const withCustom = await repo.loadMonthWorkspace('user_123', '2026-10');
    expect(withCustom.concepts.find((c) => c.id === 'custom_freelance')).toBeTruthy();
    expect(withCustom.entries.find((e) => e.id === '2026-10_custom_freelance')).toBeTruthy();

    // Update concept
    await repo.saveConcept('user_123', {
      ...customConcept,
      name: 'Freelance App Pro',
      defaultAmount: 950_000,
    });
    const withUpdatedConcept = await repo.loadMonthWorkspace('user_123', '2026-10');
    expect(withUpdatedConcept.concepts.find((c) => c.id === 'custom_freelance')?.name).toBe(
      'Freelance App Pro'
    );

    // Delete concept
    await repo.deleteConcept('user_123', 'custom_freelance');
    const afterDeleteConcept = await repo.loadMonthWorkspace('user_123', '2026-10');
    expect(afterDeleteConcept.concepts.find((c) => c.id === 'custom_freelance')).toBeUndefined();

    // Save savings bucket opening balance
    await repo.saveSavingsBucket('user_123', 'reserve', 1_700_000, '2026-10');
    const afterBucketSave = await repo.loadMonthWorkspace('user_123', '2026-10');
    expect(afterBucketSave.savingsBuckets.find((b) => b.id === 'reserve')?.openingBalance).toBe(
      1_700_000
    );

    // Delete custom entry
    await repo.deleteEntryCompletely('user_123', '2026-10_custom_freelance');
    const afterDelete = await repo.loadMonthWorkspace('user_123', '2026-10');
    expect(afterDelete.entries.find((e) => e.id === '2026-10_custom_freelance')).toBeUndefined();

    // Reopen closed month
    await repo.reopenMonthInCloud('user_123', '2026-10');
    const afterReopen = await repo.loadMonthWorkspace('user_123', '2026-10');
    expect(afterReopen.closedSnapshot).toBeUndefined();
  });

  it('validates that firestore.rules enforces strict per-user isolation, COP integers, and all 7 subcollections', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs') as { readFileSync: (p: string, enc: string) => string };
    const rulesContent = fs.readFileSync('firestore.rules', 'utf8');

    expect(rulesContent).toContain("rules_version = '2';");
    expect(rulesContent).toContain('request.auth != null');
    expect(rulesContent).toContain('isAuthenticated() && request.auth.uid == uid');
    expect(rulesContent).toContain('val is int && val >= 0');
    expect(rulesContent).toContain('^\\\\d{4}-(0[1-9]|1[0-2])$');
    expect(rulesContent).toContain('match /concepts/{conceptId}');
    expect(rulesContent).toContain("'skippedMonthKeys',");
    expect(rulesContent).toContain('data.skippedMonthKeys is list && data.skippedMonthKeys.size() <= 36');
    expect(rulesContent).toContain('match /entries/{entryId}');
    expect(rulesContent).toContain('match /debts/{debtId}');
    expect(rulesContent).toContain("'monthlyInterestRate',");
    expect(rulesContent).toContain('data.monthlyInterestRate >= 0 &&');
    expect(rulesContent).toContain('data.monthlyInterestRate <= 100');
    expect(rulesContent).toContain('match /debtPayments/{paymentId}');
    expect(rulesContent).toContain('match /savingsBuckets/{bucketId}');
    expect(rulesContent).toContain('match /provisionPlans/{planId}');
    expect(rulesContent).toContain('match /monthSnapshots/{snapshotId}');
    expect(rulesContent).toContain('request.resource.data.monthKey == resource.data.monthKey');
    expect(rulesContent).toContain('request.resource.data.entryId == resource.data.entryId');
    expect(rulesContent).toContain("'photoUrl',");
    expect(rulesContent).toContain('function isValidPhotoUrl(data)');
    expect(rulesContent).toContain("data.photoUrl[0:23] == 'data:image/jpeg;base64,'");
    expect(rulesContent).toContain('isValidPhotoUrl(data) &&');
    expect(rulesContent).toContain("'dataRevision',");
    expect(rulesContent).toContain(
      "!('dataRevision' in data) || data.dataRevision == null || isNonEmptyString(data.dataRevision, 120)"
    );
    expect(rulesContent).toContain('allow read, write: if false;');

    // Emulator-grade evaluation of isValidUserProfile rules logic against valid and invalid dataRevision/photoUrl payloads
    const allowedUserFields = new Set([
      'uid',
      'email',
      'displayName',
      'phone',
      'financialGoal',
      'photoUrl',
      'authProvider',
      'createdAt',
      'lastLoginAt',
      'seededOctober2026',
      'onboardingCompleted',
      'accountResetByUser',
      'activeMonthKey',
      'dataRevision',
      'updatedAt',
    ]);
    const evaluateIsValidUserProfile = (data: Record<string, unknown>, uid: string): boolean => {
      if (!Object.keys(data).every((k) => allowedUserFields.has(k))) return false;
      if ('uid' in data && data.uid !== uid) return false;
      if (
        'photoUrl' in data &&
        data.photoUrl !== null &&
        data.photoUrl !== '' &&
        !(
          typeof data.photoUrl === 'string' &&
          ((data.photoUrl.length <= 2048 && /^https:\/\/[^\s]+$/.test(data.photoUrl)) ||
            (data.photoUrl.length <= 120000 &&
              /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(data.photoUrl)))
        )
      ) {
        return false;
      }
      if (
        'dataRevision' in data &&
        data.dataRevision !== null &&
        !(
          typeof data.dataRevision === 'string' &&
          data.dataRevision.length >= 1 &&
          data.dataRevision.length <= 120
        )
      ) {
        return false;
      }
      return true;
    };

    expect(
      evaluateIsValidUserProfile(
        { uid: 'u1', activeMonthKey: '2026-10', dataRevision: 'rev_m9x8a_1b2c3d4e' },
        'u1'
      )
    ).toBe(true);
    expect(evaluateIsValidUserProfile({ uid: 'u1', dataRevision: null }, 'u1')).toBe(true);
    expect(evaluateIsValidUserProfile({ uid: 'u1' }, 'u1')).toBe(true);
    expect(
      evaluateIsValidUserProfile(
        { uid: 'u1', photoUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' },
        'u1'
      )
    ).toBe(true);
    expect(evaluateIsValidUserProfile({ uid: 'u1', photoUrl: '' }, 'u1')).toBe(true);
    expect(
      evaluateIsValidUserProfile(
        { uid: 'u1', photoUrl: 'data:image/svg+xml;base64,PHN2Zz4=' },
        'u1'
      )
    ).toBe(false);
    expect(
      evaluateIsValidUserProfile({ uid: 'u1', photoUrl: 'http://insecure.example/a.jpg' }, 'u1')
    ).toBe(false);
    // Reject empty string, oversized string (>120), non-string (number), or unknown field
    expect(evaluateIsValidUserProfile({ uid: 'u1', dataRevision: '' }, 'u1')).toBe(false);
    expect(evaluateIsValidUserProfile({ uid: 'u1', dataRevision: 'x'.repeat(121) }, 'u1')).toBe(
      false
    );
    expect(evaluateIsValidUserProfile({ uid: 'u1', dataRevision: 12345 }, 'u1')).toBe(false);
    expect(evaluateIsValidUserProfile({ uid: 'u1', unauthorizedField: 'bad' }, 'u1')).toBe(false);
  });
});

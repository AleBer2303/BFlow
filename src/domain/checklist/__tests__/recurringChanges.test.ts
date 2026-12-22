/**
 * ADR 0045: changes to a recurring movement across months — the card a concept plans with,
 * "Este y los siguientes" (inactiveFromMonthKey) and the propagation to the next open months.
 */

import {
  conceptRepeatsAfterMonth,
  ensureMonthPlan,
  getAvailableConcepts,
  isConceptActiveInMonth,
  isConceptSkippedInMonth,
  MAX_SKIPPED_MONTH_KEYS,
  propagateConceptChangeToLaterMonths,
  registerMovement,
  uncompleteMovement,
  withConceptAccountDefaults,
  withConceptDueDayDefault,
  withoutSkippedMonth,
  withSkippedMonth,
  type Concept,
  type MonthEntry,
} from '../../index';

const netflix: Concept = {
  id: 'exp_netflix',
  name: 'Netflix',
  type: 'expense',
  group: 'fixed',
  defaultAmount: 40_000,
  allowMultiplePerMonth: false,
  recurrence: { kind: 'monthly' },
  archived: false,
  order: 1,
};

function pending(monthKey: string, overrides: Partial<MonthEntry> = {}): MonthEntry {
  return {
    id: `${monthKey}_exp_netflix`,
    monthKey,
    conceptId: 'exp_netflix',
    conceptName: 'Netflix',
    type: 'expense',
    group: 'fixed',
    plannedAmount: 40_000,
    actualAmount: 40_000,
    status: 'pending',
    ...overrides,
  };
}

describe('domain/checklist — default card of a concept (ADR 0045)', () => {
  it('plans the next months with the card the concept keeps', () => {
    const withCard = { ...netflix, defaultAccountId: 'acc_visa', defaultAccountRole: 'purchase' as const };
    const [planned] = ensureMonthPlan('2026-12', [withCard], []);
    expect(planned).toMatchObject({ accountId: 'acc_visa', accountRole: 'purchase', status: 'pending' });

    const withoutRole = { ...netflix, defaultAccountId: 'acc_debit' };
    const [plannedDebit] = ensureMonthPlan('2026-12', [withoutRole], []);
    expect(plannedDebit?.accountId).toBe('acc_debit');
    expect(plannedDebit).not.toHaveProperty('accountRole');

    const [plain] = ensureMonthPlan('2026-12', [netflix], []);
    expect(plain).not.toHaveProperty('accountId');
  });

  it('keeps the link of the movement just saved, or removes it', () => {
    const linked = withConceptAccountDefaults(netflix, { accountId: 'acc_visa', accountRole: 'payment' });
    expect(linked).toMatchObject({ defaultAccountId: 'acc_visa', defaultAccountRole: 'payment' });

    const debitOnly = withConceptAccountDefaults(linked, { accountId: 'acc_debit' });
    expect(debitOnly.defaultAccountId).toBe('acc_debit');
    expect(debitOnly).not.toHaveProperty('defaultAccountRole');

    const unlinked = withConceptAccountDefaults(linked, {});
    expect(unlinked).not.toHaveProperty('defaultAccountId');
    expect(unlinked).not.toHaveProperty('defaultAccountRole');
  });
});

describe('domain/checklist — the card of the previous month (ADR 0045 §2.8)', () => {
  it('starts each planned movement with the card its concept had the month before', () => {
    const [planned] = ensureMonthPlan('2027-01', [netflix], [], [
      pending('2026-12', { accountId: 'acc_visa', accountRole: 'purchase' }),
    ]);
    expect(planned).toMatchObject({ accountId: 'acc_visa', accountRole: 'purchase', status: 'pending' });

    const [paymentOnly] = ensureMonthPlan('2027-01', [netflix], [], [
      pending('2026-12', { accountId: 'acc_debit' }),
    ]);
    expect(paymentOnly?.accountId).toBe('acc_debit');
    expect(paymentOnly).not.toHaveProperty('accountRole');
  });

  it('prefers the previous month to the concept default, and uses the default without one', () => {
    const withCard = { ...netflix, defaultAccountId: 'acc_visa', defaultAccountRole: 'purchase' as const };
    const [unlinked] = ensureMonthPlan('2027-01', [withCard], [], [pending('2026-12')]);
    expect(unlinked).not.toHaveProperty('accountId');

    const [fromDefault] = ensureMonthPlan('2027-01', [withCard], [], [
      { ...pending('2026-12'), id: '2026-12_exp_gym', conceptId: 'exp_gym' },
    ]);
    expect(fromDefault).toMatchObject({ accountId: 'acc_visa', accountRole: 'purchase' });
  });
});

describe('domain/checklist — a concept stopped with "Este y los siguientes" (ADR 0045)', () => {
  const stopped: Concept = { ...netflix, inactiveFromMonthKey: '2026-11' };

  it('applies before its stop month and never from it on', () => {
    expect(isConceptActiveInMonth(stopped, '2026-10')).toBe(true);
    expect(isConceptActiveInMonth(stopped, '2026-11')).toBe(false);
    expect(isConceptActiveInMonth(stopped, '2027-03')).toBe(false);
    expect(ensureMonthPlan('2026-12', [stopped], [])).toEqual([]);
    expect(getAvailableConcepts([stopped], [], '2026-12', 'expense')).toEqual([]);
  });

  it('asks how far a deletion goes only for movements that come back later', () => {
    expect(conceptRepeatsAfterMonth(netflix, '2026-11')).toBe(true);
    expect(conceptRepeatsAfterMonth({ ...netflix, inactiveFromMonthKey: '2026-12' }, '2026-11')).toBe(false);
    expect(conceptRepeatsAfterMonth({ ...netflix, inactiveFromMonthKey: '2027-02' }, '2026-11')).toBe(true);
    expect(conceptRepeatsAfterMonth({ ...netflix, allowMultiplePerMonth: true }, '2026-11')).toBe(false);
    expect(conceptRepeatsAfterMonth({ ...netflix, archived: true }, '2026-11')).toBe(false);
    expect(
      conceptRepeatsAfterMonth({ ...netflix, recurrence: { kind: 'specific_months', months: [11] } }, '2026-11')
    ).toBe(false);
    expect(
      conceptRepeatsAfterMonth({ ...netflix, recurrence: { kind: 'specific_months', months: [6, 12] } }, '2026-06')
    ).toBe(true);
  });
});

describe('domain/checklist — propagateConceptChangeToLaterMonths (ADR 0045)', () => {
  const entries: MonthEntry[] = [
    pending('2026-10', { status: 'completed', completedAt: '2026-10-05' }),
    pending('2026-11'),
    pending('2026-12'),
    pending('2027-01', { status: 'completed', completedAt: '2027-01-03' }),
    pending('2027-02'),
    {
      ...pending('2026-12'),
      id: '2026-12_exp_gym',
      conceptId: 'exp_gym',
      conceptName: 'Gimnasio',
    },
  ];
  const openMonthKeys = ['2026-11', '2026-12', '2027-01'];

  it('rewrites only the pending movements of the next open months', () => {
    const result = propagateConceptChangeToLaterMonths({
      entries,
      concept: { ...netflix, name: 'Netflix Premium', defaultAmount: 55_000 },
      previousConcept: netflix,
      fromMonthKey: '2026-12',
      openMonthKeys,
      changes: {
        conceptName: 'Netflix Premium',
        amount: 55_000,
        group: 'variable',
        accountLink: { accountId: 'acc_visa', accountRole: 'purchase' },
      },
    });

    expect(result.updatedEntries.map((e) => e.id)).toEqual(['2026-12_exp_netflix']);
    expect(result.updatedEntries[0]).toMatchObject({
      conceptName: 'Netflix Premium',
      group: 'variable',
      plannedAmount: 55_000,
      actualAmount: 55_000,
      accountId: 'acc_visa',
      accountRole: 'purchase',
    });
    expect(result.removedEntries).toEqual([]);
    const byId = new Map(result.entries.map((e) => [e.id, e]));
    // Before the month of the change, paid movements and closed months stay as they were.
    expect(byId.get('2026-11_exp_netflix')).toEqual(pending('2026-11'));
    expect(byId.get('2027-01_exp_netflix')?.status).toBe('completed');
    expect(byId.get('2027-02_exp_netflix')).toEqual(pending('2027-02'));
    expect(byId.get('2026-12_exp_gym')?.conceptName).toBe('Gimnasio');
    expect(result.entries).toHaveLength(entries.length);
  });

  it('inherits, propagates and clears timely payment dates (dueDate / defaultDueDay, ADR 0047)', () => {
    const withDueDay = withConceptDueDayDefault(netflix, '2026-10-31');
    expect(withDueDay.defaultDueDay).toBe(31);
    expect(withConceptDueDayDefault(withDueDay, null).defaultDueDay).toBeUndefined();

    // Planning short months clamps day 31 and never copies completedAt.
    const febEntries = ensureMonthPlan('2026-02', [withDueDay], []);
    expect(febEntries[0]).toMatchObject({ status: 'pending', dueDate: '2026-02-28' });
    expect(febEntries[0]?.completedAt).toBeUndefined();

    // Previous month entry dueDate wins over defaultDueDay.
    const prevWithDay10: MonthEntry = {
      ...pending('2026-10'),
      dueDate: '2026-10-10',
      status: 'completed',
      completedAt: '2026-10-09',
    };
    const novEntries = ensureMonthPlan('2026-11', [withDueDay], [], [prevWithDay10]);
    expect(novEntries[0]).toMatchObject({ status: 'pending', dueDate: '2026-11-10' });
    expect(novEntries[0]?.completedAt).toBeUndefined();

    // Propagating a new dueDay updates later open pending entries and clears with null.
    const propagated = propagateConceptChangeToLaterMonths({
      entries: [pending('2026-11'), pending('2026-12'), pending('2027-02')],
      concept: withDueDay,
      previousConcept: netflix,
      fromMonthKey: '2026-11',
      openMonthKeys: ['2026-11', '2026-12', '2027-02'],
      changes: { dueDay: 31 },
    });
    expect(propagated.updatedEntries.map((e) => e.dueDate)).toEqual([
      '2026-11-30',
      '2026-12-31',
      '2027-02-28',
    ]);

    const cleared = propagateConceptChangeToLaterMonths({
      entries: propagated.entries,
      concept: netflix,
      previousConcept: withDueDay,
      fromMonthKey: '2026-11',
      openMonthKeys: ['2026-11', '2026-12', '2027-02'],
      changes: { dueDay: null },
    });
    expect(cleared.updatedEntries.every((e) => e.dueDate === undefined)).toBe(true);

    // Completing preserves/updates dueDate and uncompleting keeps dueDate while clearing completedAt.
    const completed = registerMovement(novEntries, [withDueDay], {
      monthKey: '2026-11',
      conceptId: netflix.id,
      actualAmount: 45_000,
      completedAt: '2026-11-08',
      dueDate: '2026-11-12',
    });
    expect(completed[0]).toMatchObject({
      status: 'completed',
      dueDate: '2026-11-12',
      completedAt: '2026-11-08',
    });

    const reverted = uncompleteMovement(completed, completed[0]!.id);
    expect(reverted[0]).toMatchObject({ status: 'pending', dueDate: '2026-11-12' });
    expect(reverted[0]?.completedAt).toBeUndefined();
  });

  it('removes the card from the next months when the movement no longer goes through one', () => {
    const linked = entries.map((e) =>
      e.id === '2026-12_exp_netflix' ? { ...e, accountId: 'acc_visa', accountRole: 'purchase' as const } : e
    );
    const result = propagateConceptChangeToLaterMonths({
      entries: linked,
      concept: netflix,
      previousConcept: netflix,
      fromMonthKey: '2026-12',
      openMonthKeys,
      changes: { accountLink: {} },
    });
    expect(result.updatedEntries).toHaveLength(1);
    expect(result.updatedEntries[0]).not.toHaveProperty('accountId');
    expect(result.updatedEntries[0]).not.toHaveProperty('accountRole');
  });

  it('changes nothing when nothing changed', () => {
    const result = propagateConceptChangeToLaterMonths({
      entries,
      concept: netflix,
      previousConcept: netflix,
      fromMonthKey: '2026-11',
      openMonthKeys,
      changes: { conceptName: 'Netflix', amount: 40_000, accountLink: {} },
    });
    expect(result.updatedEntries).toEqual([]);
    expect(result.removedEntries).toEqual([]);
    expect(result.entries).toEqual(entries);
  });

  it('removes the pending movements of the months the change stops, never a paid one', () => {
    const result = propagateConceptChangeToLaterMonths({
      entries,
      concept: { ...netflix, inactiveFromMonthKey: '2026-11' },
      previousConcept: netflix,
      fromMonthKey: '2026-11',
      openMonthKeys,
      changes: {},
    });
    expect(result.removedEntries.map((e) => e.id)).toEqual([
      '2026-11_exp_netflix',
      '2026-12_exp_netflix',
    ]);
    expect(result.entries.some((e) => e.id === '2027-01_exp_netflix')).toBe(true);
    // February is not open yet: it will simply never be planned.
    expect(result.entries.some((e) => e.id === '2027-02_exp_netflix')).toBe(true);
  });

  it('leaves alone a pending movement that was already outside the recurrence', () => {
    const june = { ...netflix, recurrence: { kind: 'specific_months' as const, months: [6] as const } };
    const result = propagateConceptChangeToLaterMonths({
      entries,
      concept: { ...june, recurrence: { kind: 'specific_months', months: [6] } },
      previousConcept: june,
      fromMonthKey: '2026-11',
      openMonthKeys,
      changes: { amount: 41_000 },
    });
    expect(result.removedEntries).toEqual([]);
    expect(result.updatedEntries.map((e) => e.plannedAmount)).toEqual([41_000, 41_000]);
  });

  it('never removes movements of a repeatable concept', () => {
    const repeatable = { ...netflix, allowMultiplePerMonth: true };
    const result = propagateConceptChangeToLaterMonths({
      entries,
      concept: { ...repeatable, inactiveFromMonthKey: '2026-11' },
      previousConcept: repeatable,
      fromMonthKey: '2026-11',
      openMonthKeys,
      changes: {},
    });
    expect(result.removedEntries).toEqual([]);
  });

  it('rejects an invalid starting month', () => {
    expect(() =>
      propagateConceptChangeToLaterMonths({
        entries,
        concept: netflix,
        previousConcept: netflix,
        fromMonthKey: '2026-13',
        openMonthKeys,
        changes: {},
      })
    ).toThrow();
  });
});

describe('months deleted "Solo de <mes>" (ADR 0045 §2.9)', () => {
  it('a skipped month is not planned again, the others are', () => {
    const skipping = withSkippedMonth(netflix, '2027-01');
    expect(skipping.skippedMonthKeys).toEqual(['2027-01']);
    expect(isConceptSkippedInMonth(skipping, '2027-01')).toBe(true);

    expect(ensureMonthPlan('2027-01', [skipping], [])).toEqual([]);
    expect(ensureMonthPlan('2027-02', [skipping], [])).toHaveLength(1);
    // Still offered when adding a movement by hand.
    expect(isConceptActiveInMonth(skipping, '2027-01')).toBe(true);
  });

  it('only remembers months the concept would plan', () => {
    expect(withSkippedMonth({ ...netflix, allowMultiplePerMonth: true }, '2027-01')).toEqual({
      ...netflix,
      allowMultiplePerMonth: true,
    });
    const stopped = { ...netflix, inactiveFromMonthKey: '2027-01' };
    expect(withSkippedMonth(stopped, '2027-02')).toBe(stopped);
    const june = { ...netflix, recurrence: { kind: 'specific_months' as const, months: [6 as const] } };
    expect(withSkippedMonth(june, '2027-01')).toBe(june);
    // A one-off month of its own is remembered: a re-planned June must not bring it back.
    expect(withSkippedMonth(june, '2027-06').skippedMonthKeys).toEqual(['2027-06']);
    const skipping = withSkippedMonth(netflix, '2027-01');
    expect(withSkippedMonth(skipping, '2027-01')).toBe(skipping);
    expect(() => withSkippedMonth(netflix, '2027-13')).toThrow();
  });

  it('keeps the most recent months, in order', () => {
    let concept = netflix;
    for (let i = 0; i < MAX_SKIPPED_MONTH_KEYS + 4; i += 1) {
      const year = 2027 + Math.floor(i / 12);
      concept = withSkippedMonth(concept, `${year}-${String((i % 12) + 1).padStart(2, '0')}`);
    }
    concept = withSkippedMonth(concept, '2026-12');
    expect(concept.skippedMonthKeys).toHaveLength(MAX_SKIPPED_MONTH_KEYS);
    expect(concept.skippedMonthKeys?.[0]).toBe('2027-05');
    expect(concept.skippedMonthKeys?.at(-1)).toBe('2030-04');
  });

  it('registering it again forgets the month', () => {
    const skipping = withSkippedMonth(withSkippedMonth(netflix, '2027-01'), '2027-03');
    expect(withoutSkippedMonth(skipping, '2027-01').skippedMonthKeys).toEqual(['2027-03']);
    const cleared = withoutSkippedMonth(withSkippedMonth(netflix, '2027-01'), '2027-01');
    expect(cleared).toEqual(netflix);
    expect('skippedMonthKeys' in cleared).toBe(false);
    expect(withoutSkippedMonth(netflix, '2027-01')).toBe(netflix);
  });
});

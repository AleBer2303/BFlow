/**
 * ADR 0045: deleting and editing recurring movements across months. Reproduces the two reported
 * cases: a movement deleted in November came back after closing October again, and the card
 * linked to a movement in November did not reach December.
 */

import { FirestoreBudgetRepository } from '../../../../data/repositories/budgetRepository';
import { DEMO_USER, type BFlowAuthUser } from '../../../../platform/auth/authAdapter';
import {
  cancelPendingPersistedAccountSave,
  clearPersistedAccount,
} from '../../../../platform/storage/accountCache';
import {
  clearOfflineWriteQueue,
  loadOfflineWriteQueue,
} from '../../../../platform/storage/offlineWriteQueue';
import { useBudgetStore } from '../useBudgetStore';

const CLOUD_USER: BFlowAuthUser = {
  uid: 'uid_cloud_test_recurring',
  email: 'demo@bflow.example',
  displayName: 'Demo',
  authProvider: 'password',
  provider: 'firebase',
};

const GYM_NOV = '2026-11_exp_gym';
const GYM_DEC = '2026-12_exp_gym';
const PHONE_NOV = '2026-11_exp_phone_plan';
const PHONE_DEC = '2026-12_exp_phone_plan';

function store() {
  return useBudgetStore.getState();
}

function entry(id: string) {
  return store().entries.find((e) => e.id === id);
}

function permanentError(): Error {
  return Object.assign(new Error('Missing or insufficient permissions.'), {
    code: 'permission-denied',
  });
}

async function createVisa(monthKey: string) {
  const account = await store().createFinancialAccount(monthKey, {
    type: 'credit',
    name: 'Visa',
    institution: 'Banco Uno',
    openingBalance: 0,
  });
  if (!account) throw new Error('Expected the card to be created');
  return account;
}

/** Edits a movement keeping its name and amount, as the edit form sends it. */
async function editKeeping(entryId: string, updates: Partial<Parameters<ReturnType<typeof store>['editEntry']>[1]>) {
  const target = entry(entryId);
  if (!target) throw new Error(`Missing entry ${entryId}`);
  await store().editEntry(entryId, {
    conceptName: target.conceptName,
    actualAmount: target.actualAmount > 0 ? target.actualAmount : target.plannedAmount,
    plannedAmount: target.actualAmount > 0 ? target.actualAmount : target.plannedAmount,
    persistMonthly: true,
    ...updates,
  });
}

describe('store — recurring movements across months (ADR 0045)', () => {
  function clearCloudUserStorage() {
    cancelPendingPersistedAccountSave(CLOUD_USER.uid);
    clearPersistedAccount(CLOUD_USER.uid);
    clearOfflineWriteQueue(CLOUD_USER.uid);
  }

  beforeEach(() => {
    clearCloudUserStorage();
    useBudgetStore.setState({ authUser: DEMO_USER, needsOnboarding: false });
    store().resetToSampleWorkspace();
  });

  afterEach(() => {
    clearCloudUserStorage();
    jest.restoreAllMocks();
  });

  describe('case 1: a movement deleted in November', () => {
    it('stays deleted after reopening and closing October again ("Solo este mes")', async () => {
      await store().closeCurrentMonth('2026-11-01T00:00:00.000Z');
      expect(store().activeMonthKey).toBe('2026-11');
      expect(entry(GYM_NOV)?.status).toBe('pending');

      await store().deleteEntryById(GYM_NOV, { scope: 'month' });
      expect(entry(GYM_NOV)).toBeUndefined();

      // Back to October to adjust something, and close it again.
      await store().reopenClosedMonth('2026-10');
      await editKeeping('2026-10_exp_internet', { actualAmount: 99_000, plannedAmount: 99_000 });
      await store().closeCurrentMonth('2026-11-02T00:00:00.000Z');

      expect(store().activeMonthKey).toBe('2026-11');
      expect(entry(GYM_NOV)).toBeUndefined();
      // "Solo este mes": December still plans it.
      await store().closeCurrentMonth('2026-12-01T00:00:00.000Z');
      expect(entry(GYM_DEC)?.status).toBe('pending');
    });

    it('stays deleted after deleting the month and closing the one before again (§2.9)', async () => {
      await store().closeCurrentMonth('2026-11-01T00:00:00.000Z');
      await store().deleteEntryById(GYM_NOV, { scope: 'month' });
      expect(store().concepts.find((c) => c.id === 'exp_gym')?.skippedMonthKeys).toEqual(['2026-11']);
      await store().closeCurrentMonth('2026-12-01T00:00:00.000Z');
      expect(entry(GYM_DEC)?.status).toBe('pending');

      // The reported case: delete December and November, then close October again.
      await store().deleteOrRevertMonth('2026-12');
      await store().deleteOrRevertMonth('2026-11');
      expect(store().activeMonthKey).toBe('2026-10');
      await store().closeCurrentMonth('2026-11-02T00:00:00.000Z');

      expect(store().activeMonthKey).toBe('2026-11');
      expect(entry(GYM_NOV)).toBeUndefined();
      await store().closeCurrentMonth('2026-12-02T00:00:00.000Z');
      expect(entry(GYM_DEC)?.status).toBe('pending');
    });

    it('a movement that does not repeat stays deleted too after re-planning its month', async () => {
      await store().closeCurrentMonth('2026-11-01T00:00:00.000Z');
      await store().createCustomConceptAndMovement({
        monthKey: '2026-11',
        name: 'Regalo',
        type: 'expense',
        group: 'variable',
        amount: 50_000,
        persistMonthly: false,
        markCompleted: false,
      });
      const gift = store().concepts.find((c) => c.name === 'Regalo')!;
      await store().deleteEntryById(`2026-11_${gift.id}`);

      await store().deleteOrRevertMonth('2026-11');
      await store().closeCurrentMonth('2026-11-02T00:00:00.000Z');
      expect(store().entries.some((e) => e.conceptId === gift.id)).toBe(false);
    });

    it('registering it again in that month plans it there again', async () => {
      await store().closeCurrentMonth('2026-11-01T00:00:00.000Z');
      await store().deleteEntryById(GYM_NOV, { scope: 'month' });

      await store().addOrCompleteMovement({
        monthKey: '2026-11',
        conceptId: 'exp_gym',
        completedAt: '2026-11-05',
      });
      expect(entry(GYM_NOV)?.status).toBe('completed');
      expect(store().concepts.find((c) => c.id === 'exp_gym')?.skippedMonthKeys).toBeUndefined();
    });

    it('"Este y los siguientes" stops the concept and removes it from the next open months', async () => {
      await store().closeCurrentMonth('2026-11-01T00:00:00.000Z');
      await store().closeCurrentMonth('2026-12-01T00:00:00.000Z');
      expect(entry(GYM_DEC)?.status).toBe('pending');

      // Back to November (December already exists) and delete it from there on.
      await store().reopenClosedMonth('2026-11');
      await store().deleteEntryById(GYM_NOV, { scope: 'following' });

      expect(entry(GYM_NOV)).toBeUndefined();
      expect(entry(GYM_DEC)).toBeUndefined();
      expect(store().concepts.find((c) => c.id === 'exp_gym')?.inactiveFromMonthKey).toBe('2026-11');
      // October keeps its movement: the deletion goes forward only.
      expect(entry('2026-10_exp_gym')).toBeDefined();

      await store().closeCurrentMonth('2026-12-02T00:00:00.000Z');
      await store().closeCurrentMonth('2027-01-01T00:00:00.000Z');
      expect(entry('2027-01_exp_gym')).toBeUndefined();
    });

    it('keeps a paid movement of a later month when deleting "Este y los siguientes"', async () => {
      await store().closeCurrentMonth('2026-11-01T00:00:00.000Z');
      await store().closeCurrentMonth('2026-12-01T00:00:00.000Z');
      await store().toggleEntryStatus(GYM_DEC, '2026-12-03');
      await store().reopenClosedMonth('2026-11');

      await store().deleteEntryById(GYM_NOV, { scope: 'following' });

      expect(entry(GYM_DEC)?.status).toBe('completed');
    });
  });

  describe('case 2: a card linked to a movement in November', () => {
    it('reaches December when December is planned afterwards', async () => {
      await store().closeCurrentMonth('2026-11-01T00:00:00.000Z');
      const visa = await createVisa('2026-11');

      await editKeeping(PHONE_NOV, { accountId: visa.id, accountRole: 'purchase' });
      expect(entry(PHONE_NOV)?.accountId).toBe(visa.id);
      expect(store().concepts.find((c) => c.id === 'exp_phone_plan')).toMatchObject({
        defaultAccountId: visa.id,
        defaultAccountRole: 'purchase',
      });

      await store().closeCurrentMonth('2026-12-01T00:00:00.000Z');
      expect(entry(PHONE_DEC)).toMatchObject({ accountId: visa.id, accountRole: 'purchase' });
    });

    it('reaches December when December already exists, with the new amount too', async () => {
      await store().closeCurrentMonth('2026-11-01T00:00:00.000Z');
      await store().closeCurrentMonth('2026-12-01T00:00:00.000Z');
      const visa = await createVisa('2026-11');
      await store().reopenClosedMonth('2026-11');

      await editKeeping(PHONE_NOV, {
        accountId: visa.id,
        accountRole: 'purchase',
        actualAmount: 77_000,
        plannedAmount: 77_000,
      });

      expect(entry(PHONE_DEC)).toMatchObject({
        accountId: visa.id,
        plannedAmount: 77_000,
        actualAmount: 77_000,
        status: 'pending',
      });
      // October is before the edit and stays as it was.
      expect(entry('2026-10_exp_phone_plan')?.accountId).toBeUndefined();

      // Removing the card in November removes it from December too.
      await editKeeping(PHONE_NOV, { accountId: null });
      expect(entry(PHONE_DEC)?.accountId).toBeUndefined();
      expect(store().concepts.find((c) => c.id === 'exp_phone_plan')?.defaultAccountId).toBeUndefined();
    });

    it('does not touch a closed later month', async () => {
      await store().closeCurrentMonth('2026-11-01T00:00:00.000Z');
      await store().closeCurrentMonth('2026-12-01T00:00:00.000Z');
      const visa = await createVisa('2026-10');
      await store().reopenClosedMonth('2026-10');

      // November is still closed: its movements are history.
      await editKeeping('2026-10_exp_phone_plan', { accountId: visa.id });
      expect(entry(PHONE_NOV)?.accountId).toBeUndefined();
      expect(entry(PHONE_DEC)?.accountId).toBe(visa.id);
    });

    it('turning "Mantener cada mes" off removes the pending movement of the next months', async () => {
      await store().closeCurrentMonth('2026-11-01T00:00:00.000Z');
      await store().closeCurrentMonth('2026-12-01T00:00:00.000Z');
      await store().reopenClosedMonth('2026-11');

      await editKeeping(PHONE_NOV, { persistMonthly: false });

      expect(entry(PHONE_NOV)).toBeDefined();
      expect(entry(PHONE_DEC)).toBeUndefined();
    });

    it('a card chosen when registering a movement becomes the default too', async () => {
      await store().closeCurrentMonth('2026-11-01T00:00:00.000Z');
      await store().closeCurrentMonth('2026-12-01T00:00:00.000Z');
      const visa = await createVisa('2026-11');
      await store().reopenClosedMonth('2026-11');

      await store().addOrCompleteMovement({
        monthKey: '2026-11',
        conceptId: 'exp_phone_plan',
        completedAt: '2026-11-04',
        accountId: visa.id,
        accountRole: 'purchase',
      });

      expect(entry(PHONE_NOV)?.status).toBe('completed');
      expect(entry(PHONE_DEC)?.accountId).toBe(visa.id);
    });
  });

  describe('closing a reopened month again', () => {
    it('keeps the debts and buckets created in the next month, and rolls the balances', async () => {
      await store().closeCurrentMonth('2026-11-01T00:00:00.000Z');
      const phoneDebt = await store().createDebt('2026-11', {
        name: 'Celular',
        lender: 'Tienda',
        openingBalance: 900_000,
      });
      const trip = await store().createSavingsBucket('2026-11', 'Viaje', 50_000);

      await store().reopenClosedMonth('2026-10');
      await store().closeCurrentMonth('2026-11-02T00:00:00.000Z');

      const novDebts = store().debtsByMonth['2026-11'] ?? [];
      expect(novDebts.some((d) => d.id === phoneDebt.id)).toBe(true);
      expect((store().savingsBucketsByMonth['2026-11'] ?? []).some((b) => b.id === trip?.id)).toBe(true);
    });

    it('a new recurring movement created in a reopened month reaches the next open month', async () => {
      await store().closeCurrentMonth('2026-11-01T00:00:00.000Z');
      await store().reopenClosedMonth('2026-10');

      await store().createCustomConceptAndMovement({
        monthKey: '2026-10',
        name: 'Streaming',
        type: 'expense',
        group: 'fixed',
        amount: 30_000,
      });
      const concept = store().concepts.find((c) => c.name === 'Streaming');
      expect(entry(`2026-11_${concept?.id}`)).toMatchObject({ status: 'pending', plannedAmount: 30_000 });

      // Closing October again does not plan it twice.
      await store().closeCurrentMonth('2026-11-02T00:00:00.000Z');
      expect(store().entries.filter((e) => e.conceptId === concept?.id && e.monthKey === '2026-11')).toHaveLength(1);
    });
  });

  describe('cloud writes', () => {
    beforeEach(() => {
      useBudgetStore.setState({ authUser: CLOUD_USER });
      jest.spyOn(FirestoreBudgetRepository.prototype, 'persistMonthCloseResult').mockResolvedValue();
      jest.spyOn(FirestoreBudgetRepository.prototype, 'reopenMonthInCloud').mockResolvedValue();
      jest.spyOn(FirestoreBudgetRepository.prototype, 'saveOrUpdateEntry').mockResolvedValue();
      jest.spyOn(FirestoreBudgetRepository.prototype, 'deleteEntryCompletely').mockResolvedValue();
      jest.spyOn(FirestoreBudgetRepository.prototype, 'saveConceptAndLaterEntries').mockResolvedValue();
    });

    it('"Solo de <mes>" saves the month in the concept after deleting the movement (§2.9)', async () => {
      const save = jest.spyOn(FirestoreBudgetRepository.prototype, 'saveConceptAndLaterEntries');
      await store().closeCurrentMonth('2026-11-01T00:00:00.000Z');

      await store().deleteEntryById(GYM_NOV, { scope: 'month' });

      expect(save).toHaveBeenCalledWith(
        CLOUD_USER.uid,
        expect.objectContaining({ id: 'exp_gym', skippedMonthKeys: ['2026-11'] }),
        [],
        []
      );
    });

    it('a refused "Solo de <mes>" restores the movement and the concept', async () => {
      jest
        .spyOn(FirestoreBudgetRepository.prototype, 'deleteEntryCompletely')
        .mockRejectedValue(permanentError());
      const save = jest.spyOn(FirestoreBudgetRepository.prototype, 'saveConceptAndLaterEntries');
      await store().closeCurrentMonth('2026-11-01T00:00:00.000Z');

      await store().deleteEntryById(GYM_NOV, { scope: 'month' });

      expect(save).not.toHaveBeenCalled();
      expect(entry(GYM_NOV)).toBeDefined();
      expect(store().concepts.find((c) => c.id === 'exp_gym')?.skippedMonthKeys).toBeUndefined();
    });

    async function openNovemberWithDecember() {
      await store().closeCurrentMonth('2026-11-01T00:00:00.000Z');
      await store().closeCurrentMonth('2026-12-01T00:00:00.000Z');
      await store().reopenClosedMonth('2026-11');
    }

    it('saves the stopped concept and deletes the later movements in one write', async () => {
      const save = jest
        .spyOn(FirestoreBudgetRepository.prototype, 'saveConceptAndLaterEntries')
        .mockResolvedValue();
      await openNovemberWithDecember();

      await store().deleteEntryById(GYM_NOV, { scope: 'following' });

      expect(save).toHaveBeenCalledWith(
        CLOUD_USER.uid,
        expect.objectContaining({ id: 'exp_gym', inactiveFromMonthKey: '2026-11' }),
        [],
        [GYM_DEC]
      );
    });

    it('re-closing October writes November as it is, without the deleted movement', async () => {
      const closeWrite = jest.spyOn(FirestoreBudgetRepository.prototype, 'persistMonthCloseResult');
      await store().closeCurrentMonth('2026-11-01T00:00:00.000Z');
      await store().deleteEntryById(GYM_NOV);
      await store().reopenClosedMonth('2026-10');
      await store().closeCurrentMonth('2026-11-02T00:00:00.000Z');

      const lastResult = closeWrite.mock.calls.at(-1)?.[2];
      expect(lastResult?.nextMonthEntries.some((e) => e.id === GYM_NOV)).toBe(false);
    });

    it('queues the later change while offline, after the edit itself', async () => {
      jest
        .spyOn(FirestoreBudgetRepository.prototype, 'saveConceptAndLaterEntries')
        .mockRejectedValue(new Error('Firestore write timeout'));
      jest.spyOn(FirestoreBudgetRepository.prototype, 'saveFinancialAccount').mockResolvedValue();
      await openNovemberWithDecember();
      const visa = await createVisa('2026-11');

      await editKeeping(PHONE_NOV, { accountId: visa.id });

      expect(entry(PHONE_DEC)?.accountId).toBe(visa.id);
      const queue = loadOfflineWriteQueue(CLOUD_USER.uid);
      expect(queue.map((op) => op.type)).toEqual(['save_concept_and_later_entries']);
      expect(queue[0]?.payload).toMatchObject({
        savedEntries: [expect.objectContaining({ id: PHONE_DEC, accountId: visa.id })],
        deletedEntryIds: [],
      });
    });

    it('undoes only the later change when the cloud refuses it', async () => {
      jest
        .spyOn(FirestoreBudgetRepository.prototype, 'saveConceptAndLaterEntries')
        .mockRejectedValue(permanentError());
      await openNovemberWithDecember();

      await store().deleteEntryById(GYM_NOV, { scope: 'following' });

      expect(entry(GYM_NOV)).toBeUndefined();
      expect(entry(GYM_DEC)?.status).toBe('pending');
      expect(store().concepts.find((c) => c.id === 'exp_gym')?.inactiveFromMonthKey).toBeUndefined();
      expect(store().syncMessage).toContain('meses siguientes');
    });

    it('skips the later change when the edit itself was refused', async () => {
      const save = jest.spyOn(FirestoreBudgetRepository.prototype, 'saveConceptAndLaterEntries');
      jest
        .spyOn(FirestoreBudgetRepository.prototype, 'deleteEntryCompletely')
        .mockRejectedValue(permanentError());
      await openNovemberWithDecember();

      await store().deleteEntryById(GYM_NOV, { scope: 'following' });

      expect(save).not.toHaveBeenCalled();
      expect(entry(GYM_NOV)).toBeDefined();
      expect(entry(GYM_DEC)).toBeDefined();
      expect(store().concepts.find((c) => c.id === 'exp_gym')?.inactiveFromMonthKey).toBeUndefined();
    });
  });
});

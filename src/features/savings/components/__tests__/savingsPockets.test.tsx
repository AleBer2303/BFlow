/**
 * "Cajitas con rendimiento" in the Savings tab (ADR 0048), with the real store, on every skin:
 * create, add, withdraw, adjust, history, edit and delete, and what the fund shows.
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import React from 'react';
import { Alert, Dimensions } from 'react-native';
import { BFlowThemeProvider } from '../../../../design-system/theme/ThemeContext';
import { PLATFORM_SKIN_IDS, type PlatformSkinId } from '../../../../design-system/tokens';
import { calculateSavingsPocketSummary, formatCurrency } from '../../../../domain';
import { DEMO_USER } from '../../../../platform/auth/authAdapter';
import { useBudgetStore } from '../../../budget/store/useBudgetStore';
import { SavingsTab } from '../SavingsTab';

const MONTH = '2026-10';
const ORIGINAL_WINDOW = Dimensions.get('window');
const ORIGINAL_SCREEN = Dimensions.get('screen');
const store = () => useBudgetStore.getState();

function renderTab(skin: PlatformSkinId = 'ios') {
  return render(
    <BFlowThemeProvider skin={skin} initialMode="dark">
      <SavingsTab />
    </BFlowThemeProvider>
  );
}

/** A fund with free money and, inside it, a pocket opened on the first of the month. */
async function addFundWithPocket() {
  let pocketId = '';
  await act(async () => {
    await store().createSavingsBucket(MONTH, 'Banco digital', 5_000_000);
  });
  const fund = store().savingsBucketsByMonth[MONTH]?.find((b) => b.name === 'Banco digital');
  if (!fund) throw new Error('Expected the fund');
  act(() => {
    store().createSavingsPocket({
      name: 'Cajita viaje',
      parentType: 'bucket',
      parentId: fund.id,
      openedOn: '2026-10-01',
      openingBalance: 2_000_000,
      rate: 10,
      ratePeriod: 'annual',
    });
    pocketId = store().savingsPockets[0]?.id ?? '';
  });
  return { fundId: fund.id, pocketId };
}

function summaryOf(pocketId: string) {
  const pocket = store().savingsPockets.find((p) => p.id === pocketId);
  const summary = pocket ? calculateSavingsPocketSummary(pocket, MONTH) : null;
  if (!summary) throw new Error('Expected the pocket');
  return summary;
}

function confirmAlert(alertSpy: jest.SpyInstance) {
  const buttons = alertSpy.mock.calls[alertSpy.mock.calls.length - 1]?.[2] as Array<{
    style?: string;
    onPress?: () => void;
  }>;
  act(() => buttons.find((button) => button.style === 'destructive')?.onPress?.());
}

beforeEach(() => {
  act(() => {
    const metrics = { width: 390, height: 844, scale: 2, fontScale: 1 };
    Dimensions.set({ window: metrics, screen: metrics });
    useBudgetStore.setState({ authUser: DEMO_USER, needsOnboarding: false });
    store().resetToSampleWorkspace();
  });
});

afterEach(() => jest.restoreAllMocks());

afterAll(() => {
  act(() => Dimensions.set({ window: ORIGINAL_WINDOW, screen: ORIGINAL_SCREEN }));
});

describe.each(PLATFORM_SKIN_IDS)('Yield pockets on %s skin', (skin) => {
  it('shows the balance, the rate and what the pocket earns, and the split of its fund', async () => {
    const { fundId, pocketId } = await addFundWithPocket();
    renderTab(skin);
    const summary = summaryOf(pocketId);

    expect(summary.trackedYield).toBeGreaterThan(0);
    const card = within(screen.getByTestId(`savings-pocket-card-${pocketId}`));
    expect(card.getByText('Cajita viaje')).toBeTruthy();
    expect(card.getByText('En Banco digital')).toBeTruthy();
    expect(card.getByText('10 % E.A.')).toBeTruthy();
    expect(screen.getByTestId(`savings-pocket-balance-${pocketId}`)).toHaveTextContent(
      formatCurrency(summary.balance)
    );
    expect(screen.getByTestId(`savings-pocket-daily-${pocketId}`)).toHaveTextContent(
      formatCurrency(summary.dailyYield)
    );
    expect(screen.getByTestId(`savings-pocket-accumulated-${pocketId}`)).toHaveTextContent(
      formatCurrency(summary.accumulatedYield)
    );

    // The pocket is part of the fund: 3.000.000 stay available, and only the yield is added.
    const fund = within(screen.getByTestId(`bucket-custom-card-${fundId}`));
    expect(fund.getByText(formatCurrency(5_000_000 + summary.trackedYield))).toBeTruthy();
    expect(screen.getByTestId(`pockets-breakdown-${fundId}`)).toHaveTextContent(
      new RegExp(formatCurrency(3_000_000).replace(/[$.]/g, '\\$&'))
    );
  });

  it('creates a pocket from the form', async () => {
    renderTab(skin);
    fireEvent.press(screen.getByTestId('open-add-savings-pocket-button'));
    fireEvent.changeText(screen.getByTestId('pocket-form-balance-input'), '1');
    fireEvent.changeText(screen.getByTestId('pocket-form-name-input'), 'Mi cajita');
    fireEvent.changeText(screen.getByTestId('pocket-form-rate-input'), '0,8');
    fireEvent.press(screen.getByTestId('pocket-form-rate-period-monthly'));
    expect(screen.getByTestId('pocket-form-yield-preview')).toBeTruthy();
    fireEvent.press(screen.getByTestId('pocket-form-submit-button'));

    expect(store().savingsPockets[0]).toMatchObject({
      name: 'Mi cajita',
      openingBalance: 1,
      openedOn: '2026-10-31',
      rates: [{ fromDate: '2026-10-31', rate: 0.8, period: 'monthly' }],
    });
    expect(screen.queryByTestId('pocket-form')).toBeNull();
  });
});

describe('Yield pockets — forms and history', () => {
  it('explains what is wrong and keeps the form open', () => {
    renderTab();
    fireEvent.press(screen.getByTestId('open-add-savings-pocket-button'));
    const submit = () => fireEvent.press(screen.getByTestId('pocket-form-submit-button'));

    submit();
    expect(screen.getByText('Ingresa el saldo que tienes en la cajita.')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('pocket-form-balance-input'), '999999999');
    submit();
    expect(screen.getByText(/disponibles\. Actualiza su saldo o baja el monto/)).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('pocket-form-balance-input'), '1');
    submit();
    expect(screen.getByText('Escribe el nombre de la cajita.')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('pocket-form-name-input'), 'X');
    fireEvent.changeText(screen.getByTestId('pocket-form-rate-input'), 'abc');
    submit();
    expect(screen.getByText(/Ingresa una tasa mayor que 0/)).toBeTruthy();
    expect(store().savingsPockets).toEqual([]);
  });

  it('shows the equivalent rate and suggests E.A. for an unusual monthly one, without blocking it', () => {
    renderTab();
    fireEvent.press(screen.getByTestId('open-add-savings-pocket-button'));
    fireEvent.changeText(screen.getByTestId('pocket-form-balance-input'), '100000');
    fireEvent.changeText(screen.getByTestId('pocket-form-name-input'), 'Mi cajita');
    fireEvent.changeText(screen.getByTestId('pocket-form-rate-input'), '10,2');
    const equivalent = () => screen.getByTestId('pocket-form-rate-equivalent');
    expect(equivalent()).toHaveTextContent('Equivale a 0,81 % mensual');

    fireEvent.press(screen.getByTestId('pocket-form-rate-period-monthly'));
    expect(equivalent()).toHaveTextContent(/220,76 % E\.A\. Si tu banco.*elige Anual \(E\.A\.\)/);
    fireEvent.press(screen.getByTestId('pocket-form-submit-button'));
    expect(store().savingsPockets[0]?.rates[0]).toMatchObject({ rate: 10.2, period: 'monthly' });
  });

  it('adds money up to what the fund has available', async () => {
    const { pocketId } = await addFundWithPocket();
    renderTab();
    fireEvent.press(screen.getByTestId(`savings-pocket-deposit-${pocketId}`));
    fireEvent.changeText(screen.getByTestId('pocket-movement-amount-input'), '3000001');
    fireEvent.press(screen.getByTestId('pocket-movement-submit-button'));
    expect(screen.getByText(/tiene .* disponibles\./)).toBeTruthy();

    fireEvent.changeText(screen.getByTestId('pocket-movement-amount-input'), '3000000');
    fireEvent.press(screen.getByTestId('pocket-movement-submit-button'));
    expect(store().savingsPockets[0]?.movements).toEqual([
      expect.objectContaining({ kind: 'deposit', date: '2026-10-31', amount: 3_000_000 }),
    ]);
    expect(screen.queryByTestId('pocket-movement-form-deposit')).toBeNull();
  });

  it('withdraws everything with one tap and refuses more than the balance', async () => {
    const { pocketId } = await addFundWithPocket();
    const { balance, accumulatedYield } = summaryOf(pocketId);
    renderTab();
    fireEvent.press(screen.getByTestId(`savings-pocket-withdrawal-${pocketId}`));
    fireEvent.changeText(screen.getByTestId('pocket-movement-amount-input'), String(balance + 1));
    fireEvent.press(screen.getByTestId('pocket-movement-submit-button'));
    expect(screen.getByText(/la cajita tenía/)).toBeTruthy();

    fireEvent.press(screen.getByTestId('pocket-movement-withdraw-all-button'));
    fireEvent.press(screen.getByTestId('pocket-movement-submit-button'));
    expect(summaryOf(pocketId)).toMatchObject({ balance: 0, dailyYield: 0, accumulatedYield });
  });

  it('corrects the balance with the one of the bank', async () => {
    const { pocketId } = await addFundWithPocket();
    renderTab();
    fireEvent.press(screen.getByTestId(`savings-pocket-balance_check-${pocketId}`));
    fireEvent.press(screen.getByTestId('pocket-movement-submit-button'));
    expect(screen.getByText('Ingresa un monto válido.')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('pocket-movement-amount-input'), '2020000');
    expect(screen.getByTestId('pocket-movement-hint')).toHaveTextContent(/Ajuste al rendimiento/);
    fireEvent.press(screen.getByTestId('pocket-movement-submit-button'));
    expect(summaryOf(pocketId)).toMatchObject({ balance: 2_020_000, accumulatedYield: 20_000 });
  });

  it('shows the history by day and month, and edits and deletes a movement', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const { pocketId } = await addFundWithPocket();
    act(() => {
      store().saveSavingsPocketMovement(pocketId, {
        kind: 'deposit',
        date: '2026-10-10',
        amount: 100_000,
      });
    });
    const movementId = store().savingsPockets[0]?.movements[0]?.id ?? '';
    renderTab();
    fireEvent.press(screen.getByTestId(`savings-pocket-history-toggle-${pocketId}`));

    const readout = () => screen.getByTestId(`pocket-yield-chart-${pocketId}-readout`);
    expect(readout()).toHaveTextContent(/31 oct 2026/);
    expect(readout()).toHaveTextContent(/Acumulado hasta entonces/);
    fireEvent.press(screen.getByTestId(`pocket-history-range-${pocketId}-months`));
    expect(readout()).toHaveTextContent(/Octubre 2026/i);

    fireEvent.press(screen.getByTestId(`pocket-movements-edit-mode-${pocketId}`));
    fireEvent.press(screen.getByTestId(`edit-pocket-movement-${movementId}`));
    fireEvent.changeText(screen.getByTestId('pocket-movement-amount-input'), '250000');
    fireEvent.press(screen.getByTestId('pocket-movement-submit-button'));
    expect(store().savingsPockets[0]?.movements).toEqual([
      { id: movementId, kind: 'deposit', date: '2026-10-10', amount: 250_000 },
    ]);

    fireEvent.press(screen.getByTestId(`pocket-movements-delete-mode-${pocketId}`));
    fireEvent.press(screen.getByTestId(`delete-pocket-movement-${movementId}`));
    expect(store().savingsPockets[0]?.movements).toHaveLength(1);
    confirmAlert(alertSpy);
    expect(store().savingsPockets[0]?.movements).toEqual([]);
  });

  it('explains why a deposit used by a later withdrawal cannot be deleted', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const { pocketId } = await addFundWithPocket();
    act(() => {
      const save = store().saveSavingsPocketMovement;
      save(pocketId, { kind: 'deposit', date: '2026-10-05', amount: 1_000_000 });
      save(pocketId, { kind: 'withdrawal', date: '2026-10-08', amount: 2_900_000 });
    });
    const depositId = store().savingsPockets[0]?.movements[0]?.id ?? '';
    renderTab();
    fireEvent.press(screen.getByTestId(`savings-pocket-history-toggle-${pocketId}`));
    fireEvent.press(screen.getByTestId(`pocket-movements-delete-mode-${pocketId}`));
    fireEvent.press(screen.getByTestId(`delete-pocket-movement-${depositId}`));
    confirmAlert(alertSpy);
    expect(screen.getByText(/quedaría sin saldo suficiente/)).toBeTruthy();
    expect(store().savingsPockets[0]?.movements).toHaveLength(2);
  });

  it('edits the pocket, asking from when a new rate applies', async () => {
    const { pocketId } = await addFundWithPocket();
    renderTab();
    fireEvent.press(screen.getByTestId('pocket-action-edit-button'));
    fireEvent.press(screen.getByTestId(`edit-savings-pocket-${pocketId}`));
    expect(screen.queryByTestId('pocket-form-rate-date-trigger')).toBeNull();
    fireEvent.changeText(screen.getByTestId('pocket-form-rate-input'), '8,5');
    expect(screen.getByTestId('pocket-form-rate-date-trigger')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('pocket-form-name-input'), 'Cajita casa');
    fireEvent.press(screen.getByTestId('pocket-form-submit-button'));

    expect(store().savingsPockets[0]).toMatchObject({ id: pocketId, name: 'Cajita casa' });
    expect(store().savingsPockets[0]?.rates).toEqual([
      { fromDate: '2026-10-01', rate: 10, period: 'annual' },
      { fromDate: '2026-10-31', rate: 8.5, period: 'annual' },
    ]);
  });

  it('deletes a pocket, and a fund with pockets, only after confirming', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const { fundId, pocketId } = await addFundWithPocket();
    renderTab();
    fireEvent.press(screen.getByTestId('bucket-action-delete-button'));
    fireEvent.press(screen.getByTestId(`delete-savings-bucket-${fundId}`));
    expect(alertSpy.mock.calls[0]?.[1]).toContain('También se eliminarán sus cajitas');

    fireEvent.press(screen.getByTestId('pocket-action-delete-button'));
    fireEvent.press(screen.getByTestId(`delete-savings-pocket-${pocketId}`));
    expect(store().savingsPockets).toHaveLength(1);
    confirmAlert(alertSpy);
    expect(store().savingsPockets).toEqual([]);
    expect(screen.getByTestId('empty-savings-pockets-card')).toBeTruthy();
    expect(screen.queryByTestId(`pockets-breakdown-${fundId}`)).toBeNull();
  });

  it('asks for a fund or account first when there is none', () => {
    act(() => {
      useBudgetStore.setState({ savingsBucketsByMonth: { [MONTH]: [] }, financialAccounts: [] });
    });
    renderTab();
    expect(screen.queryByTestId('open-add-savings-pocket-button')).toBeNull();
    expect(screen.getByText(/Primero crea un fondo o una cuenta de ahorros/)).toBeTruthy();
  });
});

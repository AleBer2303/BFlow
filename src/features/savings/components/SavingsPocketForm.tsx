/**
 * src/features/savings/components/SavingsPocketForm.tsx
 *
 * Creates or edits a yield pocket (ADR 0048). It owns its field state (R-17); the parent mounts
 * it with a new `key` each time it opens. `onSubmit` returns the problem found by the store, so
 * the rules of a pocket live only in the domain; here is only what depends on the parent
 * account or fund: the money it has free and the first day it is tracked.
 */

import React, { useState } from 'react';
import { View } from 'react-native';
import {
  AdaptiveDateField,
  AdaptiveSelectField,
  AppText,
  AppTextInput,
  FormMessage,
  HeroAmountField,
  useAmountPrivacy,
  useBFlowTheme,
} from '../../../design-system';
import {
  equivalentPocketRate,
  estimatePocketYield,
  formatGroupedIntegerInput,
  formatIsoDateLabelEs,
  isValidPocketRate,
  isValidSingleMoneyAmount,
  parseDigitsInput,
  type SavingsPocket,
  type SavingsPocketIssue,
  type SavingsPocketRatePeriod,
} from '../../../domain';
import type { SavingsPocketInput } from '../../budget/store/useBudgetStore';
import { PocketSegmentedChoice, PocketSubmitButton } from './PocketControls';
import {
  formatPocketRate,
  formatRateInput,
  parseRateInput,
  POCKET_ISSUE_MESSAGES,
  pocketParentKey,
  type PocketParentOption,
} from './pocketCopy';

export interface SavingsPocketFormProps {
  /** Pocket being edited; null registers a new one. */
  pocket: SavingsPocket | null;
  /** Current balance of the edited pocket: what moves with it to another account or fund. */
  currentBalance?: number;
  parents: readonly PocketParentOption[];
  /** Default date of a new pocket or a new rate. */
  defaultDate: string;
  onSubmit: (input: SavingsPocketInput) => SavingsPocketIssue | null;
  onClose: () => void;
}

const RATE_PERIOD_OPTIONS: ReadonlyArray<{ value: SavingsPocketRatePeriod; label: string }> = [
  { value: 'annual', label: 'Anual (E.A.)' },
  { value: 'monthly', label: 'Mensual' },
];

const PREVIEW_MONTH_DAYS = 30;
/** Above this, a "monthly" rate is almost always the annual one the bank advertises. */
const UNUSUAL_MONTHLY_RATE = 3;

export const SavingsPocketForm = React.memo(function SavingsPocketForm({
  pocket,
  currentBalance = 0,
  parents,
  defaultDate,
  onSubmit,
  onClose,
}: SavingsPocketFormProps): React.JSX.Element {
  const { colors, spacing } = useBFlowTheme();
  const { formatAmount } = useAmountPrivacy();
  const latestRate = pocket?.rates[pocket.rates.length - 1];

  const [name, setName] = useState(() => pocket?.name ?? '');
  const [parentKey, setParentKey] = useState(() => {
    const first = parents[0];
    if (pocket) return pocketParentKey({ type: pocket.parentType, id: pocket.parentId });
    return first ? pocketParentKey(first) : '';
  });
  const [balance, setBalance] = useState(() =>
    pocket ? formatGroupedIntegerInput(pocket.openingBalance) : ''
  );
  const [rate, setRate] = useState(() => (latestRate ? formatRateInput(latestRate.rate) : ''));
  const [ratePeriod, setRatePeriod] = useState<SavingsPocketRatePeriod>(
    () => latestRate?.period ?? 'annual'
  );
  const [openedOn, setOpenedOn] = useState<string | null>(() => pocket?.openedOn ?? defaultDate);
  const [rateFromDate, setRateFromDate] = useState<string | null>(defaultDate);
  const [priorYield, setPriorYield] = useState(() =>
    pocket?.priorYield ? formatGroupedIntegerInput(pocket.priorYield) : ''
  );
  const [error, setError] = useState<string | null>(null);

  const parent = parents.find((option) => pocketParentKey(option) === parentKey);
  const parsedBalance = parseDigitsInput(balance);
  const parsedRate = parseRateInput(rate);
  const hasValidRate = isValidPocketRate(parsedRate);
  const equivalentPeriod = ratePeriod === 'annual' ? 'monthly' : 'annual';
  const looksAnnual = ratePeriod === 'monthly' && parsedRate > UNUSUAL_MONTHLY_RATE;
  const hasNewRate =
    latestRate !== undefined &&
    hasValidRate &&
    (latestRate.rate !== parsedRate || latestRate.period !== ratePeriod);
  const previewBalance = pocket
    ? currentBalance + parsedBalance - pocket.openingBalance
    : parsedBalance;
  const showsPreview =
    hasValidRate && isValidSingleMoneyAmount(previewBalance) && previewBalance > 0;

  const edit =
    <T,>(setter: (value: T) => void) =>
    (value: T): void => {
      setter(value);
      setError(null);
    };

  const handleSave = () => {
    if (!parent) {
      setError(POCKET_ISSUE_MESSAGES.missing_parent);
      return;
    }
    if (!openedOn || (hasNewRate && !rateFromDate)) {
      setError(POCKET_ISSUE_MESSAGES.invalid_date);
      return;
    }
    if (!pocket && !isValidSingleMoneyAmount(parsedBalance)) {
      setError('Ingresa el saldo que tienes en la cajita.');
      return;
    }
    if (openedOn < parent.trackedSince) {
      setError(
        `"${parent.name}" se registra desde el ${formatIsoDateLabelEs(parent.trackedSince)}. Usa esa fecha o una posterior y escribe lo ganado antes en "Rendimientos anteriores".`
      );
      return;
    }

    // Money the pocket would take from its account or fund with this change.
    const isSameParent =
      pocket !== null &&
      parentKey === pocketParentKey({ type: pocket.parentType, id: pocket.parentId });
    const addedMoney = parsedBalance - (pocket?.openingBalance ?? 0);
    const takenFromParent = pocket && !isSameParent ? currentBalance + addedMoney : addedMoney;
    if (takenFromParent > 0 && takenFromParent > parent.available) {
      setError(
        `"${parent.name}" tiene ${formatAmount(Math.max(0, parent.available))} disponibles. Actualiza su saldo o baja el monto de la cajita.`
      );
      return;
    }

    const issue = onSubmit({
      name,
      parentType: parent.type,
      parentId: parent.id,
      openedOn,
      openingBalance: parsedBalance,
      priorYield: parseDigitsInput(priorYield),
      rate: Number.isNaN(parsedRate) ? 0 : parsedRate,
      ratePeriod,
      ...(hasNewRate && rateFromDate ? { rateFromDate } : {}),
    });
    if (issue) {
      setError(POCKET_ISSUE_MESSAGES[issue]);
      return;
    }
    onClose();
  };

  return (
    <View style={{ gap: spacing.md }} testID="pocket-form">
      <HeroAmountField
        containerTestID="pocket-form-hero-amount"
        inputTestID="pocket-form-balance-input"
        label={pocket ? 'Saldo en la fecha de inicio' : 'Saldo actual de la cajita'}
        tone="savings"
        value={balance}
        onChangeText={edit(setBalance)}
      />

      <View style={{ gap: spacing.xs }}>
        <AppText variant="caption" color={colors.text.secondary}>
          Nombre de la cajita
        </AppText>
        <AppTextInput
          testID="pocket-form-name-input"
          value={name}
          onChangeText={edit(setName)}
          maxLength={120}
          placeholder="Ej. Cajita viaje, Bolsillo, Fondo digital"
        />
      </View>

      <View style={{ gap: spacing.xs }}>
        <AdaptiveSelectField
          label="Cuenta o fondo donde está"
          title="Cuenta o fondo"
          options={parents.map((option) => ({
            value: pocketParentKey(option),
            label: option.name,
          }))}
          selectedValue={parentKey}
          onSelect={edit(setParentKey)}
          triggerTestID="pocket-form-parent-trigger"
          pickerTestID="pocket-form-parent-picker"
          accessibilityLabel="Elegir la cuenta o el fondo de la cajita"
        />
        {parent ? (
          <AppText variant="micro" color={colors.text.muted} testID="pocket-form-available">
            {`Disponible: ${formatAmount(parent.available)}. La cajita es parte de ese saldo, no se suma aparte.`}
          </AppText>
        ) : null}
      </View>

      <View style={{ gap: spacing.xs }}>
        <AppText variant="caption" color={colors.text.secondary}>
          Rentabilidad (%)
        </AppText>
        <AppTextInput
          testID="pocket-form-rate-input"
          value={rate}
          onChangeText={edit(setRate)}
          keyboardType="decimal-pad"
          placeholder={ratePeriod === 'annual' ? 'Ej. 9,25' : 'Ej. 0,8'}
        />
        <PocketSegmentedChoice
          options={RATE_PERIOD_OPTIONS}
          value={ratePeriod}
          onChange={edit(setRatePeriod)}
          testIDPrefix="pocket-form-rate-period"
        />
        {hasValidRate ? (
          <AppText
            variant="micro"
            color={looksAnnual ? colors.semantic.pending : colors.text.secondary}
            testID="pocket-form-rate-equivalent"
          >
            {`Equivale a ${formatPocketRate(equivalentPocketRate(parsedRate, ratePeriod), equivalentPeriod)}${
              looksAnnual ? ' Si tu banco la anuncia como "E.A.", elige Anual (E.A.).' : ''
            }`}
          </AppText>
        ) : (
          <AppText variant="micro" color={colors.text.muted}>
            Si tu banco dice &quot;E.A.&quot;, elige Anual (E.A.), aunque te pague cada día o cada
            mes.
          </AppText>
        )}
        {showsPreview ? (
          <AppText
            variant="micro"
            color={colors.semantic.income}
            testID="pocket-form-yield-preview"
          >
            {`Genera cerca de ${formatAmount(estimatePocketYield(previewBalance, parsedRate, ratePeriod, 1))} al día y ${formatAmount(estimatePocketYield(previewBalance, parsedRate, ratePeriod, PREVIEW_MONTH_DAYS))} en 30 días.`}
          </AppText>
        ) : null}
      </View>

      {hasNewRate ? (
        <AdaptiveDateField
          label="La nueva tasa aplica desde"
          value={rateFromDate}
          onChange={edit(setRateFromDate)}
          triggerTestID="pocket-form-rate-date-trigger"
          pickerTestID="pocket-form-rate-date-picker"
          accessibilityLabel="Fecha desde la que aplica la nueva tasa"
        />
      ) : null}

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        <AdaptiveDateField
          label="Fecha de inicio"
          value={openedOn}
          onChange={edit(setOpenedOn)}
          triggerTestID="pocket-form-date-trigger"
          pickerTestID="pocket-form-date-picker"
          accessibilityLabel="Fecha desde la que se calculan los rendimientos"
          containerStyle={{ flex: 1, minWidth: 220 }}
        />
        <View style={{ flex: 1, minWidth: 220, gap: spacing.xs }}>
          <AppText variant="caption" color={colors.text.secondary}>
            Rendimientos anteriores (opcional)
          </AppText>
          <AppTextInput
            testID="pocket-form-prior-yield-input"
            value={priorYield}
            onChangeText={edit(setPriorYield)}
            keyboardType="number-pad"
            placeholder="Ej. 45.000"
          />
        </View>
      </View>
      <AppText variant="micro" color={colors.text.muted}>
        Los rendimientos se calculan a diario desde la fecha de inicio. Lo que ya habías ganado antes
        solo suma al acumulado: debe estar incluido en el saldo.
      </AppText>

      <FormMessage message={error} testID="pocket-form-message" />

      <PocketSubmitButton
        testID="pocket-form-submit-button"
        label={pocket ? 'Guardar cambios' : 'Guardar Cajita'}
        onPress={handleSave}
      />
    </View>
  );
});

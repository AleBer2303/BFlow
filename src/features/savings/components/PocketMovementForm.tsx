/**
 * src/features/savings/components/PocketMovementForm.tsx
 *
 * Moves money between a yield pocket and its account or fund, or corrects its balance with the
 * one the bank shows (ADR 0048). It opens inside the card of the pocket, registers a movement or
 * edits one, and owns its field state (R-17): the parent mounts it with a new `key`.
 */

import React, { useState } from 'react';
import { View } from 'react-native';
import {
  AdaptiveDateField,
  AppPressable,
  AppText,
  FormMessage,
  HeroAmountField,
  useAmountPrivacy,
  useBFlowTheme,
  type HeroAmountTone,
} from '../../../design-system';
import {
  calculatePocketBalanceOn,
  formatGroupedIntegerInput,
  formatIsoDateLabelEs,
  isValidSingleMoneyAmount,
  parseDigitsInput,
  type SavingsPocket,
  type SavingsPocketIssue,
  type SavingsPocketMovement,
  type SavingsPocketMovementKind,
} from '../../../domain';
import type { SavingsPocketMovementInput } from '../../budget/store/useBudgetStore';
import { PocketSubmitButton } from './PocketControls';
import { POCKET_ISSUE_MESSAGES, type PocketParentOption } from './pocketCopy';

export interface PocketMovementFormProps {
  pocket: SavingsPocket;
  parent: PocketParentOption;
  kind: SavingsPocketMovementKind;
  /** Movement being edited; null registers a new one. */
  movement: SavingsPocketMovement | null;
  defaultDate: string;
  onSubmit: (pocketId: string, input: SavingsPocketMovementInput) => SavingsPocketIssue | null;
  onClose: () => void;
}

const FORM_COPY: Record<
  SavingsPocketMovementKind,
  { label: string; submit: string; tone: HeroAmountTone }
> = {
  deposit: { label: 'Monto a agregar', submit: 'Agregar a la cajita', tone: 'savings' },
  withdrawal: { label: 'Monto a retirar', submit: 'Retirar de la cajita', tone: 'provisions' },
  balance_check: { label: 'Saldo que muestra tu banco', submit: 'Ajustar saldo', tone: 'income' },
};

export const PocketMovementForm = React.memo(function PocketMovementForm({
  pocket,
  parent,
  kind,
  movement,
  defaultDate,
  onSubmit,
  onClose,
}: PocketMovementFormProps): React.JSX.Element {
  const { colors, spacing, radius, minTouchTarget } = useBFlowTheme();
  const { formatAmount, formatSignedAmount } = useAmountPrivacy();
  const [amount, setAmount] = useState(() =>
    movement ? formatGroupedIntegerInput(movement.amount) : ''
  );
  const [date, setDate] = useState<string | null>(() => movement?.date ?? defaultDate);
  const [error, setError] = useState<string | null>(null);

  const copy = FORM_COPY[kind];
  const parsedAmount = parseDigitsInput(amount);
  // The balance the pocket had that day without the movement being edited.
  const balanceThatDay = date
    ? (calculatePocketBalanceOn(
        movement
          ? { ...pocket, movements: pocket.movements.filter((item) => item.id !== movement.id) }
          : pocket,
        date
      ) ?? 0)
    : 0;

  const handleSave = () => {
    if (!date) {
      setError(POCKET_ISSUE_MESSAGES.invalid_date);
      return;
    }
    if (date < pocket.openedOn) {
      setError(
        `La cajita empieza el ${formatIsoDateLabelEs(pocket.openedOn)}: elige esa fecha o una posterior.`
      );
      return;
    }
    const isBalanceCheck = kind === 'balance_check';
    if (
      !isValidSingleMoneyAmount(parsedAmount, { allowZero: isBalanceCheck }) ||
      (isBalanceCheck && amount.trim() === '')
    ) {
      setError(POCKET_ISSUE_MESSAGES.invalid_amount);
      return;
    }
    if (kind === 'deposit') {
      const takenFromParent = parsedAmount - (movement?.amount ?? 0);
      if (takenFromParent > 0 && takenFromParent > parent.available) {
        setError(
          `"${parent.name}" tiene ${formatAmount(Math.max(0, parent.available))} disponibles.`
        );
        return;
      }
    }
    if (kind === 'withdrawal' && parsedAmount > balanceThatDay) {
      setError(
        `El ${formatIsoDateLabelEs(date)} la cajita tenía ${formatAmount(Math.max(0, balanceThatDay))}.`
      );
      return;
    }

    const issue = onSubmit(pocket.id, {
      ...(movement ? { id: movement.id } : {}),
      kind,
      date,
      amount: parsedAmount,
    });
    if (issue) {
      setError(POCKET_ISSUE_MESSAGES[issue]);
      return;
    }
    onClose();
  };

  const hint =
    kind === 'deposit'
      ? `Sale del disponible de "${parent.name}": ${formatAmount(parent.available)}.`
      : kind === 'withdrawal'
        ? `Vuelve al disponible de "${parent.name}". Saldo de la cajita: ${formatAmount(balanceThatDay)}.`
        : amount.trim() === ''
          ? `Calculado: ${formatAmount(balanceThatDay)}. La diferencia se cuenta como rendimiento.`
          : `Calculado: ${formatAmount(balanceThatDay)}. Ajuste al rendimiento: ${formatSignedAmount(parsedAmount - balanceThatDay)}.`;

  return (
    <View style={{ gap: spacing.md }} testID={`pocket-movement-form-${kind}`}>
      <HeroAmountField
        containerTestID="pocket-movement-hero-amount"
        inputTestID="pocket-movement-amount-input"
        label={copy.label}
        tone={copy.tone}
        value={amount}
        onChangeText={(text) => {
          setAmount(text);
          setError(null);
        }}
      />
      <AppText
        variant="micro"
        color={colors.text.secondary}
        testID="pocket-movement-hint"
        style={{ marginTop: -spacing.xs }}
      >
        {hint}
      </AppText>

      {kind === 'withdrawal' && balanceThatDay > 0 ? (
        <AppPressable
          testID="pocket-movement-withdraw-all-button"
          accessibilityRole="button"
          onPress={() => {
            setAmount(formatGroupedIntegerInput(balanceThatDay));
            setError(null);
          }}
          style={{
            minHeight: minTouchTarget,
            borderRadius: radius.md,
            borderCurve: 'continuous',
            backgroundColor: colors.glass.surfaceTint,
            borderWidth: 1,
            borderColor: colors.glass.subtleBorder,
            justifyContent: 'center',
            alignItems: 'center',
          }}
        >
          <AppText variant="callout" color={colors.text.primary}>
            Retirar todo
          </AppText>
        </AppPressable>
      ) : null}

      <AdaptiveDateField
        label="Fecha"
        value={date}
        onChange={(next) => {
          setDate(next);
          setError(null);
        }}
        triggerTestID="pocket-movement-date-trigger"
        pickerTestID="pocket-movement-date-picker"
        accessibilityLabel="Fecha del movimiento de la cajita"
      />

      <FormMessage message={error} testID="pocket-movement-message" />

      <PocketSubmitButton
        testID="pocket-movement-submit-button"
        label={movement ? 'Guardar cambios' : copy.submit}
        onPress={handleSave}
      />
    </View>
  );
});

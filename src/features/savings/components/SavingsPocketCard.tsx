/**
 * src/features/savings/components/SavingsPocketCard.tsx
 *
 * Card of a yield pocket (ADR 0048): balance, rate, what it earns per day, this month and in
 * total, and its three actions. The forms and the history open inside the card, next to the
 * figures they change.
 */

import React from 'react';
import { View } from 'react-native';
import {
  AppPressable,
  AppText,
  CurrencyText,
  GlassSurface,
  InlineItemActionPill,
  RevealDown,
  StatusBadge,
  useBFlowTheme,
  type ListActionMode,
} from '../../../design-system';
import type { SavingsPocketMovementKind, SavingsPocketSummary } from '../../../domain';
import { formatPocketRate } from './pocketCopy';

export interface SavingsPocketCardProps {
  summary: SavingsPocketSummary;
  parentName: string;
  actionMode: ListActionMode;
  /** Movement form open in this card, or null. */
  openMovementKind: SavingsPocketMovementKind | null;
  isHistoryOpen: boolean;
  /** Open form (movement or edit), below the actions. */
  form: React.ReactNode;
  history: React.ReactNode;
  onToggleMovement: (pocketId: string, kind: SavingsPocketMovementKind) => void;
  onToggleHistory: (pocketId: string) => void;
  onEdit: (pocketId: string) => void;
  onDelete: (pocketId: string) => void;
}

const MOVEMENT_ACTIONS: ReadonlyArray<{ kind: SavingsPocketMovementKind; label: string }> = [
  { kind: 'deposit', label: 'Agregar' },
  { kind: 'withdrawal', label: 'Retirar' },
  { kind: 'balance_check', label: 'Ajustar saldo' },
];

function YieldTile({
  label,
  amount,
  testID,
}: {
  label: string;
  amount: number;
  testID: string;
}): React.JSX.Element {
  const { colors, spacing, radius } = useBFlowTheme();
  return (
    <View
      style={{
        flex: 1,
        minWidth: 92,
        padding: spacing.sm,
        borderRadius: radius.md,
        borderCurve: 'continuous',
        backgroundColor: colors.glass.surfaceTint,
        borderWidth: 1,
        borderColor: colors.glass.subtleBorder,
        gap: spacing.xxs,
      }}
    >
      <AppText variant="micro" color={colors.text.secondary}>
        {label}
      </AppText>
      <CurrencyText
        testID={testID}
        amount={amount}
        variant="callout"
        tone={amount < 0 ? 'expense' : 'income'}
      />
    </View>
  );
}

export function SavingsPocketCard({
  summary,
  parentName,
  actionMode,
  openMovementKind,
  isHistoryOpen,
  form,
  history,
  onToggleMovement,
  onToggleHistory,
  onEdit,
  onDelete,
}: SavingsPocketCardProps): React.JSX.Element {
  const { colors, spacing, radius, minTouchTarget } = useBFlowTheme();
  const { pocketId, name, currentRate } = summary;

  return (
    <GlassSurface testID={`savings-pocket-card-${pocketId}`}>
      <View style={{ gap: spacing.sm }}>
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: spacing.xs,
          }}
        >
          <View style={{ flex: 1, minWidth: 130, gap: spacing.xxs }}>
            <AppText variant="headline">{name}</AppText>
            <AppText variant="micro" color={colors.text.secondary}>
              {`En ${parentName}`}
            </AppText>
          </View>
          {currentRate ? (
            <StatusBadge
              testID={`savings-pocket-rate-${pocketId}`}
              label={formatPocketRate(currentRate.rate, currentRate.period)}
              status="savings"
            />
          ) : null}
          <InlineItemActionPill
            mode={actionMode}
            itemName={name}
            editTestID={`edit-savings-pocket-${pocketId}`}
            deleteTestID={`delete-savings-pocket-${pocketId}`}
            onEdit={() => onEdit(pocketId)}
            onDelete={() => onDelete(pocketId)}
          />
        </View>

        <CurrencyText
          testID={`savings-pocket-balance-${pocketId}`}
          amount={summary.balance}
          variant="title2"
          tone="savings"
        />

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
          <YieldTile
            label="Gana al día"
            amount={summary.dailyYield}
            testID={`savings-pocket-daily-${pocketId}`}
          />
          <YieldTile
            label="Este mes"
            amount={summary.yieldThisMonth}
            testID={`savings-pocket-month-${pocketId}`}
          />
          <YieldTile
            label="Acumulado"
            amount={summary.accumulatedYield}
            testID={`savings-pocket-accumulated-${pocketId}`}
          />
        </View>

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
          {MOVEMENT_ACTIONS.map(({ kind, label }) => {
            const isOpen = openMovementKind === kind;
            return (
              <AppPressable
                key={kind}
                testID={`savings-pocket-${kind}-${pocketId}`}
                accessibilityRole="button"
                accessibilityLabel={`${label} en ${name}`}
                accessibilityState={{ expanded: isOpen }}
                onPress={() => onToggleMovement(pocketId, kind)}
                style={{
                  flexGrow: 1,
                  minHeight: minTouchTarget,
                  paddingHorizontal: spacing.sm,
                  borderRadius: radius.md,
                  borderCurve: 'continuous',
                  backgroundColor: isOpen
                    ? colors.semantic.savingsSoft
                    : colors.glass.surfaceElevatedTint,
                  borderWidth: 1,
                  borderColor: isOpen ? colors.semantic.savings : colors.glass.specularBorder,
                  justifyContent: 'center',
                  alignItems: 'center',
                }}
              >
                <AppText
                  variant="callout"
                  color={isOpen ? colors.semantic.savings : colors.text.primary}
                >
                  {label}
                </AppText>
              </AppPressable>
            );
          })}
        </View>

        <RevealDown visible={Boolean(form)}>{form}</RevealDown>

        <AppPressable
          testID={`savings-pocket-history-toggle-${pocketId}`}
          accessibilityRole="button"
          accessibilityLabel={
            isHistoryOpen ? `Ocultar historial de ${name}` : `Ver historial de ${name}`
          }
          accessibilityState={{ expanded: isHistoryOpen }}
          onPress={() => onToggleHistory(pocketId)}
          style={{ minHeight: minTouchTarget, justifyContent: 'center', alignItems: 'center' }}
        >
          <AppText variant="callout" color={colors.semantic.savings}>
            {isHistoryOpen ? 'Ocultar historial' : 'Ver historial'}
          </AppText>
        </AppPressable>
        <RevealDown visible={isHistoryOpen}>{history}</RevealDown>
      </View>
    </GlassSurface>
  );
}

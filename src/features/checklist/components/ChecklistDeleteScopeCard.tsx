/**
 * src/features/checklist/components/ChecklistDeleteScopeCard.tsx
 *
 * ADR 0045: deleting a movement that comes back in later months asks how far the deletion goes.
 * "Solo de <mes>" removes it from this month only (the next months still plan it); "De <mes> en
 * adelante" also stops the concept and removes its pending movements from the next months.
 * An in-app card instead of a system alert: the browser has no alert with three choices.
 *
 * Layout: a header that names the movement (icon, name, amount) and two option tiles, each a
 * plain sentence of what happens. The everyday choice is neutral; the one that changes the next
 * months carries the destructive tint. "Cancelar" is a quiet text button.
 */

import React from 'react';
import { View } from 'react-native';
import {
  AppPressable,
  AppText,
  GlassSurface,
  hapticService,
  TrashBinIcon,
  useAmountPrivacy,
  useBFlowTheme,
} from '../../../design-system';
import { formatMonthKeyLabelEs, type MonthEntry } from '../../../domain';
import type { EntryDeleteScope } from '../../budget/store/useBudgetStore';

export interface ChecklistDeleteScopeCardProps {
  /** Movement being deleted; null while the card is closed. */
  entry: MonthEntry | null;
  onChoose: (entry: MonthEntry, scope: EntryDeleteScope) => void;
  onCancel: () => void;
}

const ICON_BUBBLE_SIZE = 40;

export const ChecklistDeleteScopeCard = React.memo(function ChecklistDeleteScopeCard({
  entry,
  onChoose,
  onCancel,
}: ChecklistDeleteScopeCardProps): React.JSX.Element {
  const { colors, spacing, radius, minTouchTarget } = useBFlowTheme();
  const { formatAmount } = useAmountPrivacy();

  // Months read lowercase inside a sentence: "Solo de diciembre 2026".
  const monthLabel = entry ? formatMonthKeyLabelEs(entry.monthKey).toLowerCase() : '';
  const kindLabel = entry?.type === 'income' ? 'Ingreso' : 'Gasto';
  const shownAmount = entry ? (entry.actualAmount > 0 ? entry.actualAmount : entry.plannedAmount) : 0;

  const choose = (scope: EntryDeleteScope) => {
    if (!entry) return;
    // The deletion's `warning` haptic comes from the tab, once per action.
    onChoose(entry, scope);
  };

  const optionStyle = {
    width: '100%' as const,
    minHeight: minTouchTarget,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderCurve: 'continuous' as const,
    borderWidth: 1,
    gap: spacing.xxs,
  };

  return (
    <GlassSurface elevated testID="delete-scope-card">
      <View style={{ gap: spacing.md }} accessibilityLiveRegion="polite">
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <View
            style={{
              width: ICON_BUBBLE_SIZE,
              height: ICON_BUBBLE_SIZE,
              borderRadius: ICON_BUBBLE_SIZE / 2,
              backgroundColor: colors.semantic.expenseSoft,
              justifyContent: 'center',
              alignItems: 'center',
            }}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            aria-hidden
          >
            <TrashBinIcon size={20} color={colors.semantic.expense} testID="delete-scope-icon" />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <AppText variant="headline" numberOfLines={2} accessibilityRole="header">
              {entry ? `¿Eliminar «${entry.conceptName}»?` : ''}
            </AppText>
            <AppText variant="caption" color={colors.text.secondary}>
              {entry
                ? `${kindLabel} de ${formatAmount(shownAmount)} que se repite en los meses siguientes`
                : ''}
            </AppText>
          </View>
        </View>

        <View style={{ gap: spacing.xs }}>
          <AppPressable
            testID="delete-scope-month"
            accessibilityRole="button"
            accessibilityLabel={`Eliminar solo de ${monthLabel}. Los meses siguientes lo seguirán incluyendo.`}
            onPress={() => choose('month')}
            style={{
              ...optionStyle,
              backgroundColor: colors.glass.surfaceTint,
              borderColor: colors.glass.subtleBorder,
            }}
          >
            <AppText variant="headline">{`Solo de ${monthLabel}`}</AppText>
            <AppText variant="caption" color={colors.text.secondary}>
              Los meses siguientes lo seguirán incluyendo.
            </AppText>
          </AppPressable>

          <AppPressable
            testID="delete-scope-following"
            accessibilityRole="button"
            accessibilityLabel={`Eliminar de ${monthLabel} en adelante. Deja de repetirse; lo que ya pagaste se conserva.`}
            onPress={() => choose('following')}
            style={{
              ...optionStyle,
              backgroundColor: colors.semantic.expenseSoft,
              borderColor: colors.semantic.expense,
            }}
          >
            <AppText variant="headline" color={colors.semantic.expense}>
              {`De ${monthLabel} en adelante`}
            </AppText>
            <AppText variant="caption" color={colors.text.secondary}>
              Deja de repetirse. Lo que ya pagaste se conserva.
            </AppText>
          </AppPressable>
        </View>

        <AppPressable
          testID="delete-scope-cancel"
          accessibilityRole="button"
          accessibilityLabel="Cancelar eliminación"
          onPress={() => {
            hapticService.light();
            onCancel();
          }}
          style={{
            alignSelf: 'center',
            minHeight: minTouchTarget,
            minWidth: minTouchTarget * 2,
            paddingHorizontal: spacing.lg,
            borderRadius: radius.pill,
            borderCurve: 'continuous',
            justifyContent: 'center',
            alignItems: 'center',
          }}
        >
          <AppText variant="body" color={colors.text.secondary}>
            Cancelar
          </AppText>
        </AppPressable>
      </View>
    </GlassSurface>
  );
});

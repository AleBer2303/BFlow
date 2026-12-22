/**
 * src/features/savings/components/PocketHistory.tsx
 *
 * History of a yield pocket (ADR 0048): what it earned each day or month with the accumulated
 * figure up to then, its rates when it had more than one, and its movements, which can be edited
 * or deleted with the same Editar / Eliminar modes as every other list.
 */

import React, { useMemo, useState } from 'react';
import { View } from 'react-native';
import {
  ActionModeToggleRow,
  AppText,
  BarChart,
  hapticService,
  InlineItemActionPill,
  useAmountPrivacy,
  useBFlowTheme,
  type ListActionMode,
} from '../../../design-system';
import {
  buildPocketDailyYields,
  buildPocketLedger,
  buildPocketMonthlyYields,
  formatIsoDateLabelEs,
  formatIsoDateShortEs,
  formatMonthKeyLabelEs,
  formatMonthKeyShortLabelEs,
  type SavingsPocket,
  type SavingsPocketMovement,
} from '../../../domain';
import { PocketSegmentedChoice } from './PocketControls';
import { formatPocketRate, POCKET_MOVEMENT_LABELS } from './pocketCopy';

type HistoryRange = 'days' | 'months';

const RANGE_OPTIONS: ReadonlyArray<{ value: HistoryRange; label: string }> = [
  { value: 'days', label: 'Por día' },
  { value: 'months', label: 'Por mes' },
];

const HISTORY_DAYS = 14;
const HISTORY_MONTHS = 12;

export interface PocketHistoryProps {
  pocket: SavingsPocket;
  /** Last day shown: today, or the end of a month that already ended. */
  asOfDate: string;
  onEditMovement: (movement: SavingsPocketMovement) => void;
  onDeleteMovement: (movement: SavingsPocketMovement) => void;
}

export const PocketHistory = React.memo(function PocketHistory({
  pocket,
  asOfDate,
  onEditMovement,
  onDeleteMovement,
}: PocketHistoryProps): React.JSX.Element {
  const { colors, spacing } = useBFlowTheme();
  const { formatAmount, formatSignedAmount } = useAmountPrivacy();
  const [range, setRange] = useState<HistoryRange>('days');
  const [actionMode, setActionMode] = useState<ListActionMode>(null);

  const points = useMemo(
    () =>
      range === 'days'
        ? buildPocketDailyYields(pocket, asOfDate, HISTORY_DAYS)
        : buildPocketMonthlyYields(pocket, asOfDate, HISTORY_MONTHS),
    [pocket, asOfDate, range]
  );
  const chart = useMemo(
    () => ({
      categories: points.map((point) =>
        range === 'days' ? formatIsoDateShortEs(point.key) : formatMonthKeyShortLabelEs(point.key)
      ),
      titles: points.map((point) =>
        range === 'days' ? formatIsoDateLabelEs(point.key) : formatMonthKeyLabelEs(point.key)
      ),
      series: [
        {
          id: 'yield',
          label: 'Rendimiento',
          color: colors.semantic.income,
          values: points.map((point) => point.amount),
        },
      ],
    }),
    [points, range, colors.semantic.income]
  );
  const ledger = useMemo(() => buildPocketLedger(pocket, asOfDate), [pocket, asOfDate]);

  const toggleMode = (mode: Exclude<ListActionMode, null>) => {
    hapticService.selection();
    setActionMode((current) => (current === mode ? null : mode));
  };

  return (
    <View style={{ gap: spacing.md }} testID={`pocket-history-${pocket.id}`}>
      <PocketSegmentedChoice
        options={RANGE_OPTIONS}
        value={range}
        onChange={setRange}
        testIDPrefix={`pocket-history-range-${pocket.id}`}
      />
      <BarChart
        key={range}
        testID={`pocket-yield-chart-${pocket.id}`}
        categories={chart.categories}
        categoryTitles={chart.titles}
        series={chart.series}
        describeNote={(index) =>
          `Acumulado hasta entonces: ${formatAmount(points[index]?.accumulated ?? 0)}`
        }
        showLegend={false}
        readout="value"
        plotHeight={132}
      />

      {pocket.rates.length > 1 ? (
        <View style={{ gap: spacing.xxs }} testID={`pocket-rates-${pocket.id}`}>
          <AppText variant="caption" color={colors.text.secondary}>
            Tasas
          </AppText>
          {[...pocket.rates].reverse().map((rate) => (
            <AppText key={rate.fromDate} variant="micro" color={colors.text.secondary}>
              {`Desde ${formatIsoDateLabelEs(rate.fromDate)}: ${formatPocketRate(rate.rate, rate.period)}`}
            </AppText>
          ))}
        </View>
      ) : null}

      <View style={{ gap: spacing.xs }}>
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: spacing.xs,
          }}
        >
          <AppText variant="caption" color={colors.text.secondary}>
            Movimientos
          </AppText>
          {ledger.length > 0 ? (
            <ActionModeToggleRow
              compact
              activeMode={actionMode}
              editLabel="Editar"
              deleteLabel="Eliminar"
              activeEditLabel="Listo"
              activeDeleteLabel="Listo"
              editTestID={`pocket-movements-edit-mode-${pocket.id}`}
              deleteTestID={`pocket-movements-delete-mode-${pocket.id}`}
              editAccessibilityLabel={`Editar movimientos de ${pocket.name}`}
              deleteAccessibilityLabel={`Eliminar movimientos de ${pocket.name}`}
              onToggleEdit={() => toggleMode('edit')}
              onToggleDelete={() => toggleMode('delete')}
            />
          ) : null}
        </View>

        {ledger.map(({ movement, balanceAfter, yieldAdjustment }) => (
          <View
            key={movement.id}
            testID={`pocket-movement-${movement.id}`}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.sm,
              paddingVertical: spacing.xs,
              borderTopWidth: 1,
              borderTopColor: colors.glass.subtleBorder,
            }}
          >
            <View style={{ flex: 1, gap: spacing.xxs }}>
              <AppText variant="callout">{POCKET_MOVEMENT_LABELS[movement.kind]}</AppText>
              <AppText variant="micro" color={colors.text.muted}>
                {`${formatIsoDateLabelEs(movement.date)} · Saldo ${formatAmount(balanceAfter)}`}
              </AppText>
            </View>
            <AppText
              variant="callout"
              tabularNums
              color={movement.kind === 'withdrawal' ? colors.text.primary : colors.semantic.income}
            >
              {formatSignedAmount(
                movement.kind === 'deposit'
                  ? movement.amount
                  : movement.kind === 'withdrawal'
                    ? -movement.amount
                    : (yieldAdjustment ?? 0)
              )}
            </AppText>
            <InlineItemActionPill
              iconOnly
              mode={actionMode}
              itemName={`${POCKET_MOVEMENT_LABELS[movement.kind]} del ${formatIsoDateLabelEs(movement.date)}`}
              editTestID={`edit-pocket-movement-${movement.id}`}
              deleteTestID={`delete-pocket-movement-${movement.id}`}
              onEdit={() => onEditMovement(movement)}
              onDelete={() => onDeleteMovement(movement)}
            />
          </View>
        ))}
        <AppText variant="micro" color={colors.text.muted}>
          {`Inicio: ${formatIsoDateLabelEs(pocket.openedOn)} con ${formatAmount(pocket.openingBalance)}`}
        </AppText>
      </View>
    </View>
  );
});

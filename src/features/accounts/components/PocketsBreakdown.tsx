/**
 * src/features/accounts/components/PocketsBreakdown.tsx
 *
 * Line under the balance of a savings account or fund that has yield pockets (ADR 0048): how
 * much of it is free, how much is inside the pockets and what they have earned. It renders
 * nothing without pockets.
 */

import React from 'react';
import { View } from 'react-native';
import { AppText, useAmountPrivacy, useBFlowTheme } from '../../../design-system';
import type { PocketParentTotals } from '../../../domain';

export interface PocketsBreakdownProps {
  parentId: string;
  /** Balance of the account or fund, pockets and yield included. */
  total: number;
  pockets: PocketParentTotals | undefined;
}

export function PocketsBreakdown({
  parentId,
  total,
  pockets,
}: PocketsBreakdownProps): React.JSX.Element | null {
  const { colors } = useBFlowTheme();
  const { formatAmount, formatSignedAmount } = useAmountPrivacy();
  if (!pockets) return null;

  return (
    <View testID={`pockets-breakdown-${parentId}`}>
      <AppText variant="micro" color={colors.text.secondary}>
        {`Disponible: ${formatAmount(total - pockets.pocketsBalance)} · En cajitas: ${formatAmount(pockets.pocketsBalance)}`}
      </AppText>
      <AppText variant="micro" color={colors.semantic.income}>
        {`Rendimientos de cajitas: ${formatSignedAmount(pockets.trackedYield)}`}
      </AppText>
    </View>
  );
}

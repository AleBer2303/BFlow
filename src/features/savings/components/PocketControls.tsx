/**
 * src/features/savings/components/PocketControls.tsx
 *
 * Small controls shared by the forms and the history of the yield pockets (ADR 0048): the
 * segmented choice of two options and the full-width submit button.
 */

import React from 'react';
import { View } from 'react-native';
import {
  AppPressable,
  AppText,
  hapticService,
  useBFlowTheme,
  usePrimaryActionLook,
} from '../../../design-system';

export interface PocketSegmentedChoiceProps<T extends string> {
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
  /** Each option is `<prefix>-<value>`. */
  testIDPrefix: string;
}

export function PocketSegmentedChoice<T extends string>({
  options,
  value,
  onChange,
  testIDPrefix,
}: PocketSegmentedChoiceProps<T>): React.JSX.Element {
  const { colors, spacing, radius, minTouchTarget } = useBFlowTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        gap: spacing.xxs,
        padding: spacing.xxs,
        borderRadius: radius.md,
        borderCurve: 'continuous',
        backgroundColor: colors.glass.surfaceTint,
        borderWidth: 1,
        borderColor: colors.glass.subtleBorder,
      }}
    >
      {options.map((option) => {
        const isSelected = option.value === value;
        return (
          <AppPressable
            key={option.value}
            testID={`${testIDPrefix}-${option.value}`}
            accessibilityRole="button"
            accessibilityState={{ selected: isSelected }}
            onPress={() => {
              hapticService.selection();
              onChange(option.value);
            }}
            style={{
              flex: 1,
              minHeight: minTouchTarget,
              paddingHorizontal: spacing.xs,
              borderRadius: radius.sm,
              borderCurve: 'continuous',
              backgroundColor: isSelected ? colors.semantic.savingsSoft : 'transparent',
              borderWidth: 1,
              borderColor: isSelected ? colors.semantic.savings : 'transparent',
              justifyContent: 'center',
              alignItems: 'center',
            }}
          >
            <AppText
              variant="callout"
              color={isSelected ? colors.semantic.savings : colors.text.secondary}
            >
              {option.label}
            </AppText>
          </AppPressable>
        );
      })}
    </View>
  );
}

export interface PocketSubmitButtonProps {
  label: string;
  onPress: () => void;
  testID: string;
}

export function PocketSubmitButton({
  label,
  onPress,
  testID,
}: PocketSubmitButtonProps): React.JSX.Element {
  const { colors, radius, minTouchTarget } = useBFlowTheme();
  const primaryAction = usePrimaryActionLook();
  return (
    <AppPressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={{
        width: '100%',
        minHeight: minTouchTarget,
        borderRadius: radius.md,
        borderCurve: 'continuous',
        ...primaryAction.container,
        justifyContent: 'center',
        alignItems: 'center',
      }}
    >
      <AppText variant="headline" color={primaryAction.labelColor ?? colors.semantic.savings}>
        {label}
      </AppText>
    </AppPressable>
  );
}

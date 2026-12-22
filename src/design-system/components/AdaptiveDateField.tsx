/**
 * src/design-system/components/AdaptiveDateField.tsx
 *
 * Platform-native day/month/year date selector field (ADR 0047):
 * - iOS: opens the native `UIDatePicker` (`mode="date"`, `display="spinner"`) inside a sheet.
 * - Android: opens the native Material `DatePickerDialog` via `DateTimePickerAndroid.open`.
 * - Web: renders the browser's native `<input type="date">` and opens its native calendar
 *   popup via `showPicker()` when clicked, synchronized with BFlow's dark/light theme.
 *
 * All values are calendar ISO strings (`YYYY-MM-DD`) or `null` when empty.
 */

import React, { useCallback, useRef, useState } from 'react';
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { formatIsoDateLabelEs, normalizeIsoDate } from '../../domain';
import { NativeDatePicker } from '../../platform/datePicker/NativeDatePicker';
import { hapticService } from '../../platform/haptics/hapticService';
import { useBFlowTheme } from '../theme/ThemeContext';
import { AppPressable } from './AppPressable';
import { AppText } from './Typography';

export interface AdaptiveDateFieldProps {
  label: string;
  /** Sheet title on iOS; defaults to `label`. */
  title?: string;
  /** Selected ISO date (`YYYY-MM-DD`) or `null`. */
  value: string | null;
  /** Active month (`YYYY-MM`) to anchor the picker when `value` is null. */
  initialMonthKey?: string;
  placeholder?: string;
  onChange: (isoDate: string | null) => void;
  triggerTestID: string;
  valueTestID?: string;
  pickerTestID: string;
  clearTestID?: string;
  accessibilityLabel: string;
  containerStyle?: StyleProp<ViewStyle>;
}

interface WebDateInputElement {
  value: string;
  focus?: () => void;
  showPicker?: () => void;
}

function CalendarFieldIcon({ color }: { color: string }): React.JSX.Element {
  return (
    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
      <Rect x="3" y="5" width="18" height="16" rx="2.5" stroke={color} strokeWidth={1.8} />
      <Path d="M3 10H21" stroke={color} strokeWidth={1.8} />
      <Path d="M8 3V6.5M16 3V6.5" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
    </Svg>
  );
}

export function AdaptiveDateField({
  label,
  title,
  value,
  initialMonthKey,
  placeholder = 'Sin fecha',
  onChange,
  triggerTestID,
  valueTestID,
  pickerTestID,
  clearTestID,
  accessibilityLabel,
  containerStyle,
}: AdaptiveDateFieldProps): React.JSX.Element {
  const { colors, radius, spacing, mode, minTouchTarget } = useBFlowTheme();
  const [isOpen, setIsOpen] = useState(false);
  const webInputRef = useRef<WebDateInputElement | null>(null);

  const normalizedValue = normalizeIsoDate(value) ?? null;
  const fieldMinHeight = Math.max(48, minTouchTarget);

  const handleOpenNative = useCallback(() => {
    hapticService.selection();
    setIsOpen(true);
  }, []);

  const handleConfirmNative = useCallback(
    (isoDate: string) => {
      setIsOpen(false);
      onChange(normalizeIsoDate(isoDate) ?? null);
    },
    [onChange]
  );

  const handleCancelNative = useCallback(() => {
    setIsOpen(false);
  }, []);

  const handleClear = useCallback(() => {
    hapticService.light();
    onChange(null);
  }, [onChange]);

  const handleWebContainerClick = useCallback(() => {
    const input = webInputRef.current;
    if (!input) return;
    try {
      input.showPicker?.();
    } catch {
      input.focus?.();
    }
  }, []);

  const handleWebChange = useCallback(
    (event: { target?: { value?: string } }) => {
      const nextRaw = event.target?.value ?? '';
      if (!nextRaw) {
        onChange(null);
        return;
      }
      const nextIso = normalizeIsoDate(nextRaw);
      if (nextIso) {
        onChange(nextIso);
      }
    },
    [onChange]
  );

  const clearButton = normalizedValue ? (
    <AppPressable
      testID={clearTestID ?? `${triggerTestID}-clear`}
      accessibilityRole="button"
      accessibilityLabel={`Quitar ${label.toLowerCase()}`}
      onPress={handleClear}
      style={{
        minWidth: minTouchTarget,
        minHeight: fieldMinHeight,
        borderRadius: radius.md,
        borderCurve: 'continuous',
        backgroundColor: colors.glass.surfaceTint,
        borderWidth: 1,
        borderColor: colors.glass.subtleBorder,
        justifyContent: 'center',
        alignItems: 'center',
      }}
    >
      <AppText variant="caption" color={colors.text.secondary}>
        ✕
      </AppText>
    </AppPressable>
  ) : null;

  return (
    <View style={[{ gap: spacing.xxs, minWidth: 0 }, containerStyle]}>
      <AppText variant="caption" color={colors.text.secondary}>
        {label}
      </AppText>

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minWidth: 0 }}>
        {Platform.OS === 'web' ? (
          <View
            testID={`${triggerTestID}-web-wrapper`}
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: fieldMinHeight,
              borderRadius: radius.md,
              backgroundColor: colors.glass.surfaceTint,
              borderWidth: 1,
              borderColor: normalizedValue
                ? colors.glass.specularBorder
                : colors.glass.subtleBorder,
              paddingHorizontal: spacing.md,
              justifyContent: 'center',
            }}
          >
            {React.createElement('input', {
              ref: webInputRef,
              type: 'date',
              value: normalizedValue ?? '',
              'aria-label': accessibilityLabel,
              'data-testid': triggerTestID,
              onClick: handleWebContainerClick,
              onChange: handleWebChange,
              style: {
                width: '100%',
                minHeight: fieldMinHeight - 2,
                backgroundColor: 'transparent',
                border: 'none',
                outline: 'none',
                color: normalizedValue ? colors.text.primary : colors.text.secondary,
                fontSize: 15,
                fontWeight: normalizedValue ? 600 : 400,
                fontFamily: 'inherit',
                cursor: 'pointer',
                colorScheme: mode,
                boxSizing: 'border-box',
              },
            })}
          </View>
        ) : (
          <AppPressable
            testID={triggerTestID}
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel}
            accessibilityHint="Abre el selector nativo de día, mes y año"
            onPress={handleOpenNative}
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: fieldMinHeight,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: spacing.xs,
              paddingHorizontal: spacing.md,
              borderRadius: radius.md,
              borderCurve: 'continuous',
              backgroundColor: colors.glass.surfaceTint,
              borderWidth: 1,
              borderColor: normalizedValue
                ? colors.glass.specularBorder
                : colors.glass.subtleBorder,
            }}
          >
            <AppText
              testID={valueTestID}
              variant="body"
              color={normalizedValue ? colors.text.primary : colors.text.muted}
              numberOfLines={1}
              style={{
                flex: 1,
                minWidth: 0,
                fontWeight: normalizedValue ? '600' : '400',
              }}
            >
              {normalizedValue ? formatIsoDateLabelEs(normalizedValue) : placeholder}
            </AppText>
            <CalendarFieldIcon
              color={normalizedValue ? colors.text.primary : colors.text.secondary}
            />
          </AppPressable>
        )}

        {clearButton}
      </View>

      {Platform.OS !== 'web' ? (
        <NativeDatePicker
          visible={isOpen}
          value={normalizedValue}
          initialMonthKey={initialMonthKey}
          title={title ?? label}
          onConfirm={handleConfirmNative}
          onCancel={handleCancelNative}
          testID={pickerTestID}
        />
      ) : null}
    </View>
  );
}

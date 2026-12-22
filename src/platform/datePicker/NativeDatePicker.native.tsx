/**
 * src/platform/datePicker/NativeDatePicker.native.tsx
 *
 * Native day/month/year selector backed by `@react-native-community/datetimepicker` (ADR 0047):
 * - Android: opens the system Material `DatePickerDialog` via `DateTimePickerAndroid.open`.
 * - iOS: presents the native `UIDatePicker` (`mode="date"`, `display="spinner"`) inside a
 *   Liquid Glass bottom sheet with Cancelar / Listo actions.
 *
 * Isolated in `.native.tsx` so Web builds never load the native module.
 */

import DateTimePicker, {
  DateTimePickerAndroid,
  type DateTimePickerEvent,
} from '@react-native-community/datetimepicker';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, Platform, StyleSheet, View } from 'react-native';
import { AppPressable } from '../../design-system/components/AppPressable';
import { AppText } from '../../design-system/components/Typography';
import { useBFlowTheme } from '../../design-system/theme/ThemeContext';
import { GlassSurface } from '../glass/GlassSurface';
import { hapticService } from '../haptics/hapticService';
import {
  isoDateToLocalDate,
  localDateToIsoDate,
  resolvePickerOpeningIsoDate,
} from './datePickerUtils';
import type { NativeDatePickerProps } from './NativeDatePicker.types';

export function NativeDatePicker({
  visible,
  value,
  initialMonthKey,
  title,
  onConfirm,
  onCancel,
  testID,
}: NativeDatePickerProps): React.JSX.Element | null {
  const { colors, spacing, radius, mode, minTouchTarget } = useBFlowTheme();
  const [draftDate, setDraftDate] = useState<Date>(() =>
    isoDateToLocalDate(resolvePickerOpeningIsoDate(value, initialMonthKey))
  );
  const wasVisibleRef = useRef(false);
  const onConfirmRef = useRef(onConfirm);
  const onCancelRef = useRef(onCancel);
  onConfirmRef.current = onConfirm;
  onCancelRef.current = onCancel;

  useEffect(() => {
    if (!visible) {
      wasVisibleRef.current = false;
      return;
    }

    const openingDate = isoDateToLocalDate(resolvePickerOpeningIsoDate(value, initialMonthKey));
    setDraftDate(openingDate);

    if (Platform.OS === 'android' && !wasVisibleRef.current) {
      wasVisibleRef.current = true;
      DateTimePickerAndroid.open({
        value: openingDate,
        mode: 'date',
        onChange: (event: DateTimePickerEvent, selectedDate?: Date) => {
          wasVisibleRef.current = false;
          if (event.type === 'set' && selectedDate) {
            hapticService.medium();
            onConfirmRef.current(localDateToIsoDate(selectedDate));
          } else {
            hapticService.light();
            onCancelRef.current();
          }
        },
      });
    } else {
      wasVisibleRef.current = true;
    }
  }, [initialMonthKey, value, visible]);

  const handleIosChange = useCallback(
    (_event: DateTimePickerEvent, selectedDate?: Date) => {
      if (selectedDate) {
        setDraftDate(selectedDate);
      }
    },
    []
  );

  const handleConfirm = useCallback(() => {
    hapticService.medium();
    onConfirm(localDateToIsoDate(draftDate));
  }, [draftDate, onConfirm]);

  const handleCancel = useCallback(() => {
    hapticService.light();
    onCancel();
  }, [onCancel]);

  if (!visible || Platform.OS === 'android') {
    return null;
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={handleCancel}
      testID={testID}
    >
      <View
        style={{
          flex: 1,
          justifyContent: 'flex-end',
          alignItems: 'center',
          paddingHorizontal: spacing.md,
          paddingBottom: Platform.OS === 'ios' ? 34 : spacing.lg,
        }}
        testID={`${testID}-container`}
      >
        <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: 'rgba(0, 0, 0, 0.34)' },
          ]}
        />
        <AppPressable
          style={StyleSheet.absoluteFill}
          onPress={handleCancel}
          accessibilityRole="button"
          accessibilityLabel="Cerrar selector de fecha"
          pressEffect="none"
          testID={`${testID}-backdrop`}
        />

        <GlassSurface
          elevated
          noPadding
          testID={`${testID}-sheet`}
          style={{ width: '100%', maxWidth: 416, borderRadius: radius.xl }}
        >
          <View
            style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'center',
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.sm,
              borderBottomWidth: StyleSheet.hairlineWidth,
              borderBottomColor: colors.glass.subtleBorder,
            }}
          >
            <AppPressable
              onPress={handleCancel}
              accessibilityRole="button"
              accessibilityLabel="Cancelar selección de fecha"
              testID={`${testID}-cancel`}
              style={{
                minHeight: minTouchTarget,
                justifyContent: 'center',
                paddingHorizontal: spacing.sm,
              }}
            >
              <AppText variant="body" color={colors.text.secondary}>
                Cancelar
              </AppText>
            </AppPressable>

            <AppText
              variant="headline"
              numberOfLines={1}
              style={{ flex: 1, textAlign: 'center', fontWeight: '600' }}
            >
              {title}
            </AppText>

            <AppPressable
              onPress={handleConfirm}
              accessibilityRole="button"
              accessibilityLabel="Confirmar fecha"
              testID={`${testID}-confirm`}
              style={{
                minHeight: minTouchTarget,
                justifyContent: 'center',
                paddingHorizontal: spacing.sm,
              }}
            >
              <AppText
                variant="headline"
                color={colors.semantic.income}
                style={{ fontWeight: '600' }}
              >
                Listo
              </AppText>
            </AppPressable>
          </View>

          <View style={{ alignItems: 'center', paddingVertical: spacing.xs }}>
            <DateTimePicker
              testID={`${testID}-native`}
              value={draftDate}
              mode="date"
              display="spinner"
              locale="es-CO"
              themeVariant={mode}
              onChange={handleIosChange}
            />
          </View>
        </GlassSurface>
      </View>
    </Modal>
  );
}

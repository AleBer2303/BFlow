/**
 * Native day/month/year selector tests for iOS, Android and Web (ADR 0047).
 */

import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Dimensions, Platform } from 'react-native';
import {
  isoDateToLocalDate,
  localDateToIsoDate,
  resolvePickerOpeningIsoDate,
} from '../../platform/datePicker/datePickerUtils';
import { AdaptiveDateField } from '../components/AdaptiveDateField';
import { BFlowThemeProvider } from '../theme/ThemeContext';
import { PLATFORM_SKIN_IDS } from '../tokens';

describe('AdaptiveDateField & NativeDatePicker (ADR 0047)', () => {
  const originalPlatformOS = Platform.OS;
  const initialWindow = Dimensions.get('window');

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalPlatformOS, configurable: true });
    Dimensions.set({ window: initialWindow });
    jest.clearAllMocks();
  });

  it('converts ISO strings to local calendar Dates and back without day drift', () => {
    const local = isoDateToLocalDate('2026-10-15');
    expect(localDateToIsoDate(local)).toBe('2026-10-15');
    expect(resolvePickerOpeningIsoDate('2026-10-15', '2026-11')).toBe('2026-10-15');
    expect(resolvePickerOpeningIsoDate(null, '2026-11')).toMatch(/^2026-11-\d{2}$/);
  });

  it.each(PLATFORM_SKIN_IDS)(
    'opens the iOS native UIDatePicker modal, confirms a chosen date, cancels and clears (%s skin)',
    (skin) => {
      Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
      const onChange = jest.fn();

      const { rerender } = render(
        <BFlowThemeProvider skin={skin} initialMode="dark">
          <AdaptiveDateField
            label="Fecha de pago oportuno (opcional)"
            title="Fecha de pago oportuno"
            value={null}
            initialMonthKey="2026-10"
            onChange={onChange}
            triggerTestID="due-trigger"
            valueTestID="due-value"
            pickerTestID="due-picker"
            clearTestID="due-clear"
            accessibilityLabel="Fecha de pago oportuno"
          />
        </BFlowThemeProvider>
      );

      expect(screen.getByTestId('due-value')).toHaveTextContent('Sin fecha');
      expect(screen.queryByTestId('due-clear')).toBeNull();

      fireEvent.press(screen.getByTestId('due-trigger'));
      const nativePicker = screen.getByTestId('due-picker-native');
      expect(nativePicker.props.mode).toBe('date');
      expect(nativePicker.props.display).toBe('spinner');
      expect(nativePicker.props.locale).toBe('es-CO');

      // Change date on the native iOS picker and confirm.
      act(() => {
        nativePicker.props.onChange({ type: 'set' }, new Date(2026, 9, 18, 12, 0, 0));
      });
      fireEvent.press(screen.getByTestId('due-picker-confirm'));
      expect(onChange).toHaveBeenCalledWith('2026-10-18');

      // Re-render with the confirmed date: displays formatted Spanish label and clear button.
      rerender(
        <BFlowThemeProvider skin={skin} initialMode="dark">
          <AdaptiveDateField
            label="Fecha de pago oportuno (opcional)"
            title="Fecha de pago oportuno"
            value="2026-10-18"
            initialMonthKey="2026-10"
            onChange={onChange}
            triggerTestID="due-trigger"
            valueTestID="due-value"
            pickerTestID="due-picker"
            clearTestID="due-clear"
            accessibilityLabel="Fecha de pago oportuno"
          />
        </BFlowThemeProvider>
      );
      expect(screen.getByTestId('due-value')).toHaveTextContent('18 oct 2026');

      // Cancel discards draft changes.
      fireEvent.press(screen.getByTestId('due-trigger'));
      act(() => {
        screen
          .getByTestId('due-picker-native')
          .props.onChange({ type: 'set' }, new Date(2026, 9, 25, 12, 0, 0));
      });
      fireEvent.press(screen.getByTestId('due-picker-cancel'));
      expect(onChange).toHaveBeenCalledTimes(1);

      // Clear resets to null.
      fireEvent.press(screen.getByTestId('due-clear'));
      expect(onChange).toHaveBeenLastCalledWith(null);
    }
  );

  it('opens the native Android Material DatePickerDialog via DateTimePickerAndroid.open', () => {
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    const onChange = jest.fn();
    const openSpy = DateTimePickerAndroid.open as jest.Mock;

    render(
      <BFlowThemeProvider skin="android" initialMode="light">
        <AdaptiveDateField
          label="Fecha de pago (opcional)"
          value={null}
          initialMonthKey="2026-10"
          onChange={onChange}
          triggerTestID="paid-trigger"
          valueTestID="paid-value"
          pickerTestID="paid-picker"
          accessibilityLabel="Fecha de pago"
        />
      </BFlowThemeProvider>
    );

    fireEvent.press(screen.getByTestId('paid-trigger'));
    expect(openSpy).toHaveBeenCalledTimes(1);
    const openArgs = openSpy.mock.calls[0][0] as {
      mode: string;
      value: Date;
      onChange: (event: { type: string }, date?: Date) => void;
    };
    expect(openArgs.mode).toBe('date');

    act(() => {
      openArgs.onChange({ type: 'set' }, new Date(2026, 9, 22, 12, 0, 0));
    });
    expect(onChange).toHaveBeenCalledWith('2026-10-22');

    // Dismissing does not call onChange again.
    fireEvent.press(screen.getByTestId('paid-trigger'));
    const secondOpenArgs = openSpy.mock.calls[1][0] as {
      onChange: (event: { type: string }, date?: Date) => void;
    };
    act(() => {
      secondOpenArgs.onChange({ type: 'dismissed' }, undefined);
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(DateTimePicker).toBeDefined();
  });

  it('renders the native browser <input type="date"> on Web and handles width 320 cleanly', () => {
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    Dimensions.set({ window: { width: 320, height: 800, scale: 1, fontScale: 1 } });
    const onChange = jest.fn();

    const tree = render(
      <BFlowThemeProvider skin="web" initialMode="dark">
        <AdaptiveDateField
          label="Fecha de pago oportuno (opcional)"
          value="2026-10-15"
          initialMonthKey="2026-10"
          onChange={onChange}
          triggerTestID="web-due-trigger"
          pickerTestID="web-due-picker"
          clearTestID="web-due-clear"
          accessibilityLabel="Fecha de pago oportuno"
        />
      </BFlowThemeProvider>
    );

    const wrapper = screen.getByTestId('web-due-trigger-web-wrapper');
    const input = wrapper.children[0] as unknown as {
      type: string;
      props: {
        type: string;
        value: string;
        style: { colorScheme: string };
        onChange: (e: { target: { value: string } }) => void;
      };
    };
    expect(input.type).toBe('input');
    expect(input.props.type).toBe('date');
    expect(input.props.value).toBe('2026-10-15');
    expect(input.props.style.colorScheme).toBe('dark');

    act(() => {
      input.props.onChange({ target: { value: '2026-10-20' } });
    });
    expect(onChange).toHaveBeenCalledWith('2026-10-20');

    act(() => {
      input.props.onChange({ target: { value: '' } });
    });
    expect(onChange).toHaveBeenLastCalledWith(null);

    fireEvent.press(screen.getByTestId('web-due-clear'));
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(tree).toBeTruthy();
  });
});

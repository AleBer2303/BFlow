/**
 * src/features/auth/__tests__/deleteAccountUi.test.tsx
 *
 * SEC-04 (Fase 2, ADR 0041):
 * - Pruebas RNTL de la sección de eliminación permanente de cuenta en las 3 pieles
 *   (`ios`, `android`, `web`) y en anchos teléfono (`390`) y escritorio (`1440`).
 */

import React from 'react';
import { Dimensions, StyleSheet } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { BFlowThemeProvider } from '../../../design-system/theme/ThemeContext';
import { PLATFORM_SKIN_IDS } from '../../../design-system/tokens';
import type { BFlowAuthUser } from '../../../platform/auth/authAdapter';
import {
  __resetAuthRateLimiterForTests,
  recordFailedAuthAttempt,
} from '../../../platform/auth/authRateLimiter';
import * as confirmDialog from '../../../platform/dialogs/confirmDestructive';
import { AccountProfileWorkspaceView } from '../components/AccountProfileWorkspaceView';

const mockStatusBadgeRender = jest.fn();
jest.mock('../../../design-system/components/StatusBadge', () => {
  const ReactLib = jest.requireActual('react') as typeof import('react');
  const actual = jest.requireActual(
    '../../../design-system/components/StatusBadge'
  ) as typeof import('../../../design-system/components/StatusBadge');
  return {
    ...actual,
    StatusBadge: (props: React.ComponentProps<typeof actual.StatusBadge>) => {
      mockStatusBadgeRender();
      return ReactLib.createElement(actual.StatusBadge, props);
    },
  };
});

describe.each(PLATFORM_SKIN_IDS)('DeleteAccountCard on %s skin', (skin) => {
  const passwordUser: BFlowAuthUser = {
    uid: 'uid_del_ui_pw',
    email: 'persona@bflow.app',
    displayName: 'Persona Prueba',
    authProvider: 'password',
    activeMonthKey: '2026-11',
    provider: 'firebase',
  };

  const googleUser: BFlowAuthUser = {
    uid: 'uid_del_ui_g',
    email: 'google@bflow.app',
    displayName: 'Google Prueba',
    authProvider: 'google.com',
    activeMonthKey: '2026-11',
    provider: 'firebase',
  };

  const originalWindow = Dimensions.get('window');

  beforeEach(() => {
    jest.restoreAllMocks();
    __resetAuthRateLimiterForTests();
    mockStatusBadgeRender.mockClear();
  });

  afterEach(() => {
    cleanup();
    Dimensions.set({ window: originalWindow });
  });

  it.each([390, 1440])(
    'requires password, triggers confirmDestructive, and meets touch targets at width %d',
    async (width) => {
      Dimensions.set({ window: { ...originalWindow, width, height: 844 } });
      const confirmSpy = jest
        .spyOn(confirmDialog, 'confirmDestructive')
        .mockImplementation(({ onConfirm }) => onConfirm());
      const onDeleteAccount = jest.fn().mockResolvedValue(undefined);

      render(
        <BFlowThemeProvider skin={skin} initialMode="dark">
          <AccountProfileWorkspaceView
            authUser={passwordUser}
            syncStatusMessage="En línea"
            isSyncing={false}
            onSignOut={jest.fn()}
            onDeleteAccount={onDeleteAccount}
          />
        </BFlowThemeProvider>
      );

      const openButton = screen.getByTestId('delete-account-open-button');
      const expectedMinTouch = skin === 'android' ? 48 : 44;
      const flattenedStyle = StyleSheet.flatten(openButton.props.style);
      expect(flattenedStyle.minHeight).toBeGreaterThanOrEqual(expectedMinTouch);

      fireEvent.press(openButton);
      mockStatusBadgeRender.mockClear();

      // Empty password shows validation error and does not open destructive dialog
      fireEvent.press(screen.getByTestId('confirm-delete-account-button'));
      expect(screen.getByTestId('delete-account-error-banner')).toHaveTextContent(
        'Escribe tu contraseña actual para confirmar la eliminación.'
      );
      expect(confirmSpy).not.toHaveBeenCalled();

      // Typing password does not re-render parent StatusBadge
      fireEvent.changeText(screen.getByTestId('delete-account-password-input'), 'Clave#2026');
      fireEvent.press(screen.getByTestId('delete-account-password-toggle'));
      expect(mockStatusBadgeRender).not.toHaveBeenCalled();

      await act(async () => {
        fireEvent.press(screen.getByTestId('confirm-delete-account-button'));
      });

      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(onDeleteAccount).toHaveBeenCalledWith({ currentPassword: 'Clave#2026' });
    }
  );

  it('handles Google accounts without password input and resets state on cancel', async () => {
    const confirmSpy = jest
      .spyOn(confirmDialog, 'confirmDestructive')
      .mockImplementation(({ onConfirm }) => onConfirm());
    const onDeleteAccount = jest.fn().mockResolvedValue(undefined);

    render(
      <BFlowThemeProvider skin={skin} initialMode="light">
        <AccountProfileWorkspaceView
          authUser={googleUser}
          syncStatusMessage="En línea"
          isSyncing={false}
          onSignOut={jest.fn()}
          onDeleteAccount={onDeleteAccount}
        />
      </BFlowThemeProvider>
    );

    fireEvent.press(screen.getByTestId('delete-account-open-button'));
    expect(screen.queryByTestId('delete-account-password-input')).toBeNull();

    // Cancel collapses card
    fireEvent.press(screen.getByTestId('cancel-delete-account-button'));
    expect(screen.getByTestId('delete-account-open-button')).toBeTruthy();

    // Reopen and confirm
    fireEvent.press(screen.getByTestId('delete-account-open-button'));
    await act(async () => {
      fireEvent.press(screen.getByTestId('confirm-delete-account-button'));
    });

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(onDeleteAccount).toHaveBeenCalledWith({});
  });

  it('displays lockout banner and disables confirm button when rate-limited', () => {
    for (let i = 0; i < 5; i += 1) {
      recordFailedAuthAttempt('reauth_delete_account');
    }

    render(
      <BFlowThemeProvider skin={skin} initialMode="dark">
        <AccountProfileWorkspaceView
          authUser={passwordUser}
          syncStatusMessage="En línea"
          isSyncing={false}
          onSignOut={jest.fn()}
          onDeleteAccount={jest.fn()}
        />
      </BFlowThemeProvider>
    );

    fireEvent.press(screen.getByTestId('delete-account-open-button'));
    expect(screen.getByTestId('delete-account-error-banner')).toHaveTextContent(
      /Demasiados intentos fallidos\./
    );
    expect(
      screen.getByTestId('confirm-delete-account-button').props.accessibilityState?.disabled
    ).toBe(true);
  });
});

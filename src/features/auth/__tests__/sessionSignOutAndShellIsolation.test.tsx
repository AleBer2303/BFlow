/**
 * src/features/auth/__tests__/sessionSignOutAndShellIsolation.test.tsx
 *
 * SEC-05:
 * - Verifica que handleSignOut limpie offlineWriteQueue(outgoingUid) incluso si signOutCurrentUser
 *   dispara onAuthStateChanged(null) antes de clearWorkspaceSession().
 * - Verifica que <WorkspaceShell key={authUser.uid}> remonte limpio al cambiar de usuario en las
 *   tres pieles (ios, android, web) según AGENTS.md §7.5.
 */

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import PhaseOneHomeScreen from '../../../app/index';
import { BFlowThemeProvider } from '../../../design-system/theme/ThemeContext';
import { PLATFORM_SKIN_IDS, type PlatformSkinId } from '../../../design-system/tokens';
import * as authAdapter from '../../../platform/auth/authAdapter';
import type { BFlowAuthUser } from '../../../platform/auth/authAdapter';
import {
  clearOfflineWriteQueue,
  enqueueOfflineWrite,
  hasPendingOfflineWrites,
} from '../../../platform/storage/offlineWriteQueue';
import { persistentStorage } from '../../../platform/storage/persistentStorageAdapter';
import { useBudgetStore } from '../../budget/store/useBudgetStore';

const userA: BFlowAuthUser = {
  uid: 'uid_shell_user_a',
  email: 'user.a@bflow.example',
  displayName: 'Usuario A',
  authProvider: 'local',
  activeMonthKey: '2026-10',
  provider: 'local-demo',
};

const userB: BFlowAuthUser = {
  uid: 'uid_shell_user_b',
  email: 'user.b@bflow.example',
  displayName: 'Usuario B',
  authProvider: 'local',
  activeMonthKey: '2026-10',
  provider: 'local-demo',
};

function renderWithSkin(skin: PlatformSkinId) {
  return render(
    <BFlowThemeProvider skin={skin} initialMode="dark">
      <PhaseOneHomeScreen />
    </BFlowThemeProvider>
  );
}

describe('handleSignOut race & WorkspaceShell key={authUser.uid} isolation (SEC-05)', () => {
  beforeEach(() => {
    persistentStorage.clear();
    clearOfflineWriteQueue(userA.uid);
    clearOfflineWriteQueue(userB.uid);
    useBudgetStore.getState().resetToSampleWorkspace();
  });

  afterEach(() => {
    clearOfflineWriteQueue(userA.uid);
    clearOfflineWriteQueue(userB.uid);
    jest.restoreAllMocks();
  });

  it('SEC-05: handleSignOut clears offlineWriteQueue(outgoingUid) even when signOutCurrentUser triggers setAuthUser(null) first', async () => {
    useBudgetStore.getState().setAuthUser(userA);
    enqueueOfflineWrite(userA.uid, {
      type: 'delete_concept',
      payload: { conceptId: 'c_pending_1' },
    });
    expect(hasPendingOfflineWrites(userA.uid)).toBe(true);

    // Simula el comportamiento real de Firebase: signOut(auth) dispara onAuthStateChanged(null)
    // vaciando authUser ANTES de que handleSignOut llegue a clearWorkspaceSession().
    jest.spyOn(authAdapter, 'signOutCurrentUser').mockImplementation(async () => {
      useBudgetStore.getState().setAuthUser(null);
    });

    renderWithSkin('ios');

    fireEvent.press(screen.getByTestId('workspace-tab-account'));
    fireEvent.press(screen.getByTestId('sign-out-button'));

    expect(await screen.findByTestId('auth-gate-screen')).toBeTruthy();
    expect(hasPendingOfflineWrites(userA.uid)).toBe(false);
    expect(useBudgetStore.getState().authUser).toBeNull();
  });

  it.each(PLATFORM_SKIN_IDS)(
    'SEC-05: remounts WorkspaceShell and clears keep-alive tab state on direct User A -> User B switch (%s)',
    (skin) => {
      useBudgetStore.getState().setAuthUser(userA);
      renderWithSkin(skin);

      // Visita la pestaña de ahorros para que WorkspaceTabKeepAlive la marque como montada
      fireEvent.press(screen.getByTestId('workspace-tab-savings'));
      expect(screen.getByTestId('workspace-tab-panel-savings')).toBeTruthy();

      // Cambio directo User A -> User B sin pasar por AuthScreen
      act(() => {
        useBudgetStore.getState().setAuthUser(userB);
      });

      // El shell debe haberse remontado con estado de keep-alive limpio (panel savings aún no visitado)
      expect(screen.getByTestId('workspace-tab-panel-summary')).toBeTruthy();
      expect(screen.queryByTestId('workspace-tab-panel-savings')).toBeNull();
      expect(screen.getByTestId('workspace-tab-account')).toBeTruthy();
    }
  );
});

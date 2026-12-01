/**
 * src/design-system/privacy/AppSwitcherPrivacyVeil.tsx
 *
 * Opaque privacy veil displayed on iOS and Android when the app moves to
 * `inactive` or `background` so the OS app-switcher snapshot never leaks
 * financial figures (SEC-11). Disabled on Web.
 */

import React, { useEffect, useState } from 'react';
import { AppState, Platform, StyleSheet, View } from 'react-native';
import { AppText } from '../components/Typography';
import { useBFlowTheme } from '../theme/ThemeContext';

function isHiddenAppState(state: string | null | undefined): boolean {
  return state === 'inactive' || state === 'background';
}

export function AppSwitcherPrivacyVeil(): React.JSX.Element | null {
  const { colors, spacing } = useBFlowTheme();
  const [isVeilVisible, setIsVeilVisible] = useState<boolean>(() =>
    Platform.OS === 'web' ? false : isHiddenAppState(AppState.currentState)
  );

  useEffect(() => {
    if (Platform.OS === 'web') {
      return undefined;
    }
    const subscription = AppState.addEventListener('change', (nextState) => {
      setIsVeilVisible(isHiddenAppState(nextState));
    });
    return () => subscription.remove();
  }, []);

  if (Platform.OS === 'web' || !isVeilVisible) {
    return null;
  }

  return (
    <View
      testID="app-switcher-privacy-veil"
      accessibilityViewIsModal
      accessibilityLabel="Información protegida"
      style={[
        styles.veil,
        {
          backgroundColor: colors.background.primary,
          padding: spacing.xl,
          gap: spacing.xs,
        },
      ]}
    >
      <AppText variant="title1" color={colors.text.primary}>
        BFlow
      </AppText>
      <AppText variant="callout" color={colors.text.secondary}>
        Información protegida
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  veil: {
    ...StyleSheet.absoluteFill,
    zIndex: 9999,
    elevation: 9999,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

/**
 * src/features/auth/components/DeleteAccountCard.tsx
 *
 * Isolated danger-zone card for permanent account deletion (SEC-04 / ADR 0041).
 * Owns its confirmation, password input, and lockout countdown state so typing or timer
 * ticks never re-render AccountProfileWorkspaceView or its StatusBadge (R-17).
 */

import React, { useState } from 'react';
import { View } from 'react-native';
import {
  AppPressable,
  AppText,
  AppTextInput,
  EyeIcon,
  EyeOffIcon,
  FormMessage,
  GlassSurface,
  hapticService,
  useBFlowTheme,
} from '../../../design-system';
import type { BFlowAuthUser } from '../../../platform/auth/authAdapter';
import {
  PASSWORD_LOCKOUT_MS,
  formatWaitTime,
  getAuthAttemptStatus,
} from '../../../platform/auth/authRateLimiter';
import { confirmDestructive } from '../../../platform/dialogs/confirmDestructive';
import { useCountdown } from '../hooks/useCountdown';

const DELETE_ACCOUNT_LOCKED_NOTICE = `Demasiados intentos fallidos. Por seguridad, la eliminación de cuenta queda bloqueada ${formatWaitTime(PASSWORD_LOCKOUT_MS)} en este dispositivo.`;

export interface DeleteAccountCardProps {
  authUser: BFlowAuthUser;
  onDeleteAccount?: (options?: {
    currentPassword?: string;
    googleIdToken?: string;
  }) => Promise<void> | void;
}

export const DeleteAccountCard = React.memo(function DeleteAccountCard({
  authUser,
  onDeleteAccount,
}: DeleteAccountCardProps): React.JSX.Element {
  const { colors, radius, spacing, minTouchTarget } = useBFlowTheme();
  const [isExpanded, setIsExpanded] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const deleteLockout = useCountdown(
    () => getAuthAttemptStatus('reauth_delete_account').retryAfterMs
  );
  const isDeleteLocked = deleteLockout.secondsLeft > 0;
  const isPasswordAccount = authUser.authProvider !== 'google.com';

  const resetFormState = () => {
    setIsExpanded(false);
    setCurrentPassword('');
    setShowPassword(false);
    setDeleteError(null);
  };

  const runDelete = async () => {
    if (!onDeleteAccount || isDeleting) return;
    setDeleteError(null);
    setIsDeleting(true);
    try {
      await onDeleteAccount(isPasswordAccount ? { currentPassword } : {});
    } catch (err) {
      setDeleteError(
        getAuthAttemptStatus('reauth_delete_account').isLocked
          ? null
          : err instanceof Error
            ? err.message
            : 'No fue posible eliminar tu cuenta.'
      );
    } finally {
      deleteLockout.refresh();
      setIsDeleting(false);
    }
  };

  const handleConfirmPress = () => {
    if (isDeleting || isDeleteLocked) return;
    hapticService.warning();
    if (isPasswordAccount && !currentPassword) {
      setDeleteError('Escribe tu contraseña actual para confirmar la eliminación.');
      return;
    }
    setDeleteError(null);
    confirmDestructive({
      title: 'Eliminar cuenta permanentemente',
      message:
        'Se borrarán tu perfil, todos tus meses, conceptos, deudas, ahorros y cuentas. Esta acción no se puede deshacer.',
      confirmLabel: 'Eliminar cuenta',
      onConfirm: () => {
        void runDelete();
      },
    });
  };

  return (
    <GlassSurface elevated testID="delete-account-card">
      <View style={{ gap: spacing.sm }}>
        <View style={{ gap: 2 }}>
          <AppText variant="headline" color={colors.semantic.expense}>
            Eliminar Cuenta
          </AppText>
          <AppText variant="caption" color={colors.text.secondary}>
            Borra permanentemente tu cuenta, tu perfil y todos tus datos financieros de la nube y de este dispositivo.
          </AppText>
        </View>

        <FormMessage
          message={isDeleteLocked ? DELETE_ACCOUNT_LOCKED_NOTICE : deleteError}
          testID="delete-account-error-banner"
        />

        {!isExpanded ? (
          <AppPressable
            testID="delete-account-open-button"
            accessibilityRole="button"
            accessibilityLabel="Eliminar cuenta permanentemente"
            onPress={() => {
              hapticService.light();
              setDeleteError(null);
              setIsExpanded(true);
            }}
            style={{
              width: '100%',
              minHeight: minTouchTarget,
              paddingVertical: spacing.sm,
              paddingHorizontal: spacing.md,
              borderRadius: radius.pill,
              borderCurve: 'continuous',
              backgroundColor: colors.semantic.expenseSoft,
              borderWidth: 1,
              borderColor: colors.glass.subtleBorder,
              justifyContent: 'center',
              alignItems: 'center',
            }}
          >
            <AppText variant="caption" color={colors.semantic.expense} style={{ fontWeight: '600' }}>
              Eliminar cuenta permanentemente
            </AppText>
          </AppPressable>
        ) : (
          <View
            style={{
              padding: spacing.sm,
              borderRadius: radius.md,
              borderCurve: 'continuous',
              backgroundColor: colors.semantic.expenseSoft,
              borderWidth: 1,
              borderColor: colors.glass.subtleBorder,
              gap: spacing.sm,
            }}
          >
            {isPasswordAccount ? (
              <View style={{ gap: spacing.xxs }}>
                <AppText variant="caption" color={colors.text.secondary}>
                  Contraseña actual
                </AppText>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
                  <AppTextInput
                    testID="delete-account-password-input"
                    accessibilityLabel="Contraseña actual para eliminar la cuenta"
                    placeholder="Escribe tu contraseña actual"
                    value={currentPassword}
                    onChangeText={(text) => {
                      setCurrentPassword(text);
                      if (deleteError) setDeleteError(null);
                    }}
                    secureTextEntry={!showPassword}
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!isDeleting && !isDeleteLocked}
                    style={{ flex: 1 }}
                  />
                  <AppPressable
                    testID="delete-account-password-toggle"
                    accessibilityRole="button"
                    accessibilityLabel={
                      showPassword ? 'Ocultar contraseña actual' : 'Mostrar contraseña actual'
                    }
                    onPress={() => setShowPassword((prev) => !prev)}
                    style={{
                      minWidth: minTouchTarget,
                      minHeight: minTouchTarget,
                      borderRadius: radius.md,
                      borderCurve: 'continuous',
                      backgroundColor: colors.glass.surfaceTint,
                      borderWidth: 1,
                      borderColor: colors.glass.subtleBorder,
                      justifyContent: 'center',
                      alignItems: 'center',
                    }}
                  >
                    {showPassword ? (
                      <EyeOffIcon size={18} color={colors.text.secondary} />
                    ) : (
                      <EyeIcon size={18} color={colors.text.secondary} />
                    )}
                  </AppPressable>
                </View>
              </View>
            ) : (
              <AppText variant="caption" color={colors.text.secondary}>
                Al confirmar, te pediremos verificar tu identidad con Google antes de borrar tu cuenta de forma permanente.
              </AppText>
            )}

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
              <AppPressable
                testID="cancel-delete-account-button"
                accessibilityRole="button"
                accessibilityLabel="Cancelar eliminación de cuenta"
                disabled={isDeleting}
                onPress={resetFormState}
                style={{
                  flex: 1,
                  minWidth: 120,
                  minHeight: minTouchTarget,
                  paddingHorizontal: spacing.sm,
                  borderRadius: radius.pill,
                  borderCurve: 'continuous',
                  backgroundColor: colors.glass.surfaceTint,
                  borderWidth: 1,
                  borderColor: colors.glass.subtleBorder,
                  justifyContent: 'center',
                  alignItems: 'center',
                }}
              >
                <AppText variant="caption">Cancelar</AppText>
              </AppPressable>

              <AppPressable
                testID="confirm-delete-account-button"
                accessibilityRole="button"
                accessibilityLabel="Confirmar eliminación permanente de cuenta"
                disabled={isDeleting || isDeleteLocked}
                onPress={handleConfirmPress}
                style={{
                  flex: 1,
                  minWidth: 140,
                  minHeight: minTouchTarget,
                  paddingHorizontal: spacing.sm,
                  borderRadius: radius.pill,
                  borderCurve: 'continuous',
                  backgroundColor: colors.semantic.expense,
                  justifyContent: 'center',
                  alignItems: 'center',
                  opacity: isDeleting || isDeleteLocked ? 0.6 : 1,
                }}
              >
                <AppText
                  variant="caption"
                  color={colors.accent.onPrimary}
                  style={{ fontWeight: '600' }}
                >
                  {isDeleting
                    ? 'Eliminando...'
                    : isDeleteLocked
                      ? `Bloqueado (${deleteLockout.secondsLeft} s)`
                      : 'Sí, eliminar cuenta'}
                </AppText>
              </AppPressable>
            </View>
          </View>
        )}
      </View>
    </GlassSurface>
  );
});

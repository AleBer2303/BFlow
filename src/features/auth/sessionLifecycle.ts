/**
 * src/features/auth/sessionLifecycle.ts
 *
 * Coordina la transición de sesión cuando Firebase Auth notifica cambios de identidad,
 * incluyendo la revocación pasiva (p. ej. tras confirmar cambio de correo o contraseña
 * desde otro dispositivo): limpia cachés, colas offline, widgets, estado pendiente de
 * cambio de correo y rota la clave del dispositivo en RAM y disco (SEC-05).
 */

import { cancelCloudWidgetSnapshotWrite } from '../../data/repositories/widgetSnapshotRepository';
import { clearPendingEmailChange } from '../../platform/auth/accountEmailActions';
import { requiresEmailVerification, type BFlowAuthUser } from '../../platform/auth/authAdapter';
import { clearPersistedAccount } from '../../platform/storage/accountCache';
import { clearOfflineWriteQueue } from '../../platform/storage/offlineWriteQueue';
import { rotateDeviceSecretToken } from '../../platform/storage/persistentStorageAdapter';
import { clearWidgetData } from '../../platform/widgets';
import { cancelPendingWidgetSync, useBudgetStore } from '../budget/store/useBudgetStore';

/**
 * Limpieza completa cuando una sesión activa desaparece sin pasar por `handleSignOut`
 * (revocación pasiva de token).
 */
export function cleanupRevokedSession(prevUser: Pick<BFlowAuthUser, 'uid'>): void {
  cancelCloudWidgetSnapshotWrite();
  cancelPendingWidgetSync();
  clearWidgetData();
  clearPendingEmailChange();
  clearPersistedAccount(prevUser.uid);
  clearOfflineWriteQueue(prevUser.uid);
  rotateDeviceSecretToken();
}

/**
 * Procesa el usuario emitido por `subscribeToAuthUser`. Si `restoredUser` es `null`
 * habiendo una sesión previa activa (`prevUser !== null`), ejecuta la limpieza completa
 * antes de vaciar el store.
 */
export function handleAuthStateUpdate(
  restoredUser: BFlowAuthUser | null,
  syncUser: (user: BFlowAuthUser) => Promise<void> | void
): void {
  const { authUser: prevUser, setAuthUser } = useBudgetStore.getState();
  if (restoredUser) {
    setAuthUser(restoredUser);
    if (!requiresEmailVerification(restoredUser)) {
      void syncUser(restoredUser);
    }
    return;
  }

  if (prevUser) {
    cleanupRevokedSession(prevUser);
  }
  setAuthUser(null);
}

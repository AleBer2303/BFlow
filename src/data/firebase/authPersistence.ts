/**
 * src/data/firebase/authPersistence.ts
 *
 * Resolves the Firebase Auth `Persistence` strategy for Web and test runtimes:
 * - Web (`Platform.OS === 'web'`): `browserLocalPersistence`
 * - Node / Jest test environment: `inMemoryPersistence`
 *
 * Comportamiento en equipos compartidos (SEC-02 / ADR 0040):
 * - Al cerrar sesión explícitamente (`signOutCurrentUser`), Firebase Auth elimina el token de
 *   `firebaseLocalStorageDb`, se limpia `accountCache` y se rota `deviceSecretToken`.
 * - Si el usuario cierra la pestaña sin cerrar sesión, `sessionStorage` (donde vive
 *   `deviceSecretToken`) se borra y el `localStorage` cifrado queda ilegible, pero
 *   `browserLocalPersistence` conserva la sesión de Auth en `firebaseLocalStorageDb` para no
 *   romper la experiencia en equipos personales. En equipos compartidos se recomienda cerrar
 *   sesión explícitamente o usar una ventana privada.
 *
 * On iOS and Android, Metro resolves `authPersistence.native.ts` instead.
 */

import {
  browserLocalPersistence,
  inMemoryPersistence,
  type Persistence,
} from 'firebase/auth';
import { Platform } from 'react-native';

export function resolveFirebaseAuthPersistence(): Persistence {
  if (Platform.OS === 'web' && browserLocalPersistence) {
    return browserLocalPersistence;
  }
  return inMemoryPersistence;
}

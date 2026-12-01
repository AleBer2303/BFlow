/**
 * src/platform/auth/__tests__/accountDeletionAuth.test.ts
 *
 * SEC-04 (Fase 2, ADR 0041):
 * - Orden estricto: reautenticación -> deleteCloudData(uid) -> deleteUser(firebaseUser) -> cleanup.
 * - Proveedor password protegido con `authRateLimiter` (`reauth_delete_account`).
 * - Proveedor google.com con `googleIdToken` o `reauthenticateWithPopup` en Web.
 * - Error en Firestore aborta antes de `deleteUser`.
 */

import {
  EmailAuthProvider,
  GoogleAuthProvider,
  deleteUser,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
} from 'firebase/auth';
import { Platform } from 'react-native';
import { getFirebaseAuth } from '../../../data/firebase/firebaseConfig';
import { persistentStorage } from '../../storage/persistentStorageAdapter';
import {
  formatAuthError,
  reauthenticateAndDeleteCurrentUser,
  registerSignOutCleanup,
} from '../authAdapter';
import {
  MAX_FAILED_PASSWORD_ATTEMPTS,
  __resetAuthRateLimiterForTests,
  isAuthLockoutError,
} from '../authRateLimiter';

jest.mock('../../../data/firebase/firebaseConfig', () => ({
  ...jest.requireActual('../../../data/firebase/firebaseConfig'),
  getFirebaseAuth: jest.fn(),
  getFirebaseDb: jest.fn(() => ({})),
}));

jest.mock('firebase/auth', () => ({
  ...jest.requireActual('firebase/auth'),
  EmailAuthProvider: { credential: jest.fn((email: string, pw: string) => ({ email, pw })) },
  GoogleAuthProvider: Object.assign(
    jest.fn(() => ({ setCustomParameters: jest.fn() })),
    { credential: jest.fn((token: string) => ({ token })) }
  ),
  deleteUser: jest.fn(),
  reauthenticateWithCredential: jest.fn(),
  reauthenticateWithPopup: jest.fn(),
}));

describe('reauthenticateAndDeleteCurrentUser (SEC-04)', () => {
  const originalOs = Platform.OS;

  beforeEach(() => {
    jest.clearAllMocks();
    persistentStorage.clear();
    __resetAuthRateLimiterForTests();
    (Platform as { OS: string }).OS = originalOs;
  });

  afterAll(() => {
    (Platform as { OS: string }).OS = originalOs;
  });

  it('rejects when there is no active Firebase user', async () => {
    (getFirebaseAuth as jest.Mock).mockReturnValue({ currentUser: null });

    await expect(
      reauthenticateAndDeleteCurrentUser({ currentPassword: 'secret' })
    ).rejects.toThrow('Inicia sesión de nuevo para eliminar tu cuenta.');
  });

  it('reauthenticates password user, deletes cloud data BEFORE deleteUser, and runs cleanup callbacks', async () => {
    const callOrder: string[] = [];
    const firebaseUser = {
      uid: 'uid_pw_1',
      email: 'persona@bflow.app',
      providerData: [{ providerId: 'password' }],
    };
    (getFirebaseAuth as jest.Mock).mockReturnValue({ currentUser: firebaseUser });
    (reauthenticateWithCredential as jest.Mock).mockImplementation(async () => {
      callOrder.push('reauth');
    });
    const deleteCloudData = jest.fn(async (uid: string) => {
      expect(uid).toBe('uid_pw_1');
      callOrder.push('firestore');
    });
    (deleteUser as jest.Mock).mockImplementation(async () => {
      callOrder.push('deleteUser');
    });
    const cleanup = jest.fn(() => {
      callOrder.push('cleanup');
    });
    const unregister = registerSignOutCleanup(cleanup);

    try {
      await reauthenticateAndDeleteCurrentUser({
        currentPassword: 'Password#2026',
        deleteCloudData,
      });
    } finally {
      unregister();
    }

    expect(EmailAuthProvider.credential).toHaveBeenCalledWith('persona@bflow.app', 'Password#2026');
    expect(callOrder).toEqual(['reauth', 'firestore', 'deleteUser', 'cleanup']);
  });

  it('requires currentPassword for password accounts', async () => {
    (getFirebaseAuth as jest.Mock).mockReturnValue({
      currentUser: {
        uid: 'uid_pw_2',
        email: 'persona@bflow.app',
        providerData: [{ providerId: 'password' }],
      },
    });

    await expect(reauthenticateAndDeleteCurrentUser({})).rejects.toThrow(
      'Escribe tu contraseña actual para confirmar la eliminación.'
    );
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('locks out after 5 wrong password attempts under authRateLimiter', async () => {
    (getFirebaseAuth as jest.Mock).mockReturnValue({
      currentUser: {
        uid: 'uid_pw_3',
        email: 'persona@bflow.app',
        providerData: [{ providerId: 'password' }],
      },
    });
    (reauthenticateWithCredential as jest.Mock).mockRejectedValue(
      new Error('Firebase: Error (auth/wrong-password).')
    );

    for (let i = 0; i < MAX_FAILED_PASSWORD_ATTEMPTS - 1; i += 1) {
      await expect(
        reauthenticateAndDeleteCurrentUser({ currentPassword: 'wrong' })
      ).rejects.toThrow('La contraseña actual no es correcta.');
    }

    let finalError: unknown;
    try {
      await reauthenticateAndDeleteCurrentUser({ currentPassword: 'wrong' });
    } catch (err) {
      finalError = err;
    }
    expect(isAuthLockoutError(finalError)).toBe(true);
    expect(reauthenticateWithCredential).toHaveBeenCalledTimes(MAX_FAILED_PASSWORD_ATTEMPTS);

    // Locked out: subsequent attempt does not even call Firebase.
    await expect(
      reauthenticateAndDeleteCurrentUser({ currentPassword: 'Password#2026' })
    ).rejects.toThrow('Demasiados intentos fallidos.');
    expect(reauthenticateWithCredential).toHaveBeenCalledTimes(MAX_FAILED_PASSWORD_ATTEMPTS);
  });

  it('aborts before deleteUser if deleteCloudData fails', async () => {
    (getFirebaseAuth as jest.Mock).mockReturnValue({
      currentUser: {
        uid: 'uid_pw_4',
        email: 'persona@bflow.app',
        providerData: [{ providerId: 'password' }],
      },
    });
    (reauthenticateWithCredential as jest.Mock).mockResolvedValue({});
    const deleteCloudData = jest.fn().mockRejectedValue(new Error('permission-denied'));

    await expect(
      reauthenticateAndDeleteCurrentUser({
        currentPassword: 'Password#2026',
        deleteCloudData,
      })
    ).rejects.toThrow('permission-denied');
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('reauthenticates Google user with googleIdToken when provided', async () => {
    const firebaseUser = {
      uid: 'uid_g_1',
      email: 'g@bflow.app',
      providerData: [{ providerId: 'google.com' }],
    };
    (getFirebaseAuth as jest.Mock).mockReturnValue({ currentUser: firebaseUser });
    (reauthenticateWithCredential as jest.Mock).mockResolvedValue({});
    (deleteUser as jest.Mock).mockResolvedValue(undefined);
    const deleteCloudData = jest.fn().mockResolvedValue(undefined);

    await reauthenticateAndDeleteCurrentUser({
      googleIdToken: 'id_tok_123',
      deleteCloudData,
    });

    expect(GoogleAuthProvider.credential).toHaveBeenCalledWith('id_tok_123');
    expect(reauthenticateWithCredential).toHaveBeenCalledTimes(1);
    expect(deleteCloudData).toHaveBeenCalledWith('uid_g_1');
    expect(deleteUser).toHaveBeenCalledWith(firebaseUser);
  });

  it('reauthenticates Google user via popup on Web when no idToken is passed', async () => {
    (Platform as { OS: string }).OS = 'web';
    const firebaseUser = {
      uid: 'uid_g_web',
      email: 'g@bflow.app',
      providerData: [{ providerId: 'google.com' }],
    };
    (getFirebaseAuth as jest.Mock).mockReturnValue({ currentUser: firebaseUser });
    (reauthenticateWithPopup as jest.Mock).mockResolvedValue({});
    (deleteUser as jest.Mock).mockResolvedValue(undefined);
    const deleteCloudData = jest.fn().mockResolvedValue(undefined);

    await reauthenticateAndDeleteCurrentUser({ deleteCloudData });

    expect(reauthenticateWithPopup).toHaveBeenCalledTimes(1);
    expect(deleteCloudData).toHaveBeenCalledWith('uid_g_web');
    expect(deleteUser).toHaveBeenCalledWith(firebaseUser);
  });

  it('rejects Google deletion on native when no googleIdToken is provided', async () => {
    (Platform as { OS: string }).OS = 'ios';
    (getFirebaseAuth as jest.Mock).mockReturnValue({
      currentUser: {
        uid: 'uid_g_ios',
        email: 'g@bflow.app',
        providerData: [{ providerId: 'google.com' }],
      },
    });

    await expect(reauthenticateAndDeleteCurrentUser({})).rejects.toThrow(
      'Para eliminar tu cuenta de Google desde este dispositivo'
    );
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('maps auth/popup-closed-by-user in formatAuthError', () => {
    expect(
      formatAuthError(new Error('Firebase: Error (auth/popup-closed-by-user).'), 'fallback')
    ).toBe('Se canceló la verificación con Google. Inténtalo de nuevo.');
  });
});

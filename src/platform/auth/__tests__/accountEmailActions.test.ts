import {
  getIdToken,
  reauthenticateWithCredential,
  reload,
  sendEmailVerification,
  sendPasswordResetEmail,
  verifyBeforeUpdateEmail,
} from 'firebase/auth';
import { getFirebaseAuth } from '../../../data/firebase/firebaseConfig';
import { persistentStorage } from '../../storage/persistentStorageAdapter';
import {
  __resetAccountEmailActionsForTests,
  hasPendingEmailChange,
  refreshAccountIdentity,
  requestEmailChange,
  sendPasswordResetLink,
  sendVerificationEmail,
} from '../accountEmailActions';
import {
  loadPersistedSession,
  savePersistedSession,
  signOutCurrentUser,
  type BFlowAuthUser,
} from '../authAdapter';
import {
  AUTH_COOLDOWN_MS,
  getAuthAttemptStatus,
  getCooldownRemainingMs,
  isAuthLockoutError,
} from '../authRateLimiter';

jest.mock('../../../data/firebase/firebaseConfig', () => ({
  ...jest.requireActual('../../../data/firebase/firebaseConfig'),
  getFirebaseAuth: jest.fn(),
}));

jest.mock('firebase/auth', () => ({
  ...jest.requireActual('firebase/auth'),
  getIdToken: jest.fn(),
  reauthenticateWithCredential: jest.fn(),
  reload: jest.fn(),
  sendEmailVerification: jest.fn(),
  sendPasswordResetEmail: jest.fn(),
  verifyBeforeUpdateEmail: jest.fn(),
}));

interface FakeFirebaseUser {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  providerData: Array<{ providerId: string }>;
  metadata: { creationTime?: string };
}

interface FakeAuth {
  currentUser: FakeFirebaseUser | null;
  languageCode: string | null;
  authStateReady?: () => Promise<void>;
}

const NEW_ACCOUNT_CREATION_TIME = 'Sat, 14 Nov 2026 15:00:00 GMT';

function buildFirebaseUser(overrides: Partial<FakeFirebaseUser> = {}): FakeFirebaseUser {
  return {
    uid: 'uid_account_01',
    email: 'cuenta@correo.com',
    emailVerified: false,
    providerData: [{ providerId: 'password' }],
    metadata: { creationTime: NEW_ACCOUNT_CREATION_TIME },
    ...overrides,
  };
}

function useAuth(currentUser: FakeFirebaseUser | null): FakeAuth {
  const auth: FakeAuth = {
    currentUser,
    languageCode: null,
    authStateReady: jest.fn().mockResolvedValue(undefined),
  };
  (getFirebaseAuth as jest.Mock).mockReturnValue(auth);
  return auth;
}

const sessionUser: BFlowAuthUser = {
  uid: 'uid_account_01',
  email: 'cuenta@correo.com',
  displayName: 'Cuenta Nueva',
  authProvider: 'password',
  emailVerified: false,
  emailVerificationRequired: true,
  provider: 'firebase',
};

describe('accountEmailActions: correos de cuenta con Firebase Authentication (ADR 0025)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    persistentStorage.clear();
    __resetAccountEmailActionsForTests();
    (reauthenticateWithCredential as jest.Mock).mockResolvedValue({});
    (verifyBeforeUpdateEmail as jest.Mock).mockResolvedValue(undefined);
    (sendEmailVerification as jest.Mock).mockResolvedValue(undefined);
    (sendPasswordResetEmail as jest.Mock).mockResolvedValue(undefined);
    (reload as jest.Mock).mockResolvedValue(undefined);
    (getIdToken as jest.Mock).mockResolvedValue('token');
  });

  describe('sendPasswordResetLink', () => {
    it('asks Firebase for the reset email in Spanish, with the address normalized', async () => {
      const auth = useAuth(null);

      await sendPasswordResetLink('  Cuenta@Correo.com ');

      expect(sendPasswordResetEmail).toHaveBeenCalledWith(auth, 'cuenta@correo.com');
      expect(auth.languageCode).toBe('es');
    });

    it('rejects an address without @ before reaching Firebase', async () => {
      useAuth(null);

      await expect(sendPasswordResetLink('sin-arroba')).rejects.toThrow(
        'Escribe el correo electrónico de tu cuenta para enviarte el enlace.'
      );
      expect(sendPasswordResetEmail).not.toHaveBeenCalled();
    });

    it('resolves identically and starts cooldown when Firebase responds auth/user-not-found (SEC-06)', async () => {
      jest.useFakeTimers();
      useAuth(null);
      (sendPasswordResetEmail as jest.Mock).mockRejectedValueOnce(
        Object.assign(new Error('Firebase: Error (auth/user-not-found).'), {
          code: 'auth/user-not-found',
        })
      );

      await expect(sendPasswordResetLink('noexiste@correo.com')).resolves.toBeUndefined();
      expect(getCooldownRemainingMs('password_reset_email')).toBe(
        AUTH_COOLDOWN_MS.password_reset_email
      );

      await expect(sendPasswordResetLink('otro@correo.com')).rejects.toThrow(
        'Espera 1 min antes de volver a intentarlo.'
      );
      expect(sendPasswordResetEmail).toHaveBeenCalledTimes(1);
      jest.useRealTimers();
    });
  });

  describe('sendVerificationEmail', () => {
    it('sends the verification email to the signed-in account, in Spanish', async () => {
      const user = buildFirebaseUser();
      const auth = useAuth(user);

      await sendVerificationEmail();

      expect(sendEmailVerification).toHaveBeenCalledWith(user);
      expect(auth.languageCode).toBe('es');
    });

    it('needs a Firebase session', async () => {
      useAuth(null);

      await expect(sendVerificationEmail()).rejects.toThrow('Inicia sesión de nuevo para continuar.');
      expect(sendEmailVerification).not.toHaveBeenCalled();
    });
  });

  describe('requestEmailChange', () => {
    it('confirms the current password and asks Firebase to email the new address', async () => {
      const user = buildFirebaseUser();
      useAuth(user);

      await requestEmailChange(' Nuevo@Correo.com ', 'claveActual123');

      const [reauthUser, credential] = (reauthenticateWithCredential as jest.Mock).mock.calls[0];
      expect(reauthUser).toBe(user);
      expect(credential.providerId).toBe('password');
      expect(verifyBeforeUpdateEmail).toHaveBeenCalledWith(user, 'nuevo@correo.com');
      // The account keeps its email until the link is opened
      expect(user.email).toBe('cuenta@correo.com');
      expect(hasPendingEmailChange()).toBe(true);
    });

    it('validates the input before talking to Firebase', async () => {
      useAuth(buildFirebaseUser());

      await expect(requestEmailChange('sin-arroba', 'clave')).rejects.toThrow(
        'Escribe el nuevo correo electrónico.'
      );
      await expect(requestEmailChange('nuevo@correo.com', '')).rejects.toThrow(
        'Escribe tu contraseña actual para confirmar el cambio.'
      );
      await expect(requestEmailChange('CUENTA@correo.com', 'clave')).rejects.toThrow(
        'Ese ya es el correo de tu cuenta.'
      );
      expect(reauthenticateWithCredential).not.toHaveBeenCalled();
      expect(hasPendingEmailChange()).toBe(false);
    });

    it('needs a Firebase session', async () => {
      useAuth(null);

      await expect(requestEmailChange('nuevo@correo.com', 'clave')).rejects.toThrow(
        'Inicia sesión de nuevo para continuar.'
      );
    });

    it('reports a wrong current password and sends nothing', async () => {
      useAuth(buildFirebaseUser());
      (reauthenticateWithCredential as jest.Mock).mockRejectedValue(
        Object.assign(new Error('Firebase: Error (auth/invalid-credential).'), {
          code: 'auth/invalid-credential',
        })
      );

      await expect(requestEmailChange('nuevo@correo.com', 'claveMala')).rejects.toThrow(
        'La contraseña actual no es correcta. Te quedan 4 intentos antes de un bloqueo de 15 min.'
      );
      expect(verifyBeforeUpdateEmail).not.toHaveBeenCalled();
      expect(hasPendingEmailChange()).toBe(false);
    });

    it('lets other Firebase errors through so the caller can translate them', async () => {
      useAuth(buildFirebaseUser());
      (reauthenticateWithCredential as jest.Mock).mockRejectedValue(
        new Error('Firebase: Error (auth/network-request-failed).')
      );

      await expect(requestEmailChange('nuevo@correo.com', 'clave')).rejects.toThrow(
        'auth/network-request-failed'
      );

      (reauthenticateWithCredential as jest.Mock).mockResolvedValue({});
      (verifyBeforeUpdateEmail as jest.Mock).mockRejectedValue(
        new Error('Firebase: Error (auth/email-already-in-use).')
      );
      await expect(requestEmailChange('nuevo@correo.com', 'clave')).rejects.toThrow(
        'auth/email-already-in-use'
      );
      expect(hasPendingEmailChange()).toBe(false);
    });
  });

  describe('refreshAccountIdentity', () => {
    it('reloads the account and stores the verified state once the link was opened', async () => {
      const user = buildFirebaseUser();
      useAuth(user);
      savePersistedSession(sessionUser);
      (reload as jest.Mock).mockImplementation(async (target: FakeFirebaseUser) => {
        target.emailVerified = true;
      });

      const refreshed = await refreshAccountIdentity();

      expect(reload).toHaveBeenCalledWith(user);
      expect(refreshed).toMatchObject({
        uid: 'uid_account_01',
        displayName: 'Cuenta Nueva',
        emailVerified: true,
        emailVerificationRequired: false,
      });
      expect(loadPersistedSession()?.emailVerified).toBe(true);
      // The token in use still said "unverified": it is renewed
      expect(getIdToken).toHaveBeenCalledWith(user, true);
    });

    it('keeps the account pending while the email is still unverified', async () => {
      useAuth(buildFirebaseUser());
      savePersistedSession(sessionUser);

      const refreshed = await refreshAccountIdentity();

      expect(refreshed).toMatchObject({ emailVerified: false, emailVerificationRequired: true });
      expect(getIdToken).not.toHaveBeenCalled();
    });

    it('still reports the verified state when the token renewal fails', async () => {
      useAuth(buildFirebaseUser({ emailVerified: true }));
      savePersistedSession(sessionUser);
      (getIdToken as jest.Mock).mockRejectedValue(new Error('offline'));

      await expect(refreshAccountIdentity()).resolves.toMatchObject({ emailVerified: true });
    });

    it('adopts the new email and clears the pending change once it was confirmed', async () => {
      const user = buildFirebaseUser({ emailVerified: true });
      useAuth(user);
      savePersistedSession({ ...sessionUser, emailVerified: true, emailVerificationRequired: false });

      await requestEmailChange('nuevo@correo.com', 'claveActual123');
      expect(hasPendingEmailChange()).toBe(true);

      (reload as jest.Mock).mockImplementation(async (target: FakeFirebaseUser) => {
        target.email = 'nuevo@correo.com';
      });
      const refreshed = await refreshAccountIdentity();

      expect(refreshed?.email).toBe('nuevo@correo.com');
      expect(loadPersistedSession()?.email).toBe('nuevo@correo.com');
      expect(hasPendingEmailChange()).toBe(false);
    });

    it('returns null without a Firebase session or when the saved session is another account', async () => {
      useAuth(null);
      expect(await refreshAccountIdentity()).toBeNull();
      expect(reload).not.toHaveBeenCalled();

      useAuth(buildFirebaseUser({ uid: 'uid_other' }));
      savePersistedSession(sessionUser);
      expect(await refreshAccountIdentity()).toBeNull();
      expect(loadPersistedSession()?.uid).toBe('uid_account_01');
    });

    it('works when the Auth instance has no authStateReady', async () => {
      const auth = useAuth(buildFirebaseUser());
      delete auth.authStateReady;
      savePersistedSession(sessionUser);

      await expect(refreshAccountIdentity()).resolves.toMatchObject({ uid: 'uid_account_01' });
    });

    it('lets the revoked-session error through after an email or password change', async () => {
      useAuth(buildFirebaseUser());
      savePersistedSession(sessionUser);
      (reload as jest.Mock).mockRejectedValue(
        new Error('Firebase: Error (auth/user-token-expired).')
      );

      await expect(refreshAccountIdentity()).rejects.toThrow('auth/user-token-expired');
    });
  });

  describe('usage limits (ADR 0026)', () => {
    const wrongPassword = () =>
      Object.assign(new Error('Firebase: Error (auth/invalid-credential).'), {
        code: 'auth/invalid-credential',
      });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('does not send a second reset link until 60 s have passed', async () => {
      jest.useFakeTimers();
      useAuth(null);

      await sendPasswordResetLink('cuenta@correo.com');
      expect(getCooldownRemainingMs('password_reset_email')).toBe(
        AUTH_COOLDOWN_MS.password_reset_email
      );

      jest.advanceTimersByTime(18_000);
      await expect(sendPasswordResetLink('otra@correo.com')).rejects.toThrow(
        'Espera 42 s antes de volver a intentarlo.'
      );
      expect(sendPasswordResetEmail).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(42_000);
      await sendPasswordResetLink('otra@correo.com');
      expect(sendPasswordResetEmail).toHaveBeenCalledTimes(2);
    });

    it('does not start the wait when Firebase could not send the reset link', async () => {
      useAuth(null);
      (sendPasswordResetEmail as jest.Mock).mockRejectedValueOnce(
        new Error('Firebase: Error (auth/network-request-failed).')
      );

      await expect(sendPasswordResetLink('cuenta@correo.com')).rejects.toThrow(
        'auth/network-request-failed'
      );
      expect(getCooldownRemainingMs('password_reset_email')).toBe(0);
      await sendPasswordResetLink('cuenta@correo.com');
      expect(sendPasswordResetEmail).toHaveBeenCalledTimes(2);
    });

    it('does not resend the verification email until 60 s have passed', async () => {
      jest.useFakeTimers();
      useAuth(buildFirebaseUser());

      await sendVerificationEmail();
      await expect(sendVerificationEmail()).rejects.toThrow(
        'Espera 1 min antes de volver a intentarlo.'
      );
      expect(sendEmailVerification).toHaveBeenCalledTimes(1);
      // The reset link has its own wait.
      await sendPasswordResetLink('cuenta@correo.com');

      jest.advanceTimersByTime(60_000);
      await sendVerificationEmail();
      expect(sendEmailVerification).toHaveBeenCalledTimes(2);
    });

    it('locks the email change for 15 minutes on the fifth wrong current password', async () => {
      useAuth(buildFirebaseUser());
      (reauthenticateWithCredential as jest.Mock).mockImplementation(() =>
        Promise.reject(wrongPassword())
      );
      const attempt = () =>
        requestEmailChange('nuevo@correo.com', 'claveMala').catch((err: unknown) => err);

      const messages: string[] = [];
      for (let index = 0; index < 4; index += 1) {
        messages.push(((await attempt()) as Error).message);
      }
      expect(messages[0]).toBe(
        'La contraseña actual no es correcta. Te quedan 4 intentos antes de un bloqueo de 15 min.'
      );
      expect(messages[3]).toBe(
        'La contraseña actual no es correcta. Te queda 1 intento antes de un bloqueo de 15 min.'
      );

      const fifth = await attempt();
      expect(isAuthLockoutError(fifth)).toBe(true);
      expect((fifth as Error).message).toContain('Podrás intentarlo de nuevo en 15 min');

      // Locked: the right password is not even sent to Firebase.
      (reauthenticateWithCredential as jest.Mock).mockClear();
      (reauthenticateWithCredential as jest.Mock).mockResolvedValue({});
      expect(isAuthLockoutError(await attempt())).toBe(true);
      expect(reauthenticateWithCredential).not.toHaveBeenCalled();
      expect(verifyBeforeUpdateEmail).not.toHaveBeenCalled();
      // Signing in has its own count.
      expect(getAuthAttemptStatus('login_password').isLocked).toBe(false);
    });

    it('starts the count again once the current password is right', async () => {
      useAuth(buildFirebaseUser());
      (reauthenticateWithCredential as jest.Mock).mockRejectedValueOnce(wrongPassword());
      await expect(requestEmailChange('nuevo@correo.com', 'claveMala')).rejects.toThrow(
        /Te quedan 4 intentos/
      );

      await requestEmailChange('nuevo@correo.com', 'claveBuena');

      expect(getAuthAttemptStatus('reauth_email_change').remainingAttempts).toBe(5);
      expect(hasPendingEmailChange()).toBe(true);
    });

    it('enforces a 60 s cooldown between email change requests (SEC-06)', async () => {
      jest.useFakeTimers();
      useAuth(buildFirebaseUser());

      await requestEmailChange('nuevo@correo.com', 'claveActual123');
      expect(getCooldownRemainingMs('email_change_email')).toBe(
        AUTH_COOLDOWN_MS.email_change_email
      );

      jest.advanceTimersByTime(15_000);
      await expect(requestEmailChange('otro@correo.com', 'claveActual123')).rejects.toThrow(
        'Espera 45 s antes de volver a intentarlo.'
      );
      expect(reauthenticateWithCredential).toHaveBeenCalledTimes(1);
      expect(verifyBeforeUpdateEmail).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(45_000);
      await requestEmailChange('otro@correo.com', 'claveActual123');
      expect(verifyBeforeUpdateEmail).toHaveBeenCalledTimes(2);
    });

    it('does not start email_change_email cooldown when reauth or verifyBeforeUpdateEmail fails', async () => {
      useAuth(buildFirebaseUser());
      (reauthenticateWithCredential as jest.Mock).mockRejectedValueOnce(
        new Error('Firebase: Error (auth/network-request-failed).')
      );

      await expect(requestEmailChange('nuevo@correo.com', 'clave')).rejects.toThrow(
        'auth/network-request-failed'
      );
      expect(getCooldownRemainingMs('email_change_email')).toBe(0);

      (reauthenticateWithCredential as jest.Mock).mockResolvedValueOnce({});
      (verifyBeforeUpdateEmail as jest.Mock).mockRejectedValueOnce(
        new Error('Firebase: Error (auth/email-already-in-use).')
      );
      await expect(requestEmailChange('nuevo@correo.com', 'clave')).rejects.toThrow(
        'auth/email-already-in-use'
      );
      expect(getCooldownRemainingMs('email_change_email')).toBe(0);
    });
  });

  it('SEC-05: clears pendingEmailChange when signOutCurrentUser is called', async () => {
    const user = buildFirebaseUser({ emailVerified: true });
    useAuth(user);
    savePersistedSession({ ...sessionUser, emailVerified: true, emailVerificationRequired: false });

    await requestEmailChange('nuevo@correo.com', 'claveActual123');
    expect(hasPendingEmailChange()).toBe(true);

    await signOutCurrentUser();
    expect(hasPendingEmailChange()).toBe(false);
  });
});

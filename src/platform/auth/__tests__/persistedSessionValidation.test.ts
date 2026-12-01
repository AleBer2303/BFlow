import { persistentStorage } from '../../storage/persistentStorageAdapter';
import { loadPersistedSession } from '../authAdapter';

const SESSION_STORAGE_KEY = 'bflow.auth.session.v1';

describe('loadPersistedSession (SEC-11 Zod + photoUrl sanitization)', () => {
  beforeEach(() => {
    persistentStorage.removeItem(SESSION_STORAGE_KEY);
  });

  afterAll(() => {
    persistentStorage.removeItem(SESSION_STORAGE_KEY);
  });

  it('loads a valid persisted session and strips unexpected fields', () => {
    persistentStorage.setItem(SESSION_STORAGE_KEY, {
      uid: 'uid_valid_1',
      email: 'usuario@bflow.example',
      displayName: 'Ana',
      photoUrl: 'https://lh3.googleusercontent.com/a/avatar=s96-c',
      provider: 'firebase',
      authProvider: 'google.com',
      injectedExtra: 'should-not-survive',
    });

    const loaded = loadPersistedSession();
    expect(loaded).toEqual({
      uid: 'uid_valid_1',
      email: 'usuario@bflow.example',
      displayName: 'Ana',
      photoUrl: 'https://lh3.googleusercontent.com/a/avatar=s96-c',
      provider: 'firebase',
      authProvider: 'google.com',
    });
    expect((loaded as unknown as Record<string, unknown>).injectedExtra).toBeUndefined();
  });

  it('sanitizes unsafe photoUrl values without discarding a valid session', () => {
    persistentStorage.setItem(SESSION_STORAGE_KEY, {
      uid: 'uid_valid_2',
      email: 'usuario@bflow.example',
      displayName: 'Carlos',
      photoUrl: 'https://example.com/a"b).jpg',
      provider: 'firebase',
    });

    const loaded = loadPersistedSession();
    expect(loaded).toEqual({
      uid: 'uid_valid_2',
      email: 'usuario@bflow.example',
      displayName: 'Carlos',
      provider: 'firebase',
    });
    expect(loaded?.photoUrl).toBeUndefined();
  });

  it('rejects and purges malformed session payloads (empty uid or invalid provider)', () => {
    persistentStorage.setItem(SESSION_STORAGE_KEY, {
      uid: '   ',
      provider: 'firebase',
    });
    expect(loadPersistedSession()).toBeNull();
    expect(persistentStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();

    persistentStorage.setItem(SESSION_STORAGE_KEY, {
      uid: 'uid_bad_provider',
      provider: 'attacker-provider',
    });
    expect(loadPersistedSession()).toBeNull();
    expect(persistentStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });
});

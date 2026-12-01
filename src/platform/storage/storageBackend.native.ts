/**
 * src/platform/storage/storageBackend.native.ts
 *
 * Hybrid synchronous native storage backend for iOS and Android
 * (Mode A Expo Go and Mode B `.ipa` / `.apk` — ADR 0015 & ADR 0016):
 *
 * 1. Hardware-backed `expo-secure-store` (iOS Keychain / Android Keystore)
 *    for the 256-bit generated device secret token (`bflow.security.device_token.v1`)
 *    and active session keys (`bflow.auth.session.v1`, `firebase:authUser:...`).
 * 2. `expo-sqlite/kv-store` for larger encrypted payloads such as the user's
 *    budget account cache (`bflow.account.cache.v2.<uid>`), which are encrypted
 *    with AES-256-CTR + HMAC-SHA256 before reaching this backend.
 *
 * Fail-closed (ADR 0027): the device secret token is the only value that reaches this backend
 * in plain text, so it is never written to SQLite. If the Keychain/Keystore rejects the write,
 * the token lives in memory until the app closes. Session keys are already ciphertext and may
 * still fall back to SQLite, which does not hold the key that decrypts them.
 */

import * as SecureStore from 'expo-secure-store';
import { getOptionalSqliteKvStore, type OptionalSqliteKvStore } from './sqliteKvStore';

export interface RawStorageBackend {
  readonly isTokenTabScoped?: boolean;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  clear(): void;
}

const memoryFallbackStore = new Map<string, string>();

function getSyncSqliteStore(): OptionalSqliteKvStore | null {
  const store = getOptionalSqliteKvStore();
  return store && typeof store.getItemSync === 'function' ? store : null;
}

function readFallbackKv(key: string): string | null {
  const sqlite = getSyncSqliteStore();
  if (sqlite) {
    return sqlite.getItemSync(key);
  }
  return memoryFallbackStore.get(key) ?? null;
}

function writeFallbackKv(key: string, value: string): void {
  const sqlite = getSyncSqliteStore();
  if (sqlite) {
    sqlite.setItemSync(key, value);
    return;
  }
  memoryFallbackStore.set(key, value);
}

function removeFallbackKv(key: string): void {
  const sqlite = getSyncSqliteStore();
  if (sqlite) {
    sqlite.removeItemSync(key);
    return;
  }
  memoryFallbackStore.delete(key);
}

function clearFallbackKv(): void {
  const sqlite = getSyncSqliteStore();
  if (sqlite) {
    sqlite.clearSync();
    return;
  }
  memoryFallbackStore.clear();
}

const DEVICE_SECRET_TOKEN_KEY = 'bflow.security.device_token.v1';
const SECURE_STORE_MAX_SAFE_BYTES = 1800;

const SECURE_STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

const LEGACY_SECURE_STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

const migratedLegacyKeys = new Set<string>();
const secureStoreGeneration = new Map<string, number>();
const secureStoreQueue = new Map<string, Promise<void>>();

function bumpSecureStoreGeneration(safeKey: string): number {
  const nextGen = (secureStoreGeneration.get(safeKey) ?? 0) + 1;
  secureStoreGeneration.set(safeKey, nextGen);
  return nextGen;
}

function writeSecureStoreValue(safeKey: string, value: string): void {
  const gen = bumpSecureStoreGeneration(safeKey);
  SecureStore.setItem(safeKey, value, SECURE_STORE_OPTIONS);
  const pending = secureStoreQueue.get(safeKey);
  if (pending) {
    const chained = pending
      .catch(() => undefined)
      .then(() => {
        if (secureStoreGeneration.get(safeKey) !== gen) {
          return;
        }
        try {
          SecureStore.setItem(safeKey, value, SECURE_STORE_OPTIONS);
        } catch {
          // Ignore best-effort post-delete re-write failure
        }
      });
    secureStoreQueue.set(safeKey, chained);
  }
}

function readSecureStoreWithLegacyFallback(safeKey: string): string | null {
  const current = SecureStore.getItem(safeKey, SECURE_STORE_OPTIONS);
  if (current !== null && current.length > 0) {
    return current;
  }
  if (!migratedLegacyKeys.has(safeKey)) {
    migratedLegacyKeys.add(safeKey);
    const legacy = SecureStore.getItem(safeKey, LEGACY_SECURE_STORE_OPTIONS);
    if (legacy !== null && legacy.length > 0) {
      try {
        writeSecureStoreValue(safeKey, legacy);
      } catch {
        // Ignore migration write error; caller still receives legacy value
      }
      return legacy;
    }
  }
  return null;
}

export async function __waitForSecureStoreQueueForTests(): Promise<void> {
  await Promise.all(Array.from(secureStoreQueue.values()));
}

function isDirectSecureStoreSessionKey(key: string): boolean {
  return (
    key === DEVICE_SECRET_TOKEN_KEY ||
    key === 'bflow.auth.session.v1' ||
    key.startsWith('firebase:authUser:') ||
    key.startsWith('firebase_authUser_')
  );
}

function toSecureStoreKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9._-]/g, '_');
}

const DEVICE_SECRET_TOKEN_SECURE_KEY = toSecureStoreKey(DEVICE_SECRET_TOKEN_KEY);

/** Token vigente cuando el Keychain/Keystore no aceptó guardarlo; se pierde al cerrar la app. */
let volatileDeviceSecretToken: string | null = null;

function writeDeviceSecretToken(token: string): void {
  try {
    writeSecureStoreValue(DEVICE_SECRET_TOKEN_SECURE_KEY, token);
    volatileDeviceSecretToken = null;
  } catch {
    volatileDeviceSecretToken = token;
  }
  purgePlaintextDeviceSecretToken();
}

/** Borra el token que versiones anteriores dejaban en SQLite cuando fallaba SecureStore. */
function purgePlaintextDeviceSecretToken(): void {
  try {
    removeFallbackKv(DEVICE_SECRET_TOKEN_KEY);
  } catch {
    // Ignore fallback I/O error
  }
}

function readDeviceSecretToken(): string | null {
  if (volatileDeviceSecretToken !== null) {
    return volatileDeviceSecretToken;
  }
  try {
    const secureToken = readSecureStoreWithLegacyFallback(DEVICE_SECRET_TOKEN_SECURE_KEY);
    if (secureToken !== null && secureToken.length > 0) {
      return secureToken;
    }
  } catch {
    // Keychain/Keystore unavailable: look for a legacy copy below
  }
  return migrateLegacyPlaintextDeviceSecretToken();
}

function migrateLegacyPlaintextDeviceSecretToken(): string | null {
  let legacyToken: string | null = null;
  try {
    legacyToken = readFallbackKv(DEVICE_SECRET_TOKEN_KEY);
  } catch {
    return null;
  }
  if (legacyToken === null || legacyToken.length === 0) {
    return null;
  }
  writeDeviceSecretToken(legacyToken);
  return legacyToken;
}

const trackedSecureStoreKeys = new Set<string>([
  toSecureStoreKey(DEVICE_SECRET_TOKEN_KEY),
  toSecureStoreKey('bflow.auth.session.v1'),
]);

function deleteFromSecureStoreSyncAndAsync(rawKey: string): void {
  const safeKey = toSecureStoreKey(rawKey);
  const gen = bumpSecureStoreGeneration(safeKey);
  try {
    // Synchronous tombstone so immediate subsequent `getItem` returns null
    SecureStore.setItem(safeKey, '', SECURE_STORE_OPTIONS);
  } catch {
    // Ignore if Keychain/Keystore is unavailable
  }
  const previous = secureStoreQueue.get(safeKey) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      if (secureStoreGeneration.get(safeKey) !== gen) {
        return;
      }
      try {
        await SecureStore.deleteItemAsync(safeKey, SECURE_STORE_OPTIONS);
      } catch {
        // Ignore async deletion error
      }
    });
  secureStoreQueue.set(safeKey, next);
}

export const storageBackend: RawStorageBackend = {
  getItem(key: string): string | null {
    if (key === DEVICE_SECRET_TOKEN_KEY) {
      return readDeviceSecretToken();
    }

    if (isDirectSecureStoreSessionKey(key)) {
      const safeKey = toSecureStoreKey(key);
      trackedSecureStoreKeys.add(safeKey);
      try {
        const secureVal = readSecureStoreWithLegacyFallback(safeKey);
        if (secureVal !== null && secureVal.length > 0) {
          return secureVal;
        }
      } catch {
        // Fallback to SQLite if SecureStore throws
      }

      // Check SQLite (or in-memory fallback) and migrate to SecureStore if small enough
      try {
        const fallbackVal = readFallbackKv(key);
        if (fallbackVal !== null && fallbackVal.length > 0) {
          if (fallbackVal.length <= SECURE_STORE_MAX_SAFE_BYTES) {
            try {
              writeSecureStoreValue(safeKey, fallbackVal);
              removeFallbackKv(key);
            } catch {
              // Keep in fallback store if SecureStore write fails
            }
          }
          return fallbackVal;
        }
      } catch {
        return null;
      }
      return null;
    }

    try {
      return readFallbackKv(key);
    } catch {
      return null;
    }
  },

  setItem(key: string, value: string): void {
    if (key === DEVICE_SECRET_TOKEN_KEY) {
      writeDeviceSecretToken(value);
      return;
    }

    if (isDirectSecureStoreSessionKey(key) && value.length <= SECURE_STORE_MAX_SAFE_BYTES) {
      const safeKey = toSecureStoreKey(key);
      trackedSecureStoreKeys.add(safeKey);
      try {
        writeSecureStoreValue(safeKey, value);
        try {
          removeFallbackKv(key);
        } catch {
          // Ignore cleanup error
        }
        return;
      } catch {
        // Session keys are ciphertext: SQLite/memory is an acceptable fallback for them
      }
    }

    try {
      writeFallbackKv(key, value);
    } catch {
      // Ignore fallback I/O error
    }
  },

  removeItem(key: string): void {
    if (key === DEVICE_SECRET_TOKEN_KEY) {
      volatileDeviceSecretToken = null;
    }
    if (isDirectSecureStoreSessionKey(key)) {
      deleteFromSecureStoreSyncAndAsync(key);
    }
    try {
      removeFallbackKv(key);
    } catch {
      // Ignore fallback I/O error
    }
  },

  clear(): void {
    volatileDeviceSecretToken = null;
    for (const safeKey of trackedSecureStoreKeys) {
      deleteFromSecureStoreSyncAndAsync(safeKey);
    }
    try {
      clearFallbackKv();
    } catch {
      // Ignore fallback I/O error
    }
  },
};

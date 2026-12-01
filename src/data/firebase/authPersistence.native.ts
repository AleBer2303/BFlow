/**
 * src/data/firebase/authPersistence.native.ts
 *
 * Resolves the Firebase Auth `Persistence` strategy for iOS and Android
 * (Mode A Expo Go and Mode B `.ipa` / `.apk` — ADR 0015 & ADR 0016):
 * - Stores the active Firebase Auth session token directly in `expo-secure-store`
 *   (iOS Keychain / Android Keystore) encrypted with AES-256-CTR + HMAC-SHA256,
 *   with automatic fallback to encrypted `expo-sqlite/kv-store` if a payload exceeds
 *   the 1,800-byte Keychain/Keystore threshold.
 * - Wrapped in Firebase Auth's `getReactNativePersistence`.
 * - Falls back to `inMemoryPersistence` if `getReactNativePersistence` is unavailable.
 */

import * as SecureStore from 'expo-secure-store';
import * as FirebaseAuthModule from 'firebase/auth';
import { inMemoryPersistence, type Persistence } from 'firebase/auth';
import {
  decryptRawStringFromStorage,
  encryptRawStringForStorage,
} from '../../platform/storage/persistentStorageAdapter';
import { getOptionalSqliteKvStore } from '../../platform/storage/sqliteKvStore';
import {
  isEncryptedStoragePayload,
  isLegacyEncryptedStoragePayload,
} from '../../platform/storage/storageCipher';

export interface FirebaseReactNativeAsyncStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

const SECURE_STORE_MAX_SAFE_BYTES = 1800;

const SECURE_STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

const LEGACY_SECURE_STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

const migratedLegacyKeys = new Set<string>();
const keyOperationQueue = new Map<string, Promise<unknown>>();

function enqueueSecureStoreOp<T>(safeKey: string, op: () => Promise<T>): Promise<T> {
  const previous = keyOperationQueue.get(safeKey) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(op);
  keyOperationQueue.set(safeKey, next);
  return next;
}

function toSecureStoreKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9._-]/g, '_');
}

function createMemoryAsyncStorage(): FirebaseReactNativeAsyncStorage {
  const memory = new Map<string, string>();
  return {
    async getItem(key: string): Promise<string | null> {
      return memory.get(key) ?? null;
    },
    async setItem(key: string, value: string): Promise<void> {
      memory.set(key, value);
    },
    async removeItem(key: string): Promise<void> {
      memory.delete(key);
    },
  };
}

function createLazySqliteOrMemoryFallback(): FirebaseReactNativeAsyncStorage {
  const memoryFallback = createMemoryAsyncStorage();
  const resolveStore = (): FirebaseReactNativeAsyncStorage => {
    const sqlite = getOptionalSqliteKvStore();
    return sqlite && typeof sqlite.getItem === 'function' ? sqlite : memoryFallback;
  };
  return {
    getItem: (key) => resolveStore().getItem(key),
    setItem: (key, value) => resolveStore().setItem(key, value),
    removeItem: (key) => resolveStore().removeItem(key),
  };
}

async function readSecureItemWithLegacyFallback(safeKey: string): Promise<string | null> {
  try {
    const current = await SecureStore.getItemAsync(safeKey, SECURE_STORE_OPTIONS);
    if (current) {
      return current;
    }
  } catch {
    // Fall through to legacy fallback or SQLite
  }

  if (!migratedLegacyKeys.has(safeKey)) {
    migratedLegacyKeys.add(safeKey);
    try {
      const legacy = await SecureStore.getItemAsync(safeKey, LEGACY_SECURE_STORE_OPTIONS);
      if (legacy) {
        try {
          await SecureStore.setItemAsync(safeKey, legacy, SECURE_STORE_OPTIONS);
        } catch {
          // Ignore migration write error
        }
        return legacy;
      }
    } catch {
      // Ignore legacy read error
    }
  }
  return null;
}

export function createEncryptedNativeAuthStorage(
  fallbackKvStore: FirebaseReactNativeAsyncStorage = createLazySqliteOrMemoryFallback()
): FirebaseReactNativeAsyncStorage {
  const removeUnlocked = async (key: string): Promise<void> => {
    const safeKey = toSecureStoreKey(key);
    try {
      await SecureStore.deleteItemAsync(safeKey, SECURE_STORE_OPTIONS);
    } catch {
      // Ignore SecureStore delete error
    }
    try {
      await fallbackKvStore.removeItem(key);
    } catch {
      // Ignore SQLite delete error
    }
  };

  const writeEncryptedUnlocked = async (key: string, plainText: string): Promise<void> => {
    const safeKey = toSecureStoreKey(key);
    const encrypted = encryptRawStringForStorage(plainText, key);
    if (encrypted.length <= SECURE_STORE_MAX_SAFE_BYTES) {
      try {
        await SecureStore.setItemAsync(safeKey, encrypted, SECURE_STORE_OPTIONS);
        try {
          await fallbackKvStore.removeItem(key);
        } catch {
          // Ignore cleanup error
        }
        return;
      } catch {
        // Fall through to SQLite kv-store if SecureStore fails
      }
    }
    await fallbackKvStore.setItem(key, encrypted);
  };

  return {
    getItem(key: string): Promise<string | null> {
      const safeKey = toSecureStoreKey(key);
      return enqueueSecureStoreOp(safeKey, async () => {
        let raw: string | null = await readSecureItemWithLegacyFallback(safeKey);

        if (!raw) {
          try {
            raw = await fallbackKvStore.getItem(key);
          } catch {
            raw = null;
          }
        }

        if (!raw) {
          return null;
        }

        if (isEncryptedStoragePayload(raw)) {
          const decrypted = decryptRawStringFromStorage(raw, key);
          if (decrypted === null) {
            await removeUnlocked(key);
            return null;
          }
          if (isLegacyEncryptedStoragePayload(raw)) {
            try {
              await writeEncryptedUnlocked(key, decrypted);
            } catch {
              // Ignore v1 -> v2 migration write error
            }
          }
          return decrypted;
        }

        // Legacy plaintext Firebase Auth token -> encrypt (v2) and migrate to SecureStore
        try {
          await writeEncryptedUnlocked(key, raw);
        } catch {
          // Ignore migration error
        }
        return raw;
      });
    },

    setItem(key: string, value: string): Promise<void> {
      const safeKey = toSecureStoreKey(key);
      return enqueueSecureStoreOp(safeKey, () => writeEncryptedUnlocked(key, value));
    },

    removeItem(key: string): Promise<void> {
      const safeKey = toSecureStoreKey(key);
      return enqueueSecureStoreOp(safeKey, () => removeUnlocked(key));
    },
  };
}

export const encryptedNativeAuthStorage: FirebaseReactNativeAsyncStorage =
  createEncryptedNativeAuthStorage();

type GetReactNativePersistenceFn = (
  storage: FirebaseReactNativeAsyncStorage
) => Persistence;

export function resolveFirebaseAuthPersistence(
  storage: FirebaseReactNativeAsyncStorage = encryptedNativeAuthStorage
): Persistence {
  const maybeGetReactNativePersistence = (
    FirebaseAuthModule as unknown as {
      getReactNativePersistence?: GetReactNativePersistenceFn;
    }
  ).getReactNativePersistence;

  if (typeof maybeGetReactNativePersistence === 'function') {
    return maybeGetReactNativePersistence(storage);
  }

  return inMemoryPersistence;
}

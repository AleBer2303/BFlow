/**
 * SEC-02: Verifica que en Web Firestore use memoryLocalCache() y nunca
 * persistentLocalCache() ni IndexedDB en claro.
 */

import { Platform } from 'react-native';

describe('getFirebaseDb (Web memoryLocalCache — SEC-02)', () => {
  const originalOS = Platform.OS;
  const originalIndexedDB = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalOS, configurable: true });
    if (originalIndexedDB) {
      Object.defineProperty(globalThis, 'indexedDB', originalIndexedDB);
    } else {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      delete (globalThis as any).indexedDB;
    }
    jest.resetModules();
  });

  it('uses memoryLocalCache() on Web even when indexedDB is available and never calls persistentLocalCache', () => {
    const fakeApp = { name: '[DEFAULT]', options: { projectId: 'demo-bflow' } };
    const fakeMemoryCache = { kind: 'memory' };
    const fakeDb = { type: 'firestore' };

    const mockInitializeFirestore = jest.fn(() => fakeDb);
    const mockGetFirestore = jest.fn(() => fakeDb);
    const mockMemoryLocalCache = jest.fn(() => fakeMemoryCache);
    const mockPersistentLocalCache = jest.fn();
    const mockPersistentMultipleTabManager = jest.fn();

    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    Object.defineProperty(globalThis, 'indexedDB', { value: {}, configurable: true });

    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const rn = require('react-native') as { Platform: { OS: string } };
      Object.defineProperty(rn.Platform, 'OS', { value: 'web', configurable: true });
      jest.doMock('../firebase/authPersistence', () => ({
        resolveFirebaseAuthPersistence: jest.fn(() => ({ type: 'LOCAL' })),
      }));
      jest.doMock('firebase/app', () => ({
        getApps: () => [fakeApp],
        getApp: () => fakeApp,
        initializeApp: jest.fn(() => fakeApp),
      }));
      jest.doMock('firebase/firestore', () => ({
        CACHE_SIZE_UNLIMITED: -1,
        initializeFirestore: mockInitializeFirestore,
        getFirestore: mockGetFirestore,
        memoryLocalCache: mockMemoryLocalCache,
        persistentLocalCache: mockPersistentLocalCache,
        persistentMultipleTabManager: mockPersistentMultipleTabManager,
      }));
      jest.doMock('../../platform/appCheck/installAppCheck', () => ({
        installAppCheck: jest.fn(() => ({ state: 'disabled', reason: 'no-firebase-project' })),
      }));

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { getFirebaseDb } = require('../firebase/firebaseConfig') as typeof import('../firebase/firebaseConfig');
      const db = getFirebaseDb();

      expect(db).toBe(fakeDb);
      expect(mockMemoryLocalCache).toHaveBeenCalledTimes(1);
      expect(mockPersistentLocalCache).not.toHaveBeenCalled();
      expect(mockPersistentMultipleTabManager).not.toHaveBeenCalled();
      expect(mockInitializeFirestore).toHaveBeenCalledWith(fakeApp, {
        localCache: fakeMemoryCache,
      });
    });
  });

  it('falls back to getFirestore(app) when initializeFirestore throws (already initialized)', () => {
    const fakeApp = { name: '[DEFAULT]', options: { projectId: 'demo-bflow' } };
    const fakeDb = { type: 'firestore-existing' };

    const mockInitializeFirestore = jest.fn(() => {
      throw new Error('Firestore has already been started');
    });
    const mockGetFirestore = jest.fn(() => fakeDb);
    const mockMemoryLocalCache = jest.fn(() => ({ kind: 'memory' }));

    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    Object.defineProperty(globalThis, 'indexedDB', { value: {}, configurable: true });

    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const rn = require('react-native') as { Platform: { OS: string } };
      Object.defineProperty(rn.Platform, 'OS', { value: 'web', configurable: true });
      jest.doMock('../firebase/authPersistence', () => ({
        resolveFirebaseAuthPersistence: jest.fn(() => ({ type: 'LOCAL' })),
      }));
      jest.doMock('firebase/app', () => ({
        getApps: () => [fakeApp],
        getApp: () => fakeApp,
        initializeApp: jest.fn(() => fakeApp),
      }));
      jest.doMock('firebase/firestore', () => ({
        initializeFirestore: mockInitializeFirestore,
        getFirestore: mockGetFirestore,
        memoryLocalCache: mockMemoryLocalCache,
      }));
      jest.doMock('../../platform/appCheck/installAppCheck', () => ({
        installAppCheck: jest.fn(() => ({ state: 'disabled', reason: 'no-firebase-project' })),
      }));

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { getFirebaseDb } = require('../firebase/firebaseConfig') as typeof import('../firebase/firebaseConfig');
      const db = getFirebaseDb();

      expect(db).toBe(fakeDb);
      expect(mockGetFirestore).toHaveBeenCalledWith(fakeApp);
    });
  });
});

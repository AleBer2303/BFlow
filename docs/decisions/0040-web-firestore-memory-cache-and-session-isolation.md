# 0040. Caché en memoria de Firestore en Web y aislamiento estricto de sesiones (`SEC-02`, `SEC-03`, `SEC-05`)

- **Estado:** Aceptado
- **Fecha:** 2026-11-29
- **Contexto:** Fase 1 de remediación de la auditoría integral de seguridad (`docs/Improvements/AUDITS/auditoria_seguridad_completa_y_plan_fases.md`, hallazgos `SEC-02`, `SEC-03` y `SEC-05`). Revisa las decisiones de caché Web de los ADR [0006](0006-quality-improvements-offline-cache-store-slicing-and-virtualization.md) y [0017](0017-offline-writes-persistent-queue-and-rollback.md), y amplía el endurecimiento local del [ADR 0027](0027-local-crypto-hardening-env-config-and-dependencies.md). Aplica `AGENTS.md` §5.2, punto 2 (persistencia/almacenamiento y aislamiento de sesión).
- **Autores:** Architect, QA Engineer, UI Builder y Reviewer
- **Tipo Diátaxis:** Explanation

---

## 1. Contexto y problemas identificados

1. **Datos financieros en claro en IndexedDB Web (`SEC-02`):** [`getFirebaseDb`](../../src/data/firebase/firebaseConfig.ts) inicializaba Cloud Firestore en Web con `persistentLocalCache({ tabManager: persistentMultipleTabManager(), cacheSizeBytes: CACHE_SIZE_UNLIMITED })`. Toda la contabilidad del usuario (movimientos, saldos, deudas, cuentas y perfil) quedaba persistida **sin cifrar** en IndexedDB y sobrevivía tras cerrar sesión, exponiendo información sensible en equipos compartidos.
2. **Contaminación cruzada y salto de puerta Auth por mutaciones asíncronas (`SEC-03`):** [`executeOptimisticCloudWrite`](../../src/platform/storage/offlineWriteQueue.ts) esperaba hasta `3.500 ms` sin comprobar si la sesión activa seguía perteneciendo al `uid` que originó la escritura. Si el usuario cerraba sesión o cambiaba a otra cuenta antes de que Firestore respondiera o venciera el tiempo límite, `rollback()`, `onWidgetSync()`, `setStoreState()` o `enqueueOfflineWrite()` podían ejecutarse sobre la sesión nueva o vacía. En particular, `closeCurrentMonth` restauraba `previousUser` en su `rollback`, permitiendo re-entrar al workspace tras cerrar sesión, y `schedulePersistedAccountSave` en [`accountCache.ts`](../../src/platform/storage/accountCache.ts) heredaba `pendingSaveEntry?.dataRevision` sin validar `uid`.
3. **Carrera en cierre de sesión, RAM residual y widgets (`SEC-05`):**
   - `handleSignOut` en [`src/app/index.tsx`](../../src/app/index.tsx) llamaba a `signOutCurrentUser()` antes que a `clearWorkspaceSession()`, lo que disparaba `onAuthStateChanged(null)` y vaciaba `authUser` antes de limpiar `offlineWriteQueue(outgoingUid)`.
   - `rotateDeviceSecretToken()` en [`persistentStorageAdapter.ts`](../../src/platform/storage/persistentStorageAdapter.ts) rotaba la clave sin vaciar `memoryStore` ni incrementar `storageGeneration`.
   - La revocación pasiva (`onAuthStateChanged(null)` tras cambio de correo o contraseña remoto) no limpiaba cachés, colas, widgets ni `pendingEmailChange`.
   - `isDrainingQueue` era un booleano global en vez de un mapa por `uid`, y un rechazo `unauthenticated` durante el cierre de sesión podía descartar operaciones pendientes.
   - `<WorkspaceShell>` carecía de `key={authUser.uid}`, y los widgets nativos podían conservar o pintar el snapshot de la cuenta anterior si no había sesión o al cambiar directamente de usuario.

---

## 2. Decisión

### 2.1. Firestore Web con `memoryLocalCache()` (`SEC-02`)

[`getFirebaseDb`](../../src/data/firebase/firebaseConfig.ts) utiliza `memoryLocalCache()` en **todas las plataformas**, incluido Web.

- **Por qué `memoryLocalCache()` y no `terminate()` + `clearIndexedDbPersistence()` al cerrar sesión:**
  - En Web con múltiples pestañas abiertas, `clearIndexedDbPersistence()` falla con `failed-precondition` si otra pestaña mantiene una instancia activa de Firestore, y si el usuario cierra la pestaña o el navegador sin pulsar «Cerrar sesión», la limpieza nunca llega a ejecutarse.
  - Con `memoryLocalCache()`, ningún dato contable se escribe jamás en claro en IndexedDB.
  - **Paridad con nativo y arranque rápido:** iOS y Android ya operan con `memoryLocalCache()` apoyándose en [`accountCache.ts`](../../src/platform/storage/accountCache.ts) (cifrado con AES-256-CTR + HMAC-SHA256) y [`offlineWriteQueue.ts`](../../src/platform/storage/offlineWriteQueue.ts) para rehidratación instantánea y cola offline. Al unificar Web con `memoryLocalCache()`, el comportamiento es idéntico en las tres plataformas.
  - **Impacto en Spark:** El arranque frío en Web sigue evitando lecturas completas gracias a `accountCache` + `dataRevision` (ADR 0018); al cerrar la pestaña, `sessionStorage` descarta el `deviceSecretToken` (ADR 0027), por lo que la siguiente sesión nueva lee una vez de Firestore de forma segura.

### 2.2. Persistencia de sesión Auth en equipos compartidos (`authPersistence.ts`)

[`resolveFirebaseAuthPersistence`](../../src/data/firebase/authPersistence.ts) mantiene `browserLocalPersistence` en Web para conservar la experiencia esperada en equipos personales.

- **Comportamiento documentado en equipos compartidos:**
  - Al pulsar «Cerrar sesión» (`signOutCurrentUser`), Firebase Auth borra el token de `firebaseLocalStorageDb`, se limpia `accountCache` y se rota `deviceSecretToken`.
  - Si se cierra la pestaña sin cerrar sesión, `sessionStorage` desaparece (dejando `localStorage` cifrado ilegible), pero `browserLocalPersistence` mantiene la sesión de Auth en `firebaseLocalStorageDb`. En equipos compartidos los usuarios deben cerrar sesión explícitamente o usar una ventana privada.
  - **Alternativa futura:** Ofrecer un selector «Recordarme en este navegador» para conmutar a `browserSessionPersistence` en equipos compartidos (no requerido en esta fase).

### 2.3. Aislamiento de mutaciones asíncronas y rollbacks (`SEC-03`)

- [`executeOptimisticCloudWrite`](../../src/platform/storage/offlineWriteQueue.ts) recibe `getCurrentUid?: () => string | undefined`. Todos los slices del store (`createAuthSlice`, `createBudgetSlice`, `createDebtsSlice`, `createSavingsSlice`, `createProvisionsSlice`, `createAccountsSlice`) inyectan `getCurrentUid: () => get().authUser?.uid`.
- Tras resolver o fallar `Promise.race(...)`, si `!isSameSession()` (`getCurrentUid() !== uid`), no se ejecutan `onSuccess`, `rollback`, `onWidgetSync`, `setStoreState` ni `enqueueOfflineWrite`.
- `closeCurrentMonth` ([`createBudgetSlice.ts`](../../src/features/budget/store/slices/createBudgetSlice.ts)) ya no guarda ni restaura `previousUser` en su `rollback`: valida `latestUser?.uid === uid` antes de revertir el mes.
- `resetFullAccount` y `updateAuthUserProfile` ([`createAuthSlice.ts`](../../src/features/budget/store/slices/createAuthSlice.ts)) comprueban `get().authUser?.uid === uid` antes de revertir estado o sincronizar `displayName`.
- `schedulePersistedAccountSave` ([`accountCache.ts`](../../src/platform/storage/accountCache.ts)) hereda `pendingSaveEntry?.dataRevision` **únicamente** cuando `pendingSaveEntry?.uid === uid`.

### 2.4. Cierre de sesión, revocación pasiva, `memoryStore`, cola y widgets (`SEC-05`)

- **Limpieza explícita en `handleSignOut`:** [`src/app/index.tsx`](../../src/app/index.tsx) invoca `clearPersistedAccount(outgoingUid)` y `clearOfflineWriteQueue(outgoingUid)` con el `uid` saliente capturado antes de `signOutCurrentUser()` y `clearWorkspaceSession()`.
- **Revocación pasiva:** [`sessionLifecycle.ts`](../../src/features/auth/sessionLifecycle.ts) (`handleAuthStateUpdate`) detecta cuando `subscribeToAuthUser` emite `null` existiendo un `prevUser` activo y ejecuta `cancelCloudWidgetSnapshotWrite()`, `cancelPendingWidgetSync()`, `clearWidgetData()`, `clearPendingEmailChange()`, `clearPersistedAccount(prevUser.uid)`, `clearOfflineWriteQueue(prevUser.uid)` y `rotateDeviceSecretToken()`. En arranque en frío (`prevUser === null`), no rota el token.
- **Rotación de `memoryStore`:** `rotateDeviceSecretToken()` ([`persistentStorageAdapter.ts`](../../src/platform/storage/persistentStorageAdapter.ts)) vacía `memoryStore` e incrementa `storageGeneration += 1`, preservando y re-cifrando bajo el nuevo token únicamente las preferencias no financieras del dispositivo (`bflow.preferences.amounts_hidden.v1` y `bflow.auth.rate_limit.v1`).
- **Limpieza de `pendingEmailChange`:** [`accountEmailActions.ts`](../../src/platform/auth/accountEmailActions.ts) registra `clearPendingEmailChange` mediante `registerSignOutCleanup` en [`authAdapter.ts`](../../src/platform/auth/authAdapter.ts).
- **Drenado por `uid`:** `drainOfflineWriteQueue` usa un mapa `drainingByUid` y acepta `isSessionActive?: () => boolean`; si la sesión cambia o se cierra durante un envío, detiene el drenado **sin** llamar a `dequeueOfflineWrite`.
- **Remontaje del shell:** `<WorkspaceShell key={authUser.uid}>` en [`src/app/index.tsx`](../../src/app/index.tsx) descarta cualquier estado local de pestañas (`WorkspaceTabKeepAlive`) al cambiar de cuenta.
- **Widgets iOS y Android:**
  - [`widgetAdapter.native.ts`](../../src/platform/widgets/widgetAdapter.native.ts) borra `WIDGET_STORAGE_KEY` y recarga/limpia al cambiar de `auth.uid` en `syncWidgetAuth`.
  - [`WidgetRenderer.kt`](../../modules/bflow-widgets/android/src/main/java/com/bflow/widgets/widget/WidgetRenderer.kt) exige `store.hasAuth()` antes de leer el snapshot (paridad con [`BFlowTimelineProvider.swift`](../../targets/widgets/BFlowTimelineProvider.swift)), y [`BFlowWidgetsModule.kt`](../../modules/bflow-widgets/android/src/main/java/com/bflow/widgets/BFlowWidgetsModule.kt) limpia el snapshot cuando `setAuth` recibe `null` o cambia de `uid`.

---

## 3. Verificación

- Tests automatizados: `firebaseWebCache.test.ts`, `offlineWriteQueue.test.ts`, `accountCache.test.ts`, `persistentStorageAdapter.test.ts`, `accountEmailActions.test.ts`, `widgetNativeBridge.test.ts`, `sessionIsolation.test.ts` y `sessionSignOutAndShellIsolation.test.tsx` (las tres pieles `ios`, `android`, `web`), además de `npm run typecheck`, `npm run lint`, `node scripts/check-src-tests-guard.mjs security-audit` y `npm test -- --coverage`.
- **Pendiente en entorno nativo (`needs_validation`):** Los cambios Kotlin (`WidgetRenderer.kt`, `WidgetStore.kt`, `BFlowWidgetsModule.kt`) no se compilaron con Gradle ni se ejecutaron en emulador/dispositivo físico en Windows; su compilación y prueba quedan cubiertas por los workflows `build-android.yml` / `build-ios.yml`.

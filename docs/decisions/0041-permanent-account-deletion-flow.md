# 0041. Flujo Spark-safe de eliminación permanente de cuenta y limpieza de `widgetSnapshots` (`SEC-04`)

- **Estado:** Aceptado
- **Fecha:** 2026-11-30
- **Contexto:** Fase 2 de remediación de la auditoría integral de seguridad (`docs/Improvements/AUDITS/auditoria_seguridad_completa_y_plan_fases.md`, hallazgo `SEC-04`). Complementa el aislamiento de sesión del [ADR 0040](0040-web-firestore-memory-cache-and-session-isolation.md) y responde a las políticas de Apple App Store 5.1.1(v), Google Play User Data Policy y Ley 1581. Aplica `AGENTS.md` §5.2, punto 2 (ciclo de vida en Firestore y Auth) y §7.
- **Autores:** Architect, UI Builder, QA Engineer, Reviewer y Documentation Expert
- **Tipo Diátaxis:** Explanation

---

## 1. Contexto y problemas identificados

1. **Ausencia de eliminación permanente de cuenta:** BFlow solo ofrecía «Reiniciar Cuenta», que conservaba el documento raíz `users/{uid}` (con PII como correo, nombre, teléfono, meta y foto) y mantenía la cuenta activa en Firebase Authentication.
2. **Residuo de widgets en el reinicio de cuenta (`resetFullAccountInCloud`):** [`resetFullAccountInCloud`](../../src/data/repositories/firestoreBudgetRepository.ts) borraba 8 de las 9 subcolecciones del usuario, omitiendo `widgetSnapshots`, por lo que `users/{uid}/widgetSnapshots/current` conservaba cifras anteriores al reinicio.
3. **Restricción del plan Spark (sin Cloud Functions):** No existe un trigger `functions.auth.user().onDelete()` en el backend. Toda la limpieza en Firestore debe ejecutarse desde el cliente mientras el token de Firebase Auth sigue vigente.

---

## 2. Decisión

### 2.1. Inclusión de `widgetSnapshots` en `resetFullAccountInCloud`

Se centraliza la lista de las 9 subcolecciones del usuario (`USER_SUBCOLLECTIONS` en [`firestoreBudgetRepository.ts`](../../src/data/repositories/firestoreBudgetRepository.ts)): `concepts`, `entries`, `debts`, `debtPayments`, `savingsBuckets`, `provisionPlans`, `monthSnapshots`, `financialAccounts` y `widgetSnapshots`. Tanto `resetFullAccountInCloud` como `deleteAllUserCloudData` operan sobre estas 9 subcolecciones.

### 2.2. Orden Spark-safe de eliminación permanente

El flujo de eliminación ejecuta una secuencia estricta para no dejar documentos huérfanos en Firestore ni requerir privilegios de servidor:

1. **Cancelación de temporizadores locales (`createAuthSlice.deleteUserAccount`):** Se invocan `cancelCloudWidgetSnapshotWrite()`, `cancelPendingWidgetSync()` y `cancelPendingPersistedAccountSave(uid)` antes de tocar la nube, evitando que escrituras diferidas recreen `users/{uid}` o `widgetSnapshots/current` durante el borrado.
2. **Reautenticación reciente (`reauthenticateAndDeleteCurrentUser`):**
   - Proveedor `password`: exige la contraseña actual y ejecuta `reauthenticateWithCredential` bajo `authRateLimiter` (`reauth_delete_account`: 5 fallos seguidos bloquean 15 minutos).
   - Proveedor `google.com`: usa `GoogleAuthProvider.credential(googleIdToken)` si se entrega token nativo o `reauthenticateWithPopup` en Web.
3. **Borrado completo de Cloud Firestore (`deleteAllUserCloudData(uid)`):**
   - Se ejecuta **antes** de `deleteUser(firebaseUser)`, mientras `request.auth.uid == uid` sigue siendo válido para `firestore.rules`.
   - Lee las 9 subcolecciones y borra todos sus documentos junto con el documento raíz `users/{uid}` en lotes `writeBatch` crudos de hasta **450 operaciones**.
   - **Prohibición de `commitUserDataMutationBatch`:** Dicho helper escribe `{ merge: true }` sobre `users/{uid}` para estampar `dataRevision`, lo que volvería a crear el documento raíz recién borrado.
4. **Eliminación en Firebase Authentication (`deleteUser(firebaseUser)`):** Borra la identidad en Auth y ejecuta los callbacks registrados con `registerSignOutCleanup`. Si `deleteAllUserCloudData` falla, el proceso se detiene antes de `deleteUser` para que el usuario conserve su sesión y pueda reintentar sin perder permisos sobre sus documentos.
5. **Limpieza determinística del dispositivo:** Tras completar el borrado remoto, [`createAuthSlice.ts`](../../src/features/budget/store/slices/createAuthSlice.ts) ejecuta `clearWidgetData()`, `clearPersistedAccount(uid)`, `clearOfflineWriteQueue(uid)`, `savePersistedSession(null)`, `rotateDeviceSecretToken()` y `clearWorkspaceSession()`, regresando al usuario a la puerta de autenticación con un mensaje de confirmación.

### 2.3. Interfaz multiplataforma (iOS, Android y Web)

- [`DeleteAccountCard`](../../src/features/auth/components/DeleteAccountCard.tsx) aísla el estado de confirmación, contraseña y conteo de bloqueo dentro de [`AccountProfileWorkspaceView`](../../src/features/auth/components/AccountProfileWorkspaceView.tsx) (patrón R-17).
- Usa exclusivamente tokens de `useBFlowTheme()`, `GlassSurface`, `AppPressable` (`>= 44pt` en iOS/Web, `>= 48dp` en Android) y `confirmDestructive`.
- Para cuentas `password`, exige la contraseña actual antes de abrir el diálogo destructivo; para `google.com`, informa la re-verificación con Google.

---

## 3. Verificación

- Suites automatizadas:
  - [`accountDeletionRepository.test.ts`](../../src/data/__tests__/accountDeletionRepository.test.ts): `widgetSnapshots` en `resetFullAccountInCloud`, borrado de las 9 subcolecciones + `users/{uid}` en lotes crudos `<= 450` ops sin `set`/`update`, y paridad con `InMemoryBudgetRepository`.
  - [`accountDeletionAuth.test.ts`](../../src/platform/auth/__tests__/accountDeletionAuth.test.ts): orden estricto reauth -> Firestore -> `deleteUser`, bloqueo por 5 intentos fallidos, flujo Google y aborto ante error de Firestore.
  - [`accountDeletionStore.test.ts`](../../src/features/budget/store/__tests__/accountDeletionStore.test.ts): cancelación de temporizadores, orden de limpieza local y preservación de sesión ante fallos.
  - [`deleteAccountUi.test.tsx`](../../src/features/auth/__tests__/deleteAccountUi.test.tsx): pruebas RNTL en las 3 pieles (`ios`, `android`, `web`) y anchos `390` y `1440`.
- Controles ejecutados: `npm run typecheck`, `npm run lint`, `node scripts/check-src-tests-guard.mjs security-audit`, `npm test -- --coverage` y verificación de arranque en navegador con `npm run web:demo`.
- **Alcance de validación en dispositivo (`AGENTS.md` §7.6):** La vista Web en modo vitrina valida las pieles y el flujo de interfaz en navegador; la confirmación nativa (`Alert.alert`) y el comportamiento de `deleteUser` contra Firebase Auth real en iOS/Android físico requieren validación manual con cuenta de prueba en dispositivo.

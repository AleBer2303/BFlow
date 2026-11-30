# 0042. Firma de producción Android y endurecimiento Supply Chain CI/CD (`SEC-01`, `SEC-08`)

- **Estado:** Aceptado
- **Fecha:** 2026-11-30
- **Contexto:** Fase 3 de remediación de la auditoría integral de seguridad (`docs/Improvements/AUDITS/auditoria_seguridad_completa_y_plan_fases.md`, hallazgos `SEC-01` y `SEC-08`). Extiende los ADR [0009](0009-android-build-environment.md), [0013](0013-android-release-keep-rules.md), [0023](0023-e2e-maestro-and-automated-release.md), [0029](0029-ci-build-pipeline-caching-and-deduplication.md) y [0038](0038-app-check.md). Aplica `AGENTS.md` §4 y §5.2.
- **Autores:** DevOps, Architect, QA Engineer y Reviewer
- **Tipo Diátaxis:** *Explanation* + *How-To Guide* operativa para el propietario

---

## 1. Contexto y problemas identificados

1. **`SEC-01` (Firma Android con debug keystore pública):** El prebuild de Expo CNG generaba `android/app/build.gradle` con `signingConfig signingConfigs.debug` (`androiddebugkey`) dentro de `buildTypes.release`. Al no existir config plugin ni secretos de firma en CI, `BFlow-test.apk` y `BFlow.aab` publicados en GitHub Releases se firmaban con una clave privada pública, permitiendo actualizaciones maliciosas con el mismo `applicationId` (`com.bflow.app`) e impidiendo publicar en Google Play o habilitar Play Integrity.
2. **`SEC-08` (Endurecimiento de GitHub Actions y guardias CI):**
   - Las Actions de `.github/workflows/*.yml` usaban tags mutables (`@v4`, `@v2`) en lugar de SHAs de commit de 40 caracteres.
   - `ci.yml` omitía `permissions:` explícito e interpolaba `${{ github.base_ref }}` en shell hacia `scripts/check-src-tests-guard.mjs`, que usaba `execSync` y fallaba en abierto (`process.exit(0)` implícito en el `catch`).
   - `build-ios.yml` y `build-android.yml` declaraban `permissions: contents: write` a nivel top-level (incluyendo `quality-gate` y `workflow_call`) y `actions/checkout` no desactivaba `persist-credentials: false`.
   - `e2e.yml` instalaba Maestro mediante `curl -fsSL "https://get.maestro.mobile.dev" | bash` sin fijar versión ni verificar SHA-256.

---

## 2. Decisión

### 2.1. Firma privada de producción en Android (`SEC-01`)

1. **Config plugin [`plugins/withAndroidReleaseSigning.js`](../../plugins/withAndroidReleaseSigning.js)** (registrado en [`app.json`](../../app.json)):
   - Inyecta `signingConfigs.release` leyendo `ANDROID_KEYSTORE_PATH` (respaldo `'upload-keystore.jks'`), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` y `ANDROID_KEY_PASSWORD`.
   - Reemplaza `signingConfig signingConfigs.debug` por `signingConfig signingConfigs.release` dentro de `buildTypes.release` por defecto, y añade un bloque `gradle.taskGraph.whenReady` fail-closed si se ejecuta una tarea `release` sin keystore o credenciales.
   - Únicamente cuando `BFLOW_ALLOW_DEBUG_RELEASE_SIGNING=true` (restringido al emulador E2E en [`.github/workflows/e2e.yml`](../../.github/workflows/e2e.yml)), conserva `signingConfigs.debug` en `buildTypes.release`.
2. **Protección de la keystore en CI ([`.github/workflows/_reusable-build-android.yml`](../../.github/workflows/_reusable-build-android.yml)):**
   - El job `build-android` se ejecuta bajo el GitHub Environment `production-release`.
   - Valida en cerrado los 4 secretos (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`), decodifica el `.jks` en `${RUNNER_TEMP}/upload-keystore.jks` con permisos `600`, verifica mediante `keytool -printcert -jarfile build/BFlow-test.apk` que el certificado no sea `Android Debug` y elimina el `.jks` en un paso `if: always()`.
3. **Higiene en `.gitignore`:** Se añaden `*.keystore` y `*.jks` a [`.gitignore`](../../.gitignore).

### 2.2. Endurecimiento Supply Chain de CI/CD (`SEC-08`)

1. **Separación de workflows reutilizables de solo lectura:**
   - El validador estático de GitHub Actions rechaza un `workflow_call` desde `release.yml` con `permissions: contents: read` si el workflow llamado contiene algún job (incluso condicional) que solicite `contents: write`.
   - Por ello, la lógica de compilación se extrae a [`.github/workflows/_reusable-build-ios.yml`](../../.github/workflows/_reusable-build-ios.yml) y [`.github/workflows/_reusable-build-android.yml`](../../.github/workflows/_reusable-build-android.yml) con `permissions: contents: read` exclusivamente.
   - [`build-ios.yml`](../../.github/workflows/build-ios.yml) y [`build-android.yml`](../../.github/workflows/build-android.yml) los invocan con `contents: read` y separan la publicación del GitHub Release en un job `publish-release` independiente con `permissions: contents: write`.
   - [`release.yml`](../../.github/workflows/release.yml) invoca ambos workflows reutilizables con `permissions: contents: read`, reservando `contents: write` únicamente para `prepare` y `publish`.
2. **Pinning por SHA de 40 caracteres:** Todas las Actions externas en `.github/workflows/*.yml` quedan fijadas a su SHA de commit completo de 40 caracteres con comentario `# vX.Y.Z`:
   - `actions/checkout@11d5960a326750d5838078e36cf38b85af677262` (`# v4.4.0`)
   - `actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020` (`# v4.4.0`)
   - `actions/setup-java@cf277c60eb25467037889841efdb72551f06f6c3` (`# v4.9.1`)
   - `actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830` (`# v4.3.0`)
   - `actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02` (`# v4.6.2`)
   - `actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093` (`# v4.3.0`)
   - `softprops/action-gh-release@3bb12739c298aeb8a4eeaf626c5b8d85266b0e65` (`# v2.6.2`)
   - `gradle/actions/setup-gradle@ed408507eac070d1f99cc633dbcf757c94c7933a` (`# v4.4.3`)
   - `reactivecircus/android-emulator-runner@a421e43855164a8197daf9d8d40fe71c6996bb0d` (`# v2.38.0`)
3. **Credenciales y shell seguros:**
   - Todos los `actions/checkout` declaran `persist-credentials: false`, salvo `release.yml` job `prepare` (que hace push del commit de versión y del tag).
   - Ningún bloque `run:` interpola expresiones `${{ ... }}` directamente; los valores pasan por `env:`.
   - [`scripts/check-src-tests-guard.mjs`](../../scripts/check-src-tests-guard.mjs) reemplaza `execSync` por `execFileSync('git', ...)`, valida `baseRef` contra opciones/metacaracteres y termina con `process.exit(1)` en caso de error (fail-closed).
4. **Instalación verificada de Maestro (`e2e.yml`):** Descarga `maestro.zip` de `cli-${MAESTRO_VERSION}` (`2.12.1`) desde GitHub Releases y comprueba su digest SHA-256 (`54dbb0716425626604973cbb374c585ca30272375d9ce15177a1152765ddd9d7`) con `sha256sum --check` antes de descomprimir.

---

## 3. Guía operativa para el propietario: generación, respaldo y secretos de la keystore

> [!IMPORTANT]
> Esta operación debe realizarse en un equipo personal seguro perteneciente al propietario. **Nunca** subas el archivo `.jks` ni sus contraseñas al repositorio.

### 3.1. Generar la keystore de publicación (PKCS#12, RSA 4096)

```bash
keytool -genkeypair -v \
  -keystore upload-keystore.jks \
  -storetype PKCS12 \
  -keyalg RSA \
  -keysize 4096 \
  -validity 10000 \
  -alias bflow-upload
```

### 3.2. Obtener la huella SHA-256 (para Google Play App Signing / App Check)

```bash
keytool -list -v -keystore upload-keystore.jks -alias bflow-upload
```

### 3.3. Codificar la keystore a Base64 (sin saltos de línea)

- **Windows 11 (PowerShell):**
  ```powershell
  [Convert]::ToBase64String([IO.File]::ReadAllBytes((Resolve-Path ".\upload-keystore.jks").Path)) | Set-Clipboard
  ```
- **Linux / macOS (bash):**
  ```bash
  base64 -w 0 upload-keystore.jks
  ```

### 3.4. Configurar el GitHub Environment `production-release`

1. En GitHub → **Settings → Environments → New environment**: crear **`production-release`**.
2. En **Deployment branches and tags**: restringir a la rama `main` y tags `v*` (opcionalmente activar *Required reviewers*).
3. Dentro del environment `production-release`, crear estos 4 **Environment secrets**:
   - `ANDROID_KEYSTORE_BASE64`: salida Base64 del paso 3.3.
   - `ANDROID_KEYSTORE_PASSWORD`: contraseña del almacén `.jks`.
   - `ANDROID_KEY_ALIAS`: `bflow-upload` (o el alias elegido).
   - `ANDROID_KEY_PASSWORD`: contraseña de la clave (en PKCS#12 suele coincidir con la del almacén).

### 3.5. Respaldo y migración desde builds previos

- **Respaldo obligatorio:** Guarda `upload-keystore.jks` y ambas contraseñas en un gestor de contraseñas y en al menos una copia cifrada offline. Si se pierde esta clave y no está activo Play App Signing, no podrás firmar actualizaciones compatibles sobre instalaciones existentes.
- **Migración:** Los dispositivos que tengan instalada una versión previa firmada con `debug.keystore` deberán desinstalarla antes de instalar el primer APK firmado con `upload-keystore.jks` (los datos financieros están respaldados en Cloud Firestore).

### 3.6. Flujo operativo de commits, push a `main` y releases a partir de este ADR

1. **Desarrollo en rama dedicada:** Crea tu rama desde `develop` (o `security-audit`) y haz commits descriptivos sin secretos ni archivos `.jks`/`.keystore`. Antes de subir, ejecuta `npm run test:scripts`, `npm run typecheck`, `npm run lint` y `npm test`.
2. **Pull Request hacia `main`:** `ci.yml` ejecuta todas las pruebas y la guardia fail-closed `scripts/check-src-tests-guard.mjs` (si modificaste `src/`, debes incluir tests). En el PR **no** se ejecutan `build-android.yml` ni `build-ios.yml`, ni se accede a los secretos de `production-release`.
3. **Merge / push a `main`:**
   - Si solo cambiaste `docs/**` o `*.md`, solo corre `ci.yml` (no se consumen minutos de compilación nativa).
   - Si cambiaste código, además de `ci.yml` se disparan `build-ios.yml` y `build-android.yml`; este último entra al environment `production-release` (si activaste *Required reviewers*, aprobarás la ejecución en GitHub Actions), firma `.apk`/`.aab` con tu keystore y publica el GitHub Release.
   - No ejecutes `build-android.yml` manualmente (`workflow_dispatch`) desde ramas distintas a `main`, ya que `production-release` rechazará el despliegue por política de ramas.
4. **Publicar una versión `vX.Y.Z`:** Usa **Actions → Release → Run workflow** sobre `main` (eligiendo `patch`, `minor` o `major`, con opción `dry_run: true`). No crees ni empujes tags `v*` a mano. Ver también [`AGENTS.md`](../../AGENTS.md#8-flujo-de-ramas-commits-push-a-main-y-releases-adr-0023-0029-y-0042).

---

## 4. Verificación

| Verificación | Resultado |
| :--- | :--- |
| `npx jest plugins/__tests__/withAndroidReleaseSigning.test.js` | 10/10 tests pasando (incluyendo aplicación sobre `package/android/app/build.gradle` real de `expo/template.tgz`) |
| `npm run test:scripts` | 58/58 tests pasando (`workflow-guards.test.mjs`, `check-src-tests-guard.test.mjs`, `release.test.mjs`, `worklet-closure-guard.test.mjs`, `compress-icons.test.mjs`, `docs-link-guard.test.mjs`) |
| `npm run typecheck` · `npm run lint` | Ejecutados en el cierre de la fase (0 errores) |
| `npm test -- --coverage` | Ejecutado en el cierre de la fase (100% verde, cobertura de `src/domain/` >= 90%) |

**Sin verificar en entorno remoto:** No se ejecutaron los workflows en runners reales de GitHub Actions (`build-android.yml`, `build-ios.yml`, `release.yml`, `e2e.yml`), ni se configuró todavía el environment `production-release` en GitHub Settings (`AGENTS.md` §5.4).

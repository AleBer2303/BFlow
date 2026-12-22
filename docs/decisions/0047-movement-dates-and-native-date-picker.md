# 0047. Fechas de pago oportuno y pago en movimientos y selector nativo

- **Estado:** Aceptado
- **Fecha:** 2026-12-21
- **Contexto:** Extiende los ADR [0003](0003-domain-model-and-firestore-schema.md), [0010](0010-platform-skins-and-responsive-layout.md), [0019](0019-expo-modules-runtime-alignment.md) y [0045](0045-recurring-movement-changes-across-months.md). Aplica `AGENTS.md` §5.2 (nueva dependencia nativa y cambio en esquema/reglas de Cloud Firestore).
- **Autores:** Architect, UI Builder, Mobile Developer y QA Engineer
- **Tipo Diátaxis:** Explanation

---

## 1. Contexto y problema

1. El propietario necesita registrar en cada movimiento —tanto **gastos** como **ingresos**— dos fechas opcionales y editables en cualquier momento:
   - **Fecha de pago oportuno (`dueDate`):** fecha límite/esperada de pago o recaudo.
   - **Fecha de pago (`completedAt`):** fecha efectiva en la que se pagó o recibió.
2. El mismo flujo debe estar disponible tanto en **Checklist** (`+ Nuevo Movimiento` y `Editar`) como en el **Paso 4 del Onboarding**.
3. Al registrar un movimiento nuevo sin fecha de pago, la app lo marcaba automáticamente como `completed` con la fecha de hoy. El propietario indicó que todo movimiento recién creado debe quedar **pendiente** salvo que se ingrese explícitamente una **Fecha de pago** o se marque como pagado/recibido posteriormente.
4. Al elegir cualquiera de las dos fechas, debe abrirse el selector nativo de **día, mes y año** de cada plataforma: iPhone (iOS `UIDatePicker`), Android (`DatePickerDialog`) y Web (`<input type="date">`).

---

## 2. Decisión

### 2.1. Modelo de dominio y herencia mensual

1. **`MonthEntry.dueDate?: string`** (`src/domain/models/types.ts`): fecha ISO calendario (`YYYY-MM-DD`) opcional para gastos e ingresos.
2. **`MonthEntry.completedAt?: string`**: se reutiliza el campo existente como la **Fecha de pago** (o recaudo en ingresos), manteniendo paridad directa con `buildMonthlyCurve` y `DebtPayment.completedAt`.
3. **`Concept.defaultDueDay?: number`** (`1..31`): día del mes recordado para conceptos recurrentes.
   - Al planear un mes con `ensureMonthPlan` (`src/domain/checklist/checklist.ts`), el movimiento pendiente hereda el día de `dueDate` del mes anterior o `concept.defaultDueDay`, resuelto al mes destino con `resolveIsoDateInMonth` (ajustando el día 31 al último día de meses cortos como febrero o abril). La fecha de pago real (`completedAt`) nace siempre vacía cada mes.
   - Al editar la fecha de pago oportuno en un concepto recurrente, `propagateConceptChangeToLaterMonths` (ADR 0045) actualiza o quita `dueDate` en los movimientos pendientes de los meses abiertos posteriores.
4. **Estado inicial y transición por Fecha de pago:**
   - Un movimiento nuevo en Checklist u Onboarding queda **`pending`** si se deja vacía la **Fecha de pago**.
   - Si el usuario elige una **Fecha de pago** al crearlo o al editar un pendiente, queda **`completed`** con ese `completedAt`.
   - Si el usuario borra la **Fecha de pago** al editar un movimiento completado, vuelve a **`pending`** (y sus abonos de deuda pasan a inactivos).
   - Al desmarcar un movimiento desde la fila del checklist (`uncompleteMovement`), se borra `completedAt` pero se conserva `dueDate`.

### 2.2. Dependencia nativa y adaptador multiplataforma

1. **Dependencia:** `@react-native-community/datetimepicker@9.2.1`, exactamente la versión incluida en `node_modules/expo/bundledNativeModules.json` de Expo SDK 58. Por ello funciona tanto en **Modo A (Expo Go)** sin prebuild como en **Modo B** (`.ipa` iOS y `.apk`/`.aab` Android) sin romper el alineamiento de `expo-modules-core` (ADR 0019).
2. **Aislamiento por plataforma (`src/platform/datePicker/` y `src/design-system/components/AdaptiveDateField.tsx`):**
   - `NativeDatePicker.native.tsx` es el único archivo que importa `@react-native-community/datetimepicker`:
     - **iOS:** `UIDatePicker` nativo (`mode="date"`, `display="spinner"`, `locale="es-CO"`) dentro de un modal inferior con acciones `Cancelar` / `Listo`, respetando modo claro/oscuro.
     - **Android:** `DateTimePickerAndroid.open({ mode: 'date', ... })` para abrir el diálogo nativo de calendario Material de Android.
   - `NativeDatePicker.web.tsx` / `AdaptiveDateField.tsx`: en Web usa `<input type="date">` nativo del navegador (con `showPicker()` al pulsar y `colorScheme` sincronizado con el tema claro/oscuro), sin importar nunca el paquete nativo.
   - Las features (`src/features/`) consumen únicamente `<AdaptiveDateField />` desde `src/design-system`, respetando `AGENTS.md` §7.1.

### 2.3. Esquemas Zod y Cloud Firestore (`firestore.rules`)

1. `conceptSchema` (`src/data/mappers/firestoreSchemas.ts`) admite `defaultDueDay` entero `1..31` opcional; `monthEntrySchema` admite `dueDate` con formato `YYYY-MM-DD` opcional.
2. `firestore.rules` (autoría delegada al subagente especialista `firestore-rules-author`) habilita `defaultDueDay` en `isValidConcept` (`1..31` entero) y `dueDate` en `isValidEntry` (`isOptionalIsoDate`), manteniendo `hasOnlyAllowedFields` y deny-by-default.

### 2.4. Interfaz en Checklist y Onboarding

1. `MovementDatesFields` (`src/features/checklist/components/MovementFormFields.tsx`) muestra ambos campos directamente en el formulario principal (sin ocultarlos en «Más opciones»), tanto en **Nuevo Movimiento**, **Editar Movimiento** y **Paso 4 del Onboarding** (`OnboardingMovementsStep`).
2. Cada campo permite elegir fecha y limpiarla (`✕`) con objetivos táctiles mínimos de `44pt`/`48dp`.
3. Las filas del checklist (`ChecklistWorkspaceView`) y del paso 4 de onboarding (`OnboardingMovementsStep`) muestran la fecha de pago oportuno y la fecha de pago/recaudo cuando están presentes.

---

## 3. Consecuencias

- **Positivas:**
  - Los movimientos nuevos ya no alteran el Flujo Neto ni el saldo de tarjetas/cuentas hasta que el usuario registre una fecha de pago o los marque como completados.
  - Los selectores nativos de fecha respetan las convenciones de iOS, Android y navegadores Web sin reimplementar calendarios manuales.
  - Los movimientos recurrentes conservan automáticamente su día de pago oportuno mes a mes.
- **Compensaciones:**
  - Se requiere desplegar `firestore.rules` en Firebase antes de escribir movimientos con `dueDate` o conceptos con `defaultDueDay` en producción.
  - Los tests automatizados verifican las tres pieles (`ios`, `android`, `web`) con mocks del puente nativo; el comportamiento táctil de `UIDatePicker` y `DatePickerDialog` debe confirmarse en dispositivo/emulador real.

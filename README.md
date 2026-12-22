# BFlow — Gestión de Flujo de Caja Personal & Provisiones Inteligentes

[![Expo SDK 58](https://img.shields.io/badge/Expo-SDK_58.0.26-000020?style=for-the-badge&logo=expo&logoColor=white)](https://expo.dev/)
[![React Native 0.88](https://img.shields.io/badge/React_Native-0.88.1-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://reactnative.dev/)
[![React 19](https://img.shields.io/badge/React-19.3.0-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://react.dev/)
[![TypeScript Strict](https://img.shields.io/badge/TypeScript-5.9.2_Strict-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Cloud Firestore](https://img.shields.io/badge/Cloud_Firestore-Firebase_11-FFCA28?style=for-the-badge&logo=firebase&logoColor=black)](https://firebase.google.com/)
[![iOS 26 Liquid Glass](https://img.shields.io/badge/Apple-iOS_26_Liquid_Glass-000000?style=for-the-badge&logo=apple&logoColor=white)](https://developer.apple.com/ios/)
[![Jest Tests](https://img.shields.io/badge/Tests-1542_Passing_100%25-brightgreen?style=for-the-badge&logo=jest&logoColor=white)](https://jestjs.io/)
[![Domain Coverage](https://img.shields.io/badge/Domain_Coverage-99.0%25-success?style=for-the-badge)](https://jestjs.io/)
[![License: Private](https://img.shields.io/badge/License-Private-red?style=for-the-badge)](#)

> **BFlow** es una aplicación financiera móvil y web de alto rendimiento diseñada con estética **Apple iOS 26 Liquid Glass**, optimizada para iPhone 16 Pro Max y pensada para resolver el control de presupuesto personal mes a mes, amortizaciones de deuda y provisiones vehiculares. Reemplaza hojas de cálculo manuales de Excel mediante cálculo matemático determinístico, sincronización en tiempo real con Cloud Firestore y widgets nativos para iOS.

---

## 📑 Tabla de Contenidos

1. [Visión y Problema que Resuelve](#-visión-y-problema-que-resuelve)
2. [Módulos Funcionales Core](#-módulos-funcionales-core)
3. [Fuente de Verdad & Invariantes Matemáticas (Excel vs BFlow)](#-fuente-de-verdad--invariantes-matemáticas-excel-vs-bflow)
4. [Arquitectura de Doble Modo (Modo A vs Modo B)](#-arquitectura-de-doble-modo-modo-a-vs-modo-b)
5. [Sistema de Diseño Visual: Liquid Glass & SF Pro](#-sistema-de-diseño-visual-liquid-glass--sf-pro)
6. [Modelo de Datos & Reglas de Seguridad en Cloud Firestore](#-modelo-de-datos--reglas-de-seguridad-en-cloud-firestore)
7. [Widgets Nativos de iOS 26 (WidgetKit)](#-widgets-nativos-de-ios-26-widgetkit)
8. [Estructura del Proyecto y Capas](#-estructura-del-proyecto-y-capas)
9. [Instalación y Desarrollo Local](#-instalación-y-desarrollo-local)
10. [Tubería de CI/CD, Compilación y Firma (.ipa)](#-tubería-de-cicd-compilación-y-firma-ipa)
11. [Auditoría Integral de Calidad para Producción](#-auditoría-integral-de-calidad-para-producción)
12. [Variables de Entorno](#-variables-de-entorno)
13. [Reglas para Futuros Cambios y Documentación](#-reglas-para-futuros-cambios-y-documentación)

---

## 🎯 Visión y Problema que Resuelve

Las hojas de cálculo personales tradicionales son herramientas potentes pero presentan fricciones críticas para el día a día móvil:
- **Cero ergonomía táctil:** Marcar un pago en el momento de realizarlo en la calle es incómodo en una cuadrícula de celdas.
- **Fórmulas inconsistentes y errores silenciosos:** En el Excel original, rangos de suma tomaban filas fijas, las sumas de ingresos mezclaban previsiones con cobros reales y las deudas no reflejaban abonos individuales.
- **Falta de sincronización nativa en el dispositivo:** Sin widgets en la pantalla de inicio, consultar el flujo neto o el checklist exige abrir archivos pesados.

**BFlow traslada esta lógica a una experiencia moderna:**
- **Monto de dinero exacto:** Regla matemática inflexible de números enteros en pesos colombianos (COP), erradicando errores de redondeo de punto flotante.
- **Checklist de un toque con micro-haptics:** Marcar un ingreso o gasto completado actualiza al instante la caja, el widget y las metas.
- **Visualización a 120 Hz ProMotion:** Interfaces fluidas, soporte de Dynamic Type, modo oscuro y claro con contraste WCAG 2.2 AAA.
- **Cero costo de infraestructura:** Funciona 100% dentro de las capas gratuitas de Google Firebase (Spark Tier), GitHub Actions y cuenta gratuita de Apple Developer.

---

## 📦 Módulos Funcionales Core

```mermaid
graph TD
    A[BFlow App Core] --> B[1. Presupuesto & Checklist Mensual]
    A --> C[2. Control de Deudas]
    A --> D[3. Ahorros & Fondo de Reserva]
    A --> E[4. Provisiones y Metas]
    A --> F[5. Analítica & Historial Mes a Mes]
    A --> G[6. Cuenta, Auth & Sincronización]
```

### 1. Presupuesto Mensual & Checklist de Movimientos
- **Métricas Clave:**
  - `Ingresos Recibidos` vs `Ingresos Previstos`.
  - `Gastos Pagados` vs `Gastos Pendientes` (desglosados por Fijos y Variables).
  - `Flujo Neto en Vivo` ($\text{Recibido} - \text{Pagado}$) vs `Flujo Proyectado` ($\text{Previsto} - \text{Previsto}$).
- **Regla del Checklist Inteligente:**
  - Al abrir un mes (`ensureMonthPlan(monthKey)`), se generan de forma idempotente las entradas pendientes para conceptos recurrentes.
  - Al marcar un concepto no recurrente múltiple como completado, este desaparece del selector de "Agregar Movimiento" del mes en curso y reaparece automáticamente en el mes siguiente.
  - Al desmarcar o borrar un movimiento, el concepto se vuelve a habilitar de inmediato.

### 2. Control de Deudas
- **Derivación Pura del Saldo:** El saldo restante nunca se almacena de forma mutable para prevenir desfases; se deriva estrictamente como:
  $\text{SaldoActual}(d) = \text{SaldoApertura}(d) - \sum \text{AbonosActivosAprobados}(d)$
- **Abonos a Capital:** La cuota de un concepto vinculado a deudas abona 100% a capital cuando se marca pagada. Va primero a la deuda objetivo del concepto y el resto pasa a las demás del grupo, ordenadas por id (ADR 0036).

### 3. Ahorros y Fondo de Reserva
- **Posición de Caja Doble:**
  - **Saldo en Vivo:** Apertura del mes más el flujo neto del mes.
  - **Saldo Proyectado tras Pendientes:** Saldo en vivo menos los gastos pendientes, para no contar con liquidez ya comprometida.
- **Fondo de Reserva y fondos propios:** Acumulan automáticamente los aportes vinculados que ya están pagados.
- **Cajitas con rendimiento:** Parte del dinero de una cuenta de ahorros o un fondo, con su tasa. Muestran lo que ganan al día, en el mes y en total; el rendimiento suma al saldo de ahorros sin cambiar el Flujo Neto ([ADR 0048](docs/decisions/0048-savings-yield-pockets.md)).

### 4. Provisiones y Metas
- **Provisiones recurrentes:** Gastos periódicos (seguros, impuestos, mantenimiento…) convertidos a cuota mensual con redondeo hacia arriba en enteros COP (`Math.ceil(costo / meses)`).
- **Metas Puntuales (`TargetGoal`):** Un monto con fecha objetivo y el ahorro mensual sugerido para llegar, comparados con el aporte real.

### 5. Analítica & Historial Mes a Mes
- Cierres mensuales inmutables mediante `MonthSnapshot`.
- Gráficos interactivos de distribución de gastos, comparativas mes a mes y evolución de la deuda con proyección de fecha de liquidación final.

---

## 📐 Fuente de Verdad & Invariantes Matemáticas (Excel vs BFlow)

El archivo [`fixtures/october-2026.json`](fixtures/october-2026.json), extraído mediante `scripts/extract-excel-fixture.mjs` del libro Excel original, constituye la **Fuente de Verdad Dorada**. 

### Resolución Confirmada de las 9 Inconsistencias del Excel
En la Fase 0 del proyecto se auditaron y resolvieron formalmente las 9 inconsistencias detectadas en la hoja `Octubre 2026`:

| # | Problema Detectado en Excel | Solución Aprobada e Implementada en BFlow | Valor Dorado Verificado (Oct 2026) |
| :-: | :--- | :--- | :--- |
| **1** | `B2` (`=B17`) solo sumaba ingresos recibidos pese a llamarse *"Previstos"*. | Separa explícitamente `receivedIncome` de `plannedIncome`, y calcula tanto `netCashFlow` como `projectedNetFlow`. | `received = $ 4.000.000`<br>`planned = $ 6.000.000`<br>`net = $ 1.080.000`<br>`projected = $ 2.630.000` |
| **2** | `H18/H24` solo sumaban gastos pagados. | Expone la terna completa (Previsto / Pagado / Pendiente) para Fijos y Variables. | **Fijos:** `2.970.000 / 2.620.000 / 350.000`<br>**Variables:** `400.000 / 300.000 / 100.000` |
| **3** | Deuda restaba la cuota sin verificar si estaba pagada ni a cuál crédito pertenecía. | La cuota solo amortiza si `status === 'completed'`. Abona 100% a capital de `CB300F - MOTO`. | `cb300f = $ 2.600.000`<br>`espIa = $ 3.600.000`<br>`totalDebt = $ 6.200.000` |
| **4** | `Moto - Ahora` sumaba celdas fijas (`H10+H16`) sin validar pago. | Aportes configurables por concepto con validación estricta de pago (`onlyWhenCompleted: true`). | `motoCurrentBalance = $ 2.300.000` |
| **5** | `Ahorros - Ahora` no alertaba sobre gastos pendientes por pagar. | Muestra `Ahorros en Vivo` y `Ahorros Proyectado tras Pendientes`. | `current = $ 2.080.000`<br>`projected = $ 1.630.000` |
| **6** | Saldos *"Mes Pasado"* se copiaban a mano cada mes. | Flujo automatizado de `closeMonthAndRollover` que congela snapshot y arrastra aperturas. | Apertura Nov 2026 generada con 1 toque. |
| **7** | En el cuadro IDEAL los montos eran texto y excluían el kit de arrastre ($500.000). | Tipado numérico exacto en enteros y kit tratado como meta puntual para `2027-08`. | `operativo = $ 872.667`<br>`conMeta = $ 1.372.667` |
| **8** | `Prima` figuraba como fija mensual pese a ser estacional. | Modelado con `recurrence: { kind: 'specific_months', months: [6, 12] }`. | Entrada conservada en Oct 2026 para paridad del fixture (6/12 listos). |
| **9** | Solapamiento entre conceptos del presupuesto y renglones de la moto. | Enlace bidireccional (`linkedConceptId: 'exp_gasolina_moto_carro'`). Gasolina sí es el mismo gasto; Parqueadero CEM es independiente. | Fixture verificado con 0 discrepancias. |

### Regla de Hierro del Dinero (Integer Math)
- En BFlow está **estrictamente prohibido el uso de flotantes o decimales** para almacenar, transportar o sumar dinero.
- Todo monto es un entero seguro en COP validado con `Number.isSafeInteger(amount) && amount >= 0`.
- El formateador monetario en [`src/domain/money/money.ts`](src/domain/money/money.ts) garantiza renderizado idéntico al Excel (`"$ 1.080.000"`).

### Regla de Zona Horaria
- Toda clave de mes (`monthKey`) y fecha de completado se procesa de forma inmutable en **`America/Bogota` (`UTC-05:00`)**, garantizando consistencia en cambios de año o de mes sin importar el huso del cliente.

---

## 🔄 Arquitectura de Doble Modo (Modo A vs Modo B)

Para permitir el desarrollo diario sin fricción en **Windows 11 sin Mac local**, BFlow implementa una separación estricta mediante adaptadores en `src/platform/`:

```
┌────────────────────────────────────────────────────────────────────────┐
│                        BFlow Application Code                          │
│     (src/domain, src/features, src/design-system, src/app)             │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
                       runtimeMode.ts interface
                                    │
           ┌────────────────────────┴────────────────────────┐
           ▼                                                 ▼
┌──────────────────────────────────────┐  ┌──────────────────────────────────────┐
│      MODO A (Expo Go / Web)          │  │       MODO B (.ipa Nativo iOS 26)    │
│  - Desarrollo en Windows 11          │  │  - Compilado en GitHub Actions macOS │
│  - Expo Go en iPhone 16 Pro Max      │  │  - Instalado vía iloader (Sideload)  │
│  - Fallback <GlassSurface /> (Blur)  │  │  - expo-glass-effect (UIVisualEffect)│
│  - Firebase JS SDK + Auth            │  │  - Widgets nativos (WidgetKit Swift) │
│  - Adaptador No-Op de Widgets        │  │  - ActivityKit Dynamic Island ready  │
└──────────────────────────────────────┘  └──────────────────────────────────────┘
```

### Mitigación de Restricciones en Cuenta Apple Gratuita (7 Días / 2 App IDs)
1. **Límite de 3 Apps Sideloaded:** No interfiere si se mantiene como máximo 2 apps adicionales instaladas.
2. **Límite de 10 App IDs por semana (Crítico):**
   - Para no agotar la cuota semanal, todos los 6 widgets y la Live Activity están unificados en **UN ÚNICO target de extensión (`targets/widgets`)**.
   - BFlow consume **exactamente 2 App IDs**: `com.bflow.app` (App) + `com.bflow.app.widgets` (Extensión).
3. **Resguardo de Datos ante Renovación de Firma:**
   - Como la firma gratuita caduca a los 7 días, todos los datos residen en **Cloud Firestore** con sincronización en tiempo real.
   - Reinstalar o firmar el `.ipa` encima con `iloader` **conserva la sesión y restaura el 100% de la información en segundos**.

---

## 🎨 Sistema de Diseño Visual: Liquid Glass & SF Pro

> **Multiplataforma con tres pieles (ADR 0010 y 0011).** Lo que sigue describe la piel **iOS**. **Android** usa Material 3 (superficies tonales opacas, el mismo dock flotante con una píldora plana en lugar del lente, ADR 0024; sin Liquid Glass ni ripple) y **Web** un sistema plano (paleta arena y negro con acento petróleo, tipografía Geist, cabecera fija y composición de escritorio a dos columnas, ADR 0012). Desde el ADR 0032 la curva del mes es una escena three.js en las tres pieles (Web la carga como fragmento aparte); si la escena no puede dibujar, se usa la curva vectorial animada con gesto táctil o puntero (ADR 0014). Los tokens de cada piel y el contrato responsive están en `DESIGN.md` §10 y §11.

Documentado a profundidad en [`DESIGN.md`](DESIGN.md) y centralizado en [`src/design-system/tokens.ts`](src/design-system/tokens.ts):

- **Estética Sobria y Amigable:** Lenguaje financiero de alta gama (Apple Wallet, Linear, Stripe). Cero marcos de neón perimetrales o brillos estilo videojuego.
- **Paleta de Superficies:**
  - *Modo Oscuro:* Obsidiana Carbón Cálido (`#0D0F12`), Grafito Ahumado (`#14171C`), Titanio Pizarra (`#1B1F26`).
  - *Modo Claro:* Arena Piedra (`#E7E6E0`), Lino Tostado (`#DCDBD3`), Marfil Arena (`#EFECE3`).
- **Contraste WCAG 2.2 AAA:** Texto primario con ratio de contraste `> 15:1` frente a los fondos.
- **Tipografía SF Pro con Números Tabulares:** Toda cifra monetaria utiliza obligatoriamente `fontVariant: ['tabular-nums']` para erradicar el baile horizontal de dígitos en animaciones de conteo.
- **Soporte Dynamic Type:** Todos los componentes respetan `allowFontScaling={true}`.
- **Ergonomía Táctil:** Botones con área táctil mínima de `44pt` (`MIN_TOUCH_TARGET_PT`) y `hitSlop` perimetral.
- **Micro-interacciones y Háptica:** `AppPressable` responde al toque según la piel (se hunde con resorte en iOS) y la háptica sale de `hapticService`, una por acción y en `onPress` (`DESIGN.md` §6.3).

---

## 🔒 Modelo de Datos & Reglas de Seguridad en Cloud Firestore

### Esquema Aislado Multi-Inquilino
Toda la información del usuario vive de forma estrictamente privada bajo `users/{uid}/...`:

```text
users/{uid}
├── concepts/{conceptId}          # Catálogo personal de ingresos y gastos
├── entries/{entryId}             # Movimientos mensuales (${monthKey}_${conceptId})
├── debts/{debtId}                # Deudas registradas
├── debtPayments/{paymentId}      # Abonos aplicados a cada crédito
├── savingsBuckets/{bucketId}     # Fondos de ahorro (reserva, ahorros y los propios)
├── savingsPockets/{pocketId}     # Cajitas con rendimiento dentro de una cuenta o un fondo (ADR 0048)
├── provisionPlans/{planId}       # Plan IDEAL de provisiones y metas
└── monthSnapshots/{monthKey}     # Cierres mensuales inmutables
```

### Optimización Extrema del Plan Spark (100% Gratuito)
- **Límites Spark:** 50.000 lecturas / 20.000 escrituras por día.
- **Consumo Real de BFlow:**
  - Apertura en frío con caché: **~43 lecturas**.
  - Operación diaria normal: **< 100 lecturas/día (< 0,2% del límite)** y **< 30 escrituras/día (< 0,15% del límite)**.
- **Margen de seguridad:** Superior al **99,8% dentro de la capa gratuita**.

### Reglas de Seguridad en [`firestore.rules`](firestore.rules)
- **627 líneas de validación estricta** (`wc -l`, 2026-11-27):
  - `isOwner(uid)` obligatorio en cada nodo.
  - Comprobación de campos obligatorios (`hasRequiredFields`) y bloqueo de campos extraños (`hasOnlyAllowedFields`).
  - Validación de enteros positivos (`isNonNegativeInt`), expresiones regulares para `monthKey` (`^\d{4}-(0[1-9]|1[0-2])$`), enumeraciones cerradas de estados (`pending`, `completed`) y cadenas con límite de longitud.
  - Inmutabilidad de claves críticas en operaciones de actualización (`update`).
  - Denegación total por defecto (`match /{document=**} { allow read, write: if false; }`).

---

## 📱 Widgets Nativos de iOS 26 (WidgetKit)

Widgets de iOS en [`targets/widgets/`](targets/widgets/) (SwiftUI, compilados con `@bacons/apple-targets`) y de Android en [`modules/bflow-widgets/`](modules/bflow-widgets/) (módulo Expo local con RemoteViews y WorkManager). Decisión completa en el [ADR 0021](docs/decisions/0021-home-screen-widgets-ios-android.md).

| Widget | iOS | Android | Contenido |
| :--- | :--- | :--- | :--- |
| Flujo neto | small + pantalla de bloqueo | 2×2 | Flujo neto del mes con signo, checklist x de y |
| Resumen | medium | 4×2 | Recibido, pagado, por pagar y mini gráfico de 6 meses |
| Pendientes | large | 4×4 | Checklist de pendientes con montos |
| Deudas | small, medium, circular | 3×2 | Restante, % pagado y cierre estimado |
| Ahorros | small, medium | 2×2 / 3×2 | Total y bolsillos |

- **Contrato tipado `WidgetSnapshotV2`** (`src/platform/widgets/widgetSnapshot.ts`), calculado solo en TypeScript.
- **Sincronización:** al instante con los cambios del mismo teléfono; los cambios de otro dispositivo llegan desde `users/{uid}/widgetSnapshots/current` cada ~15 min o con el botón «Actualizar» (sin push: requeriría cuentas de pago).

---

## 📂 Estructura del Proyecto y Capas

```text
BFlow/
├── .agents/                      # Configuración de agentes, roles y skills (Antigravity)
├── .github/
│   └── workflows/                # CI/CD (ci.yml, build-ios.yml, build-android.yml, _reusable-build-*.yml, e2e.yml, release.yml)
├── assets/                       # Iconos y splash screens de la aplicación
├── docs/
│   ├── decisions/                # Architecture Decision Records (ADR 0001 a 0042)
│   ├── guides/                   # Guías operativas (firma con iloader, validación multiplataforma, seguridad de Firebase Auth)
│   └── Improvements/             # Auditorías (AUDITS/), plan consolidado y guías de rendimiento
├── e2e/                          # Flujos de Maestro sobre el APK del modo vitrina (ADR 0023)
│   ├── flows/                    # Arranque, pestañas, Checklist, nuevo movimiento y tema
│   └── subflows/                 # Arranque compartido del modo vitrina (launch-demo.yaml)
├── fixtures/                     # Datos dorados de prueba (october-2026.json)
├── modules/
│   └── bflow-widgets/            # Widgets de Android: módulo Expo local con RemoteViews y WorkManager (ADR 0021)
├── plugins/                      # Config plugins locales del prebuild (keep rules R8 ADR 0013 y firma release Android ADR 0042)
├── scripts/                      # Linting, guardias de CI (tests, workflows, worklets, enlaces de los Markdown), release y start-demo.mjs del modo vitrina
├── src/
│   ├── app/                      # Expo Router (punto de entrada _layout.tsx, index.tsx)
│   ├── data/                     # Repositorios Firestore, esquemas Zod, datos de ejemplo
│   │   ├── firebase/             # Configuración Firebase SDK, persistencia Auth por plataforma y emulador
│   │   ├── mappers/              # Esquemas de validación Zod
│   │   ├── migrations/           # legacyFieldMigration.ts: nombres guardados por versiones anteriores (ADR 0037)
│   │   ├── repositories/         # budgetRepository.ts (fachada), firestoreBudgetRepository.ts, accountHydration.ts (pasos de la carga completa) y historyWindow.ts (historial archivado, ADR 0028)
│   │   └── sample/               # Presupuesto de ejemplo del modo vitrina y los tests
│   ├── design-system/            # Tokens por piel (iOS / Android / Web), tema y componentes base
│   │   ├── components/           # AppPressable, AppText, CurrencyText, ResponsiveColumns…
│   │   │   ├── charts/           # Gráficos animados SVG: barras, línea y dona (ADR 0020)
│   │   │   ├── dock/             # Dock flotante: LiquidGlassDock (iOS, ADR 0030) y FlatPillDock (Android, ADR 0024)
│   │   │   └── navigation/       # Pestañas compartidas, cabecera y barra Web
│   │   ├── layout/               # Contrato responsive (useResponsiveLayout) y ancho de cifras
│   │   ├── motion/               # Especificaciones de movimiento, entradas y partículas de ambiente (ADR 0022)
│   │   ├── platform/             # Resolución de la piel y preferencia de Reducir Movimiento
│   │   ├── privacy/              # Ocultar montos con el ojo del Resumen (AmountPrivacyContext)
│   │   └── theme/                # BFlowThemeProvider / useBFlowTheme
│   ├── domain/                   # 100% PURO: fórmulas, checklist, deudas, ahorros, cuentas y política de contraseñas
│   │   ├── accounts/             # Saldos de tarjetas de crédito y cuentas débito (ADR 0034)
│   │   ├── analytics/            # Series de los gráficos: historial de 6 meses, distribución, comparativa
│   │   ├── auth/                 # Política de contraseñas del registro (ADR 0026)
│   │   ├── budget/               # Cálculos de ingresos, gastos y flujos netos
│   │   ├── checklist/            # Reglas de disponibilidad, progreso y autogeneración
│   │   ├── date/                 # Manejo inmutable de monthKey y zona horaria Bogotá
│   │   ├── debts/                # Derivación de saldos y abonos de deuda
│   │   ├── models/               # Tipos del dominio (types.ts)
│   │   ├── money/                # Operaciones enteras en COP y formateo
│   │   ├── month-close/          # Lógica de cierre de mes y arrastre a apertura siguiente
│   │   ├── overview/             # Reconstrucción diaria de la curva del mes
│   │   ├── provisions/           # Plan de provisiones y metas (cuotas con Math.ceil)
│   │   ├── savings/              # Fondos de ahorro y proyecciones
│   │   └── text/                 # toSlugId: ids nuevos a partir de un nombre
│   ├── features/                 # Pantallas y componentes por dominio funcional
│   │   ├── accounts/             # Formulario y tarjeta de las cuentas financieras (ADR 0034)
│   │   ├── analytics/            # Cierre de mes, historial y sección «Gráficos»
│   │   ├── auth/                 # Login, registro con política de contraseñas, verificación de correo, perfil, recuperación y limpieza de sesión (`sessionLifecycle.ts`, ADR 0040)
│   │   ├── budget/               # Store global (Zustand, por slices) y hooks que lo leen (useTabStore, useActiveMonthSummaries, useChartHistory)
│   │   ├── checklist/            # Lista de movimientos y filtros
│   │   ├── debts/                # Amortización de deudas, abonos, formulario de deuda (DebtForm) y gráfico de evolución
│   │   ├── onboarding/           # Configuración inicial de usuario nuevo
│   │   ├── savings/              # Tarjetas de fondos, provisiones, sus formularios (SavingsBucketForms, ProvisionItemForm) y gráfico de evolución
│   │   ├── shell/                # WorkspaceShell: cabecera, columna y navegación de cada piel
│   │   └── summary/              # Resumen y curva del mes: escena three.js en las tres pieles (ADR 0032) y respaldo SVG animado
│   └── platform/                 # Adaptadores Modo A vs Modo B
│       ├── appCheck/             # Firebase App Check: reCAPTCHA Enterprise en Web y enganche para un proveedor nativo (ADR 0038)
│       ├── auth/                 # Adaptador de autenticación y correos de cuenta de Firebase Auth (verificación, contraseña, cambio de correo; ADR 0025) y límites de uso: 5 intentos de contraseña y esperas entre envíos (ADR 0026)
│       ├── dialogs/              # confirmDestructive: confirmación de borrados en iOS, Android y Web
│       ├── glass/                # GlassSurface: vidrio (iOS), tonal (Android), plano (Web)
│       ├── haptics/              # Servicio unificado de vibración háptica
│       ├── insets/               # Áreas seguras (borde a borde en Android)
│       ├── media/                # Selección y validación de la foto de perfil
│       ├── mode/                 # Detección de entorno (runtimeMode.ts) y modo vitrina (demoMode.ts)
│       ├── perf/                 # Marcas de rendimiento del arranque y la sincronización (perfMarks.ts)
│       ├── storage/              # Persistencia KV síncrona cifrada (AES-256 + HMAC-SHA256, expo-secure-store + expo-sqlite/kv-store en iOS/Android, localStorage cifrado en Web con el token en sessionStorage; CSPRNG de WebCrypto o expo-crypto, ADR 0027), caché v2 y cola offline
│       ├── system/               # Fondo de la ventana nativa / documento HTML según el tema
│       └── widgets/              # Contrato WidgetSnapshotV2 y puente con los widgets de iOS y Android
├── targets/
│   └── widgets/                  # Target nativo SwiftUI para Widgets de iOS 26
├── AGENTS.md                     # Reglas de ingeniería, roles y Definición de Terminado
├── app.json                      # Configuración de Expo y plugins nativos
├── DESIGN.md                     # Manual y fuente de verdad del Sistema de Diseño
├── firestore.rules               # Reglas declarativas de seguridad de Cloud Firestore
├── package.json                  # Dependencias y scripts de ejecución
└── PERF_BASELINE.md              # Línea base de rendimiento y registro de optimizaciones
```

---

## 🚀 Instalación y Desarrollo Local

### Prerrequisitos
- **Sistema Operativo:** Windows 11, macOS o Linux.
- **Node.js:** Versión `22.x` o superior (se recomienda Node 22 LTS).
- **Gestor de paquetes:** `npm` versión `10.x` o `11.x`.
- **Dispositivo móvil (Opcional):** iPhone físico con la aplicación **Expo Go** instalada desde el App Store.

### Pasos de Instalación

1. **Clonar el repositorio:**
   ```bash
   git clone https://github.com/AleBer2303/BFlow.git
   cd BFlow
   ```

2. **Instalar dependencias:**
   ```bash
   npm ci --legacy-peer-deps
   ```
   *(El script postinstall aplicará automáticamente el parche de almacenamiento para extensiones nativas. Este paso también instala `three`, `expo-gl`, `expo-sqlite`, `expo-secure-store`, `expo-crypto` y `@react-native-community/datetimepicker`, usados por la escena 3D de Resumen, los selectores nativos de fecha en movimientos (ADR 0047) y la persistencia local nativa cifrada con Keychain/Keystore + `expo-sqlite/kv-store` (llaves e IV generados con el CSPRNG nativo); todos vienen incluidos en Expo Go y no requieren configuración adicional).*

3. **Configurar variables de entorno:**
   ```bash
   cp .env.example .env
   ```
   Rellena en `.env` las variables obligatorias de [Variables de Entorno](#-variables-de-entorno) con la configuración de tu proyecto de Firebase (Consola de Firebase → Configuración del proyecto → Tus apps). Los tests y `npm run web:demo` no necesitan ninguna.

4. **Ejecutar verificaciones de calidad:**
   ```bash
   npm run typecheck       # Verificación estricta de TypeScript (0 errores)
   npm run lint            # Chequeo de arquitectura y de enlaces de los Markdown
   npm test                # Suite de tests unitarios, de integración y funcionales por plataforma
   npm run test:domain     # Solo la lógica contable de src/domain
   npm run test:changed    # Solo los tests afectados por los cambios sin confirmar
   ```

5. **Iniciar el servidor de desarrollo:**
   - **En el navegador Web:**
     ```bash
     npm run web
     ```
   - **En Expo Go (iPhone):**
     ```bash
     npm start
     ```
     Escanea el código QR que aparece en la terminal con la cámara de tu iPhone para abrir BFlow en Expo Go.
   - **En Android (emulador o dispositivo con Expo Go):**
     ```bash
     npm run android
     ```
   - **Modo vitrina, para revisar las tres pieles sin credenciales:**
     ```bash
     npm run web:demo
     ```
     Abre `http://localhost:8081/?skin=android`, `?skin=ios` o `?theme=light`. Pasos completos en [`docs/guides/multiplatform-validation-guide.md`](docs/guides/multiplatform-validation-guide.md).

---

## 🛠 Tubería de CI/CD, Compilación y Firma (.ipa)

Toda la automatización de BFlow se ejecuta en **GitHub Actions**:

### 1. `ci.yml` (Puerta de Enlace de Calidad en Linux)
Se ejecuta en cada `push` a las ramas `main` o `develop`, y en cada Pull Request hacia `main` (con `concurrency` cancelando ejecuciones obsoletas):
- Comprueba paridad con el fixture dorado (`scripts/verify-phase0-fixture.test.mjs`) y corre `npm run test:scripts`: release, guardias de workflows y de worklets, compresión de iconos y guardia de enlaces de los Markdown.
- Evalúa la guardia heurística en PRs: cualquier cambio en `src/` debe incluir tests nuevos o actualizados (`scripts/check-src-tests-guard.mjs`).
- Ejecuta `npm run typecheck`, `npm run lint`, restaura/guarda `.jest-cache` con `actions/cache` (fijado por SHA-40) y corre `npm test -- --coverage --ci`.

### 2. `build-ios.yml` y `build-android.yml` (Compilación Nativa Optimizada y Firma Release, ADR 0029 y 0042)
Se ejecutan en `push` a `main` (ignorando cambios exclusivos en `docs/**` y `*.md` mediante `paths-ignore`), en tags `v*`, bajo demanda (`workflow_dispatch`) o desde `release.yml` invocando los workflows reutilizables internos de solo lectura (`_reusable-build-ios.yml` y `_reusable-build-android.yml`), mientras la publicación de GitHub Releases corre en un job separado `publish-release` con `contents: write`:
- **Sin triple ejecución de tests en `main`:** en `push` a `main`, ambos workflows omiten su `quality-gate` interno (ya cubierto por `ci.yml`); en tags `v*` y `workflow_dispatch` sí ejecutan `quality-gate` con caché `.jest-cache`. Todos mantienen `concurrency` con `cancel-in-progress: true` y Actions fijadas por SHA-40.
- **iOS (`_reusable-build-ios.yml` en `macos-26`):** genera el proyecto nativo con `npx expo prebuild --platform ios --clean --no-install`, cachea CocoaPods por `hashFiles('ios/Podfile', 'package-lock.json')`, habilita `ccache` (`~/Library/Caches/ccache`, `USE_CCACHE=1`), compila con `xcodebuild` (`COMPILER_INDEX_STORE_ENABLE=NO`, sin firma) y empaqueta `BFlow-unsigned.ipa`.
- **Android (`_reusable-build-android.yml` en `ubuntu-latest`):** corre bajo el environment `production-release`, decodifica de forma fail-closed la keystore de producción (`ANDROID_KEYSTORE_BASE64`) inyectada por `plugins/withAndroidReleaseSigning.js`, configura JDK 17 y Gradle (`gradle/actions/setup-gradle`), genera el proyecto nativo y compila `BFlow-test.apk` y `BFlow.aab` en **una sola invocación de Gradle** (`./gradlew assembleRelease bundleRelease --no-daemon -PreactNativeArchitectures=arm64-v8a,armeabi-v7a`) con `org.gradle.caching=true` y `org.gradle.parallel=true`, verifica con `keytool` que no esté firmado con certificado debug y limpia la keystore en `if: always()`.

### 3. Instalación en iPhone con `iloader` (Ciclo de 7 Días)
Sigue la guía detallada en [`docs/guides/iloader-signing-guide.md`](docs/guides/iloader-signing-guide.md):
1. Descarga el último `BFlow-unsigned.ipa` desde [GitHub Releases](https://github.com/AleBer2303/BFlow/releases).
2. Conecta tu iPhone por cable a tu PC con Windows 11 y abre **iloader** (o Sideloadly).
3. Selecciona el archivo `.ipa`, ingresa tu Apple ID gratuito e inicia la instalación.
4. **Renovación a los 7 días:** No desinstales la app; simplemente vuelve a conectar el iPhone e instala el `.ipa` encima para conservar todos los datos locales.

---

## 📊 Auditoría Integral de Calidad para Producción

Como parte de la evaluación técnica exhaustiva requerida antes de un lanzamiento masivo en tiendas de aplicaciones (App Store / Google Play / Web PWA), se clasifican los aspectos del proyecto en tres niveles de madurez:

### ✅ Aspectos que Cumplen al 100% con Estándares de Producción
1. **Lógica de Dominio y Cobertura:** Cobertura de `src/domain/` del **98,9 %** en sentencias y **99,0 %** en líneas; **1.542 tests en 124 suites** pasando (medido el 2026-11-27 con `npm test -- --coverage --ci`), verificación con fixture de datos reales y tolerancia cero a flotantes financieros.
2. **Seguridad en Firestore:** Reglas declarativas completas (627 líneas) con validación granular de esquemas, tipos, longitudes y permisos de lectura/escritura cerrados por `request.auth.uid`.
3. **Resiliencia de Red y Optimistic Rollback:** Reversión automática de estado local en Zustand si falla la conexión con Firebase, acompañada de feedback al usuario.
4. **Eficiencia en Capa Gratuita:** Consumo menor a 100 lecturas diarias en Cloud Firestore Spark (< 0,2% del cupo diario).
5. **Doble Modo Estricto:** Capacidad comprobada de correr sin crasheos en Expo Go / Web (Modo A) y compilar binarios nativos con extensiones WidgetKit (Modo B).
6. **Diseño Visual e Inclusividad:** Cumplimiento riguroso de WCAG 2.2 AAA en contraste tipográfico, soporte Dynamic Type, modo oscuro/claro y áreas táctiles de 44pt.
7. **CI/CD Automatizado:** Pipeline en GitHub Actions con guardias heurísticas y publicación automatizada de binarios.

### ✅ Aspectos Existentes Mejorados y Optimizados (Implementado - ADR 0006, ADR 0015 y ADR 0016)
1. **Persistencia Local Cifrada y Caché de Cuenta Offline (2.2.1):**
   - *Solución:* Implementación de `persistentStorageAdapter` con cifrado simétrico autenticado **AES-256-CTR + HMAC-SHA256 (`storageCipher.ts`, ADR 0016)** cuya llave se deriva de un *pepper* de aplicación público (`EXPO_PUBLIC_LOCAL_CIPHER_PEPPER` o el de por defecto; ADR 0027 §2.6) más un token aleatorio de 256 bits generado y custodiado en **`expo-secure-store` (iOS Keychain / Android Keystore)**; custodia directa del token de sesión activa en `expo-secure-store` en nativo (`storageBackend.native.ts` y `authPersistence.native.ts`); almacenamiento del presupuesto cifrado en `expo-sqlite/kv-store` (iOS/Android) y `localStorage` (Web); sobre versionado `v2` en `accountCache` (`{ schemaVersion, uid, savedAt, data }`) con borrado y rotación de llave al cerrar sesión o reiniciar cuenta.
   - *Impacto:* La sesión y la caché de cuenta sobreviven al cierre de la app en iOS, Android y Web hidratando desde el frame 0 sin plantillas ni valores en `$ 0`, y manteniendo el 100% de los datos y tokens locales cifrados e ilegibles fuera de la sesión autenticada.
2. **Modularización del Store Global en Slices (2.2.2):**
   - *Solución:* Descomposición de `useBudgetStore.ts` (originalmente de 1.984 líneas) en 6 slices en `src/features/budget/store/slices/`: `createAuthSlice`, `createSyncSlice`, `createBudgetSlice`, `createDebtsSlice`, `createSavingsSlice` y `createProvisionsSlice`.
   - *Impacto:* `useBudgetStore.ts` reducido a menos de 45 líneas conservando 100% la compatibilidad retroactiva.
3. **Optimización de Renderizado y Componentes Memoizados (2.2.3):**
   - *Solución:* Extracción de `SummaryMovementRow`, `ChecklistRowItem` y `HistoryMonthRowItem` envueltos en `React.memo` para aislar eventos táctiles, animaciones y micro-haptics.
   - *Impacto:* Evita re-renderizados masivos en listas de movimientos al marcar o editar ítems, asegurando 60/120 fps constantes.
4. **Optimización y Compresión de Assets Gráficos (2.2.4):**
   - *Solución:* Creación del script `scripts/optimize-assets.mjs` con filtrado adaptativo PNG (Paeth, Sub, Up, Average) y compresión Deflate nivel 9.
   - *Impacto (ADR 0006):* 1.774 KB → 869 KB en `icon.png` y en `adaptive-icon.png` (−51 %) y 6,4 KB → 4,6 KB en `favicon.png` (−27 %), con píxeles idénticos.
   - *Fase 5 (AUD-07):* `npm run compress:icons` (`scripts/compress-icons.mjs`) comprime casi sin pérdida `icon.png` y `adaptive-icon.png`: **890.512 → 213.164 bytes** cada uno (−76,1 %), 1024 × 1024 sin cambios, error máximo de 3/255 por canal y PSNR de 43,2 dB. `npm run test:scripts` falla si algún icono supera 250 KB.
   - *Hoy (medido el 2026-11-27):* `icon.png` y `adaptive-icon.png` pesan 213.164 bytes cada uno y `favicon.png` 4.741 bytes. Cada icono pesa un 88 % menos que los 1.774 KB de partida.

### 🚀 Aspectos Faltantes para Publicación en Tiendas (App Store / Google Play)
1. ✅ **Configuración de Android en `app.json`** (ADR 0009): bloque `android` con `package`, `versionCode` y `adaptiveIcon`.
2. ✅ **Workflow de Build Android en CI (`build-android.yml`)** (ADR 0009): genera `.apk` de prueba y `.aab` en `ubuntu-latest`. El release se compila con R8; las reglas keep del proyecto las añade `plugins/withAndroidKeepRules.js` en cada prebuild (ADR 0013).
3. **Splash Screen Oficial (`expo-splash-screen`):**
   - *Falta:* Declarar la configuración de pantalla de carga nativa en `app.json` para evitar transiciones en blanco en arranques en frío.
4. ✅ **Flujos de Pruebas E2E en Maestro** (ADR 0023): cinco flujos en `e2e/flows/` sobre el modo vitrina (arranque, pestañas, Checklist, nuevo movimiento, tema) y `e2e.yml` en un emulador Android. Guía en [`e2e/README.md`](e2e/README.md).
   - *Falta:* ejecutarlos por primera vez (no se han corrido en un emulador ni en GitHub) y cubrir el recorrido con cuenta real (registro $\to$ pago $\to$ cierre).
   - **Release de un paso** (ADR 0023): `npm run release -- patch --dry-run` muestra el plan; el workflow `release.yml` pasa la puerta de calidad, crea el tag y publica el `.ipa`, el `.apk` y el `.aab`. Tampoco se ha ejecutado en GitHub.
5. **Monitoreo de Errores y Telemetría en Producción:**
   - *Falta:* Integración de Sentry Expo o Firebase Crashlytics para capturar excepciones no controladas en dispositivos de usuarios finales.
6. **Cumplimiento Legal de Tiendas (Política de Privacidad y Borrado de Cuenta):**
   - *Falta:* Publicar `PRIVACY_POLICY.md` en web pública y habilitar la eliminación completa del usuario en Firebase Auth conforme a la directriz 5.1.1(v) de Apple.

---

## 🔑 Variables de Entorno

La plantilla es [`.env.example`](.env.example); `.env` no se versiona. El código no trae ningún proyecto de Firebase por defecto: el proyecto es el que definan estas variables (ADR 0027).

| Variable | Obligatoria | Uso |
| :--- | :--- | :--- |
| `EXPO_PUBLIC_FIREBASE_API_KEY`, `EXPO_PUBLIC_FIREBASE_PROJECT_ID`, `EXPO_PUBLIC_FIREBASE_APP_ID` | Sí | Sin ellas la app no se conecta a Firebase y lo indica al iniciar sesión |
| `EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN`, `EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET`, `EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID` | No | Resto de la configuración del cliente (`AUTH_DOMAIN` hace falta para entrar con Google en Web) |
| `EXPO_PUBLIC_LOCAL_CIPHER_PEPPER` | No | *Pepper* del cifrado local (ADR 0016). **No es un secreto**: va incrustado en el bundle; la protección es el token del dispositivo (ADR 0027 §2.6). Déjala vacía: cambiarla no aporta seguridad |
| `EXPO_PUBLIC_FIREBASE_APPCHECK_RECAPTCHA_SITE_KEY` | No | Clave de sitio de reCAPTCHA Enterprise: activa App Check en Web (ADR 0038). Es pública |
| `EXPO_PUBLIC_FIREBASE_APPCHECK_NATIVE` | No | `1` activa el enganche de App Check en iOS y Android. Déjala vacía: aún no hay módulo nativo que emita tokens (ADR 0038 §3.2) |

Los tests y `npm run web:demo` no necesitan ninguna: usan un proyecto ficticio sin conexión. Los workflows de build leen las mismas variables de GitHub (Settings → Secrets and variables → Actions → Variables) y fallan si faltan las obligatorias.

---

## 📜 Reglas para Futuros Cambios y Documentación

Todas las contribuciones y cambios en el código deben regirse estrictamente por [`AGENTS.md`](AGENTS.md):
- **Docs-as-Code:** Toda alteración en contratos, modelos o interfaces debe acompañarse de su correspondiente actualización documental en el mismo commit.
- **Criterios de ADR:** Cambios arquitectónicos o de dependencias exigen un nuevo documento en `docs/decisions/`.
- **Definition of Done:** `npm run typecheck` (0 errores), `npm run lint` (0 errores) y `npm test` (100% tests pasando y cobertura de dominio $\ge 90\%$).

---

*Desarrollado con ingeniería rigurosa y pasión por el diseño de interfaces fluidas.*  
*BFlow © 2026.*

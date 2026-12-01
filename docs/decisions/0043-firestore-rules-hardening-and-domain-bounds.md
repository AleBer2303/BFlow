# 0043. Endurecimiento de `firestore.rules`, cotas de dominio y guardia `Int64` en iOS (`SEC-09`, `SEC-10`)

- **Estado:** Aceptado
- **Fecha:** 2026-11-30
- **Contexto:** Fase 5 de remediación de la auditoría integral de seguridad (`docs/Improvements/AUDITS/auditoria_seguridad_completa_y_plan_fases.md`, hallazgos `SEC-09` y `SEC-10`). Aplica `AGENTS.md` §5.2, puntos 2 y 3 (reglas de seguridad en Cloud Firestore y cotas de dominio).
- **Autores:** Architect, QA Engineer, Reviewer y Documentation Expert
- **Tipo Diátaxis:** Explanation

---

## 1. Contexto y problemas identificados

1. **Desajustes entre `firestore.rules`, esquemas Zod y repositorios (`SEC-09`):**
   - `provisionPlans/{planId}` admitía cualquier `planId` y no validaba internamente los elementos de `items`.
   - `monthSnapshots` aceptaba mapas `budget`, `checklist` y `closingSavings` sin `hasOnly()` ni validación interna de tipos/signos, y `closingDebts` sin validación de sus elementos.
   - `recurrence.months` no validaba que sus elementos fueran enteros entre `1` y `12`.
   - `isValidWidgetSnapshot` comprobaba `data.schemaVersion == 2` sin exigir `data.schemaVersion is int`.
   - Faltaban topes de longitud explícitos en `data.id` (`concepts`, `entries`, `debts`, `debtPayments`) y validación `^\d{4}-\d{2}-\d{2}$` en `completedAt`.
   - `toSlugId` en [`slug.ts`](../../src/domain/text/slug.ts) no truncaba el slug resultante, pudiendo generar IDs prefijados mayores a 120 caracteres.
   - `firestoreSchemas.ts` omitía topes `.max()` alineados con las reglas y enviaba `recurringMonthlyTotal` / `totalWithTargetGoal` en `ProvisionPlan`.
   - `reconstructClosedMonthBalances` asignaba `lender: ''` cuando faltaba en el snapshot al reabrir un mes, fallando la serialización posterior; `saveConcept` y `saveDebt` usaban `{ merge: true }` tras `stripUndefinedFields`, impidiendo borrar campos opcionales; `saveSavingsBucket` no usaba `serializeSavingsBucketForFirestore`; y lecturas individuales podían lanzar `ZodError` irrecuperable ante documentos parcialmente inválidos.
2. **Desbordamientos enteros, horizontes temporales y trap `Int64` en Swift (`SEC-10`):**
   - Entradas individuales cercanas a `Number.MAX_SAFE_INTEGER` podían superar `9_007_199_254_740_991` al sumarse en calculadores o al hidratar.
   - `DebtForm` no validaba `Number.isSafeInteger(parsedInstallment)`.
   - `projectDebtPayoff` y `ProvisionItemForm` / `createProvisionsSlice` aceptaban horizontes arbitrariamente grandes capaces de producir años de 5 dígitos (`RangeError` o `monthKey` inválido).
   - `WidgetSnapshotV2.debtPaidFraction` en [`WidgetSnapshotModels.swift`](../../targets/widgets/WidgetSnapshotModels.swift) restaba `initialDebt - totalDebt` sin verificar rangos seguros ni no negatividad, exponiendo a un trap `Int64` ante payloads malformados.

---

## 2. Decisión

### 2.1. Cotas monetarias y temporales en dominio y formularios (`SEC-10`)

- **Cota monetaria individual (`MAX_SINGLE_MONEY_AMOUNT = 9_999_999_999_999`):** Se fija en 13 dígitos (`17` caracteres formateados con separadores de miles en `HeroAmountField` y `AppTextInput` numérico). Esto permite sumar alrededor de 900 partidas individuales sin desbordar `Number.MAX_SAFE_INTEGER` (`9_007_199_254_740_991`).
- **Cota agregada segura (`0..9_007_199_254_740_991` / `±9_007_199_254_740_991`):** Los totales agregados (`monthSnapshots.budget`, `totalClosingDebt`, `provisionPlans.*TotalCop`, `closingSavings`) validan enteros seguros JS y todos los calculadores (`budgetCalculator.ts`, `savingsCalculator.ts`, `financialAccounts.ts`, `provisionCalculator.ts`) operan mediante `sumMoneyIntegers`.
- **Horizonte temporal (`MAX_HORIZON_MONTHS = 1200`, `MAX_MONTH_KEY_YEAR = 9999`):** `addMonthsToMonthKey` rechaza años fuera de `0000..9999`; `projectDebtPayoff` devuelve `estimatedPayoffMonthKey: null` si el horizonte supera `1.200` meses (100 años) o el año proyectado excede `9999`; `ProvisionItemForm`, `createProvisionsSlice` y `provisionItemSpecSchema` acotan `periodMonths` a `1..1200`.
- **Slug de ID (`MAX_SLUG_ID_LENGTH = 60`):** `toSlugId` trunca a máximo `60` caracteres (limpiando `_` finales) para que cualquier ID prefijado (`bucket_`, `prov_`, `exp_`, etc.) respete el tope de 120 caracteres en `firestore.rules`.

### 2.2. Endurecimiento de `firestore.rules`, esquemas Zod y repositorios (`SEC-09`)

- **`provisionPlans/{planId}`:** Restringido a `planId in ['default', 'moto_ideal']`, `id` consistente con `planId`, y validación estructural/de tipos de `items` (`<= 50` elementos, `periodMonths` en `1..1200`, `notes <= 500`).
- **`monthSnapshots/{snapshotId}`:** Validación estricta (`hasAll` + `hasOnly`) de `budget`, `checklist`, `closingDebts` (`<= 50`) y `closingSavings` (respetando enteros con signo `isSignedSafeInt` en flujos y saldos de ahorro).
- **Límite de 1.000 expresiones CEL en Rules v2:** Para mantener cualquier evaluación por debajo del límite de 1.000 expresiones en tiempo de ejecución (verificado contra el emulador local de Firestore) sin bajar el tope de `50` elementos, la validación por elemento se acota a los prefijos (`items` `0..4`, `closingDebts[0]`, `closingSavings.buckets[0]`).
- **Otros endurecimientos en `firestore.rules`:** `recurrence.months` valida enteros `1..12`; `isValidWidgetSnapshot` exige `data.schemaVersion is int`; `completedAt` exige `^\d{4}-\d{2}-\d{2}$`; y se fijan topes de longitud en `data.id` (`120` en conceptos/deudas/cuentas, `160` en entradas, `285` en `debtPayments`).
- **Diferimiento explícito del [ADR 0039](0039-firestore-rules-require-verified-email.md):** Por decisión del propietario, el inventario de cuentas legacy (`NV-05`) aún no se ha completado; por tanto, `isOwner(uid)` conserva su definición actual y `syncUserProfileDocument` en registro no se pospone en esta fase.
- **Repositorios y serialización:**
  - `serializeProvisionPlanForFirestore` omite `recurringMonthlyTotal`, `totalWithTargetGoal` y los alias opcionales no-`Cop` de los ítems.
  - `saveConcept`, `saveDebt`, `saveSavingsBucket` y `saveProvisionPlan` realizan escritura completa sin `{ merge: true }` para que al borrar un campo opcional se elimine también en Firestore; `saveSavingsBucket` serializa con `serializeSavingsBucketForFirestore`.
  - `reconstructClosedMonthBalances` usa `'Sin especificar'` cuando falta `lender` al reabrir un mes.
  - `toggleEntryCompletion`, `addMonthEntry` y `deleteOrResetEntry` toleran documentos malformados mediante `safeParseSingle` / `safeParseList` sin propagar `ZodError` crudo.

### 2.3. Guardia en Swift iOS (`WidgetSnapshotModels.swift`)

- `WidgetSnapshotV2.isValid` exige que todos los montos estén dentro de `±9_007_199_254_740_991` y que los campos no negativos (`totalDebt`, `initialDebt`, ingresos/gastos planificados y ejecutados, `pendingItems[].amount`, etc.) sean `>= 0`.
- `debtPaidFraction` verifica explícitamente `initialDebt > 0`, `totalDebt >= 0` y el rango seguro JS antes de calcular `initialDebt - totalDebt`.

---

## 3. Consecuencias

- **Positivas:** Se elimina la amplificación de escritura/lectura fuera de esquema en Spark, se previene el desbordamiento de enteros en hidratación y cálculos, y el widget iOS descarta payloads corruptos sin sufrir traps `Int64`.
- **Pendiente fuera de esta fase:** Activar `isVerifiedOrExempt()` del [ADR 0039](0039-firestore-rules-require-verified-email.md) una vez completado el inventario `NV-05`.

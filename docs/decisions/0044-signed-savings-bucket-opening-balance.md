# 0044. Saldo de apertura con signo en los bolsillos de ahorro

- **Estado:** Aceptado
- **Fecha:** 2026-12-04
- **Contexto:** Corrige un fallo del cierre de mes encontrado en un iPhone con la app compilada. Ajusta el [ADR 0043](0043-firestore-rules-hardening-and-domain-bounds.md) (cotas de `firestore.rules` y de los esquemas Zod). Aplica `AGENTS.md` §5.2 y §6.2.
- **Autores:** Architect y QA Engineer
- **Tipo Diátaxis:** Explanation

---

## 1. Contexto

Al confirmar el cierre, la app pasaba al mes siguiente y casi al instante volvía al mes anterior con el aviso *"No se pudo registrar el cierre del mes en la nube."*

- El bolsillo `savings` cierra con `saldo anterior + flujo neto + aportes directos` (`calculateMonthlySavingsSummary`). Si en el mes se pagó más de lo que se recibió, ese saldo es **negativo**.
- El snapshot ya lo admite: `closingSavings` y `closingSavings.buckets[].closingBalance` son enteros con signo en Zod y en las reglas (ADR 0043).
- Pero `closeMonthAndRollover` abre el bolsillo del mes siguiente con ese mismo saldo (`nextMonthSavingsBuckets[].openingBalance`), y `savingsBucketSchema.openingBalance` y `isValidSavingsBucket` exigían un entero **no negativo**.
- `persistMonthCloseResult` serializa el bolsillo antes de enviar el lote: `serializeSavingsBucketForFirestore` lanzaba un `ZodError` sin tocar la red. `isPermanentCloudError` trata un `ZodError` como rechazo permanente, así que `executeOptimisticCloudWrite` revertía el cierre optimista en el mismo instante. Aunque Zod lo hubiera dejado pasar, las reglas habrían respondido `permission-denied` y el resultado habría sido el mismo.

## 2. Decisión

- `savingsBucketSchema.openingBalance` usa `signedMoneyIntSchema`: entero seguro entre `-9_999_999_999_999` y `9_999_999_999_999` (el tope de un monto suelto del ADR 0043, ahora a ambos lados).
- `isValidSavingsBucket` usa la función nueva `isSignedMoneyInt(data.openingBalance)` con los mismos límites.
- No se recorta el saldo a `0` al pasar de mes: el déficit es parte de la cuenta y el mes siguiente debe arrancar con él, igual que lo guarda el snapshot.

## 3. Consecuencias

- El cierre de un mes con ahorros en negativo se guarda en la nube y ya no se revierte. Lo cubren `src/data/__tests__/monthCloseNegativeSavings.test.ts` y `src/features/budget/store/__tests__/monthCloseNegativeSavingsStore.test.ts`.
- Un bolsillo con saldo negativo ya guardado se vuelve a leer al hidratar la cuenta. Antes, `safeParseList` lo habría descartado.
- **Las reglas hay que desplegarlas** (`firebase deploy --only firestore:rules`) **antes** de instalar el build nuevo: con el cliente corregido y las reglas viejas, el cierre llega a Firestore y vuelve como `permission-denied`.
- El formulario *Editar fondo* sigue aceptando solo saldos positivos: un bolsillo en negativo aparece con el campo vacío. Escribir un saldo y guardar lo reemplaza; no hay forma de escribir un saldo negativo a mano.
- Sin verificar contra el emulador de Firestore ni en el dispositivo tras el cambio.

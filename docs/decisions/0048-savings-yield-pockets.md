# 0048. Cajitas con rendimiento dentro de cuentas de ahorros y fondos

- **Estado:** Aceptado
- **Fecha:** 2026-12-22
- **Contexto:** Extiende los ADR [0003](0003-domain-model-and-firestore-schema.md), [0034](0034-credit-cards-and-debit-accounts.md) y [0035](0035-offline-queue-integrity-and-cascade-deletes.md). Aplica `AGENTS.md` §5.2 (colección nueva y cambio en `firestore.rules`).
- **Tipo Diátaxis:** Explanation

---

## 1. Contexto y problema

Algunos bancos ofrecen cajitas, bolsillos o fondos digitales: una parte del dinero de una cuenta que gana un porcentaje de rentabilidad. El propietario quiere vincularlas a una cuenta de ahorros o a un fondo, ver cuánto rinden al día y en total, y poder editar o eliminar la información.

El propietario decidió cuatro puntos:

1. La cajita **es parte** de la cuenta o el fondo. Una cuenta de $5.000.000 con una cajita de $2.000.000 sigue sumando $5.000.000.
2. El dinero se mueve **desde la cajita** (Agregar y Retirar). Es un traslado interno: no aparece en el Checklist ni cambia el Flujo Neto.
3. El rendimiento es **automático y corregible** con el saldo real del banco.
4. Los rendimientos suman al **saldo de ahorros**, no a los ingresos.

---

## 2. Decisión

### 2.1. Modelo (`src/domain/savings/savingsPockets.ts`)

`SavingsPocket` guarda solo lo que escribe el usuario: nombre, cuenta o fondo (`parentType`, `parentId`), fecha y saldo de inicio, rendimientos anteriores (`priorYield`), tasas con su fecha (`rates`) y movimientos (`deposit`, `withdrawal`, `balance_check`). **Ni el saldo ni el rendimiento se guardan**: se derivan.

### 2.2. Fórmula

- **Tasa diaria:** `(1 + a)^(1/365)` con tasa efectiva anual y `(1 + m)^(12/365)` con tasa efectiva mensual. No es la conversión nominal de las deudas (`annualToMonthlyRate`). Se admite hasta 100 % en ambos casos. El formulario muestra la tasa equivalente y, si una mensual supera el 3 %, sugiere revisar si es E.A.
- **Capitalización diaria:** lo que gana un día se abona al siguiente. El día de inicio el rendimiento es 0.
- **Enteros:** las fracciones se conservan durante el cálculo y se descartan solo en el saldo. Los rendimientos de los días suman exactamente el acumulado.
- **Cambio de tasa:** aplica desde su fecha, y lo ganado antes no cambia.
- **Ajuste de saldo (`balance_check`):** el saldo pasa a ser el del banco y la diferencia cuenta como rendimiento.
- **Mismo día:** los movimientos se aplican en el orden en que se registraron.

No se descuentan impuestos ni retenciones: el ajuste de saldo cubre esa diferencia.

### 2.3. El rendimiento es una capa sobre el saldo

`withPocketYieldInSavings` y `withPocketYieldInAccounts` suman el rendimiento al fondo o a la cuenta **al leer**. El cierre de mes, los snapshots, `chainMonthlyBalances` y el Flujo Neto no lo conocen, así que las fórmulas y los tests dorados no cambian. Corregir una tasa antigua tampoco deja desactualizado un mes cerrado.

La capa se aplica en:

- `useSavingsSummary` (Resumen, Ahorros y Cierre) y `useFinancialAccountsSummary`.
- `buildMonthlyHistory`: meses abiertos, puntos leídos de snapshots y widgets.
- `buildMonthlyCurve`: día a día. La proyección a fin de mes no incluye rendimientos futuros.

Un mes se ve en su último día, o en el día de hoy si no ha terminado (`resolvePocketCutoffDate`).

`priorYield` solo suma al acumulado de la cajita, porque ya está dentro del saldo de inicio. Por lo mismo, el formulario no admite una fecha de inicio anterior al primer mes de la cuenta o el fondo: ese rendimiento se contaría dos veces.

### 2.4. Validación

`findSavingsPocketIssue` revisa la cajita completa antes de cada cambio. Eliminar un aporte del que depende un retiro posterior se rechaza (`overdrawn`). El formulario comprueba además que la cuenta o el fondo tenga ese dinero disponible.

### 2.5. Datos

1. **Colección** `users/{uid}/savingsPockets/{pocketId}`: un documento por cajita, con hasta 60 tasas y 500 movimientos dentro. Cada carga completa cuesta una consulta más.
2. **`firestore.rules`:** `isValidSavingsPocket` revisa campos, tipos y tamaño de las listas. Cada elemento lo valida Zod, porque las reglas no pueden recorrer listas.
3. **Cascada:** eliminar una cuenta o un fondo elimina sus cajitas, en Firestore, en memoria y en el store, con reversión.
4. **Cola offline:** `save_savings_pocket` y `delete_savings_pocket`.
5. **Reglas sin desplegar:** si Firestore niega la lectura de esta colección, la carga la trata como vacía. Así una versión nueva de la app no deja a nadie sin su cuenta; guardar cajitas falla y se revierte hasta desplegar las reglas.

### 2.6. Interfaz

La sección **Cajitas con rendimiento** va en Ahorros, debajo de los fondos y las cuentas (`SavingsPocketsSection`). Cada tarjeta muestra el saldo, la tasa, lo que gana al día, este mes y el acumulado. Sus acciones son Agregar, Retirar, Ajustar saldo y Ver historial (rendimientos por día o por mes, tasas y movimientos editables). El fondo o la cuenta muestra cuánto está disponible y cuánto en cajitas.

---

## 3. Alternativas descartadas

- **Un fondo más con tasa:** obligaría a registrar traslados como movimientos y contaría dos veces el dinero de la cuenta.
- **Guardar el rendimiento de cada día:** exige un proceso diario o escrituras al abrir la app, y corregir una tasa obligaría a reescribir el historial.
- **Registrar el rendimiento como ingreso:** cambiaría el Flujo Neto, que el propietario quiere dejar igual.

---

## 4. Consecuencias

- Las reglas se desplegaron el 2026-12-22 en el proyecto real; otro proyecto necesita desplegarlas antes de guardar cajitas. No se han ejecutado en el emulador (este equipo no tiene una versión de Java compatible) ni comprobado con una escritura real.
- El cálculo es una estimación: el banco puede redondear, liquidar en otra hora o retener impuestos.
- Los snapshots de meses cerrados guardan el ahorro sin rendimientos; quien los lea directamente debe sumar la capa.
- Dos dispositivos que editen la misma cajita sin conexión se sobrescriben: gana el último en guardar, porque el documento se guarda completo.

# 0046. Aislamiento del flujo neto para movimientos pagados con tarjetas o cuentas

- **Estado:** Aceptado. Enmendado por el [ADR 0049](0049-debit-expenses-count-in-cash-flow.md): los gastos con cuenta corriente o de ahorros sí restan del Flujo Neto.
- **Fecha:** 2026-12-21
- **Contexto:** Extiende el [ADR 0034](0034-credit-cards-and-debit-accounts.md) y aplica `AGENTS.md` §5.2 (cambio en fórmulas de negocio y criterios contables).
- **Autores:** Architect, UI Builder y QA Engineer
- **Tipo Diátaxis:** Explanation

---

## 1. Contexto y problema

Tras introducir tarjetas de crédito y cuentas débito/ahorros vinculadas a movimientos ([ADR 0034](0034-credit-cards-and-debit-accounts.md)), `calculateFinancialAccountMonthSummary` ya descontaba correctamente cada gasto del cupo disponible de la tarjeta (aumentando el saldo pendiente por pagar) o del saldo de la cuenta corriente/ahorros.

Sin embargo, `calculateMonthlyBudgetSummary` (`src/domain/budget/budgetCalculator.ts`) sumaba todos los `MonthEntry` del mes sin distinguir si el movimiento se realizó con una tarjeta o cuenta bancaria. Esto generaba dos distorsiones contables:

1. **Compra con tarjeta de crédito (`accountRole: 'purchase'`):** restaba inmediatamente del **Flujo Neto** (el dinero disponible tras recibir ingresos), aunque el dinero todavía no había salido de caja y el pago de la tarjeta quedaba pendiente. Al registrar luego el **Pago a la tarjeta**, se terminaba descontando el gasto dos veces.
2. **Gasto desde cuenta corriente o de ahorros (`type: 'debit'`):** se descontaba del saldo existente de esa cuenta y, al mismo tiempo, volvía a restarse del **Flujo Neto** del mes.
3. **Reembolso o abono en tarjeta de crédito (`type: 'income'` en cuenta `credit`):** sumaba a los ingresos del mes y al Flujo Neto, cuando en realidad solo reduce la deuda pendiente en la tarjeta.

---

## 2. Decisión

### 2.1. Regla pura de afectación al flujo mensual (`entryAffectsMonthlyCashFlow`)

Se introduce la función pura `entryAffectsMonthlyCashFlow(entry, financialAccounts)` en `src/domain/accounts/financialAccounts.ts` con la siguiente tabla de verdad (definida junto al propietario el 2026-12-21):

| Vínculo del movimiento | Tipo | Rol | ¿Afecta Flujo Neto / Gastos / Ingresos del mes? | Efecto en la cuenta / tarjeta |
| --- | --- | --- | :---: | --- |
| Sin cuenta vinculada (o cuenta eliminada/desconocida) | Gasto o Ingreso | — | **Sí** | Ninguno |
| Tarjeta de crédito (`credit`) | Gasto | `purchase` (o vacío) | **No** | Resta del cupo disponible y sube lo pendiente por pagar |
| Tarjeta de crédito (`credit`) | Gasto | `payment` | **Sí** | Reduce lo pendiente por pagar y recupera cupo |
| Tarjeta de crédito (`credit`) | Ingreso | — | **No** | Reembolso/abono: reduce lo pendiente por pagar |
| Cuenta corriente o ahorros (`debit`) | Gasto | — | **No** | Descuenta directamente del saldo de la cuenta |
| Cuenta corriente o ahorros (`debit`) | Ingreso | — | **Sí** | Suma al saldo de la cuenta y a los ingresos del mes |

### 2.2. Consistencia en todo el dominio, cierres, gráficos y widgets

1. **Presupuesto mensual (`calculateMonthlyBudgetSummary`):** recibe opcionalmente `financialAccounts?: readonly FinancialAccount[]`. Filtra los movimientos del mes con `entryAffectsMonthlyCashFlow` antes de calcular `plannedIncome`, `receivedIncome`, `pendingIncome`, `plannedExpenses`, `paidExpenses`, `pendingExpenses`, `netCashFlow` y `projectedNetFlow`.
   - De este modo se conserva la identidad `netCashFlow === receivedIncome - paidExpenses` y los gastos **pendientes** vinculados a tarjeta (compra) o cuenta débito/ahorros también se excluyen de `projectedNetFlow` y de `Tras pendientes` en Ahorros, evitando saltos en la proyección al marcarlos como pagados.
   - Sin cuentas (o en los tests dorados de `fixtures/october-2026.json`), la función es 100% retrocompatible y mantiene los valores dorados exactos.
2. **Curva del mes (`buildMonthlyCurve`):** recibe opcionalmente `financialAccounts` y aplica el mismo filtro a `incomeDeltas`, `expenseDeltas`, `flowDeltas` y a la parte de `netCashFlow` de `savingsDeltas`, manteniendo los aportes directos a fondos (`contributions`) intactos para que el día 0 y el cierre coincidan exactamente con las tarjetas de Resumen y Ahorros.
3. **Historial y distribución de gastos (`buildMonthlyHistory`, `buildExpenseDistribution`):** reciben opcionalmente `financialAccounts` y excluyen los movimientos que no afectan el flujo mensual, asegurando que la distribución de gastos coincida con `paidExpenses + pendingExpenses` y que los consumos de tarjetas/cuentas vivan en sus tarjetas y en el panel **Tarjetas y Cuentas** de Cierre.
4. **Cierre de mes y cadena de saldos (`closeMonthAndRollover`, `chainMonthlyBalances`, repositorios):** pasan `financialAccounts` al cálculo de presupuesto para congelar snapshots y arrastrar saldos de ahorro con el Flujo Neto real. En `FirestoreBudgetRepository.loadFullCloudAccount` no se agrega ninguna lectura adicional porque `financialAccounts` ya se descarga en paralelo; en `closeMonth` se lee `financialAccounts` en paralelo con `loadMonthWorkspace` sin alterar el contrato de lecturas de `loadMonthWorkspace`.
5. **Widgets (`buildWidgetSnapshot`):** recibe `financialAccounts` y lo propaga a `buildMonthlyHistory` y `calculateMonthlyBudgetSummary` para mantener paridad exacta entre la app y los widgets de iOS/Android.
6. **Checklist y deudas:** los movimientos vinculados a cuentas siguen apareciendo en el checklist y contando para el progreso del mes, y las deudas/aportes a fondos vinculados siguen aplicándose normalmente.
7. **Claridad en formularios (`AccountLinkFields`):** al elegir una tarjeta o cuenta en Nuevo Movimiento o Editar, se muestra una nota breve indicando exactamente si el movimiento afecta solo a la tarjeta/cuenta o también al Flujo Neto.

---

## 3. Consecuencias

- **Positivas:**
  - Comprar con tarjeta de crédito ya no descuenta del Flujo Neto; solo reduce el cupo disponible y aumenta el pendiente por pagar hasta que se registre un pago a la tarjeta.
  - Pagar desde una cuenta corriente o de ahorros descuenta únicamente del saldo de esa cuenta sin afectar el Flujo Neto.
  - Se elimina el doble conteo entre compras con tarjeta y el pago posterior de la tarjeta.
  - La ecuación `Flujo Neto = Ingresos Recibidos - Gastos Pagados` sigue cumpliéndose en Resumen, Curva, Gráficos, Cierre y Widgets.
- **Compensaciones:**
  - Los snapshots de meses ya cerrados anteriormente conservan su `MonthSnapshot` congelado; si un usuario reabre y vuelve a cerrar un mes con movimientos vinculados a cuentas, se recalculará con la nueva regla.
  - Si un usuario elimina una cuenta, sus movimientos históricos dejan de tener una cuenta conocida y, según el [ADR 0034](0034-credit-cards-and-debit-accounts.md), vuelven a tratarse como movimientos sin cuenta vinculada.

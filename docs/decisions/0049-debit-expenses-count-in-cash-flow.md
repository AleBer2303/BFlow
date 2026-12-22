# 0049. Los gastos con cuenta corriente o de ahorros restan del Flujo Neto

- **Estado:** Aceptado
- **Fecha:** 2026-12-22
- **Contexto:** Enmienda el [ADR 0046](0046-account-linked-movements-cashflow-isolation.md) (§2.1) y aplica `AGENTS.md` §5.2 (cambio en fórmulas de negocio).
- **Autores:** Architect, Domain Engineer y QA Engineer
- **Tipo Diátaxis:** Explanation

---

## 1. Contexto y problema

El ADR 0046 dejó fuera del Flujo Neto los gastos pagados desde una cuenta corriente o de ahorros, pero mantuvo dentro sus ingresos. Un ingreso a la cuenta subía el flujo y un gasto desde la misma cuenta no lo bajaba, así que el Flujo Neto y los ahorros quedaban por encima de lo real.

El propietario pidió corregirlo el 2026-12-22: un gasto solo queda fuera del flujo si se paga con tarjeta de crédito.

## 2. Decisión

`entryAffectsMonthlyCashFlow` devuelve `true` para todo movimiento de una cuenta `debit`, corriente o de ahorros. La tabla vigente es:

| Vínculo del movimiento | Tipo | ¿Cuenta en el Flujo Neto? | Efecto en la cuenta o tarjeta |
| --- | --- | :---: | --- |
| Sin cuenta, o cuenta eliminada | Gasto o ingreso | **Sí** | Ninguno |
| Tarjeta de crédito, compra | Gasto | **No** | Resta cupo y sube lo pendiente |
| Tarjeta de crédito, pago | Gasto | **Sí** | Reduce lo pendiente |
| Tarjeta de crédito, reembolso | Ingreso | **No** | Reduce lo pendiente |
| Cuenta corriente o de ahorros | Gasto | **Sí** | Resta del saldo |
| Cuenta corriente o de ahorros | Ingreso | **Sí** | Suma al saldo |

La regla sigue en un único punto. Resumen, curva, gráficos, cierre, cadena de saldos y widgets la toman de ahí.

## 3. Consecuencias

- Un gasto pendiente con débito también resta del flujo proyectado y de «Tras pendientes» en Ahorros.
- El gasto baja el saldo de la cuenta y el Flujo Neto. No se cuenta dos veces: el saldo de las cuentas se muestra aparte y no suma al total de ahorros (ADR 0034).
- Los meses abiertos se recalculan solos. Un mes ya cerrado conserva su snapshot hasta que se reabra y se vuelva a cerrar.
- Los tests dorados no cambian, porque sus movimientos no tienen cuenta vinculada.

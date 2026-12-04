# 0045. Cambios y eliminaciones de movimientos recurrentes entre meses

- **Estado:** Aceptado
- **Fecha:** 2026-12-04
- **Contexto:** Dos fallos reportados por el propietario al usar meses reabiertos. Aplica `AGENTS.md` (cambio de esquema de `concepts` y de `firestore.rules`).
- **Autores:** Architect y QA Engineer
- **Tipo Diátaxis:** Explanation

---

## 1. Contexto

1. **Un movimiento eliminado volvía a aparecer.** Con noviembre de 2026 abierto, el propietario eliminó un gasto. Luego reabrió octubre para ajustar un saldo y volvió a cerrarlo. El gasto eliminado volvía a aparecer en noviembre.
   - Causa: `closeMonthAndRollover` siempre planeaba el mes siguiente con `ensureMonthPlan`. Todo concepto recurrente sin movimiento en noviembre se creaba otra vez, también el eliminado, y `persistMonthCloseResult` lo escribía en Firestore.
   - El mismo cierre reemplazaba `debtsByMonth` y `savingsBucketsByMonth` de noviembre por los que salían de octubre. En el dispositivo se perdían las deudas y los bolsillos creados en noviembre hasta la siguiente carga desde la nube.
2. **La tarjeta de un movimiento no llegaba al mes siguiente.** En noviembre, el propietario vinculó un gasto a una tarjeta de crédito nueva. Al pasar a diciembre, el gasto salía sin la tarjeta.
   - Causa: el vínculo (`accountId` / `accountRole`, ADR 0034) solo se guardaba en el movimiento, y diciembre se planea desde el concepto.
   - Si diciembre ya existía (porque se había reabierto noviembre para editarlo), ningún cambio le llegaba, ni el monto ni el nombre: `ensureMonthPlan` solo crea los movimientos que faltan.

## 2. Decisión

Decisiones del propietario, tomadas el 2026-12-04:

- Al eliminar un movimiento que se repite, la app pregunta si se quita solo de ese mes o también de los siguientes.
- Al editar un movimiento recurrente, el cambio llega a los movimientos pendientes de los meses abiertos posteriores. Nunca toca los ya pagados ni los meses cerrados.

### 2.1. Un mes que ya existe no se vuelve a planear

- `CloseMonthInput.existingNextMonth` (`src/domain/month-close/monthClose.ts`). `closeCurrentMonth` lo pasa cuando el mes siguiente ya está en `availableMonths` y tiene movimientos.
- En ese caso, los movimientos del mes siguiente quedan como están. Las deudas y los bolsillos que salen del mes cerrado se vuelven a calcular, con su saldo de apertura nuevo, y se conservan los que se crearon en el mes siguiente.
- Como un mes existente ya no se vuelve a planear, los cambios de un concepto llegan a los meses posteriores en el momento del cambio (§2.3).

### 2.2. Campos nuevos del concepto

| Campo | Significado |
| --- | --- |
| `defaultAccountId`, `defaultAccountRole` | Tarjeta o cuenta del último movimiento guardado (editado o registrado con un vínculo). `ensureMonthPlan` las usa cuando el mes anterior no tiene un movimiento del concepto (§2.8). |
| `inactiveFromMonthKey` | Primer mes en que el concepto deja de aplicar ("Este y los siguientes"). `isConceptActiveInMonth` lo respeta, así que el concepto no se planea ni se ofrece al añadir un movimiento. |
| `skippedMonthKeys` | Meses de los que se eliminó el movimiento con «Solo este mes» (§2.9). `ensureMonthPlan` no los vuelve a planear. |

- Están en `conceptSchema` (Zod) y en `isValidConcept` de `firestore.rules`.
- Eliminar una cuenta deja `defaultAccountId` en el concepto, igual que el `accountId` de los movimientos (ADR 0034): el dominio ignora los ids sin cuenta.

### 2.3. Propagación a los meses siguientes

`propagateConceptChangeToLaterMonths` (`src/domain/checklist/checklist.ts`) recorre los movimientos del concepto en los meses abiertos desde el mes indicado:

- Solo cambia los movimientos **pendientes**. Lo pagado o recibido es historia, y los meses cerrados no se tocan.
- Aplica únicamente lo que cambió: el nombre, el monto o la tarjeta. Así, editar solo la nota de noviembre no pisa un monto ajustado a mano en diciembre.
- Quita el movimiento pendiente de un mes en el que el cambio detuvo el concepto ("Este y los siguientes", o "Mantener cada mes" apagado). Un pendiente que ya estaba fuera de la recurrencia, como una prima conservada, se deja.
- No crea movimientos que falten. Un mes sin el movimiento puede ser una eliminación de "Solo este mes".

Quién la usa:

- `editEntry` propaga el nombre, el monto y la tarjeta.
- `addOrCompleteMovement` propaga la tarjeta cuando cambia la de por defecto.
- `deleteEntryById(…, { scope: 'following' })` fija `inactiveFromMonthKey` y quita los pendientes posteriores.
- `createCustomConceptAndMovement` planea el concepto nuevo, si es mensual, en los meses abiertos posteriores que ya existen.

### 2.4. Persistencia

- Nuevo método `saveConceptAndLaterEntries` en el repositorio. Escribe en un lote el concepto, los movimientos reescritos y la eliminación de los movimientos quitados con sus `debtPayments` (consulta `in` por lotes de 30).
- Nueva operación `save_concept_and_later_entries` en la cola offline, con su esquema en `PAYLOAD_SCHEMAS` y su caso en `executeQueuedOperation`. No tiene objetivo de compactación (`getOperationTargetKey` devuelve `null`): toca varios movimientos y solo se conserva en orden FIFO.
- La escritura sale después de la del propio movimiento, y solo si esta no fue rechazada. Si la nube la rechaza, se deshace solo el cambio de los meses siguientes (`persistLaterMonthsChange`, `src/features/budget/store/slices/laterMonthsSync.ts`).

### 2.5. Interfaz

- En el checklist, al tocar la papelera de un movimiento cuyo concepto se repite después (`conceptRepeatsAfterMonth`), se despliega `ChecklistDeleteScopeCard`. Nombra el movimiento y su monto, y ofrece dos opciones con el mes escrito, cada una con una frase de lo que pasa: «Solo de diciembre 2026» (`month`) y «De diciembre 2026 en adelante» (`following`, con el tinte de eliminar). «Cancelar» es un botón de texto.
- La tarjeta se abre arriba del checklist, y la papelera puede estar muy abajo. Por eso, cuando la tarjeta termina de montarse, la página sube suave hasta el inicio, con la cabecera de la pestaña a la vista; con *Reducir movimiento*, salta. Lo hace `usePageScroll().scrollToTop` (`KeyboardAwareScrollView`), una vez por apertura. El formulario de editar hace lo mismo.
  - La primera versión subía solo hasta la tarjeta, con un margen. El propietario lo vio cortado: la cabecera quedaba fuera y la tarjeta pegada al borde.
- En este ADR, «Solo este mes» y «Este y los siguientes» nombran esas dos opciones.
- Es una tarjeta de la app y no una alerta del sistema, porque el navegador no tiene alerta con tres opciones.
- Un concepto de un solo mes específico cuenta como puntual y se elimina sin preguntar.

### 2.6. Corrección relacionada

`applyConceptLinkageUpdates` reducía un concepto de meses específicos (por ejemplo, junio y diciembre) al mes editado cada vez que se guardaba uno de sus movimientos. Ahora conserva sus meses y añade el editado si faltaba.

### 2.7. Las reglas de `monthSnapshots` rechazaban todo cierre de mes

- Al publicar las reglas de este ADR también salió a producción la validación detallada de los resúmenes de mes de la auditoría de seguridad (SEC-09, 2026-12-01). Esa validación nunca se había evaluado con el motor de reglas real.
- Al cerrar un mes, el lote escribe `monthSnapshots/{mes}` y `users/{uid}`. Validar el resumen con todos sus rangos superaba el límite de Firestore de 1.000 expresiones evaluadas por solicitud. El cierre fallaba siempre con `permission-denied`.
  - Por eso, al probar en Expo Go, el propietario reabrió octubre y no pudo volver a cerrarlo: octubre, noviembre y diciembre quedaron abiertos.
  - La cuenta conservó sus movimientos y abonos. Se perdieron los resúmenes de octubre y noviembre, que se rehacen al cerrar esos meses otra vez.
- Ahora las reglas validan la forma del resumen: claves exactas, mes, tipos y tamaño de las listas. Los rangos los valida `monthSnapshotSchema` (Zod) antes de escribir.
- Se verificó con el emulador de Firestore y los datos de la cuenta del propietario: falla con las reglas anteriores y pasa con las nuevas. CI no corre el emulador, así que un cambio en estos validadores debe probarse igual.

### 2.8. La tarjeta pasa del mes cerrado al siguiente

- Al cerrar diciembre, enero salió sin las tarjetas de diciembre. Esos vínculos se habían hecho antes de este ADR, cuando el concepto todavía no guardaba `defaultAccountId`, y `ensureMonthPlan` planeaba solo desde el concepto.
- Ahora `ensureMonthPlan` recibe los movimientos del mes anterior (`previousMonthEntries`). Un movimiento planeado empieza con la tarjeta o cuenta que su concepto tuvo ese mes, o sin ninguna si allí no tenía. Solo si el concepto no tiene movimiento en el mes anterior se usa su tarjeta por defecto.
- Lo usan el cierre (`closeMonthAndRollover`, con los movimientos del mes que se cierra) y la carga desde la nube (`withPlannedOpenMonths`, con el mes anterior a cada mes abierto sin movimientos).

### 2.9. «Solo este mes» sobrevive a volver a planear el mes

- El propietario eliminó un gasto de prueba de enero con «Solo de enero 2027» y cerró enero; febrero lo tenía, como debía. Luego eliminó febrero y enero, y volvió a cerrar diciembre: enero volvió a tener el gasto.
- Causa: «Solo este mes» solo borraba el movimiento. Eliminar el mes borra sus movimientos, y el cierre siguiente lo planea desde cero con `ensureMonthPlan` (§2.1 solo protege un mes que existe).
- Ahora el concepto guarda ese mes en `skippedMonthKeys` y `ensureMonthPlan` lo salta. `isConceptActiveInMonth` no cambia: el concepto se sigue ofreciendo al añadir un movimiento en ese mes, y registrarlo de nuevo quita el mes de la lista.
- También se guarda al eliminar un movimiento que no se repite (por ejemplo, de un solo mes específico, o el último mes antes de `inactiveFromMonthKey`), porque volver a planear su mes lo crearía igual.
- Se guardan los 36 meses más recientes. Las reglas revisan que sea una lista de 36 o menos; el formato de cada mes lo valida Zod, como en §2.7. Verificado con el emulador de Firestore.
- Se escribe después del borrado, con `persistLaterMonthsChange` (`save_concept_and_later_entries` sin movimientos). Si la nube rechaza el borrado, no se escribe.
- Los conceptos guardados antes de este cambio no tienen meses saltados: un movimiento eliminado antes con «Solo este mes» todavía puede volver si su mes se elimina y se planea otra vez.

## 3. Consecuencias

- **Positivas:**
  - Volver a cerrar un mes reabierto ya no revive movimientos eliminados ni borra deudas o bolsillos del mes siguiente.
  - Las ediciones y la tarjeta llegan a los meses posteriores.
- **Limitaciones conocidas:**
  - Al volver a cerrar un mes, solo se recalculan los saldos de apertura del mes inmediatamente siguiente. Si hay más meses abiertos después, sus saldos se ajustan en la siguiente carga desde la nube (`chainMonthlyBalances`) o al cerrar cada mes otra vez.
  - Si el mes siguiente estaba cerrado, su resumen congelado no cambia: hay que reabrirlo y cerrarlo.
  - Un concepto creado con «Mantener cada mes» apagado sigue con `specific_months: [mes]`, así que vuelve a aparecer ese mismo mes del año siguiente. Este ADR no lo cambia.
  - `updateConcept` y `deleteConcept` no tienen hoy ningún botón en la interfaz y no se modificaron.
- **Sin verificar:** las reglas de `defaultAccountId` e `inactiveFromMonthKey` contra el emulador de Firestore (las de `monthSnapshots` y `skippedMonthKeys` sí, §2.7 y §2.9), y la tarjeta de eliminación en un dispositivo iOS o Android. Se probó con tests y en el navegador.

/**
 * Cierre de mes con el saldo de "Ahorros" en negativo (gastos pagados > ingresos recibidos).
 *
 * El snapshot ya admite saldos de ahorro con signo, y el bolsillo del mes siguiente abre con ese
 * mismo saldo: el esquema del bolsillo tiene que aceptarlo, o el cierre se rechaza en la nube y la
 * app lo revierte ("No se pudo registrar el cierre del mes en la nube").
 */

import { closeMonthAndRollover } from '../../domain';
import type { MonthEntry, SavingsBucket } from '../../domain/models/types';
import { MAX_SINGLE_MONEY_AMOUNT } from '../../domain/money/money';
import {
  parseSavingsBucketFromFirestore,
  serializeMonthSnapshotForFirestore,
  serializeSavingsBucketForFirestore,
} from '../mappers/firestoreSchemas';

const CLOSING_MONTH = '2026-11';

const overspentEntries: MonthEntry[] = [
  {
    id: `${CLOSING_MONTH}_mercado`,
    monthKey: CLOSING_MONTH,
    conceptId: 'mercado',
    conceptName: 'Mercado',
    type: 'expense',
    group: 'variable',
    plannedAmount: 500_000,
    actualAmount: 500_000,
    status: 'completed',
    completedAt: `${CLOSING_MONTH}-10`,
  },
];

const buckets: SavingsBucket[] = [
  { id: 'savings', name: 'Ahorros', openingBalance: 100_000, monthKey: CLOSING_MONTH },
];

describe('cierre de mes con ahorros en negativo', () => {
  const result = closeMonthAndRollover({
    closingMonthKey: CLOSING_MONTH,
    closedAtIso: '2026-11-30T23:00:00.000Z',
    concepts: [],
    entries: overspentEntries,
    debts: [],
    debtPayments: [],
    savingsBuckets: buckets,
  });

  it('el bolsillo del mes siguiente abre con el saldo negativo del cierre', () => {
    const nextSavings = result.nextMonthSavingsBuckets.find((b) => b.id === 'savings');
    expect(nextSavings?.openingBalance).toBe(-400_000);
    expect(result.snapshot.closingSavings.savingsClosingBalance).toBe(-400_000);
  });

  it('el snapshot y el bolsillo del mes siguiente se serializan sin error', () => {
    expect(() => serializeMonthSnapshotForFirestore(result.snapshot)).not.toThrow();
    for (const bucket of result.nextMonthSavingsBuckets) {
      expect(() =>
        serializeSavingsBucketForFirestore({ ...bucket, monthKey: result.nextMonthKey })
      ).not.toThrow();
    }
  });

  it('un bolsillo guardado con saldo negativo se vuelve a leer', () => {
    const serialized = serializeSavingsBucketForFirestore({
      id: 'savings',
      name: 'Ahorros',
      openingBalance: -400_000,
      monthKey: '2026-12',
    });
    expect(parseSavingsBucketFromFirestore(serialized).openingBalance).toBe(-400_000);
  });

  it('firestore.rules acepta el saldo con signo en savingsBuckets', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs') as { readFileSync: (p: string, enc: string) => string };
    const rules = fs.readFileSync('firestore.rules', 'utf8');
    const start = rules.indexOf('function isValidSavingsBucket(data, bucketId)');
    const end = rules.indexOf('function ', start + 1);
    const bucketRule = rules.slice(start, end);

    expect(start).toBeGreaterThan(-1);
    expect(bucketRule).toContain('isSignedMoneyInt(data.openingBalance)');
    expect(rules).toContain(
      'return val is int && val >= -9999999999999 && val <= 9999999999999;'
    );
    expect(bucketRule).not.toContain('isNonNegativeInt(data.openingBalance)');
  });

  it('sigue rechazando saldos que no son enteros seguros', () => {
    expect(() =>
      serializeSavingsBucketForFirestore({ id: 'savings', name: 'Ahorros', openingBalance: 1.5 })
    ).toThrow();
    expect(() =>
      serializeSavingsBucketForFirestore({
        id: 'savings',
        name: 'Ahorros',
        openingBalance: Number.MAX_SAFE_INTEGER + 2,
      })
    ).toThrow();
    expect(() =>
      serializeSavingsBucketForFirestore({
        id: 'savings',
        name: 'Ahorros',
        openingBalance: -MAX_SINGLE_MONEY_AMOUNT - 1,
      })
    ).toThrow(/safe integer between/);
  });
});

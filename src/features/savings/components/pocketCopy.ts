/**
 * src/features/savings/components/pocketCopy.ts
 *
 * Texts and shared types of the yield pockets ("cajitas", ADR 0048) in the Savings tab.
 */

import type {
  SavingsPocketIssue,
  SavingsPocketMovementKind,
  SavingsPocketParentType,
  SavingsPocketRatePeriod,
} from '../../../domain';

/** A savings account or fund that can hold pockets, as seen in the active month. */
export interface PocketParentOption {
  type: SavingsPocketParentType;
  id: string;
  name: string;
  /** Its balance minus what is already inside its pockets. */
  available: number;
  /**
   * First day its balance is tracked in the app. A pocket cannot start before: that yield is
   * already in the parent's opening balance and would count twice.
   */
  trackedSince: string;
}

export function pocketParentKey(parent: { type: SavingsPocketParentType; id: string }): string {
  return `${parent.type}:${parent.id}`;
}

export const POCKET_ISSUE_MESSAGES: Record<SavingsPocketIssue, string> = {
  missing_name: 'Escribe el nombre de la cajita.',
  missing_parent: 'Elige la cuenta o el fondo donde está la cajita.',
  invalid_date: 'Elige una fecha válida.',
  future_date: 'La fecha no puede ser posterior a hoy.',
  before_opening: 'Hay movimientos anteriores a la fecha de inicio de la cajita.',
  invalid_amount: 'Ingresa un monto válido.',
  prior_yield_above_balance: 'Los rendimientos anteriores no pueden superar el saldo de la cajita.',
  invalid_rate: 'Ingresa una tasa mayor que 0 y de máximo 100 %.',
  too_many_records: 'Esta cajita ya no admite más registros.',
  overdrawn: 'Con este cambio, la cajita quedaría sin saldo suficiente para uno de sus retiros.',
};

export const POCKET_MOVEMENT_LABELS: Record<SavingsPocketMovementKind, string> = {
  deposit: 'Aporte',
  withdrawal: 'Retiro',
  balance_check: 'Ajuste de saldo',
};

/** Reads "9,25" or "9.25"; NaN when it is not a number. */
export function parseRateInput(text: string): number {
  const clean = text.replace('%', '').replace(',', '.').trim();
  return /^\d+(\.\d+)?$/.test(clean) ? Number(clean) : NaN;
}

export function formatRateInput(rate: number): string {
  return String(rate).replace('.', ',');
}

export function formatPocketRate(rate: number, period: SavingsPocketRatePeriod): string {
  return `${formatRateInput(rate)} % ${period === 'annual' ? 'E.A.' : 'mensual'}`;
}

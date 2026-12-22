/**
 * src/features/budget/store/useBudgetStore.ts
 *
 * Reactive Zustand store for BFlow orchestrating domain calculators,
 * Authentication Gate, persistent cloud session, example budget for the showcase mode,
 * month rollover and real-time Cloud Firestore synchronization.
 *
 * Modularized into focused domain slices:
 * - createAuthSlice: user profile, authentication, onboarding, account reset
 * - createSyncSlice: tabs, active month, cloud workspace & account hydration, widgets
 * - createBudgetSlice: concepts, entries/movements, month close/reopen/delete
 * - createDebtsSlice: debts by month, installment cascading, interest calculation
 * - createSavingsSlice: savings buckets, opening balances, savings linkages
 * - createProvisionsSlice: provisions plan, recurring funds, target goals
 * - createAccountsSlice: credit cards and debit accounts linked to movements (ADR 0034)
 * - createPocketsSlice: yield pockets inside savings accounts and funds (ADR 0048)
 */

import { create } from 'zustand';
import { startPersistedAccountAutoSave } from './persistedAccountFields';
import {
  createAccountsSlice,
  createAuthSlice,
  createBudgetSlice,
  createDebtsSlice,
  createPocketsSlice,
  createProvisionsSlice,
  createSavingsSlice,
  createSyncSlice,
  getStoreInitialState,
  type BudgetStoreState,
} from './slices';

export * from './slices';

export const useBudgetStore = create<BudgetStoreState>((set, get, store) => ({
  ...getStoreInitialState(),
  ...createAuthSlice(set, get, store),
  ...createSyncSlice(set, get, store),
  ...createBudgetSlice(set, get, store),
  ...createDebtsSlice(set, get, store),
  ...createSavingsSlice(set, get, store),
  ...createProvisionsSlice(set, get, store),
  ...createAccountsSlice(set, get, store),
  ...createPocketsSlice(set, get, store),
}));

// Single trigger of the device cache save (OPT-02).
startPersistedAccountAutoSave(useBudgetStore);

/**
 * src/platform/storage/amountPrivacyPreference.ts
 *
 * Device-local preference for masking monetary amounts (`bflow.preferences.amounts_hidden.v1`).
 * Lives in `src/platform/` so both `AmountPrivacyContext` (UI) and `sliceTypes` (widget sync)
 * can read it without introducing cross-layer imports.
 */

import { persistentStorage } from './persistentStorageAdapter';

export const AMOUNTS_HIDDEN_STORAGE_KEY = 'bflow.preferences.amounts_hidden.v1';

export function readAmountsHiddenPreference(): boolean {
  try {
    return persistentStorage.getItem<boolean>(AMOUNTS_HIDDEN_STORAGE_KEY) === true;
  } catch {
    return false;
  }
}

export function writeAmountsHiddenPreference(hidden: boolean): void {
  try {
    persistentStorage.setItem(AMOUNTS_HIDDEN_STORAGE_KEY, hidden);
  } catch {
    // Not remembered on this device; the switch still works for the session.
  }
}

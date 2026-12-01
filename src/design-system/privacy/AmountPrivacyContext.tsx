/**
 * src/design-system/privacy/AmountPrivacyContext.tsx
 *
 * Privacy mode for money: one switch (the eye next to the net flow, in Summary) hides every
 * amount the app shows, on every tab, until it is switched back.
 *
 * Every amount on screen is written through `formatAmount` (or `CurrencyText`, which uses it),
 * never through `formatCurrency` directly, so nothing escapes the switch. A hidden amount is
 * one fixed mask: its length says nothing about the figure, and neither does its sign.
 * Accessibility labels use the same formatter, so a screen reader does not read it out either.
 *
 * The choice is remembered on this device (`persistentStorage`). Outside a provider (unit tests,
 * isolated previews) amounts are visible and the switch does nothing.
 */

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  formatCurrency,
  formatCurrencyCompact,
  formatSignedCurrency,
} from '../../domain/money/money';
import {
  AMOUNTS_HIDDEN_STORAGE_KEY,
  readAmountsHiddenPreference,
  writeAmountsHiddenPreference,
} from '../../platform/storage/amountPrivacyPreference';

/** What every hidden amount shows, whatever its size or sign. */
export const HIDDEN_AMOUNT_TEXT = '$ ••••••';
/** Hidden amount in a tight spot (chart axis ticks). */
export const HIDDEN_AMOUNT_COMPACT_TEXT = '•••';

export { AMOUNTS_HIDDEN_STORAGE_KEY };

export interface AmountPrivacyContextValue {
  amountsHidden: boolean;
  setAmountsHidden: (hidden: boolean) => void;
  toggleAmountsHidden: () => void;
  /** `formatCurrency`, or the mask while amounts are hidden. */
  formatAmount: (amount: number) => string;
  /** `formatCurrencyCompact`, or the short mask while amounts are hidden. */
  formatAmountCompact: (amount: number) => string;
  /** `formatSignedCurrency` ("+ $ 1.000"), or the mask, without its sign, while hidden. */
  formatSignedAmount: (amount: number) => string;
}

const VISIBLE_AMOUNTS: AmountPrivacyContextValue = {
  amountsHidden: false,
  setAmountsHidden: () => undefined,
  toggleAmountsHidden: () => undefined,
  formatAmount: formatCurrency,
  formatAmountCompact: formatCurrencyCompact,
  formatSignedAmount: formatSignedCurrency,
};

const AmountPrivacyContext = createContext<AmountPrivacyContextValue>(VISIBLE_AMOUNTS);

export interface AmountPrivacyProviderProps {
  children: React.ReactNode;
  /** Starting state; by default, what this device remembered. */
  initialHidden?: boolean;
  /** Called after `amountsHidden` changes (e.g. to refresh home-screen widgets). */
  onAmountsHiddenChange?: (hidden: boolean) => void;
}

export function AmountPrivacyProvider({
  children,
  initialHidden,
  onAmountsHiddenChange,
}: AmountPrivacyProviderProps): React.JSX.Element {
  const [amountsHidden, setHiddenState] = useState<boolean>(
    () => initialHidden ?? readAmountsHiddenPreference()
  );
  const isInitialMountRef = useRef(true);
  const onChangeRef = useRef(onAmountsHiddenChange);
  onChangeRef.current = onAmountsHiddenChange;

  useEffect(() => {
    if (isInitialMountRef.current) {
      isInitialMountRef.current = false;
      return;
    }
    onChangeRef.current?.(amountsHidden);
  }, [amountsHidden]);

  const setAmountsHidden = useCallback((hidden: boolean) => {
    setHiddenState(hidden);
    writeAmountsHiddenPreference(hidden);
  }, []);

  const toggleAmountsHidden = useCallback(() => {
    setHiddenState((previous) => {
      const next = !previous;
      writeAmountsHiddenPreference(next);
      return next;
    });
  }, []);

  const value = useMemo<AmountPrivacyContextValue>(
    () => ({
      amountsHidden,
      setAmountsHidden,
      toggleAmountsHidden,
      formatAmount: amountsHidden ? () => HIDDEN_AMOUNT_TEXT : formatCurrency,
      formatAmountCompact: amountsHidden ? () => HIDDEN_AMOUNT_COMPACT_TEXT : formatCurrencyCompact,
      formatSignedAmount: amountsHidden ? () => HIDDEN_AMOUNT_TEXT : formatSignedCurrency,
    }),
    [amountsHidden, setAmountsHidden, toggleAmountsHidden]
  );

  return <AmountPrivacyContext.Provider value={value}>{children}</AmountPrivacyContext.Provider>;
}

export function useAmountPrivacy(): AmountPrivacyContextValue {
  return useContext(AmountPrivacyContext);
}

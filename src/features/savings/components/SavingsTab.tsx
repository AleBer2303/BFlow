/**
 * src/features/savings/components/SavingsTab.tsx
 *
 * Container of the Savings tab: reads only the savings and provision data it shows, plus
 * the month-by-month history for the savings chart (Phase 6), and the savings bank accounts
 * with their month summary (ADR 0034) and the yield pockets inside both (ADR 0048).
 */

import React, { useCallback, useMemo } from 'react';
import { View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';
import { ScrollRevealSection, hapticService, useBFlowTheme } from '../../../design-system';
import {
  useActiveMonthKey,
  useBudgetSummary,
  useFinancialAccounts,
  useFinancialAccountsSummary,
  useProvisionPlanSummary,
  useSavingsSummary,
} from '../../budget/hooks/useActiveMonthSummaries';
import { formatFinancialAccountLabel, toAppIsoDate } from '../../../domain';
import { useChartHistory } from '../../budget/hooks/useChartHistory';
import { useTabStore } from '../../budget/hooks/useTabStore';
import {
  SavingsAndProvisionsView,
  type SavingsAndProvisionsViewProps,
} from './SavingsAndProvisionsView';
import type { PocketParentOption } from './pocketCopy';
import { SavingsPocketsSection, type SavingsPocketActions } from './SavingsPocketsSection';
import { SavingsTrendCharts } from './SavingsTrendCharts';

type Props = SavingsAndProvisionsViewProps;

export const SavingsTab = React.memo(function SavingsTab(): React.JSX.Element {
  const monthKey = useActiveMonthKey();
  const budget = useBudgetSummary();
  const savingsSummary = useSavingsSummary(budget);
  const provisionSummary = useProvisionPlanSummary(savingsSummary);
  const provisionPlan = useTabStore((state) => state.provisionPlan);
  const history = useChartHistory();
  const savingsAccounts = useFinancialAccounts('savings');
  const savingsAccountsSummary = useFinancialAccountsSummary('savings');
  const savingsPockets = useTabStore((state) => state.savingsPockets);
  const savingsBucketsByMonth = useTabStore((state) => state.savingsBucketsByMonth);
  const { spacing } = useBFlowTheme();
  const actions = useTabStore(
    useShallow((state) => ({
      updateSavingsOpeningBalance: state.updateSavingsOpeningBalance,
      createSavingsBucket: state.createSavingsBucket,
      deleteSavingsBucket: state.deleteSavingsBucket,
      saveProvisionItem: state.saveProvisionItem,
      deleteProvisionItem: state.deleteProvisionItem,
      createFinancialAccount: state.createFinancialAccount,
      updateFinancialAccount: state.updateFinancialAccount,
      deleteFinancialAccount: state.deleteFinancialAccount,
    }))
  );

  const pocketActions = useTabStore(
    useShallow(
      (state): SavingsPocketActions => ({
        createSavingsPocket: state.createSavingsPocket,
        updateSavingsPocket: state.updateSavingsPocket,
        saveSavingsPocketMovement: state.saveSavingsPocketMovement,
        deleteSavingsPocketMovement: state.deleteSavingsPocketMovement,
        deleteSavingsPocket: state.deleteSavingsPocket,
      })
    )
  );
  const pocketParents = useMemo<PocketParentOption[]>(() => {
    const firstMonthOf = (bucketId: string): string =>
      Object.keys(savingsBucketsByMonth)
        .sort()
        .find((key) => savingsBucketsByMonth[key]?.some((bucket) => bucket.id === bucketId)) ??
      monthKey;
    const funds = [
      ...(savingsSummary.hasReserveBucket ? [savingsSummary.reserve] : []),
      ...(savingsSummary.hasSavingsBucket ? [savingsSummary.savings] : []),
      ...savingsSummary.customBuckets,
    ];
    return [
      ...savingsAccountsSummary.accounts.map((account): PocketParentOption => ({
        type: 'account',
        id: account.accountId,
        name: formatFinancialAccountLabel(account),
        available: account.closingBalance - (account.pockets?.pocketsBalance ?? 0),
        trackedSince: `${
          savingsAccounts.find((a) => a.id === account.accountId)?.openingMonthKey ?? monthKey
        }-01`,
      })),
      ...funds.map((fund): PocketParentOption => ({
        type: 'bucket',
        id: fund.bucketId,
        name: fund.name,
        available: fund.currentBalance - (fund.pockets?.pocketsBalance ?? 0),
        trackedSince: `${firstMonthOf(fund.bucketId)}-01`,
      })),
    ];
  }, [monthKey, savingsAccounts, savingsAccountsSummary, savingsBucketsByMonth, savingsSummary]);

  const handleUpdateOpeningBalance = useCallback<NonNullable<Props['onUpdateOpeningBalance']>>(
    (bucketId, newBalanceCop, newName) => {
      hapticService.trigger('success');
      void actions.updateSavingsOpeningBalance(monthKey, bucketId, newBalanceCop, newName);
    },
    [actions, monthKey]
  );
  const handleCreateSavingsBucket = useCallback<NonNullable<Props['onCreateSavingsBucket']>>(
    (name, openingBalanceCop) => {
      hapticService.trigger('success');
      void actions.createSavingsBucket(monthKey, name, openingBalanceCop);
    },
    [actions, monthKey]
  );
  const handleDeleteSavingsBucket = useCallback<NonNullable<Props['onDeleteSavingsBucket']>>(
    (bucketId) => {
      hapticService.trigger('warning');
      void actions.deleteSavingsBucket(monthKey, bucketId);
    },
    [actions, monthKey]
  );
  const handleSaveProvisionItem = useCallback<NonNullable<Props['onSaveProvisionItem']>>(
    (item) => {
      hapticService.trigger('success');
      void actions.saveProvisionItem(item);
    },
    [actions]
  );
  const handleDeleteProvisionItem = useCallback<NonNullable<Props['onDeleteProvisionItem']>>(
    (itemId) => {
      hapticService.trigger('warning');
      void actions.deleteProvisionItem(itemId);
    },
    [actions]
  );

  const handleCreateAccount = useCallback<NonNullable<Props['onCreateAccount']>>(
    (input) => {
      hapticService.trigger('success');
      void actions.createFinancialAccount(monthKey, input);
    },
    [actions, monthKey]
  );
  const handleUpdateAccount = useCallback<NonNullable<Props['onUpdateAccount']>>(
    (accountId, updates) => {
      hapticService.trigger('success');
      void actions.updateFinancialAccount(accountId, updates);
    },
    [actions]
  );
  const handleDeleteAccount = useCallback<NonNullable<Props['onDeleteAccount']>>(
    (accountId) => {
      hapticService.trigger('warning');
      void actions.deleteFinancialAccount(accountId);
    },
    [actions]
  );

  return (
    <View style={{ gap: spacing.md }}>
      <SavingsAndProvisionsView
        savingsSummary={savingsSummary}
        provisionPlanSummary={provisionSummary}
        provisionPlan={provisionPlan}
        onUpdateOpeningBalance={handleUpdateOpeningBalance}
        onCreateSavingsBucket={handleCreateSavingsBucket}
        onDeleteSavingsBucket={handleDeleteSavingsBucket}
        onSaveProvisionItem={handleSaveProvisionItem}
        onDeleteProvisionItem={handleDeleteProvisionItem}
        savingsAccounts={savingsAccounts}
        savingsAccountsSummary={savingsAccountsSummary}
        onCreateAccount={handleCreateAccount}
        onUpdateAccount={handleUpdateAccount}
        onDeleteAccount={handleDeleteAccount}
        pocketsSection={
          <SavingsPocketsSection
            pockets={savingsPockets}
            parents={pocketParents}
            monthKey={monthKey}
            todayIso={toAppIsoDate()}
            actions={pocketActions}
          />
        }
      />
      <ScrollRevealSection>
        <SavingsTrendCharts history={history} />
      </ScrollRevealSection>
    </View>
  );
});

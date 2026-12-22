/**
 * src/features/budget/store/slices/sliceTypes.ts
 *
 * Common types, interfaces, state schemas and pure helper functions
 * for BFlow's modular Zustand store slices.
 */

import type { StateCreator } from 'zustand';
import {
  EMPTY_PROVISION_PLAN,
  ensureStandardSavingsBuckets,
  FirestoreBudgetRepository,
  type FullCloudAccountData,
} from '../../../../data/repositories/budgetRepository';
import { buildSampleWorkspace } from '../../../../data/sample/sampleWorkspace';
import {
  getMonthNumberFromMonthKey,
  sumMoneyIntegers,
  toAppMonthKey,
  type AccountMovementRole,
  type CloseMonthResult,
  type Concept,
  type ConceptGroup,
  type ConceptType,
  type Debt,
  type DebtInterestRateType,
  type DebtPayment,
  type DebitAccountKind,
  type FinancialAccount,
  type FinancialAccountType,
  type ProvisionPlan,
  type MonthEntry,
  type MonthSnapshot,
  type ProvisionItemSpec,
  type RegisterOrCompleteMovementInput,
  type SavingsBucket,
  type SavingsPocket,
  type SavingsPocketIssue,
  type SavingsPocketMovementKind,
  type SavingsPocketParentType,
  type SavingsPocketRatePeriod,
} from '../../../../domain';
import {
  DEMO_USER,
  loadPersistedSession,
  type BFlowAuthUser,
} from '../../../../platform/auth/authAdapter';
import { isDemoModeEnabled } from '../../../../platform/mode/demoMode';
import {
  loadPersistedAccount,
  savePersistedAccount,
} from '../../../../platform/storage/accountCache';
import { readAmountsHiddenPreference } from '../../../../platform/storage/amountPrivacyPreference';
import {
  getPendingOfflineWritesCount,
} from '../../../../platform/storage/offlineWriteQueue';
import { scheduleCloudWidgetSnapshotWrite } from '../../../../data/repositories/widgetSnapshotRepository';
import {
  buildWidgetSnapshot,
  resolveWidgetMonthKey,
  syncWidgetSnapshot,
  type WidgetSyncResult,
} from '../../../../platform/widgets';

export type BFlowWorkspaceTab =
  | 'summary'
  | 'checklist'
  | 'debts'
  | 'savings'
  | 'analytics'
  | 'account';

export interface EditEntryUpdates {
  conceptName: string;
  actualAmount: number;
  plannedAmount?: number;
  note?: string;
  targetDebtId?: string | null;
  savingsBucketId?: string | null;
  persistMonthly?: boolean;
  /** Card or account the movement went through (ADR 0034); null removes the link. */
  accountId?: string | null;
  accountRole?: AccountMovementRole | null;
  /** Timely payment / expected date (`YYYY-MM-DD`, ADR 0047); null clears it. */
  dueDate?: string | null;
  /** Effective payment / receipt date (`YYYY-MM-DD`, ADR 0047); setting marks completed, null returns to pending. */
  completedAt?: string | null;
}

export interface CreateCustomConceptInput {
  monthKey: string;
  name: string;
  type: ConceptType;
  group: ConceptGroup;
  amount?: number;
  amountCop?: number;
  note?: string;
  targetDebtId?: string | null;
  savingsBucketId?: string | null;
  persistMonthly?: boolean;
  markCompleted?: boolean;
  accountId?: string | null;
  accountRole?: AccountMovementRole | null;
  /** Timely payment / expected date (`YYYY-MM-DD`, ADR 0047). */
  dueDate?: string;
  /** Effective payment / receipt date (`YYYY-MM-DD`, ADR 0047). When provided, creates the entry as completed. */
  completedAt?: string;
}

/** Fields of a credit card or debit account entered in the Debts form (ADR 0034). */
export interface FinancialAccountInput {
  type: FinancialAccountType;
  name: string;
  institution: string;
  lastFourDigits?: string;
  openingBalance: number;
  creditLimit?: number;
  statementDay?: number;
  paymentDueDay?: number;
  monthlyInterestRate?: number;
  debitKind?: DebitAccountKind;
}

/** Same fields without the type, which never changes once the account exists. */
export type FinancialAccountUpdates = Omit<FinancialAccountInput, 'type'>;

/** Fields of a yield pocket entered in the Savings form (ADR 0048). */
export interface SavingsPocketInput {
  name: string;
  parentType: SavingsPocketParentType;
  parentId: string;
  openedOn: string;
  openingBalance: number;
  priorYield?: number;
  rate: number;
  ratePeriod: SavingsPocketRatePeriod;
  /** Editing: day the new rate starts; ignored when the rate did not change. */
  rateFromDate?: string;
}

export interface SavingsPocketMovementInput {
  /** Movement being edited; without it a new one is added. */
  id?: string;
  kind: SavingsPocketMovementKind;
  date: string;
  amount: number;
}

export interface SaveProvisionItemInput {
  id?: string;
  name: string;
  amount: number;
  periodMonths: number;
  priority: string;
  kind: 'recurring' | 'target_goal';
  notes?: string;
}

/** A credit card or debit account registered in the onboarding; `key` becomes its id. */
export type OnboardingFinancialAccountInput = FinancialAccountInput & { key: string };

export interface InitialOnboardingConfigInput {
  monthKey: string;
  incomes: Array<{
    name: string;
    amountCop: number;
    group: ConceptGroup;
    persistMonthly: boolean;
    completed?: boolean;
    /** Timely payment / expected date (`YYYY-MM-DD`, ADR 0047). */
    dueDate?: string;
    /** Effective receipt date (`YYYY-MM-DD`, ADR 0047). When provided, marks the movement as received. */
    completedAt?: string;
    /** Key of the onboarding account where it is received (ADR 0034). */
    accountKey?: string | null;
  }>;
  expenses: Array<{
    name: string;
    amountCop: number;
    group: ConceptGroup;
    persistMonthly: boolean;
    targetDebtKey?: string | null;
    savingsBucketKey?: string | null;
    completed?: boolean;
    /** Timely payment / due date (`YYYY-MM-DD`, ADR 0047). */
    dueDate?: string;
    /** Effective payment date (`YYYY-MM-DD`, ADR 0047). When provided, marks the movement as paid. */
    completedAt?: string;
    /** Key of the onboarding account it is paid with (ADR 0034). */
    accountKey?: string | null;
    /** With a credit card: a purchase (default) or a payment to the card. */
    accountRole?: AccountMovementRole;
  }>;
  /** Credit cards, checking accounts and savings accounts (ADR 0034). */
  financialAccounts?: OnboardingFinancialAccountInput[];
  debts: Array<{
    key?: string;
    name: string;
    lender: string;
    openingBalanceCop: number;
    interestRate?: number;
    interestRateType?: DebtInterestRateType;
    monthlyInstallmentCop?: number;
  }>;
  savingsBuckets: Array<{
    id?: string;
    name: string;
    openingBalanceCop: number;
  }>;
  provisions?: Array<{
    name: string;
    amountCop: number;
    periodMonths: number;
    priority: string;
    kind: 'recurring' | 'target_goal';
    notes?: string;
  }>;
}

export type ProfileSaveStatus = 'synced' | 'queued' | 'rejected' | 'local';

export interface AuthSlice {
  authUser: BFlowAuthUser | null;
  needsOnboarding: boolean;

  setAuthUser: (user: BFlowAuthUser | null) => void;
  /**
   * Guarda el nombre y la meta en la sesión y en `users/{uid}`. Sin red el cambio queda en
   * cola (`queued`); si el servidor lo rechaza se revierte (`rejected`). Las sesiones locales
   * resuelven `local`. El correo no se edita aquí: cambia solo con el enlace de Firebase Auth
   * (ADR 0025).
   */
  updateAuthUserProfile: (updates: {
    displayName?: string;
    financialGoal?: string;
    photoUrl?: string;
  }) => Promise<ProfileSaveStatus>;
  clearWorkspaceSession: () => void;
  requireAuthenticationGate: () => void;
  setNeedsOnboarding: (needsOnboarding: boolean) => void;
  completeInitialAccountSetup: (input: InitialOnboardingConfigInput) => Promise<void>;
  resetFullAccount: (newStartMonthKey?: string) => Promise<void>;
  deleteUserAccount: (options?: {
    currentPassword?: string;
    googleIdToken?: string;
  }) => Promise<void>;
}

export interface SyncSlice {
  activeTab: BFlowWorkspaceTab;
  activeMonthKey: string;
  availableMonths: string[];
  syncMessage: string;
  isSyncing: boolean;
  isAccountHydrated: boolean;
  pendingOfflineWritesCount: number;

  setActiveTab: (tab: BFlowWorkspaceTab) => void;
  setActiveMonthKey: (monthKey: string) => void;
  setSyncStatus: (message: string, isSyncing?: boolean) => void;
  applyFullCloudAccount: (payload: FullCloudAccountData) => void;
  syncActiveWidget: () => Promise<WidgetSyncResult>;
  flushOfflineWrites: () => Promise<void>;
  refreshPendingOfflineWritesCount: () => void;
  syncUserCloudAccount: (
    user: BFlowAuthUser,
    options?: { isRegistration?: boolean; forceFullSync?: boolean }
  ) => Promise<void>;
}

/** ADR 0045: "Solo este mes" or "Este y los siguientes". */
export type EntryDeleteScope = 'month' | 'following';

export interface BudgetSlice {
  concepts: Concept[];
  entries: MonthEntry[];
  closedSnapshots: Record<string, MonthSnapshot>;

  toggleEntryStatus: (entryId: string, completedAtDateIso?: string) => Promise<void>;
  addOrCompleteMovement: (
    input: RegisterOrCompleteMovementInput & {
      targetDebtId?: string | null;
      savingsBucketId?: string | null;
      accountId?: string | null;
      accountRole?: AccountMovementRole | null;
    }
  ) => Promise<void>;
  createCustomConceptAndMovement: (input: CreateCustomConceptInput) => Promise<void>;
  updateConcept: (
    conceptId: string,
    updates: {
      name?: string;
      defaultAmount?: number;
      group?: ConceptGroup;
      targetDebtId?: string | null;
      savingsBucketId?: string | null;
      persistMonthly?: boolean;
    }
  ) => Promise<void>;
  deleteConcept: (conceptId: string) => Promise<void>;
  editEntry: (entryId: string, updates: EditEntryUpdates) => Promise<void>;
  /**
   * Deletes a movement. `scope: 'following'` (ADR 0045) also stops its concept from that month
   * on and removes its pending movements from the next open months.
   */
  deleteEntryById: (entryId: string, options?: { scope?: EntryDeleteScope }) => Promise<void>;
  removeOrResetEntry: (entryId: string) => Promise<void>;
  closeCurrentMonth: (closedAtIso?: string) => Promise<CloseMonthResult>;
  reopenClosedMonth: (monthKey: string) => Promise<void>;
  deleteOrRevertMonth: (monthKey: string) => Promise<void>;
  /** Back to the example budget of the showcase mode and the tests. */
  resetToSampleWorkspace: () => void;
}

export interface DebtsSlice {
  debtsByMonth: Record<string, Debt[]>;
  debtPayments: DebtPayment[];

  createDebt: (
    monthKey: string,
    debt: {
      name: string;
      lender: string;
      openingBalance: number;
      monthlyInterestRate?: number;
      annualInterestRate?: number;
      interestRateType?: DebtInterestRateType;
      monthlyInstallment?: number;
      groupKey?: string;
    }
  ) => Promise<Debt>;
  updateDebt: (
    monthKey: string,
    debtId: string,
    updates: {
      name?: string;
      lender?: string;
      openingBalance?: number;
      monthlyInterestRate?: number;
      annualInterestRate?: number;
      interestRateType?: DebtInterestRateType;
      monthlyInstallment?: number;
    }
  ) => Promise<void>;
  deleteDebt: (monthKey: string, debtId: string) => Promise<void>;
}

export interface SavingsSlice {
  savingsBucketsByMonth: Record<string, SavingsBucket[]>;

  updateSavingsOpeningBalance: (
    monthKey: string,
    bucketId: string,
    newBalanceCop: number,
    bucketName?: string
  ) => Promise<void>;
  createSavingsBucket: (
    monthKey: string,
    name: string,
    openingBalanceCop: number
  ) => Promise<SavingsBucket | null>;
  deleteSavingsBucket: (monthKey: string, bucketId: string) => Promise<void>;
}

export interface AccountsSlice {
  financialAccounts: FinancialAccount[];

  createFinancialAccount: (
    monthKey: string,
    input: FinancialAccountInput
  ) => Promise<FinancialAccount | null>;
  updateFinancialAccount: (accountId: string, updates: FinancialAccountUpdates) => Promise<void>;
  /** Linked movements keep their link; they stop counting toward any account. */
  deleteFinancialAccount: (accountId: string) => Promise<void>;
}

/**
 * Every action returns the problem that kept it from being applied, or null once the change is in
 * the store: a form shows it without knowing the rules of a pocket.
 */
export interface PocketsSlice {
  savingsPockets: SavingsPocket[];

  createSavingsPocket: (input: SavingsPocketInput) => SavingsPocketIssue | null;
  updateSavingsPocket: (pocketId: string, input: SavingsPocketInput) => SavingsPocketIssue | null;
  saveSavingsPocketMovement: (
    pocketId: string,
    input: SavingsPocketMovementInput
  ) => SavingsPocketIssue | null;
  deleteSavingsPocketMovement: (pocketId: string, movementId: string) => SavingsPocketIssue | null;
  deleteSavingsPocket: (pocketId: string) => Promise<void>;
}

export interface ProvisionsSlice {
  provisionPlan: ProvisionPlan;

  saveProvisionItem: (input: SaveProvisionItemInput) => Promise<void>;
  deleteProvisionItem: (itemId: string) => Promise<void>;
}

export type BudgetStoreState = AuthSlice &
  SyncSlice &
  BudgetSlice &
  DebtsSlice &
  SavingsSlice &
  ProvisionsSlice &
  AccountsSlice &
  PocketsSlice;

export type SliceCreator<T> = StateCreator<BudgetStoreState, [], [], T>;

export function recalculateProvisionPlan(items: readonly ProvisionItemSpec[]): ProvisionPlan {
  const normalizedItems = items.map((item) => ({ ...item }));
  const recurringMonthlyTotalCop = sumMoneyIntegers(
    normalizedItems
      .filter((i) => i.kind === 'recurring_provision')
      .map((i) => i.monthlyAmountCop)
  );
  const goalsTotalCop = sumMoneyIntegers(
    normalizedItems
      .filter((i) => i.kind === 'target_goal')
      .map((i) => i.targetAmountCop ?? i.monthlyAmountCop)
  );
  const totalWithTargetGoalCop = sumMoneyIntegers([recurringMonthlyTotalCop, goalsTotalCop]);
  return {
    items: normalizedItems,
    recurringMonthlyTotalCop,
    totalWithTargetGoalCop,
  };
}

export function applyConceptLinkageUpdates(
  concept: Concept,
  monthKey: string,
  monthDebts: readonly Debt[],
  updates: {
    targetDebtId?: string | null;
    savingsBucketId?: string | null;
    persistMonthly?: boolean;
  }
): Concept {
  const next: Concept = { ...concept };

  if (updates.targetDebtId !== undefined) {
    if (updates.targetDebtId) {
      const targetDebt = monthDebts.find((d) => d.id === updates.targetDebtId);
      next.linkedDebtGroup = targetDebt?.groupKey ?? 'GENERAL';
      next.defaultTargetDebtId = updates.targetDebtId;
    } else {
      delete next.linkedDebtGroup;
      delete next.defaultTargetDebtId;
    }
  }

  if (updates.savingsBucketId !== undefined) {
    if (updates.savingsBucketId) {
      next.savingsContribution = {
        bucketId: updates.savingsBucketId,
        onlyWhenCompleted: true,
      };
    } else {
      delete next.savingsContribution;
    }
  }

  if (updates.persistMonthly !== undefined) {
    const monthNumber = getMonthNumberFromMonthKey(monthKey);
    if (updates.persistMonthly) {
      next.recurrence = { kind: 'monthly' };
    } else if (concept.recurrence.kind === 'specific_months') {
      // A concept of specific months keeps them: saving one of its movements must not drop the
      // other months (an annual payment in June and December).
      next.recurrence = concept.recurrence.months.includes(monthNumber)
        ? concept.recurrence
        : {
            kind: 'specific_months',
            months: [...concept.recurrence.months, monthNumber].sort((a, b) => a - b),
          };
    } else {
      next.recurrence = { kind: 'specific_months', months: [monthNumber] };
    }
  }

  return next;
}

let sharedBudgetRepository: FirestoreBudgetRepository | null = null;

/**
 * Firestore repository shared by every slice (OPT-06), created the first time a write needs it.
 * The slices used to build one per write (30 places). Lazy, so a session that never writes to
 * the cloud (showcase mode, tests) never touches Firebase.
 */
export function getBudgetRepository(): FirestoreBudgetRepository {
  sharedBudgetRepository ??= new FirestoreBudgetRepository();
  return sharedBudgetRepository;
}

/** Tests: replaces the shared repository (`null` builds a new one on the next use). */
export function __setBudgetRepositoryForTests(repository: FirestoreBudgetRepository | null): void {
  sharedBudgetRepository = repository;
}

const WIDGET_NOT_SYNCED: WidgetSyncResult = {
  synced: false,
  mode: 'mode-a-preview',
  appGroupId: 'group.com.bflow.app',
};

let pendingWidgetSyncState: BudgetStoreState | null = null;
let pendingWidgetSync: Promise<WidgetSyncResult> | null = null;

/**
 * Asks for the widgets to be refreshed with `state`. Calls made in the same tick are merged:
 * the snapshot is built once, at the end of the tick, from the last state received, and
 * every caller gets that same result.
 */
export function triggerWidgetSync(state: BudgetStoreState): Promise<WidgetSyncResult> {
  if (!state.isAccountHydrated) {
    return Promise.resolve(WIDGET_NOT_SYNCED);
  }
  pendingWidgetSyncState = state;
  if (!pendingWidgetSync) {
    pendingWidgetSync = Promise.resolve().then(() => {
      const latestState = pendingWidgetSyncState;
      pendingWidgetSyncState = null;
      pendingWidgetSync = null;
      return latestState ? runWidgetSync(latestState) : WIDGET_NOT_SYNCED;
    });
  }
  return pendingWidgetSync;
}

/** Drops a refresh that has not run yet (sign-out: the widgets must stay empty). */
export function cancelPendingWidgetSync(): void {
  pendingWidgetSyncState = null;
}

function runWidgetSync(state: BudgetStoreState): Promise<WidgetSyncResult> {
  try {
    const snapshot = buildWidgetSnapshot({
      monthKeys: state.availableMonths,
      monthKey: resolveWidgetMonthKey(state.availableMonths, state.activeMonthKey),
      concepts: state.concepts,
      entries: state.entries,
      debtPayments: state.debtPayments,
      debtsByMonth: state.debtsByMonth,
      savingsBucketsByMonth: state.savingsBucketsByMonth,
      closedSnapshots: state.closedSnapshots,
      financialAccounts: state.financialAccounts,
      savingsPockets: state.savingsPockets,
      amountsHidden: readAmountsHiddenPreference(),
    });
    // Otros dispositivos ven el cambio en sus widgets sin abrir la app (ADR 0021). Mientras se
    // carga la nube, el estado puede venir de una caché vieja: no se sube para no pisar un
    // snapshot más nuevo de otro dispositivo; syncUserCloudAccount lo sube al terminar.
    if (isRealAuthUser(state.authUser) && !state.isSyncing) {
      scheduleCloudWidgetSnapshotWrite(state.authUser.uid, snapshot);
    }
    return syncWidgetSnapshot(snapshot);
  } catch {
    return Promise.resolve(WIDGET_NOT_SYNCED);
  }
}

export function isRealAuthUser(user: BFlowAuthUser | null): user is BFlowAuthUser {
  return Boolean(
    user &&
      user.provider === 'firebase' &&
      user.uid &&
      user.uid !== 'local-demo' &&
      (process.env.NODE_ENV !== 'test' || user.uid.startsWith('uid_cloud_test'))
  );
}

export function resolveDefaultInitialAuthUser(): BFlowAuthUser | null {
  if (process.env.NODE_ENV === 'test' || isDemoModeEnabled()) {
    return DEMO_USER;
  }
  return loadPersistedSession();
}

export function buildCleanEmptyWorkspaceState(authUser: BFlowAuthUser | null) {
  const defaultMonth =
    authUser?.activeMonthKey && /^\d{4}-(0[1-9]|1[0-2])$/.test(authUser.activeMonthKey)
      ? authUser.activeMonthKey
      : `${toAppMonthKey().slice(0, 4)}-01`;
  const isTestOrDemo = process.env.NODE_ENV === 'test' || isDemoModeEnabled();

  return {
    activeTab: 'summary' as BFlowWorkspaceTab,
    activeMonthKey: defaultMonth,
    availableMonths: [defaultMonth],
    concepts: [] as Concept[],
    entries: [] as MonthEntry[],
    debtsByMonth: (authUser
      ? { [defaultMonth]: [] }
      : {}) as Record<string, Debt[]>,
    debtPayments: [] as DebtPayment[],
    savingsBucketsByMonth: (authUser
      ? { [defaultMonth]: ensureStandardSavingsBuckets([]) }
      : {}) as Record<string, SavingsBucket[]>,
    provisionPlan: { ...EMPTY_PROVISION_PLAN, items: [] },
    closedSnapshots: {} as Record<string, MonthSnapshot>,
    financialAccounts: [] as FinancialAccount[],
    savingsPockets: [] as SavingsPocket[],
    authUser,
    syncMessage: '',
    isSyncing: false,
    isAccountHydrated: isTestOrDemo,
    needsOnboarding: false,
    pendingOfflineWritesCount: authUser?.uid ? getPendingOfflineWritesCount(authUser.uid) : 0,
  };
}

export function buildHydratedWorkspaceState(
  authUser: BFlowAuthUser,
  account: FullCloudAccountData
) {
  const hydratedUser: BFlowAuthUser = {
    ...authUser,
    activeMonthKey: account.activeMonthKey,
  };

  return {
    activeTab: 'summary' as BFlowWorkspaceTab,
    activeMonthKey: account.activeMonthKey,
    availableMonths:
      account.availableMonths.length > 0
        ? account.availableMonths
        : [account.activeMonthKey],
    concepts: account.concepts,
    entries: account.entries,
    debtsByMonth: account.debtsByMonth,
    debtPayments: account.debtPayments,
    savingsBucketsByMonth: account.savingsBucketsByMonth,
    provisionPlan: account.provisionPlan,
    closedSnapshots: account.closedSnapshots,
    financialAccounts: account.financialAccounts ?? [],
    savingsPockets: account.savingsPockets ?? [],
    authUser: hydratedUser,
    syncMessage: '',
    isSyncing: false,
    isAccountHydrated: true,
    needsOnboarding: account.needsOnboarding ?? false,
    pendingOfflineWritesCount: authUser.uid ? getPendingOfflineWritesCount(authUser.uid) : 0,
  };
}

/** True for the local user of the showcase mode and the tests, the only one with example data. */
export function isSampleWorkspaceUser(user: BFlowAuthUser | null | undefined): boolean {
  return user?.provider === 'local-demo';
}

/** The example budget of `sampleWorkspace.ts`, opened on its month. */
export function buildSampleWorkspaceState(authUser: BFlowAuthUser | null) {
  const sample = buildSampleWorkspace();

  return {
    activeTab: 'summary' as BFlowWorkspaceTab,
    activeMonthKey: sample.monthKey,
    availableMonths: [sample.monthKey],
    concepts: sample.concepts,
    entries: sample.entries,
    debtsByMonth: {
      [sample.monthKey]: sample.debts,
    },
    debtPayments: sample.debtPayments,
    savingsBucketsByMonth: {
      [sample.monthKey]: sample.savingsBuckets,
    },
    provisionPlan: sample.provisionPlan,
    closedSnapshots: {} as Record<string, MonthSnapshot>,
    financialAccounts: [] as FinancialAccount[],
    savingsPockets: [] as SavingsPocket[],
    authUser,
    syncMessage: '',
    isSyncing: false,
    isAccountHydrated: true,
    needsOnboarding: false,
    pendingOfflineWritesCount: authUser?.uid ? getPendingOfflineWritesCount(authUser.uid) : 0,
  };
}

let storeInitialState: ReturnType<typeof buildInitialState> | null = null;

/**
 * The state the store is created with, built once. Every slice reads its fields from it:
 * building it per slice loaded, decrypted and parsed the cached account seven times at launch.
 */
export function getStoreInitialState(): ReturnType<typeof buildInitialState> {
  storeInitialState ??= buildInitialState();
  return storeInitialState;
}

export function buildInitialState(authUserOverride?: BFlowAuthUser | null) {
  const resolvedUser =
    authUserOverride !== undefined ? authUserOverride : resolveDefaultInitialAuthUser();

  if (
    resolvedUser?.uid &&
    resolvedUser.uid !== 'local-demo'
  ) {
    const cachedAccount = loadPersistedAccount(resolvedUser.uid);
    if (cachedAccount) {
      return buildHydratedWorkspaceState(resolvedUser, cachedAccount);
    }
  }

  const isTestOrDemo = process.env.NODE_ENV === 'test' || isDemoModeEnabled();

  if (!isTestOrDemo) {
    return {
      ...buildCleanEmptyWorkspaceState(resolvedUser),
      isAccountHydrated: false,
      isSyncing: Boolean(resolvedUser),
    };
  }

  if (!isSampleWorkspaceUser(resolvedUser)) {
    return buildCleanEmptyWorkspaceState(resolvedUser);
  }

  return buildSampleWorkspaceState(resolvedUser);
}

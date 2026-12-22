/**
 * src/features/savings/components/SavingsPocketsSection.tsx
 *
 * "Cajitas con rendimiento" (ADR 0048): yield pockets inside the savings accounts and funds.
 * It keeps which form, history and list mode are open (one form at a time); every figure comes
 * from the domain and every change goes through the store actions, which return the problem that
 * kept them from being applied.
 */

import React, { useCallback, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import {
  ActionModeToggleRow,
  animateNextLayout,
  AppPressable,
  AppText,
  FormMessage,
  GlassSurface,
  hapticService,
  RevealDown,
  TabLeaveResetter,
  useAmountPrivacy,
  useBFlowTheme,
  usePrimaryActionLook,
  type ListActionMode,
} from '../../../design-system';
import { confirmDestructive } from '../../../platform/dialogs/confirmDestructive';
import {
  calculateSavingsPocketSummary,
  formatIsoDateLabelEs,
  resolvePocketCutoffDate,
  sumMoneyIntegers,
  type SavingsPocket,
  type SavingsPocketIssue,
  type SavingsPocketMovement,
  type SavingsPocketMovementKind,
} from '../../../domain';
import type { PocketsSlice, SavingsPocketInput } from '../../budget/store/useBudgetStore';
import { PocketHistory } from './PocketHistory';
import { PocketMovementForm } from './PocketMovementForm';
import {
  POCKET_ISSUE_MESSAGES,
  POCKET_MOVEMENT_LABELS,
  pocketParentKey,
  type PocketParentOption,
} from './pocketCopy';
import { SavingsFormHeader } from './SavingsBucketForms';
import { SavingsPocketCard } from './SavingsPocketCard';
import { SavingsPocketForm } from './SavingsPocketForm';

export type SavingsPocketActions = Omit<PocketsSlice, 'savingsPockets'>;

export interface SavingsPocketsSectionProps {
  pockets: readonly SavingsPocket[];
  /** Savings accounts and funds of the active month. */
  parents: readonly PocketParentOption[];
  monthKey: string;
  /** `YYYY-MM-DD`. */
  todayIso: string;
  actions: SavingsPocketActions;
}

type OpenForm =
  | { type: 'create'; key: string }
  | { type: 'edit'; key: string; pocketId: string }
  | {
      type: 'movement';
      key: string;
      pocketId: string;
      kind: SavingsPocketMovementKind;
      movement: SavingsPocketMovement | null;
    };

export const SavingsPocketsSection = React.memo(function SavingsPocketsSection({
  pockets,
  parents,
  monthKey,
  todayIso,
  actions,
}: SavingsPocketsSectionProps): React.JSX.Element {
  const { colors, spacing, radius, minTouchTarget } = useBFlowTheme();
  const { formatAmount } = useAmountPrivacy();
  const primaryAction = usePrimaryActionLook();
  const [openForm, setOpenForm] = useState<OpenForm | null>(null);
  const [actionMode, setActionMode] = useState<ListActionMode>(null);
  const [openHistoryId, setOpenHistoryId] = useState<string | null>(null);
  /** A movement that cannot be deleted because a later withdrawal needs its money. */
  const [deleteError, setDeleteError] = useState<{ pocketId: string; message: string } | null>(
    null
  );
  const formCounter = useRef(0);

  const parentByKey = useMemo(
    () => new Map(parents.map((parent) => [pocketParentKey(parent), parent])),
    [parents]
  );
  const items = useMemo(
    () =>
      pockets.flatMap((pocket) => {
        const parent = parentByKey.get(
          pocketParentKey({ type: pocket.parentType, id: pocket.parentId })
        );
        const summary = calculateSavingsPocketSummary(pocket, monthKey, todayIso);
        return parent && summary ? [{ pocket, parent, summary }] : [];
      }),
    [pockets, parentByKey, monthKey, todayIso]
  );
  const defaultDate = resolvePocketCutoffDate(monthKey, todayIso);
  const isCreating = openForm?.type === 'create';

  const nextFormKey = () => {
    formCounter.current += 1;
    return `pocket-form-${formCounter.current}`;
  };
  const closeForm = useCallback(() => setOpenForm(null), []);
  const resetTransientState = useCallback(() => {
    setOpenForm(null);
    setActionMode(null);
    setOpenHistoryId(null);
    setDeleteError(null);
  }, []);

  /** Confirms a change with one haptic; a rejected one is reported by the form. */
  const confirmChange = (issue: SavingsPocketIssue | null): SavingsPocketIssue | null => {
    if (!issue) {
      hapticService.trigger('success');
      setActionMode(null);
    }
    return issue;
  };

  const handleToggleCreate = () => {
    hapticService.selection();
    setActionMode(null);
    setOpenForm(isCreating ? null : { type: 'create', key: nextFormKey() });
  };

  const handleToggleMode = (mode: Exclude<ListActionMode, null>) => {
    hapticService.selection();
    animateNextLayout();
    setOpenForm(null);
    setActionMode((current) => (current === mode ? null : mode));
  };

  const handleToggleMovement = (pocketId: string, kind: SavingsPocketMovementKind) => {
    hapticService.selection();
    setOpenForm((current) =>
      current?.type === 'movement' &&
      current.pocketId === pocketId &&
      current.kind === kind &&
      !current.movement
        ? null
        : { type: 'movement', key: nextFormKey(), pocketId, kind, movement: null }
    );
  };

  const handleEdit = (pocketId: string) => {
    hapticService.selection();
    setOpenForm({ type: 'edit', key: nextFormKey(), pocketId });
  };

  const handleToggleHistory = (pocketId: string) => {
    hapticService.selection();
    setDeleteError(null);
    setOpenHistoryId((current) => (current === pocketId ? null : pocketId));
  };

  const handleDelete = (pocketId: string) => {
    const item = items.find(({ pocket }) => pocket.id === pocketId);
    if (!item) return;
    confirmDestructive({
      title: 'Eliminar cajita',
      message: `¿Deseas eliminar "${item.pocket.name}"? Se borran sus movimientos y sus rendimientos dejan de sumar a "${item.parent.name}". Si solo sacaste el dinero, usa Retirar.`,
      confirmLabel: 'Eliminar',
      onConfirm: () => {
        hapticService.trigger('warning');
        resetTransientState();
        void actions.deleteSavingsPocket(pocketId);
      },
    });
  };

  const handleEditMovement = (pocketId: string, movement: SavingsPocketMovement) => {
    hapticService.selection();
    setOpenForm({
      type: 'movement',
      key: nextFormKey(),
      pocketId,
      kind: movement.kind,
      movement,
    });
  };

  const handleDeleteMovement = (pocketId: string, movement: SavingsPocketMovement) => {
    setDeleteError(null);
    confirmDestructive({
      title: 'Eliminar movimiento',
      message: `¿Deseas eliminar este movimiento (${POCKET_MOVEMENT_LABELS[movement.kind].toLowerCase()} del ${formatIsoDateLabelEs(movement.date)})? Los rendimientos se vuelven a calcular.`,
      confirmLabel: 'Eliminar',
      onConfirm: () => {
        const issue = actions.deleteSavingsPocketMovement(pocketId, movement.id);
        if (issue) {
          setDeleteError({ pocketId, message: POCKET_ISSUE_MESSAGES[issue] });
          return;
        }
        hapticService.trigger('warning');
        setOpenForm(null);
      },
    });
  };

  const renderForm = ({ pocket, parent, summary }: (typeof items)[number]): React.ReactNode => {
    if (openForm?.type === 'edit' && openForm.pocketId === pocket.id) {
      return (
        <SavingsPocketForm
          key={openForm.key}
          pocket={pocket}
          currentBalance={summary.balance}
          parents={parents}
          defaultDate={defaultDate}
          onSubmit={(input: SavingsPocketInput) =>
            confirmChange(actions.updateSavingsPocket(pocket.id, input))
          }
          onClose={closeForm}
        />
      );
    }
    if (openForm?.type === 'movement' && openForm.pocketId === pocket.id) {
      return (
        <PocketMovementForm
          key={openForm.key}
          pocket={pocket}
          parent={parent}
          kind={openForm.kind}
          movement={openForm.movement}
          defaultDate={defaultDate}
          onSubmit={(pocketId, input) =>
            confirmChange(actions.saveSavingsPocketMovement(pocketId, input))
          }
          onClose={closeForm}
        />
      );
    }
    return null;
  };

  const emptyText =
    parents.length === 0
      ? 'Primero crea un fondo o una cuenta de ahorros con "+ Nuevo Ahorro". Después podrás agregarle cajitas y ver cuánto rinden.'
      : pockets.length > 0
        ? 'Ninguna de tus cajitas existía en este mes.'
        : 'Registra las cajitas, bolsillos o fondos digitales de tu banco y mira cuánto rinden cada día.';

  return (
    <View style={{ gap: spacing.sm }} testID="savings-pockets-section">
      {openForm || actionMode || openHistoryId ? (
        <TabLeaveResetter onLeave={resetTransientState} />
      ) : null}

      <View style={{ gap: spacing.xxs }}>
        <AppText variant="headline">Cajitas con rendimiento</AppText>
        {items.length > 0 ? (
          <AppText
            variant="caption"
            color={colors.text.secondary}
            testID="savings-pockets-totals"
          >
            {`En cajitas: ${formatAmount(sumMoneyIntegers(items.map((i) => i.summary.balance)))} · Ganan al día: ${formatAmount(sumMoneyIntegers(items.map((i) => i.summary.dailyYield)))} · Acumulado: ${formatAmount(sumMoneyIntegers(items.map((i) => i.summary.accumulatedYield)))}`}
          </AppText>
        ) : null}
      </View>

      {parents.length > 0 ? (
        <AppPressable
          testID="open-add-savings-pocket-button"
          accessibilityRole="button"
          accessibilityLabel={isCreating ? 'Cerrar formulario de nueva cajita' : 'Nueva cajita'}
          onPress={handleToggleCreate}
          style={{
            minHeight: minTouchTarget,
            paddingVertical: spacing.xs,
            paddingHorizontal: spacing.md,
            borderRadius: radius.md,
            borderCurve: 'continuous',
            backgroundColor: colors.glass.surfaceElevatedTint,
            borderWidth: 1,
            borderColor: colors.glass.specularBorder,
            ...(isCreating ? null : primaryAction.container),
            justifyContent: 'center',
            alignItems: 'center',
          }}
        >
          <AppText
            variant="headline"
            color={
              isCreating ? colors.text.primary : (primaryAction.labelColor ?? colors.text.primary)
            }
          >
            {isCreating ? 'Cerrar' : '+ Nueva Cajita'}
          </AppText>
        </AppPressable>
      ) : null}

      {items.length > 0 ? (
        <ActionModeToggleRow
          activeMode={actionMode}
          editLabel="Editar Cajita"
          deleteLabel="Eliminar Cajita"
          editTestID="pocket-action-edit-button"
          deleteTestID="pocket-action-delete-button"
          editAccessibilityLabel="Editar cajita"
          deleteAccessibilityLabel="Eliminar cajita"
          activeEditAccessibilityLabel="Cancelar edición de cajitas"
          activeDeleteAccessibilityLabel="Cancelar eliminación de cajitas"
          onToggleEdit={() => handleToggleMode('edit')}
          onToggleDelete={() => handleToggleMode('delete')}
        />
      ) : null}

      <RevealDown visible={isCreating}>
        {openForm?.type === 'create' ? (
          <GlassSurface elevated testID="add-savings-pocket-card">
            <View style={{ gap: spacing.md }}>
              <SavingsFormHeader
                title="Nueva Cajita"
                badge="Con rendimiento"
                color={colors.semantic.savings}
                softColor={colors.semantic.savingsSoft}
              />
              <SavingsPocketForm
                key={openForm.key}
                pocket={null}
                parents={parents}
                defaultDate={defaultDate}
                onSubmit={(input) => confirmChange(actions.createSavingsPocket(input))}
                onClose={closeForm}
              />
            </View>
          </GlassSurface>
        ) : null}
      </RevealDown>

      {items.length === 0 ? (
        <GlassSurface testID="empty-savings-pockets-card">
          <AppText variant="caption" color={colors.text.secondary}>
            {emptyText}
          </AppText>
        </GlassSurface>
      ) : null}

      {items.map((item) => (
        <SavingsPocketCard
          key={item.pocket.id}
          summary={item.summary}
          parentName={item.parent.name}
          actionMode={actionMode}
          openMovementKind={
            openForm?.type === 'movement' && openForm.pocketId === item.pocket.id
              ? openForm.kind
              : null
          }
          isHistoryOpen={openHistoryId === item.pocket.id}
          form={renderForm(item)}
          history={
            openHistoryId === item.pocket.id ? (
              <View style={{ gap: spacing.sm }}>
                <FormMessage
                  testID="pocket-history-message"
                  message={deleteError?.pocketId === item.pocket.id ? deleteError.message : null}
                />
                <PocketHistory
                  pocket={item.pocket}
                  asOfDate={item.summary.asOfDate}
                  onEditMovement={(movement) => handleEditMovement(item.pocket.id, movement)}
                  onDeleteMovement={(movement) => handleDeleteMovement(item.pocket.id, movement)}
                />
              </View>
            ) : null
          }
          onToggleMovement={handleToggleMovement}
          onToggleHistory={handleToggleHistory}
          onEdit={handleEdit}
          onDelete={handleDelete}
        />
      ))}
    </View>
  );
});

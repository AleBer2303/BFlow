/**
 * The delete question of a recurring movement (ADR 0045): what it says, what each option does,
 * and that the page glides back to its top when it (or the edit form) opens far above the row.
 */

import { fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { buildSampleWorkspace } from '../../../data/sample/sampleWorkspace';
import { PageScrollProvider } from '../../../design-system';
import { BFlowThemeProvider } from '../../../design-system/theme/ThemeContext';
import { calculateMonthlyBudgetSummary } from '../../../domain';
import { ChecklistDeleteScopeCard } from '../components/ChecklistDeleteScopeCard';
import { ChecklistWorkspaceView } from '../components/ChecklistWorkspaceView';

const sample = buildSampleWorkspace('2026-10');
const gym = sample.entries.find((e) => e.conceptId === 'exp_gym')!;

describe('ChecklistDeleteScopeCard', () => {
  it('names the movement and says what each option does', () => {
    const onChoose = jest.fn();
    const onCancel = jest.fn();
    render(
      <BFlowThemeProvider>
        <ChecklistDeleteScopeCard entry={gym} onChoose={onChoose} onCancel={onCancel} />
      </BFlowThemeProvider>
    );

    expect(screen.getByText(`¿Eliminar «${gym.conceptName}»?`)).toBeTruthy();
    expect(screen.getByText(/^Gasto de .* que se repite en los meses siguientes$/)).toBeTruthy();
    expect(screen.getByText('Solo de octubre 2026')).toBeTruthy();
    expect(screen.getByText('De octubre 2026 en adelante')).toBeTruthy();
    expect(screen.getByText('Los meses siguientes lo seguirán incluyendo.')).toBeTruthy();

    fireEvent.press(screen.getByTestId('delete-scope-month'));
    expect(onChoose).toHaveBeenLastCalledWith(gym, 'month');
    fireEvent.press(screen.getByTestId('delete-scope-following'));
    expect(onChoose).toHaveBeenLastCalledWith(gym, 'following');
    fireEvent.press(screen.getByTestId('delete-scope-cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('says "Ingreso" for an income', () => {
    const income = sample.entries.find((e) => e.type === 'income')!;
    render(
      <BFlowThemeProvider>
        <ChecklistDeleteScopeCard entry={income} onChoose={jest.fn()} onCancel={jest.fn()} />
      </BFlowThemeProvider>
    );
    expect(screen.getByText(/^Ingreso de /)).toBeTruthy();
  });
});

const LAYOUT = { nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 240 } } };

describe('ChecklistWorkspaceView — taking the page to its top', () => {

  function renderView(scrollToTop: jest.Mock, onDeleteEntry = jest.fn()) {
    render(
      <BFlowThemeProvider>
        <PageScrollProvider value={{ scrollToTop }}>
          <ChecklistWorkspaceView
            monthKey={sample.monthKey}
            concepts={sample.concepts}
            entries={sample.entries}
            budget={calculateMonthlyBudgetSummary(sample.entries, sample.monthKey)}
            onToggleEntry={jest.fn()}
            onAddOrCompleteMovement={jest.fn()}
            onEditEntry={jest.fn()}
            onDeleteEntry={onDeleteEntry}
            onRemoveRepeatableEntry={jest.fn()}
          />
        </PageScrollProvider>
      </BFlowThemeProvider>
    );
    return onDeleteEntry;
  }

  it('scrolls to the top when the question opens, and deletes only after a choice', () => {
    const scrollToTop = jest.fn();
    const onDeleteEntry = renderView(scrollToTop);

    fireEvent.press(screen.getByTestId('expenses-delete-action-button'));
    fireEvent.press(screen.getByTestId(`delete-entry-${gym.id}`));
    expect(screen.getByTestId('delete-scope-card')).toBeTruthy();
    expect(onDeleteEntry).not.toHaveBeenCalled();

    // RevealDown mounts the card a render later: the page moves once it is laid out.
    expect(scrollToTop).not.toHaveBeenCalled();
    fireEvent(screen.getByTestId('delete-scope-slot'), 'layout', LAYOUT);
    expect(scrollToTop).toHaveBeenCalledTimes(1);
    // A later layout of the same card (it grows while it settles) does not move the page again.
    fireEvent(screen.getByTestId('delete-scope-slot'), 'layout', LAYOUT);
    expect(scrollToTop).toHaveBeenCalledTimes(1);
    expect(scrollToTop).toHaveBeenCalledWith({ animated: true });

    fireEvent.press(screen.getByTestId('delete-scope-following'));
    expect(onDeleteEntry).toHaveBeenCalledWith(gym.id, 'following');
    expect(screen.queryByTestId('delete-scope-card')).toBeNull();
  });

  it('also scrolls to the top for the edit form', () => {
    const scrollToTop = jest.fn();
    renderView(scrollToTop);

    fireEvent.press(screen.getByTestId('expenses-edit-action-button'));
    fireEvent.press(screen.getByTestId(`edit-entry-${gym.id}`));
    expect(screen.getByTestId('edit-entry-modal-card')).toBeTruthy();
    fireEvent(screen.getByTestId('edit-entry-slot'), 'layout', LAYOUT);
    expect(scrollToTop).toHaveBeenCalledTimes(1);

    // Opening it again for another movement moves the page again.
    fireEvent.press(screen.getByTestId('expenses-edit-action-button'));
    fireEvent.press(screen.getByTestId('expenses-edit-action-button'));
    const insurance = sample.entries.find((e) => e.conceptId === 'exp_insurance')!;
    fireEvent.press(screen.getByTestId(`edit-entry-${insurance.id}`));
    fireEvent(screen.getByTestId('edit-entry-slot'), 'layout', LAYOUT);
    expect(scrollToTop).toHaveBeenCalledTimes(2);
  });

  it('does not scroll for the add form, which opens under its own button', () => {
    const scrollToTop = jest.fn();
    renderView(scrollToTop);

    fireEvent.press(screen.getByTestId('open-add-movement-modal-button'));
    expect(screen.getByTestId('add-movement-modal-card')).toBeTruthy();
    expect(screen.queryByTestId('delete-scope-slot')).toBeNull();
    expect(scrollToTop).not.toHaveBeenCalled();
  });
});

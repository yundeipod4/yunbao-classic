import { describe, expect, it } from 'vitest';

import type { WorkspaceDetailTarget } from './workspaceDetail';
import {
  createWorkspacePanelState,
  reduceWorkspacePanelState,
} from './workspacePanelState';

const annotations: WorkspaceDetailTarget = { kind: 'annotations' };
const files: WorkspaceDetailTarget = { kind: 'files' };

describe('WorkspacePanelState', () => {
  it('retains the last task-record reading target across other details and close, but not reset', () => {
    const detail = { kind: 'taskNotes', runId: 'task-a', view: 'trace' } as const;
    let state = reduceWorkspacePanelState(createWorkspacePanelState(), { type: 'open-detail', detail });
    for (const next of [files, { kind: 'sideChat', runId: 'task-a' } as const]) {
      state = reduceWorkspacePanelState(state, { type: 'open-detail', detail: next });
      expect(state).toMatchObject({ detail: next, taskNotesReading: detail });
      state = reduceWorkspacePanelState(state, { type: 'close-detail' });
      expect(state).toMatchObject({ detail: null, taskNotesReading: detail });
    }
    state = reduceWorkspacePanelState(state, { type: 'open-detail', detail });
    const updated = { ...detail, view: 'direction' } as const;
    state = reduceWorkspacePanelState(state, { type: 'update-detail', detail: updated });
    expect(state).toMatchObject({ taskNotesReading: updated });
    expect(reduceWorkspacePanelState(state, { type: 'reset' })).toEqual(createWorkspacePanelState());
  });

  it('keeps the task-record tab and expansion when its circle is clicked again', () => {
    const detail = { kind: 'taskNotes', runId: 'task-a', view: 'records' } as WorkspaceDetailTarget;
    const opened = reduceWorkspacePanelState(createWorkspacePanelState(), { type: 'open-detail', detail });
    const expanded = reduceWorkspacePanelState(opened, { type: 'toggle-expanded' });
    expect(reduceWorkspacePanelState(expanded, { type: 'open-detail', detail: { ...detail } })).toBe(expanded);
    const materials = reduceWorkspacePanelState(expanded, {
      type: 'open-detail', detail: { kind: 'taskNotes', runId: 'task-a', view: 'materials' } as WorkspaceDetailTarget,
    });
    expect(materials.expanded).toBe(true);
    expect(materials.restoreVisibleAfterDetail).toBe(false);
  });

  it('opens and replaces one detail while preserving the pre-detail visibility', () => {
    const initial = createWorkspacePanelState(false);
    const opened = reduceWorkspacePanelState(initial, {
      type: 'open-detail',
      detail: annotations,
    });
    const replaced = reduceWorkspacePanelState(opened, {
      type: 'open-detail',
      detail: files,
    });

    expect(opened).toMatchObject({
      visible: true,
      detail: annotations,
      restoreVisibleAfterDetail: false,
      expanded: false,
    });
    expect(replaced).toMatchObject({
      visible: true,
      detail: files,
      restoreVisibleAfterDetail: false,
      expanded: false,
    });
    expect(reduceWorkspacePanelState(replaced, { type: 'close-detail' })).toEqual(
      createWorkspacePanelState(false),
    );
  });

  it('treats explicit hide/show intents as the restore policy', () => {
    const openedFromVisible = reduceWorkspacePanelState(
      createWorkspacePanelState(true),
      { type: 'open-detail', detail: annotations },
    );
    const hidden = reduceWorkspacePanelState(openedFromVisible, { type: 'hide-panel' });
    expect(hidden).toMatchObject({
      visible: false,
      detail: annotations,
      restoreVisibleAfterDetail: false,
    });
    expect(reduceWorkspacePanelState(hidden, { type: 'close-detail' })).toEqual(
      createWorkspacePanelState(false),
    );

    const shown = reduceWorkspacePanelState(hidden, { type: 'show-panel' });
    expect(shown.restoreVisibleAfterDetail).toBe(true);
    expect(reduceWorkspacePanelState(shown, { type: 'close-detail' })).toEqual(
      createWorkspacePanelState(true),
    );
  });

  it('keeps live detail updates in place without resetting expansion', () => {
    const expanded = reduceWorkspacePanelState(
      reduceWorkspacePanelState(
        reduceWorkspacePanelState(createWorkspacePanelState(false), {
          type: 'open-detail',
          detail: { kind: 'handoff', inspectedRunId: 'run-1' },
        }),
        { type: 'toggle-expanded' },
      ),
      {
        type: 'update-detail',
        detail: { kind: 'handoff', inspectedRunId: 'run-2' },
      },
    );

    expect(expanded).toMatchObject({
      expanded: true,
      detail: { kind: 'handoff', inspectedRunId: 'run-2' },
    });
  });

  it('compacts without losing the explicit expanded preference', () => {
    const expanded = reduceWorkspacePanelState(
      reduceWorkspacePanelState(createWorkspacePanelState(false), {
        type: 'open-detail',
        detail: annotations,
      }),
      { type: 'toggle-expanded' },
    );
    const compact = reduceWorkspacePanelState(expanded, { type: 'set-compact', compact: true });
    const restored = reduceWorkspacePanelState(compact, { type: 'set-compact', compact: false });

    expect(compact).toMatchObject({
      compact: true,
      expanded: false,
      restoreExpandedAfterCompact: true,
    });
    expect(restored).toMatchObject({
      compact: false,
      expanded: true,
      restoreExpandedAfterCompact: false,
    });
  });

  it('ignores expansion without a visible detail and resets all transient state', () => {
    const initial = createWorkspacePanelState(false);
    expect(reduceWorkspacePanelState(initial, { type: 'toggle-expanded' })).toBe(initial);
    const opened = reduceWorkspacePanelState(initial, {
      type: 'open-detail',
      detail: annotations,
    });
    expect(reduceWorkspacePanelState(opened, { type: 'reset', visible: false })).toEqual(initial);
  });
});

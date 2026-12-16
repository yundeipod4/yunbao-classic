import { useCallback, useRef, useState } from 'react';

import { saveTaskRecordPanel } from './taskRecordReading';
import type { WorkspaceDetailTarget } from './workspaceDetail';

export interface WorkspacePanelState {
  /** Explicit user preference; responsive layout may still temporarily hide it. */
  visible: boolean;
  /** The sole occupant of the right detail track. */
  detail: WorkspaceDetailTarget | null;
  /** Last record reader in this window; navigation only, not another document. */
  taskNotesReading: Extract<WorkspaceDetailTarget, { kind: 'taskNotes' }> | null;
  expanded: boolean;
  compact: boolean;
  /** Visibility to restore when the current detail tab closes. */
  restoreVisibleAfterDetail: boolean | null;
  /** Expanded preference suspended while mobile/Notes compact mode is active. */
  restoreExpandedAfterCompact: boolean;
}

export type WorkspacePanelAction =
  | { type: 'open-detail'; detail: WorkspaceDetailTarget }
  | { type: 'update-detail'; detail: WorkspaceDetailTarget }
  | { type: 'close-detail' }
  | { type: 'hide-panel' }
  | { type: 'show-panel' }
  | { type: 'toggle-expanded' }
  | { type: 'set-compact'; compact: boolean }
  | { type: 'reset'; visible?: boolean };

export function createWorkspacePanelState(visible = false): WorkspacePanelState {
  return {
    visible,
    detail: null,
    taskNotesReading: null,
    expanded: false,
    compact: false,
    restoreVisibleAfterDetail: null,
    restoreExpandedAfterCompact: false,
  };
}

/**
 * The only state machine for the G2 right detail track. Components emit
 * intents; they never keep parallel open/detail/expanded restoration state.
 */
export function reduceWorkspacePanelState(
  state: WorkspacePanelState,
  action: WorkspacePanelAction,
): WorkspacePanelState {
  switch (action.type) {
    case 'open-detail': {
      // Compatibility intent only. Materials still read from the current ChatFeed,
      // never keep a second snapshot/document in the right-panel navigation state.
      const detail: WorkspaceDetailTarget = action.detail.kind === 'currentContext'
        ? { kind: 'taskNotes', runId: action.detail.snapshot.runId, view: 'materials' }
        : action.detail;
      if (detail.kind === 'taskNotes' && state.detail?.kind === 'taskNotes' && detail.runId === state.detail.runId) {
        if (state.visible && detail.view === state.detail.view) return state;
        return { ...state, visible: true, detail, taskNotesReading: detail };
      }
      return {
        ...state,
        visible: true,
        detail,
        taskNotesReading: detail.kind === 'taskNotes' ? detail : state.taskNotesReading,
        expanded: false,
        restoreVisibleAfterDetail: state.detail === null
          ? state.visible
          : state.restoreVisibleAfterDetail,
        restoreExpandedAfterCompact: false,
      };
    }
    case 'update-detail':
      if (!state.detail) return state;
      return { ...state, detail: action.detail,
        taskNotesReading: action.detail.kind === 'taskNotes' ? action.detail : state.taskNotesReading };
    case 'close-detail':
      if (!state.detail) return state;
      return { ...createWorkspacePanelState(state.restoreVisibleAfterDetail ?? state.visible),
        taskNotesReading: state.taskNotesReading };
    case 'hide-panel':
      if (!state.visible && !state.expanded && !state.restoreExpandedAfterCompact) {
        return state;
      }
      return {
        ...state,
        visible: false,
        expanded: false,
        restoreVisibleAfterDetail: state.detail ? false : null,
        restoreExpandedAfterCompact: false,
      };
    case 'show-panel':
      if (state.visible && (!state.detail || state.restoreVisibleAfterDetail === true)) {
        return state;
      }
      return {
        ...state,
        visible: true,
        restoreVisibleAfterDetail: state.detail ? true : null,
      };
    case 'toggle-expanded':
      if (!state.detail || !state.visible || state.compact) return state;
      return { ...state, expanded: !state.expanded };
    case 'set-compact':
      if (action.compact === state.compact) return state;
      if (action.compact) {
        return {
          ...state,
          compact: true,
          restoreExpandedAfterCompact: state.expanded,
          expanded: false,
        };
      }
      return {
        ...state,
        compact: false,
        expanded: Boolean(
          state.detail
          && state.visible
          && state.restoreExpandedAfterCompact,
        ),
        restoreExpandedAfterCompact: false,
      };
    case 'reset':
      return createWorkspacePanelState(action.visible ?? false);
    default: {
      const unreachable: never = action;
      return unreachable;
    }
  }
}

export interface WorkspacePanelController {
  state: WorkspacePanelState;
  getState: () => WorkspacePanelState;
  send: (action: WorkspacePanelAction) => WorkspacePanelState;
  openDetail: (detail: WorkspaceDetailTarget) => WorkspacePanelState;
  updateDetail: (detail: WorkspaceDetailTarget) => WorkspacePanelState;
  closeDetail: () => WorkspacePanelState;
  hidePanel: () => WorkspacePanelState;
  showPanel: () => WorkspacePanelState;
  toggleExpanded: () => WorkspacePanelState;
  setCompact: (compact: boolean) => WorkspacePanelState;
  reset: (visible?: boolean) => WorkspacePanelState;
}

export function useWorkspacePanelState(initialVisible = false): WorkspacePanelController {
  const [state, setState] = useState(() => createWorkspacePanelState(initialVisible));
  const stateRef = useRef(state);
  stateRef.current = state;

  const send = useCallback((action: WorkspacePanelAction) => {
    const before = stateRef.current;
    const next = reduceWorkspacePanelState(before, action);
    const prior = before.visible && before.detail?.kind === 'taskNotes' ? before.detail : null;
    const record = next.visible && next.detail?.kind === 'taskNotes' ? next.detail : null;
    if (prior && prior.runId !== record?.runId) saveTaskRecordPanel(prior.runId);
    if (record && (record !== prior || next.expanded !== before.expanded || next.compact !== before.compact)) {
      saveTaskRecordPanel(record.runId, { view: record.view, expanded: next.expanded || next.restoreExpandedAfterCompact });
    }
    stateRef.current = next;
    setState(next);
    return next;
  }, []);
  const getState = useCallback(() => stateRef.current, []);
  const openDetail = useCallback(
    (detail: WorkspaceDetailTarget) => send({ type: 'open-detail', detail }),
    [send],
  );
  const updateDetail = useCallback(
    (detail: WorkspaceDetailTarget) => send({ type: 'update-detail', detail }),
    [send],
  );
  const closeDetail = useCallback(() => send({ type: 'close-detail' }), [send]);
  const hidePanel = useCallback(() => send({ type: 'hide-panel' }), [send]);
  const showPanel = useCallback(() => send({ type: 'show-panel' }), [send]);
  const toggleExpanded = useCallback(() => send({ type: 'toggle-expanded' }), [send]);
  const setCompact = useCallback(
    (compact: boolean) => send({ type: 'set-compact', compact }),
    [send],
  );
  const reset = useCallback(
    (visible?: boolean) => send({ type: 'reset', ...(visible === undefined ? {} : { visible }) }),
    [send],
  );

  return {
    state,
    getState,
    send,
    openDetail,
    updateDetail,
    closeDetail,
    hidePanel,
    showPanel,
    toggleExpanded,
    setCompact,
    reset,
  };
}

import { describe, expect, it } from 'vitest';

import type { DispatchEdge, DispatchLogEntry, PendingPtyInject, PtyLane } from '../types';
import { projectChatFeedState } from '../components/chatFeedProjection';
import { createEmptyYunbaoRunSnapshot } from './yunbaoRuntimePort';
import {
  commandActivityHasActiveLanes,
  commandActivityHasHistory,
  shouldDiscardPersistedPtyLanes,
} from './commandActivityRuntime';

describe('command activity runtime projection', () => {
  it('maps backend PTY fields into one neutral immutable boundary shape', () => {
    const lanes = [{ lane_id: 'lane-1' }] as PtyLane[];
    const edges = [{ id: 'edge-1' }] as unknown as DispatchEdge[];
    const log = [{ id: 'dispatch-1' }] as DispatchLogEntry[];
    const pending = { lane_id: 'lane-1', prompt: 'continue' } as PendingPtyInject;

    const projected = projectChatFeedState({
      ...createEmptyYunbaoRunSnapshot('run-terminal-projection'),
      ptyLanes: lanes,
      dispatchEdges: edges,
      dispatchLog: log,
      pendingPtyInject: pending,
    }).commandActivity;

    expect(projected).toEqual({
      lanes,
      dispatchEdges: edges,
      dispatchLog: log,
      pendingInject: pending,
      pendingHandoffDrafts: [],
    });
    expect(projected.lanes).not.toBe(lanes);
    expect(projected.dispatchEdges).not.toBe(edges);
    expect(projected.dispatchLog).not.toBe(log);
  });

  it('keeps runtime history predicates on the neutral snapshot shape', () => {
    const live = {
      dispatchLog: [{ id: 'dispatch-1' }] as DispatchLogEntry[],
      lanes: [{ lane_id: 'lane-1', status: 'running' }] as PtyLane[],
    };
    expect(commandActivityHasHistory(live)).toBe(true);
    expect(commandActivityHasActiveLanes(live)).toBe(true);
    expect(commandActivityHasHistory({ dispatchLog: [] })).toBe(false);
    expect(commandActivityHasActiveLanes({
      lanes: [{ lane_id: 'lane-1', status: 'completed' }] as PtyLane[],
    })).toBe(false);
  });

  it('identifies stale persisted lanes without knowing the backend transport shape', () => {
    expect(shouldDiscardPersistedPtyLanes({
      dispatchLog: [{ id: 'dispatch-1' }] as DispatchLogEntry[],
      lanes: [{ lane_id: 'lane-1', status: 'running' }] as PtyLane[],
    })).toBe(true);
    expect(shouldDiscardPersistedPtyLanes({ dispatchLog: [], lanes: [] })).toBe(false);
  });
});

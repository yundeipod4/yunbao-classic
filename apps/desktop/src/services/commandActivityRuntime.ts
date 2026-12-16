import type {
  DispatchEdge,
  DispatchLogEntry,
  PendingPtyInject,
  PtyLane,
} from '../types';

export type CommandActivitySnapshot = {
  lanes: readonly PtyLane[];
  dispatchEdges: readonly DispatchEdge[];
  dispatchLog: readonly DispatchLogEntry[];
  pendingInject: PendingPtyInject | null;
};

type CommandActivityHistorySnapshot = {
  dispatchLog: readonly DispatchLogEntry[];
  lanes: readonly PtyLane[];
};

export function commandActivityHasHistory(
  snapshot: Pick<CommandActivityHistorySnapshot, 'dispatchLog'>,
): boolean {
  return snapshot.dispatchLog.length > 0;
}

export function commandActivityHasActiveLanes(
  snapshot: Pick<CommandActivityHistorySnapshot, 'lanes'>,
): boolean {
  return snapshot.lanes.some((lane) => lane.status !== 'completed');
}

/** Persisted running lanes are stale after the native PTY process is gone. */
export function shouldDiscardPersistedPtyLanes(
  snapshot: CommandActivityHistorySnapshot,
): boolean {
  return commandActivityHasHistory(snapshot) && commandActivityHasActiveLanes(snapshot);
}

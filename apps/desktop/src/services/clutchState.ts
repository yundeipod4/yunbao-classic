import { useSyncExternalStore } from 'react';
import type {
  ChatMessage,
  ClutchState,
  DispatchLogEntry,
  DispatchPreviewPayload,
  HybridExecutionData,
  HybridExecutionPayload,
  PtyOutputData,
  PtySessionStatusData,
  StatePatchData,
  WebSocketEnvelope,
} from '../types';
import { mergeDispatchLogs } from './commandDispatchUtils';
import {
  sidecarFetch,
  sidecarHttpUrl,
  sidecarWebSocketUrl,
} from './sidecarUrl';
import {
  createFrameEventBatcher,
  type EventBatcherScheduler,
  type FrameEventBatcher,
} from './clutchStateEventBatcher';
import { reconnectDelayMs, webSocketIsStale } from './webSocketReconnect';
import { USER_CHAT_AVATAR } from './chatIdentity';
import {
  createEmptyState,
  createSessionRunId,
  createUserChatMessageHelper,
  isAuthoritativeMessageReplacement,
  mergeChatMessages,
  mergeMessageFields,
  normalizeChatMessage,
  normalizeClutchState,
  normalizeClutchStatePatch,
  preferRicherSessionPatch,
  shouldPreserveOptimisticRun,
} from './clutchStateUtils';
import { publishTaskNoteAttention, type TaskNoteAttentionEvent } from './taskNoteAttention';

export {
  createSessionRunId,
  isAuthoritativeMessageReplacement,
  isCompactionDigestMessage,
  mergeChatMessages,
  mergeMessageFields,
  normalizeChatMessage,
  normalizeChatMessages,
  normalizeClutchState,
  normalizeClutchStatePatch,
  preferRicherSessionPatch,
  shouldPreserveOptimisticRun,
} from './clutchStateUtils';

export function webSocketEnvelopeMatchesRun(
  envelope: WebSocketEnvelope,
  expectedRunId: string,
): boolean {
  const data = envelope.data;
  if (!data || typeof data !== 'object') return true;
  const record = data as Record<string, unknown>;
  const patch = record.patch;
  const patchRunId =
    patch && typeof patch === 'object'
      ? (patch as Record<string, unknown>).run_id
      : undefined;
  const eventRunId = record.run_id ?? patchRunId;
  return typeof eventRunId !== 'string' || eventRunId === expectedRunId;
}

function detachWebSocketHandlers(socket: WebSocket): void {
  socket.onopen = null;
  socket.onmessage = null;
  socket.onerror = null;
  socket.onclose = null;
}

export function createUserChatMessage(text: string): ChatMessage {
  return createUserChatMessageHelper(text, USER_CHAT_AVATAR);
}

/** Keep only rows before an authoritative page with an identical offset and anchor. */
export function keepOpenedHistoryPrefix(opened: ClutchState, remote: ClutchState): ClutchState {
  const boundary = opened.message_page;
  const offset = (remote.message_page?.start ?? 0) - (boundary?.start ?? 0);
  if (offset <= 0 || !remote.messages.length || opened.messages[offset]?.id !== remote.messages[0].id) return remote;
  const prefix = opened.messages.slice(0, offset);
  const newer = remote.message_page?.executions;
  const earlier = new Set(prefix.map(m => m.executionTurnId || m.turnId));
  return {
    ...remote,
    messages: [...prefix, ...remote.messages],
    message_page: boundary && newer ? {
      ...boundary,
      executions: { count: newer.count, ordinals: {
        ...Object.fromEntries(Object.entries(boundary.executions?.ordinals ?? {}).filter(([id]) => earlier.has(id))),
        ...newer.ordinals,
      } },
    } : boundary,
  };
}

/** A full command receipt can refresh a bounded transcript at its verified boundary. */
export function projectFullHistoryToOpenedPage(opened: ClutchState, remote: ClutchState): ClutchState {
  const page = opened.message_page;
  const before = opened.messages[0]?.id;
  if (opened.run_id !== remote.run_id || !page || !before || remote.message_page
    || remote.messages[page.start]?.id !== before) return remote;
  return { ...remote, message_page: page, messages: remote.messages.slice(page.start) };
}

export function buildClearMessagesPayload(
  state: Pick<ClutchState, 'messages' | 'message_page' | 'terminal_logs'>,
  taskNotesConfirmation?: import('@yunbao/workstation-shared-types').TaskNoteClearConfirmation,
): Record<string, unknown> {
  return {
    action: 'clear_messages',
    confirmed: true,
    expected_message_count: (state.message_page?.start ?? 0) + state.messages.length,
    expected_terminal_log_count: state.terminal_logs.length,
    ...(taskNotesConfirmation ? { task_notes_confirmation: taskNotesConfirmation } : {}),
  };
}

function stableRuntimeNoticeFingerprint(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

type LanePtyHandlers = {
  status: string;
  detail: string;
  outputHandlers: Set<(chunk: string) => void>;
  statusHandlers: Set<(status: string) => void>;
};

type DispatchConfirmResolver = {
  resolve: () => void;
  reject: (error: Error) => void;
};

type DispatchPreviewResult =
  | { ok: true; preview: DispatchPreviewPayload }
  | { ok: false; error: string };

export type PtySessionStats = {
  total: number;
  sessions: Array<{ session_key: string; lane_id: string; cli_tool: string }>;
};

export type PendingWebSocketEnvelope = {
  envelope: WebSocketEnvelope;
  expectedRunId: string;
};

const ORDERED_ASSISTANT_PATCH_KEYS = new Set([
  'assistant_stream',
  'pending_tool_steps',
]);

function isOrderedAssistantStatePatch(patch: unknown): boolean {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return false;
  const keys = Object.keys(patch);
  return keys.includes('assistant_stream')
    && keys.every((key) => ORDERED_ASSISTANT_PATCH_KEYS.has(key));
}

function isCumulativeAssistantPatch(item: PendingWebSocketEnvelope): boolean {
  if (item.envelope.event !== 'state_patch') return false;
  const data = item.envelope.data as StatePatchData;
  // Tool steps share the stream sequence but must never be coalesced away by
  // a later text-only update. Only plain text snapshots are interchangeable.
  return isOrderedAssistantStatePatch(data.patch) && data.patch.pending_tool_steps === undefined;
}

function assistantStreamTurnId(item: PendingWebSocketEnvelope): string {
  if (!isCumulativeAssistantPatch(item)) return '';
  const data = item.envelope.data as StatePatchData;
  return data.patch.assistant_stream?.turn_id?.trim() ?? '';
}

function assistantStreamSequence(item: PendingWebSocketEnvelope): number {
  if (!isCumulativeAssistantPatch(item)) return -1;
  const data = item.envelope.data as StatePatchData;
  return data.patch.assistant_stream?.last_seq ?? -1;
}

/** JSON transport equality that ignores absent versus explicitly undefined fields. */
function transportValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left)
      && Array.isArray(right)
      && left.length === right.length
      && left.every((item, index) => transportValuesEqual(item, right[index]));
  }
  if (
    !left
    || !right
    || typeof left !== 'object'
    || typeof right !== 'object'
  ) {
    return false;
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord)
    .filter((key) => leftRecord[key] !== undefined)
    .sort();
  const rightKeys = Object.keys(rightRecord)
    .filter((key) => rightRecord[key] !== undefined)
    .sort();
  return leftKeys.length === rightKeys.length
    && leftKeys.every(
      (key, index) => key === rightKeys[index]
        && transportValuesEqual(leftRecord[key], rightRecord[key]),
    );
}

/**
 * Kimi eventBatcher-compatible coalescing boundary. Provider drafts are
 * cumulative, so only the latest same-frame draft is render-relevant. Every
 * other state/event remains an ordering barrier and is preserved verbatim.
 */
export function coalesceAppRenderEvents(
  items: readonly PendingWebSocketEnvelope[],
): PendingWebSocketEnvelope[] {
  const result: PendingWebSocketEnvelope[] = [];
  for (const item of items) {
    const previous = result.at(-1);
    if (
      previous
      && previous.expectedRunId === item.expectedRunId
      && isCumulativeAssistantPatch(previous)
      && isCumulativeAssistantPatch(item)
      && assistantStreamTurnId(previous) !== ''
      && assistantStreamTurnId(previous) === assistantStreamTurnId(item)
    ) {
      if (assistantStreamSequence(item) > assistantStreamSequence(previous)) {
        result[result.length - 1] = item;
      }
      continue;
    }
    result.push(item);
  }
  return result;
}

type ConnectionLifecycleTarget = {
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  visibilityState?: DocumentVisibilityState;
};

type ClutchStateStoreOptions = {
  websocketEventScheduler?: EventBatcherScheduler;
  websocketFactory?: (url: string) => WebSocket;
  websocketUrlResolver?: (path: string) => Promise<string>;
  reconnectRandom?: () => number;
  now?: () => number;
  windowTarget?: ConnectionLifecycleTarget | null;
  documentTarget?: ConnectionLifecycleTarget | null;
};

const BATCHED_WEBSOCKET_EVENTS = new Set<WebSocketEnvelope['event']>([
  'state_patch',
  'message',
  'hybrid_execution',
  'log',
]);
const WEBSOCKET_OPEN = 1;

export class ClutchStateStore {
  private state: ClutchState = createEmptyState(createSessionRunId());
  private listeners = new Set<() => void>();
  private socket: WebSocket | null = null;
  private connectPromise: Promise<void> | null = null;
  private connectionAttempt: AbortController | null = null;
  private runId = this.state.run_id;
  private pendingHydrate: ClutchState | null = null;
  private reconnectHydrate: ClutchState | null = null;
  private backgroundHydrates = new Map<string, ReturnType<typeof setInterval>>();
  private backgroundSnapshots = new Map<string, ClutchState>();
  private pendingHybridExecutions = new Map<string, HybridExecutionPayload>();
  private pendingUserMessageId: string | null = null;
  private _connected = false;
  private _ptySessionStatus = '';
  private _ptyOutputHandlers = new Set<(chunk: string) => void>();
  private _ptyStatusHandlers = new Set<(status: string) => void>();
  private _lanePty = new Map<string, LanePtyHandlers>();
  private _laneTranscripts = new Map<string, string>();
  private static readonly MAX_LANE_TRANSCRIPT_CHARS = 200_000;
  private _dispatchPreviewResolvers: Array<(result: DispatchPreviewResult) => void> = [];
  private _dispatchConfirmResolvers: DispatchConfirmResolver[] = [];
  private _dispatchErrorHandlers = new Set<(error: string) => void>();
  private _ptyStatsResolvers: Array<(stats: PtySessionStats) => void> = [];
  private _ptyClosedHandlers = new Set<() => void>();
  private _lanePtyOps = new Map<string, Promise<void>>();
  private pendingOptimisticDispatchIds = new Set<string>();
  private readonly websocketEventBatcher: FrameEventBatcher<PendingWebSocketEnvelope>;
  private suppressEmitDepth = 0;
  private suppressedEmitPending = false;
  private readonly websocketFactory: (url: string) => WebSocket;
  private readonly websocketUrlResolver: (path: string) => Promise<string>;
  private readonly reconnectRandom: () => number;
  private readonly now: () => number;
  private readonly windowTarget: ConnectionLifecycleTarget | null;
  private readonly documentTarget: ConnectionLifecycleTarget | null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private heartbeatMs = 30_000;
  private lastActivityAt = 0;
  private disposed = false;

  constructor(options: ClutchStateStoreOptions = {}) {
    this.websocketEventBatcher = createFrameEventBatcher(
      (items) => this.processWebSocketEnvelopeBatch(items),
      (item) => BATCHED_WEBSOCKET_EVENTS.has(item.envelope.event),
      { scheduler: options.websocketEventScheduler },
    );
    this.websocketFactory = options.websocketFactory ?? ((url) => new WebSocket(url));
    this.websocketUrlResolver = options.websocketUrlResolver ?? sidecarWebSocketUrl;
    this.reconnectRandom = options.reconnectRandom ?? Math.random;
    this.now = options.now ?? Date.now;
    this.windowTarget = options.windowTarget
      ?? (typeof window !== 'undefined' ? window : null);
    this.documentTarget = options.documentTarget
      ?? (typeof document !== 'undefined' ? document : null);
    this.windowTarget?.addEventListener('focus', this.handleForegroundRecovery);
    this.windowTarget?.addEventListener('online', this.handleForegroundRecovery);
    this.documentTarget?.addEventListener('visibilitychange', this.handleForegroundRecovery);
  }

  get connected(): boolean {
    return this._connected;
  }

  getConnectionHealth(): { connected: boolean; open: boolean; stale: boolean } {
    const open = this.socket?.readyState === WEBSOCKET_OPEN;
    return {
      connected: this._connected,
      open,
      stale: webSocketIsStale(this.lastActivityAt, this.now(), this.heartbeatMs),
    };
  }

  private readonly handleForegroundRecovery = (): void => {
    if (this.documentTarget?.visibilityState === 'hidden') return;
    if (this.getConnectionHealth().stale) this.reconnect();
  };

  private cancelReconnect(): void {
    if (this.reconnectTimer === null) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    const delay = reconnectDelayMs(this.reconnectAttempts, this.reconnectRandom);
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect(this.runId).catch(() => {
        // connect() schedules the next bounded retry while preserving the
        // rejected promise for explicit callers.
      });
    }, delay);
  }

  /** Force replacement of a silent half-open socket without old-close races. */
  reconnect(): void {
    if (this.disposed) return;
    this.cancelReconnect();
    this.connectionAttempt?.abort();
    const oldSocket = this.socket;
    if (oldSocket) {
      this.websocketEventBatcher.flush();
      detachWebSocketHandlers(oldSocket);
      this.rejectPendingDispatches('WebSocket connection changed before dispatch confirmation');
      try {
        oldSocket.close(1000, 'reconnect');
      } catch {
        // The browser can throw if the socket is already closing.
      }
    }
    this.reconnectHydrate = this.state.run_id === this.runId ? this.state : null;
    const wasConnected = this._connected;
    this.socket = null;
    this.connectPromise = null;
    this._connected = false;
    if (wasConnected) this.emit();
    void this.connect(this.runId).catch(() => {
      // Automatic retry remains owned by connect()/scheduleReconnect().
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelReconnect();
    this.clearBackgroundHydrate();
    this.connectionAttempt?.abort();
    this.windowTarget?.removeEventListener('focus', this.handleForegroundRecovery);
    this.windowTarget?.removeEventListener('online', this.handleForegroundRecovery);
    this.documentTarget?.removeEventListener('visibilitychange', this.handleForegroundRecovery);
    this.websocketEventBatcher.dispose();
    if (this.socket) {
      detachWebSocketHandlers(this.socket);
      try {
        this.socket.close(1000, 'dispose');
      } catch {
        // Ignore teardown races.
      }
    }
    this.rejectPendingDispatches('WebSocket store disposed');
    this.socket = null;
    this.connectPromise = null;
    this._connected = false;
  }

  private lanePty(laneId: string): LanePtyHandlers {
    const key = laneId || 'primary';
    let lane = this._lanePty.get(key);
    if (!lane) {
      lane = { status: '', detail: '', outputHandlers: new Set(), statusHandlers: new Set() };
      this._lanePty.set(key, lane);
    }
    return lane;
  }

  /** `primary` and `lane_primary` refer to the same interactive PTY lane. */
  private lanePtyAliasKeys(laneId: string): string[] {
    const key = (laneId || 'primary').trim() || 'primary';
    if (key === 'primary' || key === 'lane_primary') {
      return ['lane_primary', 'primary'];
    }
    return [key];
  }

  private mirrorLanePtyStatus(status: string, laneId: string, detail = ''): void {
    for (const key of this.lanePtyAliasKeys(laneId)) {
      const lane = this.lanePty(key);
      lane.status = status;
      if (detail) {
        lane.detail = detail;
      } else if (status === 'booting' || status === 'ready') {
        lane.detail = '';
      }
      for (const handler of lane.statusHandlers) {
        handler(status);
      }
    }
  }

  private resolveFocusedLaneId(): string {
    const focusId = this.state.focused_lane_id;
    if (focusId) return focusId;
    const focused = this.state.pty_lanes?.find((lane) => lane.focused);
    return focused?.lane_id ?? 'primary';
  }

  private enqueueLanePtyOp(laneId: string, op: () => Promise<void>): Promise<void> {
    const key = laneId || 'primary';
    const prev = this._lanePtyOps.get(key) ?? Promise.resolve();
    const next = prev.then(op, op).finally(() => {
      if (this._lanePtyOps.get(key) === next) {
        this._lanePtyOps.delete(key);
      }
    });
    this._lanePtyOps.set(key, next);
    return next;
  }

  waitForLanePtyReady(laneId: string, timeoutMs = 15_000): Promise<boolean> {
    return this.waitForLanePtyReadyInternal(laneId, timeoutMs);
  }

  get ptySessionStatus(): string {
    return this._ptySessionStatus;
  }

  getLanePtyStatus(laneId: string): string {
    for (const key of this.lanePtyAliasKeys(laneId)) {
      const status = this.lanePty(key).status;
      if (status) return status;
    }
    return '';
  }

  getLanePtyDetail(laneId: string): string {
    for (const key of this.lanePtyAliasKeys(laneId)) {
      const detail = this.lanePty(key).detail;
      if (detail) return detail;
    }
    return '';
  }

  getLaneTranscript(laneId: string): string {
    return this.readLaneTranscript(laneId);
  }

  private normalizeLaneTranscriptKey(laneId: string): string {
    const raw = (laneId || 'primary').trim() || 'primary';
    if (raw === 'primary') return 'lane_primary';
    return raw;
  }

  private readLaneTranscript(laneId: string): string {
    const key = this.normalizeLaneTranscriptKey(laneId);
    return (
      this._laneTranscripts.get(key)
      ?? this._laneTranscripts.get(laneId)
      ?? (key !== 'primary' ? this._laneTranscripts.get('primary') : undefined)
      ?? ''
    );
  }

  private appendLaneTranscript(laneId: string, chunk: string): void {
    if (!chunk) return;
    const key = this.normalizeLaneTranscriptKey(laneId || this.resolveFocusedLaneId());
    const prev = this._laneTranscripts.get(key) ?? '';
    const next = (prev + chunk).slice(-ClutchStateStore.MAX_LANE_TRANSCRIPT_CHARS);
    this._laneTranscripts.set(key, next);
  }

  onPtyOutput(handler: (chunk: string) => void): () => void {
    this._ptyOutputHandlers.add(handler);
    return () => this._ptyOutputHandlers.delete(handler);
  }

  onPtyOutputForLane(laneId: string, handler: (chunk: string) => void): () => void {
    const lane = this.lanePty(laneId);
    lane.outputHandlers.add(handler);
    return () => lane.outputHandlers.delete(handler);
  }

  onPtyStatusChange(handler: (status: string) => void): () => void {
    this._ptyStatusHandlers.add(handler);
    return () => this._ptyStatusHandlers.delete(handler);
  }

  onPtyStatusChangeForLane(laneId: string, handler: (status: string) => void): () => void {
    const lane = this.lanePty(laneId);
    lane.statusHandlers.add(handler);
    return () => lane.statusHandlers.delete(handler);
  }

  onDispatchError(handler: (error: string) => void): () => void {
    this._dispatchErrorHandlers.add(handler);
    return () => this._dispatchErrorHandlers.delete(handler);
  }

  applyServerError(payload: unknown): void {
    const record = payload && typeof payload === 'object'
      ? payload as Record<string, unknown>
      : {};
    const text = typeof record.message === 'string' && record.message.trim()
      ? record.message.trim()
      : 'Request failed.';
    const code = typeof record.code === 'string' || typeof record.code === 'number'
      ? String(record.code).trim()
      : '';
    const timestamp = typeof record.timestamp === 'string' ? record.timestamp.trim() : '';
    const requestId = typeof record.request_id === 'string'
      ? record.request_id.trim()
      : typeof record.requestId === 'string'
        ? record.requestId.trim()
        : '';
    const details = [
      ...(code ? [{ label: 'code', value: code }] : []),
      ...(timestamp ? [{ label: 'timestamp', value: timestamp }] : []),
      ...(requestId ? [{ label: 'requestId', value: requestId }] : []),
    ];
    const notice = {
      id: `runtime-error:${code || stableRuntimeNoticeFingerprint(text)}`,
      severity: 'error' as const,
      title: 'Request failed',
      message: text,
      ...(details.length ? { details } : {}),
    };
    const previous = this.state.runtime_notices ?? [];
    this.applyPatch({
      runtime_notices: [
        ...previous.filter((item) => item.id !== notice.id),
        notice,
      ].slice(-5),
    });
  }

  dismissRuntimeNotice = (noticeId: string): void => {
    this.applyPatch({
      runtime_notices: (this.state.runtime_notices ?? []).filter(
        (notice) => notice.id !== noticeId,
      ),
    });
  };

  private dispatchPtyOutput(chunk: string, laneId = ''): void {
    this.appendLaneTranscript(laneId, chunk);
    const resolvedLaneId = laneId || this.resolveFocusedLaneId();
    const lane = resolvedLaneId ? this.lanePty(resolvedLaneId) : null;
    const aliasLane =
      resolvedLaneId === 'lane_primary'
        ? this.lanePty('primary')
        : resolvedLaneId === 'primary'
          ? this.lanePty('lane_primary')
          : null;
    for (const target of [lane, aliasLane]) {
      if (!target) continue;
      for (const handler of target.outputHandlers) {
        handler(chunk);
      }
    }
    for (const handler of this._ptyOutputHandlers) {
      handler(chunk);
    }
  }

  private setPtySessionStatus(status: string, laneId = '', detail = ''): void {
    if (laneId) {
      this.mirrorLanePtyStatus(status, laneId, detail);
    }
    this._ptySessionStatus = status;
    for (const handler of this._ptyStatusHandlers) {
      handler(status);
    }
  }

  async attachInteractivePty(
    cliTool: string,
    laneId?: string,
    options?: { configuredAgentId?: string },
  ): Promise<void> {
    const resolvedLane = laneId || this.resolveFocusedLaneId();
    return this.enqueueLanePtyOp(resolvedLane, async () => {
      this.setPtySessionStatus('booting', resolvedLane);
      const payload: Record<string, unknown> = {
        action: 'pty_attach',
        cli_tool: cliTool,
        lane_id: resolvedLane,
      };
      const configuredAgentId = options?.configuredAgentId?.trim();
      if (configuredAgentId) {
        payload.configured_agent_id = configuredAgentId;
      }
      await this.send(payload);
    });
  }

  async detachInteractivePty(laneId?: string): Promise<void> {
    const resolvedLane = laneId || this.resolveFocusedLaneId();
    return this.enqueueLanePtyOp(resolvedLane, async () => {
      await this.send({ action: 'pty_detach', lane_id: resolvedLane });
    });
  }

  async sendPtyInput(data: string, laneId?: string): Promise<void> {
    if (!data) return;
    const resolvedLane = laneId || this.resolveFocusedLaneId();
    await this.send({ action: 'pty_input', data, lane_id: resolvedLane });
  }

  async sendPtyResize(cols: number, rows: number, laneId?: string): Promise<void> {
    const resolvedLane = laneId || this.resolveFocusedLaneId();
    await this.send({ action: 'pty_resize', cols, rows, lane_id: resolvedLane });
  }

  private async delay(ms: number): Promise<void> {
    await new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  private async waitForLanePtyReadyInternal(laneId: string, timeoutMs = 15_000): Promise<boolean> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const status = this.getLanePtyStatus(laneId);
      if (status === 'ready') return true;
      if (status === 'blocked' || status === 'exited') return false;
      await this.delay(100);
    }
    return this.getLanePtyStatus(laneId) === 'ready';
  }

  /** Submit prompt to lane PTY after attach is ready (text + Enter). */
  async submitPtyPrompt(
    laneId: string,
    prompt: string,
    options?: { warmupMs?: number },
  ): Promise<boolean> {
    const text = prompt.trim();
    if (!text || !laneId) return false;

    const ready = await this.waitForLanePtyReadyInternal(laneId, 20_000);
    if (!ready) return false;

    const warmupMs = options?.warmupMs ?? 0;
    if (warmupMs > 0) {
      await this.delay(warmupMs);
    }

    try {
      await this.sendPtyInput(text, laneId);
      await this.delay(150);
      await this.sendPtyInput('\r', laneId);
      return true;
    } catch {
      return false;
    }
  }

  async ackPendingPtyInject(): Promise<void> {
    await this.connect(this.runId);
    await this.send({ action: 'pty_inject_ack' });
  }

  /** @deprecated Prefer pending_pty_inject + submitPtyPrompt after lane attach. */
  injectPtyPrompt(laneId: string, prompt: string): void {
    void this.submitPtyPrompt(laneId, prompt);
  }

  /** @deprecated Dispatch now sets pending_pty_inject; lane pane submits after PTY ready. */
  async injectDispatchPrompt(_targetDisplayName: string, _task: string): Promise<void> {
    return;
  }

  async previewDispatch(text: string): Promise<DispatchPreviewResult> {
    await this.connect(this.runId);
    return new Promise<DispatchPreviewResult>((resolve) => {
      this._dispatchPreviewResolvers.push(resolve);
      void this.send({ action: 'dispatch_preview', text }).catch(() => {
        const resolver = this._dispatchPreviewResolvers.pop();
        resolver?.({ ok: false, error: 'WebSocket send failed' });
      });
    });
  }

  async confirmDispatch(
    text: string,
    activeChips?: string[],
    targetAgent?: { id?: string; name?: string },
    laneTranscripts?: Array<{ lane_id: string; agent: string; transcript: string }>,
  ): Promise<void> {
    const payload: Record<string, unknown> = { action: 'dispatch_confirm', text };
    if (activeChips) payload.active_sources = activeChips;
    if (targetAgent?.id?.trim()) payload.target_configured_agent_id = targetAgent.id.trim();
    if (targetAgent?.name?.trim()) payload.target_configured_agent_name = targetAgent.name.trim();
    if (laneTranscripts && laneTranscripts.length > 0) payload.lane_transcripts = laneTranscripts;
    return new Promise<void>((resolve, reject) => {
      const resolver: DispatchConfirmResolver = { resolve, reject };
      this._dispatchConfirmResolvers.push(resolver);
      void this.send(payload).catch((error: unknown) => {
        const index = this._dispatchConfirmResolvers.indexOf(resolver);
        if (index >= 0) this._dispatchConfirmResolvers.splice(index, 1);
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }

  applyDispatchResult(
    event: 'dispatch_confirmed' | 'dispatch_error',
    payload: unknown,
  ): boolean {
    const resolver = this._dispatchConfirmResolvers.shift();
    if (!resolver) return false;
    if (event === 'dispatch_confirmed') {
      resolver.resolve();
      return true;
    }
    const record = payload && typeof payload === 'object'
      ? payload as Record<string, unknown>
      : {};
    const message = typeof record.error === 'string' && record.error.trim()
      ? record.error.trim()
      : 'Dispatch failed';
    resolver.reject(new Error(message));
    return true;
  }

  /** Optimistic Overview dispatch row — shown before confirm_dispatch state_patch arrives. */
  optimisticDispatchLogAppend(entry: DispatchLogEntry): void {
    this.pendingOptimisticDispatchIds.add(entry.id);
    this.state = {
      ...this.state,
      dispatch_log: [...(this.state.dispatch_log ?? []), entry],
    };
    this.emit();
  }

  async focusLane(laneId: string): Promise<void> {
    await this.send({ action: 'lane_focus', lane_id: laneId });
  }

  async collapseLane(laneId: string, collapsed = true): Promise<void> {
    const normalizedId = laneId === 'primary' ? 'lane_primary' : laneId;
    const lanes = this.state.pty_lanes ?? [];
    if (lanes.length > 0) {
      this.applyPatch({
        pty_lanes: lanes.map((lane) => {
          const id = lane.lane_id === 'primary' ? 'lane_primary' : lane.lane_id;
          return id === normalizedId ? { ...lane, collapsed } : lane;
        }),
      });
    } else {
      this.applyPatch({
        pty_lanes: [{
          lane_id: normalizedId,
          agent_type: '',
          label: '',
          status: 'running',
          focused: !collapsed,
          collapsed,
          run_id: this.runId,
        }],
      });
    }
    await this.send({ action: 'lane_collapse', lane_id: normalizedId, collapsed });
  }

  async completeLane(laneId: string): Promise<void> {
    await this.send({ action: 'lane_complete', lane_id: laneId });
  }

  onPtySessionsClosed(handler: () => void): () => void {
    this._ptyClosedHandlers.add(handler);
    return () => this._ptyClosedHandlers.delete(handler);
  }

  async fetchPtySessionStats(): Promise<PtySessionStats> {
    await this.connect(this.runId);
    return new Promise<PtySessionStats>((resolve) => {
      this._ptyStatsResolvers.push(resolve);
      void this.send({ action: 'pty_session_stats' }).catch(() => {
        const resolver = this._ptyStatsResolvers.pop();
        resolver?.({ total: 0, sessions: [] });
      });
    });
  }

  async closeAllPtySessions(): Promise<void> {
    await this.connect(this.runId);
    await this.send({ action: 'pty_close_all' });
  }

  async closeOtherPtySessions(keepLaneIds: string[]): Promise<void> {
    await this.connect(this.runId);
    await this.send({ action: 'pty_close_others', keep_lane_ids: keepLaneIds });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): ClutchState => this.state;

  replaceState = (state: ClutchState): void => {
    const normalized = normalizeClutchState(state, this.runId);
    if (normalized.run_id !== this.runId) {
      this.websocketEventBatcher.discard(() => true);
    }
    this.runId = normalized.run_id;
    this.state = normalized;
    this.emit();
  };

  prependMessagePage = (
    runId: string, before: string, requestedPage: NonNullable<ClutchState['message_page']>,
    page: { message_page: ClutchState['message_page']; messages: ChatMessage[] },
  ): boolean => {
    const current = this.state;
    if (current.run_id !== runId || current.message_page !== requestedPage
      || current.messages[0]?.id !== before) return false;
    this.state = {
      ...current,
      message_page: page.message_page && requestedPage.executions ? {
        ...page.message_page,
        executions: {
          count: requestedPage.executions.count,
          ordinals: { ...page.message_page.executions?.ordinals, ...requestedPage.executions.ordinals },
        },
      } : page.message_page,
      messages: [...page.messages, ...current.messages],
    };
    this.emit();
    return true;
  };

  /** After blocking workflow HTTP returns, keep richer incremental WS state when possible. */
  mergeWorkflowComplete = (remote: ClutchState): void => {
    const local = this.state;
    remote = normalizeClutchState(remote, this.runId);
    if (remote.run_id !== local.run_id) return;
    const endId = remote.messages.at(-1)?.id;
    const end = endId ? local.messages.findIndex(message => message.id === endId) : -1;
    if (end >= 0 && local.messages.slice(end + 1).some(message => message.agent === 'User')) {
      // The response predates another visible submission, including its lifecycle.
      return;
    }
    if (local.message_page && !remote.message_page && remote.messages.length <= local.message_page.start) {
      // Both workflow commands preserve conversation history. A response that
      // ends before this window and shares no row cannot supersede it.
      const visible = new Set(local.messages.map(message => message.id));
      if (!remote.messages.some(message => visible.has(message.id))) return;
    }
    remote = projectFullHistoryToOpenedPage(local, remote);
    const localCount = local.messages?.length ?? 0;
    const remoteCount = remote.messages?.length ?? 0;
    if (local.run_id === remote.run_id && localCount >= remoteCount && localCount > 0) {
      this.applyPatch({
        workflow_id: remote.workflow_id,
        workflow_start_message_id: remote.workflow_start_message_id,
        current_instruction: remote.current_instruction,
        status: remote.status,
        active_node_id: remote.active_node_id,
        active_agent: remote.active_agent,
        terminal_logs: remote.terminal_logs,
        hybrid_executions: remote.hybrid_executions,
        token_input: remote.token_input,
        token_output: remote.token_output,
        session_tokens: remote.session_tokens,
        session_cost_usd: remote.session_cost_usd,
      });
      return;
    }
    this.replaceState(remote);
  };

  /** Poll Sidecar HTTP state while a background plain-chat turn may still be running. */
  scheduleBackgroundHydrate = (
    runId: string,
    fetchState: (id: string) => Promise<ClutchState>,
  ): void => {
    if (this.backgroundHydrates.has(runId)) return;

    let inFlight = false;
    const poll = async () => {
      if (inFlight) return;
      inFlight = true;
      const stateAtRequest = this.state;
      try {
        const response = await fetchState(runId);
        // Cancellation/replacement invalidates the request as well as the timer.
        if (this.backgroundHydrates.get(runId) !== timer) return;
        // HTTP has no ordering token relative to WS. Retry on the next poll
        // instead of letting a response begun before an active update roll it back.
        if (this.runId === runId && this.state !== stateAtRequest) return;
        const remote = normalizeClutchState(response, runId);
        this.backgroundSnapshots.set(runId, remote);

        if (this.runId === runId) {
          // A selected, connected run already receives ordered live events. An HTTP
          // sample has no sequence for optimistic input, task cards or dispatches.
          if (this._connected && remote.status === 'running' && stateAtRequest.status === 'running') return;
          if (this.pendingUserMessageId && stateAtRequest.messages.some(m => m.id === this.pendingUserMessageId)
            && !remote.messages.some(m => m.id === this.pendingUserMessageId)) return;
          const localStream = stateAtRequest.assistant_stream;
          const behindStream = remote.status === 'running' && stateAtRequest.status === 'running'
            && localStream?.turn_id && (!remote.assistant_stream?.turn_id
              || (localStream.turn_id === remote.assistant_stream.turn_id && localStream.last_seq > remote.assistant_stream.last_seq));
          // Keep a newer in-flight stream and its tool/interaction state together.
          if (behindStream) return;
          // Poll only the latest page. Retain an older prefix only where its
          // absolute boundary and the server's first message identity agree.
          // Reconnect separately revalidates the entire opened window.
          this.state = keepOpenedHistoryPrefix(stateAtRequest, remote);
          this.emit();
        }
        if (remote.status !== 'running') {
          this.clearBackgroundHydrateForRun(runId);
        }
      } catch {
        // ignore transient fetch errors while polling
      } finally {
        inFlight = false;
      }
    };

    const timer = setInterval(() => { void poll(); }, 3000);
    this.backgroundHydrates.set(runId, timer);
    void poll();
  };

  clearBackgroundHydrateForRun = (runId: string): void => {
    const timer = this.backgroundHydrates.get(runId);
    if (timer) {
      clearInterval(timer);
      this.backgroundHydrates.delete(runId);
    }
  };

  clearBackgroundHydrate = (): void => {
    for (const runId of [...this.backgroundHydrates.keys()]) {
      this.clearBackgroundHydrateForRun(runId);
    }
  };

  setPendingHydrate = (state: ClutchState): void => {
    this.pendingHydrate = normalizeClutchState(state, state.run_id || this.runId);
  };

  triggerUpdate(): void {
    this.emit();
  }

  private emit(): void {
    if (this.suppressEmitDepth > 0) {
      this.suppressedEmitPending = true;
      return;
    }
    this.notifyListeners();
  }

  private notifyListeners(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private processWebSocketEnvelopeBatch(items: PendingWebSocketEnvelope[]): void {
    if (items.length === 0) return;
    this.suppressEmitDepth += 1;
    try {
      for (const item of coalesceAppRenderEvents(items)) {
        if (item.expectedRunId !== this.runId) continue;
        this.dispatchWebSocketEnvelope(item.envelope);
      }
    } finally {
      this.suppressEmitDepth -= 1;
      if (this.suppressEmitDepth === 0 && this.suppressedEmitPending) {
        this.suppressedEmitPending = false;
        this.notifyListeners();
      }
    }
  }

  private applyPatch(patch: Partial<ClutchState>, completeHistory = false): void {
    const next = normalizeClutchStatePatch(patch);
    const orderedAssistant = next.assistant_stream !== undefined
      && isOrderedAssistantStatePatch(next);
    const currentAssistantTurnId = this.state.assistant_stream?.turn_id?.trim() ?? '';
    const incomingAssistantTurnId = next.assistant_stream?.turn_id?.trim() ?? '';
    if (
      orderedAssistant
      && currentAssistantTurnId
      && incomingAssistantTurnId
      && currentAssistantTurnId !== incomingAssistantTurnId
    ) {
      // Fixed G2 scopes stream deltas to a turn identity. A delayed snapshot
      // from an older turn cannot reopen or overwrite the current draft.
      return;
    }
    if (
      orderedAssistant
      && next.assistant_stream!.last_seq <= (this.state.assistant_stream?.last_seq ?? 0)
    ) {
      // Ordered assistant snapshots are cumulative. A late or replayed draft
      // must not rewind visible text; lifecycle patches remain authoritative
      // barriers and may reset the stream to sequence zero.
      return;
    }
    if (next.messages !== undefined) {
      const incomingMessages = next.messages;
      if ((completeHistory && this.state.message_page)
        || isAuthoritativeMessageReplacement(this.state.messages, incomingMessages)) {
        // Only a complete history update can supersede the page cursor.
        // Optimistic rows and single-message receipts extend the same page.
        next.message_page = null;
        next.messages = incomingMessages;
        if (next.hybrid_executions === undefined) {
          const incomingIds = new Set(incomingMessages.map((message) => message.id));
          const deletedIds = this.state.messages
            .filter((message) => !incomingIds.has(message.id))
            .map((message) => message.id);
          if (deletedIds.length > 0) {
            const hybrid = { ...(this.state.hybrid_executions ?? {}) };
            for (const id of deletedIds) {
              delete hybrid[id];
              this.pendingHybridExecutions.delete(id);
            }
            next.hybrid_executions = hybrid;
          }
        }
      } else {
        next.messages = mergeChatMessages(this.state.messages, incomingMessages, {
          pendingUserMessageId: this.pendingUserMessageId,
        });
      }
      if (
        this.pendingUserMessageId
        && next.messages.some((message) => message.id === this.pendingUserMessageId)
      ) {
        const pendingIndex = next.messages.findIndex(
          (message) => message.id === this.pendingUserMessageId,
        );
        const hasAgentAfterPending = pendingIndex >= 0
          && next.messages
            .slice(pendingIndex + 1)
            .some((message) => message.agent !== 'User' && message.agent !== 'System');
        if (hasAgentAfterPending) {
          this.pendingUserMessageId = null;
        }
      }
    }
    if (next.hybrid_executions !== undefined) {
      next.hybrid_executions = {
        ...(this.state.hybrid_executions ?? {}),
        ...next.hybrid_executions,
      };
    }
    if (shouldPreserveOptimisticRun(this.state, next)) {
      delete next.status;
      if (!next.workflow_id && this.state.workflow_id) {
        delete next.workflow_id;
      }
      if (!next.current_instruction && this.state.current_instruction) {
        delete next.current_instruction;
      }
    }
    if (next.dispatch_log !== undefined) {
      next.dispatch_log = mergeDispatchLogs(this.state.dispatch_log ?? [], next.dispatch_log);
      for (const id of [...this.pendingOptimisticDispatchIds]) {
        const optimistic = (this.state.dispatch_log ?? []).find((entry) => entry.id === id);
        if (!optimistic) {
          this.pendingOptimisticDispatchIds.delete(id);
          continue;
        }
        const confirmed = next.dispatch_log.some(
          (entry) => entry.prompt === optimistic.prompt
            && entry.target === optimistic.target
            && !entry.id.startsWith('dispatch_opt_'),
        );
        if (confirmed) {
          this.pendingOptimisticDispatchIds.delete(id);
        }
      }
    }
    this.state = { ...this.state, ...next };
    this.emit();
  }

  private attachHybridExecution(data: HybridExecutionData): void {
    const messageId = data.messageId;
    if (!messageId) return;
    const payload: HybridExecutionPayload = {
      rawOutput: data.rawOutput,
      outputEvents: data.outputEvents,
    };
    const existingMessages = this.state.messages;
    const hasMessage = existingMessages.some((message) => message.id === messageId);
    if (!hasMessage) {
      this.pendingHybridExecutions.set(messageId, payload);
      return;
    }
    const messages = existingMessages.map((message) =>
      message.id === messageId
        ? mergeMessageFields(message, {
            ...message,
            rawOutput: payload.rawOutput ?? message.rawOutput,
            outputEvents: payload.outputEvents ?? message.outputEvents,
          })
        : message,
    );
    this.applyPatch({
      messages,
      hybrid_executions: {
        ...(this.state.hybrid_executions ?? {}),
        [messageId]: payload,
      },
    });
  }

  private applyPendingHybridExecution(message: ChatMessage): ChatMessage {
    const pending = this.pendingHybridExecutions.get(message.id);
    if (!pending) return message;
    this.pendingHybridExecutions.delete(message.id);
    this.applyPatch({
      hybrid_executions: {
        ...(this.state.hybrid_executions ?? {}),
        [message.id]: pending,
      },
    });
    return mergeMessageFields(message, {
      ...message,
      rawOutput: pending.rawOutput ?? message.rawOutput,
      outputEvents: pending.outputEvents ?? message.outputEvents,
    });
  }

  private appendMessage(message: ChatMessage): void {
    const enriched = this.applyPendingHybridExecution(message);
    const existingIndex = this.state.messages.findIndex(
      (item) => item.id === enriched.id,
    );
    if (existingIndex >= 0) {
      const existing = this.state.messages[existingIndex];
      const merged = mergeMessageFields(existing, enriched);
      if (transportValuesEqual(existing, merged)) return;
      const messages = [...this.state.messages];
      messages[existingIndex] = merged;
      this.applyPatch({ messages });
      return;
    }
    this.applyPatch({ messages: [...this.state.messages, enriched] });
  }

  private appendLog(line: string): void {
    if (!line || this.state.terminal_logs.at(-1) === line) return;
    this.applyPatch({ terminal_logs: [...this.state.terminal_logs, line] });
  }

  applyWebSocketEnvelope(
    envelope: WebSocketEnvelope,
    expectedRunId: string = this.runId,
  ): boolean {
    if (expectedRunId !== this.runId || !webSocketEnvelopeMatchesRun(envelope, expectedRunId)) {
      return false;
    }
    this.websocketEventBatcher({ envelope, expectedRunId });
    return true;
  }

  private dispatchWebSocketEnvelope(envelope: WebSocketEnvelope): void {
    if (envelope.event === 'task_note_attention') {
      publishTaskNoteAttention(envelope.data as TaskNoteAttentionEvent);
      return;
    }
    if (envelope.event === 'state_patch') {
      const data = envelope.data as StatePatchData;
      if (data.task_notes) publishTaskNoteAttention({ run_id: data.run_id, attention: data.task_notes.attention });
      if (data.snapshot) {
        const requested = this.reconnectHydrate;
        const remote = normalizeClutchState(data.patch, this.runId);
        const requestedStart = requested?.message_page?.start ?? 0;
        const remoteStart = remote.message_page?.start ?? 0;
        const openedEarlier = requested && (this.state.message_page?.start ?? 0) < requestedStart
          && remote.messages[requestedStart - remoteStart]?.id === requested.messages[0]?.id;
        this.reconnectHydrate = null;
        this.pendingHybridExecutions.clear();
        // A fresh previous-page HTTP read can finish after the reconnect requested
        // its window. Keep those additional rows only while both anchors agree.
        this.state = openedEarlier ? keepOpenedHistoryPrefix(this.state, remote) : remote;
        this.emit();
      } else if (this.reconnectHydrate) {
        const preferred = this.reconnectHydrate;
        this.reconnectHydrate = null;
        this.applyPatch(preferRicherSessionPatch(preferred, data.patch), data.patch.messages !== undefined);
      } else {
        this.applyPatch(data.patch, true);
      }
      return;
    }
    if (envelope.event === 'message') {
      const data = envelope.data as { message?: unknown };
      const message = normalizeChatMessage(data.message);
      if (message) this.appendMessage(message);
      return;
    }
    if (envelope.event === 'error') {
      this.applyServerError(envelope.data);
      return;
    }
    if (envelope.event === 'hybrid_execution') {
      this.attachHybridExecution(envelope.data as HybridExecutionData);
      return;
    }
    if (envelope.event === 'log') {
      const data = envelope.data as { message?: string };
      if (data.message) this.appendLog(data.message);
      return;
    }
    if (envelope.event === 'human_required') {
      this.applyPatch({ status: 'awaiting_human' });
      return;
    }
    if (envelope.event === 'validation_result') {
      const data = envelope.data as {
        node_id?: unknown;
        passed?: unknown;
        message?: unknown;
        timestamp?: unknown;
      };
      if (typeof data.passed !== 'boolean' || typeof data.message !== 'string') return;
      this.applyPatch({
        validation_result: {
          ...(typeof data.node_id === 'string' && data.node_id.trim()
            ? { node_id: data.node_id.trim() }
            : {}),
          passed: data.passed,
          message: data.message.trim(),
          ...(typeof data.timestamp === 'string' && data.timestamp.trim()
            ? { timestamp: data.timestamp.trim() }
            : {}),
        },
      });
      return;
    }
    if (envelope.event === 'file_changed') {
      window.dispatchEvent(new CustomEvent('clutch-file-changed', { detail: envelope.data }));
      return;
    }
    if (envelope.event === 'run_completed') {
      const data = envelope.data as { status?: string };
      if (data.status) this.applyPatch({ status: data.status as ClutchState['status'] });
      return;
    }
    if (envelope.event === 'pty_output') {
      const data = envelope.data as PtyOutputData;
      if (data.chunk) this.dispatchPtyOutput(data.chunk, data.lane_id ?? '');
      return;
    }
    if (envelope.event === 'pty_session_status') {
      const data = envelope.data as PtySessionStatusData;
      if (data.status) {
        this.setPtySessionStatus(
          data.status,
          data.lane_id ?? '',
          typeof data.message === 'string' ? data.message : '',
        );
      }
      return;
    }
    if (envelope.event === 'dispatch_preview') {
      const data = envelope.data as {
        ok?: boolean;
        preview?: DispatchPreviewPayload;
        error?: string;
      };
      const resolver = this._dispatchPreviewResolvers.shift();
      if (resolver) {
        resolver(
          data.ok && data.preview
            ? { ok: true, preview: data.preview }
            : { ok: false, error: data.error ?? 'Dispatch preview failed' },
        );
      }
      return;
    }
    if (envelope.event === 'dispatch_confirmed') {
      this.applyDispatchResult('dispatch_confirmed', envelope.data);
      return;
    }
    if (envelope.event === 'dispatch_error') {
      const data = envelope.data as { error?: string };
      const message = data.error ?? 'Dispatch failed';
      this.applyDispatchResult('dispatch_error', data);
      for (const handler of this._dispatchErrorHandlers) handler(message);
      return;
    }
    if (envelope.event === 'pty_session_stats') {
      const data = envelope.data as PtySessionStats & { run_id?: string };
      const resolver = this._ptyStatsResolvers.shift();
      resolver?.({ total: data.total ?? 0, sessions: data.sessions ?? [] });
      return;
    }
    if (envelope.event === 'pty_sessions_closed') {
      for (const lane of this._lanePty.values()) lane.status = 'detached';
      this._ptySessionStatus = 'detached';
      for (const handler of this._ptyClosedHandlers) handler();
    }
  }

  connect(runId: string = this.runId): Promise<void> {
    if (this.disposed) {
      return Promise.reject(new Error('WebSocket store is disposed'));
    }
    if (this.socket?.readyState === WEBSOCKET_OPEN && this.runId === runId) {
      return Promise.resolve();
    }

    if (this.connectPromise && this.runId === runId) {
      return this.connectPromise;
    }

    this.cancelReconnect();
    this.connectionAttempt?.abort();
    const attempt = new AbortController();
    this.connectionAttempt = attempt;
    if (this.socket) {
      this.websocketEventBatcher.discard(() => true);
      detachWebSocketHandlers(this.socket);
      this.rejectPendingDispatches('WebSocket connection changed before dispatch confirmation');
      this.socket.close();
      this.socket = null;
      this._connected = false;
    }
    this.connectPromise = null;
    if (this.runId !== runId) {
      this.websocketEventBatcher.discard(() => true);
      this._laneTranscripts.clear();
    }
    this.runId = runId;
    if (this.pendingHydrate?.run_id === runId) {
      this.state = this.pendingHydrate;
      this.reconnectHydrate = this.pendingHydrate;
      this.pendingHydrate = null;
    } else {
      const backgroundSnapshot = this.backgroundSnapshots.get(runId);
      if (backgroundSnapshot && this.state.run_id !== runId) {
        this.state = backgroundSnapshot;
        this.reconnectHydrate = backgroundSnapshot;
      } else if (this.state.run_id !== runId) {
        this.state = createEmptyState(runId);
        this.reconnectHydrate = null;
      }
    }
    this.emit();

    const requestedRunId = runId;
    this.lastActivityAt = this.now();
    let onAbort!: () => void;
    const cancelled = new Promise<void>((_resolve, reject) => {
      onAbort = () => reject(attempt.signal.reason);
      attempt.signal.addEventListener('abort', onAbort, { once: true });
    });
    const firstLoaded = this.state.messages[0]?.id;
    const from = firstLoaded ? `&message_from=${encodeURIComponent(firstLoaded)}` : '';
    const connection = this.websocketUrlResolver(`/ws/runs/${runId}?message_page=1${from}`).then(
      (wsUrl) =>
        new Promise<void>((resolve, reject) => {
      attempt.signal.throwIfAborted();
      const ws = this.websocketFactory(wsUrl);
      this.socket = ws;

      ws.onopen = () => {
        if (this.socket !== ws || this.runId !== requestedRunId) return;
        this.lastActivityAt = this.now();
        this.reconnectAttempts = 0;
        this._connected = true;
        this.emit();
        console.log('%c[Clutch WS] Connected to sidecar', 'color: #22c55e; font-weight: bold;');
        resolve();
      };

      ws.onmessage = (event) => {
        if (this.socket !== ws || this.runId !== requestedRunId) return;
        this.lastActivityAt = this.now();
        try {
          const envelope = JSON.parse(event.data) as WebSocketEnvelope;
          if (!webSocketEnvelopeMatchesRun(envelope, requestedRunId)) {
            console.warn('[Clutch WS] ignored stale event for another run:', envelope.event);
            return;
          }
          this.applyWebSocketEnvelope(envelope, requestedRunId);
        } catch {
          console.warn('[Clutch WS] non-JSON message:', event.data);
        }
      };

      ws.onerror = () => {
        if (this.socket !== ws || this.runId !== requestedRunId) return;
        this.connectPromise = null;
        reject(new Error('WebSocket connection failed'));
        this.scheduleReconnect();
      };

      ws.onclose = () => {
        if (this.socket !== ws || this.runId !== requestedRunId) return;
        this.websocketEventBatcher.flush();
        this.rejectPendingDispatches('WebSocket closed before dispatch confirmation');
        this.reconnectHydrate = this.state.run_id === requestedRunId ? this.state : null;
        this._connected = false;
        this.socket = null;
        this.connectPromise = null;
        this.emit();
        reject(new Error('WebSocket closed before connection opened'));
        this.scheduleReconnect();
      };
        }),
    );
    this.connectPromise = Promise.race([connection, cancelled]).catch((error: unknown) => {
      if (this.connectionAttempt === attempt && !attempt.signal.aborted && !this.disposed) {
        this.connectPromise = null;
        this.scheduleReconnect();
      }
      throw error;
    }).finally(() => {
      attempt.signal.removeEventListener('abort', onAbort);
    });
    return this.connectPromise;
  }

  clearTerminalLogs(): void {
    this.applyPatch({ terminal_logs: [] });
  }

  private rejectPendingDispatches(message: string): void {
    const pending = this._dispatchConfirmResolvers.splice(0);
    for (const resolver of pending) resolver.reject(new Error(message));
  }

  clearShellSessionNotice(): void {
    if (!this.state.shell_session_status?.startsWith('rejected_')) return;
    this.applyPatch({ shell_session_status: 'ready' });
  }

  appendOptimisticUserMessage(text: string, messageId?: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    const message = createUserChatMessage(trimmed);
    if (messageId) {
      message.id = messageId;
    }
    this.applyPatch({ messages: [...this.state.messages, message] });
  }

  /** One optimistic user-row owner for plain chat and workflow refine input. */
  optimisticChatSend(
    text: string,
    options: { preserveLifecycle?: boolean; taskNoteMaterials?: ChatMessage['task_note_materials'] } = {},
  ): string {
    const trimmed = text.trim();
    const message = createUserChatMessage(trimmed);
    if (options.taskNoteMaterials?.length) message.task_note_materials = options.taskNoteMaterials;
    const messageId = message.id;
    const patch: Partial<ClutchState> = {
      messages: [...this.state.messages, message],
    };
    this.pendingUserMessageId = messageId;
    if (!options.preserveLifecycle && this.state.status !== 'running') {
      patch.status = 'running';
      patch.terminal_logs = [
        ...(this.state.terminal_logs ?? []),
        `[CHAT] Starting: ${trimmed.slice(0, 240) || 'Continue'}`,
      ];
    }
    if (Object.keys(patch).length > 0) {
      this.applyPatch(patch);
    }
    return messageId;
  }

  clearWorkflowState(): void {
    this.applyPatch({ workflow_id: '' });
  }

  async send(payload: Record<string, unknown>): Promise<void> {
    const connection = this.connect(this.runId);
    const attempt = this.connectionAttempt;
    await connection;
    // A resolved connect() still yields a microtask. A new selection in that
    // gap must not send this command to a different (or ABA-replaced) socket.
    attempt?.signal.throwIfAborted();
    if (!this.socket || this.socket.readyState !== WEBSOCKET_OPEN) {
      throw new Error('WebSocket is not connected');
    }
    this.socket.send(JSON.stringify(payload));
  }
}

export const clutchStore = new ClutchStateStore();

export function useClutchState(): { state: ClutchState; connected: boolean } {
  const state = useSyncExternalStore(clutchStore.subscribe, clutchStore.getSnapshot);
  return { state, connected: clutchStore.connected };
}

export const connectSidecarWebSocket = (): Promise<void> =>
  clutchStore.connect(clutchStore.getSnapshot().run_id);

/** Image#134：清空当前对话内容（后端置空 messages+terminal_logs，state_patch 推回自动清） */
export const clearChatForSession = async (): Promise<void> => {
  await clutchStore.send(buildClearMessagesPayload(clutchStore.getSnapshot()));
};

export const clearWorkflowForSession = async (runId: string): Promise<void> => {
  await clutchStore.send({ action: 'clear_workflow' });
  clutchStore.clearWorkflowState();
};

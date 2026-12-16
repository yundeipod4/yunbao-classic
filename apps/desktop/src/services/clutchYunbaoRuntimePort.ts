import type { ClutchState } from '../types';
import {
  buildClearMessagesPayload,
  ClutchStateStore,
  clutchStore,
  createUserChatMessage,
  keepOpenedHistoryPrefix,
  projectFullHistoryToOpenedPage,
} from './clutchState';
import { createSessionRunId, normalizeChatMessages, normalizeClutchStatePatch } from './clutchStateUtils';
import { adaptClutchStateToYunbaoRunSnapshot, createClutchStateAdapter } from './yunbaoRuntimeAdapter';
import {
  compactRun,
  fetchRunState,
  rewindFileWrites,
  startWorkflowRun,
} from './runApi';
import { SIDECAR_BASE, sidecarFetch } from './sidecarUrl';
import {
  commandActivityHasHistory,
  shouldDiscardPersistedPtyLanes,
} from './commandActivityRuntime';
import {
  discardSessionWorktree,
  enableSessionWorktree,
  mergeSessionWorktree,
} from './worktreeApi';
import type {
  YunbaoRuntimeCommands,
  YunbaoRuntimePort,
  YunbaoSteerReceipt,
} from './yunbaoRuntimePort';
import {
  guardYunbaoRuntimeCommands,
  YUNBAO_RUNTIME_FULL_CAPABILITIES,
} from './yunbaoRuntimePort';

const CLUTCH_CAPABILITIES = Object.freeze({ ...YUNBAO_RUNTIME_FULL_CAPABILITIES, memberStop: false });

function normalizeTerminalSessionForResume(state: ClutchState): ClutchState {
  if (!shouldDiscardPersistedPtyLanes({
    dispatchLog: state.dispatch_log ?? [],
    lanes: state.pty_lanes ?? [],
  })) return state;
  return { ...state, pty_lanes: [] };
}

function commandErrorMessage(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== 'object') return fallback;
  const record = payload as Record<string, unknown>;
  const detail = record.detail;
  if (detail && typeof detail === 'object') {
    const message = (detail as Record<string, unknown>).message;
    if (typeof message === 'string' && message.trim()) return message.trim();
  }
  if (typeof detail === 'string' && detail.trim()) return detail.trim();
  if (typeof record.message === 'string' && record.message.trim()) return record.message.trim();
  return fallback;
}

async function queueResponseAccepted(response: Response, field: 'cancelled' | 'reordered'): Promise<boolean> {
  const payload = await response.json();
  if (!response.ok) throw new Error(commandErrorMessage(payload, `队列操作失败（HTTP ${response.status}）`));
  return payload[field] === true;
}

async function readSteerReceipt(response: Response, runId: string, clientMessageId: string,
  applyQueue?: (queue: NonNullable<ClutchState['pending_chat_queue']>) => void): Promise<YunbaoSteerReceipt> {
  const payload = await response.json();
  if (!response.ok) throw new Error(commandErrorMessage(payload, `补充失败（HTTP ${response.status}）`));
  if (!payload || typeof payload !== 'object'
    || (payload.status !== undefined && (payload.run_id !== runId || payload.client_message_id !== clientMessageId))
    || (payload.run_id !== undefined && payload.run_id !== runId)
    || (payload.client_message_id !== undefined && payload.client_message_id !== clientMessageId)) {
    throw new Error('补充回执身份不匹配，保留原请求等待核对。');
  }
  const identity = { runId, clientMessageId,
    ...(typeof payload.target?.turn_id === 'string' ? { target: { turnId: payload.target.turn_id } } : {}) };
  if (['accepted', 'queued', 'already_requested', 'consumed'].includes(payload.status)) {
    if (payload.pending_chat_queue !== undefined) {
      if (!Array.isArray(payload.pending_chat_queue) || !payload.pending_chat_queue.every((item: unknown) =>
        item && typeof item === 'object' && typeof (item as Record<string, unknown>).client_message_id === 'string'
        && typeof (item as Record<string, unknown>).text === 'string')) throw new Error('输入接收快照不完整，保留原请求等待核对。');
      applyQueue?.(payload.pending_chat_queue);
    }
    return { ...identity, status: payload.status };
  }
  if (payload.status === 'not_accepted'
    && ['no_new_input', 'not_running', 'target_changed', 'unsupported', 'unclassified'].includes(payload.reason)) {
    return { ...identity, status: 'not_accepted', reason: payload.reason };
  }
  // Older installed sidecars only acknowledged delivery offers. Never infer
  // consumption or a stopped turn from that compatibility response.
  if (payload.status === undefined && typeof payload.injected === 'boolean') {
    return payload.injected ? { ...identity, status: 'accepted' }
      : { ...identity, status: 'not_accepted', reason: 'unclassified' };
  }
  throw new Error('补充回执不完整，保留原请求等待核对。');
}

/** A bounded command wait over the existing store, not a delivery queue or message copy. */
async function sendConfirmedChatInput(store: ClutchStateStore, payload: Record<string, unknown>): Promise<void> {
  const original = store.getSnapshot();
  const workflow = Boolean(original.workflow_id);
  const requestId = String(payload.client_message_id);
  // Optional nulls added by the wire validator don't change the submitted material.
  const canonical = (value: unknown): string => JSON.stringify(value, (_key, child) => child && typeof child === 'object' && !Array.isArray(child)
    ? Object.fromEntries(Object.entries(child).filter(([, value]) => value != null).sort(([a], [b]) => a.localeCompare(b))) : child);
  // The existing wire validator coalesces identical material copies, in order.
  const materialIdentity = (materials: unknown) => Array.isArray(materials) && materials.length
    ? JSON.stringify([...new Set(materials.map(canonical))]) : '';
  const materialKey = materialIdentity(payload.task_note_materials);
  const accepted = (): boolean => {
    const state = store.getSnapshot();
    if (state.run_id !== original.run_id || state.workflow_start_message_id !== original.workflow_start_message_id) {
      throw new Error('目标任务已切换，尚未确认材料接收；请返回原任务核对草稿。');
    }
    if (!workflow) {
      const ownsId = (item: { source_client_message_ids?: string[] }) => item.source_client_message_ids?.includes(requestId);
      const queued = state.pending_chat_queue?.find(item => item.client_message_id === requestId || ownsId(item));
      const user = state.messages.find(message => message.agent === 'User' && (message.id === requestId || ownsId(message)));
      const receipt = queued ?? user;
      if (!receipt) return false;
      // The matched primary ID and its source aliases identify the same
      // accepted merge. Its combined text is no longer one input's payload.
      // The server also owns normalization of explicit Skill registry keys.
      const merged = Boolean(receipt.source_client_message_ids?.length);
      if (!merged && (receipt.text !== payload.text || materialIdentity(receipt.task_note_materials) !== materialKey)) {
        throw new Error('同一消息 ID 已用于不同内容，请核对草稿；未重复发送。');
      }
      return true;
    }
    const user = state.messages.find(message => message.id === requestId);
    if (!user) return false;
    const target = user.metadata?.workflowRefine;
    if (user.agent !== 'User' || user.text !== payload.text || materialIdentity(user.task_note_materials) !== materialKey
      || !target?.nodeId || target.startMessageId !== original.workflow_start_message_id
      || (payload.agent_id && target.agentId !== payload.agent_id)) {
      throw new Error('同一消息 ID 已用于不同内容或目标，请核对草稿；未重复发送。');
    }
    return true;
  };
  if (accepted()) return; // A retained canonical User/FIFO entry is already a local receipt.
  const previousErrors = new Set(original.runtime_notices ?? []);
  await new Promise<void>((resolve, reject) => {
    let finished = false;
    let wasConnected = store.connected;
    let unsubscribe = () => {};
    const finish = (error?: unknown) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      unsubscribe();
      if (error) reject(error); else resolve();
    };
    const timeout = setTimeout(() => finish(new Error('尚未确认后端接收，请保留草稿并核对后重试；不会自动重发。')), 15_000);
    unsubscribe = store.subscribe(() => {
      try {
        if (accepted()) { finish(); return; }
        const error = store.getSnapshot().runtime_notices?.find(notice => !previousErrors.has(notice)
          && notice.details?.some(detail => detail.label === 'requestId' && detail.value === requestId));
        if (error) finish(new Error(error.message));
        else if (wasConnected && !store.connected) finish(new Error('连接中断，接收结果未知；请保留草稿并核对。'));
        wasConnected ||= store.connected;
      } catch (error) { finish(error); }
    });
    void store.send(payload).catch(finish);
  });
}

export interface ClutchYunbaoRuntimePortDependencies {
  store?: ClutchStateStore;
  sidecarFetch?: typeof sidecarFetch;
  fetchRunState?: typeof fetchRunState;
}

export function createClutchYunbaoRuntimePort(
  dependencies: ClutchYunbaoRuntimePortDependencies = {},
): YunbaoRuntimePort {
  const store = dependencies.store ?? clutchStore;
  const fetchFromSidecar = dependencies.sidecarFetch ?? sidecarFetch;
  const fetchRuntimeState = dependencies.fetchRunState ?? fetchRunState;
  const readInputReceipt = async (response: Response, runId: string, clientMessageId: string, original: ClutchState) => {
    let queue: ClutchState['pending_chat_queue'];
    const receipt = await readSteerReceipt(response, runId, clientMessageId, value => { queue = value; });
    const hasUserReceipt = (state: ClutchState) => state.messages.some(message => message.agent === 'User'
      && (message.id === clientMessageId || message.source_client_message_ids?.includes(clientMessageId)));
    const current = store.getSnapshot();
    if (current.run_id !== runId || hasUserReceipt(current)) return receipt;
    if (receipt.status === 'consumed') {
      // An HTTP acknowledgement can arrive after a lost WS consumption patch.
      // Read the canonical User before clearing its only visible pending input.
      // Like background hydration, a concurrent WS update wins over HTTP.
      const { state: tail } = await fetchRuntimeState(runId, undefined, true);
      let authoritative = tail;
      if (tail.run_id === runId && tail.message_page && !hasUserReceipt(tail) && store.getSnapshot() === current) {
        // A grouped User can precede the tail. Verify its persisted source
        // IDs without replacing the user's reading window with the entire run.
        authoritative = (await fetchRuntimeState(runId)).state;
      }
      const latest = store.getSnapshot();
      if (latest.run_id !== runId || hasUserReceipt(latest)) return receipt;
      if (latest !== current || authoritative.run_id !== runId || !hasUserReceipt(authoritative)) {
        throw new Error('已接收补充，消息同步尚未完成；保留原输入，请核对后重试。');
      }
      store.replaceState(authoritative.message_page
        ? keepOpenedHistoryPrefix(current, authoritative)
        : projectFullHistoryToOpenedPage(current, authoritative));
      return receipt;
    }
    // HTTP and WS acknowledge the same owner. A newer queue wins; never replay
    // an old submission over its subsequent cancellation or consumption.
    if (queue && current.pending_chat_queue === original.pending_chat_queue) {
      store.replaceState({ ...current, pending_chat_queue: queue });
    }
    return receipt;
  };
  async function applyWorktreeReceipt(runId: string, request: ReturnType<typeof enableSessionWorktree>) {
    const before = store.getSnapshot();
    const result = await request;
    const current = store.getSnapshot();
    if (before.run_id === runId && current.run_id === runId && result.state.run_id === runId
      && current.worktree_isolation === before.worktree_isolation) {
      store.replaceState({ ...current, worktree_isolation: result.state.worktree_isolation });
    }
    return result;
  }
  const commandImplementation: YunbaoRuntimeCommands = {
  createRunId: createSessionRunId,

  reserveMessageId(text) {
    return createUserChatMessage(text).id;
  },

  connect(runId) {
    return store.connect(runId);
  },

  scheduleBackgroundHydrate(runId) {
    const snapshot = store.getSnapshot();
    if (snapshot.run_id !== runId || snapshot.status !== 'running') return;
    store.scheduleBackgroundHydrate(runId, async (id) => (await fetchRuntimeState(id, undefined, true)).state);
  },

  async prepareRunSwitch(runId, signal) {
    signal?.throwIfAborted();
    const { state } = await fetchRuntimeState(runId, signal, true);
    signal?.throwIfAborted();
    const normalized = normalizeTerminalSessionForResume(state);
    store.setPendingHydrate(normalized);
    return {
      agentId: normalized.cli_session_agent_id || normalized.claude_session_agent_id || null,
      hasTerminalHistory: commandActivityHasHistory({
        dispatchLog: normalized.dispatch_log ?? [],
      }),
    };
  },

  async readRunSnapshot(runId) {
    const { state } = await fetchRuntimeState(runId);
    return adaptClutchStateToYunbaoRunSnapshot(state);
  },

  async sendChatMessage(request) {
    if (request.responseMaxChars !== undefined) throw new Error('此任务不支持回复篇幅校验；草稿保留。');
    const trimmed = request.text.trim();
    const taskNoteMaterials = request.productContext?.taskNoteMaterials?.length
      ? structuredClone([...request.productContext.taskNoteMaterials]) : undefined;
    const workflowMaterial = Boolean(taskNoteMaterials && store.getSnapshot().workflow_id);
    const confirmedInput = !store.getSnapshot().workflow_id || workflowMaterial;
    const clientMessageId = request.clientMessageId
      ?? (request.optimistic === false || confirmedInput
        ? createUserChatMessage(trimmed).id
        : store.optimisticChatSend(trimmed, {
            preserveLifecycle: request.preserveLifecycle,
            taskNoteMaterials,
          }));
    const payload: Record<string, unknown> = { text: trimmed };
    if (request.agentId) payload.agent_id = request.agentId;
    if (request.expertId !== undefined) payload.expert_id = request.expertId;
    if (request.modelId) payload.model_id = request.modelId;
    if (clientMessageId) payload.client_message_id = clientMessageId;
    if (request.productContext?.scenarioId) {
      payload.scenario = request.productContext.scenarioId;
    }
    if (request.productContext?.continuationRunId) {
      payload.continue_from = request.productContext.continuationRunId;
    }
    if (request.productContext?.handoffSummary) {
      payload.handoff_summary = request.productContext.handoffSummary;
    }
    if (request.productContext?.goalObjective) {
      payload.goal_objective = request.productContext.goalObjective;
    }
    if (taskNoteMaterials) payload.task_note_materials = taskNoteMaterials;
    if (request.skillInvocations?.length) payload.skill_invocations = [...request.skillInvocations];
    if (confirmedInput) await sendConfirmedChatInput(store, payload);
    else await store.send(payload);
    return clientMessageId;
  },

  async selectExpert(runId, expertId, agentId) {
    const before = store.getSnapshot();
    const response = await fetchFromSidecar(`${SIDECAR_BASE}/api/sessions/${encodeURIComponent(runId)}/expert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expert_id: expertId, ...(agentId ? { agent_id: agentId } : {}) }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(commandErrorMessage(result, '专家选择未保存'));
    // Apply the confirmed choice if no newer state arrived during the request.
    if (before.run_id === runId && store.getSnapshot() === before &&
        result.run_id === runId && result.selected_expert_id === expertId) {
      store.replaceState({ ...before, selected_expert_id: expertId });
    }
  },

  async clearConversation(taskNotesConfirmation) {
    await store.send(buildClearMessagesPayload(store.getSnapshot(), taskNotesConfirmation));
  },

  async compactConversation(runId) {
    const result = await compactRun(runId);
    const beforeRefresh = store.getSnapshot();
    if (result.compacted && beforeRefresh.run_id === runId) {
      const response = await fetchRuntimeState(runId);
      if (store.getSnapshot() === beforeRefresh && response.state.run_id === runId) store.replaceState(response.state);
    }
    return { compacted: result.compacted, messageCount: result.message_count };
  },

  async removeQueuedMessage(runId, clientMessageId) {
    const response = await fetchFromSidecar(`${SIDECAR_BASE}/api/yunbao/chat/queue/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ run_id: runId, client_message_id: clientMessageId }),
    });
    if (!await queueResponseAccepted(response, 'cancelled')) return false;
    const snapshot = store.getSnapshot();
    if (snapshot.run_id === runId && snapshot.pending_chat_queue?.some(item => item.client_message_id === clientMessageId)) {
      store.replaceState({
        ...snapshot,
        pending_chat_queue: snapshot.pending_chat_queue.filter(item => item.client_message_id !== clientMessageId),
      });
    }
    return true;
  },

  async reorderQueuedMessages(runId, clientMessageIds) {
    const requestedQueue = store.getSnapshot().pending_chat_queue;
    const response = await fetchFromSidecar(`${SIDECAR_BASE}/api/yunbao/chat/queue/reorder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ run_id: runId, client_message_ids: clientMessageIds }),
    });
    if (!await queueResponseAccepted(response, 'reordered')) return false;
    const snapshot = store.getSnapshot();
    // A queue patch (including the operation's own WS receipt) is authoritative.
    // Never replay this older request over a newer queue or another session.
    if (snapshot.run_id !== runId || snapshot.pending_chat_queue !== requestedQueue) return true;
    const byId = new Map(
      (snapshot.pending_chat_queue ?? []).map((item) => [item.client_message_id, item]),
    );
    const reordered = clientMessageIds.flatMap((id) => {
      const item = byId.get(id);
      return item ? [item] : [];
    });
    if (reordered.length === clientMessageIds.length) {
      const movableIds = new Set(clientMessageIds);
      let index = 0;
      // Only the visible ordinary queue was reordered. Submitted inputs and
      // resource-pool admission keep their canonical positions and identities.
      store.replaceState({ ...snapshot, pending_chat_queue: (snapshot.pending_chat_queue ?? []).map(item =>
        movableIds.has(item.client_message_id) ? reordered[index++]! : item) });
    }
    return true;
  },

  async steerQueuedMessage(runId, clientMessageId, displayedTurnId) {
    const original = store.getSnapshot();
    const expectedTurnId = displayedTurnId === undefined ? adaptClutchStateToYunbaoRunSnapshot(original).chatSteerTargetTurnId : displayedTurnId;
    const response = await fetchFromSidecar(`${SIDECAR_BASE}/api/yunbao/chat/queue/steer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ run_id: runId, client_message_id: clientMessageId, expected_turn_id: expectedTurnId }),
    });
    // Acceptance only schedules delivery. The canonical consumption patch
    // removes the item; Stop before that point must leave it visible/recoverable.
    return readInputReceipt(response, runId, clientMessageId, original);
  },

  async steerComposerMessage(runId, text, clientMessageId, taskNoteMaterials, skillInvocations, checkOnly = false, options) {
    const original = store.getSnapshot();
    const expectedTurnId = options?.expectedTurnId ?? adaptClutchStateToYunbaoRunSnapshot(store.getSnapshot()).chatSteerTargetTurnId;
    const response = await fetchFromSidecar(`${SIDECAR_BASE}/api/yunbao/chat/steer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        run_id: runId, text, client_message_id: clientMessageId,
        ...(checkOnly ? { check_only: true } : { expected_turn_id: expectedTurnId }),
        ...(options?.agentId ? { agent_id: options.agentId } : {}),
        ...(options?.modelId ? { model_id: options.modelId } : {}),
        ...(taskNoteMaterials?.length ? { task_note_materials: taskNoteMaterials } : {}),
        ...(skillInvocations?.length ? { skill_invocations: skillInvocations } : {}),
      }),
    });
    return readInputReceipt(response, runId, clientMessageId, original);
  },

  async undoLatestConversationTurn(runId, messageId) {
    const before = store.getSnapshot();
    const response = await fetchFromSidecar(`${SIDECAR_BASE}/api/yunbao/chat/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ run_id: runId, message_id: messageId, count: 1 }),
    });
    const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
    const remoteState = payload.state;
    if (
      !response.ok
      || payload.undone !== true
      || !remoteState
      || typeof remoteState !== 'object'
      || String((remoteState as Record<string, unknown>).run_id || '') !== runId
    ) throw new Error(commandErrorMessage(payload, '撤销上一轮失败'));

    // Live undo patches share the same commit. Retain subsequent live updates if this HTTP receipt arrives later.
    if (before.run_id === runId && store.getSnapshot() === before) store.replaceState(remoteState as ClutchState);
    return {
      undoneTurns: Number(payload.undone_turns) || 1,
      removedMessageIds: Array.isArray(payload.removed_message_ids)
        ? payload.removed_message_ids.map((value) => String(value)).filter(Boolean)
        : [],
    };
  },

  async submitHumanDecision(decision, instructions, target) {
    if (typeof decision !== 'string') throw new Error('此执行路径不接受原生目标回应，未改为匿名批准。');
    if (!target?.runId || !target.toolCallId) throw new Error('原确认事项缺少身份，未提交匿名批准。');
    const response = await fetchFromSidecar(`${SIDECAR_BASE}/api/runs/${encodeURIComponent(target.runId)}/human-decision`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, instructions: instructions ?? '', tool_call_id: target.toolCallId, step_id: target.stepId ?? '' }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(commandErrorMessage(payload, `确认未提交（HTTP ${response.status}）`));
  },

  moveForegroundCommandToBackground(commandId) {
    if (!commandId.trim()) return Promise.reject(new Error('缺少前台命令标识，请等待状态刷新后重试。'));
    return store.send({ action: 'move_fg_to_background', command_id: commandId });
  },

  stopBackgroundJob(jobId) {
    // Sending is not a completion receipt. Only the backend bg_jobs patch
    // changes the task lifecycle; callers receive transport failures.
    return store.send({ action: 'kill_bg_job', job_id: jobId });
  },
  async stopMemberInvocation() {
    throw new Error('此引擎不支持成员局部停止，未改为停止整项任务。');
  },

  closeAllPtySessions() {
    return store.closeAllPtySessions();
  },

  closeOtherPtySessions(keepLaneIds) {
    return store.closeOtherPtySessions(keepLaneIds);
  },

  ackPendingPtyInject() {
    return store.ackPendingPtyInject();
  },

  attachInteractivePty(cliTool, laneId, options) {
    return store.attachInteractivePty(cliTool, laneId, options);
  },

  detachInteractiveTerminal(laneId) {
    return store.detachInteractivePty(laneId);
  },

  focusTerminalLane(laneId) {
    return store.focusLane(laneId);
  },

  collapseTerminalLane(laneId, collapsed) {
    return store.collapseLane(laneId, collapsed);
  },

  fetchPtySessionStats() {
    return store.fetchPtySessionStats();
  },

  getLanePtyStatus(laneId) {
    return store.getLanePtyStatus(laneId);
  },

  getLanePtyDetail(laneId) {
    return store.getLanePtyDetail(laneId);
  },

  getLaneTranscript(laneId) {
    return store.getLaneTranscript(laneId);
  },

  onPtyOutputForLane(laneId, handler) {
    return store.onPtyOutputForLane(laneId, handler);
  },

  onPtyStatusChange(handler) {
    return store.onPtyStatusChange(handler);
  },

  onPtyStatusChangeForLane(laneId, handler) {
    return store.onPtyStatusChangeForLane(laneId, handler);
  },

  onPtySessionsClosed(handler) {
    return store.onPtySessionsClosed(handler);
  },

  onDispatchError(handler) {
    return store.onDispatchError(handler);
  },

  previewTerminalDispatch(text) {
    return store.previewDispatch(text);
  },

  confirmTerminalDispatch(text, activeChips, targetAgent, laneTranscripts) {
    return store.confirmDispatch(text, activeChips, targetAgent, laneTranscripts);
  },

  optimisticDispatchLogAppend(entry) {
    store.optimisticDispatchLogAppend(entry);
  },

  sendPtyInput(data, laneId) {
    return store.sendPtyInput(data, laneId);
  },

  sendPtyResize(cols, rows, laneId) {
    return store.sendPtyResize(cols, rows, laneId);
  },

  submitPtyPrompt(laneId, prompt, options) {
    return store.submitPtyPrompt(laneId, prompt, options);
  },

  waitForLanePtyReady(laneId, timeoutMs) {
    return store.waitForLanePtyReady(laneId, timeoutMs);
  },

  clearTerminalLogs() {
    store.clearTerminalLogs();
  },

  async stopRun() {
    const snapshot = store.getSnapshot();
    const response = await fetchFromSidecar(
      `${SIDECAR_BASE}/api/runs/${encodeURIComponent(snapshot.run_id)}/stop`,
      { method: 'POST' },
    );
    const payload: unknown = await response.json();
    if (!response.ok) throw new Error(commandErrorMessage(payload, `停止请求失败（HTTP ${response.status}）`));
    // The receipt confirms command cleanup, not a replacement message store.
    // Terminal facts still arrive through the existing WS / reconnect path.
  },

  continueRun(options) {
    return store.send({ action: 'continue_run', agent_id: options?.agentId,
      model_id: options?.modelId, queued_message_id: options?.queuedMessageId });
  },

  async startWorkflow(request) {
    const taskNoteMaterials = request.productContext?.taskNoteMaterials?.length
      ? structuredClone([...request.productContext.taskNoteMaterials]) : undefined;
    // All SOP starts await the original server facts. A rejected HTTP request
    // must neither invent a bound workflow nor overwrite newer WS state.
    const clientMessageId = request.clientMessageId ?? createUserChatMessage(request.instruction.trim()).id;
    if (!store.connected) await store.connect(request.runId);
    const result = await startWorkflowRun(
      request.runId,
      request.workflowId,
      request.instruction,
      clientMessageId,
      taskNoteMaterials,
      request.modelId,
      request.skillInvocations,
    );
    if (store.getSnapshot().run_id === request.runId) store.mergeWorkflowComplete(result.state);
  },

  async clearWorkflow(runId) {
    const response = await sidecarFetch(`${SIDECAR_BASE}/api/runs/${encodeURIComponent(runId)}/workflow/clear`, {
      method: 'POST',
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(commandErrorMessage(payload, '取消工作流失败；原选择已保留。'));
    if (store.getSnapshot().run_id === runId) store.mergeWorkflowComplete(payload.state);
  },

  async enableWorktree(runId) {
    await applyWorktreeReceipt(runId, enableSessionWorktree(runId));
    return { summary: 'Worktree isolation enabled' };
  },

  async mergeWorktree(runId, worktreeId) {
    const result = await applyWorktreeReceipt(runId, mergeSessionWorktree(runId, worktreeId));
    return { summary: result.summary || 'Worktree merged' };
  },

  async discardWorktree(runId, worktreeId) {
    await applyWorktreeReceipt(runId, discardSessionWorktree(runId, worktreeId));
    return { summary: 'Worktree discarded' };
  },

  async rewindLatestFileWrites(runId) {
    try {
      const result = await rewindFileWrites(runId, 1);
      return result.detail;
    } catch (error) {
      store.applyServerError({
        code: 'rewind_failed',
        message: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  },

  dismissShellSessionNotice() {
    store.clearShellSessionNotice();
  },

  dismissRuntimeNotice(noticeId) {
    store.dismissRuntimeNotice(noticeId);
  },
  };

  const commands = guardYunbaoRuntimeCommands(CLUTCH_CAPABILITIES, commandImplementation);
  const adaptSnapshot = createClutchStateAdapter();
  let cachedState: ClutchState = store.getSnapshot();
  let cachedSnapshot = adaptSnapshot(cachedState);

  return {
    id: 'clutch',
    capabilities: CLUTCH_CAPABILITIES,
    commands,
    getSnapshot() {
      const state = store.getSnapshot();
      if (state !== cachedState) {
        cachedState = state;
        cachedSnapshot = adaptSnapshot(state, cachedSnapshot);
      }
      return cachedSnapshot;
    },
    subscribe: store.subscribe,
    isConnected: () => store.connected,
    async loadEarlierMessages(runId, signal) {
      const initial = store.getSnapshot();
      const before = initial.messages[0]?.id;
      if (initial.run_id !== runId || !initial.message_page || !before) return;
      let leftSession = false;
      const unsubscribe = store.subscribe(() => {
        if (store.getSnapshot().run_id !== runId) leftSession = true;
      });
      try {
        let requestedPage = initial.message_page;
        for (let attempt = 0; attempt < 2; attempt++) {
          const response = await fetchFromSidecar(
            `${SIDECAR_BASE}/api/runs/${encodeURIComponent(runId)}/messages?before=${encodeURIComponent(before)}`,
            { signal },
          );
          const payload = await response.json();
          signal?.throwIfAborted();
          const current = store.getSnapshot();
          if (leftSession || current.run_id !== runId || !current.message_page || current.messages[0]?.id !== before) return;
          if (current.message_page !== requestedPage) {
            // The fresh snapshot may contain edits outside its visible page.
            // Re-read the same requested boundary instead of applying older rows.
            if (attempt === 0) {
              requestedPage = current.message_page;
              continue;
            }
            throw new Error('历史已更新，请重新读取更早消息。');
          }
          if (!response.ok) throw new Error(commandErrorMessage(payload, `读取历史失败（HTTP ${response.status}）`));
          const messages = normalizeChatMessages(payload.messages);
          const { message_page } = normalizeClutchStatePatch({ message_page: payload.message_page });
          const loadedIds = new Set(current.messages.map(message => message.id));
          if (payload.run_id !== runId || payload.before !== before
            || message_page === undefined || messages.length + (message_page?.start ?? 0) !== requestedPage.start
            || !messages.length || messages.some(message => loadedIds.has(message.id))) {
            throw new Error('历史已更新，请重新打开会话后再读取。');
          }
          store.prependMessagePage(runId, before, requestedPage, { message_page, messages });
          return;
        }
      } finally {
        unsubscribe();
      }
    },
  };
}

export const clutchYunbaoRuntimePort = createClutchYunbaoRuntimePort();

import type { TaskNoteMaterial, YunbaoRunSnapshot } from '../types';
import {
  createEmptyYunbaoRunSnapshot,
  guardYunbaoRuntimeCommands,
  YUNBAO_RUNTIME_FULL_CAPABILITIES,
  type YunbaoRuntimeCapabilities,
  type YunbaoRuntimeCommands,
  type YunbaoRuntimePort,
} from './yunbaoRuntimePort';

export function createInMemoryYunbaoRuntimePort(
  initialSnapshot: YunbaoRunSnapshot,
  capabilityOverrides: Partial<YunbaoRuntimeCapabilities> = {},
): YunbaoRuntimePort {
  let snapshot = initialSnapshot;
  let connected = false;
  let idSequence = 0;
  const listeners = new Set<() => void>();
  const capabilities = Object.freeze({
    ...YUNBAO_RUNTIME_FULL_CAPABILITIES,
    ...capabilityOverrides,
  });

  const emit = () => {
    for (const listener of listeners) listener();
  };
  const commit = (next: YunbaoRunSnapshot) => {
    if (next === snapshot) return;
    snapshot = next;
    emit();
  };
  const nextId = (prefix: string) => `${prefix}-${++idSequence}`;
  const appendUserMessage = (text: string, messageId: string, materials?: readonly TaskNoteMaterial[]) => {
    const turnId = `turn:${messageId}`;
    const ordinal = snapshot.turns.length;
    commit({
      ...snapshot,
      status: 'running',
      messageEnvelopes: [
        ...snapshot.messageEnvelopes,
        {
          messageId,
          turnId,
          origin: 'user',
          actorName: 'User',
          transportText: text,
          ...(materials?.length ? { taskNoteMaterials: structuredClone(materials) } : {}),
        },
      ],
      turns: [
        ...snapshot.turns,
        {
          turnId,
          ordinal,
          origin: 'user',
          messageIds: [messageId],
          blocks: [{
            runId: snapshot.runId,
            blockId: `block:${messageId}:text`,
            messageId,
            turnId,
            seq: 0,
            ordinal: 0,
            kind: 'user-text',
            lifecycle: 'sealed',
            payload: { text },
            source: 'canonical',
          }],
        },
      ],
    });
  };

  const implementation: YunbaoRuntimeCommands = {
    createRunId: restoredDraftId => restoredDraftId ?? nextId('run'),
    reserveMessageId: () => nextId('message'),
    async connect(runId) {
      const wasConnected = connected;
      connected = true;
      if (snapshot.runId !== runId) {
        commit(createEmptyYunbaoRunSnapshot(runId));
      } else if (!wasConnected) {
        emit();
      }
    },
    scheduleBackgroundHydrate: () => undefined,
    async prepareRunSwitch(_runId, signal) {
      signal?.throwIfAborted();
      return {
        agentId: null,
        hasTerminalHistory: snapshot.dispatchLog.length > 0,
      };
    },
    async readRunSnapshot(runId) {
      return runId === snapshot.runId ? snapshot : createEmptyYunbaoRunSnapshot(runId);
    },
    async sendChatMessage(request) {
      const messageId = request.clientMessageId ?? nextId('message');
      appendUserMessage(request.text.trim(), messageId, request.productContext?.taskNoteMaterials);
      return messageId;
    },
    async selectExpert(runId, expertId) {
      if (runId !== snapshot.runId) throw new Error('会话不存在');
      commit({ ...snapshot, selectedExpertId: expertId });
    },
    async clearConversation() {
      commit({
        ...snapshot,
        status: 'idle',
        turns: [],
        messageEnvelopes: [],
        activeTurn: null,
      });
    },
    async compactConversation() {
      return {
        compacted: snapshot.messageEnvelopes.length > 2,
        messageCount: snapshot.messageEnvelopes.length,
      };
    },
    async removeQueuedMessage(runId, clientMessageId) {
      if (snapshot.runId !== runId || !snapshot.pendingChatQueue.some(item => item.clientMessageId === clientMessageId)) return false;
      commit({
        ...snapshot,
        pendingChatQueue: snapshot.pendingChatQueue.filter(
          (item) => item.clientMessageId !== clientMessageId,
        ),
      });
      return true;
    },
    async reorderQueuedMessages(_runId, clientMessageIds) {
      const byId = new Map(snapshot.pendingChatQueue.map((item) => [item.clientMessageId, item]));
      const reordered = clientMessageIds.flatMap((id) => {
        const item = byId.get(id);
        return item ? [item] : [];
      });
      if (reordered.length !== byId.size) return false;
      commit({ ...snapshot, pendingChatQueue: reordered });
      return true;
    },
    async steerQueuedMessage(runId, clientMessageId) {
      const identity = { runId, clientMessageId };
      if (snapshot.runId !== runId) return { ...identity, status: 'not_accepted', reason: 'target_changed' };
      if (snapshot.messageEnvelopes.some(message => message.messageId === clientMessageId && message.origin === 'user')) {
        return { ...identity, status: 'consumed' };
      }
      const item = snapshot.pendingChatQueue.find(
        (candidate) => candidate.clientMessageId === clientMessageId,
      );
      if (!item) return { ...identity, status: 'not_accepted', reason: 'no_new_input' };
      await implementation.removeQueuedMessage(runId, clientMessageId);
      appendUserMessage(item.text, clientMessageId, item.taskNoteMaterials);
      return { ...identity, status: 'consumed' };
    },
    async steerComposerMessage(runId, text, clientMessageId, taskNoteMaterials, _skills, checkOnly) {
      const identity = { runId, clientMessageId };
      if (snapshot.runId !== runId) return { ...identity, status: 'not_accepted', reason: 'target_changed' };
      if (snapshot.messageEnvelopes.some(message => message.messageId === clientMessageId && message.origin === 'user')) {
        return { ...identity, status: 'consumed' };
      }
      if (checkOnly || !text.trim()) return { ...identity, status: 'not_accepted', reason: 'no_new_input' };
      appendUserMessage(text.trim(), clientMessageId, taskNoteMaterials);
      return { ...identity, status: 'consumed' };
    },
    async undoLatestConversationTurn(runId) {
      if (snapshot.runId !== runId) return { undoneTurns: 0, removedMessageIds: [] };
      let userIndex = -1;
      for (let index = snapshot.turns.length - 1; index >= 0; index -= 1) {
        if (snapshot.turns[index]?.origin === 'user') {
          userIndex = index;
          break;
        }
      }
      if (userIndex < 0) return { undoneTurns: 0, removedMessageIds: [] };
      const removedTurns = snapshot.turns.slice(userIndex);
      const removedMessageIds = removedTurns.flatMap((turn) => [...turn.messageIds]);
      const removed = new Set(removedMessageIds);
      commit({
        ...snapshot,
        status: 'idle',
        turns: snapshot.turns.slice(0, userIndex),
        messageEnvelopes: snapshot.messageEnvelopes.filter(
          (message) => !removed.has(message.messageId),
        ),
        activeTurn: null,
      });
      return { undoneTurns: 1, removedMessageIds };
    },
    async submitHumanDecision() {
      commit({
        ...snapshot,
        activeState: {
          ...snapshot.activeState,
          pendingInteraction: { approval: null, question: null, plan: null },
        },
      });
    },
    async moveForegroundCommandToBackground(commandId) {
      if (!commandId || snapshot.activeState.foregroundShell?.id !== commandId) {
        throw new Error('Foreground command is no longer available.');
      }
      commit({
        ...snapshot,
        activeState: { ...snapshot.activeState, foregroundShell: null },
      });
    },
    async stopBackgroundJob(jobId) {
      commit({
        ...snapshot,
        activeState: {
          ...snapshot.activeState,
          backgroundJobs: snapshot.activeState.backgroundJobs.map((job) => (
            job.id === jobId ? { ...job, status: 'killed' as const } : job
          )),
        },
      });
    },
    async stopMemberInvocation() {
      throw new Error('In-memory Runtime has no native member command receipt.');
    },
    async closeAllPtySessions() {
      commit({
        ...snapshot,
        ptyLanes: [],
        focusedPtyLaneId: null,
        pendingPtyInject: null,
      });
    },
    async closeOtherPtySessions(keepLaneIds) {
      const keep = new Set(keepLaneIds);
      commit({
        ...snapshot,
        ptyLanes: snapshot.ptyLanes.filter((lane) => keep.has(lane.lane_id)),
      });
    },
    async ackPendingPtyInject() {
      commit({ ...snapshot, pendingPtyInject: null });
    },
    async attachInteractivePty(cliTool, laneId = 'lane_primary', options) {
      const existing = snapshot.ptyLanes.find((lane) => lane.lane_id === laneId);
      const lane = {
        lane_id: laneId,
        agent_type: cliTool,
        label: existing?.label || cliTool,
        status: 'running' as const,
        focused: true,
        collapsed: false,
        run_id: snapshot.runId,
        ...(options?.configuredAgentId
          ? { configured_agent_id: options.configuredAgentId }
          : {}),
      };
      commit({
        ...snapshot,
        focusedPtyLaneId: laneId,
        ptyLanes: [
          ...snapshot.ptyLanes.filter((candidate) => candidate.lane_id !== laneId),
          lane,
        ],
      });
    },
    async detachInteractiveTerminal(laneId) {
      if (!laneId || snapshot.focusedPtyLaneId === laneId) {
        commit({ ...snapshot, focusedPtyLaneId: null });
      }
    },
    async focusTerminalLane(laneId) {
      commit({
        ...snapshot,
        focusedPtyLaneId: laneId,
        ptyLanes: snapshot.ptyLanes.map((lane) => ({
          ...lane,
          focused: lane.lane_id === laneId,
        })),
      });
    },
    async collapseTerminalLane(laneId, collapsed = true) {
      commit({
        ...snapshot,
        ptyLanes: snapshot.ptyLanes.map((lane) => (
          lane.lane_id === laneId ? { ...lane, collapsed } : lane
        )),
      });
    },
    async fetchPtySessionStats() {
      const sessions = snapshot.ptyLanes
        .filter((lane) => lane.status !== 'completed' && lane.status !== 'queued')
        .map((lane) => ({
          session_key: lane.cli_session_id ?? lane.lane_id,
          lane_id: lane.lane_id,
          cli_tool: lane.agent_type,
        }));
      return { total: sessions.length, sessions };
    },
    getLanePtyStatus(laneId) {
      const lane = snapshot.ptyLanes.find((candidate) => candidate.lane_id === laneId);
      if (!lane) return '';
      if (lane.status === 'completed') return 'exited';
      if (lane.status === 'queued') return 'booting';
      return 'ready';
    },
    getLanePtyDetail() {
      return '';
    },
    getLaneTranscript() {
      return '';
    },
    onPtyOutputForLane() {
      return () => undefined;
    },
    onPtyStatusChange() {
      return () => undefined;
    },
    onPtyStatusChangeForLane() {
      return () => undefined;
    },
    onPtySessionsClosed() {
      return () => undefined;
    },
    onDispatchError() {
      return () => undefined;
    },
    async previewTerminalDispatch() {
      return { ok: false as const, error: 'Dispatch preview unavailable in reference Runtime' };
    },
    async confirmTerminalDispatch() {
      return undefined;
    },
    optimisticDispatchLogAppend(entry) {
      commit({ ...snapshot, dispatchLog: [...snapshot.dispatchLog, entry] });
    },
    async sendPtyInput() {
      return undefined;
    },
    async sendPtyResize() {
      return undefined;
    },
    async submitPtyPrompt(laneId, prompt) {
      return Boolean(prompt.trim() && implementation.getLanePtyStatus(laneId) === 'ready');
    },
    async waitForLanePtyReady(laneId) {
      return implementation.getLanePtyStatus(laneId) === 'ready';
    },
    clearTerminalLogs() {
      commit({ ...snapshot, terminalLogs: [] });
    },
    async stopRun() {
      commit({ ...snapshot, status: 'idle' });
    },
    async continueRun() {
      commit({ ...snapshot, status: 'running', awaitingContinue: false });
    },
    async startWorkflow(request) {
      const messageId = request.clientMessageId ?? nextId('message');
      appendUserMessage(request.instruction.trim(), messageId, request.productContext?.taskNoteMaterials);
      commit({
        ...snapshot,
        status: 'running',
        coordination: {
          ...snapshot.coordination,
          workflowId: request.workflowId,
          currentInstruction: request.instruction,
          activeAgentName: request.activeAgent ?? snapshot.coordination.activeAgentName,
        },
      });
    },
    async clearWorkflow() {
      commit({
        ...snapshot,
        coordination: { ...snapshot.coordination, workflowId: '' },
      });
    },
    async enableWorktree(runId) {
      commit({
        ...snapshot,
        worktreeIsolation: {
          id: `worktree:${runId}`,
          path: `/runtime/${runId}`,
          branch: `runtime/${runId}`,
          enabled: true,
        },
      });
      return { summary: 'Worktree isolation enabled' };
    },
    async mergeWorktree() {
      commit({ ...snapshot, worktreeIsolation: null });
      return { summary: 'Worktree merged' };
    },
    async discardWorktree() {
      commit({ ...snapshot, worktreeIsolation: null });
      return { summary: 'Worktree discarded' };
    },
    async rewindLatestFileWrites() {
      return 'No file writes in reference Runtime';
    },
    dismissShellSessionNotice() {
      commit({ ...snapshot, shellSessionStatus: '' });
    },
    dismissRuntimeNotice(noticeId) {
      commit({
        ...snapshot,
        notices: snapshot.notices.filter((notice) => notice.id !== noticeId),
      });
    },
  };

  return {
    id: 'in-memory-reference',
    capabilities,
    commands: guardYunbaoRuntimeCommands(capabilities, implementation),
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isConnected: () => connected,
  };
}

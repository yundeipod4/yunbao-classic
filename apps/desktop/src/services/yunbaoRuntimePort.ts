import { useSyncExternalStore } from 'react';
import type { YunbaoMemberTarget } from '@yunbao/workstation-shared-types';

import type {
  DispatchLogEntry,
  DispatchPreviewPayload,
  YunbaoRunSnapshot,
  TaskNoteMaterial,
  QuestionResponse,
} from '../types';

/** Exact product interaction; each driver translates it to its own protocol. */
export interface YunbaoHumanInteractionTarget { runId: string; executionId: string; interactionId: string }
export interface YunbaoToolInteractionTarget { runId: string; toolCallId: string; stepId?: string }
export type YunbaoHumanDecision = 'approve' | 'approve_once' | 'approve_session' | 'reject' | 'retry'
  | { target: YunbaoHumanInteractionTarget; response: QuestionResponse };

export const YUNBAO_RUNTIME_CAPABILITY_IDS = [
  'sessionLifecycle',
  'conversation',
  'composerSend',
  'executionStop',
  'memberStop',
  'queue',
  'composerSteer',
  'conversationEdit',
  'humanDecision',
  'backgroundCommands',
  'interactiveTerminal',
  'workflow',
  'worktree',
  'agentManager',
  'fileArtifacts',
  'runtimeNotices',
] as const;

export type YunbaoRuntimeCapabilityId = typeof YUNBAO_RUNTIME_CAPABILITY_IDS[number];
export type YunbaoRuntimeCapabilities = Readonly<Record<YunbaoRuntimeCapabilityId, boolean>>;

export const YUNBAO_RUNTIME_FULL_CAPABILITIES: YunbaoRuntimeCapabilities = Object.freeze({
  sessionLifecycle: true,
  conversation: true,
  composerSend: true,
  executionStop: true,
  memberStop: true,
  queue: true,
  composerSteer: true,
  conversationEdit: true,
  humanDecision: true,
  backgroundCommands: true,
  interactiveTerminal: true,
  workflow: true,
  worktree: true,
  agentManager: true,
  fileArtifacts: true,
  runtimeNotices: true,
});

export interface YunbaoRuntimeHydrationPreview {
  agentId: string | null;
  hasTerminalHistory: boolean;
}

export interface YunbaoRuntimeCompactResult {
  compacted: boolean;
  messageCount: number;
}

export interface YunbaoRuntimeWorktreeResult {
  summary: string;
}

export interface YunbaoRuntimeSendRequest {
  text: string;
  /** Typed native material references; bodies are read through workspace tools. */
  attachments?: import('@yunbao/workstation-shared-types').ExpertTeamTaskRequest['attachments'];
  responseMaxChars?: number;
  agentId?: string | null;
  expertId?: string | null;
  modelId?: string | null;
  clientMessageId?: string | null;
  optimistic?: boolean;
  preserveLifecycle?: boolean;
  /** User commands accepted separately from attached/reference text. */
  skillInvocations?: readonly string[];
  productContext?: YunbaoRuntimeProductContext;
}

/** Yunbao product semantics carried across any concrete Runtime protocol. */
export interface YunbaoRuntimeProductContext {
  scenarioId?: string;
  continuationRunId?: string;
  handoffSummary?: string;
  goalObjective?: string;
  taskNoteMaterials?: readonly TaskNoteMaterial[];
}

export interface YunbaoRuntimeWorkflowRequest {
  skillInvocations?: readonly string[];
  runId: string;
  workflowId: string;
  instruction: string;
  modelId?: string;
  activeAgent?: string;
  clientMessageId?: string;
  productContext?: YunbaoRuntimeProductContext;
}

export type YunbaoRuntimeDispatchPreviewResult =
  | { ok: true; preview: DispatchPreviewPayload }
  | { ok: false; error: string };

export interface YunbaoRuntimePtySessionStats {
  total: number;
  sessions: Array<{ session_key: string; lane_id: string; cli_tool: string }>;
}

export type YunbaoSteerReceipt = {
  runId: string;
  clientMessageId: string;
  target?: { turnId: string; executionId?: string };
} & (
  | { status: 'accepted' | 'queued' | 'already_requested' | 'consumed' }
  | { status: 'not_accepted'; reason: 'no_new_input' | 'not_running' | 'target_changed' | 'unsupported' | 'unclassified' }
);

export interface YunbaoSteerOptions {
  expectedTurnId?: string;
  agentId?: string;
  modelId?: string;
}

export function steerRejectionMessage(receipt: Extract<YunbaoSteerReceipt, { status: 'not_accepted' }>): string {
  const reasons = {
    no_new_input: '没有新的可插队内容；已投递的消息请等待接收。',
    not_running: '当前执行不能接收补充。内容保留；可明确选择排队或发送，不会自动续跑。',
    target_changed: '原补充轮次已变化。内容保留，未发送到其他轮次。',
    unsupported: '当前运行时不支持此补充方式，内容保留。',
    unclassified: '当前运行时未接收补充，未提供具体原因。内容保留。',
  };
  return reasons[receipt.reason];
}

export interface YunbaoRuntimeCommands {
  /** Restore only an explicitly persisted unsent draft; existing sessions use prepareRunSwitch. */
  createRunId(restoredDraftId?: string): string;
  reserveMessageId(text: string): string;
  connect(runId: string): Promise<void>;
  scheduleBackgroundHydrate(runId: string): void;
  prepareRunSwitch(runId: string, signal?: AbortSignal): Promise<YunbaoRuntimeHydrationPreview>;
  readRunSnapshot(runId: string): Promise<YunbaoRunSnapshot>;
  selectExpert(runId: string, expertId: string | null, agentId?: string): Promise<void>;
  sendChatMessage(request: YunbaoRuntimeSendRequest): Promise<string>;
  clearConversation(taskNotesConfirmation?: import('@yunbao/workstation-shared-types').TaskNoteClearConfirmation): Promise<void>;
  compactConversation(runId: string): Promise<YunbaoRuntimeCompactResult>;
  removeQueuedMessage(runId: string, clientMessageId: string): Promise<boolean>;
  reorderQueuedMessages(runId: string, clientMessageIds: string[]): Promise<boolean>;
  steerQueuedMessage(runId: string, clientMessageId: string, expectedTurnId?: string | null): Promise<YunbaoSteerReceipt>;
  steerComposerMessage(runId: string, text: string, clientMessageId: string, taskNoteMaterials?: readonly TaskNoteMaterial[], skillInvocations?: readonly string[], checkOnly?: boolean, options?: YunbaoSteerOptions): Promise<YunbaoSteerReceipt>;
  undoLatestConversationTurn(
    runId: string,
    messageId: string,
  ): Promise<{ undoneTurns: number; removedMessageIds: string[] }>;
  submitHumanDecision(
    decision: YunbaoHumanDecision,
    instructions?: string,
    target?: YunbaoToolInteractionTarget,
  ): Promise<void>;
  moveForegroundCommandToBackground(commandId: string): Promise<void>;
  stopBackgroundJob(jobId: string): Promise<void>;
  stopMemberInvocation(target: YunbaoMemberTarget): Promise<void>;
  closeAllPtySessions(): Promise<void>;
  closeOtherPtySessions(keepLaneIds: string[]): Promise<void>;
  ackPendingPtyInject(): Promise<void>;
  attachInteractivePty(
    cliTool: string,
    laneId?: string,
    options?: { configuredAgentId?: string },
  ): Promise<void>;
  detachInteractiveTerminal(laneId?: string): Promise<void>;
  focusTerminalLane(laneId: string): Promise<void>;
  collapseTerminalLane(laneId: string, collapsed?: boolean): Promise<void>;
  fetchPtySessionStats(): Promise<YunbaoRuntimePtySessionStats>;
  getLanePtyStatus(laneId: string): string;
  getLanePtyDetail(laneId: string): string;
  getLaneTranscript(laneId: string): string;
  onPtyOutputForLane(laneId: string, handler: (chunk: string) => void): () => void;
  onPtyStatusChange(handler: (status: string) => void): () => void;
  onPtyStatusChangeForLane(laneId: string, handler: (status: string) => void): () => void;
  onPtySessionsClosed(handler: () => void): () => void;
  onDispatchError(handler: (error: string) => void): () => void;
  previewTerminalDispatch(text: string): Promise<YunbaoRuntimeDispatchPreviewResult>;
  confirmTerminalDispatch(
    text: string,
    activeChips?: string[],
    targetAgent?: { id?: string; name?: string },
    laneTranscripts?: Array<{ lane_id: string; agent: string; transcript: string }>,
  ): Promise<void>;
  optimisticDispatchLogAppend(entry: DispatchLogEntry): void;
  sendPtyInput(data: string, laneId?: string): Promise<void>;
  sendPtyResize(cols: number, rows: number, laneId?: string): Promise<void>;
  submitPtyPrompt(
    laneId: string,
    prompt: string,
    options?: { warmupMs?: number },
  ): Promise<boolean>;
  waitForLanePtyReady(laneId: string, timeoutMs?: number): Promise<boolean>;
  clearTerminalLogs(): void;
  stopRun(): Promise<void>;
  continueRun(options?: { agentId?: string; modelId?: string; queuedMessageId?: string }): Promise<void>;
  startWorkflow(request: YunbaoRuntimeWorkflowRequest): Promise<void>;
  clearWorkflow(runId: string): Promise<void>;
  enableWorktree(runId: string): Promise<YunbaoRuntimeWorktreeResult>;
  mergeWorktree(runId: string, worktreeId: string): Promise<YunbaoRuntimeWorktreeResult>;
  discardWorktree(runId: string, worktreeId: string): Promise<YunbaoRuntimeWorktreeResult>;
  rewindLatestFileWrites(runId: string): Promise<string>;
  dismissShellSessionNotice(): void;
  dismissRuntimeNotice(noticeId: string): void;
}

/** Disposable view of one invocation, never a task command or another run. */
export interface YunbaoMemberProcessReader {
  loadEarlierMessages(signal?: AbortSignal): Promise<void>;
  /** Reattach the same read view after hiding it, retaining loaded old pages. */
  resume(signal: AbortSignal, onSnapshot: (snapshot: YunbaoRunSnapshot) => void): Promise<YunbaoMemberProcessReader>;
}

export interface YunbaoRuntimePort {
  readonly id: string;
  readonly capabilities: YunbaoRuntimeCapabilities;
  readonly commands: YunbaoRuntimeCommands;
  getSnapshot(): YunbaoRunSnapshot;
  subscribe(listener: () => void): () => void;
  isConnected(): boolean;
  /** Read another original history page through the active driver; no task command. */
  loadEarlierMessages?(runId: string, signal?: AbortSignal): Promise<void>;
  openMemberProcess?(target: YunbaoMemberTarget, signal: AbortSignal,
    onSnapshot: (snapshot: YunbaoRunSnapshot) => void): Promise<YunbaoMemberProcessReader>;
  /** Release this driver's disposable transport, never stop its execution. */
  dispose?(): void;
}

export const YUNBAO_RUNTIME_COMMAND_CAPABILITIES = {
  createRunId: null,
  reserveMessageId: null,
  connect: 'sessionLifecycle',
  scheduleBackgroundHydrate: 'sessionLifecycle',
  prepareRunSwitch: 'sessionLifecycle',
  readRunSnapshot: 'sessionLifecycle',
  selectExpert: 'sessionLifecycle',
  sendChatMessage: 'composerSend',
  clearConversation: 'conversation',
  compactConversation: 'conversation',
  removeQueuedMessage: 'queue',
  reorderQueuedMessages: 'queue',
  steerQueuedMessage: 'queue',
  steerComposerMessage: 'composerSteer',
  undoLatestConversationTurn: 'conversationEdit',
  submitHumanDecision: 'humanDecision',
  moveForegroundCommandToBackground: 'backgroundCommands',
  stopBackgroundJob: 'backgroundCommands',
  stopMemberInvocation: 'memberStop',
  closeAllPtySessions: 'interactiveTerminal',
  closeOtherPtySessions: 'interactiveTerminal',
  ackPendingPtyInject: 'interactiveTerminal',
  attachInteractivePty: 'interactiveTerminal',
  detachInteractiveTerminal: 'interactiveTerminal',
  focusTerminalLane: 'interactiveTerminal',
  collapseTerminalLane: 'interactiveTerminal',
  fetchPtySessionStats: 'interactiveTerminal',
  getLanePtyStatus: 'interactiveTerminal',
  getLanePtyDetail: 'interactiveTerminal',
  getLaneTranscript: 'interactiveTerminal',
  onPtyOutputForLane: 'interactiveTerminal',
  onPtyStatusChange: 'interactiveTerminal',
  onPtyStatusChangeForLane: 'interactiveTerminal',
  onPtySessionsClosed: 'interactiveTerminal',
  onDispatchError: 'interactiveTerminal',
  previewTerminalDispatch: 'interactiveTerminal',
  confirmTerminalDispatch: 'interactiveTerminal',
  optimisticDispatchLogAppend: 'interactiveTerminal',
  sendPtyInput: 'interactiveTerminal',
  sendPtyResize: 'interactiveTerminal',
  submitPtyPrompt: 'interactiveTerminal',
  waitForLanePtyReady: 'interactiveTerminal',
  clearTerminalLogs: 'interactiveTerminal',
  stopRun: 'executionStop',
  continueRun: 'conversation',
  startWorkflow: 'workflow',
  clearWorkflow: 'workflow',
  enableWorktree: 'worktree',
  mergeWorktree: 'worktree',
  discardWorktree: 'worktree',
  rewindLatestFileWrites: 'fileArtifacts',
  dismissShellSessionNotice: 'runtimeNotices',
  dismissRuntimeNotice: 'runtimeNotices',
} as const satisfies Record<
  keyof YunbaoRuntimeCommands,
  YunbaoRuntimeCapabilityId | null
>;

export class YunbaoRuntimeCapabilityError extends Error {
  readonly capability: YunbaoRuntimeCapabilityId;

  constructor(capability: YunbaoRuntimeCapabilityId) {
    super(`Runtime capability unavailable: ${capability}`);
    this.name = 'YunbaoRuntimeCapabilityError';
    this.capability = capability;
  }
}

export function requireYunbaoRuntimeCapability(
  port: Pick<YunbaoRuntimePort, 'capabilities'>,
  capability: YunbaoRuntimeCapabilityId,
): void {
  if (!port.capabilities[capability]) throw new YunbaoRuntimeCapabilityError(capability);
}

/** Wrap once at driver construction so advertised capability gaps cannot mutate state. */
export function guardYunbaoRuntimeCommands(
  capabilities: YunbaoRuntimeCapabilities,
  implementation: YunbaoRuntimeCommands,
): YunbaoRuntimeCommands {
  const guarded: Record<string, (...args: unknown[]) => unknown> = {};
  for (const key of Object.keys(implementation) as Array<keyof YunbaoRuntimeCommands>) {
    const command = implementation[key] as (...args: unknown[]) => unknown;
    const capability = YUNBAO_RUNTIME_COMMAND_CAPABILITIES[key];
    guarded[key] = (...args: unknown[]) => {
      if (capability) requireYunbaoRuntimeCapability({ capabilities }, capability);
      return command(...args);
    };
  }
  return guarded as unknown as YunbaoRuntimeCommands;
}

export function createEmptyYunbaoRunSnapshot(runId: string): YunbaoRunSnapshot {
  return {
    runId,
    status: 'idle',
    coordination: {
      workflowId: '',
      activeNodeId: '',
      activeAgentName: '',
      currentInstruction: '',
      refineAgentId: '',
    },
    turns: [],
    activeTurn: null,
    messageEnvelopes: [],
    activeState: {
      pendingInteraction: { approval: null, question: null, plan: null },
      todos: [],
      goal: null,
      pendingSubtasks: [],
      backgroundJobs: [],
      foregroundShell: null,
      artifacts: [],
    },
    usage: {
      sessionTokens: 0,
      sessionCostUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      contextUsed: 0,
      contextWindow: 0,
      contextEstimated: false,
    },
    terminalLogs: [],
    legacyCommandHistory: [],
    diagnostics: [],
    notices: [],
    awaitingContinue: false,
    pendingChatQueue: [],
    worktreeIsolation: null,
    shellSessionStatus: '',
    shellPoolBlockerRunIds: [],
    shellPoolBlockers: [],
    shellPoolQueuePosition: 0,
    shellPoolQueueDepth: 0,
    focusedPtyLaneId: null,
    ptyLanes: [],
    dispatchEdges: [],
    dispatchLog: [],
    pendingPtyInject: null,
    pendingHandoffDrafts: [],
  };
}

export function useYunbaoRuntime(port: YunbaoRuntimePort): {
  snapshot: YunbaoRunSnapshot;
  connected: boolean;
  capabilities: YunbaoRuntimeCapabilities;
} {
  const snapshot = useSyncExternalStore(port.subscribe, port.getSnapshot, port.getSnapshot);
  const connected = useSyncExternalStore(port.subscribe, port.isConnected, port.isConnected);
  return {
    snapshot,
    connected,
    capabilities: port.capabilities,
  };
}

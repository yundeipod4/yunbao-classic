import type {
  AgentGoal,
  BackgroundJob,
  ChatSourcePrompt,
  DiagnosticIssue,
  DispatchEdge,
  DispatchLogEntry,
  ForegroundShell,
  MessageBlockLifecycle,
  ModelRequestMeasurements,
  DiffSummary,
  NotificationItem,
  PendingHandoffDraft,
  PendingPtyInject,
  PlanCard,
  PtyLane,
  QuestionCard,
  RuntimeNotice,
  SkillActivationFrame,
  SkillReadProvenance,
  SubtaskCard,
  TodoItem,
  ToolStep,
  VerificationReport,
} from '../index';
import type { TaskNoteMaterial } from './taskNotes';
import type { ExpertTeamPermissionMode, ExpertCommandExecution } from './expertTeams';

/** Product-owned lifecycle consumed by Yunbao presentation surfaces. */
export type YunbaoRunStatus =
  | 'failed'
  | 'running'
  | 'passed'
  | 'awaiting_human'
  | 'refining'
  | 'idle';

export interface YunbaoPendingChatMessage {
  text: string;
  sourcePrompts?: readonly ChatSourcePrompt[];
  clientMessageId: string;
  agentId?: string | null;
  modelId?: string | null;
  scenario?: string | null;
  continueFrom?: string | null;
  handoffSummary?: string | null;
  taskNoteMaterials?: readonly TaskNoteMaterial[];
  steerRequested?: boolean;
  submittedAt?: number;
}

export interface YunbaoWorktreeIsolation {
  id: string;
  path: string;
  branch: string;
  enabled: boolean;
  dirty?: boolean;
  workspaceRoot?: string;
}

export type YunbaoRunBlockLifecycle = MessageBlockLifecycle;

/** Stable product task -> original Mission; execution facts remain in Core. */
export interface YunbaoPragmaTaskRef {
  runtime: 'pragma';
  missionId: string;
  workspacePath: string;
}

/** Exact durable source coordinates; names and current settings are not identities. */
export interface YunbaoMessageSourceRef {
  runtime: 'pragma';
  missionId: string;
  executionId: string;
  invocationId: string;
  contextId: string;
  sequence: number;
  sourceRunId?: string;
}

/** A successful original method read; client paths/revisions cannot select bytes. */
export interface YunbaoSkillSourceTarget {
  executionId: string;
  invocationId: string;
  sequence: number;
}

export interface YunbaoSkillReference extends YunbaoSkillSourceTarget {
  contextId: string;
  toolCallId: string;
  skillRead: SkillReadProvenance;
}

/** Read facts only. The original Host must resolve any control action separately. */
export interface YunbaoPragmaRuntimeSource {
  runtime: 'pragma';
  missionId: string;
  /** Original Mission executor, never inferred from current role or model. */
  executorKind?: 'expert' | 'team' | 'flow';
  /** Name in the original accepted binding, not today's directory or draft. */
  coordinatorName?: string;
  workspacePath?: string;
  /** Accepted root connection used for explicit record summaries; not execution usage. */
  recordModelId?: string;
  /** Accepted task binding; missing historical evidence stays unknown. */
  permissionMode?: ExpertTeamPermissionMode;
  commandExecution?: ExpertCommandExecution;
  executionId?: string;
  /** Native task status, distinct from a selected member's product view status. */
  executionStatus?: string;
  /** Only the selected Invocation. It can finish while its Mission is still running. */
  memberStatus?: SubtaskCard['status'];
  rootInvocationId?: string;
  scope: { kind: 'root' } | { kind: 'invocation'; invocationId: string };
  /** Session paging covers root executions, not inherited branches or materials. */
  historyScope: 'current-execution' | 'session-executions' | 'invocation';
  skillReferences?: readonly YunbaoSkillReference[];
  /** Accepted file inputs are not tool reads. Members see only paths in their own input. */
  acceptedDocuments?: readonly { executionId: string; messageId: string; path: string }[];
  /** Member-only provenance from earlier loaded root executions, restricted by
   * the original Port to this member Context. No inherited message bodies. */
  priorMemberSkillReferences?: readonly YunbaoSkillReference[];
  history?: { nextBeforeCursor: string | null; complete: boolean; loadedExecutions: number };
  /** Active Host's original strict target; cold history never invents it. */
  steerTarget?: { executionId: string; turnId: string };
  pendingInteraction: {
    missionId: string;
    executionId: string;
    interactionId: string;
    interaction: Readonly<Record<string, unknown>>;
    /** Joined from the original Core request and accepted role, not UI order. */
    origin?: { invocationId: string; name?: string; task?: string };
    /** Original prepared candidate, not current library state or approval. */
    authoringReview?: { status: 'unavailable'; message: string } | {
      status: 'ready'; changeSetId: string; projectRevision: number;
      changes: { ref: string; action: 'created' | 'updated'; resourceKind: string; name: string; description?: string }[];
      review?: {
        effectivePreviewAvailable: boolean;
        summary: { fieldsAdded: number; fieldsChanged: number; fieldsRemoved: number; errorCount: number; warningCount: number };
        fieldChanges: { ref: string; path: (string | number)[]; change: string;
          before?: { type: string; preview: string; size?: number }; after?: { type: string; preview: string; size?: number } }[];
        omittedFields: { ref: string; path: (string | number)[]; effect: string }[];
        diagnostics: { severity: string; message: string }[];
        truncation: Record<'fieldChanges' | 'omittedFields' | 'diagnostics' | 'hostDependencies',
          { total: number; returned: number; omitted: number }>;
      };
    };
  } | null;
}

export type YunbaoCanonicalRunBlockKind =
  | 'user-text'
  | 'narration'
  | 'thinking'
  | 'answer'
  | 'tool'
  | 'skill-activation'
  | 'notification'
  | 'interaction-receipt'
  | 'todo-receipt'
  | 'verification'
  | 'diff'
  | 'subtask'
  | 'background-job'
  | 'artifact-ref'
  | 'compaction'
  | 'error'
  | 'system';

export interface YunbaoCanonicalRunBlockPayloadMap {
  'user-text': { text: string; sourcePrompts?: readonly ChatSourcePrompt[]; attachments?: readonly {
    id: string; kind: 'file' | 'directory' | 'image'; name: string; path: string;
  }[] };
  narration: { text: string };
  thinking: { text: string };
  answer: { text: string; continues?: boolean };
  tool: ToolStep | { toolStepId: string };
  'skill-activation': SkillActivationFrame;
  notification: readonly NotificationItem[];
  'interaction-receipt': PlanCard | QuestionCard;
  'todo-receipt': readonly TodoItem[];
  verification: VerificationReport;
  diff: DiffSummary;
  subtask: readonly SubtaskCard[];
  'background-job': BackgroundJob;
  'artifact-ref': { paths: readonly string[]; provenance?: 'workspace-observation' };
  compaction: { text: string };
  error: { message: string; code?: string; /** Readable diagnostic; message retains the complete original error. */ summary?: string };
  system: { text: string } | { sourceKind: string; raw: unknown };
}

interface YunbaoOrderedBlockBase {
  runId: string;
  blockId: string;
  messageId: string;
  turnId: string;
  seq: number;
  ordinal: number;
  lifecycle: YunbaoRunBlockLifecycle;
  source: 'canonical' | 'legacy-compat';
}

export type YunbaoCanonicalRunBlock<
  Kind extends YunbaoCanonicalRunBlockKind = YunbaoCanonicalRunBlockKind,
> = Kind extends YunbaoCanonicalRunBlockKind
  ? YunbaoOrderedBlockBase & {
      kind: Kind;
      payload: YunbaoCanonicalRunBlockPayloadMap[Kind];
    }
  : never;

/** Presentation may consume only this typed block union. */
export type YunbaoOrderedBlock = YunbaoCanonicalRunBlock;

export interface YunbaoRunTurn {
  turnId: string;
  /** Original execution identity, absent on compatibility-only message groups. */
  sourceTurnId?: string;
  executionSteps?: number;
  modelRequests?: ModelRequestMeasurements;
  ordinal: number;
  /** Fixed G2 display boundary; compaction is a divider, never an assistant bubble. */
  origin: 'user' | 'assistant' | 'compaction' | 'system';
  messageIds: readonly string[];
  blocks: readonly YunbaoOrderedBlock[];
}

/**
 * Canonical cumulative provider turn. The source cursor is Runtime-neutral and
 * lets the reducer reject stale replays without exposing provider stream state.
 */
export interface YunbaoActiveRunTurn extends YunbaoRunTurn {
  sourceTurnId: string;
  sourceRevision: number;
}

/**
 * Product-owned message/action metadata. Runtime semantic fields are decoded
 * into ordered blocks and never cross this envelope into presentation code.
 */
export interface YunbaoMessageEnvelope {
  messageId: string;
  /** Actual consumed supplement receipt; absent for normal/legacy user inputs. */
  steerTurnId?: string;
  steerExecutionNumber?: number;
  turnId: string;
  origin: YunbaoRunTurn['origin'];
  /** Runtime actor identity for workflow routing/status, never a visual avatar owner. */
  actorName?: string;
  workflow?: { nodeId: string; startMessageId: string; completed: boolean };
  /** Original user transport text retained only for undo/edit restoration. */
  transportText: string;
  sourcePrompts?: readonly ChatSourcePrompt[];
  sourceRef?: YunbaoMessageSourceRef;
  taskNoteMaterials?: readonly TaskNoteMaterial[];
  time?: string;
  badgeLabel?: string;
}

export interface YunbaoPendingApproval {
  toolCallId?: string;
  toolName?: string;
  arguments?: Readonly<Record<string, unknown>>;
  kind?: 'tool' | 'plan' | 'question';
  stepId?: string;
}

export interface YunbaoPendingInteraction {
  approval: YunbaoPendingApproval | null;
  question: QuestionCard | null;
  plan: PlanCard | null;
}

export interface YunbaoArtifact {
  path: string;
  sourceMessageId?: string;
  sealed: boolean;
}

export interface YunbaoRunUsage {
  sessionTokens: number;
  sessionCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  contextUsed: number;
  contextWindow: number;
  contextEstimated: boolean;
}

export interface YunbaoActiveRunState {
  pendingInteraction: YunbaoPendingInteraction;
  todos: readonly TodoItem[];
  todoTurnIds?: Readonly<Record<string, string>>;
  goal: AgentGoal | null;
  pendingSubtasks: readonly SubtaskCard[];
  backgroundJobs: readonly BackgroundJob[];
  foregroundShell: ForegroundShell | null;
  artifacts: readonly YunbaoArtifact[];
}

/**
 * Product-owned workflow identity used by presentation and interaction owners.
 * Clutch wire names are translated once by the runtime adapter.
 */
export interface YunbaoRunCoordination {
  workflowId: string;
  workflowStartMessageId?: string;
  workflowPermissionMode?: 'ask' | 'auto_edit' | 'plan' | 'full';
  activeNodeId: string;
  activeAgentName: string;
  currentInstruction: string;
  refineAgentId: string;
}

/** Decoded product facts; no provider wire state crosses the reducer boundary. */
export type DecodedYunbaoBlockSeed = {
  [Kind in YunbaoCanonicalRunBlockKind]: {
    blockId: string;
    /** Source order; absent only for restored compatibility aliases. */
    seq?: number;
    kind: Kind;
    payload: YunbaoCanonicalRunBlockPayloadMap[Kind];
    source: 'canonical' | 'legacy-compat';
    lifecycle?: YunbaoRunBlockLifecycle;
  };
}[YunbaoCanonicalRunBlockKind];

export interface DecodedYunbaoMessage {
  messageId: string;
  steerTurnId?: string;
  steerExecutionNumber?: number;
  sourceTurnId: string;
  executionSteps?: number;
  executionTurnId?: string;
  modelRequests?: ModelRequestMeasurements;
  origin: YunbaoRunTurn['origin'];
  actorName: string;
  workflow?: YunbaoMessageEnvelope['workflow'];
  transportText: string;
  sourcePrompts?: readonly ChatSourcePrompt[];
  sourceRef?: YunbaoMessageSourceRef;
  taskNoteMaterials?: readonly TaskNoteMaterial[];
  time?: string;
  badgeLabel?: string;
  lifecycle: YunbaoRunBlockLifecycle;
  blocks: readonly DecodedYunbaoBlockSeed[];
}

export interface DecodedYunbaoActiveTurn {
  /** Opaque source identity; the sole reducer owns the final turn id. */
  providerTurnId: string;
  /** Original execution identity when a supplement starts a presentation segment. */
  executionTurnId?: string;
  /** Monotonic source cursor, not a message count or a Runtime wire sequence. */
  sourceRevision: number;
  blocks: readonly DecodedYunbaoBlockSeed[];
}

/**
 * Input to the sole canonical reducer. Each Runtime decodes its own sources
 * into these product facts; adapters do not borrow another Runtime's decoder.
 * Snapshot materialization, entity precedence and replay remain reducer-owned.
 */
export interface YunbaoRunSnapshotInput {
  messagePageStart?: number;
  messagePageExecutions?: { ordinals: Record<string, number>; count: number };
  runId: string;
  runtimeSource?: YunbaoPragmaRuntimeSource;
  selectedExpertId?: string | null;
  status: YunbaoRunSnapshot['status'];
  coordination: YunbaoRunSnapshot['coordination'];
  messages: readonly DecodedYunbaoMessage[];
  activeTurn: DecodedYunbaoActiveTurn | null;
  executionProgress?: YunbaoRunSnapshot['executionProgress'];
  pendingInteractionCandidates: {
    approval: YunbaoRunSnapshot['activeState']['pendingInteraction']['approval'];
    stateQuestion: YunbaoRunSnapshot['activeState']['pendingInteraction']['question'];
    messageQuestion: YunbaoRunSnapshot['activeState']['pendingInteraction']['question'];
    runtimePlan: YunbaoRunSnapshot['activeState']['pendingInteraction']['plan'];
    messagePlan: YunbaoRunSnapshot['activeState']['pendingInteraction']['plan'];
  };
  stateArtifactPaths: readonly string[];
  messageArtifactPaths: readonly string[];
  todos: YunbaoRunSnapshot['activeState']['todos'];
  todoTurnIds?: YunbaoActiveRunState['todoTurnIds'];
  goal: YunbaoRunSnapshot['activeState']['goal'];
  stateSubtasks: YunbaoRunSnapshot['activeState']['pendingSubtasks'];
  messageSubtasks: YunbaoRunSnapshot['activeState']['pendingSubtasks'];
  stateBackgroundJobs: YunbaoRunSnapshot['activeState']['backgroundJobs'];
  messageBackgroundJobs: YunbaoRunSnapshot['activeState']['backgroundJobs'];
  foregroundShell: YunbaoRunSnapshot['activeState']['foregroundShell'];
  usage: Omit<YunbaoRunSnapshot['usage'], 'contextUsed' | 'contextEstimated'> & {
    exactContextUsed: number;
    estimatedContextUsed: number;
  };
  terminalLogs: YunbaoRunSnapshot['terminalLogs'];
  legacyCommandHistory: YunbaoRunSnapshot['legacyCommandHistory'];
  diagnostics: YunbaoRunSnapshot['diagnostics'];
  notices: YunbaoRunSnapshot['notices'];
  awaitingContinue: boolean;
  chatSteerAvailable: boolean;
  chatDeliveryPhase?: 'executing' | 'model' | 'tools' | 'settling';
  chatSteerTargetTurnId?: string;
  pendingChatQueue: YunbaoRunSnapshot['pendingChatQueue'];
  worktreeIsolation: YunbaoRunSnapshot['worktreeIsolation'];
  shellSessionStatus: string;
  shellPoolBlockerRunIds: YunbaoRunSnapshot['shellPoolBlockerRunIds'];
  shellPoolBlockers: YunbaoRunSnapshot['shellPoolBlockers'];
  shellPoolQueuePosition: number;
  shellPoolQueueDepth: number;
  focusedPtyLaneId: string | null;
  ptyLanes: YunbaoRunSnapshot['ptyLanes'];
  dispatchEdges: YunbaoRunSnapshot['dispatchEdges'];
  dispatchLog: YunbaoRunSnapshot['dispatchLog'];
  pendingPtyInject: YunbaoRunSnapshot['pendingPtyInject'];
  pendingHandoffDrafts: YunbaoRunSnapshot['pendingHandoffDrafts'];
}

/**
 * Read-only product contract consumed by Yunbao presentation owners.
 * Runtime-specific field names and mutation APIs stop at the adapter boundary.
 */
export interface YunbaoRunSnapshot {
  /** Transport loss while the last durable execution was active. */
  observationDisconnected?: boolean;
  /** Number of earlier Classic source messages still outside the read window. */
  messagePageStart?: number;
  messagePageExecutions?: { ordinals: Record<string, number>; count: number };
  runId: string;
  runtimeSource?: YunbaoPragmaRuntimeSource;
  selectedExpertId?: string | null;
  status: YunbaoRunStatus;
  coordination: YunbaoRunCoordination;
  turns: readonly YunbaoRunTurn[];
  activeTurn: YunbaoActiveRunTurn | null;
  /** Current execution facts even before text; does not manufacture a chat bubble. */
  executionProgress?: {
    sourceTurnId: string;
    executionSteps?: number;
    modelRequests?: ModelRequestMeasurements;
  } | null;
  messageEnvelopes: readonly YunbaoMessageEnvelope[];
  activeState: YunbaoActiveRunState;
  usage: YunbaoRunUsage;
  terminalLogs: readonly string[];
  /** Opaque restored command records; presentation must not treat these as live work. */
  legacyCommandHistory: ReadonlyArray<Readonly<Record<string, unknown>>>;
  diagnostics: readonly DiagnosticIssue[];
  notices: readonly RuntimeNotice[];
  awaitingContinue: boolean;
  /** Current-turn capability, never inferred from merely running. */
  chatSteerAvailable?: boolean;
  /** Reported by the current runtime; missing is unknown, not executing. */
  chatDeliveryPhase?: 'executing' | 'model' | 'tools' | 'settling';
  /** Provider identity survives empty visible turns; never use the display turn ID for commands. */
  chatSteerTargetTurnId?: string;
  /** Original in-process receipt is still pending; checking does not submit the current draft. */
  chatSteerPending?: boolean;
  /** Exact driver send availability; omitted drivers use their static capability. */
  chatSendAvailable?: boolean;
  /** Reconcile the original send receipt, without submitting the current draft. */
  chatSendPending?: boolean;
  pendingChatQueue: readonly YunbaoPendingChatMessage[];
  worktreeIsolation: YunbaoWorktreeIsolation | null;
  shellSessionStatus: string;
  shellPoolBlockerRunIds: readonly string[];
  shellPoolBlockers: ReadonlyArray<{
    runId: string;
    title?: string;
    agentName?: string;
  }>;
  shellPoolQueuePosition: number;
  shellPoolQueueDepth: number;
  focusedPtyLaneId: string | null;
  ptyLanes: readonly PtyLane[];
  dispatchEdges: readonly DispatchEdge[];
  dispatchLog: readonly DispatchLogEntry[];
  pendingPtyInject: PendingPtyInject | null;
  pendingHandoffDrafts: readonly PendingHandoffDraft[];
}

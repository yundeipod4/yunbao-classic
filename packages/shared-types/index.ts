/** Shared contracts between desktop UI and Python orchestrator sidecar. */

export type * from './src/agents';
export * from './src/expertTeams';
export type * from './src/expertFlowEditor';
export type * from './src/expertBundles';
export * from './src/expertShortcuts';
export { expertMethodIssue, expertTeamIssue, expertTeamModelIssue } from './src/expertCapabilities';
export type * from './src/taskNotes';
import type { TaskNoteAttention, TaskNoteMaterial } from './src/taskNotes';

export type RunStatus = 'failed' | 'running' | 'passed';

/** Sidecar run status including human-gate pause and pre-run idle. */
export type ClutchRunStatus = RunStatus | 'awaiting_human' | 'refining' | 'idle';

export type AgentRole = 'Orchestrator' | 'Builder' | 'Evaluator' | 'Supervisor';

export type OutputEventType =
  | 'assistant'
  | 'tool'
  | 'shell_echo'
  | 'system_prompt'
  | 'boundary_marker'
  | 'ansi'
  | 'debug'
  | 'stderr';

export interface OutputEvent {
  type: OutputEventType;
  visible: boolean;
  content: string;
}

export type ToolStepKind =
  | 'read'
  | 'fetch'
  | 'search'
  | 'list'
  | 'edit'
  | 'execute'
  | 'other';

export type ToolStepStatus = 'running' | 'completed' | 'failed' | 'awaiting' | 'cancelled';

/** Actual provider counts; cache/reasoning subsets must not be added twice. */
export interface ModelRequestUsage {
  format: 'openai' | 'anthropic' | 'ollama' | 'openai_images';
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  inputTextTokens?: number;
  inputImageTokens?: number;
  outputTextTokens?: number;
  outputImageTokens?: number;
}

/** Pre-transport text only; not a provider token allocation. */
export interface ModelInputComposition {
  measurement: 'text_heuristic_v1';
  parts: Array<{
    kind: 'system' | 'user' | 'assistant' | 'tool' | 'tool_calls' | 'tool_definitions' | 'other';
    items: number;
    characters: number;
    estimatedTokens: number;
  }>;
  unmeasuredBlocks: number;
  /** Explicit assembly facts only. Missing on older or untracked requests. */
  sources?: {
    items: Array<{
      kind: 'message' | 'attachment' | 'task_record' | 'tool_result' | 'prompt_layer' | 'compaction';
      id: string;
      characters: number;
      /** Zero-based position in this request, not a persisted message identity. */
      messageIndex: number;
      /** Whole assembled User message, including media allowance; not extra usage. */
      messageEstimatedTokens?: number;
      /** Accepted role provenance, not a mutable library lookup. */
      role?: { executionAgentId: string; expertId: string; definitionUpdatedAt: string };
      /** Members of this layer, already included in its size; not extra input. */
      components?: {
        items: Array<{ kind: 'rule_file' | 'skill_catalog' | 'skill_body'; id: string; characters: number; truncated: boolean }>;
        omitted: number;
      };
    }>;
    omitted: number;
    unattributedMessages: number;
  };
}

export interface ModelRequestMeasurement {
  id: string;
  sequence: number;
  provider: string;
  model: string;
  purpose: string;
  inputComposition?: ModelInputComposition;
  status: 'completed' | 'failed' | 'cancelled';
  attempts: Array<{
    number: number;
    transport: 'stream' | 'json';
    startedAt: string;
    /** Monotonic transport duration, excludes retry backoff. */
    elapsedMs: number;
    status: 'completed' | 'failed' | 'cancelled';
    httpStatus?: number;
    /** Safe exception class only; never an exception message or request body. */
    errorType?: string;
    /** Sanitized identifiers only; arbitrary provider messages are never retained. */
    providerError?: {
      source: 'stream' | 'json' | 'http';
      category: 'unknown' | 'quota' | 'authentication' | 'rate_limit' | 'unavailable' | 'invalid_request';
      code?: string;
      type?: string;
      /** Status reported in the error body, distinct from transport HTTP status. */
      reportedStatus?: number;
    };
    providerResponseIds?: string[];
    providerResponseHeaders?: Record<string, string>;
    failurePhase?: 'connect' | 'response_headers' | 'stream_read' | 'json_read' | 'parse' | 'cancel' | 'unknown';
    /** Decision on this failed attempt, not proof the next attempt was sent. */
    retryReason?: 'stream_http_fallback' | 'stream_transport_fallback' | 'retryable_http_status' | 'pre_response_transport' | 'readonly_stream_interrupted' | 'readonly_empty_response';
    usage: ModelRequestUsage | null;
  }>;
}

/** Turn metadata, not a second transcript. Missing on unmeasured older history. */
export interface ModelRequestMeasurements {
  requests: ModelRequestMeasurement[];
  omitted: number;
  /** Capture closed before the HTTP request returned; outcome/usage remain unknown. */
  incomplete: number;
  /** External CLI invocation totals, not HTTP requests or current context size. */
  cliTurns?: Array<{
    /** Existing local Shell turn identity; not a provider request ID. */
    id: string;
    engine: 'codex' | 'claude';
    scope: 'cli_turn';
    outcome: 'not_reported' | 'reported_completed' | 'reported_failed';
    usage: Omit<ModelRequestUsage, 'format'> | null;
    limitation?: 'crash_usage_unreliable' | 'budget_crossing_response_excluded';
    /** Latest reliable call-wide report including subagents, not additive to usage. */
    modelUsage?: {
      scope: 'cli_call_snapshot';
      items: Array<{
        model: string;
        usage: Pick<ModelRequestUsage, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'> | null;
      }>;
      omittedModels: number;
    };
    /** Main-loop message IDs, not HTTP attempts; output tokens are placeholders. */
    inputMessages?: {
      items: Array<{
        messageId: string;
        model?: string;
        usage: Pick<ModelRequestUsage, 'inputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'> | null;
      }>;
      /** Discarded reports may repeat an unretained ID; not a unique step count. */
      omittedReports: number;
    };
  }>;
  cliOmitted?: number;
}

/** Actual executor call, excluding approval; a background launch is not job duration. */
export interface ToolExecutionTiming {
  startedAt: string;
  finishedAt: string;
  /** Monotonic elapsed time; wall-clock timestamps are for source lookup only. */
  elapsedMs: number;
  measurement: 'executor_wall';
}

/** Captured on actual method read, from the accepted revision when present; never a later registry lookup. */
export interface SkillReadProvenance {
  key: string;
  path: string;
  readAt: string;
  /** Bounded file-declared value; not a fingerprint or a claim that the Skill was followed. */
  declaredVersion: string | null;
  /** Characters returned by the body reader (including frontmatter); not tokens. */
  bodyCharacters: number;
  source: 'registered_skill_file';
  /** Present for an actual reference-file read, relative to the accepted Skill root. */
  relativePath?: string;
  /** Original native capability publication used by this task, not a version inferred from the current file. */
  nativeRevision?: { capabilityId: string; revision: number; contentHash: string };
}

/** Bounded additional MCP material; binary is never carried in the snapshot. */
export interface McpToolResult {
  /** Original text preview, separate from the model's mixed-content description. */
  textPreview?: string;
  content?: Array<{
    type: string;
    index: number;
    path?: string;
    uri?: string;
    name?: string;
    mimeType?: string;
    text?: string;
    notice?: string;
  }>;
  structuredContent?: unknown;
  structuredPreview?: string;
  notices?: string[];
}

export interface ToolStep {
  id: string;
  kind: ToolStepKind;
  tool: string;
  status: ToolStepStatus;
  title: string;
  /** Provider stream block that immediately precedes this tool round. */
  afterBlockId?: string;
  /** Fixed-G2 one-shot disclosure hint; the renderer still owns subsequent user toggles. */
  defaultExpanded?: boolean;
  arguments?: Record<string, unknown>;
  stepIndex?: number;
  detail?: string;
  fileDiff?: DiffFileEntry;
  verificationReport?: VerificationReport;
  diffSummary?: DiffSummary;
  executionTiming?: ToolExecutionTiming;
  skillRead?: SkillReadProvenance;
  mcpResult?: McpToolResult;
  /** Clutch bodies use the scoped source API; native Context evidence is inline. */
  result?: {
    status: 'complete' | 'truncated' | 'withheld';
    characters: number;
    retainedCharacters: number;
    turnId?: string;
    storage?: 'inline';
  };
}

export interface SkillActivationFrame {
  id: string;
  name: string;
  args?: string;
  source: 'user-slash';
}

export type NotificationStatus =
  | 'completed'
  | 'failed'
  | 'timed_out'
  | 'killed'
  | 'lost'
  | 'info';

/** Exact fixed-G2 notification payload rendered by NotificationCard. */
export interface NotificationItem {
  id: string;
  type: string;
  sourceKind: 'subagent' | 'task' | string;
  sourceId: string;
  title: string;
  body?: string;
  severity?: 'info' | 'warning' | 'error' | string;
  createdAt?: string;
  outputFile?: { path: string };
  raw: string;
  status?: NotificationStatus;
}

export type MessageBlockLifecycle =
  | 'started'
  | 'delta'
  | 'awaiting'
  | 'sealed'
  | 'failed'
  | 'cancelled';

type ChatMessageContentBlockBase = {
  id: string;
  /** Turn-local provider order; absent only on restored legacy messages. */
  seq?: number;
  /** Runtime lifecycle; message status remains a legacy fallback. */
  lifecycle?: MessageBlockLifecycle;
};

export type ChatMessageContentBlock = ChatMessageContentBlockBase & (
  | { kind: 'text'; text: string }
  | { kind: 'narration'; text: string }
  | { kind: 'answer'; text: string; continues?: boolean }
  | { kind: 'compaction'; text: string }
  | { kind: 'system'; text: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'tool'; toolStepId: string }
  | { kind: 'skill'; activation: SkillActivationFrame }
  | { kind: 'notification'; items: NotificationItem[] }
  | {
      kind: 'interaction-receipt';
      /** Canonical discriminator; absent only on restored pre-contract blocks. */
      interaction?: 'plan' | 'question';
      payload: PlanCard | QuestionCard;
    }
  | { kind: 'todo-receipt'; payload: TodoItem[] }
  | { kind: 'verification'; payload: VerificationReport }
  | { kind: 'diff'; payload: DiffSummary }
  | { kind: 'subtask'; payload: SubtaskCard[] }
  | { kind: 'background-job'; payload: BackgroundJob }
  | { kind: 'artifact-ref'; payload: { paths: string[] } }
  | { kind: 'error'; payload: { message: string; code?: string } }
  | { kind: 'unknown'; sourceKind: string; payload: unknown }
);

export type TodoItemStatus = 'pending' | 'in_progress' | 'completed';

export interface TodoItem {
  id: string;
  content: string;
  status: TodoItemStatus;
}

export interface AgentGoal {
  title: string;
  progress: number;
  done: boolean;
  /** Explicit user goal boundary; absent in legacy / tool-only goals. */
  startMessageId?: string;
}

export type PlanCardStatus = 'pending' | 'approved' | 'cancelled' | 'revised';
export type PlanCardKind =
  | 'diff'
  | 'shell'
  | 'file'
  | 'fileop'
  | 'url'
  | 'search'
  | 'invocation'
  | 'todo'
  | 'plan_review'
  | 'generic';

export interface ApprovalTodoItem {
  title: string;
  status: string;
}

export interface PlanCard {
  title: string;
  steps: string[];
  summary?: string;
  status: PlanCardStatus;
  kind?: PlanCardKind;
  toolCallId?: string;
  toolName?: string;
  diffFiles?: DiffFileEntry[];
  command?: string;
  cwd?: string;
  danger?: string;
  path?: string;
  content?: string;
  language?: string;
  operation?: string;
  detail?: string;
  url?: string;
  method?: string;
  query?: string;
  scope?: string;
  invocationKind?: string;
  name?: string;
  description?: string;
  items?: ApprovalTodoItem[];
  plan?: string;
  note?: string;
  stepComments?: string[];
}

export type QuestionCardStatus = 'pending' | 'answered' | 'cancelled';

export interface QuestionOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface QuestionItem {
  id: string;
  question: string;
  header?: string;
  body?: string;
  options: QuestionOption[];
  /** Optional read-only evidence; disclosure never answers the question. */
  disclosures?: { title: string; body: string }[];
  /** Read the exact native prepared resource only on user expansion. */
  preparedDefinitions?: { runId: string; executionId: string; interactionId: string;
    resources: { ref: string; name: string }[] };
  multiSelect?: boolean;
  allowOther?: boolean;
  otherLabel?: string;
  /** Optional secondary copy rendered by the fixed G2 Other option row. */
  otherDescription?: string;
}

export type QuestionAnswer =
  | { kind: 'single'; optionId: string }
  | { kind: 'multi'; optionIds: string[] }
  | { kind: 'other'; text: string }
  | { kind: 'multiWithOther'; optionIds: string[]; otherText: string }
  | { kind: 'skipped' };

export interface QuestionResponse {
  answers: Record<string, QuestionAnswer>;
  method?: 'enter' | 'space' | 'number_key' | 'click';
  note?: string;
}

export interface QuestionCard {
  questionId?: string;
  /** Read-only request provenance; never changes question or response values. */
  source?: { id: string; label: string; detail?: string };
  question: string;
  options: QuestionOption[];
  questions?: QuestionItem[];
  status: QuestionCardStatus;
  allowCustom?: boolean;
  /** Native mandatory requests cannot treat dismiss/skip as an answer. */
  allowSkip?: boolean;
  answers?: Record<string, QuestionAnswer>;
  selectedId?: string;
  selectedLabel?: string;
  note?: string;
  /** Action failure returned by the runtime; answers remain the canonical store. */
  error?: string;
}

export type SubtaskCardStatus = 'queued' | 'running' | 'waiting' | 'done' | 'failed' | 'stopped' | 'cancelled';

/** Exact invocation identity; names and later FIFO calls never identify a command target. */
export interface YunbaoMemberTarget { runId: string; executionId: string; invocationId: string }

export interface SubtaskCard {
  id: string;
  /** Fixed-G2 task linkage: the Agent/AgentSwarm tool call that spawned this card. */
  parentToolCallId?: string;
  memberTarget?: YunbaoMemberTarget;
  /** Disposable command availability, not a member lifecycle or persisted receipt. */
  memberStopAvailable?: boolean;
  memberStopPending?: boolean;
  /** Background work and native team members belong in ChatDock; foreground tool agents stay on their tool. */
  runInBackground?: boolean;
  type: 'explore' | 'implement';
  title: string;
  goal?: string;
  currentStep?: string;
  summary?: string;
  status: SubtaskCardStatus;
  /** Recorded execution facts, never filled from the current Composer settings. */
  model?: string;
  thinkingEffort?: string;
  durationMs?: number;
  createdAt?: string;
  completedAt?: string;
  swarmIndex?: number;
  toolSteps?: Array<{ name: string; status: string }>;
  error?: string;
}

export type BackgroundJobStatus = 'running' | 'done' | 'failed' | 'killed' | 'lost';

export interface ShellToolSource {
  runId: string;
  toolStepId: string;
}

export interface BackgroundJob {
  id: string;
  command: string;
  title: string;
  status: BackgroundJobStatus;
  output?: string;
  toolSource?: ShellToolSource;
  /** UTF-8 byte position of the retained tail in the decoded process output. */
  output_offset?: number;
  failure_diagnostic?: string;
  exit_code?: number | null;
  started_at?: number;
  finished_at?: number | null;
}

export interface ForegroundShell {
  /** Absent only in legacy snapshots; never infer a control target from order. */
  id?: string;
  command: string;
  title: string;
  status: 'running' | 'awaiting' | 'completed' | 'failed' | 'killed';
  output?: string;
  toolSource?: ShellToolSource;
}

export interface RunStats {
  tool_steps: number;
  max_steps: number;
  session_tokens?: number;
  fuse_triggered?: boolean;
  consecutive_failures?: number;
}

export interface DiagnosticIssue {
  source?: 'mcp';
  tool: string;
  path: string;
  line: string;
  message: string;
}

export interface RuntimeNoticeDetail {
  label: string;
  value: string;
}

/** App-level fixed-G2 warning/toast state; never materialized as a chat turn. */
export interface RuntimeNotice {
  id: string;
  severity: 'warning' | 'error';
  title: string;
  message?: string;
  details?: RuntimeNoticeDetail[];
}

export interface VerificationStep {
  id: string;
  name: string;
  status: 'passed' | 'failed' | 'skipped';
  detail?: string;
}

export interface VerificationReport {
  title: string;
  /** Submission provenance, not proof that the named commands were executed. */
  source?: 'model_report';
  conclusion: 'passed' | 'failed';
  steps: VerificationStep[];
  summary?: string;
  nextActions?: string[];
  changedFiles?: string[];
}

/** Raw runtime validation notice retained as state, never as a fabricated chat row. */
export interface RuntimeValidationResult {
  node_id?: string;
  passed: boolean;
  message: string;
  timestamp?: string;
}

export interface DiffFileEntry {
  path: string;
  status: 'A' | 'M' | 'D';
  summary?: string;
  patch?: string;
  diffs?: DiffLine[];
}

export interface DiffSummary {
  title: string;
  summary?: string;
  files: DiffFileEntry[];
  inline?: boolean;
}

/** Original FIFO input boundaries; text is a fixed transport snapshot. */
export interface ChatSourcePrompt {
  client_message_id: string;
  text: string;
}

export interface ChatMessage {
  id: string;
  /** Stable Runner turn identity shared by live and sealed assistant projection. */
  turnId?: string;
  modelRequests?: ModelRequestMeasurements;
  /** Actual one-based ReAct loop position; absent for unmeasured history/engines. */
  executionSteps?: number;
  /** Metadata-only execution on an existing User; does not change its chat identity. */
  executionTurnId?: string;
  /** Agent names can be configured by users; the four built-in roles are only a subset. */
  agent: string;
  avatar?: string;
  time?: string;
  /** Legacy message timestamp accepted when restoring older local sessions. */
  timestamp?: string;
  status?: 'COMPLETED' | 'FAILED' | 'RUNNING';
  text: string;
  /** Frozen user-selected product references, not Runtime facts or message prose. */
  task_note_materials?: TaskNoteMaterial[];
  /** Exact methods accepted with this User, not commands inferred from prose. */
  skill_invocations?: string[];
  /** Source IDs consumed into one explicit Steer, for backend retry acknowledgement. */
  source_client_message_ids?: string[];
  source_prompts?: ChatSourcePrompt[];
  executionTime?: string;
  tokens?: string;
  badgeText?: string;
  /** Fixed-G2 message provenance; compaction boundaries are explicit, never text-inferred. */
  metadata?: {
    /** Runner consumed this supplement at a model/tool boundary, not merely queued it. */
    steer?: { turnId: string };
    /** Original User accepted by workflow refinement; not provider read or node completion. */
    workflowRefine?: { startMessageId: string; nodeId: string; agentId: string };
    /** Backend node completion provenance; never inferred from Agent labels. */
    workflow?: {
      startMessageId?: string; nodeId?: string; completed?: boolean;
      /** Facts captured at SOP acceptance on the original User message. */
      executionContext?: { permission_mode?: string; [key: string]: unknown };
    };
    origin?: {
      kind: string;
      trigger?: string;
      tokensBefore?: number;
      tokensAfter?: number;
    };
    [key: string]: unknown;
  };
  /** Actual execution backend for this reply (e.g. Claude CLI, DeepSeek V4 Pro). */
  runtimeEngine?: string;
  /** Full hybrid shell PTY capture for debug/export. */
  rawOutput?: string;
  /** Structured hybrid execution segments (shell echo, system prompt, marker, etc.). */
  outputEvents?: OutputEvent[];
  /** Structured tool trail sealed onto this assistant turn. */
  toolSteps?: ToolStep[];
  /** Source-ordered blocks; absent on legacy aggregated messages. */
  contentBlocks?: ChatMessageContentBlock[];
  /** Safe user-slash projection; raw skill expansion remains hidden. */
  skillActivation?: SkillActivationFrame;
  /** Workspace-relative paths changed during this turn. */
  filesChanged?: string[];
  planCard?: PlanCard;
  todoList?: TodoItem[];
  questionCard?: QuestionCard;
  verificationReport?: VerificationReport;
  diffSummary?: DiffSummary;
  subtaskCards?: SubtaskCard[];
  bgJob?: BackgroundJob;
  codeHighlight?: {
    file: string;
    lineCount: number;
  };
}

/** Supported node types in the visual workflow editor. */
export type WorkflowNodeType = 'agent_task' | 'human_gate' | 'check';

/** Conditional routing value emitted by approval and check nodes. */
export type EdgeWhen = 'approve' | 'reject' | 'retry' | 'passed' | 'failed';

export type WorkflowCheck =
  | { type: 'file_exists'; path: string; produced_by?: string }
  | { type: 'lint' | 'shell'; command: string };

export interface WorkflowStep {
  id: string;
  name: string;
  /** Defaults to agent_task for workflows persisted before v1.3.0. */
  nodeType?: WorkflowNodeType;
  agent: string;
  aiTool?: string;
  avatar?: string;
  description: string;
  nextSteps: string[];
  /** Conditional values keyed by outgoing target step id. */
  edgeWhen?: Record<string, EdgeWhen[]>;
  /** Executable evaluator checks for check nodes. */
  checks?: WorkflowCheck[];
  position?: { x: number; y: number };
}

export interface WorkflowDef {
  id: string;
  name: string;
  lastDeployed: string;
  isActive: boolean;
  icon: string;
  steps: WorkflowStep[];
  description?: string;
}

export type PtyLaneStatus = 'booting' | 'running' | 'completed' | 'queued';

export interface PtyLane {
  lane_id: string;
  agent_type: string;
  label: string;
  status: PtyLaneStatus;
  focused: boolean;
  collapsed: boolean;
  run_id: string;
  /** User-configured agent instance (e.g. Opencode vs Opencode2 sharing opencode-cli). */
  configured_agent_id?: string;
  configured_agent_name?: string;
  /** CLI conversation session id (Clutch-assigned; used for --resume in native terminal). */
  cli_session_id?: string;
}

export interface DispatchLogEntry {
  /** Exact receiving lane; labels are not unique across configured profiles. */
  target_lane_id?: string;
  id: string;
  time: string;
  sources_label: string;
  target: string;
  prompt: string;
  handoff_file: string;
  handoff_path: string;
  input_mode?: 'natural' | 'graph';
  dispatch_mode?: 'switch' | 'handoff';
  step_status?: 'generating_handoff' | 'opening_terminal' | 'injecting_goal' | 'done' | 'cancelled';
  handoff_error?: string;
  file_refs?: string[];
  /** Snapshot of lane CLI session ids involved in this dispatch. */
  lane_sessions?: DispatchLaneSession[];
}

export interface DispatchLaneSession {
  lane_id: string;
  label: string;
  agent_type: string;
  cli_session_id: string;
  /** Workspace directory where the PTY session ran (required for native --resume). */
  workspace_path?: string;
}

export interface DispatchEdge {
  sources: string[];
  target: string;
  handoff_file: string;
  source_lane_ids: string[];
  target_lane_id: string;
}

export interface PendingPtyInject {
  lane_id: string;
  prompt: string;
  handoff_path?: string;
}

export interface PendingHandoffDraft {
  id: string;
  label: string;
  text: string;
  suggested_target?: string;
  handoff_path?: string;
}

export interface DispatchPreviewPayload {
  sources: string[];
  target: string;
  task: string;
  handoff_path: string;
  handoff_file: string;
  file_refs: string[];
  input_mode: 'natural' | 'graph';
  dispatch_mode?: 'switch' | 'handoff';
  chips: Array<{
    id: string;
    label: string;
    on: boolean;
    source_name: string;
  }>;
}

export interface DiffLine {
  lineNum: number;
  type: 'addition' | 'deletion' | 'normal';
  text: string;
}

export interface UncommittedFile {
  name: string;
  status: 'M' | 'A' | 'D';
  diffs: DiffLine[];
  active?: boolean;
}

/** Structured hybrid execution payload keyed by chat message id. */
export interface HybridExecutionPayload {
  rawOutput?: string;
  outputEvents?: OutputEvent[];
}

/** WebSocket `hybrid_execution` payload — attaches debug fields to a chat message. */
export interface HybridExecutionData {
  run_id: string;
  messageId: string;
  rawOutput?: string;
  outputEvents?: OutputEvent[];
}

/** WebSocket envelope: {"event": "...", "data": {...}} */
export interface WebSocketEnvelope<T = unknown> {
  event: string;
  data: T;
}

export type WebSocketEvent =
  | 'task_note_attention'
  | 'state_patch'
  | 'message'
  | 'error'
  | 'hybrid_execution'
  | 'log'
  | 'file_changed'
  | 'validation_result'
  | 'human_required'
  | 'run_completed'
  | 'pty_output'
  | 'pty_session_status'
  | 'pty_session_stats'
  | 'pty_sessions_closed'
  | 'dispatch_preview'
  | 'dispatch_confirmed'
  | 'dispatch_error';

/** WebSocket `pty_output` payload — raw PTY bytes for embedded terminal mode. */
export interface PtyOutputData {
  run_id: string;
  lane_id?: string;
  node_id?: string;
  source?: string;
  level?: string;
  message?: string;
  timestamp?: string;
  chunk: string;
  encoding?: 'utf8';
}

/** WebSocket `pty_session_status` payload. */
export interface PtySessionStatusData {
  run_id: string;
  lane_id?: string;
  node_id?: string;
  source?: string;
  level?: string;
  message?: string;
  timestamp?: string;
  status: 'booting' | 'ready' | 'detached' | 'exited' | 'blocked' | string;
}

export type AssistantStreamBlockKind =
  | 'provisional'
  | 'thinking'
  | 'narration'
  | 'answer'
  | 'summary'
  | 'tool';

export interface AssistantStreamTextBlock {
  block_id: string;
  /** Canonical turn-local order; omitted only by restored legacy snapshots. */
  seq?: number;
  kind: Exclude<AssistantStreamBlockKind, 'tool'>;
  /** Canonical Runtime lifecycle; `sealed` remains a migration alias. */
  lifecycle?: MessageBlockLifecycle;
  text: string;
  sealed: boolean;
  /** Output-limit fragment: the following answer is a verbatim continuation. */
  continues?: boolean;
}

export interface AssistantStreamToolBlock {
  block_id: string;
  /** Canonical turn-local order; omitted only by restored legacy snapshots. */
  seq?: number;
  kind: 'tool';
  /** Canonical Runtime lifecycle; `sealed` remains a migration alias. */
  lifecycle?: MessageBlockLifecycle;
  tool_step_id: string;
  sealed: boolean;
}

export type AssistantStreamBlock = AssistantStreamTextBlock | AssistantStreamToolBlock;

export interface AssistantStreamSnapshot {
  /** Stable provider-turn identity; absent only on restored legacy snapshots. */
  turn_id?: string;
  /** Presentation segment after a consumed supplement; execution stays on turn_id. */
  segment_id?: string;
  /** Number of text blocks already sealed before this segment. */
  block_offset?: number;
  execution_steps?: number;
  last_seq: number;
  blocks: AssistantStreamBlock[];
}

/** LangGraph SSOT projected to the React UI. */
export interface ClutchState {
  run_id: string;
  /** Absent is legacy behavior; null explicitly selects the default role. */
  selected_expert_id?: string | null;
  workflow_id: string;
  /** Original starting User fact; later feedback does not replace its materials. */
  workflow_start_message_id?: string;
  /** LangGraph checkpoint identity for the currently displayed human gate. */
  human_checkpoint_id?: string;
  current_instruction: string;
  active_node_id: string;
  active_agent: string;
  status: ClutchRunStatus;
  messages: ChatMessage[];
  /** Transport-only prefix length when the Classic conversation is paged. */
  message_page?: { start: number; executions?: { ordinals: Record<string, number>; count: number } } | null;
  terminal_logs: string[];
  changed_files: string[];
  pending_tool_steps?: ToolStep[];
  pending_model_requests?: ModelRequestMeasurements | null;
  approval_required?: {
    tool_call_id?: string;
    func_name?: string;
    func_args?: Record<string, unknown>;
    kind?: 'tool' | 'plan' | 'question';
    step_id?: string;
  } | null;
  live_reasoning?: string;
  /** Cumulative provider-authored assistant draft for the active turn. */
  live_response?: string;
  /** Ordered reconnect-safe provider blocks for the active turn. */
  assistant_stream?: AssistantStreamSnapshot;
  agent_todos?: TodoItem[];
  /** Latest successful writer by todo ID. Older states have no provenance. */
  agent_todo_turn_ids?: Record<string, string>;
  agent_goal?: AgentGoal | null;
  question_card?: QuestionCard | null;
  pending_subtasks?: SubtaskCard[];
  bg_jobs?: BackgroundJob[];
  /** Opaque pre-v1.3 shell records retained for restore/export, never a live job projection. */
  legacy_shell_history?: Array<Record<string, unknown>>;
  foreground_shell?: ForegroundShell | null;
  verification_report?: VerificationReport | null;
  validation_result?: RuntimeValidationResult | null;
  diff_summary?: DiffSummary | null;
  chat_diagnostics?: DiagnosticIssue[];
  runtime_notices?: RuntimeNotice[];
  run_stats?: RunStats;
  awaiting_continue?: boolean;
  /** A live HTTP tool loop can consume queued input before its next request. */
  chat_steer_available?: boolean;
  /** Live producer versus ordered delivery drain; never a persisted capability. */
  chat_delivery_phase?: 'executing' | 'model' | 'tools' | 'settling' | null;
  pending_chat_queue?: Array<{
    text: string;
    client_message_id: string;
    agent_id?: string | null;
    model_id?: string | null;
    scenario?: string | null;
    continue_from?: string | null;
    handoff_summary?: string | null;
    task_note_materials?: TaskNoteMaterial[];
    skill_invocations?: string[];
    /** Accepted by the active loop, not yet consumed. */
    steer?: boolean;
    /** Input submitted for delivery; unlike steer this survives a turn ending. */
    submitted_at?: number;
    source_client_message_ids?: string[];
    source_prompts?: ChatSourcePrompt[];
  }>;
  workspace_id?: string;
  workspace_path?: string;
  conversation_scope?: 'task' | 'note_companion';
  worktree_isolation?: {
    id: string;
    path: string;
    branch: string;
    enabled: boolean;
    dirty?: boolean;
    workspace_root?: string;
  } | null;
  session_tokens?: number;
  session_cost_usd?: number;
  token_input?: number;
  token_output?: number;
  /** 当前上下文占用 token（逐轮覆盖，对齐云宝 Context 4K/1.0M 的分子）。 */
  context_used?: number;
  /** 当前模型上下文窗口上限（分母）。 */
  context_window?: number;
  /** CLI provider session id (`claude --resume` / `agy --conversation`). */
  cli_session_id?: string;
  /** Agent id that owns `cli_session_id` (reset when user switches agent). */
  cli_session_agent_id?: string;
  /** Hybrid shell execution details keyed by chat message id. */
  hybrid_executions?: Record<string, HybridExecutionPayload>;
  /** Long-lived bash PTY status for hybrid runtime (ready / recovering). */
  shell_session_status?: string;
  /** run_ids holding busy Hybrid shells while this run waits in the global pool queue. */
  shell_pool_blocker_run_ids?: string[];
  /** Blocker session metadata for pool queue UI. */
  shell_pool_blockers?: Array<{ run_id: string; title?: string; agent_name?: string }>;
  /** 1-based position in the global pool FIFO for this run (0 when not queued). */
  shell_pool_queue_position?: number;
  /** Total turns waiting in the global pool queue. */
  shell_pool_queue_depth?: number;
  /** Workflow node under human refine after pause. */
  refining_node_id?: string;
  /** Latest agent draft while refining (committed before auto-continue). */
  refine_draft_output?: string;
  refine_agent_id?: string;
  /** D34 terminal orchestra — parallel PTY lanes. */
  pty_lanes?: PtyLane[];
  dispatch_log?: DispatchLogEntry[];
  dispatch_edges?: DispatchEdge[];
  pending_handoff_drafts?: PendingHandoffDraft[];
  pending_pty_inject?: PendingPtyInject | null;
  focused_lane_id?: string | null;
  /** @deprecated use cli_session_id — still read from older persisted runs */
  claude_session_id?: string;
  /** @deprecated use cli_session_agent_id */
  claude_session_agent_id?: string;
}

/** WebSocket `state_patch` payload (partial update). */
export interface StatePatchData {
  run_id: string;
  timestamp: string;
  patch: Partial<ClutchState>;
  /** Handshake supplies the complete persisted session, including authoritative removals. */
  snapshot?: true;
  /** Reconnect reading hint, never part of persisted execution state. */
  task_notes?: { attention: TaskNoteAttention | null };

}

export type {
  DecodedYunbaoActiveTurn,
  DecodedYunbaoBlockSeed,
  DecodedYunbaoMessage,
  YunbaoActiveRunState,
  YunbaoArtifact,
  YunbaoCanonicalRunBlock,
  YunbaoCanonicalRunBlockKind,
  YunbaoCanonicalRunBlockPayloadMap,
  YunbaoOrderedBlock,
  YunbaoMessageEnvelope,
  YunbaoPendingChatMessage,
  YunbaoPendingInteraction,
  YunbaoRunCoordination,
  YunbaoRunTurn,
  YunbaoRunSnapshot,
  YunbaoRunSnapshotInput,
  YunbaoRunBlockLifecycle,
  YunbaoRunStatus,
  YunbaoRunUsage,
  YunbaoPragmaTaskRef,
  YunbaoSkillSourceTarget,
  YunbaoSkillReference,
  YunbaoWorktreeIsolation,
} from './src/yunbaoRunSnapshot';

import type {
  AgentGoal,
  BackgroundJob,
  ChatSourcePrompt,
  DiagnosticIssue,
  DiffSummary,
  DispatchEdge,
  DispatchLogEntry,
  ForegroundShell,
  PendingHandoffDraft,
  PendingPtyInject,
  PlanCard,
  PtyLane,
  QuestionCard,
  SubtaskCard,
  TodoItem,
  TaskNoteMaterial,
  ToolStep,
  VerificationReport,
  YunbaoOrderedBlock,
  YunbaoMessageEnvelope,
  YunbaoPendingInteraction,
  YunbaoRunSnapshot,
  YunbaoRunStatus,
} from '../types';
import { resolveLiveActivitySteps } from '../services/agentActivitySteps';
import { taskNoteMaterialAttachment } from '../services/taskNoteMaterial';
import {
  projectCanonicalActivity,
  type MessageActivityUnit,
  type MessageActivityProjection,
} from './chat/activityProjection';
import {
  isSemanticToolStep,
  routeCanonicalBlockToG2,
} from './chat/canonicalBlockRoute';
import {
  projectToolDetails,
  type ToolDiffDetailTarget,
} from './chat/toolDiffDetail';
import { isTodoProgressStep, toolMetadataForStep } from './toolRenderers/toolRegistry';
import { projectWebSourceCalls, type WebSourceCall } from './chat/webSourceProjection';
import { canonicalToolNameForStep, toolArgumentsForStep } from '../services/toolSemantics';
import { questionReceiptForToolStep } from './toolRenderers/toolQuestionProjection';
import {
  parseChatTextForDisplay,
  IMAGE_MARKER_RE,
  VIDEO_MARKER_RE,
  parseChatContent,
  type ParsedChatContent,
} from '../services/chatMediaContent';
import { projectConversationPromptEnvelope } from '../services/conversationPromptEnvelope';
import {
  projectCanonicalConversationMessages,
  projectCanonicalMessageText,
} from '../services/conversationReference';
import {
  FILE_MARKER_RE,
  importedDocumentName,
  type MessagePathEvidence,
} from '../services/workspacePathLinks';
import type { Attachment } from '../services/composerTypes';

function isTerminalBlockLifecycle(
  lifecycle: YunbaoOrderedBlock['lifecycle'],
): boolean {
  return lifecycle === 'sealed' || lifecycle === 'failed' || lifecycle === 'cancelled';
}

export type ChatFeedPendingInteraction =
  | { kind: 'question'; card: QuestionCard }
  | { kind: 'approval'; card: PlanCard }
  | null;

export type ChatFeedContextUsage = {
  used: number;
  window: number;
  percentage: number;
  estimated: boolean;
};

export type ChatFeedCommandActivityProjection = {
  lanes: PtyLane[];
  dispatchEdges: DispatchEdge[];
  dispatchLog: DispatchLogEntry[];
  pendingInject: PendingPtyInject | null;
  pendingHandoffDrafts: PendingHandoffDraft[];
};

export type ChatDockQuestionReceipt = {
  id: string;
  messageId: string;
  turnId?: string;
  card: QuestionCard;
};

/** Complete live-work input for the single ChatDock owner. */
export type ChatDockStateProjection = {
  runId: string;
  /** Show the existing Continue action; does not itself pause the Runtime/FIFO. */
  awaitingContinue: boolean;
  shell: {
    sessionStatus: string;
    poolBlockerRunIds: string[];
    poolBlockers: Array<{ runId: string; title?: string; agentName?: string }>;
    poolQueuePosition: number;
    poolQueueDepth: number;
  };
  worktreeIsolation: YunbaoRunSnapshot['worktreeIsolation'];
  jobs: BackgroundJob[];
  todos: TodoItem[];
  todoActivity: {
    period: 'current' | 'previous' | 'unknown';
    runningIds: ReadonlySet<string>;
    retainedIds: ReadonlySet<string>;
  };
  subtasks: SubtaskCard[];
  outputFiles: string[];
  goal: AgentGoal | null;
  plan: PlanCard | null;
  questionReceipts: ChatDockQuestionReceipt[];
  foregroundShell: ForegroundShell | null;
  pendingInteraction: ChatFeedPendingInteraction;
};

/** Projection gate for the single live Goal surface owned by ChatDock. */
export function shouldShowGoalBar(goal: AgentGoal | null | undefined): boolean {
  return Boolean(goal?.title?.trim()) && !goal?.done;
}

/** Fixed-G2 AgentTool linkage against the canonical live + sealed detail snapshot. */
export function resolveAgentSubtaskId(
  subtasks: readonly SubtaskCard[],
  toolCallId: string,
): string | undefined {
  const direct = subtasks.find((card) => card.id === toolCallId)
    ?? subtasks.find((card) => card.parentToolCallId === toolCallId);
  return direct?.id;
}

export type ChatFeedStructuredMessagePresentation = {
  messageId: string;
  live: boolean;
  leading: MessageActivityProjection | null;
  trailing: {
    filesChanged: string[];
    fileChangeTime?: string;
    workspaceChanges?: string[];
    plan: PlanCard | null;
    todos: TodoItem[];
    verificationReport: VerificationReport | null;
    diffSummary: DiffSummary | null;
  };
};

function projectedToolSteps(activity: MessageActivityProjection): ToolStep[] {
  return activity.orderedUnits.flatMap((unit) => {
    if (unit.type === 'media') return [unit.step];
    if (unit.type === 'tool') return [unit.step];
    if (unit.type !== 'activity') return [];
    return unit.items.flatMap((item) => item.type === 'tool' ? [item.step] : []);
  });
}

function isQuestionReceipt(
  payload: PlanCard | QuestionCard,
): payload is QuestionCard {
  return 'question' in payload;
}

/**
 * Canonical structured route for current Timeline rendering. Compatibility
 * message fields are decoded before this boundary and never decide placement.
 */
export function projectCanonicalStructuredMessagePresentation(
  messageId: string,
  blocks: readonly YunbaoOrderedBlock[],
  options: {
    turnRole?: 'user' | 'assistant';
    activity?: MessageActivityProjection;
    live?: boolean;
    hideTodos?: boolean;
    hideFiles?: boolean;
    hidePlan?: boolean;
    fileChangeTime?: string;
    hiddenToolStepIds?: ReadonlySet<string>;
  } = {},
): ChatFeedStructuredMessagePresentation {
  const activity = options.activity ?? projectCanonicalActivity(blocks, {
    hiddenToolStepIds: options.hiddenToolStepIds,
  });
  const acceptsStructuredActivity = (options.turnRole ?? 'assistant') === 'assistant'
    || blocks.some((block) => block.kind === 'skill-activation');
  const leading = acceptsStructuredActivity && activity.orderedUnits.length
    ? activity
    : null;
  const visibleToolSteps = projectedToolSteps(activity);
  const toolDiffPaths = new Set<string>();
  for (const step of visibleToolSteps) {
    if (step.status !== 'completed') continue;
    if (step.fileDiff) toolDiffPaths.add(step.fileDiff.path.trim());
    for (const file of step.diffSummary?.files ?? []) toolDiffPaths.add(file.path.trim());
  }
  const hasTodoToolStep = visibleToolSteps.some(isTodoProgressStep);
  let plan: PlanCard | null = null;
  let verificationReport: VerificationReport | null = null;
  let diffSummary: DiffSummary | null = null;
  const todos: TodoItem[] = [];
  const filesChanged: string[] = [];
  const workspaceChanges = new Set<string>();
  const seenFiles = new Set<string>();

  for (const block of blocks) {
    const route = routeCanonicalBlockToG2(block, {
      activeWork: Boolean(options.hideTodos),
      activeArtifact: Boolean(options.hideFiles),
      activePlan: Boolean(options.hidePlan),
    });
    if (route.destination !== 'timeline-evidence') continue;
    if (block.kind === 'artifact-ref' && block.payload.provenance === 'workspace-observation') {
      for (const path of block.payload.paths) if (path.trim()) workspaceChanges.add(path.trim());
      continue;
    }
    if (block.kind === 'interaction-receipt') {
      if (!isQuestionReceipt(block.payload) && (block.payload.kind ?? 'plan_review') === 'plan_review') {
        plan = block.payload;
      }
      continue;
    }
    if (block.kind === 'todo-receipt' && !options.hideTodos && !hasTodoToolStep) {
      todos.splice(0, todos.length, ...block.payload);
      continue;
    }
    if (block.kind === 'verification') {
      verificationReport = block.payload;
      continue;
    }
    if (block.kind === 'diff') {
      // A partial overlap still needs the original report: its title, totals
      // and selectable detail describe the complete diff, not a subset.
      if (!block.payload.files.length || block.payload.files.some(file => !toolDiffPaths.has(file.path.trim()))) {
        diffSummary = block.payload;
      }
      continue;
    }
    if (block.kind === 'artifact-ref' && !options.hideFiles) {
      for (const rawPath of block.payload.paths) {
        const path = rawPath.trim();
        if (!path || seenFiles.has(path) || toolDiffPaths.has(path)) continue;
        seenFiles.add(path);
        filesChanged.push(path);
      }
    }
  }

  return {
    messageId,
    live: options.live ?? blocks.some((block) => (
      block.lifecycle === 'started'
      || block.lifecycle === 'delta'
      || block.lifecycle === 'awaiting'
    )),
    leading,
    trailing: {
      filesChanged,
      ...(filesChanged.length && options.fileChangeTime ? { fileChangeTime: options.fileChangeTime } : {}),
      ...(workspaceChanges.size ? { workspaceChanges: [...workspaceChanges] } : {}),
      plan,
      todos,
      verificationReport,
      diffSummary,
    },
  };
}

export type ChatFeedTimelineMessagePresentation = {
  /** Fixed-G2 turn role; backend agent/provider names never select UI chrome. */
  turnRole: 'user' | 'assistant';
  surface: 'default' | 'error' | 'compaction';
  errorMessage: string | null;
  errorDetails: readonly { blockId: string; text: string }[];
  /** False only for a transport envelope whose visible blocks moved to its turn-level G2 owner. */
  renderSurface: boolean;
  suppressBodyText: boolean;
  badge: {
    label: string;
    tone: 'accent' | 'warning' | 'success';
  } | null;
  /** Pure fixed-G2 render description. Timeline mounts it but never reparses the message. */
  content: ChatFeedTimelineMessageContentPresentation;
  structured: ChatFeedStructuredMessagePresentation;
  lifecycle: {
    isLive: boolean;
    markdownStreaming: boolean;
    markdownInteractive: boolean;
  };
  actions: {
    canEdit: boolean;
  };
};

export type ChatFeedPromptContextItem = {
  id: 'annotations' | 'side-chat' | 'message-quotes' | 'notes' | `attachment:${string}`;
  icon: 'rate_review' | 'side_panel' | 'format_quote' | 'edit_note' | 'description' | 'folder' | 'image';
  label: string;
  title?: string;
};

export type ChatFeedTimelineMessageContentPresentation = {
  parsed: ParsedChatContent;
  displayText: string;
  copyText: string;
  promptContexts: ChatFeedPromptContextItem[];
  bodyOwner: 'timeline-markdown' | 'ordered-blocks' | 'structured-only';
};

export type ChatFeedPresentationRow =
  | {
      kind: 'turn';
      rowId: string;
      turn: ChatFeedTimelineTurn;
      turnIndex: number;
      /** One stable G2 owner for both active and sealed assistant ordered blocks. */
      orderedPresentation: ChatFeedStructuredMessagePresentation | null;
    }
  | {
      kind: 'working';
      rowId: string;
    };

/** One fixed-G2 display turn. Consecutive assistant messages share this row. */
export type ChatFeedTimelineTurn = {
  turnId: string;
  sourceTurnId?: string;
  ordinal: number;
  origin: 'user' | 'assistant' | 'compaction' | 'system';
  messages: YunbaoMessageEnvelope[];
  messageIndices: number[];
  blocks: readonly YunbaoOrderedBlock[];
  /** Fixed-G2 assistant-run/user-turn copy payload, projected once for the footer. */
  copyText: string;
  /** Fixed G2 hides the active assistant run footer until that turn seals. */
  footerVisible: boolean;
};

export type ChatFeedQueuedPromptAttachment = {
  id: string;
  kind: 'image' | 'video' | 'file';
  src: string;
  name: string;
};

/** Fixed-G2 queue presentation plus the untouched backend transport payload. */
export type ChatFeedQueuedPrompt = {
  id: string;
  sourceText: string;
  sourcePrompts?: readonly ChatSourcePrompt[];
  text: string;
  attachments: ChatFeedQueuedPromptAttachment[];
  steerRequested?: boolean;
  submittedAt?: number;
  taskNoteMaterials?: readonly TaskNoteMaterial[];
};

export type QueuedPromptComposerEdit = {
  /** Envelope with attachment markers removed; the Composer re-encodes its editable strip once. */
  sourceItem: ChatFeedQueuedPrompt;
  text: string;
  attachments: Attachment[];
};

export type ChatFeedStateProjection = {
  webSourceCallsByTurnId: Readonly<Record<string, WebSourceCall[]>>;
  runId: string;
  messagePageStart?: number;
  messagePageExecutions?: YunbaoRunSnapshot['messagePageExecutions'];
  observationDisconnected?: boolean;
  status: YunbaoRunStatus;
  /** Original read scope, not a new task state or inferred execution capability. */
  runtimeSource?: YunbaoRunSnapshot['runtimeSource'];
  humanDecisionTarget?: { runId: string; toolCallId: string; stepId?: string };
  /** Product-owned action metadata; semantic routing belongs only to blocks. */
  messageEnvelopes: readonly YunbaoMessageEnvelope[];
  /** Durable boundary receipts; later same-execution activity is not completion. */
  steerReceiptsByMessageId: Readonly<Record<string, { turnId: string; responseStarted: boolean; executionNumber?: number }>>;
  /** Canonical event turns shared by Timeline, export, references and Notes. */
  canonicalTurns: YunbaoRunSnapshot['turns'];
  /** Canonical cumulative provider turn; raw assistant_stream stops at the decoder. */
  activeTurn: YunbaoRunSnapshot['activeTurn'];
  executionProgress: YunbaoRunSnapshot['executionProgress'];
  /** Canonical visible text by message id for non-rendering product actions. */
  conversationTextByMessageId: Readonly<Record<string, string>>;
  /** Row actions use the displayed turn; annotations retain source-message IDs. */
  displayActionsByMessageId: Readonly<Record<string, { text: string; forkMessageId: string; ownerMessageId: string }>>;
  queuedPrompts: readonly ChatFeedQueuedPrompt[];
  submittedPrompts: readonly ChatFeedQueuedPrompt[];
  steerablePromptCount: number;
  chatSteerAvailable: boolean;
  chatDeliveryPhase?: YunbaoRunSnapshot['chatDeliveryPhase'];
  chatSteerTargetTurnId?: string;
  chatSteerPending: boolean;
  chatSendAvailable: boolean;
  chatSendPending: boolean;
  /** Canonical fixed-G2 turns; Timeline never rebuilds these from messages. */
  timelineTurns: ChatFeedTimelineTurn[];
  /** Settled + current visible messages after interaction/live-owner de-duplication. */
  timelineMessages: YunbaoMessageEnvelope[];
  /** Event/status interpretation keyed by canonical message id before routing. */
  messagePresentationById: Readonly<Record<string, ChatFeedTimelineMessagePresentation>>;
  /** Latest visible user intent after the hidden Composer envelope is removed. */
  latestUserPromptText: string;
  /** One projection-owned revision for settled and live Timeline content. */
  timelineContentRevision: string;
  /** Output artifacts sealed after the latest visible user prompt. */
  latestTurnOutputFiles: string[];
  /** Complete fixed-G2 turn + trailing Working row list; the view only renders it. */
  presentationRows: ChatFeedPresentationRow[];
  /** Which surface owns the active assistant prose during event hand-off. */
  activeTextOwner: 'stream' | 'timeline' | 'ordered-distinct' | 'none';
  isRunning: boolean;
  awaitingHuman: boolean;
  pendingInteraction: ChatFeedPendingInteraction;
  /** ChatDock consumes this projection as one value; it never re-reads runtime state. */
  dock: ChatDockStateProjection;
  /** G2 command activity consumes the same projection; runtime PTY stays behind the adapter. */
  commandActivity: ChatFeedCommandActivityProjection;
  contextUsage: ChatFeedContextUsage;
  liveTodos: TodoItem[];
  liveGoal: AgentGoal | null;
  livePlan: PlanCard | null;
  backgroundSubtasks: SubtaskCard[];
  /** Running and sealed subagents retained for the shared reactive detail layer. */
  subtaskDetailCards: SubtaskCard[];
  bgJobs: BackgroundJob[];
  foregroundShell: ForegroundShell | null;
  chatDiagnostics: DiagnosticIssue[];
  liveActivitySteps: ToolStep[];
  /** Live + sealed tool index for reactive shared detail panels. */
  toolDetailSteps: ToolStep[];
  /** Fully normalized Diff detail index; click handlers never reparse messages. */
  toolDiffDetailById: Readonly<Record<string, ToolDiffDetailTarget>>;
  /** Output artifacts sealed after the latest visible user prompt only. */
  dockOutputFiles: string[];
  showGoalBar: boolean;
  hasStructuredLiveState: boolean;
  hiddenSealedTodoMessageIds: ReadonlySet<string>;
  hiddenSealedFileMessageIds: ReadonlySet<string>;
  hiddenSealedPlanMessageIds: ReadonlySet<string>;
  foregroundShellPlacement:
    | { kind: 'tool'; stepId: string }
    | { kind: 'dock-fallback' }
    | null;
  bgJobsChromeKey: string;
};

function mergeById<T extends { id: string }>(
  ...groups: ReadonlyArray<readonly T[]>
): T[] {
  const merged = new Map<string, T>();
  groups.forEach((group) => group.forEach((item) => merged.set(item.id, item)));
  return Array.from(merged.values());
}

function canonicalBlocks(turns: YunbaoRunSnapshot['turns']): YunbaoOrderedBlock[] {
  return turns.flatMap((turn) => [...turn.blocks]);
}

function canonicalBackgroundJobs(turns: YunbaoRunSnapshot['turns']): BackgroundJob[] {
  return canonicalBlocks(turns).flatMap((block) => (
    block.kind === 'background-job'
      && routeCanonicalBlockToG2(block).destination === 'work-panel'
      ? [block.payload]
      : []
  ));
}

function canonicalSubtasks(turns: YunbaoRunSnapshot['turns']): SubtaskCard[] {
  return canonicalBlocks(turns).flatMap((block) => (
    block.kind === 'subtask'
      && routeCanonicalBlockToG2(block).destination === 'work-panel'
      ? [...block.payload]
      : []
  ));
}

function latestCanonicalPlan(
  turns: YunbaoRunSnapshot['turns'],
  startMessageId?: string,
): { messageId: string; plan: PlanCard } | null {
  const start = startMessageId
    ? turns.findIndex((turn) => turn.messageIds.includes(startMessageId))
    : 0;
  // Missing retained boundary means unknown scope, not permission to reuse an
  // old plan. Its receipt remains readable in the historical Timeline.
  if (start < 0) return null;
  for (const block of canonicalBlocks(turns.slice(start)).reverse()) {
    if (
      block.kind === 'interaction-receipt'
      && !isQuestionReceipt(block.payload)
      && (block.payload.kind ?? 'plan_review') === 'plan_review'
      && block.payload.status !== 'pending'
    ) {
      return { messageId: block.messageId, plan: block.payload };
    }
  }
  return null;
}

/** Read-only placement of existing receipts, including tool-only history. */
function projectDockQuestionReceipts(
  blocks: readonly YunbaoOrderedBlock[],
): ChatDockQuestionReceipt[] {
  const byId = new Map<string, { block: YunbaoOrderedBlock; card: QuestionCard }>();
  for (const block of blocks) {
    const card = block.kind === 'interaction-receipt' && isQuestionReceipt(block.payload)
      ? block.payload
      : block.kind === 'tool' && isSemanticToolStep(block.payload)
        && canonicalToolNameForStep(block.payload) === 'ask_user'
        ? questionReceiptForToolStep(block.payload)
        : null;
    if (!card || card.status === 'pending') continue;
    const id = card.questionId ? `question:${block.turnId}:${card.questionId}` : `block:${block.blockId}`;
    // The structured runtime receipt retains richer answers / notes. A tool
    // result is a compatibility source, not a second card for the same ID.
    if (block.kind === 'tool' && byId.get(id)?.block.kind === 'interaction-receipt') continue;
    byId.set(id, { block, card });
  }
  const seen = new Set<string>();
  return Array.from(byId, ([key, { block, card }]) => {
    const base = card.questionId ? `question:${card.questionId}` : key;
    const id = seen.has(base) ? key : base;
    seen.add(base);
    return { id, messageId: block.messageId, turnId: block.turnId, card };
  });
}

function latestTurnCanonicalArtifacts(
  turns: YunbaoRunSnapshot['turns'],
): { files: string[]; messageIds: ReadonlySet<string> } {
  let latestUserTurnIndex = -1;
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    if (turns[index]?.origin === 'user') {
      latestUserTurnIndex = index;
      break;
    }
  }
  const files: string[] = [];
  const seen = new Set<string>();
  const messageIds = new Set<string>();
  for (const turn of turns.slice(latestUserTurnIndex + 1)) {
    for (const block of turn.blocks) {
      if (block.kind !== 'artifact-ref' || block.payload.provenance === 'workspace-observation') continue;
      let ownsArtifact = false;
      for (const rawPath of block.payload.paths) {
        const path = rawPath.trim();
        if (!path || seen.has(path)) continue;
        seen.add(path);
        files.push(path);
        ownsArtifact = true;
      }
      if (ownsArtifact) messageIds.add(block.messageId);
    }
  }
  return { files, messageIds };
}

function isActiveLifecycle(status: YunbaoRunStatus): boolean {
  return status === 'running' || status === 'refining' || status === 'awaiting_human';
}

export function projectPendingInteraction(
  interaction: YunbaoPendingInteraction,
  awaitingHuman: boolean,
): ChatFeedPendingInteraction {
  if (!awaitingHuman) return null;
  const question = interaction.question?.status === 'pending'
    ? interaction.question
    : null;
  if (question) return { kind: 'question', card: question };
  const approval = interaction.plan?.status === 'pending'
    ? interaction.plan
    : null;
  return approval ? { kind: 'approval', card: approval } : null;
}

export function projectContextUsage(
  snapshot: Pick<YunbaoRunSnapshot, 'usage'>,
  contextWindowFallback = 0,
): ChatFeedContextUsage {
  const used = Math.max(0, snapshot.usage.contextUsed);
  const window = Math.max(
    0,
    snapshot.usage.contextWindow || contextWindowFallback || (used > 0 ? 128_000 : 0),
  );
  return {
    used,
    window,
    percentage: used > 0 && window > 0
      ? Math.min(100, Math.round((used / window) * 100))
      : 0,
    estimated: snapshot.usage.contextEstimated,
  };
}

function commandFingerprint(value: string): string {
  return value.trim().replace(/\s+/gu, ' ');
}

function toolStepCommand(step: ToolStep): string {
  const metadata = toolMetadataForStep(step);
  return metadata.family === 'bash' ? metadata.summary ?? '' : '';
}

function canonicalBlocksByMessageId(
  turns: YunbaoRunSnapshot['turns'],
): ReadonlyMap<string, readonly YunbaoOrderedBlock[]> {
  const blocksByMessageId = new Map<string, YunbaoOrderedBlock[]>();
  for (const turn of turns) {
    for (const block of turn.blocks) {
      const blocks = blocksByMessageId.get(block.messageId) ?? [];
      blocks.push(block);
      blocksByMessageId.set(block.messageId, blocks);
    }
  }
  return blocksByMessageId;
}

function projectActivityByMessageId(
  turns: YunbaoRunSnapshot['turns'],
  hiddenToolIdsByTurn: ReadonlyMap<string, ReadonlySet<string>>,
): Readonly<Record<string, MessageActivityProjection>> {
  const projections: Record<string, MessageActivityProjection> = {};
  const emptyProjection = (): MessageActivityProjection => ({
    orderedUnits: [],
    foldedUnits: [],
    visibleUnits: [],
  });
  const unitTailBlockId = (unit: MessageActivityUnit): string => {
    if (unit.type === 'activity') return unit.items.at(-1)?.blockId ?? '';
    if (
      unit.type === 'thinking'
      || unit.type === 'tool'
      || unit.type === 'media'
      || unit.type === 'text'
    ) return unit.blockId;
    const prefix = `${unit.type}:`;
    return unit.unitId.startsWith(prefix) ? unit.unitId.slice(prefix.length) : '';
  };
  const unitHeadBlockId = (unit: MessageActivityUnit): string => {
    if (unit.type === 'activity') return unit.items[0]?.blockId ?? '';
    return unitTailBlockId(unit);
  };

  for (const turn of turns) {
    turn.messageIds.forEach((messageId) => {
      projections[messageId] = emptyProjection();
    });
    const turnProjection = projectCanonicalActivity(turn.blocks, { hiddenToolStepIds: hiddenToolIdsByTurn.get(turn.turnId) });
    const messageIdByBlockId = new Map(turn.blocks.map((block) => (
      [block.blockId, block.messageId] as const
    )));
    const fallbackOwner = turn.messageIds.at(-1) ?? '';
    const ownerForUnit = (unit: MessageActivityUnit): string => (
      messageIdByBlockId.get(unitTailBlockId(unit)) ?? fallbackOwner
    );
    // Fixed G2 owns the growing work sequence at the assistant-turn boundary.
    // Keep its first canonical block as the stable React owner so later tool or
    // thinking envelopes extend the mounted card instead of reparenting it.
    const foldedOwner = turnProjection.foldedUnits.length
      ? messageIdByBlockId.get(unitHeadBlockId(turnProjection.foldedUnits[0]!))
        ?? turn.messageIds[0]
        ?? fallbackOwner
      : '';
    const ownerByUnitId = new Map<string, string>();
    turnProjection.foldedUnits.forEach((unit) => ownerByUnitId.set(unit.unitId, foldedOwner));
    turnProjection.visibleUnits.forEach((unit) => ownerByUnitId.set(unit.unitId, ownerForUnit(unit)));

    for (const unit of turnProjection.orderedUnits) {
      const owner = ownerByUnitId.get(unit.unitId) ?? ownerForUnit(unit);
      if (!owner) continue;
      (projections[owner] ??= emptyProjection()).orderedUnits.push(unit);
    }
    for (const unit of turnProjection.foldedUnits) {
      if (!foldedOwner) continue;
      (projections[foldedOwner] ??= emptyProjection()).foldedUnits.push(unit);
    }
    for (const unit of turnProjection.visibleUnits) {
      const owner = ownerForUnit(unit);
      if (!owner) continue;
      (projections[owner] ??= emptyProjection()).visibleUnits.push(unit);
    }
  }
  return projections;
}

function projectUserPromptContent(sourceText: string, sourcePrompts?: readonly ChatSourcePrompt[], parseContent = parseChatContent): {
  parsed: ParsedChatContent;
  promptContexts: ChatFeedPromptContextItem[];
} {
  const envelope = projectConversationPromptEnvelope(sourceText, sourcePrompts);
  const promptContexts: ChatFeedPromptContextItem[] = [];
  if (envelope.annotationCount > 0) {
    promptContexts.push({
      id: 'annotations',
      icon: 'rate_review',
      label: `${envelope.annotationCount} 条注释`,
    });
  }
  if (envelope.scratchCount > 0) {
    promptContexts.push({
      id: 'side-chat',
      icon: 'side_panel',
      label: `${envelope.scratchCount} 条侧聊结论`,
    });
  }
  if (envelope.messageQuoteCount > 0) {
    promptContexts.push({
      id: 'message-quotes',
      icon: 'format_quote',
      label: envelope.messageQuoteCount === 1
        ? (envelope.messageQuoteSourceTitles[0] || '1 条关联对话')
        : `${envelope.messageQuoteCount} 条关联对话`,
    });
  }
  if (envelope.noteCount > 0) {
    promptContexts.push({
      id: 'notes',
      icon: 'edit_note',
      label: envelope.noteCount === 1
        ? (envelope.noteNames[0] || '笔记材料')
        : `${envelope.noteCount} 份笔记材料`,
    });
  }
  return {
    parsed: parseContent(envelope.visibleText),
    promptContexts,
  };
}

function projectQueuedPrompt(
  id: string,
  sourceText: string,
  sourcePrompts?: readonly ChatSourcePrompt[],
): ChatFeedQueuedPrompt {
  if (sourcePrompts?.length) {
    const parts = sourcePrompts.map(part => projectQueuedPrompt(part.client_message_id, part.text));
    return {
      id, sourceText, sourcePrompts,
      text: parts.map(part => part.text).filter(Boolean).join('\n\n'),
      attachments: parts.flatMap((part, index) =>
        part.attachments.map(attachment => ({ ...attachment, id: `${index}-${attachment.id}` }))),
    };
  }
  const { visibleText } = projectConversationPromptEnvelope(sourceText, sourcePrompts);
  const parsed = parseChatTextForDisplay(visibleText);
  const attachments: ChatFeedQueuedPromptAttachment[] = [];
  const counters = { image: 0, video: 0, file: 0 };
  const marker = new RegExp([IMAGE_MARKER_RE.source, VIDEO_MARKER_RE.source, FILE_MARKER_RE.source].join('|'), 'gi');
  const text = parsed.hasBinaryPayload ? parsed.text : visibleText.replace(marker, (_match, image?: string, video?: string, file?: string) => {
    const kind = image ? 'image' : video ? 'video' : 'file';
    const src = (image ?? video ?? file ?? '').trim();
    if (!src) return '';
    const index = counters[kind]++;
    const name = kind === 'image' ? 'Attached screenshot' : kind === 'video' ? 'Generated video'
      : importedDocumentName(src) ?? src.replaceAll('\\', '/').split('/').at(-1) ?? `附件 ${index + 1}`;
    attachments.push({ id: `${kind}-${index}`, kind, src, name });
    return '';
  }).trim();
  return { id, sourceText, text, attachments, ...(sourcePrompts ? { sourcePrompts } : {}) };
}

/**
 * Replace only the visible tail of the supplied queued transport envelope.
 * Hidden note, quote, annotation and side-chat bytes are retained from the
 * source item. The fixed-G2 edit path first removes media/file markers in
 * prepareQueuedPromptComposerEdit because the Composer attachment strip then
 * owns and reserializes those attachments exactly once.
 */
export function restoreQueuedPromptSourceText<T extends Pick<ChatFeedQueuedPrompt, 'text' | 'sourceText'>>(
  item: T,
  nextVisibleText: string,
): string {
  const next = nextVisibleText.trim();
  if (!item.text) {
    return [item.sourceText.trimEnd(), next].filter(Boolean).join('\n');
  }
  const visibleIndex = item.sourceText.lastIndexOf(item.text);
  if (visibleIndex < 0) {
    return [item.sourceText.trimEnd(), next].filter(Boolean).join('\n');
  }
  const trailing = item.sourceText.slice(visibleIndex + item.text.length);
  if (trailing.trim()) {
    return [item.sourceText.trimEnd(), next].filter(Boolean).join('\n');
  }
  return `${item.sourceText.slice(0, visibleIndex)}${next}${trailing}`;
}

/**
 * Fixed-G2 queued-edit translation. The backend still persists Yunbao's hidden
 * text envelope, but the presentation boundary refills structured attachments
 * into the one Composer owner. Their old markers are removed from the retained
 * envelope so a later submit serializes the edited strip exactly once.
 */
export function prepareQueuedPromptComposerEdit(
  item: ChatFeedQueuedPrompt,
): QueuedPromptComposerEdit {
  const parts = (item.sourcePrompts ?? [{ text: item.sourceText }]).map(part => {
    const visible = projectConversationPromptEnvelope(part.text).visibleText;
    return part.text.slice(0, part.text.length - visible.length).trimEnd();
  });
  // Keep fixed contexts ahead of one editable tail; never remove attachment
  // marker examples from the bytes of a fixed note or quote.
  const attachmentFreeSource = [
    ...parts.filter(Boolean),
    item.text,
  ].filter(Boolean).join('\n\n');
  const attachments: Attachment[] = item.attachments.map((attachment) => {
    const id = `queued-${item.id}-${attachment.id}`;
    if (attachment.kind === 'image' || attachment.kind === 'video') {
      return {
        id,
        kind: attachment.kind,
        name: attachment.name,
        dataUrl: attachment.src,
      };
    }
    return {
      id,
      kind: 'file',
      name: attachment.name,
      path: attachment.src,
    };
  });
  attachments.push(...(item.taskNoteMaterials ?? []).map(taskNoteMaterialAttachment));
  return {
    sourceItem: {
      ...item,
      sourceText: attachmentFreeSource,
      sourcePrompts: undefined,
      attachments: [],
    },
    text: item.text,
    attachments,
  };
}

/**
 * Fixed-G2 Timeline edit translation. A persisted user turn uses the same
 * hidden-envelope and structured-attachment refill path as an inline queued
 * turn; Timeline never drops back to copying only its visible Markdown tail.
 */
export function prepareTimelineMessageComposerEdit(
  message: Pick<YunbaoMessageEnvelope, 'messageId' | 'transportText' | 'taskNoteMaterials' | 'sourcePrompts'>,
): QueuedPromptComposerEdit {
  return prepareQueuedPromptComposerEdit({ ...projectQueuedPrompt(
    message.messageId,
    message.transportText,
    message.sourcePrompts,
  ), taskNoteMaterials: message.taskNoteMaterials });
}

function projectTimelineMessageContent(
  blocks: readonly YunbaoOrderedBlock[],
  turnRole: ChatFeedTimelineMessagePresentation['turnRole'],
  suppressBodyText: boolean,
  parseContent: typeof parseChatContent,
): ChatFeedTimelineMessageContentPresentation {
  const sourceText = projectCanonicalMessageText(blocks, turnRole, {
    structuredFallback: false,
    unwrapUserEnvelope: false,
  });
  const sourcePrompts = blocks.flatMap(block => block.kind === 'user-text'
    ? block.payload.sourcePrompts ?? [{ client_message_id: block.blockId, text: block.payload.text }] : []);
  const userContent = turnRole === 'user' ? projectUserPromptContent(sourceText, sourcePrompts, parseContent) : null;
  if (userContent) {
    for (const block of blocks) {
      if (block.kind !== 'user-text') continue;
      for (const attachment of block.payload.attachments ?? []) {
        userContent.promptContexts.push({
          id: `attachment:${attachment.id}`,
          icon: attachment.kind === 'directory' ? 'folder' : attachment.kind === 'image' ? 'image' : 'description',
          label: attachment.name,
          title: attachment.path,
        });
      }
    }
  }
  const parsed = userContent?.parsed ?? parseContent(sourceText);
  const displayText = suppressBodyText ? '' : parsed.text;
  const ownsOrderedAssistantBlocks = turnRole === 'assistant'
    && blocks.some((block) => (
      block.kind === 'narration'
      || block.kind === 'answer'
      || block.kind === 'thinking'
      || block.kind === 'tool'
      || block.kind === 'skill-activation'
      || block.kind === 'notification'
    ));
  return {
    parsed,
    displayText,
    copyText: parsed.text,
    promptContexts: userContent?.promptContexts ?? [],
    bodyOwner: suppressBodyText || Boolean(parsed.hasBinaryPayload)
      ? 'structured-only'
      : ownsOrderedAssistantBlocks
        ? 'ordered-blocks'
        : 'timeline-markdown',
  };
}

export function projectTimelineMessagePresentation(
  message: YunbaoMessageEnvelope,
  options: {
    activeLifecycle?: boolean;
    activityLive?: boolean;
    editableMessageId?: string | null;
    activity?: MessageActivityProjection;
    blocks: readonly YunbaoOrderedBlock[];
    turnOrigin?: YunbaoRunSnapshot['turns'][number]['origin'];
    hideTodos?: boolean;
    hideFiles?: boolean;
    hidePlan?: boolean;
  },
  parseContent = parseChatContent,
): ChatFeedTimelineMessagePresentation {
  const turnRole = message.origin === 'user' ? 'user' : 'assistant';
  const activeLifecycle = Boolean(options.activeLifecycle);
  const canonicalBlocks = options.blocks;
  const errors = canonicalBlocks.filter((block) => block.kind === 'error');
  const errorMessage = errors.map((block) => block.payload.summary ?? block.payload.message).join('\n\n') || null;
  const errorDetails = errors.filter(block => block.payload.summary)
    .map(block => ({ blockId: block.blockId, text: block.payload.message }));
  const isError = errors.length > 0;
  const isCompaction = options.turnOrigin === 'compaction'
    || message.origin === 'compaction';
  const suppressBodyText = canonicalBlocks.length === 0;
  const surface: ChatFeedTimelineMessagePresentation['surface'] = isError
    ? 'error'
    : isCompaction
      ? 'compaction'
      : 'default';
  const badge = !isError && isCompaction && message.badgeLabel
    ? {
        label: message.badgeLabel,
        tone: 'warning' as const,
      }
    : null;
  const content = projectTimelineMessageContent(
    canonicalBlocks,
    turnRole,
    suppressBodyText,
    parseContent,
  );
  const structured = projectCanonicalStructuredMessagePresentation(message.messageId, canonicalBlocks, {
    turnRole,
    fileChangeTime: message.sourceRef?.runtime === 'pragma' ? message.time : undefined,
    activity: options.activity,
    live: options.activityLive,
    hideTodos: options.hideTodos,
    hideFiles: options.hideFiles,
    hidePlan: options.hidePlan,
  });
  const hasTrailingSurface = Boolean(
    structured.trailing.filesChanged.length
      || structured.trailing.workspaceChanges?.length
      || structured.trailing.plan
      || structured.trailing.todos.length
      || structured.trailing.verificationReport
      || structured.trailing.diffSummary,
  );
  const hasBodySurface = Boolean(
    content.parsed.hasBinaryPayload
      || content.parsed.images.length
      || content.parsed.videos.length
      || content.promptContexts.length
      || (content.bodyOwner === 'timeline-markdown' && content.displayText.trim()),
  );
  return {
    turnRole,
    surface,
    errorMessage,
    errorDetails,
    renderSurface: Boolean(
      isError
        || badge
        || structured.leading?.orderedUnits.length
        || hasTrailingSurface
        || hasBodySurface,
    ),
    suppressBodyText,
    badge,
    content,
    structured,
    lifecycle: {
      isLive: canonicalBlocks.some((block) => !isTerminalBlockLifecycle(block.lifecycle)),
      markdownStreaming: activeLifecycle
        && canonicalBlocks.some((block) => !isTerminalBlockLifecycle(block.lifecycle)),
      markdownInteractive: !activeLifecycle
        || canonicalBlocks.every((block) => isTerminalBlockLifecycle(block.lifecycle)),
    },
    actions: {
      canEdit: turnRole === 'user'
        && options.editableMessageId === message.messageId
        && !activeLifecycle
        && !canonicalBlocks.some((block) => block.kind === 'skill-activation'),
    },
  };
}

function projectTimelineMessagePresentationById(
  messages: readonly YunbaoMessageEnvelope[],
  turns: YunbaoRunSnapshot['turns'],
  activeLifecycle: boolean,
  activityByMessageId: Readonly<Record<string, MessageActivityProjection>>,
  hiddenSealedTodoMessageIds: ReadonlySet<string>,
  hiddenSealedFileMessageIds: ReadonlySet<string>,
  hiddenSealedPlanMessageIds: ReadonlySet<string>,
  parseContent: typeof parseChatContent,
): Readonly<Record<string, ChatFeedTimelineMessagePresentation>> {
  const blocksByMessageId = canonicalBlocksByMessageId(turns);
  const originByMessageId = new Map(turns.flatMap((turn) => (
    turn.messageIds.map((messageId) => [messageId, turn.origin] as const)
  )));
  const turnIdByMessageId = new Map(turns.flatMap((turn) => (
    turn.messageIds.map((messageId) => [messageId, turn.turnId] as const)
  )));
  const activeActivityTurnId = activeLifecycle && turns.at(-1)?.origin === 'assistant'
    ? turns.at(-1)?.turnId
    : undefined;
  const editableMessageId = [...messages].reverse().find((message) => (
    message.origin === 'user'
  ))?.messageId ?? null;
  return Object.fromEntries(messages.map((message) => [
    message.messageId,
    projectTimelineMessagePresentation(message, {
      activeLifecycle,
      activityLive: turnIdByMessageId.get(message.messageId) === activeActivityTurnId,
      editableMessageId,
      activity: activityByMessageId[message.messageId],
      blocks: blocksByMessageId.get(message.messageId) ?? [],
      turnOrigin: originByMessageId.get(message.messageId),
      hideTodos: hiddenSealedTodoMessageIds.has(message.messageId),
      hideFiles: hiddenSealedFileMessageIds.has(message.messageId),
      hidePlan: hiddenSealedPlanMessageIds.has(message.messageId),
    }, parseContent),
  ]));
}

function normalizedVisibleText(value: string): string {
  return value.trim().replace(/\s+/gu, ' ');
}

function canonicalBlockVisibleText(block: YunbaoOrderedBlock): string {
  if (
    block.kind === 'user-text'
    || block.kind === 'narration'
    || block.kind === 'answer'
    || block.kind === 'thinking'
    || block.kind === 'compaction'
  ) return block.payload.text;
  if (block.kind === 'system' && 'text' in block.payload) return block.payload.text;
  if (block.kind === 'error') return block.payload.message;
  return '';
}

function canonicalMessageHasTimelinePresentation(
  blocks: readonly YunbaoOrderedBlock[],
): boolean {
  if (projectCanonicalActivity(blocks).orderedUnits.length > 0) return true;
  return blocks.some((block) => (
    routeCanonicalBlockToG2(block).destination === 'timeline-evidence'
  ));
}

function projectTimelinePresentation(
  sourceTurns: YunbaoRunSnapshot['turns'],
  sourceMessages: readonly YunbaoMessageEnvelope[],
  activeLifecycle: boolean,
  activeTurnId: string | undefined,
  activeBlocks: readonly YunbaoOrderedBlock[],
  parseContent: typeof parseChatContent,
): Pick<
  ChatFeedStateProjection,
  | 'timelineTurns'
  | 'timelineMessages'
  | 'activeTextOwner'
> & {
  sealedLiveBlockIds: ReadonlySet<string>;
} {
  const messagesById = new Map(sourceMessages.map((message) => [
    message.messageId,
    message,
  ]));
  const flattened = sourceTurns.flatMap((turn) => turn.messageIds.flatMap((messageId) => {
    const message = messagesById.get(messageId);
    if (!message) return [];
    return [message];
  }));
  const lastTurn = sourceTurns.at(-1);
  const activeTurn = activeLifecycle && lastTurn?.origin === 'assistant'
    && (!activeTurnId || lastTurn.turnId === activeTurnId) ? lastTurn : undefined;
  const sealedTextBlockIds = new Set((activeTurn?.blocks ?? []).flatMap((block) => (
    normalizedVisibleText(canonicalBlockVisibleText(block)).length > 0
      ? [block.blockId]
      : []
  )));
  // A provider block id is the only legal hand-off key between the reconnect-
  // safe draft and the sealed Timeline. Text equality/containment is content,
  // not provenance, and must never decide which UI surface owns a block.
  const sealedLiveBlockIds = new Set(activeBlocks.flatMap((block) => (
    block.kind !== 'tool' && sealedTextBlockIds.has(block.blockId)
      ? [block.blockId]
      : []
  )));
  const timelineHasText = (activeTurn?.blocks ?? []).some((block) => (
    normalizedVisibleText(canonicalBlockVisibleText(block)).length > 0
  ));
  const liveHasText = activeBlocks.some((block) => (
    block.kind !== 'tool'
      && block.kind !== 'thinking'
      && !sealedLiveBlockIds.has(block.blockId)
      && normalizedVisibleText(canonicalBlockVisibleText(block)).length > 0
  ));
  const activeTextOwner: ChatFeedStateProjection['activeTextOwner'] = (
    timelineHasText && liveHasText
      ? 'ordered-distinct'
      : timelineHasText
        ? 'timeline'
        : liveHasText
          ? 'stream'
          : 'none'
  );
  const blocksByMessageId = canonicalBlocksByMessageId(sourceTurns);
  const timelineMessages = flattened.filter((message) => (
    canonicalMessageHasTimelinePresentation(blocksByMessageId.get(message.messageId) ?? [])
  ));
  const timelineMessageIndexById = new Map(
    timelineMessages.map((message, index) => [message.messageId, index]),
  );
  const visibleMessageIds = new Set(timelineMessages.map((message) => message.messageId));
  const timelineTurns = sourceTurns.flatMap((turn): ChatFeedTimelineTurn[] => {
    const messages = turn.messageIds.flatMap((messageId) => {
      if (!visibleMessageIds.has(messageId)) return [];
      const message = messagesById.get(messageId);
      return message ? [message] : [];
    });
    if (!messages.length) return [];
    return [{
      turnId: turn.turnId,
      sourceTurnId: turn.sourceTurnId,
      ordinal: turn.ordinal,
      origin: turn.origin,
      messages,
      messageIndices: messages.map((message) => (
        timelineMessageIndexById.get(message.messageId) ?? 0
      )),
      blocks: turn.blocks.filter((block) => visibleMessageIds.has(block.messageId)),
      copyText: messages
        .map((message) => projectTimelineMessagePresentation(message, {
          blocks: blocksByMessageId.get(message.messageId) ?? [],
          turnOrigin: turn.origin,
        }, parseContent).content.copyText.trim())
        .filter(Boolean)
        .join('\n\n'),
      footerVisible: turn.origin !== 'assistant'
        || !activeLifecycle
        || turn.turnId !== activeTurn?.turnId,
    }];
  });
  return {
    timelineTurns,
    timelineMessages,
    activeTextOwner,
    sealedLiveBlockIds,
  };
}

/** One current projection, not a persistent file index. Native Skill references
 * may precede the answer, but never come from a future execution or sibling view. */
export function messagePathEvidenceByTurn(projection: Pick<ChatFeedStateProjection, 'runId' | 'canonicalTurns' | 'activeTurn'> & Partial<Pick<ChatFeedStateProjection, 'runtimeSource' | 'messageEnvelopes'>>): Map<string, MessagePathEvidence[]> {
  const turns = [...projection.canonicalTurns, ...(projection.activeTurn ? [projection.activeTurn] : [])];
  const envelopes = projection.messageEnvelopes ?? [];
  const executionOrder = new Map<string, number>();
  const sourceIndex = new Map<string, { index: number; ref: NonNullable<YunbaoMessageEnvelope['sourceRef']> }>();
  if (projection.runtimeSource) for (const [index, message] of envelopes.entries()) {
    const ref = message.sourceRef;
    if (!ref || ref.missionId !== projection.runtimeSource.missionId) continue;
    sourceIndex.set(message.messageId, { index, ref });
    if (!executionOrder.has(ref.executionId)) executionOrder.set(ref.executionId, executionOrder.size);
  }
  const groups = new Map<string, Map<string, ToolStep>>();
  const keyFor = (turn: typeof turns[number]) => turn.sourceTurnId ? `execution:${turn.sourceTurnId}` : `display:${turn.turnId}`;
  for (const turn of turns) {
    const key = keyFor(turn);
    const tools = groups.get(key) ?? new Map<string, ToolStep>();
    groups.set(key, tools);
    for (const block of turn.blocks) {
      if (block.runId === projection.runId && block.kind === 'tool' && isSemanticToolStep(block.payload)) tools.set(block.payload.id, block.payload);
    }
  }
  const evidence = new Map<string, MessagePathEvidence[]>();
  for (const [key, tools] of groups) evidence.set(key, [...tools.values()].flatMap(step => {
    if (step.status === 'failed' || step.status === 'cancelled' || step.status === 'awaiting') return [];
    // Method receipts use their saved source, not the current workspace file.
    if (step.skillRead) return [];
    const args = toolArgumentsForStep(step);
    const path = [args.path, args.file_path, args.filePath, args.filename].find(value => typeof value === 'string' && value.trim());
    if (projection.runtimeSource?.workspacePath && step.tool === 'read_file' && typeof path === 'string'
      && path && !/^(?:\/|[a-z]:[\\/]|~)/i.test(path) && !path.split(/[\\/]/).includes('..')) {
      return [{ toolId: step.id, path: `${projection.runtimeSource.workspacePath.replace(/\/$/, '')}/${path.replace(/^\.\//, '')}` }];
    }
    return typeof path === 'string' && /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(path)
      ? [{toolId:step.id, path}] : [];
  }));
  // The process blocks already own result identity. Expose only reads from the
  // same research execution; the answer need not reproduce a generated link.
  const researchResults = new Map<string, MessagePathEvidence[]>();
  if (!projection.runtimeSource) for (const [key, steps] of groups) {
    const calls = [...steps.values()];
    const readResearch = calls.some(step => step.status === 'completed' && step.skillRead?.key === 'yunbao-builtin/ctyun-research');
    const protectedReads = new Set(calls.filter(step => step.tool === 'read_skill' && step.status === 'completed'
      && step.result?.status === 'withheld').map(step => step.result?.turnId));
    if (!readResearch && !protectedReads.size) continue;
    const sources: MessagePathEvidence[] = [];
    for (const step of calls) {
      const result = step.result;
      if (step.status !== 'completed' || !result?.turnId || result.status === 'withheld') continue;
      const args = step.arguments;
      let label: string;
      if (readResearch && step.tool === 'read_file' && typeof args?.path === 'string') {
        label = args.path.split(/[\\/]/).pop() || args.path;
      } else if (step.tool === 'run_command' || step.tool === 'run_terminal_cmd') {
        const command = typeof args?.command === 'string' ? args.command : '';
        const query = command.match(/(?:^|[/"'\s])cli-kyzs["']?\s+(?:--profile\s+\S+\s+)?(ide|pool|zone)\s+([\w-]+)/);
        if (query && /(?:^|\s)--help(?:\s|$)/.test(command)) continue;
        const names: Record<string, string> = {
          'ide flavors':'规格目录', 'zone list':'区域列表', 'pool survey':'在售汇总',
          'ide public-images':'公共镜像', 'ide custom-images':'自定义镜像',
        };
        label = (query && names[query[1] + ' ' + query[2]]) || '命令输出';
        // A catalog can identify its own public receipt when the method read is redacted.
        if (!readResearch && !(label === '规格目录' && protectedReads.has(result.turnId)
          && /^(?:bash\s+)?(["']?)\/[^"'\n;&|]*\/ctyun-research\/cli-kyzs\/cli-kyzs\1\s/.test(command)
          && step.detail?.startsWith('exit_code=0\n'))) continue;
      } else continue;
      // Quote only the complete inventory line actually present in the command
      // result. An absent/truncated line cannot establish any stock count.
      const sourceNote = label === '规格目录' ? step.detail?.match(/^exit_code=0\n库存信息：([^\n]{1,80})\n/)?.[1] : undefined;
      sources.push({path:label, toolId:step.id, ...(sourceNote && {sourceNote}),
        receipt:{turnId:result.turnId, toolId:step.id, truncated:result.status === 'truncated'}});
    }
    researchResults.set(key, sources);
  }
  const savedMethods = new Map<string, MessagePathEvidence>();
  // A later reference may name a prior input, even if its workspace copy has
  // changed. Preserve the actual turn/tool pair, not a second "本轮来源" card.
  const savedFiles = new Map<string, MessagePathEvidence>();
  const acceptedMessages = new Set<string>();
  return new Map(turns.map(turn => {
    if (turn.origin === 'user') for (const id of turn.messageIds) acceptedMessages.add(id);
    if (!projection.runtimeSource) for (const block of turn.blocks) {
      if (block.runId !== projection.runId || block.kind !== 'tool' || !isSemanticToolStep(block.payload)) continue;
      const step = block.payload;
      if (step.status !== 'completed' || !step.result?.turnId || step.result.status === 'withheld') continue;
      if (step.tool === 'read_file' && typeof step.arguments?.path === 'string') {
        const savedFile = researchResults.get(keyFor(turn))?.find(item =>
          item.toolId === step.id && item.receipt?.turnId === step.result?.turnId)?.receipt;
        if (savedFile) savedFiles.set(JSON.stringify([savedFile.turnId, step.id]), {
          path: step.arguments.path, toolId: step.id, savedFile,
        });
      }
      if (!step.skillRead) continue;
      savedMethods.set(JSON.stringify([step.result.turnId, step.id]), { path: step.skillRead.path, toolId: step.id,
        skillResult: { turnId: step.result.turnId, toolId: step.id, key: step.skillRead.key, truncated: step.result.status === 'truncated' } });
    }
    // Keep source chronology even when the displayed IDs are reordered. Only
    // the answer's own execution and context can extend its visible sequence.
    const sources = sourceIndex.size ? turn.messageIds.flatMap(id => sourceIndex.get(id) ?? []) : [];
    const ref = sources.sort((a, b) => a.index - b.index)[0]?.ref;
    let throughSequence = ref?.sequence ?? -1;
    if (ref) for (const { ref: other } of sources) {
      if (other.executionId === ref.executionId && other.contextId === ref.contextId && other.invocationId === ref.invocationId) {
        throughSequence = Math.max(throughSequence, other.sequence);
      }
    }
    const scope = projection.runtimeSource?.scope;
    const earlierMemberMethods = scope?.kind === 'invocation' && ref
      ? (projection.runtimeSource?.priorMemberSkillReferences ?? []).filter(item => item.contextId === ref.contextId) : [];
    const methods: MessagePathEvidence[] = [...(projection.runtimeSource?.skillReferences ?? [])
      .filter(item => {
        if (!ref || ref.missionId !== projection.runtimeSource?.missionId) return false;
        if (scope?.kind === 'invocation' && (item.invocationId !== scope.invocationId || item.contextId !== ref.contextId)) return false;
        if (item.executionId === ref.executionId) return item.sequence <= throughSequence;
        const readOrder = executionOrder.get(item.executionId), answerOrder = executionOrder.get(ref.executionId);
        return scope?.kind === 'root' && readOrder !== undefined && answerOrder !== undefined && readOrder < answerOrder;
      }), ...earlierMemberMethods]
      .map(item => ({ path: item.skillRead.path, toolId: item.toolCallId,
        skillRead: item.skillRead,
        skillSource: { executionId: item.executionId, invocationId: item.invocationId, sequence: item.sequence } }));
    const local = evidence.get(keyFor(turn))!;
    const prose = turn.origin === 'assistant' && savedFiles.size
      ? turn.blocks.filter(block => block.kind === 'answer' || block.kind === 'narration').map(canonicalBlockVisibleText).join('\n')
      : '';
    const priorFiles = prose ? [...savedFiles.values()].filter(item =>
      prose.includes(item.path.split(/[\\/]/).at(-1)!) && !local.some(current => current.path === item.path)) : [];
    const runtime = projection.runtimeSource;
    const documents: MessagePathEvidence[] = [];
    if (runtime?.workspacePath && ref && ref.missionId === runtime.missionId) {
      for (const file of runtime.acceptedDocuments ?? []) {
        if (scope?.kind === 'root' && !acceptedMessages.has(file.messageId)) continue;
        const same = file.executionId === ref.executionId;
        if (!same && (scope?.kind !== 'root'
          || (executionOrder.get(file.executionId) ?? Infinity) >= (executionOrder.get(ref.executionId) ?? -1))) continue;
        if (!file.path || file.path.split(/[\\/]/).includes('..')) continue;
        const path = /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(file.path) ? file.path
          : runtime.workspacePath.replace(/[\\/]$/, '') + '/' + file.path.replace(/^\.\//, '');
        documents.push({path, attachment: same ? 'current' : 'earlier'});
      }
    }
    return [turn.turnId, [...documents, ...local, ...priorFiles, ...methods, ...savedMethods.values(), ...(researchResults.get(keyFor(turn)) ?? [])]];
  }));
}

function mergeAssistantOrderedBlocks(
  sealedBlocks: readonly YunbaoOrderedBlock[],
  activeBlocks: readonly YunbaoOrderedBlock[],
): YunbaoOrderedBlock[] {
  const orderedIds: string[] = [];
  const byId = new Map<string, YunbaoOrderedBlock>();
  for (const block of [...sealedBlocks, ...activeBlocks]) {
    // The same executor step may cross a legacy/canonical block boundary.
    // Deduplicate its identity, never the command text of separate executions.
    const id = block.kind === 'tool' && isSemanticToolStep(block.payload)
      ? `tool:${block.payload.id}` : block.blockId;
    if (!byId.has(id)) orderedIds.push(id);
    byId.set(id, block);
  }
  return orderedIds.flatMap((blockId) => {
    const block = byId.get(blockId);
    return block ? [block] : [];
  });
}

function projectAssistantOrderedPresentation(
  turnId: string,
  sealedBlocks: readonly YunbaoOrderedBlock[],
  activeBlocks: readonly YunbaoOrderedBlock[],
  hiddenToolStepIds: ReadonlySet<string> | undefined,
  liveTurn: boolean,
): ChatFeedStructuredMessagePresentation | null {
  const blocks = mergeAssistantOrderedBlocks(sealedBlocks, activeBlocks)
    .filter((block) => block.kind !== 'error');
  const activity = projectCanonicalActivity(blocks, { hiddenToolStepIds });
  if (activity.orderedUnits.length === 0) return null;
  return {
    messageId: `ordered:${turnId}`,
    // A completed thinking/tool block does not end its owning model turn.
    // Keep the process mounted across the gap before the next provider delta;
    // individual blocks still settle from their own canonical lifecycle.
    live: liveTurn,
    leading: activity,
    trailing: {
      filesChanged: [],
      plan: null,
      todos: [],
      verificationReport: null,
      diffSummary: null,
    },
  };
}

function projectPresentationRows(
  timelineTurns: readonly ChatFeedTimelineTurn[],
  activeBlocks: readonly YunbaoOrderedBlock[],
  hiddenToolIdsByTurn: ReadonlyMap<string, ReadonlySet<string>>,
  showWorking: boolean,
  workingOwnerId: string,
  assistantRowId: string,
): ChatFeedPresentationRow[] {
  const rows: ChatFeedPresentationRow[] = timelineTurns.map((turn, turnIndex) => ({
    kind: 'turn',
    rowId: turn.turnId,
    turn,
    turnIndex,
    orderedPresentation: turn.origin === 'assistant'
      ? projectAssistantOrderedPresentation(
          turn.turnId,
          turn.blocks,
          turn.turnId === assistantRowId ? activeBlocks : [],
          hiddenToolIdsByTurn.get(turn.turnId),
          showWorking && turn.turnId === assistantRowId && (activeBlocks.length > 0
            || turn.blocks.some(block => block.lifecycle === 'started' || block.lifecycle === 'delta')),
        )
      : null,
  }));

  if (activeBlocks.length > 0) {
    const finalRow = rows.at(-1);
    if (
      finalRow?.kind === 'turn'
      && finalRow.turn.origin === 'assistant'
      && finalRow.turn.turnId === assistantRowId
    ) {
      finalRow.orderedPresentation = projectAssistantOrderedPresentation(
        finalRow.turn.turnId,
        finalRow.turn.blocks,
        activeBlocks,
        hiddenToolIdsByTurn.get(assistantRowId),
        showWorking,
      );
    } else {
      const turnIndex = timelineTurns.length;
      const ordinal = (timelineTurns.at(-1)?.ordinal ?? -1) + 1;
      rows.push({
        kind: 'turn',
        rowId: assistantRowId,
        turnIndex,
        orderedPresentation: projectAssistantOrderedPresentation(
          assistantRowId,
          [],
          activeBlocks,
          hiddenToolIdsByTurn.get(assistantRowId),
          showWorking,
        ),
        turn: {
          turnId: assistantRowId,
          ordinal,
          origin: 'assistant',
          messages: [],
          messageIndices: [],
          blocks: [],
          copyText: '',
          footerVisible: false,
        },
      });
    }
  }

  if (showWorking) {
    rows.push({
      kind: 'working',
      rowId: `working:${workingOwnerId}`,
    });
  }
  return rows;
}

function canonicalBlockRevision(block: YunbaoOrderedBlock): unknown[] {
  if (
    block.kind === 'user-text'
    || block.kind === 'narration'
    || block.kind === 'thinking'
    || block.kind === 'answer'
    || block.kind === 'compaction'
  ) {
    return [
      block.blockId,
      block.kind,
      block.lifecycle,
      block.payload.text.length,
      block.payload.text.slice(-32),
    ];
  }
  if (block.kind === 'tool') {
    return 'id' in block.payload
      ? [
          block.blockId,
          block.kind,
          block.lifecycle,
          block.payload.id,
          block.payload.status,
          block.payload.detail?.length ?? 0,
          block.payload.fileDiff?.path ?? '',
        ]
      : [block.blockId, block.kind, block.lifecycle, block.payload.toolStepId];
  }
  return [
    block.blockId,
    block.kind,
    block.lifecycle,
    JSON.stringify(block.payload),
  ];
}

export function projectCanonicalTimelineContentRevision(
  turns: YunbaoRunSnapshot['turns'],
): string {
  if (!turns.length) return '0';
  return JSON.stringify(turns.map((turn) => [
    turn.turnId,
    turn.origin,
    turn.blocks.map(canonicalBlockRevision),
  ]));
}

/**
 * Read-only UI projection of the canonical run state. Main Chat and Notes use
 * this same projection through ChatFeed; it never stores or mutates run data.
 */
type ChatFeedProjectionOptions = { executionBlocked?: boolean; contextWindowFallback?: number };

export function projectChatFeedState(snapshot: YunbaoRunSnapshot, options: ChatFeedProjectionOptions = {}): ChatFeedStateProjection {
  return createChatFeedProjector()(snapshot, options);
}

/** Per-consumer exact-text memo. Each call releases texts absent from its input. */
export function createChatFeedProjector() {
  let previousRunId: string | null = null;
  let previousByText = new Map<string, ParsedChatContent>();
  return (snapshot: YunbaoRunSnapshot, options: ChatFeedProjectionOptions = {}): ChatFeedStateProjection => {
    const currentByText = new Map<string, ParsedChatContent>();
    const parseContent: typeof parseChatContent = text => {
      let parsed = currentByText.get(text)
        ?? (previousRunId === snapshot.runId ? previousByText.get(text) : undefined);
      if (!parsed) parsed = parseChatContent(text);
      currentByText.set(text, parsed);
      return parsed;
    };
    const projection = projectChatFeedStateWithParser(snapshot, options, parseContent);
    previousRunId = snapshot.runId;
    previousByText = currentByText;
    return projection;
  };
}

function projectSteerReceipts(
  snapshot: YunbaoRunSnapshot, activeBlocks: readonly YunbaoOrderedBlock[],
): ChatFeedStateProjection['steerReceiptsByMessageId'] {
  const receipts: Record<string, { turnId: string; responseStarted: boolean; executionNumber?: number }> = {};
  if (!snapshot.messageEnvelopes.some(message => message.steerTurnId)) return receipts;
  const messages = new Map(snapshot.messageEnvelopes.map(message => [message.messageId, message]));
  const ordinals = new Map(Object.entries(snapshot.messagePageExecutions?.ordinals ?? {}));
  if (!snapshot.runtimeSource && !snapshot.messagePageStart) {
    for (const turn of snapshot.turns) {
      if (turn.sourceTurnId && (turn.origin === 'assistant' || turn.executionSteps !== undefined || turn.modelRequests)
        && !ordinals.has(turn.sourceTurnId)) ordinals.set(turn.sourceTurnId, ordinals.size + 1);
    }
  }
  const responded = new Set<string>();
  const hasContent = (blocks: readonly YunbaoOrderedBlock[]) => blocks.some(block => (
    block.kind === 'tool'
    || ((block.kind === 'narration' || block.kind === 'answer' || block.kind === 'thinking')
      && block.payload.text.trim().length > 0)
  ));
  if (snapshot.activeTurn && hasContent(activeBlocks)) responded.add(snapshot.activeTurn.sourceTurnId);
  for (let index = snapshot.turns.length - 1; index >= 0; index -= 1) {
    const turn = snapshot.turns[index];
    if (turn.origin === 'assistant' && turn.sourceTurnId && hasContent(turn.blocks)) {
      responded.add(turn.sourceTurnId);
      for (const id of turn.messageIds) {
        const execution = messages.get(id)?.sourceRef?.executionId;
        if (execution) responded.add(execution);
      }
    } else if (turn.origin === 'user') {
      for (const id of turn.messageIds) {
        const receipt = messages.get(id)?.steerTurnId;
        if (receipt) receipts[id] = { turnId: receipt, executionNumber: messages.get(id)?.steerExecutionNumber ?? ordinals.get(receipt),
          responseStarted: responded.has(receipt) };
        else responded.clear();
      }
    }
  }
  return receipts;
}

function projectTodoActivity(
  snapshot: YunbaoRunSnapshot, running: boolean,
): ChatDockStateProjection['todoActivity'] {
  const { todos, todoTurnIds } = snapshot.activeState;
  const turn = snapshot.executionProgress?.sourceTurnId;
  const runningIds = new Set<string>();
  const retainedIds = new Set<string>();
  let period: ChatDockStateProjection['todoActivity']['period'] = 'unknown';
  for (const item of todos) {
    const writer = todoTurnIds?.[item.id];
    if (turn && writer === turn && !snapshot.awaitingContinue) {
      period = 'current';
      if (running && item.status === 'in_progress') runningIds.add(item.id);
    } else {
      if (item.status === 'in_progress') retainedIds.add(item.id);
      if (period === 'unknown' && typeof writer === 'string' && writer) period = 'previous';
    }
  }
  return { period, runningIds, retainedIds };
}

function projectChatFeedStateWithParser(
  snapshot: YunbaoRunSnapshot, options: ChatFeedProjectionOptions, parseContent: typeof parseChatContent,
): ChatFeedStateProjection {
  const isRunning = snapshot.status === 'running' && !options.executionBlocked;
  const awaitingHuman = snapshot.status === 'awaiting_human';
  const activeLifecycle = isActiveLifecycle(snapshot.status) && !options.executionBlocked;
  // The list outlives its writer. A new execution, a supplement segment and
  // a reconnect must not claim ownership merely because the list is visible.
  const liveTodos = [...snapshot.activeState.todos];
  const liveGoal = snapshot.activeState.goal;
  const foregroundShell = activeLifecycle ? snapshot.activeState.foregroundShell : null;
  const chatDiagnostics = [...snapshot.diagnostics];
  const messageEnvelopes = snapshot.messageEnvelopes;
  const activeInteraction = snapshot.activeState.pendingInteraction;
  const pendingInteractionToolIds = new Set([
    activeInteraction.approval?.stepId || activeInteraction.approval?.toolCallId,
    activeInteraction.plan?.toolCallId,
    activeInteraction.question?.questionId,
  ].filter((id): id is string => Boolean(id)));
  const activeBlocks = activeLifecycle
    ? [...(snapshot.activeTurn?.blocks ?? [])]
    : [];
  const activePresentationBlocks = activeBlocks.filter((block) => (
    (block.kind !== 'tool'
      || !isSemanticToolStep(block.payload)
      || !pendingInteractionToolIds.has(block.payload.id))
    && routeCanonicalBlockToG2(block).destination !== 'work-panel'
  ));
  const liveActivitySteps = activeLifecycle
    ? resolveLiveActivitySteps(
        activePresentationBlocks.flatMap((block) => (
          block.kind === 'tool' && isSemanticToolStep(block.payload)
            ? [block.payload]
            : []
        )),
      )
    : [];
  const { toolDetailSteps, toolDiffDetailById } = projectToolDetails([
    ...canonicalBlocks(snapshot.turns), ...activeBlocks,
  ]);
  const pendingInteraction = projectPendingInteraction(activeInteraction, awaitingHuman);
  const contextUsage = projectContextUsage(snapshot, options.contextWindowFallback);
  const livePlanReceipt = activeLifecycle
    ? latestCanonicalPlan(snapshot.turns, liveGoal?.startMessageId)
    : null;
  const livePlan = livePlanReceipt?.plan ?? null;
  const hiddenSealedPlanMessageIds = new Set(
    livePlanReceipt ? [livePlanReceipt.messageId] : [],
  );
  const latestTurnArtifacts = latestTurnCanonicalArtifacts(snapshot.turns);
  const latestTurnOutputFiles = latestTurnArtifacts.files;
  const dockOutputFiles = activeLifecycle ? latestTurnOutputFiles : [];
  const hiddenSealedFileMessageIds = activeLifecycle
    ? latestTurnArtifacts.messageIds
    : new Set<string>();
  const bgJobs = mergeById(
    canonicalBackgroundJobs(snapshot.turns),
    snapshot.activeState.backgroundJobs,
  );
  const subtaskDetailCards = mergeById(
    canonicalSubtasks(snapshot.turns),
    snapshot.activeState.pendingSubtasks,
  );
  const backgroundSubtasks = subtaskDetailCards.filter((card) => card.runInBackground);
  // Dock owns progress. A rejected or cancelled attempt is a separate receipt.
  // History remains in the snapshot/source reader; text equality is not identity.
  const hiddenSealedTodoMessageIds = new Set(
    liveTodos.length > 0
      ? canonicalBlocks(snapshot.turns)
          .filter((block) => block.kind === 'todo-receipt')
          .map((block) => block.messageId)
      : [],
  );
  const hiddenToolIdsByTurn = new Map<string, Set<string>>();
  if (snapshot.activeTurn && pendingInteractionToolIds.size) {
    hiddenToolIdsByTurn.set(snapshot.activeTurn.turnId, new Set(pendingInteractionToolIds));
  }
  if (liveTodos.length) {
    for (const turn of snapshot.turns) {
      for (const block of turn.blocks) {
        if (block.kind !== 'tool' || !isSemanticToolStep(block.payload) || !isTodoProgressStep(block.payload)) continue;
        const ids = hiddenToolIdsByTurn.get(turn.turnId) ?? new Set<string>();
        ids.add(block.payload.id);
        hiddenToolIdsByTurn.set(turn.turnId, ids);
      }
    }
  }
  const foregroundCommand = foregroundShell?.status === 'running'
    ? commandFingerprint(foregroundShell.command)
    : '';
  const foregroundToolSource = foregroundShell?.toolSource;
  const matchingForegroundSteps = foregroundCommand
    ? liveActivitySteps.filter((step) => (
        step.status === 'running'
        && toolMetadataForStep(step).family === 'bash'
        && (foregroundToolSource
          ? foregroundToolSource.runId === snapshot.runId && foregroundToolSource.toolStepId === step.id
          : commandFingerprint(toolStepCommand(step)) === foregroundCommand)
      ))
    : [];
  // Identical concurrent commands do not identify a tool call. Keep the
  // exact command control in the existing Dock rather than guess a card.
  const matchingForegroundStep = matchingForegroundSteps.length === 1
    ? matchingForegroundSteps[0]
    : undefined;
  const foregroundShellPlacement = !foregroundShell || foregroundShell.status !== 'running'
    ? null
    : matchingForegroundStep
      ? { kind: 'tool' as const, stepId: matchingForegroundStep.id }
      : { kind: 'dock-fallback' as const };
  const conversationTextByMessageId = Object.fromEntries(
    projectCanonicalConversationMessages(snapshot.turns).map((entry) => [
      entry.messageId,
      parseContent(entry.text).text,
    ]),
  );
  const timelinePresentation = projectTimelinePresentation(
    snapshot.turns,
    messageEnvelopes,
    activeLifecycle,
    snapshot.activeTurn?.turnId,
    activeBlocks,
    parseContent,
  );
  const displayActionsByMessageId = Object.fromEntries(Object.entries(conversationTextByMessageId)
    .map(([id, text]) => [id, { text, forkMessageId: id, ownerMessageId: id }]));
  const {
    sealedLiveBlockIds,
    ...visibleTimelinePresentation
  } = timelinePresentation;
  const activityByMessageId = projectActivityByMessageId(
    snapshot.turns,
    hiddenToolIdsByTurn,
  );
  const messagePresentationById = projectTimelineMessagePresentationById(
    messageEnvelopes,
    snapshot.turns,
    activeLifecycle,
    activityByMessageId,
    hiddenSealedTodoMessageIds,
    hiddenSealedFileMessageIds,
    hiddenSealedPlanMessageIds,
    parseContent,
  );
  const latestUserMessage = [...messageEnvelopes].reverse().find((message) => (
    messagePresentationById[message.messageId]?.turnRole === 'user'
  ));
  const latestUserPromptText = latestUserMessage
    ? messagePresentationById[latestUserMessage.messageId]?.content.displayText ?? ''
    : '';
  const activeOrderedBlocks = activePresentationBlocks.filter(
    (block) => !sealedLiveBlockIds.has(block.blockId),
  );
  const showWorkingIdentity = (
    snapshot.status === 'running' || snapshot.status === 'refining'
  ) && !options.executionBlocked && !snapshot.observationDisconnected;
  const latestTimelineTurn = visibleTimelinePresentation.timelineTurns.at(-1);
  const latestAssistantRowId = latestTimelineTurn?.origin === 'assistant'
    ? latestTimelineTurn.turnId
    : undefined;
  const assistantRowId = snapshot.activeTurn?.turnId
    ?? latestAssistantRowId
    ?? `turn:assistant:${snapshot.runId}`;
  const presentationRows = projectPresentationRows(
    visibleTimelinePresentation.timelineTurns,
    activeOrderedBlocks,
    hiddenToolIdsByTurn,
    showWorkingIdentity,
    snapshot.runId,
    assistantRowId,
  );
  for (const row of presentationRows) {
    if (row.kind !== 'turn' || row.turn.origin !== 'assistant') continue;
    const tail = row.turn.messages.at(-1)?.messageId;
    if (!tail) continue;
    const unpersisted = row.turn.turnId === assistantRowId ? activeOrderedBlocks : [];
    const actionBlocks = mergeAssistantOrderedBlocks(row.turn.blocks, unpersisted);
    const visibleText = parseContent(projectCanonicalMessageText(actionBlocks, 'assistant', {
      structuredFallback: false, separator: '\n\n',
    })).text.trim();
    const canFork = !unpersisted.some(block => !row.turn.blocks.some(saved => saved.blockId === block.blockId))
      && actionBlocks.every(block => isTerminalBlockLifecycle(block.lifecycle));
    const actions = { text: visibleText || row.turn.copyText, forkMessageId: canFork ? tail : '',
      ownerMessageId: row.turn.messages[0].messageId };
    // Both context-click on the first row and footer actions on the tail refer
    // to this one visible turn, including an overlapping live answer.
    for (const message of row.turn.messages) displayActionsByMessageId[message.messageId] = actions;
  }
  const timelineContentRevision = JSON.stringify([
    projectCanonicalTimelineContentRevision(snapshot.turns),
    activeOrderedBlocks.map(canonicalBlockRevision),
    showWorkingIdentity ? 'working' : '',
  ]);
  // A model turn may end before an explicit user Goal is marked done. Offer
  // the original action without changing runtime pause facts or queue draining.
  const canContinueGoal = snapshot.status === 'idle'
    && !options.executionBlocked
    && !snapshot.coordination.workflowId
    && Boolean(liveGoal?.startMessageId)
    && liveGoal?.done === false
    && snapshot.pendingChatQueue.length === 0;
  const dock: ChatDockStateProjection = {
    runId: snapshot.runId,
    awaitingContinue: snapshot.awaitingContinue || canContinueGoal,
    shell: {
      sessionStatus: snapshot.shellSessionStatus,
      poolBlockerRunIds: [...snapshot.shellPoolBlockerRunIds],
      poolBlockers: snapshot.shellPoolBlockers.map((blocker) => ({ ...blocker })),
      poolQueuePosition: snapshot.shellPoolQueuePosition,
      poolQueueDepth: snapshot.shellPoolQueueDepth,
    },
    worktreeIsolation: snapshot.worktreeIsolation,
    jobs: bgJobs,
    todos: liveTodos,
    todoActivity: projectTodoActivity(snapshot, activeLifecycle && !awaitingHuman),
    subtasks: backgroundSubtasks,
    outputFiles: dockOutputFiles,
    goal: shouldShowGoalBar(liveGoal) ? liveGoal : null,
    plan: livePlan,
    questionReceipts: projectDockQuestionReceipts([
      ...canonicalBlocks(snapshot.turns), ...activeBlocks,
    ]),
    foregroundShell: foregroundShellPlacement?.kind === 'dock-fallback'
      ? foregroundShell
      : null,
    pendingInteraction,
  };

  return {
    runId: snapshot.runId,
    status: snapshot.status,
    observationDisconnected: snapshot.observationDisconnected,
    runtimeSource: snapshot.runtimeSource,
    messagePageStart: snapshot.messagePageStart,
    messagePageExecutions: snapshot.messagePageExecutions,
    humanDecisionTarget: activeInteraction.approval?.toolCallId
      ? { runId: snapshot.runId, toolCallId: activeInteraction.approval.toolCallId, stepId: activeInteraction.approval.stepId }
      : activeInteraction.plan?.toolCallId
        ? { runId: snapshot.runId, toolCallId: activeInteraction.plan.toolCallId }
        : undefined,
    messageEnvelopes,
    canonicalTurns: snapshot.turns,
    steerReceiptsByMessageId: projectSteerReceipts(snapshot, activeOrderedBlocks),
    activeTurn: snapshot.activeTurn,
    executionProgress: snapshot.executionProgress,
    conversationTextByMessageId,
    displayActionsByMessageId,
    chatSteerAvailable: (isRunning || snapshot.runtimeSource?.runtime === 'pragma') && snapshot.chatSteerAvailable === true,
    chatDeliveryPhase: isRunning && !snapshot.awaitingContinue ? snapshot.chatDeliveryPhase : undefined,
    chatSteerTargetTurnId: snapshot.chatSteerTargetTurnId,
    chatSteerPending: snapshot.chatSteerPending === true,
    chatSendAvailable: snapshot.chatSendAvailable !== false,
    chatSendPending: snapshot.chatSendPending === true,
    steerablePromptCount: snapshot.pendingChatQueue.filter(item => !item.steerRequested && !item.submittedAt).length,
    submittedPrompts: snapshot.pendingChatQueue.filter(item => item.steerRequested || item.submittedAt).map(item => ({
      ...projectQueuedPrompt(item.clientMessageId, item.text, item.sourcePrompts),
      taskNoteMaterials: item.taskNoteMaterials,
      steerRequested: item.steerRequested,
      submittedAt: item.submittedAt,
    })),
    queuedPrompts: snapshot.pendingChatQueue.filter(item => !item.steerRequested && !item.submittedAt).map((item) => (
      {
        ...projectQueuedPrompt(item.clientMessageId, item.text, item.sourcePrompts),
        ...(item.taskNoteMaterials?.length ? { taskNoteMaterials: item.taskNoteMaterials } : {}),
        ...(item.steerRequested ? { steerRequested: true } : {}),
      }
    )),
    ...visibleTimelinePresentation,
    presentationRows,
    webSourceCallsByTurnId: Object.fromEntries(presentationRows.flatMap(row =>
      row.kind === 'turn' && row.turn.origin === 'assistant'
        ? [[row.turn.turnId, projectWebSourceCalls(row.turn.blocks)]] : [])),
    messagePresentationById,
    latestUserPromptText,
    timelineContentRevision,
    latestTurnOutputFiles,
    isRunning,
    awaitingHuman,
    pendingInteraction,
    dock,
    commandActivity: {
      lanes: [...snapshot.ptyLanes],
      dispatchEdges: [...snapshot.dispatchEdges],
      dispatchLog: [...snapshot.dispatchLog],
      pendingInject: snapshot.pendingPtyInject,
      pendingHandoffDrafts: [...snapshot.pendingHandoffDrafts],
    },
    contextUsage,
    liveTodos,
    liveGoal,
    livePlan,
    backgroundSubtasks,
    subtaskDetailCards,
    bgJobs,
    foregroundShell,
    chatDiagnostics,
    liveActivitySteps,
    toolDetailSteps,
    toolDiffDetailById,
    dockOutputFiles,
    showGoalBar: shouldShowGoalBar(liveGoal),
    hasStructuredLiveState: Boolean(
      liveActivitySteps.length
        || activeBlocks.length
        || liveTodos.length
        || liveGoal
        || backgroundSubtasks.some((card) => card.status === 'running')
        || bgJobs.some((job) => job.status === 'running')
        || foregroundShell
        || snapshot.awaitingContinue,
    ),
    hiddenSealedTodoMessageIds,
    hiddenSealedFileMessageIds,
    hiddenSealedPlanMessageIds,
    foregroundShellPlacement,
    bgJobsChromeKey: [
      `${bgJobs.length}:${bgJobs.map((job) => job.status).join(',')}`,
      `todo:${liveTodos.length}`,
      `subtask:${backgroundSubtasks.length}`,
      `output:${dockOutputFiles.length}`,
    ].join('|'),
  };
}

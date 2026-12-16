import type {
  AssistantStreamBlock,
  AssistantStreamSnapshot,
  AssistantStreamTextBlock,
  ChatMessage,
  ChatMessageContentBlock,
  ClutchState,
  MessageBlockLifecycle,
  NotificationItem,
  NotificationStatus,
  RuntimeNotice,
  SkillActivationFrame,
} from '../types';
import {
  isCompactionSummaryMessage,
  legacyApprovalMergeKey,
} from './messageProvenance';

export { isCompactionSummaryMessage as isCompactionDigestMessage } from './messageProvenance';
import { normalizeAgentDisplayName } from './builtinAgent';
import { formatDispatchTime } from './formatTime';
import {
  normalizeAgentGoal,
  normalizeBackgroundJob,
  normalizeBackgroundJobs,
  normalizeDiagnosticIssues,
  normalizeDiffSummary,
  normalizeForegroundShell,
  normalizeOutputEvents,
  normalizePlanCard,
  normalizeQuestionCard,
  normalizeRunStats,
  normalizeStringList,
  normalizeSubtaskCards,
  normalizeTodoItems,
  normalizeToolSteps,
  normalizeVerificationReport,
} from './structuredStateNormalization';

type UnknownRecord = Record<string, unknown>;

let userMessageSequence = 0;

function asRecord(value: unknown): UnknownRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as UnknownRecord;
}

function firstString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === 'string');
}

function contentBlockText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map(contentBlockText).filter(Boolean).join('\n');
  }
  const block = asRecord(value);
  if (!block) return '';

  const direct = firstString(block.text, block.content, block.value);
  if (direct !== undefined) return direct;

  const image = asRecord(block.image_url);
  const imageUrl = firstString(image?.url, block.url);
  if (imageUrl && String(block.type ?? '').includes('image')) {
    return `![Image](${imageUrl})`;
  }
  return '';
}

function stableLegacyId(record: UnknownRecord, agent: string, text: string): string {
  const source = JSON.stringify([
    record.role ?? '',
    agent,
    record.timestamp ?? record.time ?? '',
    text,
  ]);
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `legacy_${(hash >>> 0).toString(36)}`;
}

function roleAgent(record: UnknownRecord): string {
  const explicit = firstString(record.agent, record.agent_name, record.name)?.trim();
  if (explicit) return normalizeAgentDisplayName(explicit);

  switch (String(record.role ?? '').trim().toLowerCase()) {
    case 'user':
      return 'User';
    case 'system':
      return 'System';
    case 'supervisor':
      return 'Supervisor';
    case 'tool':
      return 'Tool';
    case 'assistant':
    default:
      return '云宝助手';
  }
}

function keepArray<T>(value: unknown): T[] | undefined {
  return Array.isArray(value) ? (value as T[]) : undefined;
}

function normalizeRuntimeNotices(value: unknown): RuntimeNotice[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap<RuntimeNotice>((candidate) => {
    const record = asRecord(candidate);
    const id = firstString(record?.id)?.trim();
    const severity = firstString(record?.severity)?.trim();
    const title = firstString(record?.title)?.trim();
    if (!id || !title || (severity !== 'warning' && severity !== 'error')) return [];
    const message = firstString(record?.message)?.trim();
    const details = Array.isArray(record?.details)
      ? record.details.flatMap((detail) => {
          const item = asRecord(detail);
          const label = firstString(item?.label)?.trim();
          const detailValue = firstString(item?.value)?.trim();
          return label && detailValue ? [{ label, value: detailValue }] : [];
        })
      : undefined;
    return [{
      id,
      severity,
      title,
      ...(message ? { message } : {}),
      ...(details?.length ? { details } : {}),
    }];
  });
}

function normalizeAssistantStream(value: unknown): AssistantStreamSnapshot | undefined {
  const snapshot = asRecord(value);
  if (!snapshot || !Array.isArray(snapshot.blocks)) return undefined;
  const lastSeq = Number(snapshot.last_seq);
  if (!Number.isInteger(lastSeq) || lastSeq < 0) return undefined;
  const turnId = firstString(snapshot.turn_id)?.trim();
  const segmentId = firstString(snapshot.segment_id)?.trim();
  const executionSteps = snapshot.execution_steps;
  const allowedKinds = new Set([
    'provisional',
    'thinking',
    'narration',
    'answer',
    'summary',
  ]);
  const lifecycleValues = new Set<MessageBlockLifecycle>([
    'started',
    'delta',
    'awaiting',
    'sealed',
    'failed',
    'cancelled',
  ]);
  const blocks = snapshot.blocks.flatMap<AssistantStreamBlock>((candidate, seq) => {
    const block = asRecord(candidate);
    const blockId = firstString(block?.block_id)?.trim();
    const kind = firstString(block?.kind)?.trim();
    const lifecycleCandidate = firstString(block?.lifecycle)?.trim();
    const lifecycle = lifecycleCandidate
      && lifecycleValues.has(lifecycleCandidate as MessageBlockLifecycle)
      ? lifecycleCandidate as MessageBlockLifecycle
      : undefined;
    if (blockId && kind === 'tool') {
      const toolStepId = firstString(block?.tool_step_id, block?.toolStepId)?.trim();
      return toolStepId ? [{
        block_id: blockId,
        seq,
        kind: 'tool' as const,
        lifecycle: lifecycle ?? (block?.sealed === true ? 'sealed' : 'started'),
        tool_step_id: toolStepId,
        sealed: block?.sealed === true,
      }] : [];
    }
    const text = firstString(block?.text);
    if (!blockId || !kind || !allowedKinds.has(kind) || text === undefined) return [];
    return [{
      block_id: blockId,
      seq,
      kind: kind as AssistantStreamTextBlock['kind'],
      lifecycle: block?.sealed === true
        ? (lifecycle === 'failed' || lifecycle === 'cancelled' ? lifecycle : 'sealed')
        : (lifecycle === 'started' || lifecycle === 'awaiting' ? lifecycle : 'delta'),
      text,
      sealed: block?.sealed === true,
      ...(kind === 'answer' && block?.continues === true ? { continues: true } : {}),
    }];
  });
  return {
    ...(turnId ? { turn_id: turnId } : {}),
    ...(segmentId ? { segment_id: segmentId } : {}),
    ...(typeof executionSteps === 'number' && Number.isInteger(executionSteps) && executionSteps >= 1
      ? { execution_steps: executionSteps } : {}),
    last_seq: lastSeq,
    blocks,
  };
}

function normalizeSkillActivation(
  value: unknown,
  fallbackId: string,
): SkillActivationFrame | undefined {
  const item = asRecord(value);
  if (!item) return undefined;
  const source = firstString(item.source, item.trigger);
  if (source !== 'user-slash') return undefined;
  const name = firstString(item.name, item.skillName, item.skill_name)?.trim();
  if (!name) return undefined;
  const args = firstString(item.args, item.skillArgs, item.skill_args)?.trim();
  return {
    id: firstString(item.id)?.trim() || fallbackId,
    name,
    ...(args ? { args } : {}),
    source: 'user-slash',
  };
}

function messageSkillActivation(
  record: UnknownRecord,
  messageId: string,
): SkillActivationFrame | undefined {
  const direct = normalizeSkillActivation(record.skillActivation, `skill:${messageId}`);
  if (direct) return direct;
  const metadata = asRecord(record.metadata);
  const origin = asRecord(metadata?.origin);
  if (firstString(origin?.kind) !== 'skill_activation') return undefined;
  return normalizeSkillActivation(origin, `skill:${messageId}`);
}

const NOTIFICATION_STATUSES = new Set<NotificationStatus>([
  'completed',
  'failed',
  'timed_out',
  'killed',
  'lost',
  'info',
]);

function notificationRaw(value: unknown): string {
  const record = asRecord(value);
  const explicit = firstString(record?.raw);
  if (explicit !== undefined) return explicit;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function normalizeNotificationItems(
  value: unknown,
  blockId: string,
): NotificationItem[] {
  const candidates = Array.isArray(value) ? value : [value];
  return candidates.flatMap<NotificationItem>((candidate, index) => {
    const record = asRecord(candidate);
    if (!record) return [];
    const id = firstString(record.id)?.trim() || `${blockId}:item:${index}`;
    const type = firstString(record.type, record.event_type, record.event)?.trim()
      || 'notification';
    const sourceKind = firstString(
      record.sourceKind,
      record.source_kind,
      record.source,
    )?.trim() || 'task';
    const sourceId = firstString(
      record.sourceId,
      record.source_id,
      record.taskId,
      record.task_id,
      record.subagentId,
      record.subagent_id,
    )?.trim() || id;
    const title = firstString(
      record.title,
      record.message,
      record.text,
      record.content,
    )?.trim() || type;
    const body = firstString(record.body, record.detail, record.description)?.trim();
    const severity = firstString(record.severity, record.level)?.trim();
    const createdAt = firstString(record.createdAt, record.created_at, record.timestamp)?.trim();
    const output = asRecord(record.outputFile ?? record.output_file);
    const outputPath = firstString(output?.path)?.trim();
    const statusValue = firstString(record.status)?.trim() as NotificationStatus | undefined;
    const status = statusValue && NOTIFICATION_STATUSES.has(statusValue)
      ? statusValue
      : undefined;
    return [{
      id,
      type,
      sourceKind,
      sourceId,
      title,
      ...(body ? { body } : {}),
      ...(severity ? { severity } : {}),
      ...(createdAt ? { createdAt } : {}),
      ...(outputPath ? { outputFile: { path: outputPath } } : {}),
      raw: notificationRaw(candidate),
      ...(status ? { status } : {}),
    }];
  });
}

function normalizeContentBlocks(
  value: unknown,
  messageId: string,
): ChatMessageContentBlock[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const blocks = value.flatMap((candidate, index): ChatMessageContentBlock[] => {
    const item = asRecord(candidate);
    if (!item) return [];
    const kind = firstString(item.kind, item.type)?.trim().toLowerCase();
    const id = firstString(item.id)?.trim() || `${messageId}:${kind || 'block'}:${index}`;
    const seqValue = Number(item.seq);
    const seq = Number.isInteger(seqValue) && seqValue >= 0 ? seqValue : undefined;
    const lifecycleValue = firstString(item.lifecycle)?.trim();
    const lifecycle = lifecycleValue && new Set([
      'started',
      'delta',
      'awaiting',
      'sealed',
      'failed',
      'cancelled',
    ]).has(lifecycleValue)
      ? lifecycleValue as ChatMessageContentBlock['lifecycle']
      : undefined;
    const metadata = {
      ...(seq === undefined ? {} : { seq }),
      ...(lifecycle === undefined ? {} : { lifecycle }),
    };
    if (
      kind === 'text'
      || kind === 'narration'
      || kind === 'answer'
      || kind === 'compaction'
      || kind === 'system'
      || kind === 'thinking'
    ) {
      const text = firstString(item.text, item.content, item.value);
      return text === undefined ? [] : [{ id, kind, text, ...metadata,
        ...(kind === 'answer' && item.continues === true ? { continues: true } : {}),
      }];
    }
    if (kind === 'tool') {
      const toolStepId = firstString(item.toolStepId, item.tool_step_id, item.stepId)?.trim();
      return toolStepId ? [{ id, kind: 'tool', toolStepId, ...metadata }] : [];
    }
    if (kind === 'skill') {
      const activation = normalizeSkillActivation(
        item.activation ?? item.skillActivation ?? item,
        id,
      );
      return activation ? [{ id, kind: 'skill', activation, ...metadata }] : [];
    }
    const sourceKind = firstString(item.sourceKind, item.source_kind)?.trim().toLowerCase();
    if (kind === 'notification'
      || (kind === 'unknown'
        && /^(?:notification|notice|system-notice)$/u.test(sourceKind || ''))) {
      const payload = item.items
        ?? asRecord(item.payload)?.items
        ?? item.payload
        ?? item;
      const items = normalizeNotificationItems(payload, id);
      return items.length ? [{ id, kind: 'notification', items, ...metadata }] : [];
    }
    const payload = item.payload;
    if (kind === 'interaction-receipt') {
      const interactionValue = firstString(item.interaction)?.trim().toLowerCase();
      const interaction = interactionValue === 'plan' || interactionValue === 'question'
        ? interactionValue
        : undefined;
      return payload === undefined ? [] : [{
        id,
        kind,
        ...(interaction ? { interaction } : {}),
        payload,
        ...metadata,
      } as ChatMessageContentBlock];
    }
    if (kind === 'todo-receipt'
      || kind === 'verification'
      || kind === 'diff'
      || kind === 'subtask'
      || kind === 'background-job'
      || kind === 'artifact-ref'
      || kind === 'error') {
      return payload === undefined ? [] : [{
        id,
        kind,
        payload,
        ...metadata,
      } as ChatMessageContentBlock];
    }
    return [{
      id,
      kind: 'unknown',
      sourceKind: sourceKind || kind || 'unknown',
      payload: candidate,
      ...metadata,
    }];
  });
  return blocks.length ? blocks : undefined;
}

/**
 * Translate persisted, HTTP and WebSocket message variants into the single UI
 * contract consumed by ChatFeed. Older sessions may use `role/content`, while
 * structured assistant turns can intentionally have no prose body.
 */
export function normalizeChatMessage(value: unknown): ChatMessage | null {
  const record = asRecord(value);
  if (!record) return null;

  const agent = roleAgent(record);
  const text = firstString(record.text) ?? contentBlockText(record.content);
  const id = firstString(record.id, record.message_id)?.trim()
    || stableLegacyId(record, agent, text);
  const timestamp = firstString(record.timestamp);
  const turnId = firstString(record.turnId, record.turn_id)?.trim();
  const explicitTime = firstString(record.time);
  const time = explicitTime
    ? /^\d{4}-\d{2}-\d{2}[T ]/u.test(explicitTime.trim())
      ? formatDispatchTime(explicitTime)
      : explicitTime
    : timestamp
      ? formatDispatchTime(timestamp)
      : undefined;

  const normalized = {
    ...record,
    id,
    ...(turnId ? { turnId } : {}),
    agent,
    text,
    ...(time !== undefined ? { time } : {}),
    ...(timestamp !== undefined ? { timestamp } : {}),
  } as unknown as ChatMessage;

  const outputEvents = normalizeOutputEvents(record.outputEvents);
  const toolSteps = normalizeToolSteps(record.toolSteps, 'completed');
  const contentBlocks = normalizeContentBlocks(
    record.contentBlocks ?? record.orderedBlocks,
    id,
  );
  const skillActivation = messageSkillActivation(record, id);
  const filesChanged = normalizeStringList(record.filesChanged);
  const planCard = normalizePlanCard(record.planCard);
  const todoList = normalizeTodoItems(record.todoList);
  const questionCard = normalizeQuestionCard(record.questionCard);
  const verificationReport = normalizeVerificationReport(record.verificationReport);
  const diffSummary = normalizeDiffSummary(record.diffSummary);
  const subtaskCards = normalizeSubtaskCards(record.subtaskCards);
  const bgJob = normalizeBackgroundJob(record.bgJob);
  const structured = normalized as unknown as UnknownRecord;
  delete structured.turn_id;
  const optionalFields = {
    outputEvents,
    toolSteps,
    contentBlocks,
    skillActivation,
    filesChanged,
    planCard,
    todoList,
    questionCard,
    verificationReport,
    diffSummary,
    subtaskCards,
    bgJob,
  };
  for (const [field, fieldValue] of Object.entries(optionalFields)) {
    if (fieldValue === undefined) delete structured[field];
    else structured[field] = fieldValue;
  }
  return normalized;
}

export function normalizeChatMessages(value: unknown): ChatMessage[] {
  if (!Array.isArray(value)) return [];
  const normalized: ChatMessage[] = [];
  const indexById = new Map<string, number>();
  for (const candidate of value) {
    const message = normalizeChatMessage(candidate);
    if (!message) continue;
    const existingIndex = indexById.get(message.id);
    if (existingIndex === undefined) {
      indexById.set(message.id, normalized.length);
      normalized.push(message);
    } else {
      normalized[existingIndex] = mergeMessageFields(
        normalized[existingIndex],
        message,
      );
    }
  }
  return normalized;
}

export function createSessionRunId(restoredDraftId?: string): string {
  return restoredDraftId ?? `run_${Date.now().toString(36)}`;
}

export function createEmptyState(runId: string): ClutchState {
  return {
    run_id: runId,
    workflow_id: '',
    current_instruction: '',
    active_node_id: '',
    active_agent: '',
    status: 'idle',
    messages: [],
    terminal_logs: [],
    changed_files: [],
    runtime_notices: [],
    session_tokens: 0,
    session_cost_usd: 0,
    token_input: 0,
    token_output: 0,
  };
}

export function normalizeClutchState(
  value: unknown,
  fallbackRunId = createSessionRunId(),
): ClutchState {
  const record = asRecord(value) ?? {};
  const runId = firstString(record.run_id)?.trim() || fallbackRunId;
  const base = createEmptyState(runId);
  const normalizedPatch = normalizeClutchStatePatch(record);
  return {
    ...base,
    ...normalizedPatch,
    run_id: runId,
    workflow_id: firstString(record.workflow_id) ?? base.workflow_id,
    current_instruction:
      firstString(record.current_instruction) ?? base.current_instruction,
    active_node_id: firstString(record.active_node_id) ?? base.active_node_id,
    active_agent: firstString(record.active_agent) ?? base.active_agent,
    status: (firstString(record.status) ?? base.status) as ClutchState['status'],
    messages: normalizeChatMessages(record.messages),
    terminal_logs: keepArray<string>(record.terminal_logs)
      ?.filter((item): item is string => typeof item === 'string')
      ?? base.terminal_logs,
    changed_files: keepArray<string>(record.changed_files)
      ?.filter((item): item is string => typeof item === 'string')
      ?? base.changed_files,
  } as ClutchState;
}

export function normalizeClutchStatePatch(value: unknown): Partial<ClutchState> {
  const record = asRecord(value);
  if (!record) return {};
  const normalized = { ...record } as Partial<ClutchState>;
  if ('message_page' in record && record.message_page !== null) {
    const page = asRecord(record.message_page);
    const start = page?.start;
    if (typeof start === 'number' && Number.isSafeInteger(start) && start > 0) {
      const executions = asRecord(page?.executions);
      const ordinals = asRecord(executions?.ordinals);
      const count = executions?.count;
      normalized.message_page = { start };
      if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 && ordinals
        && Object.values(ordinals).every(n => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= count)) {
        normalized.message_page.executions = { count, ordinals: ordinals as Record<string, number> };
      }
    } else delete normalized.message_page;
  }
  if ('messages' in record) {
    if (Array.isArray(record.messages)) {
      normalized.messages = normalizeChatMessages(record.messages);
    } else {
      delete normalized.messages;
    }
  }
  if ('terminal_logs' in record) {
    if (Array.isArray(record.terminal_logs)) {
      normalized.terminal_logs = record.terminal_logs.filter(
        (item): item is string => typeof item === 'string',
      );
    } else {
      delete normalized.terminal_logs;
    }
  }
  if ('changed_files' in record) {
    const changedFiles = normalizeStringList(record.changed_files);
    if (changedFiles) normalized.changed_files = changedFiles;
    else delete normalized.changed_files;
  }
  if ('pending_tool_steps' in record) {
    const steps = normalizeToolSteps(record.pending_tool_steps);
    if (steps) normalized.pending_tool_steps = steps;
    else delete normalized.pending_tool_steps;
  }
  if ('assistant_stream' in record) {
    const stream = normalizeAssistantStream(record.assistant_stream);
    if (stream) normalized.assistant_stream = stream;
    else delete normalized.assistant_stream;
  }
  if ('agent_todos' in record) {
    const todos = normalizeTodoItems(record.agent_todos);
    if (todos) normalized.agent_todos = todos;
    else delete normalized.agent_todos;
  }
  if ('agent_goal' in record) {
    if (record.agent_goal === null) normalized.agent_goal = null;
    else {
      const goal = normalizeAgentGoal(record.agent_goal);
      if (goal) normalized.agent_goal = goal;
      else delete normalized.agent_goal;
    }
  }
  if ('question_card' in record) {
    if (record.question_card === null) normalized.question_card = null;
    else {
      const card = normalizeQuestionCard(record.question_card);
      if (card) normalized.question_card = card;
      else delete normalized.question_card;
    }
  }
  if ('pending_subtasks' in record) {
    const cards = normalizeSubtaskCards(record.pending_subtasks);
    if (cards) normalized.pending_subtasks = cards;
    else delete normalized.pending_subtasks;
  }
  if ('bg_jobs' in record) {
    const jobs = normalizeBackgroundJobs(record.bg_jobs);
    if (jobs) normalized.bg_jobs = jobs;
    else delete normalized.bg_jobs;
  }
  if ('legacy_shell_history' in record) {
    if (Array.isArray(record.legacy_shell_history)) {
      normalized.legacy_shell_history = record.legacy_shell_history
        .map(asRecord)
        .filter((item): item is Record<string, unknown> => item !== null)
        .map((item) => ({ ...item }));
    } else {
      delete normalized.legacy_shell_history;
    }
  }
  if ('foreground_shell' in record) {
    if (record.foreground_shell === null) normalized.foreground_shell = null;
    else {
      const shell = normalizeForegroundShell(record.foreground_shell);
      if (shell) normalized.foreground_shell = shell;
      else delete normalized.foreground_shell;
    }
  }
  if ('verification_report' in record) {
    if (record.verification_report === null) normalized.verification_report = null;
    else {
      const report = normalizeVerificationReport(record.verification_report);
      if (report) normalized.verification_report = report;
      else delete normalized.verification_report;
    }
  }
  if ('diff_summary' in record) {
    if (record.diff_summary === null) normalized.diff_summary = null;
    else {
      const summary = normalizeDiffSummary(record.diff_summary);
      if (summary) normalized.diff_summary = summary;
      else delete normalized.diff_summary;
    }
  }
  if ('chat_diagnostics' in record) {
    const issues = normalizeDiagnosticIssues(record.chat_diagnostics);
    if (issues) normalized.chat_diagnostics = issues;
    else delete normalized.chat_diagnostics;
  }
  if ('runtime_notices' in record) {
    const notices = normalizeRuntimeNotices(record.runtime_notices);
    if (notices) normalized.runtime_notices = notices;
    else delete normalized.runtime_notices;
  }
  if ('run_stats' in record) {
    const stats = normalizeRunStats(record.run_stats);
    if (stats) normalized.run_stats = stats;
    else delete normalized.run_stats;
  }
  return normalized;
}

export function isChatMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== 'object') return false;
  const message = value as UnknownRecord;
  return (
    typeof message.id === 'string'
    && typeof message.agent === 'string'
    && typeof message.text === 'string'
  );
}

export function createUserChatMessageHelper(text: string, avatar: string): ChatMessage {
  userMessageSequence += 1;
  return {
    id: `user_${Date.now().toString(36)}_${userMessageSequence.toString(36)}`,
    agent: 'User',
    avatar,
    time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    text: text.trim(),
  };
}

export function mergeMessageFields(
  existing: ChatMessage,
  incoming: ChatMessage,
): ChatMessage {
  const incomingEvents = incoming.outputEvents?.length
    ? incoming.outputEvents
    : undefined;
  return {
    ...existing,
    ...incoming,
    avatar: incoming.avatar || existing.avatar,
    text: incoming.text === '' && existing.text !== '' ? existing.text : incoming.text,
    rawOutput: incoming.rawOutput || existing.rawOutput,
    outputEvents: incomingEvents ?? existing.outputEvents,
    toolSteps: incoming.toolSteps ?? existing.toolSteps,
    contentBlocks: incoming.contentBlocks ?? existing.contentBlocks,
    skillActivation: incoming.skillActivation ?? existing.skillActivation,
    filesChanged: incoming.filesChanged ?? existing.filesChanged,
    planCard: incoming.planCard ?? existing.planCard,
    todoList: incoming.todoList ?? existing.todoList,
    questionCard: incoming.questionCard ?? existing.questionCard,
    verificationReport:
      incoming.verificationReport ?? existing.verificationReport,
    diffSummary: incoming.diffSummary ?? existing.diffSummary,
    subtaskCards: incoming.subtaskCards ?? existing.subtaskCards,
    bgJob: incoming.bgJob ?? existing.bgJob,
    codeHighlight: incoming.codeHighlight ?? existing.codeHighlight,
  };
}

export interface MergeChatMessagesOptions {
  pendingUserMessageId?: string | null;
}

/** D8 compaction inserts a fresh System digest while dropping old bubbles. */
export function isAuthoritativeMessageReplacement(
  existing: ChatMessage[],
  incoming: ChatMessage[],
): boolean {
  if (incoming.length >= existing.length) return false;
  const existingIds = new Set(existing.map((message) => message.id));
  if (incoming.some(isCompactionSummaryMessage)) {
    const retained = incoming.filter((message) => !isCompactionSummaryMessage(message));
    return (
      retained.length > 0
      && retained.every(
        (message) => existingIds.has(message.id)
          || (message.agent === 'User' && message.text.trim() === '/compact'),
      )
    );
  }
  return incoming.every((message) => existingIds.has(message.id));
}

export function mergeChatMessages(
  existing: ChatMessage[],
  incoming: ChatMessage[] | undefined,
  _options?: MergeChatMessagesOptions,
): ChatMessage[] {
  if (!incoming) return existing;
  if (incoming.length === 0 && existing.length > 0) return existing;

  const merged = [...existing];
  const indexById = new Map(existing.map((message, index) => [message.id, index]));
  for (const message of incoming) {
    const priorIndex = indexById.get(message.id);
    if (priorIndex !== undefined) {
      merged[priorIndex] = mergeMessageFields(merged[priorIndex], message);
      continue;
    }

    const approvalKey = legacyApprovalMergeKey(message);
    if (approvalKey) {
      const priorApprovalIndex = merged.findIndex(
        (item) => legacyApprovalMergeKey(item) === approvalKey,
      );
      if (priorApprovalIndex >= 0) {
        merged[priorApprovalIndex] = mergeMessageFields(
          merged[priorApprovalIndex],
          message,
        );
        continue;
      }
    }

    merged.push(message);
    indexById.set(message.id, merged.length - 1);
  }
  return merged;
}

export function preferRicherSessionPatch(
  preferred: ClutchState,
  patch: Partial<ClutchState>,
): Partial<ClutchState> {
  const next: Partial<ClutchState> = { ...patch };
  // The hydrated snapshot is already installed. An omitted field is unchanged,
  // not a shorter remote history. Synthesizing it here would also turn a
  // sequence-checked stream delta into an authoritative lifecycle patch.
  const preferredMessages = preferred.messages ?? [];
  const patchMessages = next.messages ?? [];
  const patchIsCompaction = (
    patchMessages.length > 0
    && patchMessages.length < preferredMessages.length
    && patchMessages.some(isCompactionSummaryMessage)
  );
  if (next.messages !== undefined && preferredMessages.length > patchMessages.length && !patchIsCompaction) {
    next.messages = preferredMessages;
    if (preferred.status === 'idle') next.status = 'idle';
  }
  const preferredHybrid = preferred.hybrid_executions ?? {};
  const patchHybrid = next.hybrid_executions ?? {};
  if (next.hybrid_executions !== undefined && Object.keys(preferredHybrid).length > Object.keys(patchHybrid).length) {
    next.hybrid_executions = { ...patchHybrid, ...preferredHybrid };
  }
  if (
    next.terminal_logs !== undefined && preferred.terminal_logs
    && preferred.terminal_logs.length > (next.terminal_logs?.length ?? 0)
  ) {
    next.terminal_logs = preferred.terminal_logs;
  }
  const preferredDispatch = preferred.dispatch_log ?? [];
  const patchDispatch = next.dispatch_log ?? [];
  if (next.dispatch_log !== undefined && preferredDispatch.length > patchDispatch.length) {
    next.dispatch_log = preferredDispatch;
  }
  const preferredLanes = preferred.pty_lanes ?? [];
  const patchLanes = next.pty_lanes ?? [];
  const preferredHasActive = preferredLanes.some((lane) => lane.status !== 'completed');
  const patchHasActive = patchLanes.some((lane) => lane.status !== 'completed');
  if (preferredDispatch.length > 0 && !preferredHasActive && patchHasActive) {
    next.pty_lanes = preferredLanes;
  } else if (next.pty_lanes !== undefined && preferredLanes.length > patchLanes.length) {
    next.pty_lanes = preferredLanes;
  }
  const preferredEdges = preferred.dispatch_edges ?? [];
  const patchEdges = next.dispatch_edges ?? [];
  if (next.dispatch_edges !== undefined && preferredEdges.length > patchEdges.length) {
    next.dispatch_edges = preferredEdges;
  }
  return next;
}

export function shouldPreserveOptimisticRun(
  current: ClutchState,
  patch: Partial<ClutchState>,
): boolean {
  if (current.status !== 'running' || patch.status !== 'idle') return false;
  if (!current.workflow_id) return false;
  const incomingMessages = patch.messages;
  if (incomingMessages?.some((message) => message.agent !== 'User')) return false;
  return current.messages.some((message) => message.agent === 'User');
}

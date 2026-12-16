import type { SkillReadProvenance, TaskNoteCapturedSource, TaskNoteDiagnostics, TaskNoteEntry, TaskNoteSourceKey, TaskNoteStatement, TaskNotesDocument } from '@yunbao/workstation-shared-types';
import { taskNoteEvidenceLabel, reviewStates, intents } from './taskNoteLabels';

/** Read-layout identity only; no new Runtime IDs or execution state. */
export const taskNoteSourceIdentity = (key: TaskNoteSourceKey) => JSON.stringify(Object.entries(key).sort(([a], [b]) => a.localeCompare(b)));
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const string = (value: unknown) => typeof value === 'string' ? value : '';
const toolData = (source: TaskNoteCapturedSource): Record<string, unknown> => {
  if (source.key.kind === 'native_message') {
    const message = object(source.data.message);
    if (message.role === 'toolResult') return { tool: message.toolName,
      status: message.isError === true ? 'failed' : message.isError === false ? 'completed' : 'unknown' };
    if (message.role === 'bashExecution') return { tool: 'run_command', status: message.cancelled === true ? 'cancelled'
      : typeof message.exitCode === 'number' ? message.exitCode === 0 ? 'completed' : 'failed' : 'unknown' };
    return {};
  }
  return source.key.kind === 'tool' ? source.data : object(source.data.tool);
};
const isSkillTool = (tool: unknown) => ['read_skill', 'load_skill'].includes(string(tool).split('__').at(-1)?.toLowerCase().replaceAll('-', '_') ?? '');
export const taskTraceIsSkillCall = (source: TaskNoteCapturedSource) => isSkillTool(toolData(source).tool);

/** Optional public metadata at the diagnostics boundary; never infer it from arguments or current files. */
export function taskTraceSkillRead(source: TaskNoteCapturedSource): SkillReadProvenance | null {
  const read = object(toolData(source).skillRead);
  if (read.source !== 'registered_skill_file' || !string(read.key) || !string(read.path) || !string(read.readAt)
      || !(read.declaredVersion === null || typeof read.declaredVersion === 'string')
      || typeof read.bodyCharacters !== 'number' || !Number.isSafeInteger(read.bodyCharacters) || read.bodyCharacters < 0) return null;
  return read as unknown as SkillReadProvenance;
}

export function taskTraceSourceLabel(source: TaskNoteCapturedSource): string {
  if (source.key.kind === 'native_user') return '用户发言';
  if (source.key.kind === 'native_interaction') return '人工回应';
  if (source.key.kind === 'native_message') {
    const message = object(source.data.message);
    if (message.role === 'assistant') return '助手内容／声明';
    if (message.role === 'compactionSummary') return '上下文压缩';
    if (message.role === 'branchSummary') return '分支摘要';
  }
  if (source.key.kind === 'message') {
    if (object(object(source.data.metadata).origin).kind === 'compaction_summary') return '上下文压缩';
    return source.data.agent === 'User' ? '用户发言' : '助手内容／声明';
  }
  const tool = toolData(source);
  return string(tool.title) || string(tool.tool) || string(source.data.kind) || (source.key.kind === 'interaction' ? '交互回执' : '来源证据');
}

const statuses: Record<string, string> = { completed: '已完成', failed: '失败', cancelled: '已取消', running: '运行中', awaiting: '等待处理', rejected: '已拒绝' };
export function taskTraceToolStatus(source: TaskNoteCapturedSource): string | null {
  if (source.key.kind !== 'tool' && source.data.kind !== 'tool' && !toolData(source).tool) return null;
  return statuses[string(toolData(source).status)] ?? '状态未知';
}

export function taskTraceToolDuration(source: TaskNoteCapturedSource): string | null {
  const timing = object(toolData(source).executionTiming);
  const ms = timing.elapsedMs;
  if (timing.measurement !== 'executor_wall' || typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return null;
  return `调用耗时 ${Number(ms.toFixed(3))} ms`;
}

interface TaskTraceCallComparison {
  id: string;
  tool: string;
  calls: TaskNoteCapturedSource[];
  variants: { parameters: string; sources: TaskNoteCapturedSource[] }[];
  unknown: TaskNoteCapturedSource[];
}

/** Compare public JSON arguments, not call identity, intent, progress or waste. */
function orderedArguments(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(orderedArguments);
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => [key, orderedArguments(item)]),
  );
  return value;
}

export function taskTraceCallComparisons(sources: TaskNoteCapturedSource[]): TaskTraceCallComparison[] {
  const groups = new Map<string, TaskTraceCallComparison>();
  // Only original scoped calls participate; disclosure blocks are aliases, not
  // another invocation. Legacy sources without a turn remain readable elsewhere.
  const calls = new Map(sources.filter(source => source.key.kind === 'tool')
    .map(source => [taskNoteSourceIdentity(source.key), source]));
  for (const source of calls.values()) {
    if (source.key.kind !== 'tool') continue;
    const tool = string(source.data.tool);
    if (!tool) continue;
    const id = JSON.stringify([source.key.run_id, tool]);
    let group = groups.get(id);
    if (!group) { group = { id, tool, calls: [], variants: [], unknown: [] }; groups.set(id, group); }
    group.calls.push(source);
    const args = source.data.arguments;
    if (!args || typeof args !== 'object' || Array.isArray(args)) { group.unknown.push(source); continue; }
    const parameters = JSON.stringify(orderedArguments(args), null, 2);
    const variant = group.variants.find(item => item.parameters === parameters);
    if (variant) variant.sources.push(source);
    else group.variants.push({ parameters, sources: [source] });
  }
  return [...groups.values()].filter(group => group.calls.length > 1);
}

export interface TaskTracePosition {
  id: string;
  source: TaskNoteCapturedSource;
  sources: TaskNoteCapturedSource[];
  relatedEntries: TaskNoteEntry[];
  recordLinks: { entry: TaskNoteEntry; label: string; statement: TaskNoteStatement; id: string }[];
  notable: boolean;
  signals: { label: string; failed: boolean; tone: 'error' | 'attention' | 'success' | 'neutral' }[];
  kind: 'user' | 'execution' | 'context';
  preview: string;
}

function entryStatements(entry: TaskNoteEntry) {
  return [
    { label: '任务背景', statement: entry.task_context },
    ...entry.requirements.map(statement => ({ label: `要求 · ${{ proposed: '待确认', confirmed: '已确认', superseded: '已被替代' }[statement.state]}`, statement })),
    ...entry.feedback.map(statement => ({ label: intents[statement.intent], statement })),
    ...entry.attempts.map(statement => ({ label: '行动与尝试', statement })),
    ...entry.evidence.map(statement => ({ label: `${taskNoteEvidenceLabel(statement)} · ${statement.scope}`, statement })),
    ...entry.reviews.flatMap((review, index) => [
      { label: `${index === entry.reviews.length - 1 ? '当前' : '历史'}记录判断 · ${reviewStates[review.state]}`, statement: review },
      ...review.remaining_questions.map(statement => ({ label: `${index === entry.reviews.length - 1 ? '当前' : '历史'}剩余疑问`, statement })),
      ...review.next_steps.map(statement => ({ label: `${index === entry.reviews.length - 1 ? '当前' : '历史'}${statement.kind === 'execute' ? '下一步执行' : '需要人决定'}`, statement })),
    ]),
  ].map((item, index) => ({ ...item, entry, id: JSON.stringify([entry.id, index]) }));
}

/** Index the bounded product response, not ClutchState or a second chat projection.
 * One position is one retained message, never a duration or a tool-call count.
 * Tool aliases only change source navigation, statistics stay server-owned.
 */
export function buildTaskNoteTrace(diagnostic: TaskNoteDiagnostics, document: TaskNotesDocument | null) {
  const unique = new Map(diagnostic.sources.map(source => [taskNoteSourceIdentity(source.key), source]));
  const positions: TaskTracePosition[] = [...unique.values()].filter(source => ['message', 'native_message', 'native_user', 'native_interaction'].includes(source.key.kind))
    .map(source => ({ id: taskNoteSourceIdentity(source.key), source, sources: [], relatedEntries: [], recordLinks: [], notable: false, signals: [], preview: source.text.split('\n')[0],
      kind: source.data.agent === 'User' ? 'user' : taskTraceSourceLabel(source) === '上下文压缩' ? 'context' : 'execution',
    }));
  const messages = new Map(positions.map(position => [position.source.key.kind === 'message' ? position.source.key.message_id : '', position]));
  const turns = new Map<string, TaskTracePosition[]>();
  const aliases = new Map<string, TaskTracePosition>();
  const calls = new Map<string, TaskTracePosition>();
  const interactions = new Map<string, Set<TaskTracePosition>>();
  const receiptId = (data: Record<string, unknown>) => {
    const payload = object(data.payload);
    const question = data.interaction === 'question' || (!data.interaction && 'questionId' in payload);
    return string(question ? payload.questionId : payload.toolCallId);
  };
  const interactionAt = (id: unknown, position: TaskTracePosition) => {
    if (!string(id)) return;
    const group = interactions.get(string(id)) ?? new Set();
    group.add(position); interactions.set(string(id), group);
  };
  for (const position of positions) {
    aliases.set(position.id, position);
    const turn = string(position.source.data.turnId);
    if (turn) turns.set(turn, [...(turns.get(turn) ?? []), position]);
    const legacy = object(position.source.data.legacy_evidence);
    interactionAt(object(legacy.plan).toolCallId, position);
    interactionAt(object(legacy.question).questionId, position);
  }
  const unplaced: TaskNoteCapturedSource[] = [];
  for (const source of unique.values()) {
    if (source.key.kind !== 'block') continue;
    const parent = messages.get(source.key.message_id);
    if (!parent) { unplaced.push(source); continue; }
    parent.sources.push(source); aliases.set(taskNoteSourceIdentity(source.key), parent);
    if (string(source.data.turnId) && string(source.data.toolStepId)) {
      calls.set(JSON.stringify([source.data.turnId, source.data.toolStepId]), parent);
    }
    if (source.data.kind === 'interaction-receipt') {
      interactionAt(receiptId(source.data), parent);
    }
  }
  for (const source of unique.values()) {
    let parent: TaskTracePosition | undefined;
    if (source.key.kind === 'tool') {
      const { turn_id: turn, tool_id: toolId } = source.key;
      parent = calls.get(JSON.stringify([turn, toolId]));
      // No fabricated association when more than one message shares this turn.
      if (!parent && turns.get(turn)?.length === 1) parent = turns.get(turn)![0];
      if (parent) {
        const block = parent.sources.findIndex(item => item.data.kind === 'tool' && item.data.toolStepId === toolId);
        if (block >= 0) parent.sources[block] = source;
        else parent.sources.push(source);
      }
    } else if (source.key.kind === 'interaction') {
      const interactionId = source.key.interaction_id;
      const candidates = interactions.get(interactionId);
      if (candidates?.size === 1) parent = [...candidates][0];
      if (parent) {
        const block = parent.sources.findIndex(item => item.data.kind === 'interaction-receipt'
          && receiptId(item.data) === interactionId);
        if (block >= 0) parent.sources[block] = source;
        else parent.sources.push(source);
      }
    } else continue;
    if (parent) aliases.set(taskNoteSourceIdentity(source.key), parent);
    else unplaced.push(source);
  }
  if (document?.run_id === diagnostic.run_id) for (const entry of document.entries) {
    const linked = new Set<TaskTracePosition>();
    for (const item of entryStatements(entry)) {
      const matches = new Set(item.statement.sources.map(ref => aliases.get(taskNoteSourceIdentity(ref.key))));
      for (const position of matches) if (position) { position.recordLinks.push(item); linked.add(position); }
    }
    for (const position of linked) position.relatedEntries.push(entry);
  }
  for (const position of positions) {
    const legacyTools = object(position.source.data.legacy_evidence).tools;
    const localSources = [position.source, ...position.sources];
    if (position.source.key.kind === 'native_message') {
      const message = object(position.source.data.message);
      const content = message.content;
      const text = typeof content === 'string' ? content : Array.isArray(content)
        ? content.map(part => object(part).type === 'text' ? string(object(part).text) : object(part).type === 'toolCall' ? string(object(part).name) : '').filter(Boolean).join(' · ') : '';
      position.preview = (text || string(message.summary) || string(message.command) || string(message.errorMessage)).split('\n')[0];
    } else if (position.source.key.kind === 'native_interaction') {
      const request = object(position.source.data.request);
      position.preview = string(object(request.data).question) || string(object(request.data).toolName) || '查看原请求与回应';
    }
    const toolNames = localSources.filter(source => taskTraceToolStatus(source) !== null).map(taskTraceSourceLabel);
    if (Array.isArray(legacyTools)) toolNames.push(...legacyTools.map(tool => string(object(tool).title) || string(object(tool).tool)));
    if (toolNames.length) position.preview = [...new Set(toolNames)].slice(0, 2).join(' · ');
    const labels = localSources.map(taskTraceToolStatus).filter((label): label is string => label !== null);
    if (Array.isArray(legacyTools)) labels.push(...legacyTools.map(tool => statuses[string(object(tool).status)] ?? '状态未知'));
    const outcomes = new Map<string, number>();
    for (const label of labels) outcomes.set(label, (outcomes.get(label) ?? 0) + 1);
    // Local graph badges describe these already de-aliased sources, not new
    // global statistics, recovery judgments or task completion percentages.
    position.signals = [...outcomes].map(([label, count]) => ({ label: `${label} ${count}`, failed: label === '失败', tone: label === '失败' ? 'error' : label === '等待处理' ? 'attention' : label === '已完成' ? 'success' : 'neutral' }));
    const measured = position.source.data.modelRequests;
    if (measured?.requests.length) position.signals.push({ label: `模型请求 ${measured.requests.length}`, failed: false, tone: 'neutral' });
    if (measured && (measured.omitted || measured.incomplete)) position.signals.push({ label: '计量有缺口', failed: false, tone: 'neutral' });
    position.notable = position.source.data.agent === 'User' || taskTraceSourceLabel(position.source) === '上下文压缩'
      || position.source.key.kind === 'native_interaction' || position.relatedEntries.length > 0 || localSources.some(source => ['失败', '已取消', '状态未知'].includes(taskTraceToolStatus(source) ?? ''))
      || (Array.isArray(legacyTools) && legacyTools.some(tool => ['failed', 'cancelled', 'unknown'].includes(string(object(tool).status) || 'unknown')));
  }
  const displayedSources = positions.flatMap(position => [position.source, ...position.sources]).concat(unplaced);
  const skills = displayedSources.filter(source => {
    const legacy = object(source.data.legacy_evidence);
    return source.data.kind === 'skill' || Boolean(legacy.skill) || taskTraceIsSkillCall(source)
      || (Array.isArray(legacy.tools) && legacy.tools.some(tool => isSkillTool(object(tool).tool)));
  });
  return { positions, unplaced, skills, toolStatistics: diagnostic.tool_statistics };
}

/** Fixed-size message-position bins; no elapsed-time axis or discarded facts. */
export function taskTraceOverview(positions: TaskTracePosition[]) {
  const count = Math.min(24, positions.length);
  return Array.from({ length: count }, (_, index) => {
    const first = Math.floor(index * positions.length / count);
    const end = Math.floor((index + 1) * positions.length / count);
    const members = positions.slice(first, end);
    const kinds = new Set(members.map(position => position.kind));
    const signals = members.flatMap(position => position.signals);
    // A visual cue for retained local evidence, never a new execution status.
    // A success must not hide a failure, a pending call or an unknown result.
    const tone = signals.some(signal => signal.tone === 'error') ? 'error'
      : signals.some(signal => signal.tone === 'attention') ? 'attention'
        : signals.length && signals.every(signal => signal.tone === 'success') ? 'success'
          : signals.length ? 'neutral' : 'accent';
    return { first, last: end - 1, id: positions[first].id, notable: members.some(position => position.notable),
      kind: kinds.size === 1 ? members[0].kind : 'mixed', tone,
    };
  });
}

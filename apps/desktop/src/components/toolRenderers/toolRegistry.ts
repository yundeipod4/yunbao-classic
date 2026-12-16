import type { QuestionCard, ToolStep } from '../../types';
import {
  canonicalToolNameForStep,
  normalizeToolName,
  parseToolStepDetail,
  toolArgumentsForStep,
  toolFocusForStep,
  toolLeafName,
  toolResultRecordForStep,
  type ParsedToolDetail,
} from '../../services/toolSemantics';
import { questionReceiptForToolStep } from './toolQuestionProjection';

export { normalizeToolName, toolArgumentsForStep } from '../../services/toolSemantics';

export type ToolFamily =
  | 'agent'
  | 'bash'
  | 'diff'
  | 'edit'
  | 'generic'
  | 'glob'
  | 'goal'
  | 'grep'
  | 'media'
  | 'plan'
  | 'question'
  | 'read'
  | 'skill'
  | 'swarm'
  | 'todo'
  | 'wait_for'
  | 'web_fetch';

/** Fixed G2 resolves a concrete renderer per tool family; no six-shell legacy route layer. */
export type ToolRouteKind = ToolFamily;

/** Fixed G2 has one ToolDisclosure primitive plus tool-owned standalone cards. */
export type ToolShellKind = 'line' | 'standalone';

/** Action target attached to the one visible tool placement. */
export type ToolDirectOpenTarget =
  | 'agent'
  | 'diff'
  | 'file'
  | 'media'
  | 'output'
  | null;

export type ToolGlyph =
  | 'bolt'
  | 'calendar-close'
  | 'calendar-schedule'
  | 'calendar-todo'
  | 'check-list'
  | 'clock'
  | 'file-plus'
  | 'file-text'
  | 'folder'
  | 'git-pull-request'
  | 'glob'
  | 'globe'
  | 'help-circle'
  | 'image'
  | 'list'
  | 'pencil'
  | 'search'
  | 'sparkles'
  | 'target'
  | 'terminal'
  | 'tree-view'
  | 'tool';

export type ToolChip =
  | { kind: 'diff'; added: number; removed: number }
  | { kind: 'label'; labelKey: string }
  | { kind: 'lines'; count: number }
  | { kind: 'progress'; done: number; total: number }
  | { kind: 'results'; count: number }
  | { kind: 'status'; text: string }
  | { kind: 'timing'; text: string };

export interface ToolFileTarget {
  path: string;
  line?: number;
}

export interface ToolArtifactTarget extends ToolFileTarget {
  kind: 'file' | 'media';
}

export type ToolMediaKind = 'image' | 'video' | 'audio';

export interface ToolMediaTarget {
  kind: ToolMediaKind;
  path: string | null;
  url: string | null;
  mimeType: string | null;
  bytes: number | null;
  dimensions: string | null;
}

export interface AgentToolMetadata {
  type: string | null;
  goal: string | null;
  prompt: string | null;
  runInBackground: boolean | null;
}

export interface ToolBashMetadata {
  command: string | null;
  cwd: string | null;
}

export interface ToolReadMetadata {
  path: string | null;
  start: number | null;
  end: number | null;
}

export interface ToolWebFetchMetadata {
  url: string | null;
}

export interface ToolSwarmMetadata {
  description: string | null;
  itemCount: number;
}

export type ToolTodoStatus = 'pending' | 'in_progress' | 'done';

export interface ToolTodoItem {
  id: string;
  title: string;
  status: ToolTodoStatus;
}

export interface ToolTodoMetadata {
  items: ToolTodoItem[];
  activeTitle: string | null;
}

export interface ToolGoalMetadata {
  objective: string | null;
  criterion: string | null;
  status: string | null;
  unit: string | null;
  value: number | null;
}

export interface ToolPlanMetadata {
  path: string | null;
  text: string | null;
  reviewState: string | null;
}

export interface ToolWaitForMetadata {
  status: string | null;
  taskId: string | null;
  finishedStatus: string | null;
  finishedDescription: string | null;
  waitedMs: number | null;
  runningCount: number | null;
}

export interface ToolStepMetadata {
  skill: { name: string; args: string; readerArgs: string } | null;
  canonicalName: string;
  semanticKey: string;
  family: ToolFamily;
  route: ToolRouteKind;
  shell: ToolShellKind;
  directOpen: ToolDirectOpenTarget;
  questionReceipt: QuestionCard | null;
  labelKey: string;
  glyph: ToolGlyph;
  arguments: Readonly<Record<string, unknown>>;
  summary: string | null;
  chip: ToolChip | null;
  fileTarget: ToolFileTarget | null;
  artifact: ToolArtifactTarget | null;
  media: ToolMediaTarget | null;
  agent: AgentToolMetadata | null;
  bash: ToolBashMetadata | null;
  read: ToolReadMetadata | null;
  todo: ToolTodoMetadata | null;
  goal: ToolGoalMetadata | null;
  plan: ToolPlanMetadata | null;
  waitFor: ToolWaitForMetadata | null;
  webFetch: ToolWebFetchMetadata | null;
  swarm: ToolSwarmMetadata | null;
  expandable: boolean;
  autoOpen: boolean;
  hidden: boolean;
}

const LABEL_KEYS: Record<string, string> = {
  agentswarm: 'Agent',
  ask_user: 'Question',
  bash: 'Run',
  diff: 'Changes',
  edit: 'Edit',
  glob: 'Find',
  goal: 'Goal',
  goal_budget: 'Set Goal Budget',
  goal_create: 'Start Goal',
  goal_get: 'Read Goal',
  goal_update: 'Update Goal',
  grep: 'Search',
  ls: 'List',
  multi_edit: 'Edit',
  media: 'Media',
  plan: 'Plan',
  read: 'Read',
  search: 'Search',
  skill: 'Skill',
  task: 'Agent',
  todo: 'Todo',
  wait_for: 'Wait',
  web_fetch: 'Fetch',
  write: 'Write',
};

const GLYPHS: Record<string, ToolGlyph> = {
  agentswarm: 'sparkles',
  ask_user: 'help-circle',
  bash: 'terminal',
  diff: 'git-pull-request',
  croncreate: 'calendar-schedule',
  crondelete: 'calendar-close',
  cronlist: 'calendar-todo',
  edit: 'pencil',
  glob: 'tree-view',
  goal: 'target',
  goal_budget: 'target',
  goal_create: 'target',
  goal_get: 'target',
  goal_update: 'target',
  grep: 'search',
  ls: 'list',
  multi_edit: 'pencil',
  media: 'image',
  plan: 'check-list',
  read: 'file-text',
  search: 'search',
  skill: 'bolt',
  task: 'sparkles',
  todo: 'check-list',
  wait_for: 'clock',
  web_fetch: 'globe',
  write: 'file-plus',
};

// Keep the full tool identity here. A third-party MCP alias with the same
// suffix does not implement the team's invocation or Context semantics.
const TEAM_TOOLS = {
  spawn_expert: { label: 'Delegate', glyph: 'sparkles' },
  continue_expert: { label: 'Continue with expert', glyph: 'sparkles' },
  wait_experts: { label: 'Wait for experts', glyph: 'clock' },
  list_agents: { label: 'List experts', glyph: 'list' },
  steer_expert: { label: 'Guide expert', glyph: 'target' },
  interrupt_expert: { label: 'Request stop', glyph: 'tool' },
} as const;

export function teamToolForStep(step: ToolStep) {
  return !step.mcpResult && (!step.result || step.result.storage === 'inline')
    && Object.hasOwn(TEAM_TOOLS, step.tool) ? step.tool as keyof typeof TEAM_TOOLS : undefined;
}

export function requestedExpertIds(args: Record<string, unknown>): string[] | undefined {
  const ids = args.invocationIds;
  return Array.isArray(ids) && ids.length && ids.every(id => typeof id === 'string' && id.trim())
    && new Set(ids).size === ids.length ? ids : undefined;
}

const SUMMARY_MAX = 80;

function cleanString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function objectRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function clip(value: string, max = SUMMARY_MAX): string {
  const trimmed = value.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

function filePath(args: Record<string, unknown>, fallback?: string): string | null {
  return cleanString(args.path)
    ?? cleanString(args.local_media_path)
    ?? cleanString(args.output_path)
    ?? cleanString(args.output)
    ?? cleanString(args.file_path)
    ?? cleanString(args.filePath)
    ?? cleanString(args.filename)
    ?? cleanString(fallback);
}

function compactUrl(value: string): string {
  try {
    const url = new URL(value);
    const firstSegment = url.pathname.split('/').filter(Boolean)[0];
    return firstSegment ? `${url.host}/${firstSegment}` : url.host;
  } catch {
    return value.replace(/^https?:\/\//, '');
  }
}

function outputLines(detail: unknown, parsed = parseToolStepDetail(detail)): string[] {
  const body = parsed.body;
  if (!body) return [];
  return body
    .split(/\r?\n/)
    .filter((line) => line.length > 0);
}

function normalizedTodoStatus(value: unknown): ToolTodoStatus {
  const status = cleanString(value)?.toLowerCase();
  if (status === 'done' || status === 'completed') return 'done';
  if (status === 'in_progress' || status === 'running' || status === 'active') {
    return 'in_progress';
  }
  return 'pending';
}

const unappliedTodoLabels: Partial<Record<ToolStep['status'], string>> = {
  failed: 'Checklist update failed',
  cancelled: 'Checklist update cancelled',
};

/** Unapplied arguments are not progress. Their result must remain readable. */
export function isTodoProgressStep(step: ToolStep): boolean {
  return canonicalToolNameForStep(step) === 'todo' && !unappliedTodoLabels[step.status];
}

/** Canonical Todo argument translation shared by row summary, chip and body. */
export function toolTodoForStep(step: ToolStep): ToolTodoMetadata | null {
  if (!isTodoProgressStep(step)) return null;
  const args = toolArgumentsForStep(step);
  const source = Array.isArray(args.todos)
    ? args.todos
    : Array.isArray(args.items)
      ? args.items
      : [];
  const items = source.flatMap((candidate, index): ToolTodoItem[] => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return [];
    const item = candidate as Record<string, unknown>;
    const title = cleanString(item.title)
      ?? cleanString(item.content)
      ?? cleanString(item.activeForm)
      ?? cleanString(item.text);
    if (!title) return [];
    return [{
      id: cleanString(item.id) ?? `${step.id}:todo:${index}`,
      title,
      status: normalizedTodoStatus(item.status),
    }];
  });
  return {
    items,
    activeTitle: items.find((item) => item.status === 'in_progress')?.title ?? null,
  };
}

/** Canonical Goal argument translation shared by row summary, chip and body. */
export function toolGoalForStep(step: ToolStep): ToolGoalMetadata | null {
  if (resolveToolFamily(step) !== 'goal') return null;
  const args = toolArgumentsForStep(step);
  return {
    objective: cleanString(args.objective)
      ?? cleanString(args.goal)
      ?? cleanString(args.title),
    criterion: cleanString(args.completionCriterion)
      ?? cleanString(args.completion_criterion),
    status: cleanString(args.status),
    unit: cleanString(args.unit),
    value: finiteNumber(args.value),
  };
}

/** Canonical Plan argument translation; review receipts stay outside this tool body. */
export function toolPlanForStep(step: ToolStep): ToolPlanMetadata | null {
  if (canonicalToolNameForStep(step) !== 'plan') return null;
  const args = toolArgumentsForStep(step);
  const review = objectRecord(args.review);
  return {
    path: cleanString(args.path)
      ?? cleanString(args.plan_path)
      ?? cleanString(args.planPath),
    text: cleanString(args.plan) ?? cleanString(args.content),
    reviewState: cleanString(review?.state)
      ?? cleanString(args.review_state)
      ?? cleanString(args.reviewState),
  };
}

export function toolBashForStep(step: ToolStep): ToolBashMetadata | null {
  if (canonicalToolNameForStep(step) !== 'bash') return null;
  const args = toolArgumentsForStep(step);
  return {
    command: cleanString(args.command)
      ?? cleanString(args.cmd)
      ?? cleanString(args.script),
    cwd: cleanString(args.cwd) ?? cleanString(args.workdir) ?? cleanString(args.directory),
  };
}

export function toolReadForStep(step: ToolStep): ToolReadMetadata | null {
  if (canonicalToolNameForStep(step) !== 'read') return null;
  const args = toolArgumentsForStep(step);
  const path = filePath(args, step.fileDiff?.path);
  const start = finiteNumber(args.offset)
    ?? finiteNumber(args.line_start)
    ?? finiteNumber(args.start_line);
  const length = finiteNumber(args.limit) ?? finiteNumber(args.length);
  const end = finiteNumber(args.line_end)
    ?? finiteNumber(args.end_line)
    ?? (start !== null && length !== null ? start + length : null);
  return { path, start, end };
}

export function toolWebFetchForStep(step: ToolStep): ToolWebFetchMetadata | null {
  if (canonicalToolNameForStep(step) !== 'web_fetch') return null;
  const args = toolArgumentsForStep(step);
  return { url: cleanString(args.url) ?? cleanString(args.uri) };
}

export function toolSearchForStep(step: ToolStep): { query: string | null; scope: string | null } | null {
  const name = canonicalToolNameForStep(step);
  if (name !== 'grep' && name !== 'search') return null;
  const args = toolArgumentsForStep(step);
  return {
    query: cleanString(args.pattern) ?? cleanString(args.query) ?? cleanString(args.regex),
    scope: cleanString(args.path) ?? cleanString(args.glob) ?? cleanString(args.include),
  };
}

/** Canonical AgentSwarm input translation; live/result projection never sees raw arguments. */
export function toolSwarmForStep(step: ToolStep): ToolSwarmMetadata | null {
  if (canonicalToolNameForStep(step) !== 'agentswarm') return null;
  const args = toolArgumentsForStep(step);
  return {
    description: cleanString(args.description)
      ?? cleanString(args.title)
      ?? cleanString(args.goal),
    itemCount: Array.isArray(args.items) ? args.items.length : 0,
  };
}

/** Fixed-G2 duration formatting for WaitFor timing chips. */
export function formatToolDuration(ms: number | null): string {
  if (ms === null || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${Math.round(seconds - minutes * 60)}s`;
}

/** Canonical WaitFor result-envelope translation; renderers never parse result JSON. */
export function toolWaitForStep(step: ToolStep): ToolWaitForMetadata | null {
  if (canonicalToolNameForStep(step) !== 'wait_for') return null;
  const args = toolArgumentsForStep(step);
  const result = toolResultRecordForStep(step);
  return {
    status: cleanString(result.status),
    taskId: cleanString(result.taskId)
      ?? cleanString(result.task_id)
      ?? cleanString(args.taskId)
      ?? cleanString(args.task_id),
    finishedStatus: cleanString(result.finishedStatus)
      ?? cleanString(result.finished_status),
    finishedDescription: cleanString(result.finishedDescription)
      ?? cleanString(result.finished_description),
    waitedMs: finiteNumber(result.waitedMs) ?? finiteNumber(result.waited_ms),
    runningCount: finiteNumber(result.runningCount) ?? finiteNumber(result.running_count),
  };
}

function mediaUrlFromMarkdown(value: unknown): string | null {
  const markdown = cleanString(value);
  if (!markdown) return null;
  return markdown.match(/!\[[^\]]*\]\(([^)]+)\)/u)?.[1]?.trim()
    ?? markdown.match(/\[(?:video|audio):\s*([^\]]+)\]/iu)?.[1]?.trim()
    ?? null;
}

function mediaKindFor(
  step: ToolStep,
  path: string | null,
  url: string | null,
  mimeType: string | null,
): ToolMediaKind {
  const source = `${mimeType ?? ''} ${path ?? ''} ${url ?? ''} ${step.tool} ${step.title}`
    .toLowerCase();
  if (/\bvideo\b|video\/|\.(?:mov|mp4|webm)(?:$|[?#])/u.test(source)) return 'video';
  if (/\baudio\b|audio\/|\.(?:mp3|ogg|wav)(?:$|[?#])/u.test(source)) return 'audio';
  return 'image';
}

/** Result-envelope adaptation for the fixed G2 MediaTool; renderers never parse tool JSON. */
export function toolMediaForStep(step: ToolStep): ToolMediaTarget | null {
  if (canonicalToolNameForStep(step) !== 'media' && !hasExplicitMediaPayload(step)) return null;
  const args = toolArgumentsForStep(step);
  const result = toolResultRecordForStep(step);
  const path = filePath(result, filePath(args) ?? undefined);
  const url = cleanString(result.url)
    ?? cleanString(result.media_url)
    ?? cleanString(result.preview_url)
    ?? cleanString(result.data_url)
    ?? mediaUrlFromMarkdown(result.preview_markdown);
  if (!path && !url) return null;
  const mimeType = cleanString(result.mime_type)
    ?? cleanString(result.mimeType)
    ?? cleanString(args.mime_type)
    ?? cleanString(args.mimeType);
  const bytes = finiteNumber(result.bytes) ?? finiteNumber(args.bytes);
  const dimensions = cleanString(result.dimensions) ?? cleanString(args.dimensions);
  return {
    kind: mediaKindFor(step, path, url, mimeType),
    path,
    url,
    mimeType,
    bytes,
    dimensions,
  };
}

function hasExplicitMediaPayload(step: ToolStep): boolean {
  const args = toolArgumentsForStep(step);
  const result = toolResultRecordForStep(step);
  const mimeType = cleanString(result.mime_type)
    ?? cleanString(result.mimeType)
    ?? cleanString(args.mime_type)
    ?? cleanString(args.mimeType);
  return Boolean(
    cleanString(result.local_media_path)
    || cleanString(args.local_media_path)
    || cleanString(result.media_url)
    || cleanString(result.preview_url)
    || cleanString(result.data_url)
    || mediaUrlFromMarkdown(result.preview_markdown)
    || (mimeType && /^(?:image|video|audio)\//u.test(mimeType)),
  );
}

export function resolveToolRouteKind(step: ToolStep): ToolRouteKind {
  return resolveToolFamily(step);
}

export function resolveToolFamily(step: ToolStep): ToolFamily {
  // A mixed MCP response is not a built-in Todo/Agent/media contract merely
  // because the remote tool happens to share that name. Keep all its material.
  if (step.mcpResult) return 'generic';
  const name = canonicalToolNameForStep(step);
  if (name === 'task') return 'agent';
  if (name === 'agentswarm') return 'swarm';
  if (name === 'todo') return 'todo';
  if (name === 'skill') return 'skill';
  if (name === 'ask_user') return 'question';
  if (name === 'plan') return 'plan';
  if (['goal', 'goal_budget', 'goal_create', 'goal_get', 'goal_update'].includes(name)) return 'goal';
  if (name === 'wait_for') return 'wait_for';
  if (name === 'media' || hasExplicitMediaPayload(step)) return 'media';
  if (name === 'bash') return 'bash';
  if (name === 'diff' || step.diffSummary) return 'diff';
  if (['edit', 'multi_edit', 'write'].includes(name)) return 'edit';
  if (name === 'read') return 'read';
  if (['grep', 'search'].includes(name)) return 'grep';
  if (['glob', 'ls'].includes(name)) return 'glob';
  if (name === 'web_fetch') return 'web_fetch';
  return 'generic';
}

function toolShellForStep(
  step: ToolStep,
  family: ToolFamily,
  media: ToolMediaTarget | null,
  questionReceipt: QuestionCard | null,
): ToolShellKind {
  if (step.verificationReport) return 'standalone';
  if (family === 'agent' || family === 'swarm') return 'standalone';
  if (family === 'media' && media && step.status === 'completed') return 'standalone';
  if (family === 'question' && questionReceipt) return 'standalone';
  return 'line';
}

function toolDirectOpenForStep(
  step: ToolStep,
  family: ToolFamily,
  media: ToolMediaTarget | null,
  questionReceipt: QuestionCard | null,
  fileTarget: ToolFileTarget | null,
): ToolDirectOpenTarget {
  if (step.verificationReport || questionReceipt) return null;
  if (family === 'media') {
    return media && step.status === 'completed' ? 'media' : null;
  }
  if (family === 'agent') return 'agent';
  if (family === 'swarm') return null;
  if (family === 'edit' || family === 'diff') return 'diff';
  if (family === 'bash') return 'output';
  if (fileTarget) return 'file';
  return null;
}

export function toolLabelKey(name: string): string {
  const canonicalName = normalizeToolName(name);
  return LABEL_KEYS[canonicalName] ?? name;
}

export function toolGlyph(name: string): ToolGlyph {
  const canonicalName = normalizeToolName(name);
  if (toolLeafName(name).replace(/[_\s-]/gu, '').toLowerCase() === 'exitplanmode') return 'file-text';
  if (canonicalName.includes('skill')) return 'bolt';
  return GLYPHS[canonicalName] ?? 'tool';
}

/** GenericTool exposes the full argument only when its header summary differs. */
export function genericToolSummary(args: Readonly<Record<string, unknown>>, full = false): string {
  const raw = JSON.stringify(args);
  return full ? raw : Object.keys(args).length ? clip(raw) : '';
}

export function toolSummary(step: ToolStep, t: (key: string) => string = key => key): string | null {
  const canonicalName = canonicalToolNameForStep(step);
  const args = toolArgumentsForStep(step);
  const fallback = cleanString(step.title);
  const teamTool = teamToolForStep(step);
  if (teamTool) {
    if (teamTool === 'wait_experts') {
      const count = requestedExpertIds(args)?.length;
      return count ? t(count === 1 ? '{count} task' : '{count} tasks').replace('{count}', String(count)) : null;
    }
    const text = cleanString(teamTool === 'steer_expert' ? args.instruction
      : teamTool === 'interrupt_expert' ? args.reason : args.task);
    return text ? clip(text) : null;
  }
  if (resolveToolFamily(step) === 'media') {
    const path = toolMediaForStep(step)?.path ?? filePath(args, step.fileDiff?.path);
    return path ? clip(path) : fallback;
  }
  if (resolveToolFamily(step) === 'diff' && step.diffSummary) {
    return cleanString(step.diffSummary.summary)
      ?? (step.diffSummary.files.length === 1
        ? '1 file'
        : `${step.diffSummary.files.length} files`);
  }

  switch (canonicalName) {
    case 'read': {
      const read = toolReadForStep(step);
      const path = read?.path;
      if (!path) return fallback;
      const start = read.start;
      const end = read.end;
      if (start !== null && end !== null) return clip(`${path}:${start}-${end}`);
      if (start !== null) return clip(`${path}:${start}`);
      return clip(path);
    }
    case 'write':
    case 'edit':
    case 'multi_edit': {
      const path = filePath(args, step.fileDiff?.path);
      return path ? clip(path) : fallback;
    }
    case 'bash': {
      const command = toolBashForStep(step)?.command;
      return command ?? fallback;
    }
    case 'grep':
    case 'search': {
      const { query: pattern, scope } = toolSearchForStep(step)!;
      if (pattern && scope) return clip(`${pattern}  in ${scope}`);
      return pattern ? clip(pattern) : fallback;
    }
    case 'glob': {
      const pattern = cleanString(args.pattern) ?? cleanString(args.glob) ?? cleanString(args.query);
      const scope = cleanString(args.path) ?? cleanString(args.cwd);
      if (pattern && scope) return clip(`${pattern}  in ${scope}`);
      return pattern ? clip(pattern) : scope ? clip(scope) : fallback;
    }
    case 'ls': {
      const directory = cleanString(args.path)
        ?? cleanString(args.dir)
        ?? cleanString(args.directory)
        ?? cleanString(args.cwd);
      return directory ? clip(directory) : fallback;
    }
    case 'web_fetch': {
      const url = toolWebFetchForStep(step)?.url;
      return url ? clip(compactUrl(url)) : fallback;
    }
    case 'task':
    case 'agentswarm':
      return [args.description, args.title, args.goal, args.prompt, args.name, args.subagent_type]
        .map(cleanString)
        .find(Boolean) ?? fallback;
    case 'ask_user':
      return [args.question, args.title, args.prompt].map(cleanString).find(Boolean) ?? fallback;
    case 'plan':
      return toolPlanForStep(step)?.reviewState ?? null;
    case 'goal':
    case 'goal_budget':
    case 'goal_create':
    case 'goal_get':
    case 'goal_update': {
      const goal = toolGoalForStep(step);
      if (goal?.status) return clip(`Status: ${goal.status}`);
      if (goal?.value !== null && goal?.unit) {
        return clip(`Budget: ${goal.value} ${goal.unit}`);
      }
      return goal?.objective
        ?? [args.title].map(cleanString).find(Boolean)
        ?? fallback;
    }
    case 'wait_for': {
      const waitFor = toolWaitForStep(step);
      if (step.status === 'running') {
        return waitFor?.taskId
          ? clip(`Waiting for task ${waitFor.taskId}…`)
          : 'Waiting for background tasks…';
      }
      if (!waitFor?.status) return waitFor?.taskId ?? fallback ?? 'Wait finished';
      if (waitFor.status === 'completed') {
        return waitFor.finishedDescription ?? waitFor.taskId ?? 'Completed';
      }
      if (waitFor.status === 'timed_out') {
        return waitFor.runningCount && waitFor.runningCount > 0
          ? `Timed out (${waitFor.runningCount} still running)`
          : 'Timed out';
      }
      if (waitFor.status === 'no_tasks') return 'No tasks to wait for';
      return waitFor.status;
    }
    case 'todo':
      return toolTodoForStep(step)?.activeTitle ?? null;
    case 'skill':
      {
        const name = [args.skill, args.name, args.key].map(cleanString).find(Boolean);
        const invocation = cleanString(args.args);
        return name ? clip(invocation ? `${name} · ${invocation}` : name) : fallback;
      }
    default:
      return genericToolSummary(args) || null;
  }
}

export function toolChip(step: ToolStep, parsed?: ParsedToolDetail): ToolChip | null {
  const canonicalName = canonicalToolNameForStep(step);
  const args = toolArgumentsForStep(step);
  const diffFiles = ['edit', 'multi_edit', 'write'].includes(canonicalName) && step.fileDiff
    ? [step.fileDiff]
    : canonicalName === 'diff' ? step.diffSummary?.files : undefined;
  if (diffFiles) {
    let added = 0;
    let removed = 0;
    for (const file of diffFiles) {
      for (const line of file.diffs ?? []) {
        if (line.type === 'addition') added += 1;
        else if (line.type === 'deletion') removed += 1;
      }
      if (!file.diffs?.length && file.patch) {
        for (const line of file.patch.split(/\r?\n/u)) {
          if (line.startsWith('+') && !line.startsWith('+++')) added += 1;
          else if (line.startsWith('-') && !line.startsWith('---')) removed += 1;
        }
      }
    }
    if (added || removed) return { kind: 'diff', added, removed };
  }
  if (canonicalName === 'write') {
    return step.status === 'completed' ? { kind: 'label', labelKey: 'Created' } : null;
  }
  if (canonicalName === 'todo') {
    const todo = toolTodoForStep(step);
    if (todo?.items.length) {
      const done = todo.items.filter((item) => item.status === 'done').length;
      return { kind: 'progress', done, total: todo.items.length };
    }
  }
  if (resolveToolFamily(step) === 'goal') {
    const status = toolGoalForStep(step)?.status;
    if (status) return { kind: 'status', text: status };
  }
  if (canonicalName === 'wait_for') {
    const timing = formatToolDuration(toolWaitForStep(step)?.waitedMs ?? null);
    if (timing) return { kind: 'timing', text: timing };
  }
  // Failure diagnostics are not file contents or search matches.
  if (step.status === 'completed') {
    const lines = outputLines(step.detail, parsed);
    if (canonicalName === 'read' && lines.length) return { kind: 'lines', count: lines.length };
    if (['grep', 'search'].includes(canonicalName) && lines.length) {
      return { kind: 'results', count: lines.length };
    }
  }
  if (canonicalName === 'bash') {
    const timing = cleanString(args.timing) ?? cleanString(args.duration);
    return timing ? { kind: 'timing', text: timing } : null;
  }
  return null;
}

export function toolFileTarget(step: ToolStep): ToolFileTarget | null {
  const canonicalName = canonicalToolNameForStep(step);
  const mediaFamily = resolveToolFamily(step) === 'media';
  if (!mediaFamily && !['read', 'edit', 'multi_edit', 'write'].includes(canonicalName)) return null;
  const args = toolArgumentsForStep(step);
  const path = mediaFamily
    ? toolMediaForStep(step)?.path ?? filePath(args, step.fileDiff?.path)
    : filePath(args, step.fileDiff?.path);
  if (!path) return null;
  if (mediaFamily || canonicalName !== 'read') return { path };
  const line = toolReadForStep(step)?.start ?? null;
  return line === null ? { path } : { path, line };
}

export function toolArtifactTarget(step: ToolStep): ToolArtifactTarget | null {
  const target = toolFileTarget(step);
  if (!target) return null;
  return {
    kind: resolveToolFamily(step) === 'media' ? 'media' : 'file',
    ...target,
  };
}

/** Stable live/sealed identity used by the projection when provider ids change. */
export function toolSemanticKeyForStep(step: ToolStep): string {
  const canonicalName = canonicalToolNameForStep(step);
  const focus = toolFocusForStep(step)
    ?? cleanString(step.title)
    ?? canonicalName;
  return `${canonicalName}:${focus.replace(/\s+/gu, ' ').trim()}`;
}

export function toolMetadataForStep(step: ToolStep, parsed?: ParsedToolDetail, t?: (key: string) => string): ToolStepMetadata {
  const canonicalName = canonicalToolNameForStep(step);
  const family = resolveToolFamily(step);
  const route = family;
  const args = toolArgumentsForStep(step);
  const isAgentFamily = family === 'agent' || family === 'swarm';
  const goal = isAgentFamily
    ? cleanString(args.description) ?? cleanString(args.title) ?? cleanString(args.goal)
    : null;
  const teamTool = teamToolForStep(step);
  const summary = toolSummary(step, t);
  const agent = isAgentFamily ? {
    type: cleanString(args.subagent_type) ?? cleanString(args.agent_type),
    goal,
    prompt: cleanString(args.prompt) ?? cleanString(args.instruction),
    runInBackground: typeof (args.run_in_background ?? args.runInBackground) === 'boolean'
      ? Boolean(args.run_in_background ?? args.runInBackground)
      : null,
  } : null;
  const bash = family === 'bash' ? toolBashForStep(step) : null;
  const read = family === 'read' ? toolReadForStep(step) : null;
  const media = family === 'media' ? toolMediaForStep(step) : null;
  const todo = family === 'todo' ? toolTodoForStep(step) : null;
  const todoIssue = family === 'todo' ? unappliedTodoLabels[step.status] : undefined;
  const goalMetadata = family === 'goal' ? toolGoalForStep(step) : null;
  const plan = family === 'plan' ? toolPlanForStep(step) : null;
  const waitFor = family === 'wait_for' ? toolWaitForStep(step) : null;
  const webFetch = family === 'web_fetch' ? toolWebFetchForStep(step) : null;
  const swarm = family === 'swarm' ? toolSwarmForStep(step) : null;
  const questionReceipt = family === 'question'
    ? questionReceiptForToolStep(step)
    : null;
  const fileTarget = toolFileTarget(step);
  const skill = family === 'skill' ? {
    name: [args.skill, args.name, args.key].map(cleanString).find(Boolean) ?? '',
    args: typeof args.args === 'string' ? args.args : '',
    // Clutch read_skill can carry path/offset/limit, unlike Kimi's invocation.
    // Keep the original reader arguments, never route them as workspace files.
    readerArgs: Object.keys(args).some(key => !['skill', 'name', 'key', 'args'].includes(key))
      ? JSON.stringify(Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'args')), null, 2) : '',
  } : null;
  const hasDetail = Boolean(cleanString(step.detail));
  const expandable = skill ? Boolean(
    skill.args || skill.readerArgs || skill.name !== (summary ?? '')
    || (parsed ?? parseToolStepDetail(step.detail)).body
  ) : family === 'generic' ? Boolean(
    (parsed ?? parseToolStepDetail(step.detail)).body
    || step.mcpResult
    || step.fileDiff
    || step.diffSummary
    || genericToolSummary(args, true) !== summary
  ) : Boolean(
    hasDetail
    || step.mcpResult
    || step.fileDiff
    || step.diffSummary
    || bash?.command
    || read?.path
    || media
    || todo?.items.length
    || goalMetadata?.objective
    || goalMetadata?.criterion
    || plan?.path
    || plan?.text
    || webFetch?.url
    || agent?.type
    || agent?.prompt
    || family === 'swarm'
    || ((family === 'grep' || family === 'glob') && summary)
  );
  return {
    skill,
    canonicalName,
    semanticKey: toolSemanticKeyForStep(step),
    family,
    route,
    shell: toolShellForStep(step, family, media, questionReceipt),
    directOpen: toolDirectOpenForStep(
      step,
      family,
      media,
      questionReceipt,
      fileTarget,
    ),
    questionReceipt,
    labelKey: todoIssue ?? (family === 'diff' && step.diffSummary
      ? step.diffSummary.title
      : teamTool ? TEAM_TOOLS[teamTool].label : LABEL_KEYS[canonicalName] ?? cleanString(step.title) ?? step.tool),
    glyph: teamTool ? TEAM_TOOLS[teamTool].glyph : canonicalName === 'plan' ? toolGlyph(step.tool)
      : GLYPHS[canonicalName] ?? (canonicalName.includes('skill') ? 'bolt' : 'tool'),
    arguments: args,
    summary,
    chip: toolChip(step, parsed),
    fileTarget,
    artifact: toolArtifactTarget(step),
    media,
    agent,
    bash,
    read,
    todo,
    goal: goalMetadata,
    plan,
    waitFor,
    webFetch,
    swarm,
    expandable,
    autoOpen: expandable && (
      step.defaultExpanded === true
      || (step.status === 'running' && family === 'swarm')
    ),
    hidden: false,
  };
}

/** Canonical registry lookup consumed by every tool presentation surface. */
export const toolRegistryEntryForStep = toolMetadataForStep;

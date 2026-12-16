import type { ToolStep, ToolStepKind } from '../types';

type ToolLike = Partial<ToolStep> & { name?: unknown };
type UnknownRecord = Record<string, unknown>;

export type ParsedToolDetail = {
  target: string | null;
  body: string | null;
  isError: boolean;
  meta: string | null;
};

const TOOL_NAME_ALIASES: Readonly<Record<string, string>> = {
  agent: 'task',
  agent_swarm: 'agentswarm',
  agent_swarm_tool: 'agentswarm',
  apply_patch: 'edit',
  ask_user_question: 'ask_user',
  askuser: 'ask_user',
  askuserquestion: 'ask_user',
  audio: 'media',
  bash_command: 'bash',
  command: 'bash',
  create_file: 'write',
  create_goal: 'goal_create',
  cron_create: 'croncreate',
  cron_delete: 'crondelete',
  cron_list: 'cronlist',
  delegate_subtask: 'task',
  diff_summary: 'diff',
  edit_file: 'edit',
  exec: 'bash',
  execute: 'bash',
  exit_plan_mode: 'plan',
  fetch: 'web_fetch',
  find: 'glob',
  generate_image: 'media',
  generate_video: 'media',
  get_file_info: 'read',
  get_goal: 'goal_get',
  git_diff: 'diff',
  goal_write: 'goal',
  image: 'media',
  image_gen: 'media',
  imagegen: 'media',
  list: 'ls',
  list_dir: 'ls',
  listdir: 'ls',
  load_skill: 'skill',
  multi_edit: 'multi_edit',
  multiedit: 'multi_edit',
  multiedits: 'multi_edit',
  plan_review: 'plan',
  propose_plan: 'plan',
  read_file: 'read',
  read_skill: 'skill',
  rg: 'grep',
  ripgrep: 'grep',
  run: 'bash',
  run_command: 'bash',
  run_terminal_cmd: 'bash',
  screenshot: 'media',
  search_replace: 'edit',
  set_goal_budget: 'goal_budget',
  shell: 'bash',
  shell_command: 'bash',
  submit_diff_summary: 'diff',
  subagent: 'task',
  todo_list: 'todo',
  todo_read: 'todo',
  todo_write: 'todo',
  todolist: 'todo',
  todoread: 'todo',
  todowrite: 'todo',
  update_goal: 'goal_update',
  update_plan: 'plan',
  url_fetch: 'web_fetch',
  urlfetch: 'web_fetch',
  video: 'media',
  view_image: 'media',
  waitfor: 'wait_for',
  web_search: 'search',
  webfetch: 'web_fetch',
  websearch: 'search',
  write_file: 'write',
};

const KNOWN_CANONICAL_NAMES = new Set([
  'agentswarm',
  'ask_user',
  'bash',
  'croncreate',
  'crondelete',
  'cronlist',
  'diff',
  'edit',
  'glob',
  'goal',
  'goal_budget',
  'goal_create',
  'goal_get',
  'goal_update',
  'grep',
  'ls',
  'media',
  'multi_edit',
  'plan',
  'read',
  'search',
  'skill',
  'task',
  'todo',
  'wait_for',
  'web_fetch',
  'write',
]);

const KIND_NAME_FALLBACK: Partial<Record<ToolStepKind, string>> = {
  edit: 'edit',
  execute: 'bash',
  fetch: 'web_fetch',
  list: 'glob',
  read: 'read',
  search: 'grep',
};

const FOCUS_KEYS = [
  'command',
  'cmd',
  'script',
  'path',
  'file_path',
  'filePath',
  'file',
  'filename',
  'url',
  'uri',
  'href',
  'query',
  'pattern',
  'q',
  'glob',
  'instruction',
  'prompt',
  'task_id',
  'taskId',
  'description',
  'objective',
] as const;

function cleanString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function record(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as UnknownRecord
    : null;
}

function compact(value: string, maxChars = 160): string {
  // Only inspect enough words for the visible prefix. Tool outputs can be
  // megabytes long; normalizing the entire body here allocates it repeatedly.
  const words = /\S+/gu;
  let text = '';
  let match: RegExpExecArray | null;
  while ((match = words.exec(value)) !== null) {
    const separator = text ? ' ' : '';
    const remaining = maxChars - text.length - separator.length;
    if (match[0].length > remaining) {
      return `${(text + separator).slice(0, maxChars)}${match[0].slice(0, Math.max(0, remaining))}…`;
    }
    text += separator + match[0];
  }
  return text;
}

export function recordFromJson(value: string): UnknownRecord | null {
  if (!value.startsWith('{')) return null;
  try {
    return record(JSON.parse(value));
  } catch {
    return null;
  }
}

function focusFromArguments(value: unknown): string | null {
  const args = record(value);
  if (!args) return null;
  for (const key of FOCUS_KEYS) {
    const candidate = cleanString(args[key]);
    if (candidate) return compact(candidate);
  }
  return null;
}

export function toolLeafName(value: unknown): string {
  const source = cleanString(value);
  if (!source) return 'tool';
  return source.split('__').at(-1)?.trim() || 'tool';
}

export function toolNameForStep(step: ToolLike): string {
  return cleanString(step.tool) || cleanString(step.name) || 'tool';
}

export function normalizeToolName(value: unknown): string {
  const canonical = toolLeafName(value)
    .replace(/([a-z\d])([A-Z])/gu, '$1_$2')
    .toLowerCase()
    .replace(/[\s-]+/gu, '_');
  return TOOL_NAME_ALIASES[canonical] ?? canonical;
}

function toolDetailEnvelope(detail: unknown, bodyLimit = 6000) {
  const source = cleanString(detail);
  const marker = source.match(/(?:^|\n)\s*──\s*(result|error)(?:\s*\(([^)]+)\))?\s*──\s*\n?/iu);
  const body = marker?.index === undefined
    ? null
    : source.slice(marker.index + marker[0].length).trim().slice(0, bodyLimit) || null;
  return { source, marker, body };
}

export function parseToolStepDetail(detail: unknown, bodyLimit = 6000): ParsedToolDetail {
  const receipt = cleanString(detail);
  const exit = receipt.match(/^exit_code=(-?\d+)(?:\n|$)/u);
  const executorError = receipt.startsWith('Error executing tool:') || receipt.startsWith('Unknown tool alias:');
  // Output may itself quote a result/error divider. The raw executor prefix
  // establishes its format before looking inside the output for UI envelopes.
  if (exit || executorError) return {
    target: null, body: receipt.slice(0, bodyLimit),
    isError: executorError || Number(exit?.[1]) !== 0, meta: null,
  };
  const { source, marker, body } = toolDetailEnvelope(detail, bodyLimit);
  if (!source) return { target: null, body: null, isError: false, meta: null };

  if (!marker || marker.index === undefined) {
    return {
      target: focusFromArguments(recordFromJson(source)) ?? compact(source),
      body: null,
      isError: /^(?:error|failed|exception)\b/iu.test(source),
      meta: null,
    };
  }

  const before = source.slice(0, marker.index).trim();
  return {
    target: focusFromArguments(recordFromJson(before)) ?? (before ? compact(before) : null),
    body,
    isError: marker[1]?.toLowerCase() === 'error'
      || /^(?:error|failed|exception)\b/iu.test(body ?? ''),
    meta: cleanString(marker[2]) || null,
  };
}

/** Execute receipts historically stored the output directly, without a marker.
 * Only retained, finished Shell receipts establish that unmarked text is output. */
export function parseToolResultForStep(step: ToolLike, bodyLimit = 6000): ParsedToolDetail {
  const parsed = parseToolStepDetail(step.detail, bodyLimit);
  if (step.result?.status === 'withheld') return { ...parsed, body: null };
  if (!parsed.body && step.result && (step.status === 'completed' || step.status === 'failed')
    && normalizeToolName(toolNameForStep(step)) === 'bash'
    && !toolDetailEnvelope(step.detail).marker) {
    return { ...parsed, target: null, body: cleanString(step.detail).slice(0, bodyLimit) || null, isError: step.status === 'failed' };
  }
  return parsed;
}

export function toolArgumentsForStep(step: ToolLike): UnknownRecord {
  const explicit = record(step.arguments);
  if (explicit && Object.keys(explicit).length) return explicit;

  const source = cleanString(step.detail);
  if (!source) return {};
  const markerIndex = source.search(/(?:^|\n)\s*──\s*(?:result|error)/iu);
  const candidate = markerIndex >= 0 ? source.slice(0, markerIndex).trim() : source;
  return recordFromJson(candidate) ?? {};
}

export function toolResultRecordForStep(step: ToolLike, bodyLimit?: number): UnknownRecord {
  // Family routing needs only the result; do not normalize an unused focus
  // for every historical tool on every projection pass.
  const { body } = toolDetailEnvelope(step.detail, bodyLimit);
  return body ? recordFromJson(body) ?? {} : {};
}

export function toolFocusForStep(step: ToolLike): string | null {
  return focusFromArguments(toolArgumentsForStep(step))
    ?? parseToolStepDetail(step.detail).target;
}

export function toolKindForStep(step: ToolLike): ToolStepKind {
  const explicit = cleanString(step.kind);
  if (['read', 'fetch', 'search', 'list', 'edit', 'execute'].includes(explicit)) {
    return explicit as ToolStepKind;
  }

  const canonical = normalizeToolName(toolNameForStep(step));
  if (canonical === 'read') return 'read';
  if (canonical === 'web_fetch') return 'fetch';
  if (canonical === 'grep' || canonical === 'search') return 'search';
  if (canonical === 'glob' || canonical === 'ls') return 'list';
  if (canonical === 'edit' || canonical === 'multi_edit' || canonical === 'write') return 'edit';
  if (canonical === 'bash') return 'execute';

  if (/(?:^|_)(?:read|open|view)(?:_|$)|read_file/u.test(canonical)) return 'read';
  if (/(?:web_)?fetch|browser|download|url_open/u.test(canonical)) return 'fetch';
  if (/search|grep|find|query/u.test(canonical)) return 'search';
  if (/list|glob|tree|directory|dir/u.test(canonical)) return 'list';
  if (/patch|edit|write|create|delete|move|rename/u.test(canonical)) return 'edit';
  if (/shell|terminal|command|exec|run_/u.test(canonical)) return 'execute';
  return 'other';
}

export function canonicalToolNameForStep(step: ToolLike): string {
  const canonical = normalizeToolName(toolNameForStep(step));
  if (KNOWN_CANONICAL_NAMES.has(canonical)) return canonical;

  const kindFallback = KIND_NAME_FALLBACK[toolKindForStep(step)];
  if (kindFallback) return kindFallback;

  const args = toolArgumentsForStep(step);
  if (cleanString(args.command) || cleanString(args.cmd) || cleanString(args.script)) {
    return 'bash';
  }
  return canonical || 'tool';
}

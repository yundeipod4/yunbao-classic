import type { SubtaskCard, ToolStepStatus } from '../../types';

export type SwarmPhase = 'completed' | 'working' | 'suspended' | 'queued' | 'failed' | 'stopped' | 'cancelled';

export interface SwarmResultSubagent {
  outcome: string;
  item?: string;
  agentId?: string;
  mode?: string;
  state?: string;
  body: string;
}

export interface SwarmToolResult {
  summary: string;
  completed: number;
  failed: number;
  aborted: number;
  total: number;
  subagents: SwarmResultSubagent[];
  resumeHint?: string;
}

export interface SwarmCardRow {
  id: string;
  name: string;
  activity: string;
  phase: SwarmPhase;
  body: string;
}

export interface SwarmToolProjection {
  rows: SwarmCardRow[];
  total: number;
  done: number;
  inProgress: number;
  completed: number;
  working: number;
  suspended: number;
  queued: number;
  failed: number;
  hasResult: boolean;
  stopped: number;
  cancelled: number;
  fallbackOutput: string;
}

const SUMMARY_RE = /<summary>([\s\S]*?)<\/summary>/u;
const RESUME_HINT_RE = /<resume_hint>([\s\S]*?)<\/resume_hint>/u;
const TOKEN_RE = /<subagent\b([^>]*)>|<\/subagent>/gu;
const SUBAGENT_CLOSE = '</subagent>';
const COUNT_RE = /(completed|failed|aborted):\s*(\d+)/gu;
const ATTR_RE = /([a-z_]+)="([^"]*)"/gu;

function unescapeAttribute(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

function parseAttributes(source: string): Record<string, string> {
  const result: Record<string, string> = {};
  ATTR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTR_RE.exec(source)) !== null) {
    result[match[1] ?? ''] = unescapeAttribute(match[2] ?? '');
  }
  return result;
}

function parseCounts(summary: string): Pick<SwarmToolResult, 'completed' | 'failed' | 'aborted'> {
  const counts = { completed: 0, failed: 0, aborted: 0 };
  COUNT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = COUNT_RE.exec(summary)) !== null) {
    const key = match[1] as keyof typeof counts;
    counts[key] = Number(match[2]);
  }
  return counts;
}

type RowFrame = { attributes: string; bodyStart: number };

function parseSubagent(attributes: string, body: string): SwarmResultSubagent {
  const parsed = parseAttributes(attributes);
  return {
    outcome: parsed.outcome ?? 'completed',
    ...(parsed.item ? { item: parsed.item } : {}),
    ...(parsed.agent_id ? { agentId: parsed.agent_id } : {}),
    ...(parsed.mode ? { mode: parsed.mode } : {}),
    ...(parsed.state ? { state: parsed.state } : {}),
    body: body.trim(),
  };
}

function parseSubagents(source: string): SwarmResultSubagent[] {
  const subagents: SwarmResultSubagent[] = [];
  const stack: Array<RowFrame | null> = [];
  TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(source)) !== null) {
    if (match[0] === SUBAGENT_CLOSE) {
      if (!stack.length) continue;
      const frame = stack.pop();
      if (frame && stack.length === 0) {
        subagents.push(parseSubagent(
          frame.attributes,
          source.slice(frame.bodyStart, match.index),
        ));
      }
    } else if (stack.length === 0) {
      stack.push({ attributes: match[1] ?? '', bodyStart: TOKEN_RE.lastIndex });
    } else {
      stack.push(null);
    }
  }
  return subagents;
}

/** Exact fixed-G2 defensive parser for the AgentSwarm result envelope. */
export function parseSwarmToolResult(source: string | null | undefined): SwarmToolResult | null {
  if (!source?.includes('<agent_swarm_result>')) return null;
  const summary = SUMMARY_RE.exec(source)?.[1]?.trim() ?? '';
  const counts = parseCounts(summary);
  const subagents = parseSubagents(source);
  const totalFromSummary = counts.completed + counts.failed + counts.aborted;
  const resumeHint = RESUME_HINT_RE.exec(source)?.[1]?.trim();
  return {
    summary,
    ...counts,
    total: totalFromSummary || subagents.length,
    subagents,
    ...(resumeHint ? { resumeHint } : {}),
  };
}

function lastNonEmptyLine(value: string | undefined): string {
  if (!value) return '';
  return value.split('\n').map((line) => line.trimEnd()).filter(Boolean).at(-1) ?? '';
}

function livePhase(status: SubtaskCard['status']): SwarmPhase {
  if (status === 'done') return 'completed';
  if (status === 'failed') return 'failed';
  if (status === 'queued' || status === 'stopped' || status === 'cancelled') return status;
  if (status === 'waiting') return 'suspended';
  return 'working';
}

function resultPhase(outcome: string, state: string | undefined): SwarmPhase {
  if (outcome === 'completed') return 'completed';
  if (outcome === 'failed' || outcome === 'aborted') return 'failed';
  if (state === 'not_started' || state === 'queued') return 'queued';
  if (state === 'suspended') return 'suspended';
  return 'working';
}

function liveRow(member: SubtaskCard): SwarmCardRow {
  const activity = member.currentStep
    || lastNonEmptyLine(member.summary)
    || member.goal
    || '';
  return {
    id: member.id,
    name: member.title,
    activity,
    phase: livePhase(member.status),
    body: [...new Set([member.error, member.summary].filter(Boolean))].join('\n\n')
      || member.currentStep || member.goal || '',
  };
}

function resultRow(subagent: SwarmResultSubagent, index: number): SwarmCardRow {
  return {
    id: subagent.agentId ?? subagent.item ?? `result-${index}`,
    name: subagent.item ?? `subagent ${index + 1}`,
    activity: subagent.body.split('\n')[0] ?? '',
    phase: resultPhase(subagent.outcome, subagent.state),
    body: subagent.body,
  };
}

function memberCoversResult(member: SubtaskCard, subagent: SwarmResultSubagent): boolean {
  if (subagent.agentId && member.id === subagent.agentId) return true;
  return Boolean(subagent.item && member.title.includes(subagent.item));
}

function buildRows(
  members: readonly SubtaskCard[],
  result: SwarmToolResult | null,
): SwarmCardRow[] {
  const memberRows = members.map(liveRow);
  if (!result) return memberRows;
  const uncovered = result.subagents
    .filter((subagent) => (
      (subagent.outcome === 'aborted' || subagent.state === 'not_started')
      && !members.some((member) => memberCoversResult(member, subagent))
    ))
    .map(resultRow);
  return memberRows.length
    ? [...memberRows, ...uncovered]
    : result.subagents.map(resultRow);
}

/** One live+sealed phase projection consumed by both Swarm header and body. */
export function projectSwarmTool({
  status,
  itemCount,
  output,
  members = [],
}: {
  status: ToolStepStatus;
  itemCount: number;
  output: string | null;
  members?: readonly SubtaskCard[];
}): SwarmToolProjection {
  const result = parseSwarmToolResult(output);
  const rows = buildRows(members, result);
  const counts = {
    completed: rows.filter((row) => row.phase === 'completed').length,
    working: rows.filter((row) => row.phase === 'working').length,
    suspended: rows.filter((row) => row.phase === 'suspended').length,
    queued: rows.filter((row) => row.phase === 'queued').length,
    failed: rows.filter((row) => row.phase === 'failed').length,
    stopped: rows.filter((row) => row.phase === 'stopped').length,
    cancelled: rows.filter((row) => row.phase === 'cancelled').length,
  };
  const total = rows.length || result?.total || itemCount;
  return {
    rows,
    total,
    done: counts.completed + counts.failed + counts.stopped + counts.cancelled,
    inProgress: counts.working + counts.suspended + counts.queued,
    ...counts,
    hasResult: Boolean(result),
    fallbackOutput: !rows.length && !result && status !== 'running' ? output?.trim() ?? '' : '',
  };
}

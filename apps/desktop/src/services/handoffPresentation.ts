import type { HandoffSection } from './handoffSections';
import type { TaskNoteMaterial } from '../types';
import { parseHandoffSections } from './handoffSections';
import type { SessionRecord } from './runApi';
import { sessionDisplayTitle } from './sessionDisplayTitle';
import { flattenTaskSessionTree, type TaskSessionNode } from './taskSessionTree';

const HANDOFF_SECTION_LABELS: Record<string, string> = {
  goal_and_requirements: '任务目标与要求',
  plan: '任务计划',
  progress: '进度',
  engineering: '工程上下文',
  conclusions: '关键结论',
  cautions: '注意事项',
};

/** The editor preserves the existing package; display-only projection must never
 * be used as the confirmation payload. Empty edits deliberately clear a section. */
export function handoffEditorSections(text: string, rawPackage?: string): HandoffSection[] {
  if (!rawPackage) return parseHandoffSummarySections(text);
  const pkg = JSON.parse(rawPackage) as { summary: Record<string, string> };
  return Object.entries(HANDOFF_SECTION_LABELS).map(([key, title]) => ({ title, body: pkg.summary[key] || '' }));
}

export function manualHandoffPackage(runId: string, material?: TaskNoteMaterial): string {
  return JSON.stringify({ id: crypto.randomUUID(), created_at: Date.now() / 1000,
    source: { kind: 'chat', run_id: runId }, summary: {},
    refs: material ? { task_note_materials: [material] } : {}, chain: {} });
}

export function serializeHandoffDraft(sections: readonly HandoffSection[], rawPackage?: string): string {
  if (!rawPackage) return serializeHandoffSummarySections(sections);
  const pkg = JSON.parse(rawPackage) as { summary: Record<string, string> };
  pkg.summary = Object.fromEntries(Object.keys(HANDOFF_SECTION_LABELS).map((key, index) => [key, sections[index]?.body.trim() || '']));
  return JSON.stringify(pkg);
}

export type HandoffRelation = TaskSessionNode['relation'];
export type HandoffStatus = 'running' | 'suspended' | 'idle';

export interface HandoffSummaryPresentation {
  preview: string;
  full: string;
}

export interface HandoffSessionPresentation {
  runId: string;
  segment: number;
  segmentIndex: string;
  title: string;
  elapsedLabel: string;
  relation: HandoffRelation;
  relationLabel: '起点' | '交接' | '分支';
  status: HandoffStatus;
  statusLabel: string;
  summaryPreview: string;
  summaryFull: string;
  current: boolean;
  selected: boolean;
  frozen: boolean;
}

export interface HandoffDetailPresentation {
  items: HandoffSessionPresentation[];
  selected: HandoffSessionPresentation | null;
  handoffCount: number;
  headerSubtitle: string;
  countLabel: string;
}

/**
 * Runtime bracket anchors remain authoritative. Markdown headings inside a
 * section are content, not presentation cards.
 */
export function parseHandoffSummarySections(content: string): HandoffSection[] {
  const raw = content.trim();
  if (!raw) return [];
  if (!raw.includes('【')) return parseHandoffSections(raw).sections;
  const anchor = /【([^】]{1,60})】/g;
  const matches = [...raw.matchAll(anchor)];
  if (matches.length === 0) return parseHandoffSections(raw).sections;
  return matches.map((match, index) => {
    const title = match[1].trim();
    const start = (match.index ?? 0) + match[0].length;
    const end = index + 1 < matches.length
      ? (matches[index + 1].index ?? raw.length)
      : raw.length;
    return {
      title,
      body: raw.slice(start, end).trim(),
    };
  });
}

/** Preserve the backend handoff text contract while keeping serialization out
 * of the visible Dialog component. */
export function serializeHandoffSummarySections(sections: readonly HandoffSection[]): string {
  return sections
    .filter((section) => section.body.trim())
    .map((section) => `【${section.title}】${section.body.trim()}`)
    .join('\n');
}

export function projectSerializedHandoffSummary(raw?: string): HandoffSummaryPresentation {
  const text = raw?.trim() ?? '';
  if (!text) return { preview: '', full: '' };
  try {
    const parsed = JSON.parse(text) as { summary?: Record<string, unknown> };
    const summary = parsed?.summary;
    if (!summary || typeof summary !== 'object') return { preview: text, full: text };
    const blocks = Object.entries(HANDOFF_SECTION_LABELS)
      .map(([key, label]) => {
        const value = typeof summary[key] === 'string' ? summary[key].trim() : '';
        return value ? `【${label}】\n${value}` : '';
      })
      .filter(Boolean);
    const previewKeys = ['progress', 'goal_and_requirements', 'conclusions', 'plan'];
    const preview = previewKeys
      .map((key) => typeof summary[key] === 'string' ? summary[key].trim() : '')
      .find(Boolean) ?? blocks[0] ?? '';
    return { preview, full: blocks.join('\n\n') || text };
  } catch {
    return { preview: text, full: text };
  }
}

function elapsedLabel(startedAt: string | undefined, nowMs: number): string {
  const started = Date.parse(startedAt ?? '');
  if (!Number.isFinite(started)) return '';
  const minutes = Math.max(1, Math.floor((nowMs - started) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / (24 * 60))}d`;
}

function fallbackSummary(node: TaskSessionNode): string {
  if (node.relation === 'root') return '任务起点，保留最初目标与完整上下文。';
  return '已接续上游任务，尚未生成额外交接摘要。';
}

function relationLabel(relation: HandoffRelation): HandoffSessionPresentation['relationLabel'] {
  if (relation === 'branch') return '分支';
  if (relation === 'handoff') return '交接';
  return '起点';
}

export function projectHandoffDetail({
  sessions,
  currentRunId,
  inspectedRunId,
  nowMs = Date.now(),
}: {
  sessions: readonly SessionRecord[];
  currentRunId: string;
  inspectedRunId: string;
  nowMs?: number;
}): HandoffDetailPresentation {
  const nodes = flattenTaskSessionTree([...sessions]);
  const selectedRunId = nodes.some((node) => node.session.run_id === inspectedRunId)
    ? inspectedRunId
    : nodes[0]?.session.run_id ?? '';
  const items = nodes.map((node, index): HandoffSessionPresentation => {
    const session = node.session;
    const summary = projectSerializedHandoffSummary(session.handoff_summary);
    const current = session.run_id === currentRunId;
    const frozen = Boolean(session.frozen);
    const relation = node.relation;
    return {
      runId: session.run_id,
      segment: session.segment ?? index + 1,
      segmentIndex: String(session.segment ?? index + 1).padStart(2, '0'),
      title: sessionDisplayTitle(session),
      elapsedLabel: elapsedLabel(session.started_at, nowMs),
      relation,
      relationLabel: relationLabel(relation),
      status: current ? 'running' : frozen ? 'suspended' : 'idle',
      statusLabel: current
        ? '当前会话'
        : frozen
          ? '已冻结'
          : relation === 'branch'
            ? '分支'
            : relation === 'root'
              ? '起点'
              : '已接续',
      summaryPreview: summary.preview || fallbackSummary(node),
      summaryFull: summary.full,
      current,
      selected: session.run_id === selectedRunId,
      frozen,
    };
  });
  const selected = items.find((item) => item.selected) ?? null;
  const handoffCount = Math.max(0, sessions.length - 1);
  return {
    items,
    selected,
    handoffCount,
    headerSubtitle: handoffCount > 0
      ? `已交接 ${handoffCount} 次 · ${sessions.length} 个会话`
      : '尚未交接 · 从第一棒开始',
    countLabel: `${Math.max(1, sessions.length)} 棒`,
  };
}

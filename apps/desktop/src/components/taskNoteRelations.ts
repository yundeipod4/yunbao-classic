import type { TaskNoteCapturedSource, TaskNoteCollection, TaskNoteEntry, TaskNoteEvolution, TaskNoteEvolutionNode, TaskNoteEvolutionPosition, TaskNoteEvolutionReport, TaskNoteKeyDocument, TaskNoteRequirement, TaskNoteRequirementRef, TaskNoteSourceRef, TaskNotesDocument } from '@yunbao/workstation-shared-types';
import { taskNoteSourceIdentity } from './taskNoteTrace';

export const taskNoteStatusLabels: Record<TaskNoteEvolutionReport['status'], string> = {
  unknown: '状态未知', running: '推进中', awaiting: '待核验／决定', blocked: '阻塞／失败未解',
  verified: '范围内已核验', deferred: '已延期', cancelled: '已取消',
};

/** Current-report shortcuts by default; cumulative execution reads retained history. */
export function taskNoteNodeChatSources(node: TaskNoteEvolutionNode, runId: string, scope: 'latest' | 'history' = 'latest'): { label: string; source: TaskNoteSourceRef }[] {
  const reports = scope === 'history' ? node.reports : node.reports.slice(-1);
  const seen = new Set<string>();
  const result: { label: string; source: TaskNoteSourceRef }[] = [];
  for (const report of reports) for (const [label, statement] of [
    ['用户指示', report?.instruction], ['归属更正', report?.structure?.reason],
    ['助手选择', report?.choice], ['结果', report?.result], ['本段概述', report?.summary],
  ] as const) for (const source of statement?.sources ?? []) {
    const key = source.key;
    if (!(key.kind === 'message' || key.kind === 'block' || key.kind === 'tool' || key.kind === 'interaction') || key.run_id !== runId) continue;
    const identity = taskNoteSourceIdentity(key);
    if (seen.has(identity)) continue;
    seen.add(identity); result.push({ label, source });
  }
  return result;
}

/** Replay saved, server-validated corrections. No new graph state or source mutation. */
export function projectTaskNoteEvolution(evolution: TaskNoteEvolution): TaskNoteEvolution {
  if (!evolution.nodes.some(node => node.reports.some(report => report.structure))) return evolution;
  const events = new Map<number, { node: TaskNoteEvolution['nodes'][number]; report: TaskNoteEvolution['nodes'][number]['reports'][number] }[]>();
  for (const node of evolution.nodes) for (const report of node.reports) {
    const group = events.get(report.created_revision) ?? [];
    group.push({ node, report });
    events.set(report.created_revision, group);
  }
  const nodes = new Map<string, TaskNoteEvolution['nodes'][number]>();
  let mainline: string[] = [];
  for (const [, reports] of [...events].sort(([a], [b]) => a - b)) {
    for (const { node } of reports) if (!nodes.has(node.id)) {
      nodes.set(node.id, node);
      if (node.kind !== 'branch') {
        const anchor = evolution.mainline.slice(evolution.mainline.indexOf(node.id) + 1).find(id => mainline.includes(id));
        mainline.splice(anchor ? mainline.indexOf(anchor) : mainline.length, 0, node.id);
      }
    }
    const corrections = reports.filter(item => item.report.structure);
    const changed = new Set(corrections.map(item => item.node.id));
    mainline = mainline.filter(id => !changed.has(id));
    const pending: { id: string; position: TaskNoteEvolutionPosition }[] = [];
    for (const { node, report } of corrections) {
      const position = report.structure!.corrected;
      nodes.set(node.id, { ...nodes.get(node.id)!, kind: position.kind, origin_node_id: position.origin_node_id });
      if (position.kind !== 'branch') pending.push({ id: node.id, position });
    }
    while (pending.length) {
      const ready = pending.findIndex(({ position }) => {
        if (position.after_node_id !== null && !mainline.includes(position.after_node_id)
          || position.before_node_id !== null && !mainline.includes(position.before_node_id)) return false;
        const index = position.after_node_id ? mainline.indexOf(position.after_node_id) + 1 : 0;
        return (mainline[index] ?? null) === position.before_node_id;
      });
      if (ready === -1) throw new Error('已保存的主线更正位置无效，请核对来源记录。');
      const [{ id, position }] = pending.splice(ready, 1);
      mainline.splice(position.after_node_id ? mainline.indexOf(position.after_node_id) + 1 : 0, 0, id);
    }
  }
  return { ...evolution, mainline, nodes: evolution.nodes.map(node => nodes.get(node.id)!) };
}

/** Readable positions for the reader and fixed material; internal IDs never become a form. */
export function taskNoteEvolutionPositionLabel(position: TaskNoteEvolutionPosition, nodes: TaskNoteEvolution['nodes']): string {
  const title = (id: string) => nodes.find(node => node.id === id)?.title ?? '关联阶段缺失，待核对';
  if (position.kind === 'branch') return `从「${title(position.origin_node_id!)}」分出`;
  const after = position.after_node_id ? `「${title(position.after_node_id)}」之后` : '主线起点';
  const before = position.before_node_id ? `「${title(position.before_node_id)}」之前` : '主线末端';
  return `${after}、${before}`;
}

/** References into the existing reader, not another relationship store. */
export interface TaskNoteRelationContext {
  entries: TaskNoteEntry[];
  source?: { kind: 'entry'; run_id: string; document_id: string; revision: number } | { kind: 'artifact'; artifact_id: string };
}

export interface TaskNoteAgreementItem { entry_id: string; requirement: TaskNoteRequirement }
interface TaskNoteAcceptanceProgress { completed: number | null; total: number | null; percent: number | null; pending: string; reason: string; cancelled: number }
const requirementIdentity = (ref: TaskNoteRequirementRef) => JSON.stringify([ref.entry_id, ref.requirement_id]);
const requirementVersion = (ref: TaskNoteRequirementRef) => JSON.stringify([ref.entry_id, ref.requirement_id, ref.revision]);
const itemRef = (item: TaskNoteAgreementItem): TaskNoteRequirementRef | null => item.requirement.id && item.requirement.revision
  ? { entry_id: item.entry_id, requirement_id: item.requirement.id, revision: item.requirement.revision } : null;

/** Pure projection of saved facts. No Todo inference, extra persistence or latest-summary override. */
export function taskNoteAgreements(document: TaskNotesDocument) {
  const history: TaskNoteAgreementItem[] = [];
  const current = new Map<string, TaskNoteAgreementItem>();
  for (const entry of document.entries) entry.requirements.forEach((requirement, index) => {
    const item = { entry_id: entry.id, requirement };
    history.push(item);
    const ref = itemRef(item);
    current.set(ref ? requirementIdentity(ref) : JSON.stringify([entry.id, 'legacy', index]), item);
  });
  const superseded = new Set<string>();
  // Cancelling a replacement does not silently restore the retired agreement.
  for (const item of history) if (item.requirement.state === 'confirmed' && item.requirement.replaces) {
    const target = current.get(requirementIdentity(item.requirement.replaces));
    // A stale target does not secretly deactivate its later revision.
    if (target?.requirement.revision === item.requirement.replaces.revision) superseded.add(requirementIdentity(item.requirement.replaces));
  }
  const active = [...current.entries()].filter(([id, item]) => !superseded.has(id) && item.requirement.state === 'confirmed').map(([, item]) => item);
  const task = active.filter(item => item.requirement.applicability?.kind === 'task');
  const goals = task.filter(item => item.requirement.purpose === 'goal');
  const constraints = task.filter(item => item.requirement.purpose === 'constraint');
  const local = active.filter(item => ['stage', 'condition'].includes(item.requirement.applicability?.kind ?? ''));
  const unknown = active.filter(item => !item.requirement.purpose || !item.requirement.applicability || item.requirement.applicability.kind === 'unknown');
  const proposed = [...current.values()].filter(item => item.requirement.state === 'proposed');
  const acceptance = [...(document.evolution?.summaries ?? [])].reverse().find(summary => summary.acceptance)?.acceptance;
  const unknownProgress = (reason: string): TaskNoteAcceptanceProgress => ({ completed: null, total: null, percent: null, pending: '', reason, cancelled: 0 });
  let progress = unknownProgress('尚未确认完整验收清单；先看已记录阶段和缺口。');
  let acceptanceItems: Array<TaskNoteAgreementItem & { verified: boolean }> = [];
  if (acceptance) {
    const goalVersions = new Set(goals.flatMap(item => { const ref = itemRef(item); return ref ? [requirementVersion(ref)] : []; }));
    const scopeGoals = new Set(acceptance.goal_refs.map(requirementVersion));
    const goalMatches = goals.length > 0 && goalVersions.size === scopeGoals.size && [...goalVersions].every(ref => scopeGoals.has(ref));
    const items = acceptance.requirement_refs.map(ref => ({ ref, item: current.get(requirementIdentity(ref)) }));
    const cancelled = items.filter(({ item }) => item?.requirement.state === 'superseded' && item.requirement.change_reason);
    const effective = items.filter(value => !cancelled.includes(value));
    const knownScope = effective.length > 0 && effective.every(({ ref, item }) => item && item.requirement.state === 'confirmed'
      && item.requirement.purpose === 'acceptance' && item.requirement.applicability?.kind === 'task'
      && item.requirement.revision === ref.revision && !superseded.has(requirementIdentity(ref)));
    const scopeVersions = new Set(effective.map(({ ref }) => requirementVersion(ref)));
    const additions = [...current.values()].some(item => {
      const ref = itemRef(item);
      return item.requirement.purpose === 'acceptance' && item.requirement.state !== 'superseded'
        && (!ref || !superseded.has(requirementIdentity(ref)) && !scopeVersions.has(requirementVersion(ref)));
    });
    if (!goalMatches || !knownScope || additions) progress = unknownProgress('目标或验收范围已变化，需重新核对完整清单；不沿用旧完成率。');
    else {
      const reviews = new Map<string, { entry: TaskNoteEntry; review: TaskNoteEntry['reviews'][number]; owners: Set<string> }>();
      for (const entry of document.entries) for (const review of entry.reviews) if (review.requirement_ref) {
        const key = requirementVersion(review.requirement_ref);
        reviews.set(key, { entry, review, owners: new Set([...(reviews.get(key)?.owners ?? []), entry.id]) });
      }
      const checked = ({ ref }: typeof effective[number]) => {
        const latest = reviews.get(requirementVersion(ref));
        return latest?.owners.size === 1 && latest.review.state === 'resolved' && !latest.review.remaining_questions.length && latest.review.evidence_ids.some(id => {
          const proof = latest.entry.evidence.find(item => item.id === id);
          return proof?.outcome === 'passed' && ['tool_result', 'human_check'].includes(proof.kind);
        });
      };
      acceptanceItems = effective.map(value => ({ ...value.item!, verified: checked(value) }));
      const completed = effective.filter(checked).length;
      progress = { completed, total: effective.length, percent: Math.round(completed / effective.length * 100),
        pending: effective.filter(item => !checked(item)).map(({ item }) => item!.requirement.text).join('；'),
        reason: '按已确认验收项等权计算，不代表工时完成率。', cancelled: cancelled.length };
      if (effective.some(({ ref }) => (reviews.get(requirementVersion(ref))?.owners.size ?? 0) > 1)) {
        progress = unknownProgress('同一验收项有多处核对记录，先确认当前结论；不按事项顺序猜测。');
      }
    }
  }
  return { goals, constraints, local, unknown, proposed, history, progress, active, acceptanceItems };
}

interface TaskNoteKeyDocumentRevision { value: TaskNoteKeyDocument; revision: number; recorded_at: string }

/** Latest sourced explanation per recorded location; omissions are not deletions. */
export function taskNoteKeyDocuments(document: TaskNotesDocument, agreements = taskNoteAgreements(document)) {
  const groups = new Map<string, TaskNoteKeyDocumentRevision[]>();
  for (const summary of document.evolution?.summaries ?? []) for (const value of summary.documents ?? []) {
    groups.set(value.location, [...(groups.get(value.location) ?? []), { value, revision: summary.created_revision, recorded_at: summary.source_range.captured_at }]);
  }
  const active = new Set(agreements.active.flatMap(item => { const ref = itemRef(item); return ref ? [requirementVersion(ref)] : []; }));
  return [...groups.values()].map(history => {
    const current = history.at(-1)!;
    return { ...current, history,
      requirements: current.value.requirement_refs.map(ref => ({ ref, current: active.has(requirementVersion(ref)),
        text: agreements.history.find(item => { const value = itemRef(item); return value && requirementVersion(value) === requirementVersion(ref); })!.requirement.text })),
      decisions: current.value.decision_refs.map(target => ({ target, node: document.evolution!.nodes.find(node => node.id === target.node_id)! })),
    };
  });
}

export function taskNoteRelationContext(document: TaskNotesDocument | null, collection?: TaskNoteCollection): TaskNoteRelationContext | undefined {
  if (collection?.content.kind === 'task_note_snapshot') return { entries: collection.content.document.entries, source: { kind: 'artifact', artifact_id: collection.id } };
  if (collection) return collection.content.kind === 'task_note_selection'
    ? { entries: collection.content.selection.entries, source: { kind: 'artifact', artifact_id: collection.id } } : undefined;
  return document ? { entries: document.entries, source: { kind: 'entry', run_id: document.run_id, document_id: document.id, revision: document.revision } } : undefined;
}

export function taskNoteRelationSource(context: TaskNoteRelationContext | undefined, id: string): TaskNoteSourceRef | null {
  const entry = context?.entries.find(entry => entry.id === id), scope = context?.source;
  if (!entry || !scope) return null;
  return { key: scope.kind === 'entry'
    ? { kind: 'entry', run_id: scope.run_id, document_id: scope.document_id, entry_id: id }
    : { kind: 'artifact', artifact_id: scope.artifact_id, content_id: id }, excerpt: entry.title };
}

export function matchingRelationContext(context: TaskNoteRelationContext | undefined, captured: TaskNoteCapturedSource): TaskNoteRelationContext | undefined {
  const scope = context?.source, key = captured.key;
  if (scope?.kind === 'entry' && key.kind === 'entry' && scope.run_id === key.run_id && scope.document_id === key.document_id && scope.revision === captured.data.revision) return context;
  if (scope?.kind === 'artifact' && key.kind === 'artifact' && scope.artifact_id === key.artifact_id) return context;
  return undefined;
}

import { taskNoteEvidenceLabel } from './taskNoteLabels';
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { TaskNotesDocument, TaskNoteEntry, TaskNoteSourceRef, TaskNoteStatement, TaskNoteEvolution, TaskNoteEvolutionNode, TaskNoteEvolutionReport, TaskNoteEvolutionTarget } from '@yunbao/workstation-shared-types';
import { Button } from './ui/Button';
import { Textarea } from './ui/Textarea';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { taskNoteAgreements, projectTaskNoteEvolution, taskNoteEvolutionPositionLabel, taskNoteKeyDocuments, taskNoteNodeChatSources, taskNoteStatusLabels as statuses, type TaskNoteAgreementItem } from './taskNoteRelations';
import { TaskNoteExecutionPanel, TaskNoteExecutionRounds } from './TaskNoteExecutionPanel';
import { TaskNoteEvolutionPath } from './TaskNoteEvolutionPath';
import { TaskNoteEvolutionNavigator } from './TaskNoteEvolutionNavigator';
import { taskNoteSourceIdentity } from './taskNoteTrace';
import { captureTaskNoteReading, taskNoteReturnTarget, taskNoteScrollContainer, taskNoteViewportTop, type TaskNoteReadingAnchor } from './taskNoteEvolutionReading';
import { taskNoteBranchFollowups, type TaskNoteBranchFollowup, type TaskNoteExecutionState } from './taskNoteExecution';
import './taskNoteEvolution.css';

export type TaskEvolutionView = 'overview' | 'direction' | 'diagnosis';
export interface TaskNoteEvolutionReaderProps {
  document: TaskNotesDocument | null;
  view: TaskEvolutionView;
  selectedNodeId: string | null;
  onSelect: (id: string | null) => void;
  onViewChange: (view: TaskEvolutionView) => void;
  renderText?: (text: string) => ReactNode;
  onSource?: (source: TaskNoteSourceRef, trigger: HTMLButtonElement) => void;
  onCorrect?: (target: TaskNoteEvolutionTarget, text: string) => Promise<boolean>;
  correctionDisabled?: boolean;
  onReuseNode?: (nodeId: string) => void;
  execution?: TaskNoteExecutionState | null;
  following?: boolean;
  onFollow?: () => void;
  checkContent?: ReactNode | ((showWork: (nodeId: string) => void) => ReactNode);
  onOpenTaskCheck?: () => void;
  reviewCheckContent?: (target: TaskNoteEvolutionTarget, renderReview: (guide: ReactNode, correction: ReactNode) => ReactNode) => ReactNode;
  experienceContent?: (nodeId: string) => ReactNode;
}
interface CorrectionDraft { text: string; target: TaskNoteEvolutionTarget; failed?: boolean; error?: string }
interface ReadingNavigation { documentId: string; nodeId: string; anchor?: TaskNoteReadingAnchor }

const kinds: Record<TaskNoteEvolutionNode['kind'], string> = { goal: '目标', stage: '阶段', turn: '关键变化', branch: '工作支线', compaction: '上下文压缩' };

function splitEditorialTitle(title: string): { main: string; note?: string } {
  const match = /^(.{4,}?)\s*[（(]([^（）()]{4,})[）)]$/u.exec(title.trim());
  return match ? { main: match[1].trim(), note: match[2].trim() } : { main: title };
}

function shortGraphLabel(title: string, maxChars: number): string {
  const cleaned = title
    .trim()
    .replace(/[（(][^（）()]*[）)]$/u, '')
    .replace(/[：:].*$/u, '')
    .trim() || title.trim();
  const chars = Array.from(cleaned);
  return chars.length > maxChars ? `${chars.slice(0, maxChars).join('')}…` : cleaned;
}

function summarizeInline(text: string, max = 96): string {
  const single = text.trim().replace(/\s+/gu, ' ');
  const chars = Array.from(single);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : single;
}

// Only move the local horizontal scroller. The document and conversation keep their reading positions.
function revealRecordNode(rail: HTMLElement, target: HTMLElement, inset = 4) {
  if (rail.scrollWidth <= rail.clientWidth) return;
  const node = target.closest<HTMLElement>('[data-evolution-node]');
  if (!node) return;
  const frame = rail.getBoundingClientRect();
  const rect = node.getBoundingClientRect();
  const left = frame.left + rail.clientLeft + inset;
  const right = frame.left + rail.clientLeft + rail.clientWidth - inset;
  if (rect.left < left) rail.scrollLeft += rect.left - left;
  else if (rect.right > right) rail.scrollLeft += rect.right - right;
}

/** Display-only module. Host supplies navigation and text rendering; never fetches or executes. */
export const TaskNoteEvolutionReader = memo(function TaskNoteEvolutionReader(props: TaskNoteEvolutionReaderProps) {
  const { document, view, selectedNodeId, onSelect, onViewChange } = props;
  const evolution = useMemo(() => document?.evolution ? projectTaskNoteEvolution(document.evolution) : null, [document?.evolution]);
  const agreements = useMemo(() => document ? taskNoteAgreements(document) : null, [document]);
  const keyDocuments = useMemo(() => document ? taskNoteKeyDocuments(document, agreements!) : [], [document, agreements]);
  // Local input only, keyed by document and node. Navigation never creates a second record owner.
  const [drafts, setDrafts] = useState<Record<string, CorrectionDraft>>({});
  // Only the submit interaction is local; persistence/cancellation remain with the host.
  const correctionRequests = useRef(new Set<string>());
  const [pendingCorrections, setPendingCorrections] = useState<ReadonlySet<string>>(new Set());
  const corrections = useMemo(() => {
    const result = new Map<string, TaskNoteEntry[]>();
    for (const entry of document?.entries ?? []) {
      const id = entry.evolution_target?.node_id;
      if (id) result.set(id, [...(result.get(id) ?? []), entry]);
    }
    return result;
  }, [document?.entries]);
  const pending = useMemo(() => {
    const result = new Set<string>();
    for (const node of evolution?.nodes ?? []) {
      const answered = new Set(node.reports.flatMap(report => report.observation_responses?.map(item => item.entry_id) ?? []));
      if (corrections.get(node.id)?.some(entry => !answered.has(entry.id))) result.add(node.id);
    }
    return result;
  }, [corrections, evolution]);
  const nodes = useMemo(() => new Map(evolution?.nodes.map(node => [node.id, node])), [evolution]);
  const branches = useMemo(() => {
    const result = new Map<string, TaskNoteEvolutionNode[]>();
    for (const node of evolution?.nodes ?? []) {
      if (node.kind === 'branch' && node.origin_node_id) result.set(node.origin_node_id, [...(result.get(node.origin_node_id) ?? []), node]);
    }
    return result;
  }, [evolution]);
  const reviewPanelId = useId();
  const directionPanelId = useId();
  const [limit, setLimit] = useState(20);
  const [reviewLimit, setReviewLimit] = useState(3);
  const [goalsExpanded, setGoalsExpanded] = useState(false);
  const [nextExpanded, setNextExpanded] = useState(false);
  const [directionFilter, setDirectionFilter] = useState<'all' | 'focus'>('all');
  const [clientMounted, setClientMounted] = useState(false);
  useEffect(() => { setClientMounted(true); }, []);
  const readerRef = useRef<HTMLElement>(null);
  const [wideSplit, setWideSplit] = useState(false);
  const pathRef = useRef<HTMLDivElement>(null);
  const locatorOrigin = useRef<TaskNoteReadingAnchor | null>(null);
  const [bookmark, setBookmark] = useState<TaskNoteReadingAnchor | null>(null);
  const [navigation, setNavigation] = useState<ReadingNavigation | null>(null);
  const [navigationStatus, setNavigationStatus] = useState<string | null>(null);
  const [pathOverflow, setPathOverflow] = useState(false);
  useLayoutEffect(() => {
    const root = readerRef.current;
    if (!root) return;
    const sync = (width: number) => {
      if (width > 0) setWideSplit(width >= 720);
    };
    sync(root.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) sync(entry.contentRect.width);
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [evolution !== null]);
  // Keep an off-list stage's heading when it is collapsed after entering from the direction view.
  const [reviewedNode, setReviewedNode] = useState<ReadingNavigation | null>(null);
  useEffect(() => {
    if (view !== 'diagnosis' || !document || !selectedNodeId || !nodes.has(selectedNodeId)) return;
    setReviewedNode(current => current?.documentId === document.id && current.nodeId === selectedNodeId
      ? current : { documentId: document.id, nodeId: selectedNodeId });
  }, [document?.id, view, selectedNodeId, nodes]);
  const reviewRail = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const rail = reviewRail.current;
    const active = rail?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!rail || !active) return;
    const reveal = () => revealRecordNode(rail, active);
    reveal();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reveal);
    observer.observe(rail);
    observer.observe(active);
    return () => observer.disconnect();
  }, [document?.id, view, selectedNodeId, reviewLimit]);
  const captureReading = () => view === 'direction' && pathRef.current && document ? captureTaskNoteReading(pathRef.current, document.id, selectedNodeId) : null;
  const showNode = (id: string) => {
    const origin = locatorOrigin.current ?? captureReading();
    locatorOrigin.current = null;
    if (origin) setBookmark(origin);
    setNavigationStatus(null);
    setLimit(value => Math.max(value, (evolution?.mainline.indexOf(nodes.get(id)?.origin_node_id ?? id) ?? -1) + 1));
    setNavigation({ documentId: document!.id, nodeId: id });
    onSelect(id); onViewChange('direction');
  };
  const returnToReading = () => {
    const anchor = bookmark;
    locatorOrigin.current = null;
    if (!anchor || anchor.documentId !== document?.id) return;
    setBookmark(null);
    if (!nodes.has(anchor.nodeId)) {
      setNavigationStatus('此前阅读的阶段已不在当前记录中；没有替换为其他阶段。');
      return;
    }
    setNavigationStatus(null);
    setLimit(value => Math.max(value, (evolution?.mainline.indexOf(nodes.get(anchor.nodeId)!.origin_node_id ?? anchor.nodeId) ?? -1) + 1));
    setNavigation({ documentId: anchor.documentId, nodeId: anchor.nodeId, anchor });
    onSelect(anchor.selectedId && nodes.has(anchor.selectedId) ? anchor.selectedId : null);
  };
  // Only explicit navigation moves this reader's original scroll owner, after the host restores its tab.
  useEffect(() => {
    if (!navigation || navigation.documentId !== document?.id || view !== 'direction') return;
    const path = pathRef.current;
    const button = path && [...path.querySelectorAll<HTMLButtonElement>('[data-evolution-node]')].find(item => item.dataset.evolutionNode === navigation.nodeId);
    if (path?.getClientRects().length && button) {
      const container = taskNoteScrollContainer(path);
      const top = taskNoteViewportTop(container);
      const navigationBar = readerRef.current?.querySelector('.task-evolution-navigation-actions');
      const landing = navigation.anchor?.offset ?? (navigationBar ? navigationBar.getBoundingClientRect().height + 24 : 12);
      container.scrollTop += button.getBoundingClientRect().top - top - landing;
      const scroller = path.parentElement;
      if (scroller && scroller.scrollWidth > scroller.clientWidth) {
        const frame = scroller.getBoundingClientRect();
        const target = button.getBoundingClientRect();
        const desiredLeft = frame.left + (frame.width - target.width) / 2;
        scroller.scrollLeft += target.left - desiredLeft;
      }
      const focus = navigation.anchor?.focus;
      (focus?.isConnected && path.contains(focus) ? focus : button).focus({ preventScroll: true });
    }
    setNavigation(null);
  }, [document?.id, view, navigation]);
  useEffect(() => { setLimit(20); setReviewLimit(3); setGoalsExpanded(false); setNextExpanded(false); setDirectionFilter('all'); setBookmark(null); setNavigation(null); setNavigationStatus(null); locatorOrigin.current = null; }, [document?.id]);
  const selected = selectedNodeId ? nodes.get(selectedNodeId) : undefined;
  const execution = !document || props.execution?.runId === document.run_id ? props.execution : null;
  const branchNodeIds = useMemo(() => new Set(evolution?.nodes.filter(node => node.kind === 'branch').map(node => node.id) ?? []), [evolution]);
  const followups = useMemo(() => document && evolution && execution ? taskNoteBranchFollowups(document, evolution, execution) : null,
    [document, evolution, execution]);
  // The host can still be releasing the previous task on a session change.
  // Derive every count and detail row from the same run-checked snapshot.
  const roundsByNode = useMemo(() => {
    const index = new Map<string, TaskNoteExecutionState['rounds']>();
    for (const round of execution?.rounds ?? []) for (const id of round.nodeIds) {
      const current = index.get(id);
      if (current) current.push(round); else index.set(id, [round]);
    }
    return index;
  }, [execution?.rounds]);
  const roundLabel = (node: TaskNoteEvolutionNode) => {
    if (!execution || node.kind === 'goal') return '';
    const followup = followups?.get(node.id);
    const count = followup?.workRounds ?? roundsByNode.get(node.id)?.length;
    if (!count) return '';
    const partial = followup ? followup.partialWorkRounds : execution.earlierMessages
      && taskNoteNodeChatSources(node, execution.runId, 'history')
        .some(({ source }) => !execution.roundIdsBySource.has(taskNoteSourceIdentity(source.key)));
    return `${partial ? '已加载 ' : ''}${count} 轮`;
  };
  const returnTarget = selected && evolution ? taskNoteReturnTarget(selected, evolution, followups?.get(selected.id)) : null;
  const readingTarget = navigation && navigation.documentId === document?.id ? nodes.get(navigation.nodeId) : undefined;
  const visibleLimit = Math.max(limit,
    (evolution?.mainline.indexOf(selected?.origin_node_id ?? selectedNodeId ?? '') ?? -1) + 1,
    (evolution?.mainline.indexOf(returnTarget ?? '') ?? -1) + 1,
    (evolution?.mainline.indexOf(readingTarget?.origin_node_id ?? readingTarget?.id ?? '') ?? -1) + 1);
  const summary = evolution?.summaries.at(-1);
  const livePanel = view === 'direction' && execution ? <TaskNoteExecutionPanel execution={execution} following={Boolean(props.following)} onFollow={props.onFollow} onSource={props.onSource} branchNodeIds={branchNodeIds} selectedNodeId={selectedNodeId} onSelectRoundNode={id => onSelect(id)} /> : null;
  const checkContent = typeof props.checkContent === 'function' ? props.checkContent(showNode) : props.checkContent;
  if (!evolution) {
    const entries = document?.entries ?? [];
    const latest = view === 'overview' ? entries.at(-1) : undefined;
    return <div className="task-evolution">
      {livePanel}
      {latest ? <section className="task-overview-card">
        <h3>已记下 <span>{entries.length} 条</span></h3>
        <p className="task-delivery-summary">{latest.title}</p>
      </section> : <p>尚未整理任务脉络</p>}
      {agreements ? <CurrentAgreements agreements={agreements} {...props} /> : null}
      <div hidden={view !== 'overview'} inert={view !== 'overview'}>{checkContent}</div>
    </div>;
  }
  const inspect = (id: string) => { onSelect(id); onViewChange('diagnosis'); };
  const preview = selectedNodeId ? selected : nodes.get(evolution.mainline.at(-1) ?? '');
  const nodeButton = (node: TaskNoteEvolutionNode, compact = false, detailsId?: string, sourceVisible = true) => {
    const report = node.reports.at(-1);
    const followup = followups?.get(node.id);
    const mapPoint = compact && !sourceVisible;
    const overviewQuestion = compact && node.kind === 'branch' ? report?.remaining_questions[0]?.text : undefined;
    const recentStage = compact && node.kind === 'stage' && node.id === evolution.mainline.at(-1);
    const count = roundLabel(node);
    const nodeRoundsLabel = count ? `涉及 ${count}` : '';
    const overviewRoundLabel = count || `支线 ${branchNumbers.get(node.id)}`;
    return <div className="task-evolution-node-row"><button type="button" className="task-evolution-node" data-evolution-node={node.id} data-kind={node.kind}
      data-status={report?.status ?? 'unknown'} aria-pressed={(mapPoint ? preview?.id : selectedNodeId) === node.id}
      title={mapPoint ? node.title : undefined}
      aria-expanded={detailsId ? selectedNodeId === node.id : undefined} aria-controls={detailsId}
      onClick={() => { if (compact) showNode(node.id); else onSelect(selectedNodeId === node.id ? null : node.id); }}>
      <span className="task-evolution-mark" aria-hidden="true" />
      {mapPoint ? <span className="task-map-tag" aria-hidden={node.kind === 'stage' && recentStage ? undefined : true}>{node.kind === 'branch'
        ? overviewRoundLabel : node.kind === 'turn' ? '变化' : node.kind === 'goal' ? '目标'
        : recentStage ? '最近进展' : node.kind === 'stage' ? `阶段 ${stageNumbers.get(node.id)}` : '压缩'}</span> : null}
      {mapPoint ? <>
        <span className="task-evolution-node-label" title={overviewQuestion ? node.title : undefined}>
          <span className="task-evolution-kind">{recentStage ? '最近进展' : overviewQuestion ? '支线 · 当时待确认' : kinds[node.kind]}{node.kind === 'turn' ? ' · 与主线的关系待确认' : ''}</span>
          <strong>{overviewQuestion ?? node.title}</strong>
        </span>
        {node.kind === 'branch' && nodeRoundsLabel ? <span className="task-evolution-rounds">{nodeRoundsLabel}</span> : null}
      </> : <>
        <span className="task-evolution-node-label" title={overviewQuestion ? node.title : undefined}><span className="task-evolution-kind">{recentStage ? '最近进展' : overviewQuestion ? '支线 · 当时待确认' : kinds[node.kind]}{node.kind === 'turn' ? ' · 与主线的关系待确认' : ''}</span><strong>{overviewQuestion ?? node.title}</strong></span>
        <span className="task-evolution-status">{statuses[report?.status ?? 'unknown']}</span>
        {followup
          ? <span className="task-evolution-rounds">{count} · {followup.output ? `第 ${followup.output.position} 轮回到主线` : `第 ${followup.request.position} 轮要求返回`}</span>
          : (!compact || node.kind === 'branch') && nodeRoundsLabel ? <span className="task-evolution-rounds">{nodeRoundsLabel}</span> : null}
      </>}
      {pending.has(node.id) ? <span className="task-evolution-correction-status">解释待回应</span> : null}
      {detailsId ? <YunbaoIcon name="chevron_right" role="metadata" className="task-evolution-chevron" /> : null}
    </button>{sourceVisible ? <NodeChatSources node={node} runId={document!.run_id} onSource={props.onSource} /> : null}</div>;
  };
  const details = (node: TaskNoteEvolutionNode) => {
    const key = `${document!.id}:${node.id}`;
    const draft = drafts[key];
    const linkedRounds = view === 'direction' ? roundsByNode.get(node.id) ?? [] : [];
    return <div key={node.id}><NodeDetails {...props} node={node} nodes={nodes} evolution={evolution} showNode={showNode} inspect={inspect} followup={followups?.get(node.id)}
      linkedRounds={linkedRounds}
      correctionDisabled={props.correctionDisabled || pendingCorrections.has(key)}
      correctionDraft={draft} changeDraft={next => setDrafts(current => {
        const updated = { ...current };
        if (next) updated[key] = next; else delete updated[key];
        return updated;
      })} saveCorrection={async () => {
        if (!draft || !props.onCorrect || props.correctionDisabled || correctionRequests.current.has(key)) return;
        correctionRequests.current.add(key);
        setPendingCorrections(new Set(correctionRequests.current));
        let saved = false;
        let error: string | undefined;
        try { saved = await props.onCorrect(draft.target, draft.text.trim()); }
        catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
        finally {
          correctionRequests.current.delete(key);
          setPendingCorrections(new Set(correctionRequests.current));
        }
        setDrafts(current => {
          if (current[key] !== draft) return current;
          const updated = { ...current };
          if (saved) delete updated[key]; else updated[key] = { ...draft, failed: true, error };
          return updated;
        });
      }} /></div>;
  };
  // A new correction needs attention even when the earlier execution report was closed.
  // Do not rewrite that report's status or infer that a response resolves execution.
  const unresolved = evolution.nodes.filter(node => node.kind === 'branch' && (
    pending.has(node.id) || (node.reports.at(-1)?.status !== 'verified' && node.reports.at(-1)?.status !== 'cancelled')
  ));
  const changes = evolution.nodes.filter(node => node.kind === 'turn');
  // Start from real recent content, not only unresolved branches. Choosing a scope stays explicit.
  const recentStage = evolution.mainline.map(id => nodes.get(id)).filter(node => node?.kind === 'stage').at(-1)
    ?? evolution.nodes.find(node => node.kind === 'goal');
  const reviewCandidates = [...new Map([recentStage, changes.at(-1), ...unresolved]
    .flatMap(node => node ? [[node.id, node] as const] : [])).values()];
  const reviewNodes = reviewCandidates.slice(0, reviewLimit);
  const reviewHeading = selected ?? (reviewedNode?.documentId === document!.id ? nodes.get(reviewedNode.nodeId) : undefined);
  if (reviewHeading && !reviewNodes.some(node => node.id === reviewHeading.id)) reviewNodes.unshift(reviewHeading);
  // Keep a bounded glance at the same saved identities, even after many updates.
  // A selected older group replaces a recent group; it never expands all history.
  const overviewGroupIds = new Set<string>();
  const selectedOrigin = selected?.origin_node_id ?? selected?.id;
  if (selectedOrigin && (branches.has(selectedOrigin) || nodes.get(selectedOrigin)?.kind === 'turn')) overviewGroupIds.add(selectedOrigin);
  for (const id of [...evolution.mainline].reverse()) {
    if (overviewGroupIds.size >= 2) break;
    if (branches.has(id) || nodes.get(id)?.kind === 'turn' || (nodes.get(id)?.kind === 'goal' && id !== evolution.mainline[0])) overviewGroupIds.add(id);
  }
  const overviewBranches = new Map([...overviewGroupIds].map(id => {
    const children = branches.get(id) ?? [];
    const shown = children.slice(-2);
    const focused = children.find(node => node.id === selected?.id);
    if (focused && !shown.includes(focused)) shown[0] = focused;
    return [id, children.filter(node => shown.includes(node))];
  }));
  const overviewAnchors = new Set([evolution.mainline[0], evolution.mainline.at(-1), selectedOrigin, ...overviewGroupIds]);
  for (const children of overviewBranches.values()) for (const node of children) {
    const target = taskNoteReturnTarget(node, evolution, followups?.get(node.id));
    if (target) overviewAnchors.add(target);
  }
  const overviewMainline = evolution.mainline.filter(id => overviewAnchors.has(id));
  const overviewShown = new Set([...overviewMainline, ...[...overviewBranches.values()].flat().map(node => node.id)]);
  const omitted = evolution.nodes.filter(node => !overviewShown.has(node.id));
  // Every branch has a separate lane above its origin. Keep the saved
  // mainline order even if the latest report revised an earlier stage.
  const main = evolution.mainline.map(id => nodes.get(id)!).filter(Boolean);
  const ordered = main.flatMap(node => [node, ...(branches.get(node.id) ?? [])]);
  const allBranches = ordered.filter(node => node.kind === 'branch');
  const branchNumbers = new Map(allBranches.map((node, i) => [node.id, i + 1]));
  const stageNumbers = new Map(main.filter(node => node.kind === 'stage').map((node, i) => [node.id, i + 1]));
  const overviewGroups = overviewMainline.map((id, i) => ({
    node: nodes.get(id)!, column: 2 * i + 1, shown: overviewBranches.get(id) ?? [],
  }));
  const overviewColumns = overviewGroups.length * 2 + (overviewGroups.at(-1)?.shown.length ? 1 : 0);
  // A return spanning a later split takes an outer lane. Adjacent groups
  // with independent returns stay compact and can share the same height.
  const offsets = new Map<string, number>();
  let levels = 0;
  let nextSplit = overviewMainline.length;
  for (let i = overviewGroups.length - 1; i >= 0; i--) {
    const { node, shown } = overviewGroups[i];
    const spansSplit = shown.some(child => {
      const end = taskNoteReturnTarget(child, evolution, followups?.get(child.id));
      return end && overviewMainline.indexOf(end) > nextSplit;
    });
    const offset = spansSplit ? levels : Number(node.kind === 'turn');
    offsets.set(node.id, offset);
    levels = Math.max(levels, offset + shown.length);
    if (shown.length) nextSplit = i;
  }
  const isFocusNode = (node: TaskNoteEvolutionNode) => node.kind === 'branch' || node.kind === 'turn'
    || node.id === evolution.mainline.at(-1) || pending.has(node.id);
  const focusCount = ordered.filter(isFocusNode).length;
  const directionMainline = evolution.mainline.slice(0, visibleLimit);
  const directionMainIndex = new Map(directionMainline.map((id, idx) => [id, idx]));
  const lastMainHasBranch = Boolean(directionMainline.length && branches.get(directionMainline.at(-1)!)?.length);
  const directionColumns = Math.max(4, directionMainline.length * 2 + (lastMainHasBranch ? 1 : 0));
  const hasDirectionTurn = directionMainline.some(id => nodes.get(id)?.kind === 'turn');
  // Pack branch cards into minimal non-overlapping horizontal lanes above the mainline.
  const branchPlacements: Array<{ node: TaskNoteEvolutionNode; startCol: number; span: number; lane: number; returnTargetId: string | null }> = [];
  const laneOccupied: Array<Array<[number, number]>> = [];
  for (let i = 0; i < directionMainline.length; i += 1) {
    const originId = directionMainline[i];
    for (const branch of branches.get(originId) ?? []) {
      const targetId = taskNoteReturnTarget(branch, evolution, followups?.get(branch.id));
      const returnIdx = targetId ? directionMainIndex.get(targetId) : undefined;
      const span = Math.min(4, directionColumns);
      let startCol: number;
      if (returnIdx !== undefined && returnIdx > i) {
        const midLine = i + returnIdx + 2;
        startCol = Math.max(1, Math.min(directionColumns - span + 1, midLine - Math.floor(span / 2)));
      } else {
        startCol = Math.max(1, Math.min(directionColumns - span + 1, 2 * i + 2));
      }
      const endCol = startCol + span - 1;
      let lane = 0;
      while (laneOccupied[lane]?.some(([a, b]) => !(endCol < a || startCol > b))) lane += 1;
      (laneOccupied[lane] ??= []).push([startCol, endCol]);
      branchPlacements.push({ node: branch, startCol, span, lane, returnTargetId: targetId });
    }
  }
  const directionBranchLanes = laneOccupied.length;
  const directionTurnRow = directionBranchLanes + 1;
  const directionMainRow = directionBranchLanes + 1 + Number(hasDirectionTurn);
  const selectedOrderIndex = selected ? ordered.findIndex(node => node.id === selected.id) : -1;
  const deskPreview = !selected && !selectedNodeId ? (unresolved[0] ?? nodes.get(evolution.mainline.at(-1) ?? '')) : undefined;
  const directionGraphButton = (node: TaskNoteEvolutionNode) => {
    const report = node.reports.at(-1);
    const followup = followups?.get(node.id);
    const savedReturn = !followup ? taskNoteReturnTarget(node, evolution) : null;
    const isSelected = selected?.id === node.id;
    const isPreviewing = Boolean(clientMounted && !selected && deskPreview?.id === node.id);
    const isLatestMain = node.kind !== 'branch' && node.id === evolution.mainline.at(-1);
    const isDimmed = directionFilter === 'focus' && !isFocusNode(node) && !isSelected && !isPreviewing;
    const count = roundLabel(node);
    const nodeRoundsLabel = count ? `涉及 ${count}` : '';
    const detailsId = `${directionPanelId}-${node.id}`;
    const branchMeta = followup
      ? `${count} · ${followup.output ? `第 ${followup.output.position} 轮回归` : '等待答复'}`
      : count && savedReturn ? `${nodeRoundsLabel} · 已回主线`
      : savedReturn ? '已回主线'
      : count ? nodeRoundsLabel
      : `支线 ${branchNumbers.get(node.id)}`;
    return <button type="button" className="task-evolution-node task-dir-node" data-evolution-node={node.id} data-kind={node.kind}
      data-latest={isLatestMain ? 'true' : undefined}
      data-dimmed={isDimmed ? 'true' : undefined}
      data-preview={isPreviewing ? 'true' : undefined}
      data-status={report?.status ?? 'unknown'} aria-pressed={isSelected}
      aria-expanded={isSelected} aria-controls={detailsId}
      title={node.title}
      onClick={() => onSelect(isSelected ? null : node.id)}>
      <span className="task-evolution-mark" aria-hidden="true" />
      {node.kind === 'branch' ? <>
        <span className="task-dir-branch-pill">
          <span className="task-dir-branch-title" aria-hidden="true">{shortGraphLabel(node.title, 13)}</span>
          <span className="task-dir-branch-meta" aria-hidden="true">{branchMeta}</span>
          {pending.has(node.id) ? <span className="task-evolution-correction-status">解释待回应</span> : null}
        </span>
        <span className="sr-only">工作支线 · {node.title}{followup
          ? ` · ${count} · 第 ${followup.request.position} 轮要求返回${followup.output
            ? ` → ${followup.output.position === followup.request.position ? '当轮' : `第 ${followup.output.position} 轮`}回到主线`
            : ' · 等待主线答复'}`
          : savedReturn ? ' · 已回到主线' : ''}</span>
        {!followup && nodeRoundsLabel ? <span className="task-evolution-rounds">{nodeRoundsLabel}</span> : null}
        {!isSelected && report?.remaining_questions[0] ? <span className="task-branch-open-question">{report.remaining_questions[0].text}</span> : null}
      </> : <>
        <span className="task-dir-node-label" aria-hidden="true">
          <strong>{shortGraphLabel(node.title, 8)}</strong>
          {pending.has(node.id) ? <span className="task-evolution-correction-status">解释待回应</span> : null}
          {isLatestMain ? <span className="task-dir-latest-tag">当前</span> : null}
        </span>
        <span className="sr-only">{node.kind === 'turn' ? '关键变化 · 与主线的关系待确认 · ' : ''}{node.title}{pending.has(node.id) ? ' · 解释待回应' : ''}</span>
        {nodeRoundsLabel ? <span className="task-evolution-rounds">{nodeRoundsLabel}</span> : null}
      </>}
    </button>;
  };
  const renderDirectionDesk = () => {
    if (selected) {
      const selectedReport = selected.reports.at(-1);
      const selectedStatus = selectedReport?.status ?? 'unknown';
      const splitTitle = splitEditorialTitle(selected.title);
      const statusChip = [
        selected.kind === 'branch' ? roundLabel(selected) || '支线' : '',
        statuses[selectedStatus],
      ].filter(Boolean).join(' · ');
      return <section className="task-direction-desk" aria-label="当前阶段经过">
        <div id={`${directionPanelId}-${selected.id}`} className="task-evolution-local task-direction-desk-panel is-open" aria-hidden={false}>
          <div className="task-evolution-local-inner"><div className="task-evolution-local-content task-direction-desk-body">
            <div className="task-desk-head-row">
              <div className="task-desk-title-inline">
                <h2 className="task-desk-title">{splitTitle.main}</h2>
                <span className="task-desk-status-chip" data-kind={selected.kind} data-status={selectedStatus}>{statusChip}</span>
              </div>
              <div className="task-desk-nav">
                <Button size="sm" variant="ghost" disabled={selectedOrderIndex <= 0}
                  onClick={() => onSelect(ordered[selectedOrderIndex - 1].id)}>← 上一步</Button>
                <Button size="sm" variant="ghost" disabled={selectedOrderIndex < 0 || selectedOrderIndex + 1 >= ordered.length}
                  onClick={() => onSelect(ordered[selectedOrderIndex + 1].id)}>下一步 →</Button>
              </div>
            </div>
            {splitTitle.note ? <p className="task-desk-title-note">{splitTitle.note}</p> : null}
            {details(selected)}
          </div></div>
        </div>
      </section>;
    }
    if (!clientMounted || !deskPreview) return null;
    const previewReport = deskPreview.reports.at(-1);
    const previewFollowup = followups?.get(deskPreview.id);
    const previewRounds = roundsByNode.get(deskPreview.id) ?? [];
    const previewStatus = previewReport?.status ?? 'unknown';
    const previewTitle = splitEditorialTitle(deskPreview.title);
    const previewQuestionCount = previewReport?.remaining_questions.length ?? 0;
    const previewOrigin = deskPreview.origin_node_id ? nodes.get(deskPreview.origin_node_id) : null;
    const previewReturnTo = nodes.get(taskNoteReturnTarget(deskPreview, evolution, previewFollowup) ?? '');
    const previewGuide = previewQuestionCount > 0
      ? `仍待核对：${summarizeInline(previewReport!.remaining_questions[0].text, 56)}${previewQuestionCount > 1 ? `（共 ${previewQuestionCount} 项）` : ''}`
      : previewReport?.result
        ? `阶段产出：${summarizeInline(previewReport.result.text, 60)}`
        : previewReport
          ? summarizeInline(previewReport.summary.text, 60)
          : '点上方路线图中的任意节点，查看过程与原话';
    return <section className="task-direction-desk task-direction-desk-preview" aria-label="阶段速览">
      <div className="task-direction-desk-body">
        <div className="task-desk-head-row">
          <div className="task-desk-title-inline">
            <h2 className="task-desk-title">{previewTitle.main}</h2>
            <span className="task-desk-status-chip" data-kind={deskPreview.kind} data-status={previewStatus}>
              {[deskPreview.kind === 'branch' ? roundLabel(deskPreview) || '支线' : '', statuses[previewStatus]].filter(Boolean).join(' · ')}
            </span>
          </div>
          <Button size="sm" variant="ghost" onClick={() => onSelect(deskPreview.id)}>展开完整来源与工具<YunbaoIcon name="arrow_forward" /></Button>
        </div>
        {previewTitle.note ? <p className="task-desk-title-note">{previewTitle.note}</p> : null}
        {deskPreview.kind === 'branch' ? <BranchFlow node={deskPreview} origin={previewOrigin} returnTo={previewReturnTo}
          followup={previewFollowup} showNode={showNode} onSource={props.onSource} /> : null}
        <div className="task-direction-guide" data-tone={previewQuestionCount > 0 ? 'warn' : 'path'}>
          <div className="task-direction-guide-copy">
            <YunbaoIcon name={previewQuestionCount > 0 ? 'warning' : 'auto_awesome'} role="metadata" />
            <strong>{previewGuide}</strong>
          </div>
          <div className="task-direction-guide-actions">
            <Button size="sm" variant="ghost" className="task-direction-review-pill" onClick={() => inspect(deskPreview.id)}>
              {previewQuestionCount > 0 ? '去复盘处理' : '去复盘这一段'}<YunbaoIcon name="arrow_forward" />
            </Button>
          </div>
        </div>
        {previewRounds.length ? <NodeExecutions rounds={previewRounds} onSource={props.onSource} />
          : previewReport ? <p className="task-direction-offline-summary">{previewReport.result?.text || previewReport.summary.text}</p> : null}
      </div>
    </section>;
  };
  return <section ref={readerRef} className="task-evolution" data-view={view} data-wide={wideSplit || undefined} data-locating={Boolean(navigation)} aria-label={view === 'overview' ? '任务概况' : view === 'direction' ? '任务脉络' : '任务复盘'}>
    {livePanel}
    {view === 'overview' ? <>
      {agreements ? <OverviewHero document={document!} evolution={evolution} agreements={agreements}
        unresolvedCount={unresolved.length} pendingCount={pending.size}
        goalsExpanded={goalsExpanded} onToggleGoals={() => setGoalsExpanded(value => !value)} /> : null}
      <div className="task-map-heading"><h3>主线概览</h3>
        {unresolved.length > 0 && <span>{unresolved.length} 条支线待关注</span>}
        {!omitted.length && <Button size="sm" variant="ghost" onClick={() => onViewChange('direction')}>
          查看完整脉络<YunbaoIcon name="arrow_forward" />
        </Button>}
      </div>
      <div className="task-map-shell">
      <div className="task-map-caption"><span>点任一节点进入脉络查看过程</span><span>主线 {overviewMainline.length}/{main.length} · 支线 {overviewShown.size - overviewMainline.length}/{allBranches.length}</span></div>
      <div role="region" className="task-evolution-overview-scroll" aria-label="主线概览" tabIndex={0}
        onFocus={event => revealRecordNode(event.currentTarget, event.target)}>
      <TaskNoteEvolutionPath followups={followups} evolution={evolution} selectedId={preview?.id ?? null} visibleLimit={overviewColumns}>
      <ol className="task-evolution-path" style={{ '--overview-columns': overviewColumns } as CSSProperties}>
        {overviewGroups.flatMap(({ node, column, shown }) => [
        <li key={node.id} data-path-position={node.kind === 'turn' ? 'pending' : 'mainline'}
          data-overview-side={node.kind === 'turn' ? 'above' : undefined}
          style={{ '--overview-column': column, '--overview-lane': levels + Number(node.kind !== 'turn') } as CSSProperties}>
          <div className="task-evolution-card">{nodeButton(node, true, undefined, false)}</div>
        </li>,
        ...shown.map((branch, index) => <li key={branch.id} data-path-position="branch" data-overview-side="above"
          data-origin-node={branch.origin_node_id} data-evolution-split={branch.id}
          data-evolution-return={preview?.id === branch.id && returnTarget ? branch.id : undefined}
          data-return-target={preview?.id === branch.id ? returnTarget ?? undefined : undefined}
          style={{ '--overview-column': column + 1, '--overview-lane': levels - index - offsets.get(node.id)! } as CSSProperties}>
          <div className="task-evolution-card">{nodeButton(branch, true, undefined, false)}</div>
        </li>),
      ])}</ol>
      </TaskNoteEvolutionPath></div>
      {selectedNodeId && !selected ? <p role="status" className="task-map-missing-status">所选节点已不在记录中，请重新选择。</p> : null}
      </div>
      {omitted.length || pending.size ? <div className="task-overview-inline-links">
        {omitted.length ? <Button variant="ghost" size="sm" onClick={() => showNode(omitted[0].id)}>另 {omitted.length} 处记录 · 查看完整脉络</Button> : null}
        {pending.size ? <Button variant="ghost" size="sm" onClick={() => showNode(pending.values().next().value!)}>有 {pending.size} 处解释待回应 · 查看更正</Button> : null}
      </div> : null}
      {agreements ? <OverviewActionList {...props} followups={followups} roundLabel={roundLabel} document={document!} evolution={evolution}
        agreements={agreements} showNode={showNode} inspect={inspect}
        nextExpanded={nextExpanded} onToggleNext={() => setNextExpanded(value => !value)} /> : null}
    </> : null}
    <div hidden={view !== 'overview'} inert={view !== 'overview'}>{checkContent}</div>
    {view === 'overview' ? <>
      <details className="task-overview-support"><summary>
        <span>{keyDocuments.length ? `依据：${keyDocuments[0].value.title}${keyDocuments.length > 1 ? ` 等 ${keyDocuments.length} 份` : ''} · ` : ''}更多约定、交付进展与过程变化</span>
      </summary>
        {agreements ? <DeliveryProgress agreements={agreements} evolution={evolution} inspect={inspect} onSource={props.onSource} /> : null}
        <details className="task-overview-process"><summary><strong>过程变化</strong><span>{changes.length} 处关键变化 · {unresolved.length} 条支线待关注</span></summary>
          <div className="task-overview-process-grid">
            {changes.length ? <section><span><YunbaoIcon name="account_tree" role="metadata" />关键变化</span><strong>已记录 {changes.length} 处</strong>
              <p>{changes.at(-1)!.title}</p><Button variant="ghost" size="sm" onClick={() => showNode(changes.at(-1)!.id)}>查看对应位置<YunbaoIcon name="arrow_forward" /></Button></section> : null}
            {corrections.size ? <section><span><YunbaoIcon name="edit" role="metadata" />记录更正</span><strong>已记录 {corrections.size} 处</strong>
              <p>{pending.size ? `${pending.size} 处解释仍待回应。` : '更正记录不等于执行已经纠偏。'}</p><Button variant="ghost" size="sm" onClick={() => showNode(pending.values().next().value ?? corrections.keys().next().value!)}>查看对应位置<YunbaoIcon name="arrow_forward" /></Button></section> : null}
          </div>
          <h3>仍需关注的支线</h3>
          {unresolved.length ? <ul className="task-evolution-open-branches">{unresolved.slice(0, limit).map(node => <li key={node.id}>{nodeButton(node, true)}</li>)}</ul> : <p className="task-record-meta">暂无待跟进的支线。</p>}
        </details>
        {agreements ? <CurrentAgreements agreements={agreements} detailsOnly {...props}>
          {summary ? <><div className="task-evolution-overview"><Statement value={summary.statement} {...props} /></div>
            <p className="task-record-meta">概述来源截至 {new Date(summary.source_range.captured_at).toLocaleString()} · {summary.source_range.coverage === 'partial' ? '部分来源' : '当时保留的来源'}{summary.source_range.limitations.length ? ` · ${summary.source_range.limitations.join('；')}` : ''}</p>
          </> : <p className="task-record-meta">尚无整体概述；仅展示已保存阶段。</p>}
        </CurrentAgreements> : null}
        {keyDocuments.length ? <KeyDocuments items={keyDocuments} showNode={showNode} {...props} /> : null}
      </details>
    </> : view === 'direction' ? <>
      <div className="task-direction-header">
        <TaskNoteEvolutionNavigator key={document!.id} evolution={evolution} visible={evolution.mainline.length > 3 || pathOverflow}
          hasReturn={bookmark?.documentId === document!.id} onNavigate={showNode} onBack={returnToReading}
          onOpen={() => { locatorOrigin.current = captureReading(); }} onClose={() => { locatorOrigin.current = null; }} status={navigationStatus} />
      </div>
      {selectedNodeId && !selected ? <p role="status">所选阶段已不在当前记录中，请在脉络中重新选择；没有自动替换为其他阶段。</p> : null}
      <section className="task-direction-graph" aria-label="脉络路线图">
        {branches.size > 0 || changes.length > 0 ? <div className="task-direction-filter" role="tablist" aria-label="筛选脉络节点">
          <button type="button" role="tab" className="task-filter-tab" aria-selected={directionFilter === 'all'} onClick={() => setDirectionFilter('all')}>全景脉络</button>
          <button type="button" role="tab" className="task-filter-tab" data-tone="warn" aria-selected={directionFilter === 'focus'} onClick={() => setDirectionFilter('focus')}>只看重点 ({focusCount})</button>
        </div> : null}
        <div role="region" className="task-direction-graph-scroll" aria-label="任务脉络路线图" tabIndex={0}
          onFocus={event => revealRecordNode(event.currentTarget, event.target, 8)}>
          <TaskNoteEvolutionPath followups={followups} ref={pathRef} evolution={evolution} selectedId={selected?.id ?? null} visibleLimit={directionColumns} pendingConnectors={false} onOverflow={setPathOverflow}>
            <ol className="task-evolution-path" data-has-relations={branches.size > 0 || evolution.mainline.some(id => nodes.get(id)?.kind === 'turn')}
              style={{ '--overview-columns': directionColumns } as CSSProperties}>
              {directionMainline.map((id, i) => {
                const node = nodes.get(id);
                if (!node) return null;
                return <li key={id} data-path-position={node.kind === 'turn' ? 'pending' : 'mainline'}
                  data-overview-side={node.kind === 'turn' ? 'above' : undefined}
                  style={{ '--overview-column': 2 * i + 1, '--overview-span': 2, '--overview-lane': node.kind === 'turn' ? directionTurnRow : directionMainRow } as CSSProperties}>
                  <div className="task-evolution-card" data-kind={node.kind} data-open={selected?.id === id}>{directionGraphButton(node)}</div>
                </li>;
              })}
              {branchPlacements.map(({ node: branch, startCol, span, lane, returnTargetId }) => <li key={branch.id}
                data-path-position="branch" data-overview-side="above"
                data-origin-node={branch.origin_node_id} data-evolution-split={branch.id}
                data-evolution-return={selected?.id === branch.id && returnTargetId ? branch.id : undefined}
                data-return-target={selected?.id === branch.id ? returnTargetId ?? undefined : undefined}
                style={{ '--overview-column': startCol, '--overview-span': span, '--overview-lane': directionBranchLanes - lane } as CSSProperties}>
                <div className="task-evolution-card" data-kind="branch" data-open={selected?.id === branch.id}>{directionGraphButton(branch)}</div>
              </li>)}
            </ol>
          </TaskNoteEvolutionPath>
        </div>
        {props.onSource ? <div className="sr-only" aria-hidden="true">
          {ordered.filter(node => node.id !== selected?.id).map(node => <NodeChatSources key={node.id} node={node} runId={document!.run_id} onSource={props.onSource} />)}
        </div> : null}
      </section>
      {renderDirectionDesk()}
    </> : <>
      <div className="task-review-workspace" data-has-selection={Boolean(selected)}>
        <div className="task-review-rail">
          <div className="task-map-heading task-review-header">{selected ? <><h3>当前复盘片段</h3>
            <Button size="sm" variant="ghost" onClick={() => showNode(selected.id)}>查看脉络位置<YunbaoIcon name="arrow_forward" /></Button>
          </> : <><h3>想回看哪一段？</h3>
            <Button size="sm" variant="ghost" onClick={() => onViewChange('direction')}>查看完整脉络<YunbaoIcon name="arrow_forward" /></Button>
          </>}</div>
          {selectedNodeId && !selected ? <p role="status">所选阶段已不在当前记录中；请重新选择，没有自动替换为其他阶段。</p> : null}
          {reviewNodes.length ? <ul ref={reviewRail} className="task-evolution-open-branches task-evolution-review-list"
            onFocus={event => revealRecordNode(event.currentTarget, event.target)}>{reviewNodes.map(node => {
            const isOpen = selected?.id === node.id;
            const nodeStatus = node.reports.at(-1)?.status ?? 'unknown';
            const nodeMeta = node.kind === 'branch' ? roundLabel(node) || kinds[node.kind] : kinds[node.kind];
            return <li key={node.id}>
              <button type="button" className="task-evolution-node task-review-pill" data-evolution-node={node.id}
                data-kind={node.kind} data-status={nodeStatus} aria-pressed={isOpen} aria-expanded={isOpen}
                aria-controls={`${reviewPanelId}-${node.id}`}
                onClick={() => onSelect(isOpen ? null : node.id)}>
                <span className="task-evolution-mark" aria-hidden="true" />
                <span className="task-review-pill-copy">
                  <strong>{node.title}</strong>
                  <span className="task-review-pill-meta"><span>{nodeMeta}</span><span aria-hidden="true">·</span><span className="task-evolution-status" data-status={nodeStatus}>{statuses[nodeStatus]}</span></span>
                </span>
                {pending.has(node.id) ? <span className="task-evolution-correction-status">解释待回应</span> : null}
              </button>
            </li>;
          })}</ul> : <p className="task-record-meta">尚无可复盘的阶段，请先更新任务记录。</p>}
          {reviewCandidates.length > reviewLimit ? <Button variant="ghost" size="sm" onClick={() => setReviewLimit(value => value + 20)}>展开后续阶段／支线</Button> : null}
        </div>
        <div className="task-review-desk">
          {!selected && wideSplit && reviewNodes.length ? <div className="task-review-empty-guide">
            <p className="task-desk-title-note">从左侧选择任意阶段或支线，查看已记录结果、仍待核对项与纠偏／经验沉淀操作。</p>
            <Button variant="ghost" size="sm" onClick={() => onSelect(reviewNodes[0].id)}>打开「{reviewNodes[0].title}」<YunbaoIcon name="arrow_forward" /></Button>
          </div> : null}
          {reviewNodes.map(node => {
            const reviewTitle = splitEditorialTitle(node.title);
            const count = roundLabel(node);
            const kindLabel = node.kind === 'branch'
              ? `工作支线${count ? ` · ${count}` : ''}`
              : node.id === evolution.mainline.at(-1) ? '最新进展' : kinds[node.kind];
            return <ReviewStageSlot key={node.id} id={`${reviewPanelId}-${node.id}`} open={selected?.id === node.id}>
              {() => <div className="task-reading-measure">
                <div className="task-desk-top-row">
                  <div className="task-desk-kicker">
                    <span className="task-desk-kind" data-kind={node.kind}>{kindLabel}</span>
                  </div>
                </div>
                <div className="task-desk-title-block">
                  <h2 className="task-desk-title">{reviewTitle.main}</h2>
                  {reviewTitle.note ? <p className="task-desk-title-note">{reviewTitle.note}</p> : null}
                </div>
                {details(node)}
              </div>}
            </ReviewStageSlot>;
          })}
        </div>
      </div>
    </>}
    {view !== 'diagnosis' && Math.max(view === 'direction' ? evolution.mainline.length : 0, unresolved.length) > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 20)}>展开后续阶段／支线</Button> : null}
  </section>;
});

/** Keep visited stage details and unsent inputs mounted across pill switches without mounting closed stages. */
function ReviewStageSlot({ id, open, children }: { id: string; open: boolean; children: () => ReactNode }) {
  const [visited, setVisited] = useState(open);
  useEffect(() => { if (open) setVisited(true); }, [open]);
  return <div id={id} className={`task-evolution-local task-review-stage-panel${open ? ' is-open' : ''}`} aria-hidden={!open} inert={!open}>
    <div className="task-evolution-local-inner">{open || visited ? <div className="task-evolution-local-content">{children()}</div> : null}</div>
  </div>;
}

function NodeExecutions({ rounds, onSource }: { rounds: TaskNoteExecutionState['rounds'] } & Pick<TaskNoteEvolutionReaderProps, 'onSource'>) {
  const [open, setOpen] = useState(false);
  return <section className="task-direction-dialogue" aria-label="对话经过">
    <div className="task-direction-dialogue-head">
      <h4>对话经过 · {rounds.length} 轮</h4>
    </div>
    <ul className="task-direction-dialogue-list">
      {rounds.map(round => {
        const userItem = round.items.find(item => item.role === 'user');
        const assistantItem = [...round.items].reverse().find(item => item.role === 'assistant');
        const jumpItem = userItem ?? assistantItem ?? round.items[0];
        const userText = summarizeInline(userItem?.text || round.title, 88);
        return <li key={round.id}>
          {onSource && jumpItem ? <button type="button" className="task-dialogue-row"
            onClick={event => onSource(jumpItem.source, event.currentTarget)}>
            <span className="task-dialogue-num">第 {round.position} 轮</span>
            <span className="task-dialogue-u">{userText}</span>
            <span className="task-dialogue-go" aria-hidden="true">原话 ↗</span>
          </button> : <div className="task-dialogue-row">
            <span className="task-dialogue-num">第 {round.position} 轮</span>
            <span className="task-dialogue-u">{userText}</span>
          </div>}
        </li>;
      })}
    </ul>
    <details className="task-execution-associated" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>查看这 {rounds.length} 轮</summary>
      {open ? <TaskNoteExecutionRounds rounds={rounds} onSource={onSource} /> : null}
    </details>
  </section>;
}

function NodeChatSources({ node, runId, onSource }: Pick<TaskNoteEvolutionReaderProps, 'onSource'> & { node: TaskNoteEvolutionNode; runId: string }) {
  if (!onSource) return null;
  const sources = taskNoteNodeChatSources(node, runId);
  if (!sources.length) return null;
  if (sources.length === 1) return <Button variant="ghost" size="sm" data-evolution-source-of={node.id}
    aria-label={`定位「${node.title}」的${sources[0].label}`} title="定位原聊天；不能直接显示时阅读保留来源"
    onClick={event => onSource(sources[0].source, event.currentTarget)}>定位聊天</Button>;
  return <details className="task-evolution-node-sources" data-evolution-source-of={node.id}>
    <summary>定位聊天 · {sources.length}</summary>
    <div>{sources.map(({ label, source }, index) => <Button variant="ghost" size="sm" key={index}
      aria-label={`定位「${node.title}」的${label} ${index + 1}`} title={source.excerpt}
      onClick={event => onSource(source, event.currentTarget)}><strong>{label}</strong><span className="task-record-meta">{source.excerpt.slice(0, 80) || '查看保留来源'}</span></Button>)}</div>
  </details>;
}

function KeyDocuments({ items, showNode, onSource }: Pick<TaskNoteEvolutionReaderProps, 'onSource'> & {
  items: ReturnType<typeof taskNoteKeyDocuments>; showNode: (id: string) => void;
}) {
  const [tracksOpen, setTracksOpen] = useState(false);
  const tracksId = useId();
  const reviewPanelId = useId();
  const [limit, setLimit] = useState(3);
  return <section className="task-key-documents" aria-label="关键文档与决定">
    <h3>关键文档</h3>
    <ul>{items.slice(0, limit).map(item => {
      const { value } = item;
      const sources = [...new Map([...value.purpose.sources, ...(value.version?.sources ?? [])].map(ref => [JSON.stringify(ref), ref])).values()];
      return <li key={value.location}>
        <div className="task-key-document-title"><strong>{value.title}</strong>
          {item.requirements.some(ref => !ref.current) ? <span className="task-key-document-warning">适用性待核对</span> : null}</div>
        <p>{value.purpose.text}</p>
        {item.requirements.length ? <p className="task-record-meta">支持要求：{item.requirements.slice(0, 2).map(ref => ref.text).join('；')}{item.requirements.length > 2 ? ` · 另 ${item.requirements.length - 2} 项` : ''}</p> : null}
        {item.decisions.length ? <div className="task-key-document-decisions"><span className="task-record-meta">当时决定</span>
          {item.decisions.slice(0, 2).map(({ target, node }) => <Button key={`${target.node_id}:${target.report_revision}`} variant="ghost" size="sm" onClick={() => showNode(node.id)}>查看「{node.title}」</Button>)}</div> : null}
        <details><summary>版本与依据</summary>
          <p className="task-record-meta">{value.location}</p>
          <p>{value.version?.text ?? '当时版本未记录；可核对保留的原摘录。'}</p>
          <p className="task-record-meta">记录整理于 {new Date(item.recorded_at).toLocaleString()} · 不代表当前文件已核对</p>
          {item.requirements.length ? <p>支持要求：{item.requirements.map(ref => `${ref.text}${ref.current ? '' : '（此前要求，适用性待核对）'}`).join('；')}</p> : null}
          {item.decisions.map(({ target, node }) => <div key={`${target.node_id}:${target.report_revision}`}><strong>当时决定 · {node.title}</strong>
            <Statement value={node.reports.find(report => report.created_revision === target.report_revision)!.choice!} onSource={onSource} /></div>)}
          {sources.map((source, index) => <div className="task-record-source" key={index}><blockquote>{source.excerpt}</blockquote>
            {onSource ? <Button variant="ghost" size="sm" onClick={event => onSource(source, event.currentTarget)}>打开原来源</Button> : null}</div>)}
          {!onSource ? <p className="task-record-meta">宿主未提供来源打开能力；已保存摘录仍可阅读。</p> : null}
          {item.history.length > 1 ? <details><summary>此前记录 · {item.history.length - 1}</summary>
            {item.history.slice(0, -1).map(old => <div key={old.revision}><strong>{old.value.version?.text ?? '当时版本未记录'}</strong>
              <Statement value={old.value.purpose} onSource={onSource} /></div>)}</details> : null}
        </details>
      </li>;
    })}</ul>
    {items.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 3)}>查看其余关键文档 · {items.length - limit}</Button> : null}
  </section>;
}

function OverviewHero({ document, evolution, agreements, unresolvedCount, pendingCount, goalsExpanded, onToggleGoals }: {
  document: TaskNotesDocument; evolution: TaskNoteEvolution; agreements: ReturnType<typeof taskNoteAgreements>;
  unresolvedCount: number; pendingCount: number; goalsExpanded: boolean; onToggleGoals: () => void;
}) {
  const goalsRef = useRef<HTMLDivElement>(null);
  const goalsId = useId();
  const goalHeadings = useMemo(() => {
    if (agreements.goals.length) return agreements.goals.map((item, index) => ({
      id: `${item.entry_id}:${item.requirement.id ?? index}`, text: item.requirement.text,
    }));
    // A captured proposal, cancellation or replacement must not fall back to an
    // old graph title as the current agreement. Legacy goals are labelled only.
    if (agreements.history.some(item => item.requirement.purpose === 'goal')) return [];
    return evolution.nodes.filter(node => node.kind === 'goal' && node.reports.at(-1)?.status !== 'cancelled')
      .map(node => ({ id: node.id, text: node.title }));
  }, [agreements, evolution]);
  const recordedGoals = !agreements.goals.length && goalHeadings.length > 0;
  const [goalsOverflow, setGoalsOverflow] = useState(false);
  useLayoutEffect(() => {
    const headings = [...goalsRef.current!.querySelectorAll('h2')];
    const measure = () => setGoalsOverflow(goalHeadings.length > 0 && headings.some(heading =>
      heading.scrollHeight > Number.parseFloat(getComputedStyle(heading).lineHeight) * 2 + 1));
    const observer = new ResizeObserver(measure);
    headings.forEach(heading => observer.observe(heading));
    measure();
    return () => observer.disconnect();
  }, [goalHeadings]);
  const nodes = new Map(evolution.nodes.map(node => [node.id, node]));
  const current = evolution.mainline.map(id => nodes.get(id)).filter(Boolean).at(-1);
  const unverifiedCount = agreements.acceptanceItems.filter(item => !item.verified).length;
  const attentionCount = unresolvedCount + unverifiedCount + pendingCount;
  const statusTone = attentionCount > 0 ? 'attention' : 'path';
  const statusText = unresolvedCount > 0
    ? `推进中 · ${unresolvedCount} 项待核实`
    : unverifiedCount > 0
      ? `待核对 · ${unverifiedCount} 项未验收`
      : pendingCount > 0
        ? `${pendingCount} 处待回应`
        : current?.reports.at(-1)?.status === 'verified'
          ? '已核验'
          : '推进中';
  const summary = evolution.summaries.at(-1);
  return <header className="task-overview-hero" aria-label={recordedGoals ? '已记录目标' : '当前目标'}>
    <div className="task-overview-goal-heading">
      <span>{recordedGoals ? '已记录目标' : '本次要交付'}</span>
      <div className="task-overview-hero-meta">
        <span className="task-overview-status-pill" data-tone={statusTone} title={summary ? `整理于 ${new Date(summary.source_range.captured_at).toLocaleDateString()}` : undefined}>
          <span className="task-overview-status-dot" aria-hidden="true" />{statusText}
        </span>
        {goalsOverflow ? <Button variant="ghost" size="sm" aria-expanded={goalsExpanded} aria-controls={goalsId} onClick={onToggleGoals}>
          {goalsExpanded ? '收起目标全文' : `展开完整目标 · ${goalHeadings.length} 项`}<YunbaoIcon name={goalsExpanded ? 'expand_less' : 'expand_more'} />
        </Button> : null}
      </div>
    </div>
    <div ref={goalsRef} id={goalsId} className="task-overview-goals" data-expanded={goalsExpanded}>
      {goalHeadings.length ? goalHeadings.map(item => <h2 key={item.id}>{item.text}</h2>) : <h2>当前目标尚未确认适用范围</h2>}
    </div>
    {recordedGoals ? <p className="task-record-meta">来自已保存脉络 · 当前适用范围待核对</p> : null}
    {agreements.goals.some(item => item.requirement.replaces) ? <p className="task-record-meta">目标已调整 · 原目标及原因保留在下方约定历史</p> : null}
  </header>;
}

function OverviewActionList({ followups, document, evolution, agreements, roundLabel, showNode, inspect, nextExpanded, onToggleNext, onOpenTaskCheck, onSource }: TaskNoteEvolutionReaderProps & {
  followups: ReadonlyMap<string, TaskNoteBranchFollowup> | null;
  roundLabel: (node: TaskNoteEvolutionNode) => string;
  document: TaskNotesDocument; evolution: TaskNoteEvolution; agreements: ReturnType<typeof taskNoteAgreements>;
  showNode: (id: string) => void; inspect: (id: string) => void;
  nextExpanded: boolean; onToggleNext: () => void;
}) {
  const nodes = new Map(evolution.nodes.map(node => [node.id, node]));
  const path = evolution.mainline.flatMap(id => nodes.get(id) ? [nodes.get(id)!] : []);
  const current = path.at(-1);
  // A sourced change can be off the mainline, including after a structure correction.
  const changes = evolution.nodes.filter(node => node.kind === 'turn' || node.kind === 'branch')
    .sort((left, right) => left.reports.at(-1)!.created_revision - right.reports.at(-1)!.created_revision);
  const unresolvedBranches = evolution.nodes.filter(node => node.kind === 'branch' && node.reports.at(-1)?.status !== 'verified' && node.reports.at(-1)?.status !== 'cancelled');
  const latestChange = changes.findLast(node => node.reports.at(-1)?.instruction) ?? changes.at(-1);
  const actionNodes = [...new Map([
    ...unresolvedBranches.map(node => [node.id, node] as const),
    ...(latestChange ? [[latestChange.id, latestChange] as const] : []),
  ]).values()];
  // A saved concern is already observable, even without a classified turn.
  // Match only the same instruction source; never infer a branch from its words.
  const reminder = !actionNodes.length ? document.entries.flatMap(entry => entry.feedback)
    .filter(item => ['issue', 'correct', 'stop'].includes(item.intent) && item.sources.length).at(-1) : undefined;
  const reminderSources = new Set(reminder?.sources.map(source => taskNoteSourceIdentity(source.key)));
  const reminderNodes = reminder ? evolution.nodes.filter(node => node.reports.at(-1)?.instruction?.sources
    .some(source => reminderSources.has(taskNoteSourceIdentity(source.key)))) : [];
  const reminderNode = reminderNodes.length === 1 ? reminderNodes[0] : undefined;
  const pendingAcceptance = agreements.acceptanceItems.filter(item => !item.verified);
  const check = document.checks?.at(-1);
  const next = check?.findings.find(finding => {
    const target = finding.target ?? check.focus;
    return !target || nodes.get(target.node_id)?.reports.at(-1)?.created_revision === target.report_revision;
  });
  // Whole-task findings keep their original scope instead of borrowing the latest stage.
  const nextNodeId = next ? (next.target ?? check?.focus)?.node_id : current?.id;
  const nextText = next?.next_step.text;
  const nextRef = useRef<HTMLHeadingElement>(null);
  const nextId = useId();
  const [nextOverflow, setNextOverflow] = useState(false);
  useLayoutEffect(() => {
    const heading = nextRef.current;
    if (!heading) return;
    const measure = () => setNextOverflow(heading.scrollHeight > Number.parseFloat(getComputedStyle(heading).lineHeight) * 2 + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(heading);
    measure();
    return () => observer.disconnect();
  }, [nextText]);
  const totalCount = actionNodes.length + pendingAcceptance.length;
  return <>
    <section className="task-overview-blockers" aria-label="方向变化">
      <div className="task-overview-blockers-head">
        <h3>{totalCount ? `仍待确认与方向变化 · ${totalCount} 项` : '方向变化'}</h3>
        <span>{actionNodes.length ? '点右侧去处理，或查看来源' : reminder ? '用户提醒' : '主线按计划推进'}</span>
      </div>
      {actionNodes.length ? <ul className="task-overview-blocker-list">
        {actionNodes.map(node => {
          const isBranch = node.kind === 'branch';
          const r = node.reports.at(-1)!;
          const f = followups?.get(node.id);
          const originNode = isBranch ? nodes.get(node.origin_node_id!) : path[path.indexOf(node) - 1];
          const returnNode = isBranch ? nodes.get(taskNoteReturnTarget(node, evolution, f) ?? '') : undefined;
          const returnMeta = !isBranch ? '' : returnNode
            ? `回到「${returnNode.title}」`
            : f ? '已要求返回，等待答复' : r.return_to_node_id ? '记录里提到已回来，具体回到哪一步还需确认' : '还没看到回到哪一步';
          const originMeta = isBranch
            ? `分出自${originNode?.title ?? '来源位置待核对'}`
            : originNode?.title ? `此前：${originNode.title}` : '';
          const blockerNote = r.remaining_questions[0]?.text || r.instruction?.text;
          const showInstruction = r.instruction && r.instruction.text !== blockerNote;
          return <li key={node.id} className="task-overview-blocker-item">
            <span className="task-overview-blocker-dot" data-status={r.status} aria-hidden="true" />
            <div className="task-overview-blocker-copy">
              <strong>{node.title}</strong>
              {blockerNote ? <p className="task-overview-blocker-question">{blockerNote}</p> : null}
              {showInstruction && !isBranch ? <p className="task-overview-blocker-question">{r.instruction!.text}</p> : null}
              {isBranch && r.instruction && r.remaining_questions[0] && r.instruction.text !== r.remaining_questions[0].text ? <span className="sr-only">{r.instruction.text}</span> : null}
              <p className="task-record-meta">{[originMeta, roundLabel(node), returnMeta, statuses[r.status]].filter(Boolean).join(' · ')}</p>
            </div>
            <div className="task-overview-blocker-actions">
              <Button size="sm" variant="secondary" onClick={() => inspect(node.id)}>去处理</Button>
            </div>
          </li>;
        })}
      </ul> : reminder ? <div className="task-overview-blocker-reminder">
        <Statement value={reminder} onSource={onSource} />
        {reminderNode ? <div className="task-overview-blocker-actions">
          <span className="task-record-meta">所在阶段 · {reminderNode.title}（{statuses[reminderNode.reports.at(-1)?.status ?? 'unknown']}）</span>
          <Button variant="ghost" size="sm" onClick={() => showNode(reminderNode.id)}>回看提醒所在工作<YunbaoIcon name="open_in_new" /></Button>
        </div> : null}
      </div> : <p className="task-record-meta">尚未记录方向变化</p>}
      {pendingAcceptance.length ? <ul className="task-overview-blocker-list" aria-label="待核验验收项">
        {pendingAcceptance.slice(0, 3).map(item => <li key={`${item.entry_id}:${item.requirement.id}`} className="task-overview-blocker-item">
          <span className="task-overview-blocker-dot" data-status="awaiting" aria-hidden="true" />
          <div className="task-overview-blocker-copy">
            <strong>{item.requirement.text}</strong>
            <p className="task-record-meta">验收条件 · 待核验</p>
          </div>
          {nextNodeId || onOpenTaskCheck ? <div className="task-overview-blocker-actions">
            <Button size="sm" variant="ghost" onClick={() => nextNodeId ? inspect(nextNodeId) : onOpenTaskCheck?.()}>去核对</Button>
          </div> : null}
        </li>)}
      </ul> : null}
    </section>
    {next ? <section className="task-overview-next" aria-label="建议下一步"><div><span>建议下一步 · 待确认</span>
      <h3 ref={nextRef} id={nextId} className="task-overview-next-text" data-expanded={nextExpanded}>{nextText}</h3>
      {nextOverflow ? <Button variant="ghost" size="sm" aria-expanded={nextExpanded} aria-controls={nextId} onClick={onToggleNext}>
        {nextExpanded ? '收起建议全文' : '展开完整建议'}<YunbaoIcon name={nextExpanded ? 'expand_less' : 'expand_more'} />
      </Button> : null}
      {document.revision > check!.created_revision ? <p className="task-record-meta">这条建议之后，任务又有了进展。</p> : null}
    </div>{nextNodeId || onOpenTaskCheck ? <Button className="task-check-start" variant="secondary" onClick={() => nextNodeId ? inspect(nextNodeId) : onOpenTaskCheck?.()}>{nextNodeId ? '查看建议与依据' : '查看任务检查'}</Button> : null}</section> : nextNodeId ? <Button variant="ghost" size="sm" onClick={() => inspect(nextNodeId)}>复盘当前阶段</Button> : null}
  </>;
}

function DeliveryProgress({ agreements, evolution, inspect, onSource }: {
  agreements: ReturnType<typeof taskNoteAgreements>; evolution: TaskNoteEvolution;
  inspect: (id: string) => void; onSource: TaskNoteEvolutionReaderProps['onSource'];
}) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const { progress, acceptanceItems } = agreements;
  const nodes = new Map(evolution.nodes.map(node => [node.id, node]));
  const path = evolution.mainline.flatMap(id => nodes.get(id) ? [nodes.get(id)!] : []);
  const resultNode = path.findLast(node => node.reports.at(-1)?.result);
  // These are retained, stage-scoped questions, not a claim that later work failed
  // to resolve them. A new stage with no questions must not hide the older record.
  const questionNodes = evolution.nodes.filter(node => node.reports.at(-1)?.remaining_questions.length);
  const questions = questionNodes.flatMap(node => node.reports.at(-1)!.remaining_questions.map(value => ({ node, value })));
  const row = (item: typeof acceptanceItems[number]) => <li key={`${item.entry_id}:${item.requirement.id}`}>
    <span><span className="task-delivery-summary">{item.requirement.text}</span></span><span className="task-overview-state" data-status={item.verified ? 'running' : 'awaiting'}>{item.verified ? '已核验' : '待核验'}</span>
  </li>;
  return <section className="task-overview-card" aria-label="交付进展"><h3>交付进展 <span aria-label="验收进度">{progress.percent === null ? '范围待核对' : `${progress.percent}% 已核验`}</span></h3>
    {acceptanceItems.length ? <p className="task-overview-caption">{progress.completed === null ? '核对记录有分歧，请先确认当前结论。' : <><strong className="task-overview-count">{progress.completed}<small> / {acceptanceItems.length}</small></strong> 项已核验 · 已确认清单</>}</p> : null}
    <div className="task-overview-stage"><ul aria-label={acceptanceItems.length ? '已确认验收项' : '已记录结果与疑问'}>
      {acceptanceItems.length ? [...acceptanceItems.filter(item => !item.verified), ...acceptanceItems.filter(item => item.verified)].slice(0, 3).map(row) : <>
        <li><span><span className="task-delivery-summary"><small>已记录结果</small>{resultNode?.reports.at(-1)?.result?.text ?? '尚未记录结果'}</span></span><span className="task-overview-state">待验收</span></li>
        <li><span><span className="task-delivery-summary"><small>仍待确认 · {questions.length} 项</small>{questions[0]?.value.text ?? '暂无待确认事项'}</span></span><span className="task-overview-state" data-status="awaiting">待核对</span></li>
      </>}
    </ul></div>
    <Button className="task-overview-link" variant="ghost" aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded(value => !value)}>
      {expanded ? '收起结果与缺口' : `查看结果与缺口${acceptanceItems.length > 3 ? ` · ${acceptanceItems.length} 项` : ''}`}<YunbaoIcon name={expanded ? 'expand_less' : 'expand_more'} />
    </Button>
    {expanded ? <div id={detailsId} className="task-delivery-details">
      <p className="task-record-meta">{progress.reason}</p>
      {acceptanceItems.length ? acceptanceItems.map(item => <div key={`${item.entry_id}:${item.requirement.id}`}>
        <span className="task-record-meta">{item.verified ? '已核验' : '待核验'}</span><Statement value={item.requirement} onSource={onSource} />
      </div>) : <>
        {resultNode ? <Button variant="ghost" size="sm" onClick={() => inspect(resultNode.id)}>核对已记录结果<YunbaoIcon name="open_in_new" /></Button> : null}
        {questionNodes.map(node => <div key={node.id}>
          <Button variant="ghost" size="sm" onClick={() => inspect(node.id)}>{node.title}<YunbaoIcon name="open_in_new" /></Button>
          {node.reports.at(-1)!.remaining_questions.map((value, index) => <Statement key={index} value={value} onSource={onSource} />)}
        </div>)}
      </>}
    </div> : null}
  </section>;
}

function CurrentAgreements({ agreements, children, detailsOnly = false, ...props }: TaskNoteEvolutionReaderProps & {
  agreements: ReturnType<typeof taskNoteAgreements>; children?: ReactNode; detailsOnly?: boolean;
}) {
  const { goals, constraints, local, unknown, proposed, history, progress } = agreements;
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const evidenceItems = [...goals, ...constraints, ...local, ...unknown, ...proposed];
  const requirement = (item: TaskNoteAgreementItem) => <strong>{item.requirement.text}</strong>;
  const items = (values: TaskNoteAgreementItem[]) => <ul className="task-agreement-list">{values.map((item, index) => <li key={`${item.entry_id}:${item.requirement.id ?? index}`}>
    {requirement(item)}</li>)}</ul>;
  return <section className="task-agreements" aria-label="当前有效约定与验收">
    {!detailsOnly ? <div className="task-agreement-goal"><span className="task-record-meta">当前目标</span>
      {goals.length === 1 ? <><h3>{goals[0].requirement.text}</h3>{goals[0].requirement.replaces ? <p className="task-record-meta">目标已调整 · 原目标及原因保留在下方约定历史</p> : null}</>
        : goals.length > 1 ? <><h3>多项已确认目标</h3>{items(goals)}</>
          : <p>当前目标尚未确认适用范围；不把最新摘要当作新约定。</p>}
    </div> : null}
    <div className="task-agreement-progress"><div><span className="task-record-meta">验收进度</span><strong>{progress.percent === null ? '范围待核对' : `${progress.percent}%`}</strong></div>
      {progress.percent !== null ? <><progress max={progress.total!} value={progress.completed!} aria-label={`已核验 ${progress.completed}/${progress.total} 项`} />
        <p>{progress.completed}/{progress.total} 项已核验{progress.pending ? ` · 待核验：${progress.pending}` : ' · 仅覆盖这份已确认清单'}</p>
        {progress.cancelled ? <p className="task-record-meta">范围调整：{progress.cancelled} 项已明确取消，历史仍保留。</p> : null}</> : null}
      <p className="task-record-meta">{progress.reason}</p>
    </div>
    {children}
    {constraints.length || local.length ? <div className="task-agreement-scopes">
      {constraints.length ? <section><h4>保持不变</h4>{items(constraints)}</section> : null}
      {local.length ? <section><h4>局部调整</h4>{local.map(item => <div key={`${item.entry_id}:${item.requirement.id}`}>
        <span className="task-agreement-scope">{item.requirement.applicability!.kind === 'stage' ? '阶段内' : '满足条件时'}</span><div className="task-agreement-local-item">{requirement(item)}</div>
        <p className="task-record-meta">适用：{item.requirement.applicability!.detail!.text} · 不改变整项约定</p></div>)}</section> : null}
    </div> : null}
    {unknown.length ? <details><summary>适用范围待核对 · {unknown.length} 项</summary>{items(unknown)}</details> : null}
    {proposed.length ? <details><summary>尚未确认的建议 · {proposed.length} 项</summary>{items(proposed)}</details> : null}
    {evidenceItems.length ? <details onToggle={event => setEvidenceOpen(event.currentTarget.open)}>
      <summary>查看约定依据 · {evidenceItems.length}</summary>
      {evidenceOpen ? <div className="task-agreement-evidence-body">{evidenceItems.map((item, index) => <div key={`${item.entry_id}:${item.requirement.id ?? index}`}>
        {unknown.includes(item) || proposed.includes(item) ? <p className="task-record-meta">{unknown.includes(item) ? '适用范围待核对' : '尚未确认的建议'}</p> : null}
        <Statement value={item.requirement} {...props} inlineSources />
      </div>)}</div> : null}
    </details> : null}
    {history.some(item => item.requirement.replaces || item.requirement.change_reason) ? <details><summary>约定变化与此前记录</summary>
      {history.map((item, index) => <div key={index}><Statement value={item.requirement} {...props} />
        {item.requirement.change_reason ? <Statement value={item.requirement.change_reason} {...props} /> : null}</div>)}</details> : null}
  </section>;
}

export function Statement({ value, renderText, onSource, inlineSources = false }: { value: TaskNoteStatement; inlineSources?: boolean } & Pick<TaskNoteEvolutionReaderProps, 'renderText' | 'onSource'>) {
  const [open, setOpen] = useState(false);
  const sources = () => value.sources.map((source, index) => <div className="task-record-source" key={JSON.stringify([source.key, index])}><blockquote>{source.excerpt || '未保留摘录'}</blockquote>
    {onSource ? <Button variant="ghost" size="sm" onClick={event => onSource(source, event.currentTarget)}>打开原来源</Button> : null}</div>);
  return <div className="task-evolution-statement">
    {value.basis !== 'source' ? <span className="task-record-meta">{value.basis === 'manual' ? '人工观察' : '归纳解释，需核对依据'}</span> : null}
    {renderText ? renderText(value.text) : <p>{value.text}</p>}
    {value.sources.length ? inlineSources ? sources() : <details onToggle={event => setOpen(event.currentTarget.open)}><summary>查看依据 · {value.sources.length}</summary>
      {open ? sources() : null}
    </details> : <p className="task-record-meta">未关联原来源。</p>}
    {!onSource && value.sources.length ? <span className="task-record-meta">宿主未提供来源打开能力；可展开已保存摘录。</span> : null}
  </div>;
}

/** Preview and selection share one route; only an actual output can close a requested return. */
function BranchFlow({ node, origin, returnTo, followup, showNode, onSource }: {
  node: TaskNoteEvolutionNode; origin: TaskNoteEvolutionNode | null | undefined; returnTo: TaskNoteEvolutionNode | undefined;
  followup?: TaskNoteBranchFollowup; showNode: (id: string) => void; onSource: TaskNoteEvolutionReaderProps['onSource'];
}) {
  const jump = (stage: TaskNoteEvolutionNode, label: string) => (
    <button className="task-flow-chip" type="button" title={stage.title} onClick={() => showNode(stage.id)}>
      <span className="sr-only">{label}：{stage.title}</span><span aria-hidden="true">{shortGraphLabel(stage.title, 16)}</span>
    </button>
  );
  const round = (event: TaskNoteBranchFollowup['request'], label: string) => onSource
    ? <Button size="sm" variant="ghost" className="task-evolution-inline-round" onClick={click => onSource(event.source, click.currentTarget)}>{label}</Button>
    : <span>{label}</span>;
  return <div className="task-branch-flow-visual" role="group" aria-label="支线流转关系">
    <div className="task-flow-stages">
      {origin ? jump(origin, '分出自') : <span className="task-flow-chip is-muted">来源待核对</span>}
      <YunbaoIcon name="arrow_forward" role="metadata" />
      <span className="task-flow-chip is-active" title={node.title}><span>{shortGraphLabel(node.title, 18)}</span></span>
      <YunbaoIcon name="arrow_forward" role="metadata" />
      {returnTo ? jump(returnTo, '返回') : <span className="task-flow-chip is-muted">{followup && !followup.output
        ? '等待答复' : node.reports.at(-1)?.return_to_node_id || followup?.output
          ? '此前记下的返回位置，在当前主线上找不到' : '还没看到回到主线的记录'}</span>}
    </div>
    {followup ? <div className="task-flow-rounds">
      {round(followup.request, `第 ${followup.request.position} 轮要求返回`)}
      {followup.output ? round(followup.output, `第 ${followup.output.position} 轮回到主线`) : null}
    </div> : null}
  </div>;
}

function NodeDetails({ node, nodes, evolution, showNode, inspect, followup, linkedRounds, correctionDraft, changeDraft, saveCorrection, ...props }: TaskNoteEvolutionReaderProps & {
  followup?: TaskNoteBranchFollowup; linkedRounds?: TaskNoteExecutionState['rounds'];
  node: TaskNoteEvolutionNode; nodes: Map<string, TaskNoteEvolutionNode>; evolution: TaskNoteEvolution; showNode: (id: string) => void; inspect: (id: string) => void;
  correctionDraft?: CorrectionDraft; changeDraft: (draft?: CorrectionDraft) => void; saveCorrection: () => Promise<void>;
}) {
  const report = node.reports.at(-1);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [purpose, setPurpose] = useState<'check' | 'correct' | 'experience' | null>(null);
  const ProcessDetails = 'details';
  if (!report) return <p className="task-record-meta">尚无该阶段的整理判断。</p>;
  const origin = node.origin_node_id ? nodes.get(node.origin_node_id) : null;
  const returnTo = nodes.get(taskNoteReturnTarget(node, evolution, followup) ?? '');
  const structure = [...node.reports].reverse().find(item => item.structure)?.structure;
  const corrections = props.document?.entries.filter(entry => entry.evolution_target?.node_id === node.id) ?? [];
  const responses = new Map(node.reports.flatMap(item => item.observation_responses ?? []).map(item => [item.entry_id, item.response]));
  const correctionForm = props.onCorrect && correctionDraft ? <form className="task-evolution-correction-form" onSubmit={event => { event.preventDefault(); if (!props.correctionDisabled && correctionDraft.text.trim()) void saveCorrection(); }}>
    <label htmlFor={`correction-${node.id}`}>这段理解哪里不对？</label>
    <Textarea id={`correction-${node.id}`} autoFocus={props.view !== 'diagnosis' && !correctionDraft.text} value={correctionDraft.text} maxLength={40000} disabled={props.correctionDisabled}
      placeholder="例如：这条支线是我追加的要求，不是助手自行扩展。" onChange={event => changeDraft({ ...correctionDraft, text: event.target.value, failed: false })} />
    <p className="task-record-meta">只补充记录，下次更新核对；不覆盖旧判断，不改任务执行。</p>
    {correctionDraft.failed ? <p role="alert">更正未确认保存，文字已保留。请重试。{correctionDraft.error ? ` ${correctionDraft.error}` : ''}</p> : null}
    <Button type="submit" size="sm" disabled={props.correctionDisabled || !correctionDraft.text.trim()}>保存更正</Button>
    <Button type="button" variant="ghost" size="sm" disabled={props.correctionDisabled} onClick={() => { changeDraft(); setPurpose(null); }}>放弃更正</Button>
  </form> : null;
  const startCorrection = () => {
    if (!correctionDraft) changeDraft({ text: '', target: { node_id: node.id, report_revision: report.created_revision } });
  };
  const roundLink = (event: TaskNoteBranchFollowup['request'], label?: string) => props.onSource
    ? <Button size="sm" variant="ghost" className="task-evolution-inline-round" onClick={click => props.onSource!(event.source, click.currentTarget)}>{label ?? `第 ${event.position} 轮`}</Button>
    : <span>{label ?? `第 ${event.position} 轮`}</span>;
  const diagnosisBranchContext = node.kind === 'branch' ? <div className="task-record-meta task-evolution-branch-context">{origin ? <p><Button variant="ghost" size="sm" className="task-evolution-return-link" onClick={() => showNode(origin.id)}>分出自：{origin.title}</Button></p> : <p>分出自：还不清楚从哪一步分出</p>}
      {followup ? <div className="task-evolution-branch-followup">
        <p>这项工作涉及 {followup.partialWorkRounds ? `已加载 ${followup.workRounds}` : followup.workRounds} 轮对话。你在{roundLink(followup.request)}要求回到主线。</p>
        {followup.output ? <p>{roundLink(followup.output)}的答复写道：「{followup.output.heading}」</p> : <p>还没看到回到主线后的成果。</p>}
      </div> : null}
      {returnTo ? <Button variant="ghost" size="sm" className="task-evolution-return-link" onClick={() => showNode(returnTo.id)}>返回：{returnTo.title}</Button>
        : !followup ? <p>{report.return_to_node_id ? '此前记下的返回位置，在当前主线上找不到。' : '还没看到回到主线的记录'}</p> : null}
      {!followup ? <p>返回主线或延期不等于问题已解决。</p> : null}</div> : null;
  const directionBranchFlow = props.view === 'direction' && node.kind === 'branch'
    ? <BranchFlow node={node} origin={origin} returnTo={returnTo} followup={followup} showNode={showNode} onSource={props.onSource} />
    : null;
  const questionCount = report.remaining_questions.length;
  const guideTone = questionCount > 0 || report.status === 'blocked' ? 'warn' : 'path';
  const guideMessage = questionCount > 0
    ? `仍待核对：${summarizeInline(report.remaining_questions[0].text, 56)}${questionCount > 1 ? `（共 ${questionCount} 项）` : ''}`
    : report.status === 'blocked'
      ? '本段存在阻塞，建议进入复盘整理纠偏'
      : report.result
        ? `阶段产出：${summarizeInline(report.result.text, 60)}`
        : summarizeInline(report.summary.text, 60);
  const directionGuide = props.view === 'direction' ? <div className="task-direction-guide" data-tone={guideTone}>
    <div className="task-direction-guide-copy">
      <YunbaoIcon name={guideTone === 'warn' ? 'warning' : 'auto_awesome'} role="metadata" />
      <strong>{guideMessage}</strong>
    </div>
    <div className="task-direction-guide-actions">
      <NodeChatSources node={node} runId={props.document!.run_id} onSource={props.onSource} />
      <Button variant="ghost" size="sm" className="task-direction-review-pill" onClick={() => inspect(node.id)}>
        {questionCount > 0 || report.status === 'blocked' ? '去复盘处理' : '去复盘这一段'}<YunbaoIcon name="arrow_forward" />
      </Button>
    </div>
  </div> : null;
  const hasLinkedRounds = Boolean(linkedRounds?.length);
  const directionOfflineFallback = props.view === 'direction' && !hasLinkedRounds ? <div className="task-direction-offline-summary">
    {report.remaining_questions.length ? <section className="task-direction-more-block">
      <h4>仍待核对</h4>
      {report.remaining_questions.map((item, index) => <Statement key={index} value={item} {...props} />)}
    </section> : null}
    <section className="task-direction-more-block">
      <h4>{report.result ? '阶段产出' : '阶段经过'}</h4>
      <Statement value={report.result ?? report.summary} {...props} />
    </section>
  </div> : null;
  const processDetails = <ProcessDetails className="task-review-basis"
    open={props.view === 'direction' && Boolean(correctionDraft || corrections.length || structure) ? true : undefined}>
    {props.view === 'diagnosis'
      ? <><summary>为什么这样判断？查看过程与依据</summary>{diagnosisBranchContext}<Statement value={report.summary} {...props} /></>
      : <><summary>完整背景、来源与更正工具</summary>
        {hasLinkedRounds && report.remaining_questions.length ? <section className="task-direction-more-block">
          <h4>仍待核对</h4>
          {report.remaining_questions.map((item, index) => <Statement key={index} value={item} {...props} />)}
        </section> : null}
        {hasLinkedRounds && report.result ? <section className="task-direction-more-block">
          <h4>阶段产出</h4>
          <Statement value={report.result} {...props} />
        </section> : null}
        {hasLinkedRounds || (report.result && report.summary.text !== report.result.text)
          ? <section className="task-direction-more-block"><h4>阶段说明</h4><Statement value={report.summary} {...props} /></section> : null}
      </>}
    {structure ? <section className="task-evolution-structure" aria-label="归属更正依据">
      <p className="task-record-meta">归属已更正 · {kinds[structure.previous.kind]} → {kinds[structure.corrected.kind]}</p>
      <p className="task-record-meta">{taskNoteEvolutionPositionLabel(structure.previous, [...nodes.values()])} → {taskNoteEvolutionPositionLabel(structure.corrected, [...nodes.values()])}</p>
      <Statement value={structure.reason} {...props} />
      <p className="task-record-meta">只更正记录的归属，不代表执行问题已解决；原关系与解释仍保留。</p>
    </section> : null}
    {corrections.length ? <section aria-label="这段理解的更正" className="task-evolution-corrections">
      {corrections.map(entry => {
        const response = responses.get(entry.id);
        return <div key={entry.id}><p className="task-record-meta">{response ? '已有整理回应，仍需核对' : '用户更正 · 待后续整理回应'}</p>
          <div className="task-evolution-statement">{props.renderText ? props.renderText(entry.task_context.text) : <p>{entry.task_context.text}</p>}</div>
          {response ? <Statement value={response} {...props} /> : <p className="task-record-meta">上方仍是此前解释。下次手动更新时核对；保存更正不会执行任务。</p>}
        </div>;
      })}
    </section> : null}
    {props.view === 'diagnosis' ? <ol className="task-review-flow" aria-label="本段要求、行动与结果对照">
      {([
        ['instruction', '用户要求', 'chat', report.instruction],
        ['choice', '助手行动', 'arrow_forward', report.choice],
        ['result', '当前结果', 'description', report.result],
      ] as const).map(([part, label, icon, value]) => (value || part === 'result') && <li key={part} data-part={part} data-recorded={Boolean(value)}>
        <span className="task-review-step-mark" aria-hidden="true">{value ? <YunbaoIcon name={icon} role="metadata" /> : null}</span>
        <h4>{label}</h4>
        {value ? <Statement value={value} {...props} /> : <p className="task-record-meta">这段还没有记下结果。</p>}
      </li>)}
    </ol> : null}
    {props.view === 'diagnosis' ? <div className="task-review-support" data-paired={report.evidence_refs.length > 0}>
    {report.evidence_refs.length ? <section className="task-review-evidence"><h4><YunbaoIcon name="link" role="metadata" />结果依据</h4>{report.evidence_refs.map(ref => {
      const evidence = props.document?.entries.find(entry => entry.id === ref.entry_id)?.evidence.find(item => item.id === ref.evidence_id);
      return <div key={`${ref.entry_id}:${ref.evidence_id}`}>{evidence ? <>
        <p className="task-review-evidence-caption"><strong>{evidence.scope}</strong>{' '}
          <span className="task-record-meta">{taskNoteEvidenceLabel(evidence)}</span></p>
        <Statement value={evidence} {...props} />
      </> : <p className="task-record-meta">当前记录未包含这条证据，不从其他任务补齐。</p>}</div>;
    })}</section> : null}
    <section className="task-review-questions" data-attention={report.remaining_questions.length > 0}><h4><YunbaoIcon name="help" role="metadata" />仍待核对</h4>{report.remaining_questions.length ? report.remaining_questions.map((item, index) => <Statement key={index} value={item} {...props} />) : <p className="task-record-meta">暂无待确认事项。</p>}</section>
    </div> : null}
    {node.reports.length > 1 ? <details onToggle={event => setHistoryOpen(event.currentTarget.open)}><summary>此前判断 · {node.reports.length - 1}</summary>
      {historyOpen ? node.reports.slice(0, -1).map(old => <section key={old.created_revision}><p className="task-record-meta">历史判断 · {statuses[old.status]}</p><Statement value={old.summary} {...props} />
        {([['当时指示', old.instruction], ['当时选择', old.choice], ['当时结果', old.result]] as const).map(([label, value]) => value ? <section key={label}><h4>{label}</h4><Statement value={value} {...props} /></section> : null)}
        {old.structure ? <><p className="task-record-meta">当时归属更正 · {kinds[old.structure.previous.kind]} → {kinds[old.structure.corrected.kind]}</p>
          <p className="task-record-meta">{taskNoteEvolutionPositionLabel(old.structure.previous, [...nodes.values()])} → {taskNoteEvolutionPositionLabel(old.structure.corrected, [...nodes.values()])}</p>
          <Statement value={old.structure.reason} {...props} /></> : null}
        {old.remaining_questions.map((item, index) => <Statement key={index} value={item} {...props} />)}</section>) : null}
    </details> : null}
    {props.view !== 'diagnosis' && (props.onCorrect || props.onReuseNode) ? <div className="task-direction-inline-tools">
      {props.onCorrect ? correctionForm ?? <Button variant="ghost" size="sm" disabled={props.correctionDisabled} onClick={startCorrection}>更正这段理解</Button> : null}
      {props.onReuseNode ? <Button variant="ghost" size="sm" title="先预览，再选择附入对话、侧聊或收藏" onClick={() => props.onReuseNode!(node.id)}>引用本段内容</Button> : null}
    </div> : props.onReuseNode ? <Button variant="ghost" size="sm" title="先预览，再选择附入对话、侧聊或收藏" onClick={() => props.onReuseNode!(node.id)}>引用本段内容</Button> : null}
    </ProcessDetails>;
  const renderReview = (guide: ReactNode, correction: ReactNode) => {
    const hasPurposes = Boolean(correction || props.onCorrect || props.experienceContent);
    return <>
      {guide}{processDetails}
      {hasPurposes ? <div className="task-review-purposes" aria-label="本段复盘用法">
        {correction ? <ReviewPurpose title="准备纠偏" description="先看建议草稿，再带回主对话。" icon="account_tree" open={purpose === 'check'}
          onToggle={() => setPurpose(purpose === 'check' ? null : 'check')}>{() => correction}</ReviewPurpose> : null}
        {props.onCorrect ? <ReviewPurpose title="更正这段记录" description="只纠正记录的理解，不改变任务执行。" icon="edit" open={purpose === 'correct'}
          onToggle={() => { if (purpose !== 'correct') startCorrection(); setPurpose(purpose === 'correct' ? null : 'correct'); }}>
          {() => correctionForm ?? <p className="task-record-meta">更正已保存。下次更新时核对回应；不代表执行问题已解决。</p>}
        </ReviewPurpose> : null}
        {props.experienceContent ? <ReviewPurpose title="整理为项目经验" description="先看提炼建议，留下下次有用的做法。" icon="bookmark_add" open={purpose === 'experience'}
          onToggle={() => setPurpose(purpose === 'experience' ? null : 'experience')}>
          {() => props.experienceContent!(node.id)}
        </ReviewPurpose> : null}
      </div> : null}
    </>;
  };
  const fallbackBrief = <section className="task-review-brief" aria-label="阶段概述">
    <div className="task-review-brief-heading"><span className="task-record-meta">阶段概述</span></div>
    <h4>{report.summary.text}</h4>
    <div className="task-review-signals" aria-label="结果与待核对范围">
      {report.result ? <section className="task-review-signal" data-kind="result" aria-label="已记录结果">
        <h5><YunbaoIcon name="description" role="metadata" />已记录结果</h5>
        <ul><li><strong>{report.result.text}</strong></li></ul>
      </section> : null}
      {report.remaining_questions.length ? <section className="task-review-signal" data-kind="pending" aria-label="仍待核对">
        <h5><YunbaoIcon name="circle-empty" role="metadata" />仍待核对<span>{report.remaining_questions.length} 项</span></h5>
        <ul>{report.remaining_questions.slice(0, 2).map((q, idx) => <li key={idx}>{q.text}</li>)}</ul>
      </section> : null}
    </div>
  </section>;
  return <div className="task-evolution-diagnosis">{props.view === 'diagnosis'
    ? props.reviewCheckContent?.({ node_id: node.id, report_revision: report.created_revision }, renderReview)
      ?? renderReview(fallbackBrief, null)
    : <>{directionBranchFlow}{directionGuide}{hasLinkedRounds ? <NodeExecutions rounds={linkedRounds!} onSource={props.onSource} /> : directionOfflineFallback}{processDetails}</>}
  </div>;
}

/** One purpose open at a time; visited children and their unsent input stay in place. */
function ReviewPurpose({ title, description, icon, open, onToggle, children }: {
  title: string; description: string; icon: 'account_tree' | 'edit' | 'bookmark_add'; open: boolean; onToggle: () => void; children: () => ReactNode;
}) {
  const id = useId();
  const [visited, setVisited] = useState(false);
  return <section className="task-review-purpose" data-open={open} data-purpose={icon}>
    <button type="button" className="task-review-purpose-title" aria-expanded={open} aria-controls={id} onClick={() => { setVisited(true); onToggle(); }}>
      <span className="task-review-purpose-icon"><YunbaoIcon name={icon} role="metadata" /></span><span><strong>{title}</strong></span>
      <YunbaoIcon name="chevron_right" role="metadata" className="task-evolution-chevron" />
    </button>
    <div id={id} className={`task-evolution-local${open ? ' is-open' : ''}`} aria-hidden={!open} inert={!open}>
      <div className="task-evolution-local-inner">{open || visited ? <div className="task-evolution-local-content"><p className="task-record-meta">{description}</p>{children()}</div> : null}</div>
    </div>
  </section>;
}

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TaskSourceReveal } from './taskNoteSourceTarget';

import type { SubtaskCard, ToolStep } from '../../types';
import type { ToolLogResolver } from '../../services/chatOutputTarget';
import { canonicalToolNameForStep } from '../../services/toolSemantics';
import { ToolStepRenderer } from '../toolRenderers/ToolStepRenderer';
import { teamToolForStep, toolRegistryEntryForStep, toolSummary } from '../toolRenderers/toolRegistry';
import { YunbaoIcon } from '../ui/YunbaoIcon';
import { G2Tooltip } from '../ui/G2Tooltip';
import type { ActivityRunItem, ToolActivityRunItem } from './activityProjection';
import { formatCompactDuration, ThinkingBlock } from './ThinkingBlock';
import { ChatReadingScope, useChatReadingState, useToolReadingSnapshots } from './chatReadingState';

type Translate = (key: string) => string;

type SummaryFragment = { text: string; tone?: 'ar-faint' };
type ActivityLabels = readonly [string, string, string];
const ACTIVITY_COPY: Record<string, ActivityLabels> = {
  read: ['Read {count} file', 'Read {count} files', 'Reading {subject}'],
  bash: ['Ran {count} command', 'Ran {count} commands', 'Running {subject}'],
  grep: ['Searched {count} pattern', 'Searched {count} patterns', 'Searching {subject}'],
  search: ['Ran {count} web search', 'Ran {count} web searches', 'Searching {subject}'],
  glob: ['Matched {count} file pattern', 'Matched {count} file patterns', 'Matching {subject}'],
  ls: ['Listed {count} directory', 'Listed {count} directories', 'Listing {subject}'],
  web_fetch: ['Fetched {count} page', 'Fetched {count} pages', 'Fetching {subject}'],
  edit: ['Made {count} edit', 'Made {count} edits', 'Editing {subject}'],
  write: ['Wrote {count} file', 'Wrote {count} files', 'Writing {subject}'],
};
const TEAM_COPY: Record<NonNullable<ReturnType<typeof teamToolForStep>>, ActivityLabels> = {
  spawn_expert: ['{count} delegation', '{count} delegations', 'Delegating {subject}'],
  continue_expert: ['{count} follow-up', '{count} follow-ups', 'Continuing {subject}'],
  wait_experts: ['{count} wait', '{count} waits', 'Waiting for {subject}'],
  list_agents: ['{count} expert lookup', '{count} expert lookups', 'Listing experts'],
  steer_expert: ['{count} instruction', '{count} instructions', 'Guiding expert'],
  interrupt_expert: ['{count} stop request', '{count} stop requests', 'Requesting stop'],
};

function activityKind(step: ToolStep): string {
  const kind = canonicalToolNameForStep(step);
  if (kind === 'multi_edit') return 'edit';
  return teamToolForStep(step) ?? (Object.hasOwn(ACTIVITY_COPY, kind) ? kind : 'other');
}

const CATEGORY_COPY: Record<string, ActivityLabels> = { ...ACTIVITY_COPY, ...TEAM_COPY };

/** Published category/fragment rules, fed only by Yunbao tool facts. */
function summaryClauses(items: ActivityRunItem[], current: ActivityRunItem | null, t: Translate): SummaryFragment[][] {
  const clauses: SummaryFragment[][] = [];
  if (current?.type === 'thinking') clauses.push([{text: t('Thinking…')}]);
  else if (current?.type === 'tool') {
    const copy = CATEGORY_COPY[activityKind(current.step)];
    const subject = toolSummary(current.step, t);
    clauses.push([{text: copy && (!copy[2].includes('{subject}') || subject)
      ? t(copy[2]).replace('{subject}', () => subject ?? '') : t('activity.busy')}]);
  }
  const groups = new Map<string, { count: number; failed: number }>();
  let cancelled = 0;
  for (const item of items) {
    if (item.type !== 'tool' || item === current
      || item.step.status === 'running' || item.step.status === 'awaiting') continue;
    // Yunbao cancellation is not a successful call and has no upstream equivalent.
    if (item.step.status === 'cancelled') { cancelled += 1; continue; }
    const kind = activityKind(item.step);
    const group = groups.get(kind) ?? {count: 0, failed: 0};
    group.count += 1;
    if (item.step.status === 'failed') group.failed += 1;
    groups.set(kind, group);
  }
  for (const [kind, group] of groups) {
    const keys = CATEGORY_COPY[kind] ?? ['{count} tool call', '{count} tool calls'];
    let text = t(keys[group.count === 1 ? 0 : 1]).replace('{count}', String(group.count));
    if (current) text = `${t('activity.liveDonePrefix')}${text}`;
    const fragments: SummaryFragment[] = [{text, tone: current ? 'ar-faint' : undefined}];
    if (group.failed) fragments.push({
      text: t(' ({count} failed)').replace('{count}', String(group.failed)),
    });
    clauses.push(fragments);
  }
  if (cancelled) clauses.push([{text: t(cancelled === 1 ? 'Cancelled {count} tool call' : 'Cancelled {count} tool calls').replace('{count}', String(cancelled)), tone: 'ar-faint'}]);
  return clauses;
}

export interface ActivityRunProps {
  sourceReveal?: TaskSourceReveal;
  onSourceReady?: () => void;
  items: ActivityRunItem[];
  t: Translate;
  forceOpen?: boolean;
  onOpenFile?: (path: string, line?: number) => void;
  onRevealFile?: (path: string) => void;
  resolveToolLog?: ToolLogResolver;
  onOpenToolDiff?: (toolId: string) => void;
  resolveAgentTaskId?: (toolCallId: string) => string | undefined;
  resolveSwarmMembers?: (toolCallId: string) => readonly SubtaskCard[];
  onOpenAgent?: (subtaskId: string) => void;
  workspaceRunId?: string;
  foregroundShellStepId?: string;
  onMoveToBackground?: () => void | Promise<void>;
}

export interface ToolDisclosureState {
  openIds: ReadonlySet<string>;
  autoOpenedIds: ReadonlySet<string>;
}

function shouldAutoOpenTool(item: ToolActivityRunItem): boolean {
  return toolRegistryEntryForStep(item.step).autoOpen;
}

/** Fixed G2 gives every ToolDisclosure/standalone tool its own one-shot disclosure state. */
export function createToolDisclosureState(
  items: readonly ToolActivityRunItem[],
  read?: (id: string) => {open: boolean; autoOpened: boolean} | undefined,
): ToolDisclosureState {
  const autoOpenedIds = new Set(
    items.filter(shouldAutoOpenTool).map((item) => item.step.id),
  );
  const openIds = new Set(autoOpenedIds);
  for (const item of items) {
    const saved = read?.(item.step.id);
    if (!saved) continue;
    if (saved.open) openIds.add(item.step.id); else openIds.delete(item.step.id);
    if (saved.autoOpened) autoOpenedIds.add(item.step.id); else autoOpenedIds.delete(item.step.id);
  }
  return {openIds, autoOpenedIds};
}

export function reconcileToolDisclosureState(
  current: ToolDisclosureState,
  items: readonly ToolActivityRunItem[],
): ToolDisclosureState {
  const pending = items
    .filter(shouldAutoOpenTool)
    .map((item) => item.step.id)
    .filter((id) => !current.autoOpenedIds.has(id));
  if (!pending.length) return current;
  return {
    openIds: new Set([...current.openIds, ...pending]),
    autoOpenedIds: new Set([...current.autoOpenedIds, ...pending]),
  };
}

export function toggleToolDisclosureState(
  current: ToolDisclosureState,
  toolId: string,
): ToolDisclosureState {
  const openIds = new Set(current.openIds);
  if (openIds.has(toolId)) openIds.delete(toolId);
  else openIds.add(toolId);
  return { ...current, openIds };
}

/** Latest G2 ActivityRun owner for one contiguous run of thinking/tool blocks. */
export function ActivityRun({
  items,
  t,
  forceOpen = false,
  onOpenFile,
  onRevealFile,
  resolveToolLog,
  onOpenToolDiff,
  resolveAgentTaskId,
  resolveSwarmMembers,
  onOpenAgent,
  workspaceRunId,
  foregroundShellStepId,
  onMoveToBackground,
  sourceReveal,
  onSourceReady,
}: ActivityRunProps) {
  const tools = useMemo(() => items.filter((item): item is Extract<ActivityRunItem, { type: 'tool' }> => (
    item.type === 'tool'
  )), [items]);
  const snapshots = useToolReadingSnapshots();
  const [toolState, setToolState] = useState(() => ({tools, disclosure:createToolDisclosureState(tools, snapshots.read)}));
  if (toolState.tools !== tools) {
    const known = new Set(toolState.tools.map(item => item.step.id));
    const added = createToolDisclosureState(tools.filter(item => !known.has(item.step.id)), snapshots.read);
    setToolState({tools, disclosure:reconcileToolDisclosureState({
      openIds:new Set([...toolState.disclosure.openIds, ...added.openIds]),
      autoOpenedIds:new Set([...toolState.disclosure.autoOpenedIds, ...added.autoOpenedIds]),
    }, tools)});
  }
  const toolDisclosure = toolState.disclosure;
  const setToolDisclosure = (update: (current: ToolDisclosureState) => ToolDisclosureState) =>
    setToolState(current => ({...current, disclosure:update(current.disclosure)}));
  useLayoutEffect(() => {
    for (const item of tools) snapshots.write(item.step.id,
      toolDisclosure.openIds.has(item.step.id), toolDisclosure.autoOpenedIds.has(item.step.id));
  }, [tools, toolDisclosure, snapshots]);
  const isRunning = items.some((item) => (
    item.type === 'thinking'
      ? item.streaming
      : item.step.status === 'running' || item.step.status === 'awaiting'
  ));
  const failed = tools.some((item) => item.step.status === 'failed');
  const cancelled = tools.some((item) => item.step.status === 'cancelled');
  // A later answer can keep the turn live after this group has settled.
  // Only the group's canonical thinking/tool facts own its execution state.
  const streaming = isRunning;
  const aggregateStatus = streaming ? 'running' : failed ? 'error' : cancelled ? 'cancelled' : 'done';
  const [open, setOpen] = useChatReadingState('activity-open', forceOpen || streaming);
  const revealToolId = sourceReveal
    ? tools.find(item => item.blockId === sourceReveal.blockId && item.step.id === sourceReveal.toolId)?.step.id
    : undefined;
  useEffect(() => {
    if (!sourceReveal || !revealToolId) return;
    setOpen(true);
    setToolDisclosure(current => current.openIds.has(revealToolId) ? current : {
      ...current, openIds: new Set([...current.openIds, revealToolId]),
    });
  }, [sourceReveal, revealToolId]);
  useLayoutEffect(() => {
    if (sourceReveal && revealToolId && open && toolDisclosure.openIds.has(revealToolId)) onSourceReady?.();
  }, [sourceReveal, revealToolId, open, toolDisclosure, onSourceReady]);
  const previousRunning = useRef(streaming);
  const observedStart = useRef<number | null>(null);
  const [durationMs, setDurationMs] = useState<number | undefined>();

  const tail = items.at(-1) ?? null;
  const current = (() => {
    if (streaming && tail?.type === 'thinking') return tail;
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index];
      if (
        item?.type === 'tool'
        && (item.step.status === 'running' || item.step.status === 'awaiting')
      ) return item;
    }
    return null;
  })();
  const activityClauses = useMemo(() => summaryClauses(items, current, t), [items, current, t]);
  const duration = durationMs === undefined ? '' : formatCompactDuration(durationMs);
  const clauses = duration ? [...activityClauses, [{text: duration, tone: 'ar-faint' as const}]] : activityClauses;
  const plainSummary = clauses.map(clause => clause.map(fragment => fragment.text).join('')).join(' · ');

  useEffect(() => {
    if (streaming && !previousRunning.current) setOpen(true);
    else if (!streaming && previousRunning.current) setOpen(false);
    previousRunning.current = streaming;
    if (streaming) {
      observedStart.current = Date.now();
      setDurationMs(undefined);
      const timer = window.setInterval(() => setDurationMs(Date.now() - observedStart.current!), 1_000);
      return () => window.clearInterval(timer);
    }
    if (observedStart.current !== null) {
      setDurationMs(Date.now() - observedStart.current);
      observedStart.current = null;
    }
  }, [streaming]);

  // Clock ticks change the summary only, not tool lookup/Markdown/body work.
  const rows = useMemo(() => items.map((item) => {
    if (item.type === 'thinking') {
      return (
        <ChatReadingScope key={item.blockId} blockId={item.blockId}><ThinkingBlock
          text={item.text}
          streaming={item.streaming}
          instantReveal={forceOpen}
        /></ChatReadingScope>
      );
    }
    const subtaskId = resolveAgentTaskId?.(item.step.id);
    return (
      <ChatReadingScope key={item.blockId} blockId={item.step.id}><ToolStepRenderer
        sourceBlockId={item.blockId}
        step={item.step}
        open={toolDisclosure.openIds.has(item.step.id)}
        onToggle={() => setToolDisclosure((current) => (
          toggleToolDisclosureState(current, item.step.id)
        ))}
        t={t}
        onOpenFile={onOpenFile}
        onRevealFile={onRevealFile}
        onOpenOutput={resolveToolLog?.(item.step)}
        onOpenToolDiff={onOpenToolDiff}
        onOpenAgent={subtaskId && onOpenAgent ? () => onOpenAgent(subtaskId) : undefined}
        swarmMembers={resolveSwarmMembers?.(item.step.id)}
        workspaceRunId={workspaceRunId}
        onMoveToBackground={
          item.step.id === foregroundShellStepId ? onMoveToBackground : undefined
        }
      /></ChatReadingScope>
    );
  }), [items, forceOpen, toolDisclosure, t, onOpenFile, onRevealFile, resolveToolLog,
    onOpenToolDiff, resolveAgentTaskId, resolveSwarmMembers, onOpenAgent,
    workspaceRunId, foregroundShellStepId, onMoveToBackground]);

  if (!items.length) return null;

  if (items.length === 1) {
    return rows[0] ?? null;
  }

  const expanded = forceOpen || open;
  return (
    <section
      data-testid="activity-run"
      data-reference-component="activity-run"
      data-activity-count={items.length}
      data-activity-state={aggregateStatus}
      className={`activity-run${expanded ? ' open' : ''}`}
    >
      <div className="ar-top"><G2Tooltip content={plainSummary}><button
        type="button"
        className={`ar-head${forceOpen ? ' is-static' : ''}`}
        aria-expanded={expanded}
        onClick={() => {
          if (!forceOpen) setOpen((value) => !value);
        }}
      >
        <span className="ar-sr-only" role="status" aria-label={aggregateStatus}>{aggregateStatus}</span>
        <span className="ar-sum">
          {clauses.map((clause, index) => <Fragment key={index}>
            {index > 0 ? <span className="ar-sep"> · </span> : null}
            {clause.map((fragment, part) => <span key={part} className={fragment.tone}>{fragment.text}</span>)}
          </Fragment>)}
        </span>
        <YunbaoIcon
          name="chevron_right"
          role="metadata"
          className="ar-car"
        />
      </button></G2Tooltip></div>
      <div className={`ar-body${expanded ? ' open' : ''}`} inert={!expanded}>
        <div className="ar-body-inner">{rows}</div>
      </div>
    </section>
  );
}

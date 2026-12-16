/**
 * D11 / Kimi ChatDock adaptation — current work tray above the composer.
 * Operational work is grouped behind one tab row for its full lifecycle.
 */
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  BackgroundJob,
  ForegroundShell,
  AgentGoal,
  PlanCard,
  QuestionCard as QuestionCardData,
  QuestionResponse,
  SubtaskCard,
  TodoItem,
} from '../../types';
import { FilesChangedChips } from '../FilesChangedChips';
import { visibleWorkspaceOutputPaths } from '../../services/workspacePathLinks';
import { ForegroundShellAction } from '../toolRenderers/ForegroundShellAction';
import type { YunbaoIconName } from '../ui/YunbaoIcon';
import { ApprovalCard } from './ApprovalCard';
import { QuestionCard } from './QuestionCard';
import { QuestionCardView, questionItems } from '../QuestionCardView';
import { WorkPanelHead } from './WorkPanelHead';
import { WorkPill, WorkPillRail } from './WorkPill';
import { GoalPanel } from './GoalPanel';
import { PlanPanel } from './PlanPanel';
import { SubagentGrid } from './SubagentGrid';
import {
  TasksPane,
  backgroundJobRow,
} from './TasksPane';
import { TodoCard, todoCountLabel } from './TodoCard';
import type {
  ChatDockStateProjection,
  ChatDockQuestionReceipt,
} from '../chatFeedProjection';
import type { YunbaoRuntimeCapabilities } from '../../services/yunbaoRuntimePort';
import { RuntimeCapabilityUnavailable } from '../ui/RuntimeCapabilityUnavailable';
import { SegmentedControl } from '../ui/SegmentedControl';
import { G2StatusDot } from '../ui/G2StatusDot';

type DockWorkRecord = Pick<BackgroundJob, 'status'> | Pick<SubtaskCard, 'status'>;
const isActiveWork = (item: DockWorkRecord) => ['queued', 'running', 'waiting'].includes(item.status);
export type DockWorkFilter = 'recent' | 'running' | 'done' | 'all';

/** Published ChatDock recent view: running tasks followed by five latest finished tasks. */
export function filterDockWork<T extends DockWorkRecord & {
  createdAt?: string;
  completedAt?: string;
  started_at?: number;
  finished_at?: number | null;
}>(
  items: readonly T[], filter: DockWorkFilter,
): T[] {
  if (filter === 'all') return [...items];
  if (filter === 'running') return items.filter(isActiveWork);
  const finished = items.filter(item => !isActiveWork(item));
  if (filter === 'done') return finished;
  const recordedTime = (item: T) => {
    const timestamp = item.completedAt ?? item.createdAt;
    return timestamp === undefined
      ? (item.finished_at ?? item.started_at ?? 0) * 1000
      : Date.parse(timestamp);
  };
  return [
    ...items.filter(isActiveWork),
    // Equal or absent times retain latest observed arrival, not the oldest five.
    ...finished.reverse().sort((a, b) => recordedTime(b) - recordedTime(a)).slice(0, 5),
  ];
}

export function dockWorkStatus(items: readonly DockWorkRecord[]): {
  running: number;
  failed: number;
  total: number;
} {
  return {
    running: items.filter((item) => item.status === 'running').length,
    failed: items.filter((item) => item.status === 'failed').length,
    total: items.length,
  };
}

export type ChatDockWorkPanel = 'goal' | 'plan' | 'questions' | 'background' | 'subtasks' | 'todos' | 'outputs';

export type ChatDockSourceTarget = { panel: 'questions' | 'plan'; receiptId?: string };
export type ChatDockWorkTrayHandle = { openSource(target: ChatDockSourceTarget): boolean };

export function nextDockWorkPanel(
  current: ChatDockWorkPanel | null,
  requested: ChatDockWorkPanel,
): ChatDockWorkPanel | null {
  return current === requested ? null : requested;
}

export type ChatDockWorkTrayProps = {
  sourceHandleRef?: React.Ref<ChatDockWorkTrayHandle>;
  jobs: BackgroundJob[];
  todos?: TodoItem[];
  todoActivity?: ChatDockStateProjection['todoActivity'];
  subtasks?: SubtaskCard[];
  outputFiles?: string[];
  goal?: AgentGoal | null;
  plan?: PlanCard | null;
  questionReceipts?: ChatDockQuestionReceipt[];
  /** Initial disclosure for an explicit host; runtime updates never auto-open a panel. */
  defaultPanel?: ChatDockWorkPanel | null;
  t: (key: string) => string;
  onKillJob: (jobId: string) => void | Promise<void>;
  onOpenSubtaskDetail?: (subtaskId: string) => void;
  activeAgentDetailId?: string | null;
  onOpenOutput?: (path: string, runId?: string) => void;
  onRevealOutput?: (path: string, runId?: string) => void;
  runId?: string;
  foregroundShell?: ForegroundShell | null;
  onMoveForegroundToBackground?: () => void | Promise<void>;
  runtimeCapabilities?: Pick<
    YunbaoRuntimeCapabilities,
    'backgroundCommands' | 'fileArtifacts'
  >;
};

type WorkTab = {
  id: ChatDockWorkPanel;
  label: string;
  count: string;
  failed: number;
  iconName: YunbaoIconName;
  priority?: number;
};

/**
 * Single live-work owner adapted from upstream ChatDock. Only one category is
 * expanded at once; the panel is an overlay above the stable accessory rail,
 * so opening it does not change composer clearance or Timeline scroll geometry.
 */
export function ChatDockWorkTray({
  sourceHandleRef,
  jobs,
  todos = [],
  todoActivity,
  subtasks = [],
  outputFiles = [],
  goal = null,
  plan = null,
  questionReceipts = [],
  defaultPanel,
  t,
  onKillJob,
  onOpenSubtaskDetail,
  activeAgentDetailId = null,
  onOpenOutput,
  onRevealOutput,
  runId,
  foregroundShell,
  onMoveForegroundToBackground,
  runtimeCapabilities,
}: ChatDockWorkTrayProps) {
  const backgroundCommandsAvailable = runtimeCapabilities?.backgroundCommands !== false;
  const fileArtifactsAvailable = runtimeCapabilities?.fileArtifacts !== false;
  const visibleOutputFiles = visibleWorkspaceOutputPaths(outputFiles);
  const jobStatus = dockWorkStatus(jobs);
  const subtaskStatus = dockWorkStatus(subtasks);
  const queued = subtasks.filter(item => item.status === 'queued').length;
  const waiting = subtasks.filter(item => item.status === 'waiting').length;
  const memberSummary = [
    subtaskStatus.running && `${subtaskStatus.running} ${t('Running')}`,
    queued && `${queued} ${t('Queued')}`,
    waiting && `${waiting} ${t('Waiting')}`,
  ].filter(Boolean).join(' · ');
  const [jobFilter, setJobFilter] = useState<DockWorkFilter>('recent');
  const [agentFilter, setAgentFilter] = useState<DockWorkFilter>('recent');
  const visibleSubtasks = filterDockWork(subtasks.map((card, index) => ({
    ...card, swarmIndex: card.swarmIndex ?? index,
  })), agentFilter);
  const taskRows = useMemo(() => filterDockWork(jobs, jobFilter).map(job => backgroundJobRow(job, t, backgroundCommandsAvailable)),
    [backgroundCommandsAvailable, jobs, jobFilter, t]);
  const filterOptions = [
    { id: 'recent', label: t('Recent'), icon: 'schedule' },
    { id: 'running', label: t('Active tasks'), icon: 'play_arrow' },
    { id: 'done', label: t('Completed tasks'), icon: 'check_circle' },
    { id: 'all', label: t('All'), icon: 'view_list' },
  ] as const;
  const [activePanel, setActivePanel] = useState<ChatDockWorkPanel | null>(defaultPanel ?? null);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const directMember = subtasks.length === 1 && onOpenSubtaskDetail ? subtasks[0] : undefined;
  const trayRef = useRef<HTMLDivElement>(null);
  const tabButtonRefs = useRef<Partial<Record<ChatDockWorkPanel, HTMLButtonElement | null>>>({});
  const previousRunIdRef = useRef(runId);

  const tabs = useMemo<WorkTab[]>(() => {
    const next: WorkTab[] = [];
    if (goal) next.push({
      id: 'goal',
      label: t('Goal'),
      count: goal.done ? t('Done') : `${Math.max(0, Math.min(100, goal.progress))}%`,
      failed: 0,
      iconName: 'target',
      priority: goal.done ? 0 : Number.MAX_SAFE_INTEGER,
    });
    if (plan) next.push({
      id: 'plan',
      label: t('Plan'),
      count: String(plan.steps.length),
      failed: plan.status === 'cancelled' ? 1 : 0,
      iconName: 'edit_note',
      priority: plan.status === 'pending' ? Number.MAX_SAFE_INTEGER : 0,
    });
    if (questionReceipts.length > 0) next.push({
      id: 'questions',
      label: t('Questions'),
      count: String(questionReceipts.reduce((sum, receipt) => sum + questionItems(receipt.card).length, 0)),
      failed: 0,
      iconName: 'help',
    });
    if (jobs.length > 0) next.push({
      id: 'background',
      label: t('Background tasks'),
      count: String(jobStatus.total),
      failed: jobStatus.failed,
      iconName: 'terminal',
      priority: jobStatus.running ? Number.MAX_SAFE_INTEGER : 0,
    });
    if (subtasks.length > 0) next.push({
      id: 'subtasks',
      label: t('Background agents'),
      count: String(subtaskStatus.total),
      failed: subtaskStatus.failed,
      iconName: 'sparkles',
      priority: memberSummary ? Number.MAX_SAFE_INTEGER : 0,
    });
    if (todos.length > 0) next.push({
      id: 'todos',
      label: t(todoActivity?.period === 'previous' ? 'Previous task progress'
        : todoActivity?.period === 'current' ? 'Current progress' : 'Task checklist'),
      count: todoCountLabel(todos),
      failed: 0,
      iconName: todos.every(item => item.status === 'completed') ? 'checklist' : 'format_list_bulleted',
      priority: todoActivity?.runningIds.size ? Number.MAX_SAFE_INTEGER : 0,
    });
    if (visibleOutputFiles.length > 0) next.push({
      id: 'outputs',
      label: t('Work products'),
      count: String(visibleOutputFiles.length),
      failed: 0,
      iconName: 'folder_special',
    });
    return next;
  }, [
    jobStatus.failed,
    jobStatus.total,
    jobStatus.running,
    goal,
    jobs.length,
    subtasks.length,
    plan,
    questionReceipts,
    subtaskStatus.failed,
    subtaskStatus.total,
    memberSummary,
    t,
    todos,
    todoActivity,
    visibleOutputFiles.length,
  ]);
  const activeTab = tabs.find((tab) => tab.id === activePanel);
  const pendingSourceRef = useRef<ChatDockSourceTarget | null>(null);
  const focusSource = (target: ChatDockSourceTarget) => {
    const panel = trayRef.current?.querySelector<HTMLElement>(`#dock-work-panel-${target.panel}`);
    if (!panel) return false;
    const node = target.receiptId
      ? Array.from(panel.querySelectorAll<HTMLElement>('[data-question-receipt]'))
        .find((item) => item.dataset.questionReceipt === target.receiptId)
      : panel;
    if (!node) return false;
    node.focus({ preventScroll: true });
    const body = panel.querySelector<HTMLElement>('.g2-dock-work-body');
    if (body && node !== panel) body.scrollTop += node.getBoundingClientRect().top - body.getBoundingClientRect().top;
    return true;
  };
  useImperativeHandle(sourceHandleRef, () => ({
    openSource(target) {
      if (!tabs.some((tab) => tab.id === target.panel)) return false;
      if (target.receiptId && !questionReceipts.some((item) => item.id === target.receiptId)) return false;
      pendingSourceRef.current = target;
      setActivePanel(target.panel);
      if (focusSource(target)) pendingSourceRef.current = null;
      return true;
    },
  }));
  useLayoutEffect(() => {
    if (previousRunIdRef.current !== runId) {
      pendingSourceRef.current = null;
      return;
    }
    const target = pendingSourceRef.current;
    if (target && focusSource(target)) pendingSourceRef.current = null;
  });

  useLayoutEffect(() => {
    if (activePanel !== 'subtasks') return;
    const body = trayRef.current?.querySelector<HTMLElement>('.g2-dock-work-body');
    if (!body) return;
    // WebKit can stretch a newly mounted flex/grid child behind the native
    // scrollbar. The original panel owns its actual content-box width.
    const style = getComputedStyle(body);
    body.style.setProperty('--dock-work-body-width', `${body.clientWidth
      - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)}px`);
    const observer = new ResizeObserver(([entry]) => {
      body.style.setProperty('--dock-work-body-width', `${entry.contentRect.width}px`);
    });
    observer.observe(body);
    return () => observer.disconnect();
  }, [activePanel]);

  useEffect(() => {
    if (selectedJobId && !jobs.some((job) => job.id === selectedJobId)) {
      setSelectedJobId(null);
    }
  }, [jobs, selectedJobId]);

  useEffect(() => {
    const sessionChanged = previousRunIdRef.current !== runId;
    previousRunIdRef.current = runId;
    if (sessionChanged) {
      pendingSourceRef.current = null;
      setJobFilter('recent');
      setAgentFilter('recent');
      setSelectedJobId(null);
      setActivePanel(
        defaultPanel && tabs.some((tab) => tab.id === defaultPanel) ? defaultPanel : null,
      );
      return;
    }
    if (activePanel && !tabs.some((tab) => tab.id === activePanel)) {
      setActivePanel(null);
    }
  }, [
    activePanel,
    defaultPanel,
    runId,
    tabs,
  ]);

  useEffect(() => {
    if (!activePanel) return undefined;
    const closeActivePanel = () => {
      const closingPanel = activePanel;
      setActivePanel(null);
      window.requestAnimationFrame(() => tabButtonRefs.current[closingPanel]?.focus());
    };
    const closeOutside = (event: MouseEvent) => {
      // Pointer dismissal keeps the clicked control's focus; only Escape
      // restores focus to the work tab that opened the panel.
      if (!trayRef.current?.contains(event.target as Node)) setActivePanel(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape' || event.repeat || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      closeActivePanel();
    };
    document.addEventListener('mousedown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [activePanel]);

  if (tabs.length === 0 && !foregroundShell) return null;

  return (
    <div
      ref={trayRef}
      data-testid="chat-dock-work-tray"
      data-chat-frame-surface="work-panel"
      data-surface-depth="single"
      data-dock-presentation="upstream-flat"
      aria-label={t('Current work')}
      className="g2-dock-work-tray"
    >
      {activePanel && activeTab ? (
        <section
          data-testid={`dock-work-panel-${activePanel}`}
          id={`dock-work-panel-${activePanel}`}
          tabIndex={-1}
          data-dock-panel-layout="overlay"
          aria-label={activeTab.label}
          className={`g2-dock-work-panel panel-${activePanel === 'background'
            ? 'bash'
            : activePanel === 'subtasks'
              ? 'subagent'
              : activePanel}`}
        >
          {activePanel !== 'questions' ? <WorkPanelHead
            icon={activeTab.iconName}
            title={activeTab.label}
            count={activePanel === 'background'
              ? `${jobStatus.running} ${t('Running')}`
              : activePanel === 'subtasks'
                ? memberSummary
              : activeTab.count}
            actions={activePanel === 'background' || activePanel === 'subtasks' ? <SegmentedControl<DockWorkFilter>
              value={activePanel === 'background' ? jobFilter : agentFilter}
              onChange={activePanel === 'background' ? setJobFilter : setAgentFilter}
              options={filterOptions} ariaLabel={t('Filter work')} /> : undefined}
          /> : null}
          <div className="g2-dock-work-body">
            {activePanel === 'goal' && goal ? (
              <GoalPanel goal={goal} t={t} />
            ) : null}
            {activePanel === 'plan' && plan ? (
              <PlanPanel plan={plan} t={t} />
            ) : null}
            {activePanel === 'questions' ? questionReceipts.map(receipt => (
              <div key={receipt.id} data-question-receipt={receipt.id} tabIndex={-1}>
                <QuestionCardView card={receipt.card} t={t} />
              </div>
            )) : null}
            {activePanel === 'background' ? (
              <>
                {!backgroundCommandsAvailable ? (
                  <RuntimeCapabilityUnavailable capability="backgroundCommands" t={t} />
                ) : null}
                <TasksPane
                  rows={taskRows}
                  t={t}
                  selectedId={selectedJobId}
                  onSelect={(id) => setSelectedJobId((current) => current === id ? null : id)}
                  onStop={backgroundCommandsAvailable ? onKillJob : undefined}
                  empty={<div className="g2-work-empty">{t('No matching background tasks')}</div>}
                />
              </>
            ) : null}
            {activePanel === 'subtasks' ? (
              <>
                <SubagentGrid
                  cards={visibleSubtasks}
                  t={t}
                  selectedId={activeAgentDetailId}
                  onSelect={onOpenSubtaskDetail}
                />
                {visibleSubtasks.length === 0 ? <div className="g2-work-empty">{t('No matching background agents')}</div> : null}
              </>
            ) : null}
            {activePanel === 'todos' ? (
              <TodoCard todos={todos} t={t} heading={activeTab.label} activity={todoActivity} />
            ) : null}
            {activePanel === 'outputs' ? (
              <>
                {!fileArtifactsAvailable ? (
                  <RuntimeCapabilityUnavailable capability="fileArtifacts" t={t} />
                ) : null}
                <FilesChangedChips
                  paths={visibleOutputFiles}
                  label={t('Work products')}
                  surface="dock"
                  runId={runId}
                  onOpen={onOpenOutput}
                  onReveal={onRevealOutput}
                  revealLabel={t('Show in Finder')}
                  disabled={!fileArtifactsAvailable}
                />
              </>
            ) : null}
          </div>
        </section>
      ) : null}

      <WorkPillRail hasWork={tabs.length > 0 || Boolean(foregroundShell)}
        layoutKey={[runId, foregroundShell?.command, ...tabs.map(tab => `${tab.id}:${tab.label}:${tab.count}:${tab.failed}:${tab.priority}`)].join('|')}>
            {foregroundShell && onMoveForegroundToBackground && backgroundCommandsAvailable ? (
              <ForegroundShellAction
                command={foregroundShell.command}
                label={t('Move to background')}
                presentation="dock"
                data-pill="foreground"
                onMoveToBackground={onMoveForegroundToBackground}
              />
            ) : null}
            {tabs.map((tab) => {
              const selected = activePanel === tab.id;
              const running = tab.id === 'background' ? jobStatus.running
                : tab.id === 'subtasks' ? subtaskStatus.running : undefined;
              const countLabel = tab.id === 'subtasks' ? memberSummary : tab.id === 'plan' ? undefined
                : running !== undefined ? running > 0 ? `${running} ${t('Running')}` : undefined
                  : tab.id === 'todos' ? tab.count : `(${tab.count})`;
              return (
                <WorkPill
                  key={tab.id}
                  icon={tab.iconName}
                  label={tab.label}
                  meta={tab.id === 'subtasks' && (queued || waiting) ? <span className="dw-count">{memberSummary}</span> : running !== undefined ? running > 0 ? (
                    <span className="dw-running"><G2StatusDot status="running" />{running}</span>
                  ) : null : tab.id !== 'plan' ? (
                    <span className="dw-count">{countLabel}</span>
                  ) : null}
                  aria-label={`${tab.label}${countLabel ? ` ${countLabel}` : ''}${tab.failed > 0 ? ` · ${tab.failed} ${t('Failed')}` : ''}`}
                  failed={tab.failed}
                  selected={selected}
                  data-pill={tab.id}
                  data-pill-priority={tab.priority ?? 0}
                  ref={(node) => {
                    tabButtonRefs.current[tab.id] = node;
                  }}
                  data-testid={`dock-work-tab-${tab.id}`}
                  aria-controls={tab.id === 'subtasks' && directMember ? undefined : `dock-work-panel-${tab.id}`}
                  onClick={() => {
                    if (tab.id === 'subtasks' && directMember && onOpenSubtaskDetail) {
                      setActivePanel(null);
                      onOpenSubtaskDetail(directMember.id);
                      return;
                    }
                    const next = nextDockWorkPanel(activePanel, tab.id);
                    setActivePanel(next);
                  }}
                />
              );
            })}
      </WorkPillRail>
    </div>
  );
}

export type PendingDockQuestion = {
  card: QuestionCardData;
  identity?: string;
  busy?: boolean;
  error?: string;
  onAnswer: (response: QuestionResponse) => void;
};

export type PendingDockApproval = {
  card: PlanCard;
  identity?: string;
  busy?: boolean;
  error?: string;
  stepComments?: string[];
  onStepCommentChange?: (index: number, value: string) => void;
  onOpenFile?: (path: string) => void;
  onApprove: (scope: 'once' | 'session') => void;
  onReject: () => void;
  onFeedback?: (feedback: string) => void;
};

export type ChatDockInteraction = 'question' | 'approval' | 'composer';

export function resolveChatDockInteraction({
  question,
  approval,
}: {
  question?: QuestionCardData | null;
  approval?: PlanCard | null;
}): ChatDockInteraction {
  if (question?.status === 'pending') return 'question';
  if (approval?.status === 'pending') return 'approval';
  return 'composer';
}

export type ChatDockProps = {
  sourceHandleRef?: React.Ref<ChatDockWorkTrayHandle>;
  projection: ChatDockStateProjection;
  t: (key: string) => string;
  onKillJob: (jobId: string) => void | Promise<void>;
  onOpenSubtaskDetail?: (subtaskId: string) => void;
  activeAgentDetailId?: string | null;
  onOpenOutput?: (path: string, runId?: string) => void;
  onRevealOutput?: (path: string, runId?: string) => void;
  onMoveForegroundToBackground?: () => void | Promise<void>;
  pendingQuestion?: Omit<PendingDockQuestion, 'card'> | null;
  pendingApproval?: Omit<PendingDockApproval, 'card'> | null;
  prelude?: React.ReactNode;
  composer: React.ReactNode;
  onHeightChange?: (height: number) => void;
  runtimeCapabilities?: Pick<
    YunbaoRuntimeCapabilities,
    'humanDecision' | 'backgroundCommands' | 'fileArtifacts'
  >;
};

/**
 * The only live Dock owner. It receives one already-normalized run snapshot,
 * renders live work controls, and chooses exactly one interaction surface.
 * Timeline cards never share these pending callbacks.
 */
export function ChatDock({
  sourceHandleRef,
  projection,
  t,
  onKillJob,
  onOpenSubtaskDetail,
  activeAgentDetailId,
  onOpenOutput,
  onRevealOutput,
  onMoveForegroundToBackground,
  pendingQuestion,
  pendingApproval,
  prelude,
  composer,
  onHeightChange,
  runtimeCapabilities,
}: ChatDockProps) {
  const humanDecisionAvailable = runtimeCapabilities?.humanDecision !== false;
  const rootRef = useRef<HTMLDivElement>(null);
  const questionCard = projection.pendingInteraction?.kind === 'question'
    ? projection.pendingInteraction.card
    : null;
  const approvalCard = projection.pendingInteraction?.kind === 'approval'
    ? projection.pendingInteraction.card
    : null;
  const interaction = resolveChatDockInteraction({
    question: questionCard,
    approval: approvalCard,
  });
  const publishHeight = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    const height = root.offsetHeight;
    document.documentElement.style.setProperty('--dock-h', `${height}px`);
    onHeightChange?.(height);
  }, [onHeightChange]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    publishHeight();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(publishHeight);
    observer.observe(root);
    return () => observer.disconnect();
  }, [publishHeight]);

  return (
    <div
      ref={rootRef}
      data-testid="chat-dock"
      data-snapshot-owner="chat-dock"
      data-interaction={interaction}
      className="g2-chat-dock"
    >
      {prelude}
      <ChatDockWorkTray
        sourceHandleRef={sourceHandleRef}
        jobs={projection.jobs}
        todos={projection.todos}
        todoActivity={projection.todoActivity}
        subtasks={projection.subtasks}
        outputFiles={projection.outputFiles}
        goal={projection.goal}
        plan={projection.plan}
        questionReceipts={projection.questionReceipts}
        t={t}
        runId={projection.runId}
        onKillJob={onKillJob}
        onOpenSubtaskDetail={onOpenSubtaskDetail}
        activeAgentDetailId={activeAgentDetailId}
        onOpenOutput={onOpenOutput}
        onRevealOutput={onRevealOutput}
        foregroundShell={projection.foregroundShell}
        onMoveForegroundToBackground={onMoveForegroundToBackground}
        runtimeCapabilities={runtimeCapabilities}
      />
      <div className="g2-chat-dock-interaction" data-testid={`chat-dock-interaction-${interaction}-slot`}>
        {interaction === 'question' && questionCard && pendingQuestion ? (
          <>
            {!humanDecisionAvailable ? (
              <RuntimeCapabilityUnavailable capability="humanDecision" t={t} />
            ) : null}
            <QuestionCard
              key={pendingQuestion.identity ?? questionCard.questionId}
              card={pendingQuestion.error ? { ...questionCard, error: pendingQuestion.error } : questionCard}
              t={t}
              busy={Boolean(pendingQuestion.busy) || !humanDecisionAvailable}
              onAnswer={pendingQuestion.onAnswer}
            />
          </>
        ) : null}
        {interaction === 'approval' && approvalCard && pendingApproval ? (
          <>
            {!humanDecisionAvailable ? (
              <RuntimeCapabilityUnavailable capability="humanDecision" t={t} />
            ) : null}
            <ApprovalCard
              key={pendingApproval.identity ?? approvalCard.toolCallId}
              card={approvalCard}
              t={t}
              busy={Boolean(pendingApproval.busy) || !humanDecisionAvailable}
              error={pendingApproval.error}
              stepComments={pendingApproval.stepComments}
              onStepCommentChange={pendingApproval.onStepCommentChange}
              onOpenFile={pendingApproval.onOpenFile}
              onApprove={pendingApproval.onApprove}
              onReject={pendingApproval.onReject}
              onFeedback={pendingApproval.onFeedback}
            />
          </>
        ) : null}
        {interaction === 'composer' ? (
          <div
            data-testid="chat-dock-interaction-composer"
            data-chat-frame-surface="composer"
          >
            {composer}
          </div>
        ) : null}
      </div>
    </div>
  );
}

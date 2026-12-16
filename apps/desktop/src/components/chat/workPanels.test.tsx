import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { ChatMessage, ClutchState } from '../../types';
import { adaptClutchStateToYunbaoRunSnapshot } from '../../services/yunbaoRuntimeAdapter';
import { canonicalBlocksForMessage } from '../../testSupport/canonicalProjectionFixtures';
import {
  projectChatFeedState,
  projectTimelineMessagePresentation,
  resolveAgentSubtaskId,
} from '../chatFeedProjection';
import { ChatMessageStructuredContent } from '../ChatMessageStructuredContent';
import { AgentDetailPanel } from './AgentDetailPanel';
import { ChatDockWorkTray, filterDockWork } from './ChatDock';
import { normalizeBackgroundJob, normalizeSubtaskCards } from '../../services/structuredStateNormalization';
import { GoalPanel } from './GoalPanel';
import { PlanPanel } from './PlanPanel';
import { SubagentGrid } from './SubagentGrid';
import {
  backgroundJobRow,
  formatWorkElapsed,
  TasksPane,
  type WorkTaskRow,
} from './TasksPane';
import { TodoCard, todoCountLabel } from './TodoCard';
import { WorkPanelHead } from './WorkPanelHead';

const t = (key: string) => key;

it('shows the retained diagnostic and truncated tail when a saved Bash job is reopened', () => {
  const job = normalizeBackgroundJob({
    id: 'bg-1', command: 'fixture', status: 'failed', exit_code: 0,
    output_offset: 123, output: '保留的末尾', failure_diagnostic: 'sh: fixture: command not found',
  });
  if (!job) throw new Error('Missing saved job');
  const html = renderToStaticMarkup(
    <TasksPane rows={[backgroundJobRow(job, t)]} selectedId={job.id} onSelect={() => {}} t={t} />,
  );
  expect(html).toContain('data-work-state="failed"');
  expect(html).toContain('Earlier output was truncated. Showing the retained tail.');
  expect(html).toContain('sh: fixture: command not found');
  expect(html).toContain('保留的末尾');
});

it('shows a lost command without offering Stop or an invented elapsed time', () => {
  const job = normalizeBackgroundJob({
    id: 'orphan', command: 'test', status: 'lost', started_at: 1, exit_code: null,
  });
  if (!job) throw new Error('Missing saved job');
  const row = backgroundJobRow(job, t, true);
  const markup = renderToStaticMarkup(<TasksPane rows={[row]} t={t} onStop={() => {}} />);
  expect(row.canStop).toBe(false);
  expect(markup).toContain('data-work-state="lost"');
  expect(markup).toContain('Tracking lost · outcome unknown');
  expect(markup).not.toContain('aria-label="Stop"');
});

function state(patch: Partial<ClutchState> = {}): ClutchState {
  return {
    run_id: 'run-work-panels',
    workflow_id: '',
    current_instruction: '',
    active_node_id: '',
    active_agent: '云宝助手',
    status: 'running',
    messages: [],
    terminal_logs: [],
    changed_files: [],
    ...patch,
  };
}

const fiveStateRows: WorkTaskRow[] = [
  { id: 'queued', title: 'Queued', state: 'queued' },
  { id: 'running', title: 'Running', state: 'running' },
  { id: 'awaiting', title: 'Awaiting', state: 'awaiting' },
  { id: 'failed', title: 'Failed', state: 'failed', failure: 'exit 1' },
  { id: 'completed', title: 'Completed', state: 'completed' },
];

it('resolves a fixed-G2 Agent tool call to the canonical subtask detail owner', () => {
  expect(resolveAgentSubtaskId([
    {
      id: 'sub-1',
      parentToolCallId: 'delegate-call-1',
      type: 'explore',
      title: 'Audit',
      status: 'running',
    },
  ], 'delegate-call-1')).toBe('sub-1');
  expect(resolveAgentSubtaskId([
    { id: 'sub-only', type: 'explore', title: 'Fallback', status: 'running' },
  ], 'missed-spawn')).toBeUndefined();
  expect(resolveAgentSubtaskId([
    { id: 'legacy-call', type: 'explore', title: 'Legacy identity', status: 'done' },
  ], 'legacy-call')).toBe('legacy-call');
  expect(resolveAgentSubtaskId([
    { id: 'sub-a', type: 'explore', title: 'A', status: 'running' },
    { id: 'sub-b', type: 'explore', title: 'B', status: 'running' },
  ], 'ambiguous')).toBeUndefined();
});

describe('G2 work panel contract', () => {
  it('preserves recorded model, effort, duration and task identity through normalization', () => {
    const cards = normalizeSubtaskCards([{ id: 'recorded', type: 'explore', title: '核对来源',
      status: 'done', model: 'glm-5.3', thinking_effort: 'max', duration_ms: 644000,
      created_at: '2026-10-01T01:00:00Z', completed_at: '2026-10-01T01:10:44Z', swarm_index: 4 }]);
    expect(cards?.[0]).toMatchObject({ model: 'glm-5.3', thinkingEffort: 'max', durationMs: 644000,
      createdAt: '2026-10-01T01:00:00Z', completedAt: '2026-10-01T01:10:44Z', swarmIndex: 4 });
    const html = renderToStaticMarkup(<SubagentGrid cards={cards!} t={t} />);
    expect(html).toContain('glm-5.3 · max');
    expect(html).toContain('10m44s');
    expect(html).toContain('data-subagent-index="05"');
    expect(html).toContain('g2-subagent-status-row');
    expect(html).not.toContain('g2-subagent-kind-icon');
    const legacy = renderToStaticMarkup(<SubagentGrid cards={[{ id: 'legacy', type: 'explore', title: '旧记录', status: 'done' }]} t={t} />);
    expect(legacy).not.toContain('g2-subagent-model');
    expect(legacy).not.toContain('g2-subagent-time');
  });

  it('filters recent, running, finished and all without mutating canonical task order', () => {
    const tasks = Array.from({ length: 7 }, (_, i) => ({ id: String(i), status: 'done' as const,
      createdAt: `2026-10-01T01:0${i}:00Z`, completedAt: `2026-10-01T02:0${i}:00Z` }));
    const records = [...tasks, { id: 'live', status: 'running' as const }, { id: 'failure', status: 'failed' as const,
      completedAt: '2026-10-01T03:00:00Z' }];
    expect(filterDockWork(records, 'recent').map(x => x.id)).toEqual(['live', 'failure', '6', '5', '4', '3']);
    expect(filterDockWork(records, 'running').map(x => x.id)).toEqual(['live']);
    expect(filterDockWork(records, 'done').map(x => x.id)).toEqual(['0', '1', '2', '3', '4', '5', '6', 'failure']);
    expect(filterDockWork(records, 'all')).toEqual(records);
    expect(records[0].id).toBe('0');
  });

  it('keeps queued and waiting members active and renders stopped calls without success or failure styling', () => {
    const cards = (['queued', 'waiting', 'stopped', 'cancelled'] as const).map(status => ({
      id: status, type: 'implement' as const, title: status, status,
    }));
    expect(filterDockWork(cards, 'running').map(card => card.id)).toEqual(['queued', 'waiting']);
    expect(filterDockWork(cards, 'done').map(card => card.id)).toEqual(['stopped', 'cancelled']);
    const html = renderToStaticMarkup(<SubagentGrid cards={cards} t={t} />);
    for (const label of ['Queued', 'Waiting', 'Stopped', 'Cancelled']) expect(html).toContain(label);
    expect(html).not.toMatch(/is-completed|is-failed|is-running/);
    const member = { ...cards[0], memberTarget: { runId: 'a', executionId: 'e', invocationId: 'i' }, memberStopAvailable: true };
    expect(renderToStaticMarkup(<AgentDetailPanel card={member} t={t} onStopMember={async () => {}} />)).toContain('Stop this invocation');
    expect(renderToStaticMarkup(<AgentDetailPanel card={member} t={t} historical onStopMember={async () => {}} />)).not.toContain('Stop this invocation');
  });

  it('renders the same four filter controls for background commands and agents', () => {
    for (const panel of ['background', 'subtasks'] as const) {
      const html = renderToStaticMarkup(<ChatDockWorkTray jobs={[{ id: 'job', command: 'true', title: '已有命令', status: 'done' }]}
        subtasks={[{ id: 'agent', type: 'explore', title: '已有任务', status: 'done' }]}
        defaultPanel={panel} t={t} onKillJob={() => {}} />);
      expect(html).toContain('g2-dock-work-head-actions');
      expect(html.match(/role="tab"/g)).toHaveLength(4);
      expect(html).toContain('Recent');
      expect(html).toContain('Completed tasks');
    }
  });

  it('sorts recent work by recorded instants across ISO offsets and Unix timestamps', () => {
    const items = [
      { id: 'earlier', status: 'done' as const, completedAt: '2026-10-01T09:00:00+08:00' },
      { id: 'latest', status: 'failed' as const, completedAt: '2026-10-01T02:00:00Z' },
      { id: 'epoch', status: 'killed' as const, finished_at: 0 },
    ];
    expect(filterDockWork(items, 'recent').map(item => item.id)).toEqual(['latest', 'earlier', 'epoch']);
    expect(items.map(item => item.id)).toEqual(['earlier', 'latest', 'epoch']);
  });

  it('uses retained arrival order for undated legacy work instead of showing the oldest five', () => {
    const items = Array.from({ length: 7 }, (_, index) => ({
      id: `legacy-${index}`, status: 'done' as const,
    }));
    expect(filterDockWork(items, 'recent').map(item => item.id))
      .toEqual(['legacy-6', 'legacy-5', 'legacy-4', 'legacy-3', 'legacy-2']);
    expect(filterDockWork(items, 'all')).toEqual(items);
  });

  it('preserves a recorded zero duration but does not manufacture invalid metadata', () => {
    const cards = normalizeSubtaskCards([
      { id: 'zero', type: 'explore', title: 'Zero', status: 'done', duration_ms: 0, swarm_index: 0 },
      { id: 'invalid', type: 'explore', title: 'Unknown', status: 'done', duration_ms: -1, swarm_index: 1.5 },
    ])!;
    expect(cards[0]).toMatchObject({ durationMs: 0, swarmIndex: 0 });
    expect(cards[1].durationMs).toBeUndefined();
    expect(cards[1].swarmIndex).toBeUndefined();
    expect(cards[1].model).toBeUndefined();
  });

  it('historical tasks do not expose live stop or invent elapsed time', () => {
    const rows: WorkTaskRow[] = [
      { id: 'open', title: 'Retained running', state: 'running', startedAt: 100, canStop: true },
      { id: 'closed', title: 'Retained completed', state: 'completed', startedAt: 100, finishedAt: 125 },
    ];
    const html = renderToStaticMarkup(<TasksPane rows={rows} t={t} historical onStop={() => {}} />);
    expect(html).not.toContain('g2-task-stop');
    expect(html.match(/class="g2-task-time"/g)).toHaveLength(1);
    expect(html).toContain('25s');
  });

  it.each(['done', 'failed', 'killed'] as const)('does not time a %s background job without its recorded end', (status) => {
    const clock = vi.spyOn(Date, 'now');
    try {
      for (const now of [200_000, 260_000]) {
        clock.mockReturnValue(now);
        const html = renderToStaticMarkup(<ChatDockWorkTray
          jobs={[{ id: 'recovered', command: 'sleep 8', title: 'Retained job', status,
            started_at: 100, finished_at: null, output: 'Retained output' }]}
          subtasks={[]} defaultPanel="background" t={t} onKillJob={() => {}} />);
        expect(html).toContain('Retained job');
        expect(html).not.toContain('g2-task-time');
      }
    } finally {
      clock.mockRestore();
    }
  });

  it.each([0, 99])('does not present an invalid terminal end %s as elapsed evidence', (finishedAt) => {
    const html = renderToStaticMarkup(<TasksPane t={t} rows={[
      { id: 'terminal', title: 'Stopped job', state: 'failed', startedAt: 100, finishedAt },
    ]} />);
    expect(html).toContain('Stopped job');
    expect(html).not.toContain('g2-task-time');
  });

  it('keeps live elapsed advancing while recorded terminal elapsed stays fixed', () => {
    const clock = vi.spyOn(Date, 'now');
    const rows: WorkTaskRow[] = [
      { id: 'live', title: 'Live', state: 'running', startedAt: 100 },
      { id: 'done', title: 'Done', state: 'completed', startedAt: 100, finishedAt: 150 },
      { id: 'failed', title: 'Failed', state: 'failed', startedAt: 100, finishedAt: 150 },
    ];
    try {
      for (const [now, liveElapsed] of [[200_000, '1m 40s'], [260_000, '2m 40s']] as const) {
        clock.mockReturnValue(now);
        const html = renderToStaticMarkup(<TasksPane rows={rows} t={t} />);
        expect(html).toContain(`class="g2-task-time">${liveElapsed}</span>`);
        expect(html.match(/class="g2-task-time">50s<\/span>/g)).toHaveLength(2);
      }
    } finally {
      clock.mockRestore();
    }
  });

  it('historical agent steps retain unknown states instead of claiming working', () => {
    const html = renderToStaticMarkup(<AgentDetailPanel historical t={t} card={{ id: 'old', type: 'explore',
      title: 'Retained agent', status: 'done', toolSteps: [{ name: 'Lookup', status: 'unknown' }] }} />);
    expect(html).toContain('unknown');
    expect(html).not.toContain('Working');
  });

  it.each([
    ['approved', 'Plan approved'],
    ['revised', 'Plan revision requested'],
    ['cancelled', 'Plan cancelled'],
    ['pending', 'Awaiting plan approval'],
  ] as const)('shows %s as a plan decision, not a completion state for each step', (status, label) => {
    const html = renderToStaticMarkup(<PlanPanel
      plan={{ title: '迁移计划', steps: ['补测试', '接入组件'], status }}
      t={t}
    />);
    expect(html).toContain(label);
    expect(html).toContain('补测试');
    expect(html).toContain('接入组件');
    expect(html).not.toContain('data-g2-icon-name="circle-check"');
    expect(html).not.toContain('data-g2-icon-name="circle"');
    expect(html).toContain('>1.</span>');
    expect(html).toContain('>2.</span>');
  });

  it('supports all five work states without changing their source order', () => {
    const html = renderToStaticMarkup(<TasksPane rows={fiveStateRows} t={t} />);
    expect(html).toContain('data-task-layout="flat"');
    expect(html).toContain('data-work-state="queued"');
    expect(html).toContain('data-work-state="awaiting"');
    expect(html).toContain('data-status-dot="idle"');
    expect(html).toContain('data-status-dot="running"');
    expect(html).toContain('data-g2-icon-name="close"');
    expect(html).toContain('data-g2-icon-name="check"');
    expect(html).not.toMatch(/[○●✗✓]/u);
    expect(html).not.toContain('g2-task-state');
    expect(html).not.toContain('data-message-card');
  });

  it('matches the fixed-G2 compact heading and elapsed metadata without an extra filter owner', () => {
    expect(formatWorkElapsed(100, 150, 999)).toBe('50s');
    expect(formatWorkElapsed(100, 281, 999)).toBe('3m 1s');

    const head = renderToStaticMarkup(
      <WorkPanelHead
        title="Background tasks"
        count="1 running"
      />,
    );
    expect(head).toContain('Background tasks');
    expect(head).toContain('1 running');
    expect(head).not.toContain('data-work-filter');
    expect(head).not.toContain('data-icon-name');
  });

  it('keeps expanded output inside the selected flat row only', () => {
    const html = renderToStaticMarkup(
      <TasksPane
        rows={[
          {
            id: 'selected',
            title: 'Run tests',
            detail: 'pnpm test',
            output: 'all green',
            state: 'running',
            startedAt: 100,
            finishedAt: 150,
          },
          {
            id: 'closed',
            title: 'Run lint',
            output: 'not visible',
            state: 'failed',
          },
        ]}
        t={t}
        selectedId="selected"
        onSelect={() => undefined}
      />,
    );
    expect(html).toContain('all green');
    expect(html).not.toContain('not visible');
    expect(html).toContain('50s');
  });

  it('renders a background command once when its title and detail are identical', () => {
    const command = 'pnpm --filter @yunbao/workstation-desktop test';
    const html = renderToStaticMarkup(
      <TasksPane
        rows={[{
          id: 'same-command',
          title: command,
          detail: command,
          state: 'failed',
          failure: 'exit 1',
        }]}
        t={t}
      />,
    );

    expect(html.split(command)).toHaveLength(2);
  });

  it('uses real Todo progress and keeps failure counts separate from Bash and Agent totals', () => {
    const todos = [
      { id: 'done', content: '完成契约', status: 'completed' as const },
      { id: 'running', content: '验证契约', status: 'in_progress' as const },
      { id: 'queued', content: '提交契约', status: 'pending' as const },
    ];
    expect(todoCountLabel(todos)).toBe('1/3');

    const todoHtml = renderToStaticMarkup(<TodoCard todos={todos} t={t} />);
    expect(todoHtml).toContain('data-progress="1/3"');
    expect(todoHtml).toContain('data-todo-layout="flat"');
    expect(todoHtml).toContain('data-g2-icon-name="circle-check"');
    expect(todoHtml).toContain('ui-spinner--xs');
    expect(todoHtml).toContain('g2-todo-glyph g-pending');
    expect(todoHtml).not.toMatch(/[✓●○]/u);

    const taskHtml = renderToStaticMarkup(
      <TasksPane
        rows={fiveStateRows.filter((row) => row.state !== 'completed')}
        t={t}
      />,
    );
    expect(taskHtml).toContain('data-total="4"');
    expect(taskHtml).toContain('data-failed="1"');
    expect(taskHtml).not.toContain('0/4');
  });

  it('renders Goal, Plan and Agent detail by their own semantic state', () => {
    const goalHtml = renderToStaticMarkup(
      <GoalPanel goal={{ title: '统一契约', progress: 60, done: false }} t={t} />,
    );
    const planHtml = renderToStaticMarkup(
      <PlanPanel
        plan={{ title: '迁移计划', steps: ['RED', 'GREEN'], status: 'approved' }}
        t={t}
      />,
    );
    const agents = [
      {
        id: 'agent-running',
        type: 'implement' as const,
        title: '迁移',
        status: 'running' as const,
        currentStep: '正在对齐卡片几何',
      },
      {
        id: 'agent-failed',
        type: 'explore' as const,
        title: '审计',
        status: 'failed' as const,
        error: 'boom',
      },
    ];
    const agentHtml = renderToStaticMarkup(
      <>
        <SubagentGrid
          cards={agents}
          t={t}
          selectedId="agent-failed"
          onSelect={() => undefined}
        />
        <AgentDetailPanel card={agents[1]} t={t} />
      </>,
    );

    expect(goalHtml).toContain('data-goal-state="running"');
    expect(goalHtml).toContain('60%');
    expect(planHtml).toContain('data-plan-state="approved"');
    expect(planHtml).toContain('2 steps');
    expect(agentHtml).toContain('data-subagent-layout="grid"');
    expect(agentHtml).toContain('class="g2-subagent-grid"');
    expect(agentHtml).not.toContain('grid-template-columns:');
    expect(agentHtml).toContain('data-subagent-index="01"');
    expect(agentHtml).toContain('正在对齐卡片几何');
    expect(agentHtml).toContain('data-subagent-openable="true"');
    expect(agentHtml).toContain('aria-pressed="true"');
    expect(agentHtml).toContain('data-agent-state="failed"');
    expect(agentHtml).toContain('boom');
  });

  it('keeps the recent background Agent lifecycle in source order within the original Dock owner', () => {
    const agents = [
      { id: 'running', type: 'implement' as const, title: 'Running', status: 'running' as const },
      { id: 'failed', type: 'explore' as const, title: 'Failed', status: 'failed' as const },
      { id: 'done', type: 'explore' as const, title: 'Done', status: 'done' as const },
    ];

    const html = renderToStaticMarkup(
      <ChatDockWorkTray
        jobs={[]}
        subtasks={agents.slice(0, 2)}
        defaultPanel="subtasks"
        t={t}
        onKillJob={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="dock-work-panel-subtasks"');
    expect(html).toContain('g2-dock-work-head-actions');
    expect(html.match(/role="tab"/g)).toHaveLength(4);
    expect(html.indexOf('Running')).toBeLessThan(html.indexOf('Failed'));
  });

  it('keeps completed background work in Dock and never duplicates it as Timeline cards', () => {
    const sealedJob: ChatMessage = {
      id: 'job-message',
      agent: 'Supervisor',
      text: '[Monitor] Background job finished: pnpm test',
      bgJob: { id: 'job-done', command: 'pnpm test', title: 'Tests', status: 'done' },
    };
    const sealedAgent: ChatMessage = {
      id: 'agent-message',
      agent: '云宝助手',
      text: '审计完成。',
      subtaskCards: [{
        id: 'agent-done',
        type: 'explore',
        title: '审计上游',
        status: 'done',
        summary: '没有遗漏',
        runInBackground: true,
      }],
    };
    const snapshot = adaptClutchStateToYunbaoRunSnapshot(state({
      messages: [sealedJob, sealedAgent],
      bg_jobs: [
        sealedJob.bgJob!,
        { id: 'job-failed', command: 'pnpm lint', title: 'Lint', status: 'failed' },
      ],
      pending_subtasks: [
        sealedAgent.subtaskCards![0],
        {
          id: 'agent-running',
          type: 'implement',
          title: '修复',
          status: 'running',
          runInBackground: true,
        },
      ],
    }));
    const projection = projectChatFeedState(snapshot);

    expect(projection.dock.jobs.map((job) => job.id)).toEqual(['job-done', 'job-failed']);
    expect(projection.dock.subtasks.map((card) => card.id)).toEqual(['agent-done', 'agent-running']);

    const jobHtml = renderToStaticMarkup(
      <ChatMessageStructuredContent
        presentation={projectTimelineMessagePresentation(
          snapshot.messageEnvelopes.find((item) => item.messageId === sealedJob.id)!, {
          blocks: canonicalBlocksForMessage(sealedJob),
          },
        ).structured}
        t={t}
      />,
    );
    const agentHtml = renderToStaticMarkup(
      <ChatMessageStructuredContent
        presentation={projectTimelineMessagePresentation(
          snapshot.messageEnvelopes.find((item) => item.messageId === sealedAgent.id)!, {
          blocks: canonicalBlocksForMessage(sealedAgent),
          },
        ).structured}
        t={t}
      />,
    );
    expect(jobHtml).not.toContain('data-sealed-work-id="job-done"');
    expect(agentHtml).not.toContain('data-sealed-work-id="agent-done"');
  });

  it('gives an approved live plan to Dock, then returns it to Timeline after the run seals', () => {
    const planMessage: ChatMessage = {
      id: 'plan-message',
      agent: '云宝助手',
      text: '按计划执行。',
      planCard: {
        title: '迁移计划',
        steps: ['RED', 'GREEN'],
        status: 'approved',
        kind: 'plan_review',
      },
    };
    const running = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(state({
      status: 'running',
      messages: [planMessage],
    })));
    const sealed = projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(state({
      status: 'idle',
      messages: [planMessage],
    })));

    expect(running.livePlan).toEqual(planMessage.planCard);
    expect(running.hiddenSealedPlanMessageIds.has(planMessage.id)).toBe(true);
    expect(sealed.livePlan).toBeNull();
    expect(sealed.hiddenSealedPlanMessageIds.size).toBe(0);
  });

  it('keeps one Dock overlay and sends subagent detail to the shared right-side owner', () => {
    const dockSource = readFileSync(new URL('./ChatDock.tsx', import.meta.url), 'utf8');
    expect(dockSource).toContain('data-dock-panel-layout="overlay"');
    expect(dockSource).toContain('<TasksPane');
    expect(dockSource).toContain('<TodoCard');
    expect(dockSource).toContain('<SubagentGrid');
    expect(dockSource).toContain('onOpenSubtaskDetail');
    expect(dockSource).not.toContain('<AgentDetailPanel');
    expect(dockSource).toContain('<GoalPanel');
    expect(dockSource).toContain('<PlanPanel');
    expect(dockSource).not.toContain('<BackgroundJobChip');
    expect(dockSource).not.toContain('<SubtaskCardView');
    expect(dockSource).not.toContain('<TodoCardView');
    expect(dockSource).not.toContain('<GoalBarView');
    expect(dockSource).not.toContain('<PlanCardView');
  });
});

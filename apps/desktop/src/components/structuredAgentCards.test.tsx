import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AgentGoal, PlanCard, TodoItem, ToolStep } from '../types';
import { ActivityRun } from './chat/ActivityRun';
import {
  ChatDockWorkTray,
  dockWorkStatus,
  filterDockWork,
  nextDockWorkPanel,
} from './chat/ChatDock';
import { LanguageProvider } from './LanguageContext';
import { shouldShowGoalBar } from './chatFeedProjection';
import { projectLiveActivityItems } from './chat/activityProjection';
import { PlanCardView, stripPlanStepIndex } from './PlanCardView';
import { backgroundJobRow, TasksPane } from './chat/TasksPane';
import {
  normalizePlanCard,
  normalizeSubtaskCards,
} from '../services/structuredStateNormalization';

vi.stubGlobal('localStorage', {
  getItem: () => 'zh',
  setItem: () => undefined,
});

const t = (key: string) => ({
  'Todos': '待办',
  'Subtasks': '子任务',
  'Background jobs': '后台命令',
  'Background tasks': '后台任务',
  'Background agents': '后台智能体',
  'Current progress': '当前进度',
  'Task checklist': '任务清单',
  'Work products': '产物',
  'Collapse': '收起',
  'Expand': '展开',
  'Done': '完成',
  'Working…': '工作中…',
  'Awaiting approval': '等待确认',
  'Required': '需要确认',
  'Plan approved': '计划已批准',
  'Plan cancelled': '计划已取消',
  'Plan revision requested': '计划待修订',
  'Awaiting plan approval': '等待批准计划',
  'Approve, revise, or cancel in the bar below': '请在下方批准、修订或取消',
}[key] ?? key);

const todos: TodoItem[] = [
  { id: 'done', content: '审计状态来源', status: 'completed' },
  { id: 'active', content: '接入结构化渲染', status: 'in_progress' },
  { id: 'next', content: '验证主对话与笔记', status: 'pending' },
];

describe('ActivityRun Kimi-derived grouping', () => {
  it('uses the same ActivityRun owner as sealed transcript work', () => {
    const steps: ToolStep[] = [1, 2, 3].map((index) => ({
      id: `read-${index}`,
      kind: 'read',
      tool: 'read_file',
      title: `读取 ${index}`,
      status: 'completed',
      arguments: { path: `src/${index}.ts` },
    }));

    const html = renderToStaticMarkup(
      <LanguageProvider>
        <ActivityRun items={projectLiveActivityItems(steps)} t={t} />
      </LanguageProvider>,
    );

    expect(html).toContain('data-testid="activity-run"');
    expect(html).toContain('data-activity-count="3"');
    expect(html).not.toContain('data-testid="agent-tool-group"');
  });
});

describe('Chat dock work tray', () => {
  it('presents a user-stopped background job as cancelled, not failed', () => {
    const job = { id: 'stopped', command: 'long command', title: 'Stopped', status: 'killed' as const };
    const row = backgroundJobRow(job, t, true);
    expect(row).toMatchObject({ state: 'cancelled', canStop: false });
    expect(row.failure).toBeUndefined();
    expect(dockWorkStatus([job])).toEqual({ running: 0, failed: 0, total: 1 });
    const html = renderToStaticMarkup(<TasksPane rows={[row]} t={t} />);
    expect(html).toContain('data-status-glyph="cancelled"');
    expect(html).not.toContain('is-failed');
  });
  it('keeps one expanded panel and collapses the selected tab on a second click', () => {
    expect(nextDockWorkPanel(null, 'todos')).toBe('todos');
    expect(nextDockWorkPanel('todos', 'outputs')).toBe('outputs');
    expect(nextDockWorkPanel('outputs', 'outputs')).toBeNull();
  });

  it('keeps every work panel closed until its Dock tab is clicked', () => {
    const html = renderToStaticMarkup(
      <ChatDockWorkTray
        jobs={[{ id: 'running', title: '正在验证', command: 'pnpm test', status: 'running' }]}
        subtasks={[{ id: 'agent', type: 'explore', title: '核对', status: 'running' }]}
        todos={todos}
        outputFiles={['report.docx']}
        t={t}
        onKillJob={() => undefined}
      />,
    );

    expect(html).toContain('data-dock-presentation="upstream-flat"');
    expect(html).not.toMatch(/data-testid="dock-work-panel-[^"]+"/u);
    expect(html).toContain('任务清单');
    expect(html).not.toContain('当前进度');
    expect(html).toContain('<span class="dw-count">1/3</span>');
    expect(html).not.toContain('(1/3)');
    expect(html).not.toContain('接入结构化渲染');
  });

  it('preserves source order across lifecycle updates and reports failures', () => {
    const jobs = filterDockWork([
      { id: 'done-old', title: 'old', command: 'old', status: 'done' },
      { id: 'running', title: 'live', command: 'live', status: 'running' },
      { id: 'done-new', title: 'new', command: 'new', status: 'done' },
      { id: 'failed', title: 'failed', command: 'failed', status: 'failed' },
    ], 'all');
    const agents = filterDockWork([
      { id: 'done-old', type: 'explore', title: 'old', status: 'done' },
      { id: 'running', type: 'implement', title: 'live', status: 'running' },
      { id: 'done-new', type: 'explore', title: 'new', status: 'done' },
      { id: 'failed', type: 'implement', title: 'failed', status: 'failed' },
    ], 'all');

    expect(jobs.map((job) => job.id)).toEqual(['done-old', 'running', 'done-new', 'failed']);
    expect(agents.map((agent) => agent.id)).toEqual(['done-old', 'running', 'done-new', 'failed']);
    expect(dockWorkStatus(jobs)).toEqual({ running: 1, failed: 1, total: 4 });
  });

  it('preserves optional upstream agent goal and current-step fields', () => {
    expect(normalizeSubtaskCards([{
      id: 'agent-upstream',
      type: 'implement',
      title: '迁移 Dock',
      status: 'running',
      goal: '保持主时间线稳定',
      current_step: '验证覆盖层',
      parent_tool_call_id: 'delegate-call-1',
    }])).toEqual([expect.objectContaining({
      id: 'agent-upstream',
      goal: '保持主时间线稳定',
      currentStep: '验证覆盖层',
      parentToolCallId: 'delegate-call-1',
    })]);
  });

  it('keeps completed and failed background jobs addressable in the same Dock lifecycle', () => {
    const html = renderToStaticMarkup(
      <ChatDockWorkTray
        jobs={[
          { id: 'bg-done', title: 'Done build', command: 'pnpm build', status: 'done' },
          { id: 'bg-failed', title: 'Failed tests', command: 'pnpm test', status: 'failed' },
        ]}
        defaultPanel="background"
        t={t}
        onKillJob={() => undefined}
      />,
    );

    expect(html).toContain('后台任务');
    expect(html).toContain('Done build');
    expect(html).toContain('Failed tests');
  });

  it('retains finished background entries and failures without displaying historical totals', () => {
    const html = renderToStaticMarkup(
      <ChatDockWorkTray
        jobs={[
          { id: 'bg-done-1', title: 'Done 1', command: 'true', status: 'done' },
          { id: 'bg-done-2', title: 'Done 2', command: 'true', status: 'done' },
          { id: 'bg-done-3', title: 'Done 3', command: 'true', status: 'done' },
          { id: 'bg-done-4', title: 'Done 4', command: 'true', status: 'done' },
          { id: 'bg-failed', title: 'Failed', command: 'false', status: 'failed' },
        ]}
        subtasks={[
          { id: 'agent-done', type: 'explore', title: 'Done agent', status: 'done' },
          { id: 'agent-failed', type: 'implement', title: 'Failed agent', status: 'failed' },
        ]}
        t={t}
        onKillJob={() => undefined}
      />,
    );

    expect(html).toContain('data-testid="dock-work-tab-background"');
    expect(html).toContain('data-testid="dock-work-tab-subtasks"');
    expect(html).not.toContain('class="dw-count"');
    expect(html).not.toContain('class="dw-running"');
    // Both the visible failure count and the accessible name retain this fact.
    expect(html.match(/· 1/gu)).toHaveLength(4);
    expect(html).not.toContain('(0/1)');
    expect(html).not.toContain('Done 1');
    expect(html).not.toContain('Done agent');
  });

  it('renders inactive Dock work controls as persistent pill surfaces', () => {
    const html = renderToStaticMarkup(
      <ChatDockWorkTray
        jobs={[
          { id: 'bg-failed', title: 'Failed', command: 'false', status: 'failed' },
        ]}
        t={t}
        onKillJob={() => undefined}
      />,
    );

    expect(html).toContain('data-dock-tab-variant="pill"');
    expect(html).toContain('data-dock-rail-surface="transparent"');
    expect(html).not.toContain('bg-[var(--yunbao-chat-canvas)]');
  });

  it('separates background jobs, subtasks, todos, and outputs behind one tab row', () => {
    const html = renderToStaticMarkup(
      <ChatDockWorkTray
        jobs={[
          { id: 'bg-running', title: 'Build app', command: 'pnpm build', status: 'running' },
          { id: 'bg-done', title: 'Old build', command: 'pnpm build', status: 'done' },
        ]}
        todos={todos}
        todoActivity={{ period: 'current', runningIds: new Set(['active']), retainedIds: new Set() }}
        subtasks={[{
          id: 'subtask-1',
          type: 'explore',
          title: 'Audit upstream dock',
          status: 'running',
        }]}
        outputFiles={['report.docx', 'chart.png']}
        defaultPanel="todos"
        t={t}
        onKillJob={() => undefined}
      />,
    );

    expect(html).toContain('data-testid="chat-dock-work-tray"');
    expect(html).toContain('data-testid="chat-dock-accessory-rail"');
    expect(html).toContain('data-dock-accessory-layout="single-row"');
    expect(html).toContain('class="dock-workbar"');
    expect(html).toContain('data-dock-panel-layout="overlay"');
    expect(html).toMatch(/class="g2-dock-work-panel(?:\s[^"]*)?"/u);
    expect(html).toContain('后台任务');
    expect(html).toContain('后台智能体');
    expect(html).toContain('当前进度');
    expect(html).toContain('产物');
    expect(html).toContain('(2)');
    expect(html).toContain('1/3');
    expect(html).toContain('接入结构化渲染');
    expect(html).not.toContain('Audit upstream dock');
    expect(html).not.toContain('pnpm build');
    expect(html).not.toContain('report.docx');
    expect(html).not.toContain('Old build');
  });
});

describe('Goal projection', () => {
  it('only projects an active, titled goal into the canonical Dock', () => {
    const goal: AgentGoal = { title: '完成 Clutch 运行态同步', progress: 140, done: false };
    expect(shouldShowGoalBar(goal)).toBe(true);
    expect(shouldShowGoalBar({ ...goal, done: true })).toBe(false);
    expect(shouldShowGoalBar({ ...goal, title: '  ' })).toBe(false);
  });
});

describe('PlanCardView', () => {
  it.each([
    ['diff', { files: [{ path: 'a.ts', status: 'M', patch: '+next' }] }],
    ['shell', { command: 'pnpm test', cwd: '/workspace' }],
    ['file', { path: 'report.md', content: '# Report', language: 'md' }],
    ['fileop', { operation: 'move_file', path: 'draft.md', detail: 'draft.md → final.md' }],
    ['url', { url: 'https://example.com', method: 'GET' }],
    ['search', { query: 'current weather', scope: 'web' }],
    ['invocation', { invocationKind: 'explore', name: 'Audit timeline', description: 'Inspect owner' }],
    ['todo', { items: [{ title: 'Verify UI', status: 'in_progress' }] }],
    ['plan_review', { plan: '1. Test\n2. Migrate', steps: ['Test', 'Migrate'] }],
    ['generic', { summary: 'Approve custom runtime action' }],
  ])('normalizes the %s approval payload without dropping its evidence', (kind, payload) => {
    const card = normalizePlanCard({
      kind,
      title: `approval-${kind}`,
      status: 'pending',
      toolCallId: `${kind}-1`,
      ...payload,
    });

    expect(card).toEqual(expect.objectContaining({
      kind,
      status: 'pending',
      toolCallId: `${kind}-1`,
    }));
  });

  it.each([
    ['diff', { files: [{ path: 'a.ts', status: 'M', patch: '+next' }] }, 'plan-diff-preview', 'a.ts'],
    ['shell', { command: 'pnpm test', cwd: '/workspace' }, 'plan-shell-preview', 'pnpm test'],
    ['file', { path: 'report.md', content: '# Report', language: 'md' }, 'approval-file', '# Report'],
    ['fileop', { operation: 'move_file', path: 'draft.md', detail: 'draft.md → final.md' }, 'approval-fileop', 'final.md'],
    ['url', { url: 'https://example.com', method: 'GET' }, 'approval-url', 'https://example.com'],
    ['search', { query: 'current weather', scope: 'web' }, 'approval-search', 'current weather'],
    ['invocation', { invocationKind: 'explore', name: 'Audit timeline', description: 'Inspect owner' }, 'approval-invocation', 'Audit timeline'],
    ['todo', { items: [{ title: 'Verify UI', status: 'in_progress' }] }, 'approval-todo', 'Verify UI'],
    ['plan_review', { plan: '1. Test\n2. Migrate', steps: ['Test', 'Migrate'] }, 'approval-plan-review', 'Migrate'],
    ['generic', { summary: 'Approve custom runtime action' }, 'approval-generic', 'Approve custom runtime action'],
  ])('renders the %s approval as a complete interactive evidence card', (
    kind,
    payload,
    bodyTestId,
    evidence,
  ) => {
    const card = normalizePlanCard({
      kind,
      title: `approval-${kind}`,
      status: 'pending',
      toolCallId: `${kind}-1`,
      ...payload,
    });

    expect(card).toBeDefined();
    const html = renderToStaticMarkup(
      <PlanCardView
        card={card!}
        t={t}
        interactive
        busy={false}
        onApprove={() => undefined}
        onReject={() => undefined}
        onFeedback={() => undefined}
      />,
    );

    expect(html).toContain(`data-approval-kind="${kind}"`);
    expect(html).toContain('data-reference-component="approval-card"');
    expect(html).toContain('class="appr"');
    expect(html).toContain('class="ah"');
    expect(html).toContain('class="akind"');
    expect(html).toContain('class="ab"');
    expect(html).not.toContain('g2-ui-card');
    expect(html).not.toContain('g2-badge');
    expect(html).not.toContain('yunbao-approval-attention');
    expect(html).toContain(`data-testid="${bodyTestId}"`);
    expect(html).toContain(evidence);
    expect(html).toContain('data-testid="approval-reject"');
    if (kind === 'plan_review') {
      expect(html).toContain('data-testid="approval-approve-plan"');
      expect(html).toContain('data-testid="approval-revise"');
      expect(html).not.toContain('data-testid="approval-approve-session"');
    } else {
      expect(html).toContain('data-testid="approval-approve-once"');
      expect(html).toContain('data-testid="approval-approve-session"');
      expect(html).toContain('class="af"');
      expect(html).toContain('class="abtns"');
      expect(html).toContain('data-g2-icon-name="key-enter"');
      expect(html).toContain('data-g2-icon-name="key-plus"');
      expect(html).toContain('class="cbtn-cap-text">Esc</span>');
    }
  });

  it('disables every approval action while a decision is in flight', () => {
    const card = normalizePlanCard({
      kind: 'shell',
      title: 'Approve command',
      status: 'pending',
      toolCallId: 'shell-busy',
      command: 'pnpm test',
    });

    const html = renderToStaticMarkup(
      <PlanCardView
        card={card!}
        t={t}
        interactive
        busy
        onApprove={() => undefined}
        onReject={() => undefined}
        onFeedback={() => undefined}
      />,
    );

    expect(html.match(/disabled=""/g)).toHaveLength(4);
  });

  it('does not expose question-style options through the plan approval contract', () => {
    const card = normalizePlanCard({
      kind: 'plan_review',
      title: 'Review plan',
      status: 'pending',
      steps: ['Verify the fixed contract'],
      options: [{ label: 'Legacy option with no runtime decision identity' }],
    });

    expect(card).toBeDefined();
    expect(card).not.toHaveProperty('options');
    const html = renderToStaticMarkup(
      <PlanCardView
        card={card!}
        t={t}
        interactive
        onApprove={() => undefined}
        onReject={() => undefined}
        onFeedback={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="approval-approve-plan"');
    expect(html).toContain('data-testid="approval-revise"');
    expect(html).toContain('data-testid="approval-reject"');
    expect(html).not.toContain('Legacy option with no runtime decision identity');
  });

  it('uses one numbering owner and exposes the real approval status', () => {
    const card: PlanCard = {
      title: '迁移计划',
      steps: ['1. 补齐 RED 测试', '2) 接入共享 ChatFeed'],
      status: 'pending',
      summary: '主对话与笔记共用同一路径',
    };

    expect(stripPlanStepIndex('1. 1. 补齐 RED 测试')).toBe('补齐 RED 测试');
    const html = renderToStaticMarkup(<PlanCardView card={card} t={t} />);
    expect(html).toContain('data-status="pending"');
    expect(html).toContain('class="appr"');
    expect(html).toContain('class="akind"');
    expect(html).toContain('data-icon-name="remove"');
    expect(html).not.toContain('>−</button>');
    expect(html).not.toContain('1. 1. 补齐');
    expect(html).toContain('主对话与笔记共用同一路径');
  });

  it('renders upstream diff approvals as reviewable inline evidence', () => {
    const card = normalizePlanCard({
      title: '审批文件修改',
      steps: [],
      kind: 'diff',
      status: 'pending',
      toolCallId: 'edit-1',
      files: [{
        path: 'src/App.tsx',
        status: 'M',
        patch: '@@ -1 +1 @@\n-const old = true;\n+const next = true;',
      }],
    });

    expect(card).toBeDefined();
    const html = renderToStaticMarkup(<PlanCardView card={card!} t={t} />);
    expect(html).toContain('data-plan-kind="diff"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('data-testid="plan-diff-preview"');
    expect(html).not.toContain('data-testid="diff-summary-card"');
    expect(html).toContain('src/App.tsx');
    expect(html).toContain('+1');
    expect(html).toContain('-1');
  });

  it('renders upstream shell approvals with command, cwd, and danger context', () => {
    const card = normalizePlanCard({
      title: '审批命令',
      steps: [],
      kind: 'shell',
      status: 'pending',
      tool_call_id: 'shell-1',
      command: 'rm -rf build/cache',
      cwd: '/workspace',
      danger: '该命令可能删除文件',
    });

    expect(card).toBeDefined();
    const html = renderToStaticMarkup(<PlanCardView card={card!} t={t} />);
    expect(html).toContain('data-plan-kind="shell"');
    expect(html).toContain('data-testid="plan-shell-command"');
    expect(html).toContain('rm -rf build/cache');
    expect(html).toContain('/workspace');
    expect(html).toContain('该命令可能删除文件');
  });
});

describe('ActivityRun live projection', () => {
  it('renders live structured steps, hides todo transport noise, and survives legacy gaps', () => {
    const steps: ToolStep[] = [
      {
        id: 'todo',
        kind: 'other',
        tool: 'todo_write',
        status: 'completed',
        title: 'Update 3 todos',
      },
      {
        id: 'read',
        kind: 'read',
        tool: 'read_file',
        status: 'completed',
        title: 'read_file',
        arguments: { path: 'docs/HANDOFF.md' },
      },
      {
        id: 'legacy',
        kind: 'other',
        status: 'running',
        detail: '{"command":"pnpm test"}',
      } as ToolStep,
    ];

    const html = renderToStaticMarkup(
      <LanguageProvider>
        <ActivityRun items={projectLiveActivityItems(steps)} t={t} />
      </LanguageProvider>,
    );

    expect(html).toContain('data-testid="activity-run"');
    expect(html).toContain('data-activity-state="running"');
    expect(html).toContain('HANDOFF.md');
    expect(html).toContain('pnpm test');
    expect(html).not.toContain('Update 3 todos');
  });

  it('labels an awaiting step as a real gate rather than completed work', () => {
    const html = renderToStaticMarkup(
      <LanguageProvider>
        <ActivityRun
          items={projectLiveActivityItems([{
            id: 'approval',
            kind: 'execute',
            tool: 'run_command',
            status: 'awaiting',
            title: '运行 npm install',
          }])}
          t={t}
        />
      </LanguageProvider>,
    );

    expect(html).not.toContain('aria-busy=');
    expect(html).toContain('等待确认');
    expect(html).not.toContain('任务已完成');
  });

  it('keeps grouped, edit, and shell tools in their original event order', () => {
    const reads: ToolStep[] = [1, 2, 3].map((index) => ({
      id: `read-${index}`,
      kind: 'read',
      tool: 'read_file',
      status: 'completed',
      title: `读取 ${index}`,
      arguments: { path: `src/${index}.ts` },
    }));
    const edit: ToolStep = {
      id: 'edit',
      kind: 'edit',
      tool: 'apply_patch',
      status: 'completed',
      title: '修改 Timeline.tsx',
      fileDiff: {
        path: 'src/Timeline.tsx',
        status: 'M',
        diffs: [{ lineNum: 7, type: 'addition', text: 'const ordered = true;' }],
      },
    };
    const shell: ToolStep = {
      id: 'shell',
      kind: 'execute',
      tool: 'run_terminal_cmd',
      status: 'running',
      title: '运行验证',
      arguments: { command: 'pnpm test' },
    };

    const html = renderToStaticMarkup(
      <LanguageProvider>
        <ActivityRun
          items={projectLiveActivityItems([...reads, edit, shell])}
          t={t}
        />
      </LanguageProvider>,
    );

    const groupAt = html.indexOf('data-testid="activity-run"');
    const editAt = html.indexOf('data-tool-renderer="edit"');
    const shellAt = html.indexOf('data-tool-renderer="bash"');
    expect(groupAt).toBeGreaterThanOrEqual(0);
    expect(editAt).toBeGreaterThan(groupAt);
    expect(shellAt).toBeGreaterThan(editAt);
    expect(html).toContain('data-tool-renderer="edit"');
    expect(html).not.toContain('data-testid="diff-summary-card"');
    expect(html).not.toContain('data-testid="agent-tool-group"');
    expect(html).not.toContain('agent-edit-diff-stream');
  });
});

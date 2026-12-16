import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { ChatMessage, PlanCard, QuestionCard as QuestionCardData } from '../../types';
import type { YunbaoRuntimeCapabilities } from '../../services/yunbaoRuntimePort';
import { canonicalBlocksForMessage } from '../../testSupport/canonicalProjectionFixtures';
import {
  ChatDock,
  ChatDockWorkTray,
  nextDockWorkPanel,
  resolveChatDockInteraction,
} from './ChatDock';
import type { ChatDockStateProjection } from '../chatFeedProjection';

const t = (key: string) => key;

const runtimeCapabilities: YunbaoRuntimeCapabilities = {
  sessionLifecycle: true,
  conversation: true,
  composerSend: true,
  executionStop: true,
  memberStop: true,
  queue: true,
  composerSteer: true,
  conversationEdit: true,
  humanDecision: true,
  backgroundCommands: true,
  interactiveTerminal: true,
  workflow: true,
  worktree: true,
  agentManager: true,
  fileArtifacts: true,
  runtimeNotices: true,
};

const question: QuestionCardData = {
  questionId: 'q-1',
  question: '选择发布方式？',
  options: [{ id: 'safe', label: '安全发布' }],
  status: 'pending',
};

const approval: PlanCard = {
  title: '允许执行？',
  summary: '运行验证命令',
  steps: [],
  status: 'pending',
  kind: 'shell',
  command: 'pnpm test',
};

const baseProjection: ChatDockStateProjection = {
  runId: 'run-1',
  awaitingContinue: false,
  shell: {
    sessionStatus: '',
    poolBlockerRunIds: [],
    poolBlockers: [],
    poolQueuePosition: 0,
    poolQueueDepth: 0,
  },
  worktreeIsolation: null,
  jobs: [],
  todos: [],
  todoActivity: { period: 'unknown', runningIds: new Set(), retainedIds: new Set() },
  subtasks: [],
  outputFiles: [],
  goal: null,
  plan: null,
  questionReceipts: [],
  foregroundShell: null,
  pendingInteraction: null,
};

const baseProps = {
  projection: baseProjection,
  t,
  onKillJob: () => undefined,
};

describe('ChatDock ownership contract', () => {
  it.each(['queued', 'running'] as const)('counts actual calls in both tray positions when a call is %s', status => {
    const html = renderToStaticMarkup(<ChatDockWorkTray jobs={[]} subtasks={[
      { id: 'first', title: '同一专家', type: 'explore', status },
      { id: 'second', title: '同一专家', type: 'explore', status: 'waiting' },
    ]} t={t} onKillJob={() => undefined} defaultPanel="subtasks" />);
    const summary = status === 'queued' ? '1 Queued · 1 Waiting' : '1 Running · 1 Waiting';
    expect(html).toContain('aria-label="Background agents ' + summary + '"');
    expect(html).toContain('class="g2-dock-work-heading-count">' + summary);
    expect(html).not.toContain('2 Running');
  });

  it('shows only running counts for background work, rather than historical totals', () => {
    const jobs = [
      { id: 'running', command: 'pnpm test', title: '正在验证', status: 'running' as const },
      { id: 'done', command: 'pnpm build', title: '已构建', status: 'done' as const },
    ];
    const subtasks = [
      { id: 'agent-running', type: 'explore' as const, title: '核对', status: 'running' as const },
      { id: 'agent-done', type: 'explore' as const, title: '已核对', status: 'done' as const },
    ];
    const render = (finished: boolean) => renderToStaticMarkup(<ChatDockWorkTray
      jobs={finished ? jobs.slice(1) : jobs} subtasks={finished ? subtasks.slice(1) : subtasks}
      t={t} onKillJob={() => undefined} />);
    for (const id of ['background', 'subtasks']) {
      const running = render(false).match(new RegExp(`<button[^>]+data-testid="dock-work-tab-${id}"[^>]*>[\\s\\S]*?</button>`))![0];
      expect(running).toContain('class="dw-running"');
      expect(running).toContain('data-status-dot="running"');
      expect(running).toMatch(/<span class="dw-running">[\s\S]*?1<\/span>/);
      expect(running).not.toContain('class="dw-count"');
      const finished = render(true).match(new RegExp(`<button[^>]+data-testid="dock-work-tab-${id}"[^>]*>[\\s\\S]*?</button>`))![0];
      expect(finished).not.toContain('class="dw-running"');
      expect(finished).not.toContain('class="dw-count"');
    }
  });

  it('uses plain Todo progress and a label-only Plan while retaining Yunbao-specific counts', () => {
    const html = renderToStaticMarkup(<ChatDockWorkTray jobs={[]}
      todos={[{ id: 'done', content: '已确认', status: 'completed' }, { id: 'next', content: '待执行', status: 'pending' }]}
      plan={{ ...approval, status: 'approved', steps: ['已确认', '待执行'] }}
      goal={{ title: '已确认目标', progress: 40, done: false }}
      questionReceipts={[{ id: 'receipt', messageId: 'message', card: { ...question, status: 'answered' } }]}
      t={t} onKillJob={() => undefined} />);
    const tab = (id: string) => html.match(new RegExp(`<button[^>]+data-testid="dock-work-tab-${id}"[^>]*>[\\s\\S]*?</button>`))![0];
    expect(tab('todos')).toContain('<span class="dw-count">1/2</span>');
    expect(tab('todos')).not.toContain('(1/2)');
    expect(tab('todos')).toContain('data-g2-icon-name="list"');
    expect(tab('plan')).not.toContain('class="dw-count"');
    expect(tab('plan')).toContain('data-g2-icon-name="edit"');
    expect(tab('questions')).toContain('<span class="dw-count">(1)</span>');
    expect(tab('goal')).toContain('<span class="dw-count">(40%)</span>');
    const completed = renderToStaticMarkup(<ChatDockWorkTray jobs={[]}
      todos={[{ id: 'done', content: '已确认', status: 'completed' }]}
      t={t} onKillJob={() => undefined} />);
    expect(completed).toContain('data-g2-icon-name="todo"');
  });

  it('mounts answered receipts only inside the selected Questions work panel', () => {
    const receipt = { id: 'question:q-1', messageId: 'receipt-1', card: {
      ...question, status: 'answered' as const, selectedId: 'safe', selectedLabel: '安全发布',
    } };
    const closed = renderToStaticMarkup(<ChatDock {...baseProps}
      projection={{ ...baseProjection, questionReceipts: [receipt] }} composer={<div>Composer</div>} />);
    expect(closed).toContain('data-testid="dock-work-tab-questions"');
    expect(closed).not.toContain('data-testid="question-receipt"');
    expect(closed).not.toContain('选择发布方式？');
    const opened = renderToStaticMarkup(<ChatDockWorkTray jobs={[]} questionReceipts={[receipt]}
      defaultPanel="questions" runId="run-1" t={t} onKillJob={() => undefined} />);
    expect(opened).toContain('data-testid="dock-work-panel-questions"');
    expect(opened).toContain('data-dock-panel-layout="overlay"');
    expect(opened).not.toContain('g2-dock-work-head');
    expect(opened).toContain('data-testid="question-receipt"');
    expect(opened).toContain('选择发布方式？');
    expect(opened).toContain('安全发布');
    expect(opened).not.toContain('data-testid="question-submit"');
  });

  it('gives a pending question precedence and renders exactly one interaction slot', () => {
    expect(resolveChatDockInteraction({ question, approval })).toBe('question');
    const html = renderToStaticMarkup(
      <ChatDock
        {...baseProps}
        projection={{ ...baseProjection, pendingInteraction: { kind: 'question', card: question } }}
        pendingQuestion={{ onAnswer: () => undefined }}
        pendingApproval={{
          onApprove: () => undefined,
          onReject: () => undefined,
        }}
        composer={<div data-testid="composer">Composer</div>}
      />,
    );

    expect(html).toContain('data-testid="chat-dock"');
    expect(html).toContain('data-snapshot-owner="chat-dock"');
    expect(html).toContain('data-testid="chat-dock-interaction-question"');
    expect(html).toContain('选择发布方式？');
    expect(html).not.toContain('data-testid="chat-dock-interaction-approval"');
    expect(html).not.toContain('data-testid="composer"');
  });

  it('uses approval only when there is no pending question, otherwise shows composer', () => {
    expect(resolveChatDockInteraction({ approval })).toBe('approval');
    expect(resolveChatDockInteraction({})).toBe('composer');

    const approvalHtml = renderToStaticMarkup(
      <ChatDock
        {...baseProps}
        projection={{ ...baseProjection, pendingInteraction: { kind: 'approval', card: approval } }}
        pendingApproval={{
          onApprove: () => undefined,
          onReject: () => undefined,
        }}
        composer={<div data-testid="composer">Composer</div>}
      />,
    );
    expect(approvalHtml).toContain('data-testid="chat-dock-interaction-approval"');
    expect(approvalHtml).not.toContain('data-testid="composer"');

    const composerHtml = renderToStaticMarkup(
      <ChatDock {...baseProps} composer={<div data-testid="composer">Composer</div>} />,
    );
    expect(composerHtml).toContain('data-testid="chat-dock-interaction-composer"');
    expect(composerHtml).toContain('data-testid="composer"');
  });

  it('keeps a pending human decision visible but read-only when the Runtime lacks HITL', () => {
    const html = renderToStaticMarkup(
      <ChatDock
        {...baseProps}
        projection={{ ...baseProjection, pendingInteraction: { kind: 'question', card: question } }}
        runtimeCapabilities={{ ...runtimeCapabilities, humanDecision: false }}
        pendingQuestion={{ onAnswer: () => undefined }}
        composer={<div data-testid="composer">Composer</div>}
      />,
    );

    expect(html).toContain('data-runtime-capability-unavailable="humanDecision"');
    expect(html).toContain('选择发布方式？');
    expect(html).toContain('disabled=""');
    expect(html).not.toContain('data-testid="composer"');
  });

  it('preserves background and output evidence while disabling unsupported actions', () => {
    const backgroundHtml = renderToStaticMarkup(
      <ChatDockWorkTray
        jobs={[{ id: 'bg-1', command: 'pnpm test', title: '验证', status: 'running' }]}
        outputFiles={[]}
        defaultPanel="background"
        t={t}
        runId="run-1"
        runtimeCapabilities={{ ...runtimeCapabilities, backgroundCommands: false }}
        foregroundShell={{ command: 'pnpm test', title: '验证', status: 'running' }}
        onKillJob={() => undefined}
        onMoveForegroundToBackground={() => undefined}
      />,
    );
    expect(backgroundHtml).toContain('data-runtime-capability-unavailable="backgroundCommands"');
    expect(backgroundHtml).toContain('data-testid="task-row-bg-1"');
    expect(backgroundHtml).toContain('验证');
    expect(backgroundHtml).not.toContain('data-testid="foreground-shell-move-action"');

    const outputHtml = renderToStaticMarkup(
      <ChatDockWorkTray
        jobs={[]}
        outputFiles={['report.md']}
        defaultPanel="outputs"
        t={t}
        runId="run-1"
        runtimeCapabilities={{ ...runtimeCapabilities, fileArtifacts: false }}
        onKillJob={() => undefined}
        onOpenOutput={() => undefined}
        onRevealOutput={() => undefined}
      />,
    );
    expect(outputHtml).toContain('data-runtime-capability-unavailable="fileArtifacts"');
    expect(outputHtml).toContain('report.md');
    expect(outputHtml).toContain('disabled=""');
  });

  it('moves a pending interaction out of Timeline and restores it only after sealing', () => {
    const pendingMessage: ChatMessage = {
      id: 'approval-message',
      agent: 'Assistant',
      text: '请在上方审批',
      planCard: approval,
    };
    expect(canonicalBlocksForMessage(pendingMessage)).toHaveLength(0);
    expect(canonicalBlocksForMessage({
      ...pendingMessage,
      planCard: { ...approval, status: 'approved' },
    }).length).toBeGreaterThan(0);
    expect(resolveChatDockInteraction({
      approval: { ...approval, status: 'approved' },
    })).toBe('composer');
  });

  it('keeps work-panel selection exclusive and dismisses the selected panel on a second click', () => {
    expect(nextDockWorkPanel(null, 'background')).toBe('background');
    expect(nextDockWorkPanel('background', 'todos')).toBe('todos');
    expect(nextDockWorkPanel('todos', 'todos')).toBeNull();
  });

  it('renders Goal, Plan, Bash, Subagent and Todo as one exclusive pill rail', () => {
    const html = renderToStaticMarkup(
      <ChatDock
        {...baseProps}
        projection={{
          ...baseProjection,
          goal: { title: '统一消息所有权', progress: 40, done: false },
          plan: { ...approval, status: 'approved', kind: 'plan_review', steps: ['迁移', '验证'] },
          jobs: [{ id: 'bash-1', command: 'pnpm test', title: '测试', status: 'failed' }],
          subtasks: [{ id: 'agent-1', type: 'implement', title: '迁移 Dock', status: 'running' }],
          todos: [{ id: 'todo-1', content: '完成唯一所有者', status: 'in_progress' }],
        }}
        composer={<div>Composer</div>}
      />,
    );

    expect(html).toContain('data-testid="dock-work-tab-goal"');
    expect(html).toContain('data-testid="dock-work-tab-plan"');
    expect(html).toContain('data-testid="dock-work-tab-background"');
    expect(html).toContain('data-testid="dock-work-tab-subtasks"');
    expect(html).toContain('data-testid="dock-work-tab-todos"');
    expect(html).toContain('(40%)');
    expect(html).toContain('data-status-dot="running"');
  });

  it('publishes one measured Dock height while Timeline only renders sealed interactions', () => {
    const dockSource = readFileSync(new URL('./ChatDock.tsx', import.meta.url), 'utf8');
    const feedSource = readFileSync(new URL('../ChatFeed.tsx', import.meta.url), 'utf8');
    const timelineSource = readFileSync(
      new URL('../ChatMessageStructuredContent.tsx', import.meta.url),
      'utf8',
    );
    const projectionSource = readFileSync(
      new URL('../chatFeedProjection.ts', import.meta.url),
      'utf8',
    );

    expect(dockSource).toContain('new ResizeObserver');
    expect(dockSource).toContain("document.documentElement.style.setProperty('--dock-h'");
    expect(dockSource).toContain('{prelude}');
    expect(dockSource).not.toContain('--yunbao-chat-dock-height');
    expect(dockSource.match(/onHeightChange\?\.\(height\);/gu)).toHaveLength(1);
    expect(dockSource).not.toContain('clutchState');
    expect(feedSource).toContain('onHeightChange={handleChatDockHeightChange}');
    expect(feedSource).not.toContain('Pick an option in the question card above');
    expect(projectionSource).toContain("(block.payload.kind ?? 'plan_review') === 'plan_review'");
    expect(timelineSource).toContain('<PlanPanel');
    expect(timelineSource).not.toContain('<PlanCardView');
    expect(projectionSource).toContain("block.payload.status !== 'pending'");
    expect(timelineSource).not.toContain('message.planCard');
    expect(timelineSource).not.toContain('message.questionCard');
    expect(timelineSource).not.toContain('pendingApprovalMessageId');
    expect(timelineSource).not.toContain('pendingQuestionMessageId');
  });
});

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type {
  BackgroundJob,
  DiffSummary,
  QuestionAnswer,
  QuestionCard,
  VerificationReport,
} from '../types';
import { ChatDockWorkTray } from './chat/ChatDock';
import { DiffSummaryCardView } from './DiffSummaryCardView';
import { diffSummaryFileLines } from './chat/toolDiffDetail';
import { DiagnosticsIssuesStrip } from './DiagnosticsIssuesStrip';
import { FilesChangedChips } from './FilesChangedChips';
import {
  QuestionCardView,
  buildQuestionResponse,
  questionKeyboardAction,
  questionMinimizedSummary,
  questionIsAnswered,
  seedRecommendedQuestionAnswers,
  toggleQuestionOption,
} from './QuestionCardView';
import { normalizeQuestionCard, normalizeVerificationReport } from '../services/structuredStateNormalization';
import { VerificationReportCardView } from './VerificationReportCardView';

const t = (key: string) => ({
  Question: '问题',
  'Awaiting your choice': '等待你的选择',
  'Click an option below to continue': '选择后继续',
  'Select option': '选择',
  'Next actions': '下一步',
  Modified: '已修改',
  Subtasks: '子任务',
  Running: '运行中',
  Done: '完成',
  Failed: '失败',
  'View output': '查看输出',
  'Background jobs': '后台命令',
  'Background tasks': '后台任务',
  'Background agents': '后台智能体',
  'Current progress': '当前进度',
  'Work products': '产物',
  'Foreground command running': '前台命令运行中',
  'Move to background': '移到后台',
}[key] ?? key);

describe('upstream structured evidence cards', () => {
  it('renders a pending question as an interactive gate', () => {
    const card: QuestionCard = {
      question: '采用上游结构吗？',
      options: [
        { id: 'yes', label: '采用' },
        { id: 'no', label: '不采用' },
      ],
      status: 'pending',
    };
    const html = renderToStaticMarkup(
      <QuestionCardView card={card} t={t} interactive onSelect={() => undefined} />,
    );

    expect(html).toContain('data-testid="question-card"');
    expect(html).toContain('data-status="pending"');
    expect(html).toContain('采用上游结构吗？');
    expect(html).toContain('data-testid="question-option-yes"');
    expect(html).toContain('class="qcard"');
    expect(html).not.toContain('g2-ui-card');
    expect(html).toContain('class="qh"');
    expect(html).toContain('class="qtitle">采用上游结构吗？</span>');
    expect(html).toContain('class="qopt-key">1</span>');
    expect(html).not.toContain('class="qopt-glyph rad"');
    expect(html).toContain('class="qh-ic"');
    expect(html).not.toContain('等待你的选择');
  });

  it('normalizes and renders the upstream multi-question contract', () => {
    const card = normalizeQuestionCard({
      question_id: 'question-call-1',
      status: 'pending',
      questions: [
        {
          id: 'storage',
          header: '存储',
          question: '选择数据库？',
          options: [
            { id: 'pg', label: 'Postgres（推荐）', description: '适合多人协作', recommended: true },
            { id: 'sqlite', label: 'SQLite', description: '适合本地单机' },
          ],
          multi_select: false,
          allow_other: true,
          other_label: '其他数据库',
        },
        {
          id: 'features',
          header: '能力',
          question: '需要哪些能力？',
          options: [
            { id: 'backup', label: '备份' },
            { id: 'audit', label: '审计' },
          ],
          multi_select: true,
        },
      ],
    });

    expect(card?.questionId).toBe('question-call-1');
    expect(card?.questions).toHaveLength(2);
    expect(card?.questions?.[0]).toMatchObject({
      id: 'storage',
      header: '存储',
      multiSelect: false,
      allowOther: true,
      otherLabel: '其他数据库',
    });

    const seeded = seedRecommendedQuestionAnswers(card!);
    expect(seeded).toEqual({ storage: { kind: 'single', optionId: 'pg' } });
    const multi = toggleQuestionOption(card!.questions![1], undefined, 'backup');
    expect(multi).toEqual({ kind: 'multi', optionIds: ['backup'] });
    expect(questionIsAnswered(multi)).toBe(true);

    const answers: Record<string, QuestionAnswer> = {
      ...seeded,
      features: multi,
    };
    expect(buildQuestionResponse(answers)).toEqual({ answers, method: 'click' });

    const html = renderToStaticMarkup(
      <QuestionCardView card={card!} t={t} interactive onAnswer={() => undefined} />,
    );
    expect(html).toContain('data-question-count="2"');
    expect(html).toContain('data-testid="question-step-storage"');
    expect(html).toContain('class="qh-chip" data-testid="question-step-storage">1</span>');
    expect(html).toContain('class="qtitle">存储 · 选择数据库？</span>');
    expect(html).not.toContain('g2-badge');
    expect(html).toContain('Postgres（推荐）');
    expect(html).toContain('适合多人协作');
    expect(html).toContain('data-testid="question-other-input"');
  });

  it('keeps the upstream minimized summary and keyboard action contract', () => {
    const card: QuestionCard = {
      questionId: 'keyboard-card',
      question: '选择数据库？',
      options: [
        { id: 'pg', label: 'Postgres' },
        { id: 'sqlite', label: 'SQLite' },
      ],
      questions: [{
        id: 'storage',
        question: '选择数据库？',
        options: [
          { id: 'pg', label: 'Postgres' },
          { id: 'sqlite', label: 'SQLite' },
        ],
      }],
      status: 'pending',
    };

    expect(questionMinimizedSummary(card, 0, {})).toBe('选择数据库？');
    expect(questionKeyboardAction({
      key: '2',
      card,
      step: 0,
      answers: {},
      minimized: false,
      busy: false,
      inField: false,
    })).toEqual({ type: 'option', optionId: 'sqlite' });
    expect(questionKeyboardAction({
      key: '2',
      card,
      step: 0,
      answers: {},
      minimized: true,
      busy: false,
      inField: false,
    })).toEqual({ type: 'none' });
    expect(questionKeyboardAction({
      key: 'Escape',
      card,
      step: 0,
      answers: {},
      minimized: false,
      busy: true,
      inField: false,
    })).toEqual({ type: 'none' });
  });

  it('seals an answered Question as the fixed G2 receipt instead of a disabled form', () => {
    const answered: QuestionCard = {
      question: '选择数据库？',
      options: [{ id: 'pg', label: 'Postgres' }],
      status: 'answered',
      selectedId: 'pg',
      selectedLabel: 'Postgres',
    };
    const html = renderToStaticMarkup(<QuestionCardView card={answered} t={t} />);

    expect(html).toContain('data-testid="question-receipt"');
    expect(html).toContain('class="ask-receipt"');
    expect(html).toContain('Postgres');
    expect(html).not.toContain('data-testid="question-option-pg"');
  });

  it('normalizes and renders a question action error without another answers store', () => {
    const card = normalizeQuestionCard({
      question_id: 'question-error',
      question: '继续吗？',
      options: [{ id: 'yes', label: '继续' }],
      status: 'pending',
      error: '提交失败，请重试',
    });

    expect(card?.error).toBe('提交失败，请重试');
    const html = renderToStaticMarkup(<QuestionCardView card={card!} t={t} />);
    expect(html).toContain('data-testid="question-error"');
    expect(html).toContain('提交失败，请重试');
  });

  it('renders failed verification with actionable evidence', () => {
    const report: VerificationReport = {
      title: '主版本验证',
      conclusion: 'failed',
      summary: '运行物不是 main',
      steps: [{ id: 'bundle', name: '校验 bundle 哈希', status: 'failed' }],
      nextActions: ['重新打包 main'],
    };
    const html = renderToStaticMarkup(<VerificationReportCardView report={report} t={t} />);

    expect(html).toContain('data-conclusion="failed"');
    expect(html).toContain('校验 bundle 哈希');
    expect(html).toContain('重新打包 main');
  });

  it.each(['model_report', undefined, 'runner'])('does not turn %s report into executed validation', (source) => {
    const report = normalizeVerificationReport({
      title: 'Claimed tests', source, conclusion: 'passed',
      steps: [{ id: 'test', name: 'pytest', status: 'passed' }],
    })!;
    const html = renderToStaticMarkup(<VerificationReportCardView report={report} t={t} />);
    expect(html).toContain('Report says passed');
    expect(html).toContain(`data-evidence-source="${source === 'model_report' ? source : 'unknown'}"`);
    expect(html).not.toContain('is-success');
    expect(html).toContain(source === 'model_report'
      ? 'Model-submitted report; compare with actual tool results.'
      : 'Report origin unverified; compare with actual tool results.');
    expect(report.source).toBe(source === 'model_report' ? source : undefined);
  });

  it('renders a reviewable diff card', () => {
    const summary: DiffSummary = {
      title: '结构迁移',
      summary: '以 Clutch v1.3.0 为基线',
      files: [{ path: 'src/ChatFeed.tsx', status: 'M', summary: '拆分状态组件' }],
    };
    const html = renderToStaticMarkup(
      <DiffSummaryCardView summary={summary} t={t} onOpenDetail={() => undefined} />,
    );

    expect(html).toContain('data-testid="diff-summary-card"');
    expect(html).toContain('data-tool-renderer="diff"');
    expect(html).toContain('结构迁移');
    expect(html).toContain('以 Clutch v1.3.0 为基线');
  });

  it('keeps background and fallback foreground commands in the Dock', () => {
    const job: BackgroundJob = {
      id: 'tests',
      command: 'pnpm test',
      title: '前端测试',
      status: 'running',
    };
    const background = renderToStaticMarkup(
      <ChatDockWorkTray
        jobs={[job]}
        defaultPanel="background"
        foregroundShell={{ command: 'pnpm lint', title: '类型检查', status: 'running' }}
        t={t}
        onKillJob={() => undefined}
        onMoveForegroundToBackground={() => undefined}
      />,
    );

    expect(background).toContain('data-testid="chat-dock-work-tray"');
    expect(background).toContain('data-surface-depth="single"');
    expect(background).toContain('data-testid="dock-work-tab-background"');
    expect(background).toContain('data-testid="tasks-pane"');
    expect(background).toContain('data-task-layout="flat"');
    expect(background).toContain('后台任务');
    expect(background).not.toMatch(/<p(?:\s|>)/);
    expect(background).toContain('data-testid="foreground-shell-move-action"');
  });

  it('deduplicates outputs, hides transient document locks, and keeps the owning run', () => {
    const html = renderToStaticMarkup(
      <FilesChangedChips
        paths={[
          'src/App.tsx',
          'src/App.tsx',
          'src/ChatFeed.tsx',
          'outputs/.~report.docx',
          'outputs/~$report.docx',
        ]}
        label="Changed files"
        runId="run-owned-output"
        onOpen={() => undefined}
        onReveal={() => undefined}
      />,
    );

    expect(html).toContain('data-testid="files-changed-chips"');
    expect(html.match(/data-workspace-path="src\/App\.tsx"/g)).toHaveLength(1);
    expect(html).toContain('src/ChatFeed.tsx');
    expect(html).not.toContain('.~report.docx');
    expect(html).not.toContain('~$report.docx');
    expect(html).not.toContain('data-workspace-path="outputs/report.docx"');
    expect(html).toContain('data-workspace-run-id="run-owned-output"');
    expect(html).toContain('data-output-layout="evidence-list"');
    expect(html.match(/data-testid="workspace-output-row"/g)).toHaveLength(2);
    expect(html.match(/data-testid="workspace-output-open"/g)).toHaveLength(2);
    expect(html).not.toContain('data-testid="workspace-output-reveal"');
    expect(html).not.toContain('data-output-action="reveal-system"');
    expect(html).toContain('data-output-surface="message"');
    expect(html).toContain('data-reference-component="turn-files-summary"');
    expect(html).toContain('class="turn-files"');
    expect(html).toContain('class="tf-title"');
    expect(html).toContain('class="tf-row"');
    expect(html).toContain('class="tf-file"');
    expect(html).toContain('class="tf-dir"');
    expect(html).toContain('class="tf-base"');
    expect(html).toContain('data-icon-name="file-pen-line"');
    expect(html).not.toContain('data-icon-name="attach_file"');
    expect(html).not.toContain('open_in_new');
    expect(html).not.toContain('folder_open');
  });

  it('keeps Finder actions in the output Dock instead of duplicating them in Timeline', () => {
    const html = renderToStaticMarkup(
      <FilesChangedChips
        paths={['outputs/report.docx']}
        label="Work products"
        surface="dock"
        onOpen={() => undefined}
        onReveal={() => undefined}
      />,
    );

    expect(html).toContain('data-output-surface="dock"');
    expect(html).toContain('data-testid="workspace-output-reveal"');
    expect(html).toContain('folder_open');
    expect(html).not.toContain('data-reference-component="turn-files-summary"');
  });

  it('never parses OOXML ZIP bytes as a text diff', () => {
    expect(diffSummaryFileLines({
      path: 'outputs/report.xlsx',
      status: 'A',
      patch: 'PK\u0003\u0004\u0014\u0008��docProps/app.xml',
    })).toBeNull();
  });

  it('renders run-owned code diagnostics above the shared composer', () => {
    const html = renderToStaticMarkup(
      <DiagnosticsIssuesStrip
        issues={[
          {
            tool: 'py_compile',
            path: 'src/broken.py',
            line: '7',
            message: 'syntax error',
          },
        ]}
        t={t}
      />,
    );

    expect(html).toContain('data-testid="chat-diagnostics-strip"');
    expect(html).toContain('src/broken.py');
    expect(html).toContain('syntax error');
  });
});

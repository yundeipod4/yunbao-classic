import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { ChatMessage, ClutchState } from '../types';
import { normalizeChatMessage } from '../services/clutchStateUtils';
import { adaptClutchStateToYunbaoRunSnapshot } from '../services/yunbaoRuntimeAdapter';
import {
  canonicalBlocksForMessage,
  canonicalSnapshotForMessages,
} from '../testSupport/canonicalProjectionFixtures';
import { formatComposerAnnotations } from '../services/annotationApi';
import { formatComposerMessageQuotes } from '../services/composerTransfer';
import { formatComposerNoteContexts } from '../services/noteComposerContext';
import { formatScratchDiscussionForMain } from '../services/scratchDiscussionApi';
import {
  ChatMessageStructuredContent as ProjectedChatMessageStructuredContent,
} from './ChatMessageStructuredContent';
import {
  projectTimelineMessagePresentation,
  projectChatFeedState as projectSnapshot,
} from './chatFeedProjection';
import { ChatFeedWorkingIdentity } from './ChatFeedWorkingIdentity';
import { ActivityRun } from './chat/ActivityRun';
import { ChatDockWorkTray } from './chat/ChatDock';
import { ThinkingBlock } from './chat/ThinkingBlock';
import { projectCanonicalActivity } from './chat/activityProjection';
import { LanguageProvider } from './LanguageContext';

const t = (value: string) => value;

it('uses the existing file card for unattributed observations without a generated-file claim', () => {
  const html = renderToStaticMarkup(<ProjectedChatMessageStructuredContent t={t} workspaceRunId="original-task"
    presentation={{ messageId: 'observed', live: false, leading: null,
      trailing: { filesChanged: [], workspaceChanges: ['other-member.txt'], plan: null,
        todos: [], verificationReport: null, diffSummary: null } }} />);
  expect(html).toContain('Workspace changes · source unconfirmed');
  expect(html).toContain('data-workspace-run-id="original-task"');
  expect(html).toContain('data-workspace-path="other-member.txt"');
  expect(html).not.toContain('files changed');
  expect(html.match(/data-testid="workspace-output-open"/gu)).toHaveLength(1);
});

it('renders unrelated output receipts alongside a tool diff for another file', () => {
  const changed = {path:'a.txt', status:'M' as const};
  const message: ChatMessage = {id:'mixed', agent:'Assistant', text:'', toolSteps:[
    {id:'edit', kind:'edit', tool:'Edit', title:'Edit', status:'completed', fileDiff:changed},
  ], filesChanged:['a.txt','b.txt'], diffSummary:{title:'Combined diff',files:[changed,{path:'b.txt',status:'A'}]}};
  const projection = projectSnapshot(canonicalSnapshotForMessages([message]));
  const presentation = projection.messagePresentationById.mixed.structured;
  const html = renderToStaticMarkup(<ProjectedChatMessageStructuredContent t={t} presentation={presentation} />);
  expect(html).toContain('data-workspace-path="b.txt"');
  expect(presentation.trailing.filesChanged).toEqual(['b.txt']);
  expect(presentation.trailing.diffSummary?.files.map(file => file.path)).toEqual(['a.txt', 'b.txt']);
  expect(Object.values(projection.toolDiffDetailById).find(target => target.kind === 'summary')).toMatchObject({files:[{path:'a.txt'},{path:'b.txt'}]});
});

it('keeps a background notice between its preceding and following tool even when the answer seals', () => {
  const message: ChatMessage = {id:'notice-order', agent:'Assistant', text:'done',
    toolSteps:['a','b'].map(id => ({id,kind:'read',tool:'Read',title:'Read',status:'completed'})),
    contentBlocks:[{id:'first',kind:'tool',toolStepId:'a'}, {id:'notice',kind:'notification',items:[
      {id:'n',type:'task.completed',sourceKind:'task',sourceId:'job',title:'Notice checkpoint',severity:'info',raw:'',status:'completed'},
    ]},{id:'second',kind:'tool',toolStepId:'b'},{id:'final',kind:'answer',text:'done'}]};
  const projection = projectSnapshot(canonicalSnapshotForMessages([message]));
  const row = projection.presentationRows.find(r => r.kind === 'turn' && r.orderedPresentation);
  if (row?.kind !== 'turn' || !row.orderedPresentation) throw new Error('Missing turn presentation');
  const html = renderToStaticMarkup(<ProjectedChatMessageStructuredContent t={t} presentation={{...row.orderedPresentation,live:true}} />);
  const positions = ['data-tool-id="a"','Notice checkpoint','data-tool-id="b"','data-ordered-block="final"'].map(text => html.indexOf(text));
  expect(positions.every(position => position >= 0)).toBe(true);
  expect(positions).toEqual([...positions].sort((a,b) => a-b));
});

function projectMessageActivity(message: ChatMessage) {
  return projectCanonicalActivity(canonicalBlocksForMessage(message));
}

function ChatMessageStructuredContent({
  message,
  activityProjection,
  hideTodoList,
  hideFilesChanged,
  hidePlanCard,
  openFold,
  ...props
}: Omit<ComponentProps<typeof ProjectedChatMessageStructuredContent>, 'presentation'> & {
  message: ChatMessage;
  activityProjection?: ReturnType<typeof projectMessageActivity>;
  hideTodoList?: boolean;
  hideFilesChanged?: boolean;
  hidePlanCard?: boolean;
  openFold?: boolean;
}) {
  const snapshot = canonicalSnapshotForMessages([message]);
  const blocks = snapshot.turns.flatMap((turn) => turn.blocks);
  const presentation = projectTimelineMessagePresentation(snapshot.messageEnvelopes[0]!, {
    blocks,
    activity: activityProjection,
    hideTodos: hideTodoList,
    hideFiles: hideFilesChanged,
    hidePlan: hidePlanCard,
  }).structured;
  return (
    <ProjectedChatMessageStructuredContent
      {...props}
      presentation={openFold ? { ...presentation, live: true } : presentation}
    />
  );
}

vi.stubGlobal('localStorage', {
  getItem: () => 'zh',
  setItem: () => undefined,
});

function state(patch: Partial<ClutchState> = {}): ClutchState {
  return {
    run_id: 'run_projection',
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

const projectChatFeedState = (runtimeState: ClutchState) => (
  projectSnapshot(adaptClutchStateToYunbaoRunSnapshot(runtimeState))
);

function ProjectedLivePresentation({
  projection,
}: {
  projection: ReturnType<typeof projectChatFeedState>;
}) {
  const orderedPresentations = projection.presentationRows.flatMap((row) => (
    row.kind === 'turn' && row.orderedPresentation ? [row.orderedPresentation] : []
  ));
  const workingRow = projection.presentationRows.find((row) => row.kind === 'working');
  return (
    <>
      {orderedPresentations.map((presentation) => (
        <ProjectedChatMessageStructuredContent
          key={presentation.messageId}
          presentation={presentation}
          t={t}
          renderOrderedText={(text) => text}
        />
      ))}
      {workingRow?.kind === 'working' ? (
        <ChatFeedWorkingIdentity t={t} />
      ) : null}
    </>
  );
}

const projectMessages = (
  messages: readonly ChatMessage[],
  status: ClutchState['status'],
) => projectSnapshot(adaptClutchStateToYunbaoRunSnapshot(state({
  messages: [...messages],
  status,
})));

describe('structured chat presentation boundary', () => {
  it('routes ordered work through the ActivityRun and TurnFold owners', () => {
    const sourcePath = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      'ChatMessageStructuredContent.tsx',
    );
    const source = readFileSync(sourcePath, 'utf8');

    expect(source).toContain("from './chat/ActivityRun'");
    expect(source).toContain("from './chat/TurnFold'");
    expect(source).toContain('activityProjection');
    expect(source).not.toContain('projectMessageActivity(');
    expect(source).not.toContain('groupToolSequenceEntries');
  });

  it('projects Timeline status, badge and text ownership before ChatFeed renders it', () => {
    const projection = projectChatFeedState(state({
      status: 'idle',
      messages: [
        { id: 'user-status', agent: 'User', text: '开始', status: 'COMPLETED' },
        {
          id: 'failed-status',
          agent: '云宝助手',
          text: '命令失败',
          status: 'FAILED',
          badgeText: 'FAILED',
        },
        {
          id: 'compaction-status',
          agent: 'System',
          text: '摘要',
          status: 'COMPLETED',
          badgeText: 'COMPACTION',
        },
        {
          id: 'external-status',
          agent: 'Claude Code CLI',
          text: '已验证',
          status: 'COMPLETED',
        },
        {
          id: 'question-status',
          agent: '云宝助手',
          text: '这段原始文本不能和交互卡同时出现',
          questionCard: {
            question: '继续吗？',
            status: 'pending',
            options: [{ id: 'yes', label: '继续' }],
          },
        },
      ],
    }));

    expect(projection.messagePresentationById['failed-status']).toMatchObject({
      turnRole: 'assistant',
      surface: 'error',
      suppressBodyText: false,
      badge: null,
    });
    expect(projection.messagePresentationById['compaction-status']).toMatchObject({
      turnRole: 'assistant',
      surface: 'compaction',
      suppressBodyText: false,
      badge: { label: 'COMPACTION', tone: 'warning' },
    });
    expect(projection.messagePresentationById['user-status']?.turnRole).toBe('user');
    expect(projection.messagePresentationById['external-status']).toMatchObject({
      turnRole: 'assistant',
      surface: 'default',
      suppressBodyText: false,
      badge: null,
    });
    expect(projection.messagePresentationById['question-status']?.suppressBodyText).toBe(true);

    const feed = readFileSync(
      new URL('./ChatFeed.tsx', import.meta.url),
      'utf8',
    );
    expect(feed).toContain('chatFeedProjection.messagePresentationById[msg.messageId]');
    expect(feed).not.toContain("msg.status === 'FAILED'");
    expect(feed).not.toContain("msg.badgeText?.includes('COMPACTION')");
    expect(feed).not.toContain("msg.questionCard?.status === 'pending'");
  });

  it('projects nested user context, body routing and copy text before Timeline renders it', () => {
    let userText = '[file: /tmp/spec.pdf]\n请审查这份规范';
    userText = formatComposerNoteContexts([{
      id: 'note-1',
      name: '契约说明',
      path: 'notes/contract.md',
      content: '笔记正文',
    }], userText);
    userText = formatComposerMessageQuotes([{
      sourceRunId: 'run-source',
      sourceTitle: '来源对话',
      text: '引用正文',
    }], userText);
    userText = formatComposerAnnotations([{
      id: 'annotation-1',
      workspace: '/tmp',
      source_type: 'message',
      run_id: 'run_projection',
      message_id: 'assistant-source',
      note_path: '',
      quote: '原文',
      range_start: 0,
      range_end: 2,
      comment: '请修正',
      status: 'open',
      created_at: '2026-08-27T00:00:00Z',
      updated_at: '2026-08-27T00:00:00Z',
    }], userText);
    userText = formatScratchDiscussionForMain({
      anchor: '锚点',
      focus: '焦点',
      conclusion: '侧聊结论',
    }, userText);

    const projection = projectChatFeedState(state({
      status: 'idle',
      messages: [
        { id: 'user-content', agent: 'User', text: userText, status: 'COMPLETED' },
        {
          id: 'assistant-ordered',
          agent: '云宝助手',
          text: '最终回答',
          status: 'COMPLETED',
          contentBlocks: [{ id: 'text-1', kind: 'text', text: '最终回答' }],
        },
        {
          id: 'assistant-diff',
          agent: '云宝助手',
          text: '',
          status: 'COMPLETED',
          diffSummary: { title: '已修改', files: [], inline: true },
        },
      ],
    }));

    const user = projection.messagePresentationById['user-content'];
    expect(user?.content.displayText).toBe('[file: /tmp/spec.pdf]\n请审查这份规范');
    expect(user?.content.copyText).toBe('[file: /tmp/spec.pdf]\n请审查这份规范');
    expect(user?.content.promptContexts.map((item) => item.id)).toEqual([
      'annotations',
      'side-chat',
      'message-quotes',
      'notes',
    ]);
    expect(user?.content.bodyOwner).toBe('timeline-markdown');
    expect(user?.actions.canEdit).toBe(true);
    expect(projection.messagePresentationById['assistant-ordered']?.content.bodyOwner)
      .toBe('ordered-blocks');
    expect(projection.messagePresentationById['assistant-diff']?.content)
      .not.toHaveProperty('inlineDiffOnly');

    const feed = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
    const start = feed.indexOf('const renderTurn = useCallback(');
    const end = feed.indexOf('{/* Active direct-dist footer contract', start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const messageRender = feed.slice(start, end);
    expect(messageRender).toContain('timelineMessagePresentation.content');
    expect(messageRender).not.toContain('const assistantRunText');
    expect(messageRender).not.toContain('resolveAssistantContentSource');
    expect(messageRender).not.toContain('splitScratchDiscussionContext');
    expect(messageRender).not.toContain('splitComposerAnnotations');
    expect(messageRender).not.toContain('splitComposerNoteContexts');
    expect(messageRender).not.toContain('parseChatContent(');
    expect(messageRender).not.toContain('const isInlineDiffOnly');
    expect(messageRender).not.toContain("msg.status === 'RUNNING'");
    expect(messageRender).not.toContain("msg.status === 'COMPLETED'");
    expect(feed).not.toContain('setInputValue(msg.text)');
    expect(feed).not.toContain('visibleConversationMessageText');
    expect(feed).not.toContain('splitScratchDiscussionContext');
    expect(feed).not.toContain('splitComposerAnnotations');
    expect(feed).not.toContain('splitComposerNoteContexts');

    const activeProjection = projectChatFeedState(state({
      status: 'running',
      messages: [{ id: 'active-user', agent: 'User', text: '运行中', status: 'COMPLETED' }],
    }));
    expect(activeProjection.messagePresentationById['active-user']?.actions.canEdit).toBe(false);

    const queuedProjection = projectChatFeedState(state({
      status: 'running',
      pending_chat_queue: [{
        text: userText,
        client_message_id: 'queued-context',
      }],
    }));
    expect(queuedProjection.queuedPrompts).toEqual([{
      id: 'queued-context',
      sourceText: userText,
      text: '请审查这份规范',
      attachments: [{
        id: 'file-0',
        kind: 'file',
        src: '/tmp/spec.pdf',
        name: 'spec.pdf',
      }],
    }]);
  });

  it('keeps the message body on the upstream ChatFeed render path', () => {
    const sourcePath = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      'ChatFeed.tsx',
    );
    const source = readFileSync(sourcePath, 'utf8');
    const start = source.indexOf('const renderTurn = useCallback(');
    const end = source.indexOf('{/* Active direct-dist footer contract', start);
    const messageRender = source.slice(start, end);

    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(source).not.toContain('function ProgressiveAssistantContent');
    expect(source).not.toContain('function OutputFileLinks');
    expect(source).not.toContain('changedFiles?: string[]');
    expect(messageRender).toContain('messagePresentation.surfaceClassName');
    expect(messageRender).toContain('data-message-presentation=');
    const rowList = source.slice(source.indexOf('{chatPresentationRows.map('), source.indexOf('<SubmittedPromptStack'));
    expect(rowList).toContain('<CompactionDivider');
    expect(rowList).toContain('renderTurn(props)');
    expect(messageRender).not.toContain('isCompactionDigest');

    const leading = messageRender.indexOf('placement="leading"');
    const assistantBody = messageRender.indexOf('<AssistantMessageBody text={displayText}');
    const trailing = messageRender.indexOf('placement="trailing"');
    expect([leading, assistantBody, trailing].every((index) => index >= 0)).toBe(true);
    expect(leading).toBeLessThan(assistantBody);
    expect(assistantBody).toBeLessThan(trailing);
    expect(messageRender).not.toContain('HybridExecutionDetails');
  });

  it('keeps ordinary numbered assistant Markdown as Markdown and reserves choices for structured Question events', () => {
    const chatFeedPath = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      'ChatFeed.tsx',
    );
    const structuredContentPath = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      'ChatMessageStructuredContent.tsx',
    );
    const chatFeedSource = readFileSync(chatFeedPath, 'utf8');
    const structuredContentSource = readFileSync(structuredContentPath, 'utf8');

    expect(chatFeedSource).not.toContain('splitChoiceBlocks');
    expect(chatFeedSource).not.toContain('function ChoiceCards');
    expect(chatFeedSource).not.toContain('onPickChoice');
    expect(structuredContentSource).not.toContain('<QuestionCardView');
    expect(projectChatFeedState(state({ messages: [{ id: 'prose-choice', agent: 'Assistant',
      text: '1. 继续\n2. 停止',
    }] })).dock.questionReceipts).toEqual([]);
  });

  it('decodes every sealed v1.3 message field into typed canonical blocks once', () => {
    const message: ChatMessage = {
      id: 'sealed-all',
      agent: '云宝助手',
      text: '',
      toolSteps: [{
        id: 'tool-1',
        kind: 'edit',
        tool: 'apply_patch',
        title: 'Apply patch',
        status: 'completed',
      }],
      filesChanged: ['src/App.tsx'],
      planCard: { title: 'Plan', status: 'approved', steps: ['One'] },
      todoList: [{ id: 'todo-1', content: 'Finish migration', status: 'completed' }],
      questionCard: {
        question: 'Continue?',
        status: 'answered',
        options: [{ id: 'yes', label: 'Yes' }],
      },
      verificationReport: {
        title: 'Verification',
        conclusion: 'passed',
        steps: [{ id: 'test', name: 'Tests', status: 'passed' }],
      },
      diffSummary: {
        title: 'Diff',
        files: [{ path: 'src/App.tsx', status: 'M' }],
      },
      subtaskCards: [{
        id: 'subtask-1',
        type: 'implement',
        title: 'Split feed',
        status: 'done',
      }],
      bgJob: {
        id: 'job-1',
        command: 'pnpm test',
        title: 'Tests',
        status: 'done',
      },
    };

    expect(canonicalBlocksForMessage(message).map((block) => block.kind)).toEqual([
      'tool',
      'interaction-receipt',
      'interaction-receipt',
      'todo-receipt',
      'verification',
      'diff',
      'subtask',
      'background-job',
      'artifact-ref',
    ]);

    const html = renderToStaticMarkup(
      <ChatMessageStructuredContent message={message} t={t} />,
    );
    expect(html).toContain('data-testid="chat-message-structured-content"');
    expect(html).toContain('data-testid="plan-panel"');
    expect(html).toContain('>One</span>');
    expect(html).toContain('Finish migration');
    expect(html).not.toContain('Continue?');
    const projection = projectSnapshot(canonicalSnapshotForMessages([message]));
    const dock = renderToStaticMarkup(<ChatDockWorkTray jobs={[]}
      questionReceipts={projection.dock.questionReceipts} defaultPanel="questions" t={t} onKillJob={() => undefined} />);
    expect(dock).toContain('Continue?');
    expect(html).toContain('Verification');
    expect(html).not.toContain('Split feed');
    expect(html).not.toContain('pnpm test');
    expect(html).not.toContain('data-sealed-work-id="subtask-1"');
    expect(html).not.toContain('data-sealed-work-id="job-1"');
  });

  it('renders a user-slash Skill activation without exposing its injected XML body', () => {
    const message = {
      id: 'skill-user-1',
      agent: 'User',
      text: '<skill><internal>do not render</internal></skill>',
      skillActivation: {
        id: 'skill:skill-user-1',
        name: 'frontend-design',
        args: '优化消息流',
        source: 'user-slash',
      },
    } as ChatMessage;

    expect(canonicalBlocksForMessage(message).map((block) => block.kind))
      .toContain('skill-activation');
    const html = renderToStaticMarkup(
      <ChatMessageStructuredContent message={message} t={t} placement="leading" openFold />,
    );
    expect(html).toContain('data-testid="skill-activation-card"');
    expect(html).toContain('frontend-design');
    expect(html).toContain('优化消息流');
    expect(html).not.toContain('do not render');
    expect(html).toContain('data-reference-component="skill-act"');
    expect(html).not.toContain('rounded-lg');
    expect(html).not.toContain('border-outline-variant');
  });

  it('keeps same-name user Skill activation and model tool call as separate canonical events', () => {
    const user: ChatMessage = {id:'skill-user',agent:'User',text:'use review',
      skillActivation:{id:'skill:skill-user',name:'review',args:'user material',source:'user-slash'}};
    const model: ChatMessage = {id:'skill-model',agent:'云宝助手',text:'',
      toolSteps:[{id:'model-call',kind:'read',tool:'Skill',status:'completed',title:'Skill',arguments:{skill:'review',args:'model material'}}],
      contentBlocks:[{id:'model-block',kind:'tool',toolStepId:'model-call'}]};
    const snapshot=canonicalSnapshotForMessages([user,model]);
    const blocks=snapshot.turns.flatMap(turn=>turn.blocks);
    expect(blocks.filter(block=>block.kind==='skill-activation')).toHaveLength(1);
    expect(blocks.filter(block=>block.kind==='tool')).toHaveLength(1);
    const html=renderToStaticMarkup(<><ChatMessageStructuredContent message={user} t={t} openFold />
      <ChatMessageStructuredContent message={model} t={t} openFold /></>);
    expect(html).toContain('data-testid="skill-activation-card"');
    expect(html).toContain('data-tool-id="model-call"');
    expect(html).toContain('user material');
    expect(html).toContain('model material');
  });

  it('derives a stable Skill frame only from an explicit user-slash origin', () => {
    const normalized = normalizeChatMessage({
      id: 'skill-origin-1',
      role: 'user',
      content: '<skill><internal>expanded prompt</internal></skill>',
      metadata: {
        origin: {
          kind: 'skill_activation',
          trigger: 'user-slash',
          skillName: 'frontend-design',
          skillArgs: '优化消息流',
        },
      },
    });
    const injected = normalizeChatMessage({
      id: 'skill-origin-injected',
      role: 'user',
      text: 'internal',
      metadata: {
        origin: {
          kind: 'skill_activation',
          trigger: 'system',
          skillName: 'hidden-skill',
        },
      },
    });

    expect(normalized?.skillActivation).toEqual({
      id: 'skill:skill-origin-1',
      name: 'frontend-design',
      args: '优化消息流',
      source: 'user-slash',
    });
    const blocks = canonicalBlocksForMessage(normalized!);
    expect(blocks).toContainEqual(expect.objectContaining({
      kind: 'skill-activation', payload: expect.objectContaining({ args: '优化消息流' }),
    }));
    expect(injected?.skillActivation).toBeUndefined();
  });

  it('routes ordered content through the single ChatFeed owner and masks raw Skill text', () => {
    const sourcePath = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      'ChatFeed.tsx',
    );
    const source = readFileSync(sourcePath, 'utf8');
    const projection = readFileSync(new URL('./chatFeedProjection.ts', import.meta.url), 'utf8');

    expect(projection).toContain('projectCanonicalMessageText(');
    expect(projection).toContain('projectCanonicalStructuredMessagePresentation(');
    expect(projection).not.toContain('message.skillActivation');
    expect(projection).not.toContain('message.contentBlocks');
    expect(source).not.toContain('msg.skillActivation?.args');
    expect(source).not.toContain('msg.contentBlocks?.length');
    expect(source).toContain('renderOrderedText=');
  });

  it('keeps explicit text, thinking, tool and Skill blocks in source order', () => {
    const message = {
      id: 'assistant-ordered-1',
      agent: '云宝助手',
      text: 'legacy aggregate must not own this render',
      toolSteps: [
        { id: 'read-1', kind: 'read', tool: 'Read', status: 'completed', title: 'Read' },
        { id: 'grep-1', kind: 'search', tool: 'Grep', status: 'completed', title: 'Grep' },
        { id: 'bash-1', kind: 'execute', tool: 'Bash', status: 'completed', title: 'Bash' },
      ],
      contentBlocks: [
        { id: 'text-1', kind: 'text', text: '先检查。' },
        { id: 'tool-1', kind: 'tool', toolStepId: 'read-1' },
        { id: 'thinking-1', kind: 'thinking', text: '需要继续定位。' },
        { id: 'tool-2', kind: 'tool', toolStepId: 'grep-1' },
        { id: 'tool-3', kind: 'tool', toolStepId: 'bash-1' },
        {
          id: 'skill-1',
          kind: 'skill',
          activation: {
            id: 'skill-1',
            name: 'systematic-debugging',
            source: 'user-slash',
          },
        },
        { id: 'text-2', kind: 'text', text: '定位完成。' },
      ],
    } as ChatMessage;
    const html = renderToStaticMarkup(
      <LanguageProvider>
        <ChatMessageStructuredContent
          message={message}
          t={t}
          placement="leading"
          activityProjection={projectMessageActivity(message)}
          openFold
          renderOrderedText={(text, blockId) => (
            <span data-ordered-text={blockId}>{text}</span>
          )}
        />
      </LanguageProvider>,
    );

    const firstText = html.indexOf('先检查。');
    const read = html.indexOf('data-tool-glyph="file-text"');
    const thinking = html.indexOf('需要继续定位。');
    const activityRun = html.indexOf('data-testid="activity-run"');
    const skill = html.indexOf('systematic-debugging');
    const finalText = html.indexOf('定位完成。');
    expect([firstText, read, thinking, activityRun, skill, finalText].every((index) => index >= 0)).toBe(true);
    expect(firstText).toBeLessThan(activityRun);
    expect(activityRun).toBeLessThan(read);
    expect(read).toBeLessThan(thinking);
    expect(thinking).toBeLessThan(skill);
    expect(skill).toBeLessThan(finalText);
  });

  it('uses the Todo tool row as sealed Timeline evidence without a second TodoCard copy', () => {
    const message = {
      id: 'todo-owner-1',
      agent: '云宝助手',
      text: '',
      status: 'COMPLETED',
      toolSteps: [{
        id: 'todo-step-1',
        kind: 'other',
        tool: 'todo_write',
        status: 'completed',
        title: 'Update todos',
        arguments: {
          todos: [{ id: 'todo-1', content: '完成契约', status: 'completed' }],
        },
      }],
      contentBlocks: [{ id: 'todo-block-1', kind: 'tool', toolStepId: 'todo-step-1' }],
      todoList: [{ id: 'todo-1', content: '完成契约', status: 'completed' }],
    } as ChatMessage;
    const html = renderToStaticMarkup(
      <ChatMessageStructuredContent
        message={message}
        t={t}
        activityProjection={projectMessageActivity(message)}
        openFold
      />,
    );

    expect(html).toContain('data-testid="todo-tool-body"');
    expect(html).not.toContain('data-testid="todo-card-flat"');
    expect(html.match(/完成契约/gu)).toHaveLength(1);
  });

  it('routes resolved Questions to Dock and leaves Approval tool evidence in Timeline', () => {
    const question = {
      id: 'question-owner',
      agent: '云宝助手',
      text: '',
      toolSteps: [{
        id: 'question-tool',
        kind: 'other',
        tool: 'ask_user_question',
        status: 'completed',
        title: 'Ask user',
        arguments: {
          questions: [{
            question: '继续吗？',
            options: [
              { label: '继续' },
              { label: '停止' },
            ],
            multi_select: false,
          }],
        },
        detail: '{}\n\n── result ──\n{"answers":{"继续吗？":"继续"}}',
      }],
      contentBlocks: [{ id: 'question-tool-block', kind: 'tool', toolStepId: 'question-tool' }],
      questionCard: {
        questionId: 'question-tool',
        question: '继续吗？',
        options: [{ id: 'yes', label: '继续' }],
        status: 'answered',
        selectedId: 'yes',
        selectedLabel: '继续',
      },
    } as ChatMessage;
    const approval = {
      id: 'approval-owner',
      agent: '云宝助手',
      text: '',
      toolSteps: [{
        id: 'approval-tool',
        kind: 'execute',
        tool: 'run_terminal_cmd',
        status: 'completed',
        title: 'Run command',
        arguments: { command: 'pnpm test' },
      }],
      contentBlocks: [{ id: 'approval-tool-block', kind: 'tool', toolStepId: 'approval-tool' }],
      planCard: {
        title: '运行命令',
        steps: [],
        kind: 'shell',
        status: 'approved',
        toolCallId: 'approval-tool',
        command: 'pnpm test',
      },
    } as ChatMessage;
    const questionHtml = renderToStaticMarkup(
      <ChatMessageStructuredContent
        message={question}
        t={t}
        activityProjection={projectMessageActivity(question)}
        openFold
      />,
    );
    const approvalHtml = renderToStaticMarkup(
      <ChatMessageStructuredContent
        message={approval}
        t={t}
        activityProjection={projectMessageActivity(approval)}
        openFold
      />,
    );

    expect(questionHtml).toBe('');
    const projection = projectSnapshot(canonicalSnapshotForMessages([question]));
    expect(projection.dock.questionReceipts).toHaveLength(1);
    const dock = renderToStaticMarkup(<ChatDockWorkTray jobs={[]}
      questionReceipts={projection.dock.questionReceipts} defaultPanel="questions" t={t} onKillJob={() => undefined} />);
    expect(dock.match(/data-testid="question-receipt"/gu)).toHaveLength(1);
    expect(dock).toContain('继续吗？');
    expect(approvalHtml).not.toContain('data-testid="plan-card"');
    expect(approvalHtml.match(/data-testid="agent-tool-step"/gu)).toHaveLength(1);
    expect(approvalHtml).toContain('data-status="completed"');
  });

  it('renders contiguous tools in the G2 ActivityRun disclosure', () => {
    const html = renderToStaticMarkup(
      <ActivityRun
        t={t}
        items={[
          {
            type: 'tool',
            blockId: 'read-reference',
            step: {
              id: 'read-reference',
              kind: 'read',
              tool: 'Read',
              title: 'Read arc.md',
              status: 'completed',
            },
          },
          {
            type: 'tool',
            blockId: 'grep-reference',
            step: {
              id: 'grep-reference',
              kind: 'search',
              tool: 'Grep',
              title: 'Grep owner',
              status: 'running',
            },
          },
        ]}
      />,
    );

    expect(html).toContain('data-reference-component="activity-run"');
    expect(html).toContain('class="activity-run open"');
    expect(html).toContain('class="ar-head"');
    expect(html).toContain('class="ar-body open"');
    expect(html).toContain('class="ar-body-inner"');
    expect(html).toContain('data-activity-state="running"');
    expect(html).toContain('data-g2-icon-name="search"');
    expect(html).toContain('Grep owner');
    expect(html).toContain('Searching Grep owner');
    expect(html).not.toContain('· running');
    expect(html).not.toContain('2 Tool calls');
    expect(html).not.toContain('think-head');
    expect(html).not.toMatch(/rounded-lg|border-outline-variant/u);
    expect(html).not.toContain('<details');
  });

  it('ports the official ThinkingBlock header and disclosure instead of the old paragraph teaser', () => {
    const streaming = renderToStaticMarkup(
      <ThinkingBlock text={'第一段\n\n第二段'} streaming />,
    );
    const sealed = renderToStaticMarkup(
      <ThinkingBlock text={'第一段\n\n第二段'} />,
    );

    expect(streaming).toContain('class="think streaming"');
    expect(streaming).toContain('class="think-head"');
    expect(streaming).toContain('aria-expanded="false"');
    expect(streaming).toContain('class="think-body" inert=""');
    expect(streaming).toContain('class="think-text"');
    expect(streaming).toContain('data-g2-icon-name="thinking"');
    expect(streaming).toContain('Thinking…');
    expect(streaming).toContain('第一段');
    expect(sealed).toContain('class="think"');
    expect(sealed).toContain('class="think-head"');
    expect(sealed).toContain('Thinking');
    expect(sealed).toContain('第二段');
    expect(sealed).not.toContain('class="prev"');
    expect(sealed).not.toContain('class="tc-wrap');
  });

  it('opens a running fixed G2 ActivityRun and collapses it when the run settles', () => {
    const source = readFileSync(
      new URL('./chat/ActivityRun.tsx', import.meta.url),
      'utf8',
    );

    expect(source).toContain("useChatReadingState('activity-open', forceOpen || streaming)");
    expect(source).not.toContain('useState(forceOpen || streaming)');
    expect(source).toContain('inert={!expanded}');
    expect(source).toContain('previousRunning');
    expect(source).toContain('window.clearInterval(timer)');
    expect(source).not.toContain('aria-disabled={forceOpen || streaming || undefined}');
    expect(source).not.toContain('if (!forceOpen && !streaming)');
  });

  it('keeps live and sealed tool activity on the single ActivityRun owner', () => {
    const structuredSource = readFileSync(
      new URL('./ChatMessageStructuredContent.tsx', import.meta.url),
      'utf8',
    );
    const toolRendererSource = readFileSync(
      new URL('./toolRenderers/ToolStepRenderer.tsx', import.meta.url),
      'utf8',
    );

    expect(structuredSource).toContain("from './chat/ActivityRun'");
    expect(structuredSource).toContain('<ActivityRun');
    expect(structuredSource).not.toContain('AgentLiveActivity');
    expect(structuredSource).not.toContain('ToolStepGroup');
    expect(toolRendererSource).not.toContain('export function ToolStepGroup');
  });

  it('preserves explicit order and materializes legacy aggregate order only at the adapter', () => {
    const ordered = {
      id: 'assistant-ordered-frames',
      agent: '云宝助手',
      text: 'aggregate',
      toolSteps: [{ id: 'tool-1', kind: 'read', tool: 'Read', status: 'completed', title: 'Read' }],
      contentBlocks: [
        { id: 'text-1', kind: 'text', text: 'before' },
        { id: 'tool-frame-1', kind: 'tool', toolStepId: 'tool-1' },
        { id: 'text-2', kind: 'text', text: 'after' },
      ],
    } as ChatMessage;
    const legacy: ChatMessage = {
      id: 'assistant-legacy-frames',
      agent: '云宝助手',
      text: 'legacy text',
      toolSteps: [{ id: 'tool-legacy', kind: 'read', tool: 'Read', status: 'completed', title: 'Read' }],
    };

    expect(canonicalBlocksForMessage(ordered).map((block) => block.kind))
      .toEqual(['answer', 'tool', 'answer']);
    expect(canonicalBlocksForMessage(legacy).map((block) => block.kind))
      .toEqual(['tool', 'answer']);
  });

  it('keeps the complete background-job lifecycle in Dock', () => {
    const projection = projectChatFeedState(state({
      status: 'awaiting_human',
      pending_tool_steps: [{
        id: 'tool-awaiting',
        kind: 'execute',
        tool: 'run_terminal_cmd',
        title: 'Run tests',
        status: 'awaiting',
      }],
      agent_todos: [
        { id: 'done', content: 'Split state', status: 'completed' },
        { id: 'next', content: 'Split view', status: 'pending' },
      ],
      bg_jobs: [
        { id: 'sealed', command: 'pnpm test', title: 'Old tests', status: 'done' },
        { id: 'fallback', command: 'pytest', title: 'Backend tests', status: 'failed' },
      ],
      messages: [{
        id: 'sealed-message',
        agent: '云宝助手',
        text: '',
        bgJob: { id: 'sealed', command: 'pnpm test', title: 'Old tests', status: 'done' },
      }],
    }));

    expect(projection.isRunning).toBe(false);
    expect(projection.awaitingHuman).toBe(true);
    expect(projection.liveActivitySteps[0]).toMatchObject({
      id: 'tool-awaiting',
      status: 'awaiting',
    });
    expect(projection.dock.jobs.map((job) => job.id)).toEqual(['sealed', 'fallback']);
    expect('feedFallbackBgJobs' in projection).toBe(false);
  });

  it('attributes the latest list to its execution, including a later segment of that execution', () => {
    const todos = [{ id: 'step', content: '保留原清单', status: 'in_progress' as const }];
    const source = state({
      status: 'running', agent_todos: todos, agent_todo_turn_ids: { step: 'first' },
      assistant_stream: { turn_id: 'first', segment_id: 'supplement', last_seq: 5, blocks: [] },
    });
    const cases = [
      [source, 'current', 'Current progress'],
      [state({ ...source, status: 'awaiting_human' }), 'current', 'Current progress'],
      [state({ ...source, status: 'idle', awaiting_continue: true }), 'previous', 'Previous task progress'],
      [state({ ...source, assistant_stream: {turn_id:'followup',last_seq:0,blocks:[]} }), 'previous', 'Previous task progress'],
      [state({ ...source, agent_todo_turn_ids: undefined }), 'unknown', 'Task checklist'],
    ] as const;
    for (const [snapshot, period, label] of cases) {
      const { dock } = projectChatFeedState(snapshot);
      expect(dock.todos).toEqual(todos);
      expect(dock.todoActivity.period).toBe(period);
      expect([...dock.todoActivity.runningIds]).toEqual(snapshot === source ? ['step'] : []);
      const html = renderToStaticMarkup(<ChatDockWorkTray {...dock} t={t} defaultPanel="todos" onKillJob={() => {}} />);
      expect(html).toContain(`aria-label="${label} 0/1"`);
      expect(html).toContain(`${label} · 0/1`);
      expect(html).toContain('保留原清单');
    }
    expect(projectSnapshot(adaptClutchStateToYunbaoRunSnapshot(source), {executionBlocked:true}).dock.todoActivity.runningIds.size)
      .toBe(0);
    const mixed = projectChatFeedState(state({
      ...source,
      agent_todos: [...todos, { id: 'old', content: '上一轮步骤', status: 'in_progress' }],
      agent_todo_turn_ids: {step: 'first', old: 'earlier'},
    }));
    expect([...mixed.dock.todoActivity.runningIds]).toEqual(['step']);
    const mixedHtml = renderToStaticMarkup(
      <ChatDockWorkTray {...mixed.dock} t={t} defaultPanel="todos" onKillJob={() => {}} />,
    );
    expect(mixedHtml.match(/Earlier record/gu)).toHaveLength(1);
  });

  it('keeps the G2 latest-write-wins Todo state stable across run lifecycle changes', () => {
    const todo = { id: 'todo-1', content: '稳定消息流', status: 'in_progress' as const };

    expect(projectChatFeedState(state({ status: 'running', agent_todos: [todo] })).liveTodos)
      .toEqual([todo]);
    expect(projectChatFeedState(state({ status: 'awaiting_human', agent_todos: [todo] })).liveTodos)
      .toEqual([todo]);
    expect(projectChatFeedState(state({ status: 'idle', agent_todos: [todo] })).liveTodos)
      .toEqual([todo]);

    const sealed = projectChatFeedState(state({
      status: 'idle',
      agent_todos: [todo],
      messages: [{
        id: 'sealed-todo-state',
        agent: '云宝助手',
        text: '',
        todoList: [todo],
      }],
    }));
    expect(sealed.hiddenSealedTodoMessageIds).toEqual(new Set(['sealed-todo-state']));
  });

  it('drops legacy Monitor chat rows while retaining their structured job in Dock', () => {
    const monitor: ChatMessage = {
      id: 'monitor-job-1',
      agent: 'Supervisor',
      text: '[Monitor] Background job finished: pnpm test',
      bgJob: { id: 'job-1', command: 'pnpm test', title: 'Tests', status: 'done' },
    };
    const projection = projectChatFeedState(state({
      status: 'idle',
      messages: [monitor],
      bg_jobs: [monitor.bgJob!],
    }));
    expect(projection.timelineMessages).toEqual([]);
    expect(projection.dock.jobs.map((job) => job.id)).toEqual(['job-1']);
  });

  it('uses subtask cards for Agent detail and only puts explicit background agents in Dock', () => {
    const subtaskMessage: ChatMessage = {
      id: 'assistant-subtask',
      agent: '云宝助手',
      text: '审计完成。',
      subtaskCards: [{
        id: 'agent-audit',
        type: 'explore',
        title: '审计上游',
        status: 'done',
      }],
    };
    const projection = projectChatFeedState(state({
      status: 'idle',
      pending_subtasks: [],
      messages: [subtaskMessage],
    }));

    expect(projection.dock.subtasks).toEqual([]);
    expect(projection.subtaskDetailCards.map((card) => card.id)).toEqual(['agent-audit']);
    const html = renderToStaticMarkup(
      <ChatMessageStructuredContent message={subtaskMessage} t={t} />,
    );
    expect(html).not.toContain('审计上游');
    expect(html).not.toContain('data-sealed-work-id="agent-audit"');
  });

  it('places a matching foreground shell on its existing tool row', () => {
    const projection = projectChatFeedState(state({
      status: 'running',
      pending_tool_steps: [{
        id: 'shell-1',
        kind: 'execute',
        tool: 'run_terminal_cmd',
        title: 'Run pnpm test',
        arguments: { command: 'pnpm test' },
        status: 'running',
      }],
      foreground_shell: {
        command: 'pnpm test',
        title: 'pnpm test',
        status: 'running',
      },
    }));

    expect(projection).toMatchObject({
      foregroundShellPlacement: { kind: 'tool', stepId: 'shell-1' },
    });
  });

  it('keeps identical concurrent commands in the Dock until exact tool-call ownership is known', () => {
    const projection = projectChatFeedState(state({
      status: 'running',
      pending_tool_steps: ['second', 'first'].map(id => ({
        id, kind: 'execute', tool: 'run_terminal_cmd', title: 'Run same command',
        arguments: { command: 'sleep 30' }, status: 'running',
      })),
      foreground_shell: { id: 'fg-first', command: 'sleep 30', title: 'sleep 30', status: 'running' },
    }));
    expect(projection.foregroundShellPlacement).toEqual({ kind: 'dock-fallback' });
    expect(projection.dock.foregroundShell?.id).toBe('fg-first');
  });

  it('matches upstream shell aliases through canonical routing instead of kind-only checks', () => {
    const projection = projectChatFeedState(state({
      status: 'running',
      pending_tool_steps: [{
        id: 'shell-alias',
        kind: 'other',
        tool: 'shell',
        title: 'shell',
        arguments: { command: 'pnpm test' },
        status: 'running',
      }],
      foreground_shell: {
        command: 'pnpm test',
        title: 'pnpm test',
        status: 'running',
      },
    }));

    expect(projection).toMatchObject({
      foregroundShellPlacement: { kind: 'tool', stepId: 'shell-alias' },
    });
  });

  it('keeps one tool owner in the unified presentation through sealing', () => {
    const sealedMessage: ChatMessage = {
      id: 'assistant-live-tool',
      agent: '云宝助手',
      text: '正在检查。',
      toolSteps: [{
        id: 'tool-shared',
        kind: 'read',
        tool: 'read_file',
        title: '读取配置',
        arguments: { path: 'src/config.ts' },
        status: 'running',
      }],
    };
    const running = projectChatFeedState(state({
      status: 'running',
      messages: [sealedMessage],
      pending_tool_steps: sealedMessage.toolSteps,
    }));

    expect(running.liveActivitySteps.map((step) => step.id)).toEqual(['tool-shared']);
    const tools = (projection: ReturnType<typeof projectChatFeedState>) => projection.presentationRows.flatMap(row =>
      row.kind === 'turn' ? row.orderedPresentation?.leading?.orderedUnits.flatMap(unit =>
        unit.type === 'activity' ? unit.items.flatMap(item => item.type === 'tool' ? [item.step] : [])
          : unit.type === 'tool' ? [unit.step] : []) ?? [] : []);
    expect(tools(running)).toMatchObject([{ id: 'tool-shared', status: 'running' }]);

    const idle = projectChatFeedState(state({
      status: 'idle',
      messages: [{
        ...sealedMessage,
        toolSteps: sealedMessage.toolSteps?.map((step) => ({ ...step, status: 'completed' })),
      }],
      pending_tool_steps: [],
    }));
    expect(tools(idle)).toMatchObject([{ id: 'tool-shared', status: 'completed' }]);
    const sealedTimeline = renderToStaticMarkup(
      <LanguageProvider>
        <ChatMessageStructuredContent
          message={sealedMessage}
          t={t}
          activityProjection={
            idle.messagePresentationById[sealedMessage.id]?.structured.leading ?? undefined
          }
          openFold
        />
      </LanguageProvider>,
    );
    expect(sealedTimeline).toContain('data-testid="agent-tool-step"');
  });

  it('uses one compact Dock fallback when a foreground shell has no matching tool row', () => {
    const projection = projectChatFeedState(state({
      status: 'running',
      pending_tool_steps: [],
      foreground_shell: {
        command: 'sleep 30',
        title: 'sleep 30',
        status: 'running',
      },
    }));

    expect(projection).toMatchObject({
      foregroundShellPlacement: { kind: 'dock-fallback' },
    });
  });

  it('preserves canonical turn and message identities across reload and append', () => {
    const messages: ChatMessage[] = [
      { id: 'user-1', agent: 'User', text: '先审计' },
      { id: 'assistant-1', agent: '云宝助手', text: '正在审计', status: 'COMPLETED' },
      {
        id: 'assistant-2',
        agent: '云宝助手',
        text: '',
        status: 'RUNNING',
        toolSteps: [{
          id: 'tool-1',
          kind: 'search',
          tool: 'rg',
          title: 'Search source',
          status: 'running',
        }],
      },
      { id: 'user-2', agent: 'User', text: '继续开发' },
      { id: 'assistant-3', agent: '云宝助手', text: '开始实现' },
    ];

    const projection = projectMessages(messages, 'running');
    expect(projection.timelineTurns.map(turn => turn.turnId)).toEqual([
      'turn:user-1', 'turn:assistant-1', 'turn:user-2', 'turn:assistant-3',
    ]);
    expect(projection.timelineMessages.map(message => message.messageId)).toEqual(
      messages.map(message => message.id),
    );
    expect(projection.timelineMessages.find(message => message.messageId === 'assistant-2'))
      .toMatchObject({ origin: 'assistant' });

    const appended = projectMessages([
      ...messages,
      { id: 'assistant-4', agent: '云宝助手', text: '继续实现', status: 'RUNNING' },
    ], 'running');
    expect(appended.timelineTurns.map(turn => turn.turnId)).toEqual(
      projection.timelineTurns.map(turn => turn.turnId),
    );
  });

  it('keeps an empty live assistant placeholder out of the sealed Timeline', () => {
    const messages: ChatMessage[] = [
      { id: 'user-live', agent: 'User', text: '继续处理' },
      {
        id: 'assistant-empty-live',
        agent: '云宝助手',
        text: '',
        status: 'RUNNING',
      },
    ];

    const timeline = projectMessages(messages, 'running').timelineMessages;

    expect(timeline.map((message) => message.messageId)).toEqual(['user-live']);
  });

  it('treats empty text and thinking blocks as the same live placeholder', () => {
    const messages: ChatMessage[] = [
      { id: 'user-empty-blocks', agent: 'User', text: '继续处理' },
      {
        id: 'assistant-empty-blocks',
        agent: '云宝助手',
        text: '',
        status: 'RUNNING',
        contentBlocks: [
          { id: 'empty-thinking', kind: 'thinking', text: '   ' },
          { id: 'empty-text', kind: 'text', text: '' },
        ],
      },
    ];

    const timeline = projectMessages(messages, 'running').timelineMessages;

    expect(timeline.map((message) => message.messageId)).toEqual(['user-empty-blocks']);
  });

  it('preserves an empty-body assistant message when a structured card owns content', () => {
    const structured: ChatMessage = {
      id: 'assistant-structured-live',
      agent: '云宝助手',
      text: '',
      status: 'RUNNING',
      todoList: [{ id: 'todo-1', content: '修复消息投影', status: 'in_progress' }],
    };

    const timeline = projectMessages([structured], 'running').timelineMessages;

    expect(timeline).toEqual([expect.objectContaining({
      messageId: structured.id,
      origin: 'assistant',
      transportText: structured.text,
    })]);
  });

  it.each(['shell', 'file', 'url', 'search', 'plan_review', 'generic'] as const)(
    'lets a %s approval card own its matching awaiting tool row',
    (kind) => {
    const projection = projectChatFeedState(state({
      status: 'awaiting_human',
      pending_tool_steps: [{
        id: `${kind}-approval`,
        kind: 'execute',
        tool: 'run_terminal_cmd',
        title: 'Run rm -rf build/cache',
        status: 'awaiting',
      }],
      messages: [{
        id: 'approval-message',
        agent: '云宝助手',
        text: '',
        planCard: {
          title: '审批命令',
          steps: [],
          kind,
          status: 'pending',
          toolCallId: `${kind}-approval`,
          command: 'rm -rf build/cache',
        },
      }],
    }));

    expect(projection.liveActivitySteps).toEqual([]);
    expect(projection.awaitingHuman).toBe(true);
    },
  );

  it('lets a pending Question card own its matching awaiting tool row', () => {
    const projection = projectChatFeedState(state({
      status: 'awaiting_human',
      pending_tool_steps: [{
        id: 'question-approval',
        kind: 'other',
        tool: 'AskUserQuestion',
        title: 'Question',
        status: 'awaiting',
      }],
      messages: [{
        id: 'question-message',
        agent: '云宝助手',
        text: '',
        questionCard: {
          questionId: 'question-approval',
          question: 'Choose one?',
          options: [{ id: 'yes', label: 'Yes' }],
          status: 'pending',
          allowCustom: true,
        },
      }],
    }));

    expect(projection.liveActivitySteps).toEqual([]);
    expect(projection.awaitingHuman).toBe(true);
  });

  it('preserves the completed AskUser result in Dock without a duplicate Timeline tool row', () => {
    const projection = projectChatFeedState(state({
      status: 'idle',
      messages: [{
        id: 'answered-question-message',
        agent: '云宝助手',
        text: '',
        status: 'COMPLETED',
        toolSteps: [{
          id: 'answered-question-tool',
          kind: 'other',
          tool: 'AskUserQuestion',
          title: 'Question',
          status: 'completed',
          arguments: {
            questions: [{
              question: 'Choose one?',
              options: [{ label: 'Yes' }, { label: 'No' }],
            }],
          },
          detail: '{}\n\n── result ──\n{"answers":{"Choose one?":"Yes"}}',
        }],
        contentBlocks: [{
          id: 'answered-question-block',
          kind: 'tool',
          toolStepId: 'answered-question-tool',
        }],
        questionCard: {
          questionId: 'answered-question-tool',
          question: 'Choose one?',
          options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }],
          status: 'answered',
          selectedId: 'yes',
          selectedLabel: 'Yes',
        },
      }],
    }));

    expect(projection.messagePresentationById['answered-question-message']?.renderSurface).toBe(false);
    expect(projection.dock.questionReceipts).toMatchObject([{
      id: 'question:answered-question-tool',
      card: { questionId: 'answered-question-tool', selectedId: 'yes', selectedLabel: 'Yes' },
    }]);
  });

  it('projects exactly one pending interaction for the Dock with Question precedence', () => {
    const projection = projectChatFeedState(state({
      status: 'awaiting_human',
      question_card: {
        questionId: 'question-tool',
        question: '选择继续方式？',
        options: [{ id: 'safe', label: '安全继续' }],
        status: 'pending',
      },
      messages: [
        {
          id: 'approval-message',
          agent: '云宝助手',
          text: '',
          planCard: {
            title: '审批命令',
            steps: [],
            kind: 'shell',
            status: 'pending',
            toolCallId: 'approval-tool',
          },
        },
        {
          id: 'question-message',
          agent: '云宝助手',
          text: '',
          questionCard: {
            questionId: 'question-tool',
            question: '选择继续方式？',
            options: [{ id: 'safe', label: '安全继续' }],
            status: 'pending',
          },
        },
      ],
    }));

    expect(projection.pendingInteraction).toMatchObject({
      kind: 'question',
      card: { questionId: 'question-tool', status: 'pending' },
    });
    expect(projectChatFeedState(state({
      status: 'idle',
      messages: [{
        id: 'stale-question',
        agent: '云宝助手',
        text: '',
        questionCard: {
          questionId: 'stale-question-tool',
          question: '旧问题',
          options: [],
          status: 'pending',
        },
      }],
    })).pendingInteraction).toBeNull();
  });

  it('projects exact or estimated context usage once for the Dock', () => {
    const exact = projectSnapshot(adaptClutchStateToYunbaoRunSnapshot(state({
      context_used: 10_000,
      context_window: 200_000,
    })), { contextWindowFallback: 128_000 });
    expect(exact.contextUsage).toEqual({
      used: 10_000,
      window: 200_000,
      percentage: 5,
      estimated: false,
    });

    const estimated = projectSnapshot(adaptClutchStateToYunbaoRunSnapshot(state({
      context_used: 0,
      context_window: 0,
      messages: [{ id: 'context-message', agent: 'User', text: '检查消息契约' }],
    })), { contextWindowFallback: 200_000 });
    expect(estimated.contextUsage?.used).toBeGreaterThan(0);
    expect(estimated.contextUsage).toMatchObject({
      window: 200_000,
      percentage: 0,
      estimated: true,
    });
  });

  it('leaves dock-owned todos and subtasks out of the live thinking stream', () => {
    const projection = projectChatFeedState(state({
      status: 'running',
      assistant_stream: {
        last_seq: 1,
        blocks: [{
          block_id: 'thinking-dock-boundary',
          kind: 'thinking',
          text: 'Comparing upstream card boundaries',
          sealed: false,
        }],
      },
      agent_todos: [{ id: 'todo-live', content: 'Split Working view', status: 'in_progress' }],
      pending_subtasks: [{
        id: 'subtask-live',
        type: 'explore',
        title: 'Audit Kimi dock',
        status: 'running',
      }],
    }));
    const html = renderToStaticMarkup(
      <LanguageProvider>
        <ProjectedLivePresentation
          projection={projection}
        />
      </LanguageProvider>,
    );

    expect(html).toContain('data-testid="chat-message-structured-content"');
    expect(html).toContain('data-testid="working-indicator"');
    expect(html).toContain('data-working-state="working"');
    expect(html.match(/class="wi-face"/gu)).toHaveLength(1);
    expect(html).not.toContain('<canvas');
    expect(html).not.toContain('data-testid="request-pending-orb"');
    expect(html).toContain('data-testid="activity-thinking-row"');
    expect(html).not.toContain('data-testid="todo-card"');
    expect(html).not.toContain('data-testid="subtask-cards"');
    expect(html).not.toContain('Split Working view');
    expect(html).not.toContain('Audit Kimi dock');
    expect(html).not.toContain('data-assistant-surface="upstream-neutral"');
  });

  it('scopes dock outputs to the latest visible user turn', () => {
    const projection = projectChatFeedState(state({
      messages: [
        { id: 'user-old', agent: 'User', text: '生成旧报告' },
        { id: 'assistant-old', agent: '云宝助手', text: '旧报告完成', filesChanged: ['old.docx'] },
        { id: 'user-current', agent: 'User', text: '生成新报告' },
        { id: 'assistant-current-1', agent: '云宝助手', text: '正在生成', filesChanged: ['new.docx'] },
        { id: 'assistant-current-2', agent: '云宝助手', text: '完成', filesChanged: ['new.docx', 'chart.png'] },
      ],
    }));

    expect(projection.dockOutputFiles).toEqual(['new.docx', 'chart.png']);
  });

  it('moves current-turn outputs from Dock to Timeline without a dual owner', () => {
    const outputMessage: ChatMessage = {
      id: 'assistant-output',
      agent: '云宝助手',
      text: '报告已生成。',
      filesChanged: ['outputs/report.docx'],
    };
    const messages: ChatMessage[] = [
      { id: 'user-output', agent: 'User', text: '生成报告' },
      outputMessage,
    ];
    const running = projectChatFeedState(state({ status: 'running', messages }));
    expect(running.dockOutputFiles).toEqual(['outputs/report.docx']);
    expect(Array.from(running.hiddenSealedFileMessageIds)).toEqual(['assistant-output']);
    const runningTimeline = renderToStaticMarkup(
      <ChatMessageStructuredContent
        message={outputMessage}
        t={t}
        hideFilesChanged={running.hiddenSealedFileMessageIds.has(outputMessage.id)}
      />,
    );
    expect(runningTimeline).not.toContain('data-testid="workspace-output-row"');

    const idle = projectChatFeedState(state({ status: 'idle', messages }));
    expect(idle.dockOutputFiles).toEqual([]);
    expect(Array.from(idle.hiddenSealedFileMessageIds)).toEqual([]);
    const sealedTimeline = renderToStaticMarkup(
      <ChatMessageStructuredContent message={outputMessage} t={t} />,
    );
    expect(sealedTimeline).toContain('data-testid="workspace-output-row"');
  });

  it('renders the pre-tool phase as the same fixed-G2 Working identity', () => {
    const projection = projectChatFeedState(state({
      terminal_logs: [
        '[CHAT] Starting: 检查当前状态',
        '[CHAT] 云宝助手 via GLM 5.2: 0 chars',
      ],
    }));
    const html = renderToStaticMarkup(
      <LanguageProvider>
        <ProjectedLivePresentation
          projection={projection}
        />
      </LanguageProvider>,
    );

    expect(html).toContain('data-presentation="open-working"');
    expect(html.match(/class="wi-face"/gu)).toHaveLength(1);
    expect(html).not.toContain('<canvas');
    expect(html).not.toContain('data-testid="request-pending-orb"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('Working…');
    expect(html).not.toContain('Requesting...');
    expect(html).not.toContain('data-assistant-surface');
    expect(html).not.toContain('bg-surface-container-low');
    expect(html).not.toContain('rounded-2xl');
    expect(html).not.toContain('data-testid="typing-dots"');
    expect(html).not.toContain('任务已完成');
  });

  it('renders stable narration and answer blocks in provider order', () => {
    const projection = projectChatFeedState(state({
      status: 'running',
      assistant_stream: {
        last_seq: 4,
        blocks: [
          { block_id: 'narration-1', kind: 'narration', text: '先检查文件', sealed: true },
          { block_id: 'answer-1', kind: 'answer', text: '这是 provider 的真实增量正文', sealed: false },
        ],
      },
    }));
    const html = renderToStaticMarkup(
      <LanguageProvider>
        <ProjectedLivePresentation
          projection={projection}
        />
      </LanguageProvider>,
    );

    expect(projection.activeTurn?.blocks).toHaveLength(2);
    expect(html).toContain('data-block-kind="narration"');
    expect(html).toContain('data-block-kind="answer"');
    expect(html.indexOf('先检查文件')).toBeLessThan(
      html.indexOf('这是 provider 的真实增量正文'),
    );
    expect(html).toContain('这是 provider 的真实增量正文');
    expect(html).toContain('data-testid="working-indicator"');
    expect(html).toContain('data-reference-layout="trailing-working-identity"');
    expect(html.indexOf('data-stream-block-kind="answer"')).toBeLessThan(
      html.indexOf('data-reference-layout="trailing-working-identity"'),
    );
    expect(html).not.toContain('data-testid="agent-live-working"');
    expect(html).not.toContain('<span>云宝助手</span>');
    expect(html).not.toContain('data-assistant-surface');
  });

  it('embeds live frames in the active assistant turn and keeps Working as the trailing row', () => {
    const messages: ChatMessage[] = [
      { id: 'user-active', agent: 'User', text: '继续检查' },
      { id: 'assistant-active', agent: '云宝助手', text: '正在核对结构' },
    ];
    const running = projectChatFeedState(state({ status: 'running', messages }));

    expect(running.timelineMessages.map((message) => message.messageId)).toEqual([
      'user-active',
      'assistant-active',
    ]);
    expect(running).not.toHaveProperty('workingIndicatorAnchor');
    expect(running).not.toHaveProperty('workingIndicatorState');
    expect(running.presentationRows.map((row) => (
      row.kind === 'turn'
        ? `${row.turn.origin}:${row.turn.messages.map((message) => message.messageId).join('+')}`
        : row.kind
    ))).toEqual(['user:user-active', 'assistant:assistant-active', 'working']);
    expect(running.presentationRows.find((row) => (
      row.kind === 'turn' && row.turn.origin === 'assistant'
    ))).toMatchObject({ orderedPresentation: expect.any(Object) });
    expect(running.timelineTurns.find((turn) => turn.origin === 'assistant')?.footerVisible)
      .toBe(false);

    const requesting = projectChatFeedState(state({
      status: 'running',
      messages: [messages[0]],
    }));
    expect(requesting.presentationRows.map((row) => row.kind)).toEqual(['turn', 'working']);
    expect(requesting.presentationRows.at(-1)).toEqual({
      kind: 'working',
      rowId: 'working:run_projection',
    });

    const sealed = projectChatFeedState(state({ status: 'idle', messages }));
    expect(sealed.presentationRows.map((row) => row.kind)).toEqual(['turn', 'turn']);
    expect(sealed.timelineTurns.find((turn) => turn.origin === 'assistant')?.footerVisible)
      .toBe(true);

    const feed = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
    const footerStart = feed.indexOf('{/* Active direct-dist footer contract');
    const footerEnd = feed.indexOf('</div>', footerStart);
    const footerOwner = feed.slice(footerStart, footerEnd);
    expect(footerOwner).toContain('turn.footerVisible');
    expect(footerOwner).not.toContain('runStatus');
    expect(footerOwner).not.toContain('isRunning');
  });

  it('keeps the Working row mounted across provider-turn identity changes in one run', () => {
    const projectTurn = (turnId: string) => projectChatFeedState(state({
      status: 'running',
      assistant_stream: {
        turn_id: turnId,
        last_seq: 1,
        blocks: [{
          block_id: `answer:${turnId}`,
          kind: 'answer',
          text: `answer ${turnId}`,
          sealed: false,
        }],
      },
    }));

    expect(projectTurn('turn-a').presentationRows.map((row) => row.rowId)).toEqual([
      'turn:assistant:turn-a',
      'working:run_projection',
    ]);
    expect(projectTurn('turn-b').presentationRows.map((row) => row.rowId)).toEqual([
      'turn:assistant:turn-b',
      'working:run_projection',
    ]);
  });

  it.each(['failed', 'cancelled'] as const)('keeps a %s checklist write visible beside the last saved progress', (status) => {
    const saved = [{ id: 'original', content: '原清单', status: 'in_progress' as const }];
    const projection = projectChatFeedState(state({
      status: 'idle',
      agent_todos: saved,
      agent_todo_turn_ids: { original: 'previous' },
      messages: [{
        id: 'blocked-change', agent: '云宝助手', text: '已收到工具回执。',
        toolSteps: [{
          id: 'unsaved-write', kind: 'other', tool: 'todo_write', status,
          title: 'Update todos', arguments: { todos: [{ content: '未写入', status: 'completed' }] },
        }],
        contentBlocks: [{ id: 'attempt', kind: 'tool', toolStepId: 'unsaved-write' }],
      }],
    }));
    expect(projection.dock.todos).toEqual(saved);
    expect(projection.dock.todoActivity.runningIds.size).toBe(0);
    const ids = projection.presentationRows.flatMap(row =>
      row.kind === 'turn' ? row.orderedPresentation?.leading?.orderedUnits.flatMap(unit =>
        unit.type === 'activity' ? unit.items.flatMap(item => item.type === 'tool' ? [item.step.id] : [])
          : unit.type === 'tool' ? [unit.step.id] : []) ?? [] : []);
    expect(ids).toEqual(['unsaved-write']);
  });

  it('keeps current Todo state only in the Dock card while suppressing earlier Todo tool writes', () => {
    const currentTodos = [
      { id: 'one', content: '状态核查', status: 'completed' as const },
      { id: 'two', content: '遗留追踪', status: 'completed' as const },
      { id: 'three', content: '金样本自检', status: 'completed' as const },
      { id: 'four', content: '新模块真机实测', status: 'completed' as const },
      { id: 'five', content: '知识层同步', status: 'in_progress' as const },
      { id: 'six', content: '收尾', status: 'pending' as const },
    ];
    const projection = projectChatFeedState(state({
      status: 'idle',
      agent_todos: currentTodos,
      messages: [{
        id: 'todo-history-message',
        agent: '云宝助手',
        text: '',
        todoList: [{ id: 'old', content: '旧任务不是当前执行', status: 'in_progress' }],
        toolSteps: [{
          id: 'todo-history-write',
          kind: 'other',
          tool: 'todo_write',
          status: 'completed',
          title: 'Update todos',
          arguments: {
            todos: currentTodos.map((todo, index) => ({
              ...todo,
              status: index < 3 ? 'completed' : 'pending',
            })),
          },
        }],
      }],
    }));

    expect(projection.dock.todos).toEqual(currentTodos);
    expect(projection.hiddenSealedTodoMessageIds).toContain('todo-history-message');
    expect(projection.messagePresentationById['todo-history-message'].structured.trailing.todos).toEqual([]);
    const visibleUnits = Object.values(projection.messagePresentationById)
      .flatMap((presentation) => presentation.structured.leading?.orderedUnits ?? []);
    expect(visibleUnits).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'tool' }),
    ]));
  });

  it('keeps the assistant row key stable when a live provider turn seals', () => {
    const running = projectChatFeedState(state({
      status: 'running',
      messages: [{ id: 'user-stable-turn', agent: 'User', text: '继续' }],
      assistant_stream: {
        turn_id: 'user-stable-turn',
        last_seq: 1,
        blocks: [{
          block_id: 'answer-stable-turn',
          kind: 'answer',
          text: '逐步完成',
          sealed: false,
        }],
      },
    }));
    const sealed = projectChatFeedState(state({
      status: 'idle',
      messages: [
        { id: 'user-stable-turn', agent: 'User', text: '继续' },
        {
          id: 'assistant-stable-turn',
          agent: '云宝助手',
          text: '逐步完成',
          ...({ turnId: 'user-stable-turn' } as Record<string, unknown>),
        },
      ],
    }));

    expect(running.presentationRows[1]?.rowId).toBe(
      'turn:assistant:user-stable-turn',
    );
    expect(sealed.presentationRows[1]?.rowId).toBe(
      'turn:assistant:user-stable-turn',
    );
  });

  it('does not add a second per-message Working placement for multi-step turns', () => {
    const projection = projectChatFeedState(state({
      status: 'running',
      messages: [
        { id: 'user-multi-step', agent: 'User', text: '连续处理' },
        { id: 'assistant-settled-step', agent: '云宝助手', text: '第一步已经完成' },
        { id: 'assistant-running-step', agent: '云宝助手', text: '第二步正在处理' },
      ],
    }));

    expect(projection.presentationRows.map((row) => (
      row.kind === 'turn'
        ? row.turn.messages.map((message) => message.messageId).join('+')
        : row.kind
    ))).toEqual([
      'user-multi-step',
      'assistant-settled-step+assistant-running-step',
      'working',
    ]);
  });

  it('uses the working state after a visible active assistant message', () => {
    const projection = projectChatFeedState(state({
      status: 'running',
      messages: [
        { id: 'user-visible-working', agent: 'User', text: '继续' },
        { id: 'assistant-visible-working', agent: '云宝助手', text: '已经开始处理' },
      ],
    }));
    const html = renderToStaticMarkup(
      <LanguageProvider>
        <ProjectedLivePresentation
          projection={projection}
        />
      </LanguageProvider>,
    );

    expect(html).toContain('data-presentation="open-working"');
    expect(html).toContain('data-reference-layout="trailing-working-identity"');
    expect(html).toContain('data-working-state="working"');
    expect(html).not.toContain('data-presentation="open-request"');
  });

  it('does not infer duplicate ownership from equal text without a shared block id', () => {
    const projection = projectChatFeedState(state({
      status: 'running',
      messages: [
        { id: 'user-stream', agent: 'User', text: '检查重复' },
        { id: 'assistant-stream-copy', agent: '云宝助手', text: '同一份流式正文' },
      ],
      assistant_stream: {
        last_seq: 1,
        blocks: [{
          block_id: 'answer-stream',
          kind: 'answer',
          text: '同一份流式正文',
          sealed: false,
        }],
      },
    }));

    expect(projection.timelineMessages.map((message) => message.messageId)).toEqual([
      'user-stream',
      'assistant-stream-copy',
    ]);
    expect(projection).not.toHaveProperty('hiddenLiveDuplicateMessageIds');
    expect(projection.activeTextOwner).toBe('ordered-distinct');
    expect(projection).not.toHaveProperty('liveOrderedFrames');
    expect(projection.presentationRows.map((row) => (
      row.kind === 'turn'
        ? row.turn.messages.map((message) => message.messageId).join('+')
        : row.kind
    ))).toEqual(['user-stream', 'assistant-stream-copy', 'working']);
    const orderedUnits = projection.presentationRows.find((row) => (
      row.kind === 'turn' && row.turn.origin === 'assistant'
    ));
    expect(orderedUnits?.kind === 'turn'
      ? orderedUnits.orderedPresentation?.leading?.orderedUnits
      : []).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'text', blockId: 'answer-stream' }),
    ]));
  });

  it('does not suppress a distinct provider block because one text contains another', () => {
    const projection = projectChatFeedState(state({
      status: 'running',
      messages: [
        { id: 'user-stream-lag', agent: 'User', text: '检查过渡竞态' },
        { id: 'assistant-full-copy', agent: '云宝助手', text: '完整的流式正文已经到达' },
      ],
      assistant_stream: {
        last_seq: 1,
        blocks: [{
          block_id: 'answer-lagging',
          kind: 'answer',
          text: '完整的流式正文',
          sealed: false,
        }],
      },
    }));

    expect(projection.timelineMessages.map((message) => message.messageId)).toEqual([
      'user-stream-lag',
      'assistant-full-copy',
    ]);
    expect(projection.activeTextOwner).toBe('ordered-distinct');
    expect(projection).not.toHaveProperty('liveOrderedFrames');
    expect(projection.presentationRows.map((row) => (
      row.kind === 'turn'
        ? row.turn.messages.map((message) => message.messageId).join('+')
        : row.kind
    ))).toEqual(['user-stream-lag', 'assistant-full-copy', 'working']);
    const orderedUnits = projection.presentationRows.find((row) => (
      row.kind === 'turn' && row.turn.origin === 'assistant'
    ));
    expect(orderedUnits?.kind === 'turn'
      ? orderedUnits.orderedPresentation?.leading?.orderedUnits
      : []).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'text', blockId: 'answer-lagging' }),
    ]));
  });

  it('keeps the new live answer when another provider turn used the same block ID', () => {
    const projection = projectChatFeedState(state({
      status: 'running',
      messages: [{ id: 'previous', turnId: 'past', agent: 'Assistant', text: '',
        contentBlocks: [{ id: 'block-0', kind: 'answer', text: 'past answer', lifecycle: 'sealed' }] }],
      assistant_stream: { turn_id: 'current', last_seq: 1, blocks: [
        { block_id: 'block-0', kind: 'answer', text: 'current answer', sealed: false },
      ] },
    }));
    const activeRow = projection.presentationRows.find(row => row.kind === 'turn' && row.turn.turnId === projection.activeTurn?.turnId);
    expect(activeRow?.kind === 'turn' && activeRow.orderedPresentation?.leading?.orderedUnits)
      .toEqual(expect.arrayContaining([expect.objectContaining({ text: 'current answer' })]));
    expect(projection.timelineTurns.find(turn => turn.messages.some(msg => msg.messageId === 'previous'))?.footerVisible).toBe(true);
  });

  it('hands a shared provider block id to the sealed Timeline without a duplicate live frame', () => {
    const projection = projectChatFeedState(state({
      status: 'running',
      messages: [
        { id: 'user-shared-block', agent: 'User', text: '检查显式归属' },
        {
          id: 'assistant-shared-block',
          agent: '云宝助手',
          text: '同一份 provider 正文',
          contentBlocks: [{
            id: 'answer-shared-block',
            kind: 'text',
            text: '同一份 provider 正文',
          }],
        },
      ],
      assistant_stream: {
        last_seq: 1,
        blocks: [{
          block_id: 'answer-shared-block',
          kind: 'answer',
          text: '同一份 provider 正文',
          sealed: true,
        }],
      },
    }));

    expect(projection.timelineMessages.map((message) => message.messageId)).toEqual([
      'user-shared-block',
      'assistant-shared-block',
    ]);
    expect(projection).not.toHaveProperty('hiddenLiveDuplicateMessageIds');
    expect(projection.activeTextOwner).toBe('timeline');
    expect(projection).not.toHaveProperty('liveOrderedFrames');
  });

  it('renders every live tool round immediately after its provider narration', () => {
    const projection = projectChatFeedState(state({
      status: 'running',
      assistant_stream: {
        last_seq: 7,
        blocks: [
          { block_id: 'narration-1', kind: 'narration', text: '第一段旁白', sealed: true },
          { block_id: 'narration-2', kind: 'narration', text: '第二段旁白', sealed: true },
          { block_id: 'answer-1', kind: 'answer', text: '最终正文', sealed: false },
        ],
      },
      pending_tool_steps: [
        {
          id: 'read-1',
          kind: 'read',
          tool: 'read_file',
          title: 'Read config',
          status: 'completed',
          arguments: { path: 'CONFIG-FIRST' },
          afterBlockId: 'narration-1',
        },
        {
          id: 'grep-1',
          kind: 'search',
          tool: 'grep',
          title: 'Grep styles',
          status: 'completed',
          arguments: { pattern: 'STYLE-SECOND' },
          afterBlockId: 'narration-2',
        },
      ] as never,
    }));
    const html = renderToStaticMarkup(
      <LanguageProvider>
        <ProjectedLivePresentation
          projection={projection}
        />
      </LanguageProvider>,
    );

    const firstNarration = html.indexOf('第一段旁白');
    const firstTool = html.indexOf('CONFIG-FIRST');
    const secondNarration = html.indexOf('第二段旁白');
    const secondTool = html.indexOf('STYLE-SECOND');
    const answer = html.indexOf('最终正文');
    [firstNarration, firstTool, secondNarration, secondTool, answer]
      .forEach((index) => expect(index).toBeGreaterThan(-1));
    expect(firstNarration).toBeLessThan(firstTool);
    expect(firstTool).toBeLessThan(secondNarration);
    expect(secondNarration).toBeLessThan(secondTool);
    expect(secondTool).toBeLessThan(answer);
  });

  it('keeps multiple thinking blocks inline instead of hoisting an aggregate', () => {
    const projection = projectChatFeedState(state({
      status: 'running',
      live_reasoning: '不得重复显示的聚合思考',
      assistant_stream: {
        last_seq: 8,
        blocks: [
          { block_id: 'thinking-1', kind: 'thinking', text: '第一段思考', sealed: true },
          { block_id: 'narration-1', kind: 'narration', text: '开始读取', sealed: true },
          { block_id: 'thinking-2', kind: 'thinking', text: '第二段思考', sealed: true },
          { block_id: 'answer-1', kind: 'answer', text: '完成判断', sealed: false },
        ],
      },
      pending_tool_steps: [{
        id: 'read-thinking-live',
        kind: 'read',
        tool: 'read_file',
        title: 'Read thinking fixture',
        status: 'completed',
        arguments: { path: 'THINKING-TOOL' },
        afterBlockId: 'narration-1',
      }],
    }));
    const html = renderToStaticMarkup(
      <LanguageProvider>
        <ProjectedLivePresentation
          projection={projection}
        />
      </LanguageProvider>,
    );

    const firstThinking = html.indexOf('第一段思考');
    const narration = html.indexOf('开始读取');
    const tool = html.indexOf('THINKING-TOOL');
    const secondThinking = html.indexOf('第二段思考');
    const answer = html.indexOf('完成判断');
    [firstThinking, narration, tool, secondThinking, answer]
      .forEach((index) => expect(index).toBeGreaterThan(-1));
    expect(firstThinking).toBeLessThan(narration);
    expect(narration).toBeLessThan(tool);
    expect(tool).toBeLessThan(secondThinking);
    expect(secondThinking).toBeLessThan(answer);
    expect(html).not.toContain('不得重复显示的聚合思考');
  });

  it('keeps a direct G2 tool block before text when the provider acts first', () => {
    const projection = projectChatFeedState(state({
      status: 'running',
      assistant_stream: {
        last_seq: 5,
        blocks: [
          {
            block_id: 'tool-block:tool-first-live',
            kind: 'tool',
            tool_step_id: 'tool-first-live',
            sealed: true,
          },
          { block_id: 'narration-1', kind: 'narration', text: '工具后旁白', sealed: true },
          { block_id: 'answer-1', kind: 'answer', text: '最后回答', sealed: false },
        ],
      },
      pending_tool_steps: [{
        id: 'tool-first-live',
        kind: 'read',
        tool: 'read_file',
        title: 'Read first',
        status: 'completed',
        arguments: { path: 'TOOL-BEFORE-TEXT' },
      }],
    }));
    const html = renderToStaticMarkup(
      <LanguageProvider>
        <ProjectedLivePresentation
          projection={projection}
        />
      </LanguageProvider>,
    );

    expect(html.indexOf('TOOL-BEFORE-TEXT')).toBeLessThan(html.indexOf('工具后旁白'));
    expect(html.indexOf('工具后旁白')).toBeLessThan(html.indexOf('最后回答'));
  });

  it('projects contiguous live thinking and tool blocks as one fixed G2 ActivityRun', () => {
    const projection = projectChatFeedState(state({
      status: 'running',
      assistant_stream: {
        last_seq: 3,
        blocks: [
          { block_id: 'thinking-before-tool', kind: 'thinking', text: '先分析契约', sealed: true },
          {
            block_id: 'tool-block:read-after-thinking',
            kind: 'tool',
            tool_step_id: 'read-after-thinking',
            sealed: true,
          },
          { block_id: 'answer-after-run', kind: 'answer', text: '分析完成', sealed: false },
        ],
      },
      pending_tool_steps: [{
        id: 'read-after-thinking',
        kind: 'read',
        tool: 'read_file',
        title: 'Read contract',
        status: 'completed',
        arguments: { path: 'CONTRACT.md' },
      }],
    }));

    const orderedUnits = projection.presentationRows.flatMap((row) => (
      row.kind === 'turn'
        ? row.orderedPresentation?.leading?.orderedUnits ?? []
        : []
    ));
    expect(orderedUnits).toMatchObject([
      {
        type: 'activity',
        items: [
          { type: 'thinking', blockId: 'thinking-before-tool', text: '先分析契约' },
          { type: 'tool', step: { id: 'read-after-thinking' } },
        ],
      },
      { type: 'text', blockId: 'answer-after-run' },
    ]);
  });

  it('keeps contiguous sealed work on the stable first owner across message envelopes', () => {
    const projection = projectChatFeedState(state({
      status: 'idle',
      messages: [
        {
          id: 'read-message-1',
          agent: '云宝助手',
          text: '',
          toolSteps: [{
            id: 'read-across-1',
            kind: 'read',
            tool: 'Read',
            status: 'completed',
            title: 'Read first',
            arguments: { path: 'FIRST.md' },
          }],
          contentBlocks: [{ id: 'read-block-1', kind: 'tool', toolStepId: 'read-across-1' }],
        },
        {
          id: 'read-message-2',
          agent: '云宝助手',
          text: '',
          toolSteps: [{
            id: 'read-across-2',
            kind: 'read',
            tool: 'Read',
            status: 'completed',
            title: 'Read second',
            arguments: { path: 'SECOND.md' },
          }],
          contentBlocks: [{ id: 'read-block-2', kind: 'tool', toolStepId: 'read-across-2' }],
        },
        {
          id: 'thinking-message',
          agent: '云宝助手',
          text: '',
          contentBlocks: [{
            id: 'thinking-block-after-reads',
            kind: 'thinking',
            text: '核对完两份事实源。',
          }],
        },
        {
          id: 'answer-message',
          agent: '云宝助手',
          text: '最终结论',
          contentBlocks: [{ id: 'answer-block', kind: 'text', text: '最终结论' }],
        },
      ] as ChatMessage[],
    }));

    expect(projection.timelineTurns).toHaveLength(1);
    expect(
      projection.messagePresentationById['read-message-1']?.structured.leading?.foldedUnits,
    ).toMatchObject([{
      type: 'activity',
      items: [
        { type: 'tool', step: { id: 'read-across-1' } },
        { type: 'tool', step: { id: 'read-across-2' } },
        { type: 'thinking', text: '核对完两份事实源。' },
      ],
    }]);
    expect(
      projection.messagePresentationById['read-message-2']?.structured.leading,
    ).toBeNull();
    expect(
      projection.messagePresentationById['thinking-message']?.structured.leading,
    ).toBeNull();
    expect(
      projection.messagePresentationById['answer-message']?.structured.leading?.visibleUnits,
    ).toMatchObject([{ type: 'text', text: '最终结论' }]);
    expect(projection.messagePresentationById['read-message-1']?.renderSurface).toBe(true);
    expect(projection.messagePresentationById['read-message-2']?.renderSurface).toBe(false);
    expect(projection.messagePresentationById['thinking-message']?.renderSurface).toBe(false);
    expect(projection.messagePresentationById['answer-message']?.renderSurface).toBe(true);
  });

  it('keeps the first message owner without marking sealed work as running with the turn', () => {
    const readOne: ChatMessage = {
      id: 'stable-read-message-1',
      agent: '云宝助手',
      text: '',
      toolSteps: [{
        id: 'stable-read-1',
        kind: 'read',
        tool: 'Read',
        status: 'completed',
        title: 'Read first',
        arguments: { path: 'FIRST.md' },
      }],
      contentBlocks: [{ id: 'stable-read-block-1', kind: 'tool', toolStepId: 'stable-read-1' }],
    };
    const readTwo: ChatMessage = {
      id: 'stable-read-message-2',
      agent: '云宝助手',
      text: '',
      toolSteps: [{
        id: 'stable-read-2',
        kind: 'read',
        tool: 'Read',
        status: 'completed',
        title: 'Read second',
        arguments: { path: 'SECOND.md' },
      }],
      contentBlocks: [{ id: 'stable-read-block-2', kind: 'tool', toolStepId: 'stable-read-2' }],
    };
    const thinking: ChatMessage = {
      id: 'stable-thinking-message',
      agent: '云宝助手',
      text: '',
      contentBlocks: [{
        id: 'stable-thinking-block',
        kind: 'thinking',
        text: '核对完两份事实源。',
      }],
    };
    const stages = [
      [readOne],
      [readOne, readTwo],
      [readOne, readTwo, thinking],
    ].map((messages) => projectChatFeedState(state({ status: 'running', messages })));

    for (const projection of stages) {
      expect(
        projection.messagePresentationById['stable-read-message-1']?.structured.leading,
      ).not.toBeNull();
      expect(
        projection.messagePresentationById['stable-read-message-1']?.structured.live,
      ).toBe(true);
      expect(
        projection.messagePresentationById['stable-read-message-1']?.renderSurface,
      ).toBe(true);
      expect(
        projection.messagePresentationById['stable-read-message-2']?.structured.leading ?? null,
      ).toBeNull();
      expect(
        projection.messagePresentationById['stable-thinking-message']?.structured.leading ?? null,
      ).toBeNull();
    }

    const finalPresentation = stages.at(-1)!
      .messagePresentationById['stable-read-message-1']!.structured;
    const html = renderToStaticMarkup(
      <LanguageProvider>
        <ProjectedChatMessageStructuredContent
          presentation={finalPresentation}
          t={t}
        />
      </LanguageProvider>,
    );

    expect(html).toContain('data-testid="turn-fold"');
    expect(html).toContain('class="turn-fold open streaming"');
    expect(html).toContain('data-testid="activity-run"');
    expect(html).toContain('data-activity-state="done"');
    expect(html).toContain('class="ar-head" aria-expanded="false"');
    expect(html.match(/class="tool-line/g)).toHaveLength(2);
    expect(html).toContain('FIRST.md');
    expect(html).toContain('SECOND.md');
    expect(html).toContain('核对完两份事实源。');
  });

  it('renders every main-agent live turn with only the fixed-G2 working identity', () => {
    const projection = projectChatFeedState(state({
      status: 'running',
      assistant_stream: {
        last_seq: 1,
        blocks: [{
          block_id: 'thinking-main-agent',
          kind: 'thinking',
          text: 'Auditing the renderer',
          sealed: false,
        }],
      },
    }));
    const html = renderToStaticMarkup(
      <LanguageProvider>
        <ProjectedLivePresentation
          projection={projection}
        />
      </LanguageProvider>,
    );

    expect(html).toContain('data-testid="working-indicator"');
    expect(html.match(/class="wi-face"/gu)).toHaveLength(1);
    expect(html).not.toContain('<canvas');
    expect(html).not.toContain('agent-codex.svg');
    expect(html).not.toContain('Codex');
    expect(html).not.toContain('g2-live-external');
  });

  it('clears sealed-turn transient renderer state while preserving durable dock state', () => {
    const projection = projectChatFeedState(state({
      status: 'idle',
      live_reasoning: '上一轮遗留思考',
      pending_tool_steps: [{
        id: 'stale-read',
        kind: 'read',
        tool: 'read_file',
        title: 'Stale read',
        status: 'running',
        arguments: { path: 'STALE.md' },
      }],
      foreground_shell: {
        command: 'sleep 999',
        title: 'stale foreground',
        status: 'running',
      },
      agent_todos: [{ id: 'durable-todo', content: '保留 Todo', status: 'in_progress' }],
    }));

    expect(projection).not.toHaveProperty('liveReasoning');
    expect(projection.liveActivitySteps).toEqual([]);
    expect(projection).not.toHaveProperty('liveOrderedFrames');
    expect(projection.foregroundShell).toBeNull();
    expect(projection.foregroundShellPlacement).toBeNull();
    expect(projection.presentationRows.some((row) => row.kind === 'working')).toBe(false);
    expect(projection.liveTodos.map((todo) => todo.id)).toEqual(['durable-todo']);
  });

  it('projects refining Working state without a second view-level lifecycle gate', () => {
    const projection = projectChatFeedState(state({
      status: 'refining',
      live_response: '',
      live_reasoning: '',
    }));

    expect(projection.presentationRows).toEqual([expect.objectContaining({
      kind: 'working',
    })]);
  });
});

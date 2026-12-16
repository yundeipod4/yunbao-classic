import { describe, expect, it } from 'vitest';

import { buildCurrentConversationContext } from './currentConversationContext';

describe('current conversation context', () => {
  it('keeps only the current run messages and labels the scope', () => {
    const snapshot = buildCurrentConversationContext({
      runId: 'task-run',
      scope: 'task',
      sessionTitle: '云宝任务',
      messages: [
        {
          messageId: 'u1',
          turnId: 'turn:u1',
          origin: 'user',
          transportText: '只属于当前任务的问题',
        },
        {
          messageId: 'a1',
          turnId: 'turn:a1',
          origin: 'assistant',
          transportText: '只属于当前任务的回答',
        },
      ],
      conversationTextByMessageId: {
        u1: '只属于当前任务的问题',
        a1: '只属于当前任务的回答',
      },
      contextUsed: 120,
      contextWindow: 1000,
      engineLabel: 'Claude Code',
    });

    expect(snapshot.runId).toBe('task-run');
    expect(snapshot.scope).toBe('task');
    expect(snapshot.scopeLabel).toBe('主任务');
    expect(snapshot.messages.map((item) => item.text)).toEqual([
      '只属于当前任务的问题',
      '只属于当前任务的回答',
    ]);
    expect(snapshot.messages.map((item) => item.role)).toEqual([
      'user',
      'assistant',
    ]);
    expect(snapshot.includesLongTermMemory).toBe(false);
  });

  it('turns hidden composer blocks into readable explicit-context labels', () => {
    const snapshot = buildCurrentConversationContext({
      runId: 'note-run',
      scope: 'note_companion',
      sessionTitle: '笔记陪写',
      messages: [{
        messageId: 'u1',
        turnId: 'turn:u1',
        origin: 'user',
        transportText: [
          '【云宝跨对话引用】 1 条',
          '',
          '1. 来源：方案讨论',
          '',
          '结论 A',
          '',
          '【/云宝跨对话引用】',
          '',
          '【云宝整篇笔记上下文】 1 篇',
          '1. 笔记：方案.md',
          '   路径：/tmp/方案.md',
          '   完整内容：',
          '# 方案',
          '【/云宝整篇笔记上下文】',
          '',
          '继续整理',
        ].join('\n'),
      }],
      conversationTextByMessageId: { u1: '继续整理' },
      contextUsed: 0,
      contextWindow: 0,
      engineLabel: '',
    });

    expect(snapshot.scopeLabel).toBe('笔记陪写');
    expect(snapshot.messages[0]?.text).toBe('继续整理');
    expect(snapshot.messages[0]?.explicitContexts).toEqual([
      { kind: 'message_quote', label: '1 条跨对话引用' },
      { kind: 'note_snapshot', label: '方案.md' },
    ]);
  });

  it('does not accept or surface long-term memory, profile, or recalled history', () => {
    const snapshot = buildCurrentConversationContext({
      runId: 'task-run',
      scope: 'task',
      sessionTitle: '任务',
      messages: [],
      conversationTextByMessageId: {},
      contextUsed: 0,
      contextWindow: 0,
      engineLabel: '',
      pendingContexts: [{ kind: 'annotation', label: '2 条评论' }],
      memory: '不得出现的永久记忆',
      profile: '不得出现的用户画像',
      recalledHistory: '不得出现的跨会话召回',
    } as Parameters<typeof buildCurrentConversationContext>[0] & Record<string, unknown>);

    expect(JSON.stringify(snapshot)).not.toContain('永久记忆');
    expect(JSON.stringify(snapshot)).not.toContain('用户画像');
    expect(JSON.stringify(snapshot)).not.toContain('跨会话召回');
    expect(snapshot.pendingContexts).toEqual([
      { kind: 'annotation', label: '2 条评论' },
    ]);
    expect(snapshot.includesLongTermMemory).toBe(false);
  });

  it('shows file markers as explicit attachment context instead of message noise', () => {
    const snapshot = buildCurrentConversationContext({
      runId: 'task-run',
      scope: 'task',
      sessionTitle: '附件任务',
      messages: [{
        messageId: 'u1',
        turnId: 'turn:u1',
        origin: 'user',
        transportText: `[file: /Users/me/方案.docx]\n[file: .clutch/attachments/documents/${'1'.repeat(32)}/方案%5B终%5D.md]\n请审查`,
      }],
      conversationTextByMessageId: { u1: '请审查' },
      contextUsed: 0,
      contextWindow: 0,
      engineLabel: 'HTTP',
    });

    expect(snapshot.messages[0]?.text).toBe('请审查');
    expect(snapshot.messages[0]?.explicitContexts).toEqual([
      { kind: 'attachment', label: '方案.docx' },
      { kind: 'attachment', label: '方案[终].md' },
    ]);
  });
});

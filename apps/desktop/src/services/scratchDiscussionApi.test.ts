import { describe, expect, it, vi } from 'vitest';
import type { TaskNoteMaterial } from '@yunbao/workstation-shared-types';
import { sealedScratchHistory } from '../components/chat/useScratchDiscussionController';
import {
  formatScratchDiscussionForMain,
  parseScratchDiscussionStreamEvent,
  splitScratchDiscussionContext,
  streamScratchDiscussion,
  summarizeScratchDiscussion,
} from './scratchDiscussionApi';

describe('formatScratchDiscussionForMain', () => {
  it('keeps quoted closing markers out of the visible user message on transfer and reopen', () => {
    const marker = '【/云宝侧聊上下文】';
    const visible = `正文保留原文 ${marker}`;
    const wrapped = formatScratchDiscussionForMain({
      anchor: `较长引述包含 ${marker}，然后继续`,
      focus: `分隔符示例：\n${marker}\n请解释`, conclusion: `回答也可能写出\n${marker}\n后续内容`,
    }, visible);
    expect(splitScratchDiscussionContext(wrapped)).toEqual({ visibleText: visible, scratchCount: 1 });
  });

  it('does not pair a new unanswered question with the previous answer', () => {
    expect(summarizeScratchDiscussion({ anchor: '引用', messages: [
      { role: 'user', content: '旧问题' }, { role: 'assistant', content: '旧结论' },
      { role: 'user', content: '新问题' },
    ] })).toBeNull();
  });

  it('does not turn an incomplete reply into a main-conversation conclusion', () => {
    expect(summarizeScratchDiscussion({ messages: [
      { role: 'user', content: '问题' },
      { role: 'assistant', content: '未完成答复', lifecycle: 'streaming' },
    ] })).toBeNull();
  });

  it('requires a successful current exchange, including its request state', () => {
    const messages = [
      { role: 'user' as const, content: '问题' },
      { role: 'assistant' as const, content: '答复', lifecycle: 'sealed' as const },
    ];
    expect(summarizeScratchDiscussion({ messages, loading: true })).toBeNull();
    expect(summarizeScratchDiscussion({ messages, error: '协议错误' })).toBeNull();
    expect(summarizeScratchDiscussion({ messages: [messages[0], { ...messages[1], lifecycle: 'failed' }] })).toBeNull();
    expect(summarizeScratchDiscussion({ messages: [], anchor: '仅引用' })).toBeNull();
    expect(summarizeScratchDiscussion({ messages })).toEqual({anchor: '', focus: '问题', conclusion: '答复'});
  });

  it('passes selected fixed material through the original stream without replacing its source', async () => {
    const material: TaskNoteMaterial = { kind: 'experience', experience: { selection_id: 'picked', context: { kind: 'collection', artifact_id: 'saved' }, text: '第一段\n第二段纠正', sources: [], origin: 'user_selection' } };
    const identity = { request_id: 'req', turn_id: 'turn', message_id: 'message' };
    const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response([
      { ...identity, seq: 0, lifecycle: 'started', kind: 'started' },
      { ...identity, seq: 1, lifecycle: 'sealed', kind: 'completed', reply: '核对结果' },
    ].map(row => JSON.stringify(row)).join('\n') + '\n'));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await streamScratchDiscussion({ requestId: 'req', runId: '', text: '比较两段', taskNoteMaterials: [material] }, () => {});
      expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({ text: '比较两段', task_note_materials: [material] });
    } finally { vi.unstubAllGlobals(); }
  });
  it('retains earlier successful side-chat exchanges without sending a failed question or partial reply', () => {
    expect(sealedScratchHistory([
      { role: 'user', content: '已确认的问题' },
      { role: 'assistant', content: '完整答复', lifecycle: 'sealed' },
      { role: 'user', content: '失败但仍可重试的问题', lifecycle: 'failed' },
      { role: 'assistant', content: '半段', lifecycle: 'failed' },
      { role: 'user', content: '待回应' },
    ]).map(message => message.content)).toEqual(['已确认的问题', '完整答复']);
  });
  it('syncs only the anchor, last focus and last conclusion', () => {
    const summary = summarizeScratchDiscussion({
      anchor: '第一行\n第二行',
      messages: [
        { role: 'user', content: '旧问题不应复制' },
        { role: 'assistant', content: '旧回答不应复制' },
        { role: 'user', content: '这个概念是什么意思？' },
        { role: 'assistant', content: '它是一个协议适配层。' },
      ],
    });
    expect(summary).not.toBeNull();
    const formatted = formatScratchDiscussionForMain(
      summary!,
      '继续主线。',
    );

    expect(formatted).toContain('> 第一行\n> 第二行');
    expect(formatted).toContain('本次聚焦：\n这个概念是什么意思？');
    expect(formatted).toContain('临时结论：\n它是一个协议适配层。');
    expect(formatted).not.toContain('旧问题不应复制');
    expect(formatted).not.toContain('旧回答不应复制');
    expect(formatted).not.toContain('讨论记录');
    expect(formatted).not.toContain('我：');
    expect(splitScratchDiscussionContext(formatted)).toEqual({
      visibleText: '继续主线。',
      scratchCount: 1,
    });
  });

  it('returns no attachment when the temporary discussion is empty', () => {
    expect(summarizeScratchDiscussion({ messages: [] })).toBeNull();
    expect(splitScratchDiscussionContext('普通消息')).toEqual({
      visibleText: '普通消息',
      scratchCount: 0,
    });
  });

  it('validates the neutral side-channel event identity and lifecycle', () => {
    expect(parseScratchDiscussionStreamEvent(JSON.stringify({
      request_id: 'scratch-req-1',
      turn_id: 'scratch-turn:scratch-req-1',
      message_id: 'scratch-assistant:scratch-req-1',
      seq: 2,
      lifecycle: 'delta',
      kind: 'text_delta',
      delta: '逐步',
    }))).toEqual({
      requestId: 'scratch-req-1',
      turnId: 'scratch-turn:scratch-req-1',
      messageId: 'scratch-assistant:scratch-req-1',
      seq: 2,
      lifecycle: 'delta',
      kind: 'text_delta',
      delta: '逐步',
    });

    expect(() => parseScratchDiscussionStreamEvent('{"kind":"text_delta"}'))
      .toThrow(/invalid side-chat stream event/i);
    expect(() => parseScratchDiscussionStreamEvent(JSON.stringify({
      request_id: 'req', turn_id: 'turn', message_id: 'msg', seq: 0,
      lifecycle: 'sealed', kind: 'reasoning_delta', delta: '仍在思考',
    }))).toThrow(/invalid side-chat stream event/i);
  });

  it.each(['changed-message', 'changed-turn', 'after-terminal'] as const)(
    'rejects side-chat stream identity or terminal violations: %s', async (violation) => {
      const identity = { request_id: 'req', turn_id: 'turn', message_id: 'msg' };
      const events = [
        { ...identity, seq: 0, lifecycle: violation === 'after-terminal' ? 'sealed' : 'started', kind: violation === 'after-terminal' ? 'completed' : 'started', reply: '已完成' },
        { ...identity, ...(violation === 'changed-message' ? { message_id: 'other' } : violation === 'changed-turn' ? { turn_id: 'other' } : {}), seq: 1, lifecycle: 'delta', kind: 'text_delta', delta: '不可接入' },
        { ...identity, seq: 2, lifecycle: 'sealed', kind: 'completed', reply: '完整答复' },
      ];
      vi.stubGlobal('fetch', vi.fn(async () => new Response(events.map(event => JSON.stringify(event)).join('\n') + '\n')));
      try {
        await expect(streamScratchDiscussion({ requestId: 'req', runId: 'run', text: '核查' }, () => {}))
          .rejects.toThrow(/invalid side-chat stream event/i);
      } finally { vi.unstubAllGlobals(); }
    },
  );

  it('projects split NDJSON chunks incrementally without waiting for completion', async () => {
    const encoder = new TextEncoder();
    const chunks = [
      '{"request_id":"req-1","turn_id":"turn-1","message_id":"msg-1","seq":0,"lifecycle":"started","kind":"started"}\n'
        + '{"request_id":"req-1","turn_id":"turn-1","message_id":"msg-1","seq":1,"lifecycle":"delta","kind":"text_delta","delta":"第',
      '一段"}\n'
        + '{"request_id":"req-1","turn_id":"turn-1","message_id":"msg-1","seq":2,"lifecycle":"sealed","kind":"completed","reply":"第一段"}\n',
    ];
    const responseBody = new ReadableStream<Uint8Array>({
      start(controller) {
        chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk)));
        controller.close();
      },
    });
    const fetchMock = vi.fn(async (
      _input: string | URL | Request,
      _init?: RequestInit,
    ) => new Response(responseBody, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const events: string[] = [];

    try {
      await streamScratchDiscussion({
        requestId: 'req-1',
        runId: 'run-1',
        text: '解释',
      }, (event) => events.push(`${event.kind}:${event.delta ?? event.reply ?? ''}`));
    } finally {
      vi.unstubAllGlobals();
    }

    expect(events).toEqual(['started:', 'text_delta:第一段', 'completed:第一段']);
    const [, init] = fetchMock.mock.calls[0] ?? [];
    expect(JSON.parse(String(init?.body))).toMatchObject({
      request_id: 'req-1',
      run_id: 'run-1',
      text: '解释',
    });
  });
});

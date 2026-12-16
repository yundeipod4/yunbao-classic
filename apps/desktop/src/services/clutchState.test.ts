import { describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import {
  buildClearMessagesPayload,
  mergeChatMessages,
  mergeMessageFields,
  createUserChatMessage,
  shouldPreserveOptimisticRun,
  preferRicherSessionPatch,
  isAuthoritativeMessageReplacement,
  webSocketEnvelopeMatchesRun,
  ClutchStateStore,
  normalizeChatMessage,
  normalizeClutchState,
  normalizeClutchStatePatch,
} from './clutchState';
import { setUserChatAvatar, USER_CHAT_AVATAR } from './chatIdentity';
import type { ChatMessage } from '../types';
import { adaptClutchStateToYunbaoRunSnapshot } from './yunbaoRuntimeAdapter';
import { projectCanonicalActivity } from '../components/chat/activityProjection';
import { subscribeTaskNoteAttention } from './taskNoteAttention';

describe('createUserChatMessage', () => {
  it('uses the shared user avatar', () => {
    const message = createUserChatMessage('hello');
    expect(message.avatar).toBe(USER_CHAT_AVATAR);
  });

  it('preserves the persisted user avatar through optimistic send and server merge', () => {
    const persistedAvatar = 'data:image/png;base64,YUNBAO_USER';
    setUserChatAvatar(persistedAvatar);
    const optimistic = createUserChatMessage('hello with my identity');
    const merged = mergeChatMessages([optimistic], [{
      id: optimistic.id,
      agent: 'User',
      avatar: '',
      time: '12:00',
      text: optimistic.text,
    }]);

    expect(optimistic.avatar).toBe(persistedAvatar);
    expect(merged[0].avatar).toBe(persistedAvatar);
    setUserChatAvatar('');
  });
});

describe('buildClearMessagesPayload', () => {
  it('keeps the user-reviewed task record revision on the one Runtime command', () => {
    const confirmation = { document_id: 'doc-a', revision: 4, entry_count: 2, observation_count: 1 };
    expect(buildClearMessagesPayload({ messages: [], terminal_logs: [] }, confirmation)).toMatchObject({ task_notes_confirmation: confirmation });
  });
  it('binds destructive confirmation to the currently rendered message and log counts', () => {
    expect(buildClearMessagesPayload({
      messages: [createUserChatMessage('keep me')],
      terminal_logs: ['one', 'two'],
    })).toEqual({
      action: 'clear_messages',
      confirmed: true,
      expected_message_count: 1,
      expected_terminal_log_count: 2,
    });
  });
});

describe('optimisticChatSend', () => {
  it('keeps identical consecutive user sends as distinct messages', () => {
    const store = new ClutchStateStore();

    const first = store.optimisticChatSend('same');
    const second = store.optimisticChatSend('same');

    expect(second).not.toBe(first);
    expect(store.getSnapshot().messages.map((message) => message.id)).toEqual([
      first,
      second,
    ]);
  });

  it('starts a fresh activity boundary before the backend round trip', () => {
    const store = new ClutchStateStore();
    store.replaceState({
      ...store.getSnapshot(),
      status: 'idle',
      terminal_logs: [
        '[CHAT] Starting: previous question',
        '[CHAT] Agent via CLI: 20 chars',
      ],
    });

    store.optimisticChatSend('next question');

    expect(store.getSnapshot().status).toBe('running');
    expect(store.getSnapshot().terminal_logs.at(-1)).toBe(
      '[CHAT] Starting: next question',
    );
  });

  it('preserves the workflow lifecycle while adding optimistic refine feedback', () => {
    const store = new ClutchStateStore();
    store.replaceState({
      ...store.getSnapshot(),
      workflow_id: 'workflow-1',
      status: 'refining',
    });

    const messageId = store.optimisticChatSend('调整布局', { preserveLifecycle: true });

    expect(store.getSnapshot().status).toBe('refining');
    expect(store.getSnapshot().messages.at(-1)?.id).toBe(messageId);
    expect(store.getSnapshot().messages.at(-1)?.text).toBe('调整布局');
  });
});

describe('background job facts', () => {
  it('applies a stopped job only from the server snapshot', () => {
    const store = new ClutchStateStore();
    store.replaceState({
      ...store.getSnapshot(),
      bg_jobs: [
        { id: 'bg-1', command: 'sleep 10', title: 'sleep 10', status: 'running' },
        { id: 'bg-2', command: 'echo ok', title: 'echo ok', status: 'done' },
      ],
    });

    store.replaceState({...store.getSnapshot(),bg_jobs: [
      { id: 'bg-1', command: 'sleep 10', title: 'sleep 10', status: 'killed' },
      { id: 'bg-2', command: 'echo ok', title: 'echo ok', status: 'done' },
    ]});

    expect(store.getSnapshot().bg_jobs?.map((job) => job.status)).toEqual([
      'killed',
      'done',
    ]);
  });
});

describe('WebSocket protocol errors', () => {
  it('preserves the pending workflow card and message identity on a recovery failure', () => {
    const store = new ClutchStateStore();
    store.replaceState({
      ...store.getSnapshot(),
      workflow_id: 'flow-1', status: 'awaiting_human', active_node_id: 'gate',
      messages: [{ id: 'start-1', agent: 'User', text: '核验原任务' }],
    });
    const originalMessages = store.getSnapshot().messages;
    const error = {
      code: 'WORKFLOW_RECOVERY_UNAVAILABLE',
      message: '检查点不可用；待审核状态与历史已保留。',
    };
    store.applyServerError(error);
    store.applyServerError(error);
    const state = store.getSnapshot();
    expect(state.status).toBe('awaiting_human');
    expect(state.active_node_id).toBe('gate');
    expect(state.messages).toBe(originalMessages);
    expect(state.runtime_notices).toHaveLength(1);
    expect(state.runtime_notices?.[0].message).toBe(error.message);
  });

  it('stores one G2 notice without fabricating or duplicating timeline messages', () => {
    const store = new ClutchStateStore();
    const originalMessages = store.getSnapshot().messages;

    const payload = {
      code: 'session_frozen',
      message: '会话已冻结，请恢复后再继续。',
      timestamp: '2026-08-28T01:00:00Z',
    };
    store.applyServerError(payload);
    store.applyServerError(payload);

    expect(store.getSnapshot().messages).toBe(originalMessages);
    expect(store.getSnapshot().runtime_notices).toEqual([expect.objectContaining({
      id: 'runtime-error:session_frozen',
      severity: 'error',
      title: 'Request failed',
      message: '会话已冻结，请恢复后再继续。',
      details: [
        { label: 'code', value: 'session_frozen' },
        { label: 'timestamp', value: '2026-08-28T01:00:00Z' },
      ],
    })]);
  });
});

describe('canonical message commit notifications', () => {
  it('does not emit a second render for a same-id message already committed by state_patch', () => {
    vi.useFakeTimers();
    const store = new ClutchStateStore();
    const runId = store.getSnapshot().run_id;
    const message: ChatMessage = {
      id: 'assistant-sealed-1',
      agent: '云宝助手',
      text: '完整回答',
      contentBlocks: [{ id: 'answer-1', kind: 'text', text: '完整回答' }],
    };
    let emissions = 0;
    store.subscribe(() => {
      emissions += 1;
    });

    try {
      store.applyWebSocketEnvelope({
        event: 'state_patch',
        data: {
          run_id: runId,
          patch: {
            messages: [message],
            status: 'idle',
            assistant_stream: { last_seq: 0, blocks: [] },
          },
        },
      }, runId);
      vi.runOnlyPendingTimers();
      const committedEmissions = emissions;

      store.applyWebSocketEnvelope({
        event: 'message',
        data: { run_id: runId, message },
      }, runId);
      vi.runOnlyPendingTimers();

      expect(store.getSnapshot().messages).toEqual([message]);
      expect(emissions).toBe(committedEmissions);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('validation result event ownership', () => {
  it('stores one runtime validation result without fabricating duplicate timeline messages', async () => {
    const store = new ClutchStateStore();
    const runId = 'run-validation-owner';
    store.replaceState({
      ...store.getSnapshot(),
      run_id: runId,
      workflow_id: 'workflow-review',
      active_node_id: 'human-gate',
      status: 'awaiting_human',
      messages: [createUserChatMessage('开始检查')],
    });
    const envelope = {
      event: 'validation_result',
      data: {
        run_id: runId,
        node_id: 'human-gate',
        passed: false,
        message: 'Checks failed, waiting for approval.',
        timestamp: '2026-08-28T01:00:00Z',
      },
    } as const;

    store.applyWebSocketEnvelope(envelope, runId);
    store.applyWebSocketEnvelope(envelope, runId);

    await vi.waitFor(() => expect(store.getSnapshot().validation_result).toMatchObject({
      node_id: 'human-gate',
      passed: false,
      message: 'Checks failed, waiting for approval.',
    }));
    expect(store.getSnapshot().messages).toHaveLength(1);
    expect(store.getSnapshot().messages[0]?.agent).toBe('User');
  });
});

describe('terminal dispatch acknowledgement', () => {
  it('keeps confirmDispatch pending until the backend confirms it', async () => {
    const store = new ClutchStateStore();
    vi.spyOn(store, 'send').mockResolvedValue(undefined);

    let settled = false;
    const confirmation = store.confirmDispatch('@Codex inspect this').then(() => {
      settled = true;
    });
    await Promise.resolve();

    expect(settled).toBe(false);
    expect(store.applyDispatchResult('dispatch_confirmed', {})).toBe(true);
    await confirmation;
    expect(settled).toBe(true);
  });

  it('rejects confirmDispatch when the backend rejects the dispatch', async () => {
    const store = new ClutchStateStore();
    vi.spyOn(store, 'send').mockResolvedValue(undefined);

    const confirmation = store.confirmDispatch('@Codex inspect this');
    await Promise.resolve();

    expect(
      store.applyDispatchResult('dispatch_error', { error: '无法解析派发' }),
    ).toBe(true);
    await expect(confirmation).rejects.toThrow('无法解析派发');
  });
});

describe('webSocketEnvelopeMatchesRun', () => {
  it('rejects buffered events from a previous run', () => {
    expect(
      webSocketEnvelopeMatchesRun(
        {
          event: 'state_patch',
          data: { patch: { run_id: 'run_old' } },
        },
        'run_new',
      ),
    ).toBe(false);
  });

  it('keeps compatible events that do not carry a run id', () => {
    expect(
      webSocketEnvelopeMatchesRun(
        {
          event: 'log',
          data: { message: 'ready' },
        },
        'run_new',
      ),
    ).toBe(true);
  });
});

describe('native transcript WebSocket projection', () => {
  it('preserves length continuation markers in live and sealed blocks across HTTP and WebSocket normalization', async () => {
    const blocks = [
      { id: 'a', block_id: 'a', kind: 'answer', text: '**hello ', continues: true, sealed: true },
      { id: 'b', block_id: 'b', kind: 'answer', text: 'world**', sealed: true },
    ];
    const snapshot = {
      run_id: 'continuation-run', status: 'running',
      assistant_stream: { turn_id: 'A', last_seq: 2, blocks },
      messages: [{ id: 'answer', agent: 'Assistant', text: '**hello world**', contentBlocks: blocks }],
    };
    const state = normalizeClutchState(snapshot)!;
    expect(state.assistant_stream?.blocks[0]).toMatchObject({ continues: true });
    expect(state.messages[0].contentBlocks?.[0]).toMatchObject({ continues: true });
    const store = new ClutchStateStore();
    store.replaceState({ ...store.getSnapshot(), run_id: snapshot.run_id });
    store.applyWebSocketEnvelope({ event: 'state_patch', data: {
      run_id: snapshot.run_id, patch: snapshot,
    } }, snapshot.run_id);
    await vi.waitFor(() => expect(store.getSnapshot().assistant_stream?.blocks[0]).toMatchObject({ continues: true }));
    expect(store.getSnapshot().messages[0].contentBlocks?.[0]).toMatchObject({ continues: true });
    for (const normalized of [state, store.getSnapshot()]) {
      // Both the live stream and sealed/cold message must reach the original
      // Markdown projector as one document, not merely retain an unused flag.
      for (const live of [false, true]) {
        const projected = adaptClutchStateToYunbaoRunSnapshot({ ...normalized,
          ...(live ? { messages: [] } : { status: 'idle' as const, assistant_stream: undefined }),
        });
        const canonical = live ? projected.activeTurn!.blocks : projected.turns.flatMap(turn => turn.blocks);
        expect(projectCanonicalActivity(canonical).orderedUnits
          .filter(unit => unit.type === 'text').map(unit => unit.text)).toEqual(['**hello world**']);
      }
    }
  });

  it('preserves the current supplement segment across HTTP and WebSocket normalization', async () => {
    const stream = { turn_id: 'A', segment_id: 'B', last_seq: 5, blocks: [
      { block_id: 'assistant-block-2', kind: 'narration', text: 'G after B', sealed: true },
    ] };
    const state = normalizeClutchState({ run_id: 'segment-run', status: 'running', assistant_stream: stream });
    expect(state?.assistant_stream?.segment_id).toBe('B');
    const store = new ClutchStateStore();
    store.replaceState(state!);
    store.applyWebSocketEnvelope({ event: 'state_patch', data: { run_id: 'segment-run', patch: {
      assistant_stream: { ...stream, segment_id: 'C', last_seq: 6 },
    } } }, 'segment-run');
    await vi.waitFor(() => expect(store.getSnapshot().assistant_stream?.segment_id).toBe('C'));
    expect(store.getSnapshot().assistant_stream?.turn_id).toBe('A');
  });

  it('delivers task-check hints through the original socket without changing the transcript', async () => {
    const store = new ClutchStateStore();
    store.replaceState({ ...store.getSnapshot(), run_id: 'attention-run' });
    const before = store.getSnapshot();
    const receive = vi.fn();
    const unsubscribe = subscribeTaskNoteAttention(receive);
    const data = { run_id: 'attention-run', attention: { document_id: 'doc', request_id: 'check', finding_ids: ['f1'] } };
    expect(store.applyWebSocketEnvelope({ event: 'task_note_attention', data }, 'attention-run')).toBe(true);
    await vi.waitFor(() => expect(receive).toHaveBeenCalledWith(data));
    expect(store.getSnapshot()).toBe(before);
    expect(store.applyWebSocketEnvelope({ event: 'task_note_attention', data: { ...data, run_id: 'other' } }, 'attention-run')).toBe(false);
    store.applyWebSocketEnvelope({ event: 'state_patch', data: { run_id: 'attention-run', patch: {}, task_notes: { attention: null } } }, 'attention-run');
    await vi.waitFor(() => expect(receive).toHaveBeenLastCalledWith({ run_id: 'attention-run', attention: null }));
    unsubscribe();
    expect(receive).toHaveBeenCalledTimes(2);
  });
  it('keeps delivery phase as a control barrier and does not carry it into the next run', async () => {
    const store = new ClutchStateStore();
    const runId = 'phase-run';
    store.replaceState({ ...store.getSnapshot(), run_id: runId, status: 'running' });
    const patch = (value: Record<string, unknown>) => store.applyWebSocketEnvelope({
      event: 'state_patch', data: { run_id: runId, patch: value },
    }, runId);
    patch({ chat_delivery_phase: 'executing' });
    patch({ assistant_stream: { turn_id: 'turn', last_seq: 1, blocks: [] } });
    patch({ chat_delivery_phase: 'settling', chat_steer_available: false });
    await vi.waitFor(() => expect(store.getSnapshot().chat_delivery_phase).toBe('settling'));
    expect(store.getSnapshot().assistant_stream?.last_seq).toBe(1);
    patch({ status: 'idle', chat_delivery_phase: null });
    await vi.waitFor(() => expect(store.getSnapshot().chat_delivery_phase).toBeNull());
    store.replaceState({ ...store.getSnapshot(), run_id: 'next', status: 'running' });
    expect(patch({ chat_delivery_phase: 'settling' })).toBe(false);
    expect(store.getSnapshot().chat_delivery_phase).toBeNull();
  });

  it('keeps optimistic messages when server sends an empty list', () => {
    const optimistic = [createUserChatMessage('draw a cat')];
    expect(mergeChatMessages(optimistic, [])).toEqual(optimistic);
  });

  it('merges a server echo only when it carries the same stable id', () => {
    const optimistic = [createUserChatMessage('draw a cat')];
    const server: ChatMessage[] = [
      {
        id: optimistic[0].id,
        agent: 'User',
        avatar: '',
        time: '17:00',
        text: 'draw a cat',
      },
    ];
    expect(mergeChatMessages(optimistic, server)).toHaveLength(1);
    expect(mergeChatMessages(optimistic, server)[0].id).toBe(optimistic[0].id);
  });

  it('fills avatar on optimistic user rows when the stable id matches', () => {
    const optimistic = [{ ...createUserChatMessage('draw a cat'), avatar: '' }];
    const server: ChatMessage[] = [
      {
        id: optimistic[0].id,
        agent: 'User',
        avatar: USER_CHAT_AVATAR,
        time: '17:00',
        text: 'draw a cat',
      },
    ];
    expect(mergeChatMessages(optimistic, server)[0].avatar).toBe(USER_CHAT_AVATAR);
  });

  it('keeps identical user text when the stable ids represent different turns', () => {
    const first = { ...createUserChatMessage('same'), id: 'user_turn_1' };
    const second = { ...createUserChatMessage('same'), id: 'user_turn_2' };

    expect(mergeChatMessages([first], [second]).map((message) => message.id)).toEqual([
      'user_turn_1',
      'user_turn_2',
    ]);
  });

  it('appends new agent messages from the server', () => {
    const optimistic = [createUserChatMessage('draw a cat')];
    const server: ChatMessage[] = [
      ...optimistic,
      {
        id: 'agent_1',
        agent: 'The Artist',
        avatar: '',
        time: '17:01',
        text: '![Generated image](https://example.com/a.png)',
      },
    ];
    const merged = mergeChatMessages(optimistic, server);
    expect(merged).toHaveLength(2);
    expect(merged[1].agent).toBe('The Artist');
  });

  it('appends duplicate user text when a new turn was optimistically queued at the end', () => {
    const pendingId = 'user_pending_turn_2';
    const firstTurn = [
      createUserChatMessage('你好'),
      {
        id: 'agent_1',
        agent: 'Clutch Agent',
        avatar: '',
        time: '17:01',
        text: '你好！',
      },
      { ...createUserChatMessage('你好'), id: pendingId },
    ];
    const server: ChatMessage[] = [
      firstTurn[0],
      firstTurn[1] as ChatMessage,
      {
        id: pendingId,
        agent: 'User',
        avatar: USER_CHAT_AVATAR,
        time: '17:02',
        text: '你好',
      },
    ];
    const merged = mergeChatMessages(firstTurn, server, { pendingUserMessageId: pendingId });
    expect(merged.filter((message) => message.agent === 'User')).toHaveLength(2);
    expect(merged[2].id).toBe(pendingId);
  });

  it('allows a new turn with repeated text when pending user message id is set', () => {
    const pendingId = 'user_client_turn_2';
    const firstTurn = [
      createUserChatMessage('你好'),
      {
        id: 'agent_1',
        agent: 'Clutch Agent',
        avatar: '',
        time: '17:01',
        text: '你好！',
      },
    ];
    const server: ChatMessage[] = [
      {
        id: pendingId,
        agent: 'User',
        avatar: USER_CHAT_AVATAR,
        time: '17:02',
        text: '你好',
      },
    ];
    const merged = mergeChatMessages(firstTurn, server, { pendingUserMessageId: pendingId });
    expect(merged.filter((message) => message.agent === 'User')).toHaveLength(2);
    expect(merged[2].id).toBe(pendingId);
  });

  it('dedupes workflow start server echo by the optimistic stable id', () => {
    const optimistic = [createUserChatMessage('design dashboard')];
    const pendingId = optimistic[0].id;
    const server: ChatMessage[] = [
      {
        id: pendingId,
        agent: 'User',
        avatar: USER_CHAT_AVATAR,
        time: '14:21',
        text: 'design dashboard',
      },
    ];
    const merged = mergeChatMessages(optimistic, server, { pendingUserMessageId: pendingId });
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe(pendingId);
  });

  it('does not erase a later user turn merely because its text is repeated', () => {
    const firstTurn = [
      createUserChatMessage('design a dashboard'),
      {
        id: 'agent_1',
        agent: '1-Product Manager',
        avatar: '',
        time: '14:09',
        text: '{"page_goal":"observability"}',
      },
    ];
    const lateEcho: ChatMessage[] = [
      ...firstTurn,
      {
        id: 'user_server',
        agent: 'User',
        avatar: USER_CHAT_AVATAR,
        time: '14:09',
        text: 'design a dashboard',
      },
    ];
    expect(mergeChatMessages(firstTurn, lateEcho)).toHaveLength(3);
  });

  it('allows duplicate user text in new turns when pending user message id is set', () => {
    const pendingId = 'user_server_dup';
    const firstTurn = [
      createUserChatMessage('你好'),
      {
        id: 'agent_1',
        agent: 'Clutch Agent',
        avatar: '',
        time: '17:01',
        text: '你好！',
      },
    ];
    const server: ChatMessage[] = [
      ...firstTurn,
      {
        id: pendingId,
        agent: 'User',
        avatar: USER_CHAT_AVATAR,
        time: '17:02',
        text: '你好',
      },
    ];
    const merged = mergeChatMessages(firstTurn, server, { pendingUserMessageId: pendingId });
    expect(merged.filter((message) => message.agent === 'User')).toHaveLength(2);
  });
});

describe('message projection', () => {
  it('adapts upstream role/content messages before they reach ChatFeed', () => {
    const timestamp = '2026-08-16T04:20:00Z';
    const message = normalizeChatMessage({
      id: 'assistant_1',
      role: 'assistant',
      content: [{ type: 'text', text: '正在检查消息流' }],
      timestamp,
    });

    expect(message).toMatchObject({
      id: 'assistant_1',
      agent: '云宝助手',
      text: '正在检查消息流',
      timestamp,
    });
    expect(message?.time).toBe(
      new Date(timestamp).toLocaleTimeString(undefined, {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }),
    );
  });

  it('translates provider turn identity once at the Clutch boundary', () => {
    const message = normalizeChatMessage({
      id: 'assistant-turn-wire',
      role: 'assistant',
      content: '已完成检查',
      turn_id: 'provider-turn-1',
    });

    expect(message).toMatchObject({
      id: 'assistant-turn-wire',
      turnId: 'provider-turn-1',
    });
    expect(message).not.toHaveProperty('turn_id');
  });

  it('formats an ISO timestamp carried by the legacy time field', () => {
    const timestamp = '2026-08-16T02:53:22.208877+00:00';
    const message = normalizeChatMessage({
      id: 'legacy_time',
      role: 'assistant',
      content: '已完成检查',
      time: timestamp,
    });

    expect(message?.time).toBe(
      new Date(timestamp).toLocaleTimeString(undefined, {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }),
    );
  });

  it('keeps structured-only messages renderable with an empty text body', () => {
    const message = normalizeChatMessage({
      id: 'assistant_2',
      agent: 'Clutch Agent',
      toolSteps: [{ name: 'Read files', status: 'completed' }],
      todoList: [{ id: 'todo_1', content: '检查状态', status: 'completed' }],
    });

    expect(message?.text).toBe('');
    expect(message?.toolSteps).toHaveLength(1);
    expect(message?.todoList).toHaveLength(1);
  });

  it('translates fixed-G2 notification blocks into the canonical typed contract', () => {
    const message = normalizeChatMessage({
      id: 'assistant-notification',
      role: 'assistant',
      contentBlocks: [{
        id: 'notification-block',
        kind: 'notification',
        items: [{
          id: 'job-1',
          type: 'task.completed',
          source_kind: 'task',
          source_id: 'bg-1',
          title: '索引完成',
          body: '已写入结果',
          severity: 'info',
          created_at: '2026-08-28T01:00:00Z',
          output_file: { path: 'out/index.json' },
          raw: '{"status":"completed"}',
        }],
      }],
    });

    expect(message?.contentBlocks).toEqual([{
      id: 'notification-block',
      kind: 'notification',
      items: [{
        id: 'job-1',
        type: 'task.completed',
        sourceKind: 'task',
        sourceId: 'bg-1',
        title: '索引完成',
        body: '已写入结果',
        severity: 'info',
        createdAt: '2026-08-28T01:00:00Z',
        outputFile: { path: 'out/index.json' },
        raw: '{"status":"completed"}',
      }],
    }]);
  });

  it('preserves every canonical prose block kind at the wire boundary', () => {
    const message = normalizeChatMessage({
      id: 'runtime-boundary-blocks',
      role: 'assistant',
      contentBlocks: [
        {
          id: 'compaction-block',
          seq: 0,
          lifecycle: 'sealed',
          kind: 'compaction',
          text: '已压缩较早上下文',
        },
        {
          id: 'system-block',
          seq: 1,
          lifecycle: 'sealed',
          kind: 'system',
          text: '运行时已恢复',
        },
        {
          id: 'narration-block',
          seq: 2,
          lifecycle: 'sealed',
          kind: 'narration',
          text: '先检查配置',
        },
        {
          id: 'answer-block',
          seq: 3,
          lifecycle: 'sealed',
          kind: 'answer',
          text: '检查完成',
        },
      ],
    });

    expect(message?.contentBlocks).toEqual([
      {
        id: 'compaction-block',
        seq: 0,
        lifecycle: 'sealed',
        kind: 'compaction',
        text: '已压缩较早上下文',
      },
      {
        id: 'system-block',
        seq: 1,
        lifecycle: 'sealed',
        kind: 'system',
        text: '运行时已恢复',
      },
      {
        id: 'narration-block',
        seq: 2,
        lifecycle: 'sealed',
        kind: 'narration',
        text: '先检查配置',
      },
      {
        id: 'answer-block',
        seq: 3,
        lifecycle: 'sealed',
        kind: 'answer',
        text: '检查完成',
      },
    ]);
  });

  it('normalizes restored session data instead of exposing undefined text', () => {
    const normalized = normalizeClutchState({
      run_id: 'run_legacy',
      status: 'idle',
      messages: [
        { id: 'legacy_1', role: 'user', content: '继续任务' },
        { id: 'legacy_2', role: 'assistant', content: '已经恢复' },
        null,
      ],
    });

    expect(normalized.messages.map((message) => message.text)).toEqual([
      '继续任务',
      '已经恢复',
    ]);
    expect(normalized.messages.map((message) => message.agent)).toEqual([
      'User',
      '云宝助手',
    ]);
  });

  it('canonicalizes an explicitly persisted legacy built-in agent name', () => {
    expect(normalizeChatMessage({
      id: 'legacy-agent-name',
      agent: 'Clutch Agent',
      text: '继续任务',
    })?.agent).toBe('云宝助手');
  });

  it('deep-normalizes legacy structured cards before ChatFeed renders them', () => {
    const message = normalizeChatMessage({
      id: 'legacy-structured',
      role: 'assistant',
      toolSteps: [
        {
          name: 'clutch-tools__apply_patch',
          status: 'completed',
          fileDiff: {},
        },
      ],
      filesChanged: ['src/App.tsx', undefined, 42],
      planCard: {
        title: '迁移',
        steps: ['补测试', undefined, '  ', '接入'],
        status: 'approved',
      },
    });

    expect(message?.toolSteps).toEqual([
      expect.objectContaining({
        tool: 'clutch-tools__apply_patch',
        kind: 'edit',
        status: 'completed',
        title: expect.any(String),
      }),
    ]);
    expect(message?.toolSteps?.[0].fileDiff).toBeUndefined();
    expect(message?.filesChanged).toEqual(['src/App.tsx']);
    expect(message?.planCard?.steps).toEqual(['补测试', '接入']);
  });

  it('normalizes live structured state and restores foreground command status', () => {
    const patch = normalizeClutchStatePatch({
      pending_tool_steps: [{
        name: 'read_file',
        status: 'completed',
        afterBlockId: 'narration-1',
        verificationReport: {
          title: 'Focused checks',
          conclusion: 'passed',
          steps: [{ id: 'test', name: 'pnpm test', status: 'passed' }],
        },
      }],
      foreground_shell: {
        id: 'fg-current',
        command: 'pnpm test',
        title: 'pnpm test',
      },
      agent_todos: [
        { content: '检查结构', status: 'in_progress' },
        { content: undefined, status: 'pending' },
      ],
    });

    expect(patch.pending_tool_steps?.[0]).toEqual(expect.objectContaining({
      tool: 'read_file',
      kind: 'read',
      status: 'completed',
      afterBlockId: 'narration-1',
      verificationReport: expect.objectContaining({ title: 'Focused checks' }),
    }));
    expect(patch.foreground_shell).toEqual(expect.objectContaining({
      id: 'fg-current',
      command: 'pnpm test',
      status: 'running',
    }));
    expect(patch.agent_todos).toEqual([
      expect.objectContaining({ content: '检查结构', status: 'in_progress' }),
    ]);
  });

  it('preserves measured loop steps through full snapshots and stream patches without inventing legacy counts', () => {
    const stream = { turn_id: 'actual-turn', last_seq: 2, execution_steps: 2, blocks: [] };
    expect(normalizeClutchState({ run_id: 'r', status: 'running', assistant_stream: stream })?.assistant_stream).toEqual(stream);
    expect(normalizeClutchStatePatch({ assistant_stream: stream }).assistant_stream).toEqual(stream);
    for (const invalid of [undefined, 0, -1, 1.5, '2', Number.NaN]) {
      expect(normalizeClutchStatePatch({ assistant_stream: { ...stream, execution_steps: invalid } }).assistant_stream)
        .not.toHaveProperty('execution_steps');
    }
  });

  it('accepts only canonical ordered assistant stream blocks', () => {
    const patch = normalizeClutchStatePatch({
      assistant_stream: {
        last_seq: 3,
        blocks: [
          { block_id: 'thinking-1', kind: 'thinking', text: '分析契约', sealed: true },
          {
            block_id: 'tool-1',
            seq: 1,
            kind: 'tool',
            lifecycle: 'started',
            tool_step_id: 'read-1',
            sealed: false,
          },
          { block_id: 'narration-1', kind: 'narration', text: '先检查', sealed: true },
          { block_id: '', kind: 'answer', text: 'invalid id', sealed: false },
          { block_id: 'future-1', kind: 'future', text: 'invalid kind', sealed: false },
        ],
      },
    });

    expect(patch.assistant_stream).toEqual({
      last_seq: 3,
      blocks: [
        {
          block_id: 'thinking-1',
          seq: 0,
          kind: 'thinking',
          lifecycle: 'sealed',
          text: '分析契约',
          sealed: true,
        },
        {
          block_id: 'tool-1',
          seq: 1,
          kind: 'tool',
          lifecycle: 'started',
          tool_step_id: 'read-1',
          sealed: false,
        },
        {
          block_id: 'narration-1',
          seq: 2,
          kind: 'narration',
          lifecycle: 'sealed',
          text: '先检查',
          sealed: true,
        },
      ],
    });
    expect(normalizeClutchStatePatch({
      assistant_stream: { last_seq: -1, blocks: [] },
    })).not.toHaveProperty('assistant_stream');
  });
});

describe('mergeMessageFields', () => {
  const base: ChatMessage = {
    id: 'agent_hybrid_1',
    agent: 'Claude test Session',
    avatar: '',
    time: '17:01',
    text: '天蝎女很深情。',
    runtimeEngine: 'Claude CLI (Hybrid)',
    rawOutput: 'raw-from-message',
    outputEvents: [
      { type: 'shell_echo', visible: false, content: 'claude -p ...' },
      { type: 'system_prompt', visible: false, content: 'You are Claude' },
    ],
  };

  it('does not let empty outputEvents wipe existing hybrid details', () => {
    const merged = mergeMessageFields(base, { ...base, outputEvents: [] });
    expect(merged.outputEvents).toHaveLength(2);
    expect(merged.rawOutput).toBe('raw-from-message');
  });

  it('prefers non-empty incoming outputEvents', () => {
    const merged = mergeMessageFields(
      { ...base, outputEvents: undefined, rawOutput: undefined },
      {
        ...base,
        outputEvents: [{ type: 'boundary_marker', visible: false, content: '__CLUTCH_DONE_x__' }],
        rawOutput: 'incoming-raw',
      },
    );
    expect(merged.outputEvents).toHaveLength(1);
    expect(merged.rawOutput).toBe('incoming-raw');
  });

  it('keeps rawOutput when incoming patch omits it', () => {
    const merged = mergeMessageFields(base, { ...base, rawOutput: undefined });
    expect(merged.rawOutput).toBe('raw-from-message');
  });

  it('does not let an empty same-id stream patch erase non-empty prose', () => {
    const merged = mergeMessageFields(base, {
      ...base,
      text: '',
      todoList: [{ id: 'todo-1', content: '继续验证', status: 'in_progress' }],
    });

    expect(merged.text).toBe('天蝎女很深情。');
    expect(merged.todoList).toEqual([
      { id: 'todo-1', content: '继续验证', status: 'in_progress' },
    ]);
  });
});

describe('preferRicherSessionPatch', () => {
  it('does not inject untouched history into a new status or delta', () => {
    const preferred = {status:'idle', messages:[createUserChatMessage('old')],
      terminal_logs:['old'], hybrid_executions:{old:{}}, dispatch_log:[{id:'old'}]} as unknown as import('../types').ClutchState;
    expect(preferRicherSessionPatch(preferred,{status:'running'})).toEqual({status:'running'});
  });

  it('keeps hydrated assistant reply when WS reconnect patch is stale', () => {
    const preferred = {
      run_id: 'run_a',
      workflow_id: '',
      status: 'idle',
      messages: [
        createUserChatMessage('hello'),
        {
          id: 'agent_1',
          agent: 'Claude',
          avatar: '',
          time: '17:01',
          text: 'background reply',
        },
      ],
    } as unknown as import('../types').ClutchState;

    const patch = preferRicherSessionPatch(preferred, {
      status: 'running',
      messages: [createUserChatMessage('hello')],
    });

    expect(patch.status).toBe('idle');
    expect(patch.messages).toHaveLength(2);
    expect(patch.messages?.[1].text).toBe('background reply');
  });

  it('keeps hydrated dispatch log when WS reconnect patch is stale', () => {
    const preferred = {
      run_id: 'run_a',
      workflow_id: '',
      status: 'idle',
      dispatch_log: [{ id: 'd1', target: 'OpenCode', task: 'Summarize' }],
      pty_lanes: [],
    } as unknown as import('../types').ClutchState;

    const patch = preferRicherSessionPatch(preferred, {
      status: 'idle',
      dispatch_log: [],
      pty_lanes: [{
        lane_id: 'lane_primary',
        status: 'running',
        agent_type: 'opencode-cli',
        label: 'OpenCode',
        focused: false,
        collapsed: false,
        run_id: 'run_a',
      }],
    });

    expect(patch.dispatch_log).toHaveLength(1);
    expect(patch.pty_lanes).toHaveLength(0);
  });
});

describe('shouldPreserveOptimisticRun', () => {
  const userOnly = [createUserChatMessage('hello')];
  const withAgent: ChatMessage[] = [
    ...userOnly,
    {
      id: 'agent_1',
      agent: 'Clutch Agent',
      avatar: '',
      time: '17:01',
      text: 'hi',
    },
  ];

  it('allows plain chat to return idle after assistant reply', () => {
    expect(
      shouldPreserveOptimisticRun(
        {
          run_id: 'run_1',
          workflow_id: '',
          status: 'running',
          messages: userOnly,
        } as import('../types').ClutchState,
        { status: 'idle', messages: withAgent },
      ),
    ).toBe(false);
  });

  it('still preserves workflow optimistic running before agent reply', () => {
    expect(
      shouldPreserveOptimisticRun(
        {
          run_id: 'run_1',
          workflow_id: 'my-flow',
          status: 'running',
          messages: userOnly,
        } as import('../types').ClutchState,
        { status: 'idle' },
      ),
    ).toBe(true);
  });
});

describe('isAuthoritativeMessageReplacement', () => {
  it('detects message deletions from shorter server patches', () => {
    const existing: ChatMessage[] = [
      createUserChatMessage('hello'),
      {
        id: 'agent_1',
        agent: 'Clutch',
        avatar: '',
        time: '12:00',
        text: 'hi there',
      },
    ];
    const incoming = [existing[0]];
    expect(isAuthoritativeMessageReplacement(existing, incoming)).toBe(true);
  });

  it('does not treat appended messages as replacement', () => {
    const existing = [createUserChatMessage('hello')];
    const incoming = [
      ...existing,
      {
        id: 'agent_1',
        agent: 'Clutch',
        avatar: '',
        time: '12:00',
        text: 'hi there',
      },
    ];
    expect(isAuthoritativeMessageReplacement(existing, incoming)).toBe(false);
  });
});

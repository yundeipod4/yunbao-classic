import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { ClutchState, TaskNoteMaterial } from '../types';
import { projectChatFeedState } from '../components/chatFeedProjection';
import { ClutchStateStore } from './clutchState';
import {
  clutchYunbaoRuntimePort,
  createClutchYunbaoRuntimePort,
} from './clutchYunbaoRuntimePort';
import { createInMemoryYunbaoRuntimePort } from './inMemoryYunbaoRuntimePort';
import {
  createEmptyYunbaoRunSnapshot,
  YUNBAO_RUNTIME_CAPABILITY_IDS,
  YunbaoRuntimeCapabilityError,
  type YunbaoRuntimePort,
} from './yunbaoRuntimePort';

// Wire-level fake: the real driver must observe a server User, not its own optimism.
function receiveSentUser(store: ClutchStateStore, payload: Record<string, unknown>) {
  store.replaceState({ ...store.getSnapshot(), messages: [...store.getSnapshot().messages, {
    id: String(payload.client_message_id), agent: 'User', text: String(payload.text),
    task_note_materials: payload.task_note_materials as TaskNoteMaterial[] | undefined,
  }] });
}

function productionTsxFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...productionTsxFiles(path));
    else if (entry.name.endsWith('.tsx') && !entry.name.includes('.test.')) files.push(path);
  }
  return files;
}

async function expectRuntimeMutationConformance(
  port: YunbaoRuntimePort,
  runId: string,
  expectedBlockSource: 'canonical' | 'legacy-compat',
): Promise<void> {
  let notifications = 0;
  const unsubscribe = port.subscribe(() => { notifications += 1; });

  expect(await port.commands.removeQueuedMessage(runId, 'queued-1')).toBe(true);
  expect(await port.commands.reorderQueuedMessages(runId, ['queued-2'])).toBe(true);
  const messageId = await port.commands.sendChatMessage({ text: 'hello' });
  expect(port.getSnapshot().messageEnvelopes.at(-1)).toMatchObject({
    messageId,
    transportText: 'hello',
  });
  expect(port.getSnapshot().turns.at(-1)?.blocks).toEqual([
    expect.objectContaining({
      runId,
      messageId,
      blockId: `block:${messageId}:text`,
      seq: 0,
      kind: 'user-text',
      lifecycle: 'sealed',
      source: expectedBlockSource,
    }),
  ]);
  expect(await port.commands.undoLatestConversationTurn(runId, messageId)).toEqual({
    undoneTurns: 1,
    removedMessageIds: [messageId],
  });
  await port.commands.submitHumanDecision('approve_once', undefined, { runId, toolCallId: 'approval-1' });
  await port.commands.stopBackgroundJob('bg-1');
  await port.commands.moveForegroundCommandToBackground('fg-1');
  await port.commands.connect(runId);

  expect(port.isConnected()).toBe(true);
  expect(port.getSnapshot()).toMatchObject({
    runId,
    pendingChatQueue: [{ clientMessageId: 'queued-2' }],
    activeState: {
      pendingInteraction: { approval: null, question: null, plan: null },
      artifacts: [{ path: 'report.md', sealed: true }],
      backgroundJobs: [{ id: 'bg-1', status: 'killed' }],
      foregroundShell: null,
    },
  });
  expect(notifications).toBeGreaterThan(0);
  unsubscribe();
}

describe('Yunbao Runtime Port boundary', () => {
  it('polls the bounded page twice through the production runtime without appending older messages', async () => {
    vi.useFakeTimers();
    const store = new ClutchStateStore();
    try {
      const run_id = store.getSnapshot().run_id;
      const messages = Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, agent: 'User', text: String(i) }));
      const state = { ...store.getSnapshot(), status: 'running' as const, message_page: { start: 22 }, messages: messages.slice(22) };
      store.replaceState(state);
      const fetchRunState = vi.fn(async (_id: string, _signal?: AbortSignal, paged?: boolean) => ({
        run_id, state: paged ? state : { ...state, message_page: null, messages },
      }));
      const port = createClutchYunbaoRuntimePort({ store, fetchRunState });
      port.commands.scheduleBackgroundHydrate(run_id);
      await vi.advanceTimersByTimeAsync(3000);
      expect(fetchRunState.mock.calls).toEqual([[run_id, undefined, true], [run_id, undefined, true]]);
      expect(port.getSnapshot().messageEnvelopes.map(m => m.messageId)).toEqual(messages.slice(22).map(m => m.id));
      expect(port.getSnapshot().messagePageStart).toBe(22);
    } finally {
      store.dispose();
      vi.useRealTimers();
    }
  });

  it('loads a previous Classic page into the same timeline and preserves the clear precondition', async () => {
    const store = new ClutchStateStore();
    const tail = { id: 'recent', agent: 'User', text: 'recent query' };
    const old = { id: 'earlier', agent: 'User', text: 'older query' };
    store.replaceState({ ...store.getSnapshot(), run_id: 'paged', messages: [tail], message_page: { start: 1 } });
    const send = vi.spyOn(store, 'send').mockResolvedValue(undefined);
    const sidecarFetch = vi.fn(async () => Response.json({
      run_id: 'paged', before: 'recent', messages: [old], message_page: null,
    }));
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch });
    expect(port.getSnapshot().messagePageStart).toBe(1);
    store.appendOptimisticUserMessage('unsent while reading', 'optimistic');
    expect(port.getSnapshot().messagePageStart).toBe(1);
    await port.commands.clearConversation();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ expected_message_count: 3 }));
    await port.loadEarlierMessages!('paged');
    expect(sidecarFetch).toHaveBeenCalledWith(expect.stringContaining('/api/runs/paged/messages?before=recent'), expect.anything());
    expect(port.getSnapshot().messagePageStart).toBeUndefined();
    expect(port.getSnapshot().messageEnvelopes.map(message => message.messageId)).toEqual(['earlier', 'recent', 'optimistic']);
  });

  it.each(['reconnect', 'prefix-changed', 'switch-away-and-back'])('does not lose a page read or restore an obsolete page on %s', async scenario => {
    const store = new ClutchStateStore();
    const tail = { ...store.getSnapshot(), run_id: 'paged',
      messages: [{ id: 'anchor', agent: 'User', text: 'before reconnect' }], message_page: { start: 1 } };
    store.replaceState(tail);
    let respond!: (value: Response) => void;
    const earlier = (text: string) => Response.json({ run_id: 'paged', before: 'anchor', message_page: null,
      messages: [ ...(scenario === 'prefix-changed' && text === 'fresh prefix' ? [{ id: 'added', agent: 'User', text: 'inserted offline' }] : []),
        { id: 'earlier', agent: 'User', text }] });
    const fetchPage = vi.fn().mockImplementationOnce(() => new Promise<Response>(done => { respond = done; }))
      .mockResolvedValueOnce(earlier('fresh prefix'));
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: fetchPage });
    const reading = port.loadEarlierMessages!('paged');
    if (scenario === 'switch-away-and-back') {
      store.replaceState({ ...tail, run_id: 'other' });
      store.replaceState(tail);
    }
    store.applyWebSocketEnvelope({ event: 'state_patch', data: {
      run_id: 'paged', snapshot: true, patch: { ...tail, message_page: { start: scenario === 'prefix-changed' ? 2 : 1 },
        messages: [{ ...tail.messages[0], text: 'after reconnect' }] },
    } });
    await vi.waitFor(() => expect(store.getSnapshot().messages[0].text).toBe('after reconnect'));
    respond(earlier('obsolete prefix'));
    await reading;
    expect(store.getSnapshot().messages.map(m => m.text)).toEqual(scenario === 'switch-away-and-back' ? ['after reconnect']
      : [...(scenario === 'prefix-changed' ? ['inserted offline'] : []), 'fresh prefix', 'after reconnect']);
    expect(fetchPage).toHaveBeenCalledTimes(scenario === 'switch-away-and-back' ? 1 : 2);
    store.dispose();
  });

  it('does not reintroduce out-of-date history after a canonical replacement', async () => {
    const store = new ClutchStateStore();
    store.replaceState({ ...store.getSnapshot(), run_id: 'paged',
      messages: [{ id: 'recent', agent: 'User', text: 'original query' }], message_page: { start: 1 } });
    let respond!: (value: Response) => void;
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: () => new Promise(done => { respond = done; }) });
    const reading = port.loadEarlierMessages!('paged');
    store.replaceState({ ...store.getSnapshot(), messages: [], message_page: null });
    respond(Response.json({ run_id: 'paged', before: 'recent', message_page: null,
      messages: [{ id: 'older', agent: 'User', text: 'removed' }] }));
    await reading;
    expect(store.getSnapshot().messages).toEqual([]);
  });

  it.each(['enable', 'merge', 'discard'] as const)('scopes a delayed worktree %s receipt to its run and field', async action => {
    const store = new ClutchStateStore();
    const port = createClutchYunbaoRuntimePort({ store });
    const original = { ...store.getSnapshot(), run_id: 'a' };
    const info = { id: 'tree', path: '/fixture', branch: 'topic', enabled: true };
    const completed = { ...original, worktree_isolation: action === 'enable' ? info : null };
    let reply: ((response: Response) => void) | undefined;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { reply = resolve; })));
    const execute = () => action === 'enable' ? port.commands.enableWorktree('a')
      : action === 'merge' ? port.commands.mergeWorktree('a', 'tree') : port.commands.discardWorktree('a', 'tree');
    try {
      for (const selected of ['a', 'b']) {
        store.replaceState(original);
        reply = undefined;
        const pending = execute();
        await vi.waitFor(() => expect(reply).toBeTypeOf('function'));
        store.replaceState({ ...original, run_id: selected, terminal_logs: ['new event'] });
        reply!(Response.json({ state: completed }));
        await pending;
        expect(store.getSnapshot().run_id).toBe(selected);
        expect(store.getSnapshot().terminal_logs).toEqual(['new event']);
        expect(store.getSnapshot().worktree_isolation).toEqual(selected === 'a' ? completed.worktree_isolation : undefined);
      }
    } finally { vi.unstubAllGlobals(); store.dispose(); }
  });

  it('does not acknowledge a busy send until the backend queue contains that exact ID', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), status: 'running' });
    store.send = async () => {};
    const port = createClutchYunbaoRuntimePort({ store });
    let accepted = false;
    const pending = port.commands.sendChatMessage({ text: 'second', clientMessageId: 'second', optimistic: false })
      .then(() => { accepted = true; });
    await Promise.resolve();
    await Promise.resolve();
    expect(accepted).toBe(false);
    store.replaceState({ ...store.getSnapshot(), pending_chat_queue: [{ client_message_id: 'second', text: 'second', task_note_materials: [] }] });
    await pending;
    expect(accepted).toBe(true);
    expect(port.getSnapshot().pendingChatQueue[0]?.clientMessageId).toBe('second');
    store.dispose();
  });

  it('keeps an idle send out of canonical history until a real User receipt arrives', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    const send = vi.spyOn(store, 'send').mockResolvedValue();
    const port = createClutchYunbaoRuntimePort({ store });
    const pending = port.commands.sendChatMessage({ text: 'first', clientMessageId: 'first' });
    expect(store.getSnapshot().messages).toEqual([]);
    store.replaceState({ ...store.getSnapshot(), messages: [{ id: 'first', agent: 'User', text: 'first' }] });
    expect(await pending).toBe('first');
    await expect(port.commands.sendChatMessage({ text: 'first', clientMessageId: 'first' })).resolves.toBe('first');
    expect(send).toHaveBeenCalledTimes(1);
    store.dispose();
  });

  it('propagates a request-scoped rejection instead of acknowledging socket delivery', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.send = async () => {};
    const port = createClutchYunbaoRuntimePort({ store });
    const pending = port.commands.sendChatMessage({ text: 'first', clientMessageId: 'first' });
    const result = expect(pending).rejects.toThrow('会话已冻结');
    store.applyServerError({ code: 'session_frozen', message: '会话已冻结', request_id: 'first' });
    await result;
    expect(store.getSnapshot().messages).toEqual([]);
    store.dispose();
  });

  it('keeps a normal send unknown on timeout and confirms its same-ID retry without replay', async () => {
    vi.useFakeTimers();
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    const send = vi.spyOn(store, 'send').mockResolvedValue();
    const port = createClutchYunbaoRuntimePort({ store });
    try {
      const pending = port.commands.sendChatMessage({ text: 'kept', clientMessageId: 'kept' }).catch(error => error);
      // Another message is not a receipt for this submission.
      store.replaceState({ ...store.getSnapshot(), messages: [{ id: 'other', agent: 'User', text: 'kept' }] });
      await vi.advanceTimersByTimeAsync(15_001);
      expect((await pending).message).toContain('尚未确认后端接收');
      expect(send).toHaveBeenCalledOnce();
      store.replaceState({ ...store.getSnapshot(), messages: [{ id: 'kept', agent: 'User', text: 'kept', task_note_materials: [] }] });
      await expect(port.commands.sendChatMessage({ text: 'kept', clientMessageId: 'kept' })).resolves.toBe('kept');
      expect(send).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally { store.dispose(); vi.useRealTimers(); }
  });

  it.each(['queued', 'consumed'] as const)('recognizes original input IDs merged by steering: %s', async kind => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    const send = vi.spyOn(store, 'send').mockResolvedValue();
    const merged = { text: 'first\nsecond', source_client_message_ids: ['first', 'second'] };
    store.replaceState({ ...store.getSnapshot(),
      pending_chat_queue: kind === 'queued' ? [{ ...merged, client_message_id: 'merged' }] : [],
      messages: kind === 'consumed' ? [{ ...merged, id: 'merged', agent: 'User' }] : [],
    });
    await expect(createClutchYunbaoRuntimePort({ store }).commands.sendChatMessage({ text: 'first', clientMessageId: 'first' })).resolves.toBe('first');
    expect(send).not.toHaveBeenCalled();
    store.dispose();
  });

  it('does not use a different run as a normal send receipt', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.send = async () => {};
    const pending = createClutchYunbaoRuntimePort({ store }).commands.sendChatMessage({ text: 'first', clientMessageId: 'first' });
    const rejection = expect(pending).rejects.toThrow('目标任务已切换');
    store.replaceState({ ...store.getSnapshot(), run_id: 'other', messages: [{ id: 'first', agent: 'User', text: 'first' }] });
    await rejection;
    store.dispose();
  });

  it('confirms through batched wire queue-to-User events without losing consecutive identical inputs', async () => {
    vi.useFakeTimers();
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.send = async () => {};
    const runId = store.getSnapshot().run_id;
    const port = createClutchYunbaoRuntimePort({ store });
    try {
      const first = port.commands.sendChatMessage({ text: 'same', clientMessageId: 'first' });
      const second = port.commands.sendChatMessage({ text: 'same', clientMessageId: 'second' });
      const users = ['first', 'second'].map(id => ({ id, text: 'same', agent: 'User' }));
      for (const patch of [
        { pending_chat_queue: users.map(user => ({ client_message_id: user.id, text: user.text, task_note_materials: [] })) },
        { pending_chat_queue: [], messages: users },
      ]) store.applyWebSocketEnvelope({ event: 'state_patch', data: { run_id: runId, patch } });
      await vi.advanceTimersByTimeAsync(51);
      expect(await Promise.all([first, second])).toEqual(['first', 'second']);
      const feed = projectChatFeedState(port.getSnapshot());
      expect(port.getSnapshot().messageEnvelopes.map(message => message.messageId)).toEqual(['first', 'second']);
      expect(feed.timelineMessages.map(message => message.messageId)).toEqual(['first', 'second']);
      expect(feed.queuedPrompts).toEqual([]);
      expect(port.getSnapshot().pendingChatQueue).toEqual([]);
    } finally { store.dispose(); vi.useRealTimers(); }
  });

  it.each([{ blocks: [] }, { blocks: [{ block_id: 'reason', kind: 'thinking' as const, text: 'thinking', sealed: false }] }])('uses the provider turn identity even before visible content: %j', async ({ blocks }) => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'run', status: 'running',
      chat_steer_available: true, assistant_stream: { turn_id: 'provider-a', last_seq: 1, blocks } });
    const requests: Record<string, unknown>[] = [];
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)));
      return Response.json({ status: 'accepted', run_id: 'run', client_message_id: 'request' });
    } });
    await port.commands.steerComposerMessage('run', 'A', 'request');
    await port.commands.steerQueuedMessage('run', 'request');
    expect(requests.map(request => request.expected_turn_id)).toEqual(['provider-a', 'provider-a']);
  });
  it.each([
    { status: 'accepted', target: { turn_id: 'turn-a' } },
    { status: 'already_requested' },
    { status: 'queued' },
    { status: 'consumed' },
    { status: 'not_accepted', reason: 'no_new_input' },
    { status: 'not_accepted', reason: 'not_running' },
  ])('preserves the actual steer outcome: %j', async outcome => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: async () => Response.json({
      ...outcome, run_id: 'run', client_message_id: 'request',
    }) });
    const result = await port.commands.steerComposerMessage('run', 'A', 'request');
    expect(result).toMatchObject({ runId: 'run', clientMessageId: 'request', status: outcome.status });
    if ('reason' in outcome) expect(result).toHaveProperty('reason', outcome.reason);
    if ('target' in outcome) expect(result).toHaveProperty('target.turnId', 'turn-a');
    store.dispose();
  });

  it('projects the canonical HTTP submission before clearing a draft when its WS receipt is delayed', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'run', pending_chat_queue: [] });
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: async () => Response.json({
      status: 'queued', run_id: 'run', client_message_id: 'input',
      pending_chat_queue: [{ text: 'same', client_message_id: 'input', submitted_at: 1234 }],
    }) });
    await port.commands.steerComposerMessage('run', 'same', 'input');
    expect(port.getSnapshot().pendingChatQueue).toMatchObject([{ clientMessageId: 'input', submittedAt: 1234 }]);
    expect(store.getSnapshot().messages).toEqual([]);
    store.dispose();
  });

  it('reads the original User before acknowledging a consumed steer whose WS receipt was lost', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'run', pending_chat_queue: [
      { client_message_id: 'input', text: 'same', submitted_at: 1234 },
    ] });
    const consumed = { ...store.getSnapshot(), pending_chat_queue: [],
      messages: [{ id: 'merged', agent: 'User', text: 'earlier\n\nsame', source_client_message_ids: ['input'] }],
    };
    const port = createClutchYunbaoRuntimePort({ store,
      sidecarFetch: async () => Response.json({ status: 'consumed', run_id: 'run', client_message_id: 'input', pending_chat_queue: [] }),
      fetchRunState: async () => ({ run_id: 'run', state: consumed }),
    });
    await port.commands.steerComposerMessage('run', '', 'input', [], [], true);
    expect(port.getSnapshot().messageEnvelopes).toEqual(expect.arrayContaining([
      expect.objectContaining({ messageId: 'merged', transportText: 'earlier\n\nsame' }),
    ]));
    expect(port.getSnapshot().pendingChatQueue).toEqual([]);
    store.dispose();
  });

  it.each([4, 15])('checks consumed input %i without opening the full transcript', async receiptIndex => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    const rows = Array.from({ length: 18 }, (_, i) => ({ id: 'm'+i, agent: 'User', text: 'sample '+i,
      ...(i === receiptIndex ? { source_client_message_ids: ['request'] } : {}) }));
    store.replaceState({ ...store.getSnapshot(), run_id: 'run', message_page: { start: 10 },
      messages: rows.slice(10, 15), pending_chat_queue: [{ client_message_id: 'request', text: 'sample' }] });
    const before = store.getSnapshot();
    const fetchState = vi.fn(async (_run: string, _signal?: AbortSignal, paged = false) => ({
      run_id: 'run', state: { ...before, messages: paged ? rows.slice(13) : rows,
        pending_chat_queue: [], message_page: paged ? { start: 13 } : null },
    }));
    const port = createClutchYunbaoRuntimePort({ store,
      sidecarFetch: async () => Response.json({ status: 'consumed', run_id: 'run', client_message_id: 'request' }),
      fetchRunState: fetchState,
    });
    await port.commands.steerComposerMessage('run', '', 'request', [], [], true);
    expect(store.getSnapshot().messages.map(m => m.id)).toEqual(rows.slice(10).map(m => m.id));
    expect(store.getSnapshot().message_page?.start).toBe(10);
    expect(store.getSnapshot().pending_chat_queue).toEqual([]);
    expect(fetchState.mock.calls.map(args => Boolean(args[2]))).toEqual(receiptIndex < 10 ? [true, false] : [true]);
    store.dispose();
  });

  it('keeps the original submission visible when a consumed receipt cannot be synchronized', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'run', pending_chat_queue: [
      { client_message_id: 'input', text: 'same', submitted_at: 1234 },
    ] });
    const original = store.getSnapshot();
    const port = createClutchYunbaoRuntimePort({ store,
      sidecarFetch: async () => Response.json({ status: 'consumed', run_id: 'run', client_message_id: 'input', pending_chat_queue: [] }),
      fetchRunState: async () => { throw new Error('state offline'); },
    });
    await expect(port.commands.steerComposerMessage('run', '', 'input', [], [], true)).rejects.toThrow('state offline');
    expect(store.getSnapshot()).toBe(original);
    store.dispose();
  });

  it.each(['consumed', 'newer-queue', 'switched'] as const)('does not roll back WS state during consumed receipt synchronization: %s', async transition => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'run', pending_chat_queue: [
      { client_message_id: 'input', text: 'same', submitted_at: 1234 },
    ] });
    const remote = { ...store.getSnapshot(), pending_chat_queue: [], messages: [
      { id: 'input', agent: 'User', text: 'same' },
    ] };
    let latest!: ReturnType<typeof store.getSnapshot>;
    const port = createClutchYunbaoRuntimePort({ store,
      sidecarFetch: async () => Response.json({ status: 'consumed', run_id: 'run', client_message_id: 'input', pending_chat_queue: [] }),
      fetchRunState: async () => {
        store.replaceState({ ...store.getSnapshot(),
          run_id: transition === 'switched' ? 'other' : 'run',
          messages: transition === 'consumed' ? remote.messages : [],
          pending_chat_queue: [{ client_message_id: 'newer', text: 'next' }],
        });
        latest = store.getSnapshot();
        return { run_id: 'run', state: remote };
      },
    });
    const result = port.commands.steerComposerMessage('run', '', 'input', [], [], true);
    if (transition === 'newer-queue') await expect(result).rejects.toThrow('消息同步尚未完成');
    else await expect(result).resolves.toMatchObject({ status: 'consumed' });
    expect(store.getSnapshot()).toBe(latest);
    store.dispose();
  });

  it.each(['consumed', 'newer-queue', 'switched'] as const)('does not resurrect submitted input from a late HTTP snapshot: %s', async transition => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'run', pending_chat_queue: [] });
    let resolve!: (response: Response) => void;
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: () => new Promise(done => { resolve = done; }) });
    const result = port.commands.steerComposerMessage('run', 'same', 'input');
    const current = store.getSnapshot();
    store.replaceState({ ...current,
      run_id: transition === 'switched' ? 'other' : 'run',
      messages: transition === 'consumed' ? [{ id: 'input', agent: 'User', text: 'same', timestamp: '2026-10-24T00:00:00Z' }] : [],
      pending_chat_queue: transition === 'newer-queue' ? [{ client_message_id: 'newer', text: 'next' }] : current.pending_chat_queue,
    });
    const expected = store.getSnapshot();
    resolve(Response.json({ status: 'queued', run_id: 'run', client_message_id: 'input',
      pending_chat_queue: [{ text: 'same', client_message_id: 'input', submitted_at: 1234 }],
    }));
    await result;
    expect(store.getSnapshot()).toBe(expected);
    store.dispose();
  });

  it.each([{}, { status: 'unknown' }, { status: 'accepted', run_id: 'other' },
    { status: 'accepted', run_id: 'run' }, { status: 'accepted', client_message_id: 'request' }])(
    'does not turn an invalid or mismatched steer receipt into rejection: %j', async payload => {
      const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
      const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: async () => Response.json(payload) });
      await expect(port.commands.steerComposerMessage('run', 'A', 'request')).rejects.toThrow(/回执/);
      store.dispose();
    },
  );
  it('targets the turn displayed on the queue arrow before asynchronous runtime selection', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'run', status: 'running', chat_steer_available: true,
      assistant_stream: { turn_id: 'later', last_seq: 2, blocks: [] } });
    const fetch = vi.fn().mockResolvedValue(Response.json({ status: 'queued', run_id: 'run', client_message_id: 'q' }));
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: fetch });
    await port.commands.steerQueuedMessage('run', 'q', 'displayed');
    expect(JSON.parse(fetch.mock.calls[0][1].body).expected_turn_id).toBe('displayed');
    store.dispose();
  });
  it('submits the displayed approval identity to its original run and propagates server rejection', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'later-run' });
    const fetch = vi.fn().mockResolvedValue(Response.json({ detail: { message: '原确认事项已变化' } }, { status: 409 }));
    const send = vi.spyOn(store, 'send');
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: fetch });
    await expect(port.commands.submitHumanDecision('approve_once', '', {
      runId: 'original-run', toolCallId: 'tool-A', stepId: 'step-A',
    })).rejects.toThrow('原确认事项已变化');
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/runs/original-run/human-decision'), expect.objectContaining({
      method: 'POST', body: JSON.stringify({ decision: 'approve_once', instructions: '', tool_call_id: 'tool-A', step_id: 'step-A' }),
    }));
    expect(send).not.toHaveBeenCalled();
    expect(store.getSnapshot().run_id).toBe('later-run');
    store.dispose();
  });

  it('continues with the selected execution config and an exact queued target, not global defaults', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    const sent: Record<string, unknown>[] = [];
    store.send = async payload => { sent.push(payload); };
    const port = createClutchYunbaoRuntimePort({ store });
    await port.commands.continueRun({ agentId: 'chosen-agent', modelId: 'chosen-model', queuedMessageId: 'queued' });
    expect(sent).toEqual([{ action: 'continue_run', agent_id: 'chosen-agent', model_id: 'chosen-model', queued_message_id: 'queued' }]);
    store.dispose();
  });
  it('carries explicit Skill selections separately from enriched message text', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    const sent: Record<string, unknown>[] = [];
    store.send = async payload => { sent.push(payload); receiveSentUser(store, payload); };
    const fetch = vi.fn().mockResolvedValue(Response.json({ injected: true }));
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: fetch });
    const text = '材料含 /skill:material/other；请核对';
    await port.commands.sendChatMessage({ text, skillInvocations: ['exact/evidence'] });
    await port.commands.sendChatMessage({ text });
    await port.commands.steerComposerMessage('run', text, 'steer', [], ['exact/evidence']);
    expect(sent[0]).toMatchObject({ text, skill_invocations: ['exact/evidence'] });
    expect(sent[1]).not.toHaveProperty('skill_invocations');
    expect(JSON.parse(fetch.mock.calls[0]?.[1]?.body as string)).toMatchObject({
      text, skill_invocations: ['exact/evidence'],
    });
    store.dispose();
  });

  it('keeps expert absent/default/selected separate from execution on send', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    const sent: Record<string, unknown>[] = [];
    store.send = async payload => { sent.push(payload); receiveSentUser(store, payload); };
    const port = createClutchYunbaoRuntimePort({ store });
    for (const role of [{}, { expertId: null }, { expertId: 'reviewer' }]) {
      await port.commands.sendChatMessage({ text: '核对', agentId: 'executor', modelId: 'fixed', ...role });
    }
    expect(sent[0]).not.toHaveProperty('expert_id');
    expect(sent[1]).toMatchObject({ expert_id: null, agent_id: 'executor', model_id: 'fixed' });
    expect(sent[2]).toMatchObject({ expert_id: 'reviewer', agent_id: 'executor', model_id: 'fixed' });
    store.dispose();
  });

  it('shows the confirmed choice and clearing while the state notification is delayed', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'a', selected_expert_id: 'old' });
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      Response.json({ run_id: 'a', selected_expert_id: JSON.parse(String(init?.body)).expert_id }));
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: fetch });
    for (const id of ['new', null]) {
      await port.commands.selectExpert('a', id);
      expect(store.getSnapshot().selected_expert_id).toBe(id);
    }
    store.dispose();
  });

  it('selects through session API without sending or overwriting another run on late receipt', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'a' });
    const send = vi.spyOn(store, 'send');
    let respond!: (response: Response) => void;
    const fetch = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) => new Promise<Response>(resolve => { respond = resolve; }));
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: fetch });
    const pending = port.commands.selectExpert('a', 'reviewer', 'executor');
    expect(String(fetch.mock.calls[0]?.[0])).toContain('/api/sessions/a/expert');
    expect(JSON.parse(fetch.mock.calls[0]?.[1]?.body as string)).toEqual({ expert_id: 'reviewer', agent_id: 'executor' });
    store.replaceState({ ...store.getSnapshot(), run_id: 'b', selected_expert_id: 'other' });
    respond(Response.json({ run_id: 'a', selected_expert_id: 'reviewer' }));
    await pending;
    expect(send).not.toHaveBeenCalled();
    expect(port.getSnapshot()).toMatchObject({ runId: 'b', selectedExpertId: 'other' });
    store.dispose();
  });

  it.each(['accepted', 'queued', 'rejected', 'switch'] as const)('expert input waits for the original backend receipt: %s', async outcome => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'research', selected_expert_id: 'yunbao-builtin-ctyun-research' });
    const original = store.getSnapshot();
    const send = vi.spyOn(store, 'send').mockResolvedValue();
    const port = createClutchYunbaoRuntimePort({ store });
    let finished = false;
    const promise = port.commands.sendChatMessage({ text: '检查环境', clientMessageId: 'research-user',
      skillInvocations: ['yunbao-builtin/ctyun-research'] });
    const result = promise.then(() => { finished = true; return null; }, error => { finished = true; return error; });
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(finished).toBe(false);
    expect(store.getSnapshot()).toBe(original);
    store.applyWebSocketEnvelope({ event: 'error', data: { run_id: 'research', request_id: 'another', message: '不是本次请求' } });
    await Promise.resolve(); expect(finished).toBe(false);
    if (outcome === 'accepted') {
      store.replaceState({ ...store.getSnapshot(), messages: [{ id: 'research-user', agent: 'User', text: '检查环境',
        skill_invocations: ['yunbao-builtin/ctyun-research'] }] });
    } else if (outcome === 'queued') {
      store.replaceState({ ...store.getSnapshot(), pending_chat_queue: [{ client_message_id: 'research-user', text: '检查环境',
        task_note_materials: [], skill_invocations: ['yunbao-builtin/ctyun-research'] }] });
    } else if (outcome === 'rejected') {
      store.applyWebSocketEnvelope({ event: 'error', data: { run_id: 'research', request_id: 'research-user',
        code: 'expert_unavailable', message: '当前模型不能使用专家' } });
    } else store.replaceState({ ...original, run_id: 'another' });
    const error = await result;
    if (outcome === 'accepted' || outcome === 'queued') expect(error).toBeNull();
    else {
      expect(error).toBeInstanceOf(Error);
      expect(store.getSnapshot().messages).toEqual([]);
      expect(store.getSnapshot().status).toBe(original.status);
    }
    store.dispose();
  });

  it('does not mistake socket success for explicit Skill acceptance or resend on timeout', async () => {
    vi.useFakeTimers();
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'method' });
    const send = vi.spyOn(store, 'send').mockResolvedValue();
    try {
      const port = createClutchYunbaoRuntimePort({ store });
      const result = port.commands.sendChatMessage({ text: '保留草稿', skillInvocations: ['missing/method'] }).catch(error => error);
      await vi.advanceTimersByTimeAsync(15_001);
      expect((await result).message).toContain('尚未确认');
      expect(store.getSnapshot().messages).toEqual([]);
      expect(send).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally { store.dispose(); vi.useRealTimers(); }
  });

  it.each(['accepted', 'queued'] as const)('same-ID retry uses a late %s receipt, including canonical Skill names', async outcome => {
    vi.useFakeTimers();
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'research-retry', selected_expert_id: 'research' });
    const send = vi.spyOn(store, 'send').mockResolvedValue();
    const port = createClutchYunbaoRuntimePort({ store });
    const request = { text: '核查 /skill:ctyun-research', clientMessageId: 'kept-user', skillInvocations: ['ctyun-research'] };
    try {
      const result = port.commands.sendChatMessage(request).catch(error => error);
      await vi.advanceTimersByTimeAsync(15_001);
      expect((await result).message).toContain('尚未确认');
      const receipt = { text: request.text, skill_invocations: ['yunbao-builtin/ctyun-research'] };
      store.replaceState({ ...store.getSnapshot(), ...(outcome === 'accepted'
        ? { messages: [{ ...receipt, id: 'kept-user', agent: 'User' }] }
        : { pending_chat_queue: [{ ...receipt, client_message_id: 'kept-user' }] }) });
      expect(await port.commands.sendChatMessage(request)).toBe('kept-user');
      expect(send).toHaveBeenCalledOnce();
    } finally { store.dispose(); vi.useRealTimers(); }
  });

  it('keeps the original message ID on an explicit retry before a receipt arrives', async () => {
    vi.useFakeTimers();
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'research-retry', selected_expert_id: 'research' });
    const send = vi.spyOn(store, 'send').mockResolvedValue();
    const port = createClutchYunbaoRuntimePort({ store });
    const request = { text: '核查', clientMessageId: 'kept-user' };
    try {
      const result = port.commands.sendChatMessage(request).catch(error => error);
      await vi.advanceTimersByTimeAsync(15_001);
      expect(await result).toBeInstanceOf(Error);
      const retry = port.commands.sendChatMessage(request);
      store.replaceState({ ...store.getSnapshot(), messages: [{ id: 'kept-user', agent: 'User', text: '核查' }] });
      expect(await retry).toBe('kept-user');
      expect(send.mock.calls.map(([payload]) => payload.client_message_id)).toEqual(['kept-user', 'kept-user']);
    } finally { store.dispose(); vi.useRealTimers(); }
  });

  it.each(['accepted', 'queued', 'unknown'] as const)('leaving the expert cannot turn an unresolved reserved send into socket-only success: %s', async outcome => {
    vi.useFakeTimers();
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'research-retry', selected_expert_id: null });
    const send = vi.spyOn(store, 'send').mockResolvedValue();
    const port = createClutchYunbaoRuntimePort({ store });
    try {
      if (outcome !== 'unknown') store.replaceState({ ...store.getSnapshot(), ...(outcome === 'accepted'
        ? { messages: [{ id: 'kept-user', agent: 'User', text: '核查' }] }
        : { pending_chat_queue: [{ client_message_id: 'kept-user', text: '核查' }] }) });
      const result = port.commands.sendChatMessage({ text: '核查', expertId: null,
        clientMessageId: 'kept-user', optimistic: false }).catch(error => error);
      if (outcome === 'unknown') {
        await vi.advanceTimersByTimeAsync(15_001);
        expect(await result).toBeInstanceOf(Error);
        expect(send).toHaveBeenCalledOnce();
      } else {
        expect(await result).toBe('kept-user');
        expect(send).not.toHaveBeenCalled();
      }
    } finally { store.dispose(); vi.useRealTimers(); }
  });

  it('does not expand expert receipt semantics to ordinary workflow refinement', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'workflow', workflow_id: 'flow' });
    const send = vi.spyOn(store, 'send').mockResolvedValue();
    const port = createClutchYunbaoRuntimePort({ store });
    await port.commands.sendChatMessage({ text: '@Builder 核对 /skill:method', skillInvocations: ['method'], optimistic: false });
    expect(send).toHaveBeenCalledOnce();
    expect(store.getSnapshot().messages).toEqual([]);
    store.dispose();
  });

  it.each([
    ['accepted', 'original'], ['queued', 'original'],
    ['accepted', 'merged-user'], ['queued', 'merged-user'],
  ] as const)('recognizes the original input after Steer merged it into a %s receipt using %s', async (outcome, requestId) => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    const merged = { text: '先核查\n再补充', source_client_message_ids: ['original', 'supplement'] };
    store.replaceState({ ...store.getSnapshot(), run_id: 'merged', selected_expert_id: 'research', ...(outcome === 'accepted'
      ? { messages: [{ ...merged, id: 'merged-user', agent: 'User' }] }
      : { pending_chat_queue: [{ ...merged, client_message_id: 'merged-user' }] }) });
    const send = vi.spyOn(store, 'send').mockResolvedValue();
    const port = createClutchYunbaoRuntimePort({ store });
    expect(await port.commands.sendChatMessage({ text: '先核查', clientMessageId: requestId, optimistic: false })).toBe(requestId);
    expect(send).not.toHaveBeenCalled();
    store.dispose();
  });

  it('projects missing and explicit default expert differently without inherited selection', () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    const port = createClutchYunbaoRuntimePort({ store });
    expect(port.getSnapshot()).not.toHaveProperty('selectedExpertId');
    store.replaceState({ ...store.getSnapshot(), selected_expert_id: null });
    expect(port.getSnapshot()).toHaveProperty('selectedExpertId', null);
    const { selected_expert_id: _discard, ...legacy } = store.getSnapshot();
    store.replaceState({ ...legacy, run_id: 'other' });
    expect(port.getSnapshot()).not.toHaveProperty('selectedExpertId');
    store.dispose();
  });

  it('keeps workflow material receipt timeouts bounded without resending or creating a User', async () => {
    vi.useFakeTimers();
    const material: TaskNoteMaterial = { kind: 'experience', experience: {
      selection_id: 'timeout', context: { kind: 'collection', artifact_id: 'kept' }, text: '固定参考', sources: [], origin: 'user_selection',
    } };
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'waiting', workflow_id: 'sop', status: 'refining' });
    const send = vi.spyOn(store, 'send').mockResolvedValue();
    try {
      const port = createClutchYunbaoRuntimePort({ store });
      const result = port.commands.sendChatMessage({ text: '@步骤 修改', productContext: { taskNoteMaterials: [material] } }).catch(error => error);
      await vi.advanceTimersByTimeAsync(15_001);
      expect((await result).message).toContain('尚未确认');
      expect(store.getSnapshot().messages).toEqual([]);
      expect(send).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(send).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally { store.dispose(); vi.useRealTimers(); }
  });

  it('uses a retained workflow User for identical retry but rejects changed material under its ID', async () => {
    const material: TaskNoteMaterial = { kind: 'experience', experience: {
      selection_id: 'retained', context: { kind: 'collection', artifact_id: 'kept' }, text: '原材料', sources: [], origin: 'user_selection',
    } };
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'retained', workflow_id: 'sop', status: 'refining', workflow_start_message_id: 'start',
      messages: [{ id: 'user', agent: 'User', text: '@步骤 修改', task_note_materials: [structuredClone(material)],
        metadata: { workflowRefine: { startMessageId: 'start', nodeId: 'n2', agentId: 'builder' } } }] });
    const send = vi.spyOn(store, 'send').mockResolvedValue();
    try {
      const port = createClutchYunbaoRuntimePort({ store });
      const request = { text: '@步骤 修改', clientMessageId: 'user', productContext: { taskNoteMaterials: [material] } };
      expect(await port.commands.sendChatMessage(request)).toBe('user');
      material.experience.text = '换成新材料';
      await expect(port.commands.sendChatMessage(request)).rejects.toThrow('同一消息 ID');
      expect(send).not.toHaveBeenCalled();
    } finally { store.dispose(); }
  });

  it.each(['accepted', 'accepted-duplicate', 'rejected', 'switch'] as const)('workflow refine material awaits a canonical User receipt: %s', async outcome => {
    const material: TaskNoteMaterial = { kind: 'experience', experience: {
      selection_id: 'refine-fixed', context: { kind: 'collection', artifact_id: 'kept' },
      text: '已确认的旧要求', sources: [], origin: 'user_selection',
    } };
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'refine', workflow_id: 'sop', status: 'refining', workflow_start_message_id: 'start' });
    const original = store.getSnapshot();
    const send = vi.spyOn(store, 'send').mockResolvedValue();
    const port = createClutchYunbaoRuntimePort({ store });
    let finished = false;
    const request = port.commands.sendChatMessage({ text: '@Builder 只核对', clientMessageId: 'refine-user', productContext: { taskNoteMaterials: outcome === 'accepted-duplicate' ? [material, material] : [material] } });
    const result = request.then(() => { finished = true; return null; }, error => { finished = true; return error; });
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(finished).toBe(false);
    expect(store.getSnapshot()).toBe(original); // Socket write is not an optimistic User.
    store.applyWebSocketEnvelope({ event: 'error', data: { run_id: 'refine', request_id: 'other-user', code: 'INVALID_INPUT', message: '别的请求' } });
    await Promise.resolve(); expect(finished).toBe(false);
    if (outcome === 'accepted' || outcome === 'accepted-duplicate') {
      store.replaceState({ ...store.getSnapshot(), messages: [{ id: 'refine-user', agent: 'User', text: '@Builder 只核对', task_note_materials: [material],
        metadata: { workflowRefine: { startMessageId: 'start', nodeId: 'n2', agentId: 'builder' } } }] });
    } else if (outcome === 'rejected') {
      store.applyWebSocketEnvelope({ event: 'error', data: { run_id: 'refine', request_id: 'refine-user', code: 'MATERIAL_TARGET_UNSUPPORTED', message: '此目标不接收材料' } });
    } else {
      store.replaceState({ ...original, run_id: 'another' });
    }
    const error = await result;
    if (outcome === 'accepted' || outcome === 'accepted-duplicate') expect(error).toBeNull();
    else expect(error).toBeInstanceOf(Error);
    store.dispose();
  });

  it.each(['complete', 'rejected', 'switch'] as const)('workflow material start uses the original request and preserves facts on %s', async outcome => {
    const material: TaskNoteMaterial = { kind: 'experience', experience: {
      selection_id: 'flow-fixed', context: { kind: 'collection', artifact_id: 'kept' },
      text: '原反馈：继续不等于验收', sources: [], origin: 'user_selection',
    } };
    const fixed = structuredClone(material);
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'flow-target' });
    const original = store.getSnapshot();
    vi.spyOn(store, 'connect').mockResolvedValue();
    const socketSend = vi.spyOn(store, 'send');
    let respond!: (response: Response) => void;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(resolve => { respond = resolve; }));
    const port = createClutchYunbaoRuntimePort({ store });
    try {
      const request = port.commands.startWorkflow({ runId: 'flow-target', workflowId: 'sop', instruction: '只核验',
        clientMessageId: 'reserved-user', productContext: { taskNoteMaterials: [material] } });
      const result = request.then(() => null, error => error);
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledOnce());
      material.experience.text = '来源后来变化';
      const [url, init] = fetchSpy.mock.calls[0];
      expect(String(url)).toContain('/api/runs/flow-target/start');
      expect(JSON.parse(String(init?.body))).toEqual({ workflow_id: 'sop', instruction: '只核验',
        client_message_id: 'reserved-user', task_note_materials: [fixed] });
      expect(socketSend).not.toHaveBeenCalled();
      // Await an actual User commit; a pending/failed HTTP request is not a sent message.
      expect(store.getSnapshot()).toBe(original);
      if (outcome === 'switch') store.replaceState({ ...original, run_id: 'other' });
      const beforeReceipt = store.getSnapshot();
      respond(outcome === 'rejected'
        ? Response.json({ detail: { code: 'INVALID_MATERIAL', message: '材料无效，未启动' } }, { status: 422 })
        : Response.json({ run_id: 'flow-target', status: 'passed', state: { ...original, workflow_id: 'sop', status: 'passed',
          messages: [{ id: 'reserved-user', agent: 'User', text: '只核验', task_note_materials: [fixed] }] } }));
      const error = await result;
      if (outcome === 'rejected') expect(error?.message).toBe('材料无效，未启动');
      else expect(error).toBeNull();
      if (outcome !== 'complete') expect(store.getSnapshot()).toBe(beforeReceipt);
      else expect(port.getSnapshot().messageEnvelopes).toEqual([expect.objectContaining({
        messageId: 'reserved-user', transportText: '只核验', taskNoteMaterials: [fixed],
      })]);
    } finally { store.dispose(); vi.restoreAllMocks(); }
  });

  it.each(['retry', 'switch', 'ws-before-error'] as const)('rejected plain SOP start preserves authoritative identity: %s', async outcome => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'target', messages: [{ id: 'old', agent: 'User', text: '旧消息' }] });
    const original = store.getSnapshot();
    vi.spyOn(store, 'connect').mockResolvedValue();
    let respond!: (response: Response) => void;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(resolve => { respond = resolve; }));
    const port = createClutchYunbaoRuntimePort({ store });
    const input = { runId: 'target', workflowId: 'sop', instruction: '核对附件', clientMessageId: 'same-user', skillInvocations: ['exact/review'] };
    try {
      const result = port.commands.startWorkflow(input).catch(error => error);
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
      expect(store.getSnapshot()).toBe(original);
      if (outcome === 'switch') store.replaceState({ ...original, run_id: 'other' });
      if (outcome === 'ws-before-error') store.replaceState({ ...original, workflow_id: 'sop', status: 'running',
        workflow_start_message_id: 'same-user', messages: [...original.messages, { id: 'same-user', agent: 'User', text: '核对附件' }] });
      const beforeError = store.getSnapshot();
      respond(Response.json({ detail: { message: '未接受此启动请求' } }, { status: 422 }));
      expect((await result).message).toBe('未接受此启动请求');
      expect(store.getSnapshot()).toBe(beforeError);
      if (outcome === 'retry') {
        expect(store.getSnapshot().workflow_id).not.toBe(input.workflowId);
        const retry = port.commands.startWorkflow(input);
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
        expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toMatchObject({client_message_id:'same-user',skill_invocations:['exact/review']});
        respond(Response.json({ state: { ...original, workflow_id: 'sop', status: 'passed',
          workflow_start_message_id: 'same-user', messages: [...original.messages, { id: 'same-user', agent: 'User', text: '核对附件' }] } }));
        await retry;
        expect(store.getSnapshot()).toMatchObject({ workflow_id: 'sop', workflow_start_message_id: 'same-user', status: 'passed' });
        expect(store.getSnapshot().messages.filter(message => message.id === 'same-user')).toHaveLength(1);
      }
    } finally { store.dispose(); vi.restoreAllMocks(); }
  });

  it.each([false, true])('projects a full workflow receipt into the opened page without rolling back newer input (new turn=%s)', async newer => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    const history = Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, agent: 'User', text: String(i) }));
    const local = { ...store.getSnapshot(), run_id: 'target', workflow_id: 'sop', workflow_start_message_id: 'm22',
      status: 'running' as const, messages: history.slice(22), message_page: { start: 22 } };
    store.replaceState(local);
    let respond!: (value: Response) => void;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(resolve => { respond = resolve; }));
    const port = createClutchYunbaoRuntimePort({ store });
    try {
      const clearing = port.commands.clearWorkflow(local.run_id);
      if (newer) store.appendOptimisticUserMessage('new question', 'next');
      const completed = { ...local, status: 'passed' as const, message_page: null,
        messages: newer ? history : [...history, { id: 'result', agent: 'Builder', text: 'done' }] };
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      respond(Response.json({ state: completed }));
      await clearing;
      const result = store.getSnapshot();
      expect(result.messages.map(m => m.id)).toEqual([...history.slice(22).map(m => m.id), newer ? 'next' : 'result']);
      expect(result.message_page?.start).toBe(22);
      expect(result.status).toBe(newer ? 'running' : 'passed');
    } finally { fetch.mockRestore(); store.dispose(); }
  });

  it('ignores an old workflow receipt that ends before the entire currently opened page', () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    const history = Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, agent: 'User', text: String(i) }));
    const selected = { ...store.getSnapshot(), status: 'running' as const, workflow_id: 'current',
      messages: history.slice(22), message_page: { start: 22 } };
    store.replaceState(selected);
    const before = store.getSnapshot();
    store.mergeWorkflowComplete({ ...selected, status: 'passed', workflow_id: 'old', messages: history.slice(0, 20), message_page: null });
    expect(store.getSnapshot()).toBe(before);
    store.dispose();
  });

  it('merges accepted workflow identity even when WS has richer messages', () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    const original = { ...store.getSnapshot(), run_id: 'target', messages: [{ id: 'new', agent: 'User', text: '核对' }] };
    store.replaceState(original);
    store.mergeWorkflowComplete({ ...original, workflow_id: 'sop', workflow_start_message_id: 'new', current_instruction: '核对' });
    expect(store.getSnapshot()).toMatchObject({ workflow_id: 'sop', workflow_start_message_id: 'new', current_instruction: '核对' });
    store.mergeWorkflowComplete({ ...original, workflow_id: '', workflow_start_message_id: '', current_instruction: '' });
    expect(store.getSnapshot().workflow_id).toBe('');
    store.dispose();
  });

  it('keeps the in-memory contract fixture faithful to material metadata', async () => {
    const port = createInMemoryYunbaoRuntimePort(createEmptyYunbaoRunSnapshot('fixture'));
    const material: TaskNoteMaterial = { kind: 'experience', experience: {
      selection_id: 'selected', context: { kind: 'collection', artifact_id: 'saved' },
      text: '原观察', sources: [], origin: 'user_selection',
    } };
    await port.commands.sendChatMessage({ text: '核对', productContext: { taskNoteMaterials: [material] } });
    expect(port.getSnapshot().messageEnvelopes.at(-1)?.taskNoteMaterials).toEqual([material]);
    await port.commands.steerComposerMessage('fixture', '继续核对', 'steer', [material]);
    expect(port.getSnapshot().messageEnvelopes.at(-1)?.taskNoteMaterials).toEqual([material]);
    await port.commands.startWorkflow({ runId: 'fixture', workflowId: 'sop', instruction: '流程核对', clientMessageId: 'flow-user', productContext: { taskNoteMaterials: [material] } });
    expect(port.getSnapshot().messageEnvelopes.at(-1)).toMatchObject({ messageId: 'flow-user', taskNoteMaterials: [material] });
  });
  it('sends frozen task materials through the same transport and confirmed envelope', async () => {
    const material: TaskNoteMaterial = { kind: 'experience', experience: {
      selection_id: 'chosen', context: { kind: 'live', run_id: 'source', document_id: 'record', revision: 2 },
      text: '历史反馈：同意，但没有安装证据', sources: [], origin: 'user_selection',
    } };
    const before = structuredClone(material);
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'target' });
    const sent: unknown[] = [];
    store.send = async payload => { sent.push(payload); receiveSentUser(store, payload); };
    const port = createClutchYunbaoRuntimePort({ store });
    try {
      const messageId = await port.commands.sendChatMessage({ text: '只补验证', productContext: { taskNoteMaterials: [material] } });
      material.experience.text = 'source changed';
      expect(sent).toEqual([{ text: '只补验证', client_message_id: messageId, task_note_materials: [before] }]);
      expect(port.getSnapshot().messageEnvelopes.at(-1)).toMatchObject({ messageId, transportText: '只补验证', taskNoteMaterials: [before] });
      expect(port.getSnapshot().turns.at(-1)?.blocks).toHaveLength(1);
      expect(port.getSnapshot().turns.at(-1)?.blocks[0].kind).toBe('user-text');
    } finally { store.dispose(); }
  });

  it('steers materials without swallowing a backend material validation error', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    const material: TaskNoteMaterial = { kind: 'experience', experience: {
      selection_id: 'chosen', context: { kind: 'collection', artifact_id: 'collection' },
      text: '失败经验', sources: [], origin: 'user_selection',
    } };
    const bodies: unknown[] = [];
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: async (_url, options) => {
      bodies.push(JSON.parse(String(options?.body)));
      return Response.json({ detail: { code: 'MATERIAL_CONFLICT', message: '同一选材 ID 内容不一致' } }, { status: 422 });
    } });
    try {
      await expect(port.commands.steerComposerMessage('target', '检查', 'u1', [material])).rejects.toThrow('同一选材');
      expect(bodies).toEqual([{ run_id: 'target', text: '检查', client_message_id: 'u1', task_note_materials: [material] }]);
    } finally { store.dispose(); }
  });

  it('awaits the plain-chat Stop receipt without inventing or replacing runtime state', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'stop-run', status: 'running' });
    const before = store.getSnapshot();
    const requests: string[] = [];
    let respond!: (response: Response) => void;
    let socketSends = 0;
    store.send = async () => { socketSends += 1; };
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: async (url) => {
      requests.push(String(url));
      return new Promise(resolve => { respond = resolve; });
    } });
    let settled = false;
    const stop = port.commands.stopRun().then(() => { settled = true; });
    await Promise.resolve();
    expect(requests).toEqual([expect.stringContaining('/api/runs/stop-run/stop')]);
    expect(settled).toBe(false);
    expect(store.getSnapshot()).toBe(before);
    respond(Response.json({ run_id: 'stop-run', status: 'idle' }));
    await stop;
    expect(socketSends).toBe(0);
    // Only the existing WS/reconnect snapshot path publishes terminal facts.
    expect(store.getSnapshot()).toBe(before);
    store.dispose();
  });

  it('reports backend Stop failure for chat and workflow without queueing Stop behind socket work', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'stop-run', status: 'running' });
    const requests: string[] = [];
    const sends: unknown[] = [];
    store.send = async payload => { sends.push(payload); };
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: async url => {
      requests.push(String(url));
      return Response.json({ detail: { code: 'run_stop_failed', message: 'Cannot terminate command' } }, { status: 500 });
    } });
    await expect(port.commands.stopRun()).rejects.toThrow('Cannot terminate command');
    expect(store.getSnapshot().status).toBe('running');
    store.replaceState({ ...store.getSnapshot(), workflow_id: 'workflow' });
    await expect(port.commands.stopRun()).rejects.toThrow('Cannot terminate command');
    expect(sends).toEqual([]);
    expect(requests).toHaveLength(2);
    store.dispose();
  });

  it('returns the foreground transfer send promise without manufacturing a state transition', async () => {
    const store = new ClutchStateStore({windowTarget:null,documentTarget:null});
    const sent = Promise.resolve();
    store.send = vi.fn(() => sent);
    const port = createClutchYunbaoRuntimePort({store});
    const before = port.getSnapshot();
    expect(port.commands.moveForegroundCommandToBackground('fg-original')).toBe(sent);
    expect(store.send).toHaveBeenCalledWith({ action: 'move_fg_to_background', command_id: 'fg-original' });
    expect(port.getSnapshot()).toBe(before);
    store.dispose();
  });
  it('does not substitute a current command when a rendered foreground identity is missing', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), foreground_shell: {
      id: 'fg-new', command: 'sleep 30', title: 'New command', status: 'running',
    } });
    store.send = vi.fn().mockResolvedValue(undefined);
    const port = createClutchYunbaoRuntimePort({ store });
    await expect(port.commands.moveForegroundCommandToBackground('')).rejects.toThrow('命令标识');
    expect(store.send).not.toHaveBeenCalled();
    expect(port.getSnapshot().activeState.foregroundShell?.id).toBe('fg-new');
    store.dispose();
  });
  it('keeps background status authoritative while stop is sent or rejected', async () => {
    const store=new ClutchStateStore({windowTarget:null,documentTarget:null});
    store.replaceState({...store.getSnapshot(),run_id:'bg-run',bg_jobs:[{id:'bg-1',command:'sleep 10',title:'Task',status:'running'}]});
    let rejectSend!:(error:Error)=>void;
    store.send=()=>new Promise<void>((_resolve,reject)=>{rejectSend=reject});
    const port=createClutchYunbaoRuntimePort({store});
    const before=port.getSnapshot();
    const pending=port.commands.stopBackgroundJob('bg-1');
    expect(port.getSnapshot()).toBe(before);
    rejectSend(new Error('socket unavailable'));
    await expect(pending).rejects.toThrow('socket unavailable');
    expect(port.getSnapshot().activeState.backgroundJobs[0].status).toBe('running');
    store.dispose();
  });
  it('does not publish a cancelled history read into pending hydrate', async () => {
    const store = new ClutchStateStore({ windowTarget:null,documentTarget:null,websocketUrlResolver:()=>new Promise(()=>{}) });
    let resolveState!:(value:{run_id:string;state:ClutchState})=>void;
    let receivedSignal:AbortSignal|undefined;
    const port=createClutchYunbaoRuntimePort({store,fetchRunState:(_runId,signal)=>{
      receivedSignal=signal;
      return new Promise(resolve=>{resolveState=resolve});
    }});
    const abort=new AbortController();
    const pending=port.commands.prepareRunSwitch('cancelled',abort.signal).catch(error=>error);
    abort.abort();
    resolveState({run_id:'cancelled',state:{...store.getSnapshot(),run_id:'cancelled',messages:[{id:'old',agent:'云宝',avatar:'',time:'13:00',text:'stale'}]}});
    expect(await pending).toMatchObject({name:'AbortError'});
    expect(receivedSignal).toBe(abort.signal);
    const connecting=store.connect('cancelled').catch(error=>error);
    expect(store.getSnapshot().messages).toEqual([]);
    store.dispose();await connecting;
  });
  it.each(['cancel', 'reorder', 'steer'] as const)('preserves the queue and backend diagnostic when %s is rejected', async (action) => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'queue-run', pending_chat_queue: [
      { client_message_id: 'one', text: 'preserve me' },
    ] });
    const before = store.getSnapshot();
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: async () => Response.json({ detail: 'Session is frozen' }, { status: 403 }) });
    const pending = action === 'cancel' ? port.commands.removeQueuedMessage('queue-run', 'one')
      : action === 'reorder' ? port.commands.reorderQueuedMessages('queue-run', ['one'])
        : port.commands.steerQueuedMessage('queue-run', 'one');
    await expect(pending).rejects.toThrow('Session is frozen');
    expect(store.getSnapshot()).toBe(before);
    store.dispose();
  });

  it('keeps accepted steer visible until the backend consumption patch', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'queue-run', pending_chat_queue: [
      { client_message_id: 'queued', text: 'keep until consumed' },
    ] });
    const before = store.getSnapshot();
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: async () => Response.json({ injected: true }) });
    expect(await port.commands.steerQueuedMessage('queue-run', 'queued')).toMatchObject({ status: 'accepted' });
    expect(store.getSnapshot()).toBe(before);
    store.replaceState({ ...store.getSnapshot(), pending_chat_queue: [] });
    expect(port.getSnapshot().pendingChatQueue).toEqual([]);
    store.dispose();
  });

  it('keeps a queued message visible until cancellation is acknowledged', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'queue-run', pending_chat_queue: [
      { client_message_id: 'queued', text: 'keep until accepted' },
    ] });
    let respond!: (response: Response) => void;
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: () => new Promise(resolve => { respond = resolve; }) });
    const before = store.getSnapshot();
    const pending = port.commands.removeQueuedMessage('queue-run', 'queued');
    expect(store.getSnapshot()).toBe(before);
    respond(Response.json({ cancelled: false }));
    expect(await pending).toBe(false);
    expect(store.getSnapshot()).toBe(before);
    store.dispose();
  });

  it.each(['cancel', 'reorder', 'steer'] as const)('ignores a late %s acknowledgement after switching sessions', async (action) => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    const queue = [
      { client_message_id: 'one', text: 'same text' },
      { client_message_id: 'two', text: 'same text' },
    ];
    store.replaceState({ ...store.getSnapshot(), run_id: 'old-run', pending_chat_queue: queue });
    let respond!: (response: Response) => void;
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: () => new Promise(resolve => { respond = resolve; }) });
    const pending = action === 'cancel' ? port.commands.removeQueuedMessage('old-run', 'one')
      : action === 'reorder' ? port.commands.reorderQueuedMessages('old-run', ['two', 'one'])
        : port.commands.steerQueuedMessage('old-run', 'one');
    store.replaceState({ ...store.getSnapshot(), run_id: 'new-run', pending_chat_queue: queue });
    const otherSession = store.getSnapshot();
    respond(Response.json({ cancelled: true, reordered: true, injected: true }));
    if (action === 'steer') expect(await pending).toMatchObject({ status: 'accepted' });
    else expect(await pending).toBe(true);
    expect(store.getSnapshot()).toBe(otherSession);
    store.dispose();
  });

  it.each(['undo', 'compact'] as const)('preserves live events received before the %s state reply', async action => {
    const store = new ClutchStateStore();
    const runId = 'reply-after-live-update';
    store.replaceState({ ...store.getSnapshot(), run_id: runId });
    const previous = store.getSnapshot();
    let finish!: () => void;
    const port = createClutchYunbaoRuntimePort({
      store,
      fetchRunState: () => new Promise(resolve => {
        finish = () => resolve({ run_id: runId, state: previous });
      }),
      sidecarFetch: () => new Promise(resolve => {
        finish = () => resolve(Response.json({ undone: true, state: previous }));
      }),
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ compacted: true, message_count: 3 })));
    try {
      const pending = action === 'undo' ? port.commands.undoLatestConversationTurn(runId, 'turn')
        : port.commands.compactConversation(runId);
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
      store.replaceState({ ...previous, terminal_logs: ['live'], status: 'running' });
      finish();
      await pending;
      expect(store.getSnapshot()).toMatchObject({ terminal_logs: ['live'], status: 'running' });
    } finally {
      vi.unstubAllGlobals();
      store.dispose();
    }
  });

  it('does not replace the active session when a previous turn undo finishes late', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({ ...store.getSnapshot(), run_id: 'undo-source' });
    const undoneState = { ...store.getSnapshot(), messages: [] };
    let respond!: (response: Response) => void;
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: () => new Promise(resolve => { respond = resolve; }) });
    const pending = port.commands.undoLatestConversationTurn('undo-source', 'user');
    store.replaceState({ ...store.getSnapshot(), run_id: 'other-session' });
    const active = store.getSnapshot();
    respond(Response.json({ undone: true, state: undoneState, removed_message_ids: ['user'] }));
    expect(await pending).toMatchObject({ removedMessageIds: ['user'] });
    expect(store.getSnapshot()).toBe(active);
    store.dispose();
  });

  it('does not replay an earlier reorder over a newer authoritative queue update', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    const queue = ['one', 'two', 'three'].map(id => ({ client_message_id: id, text: id }));
    store.replaceState({ ...store.getSnapshot(), run_id: 'queue-run', pending_chat_queue: queue });
    let respond!: (response: Response) => void;
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: () => new Promise(resolve => { respond = resolve; }) });
    const pending = port.commands.reorderQueuedMessages('queue-run', ['two', 'one', 'three']);
    store.replaceState({ ...store.getSnapshot(), pending_chat_queue: [queue[2]!, queue[0]!, queue[1]!] });
    const newer = store.getSnapshot();
    respond(Response.json({ reordered: true }));
    expect(await pending).toBe(true);
    expect(store.getSnapshot()).toBe(newer);
    store.dispose();
  });

  it('applies an acknowledged visible reorder without moving submitted or pool-admitted input', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    const item = (id: string) => ({ client_message_id: id, text: id });
    store.replaceState({ ...store.getSnapshot(), run_id: 'queue-run', status: 'running',
      shell_session_status: 'queued_pool', assistant_stream: { turn_id: 'admitted', last_seq: 0, blocks: [] },
      pending_chat_queue: [item('admitted'), { ...item('submitted'), submitted_at: 1234 }, item('one'), item('two')],
    });
    // The command has succeeded but its WebSocket patch has not arrived yet.
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: async () => Response.json({ reordered: true }) });
    expect(await port.commands.reorderQueuedMessages('queue-run', ['two', 'one'])).toBe(true);
    const feed = projectChatFeedState(port.getSnapshot());
    expect(feed.queuedPrompts.map(item => item.id)).toEqual(['two', 'one']);
    expect(feed.submittedPrompts.map(item => item.id)).toEqual(['submitted']);
    expect(store.getSnapshot().pending_chat_queue?.map(item => item.client_message_id))
      .toEqual(['admitted', 'submitted', 'two', 'one']);
    store.dispose();
  });

  it('maps a G2 goal-mode objective only at the Clutch driver boundary', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    let sent: Record<string, unknown> | null = null;
    store.send = async (payload) => { sent = payload; receiveSentUser(store, payload); };
    const port = createClutchYunbaoRuntimePort({ store });

    await port.commands.sendChatMessage({
      text: '完成消息契约收口',
      productContext: { goalObjective: '完成消息契约收口' },
    });

    expect(sent).toMatchObject({
      text: '完成消息契约收口',
      goal_objective: '完成消息契约收口',
    });
    store.dispose();
  });

  it('declares a neutral port and a dedicated Clutch driver', () => {
    const portPath = new URL('./yunbaoRuntimePort.ts', import.meta.url);
    const driverPath = new URL('./clutchYunbaoRuntimePort.ts', import.meta.url);
    const referencePath = new URL('./inMemoryYunbaoRuntimePort.ts', import.meta.url);
    expect(existsSync(portPath)).toBe(true);
    expect(existsSync(driverPath)).toBe(true);
    expect(existsSync(referencePath)).toBe(true);

    const port = readFileSync(portPath, 'utf8');
    expect(port).toContain('export interface YunbaoRuntimePort');
    expect(port).toContain('getSnapshot');
    expect(port).toContain('subscribe');
    expect(port).toContain('commands');
    expect(port).toContain('readRunSnapshot');
    expect(port).toContain('capabilities');
    expect(port).toContain('guardYunbaoRuntimeCommands');
    expect(port).toContain('createEmptyYunbaoRunSnapshot');
    expect(port).toContain('useSyncExternalStore(port.subscribe, port.isConnected, port.isConnected)');
    expect(port).not.toMatch(/ClutchState|clutchStore|clutchState/u);
  });

  it('keeps components and the neutral command facade free of Clutch state/store imports', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const commands = readFileSync(new URL('./yunbaoRuntimeCommands.ts', import.meta.url), 'utf8');
    const components = productionTsxFiles(new URL('../components/', import.meta.url).pathname)
      .map((path) => readFileSync(path, 'utf8'))
      .join('\n');

    for (const [name, source] of [
      ['App', app],
      ['components', components],
      ['yunbaoRuntimeCommands', commands],
    ] as const) {
      expect(source, name).not.toMatch(/\bClutchState\b|\bclutchStore\b|from ['"][^'"]*clutchState['"]/u);
    }
    expect(app).not.toContain('adaptClutchStateToYunbaoRunSnapshot');
  });

  it('keeps Yunbao product data identities outside Runtime ownership', () => {
    const runtimeBoundary = [
      './yunbaoRuntimePort.ts',
      './clutchYunbaoRuntimePort.ts',
      './inMemoryYunbaoRuntimePort.ts',
      './yunbaoRuntimeComposition.ts',
    ].map((relativePath) => readFileSync(new URL(relativePath, import.meta.url), 'utf8'))
      .join('\n');

    expect(runtimeBoundary).not.toMatch(
      /notesApi|notesTabStorage|annotationApi|memoryApi|themeApi|fontSizePreference|museum/u,
    );
    expect(runtimeBoundary).not.toMatch(
      /noteIds|annotationIds|memoryIds|museumItemIds|preferenceIds/u,
    );
    expect(readFileSync(new URL('./yunbaoRuntimeComposition.ts', import.meta.url), 'utf8'))
      .toContain('The only default-Runtime selection point');
  });

  it.each([
    ['clutch', clutchYunbaoRuntimePort],
    [
      'in-memory-reference',
      createInMemoryYunbaoRuntimePort(createEmptyYunbaoRunSnapshot('run-reference')),
    ],
  ] as const)('passes the shared read/subscription surface for %s', (_name, port) => {
    const first = port.getSnapshot();
    expect(port.getSnapshot()).toBe(first);
    expect(first.runId).toBeTruthy();
    expect(() => projectChatFeedState(first)).not.toThrow();
    expect(Object.keys(port.capabilities).sort()).toEqual(
      [...YUNBAO_RUNTIME_CAPABILITY_IDS].sort(),
    );
    const unsubscribe = port.subscribe(() => undefined);
    expect(typeof unsubscribe).toBe('function');
    unsubscribe();
    for (const command of Object.values(port.commands)) expect(command).toBeTypeOf('function');
  });

  it('exercises queue, edit/undo, approval, background work and lifecycle on the reference Runtime', async () => {
    const initial = {
      ...createEmptyYunbaoRunSnapshot('run-reference'),
      pendingChatQueue: [
        { text: 'first', clientMessageId: 'queued-1' },
        { text: 'second', clientMessageId: 'queued-2' },
      ],
      activeState: {
        ...createEmptyYunbaoRunSnapshot('run-reference').activeState,
        pendingInteraction: {
          approval: { toolCallId: 'approval-1', toolName: 'Shell' },
          question: null,
          plan: null,
        },
        artifacts: [{ path: 'report.md', sealed: true }],
        backgroundJobs: [{
          id: 'bg-1',
          command: 'pnpm test',
          title: 'Tests',
          status: 'running' as const,
        }],
        foregroundShell: {
          id: 'fg-1',
          command: 'pnpm test',
          title: 'Tests',
          status: 'running' as const,
        },
      },
    };
    const port = createInMemoryYunbaoRuntimePort(initial);
    await expectRuntimeMutationConformance(port, 'run-reference', 'canonical');
  });

  it('reads inactive run snapshots through the same neutral Runtime command surface', async () => {
    const active = createEmptyYunbaoRunSnapshot('run-reference');
    const port = createInMemoryYunbaoRuntimePort(active);

    expect(await port.commands.readRunSnapshot('run-reference')).toBe(active);
    expect(await port.commands.readRunSnapshot('run-other')).toEqual(
      createEmptyYunbaoRunSnapshot('run-other'),
    );
  });

  it('fails closed before mutation when a replacement Runtime lacks a capability', () => {
    const initial = createEmptyYunbaoRunSnapshot('run-limited');
    const port = createInMemoryYunbaoRuntimePort(initial, {
      conversation: false,
      composerSend: false,
      humanDecision: false,
    });

    expect(() => port.commands.sendChatMessage({ text: 'must not send' }))
      .toThrow(YunbaoRuntimeCapabilityError);
    expect(() => port.commands.submitHumanDecision('approve'))
      .toThrow(YunbaoRuntimeCapabilityError);
    expect(port.getSnapshot()).toBe(initial);
  });

  it('separates stopping from sending so one capability cannot unlock the other', async () => {
    const noStop = createInMemoryYunbaoRuntimePort(createEmptyYunbaoRunSnapshot('limited-stop'), { executionStop: false });
    expect(() => noStop.commands.stopRun()).toThrow(YunbaoRuntimeCapabilityError);
    await expect(noStop.commands.sendChatMessage({ text: 'Sending remains connected' })).resolves.toBeTruthy();
    const stopOnly = createInMemoryYunbaoRuntimePort(createEmptyYunbaoRunSnapshot('stop-only'), { conversation: false, composerSend: false });
    expect(() => stopOnly.commands.sendChatMessage({ text: 'Must not send' })).toThrow(YunbaoRuntimeCapabilityError);
    await expect(stopOnly.commands.stopRun()).resolves.toBeUndefined();
  });

  it('fails closed before terminal subscriptions or commands reach a limited Runtime', () => {
    const initial = createEmptyYunbaoRunSnapshot('run-terminal-limited');
    const port = createInMemoryYunbaoRuntimePort(initial, {
      interactiveTerminal: false,
    });

    expect(() => port.commands.onPtyStatusChange(() => undefined))
      .toThrow(YunbaoRuntimeCapabilityError);
    expect(() => port.commands.attachInteractivePty('opencode-cli', 'lane-1'))
      .toThrow(YunbaoRuntimeCapabilityError);
    expect(() => port.commands.optimisticDispatchLogAppend({
      id: 'dispatch-blocked',
      time: 'now',
      sources_label: 'workspace',
      target: 'OpenCode',
      prompt: 'blocked',
      handoff_file: '',
      handoff_path: '',
    })).toThrow(YunbaoRuntimeCapabilityError);
    expect(port.getSnapshot()).toBe(initial);
  });

  it('runs terminal state and commands through the same reference Runtime port', async () => {
    const port = createInMemoryYunbaoRuntimePort(
      createEmptyYunbaoRunSnapshot('run-terminal-reference'),
    );

    await port.commands.attachInteractivePty('opencode-cli', 'lane-1');
    await port.commands.collapseTerminalLane('lane-1', true);
    port.commands.optimisticDispatchLogAppend({
      id: 'dispatch-1',
      time: 'now',
      sources_label: 'workspace',
      target: 'OpenCode',
      prompt: 'inspect',
      handoff_file: '',
      handoff_path: '',
    });

    expect(port.getSnapshot()).toMatchObject({
      focusedPtyLaneId: 'lane-1',
      ptyLanes: [{ lane_id: 'lane-1', collapsed: true }],
      dispatchLog: [{ id: 'dispatch-1' }],
      dispatchEdges: [],
      pendingPtyInject: null,
    });
    expect(port.commands.getLanePtyStatus('lane-1')).toBe('ready');
    expect(await port.commands.waitForLanePtyReady('lane-1')).toBe(true);
    expect((await port.commands.fetchPtySessionStats()).total).toBe(1);
  });

  it('notifies a connection-only lifecycle change without replacing the run snapshot', async () => {
    const initial = createEmptyYunbaoRunSnapshot('run-connect');
    const port = createInMemoryYunbaoRuntimePort(initial);
    let notifications = 0;
    const unsubscribe = port.subscribe(() => { notifications += 1; });

    await port.commands.connect('run-connect');

    expect(port.getSnapshot()).toBe(initial);
    expect(port.isConnected()).toBe(true);
    expect(notifications).toBe(1);
    unsubscribe();
  });

  it('runs the same mutation contract through an injected Clutch driver', async () => {
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    store.replaceState({
      ...store.getSnapshot(),
      run_id: 'run-clutch-contract',
      status: 'running',
      pending_chat_queue: [
        { text: 'first', client_message_id: 'queued-1' },
        { text: 'second', client_message_id: 'queued-2' },
      ],
      approval_required: {
        tool_call_id: 'approval-1',
        func_name: 'Shell',
        func_args: { command: 'pnpm test' },
        kind: 'tool',
      },
      changed_files: ['report.md'],
      bg_jobs: [{ id: 'bg-1', command: 'pnpm test', title: 'Tests', status: 'running' }],
      foreground_shell: { id: 'fg-1', command: 'pnpm test', title: 'Tests', status: 'running' },
    });
    let connected = false;
    Object.defineProperty(store, 'connected', { configurable: true, get: () => connected });
    store.connect = async () => {
      connected = true;
      store.triggerUpdate();
    };
    store.send = async (payload) => {
      const current = store.getSnapshot();
      if (payload.action === 'move_fg_to_background') {
        store.replaceState({ ...current, foreground_shell: undefined });
      } else if (payload.action === 'kill_bg_job') {
        store.replaceState({...current,bg_jobs: current.bg_jobs?.map(job=>job.id===payload.job_id?{...job,status:'killed'}:job)});
      } else if (payload.text) {
        receiveSentUser(store, payload);
      }
    };
    const fetcher = async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      if (url.endsWith('/human-decision')) {
        store.replaceState({ ...store.getSnapshot(), approval_required: undefined });
        return Response.json({ status: 'idle' });
      }
      if (url.endsWith('/reorder')) {
        return new Response(JSON.stringify({ reordered: true }), { status: 200 });
      }
      if (url.endsWith('/cancel')) {
        return new Response(JSON.stringify({ cancelled: true }), { status: 200 });
      }
      if (url.endsWith('/undo')) {
        const current = store.getSnapshot();
        const removed = current.messages.at(-1)?.id ?? '';
        const state: ClutchState = {
          ...current,
          messages: current.messages.filter((message) => message.id !== removed),
        };
        return new Response(JSON.stringify({
          undone: true,
          undone_turns: 1,
          removed_message_ids: [removed],
          state,
        }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };
    const port = createClutchYunbaoRuntimePort({ store, sidecarFetch: fetcher });
    await expectRuntimeMutationConformance(
      port,
      'run-clutch-contract',
      'legacy-compat',
    );
    store.dispose();
  });

  it('projects the same neutral snapshot identically after swapping drivers', () => {
    const clutchSnapshot = clutchYunbaoRuntimePort.getSnapshot();
    const referencePort: YunbaoRuntimePort = createInMemoryYunbaoRuntimePort(clutchSnapshot);
    expect(projectChatFeedState(referencePort.getSnapshot()))
      .toEqual(projectChatFeedState(clutchSnapshot));
  });

  it('restores persisted Runtime state into the same G2 feed after a driver swap', async () => {
    const restoredState: ClutchState = {
      run_id: 'run-restored-contract',
      workflow_id: 'workflow-audit',
      current_instruction: '继续检查',
      active_node_id: 'verify',
      active_agent: '云宝助手',
      status: 'passed',
      messages: [
        { id: 'restore-user', agent: 'User', text: '检查历史恢复' },
        {
          id: 'restore-assistant',
          agent: '云宝助手',
          text: '已完成',
          contentBlocks: [
            { id: 'restore-thinking', kind: 'thinking', text: '先核对状态' },
            {
              id: 'restore-tool-block',
              kind: 'tool',
              toolStepId: 'restore-read',
            },
            { id: 'restore-answer', kind: 'text', text: '已完成' },
          ],
          toolSteps: [{
            id: 'restore-read',
            kind: 'read',
            tool: 'Read',
            title: 'Read history.json',
            status: 'completed',
          }],
          todoList: [{ id: 'restore-todo', content: '核对恢复', status: 'completed' }],
        },
      ],
      terminal_logs: [],
      changed_files: ['history.json'],
      legacy_shell_history: [{
        id: 'restore-command',
        command: 'git status --short',
        title: 'Status',
        status: 'done',
      }],
    };
    const store = new ClutchStateStore({ windowTarget: null, documentTarget: null });
    const clutchPort = createClutchYunbaoRuntimePort({
      store,
      fetchRunState: async () => ({
        run_id: restoredState.run_id,
        state: restoredState,
      }),
    });

    const restoredSnapshot = await clutchPort.commands.readRunSnapshot(restoredState.run_id);
    const replacementPort = createInMemoryYunbaoRuntimePort(restoredSnapshot);

    expect(projectChatFeedState(replacementPort.getSnapshot()))
      .toEqual(projectChatFeedState(restoredSnapshot));
    expect(restoredSnapshot.turns.flatMap((turn) => turn.blocks).map((block) => block.kind))
      .toEqual(['user-text', 'thinking', 'tool', 'answer', 'todo-receipt']);
    expect(restoredSnapshot.activeState.backgroundJobs).toEqual([]);
    expect(restoredSnapshot.legacyCommandHistory).toEqual([{
      id: 'restore-command',
      command: 'git status --short',
      title: 'Status',
      status: 'done',
    }]);
    store.dispose();
  });
});


it('retains history through real batched stream patches and invalidates authoritative replacements', async () => {
  vi.useFakeTimers();
  const store = new ClutchStateStore({windowTarget:null,documentTarget:null});
  const runId=store.getSnapshot().run_id;
  store.replaceState({...store.getSnapshot(),status:'running',messages:[{id:'history',agent:'Assistant',text:'Original'}]});
  const port=createClutchYunbaoRuntimePort({store});
  const first=port.getSnapshot();
  const patch=async (value:Partial<ClutchState>)=>{
    store.applyWebSocketEnvelope({event:'state_patch',data:{run_id:runId,patch:value}});
    await vi.advanceTimersByTimeAsync(51);
    return port.getSnapshot();
  };
  try {
    const live=await patch({assistant_stream:{turn_id:'live',last_seq:1,blocks:[{block_id:'answer',seq:1,kind:'answer',text:'Live',sealed:false}]}});
    expect(live.turns).toBe(first.turns);
    const edited=await patch({messages:[{id:'history',agent:'Assistant',text:'Edited'}]});
    expect(edited.turns).not.toBe(first.turns);
    expect(edited.messageEnvelopes[0].transportText).toBe('Edited');
    expect((await patch({messages:[]})).turns).toEqual([]);
    store.replaceState({...store.getSnapshot(),run_id:'cold-run',messages:[{id:'history',agent:'Assistant',text:'Restored'}]});
    expect(port.getSnapshot().messageEnvelopes[0].transportText).toBe('Restored');
    expect(port.getSnapshot().runId).toBe('cold-run');
  } finally {store.dispose();vi.useRealTimers();}
});

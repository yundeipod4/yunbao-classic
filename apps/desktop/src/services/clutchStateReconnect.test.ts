import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSocketEnvelope } from '../types';
import { ClutchStateStore, createUserChatMessage } from './clutchState';

class FakeWebSocket {
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  readonly send = vi.fn();
  readonly close = vi.fn(() => {
    this.readyState = 3;
    this.onclose?.({ code: 1000, reason: '', wasClean: true } as CloseEvent);
  });

  open(): void {
    this.readyState = 1;
    this.onopen?.({} as Event);
  }

  drop(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1006, reason: '', wasClean: false } as CloseEvent);
  }

  message(envelope: WebSocketEnvelope): void {
    this.onmessage?.({ data: JSON.stringify(envelope) } as MessageEvent);
  }
}

class FakeLifecycleTarget {
  visibilityState: DocumentVisibilityState = 'visible';
  private listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      if (typeof listener === 'function') listener({ type } as Event);
      else listener.handleEvent({ type } as Event);
    }
  }
}

async function settlePromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('ClutchStateStore reconnect lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-21T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function setup() {
    const sockets: FakeWebSocket[] = [];
    const windowTarget = new FakeLifecycleTarget();
    const documentTarget = new FakeLifecycleTarget();
    const store = new ClutchStateStore({
      websocketFactory: () => {
        const socket = new FakeWebSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
      websocketUrlResolver: async () => 'ws://sidecar/ws/runs/run_a',
      reconnectRandom: () => 0,
      now: () => Date.now(),
      windowTarget,
      documentTarget,
    });
    return { documentTarget, sockets, store, windowTarget };
  }

  it('keeps the 30-message canonical order and revalidates page overlap on each background poll', async () => {
    const { store } = setup();
    const messages = Array.from({ length: 30 }, (_, i) => ({ ...createUserChatMessage(String(i)), id: `m${i}` }));
    const original = { ...store.getSnapshot(), status: 'running' as const, messages: messages.slice(22), message_page: { start: 22 } };
    store.replaceState(original);
    const fetch = vi.fn().mockResolvedValueOnce(original).mockResolvedValueOnce({
      ...original, messages: messages.slice(22).filter(m => m.id !== 'm27'),
    }).mockResolvedValueOnce({ ...original, messages: messages.slice(-2), message_page: null, status: 'idle' });
    store.scheduleBackgroundHydrate(original.run_id, fetch);
    await settlePromises();
    const page = store.getSnapshot().message_page!;
    expect(page.start).toBe(22);
    expect(store.prependMessagePage(original.run_id, 'm22', page, { messages: messages.slice(0, 22), message_page: null })).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.getSnapshot().messages.map(m => m.id)).toEqual(messages.filter(m => m.id !== 'm27').map(m => m.id));
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.getSnapshot().messages.map(m => m.id)).toEqual(['m28', 'm29']);
    store.dispose();
  });

  it('a lagging running HTTP sample preserves a newer stream, visible task cards and optimistic input', async () => {
    const { store, sockets } = setup();
    const first = store.connect('run_a'); await settlePromises(); sockets[0].open(); await first;
    const current = { ...store.getSnapshot(), status: 'running' as const,
      assistant_stream: { turn_id: 'turn', last_seq: 3, blocks: [] },
      pending_tool_steps: [{ id: 'tool', kind: 'read' as const, tool: 'read', title: 'Reading', status: 'running' as const }],
    };
    store.replaceState(current);
    const pending = store.optimisticChatSend('recent input', { preserveLifecycle: true });
    const before = store.getSnapshot();
    const older = { ...current, assistant_stream: { turn_id: 'turn', last_seq: 1, blocks: [] }, pending_tool_steps: [] };
    store.scheduleBackgroundHydrate(current.run_id, vi.fn().mockResolvedValueOnce(older).mockResolvedValueOnce({ ...older, status: 'idle' }));
    await settlePromises();
    expect(store.getSnapshot()).toBe(before);
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.getSnapshot().messages.some(m => m.id === pending)).toBe(true);
    expect(store.getSnapshot().assistant_stream?.last_seq).toBe(3);
    expect(store.getSnapshot().pending_tool_steps).toHaveLength(1);
    store.dispose();
  });

  it.each([true, false])('reconnect racing a previous-page read checks its original anchor (still present=%s)', async (anchorPresent) => {
    const { store, sockets } = setup();
    const connection = store.connect('run_a'); await settlePromises(); sockets[0].open(); await connection;
    const history = Array.from({ length: 30 }, (_, i) => ({ ...createUserChatMessage(String(i)), id: `m${i}` }));
    const tail = { ...store.getSnapshot(), message_page: { start: 22 }, messages: history.slice(22) };
    store.replaceState(tail);
    store.reconnect(); await settlePromises(); sockets[1].open(); await settlePromises();
    // The reconnect asked for history from m22. Search opens the earlier
    // page after the socket request began and before its first snapshot.
    expect(store.prependMessagePage('run_a', 'm22', store.getSnapshot().message_page!, {
      message_page: null, messages: history.slice(0, 22),
    })).toBe(true);
    const refreshed = anchorPresent ? { ...tail, messages: history.slice(22).filter(m => m.id !== 'm25') }
      : { ...tail, messages: history.slice(24), message_page: { start: 24 } };
    sockets[1].message({ event: 'state_patch', data: { run_id: 'run_a', snapshot: true, patch: refreshed } });
    await vi.advanceTimersByTimeAsync(50);
    expect(store.getSnapshot().messages.map(m => m.id)).toEqual(
      (anchorPresent ? history.filter(m => m.id !== 'm25') : refreshed.messages).map(m => m.id),
    );
    store.dispose();
  });

  it('does not overlap slow background HTTP reads', async () => {
    const {store}=setup();
    const snapshot={...store.getSnapshot(),status:'running' as const};
    let resolve!:(state:typeof snapshot)=>void;
    const fetchState=vi.fn(()=>new Promise<typeof snapshot>(done=>{resolve=done}));
    store.scheduleBackgroundHydrate(snapshot.run_id,fetchState);
    await vi.advanceTimersByTimeAsync(9000);
    expect(fetchState).toHaveBeenCalledTimes(1);
    resolve(snapshot);await settlePromises();
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetchState).toHaveBeenCalledTimes(2);
    store.clearBackgroundHydrate();store.dispose();
  });

  it('stops polling a completed background run while preserving its snapshot for return', async () => {
    const {store,sockets}=setup();
    const remote={...store.getSnapshot(),run_id:'background',status:'idle' as const,
      messages:[{...createUserChatMessage('completed background'),id:'background-message'}]};
    const selected=store.getSnapshot();
    const fetchState=vi.fn(async()=>remote);
    store.scheduleBackgroundHydrate('background',fetchState);
    await settlePromises();
    await vi.advanceTimersByTimeAsync(9000);
    expect(fetchState).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot()).toBe(selected);
    const returning=store.connect('background');await settlePromises();sockets[0].open();await returning;
    expect(store.getSnapshot().messages.map(message=>message.id)).toEqual(['background-message']);
    store.dispose();
  });

  it('disposal clears background polling and ignores its in-flight result', async () => {
    const {store}=setup();
    const original=store.getSnapshot();
    let resolve!:(state:typeof original)=>void;
    const fetchState=vi.fn(()=>new Promise<typeof original>(done=>{resolve=done}));
    const listener=vi.fn();store.subscribe(listener);
    store.scheduleBackgroundHydrate(original.run_id,fetchState);
    store.dispose();
    resolve({...original,messages:[createUserChatMessage('late result')]});await settlePromises();
    expect(store.getSnapshot()).toBe(original);
    expect(listener).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(9000);
    expect(fetchState).toHaveBeenCalledTimes(1);
  });

  it('a replaced background poll cannot overwrite the new poll snapshot or cancel its timer', async () => {
    const {store,sockets}=setup();
    const original=store.getSnapshot();
    let resolveOld!:(state:typeof original)=>void;
    store.scheduleBackgroundHydrate('background',()=>new Promise(done=>{resolveOld=done}));
    store.clearBackgroundHydrateForRun('background');
    const latest={...original,run_id:'background',status:'running' as const,
      messages:[{...createUserChatMessage('current result'),id:'current'}]};
    const freshFetch=vi.fn(async()=>latest);
    store.scheduleBackgroundHydrate('background',freshFetch);await settlePromises();
    resolveOld({...latest,status:'idle',messages:[{...createUserChatMessage('obsolete'),id:'obsolete'}]});
    await settlePromises();
    const returning=store.connect('background');await settlePromises();sockets[0].open();await returning;
    expect(store.getSnapshot().messages.map(message=>message.id)).toEqual(['current']);
    expect(store.getSnapshot().status).toBe('running');
    await vi.advanceTimersByTimeAsync(3000);
    expect(freshFetch).toHaveBeenCalledTimes(2);
    store.clearBackgroundHydrate();store.dispose();
  });

  it('a slow HTTP snapshot cannot finish a newer active turn', async () => {
    const {store,sockets}=setup();
    const first=store.connect('run_a');await settlePromises();sockets[0].open();await first;
    const original=store.getSnapshot();
    let resolve!:(state:typeof original)=>void;
    const fetchState=vi.fn<()=>Promise<typeof original>>()
      .mockImplementationOnce(()=>new Promise(done=>{resolve=done}))
      .mockResolvedValue({...original,status:'idle',current_instruction:'new turn',
        messages:[{...createUserChatMessage('new turn completed'),id:'fresh-completion'}]});
    store.scheduleBackgroundHydrate(original.run_id,fetchState);
    sockets[0].message({event:'state_patch',data:{run_id:'run_a',patch:{status:'running',current_instruction:'new turn'}}});
    await vi.advanceTimersByTimeAsync(50);
    expect(store.getSnapshot().status).toBe('running');
    const current=store.getSnapshot();
    resolve({...original,status:'idle'});await settlePromises();
    expect(store.getSnapshot()).toBe(current);
    expect(store.getSnapshot().status).toBe('running');
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.getSnapshot().status).toBe('idle');
    expect(store.getSnapshot().messages.map(message=>message.id)).toEqual(['fresh-completion']);
    store.clearBackgroundHydrate();store.dispose();
  });

  it('same-run reconnect preserves newer socket state over a cached background snapshot', async () => {
    const {store,sockets}=setup();
    const first=store.connect('run_a');await settlePromises();sockets[0].open();await first;
    const cached={...store.getSnapshot(),status:'idle' as const};
    store.scheduleBackgroundHydrate('run_a',async()=>cached);await settlePromises();
    sockets[0].message({event:'state_patch',data:{run_id:'run_a',patch:{status:'running',current_instruction:'new turn'}}});
    await vi.advanceTimersByTimeAsync(50);
    expect(store.getSnapshot().status).toBe('running');
    const current=store.getSnapshot();
    store.reconnect();await settlePromises();sockets[1].open();await settlePromises();
    expect(store.getSnapshot()).toBe(current);
    expect(store.getSnapshot().status).toBe('running');
    store.dispose();
  });

  it('retries a failed background read and publishes the real active terminal snapshot', async () => {
    const {store}=setup();
    const active={...store.getSnapshot(),status:'running' as const};
    store.replaceState(active);
    const remote={...active,status:'idle' as const,
      messages:[{...createUserChatMessage('completed result'),id:'completed'}]};
    const fetchState=vi.fn().mockRejectedValueOnce(new Error('temporary network failure')).mockResolvedValue(remote);
    store.scheduleBackgroundHydrate(active.run_id,fetchState);await settlePromises();
    expect(store.getSnapshot().status).toBe('running');
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.getSnapshot().status).toBe('idle');
    expect(store.getSnapshot().messages.map(message=>message.id)).toEqual(['completed']);
    await vi.advanceTimersByTimeAsync(9000);
    expect(fetchState).toHaveBeenCalledTimes(2);
    store.dispose();
  });

  it.each([false, true])('rejects superseded URL resolutions without replacing the selected socket (ABA=%s)', async (returnToFirst) => {
    const urls: Array<{resolve:(url:string)=>void;reject:(error:Error)=>void}> = [];
    const sockets: FakeWebSocket[] = [];
    const store = new ClutchStateStore({
      websocketUrlResolver: () => new Promise((resolve,reject)=>urls.push({resolve,reject})),
      websocketFactory: () => { const socket=new FakeWebSocket();sockets.push(socket);return socket as unknown as WebSocket; },
      windowTarget:null, documentTarget:null, reconnectRandom:()=>0,
    });
    const first=store.connect('run_a').catch(error=>error);
    const second=store.connect('run_b').catch(error=>error);
    const selected=returnToFirst ? store.connect('run_a') : second;
    urls.at(-1)!.resolve('ws://selected');
    await settlePromises();sockets[0].open();await selected;
    urls[0].resolve('ws://obsolete');
    if(returnToFirst) urls[1].reject(new Error('obsolete resolver failed'));
    await settlePromises();
    expect(sockets).toHaveLength(1);
    expect(await first).toMatchObject({name:'AbortError'});
    if(returnToFirst) expect(await second).toMatchObject({name:'AbortError'});
    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets).toHaveLength(1);
    expect(store.connected).toBe(true);
    store.dispose();
  });

  it('disposal cancels unresolved URL work without resurrecting a socket', async () => {
    let resolveUrl!:(url:string)=>void;
    const factory=vi.fn();
    const store=new ClutchStateStore({websocketUrlResolver:()=>new Promise(resolve=>{resolveUrl=resolve}),websocketFactory:factory,windowTarget:null,documentTarget:null});
    const pending=store.connect('run_a').catch(error=>error);
    store.dispose();resolveUrl('ws://obsolete');await settlePromises();
    expect(factory).not.toHaveBeenCalled();
    expect(await pending).toMatchObject({name:'AbortError'});
  });

  it('settles an unopened socket on replacement and rejects commands crossing a selection', async () => {
    const {store,sockets}=setup();
    const first=store.connect('run_a').catch(error=>error);
    await settlePromises();
    const selected=store.connect('run_b');
    await settlePromises();sockets[1].open();await selected;
    expect(await first).toMatchObject({name:'AbortError'});
    const send=store.send({action:'human_decision',decision:'approve_once'}).catch(error=>error);
    const next=store.connect('run_c');
    await settlePromises();sockets[2].open();await next;
    expect(await send).toMatchObject({name:'AbortError'});
    expect(sockets.every(socket=>socket.send.mock.calls.length===0)).toBe(true);
    store.dispose();
  });

  it('notifies subscribers when the connection opens without replacing state', async () => {
    const { sockets, store } = setup();
    let notifications = 0;
    const unsubscribe = store.subscribe(() => { notifications += 1; });
    const connection = store.connect('run_a');
    await settlePromises();
    const beforeOpen = notifications;

    sockets[0].open();
    await connection;

    expect(store.connected).toBe(true);
    expect(notifications).toBe(beforeOpen + 1);
    unsubscribe();
    store.dispose();
  });

  it('reconnects after an unexpected close and resets backoff after open', async () => {
    const { sockets, store } = setup();
    const initial = store.connect('run_a');
    await settlePromises();
    sockets[0].open();
    await initial;

    sockets[0].drop();
    await vi.advanceTimersByTimeAsync(499);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await settlePromises();
    expect(sockets).toHaveLength(2);

    sockets[1].open();
    sockets[1].drop();
    await vi.advanceTimersByTimeAsync(500);
    await settlePromises();
    expect(sockets).toHaveLength(3);
    store.dispose();
  });

  it('retries URL resolution failures without requiring another user action', async () => {
    const sockets: FakeWebSocket[] = [];
    let resolveAttempts = 0;
    const store = new ClutchStateStore({
      websocketFactory: () => {
        const socket = new FakeWebSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
      websocketUrlResolver: async () => {
        resolveAttempts += 1;
        if (resolveAttempts === 1) throw new Error('sidecar is restarting');
        return 'ws://sidecar/ws/runs/run_a';
      },
      reconnectRandom: () => 0,
      now: () => Date.now(),
      windowTarget: null,
      documentTarget: null,
    });

    await expect(store.connect('run_a')).rejects.toThrow('sidecar is restarting');
    expect(sockets).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(500);
    await settlePromises();
    expect(sockets).toHaveLength(1);
    sockets[0].open();
    store.dispose();
  });

  it('forces a clean foreground reconnect for a silent half-open socket', async () => {
    const { sockets, store, windowTarget } = setup();
    const initial = store.connect('run_a');
    await settlePromises();
    sockets[0].open();
    await initial;
    const queuedOldClose = sockets[0].onclose;

    await vi.advanceTimersByTimeAsync(60_001);
    expect(store.getConnectionHealth()).toMatchObject({ open: true, stale: true });
    windowTarget.emit('focus');
    await settlePromises();

    expect(sockets[0].close).toHaveBeenCalledOnce();
    expect(sockets[0].onclose).toBeNull();
    expect(sockets).toHaveLength(2);
    queuedOldClose?.({ code: 1000, reason: 'queued', wasClean: true } as CloseEvent);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sockets).toHaveLength(2);
    store.dispose();
  });

  it('refreshes half-open activity from every received frame', async () => {
    const { sockets, store, windowTarget } = setup();
    const initial = store.connect('run_a');
    await settlePromises();
    sockets[0].open();
    await initial;

    await vi.advanceTimersByTimeAsync(40_000);
    sockets[0].message({ event: 'log', data: { run_id: 'run_a', message: 'still alive' } });
    await vi.advanceTimersByTimeAsync(30_001);
    expect(store.getConnectionHealth().stale).toBe(false);
    windowTarget.emit('focus');
    await settlePromises();
    expect(sockets).toHaveLength(1);
    store.dispose();
  });

  it('uses online recovery for a stale half-open socket', async () => {
    const { sockets, store, windowTarget } = setup();
    const initial = store.connect('run_a');
    await settlePromises();
    sockets[0].open();
    await initial;

    await vi.advanceTimersByTimeAsync(60_001);
    windowTarget.emit('online');
    await settlePromises();

    expect(sockets[0].close).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(2);
    store.dispose();
  });

  it('waits for a visible document before recovering a stale socket', async () => {
    const { documentTarget, sockets, store } = setup();
    const initial = store.connect('run_a');
    await settlePromises();
    sockets[0].open();
    await initial;

    await vi.advanceTimersByTimeAsync(60_001);
    documentTarget.visibilityState = 'hidden';
    documentTarget.emit('visibilitychange');
    await settlePromises();
    expect(sockets).toHaveLength(1);

    documentTarget.visibilityState = 'visible';
    documentTarget.emit('visibilitychange');
    await settlePromises();
    expect(sockets[0].close).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(2);
    store.dispose();
  });

  it('adopts the complete reconnect snapshot after history was cleared offline, then applies live patches', async () => {
    const { sockets, store } = setup();
    const original = { ...store.getSnapshot(), run_id: 'run_a', messages: [createUserChatMessage('removed')], terminal_logs: ['removed'], hybrid_executions: { old: { rawOutput: 'removed' } } };
    store.replaceState(original);
    const opened = store.connect('run_a'); await settlePromises(); sockets[0].open(); await opened;
    sockets[0].drop(); await vi.advanceTimersByTimeAsync(500); sockets[1].open();
    sockets[1].message({ event: 'state_patch', data: { run_id: 'run_a', snapshot: true,
      patch: { ...original, messages: [], terminal_logs: [], hybrid_executions: {} } } });
    sockets[1].message({ event: 'message', data: { run_id: 'run_a', message: createUserChatMessage('subsequent') } });
    await vi.advanceTimersByTimeAsync(100);
    expect(store.getSnapshot().messages.map(message => message.text)).toEqual(['subsequent']);
    expect(store.getSnapshot().terminal_logs).toEqual([]);
    expect(store.getSnapshot().hybrid_executions).toEqual({});
    store.dispose();
  });

  it.each([
    ['new text', 'current', 7, 7, false],
    ['replayed text', 'current', 5, 6, false],
    ['other turn', 'previous', 9, 6, false],
    ['current tool', 'current', 7, 7, true],
    ['replayed tool', 'current', 5, 6, true],
    ['other turn tool', 'previous', 9, 6, true],
  ] as const)('handles the first assistant delta as a delta after reconnect: %s', async (_title, turn, seq, expected, tool) => {
    const { sockets, store } = setup();
    const stream = (turn_id: string, last_seq: number) => ({turn_id, last_seq, blocks: [
      {block_id:'text',kind:'answer' as const,text:'value ' + last_seq,sealed:false,seq:0,lifecycle:'delta' as const},
    ]});
    store.replaceState({ ...store.getSnapshot(), run_id:'run_a', status:'running',
      messages:[createUserChatMessage('kept')], terminal_logs:['kept'],
      assistant_stream:stream('current',6) });
    const initial = store.connect('run_a');
    await settlePromises();
    sockets[0].open(); await initial;
    sockets[0].drop(); await vi.advanceTimersByTimeAsync(500);
    await settlePromises(); sockets[1].open();
    const previous = store.getSnapshot();
    const steps = [{id:'step', kind:'execute', tool:'Bash', status:'running', title:'command'}];
    sockets[1].message({ event:'state_patch', data:{ run_id:'run_a',
      patch:{assistant_stream:stream(turn,seq), ...(tool ? {pending_tool_steps:steps} : {})} } });
    await vi.advanceTimersByTimeAsync(100);
    const next = store.getSnapshot();
    expect(next.assistant_stream).toEqual(stream('current',expected));
    if (tool) expect(next.pending_tool_steps).toEqual(expected === seq ? steps : previous.pending_tool_steps);
    expect(next.messages).toBe(previous.messages);
    store.dispose();
  });

  it('merges the first reconnect patch with the richer local snapshot', async () => {
    const { sockets, store } = setup();
    const user = createUserChatMessage('hello');
    store.replaceState({
      ...store.getSnapshot(),
      run_id: 'run_a',
      status: 'idle',
      messages: [
        user,
        { id: 'assistant', agent: '云宝', avatar: '', time: '00:01', text: 'complete reply' },
      ],
    });
    const initial = store.connect('run_a');
    await settlePromises();
    sockets[0].open();
    await initial;
    sockets[0].drop();
    await vi.advanceTimersByTimeAsync(500);
    await settlePromises();
    sockets[1].open();

    sockets[1].message({
      event: 'state_patch',
      data: { run_id: 'run_a', patch: { run_id: 'run_a', status: 'running', messages: [user] } },
    });
    sockets[1].message({ event: 'human_required', data: { run_id: 'run_a' } });

    expect(store.getSnapshot().messages).toHaveLength(2);
    expect(store.getSnapshot().messages[1].text).toBe('complete reply');
    store.dispose();
  });
});

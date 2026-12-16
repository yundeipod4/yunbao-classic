import { afterEach, describe, expect, it, vi } from 'vitest';
import type { YunbaoRunSnapshot } from '../types';
import type { PragmaMissionRead } from './pragmaRuntimeDecoder';
import type { PragmaObservationEvent } from './pragmaRuntimeObservation';
import { createInMemoryYunbaoRuntimePort } from './inMemoryYunbaoRuntimePort';
import { createTaskRoutedYunbaoRuntimePort } from './yunbaoRuntimeComposition';
import { createEmptyYunbaoRunSnapshot } from './yunbaoRuntimePort';
import { fetchPragmaRuntimeSource } from './pragmaYunbaoRuntimePort';
import { observePragmaRuntime } from './pragmaRuntimeObservationApi';
import { messagePathEvidenceByTurn, projectChatFeedState } from '../components/chatFeedProjection';
import { resolveMessagePath } from './workspacePathLinks';

const target = { runId: 'task', executionId: 'execution', invocationId: 'member' };
function source(member = false): PragmaMissionRead {
  return {
    runId: 'task', missionId: 'mission', workspacePath: '/workspace',
    scope: member ? { kind: 'invocation', invocationId: 'member' } : { kind: 'root' },
    execution: { executionId: 'execution', rootInvocationId: 'lead', status: 'succeeded', lastAppliedSequence: 2 },
    invocations: [{ invocationId: member ? 'member' : 'lead', contextId: 'context', status: 'succeeded' }],
    histories: [{ invocationId: member ? 'member' : 'lead', contextId: 'context', messages: [
      { sequence: 2, runId: 'model-run', message: { role: 'assistant', timestamp: 1000,
        content: [{ type: 'text', text: member ? 'member evidence' : 'root result' }], stopReason: 'stop' } },
    ] }], pendingInteraction: null, issues: [],
  };
}
async function fixture(member = source(true), root = source()) {
  const read = vi.fn(async (_id: string, _signal?: AbortSignal, _cursor?: string, scope?: typeof target) => source(Boolean(scope)));
  read.mockImplementation(async (_id, _signal, _cursor, scope) => scope ? member : root);
  const watchers: Array<{ signal: AbortSignal; emit: (event: PragmaObservationEvent) => void }> = [];
  const watch = vi.fn((_id: string, signal: AbortSignal, emit: (event: PragmaObservationEvent) => void) => {
    watchers.push({ signal, emit });
    return new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  });
  const clutch = createInMemoryYunbaoRuntimePort(createEmptyYunbaoRunSnapshot('legacy'));
  const port = createTaskRoutedYunbaoRuntimePort({ clutchPort: clutch,
    readRuntimeIdentity: async () => ({ run_id: 'task', runtime: 'pragma',
      runtime_ref: { runtime: 'pragma', missionId: 'mission', workspacePath: '/workspace' } }),
    readPragmaSource: read, observePragmaSource: watch });
  await port.commands.prepareRunSwitch('task'); await port.commands.connect('task');
  return { port, read, watch, watchers };
}
afterEach(() => vi.unstubAllGlobals());

describe('read-only exact member process through the original Runtime Port', () => {
  it('inherits only earlier loaded method receipts from the same member context, without root messages or sibling evidence', async () => {
    const member = source(true), root = source();
    const old = source();
    old.execution = { ...old.execution!, executionId: 'old' };
    const receipt = { invocationId: 'old-member', contextId: 'context', sequence: 1, toolCallId: 'method',
      skillRead: { key: 'exact/research', path: '/native/1/references/workflows.md', readAt: '2026-11-11',
        declaredVersion: null, bodyCharacters: 30, source: 'registered_skill_file' as const,
        nativeRevision: { capabilityId: 'research', revision: 1, contentHash: 'original' } } };
    old.skillReferences = [receipt, { ...receipt, invocationId: 'sibling', contextId: 'other-context',
      skillRead: { ...receipt.skillRead, path: '/private-sibling/workflows.md' } }];
    const current = source();
    current.skillReferences = [{ ...receipt, invocationId: 'current-sibling',
      skillRead: { ...receipt.skillRead, path: '/current-sibling/workflows.md' } }];
    root.execution = { ...root.execution!, executionId: 'future' };
    root.skillReferences = [{ ...receipt, skillRead: { ...receipt.skillRead, path: '/future/workflows.md' } }];
    root.historyPage = { turns: [old, current, root], nextBeforeCursor: null, complete: true };
    const f = await fixture(member, root), original = f.port.getSnapshot(), seen = vi.fn();
    await f.port.openMemberProcess!(target, new AbortController().signal, seen);
    const result = seen.mock.calls[0][0] as YunbaoRunSnapshot;
    const projection = projectChatFeedState(result);
    const turn = projection.canonicalTurns.findLast(item => item.origin === 'assistant')!;
    expect(resolveMessagePath('workflows.md', '/workspace', messagePathEvidenceByTurn(projection).get(turn.turnId) ?? []))
      .toEqual({ kind: 'skill-source', path: receipt.skillRead.path,
        target: { executionId: 'old', invocationId: 'old-member', sequence: 1 } });
    expect(JSON.stringify(result)).not.toContain('root result');
    expect(JSON.stringify(result)).not.toMatch(/private-sibling|current-sibling|\/future\//);
    expect(f.port.getSnapshot()).toBe(original);
    f.port.dispose?.();
  });
  it('resolves only the accepted document actually forwarded to the selected member', async () => {
    const root = source(), member = source(true);
    const path = '.clutch/attachments/documents/' + 'a'.repeat(32) + '/compatibility.log';
    root.acceptedUsers = [{ messageId:'input', time:'2026-12-12T12:00:00Z', text:'复核', attachments:[
      {id:'a',kind:'file',name:'compatibility.log',path},
      {id:'b',kind:'file',name:'compatibility.log',path:'private-sibling/compatibility.log'},
    ] }];
    member.histories[0].messages.unshift({ sequence:1, runId:'input', message:{role:'user', timestamp:500,
      content:'# Files mentioned by the user:\n## compatibility.log: ' + path + '\n\n# My request\n打开 compatibility.log' } });
    const f = await fixture(member, root), seen = vi.fn();
    await f.port.openMemberProcess!(target, new AbortController().signal, seen);
    const result = seen.mock.calls[0][0] as YunbaoRunSnapshot;
    expect(JSON.stringify(result)).not.toContain('private-sibling');
    const facts = messagePathEvidenceByTurn(projectChatFeedState(result));
    expect(facts.size).toBeGreaterThan(1);
    for (const list of facts.values()) {
      expect(resolveMessagePath('compatibility.log','/workspace',list)).toEqual({kind:'attachment',path:'/workspace/'+path});
    }
    f.port.dispose?.();
  });
  it('reads the original call without replacing the coordinator snapshot or starting an observation for a sealed member', async () => {
    const f = await fixture(), root = f.port.getSnapshot(), seen = vi.fn();
    await f.port.openMemberProcess!(target, new AbortController().signal, seen);
    expect(f.read).toHaveBeenLastCalledWith('task', expect.any(AbortSignal), undefined, target);
    expect(seen.mock.calls[0][0].runtimeSource.scope).toEqual({ kind: 'invocation', invocationId: 'member' });
    expect(JSON.stringify(seen.mock.calls[0][0])).toContain('member evidence');
    expect(f.port.getSnapshot()).toBe(root);
    expect(f.watch).not.toHaveBeenCalled();
    f.port.dispose?.();
  });

  it('rejects a wrong task or returned invocation instead of using the current root', async () => {
    const f = await fixture(), seen = vi.fn();
    await expect(f.port.openMemberProcess!({ ...target, runId: 'other' }, new AbortController().signal, seen)).rejects.toThrow();
    f.read.mockResolvedValue(source());
    await expect(f.port.openMemberProcess!(target, new AbortController().signal, seen)).rejects.toThrow(/来源/);
    expect(seen).not.toHaveBeenCalled();
    f.port.dispose?.();
  });

  it('retains process evidence on observation failure and never changes root state or resubmits', async () => {
    const member = source(true); member.invocations[0].status = 'running';
    const f = await fixture(member), root = f.port.getSnapshot();
    const seen: YunbaoRunSnapshot[] = [], controller = new AbortController();
    f.watch.mockRejectedValueOnce(new Error('original stream lost'));
    await f.port.openMemberProcess!(target, controller.signal, value => seen.push(value));
    await vi.waitFor(() => expect(seen.at(-1)?.notices.at(-1)?.message).toContain('original stream lost'));
    expect(JSON.stringify(seen.at(-1))).toContain('member evidence');
    expect(f.port.getSnapshot()).toBe(root);
    expect(f.watch).toHaveBeenCalledTimes(1);
    expect(f.read).toHaveBeenCalledTimes(2);
    controller.abort(); f.port.dispose?.();
  });

  it('aborts hidden/switching readers and discards both delayed reads and old stream callbacks', async () => {
    const member = source(true); member.invocations[0].status = 'running';
    const f = await fixture(member), seen = vi.fn(), controller = new AbortController();
    await f.port.openMemberProcess!(target, controller.signal, seen);
    controller.abort();
    const count = seen.mock.calls.length;
    f.watchers[0].emit({ kind: 'source', value: { ...member, issues: [{ code: 'late', message: 'not visible' }] } });
    expect(seen).toHaveBeenCalledTimes(count);
    let release!: (value: PragmaMissionRead) => void;
    f.read.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const pending = f.port.openMemberProcess!(target, new AbortController().signal, seen);
    f.port.dispose?.(); release(member);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(seen).toHaveBeenCalledTimes(count);
  });

  it.each(['inactive', 'unexpected'])('retains checkpointed read-only member state without hiding %s observation failures', async kind => {
    const member = source(true);
    member.execution!.status = 'waiting'; member.invocations[0].status = 'waiting';
    // The scoped source never includes the coordinator's pending control card.
    member.pendingInteraction = null;
    const f = await fixture(member), root = f.port.getSnapshot(), seen: YunbaoRunSnapshot[] = [];
    f.watch.mockRejectedValueOnce(kind === 'inactive'
      ? Object.assign(new Error('宿主已退出'), { code: 'PRAGMA_HOST_NOT_ACTIVE', status: 409 })
      : new Error('unreadable source'));
    const controller = new AbortController();
    await f.port.openMemberProcess!(target, controller.signal, value => seen.push(value));
    await vi.waitFor(() => expect(f.watch).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(seen.at(-1)?.status).toBe('running');
    expect(seen.at(-1)?.observationDisconnected).toBe(true);
    expect(JSON.stringify(seen.at(-1))).toContain('member evidence');
    expect(seen.at(-1)?.runtimeSource?.pendingInteraction).toBeNull();
    expect(seen.at(-1)?.notices.some(notice => notice.id === 'pragma:member-observation')).toBe(kind === 'unexpected');
    expect(f.port.getSnapshot()).toBe(root);
    expect(f.read).toHaveBeenCalledTimes(2);
    controller.abort(); f.port.dispose?.();
  });

  it('puts the same invocation/execution identity on source pages and watch requests', async () => {
    const fetcher = vi.fn(async (_url: string) => new Response(JSON.stringify(source(true))));
    vi.stubGlobal('fetch', fetcher);
    await fetchPragmaRuntimeSource('task', undefined, 'cursor', target);
    let url = new URL(fetcher.mock.calls[0][0] as unknown as string, 'http://localhost');
    expect(Object.fromEntries(url.searchParams)).toEqual({ before_cursor: 'cursor', execution_id: 'execution', invocation_id: 'member' });
    fetcher.mockImplementationOnce(async () => new Response(JSON.stringify({ kind: 'done', value: { status: 'succeeded' } }) + '\n'));
    await observePragmaRuntime('task', new AbortController().signal, vi.fn(), target);
    url = new URL(fetcher.mock.calls[1][0] as unknown as string, 'http://localhost');
    expect(Object.fromEntries(url.searchParams)).toEqual({ execution_id: 'execution', invocation_id: 'member' });
  });

  it('bridges messages produced while hidden before publishing, and retries a failed bridge without losing the gap', async () => {
    const page = (sequences: number[], cursor: string | null): PragmaMissionRead => {
      const value = source(true);
      value.memberPage = { nextBeforeCursor: cursor, complete: !cursor, replayAnchors: [] };
      value.histories[0].messages = sequences.map(sequence => ({ sequence, runId: 'model-run',
        textOrdinalStart: { assistant: sequence - 1, thinking: 0 },
        message: { role: 'assistant', timestamp: sequence * 1000, content: [{ type: 'text', text: `record-${sequence}` }] } }));
      return value;
    };
    const f = await fixture(page([1, 2], null)), controller = new AbortController();
    const reader = await f.port.openMemberProcess!(target, controller.signal, vi.fn());
    controller.abort();
    let failMiddle = true;
    f.read.mockImplementation(async (_id, _signal, cursor) => {
      if (!cursor) return page([6, 7], 'before6');
      if (cursor === 'before6') return page([4, 5], 'before4');
      if (cursor === 'before4' && failMiddle) { failMiddle = false; throw new Error('middle gap unavailable'); }
      if (cursor === 'before4') return page([2, 3], 'before2');
      throw new Error(`unexpected page: ${cursor}`);
    });
    const seen = vi.fn();
    await expect(reader.resume(new AbortController().signal, seen)).rejects.toThrow('middle gap unavailable');
    expect(seen).not.toHaveBeenCalled();
    await reader.resume(new AbortController().signal, seen);
    for (let sequence = 1; sequence <= 7; sequence++) expect(JSON.stringify(seen.mock.calls[0][0])).toContain(`record-${sequence}`);
    expect(seen.mock.calls[0][0].runtimeSource.history).toMatchObject({ complete: true, nextBeforeCursor: null });
    expect(f.read.mock.calls.filter(call => call[2] === 'before6')).toHaveLength(2);
    f.port.dispose?.();
  });

  it('bridges the first watch seed before applying buffered terminal events', async () => {
    const page = (sequences: number[], cursor: string | null): PragmaMissionRead => {
      const value = source(true);
      value.invocations[0].status = 'running';
      value.memberPage = { nextBeforeCursor: cursor, complete: !cursor, replayAnchors: [] };
      value.histories[0].messages = sequences.map(sequence => ({ sequence, runId: 'model-run',
        textOrdinalStart: { assistant: sequence - 1, thinking: 0 },
        message: { role: 'assistant', timestamp: sequence * 1000, content: [{ type: 'text', text: `record-${sequence}` }] } }));
      return value;
    };
    const f = await fixture(page([1, 2], null)), controller = new AbortController(), seen = vi.fn();
    await f.port.openMemberProcess!(target, controller.signal, seen);
    let release!: (value: PragmaMissionRead) => void;
    f.read.mockImplementation(async (_id, _signal, cursor) => {
      if (cursor === 'before6') return new Promise(resolve => { release = resolve; });
      if (cursor === 'before4') return page([2, 3], 'before2');
      throw new Error(`unexpected page: ${cursor}`);
    });
    f.watchers[0].emit({ kind: 'source', value: page([6, 7], 'before6') });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const sealed = page([6, 7], 'before6'); sealed.invocations[0].status = 'succeeded';
    f.watchers[0].emit({ kind: 'source', value: sealed });
    f.watchers[0].emit({ kind: 'done', value: { status: 'succeeded' } });
    expect(seen).toHaveBeenCalledTimes(1);
    release(page([4, 5], 'before4'));
    await vi.waitFor(() => expect(seen.mock.calls.at(-1)?.[0].status).toBe('passed'));
    const final = seen.mock.calls.at(-1)![0];
    for (let sequence = 1; sequence <= 7; sequence++) expect(JSON.stringify(final)).toContain(`record-${sequence}`);
    expect(final.runtimeSource.history).toMatchObject({ complete: true, nextBeforeCursor: null });
    controller.abort(); f.port.dispose?.();
  });

  it.each(['failure', 'close'])('keeps the old snapshot when a first-seed bridge ends with %s', async ending => {
    const member = source(true); member.invocations[0].status = 'running';
    member.memberPage = { complete: true, nextBeforeCursor: null, replayAnchors: [] };
    const f = await fixture(member), seen = vi.fn(), controller = new AbortController();
    await f.port.openMemberProcess!(target, controller.signal, seen);
    let resolve!: (value: PragmaMissionRead) => void, reject!: (error: Error) => void;
    f.read.mockImplementationOnce(() => new Promise((yes, no) => { resolve = yes; reject = no; }));
    const newer = structuredClone(member);
    newer.histories[0].messages[0].sequence = 8;
    newer.histories[0].messages[0].message.content = [{ type: 'text', text: 'not yet complete range' }];
    newer.memberPage!.nextBeforeCursor = 'before8'; newer.memberPage!.complete = false;
    f.watchers[0].emit({ kind: 'source', value: newer });
    await vi.waitFor(() => expect(resolve).toBeTypeOf('function'));
    f.watchers[0].emit({ kind: 'done', value: { status: 'succeeded' } });
    if (ending === 'failure') {
      reject(new Error('original missing range unreadable'));
      await vi.waitFor(() => expect(seen.mock.calls.at(-1)?.[0].notices.at(-1)?.message).toContain('original missing range unreadable'));
      expect(seen.mock.calls.at(-1)![0].status).toBe('running');
      expect(seen.mock.calls.at(-1)![0].observationDisconnected).toBe(true);
      expect(f.watchers[0].signal.aborted).toBe(true);
    } else {
      controller.abort(); resolve(member);
      await Promise.resolve(); await Promise.resolve();
      expect(seen).toHaveBeenCalledTimes(1);
    }
    expect(JSON.stringify(seen.mock.calls.at(-1)![0])).toContain('member evidence');
    expect(JSON.stringify(seen.mock.calls.at(-1)![0])).not.toContain('not yet complete range');
    controller.abort(); f.port.dispose?.();
  });

  it('accepts a terminal source and done arriving in the microtask after first-seed catch-up', async () => {
    const member = source(true); member.invocations[0].status = 'running';
    member.memberPage = { complete: true, nextBeforeCursor: null, replayAnchors: [] };
    const f = await fixture(member), controller = new AbortController(), seen = vi.fn();
    f.watch.mockImplementationOnce(async (_id, _signal, emit) => {
      emit({ kind: 'source', value: member });
      await Promise.resolve();
      const sealed = structuredClone(member); sealed.invocations[0].status = 'succeeded';
      sealed.histories[0].messages[0].message.content = [{ type: 'text', text: 'microtask sealed result' }];
      emit({ kind: 'source', value: sealed });
      emit({ kind: 'done', value: { status: 'succeeded' } });
    });
    await f.port.openMemberProcess!(target, controller.signal, seen);
    await vi.waitFor(() => expect(seen.mock.calls.at(-1)?.[0].status).toBe('passed'));
    expect(JSON.stringify(seen.mock.calls.at(-1)![0])).toContain('microtask sealed result');
    expect(seen.mock.calls.at(-1)![0].notices).toEqual([]);
    controller.abort(); f.port.dispose?.();
  });

  it('loads earlier evidence without replacing the live seal, allows retry, and rejects a late page after closure', async () => {
    const member = source(true);
    member.invocations[0].status = 'running';
    member.histories[0].messages[0].textOrdinalStart = { assistant: 1, thinking: 0 };
    member.memberPage = { nextBeforeCursor: 'earlier', complete: false, replayAnchors: [] };
    const f = await fixture(member), controller = new AbortController(), seen: YunbaoRunSnapshot[] = [];
    const reader = await f.port.openMemberProcess!(target, controller.signal, value => seen.push(value));
    f.read.mockRejectedValueOnce(new Error('page unavailable'));
    await expect(reader.loadEarlierMessages()).rejects.toThrow('page unavailable');
    expect(seen.at(-1)?.runtimeSource?.history?.nextBeforeCursor).toBe('earlier');
    let release!: (value: PragmaMissionRead) => void;
    f.read.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const page = reader.loadEarlierMessages();
    await expect(reader.loadEarlierMessages()).rejects.toThrow(/正在读取/);
    const sealed = structuredClone(member); sealed.invocations[0].status = 'succeeded';
    sealed.invocations[0].terminalText = 'sealed member result';
    sealed.histories[0].messages[0].message.content = [{ type: 'text', text: 'sealed member result' }];
    f.watchers[0].emit({ kind: 'source', value: sealed });
    f.watchers[0].emit({ kind: 'done', value: { status: 'succeeded' } });
    const early = structuredClone(member);
    early.histories[0].messages = [{ sequence: 1, runId: 'model-run', textOrdinalStart: { assistant: 0, thinking: 0 },
      message: { role: 'assistant', timestamp: 500, content: [{ type: 'text', text: 'earlier evidence' }] } }];
    early.memberPage = { nextBeforeCursor: null, complete: true, replayAnchors: [] };
    release(early); await page;
    expect(JSON.stringify(seen.at(-1))).toContain('earlier evidence');
    expect(JSON.stringify(seen.at(-1))).toContain('sealed member result');
    expect(seen.at(-1)?.status).toBe('passed');
    expect(seen.at(-1)?.runtimeSource?.history?.nextBeforeCursor).toBeNull();
    expect(f.port.getSnapshot().runtimeSource?.scope).toEqual({ kind: 'root' });
    controller.abort();
    f.read.mockResolvedValue(sealed);
    const reopened = new AbortController(), reopenedViews: YunbaoRunSnapshot[] = [];
    await reader.resume(reopened.signal, value => reopenedViews.push(value));
    expect(JSON.stringify(reopenedViews.at(-1))).toContain('earlier evidence');
    expect(reopenedViews.at(-1)?.runtimeSource?.history?.nextBeforeCursor).toBeNull();
    expect(JSON.stringify(reopenedViews.at(-1))).toContain('sealed member result');
    f.port.dispose?.();
    expect(reopenedViews).toHaveLength(1);

    const g = await fixture(member), closing = new AbortController(), delivered = vi.fn();
    const other = await g.port.openMemberProcess!(target, closing.signal, delivered);
    g.read.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const late = other.loadEarlierMessages(), count = delivered.mock.calls.length;
    closing.abort(); release(early);
    await expect(late).rejects.toMatchObject({ name: 'AbortError' });
    expect(delivered).toHaveBeenCalledTimes(count);
    g.port.dispose?.();
  });
});

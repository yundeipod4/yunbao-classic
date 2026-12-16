import type { YunbaoMemberTarget } from '@yunbao/workstation-shared-types';
import type { YunbaoMemberProcessReader } from './yunbaoRuntimePort';
import type { YunbaoRunSnapshot } from '../types';
import type { PragmaMissionRead } from './pragmaRuntimeDecoder';
import { isPragmaHostInactive, type observePragmaRuntime } from './pragmaRuntimeObservationApi';
import { createPragmaRuntimeObservation, type PragmaObservationEvent } from './pragmaRuntimeObservation';
import { reduceYunbaoRunSnapshot } from './yunbaoRunSnapshotReducer';
import { createFrameEventBatcher } from './clutchStateEventBatcher';

/** One disposable original-source read. Uses the same decoder/reducer as the
 * coordinator, but never publishes into its snapshot or enables commands. */
export async function openPragmaMemberProcess(target: YunbaoMemberTarget,
  identity: { missionId: string; workspacePath: string }, signal: AbortSignal,
  onSnapshot: (snapshot: YunbaoRunSnapshot) => void,
  read: (runId: string, signal?: AbortSignal, beforeCursor?: string, member?: YunbaoMemberTarget) => Promise<PragmaMissionRead>,
  observe: typeof observePragmaRuntime,
  previous?: ReturnType<typeof createPragmaRuntimeObservation>): Promise<YunbaoMemberProcessReader> {
  const validate = (value: PragmaMissionRead) => {
    if (value.runId !== target.runId || value.missionId !== identity.missionId || value.workspacePath !== identity.workspacePath
      || value.execution?.executionId !== target.executionId || value.scope.kind !== 'invocation'
      || value.scope.invocationId !== target.invocationId || value.execution.rootInvocationId === target.invocationId) {
      throw new Error('成员过程来源不匹配，未改读其他调用。');
    }
  };
  signal.throwIfAborted();
  const source = await read(target.runId, signal, undefined, target);
  signal.throwIfAborted(); validate(source);
  const readBridge = async (latest: PragmaMissionRead, boundary: number, readingSignal: AbortSignal) => {
    const pages: PragmaMissionRead[] = [];
    const oldest = (value: PragmaMissionRead) => Math.min(...value.histories.flatMap(history => history.messages)
      .filter(record => record.message.role !== 'toolResult'
        && !(record.message.role === 'custom' && record.message.display === false)).map(record => record.sequence));
    let page = latest;
    // Reopening catches up only the records produced after the last loaded
    // boundary. Older history remains explicit; no state changes on a failed
    // bridge, so retry cannot silently skip its missing middle.
    while (page.memberPage?.nextBeforeCursor && oldest(page) > boundary) {
      const next = await read(target.runId, readingSignal, page.memberPage.nextBeforeCursor, target);
      readingSignal.throwIfAborted(); validate(next);
      if (oldest(next) >= oldest(page)) throw new Error('成员补读页未向原记录推进，已保留此前过程。');
      pages.push(next); page = next;
    }
    return pages;
  };
  const boundary = previous?.memberReadBoundary() ?? 0;
  const bridge = previous ? await readBridge(source, boundary, signal) : [];
  const state = previous ?? createPragmaRuntimeObservation(source);
  if (previous) {
    state.resumeMember(source);
    for (const page of bridge) state.consumeResumeHistory(page, boundary);
  }
  let snapshot = reduceYunbaoRunSnapshot(state.decode());
  let disconnected = false;
  const publish = () => {
    if (signal.aborted) return;
    const decoded = state.decode();
    const next = reduceYunbaoRunSnapshot(decoded, snapshot);
    snapshot = disconnected ? { ...next, observationDisconnected: true,
      notices: [...next.notices, ...snapshot.notices.filter(notice => notice.id === 'pragma:member-observation')],
    } : next;
    onSnapshot(snapshot);
  };
  onSnapshot(snapshot);
  const member = source.invocations.find(item => item.invocationId === target.invocationId)!;
  if (['queued', 'running', 'waiting'].includes(member.status)) {
    const watching = new AbortController();
    let terminal = false;
    let initialSeedSeen = false;
    const fail = (error: unknown) => {
      if (signal.aborted || disconnected) return;
      if (!initialSeedSeen && source.execution?.status === 'waiting' && isPragmaHostInactive(error)) {
        // A checkpointed member is read-only; its scoped source deliberately
        // excludes the root control card. Do not leave an inactive Host working.
        disconnected = true; terminal = true; publish(); watching.abort();
        return;
      }
      disconnected = true;
      snapshot = { ...snapshot, notices: [...snapshot.notices, { id: 'pragma:member-observation', severity: 'warning',
        title: '成员实时观察已断开', message: `${error instanceof Error ? error.message : String(error)} 已显示过程保留；未重发或停止任务。` }] };
      publish(); watching.abort();
    };
    const queue = createFrameEventBatcher<PragmaObservationEvent>(events => {
      if (signal.aborted || watching.signal.aborted) return;
      try {
        let changed = false;
        for (const event of events) {
          if (event.kind === 'source') validate(event.value);
          if (event.kind === 'error') throw new Error(`${event.error.code}: ${event.error.message}`);
          if (event.kind === 'done') {
            terminal = true;
            if (event.value.status === 'detached') { disconnected = true; changed = true; }
          }
          changed = state.consume(event) || changed;
        }
        if (changed) publish();
      } catch (error) { fail(error); }
    }, event => event.kind === 'output');
    let catchingUp: Promise<void> | null = null;
    const deferred: PragmaObservationEvent[] = [];
    const accept = (event: PragmaObservationEvent) => {
      if (signal.aborted || watching.signal.aborted) return;
      if (event.kind !== 'output') queue.flush();
      queue(event);
    };
    const cancel = () => { watching.abort(); queue.dispose(); deferred.length = 0; };
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    void observe(target.runId, watching.signal, event => {
      if (signal.aborted || watching.signal.aborted) return;
      if (!initialSeedSeen && event.kind === 'source') {
        initialSeedSeen = true;
        queue.flush();
        // The Host subscribes before its seed, but the preparatory GET is
        // older. Fill that one gap before applying subsequent live events.
        catchingUp = (async () => {
          validate(event.value);
          const boundary = state.memberReadBoundary() ?? 0;
          const pages = await readBridge(event.value, boundary, watching.signal);
          watching.signal.throwIfAborted();
          state.consume(event);
          for (const page of pages) state.consumeResumeHistory(page, boundary);
          publish();
          const buffered = deferred.splice(0);
          catchingUp = null;
          for (const pending of buffered) accept(pending);
        })().catch(fail).finally(() => { catchingUp = null; deferred.length = 0; });
      } else if (catchingUp) deferred.push(event);
      else accept(event);
    }, target).then(async () => {
      await catchingUp;
      queue.flush();
      if (!terminal && !signal.aborted && !watching.signal.aborted) fail(new Error('成员观察提前断开，尚未收到原终态。'));
    }).catch(error => { queue.flush(); fail(error); }).finally(() => {
      queue.dispose(); signal.removeEventListener('abort', cancel);
    });
  }
  let paging = false;
  return {
    async resume(nextSignal, nextSnapshot) {
      if (!signal.aborted) throw new Error('请先关闭原成员观察，再重新读取。');
      return openPragmaMemberProcess(target, identity, nextSignal, nextSnapshot, read, observe, state);
    },
    async loadEarlierMessages(pageSignal) {
      signal.throwIfAborted(); pageSignal?.throwIfAborted();
      const cursor = state.historyCursor();
      if (!cursor) return;
      if (paging) throw new Error('已有成员历史页正在读取。');
      paging = true;
      const controller = new AbortController();
      const cancel = () => controller.abort();
      signal.addEventListener('abort', cancel, { once: true });
      pageSignal?.addEventListener('abort', cancel, { once: true });
      try {
        const page = await read(target.runId, controller.signal, cursor, target);
        controller.signal.throwIfAborted(); validate(page);
        state.consumeHistory(page); publish();
      } finally {
        paging = false;
        signal.removeEventListener('abort', cancel); pageSignal?.removeEventListener('abort', cancel);
      }
    },
  };
}

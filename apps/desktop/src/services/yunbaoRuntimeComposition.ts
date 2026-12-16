import { clutchYunbaoRuntimePort } from './clutchYunbaoRuntimePort';
import { createPragmaYunbaoRuntimePort, fetchPragmaRuntimeSource } from './pragmaYunbaoRuntimePort';
import { fetchSessionRuntime } from './runApi';
import { observePragmaRuntime } from './pragmaRuntimeObservationApi';
import { interruptPragmaExecution, respondPragmaInteraction, steerPragmaExecution, sendPragmaContinuation, PragmaCommandRejected,
  type PragmaInterruptRequest, type PragmaRespondRequest, type PragmaSteerRequest, type PragmaContinuationRequest } from './pragmaRuntimeCommandApi';
import type { YunbaoRuntimeCommands, YunbaoRuntimePort } from './yunbaoRuntimePort';
import { readComposerDraft, updateComposerDraft } from './composerDraft';

interface TaskRuntimeDependencies {
  clutchPort?: YunbaoRuntimePort;
  readRuntimeIdentity?: typeof fetchSessionRuntime;
  readPragmaSource?: typeof fetchPragmaRuntimeSource;
  observePragmaSource?: typeof observePragmaRuntime;
  interruptPragmaExecution?: typeof interruptPragmaExecution;
  respondPragmaInteraction?: typeof respondPragmaInteraction;
  steerPragmaExecution?: typeof steerPragmaExecution;
  sendPragmaContinuation?: typeof sendPragmaContinuation;
}

/** The only default-Runtime selection point; existing tasks select their saved
 * source here, not in App, a component, a new transcript or another renderer.
 */
export function createTaskRoutedYunbaoRuntimePort(dependencies: TaskRuntimeDependencies = {}): YunbaoRuntimePort {
  const fallback = dependencies.clutchPort ?? clutchYunbaoRuntimePort;
  const readIdentity = dependencies.readRuntimeIdentity ?? fetchSessionRuntime;
  const readNative = dependencies.readPragmaSource ?? fetchPragmaRuntimeSource;
  const observeNative = dependencies.observePragmaSource ?? observePragmaRuntime;
  const interruptNative = dependencies.interruptPragmaExecution ?? interruptPragmaExecution;
  const respondNative = dependencies.respondPragmaInteraction ?? respondPragmaInteraction;
  const steerNative = dependencies.steerPragmaExecution ?? steerPragmaExecution;
  const sendNative = dependencies.sendPragmaContinuation ?? sendPragmaContinuation;
  const commandNames = Object.keys(fallback.commands) as Array<keyof YunbaoRuntimeCommands>;
  let active = fallback;
  let prepared: { runId: string; driver: YunbaoRuntimePort; controller: AbortController; release: () => void } | null = null;
  let selection = 0;
  let preparing: AbortController | null = null;
  const drafts = new Set<string>(); // Explicitly created/restored unsent drafts; never a 404 fallback.
  // Disposable transport state, not an execution store. Pending send identity
  // also lives with the public draft, so a reload only checks the old receipt.
  type StopAttempt = { request: PragmaInterruptRequest; flight?: Promise<void>; applied?: boolean };
  const stops = new Map<string, StopAttempt>();
  const stopKey = (runId: string, executionId: string, invocationId?: string) => JSON.stringify([runId, executionId, invocationId ?? null]);
  type ResponseAttempt = { runId: string; request: PragmaRespondRequest; flight?: Promise<void>; applied?: boolean };
  const responses = new Map<string, ResponseAttempt>();
  type SteerAttempt = { request: PragmaSteerRequest; flight?: Promise<PragmaSteerRequest>; applied?: boolean };
  const steers = new Map<string, SteerAttempt>();
  type SendReceipt = { request: PragmaContinuationRequest; executionId: string };
  type SendAttempt = { request: PragmaContinuationRequest; flight?: Promise<SendReceipt>; receipt?: SendReceipt };
  const sends = new Map<string, SendAttempt>();
  const pendingSend = (runId: string): SendAttempt | undefined => {
    const stored = readComposerDraft(runId).nativeContinuation;
    if (!sends.has(runId) && stored) sends.set(runId, { request: stored });
    return sends.get(runId);
  };
  const clearSend = (runId: string, requestId: string) => {
    if (sends.get(runId)?.request.requestId === requestId) sends.delete(runId);
    updateComposerDraft(runId, draft => draft.nativeContinuation?.requestId === requestId
      ? { ...draft, nativeContinuation: undefined } : draft);
  };
  const sendToNative = async (runId: string, executionId: string | undefined, prompt: string, responseMaxChars?: number,
    attachments?: PragmaContinuationRequest['attachments']): Promise<SendReceipt> => {
    const existing = pendingSend(runId);
    if (existing?.flight) return existing.flight;
    if (existing?.receipt) return existing.receipt;
    if (!existing && !executionId) throw new Error('原继续目标不可用，未创建其他任务。');
    const entry: SendAttempt = existing ?? { request: { executionId: executionId!, prompt, requestId: crypto.randomUUID(),
      ...(attachments?.length ? { attachments } : {}),
      ...(responseMaxChars === undefined ? {} : { responseMaxChars }) } };
    sends.set(runId, entry);
    if (!existing) updateComposerDraft(runId, draft => ({ ...draft, nativeContinuation: entry.request }));
    const flight = sendNative(runId, entry.request, Boolean(existing)).then(receipt => {
      entry.receipt = { request: entry.request, executionId: receipt.executionId };
      return entry.receipt;
    }).catch(error => {
      if (error instanceof PragmaCommandRejected && sends.get(runId) === entry) clearSend(runId, entry.request.requestId);
      throw error;
    }).finally(() => { entry.flight = undefined; });
    entry.flight = flight;
    return flight;
  };
  const steerToNative = async (runId: string, target: { executionId: string; turnId: string } | undefined,
    prompt: string): Promise<PragmaSteerRequest> => {
    const existing = steers.get(runId);
    if (existing?.flight) return existing.flight;
    if (existing?.applied) return existing.request;
    if (!existing && !target) throw new Error('原补充目标不可用，未新建任务或改用普通发送。');
    const entry: SteerAttempt = existing ?? { request: { ...target!, prompt, requestId: crypto.randomUUID() } };
    steers.set(runId, entry);
    const flight = steerNative(runId, entry.request, Boolean(existing)).then(() => {
      entry.applied = true;
      return entry.request;
    }).catch(error => {
      if (error instanceof PragmaCommandRejected && steers.get(runId) === entry) steers.delete(runId);
      throw error;
    }).finally(() => { entry.flight = undefined; });
    entry.flight = flight;
    return flight;
  };
  const respondToNative = (runId: string, executionId: string, interactionId: string, response: PragmaRespondRequest['response']): Promise<void> => {
    const key = JSON.stringify([runId, executionId, interactionId]);
    const existing = responses.get(key);
    if (existing?.flight) return existing.flight;
    if (existing?.applied) return Promise.resolve();
    // A lost receipt may already have answered the request. Keep its original
    // answer as well as its UUID; an edited UI draft cannot post another one.
    const entry: ResponseAttempt = existing ?? { runId, request: { executionId, interactionId, response, requestId: crypto.randomUUID() } };
    responses.set(key, entry);
    const flight = respondNative(runId, entry.request, Boolean(existing)).then(() => {
      entry.applied = true;
    }).catch(error => {
      if (error instanceof PragmaCommandRejected && responses.get(key) === entry) responses.delete(key);
      throw error;
    }).finally(() => { entry.flight = undefined; });
    entry.flight = flight;
    return flight;
  };
  const stopNative = (runId: string, executionId: string, invocationId?: string): Promise<void> => {
    const key = stopKey(runId, executionId, invocationId);
    const existing = stops.get(key);
    if (existing?.flight) return existing.flight;
    if (existing?.applied) return Promise.resolve();
    const entry: StopAttempt = existing ?? { request: { executionId, ...(invocationId ? { invocationId } : {}), requestId: crypto.randomUUID() } };
    stops.set(key, entry);
    const flight = interruptNative(runId, entry.request, Boolean(existing)).then(() => {
      entry.applied = true;
    }).catch(error => {
      if (error instanceof PragmaCommandRejected && stops.get(key) === entry) stops.delete(key);
      throw error;
    }).finally(() => { entry.flight = undefined; });
    entry.flight = flight;
    return flight;
  };
  const listeners = new Set<() => void>();
  const emit = () => {
    const snapshot = active.getSnapshot();
    const source = snapshot.runtimeSource;
    if (source?.runtime === 'pragma' && source.executionStatus
      && ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(source.executionStatus)
      && source.executionId) stops.delete(stopKey(snapshot.runId, source.executionId));
    if (source?.runtime === 'pragma') for (const [key, entry] of responses) {
      if (entry.runId === snapshot.runId && entry.request.executionId === source.executionId
        && source.pendingInteraction?.interactionId !== entry.request.interactionId) responses.delete(key);
    }
    for (const listener of listeners) listener();
  };
  let unsubscribeDriver: (() => void) | null = null;
  const observe = () => { unsubscribeDriver = active.subscribe(emit); };
  const activate = (driver: YunbaoRuntimePort) => {
    if (driver === active) return;
    unsubscribeDriver?.();
    active.dispose?.();
    active = driver;
    if (listeners.size) observe();
  };
  const resolve = async (runId: string, signal?: AbortSignal): Promise<YunbaoRuntimePort> => {
    signal?.throwIfAborted();
    if (active.id === 'pragma' && active.getSnapshot().runId === runId) return active;
    // The existing concrete driver's current identity is already Clutch.
    // Backend identity guards forbid converting that same run into a Mission.
    if (drafts.has(runId) || fallback.getSnapshot().runId === runId) return fallback;
    const identity = await readIdentity(runId, signal);
    signal?.throwIfAborted();
    if (identity.run_id !== runId) throw new Error('任务来源身份不匹配。');
    if (identity.runtime === 'clutch' && identity.runtime_ref === null) return fallback;
    if (identity.runtime !== 'pragma' || identity.runtime_ref?.runtime !== 'pragma') {
      throw new Error('任务来源无法识别，未改用默认引擎。');
    }
    return createPragmaYunbaoRuntimePort(identity, readNative, {
      createRunId: fallback.commands.createRunId, reserveMessageId: fallback.commands.reserveMessageId,
    }, commandNames, observeNative, stopNative, respondToNative, {
      submit: steerToNative,
      pending: runId => steers.has(runId),
      confirmed: (runId, requestId) => { if (steers.get(runId)?.request.requestId === requestId) steers.delete(runId); },
    }, {
      submit: sendToNative,
      pending: runId => Boolean(pendingSend(runId)),
      confirmed: clearSend,
    }, {
      submit: target => stopNative(target.runId, target.executionId, target.invocationId),
      pending: target => stops.has(stopKey(target.runId, target.executionId, target.invocationId)),
      confirmed: target => { stops.delete(stopKey(target.runId, target.executionId, target.invocationId)); },
    });
  };
  // These existing commands explicitly address a task, not the displayed one.
  const scoped = new Set<keyof YunbaoRuntimeCommands>(['selectExpert', 'compactConversation',
    'removeQueuedMessage', 'reorderQueuedMessages', 'steerQueuedMessage', 'steerComposerMessage',
    'undoLatestConversationTurn', 'clearWorkflow', 'enableWorktree', 'mergeWorktree',
    'discardWorktree', 'rewindLatestFileWrites']);
  const commands = Object.fromEntries(commandNames.map(key => [key, (...args: unknown[]) => {
    const invoke = (driver: YunbaoRuntimePort) => (driver.commands[key] as (...args: unknown[]) => unknown)(...args);
    if (scoped.has(key)) return resolve(args[0] as string).then(invoke);
    if (key === 'startWorkflow') return resolve((args[0] as { runId: string }).runId).then(invoke);
    return invoke(active);
  }])) as unknown as YunbaoRuntimeCommands;
  commands.createRunId = restoredDraftId => {
    const id = fallback.commands.createRunId(restoredDraftId);
    drafts.add(id);
    return id;
  };
  commands.reserveMessageId = fallback.commands.reserveMessageId;
  commands.readRunSnapshot = async runId => (await resolve(runId)).commands.readRunSnapshot(runId);
  commands.prepareRunSwitch = async (runId, signal) => {
    const request = ++selection;
    preparing?.abort();
    const controller = new AbortController();
    preparing = controller;
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) controller.abort();
    prepared?.release();
    prepared?.driver.dispose?.();
    prepared = null;
    try {
      const driver = await resolve(runId, controller.signal);
      const preview = await driver.commands.prepareRunSwitch(runId, controller.signal);
      controller.signal.throwIfAborted();
      if (request !== selection) throw new DOMException('Task selection superseded', 'AbortError');
      prepared = { runId, driver, controller, release: () => signal?.removeEventListener('abort', cancel) };
      return preview;
    } finally {
      if (prepared?.controller !== controller) signal?.removeEventListener('abort', cancel);
      if (preparing === controller) preparing = null;
    }
  };
  const connect = (runId: string, driver: YunbaoRuntimePort) => {
    drafts.delete(runId); // Once connected, a later revisit must use its saved identity.
    activate(driver);
    const result = driver.commands.connect(runId); // Prefetched snapshot commits synchronously with App's run ID.
    emit();
    return result;
  };
  commands.connect = runId => {
    if (prepared?.runId === runId) {
      prepared.controller.signal.throwIfAborted();
      ++selection;
      const driver = prepared.driver;
      prepared.release();
      prepared = null;
      return connect(runId, driver);
    }
    if (active.id === 'pragma' && active.getSnapshot().runId === runId) return Promise.resolve();
    const request = ++selection;
    preparing?.abort();
    prepared?.release();
    prepared?.driver.dispose?.();
    prepared = null;
    if (drafts.has(runId)) return connect(runId, fallback);
    const controller = new AbortController();
    preparing = controller;
    return resolve(runId, controller.signal).then(async driver => {
      try {
        if (driver.id === 'pragma') await driver.commands.prepareRunSwitch(runId, controller.signal);
        if (request !== selection) throw new DOMException('Task connection superseded', 'AbortError');
        return connect(runId, driver);
      } catch (error) { driver.dispose?.(); throw error; }
    }).finally(() => {
      if (preparing === controller) preparing = null;
    });
  };
  commands.scheduleBackgroundHydrate = runId => {
    if (active.getSnapshot().runId === runId) active.commands.scheduleBackgroundHydrate(runId);
  };
  return {
    id: 'task-routed', get capabilities() { return active.capabilities; }, commands,
    getSnapshot: () => active.getSnapshot(), isConnected: () => active.isConnected(),
    async openMemberProcess(target, signal, onSnapshot) {
      if (active.getSnapshot().runId !== target.runId || !active.openMemberProcess) {
        throw new Error('请在准确的原任务中打开成员过程，未借用当前对话。');
      }
      return active.openMemberProcess(target, signal, onSnapshot);
    },
    loadEarlierMessages(runId, signal) {
      if (active.getSnapshot().runId !== runId || !active.loadEarlierMessages) {
        return Promise.reject(new Error('此任务未接通原生历史分页，未改读其他任务。'));
      }
      return active.loadEarlierMessages(runId, signal);
    },
    dispose() { preparing?.abort(); prepared?.release(); prepared?.driver.dispose?.(); active.dispose?.(); unsubscribeDriver?.(); stops.clear(); responses.clear(); steers.clear(); sends.clear(); },
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) observe();
      return () => { listeners.delete(listener); if (!listeners.size) { unsubscribeDriver?.(); unsubscribeDriver = null; } };
    },
  };
}

export const yunbaoRuntimePort = createTaskRoutedYunbaoRuntimePort();

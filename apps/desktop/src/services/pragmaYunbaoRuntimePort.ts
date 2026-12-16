import type { YunbaoRunSnapshot } from '../types';
import type { YunbaoMemberTarget } from '@yunbao/workstation-shared-types';
import { decodePragmaRuntime, type PragmaMissionRead } from './pragmaRuntimeDecoder';
import type { SessionRuntimeIdentity } from './runApi';
import { sidecarFetch, sidecarHttpUrl } from './sidecarUrl';
import { reduceYunbaoRunSnapshot } from './yunbaoRunSnapshotReducer';
import { createFrameEventBatcher, type FrameEventBatcher } from './clutchStateEventBatcher';
import { createPragmaRuntimeObservation, type PragmaObservationEvent } from './pragmaRuntimeObservation';
import { observePragmaRuntime, isPragmaHostInactive } from './pragmaRuntimeObservationApi';
import { openPragmaMemberProcess } from './pragmaMemberProcess';
import { pragmaInteractionResponse, type PragmaHumanResponse } from './pragmaHumanInteraction';
import type { PragmaSteerRequest, PragmaContinuationRequest } from './pragmaRuntimeCommandApi';
import { createEmptyYunbaoRunSnapshot, guardYunbaoRuntimeCommands,
  YUNBAO_RUNTIME_CAPABILITY_IDS, type YunbaoRuntimeCapabilities,
  type YunbaoRuntimeCommands, type YunbaoRuntimePort, type YunbaoHumanDecision, type YunbaoRuntimeSendRequest,
  type YunbaoMemberProcessReader } from './yunbaoRuntimePort';

export async function fetchPragmaRuntimeSource(runId: string, signal?: AbortSignal,
  beforeCursor?: string, member?: YunbaoMemberTarget): Promise<PragmaMissionRead> {
  const params = new URLSearchParams();
  if (beforeCursor !== undefined) params.set('before_cursor', beforeCursor);
  if (member) { params.set('execution_id', member.executionId); params.set('invocation_id', member.invocationId); }
  const query = params.size ? `?${params}` : '';
  const response = await sidecarFetch(sidecarHttpUrl(`/api/runs/${encodeURIComponent(runId)}/runtime/source${query}`), { signal });
  const body = await response.json();
  if (!response.ok) throw new Error(body?.detail?.message ?? `任务来源读取失败（HTTP ${response.status}）`);
  return body as PragmaMissionRead;
}

const PRAGMA_CAPABILITIES = Object.freeze(Object.fromEntries(YUNBAO_RUNTIME_CAPABILITY_IDS
  .map(key => [key, ['sessionLifecycle', 'runtimeNotices', 'executionStop', 'memberStop', 'humanDecision', 'composerSteer', 'composerSend'].includes(key)])) as Record<keyof YunbaoRuntimeCapabilities, boolean>);

/** One bound observation driver with exact native stop. Live observation uses
 * the same reducer; no engine, durable log, anonymous send or polling. */
export function createPragmaYunbaoRuntimePort(
  identity: Extract<SessionRuntimeIdentity, { runtime: 'pragma' }>,
  readSource: typeof fetchPragmaRuntimeSource,
  identifiers: Pick<YunbaoRuntimeCommands, 'createRunId' | 'reserveMessageId'>,
  commandNames: readonly (keyof YunbaoRuntimeCommands)[],
  observeSource: typeof observePragmaRuntime = observePragmaRuntime,
  interruptExecution: (runId: string, executionId: string) => Promise<void>,
  respondInteraction: (runId: string, executionId: string, interactionId: string, response: PragmaHumanResponse) => Promise<void>,
  steer: {
    submit: (runId: string, target: { executionId: string; turnId: string } | undefined, prompt: string) => Promise<PragmaSteerRequest>;
    pending: (runId: string) => boolean;
    confirmed: (runId: string, requestId: string) => void;
  },
  send: {
    submit: (runId: string, executionId: string | undefined, prompt: string, responseMaxChars?: number,
      attachments?: PragmaContinuationRequest['attachments']) => Promise<{ request: PragmaContinuationRequest; executionId: string }>;
    pending: (runId: string) => boolean;
    confirmed: (runId: string, requestId: string) => void;
  },
  memberStop: {
    submit: (target: YunbaoMemberTarget) => Promise<void>;
    pending: (target: YunbaoMemberTarget) => boolean;
    confirmed: (target: YunbaoMemberTarget) => void;
  },
): YunbaoRuntimePort {
  let snapshot = createEmptyYunbaoRunSnapshot(identity.run_id);
  let pending: YunbaoRunSnapshot | null = null;
  const listeners = new Set<() => void>();
  let abort: AbortController | null = null;
  let batcher: FrameEventBatcher<PragmaObservationEvent> | null = null;
  let releasePreparation = () => {};
  let committed = false;
  let connected = false;
  let hostCheckpointed = false;
  let observationEnd: 'detached' | 'error' | undefined;
  const capabilities: YunbaoRuntimeCapabilities = { ...PRAGMA_CAPABILITIES,
    get composerSend() { return snapshot.runtimeSource?.executorKind !== 'flow'; },
    get composerSteer() { return snapshot.runtimeSource?.executorKind !== 'flow'; },
    get executionStop() { return !hostCheckpointed; } };
  let state: ReturnType<typeof createPragmaRuntimeObservation> | null = null;
  let pageAbort: AbortController | null = null;
  const memberReaders = new Set<AbortController>();
  let memberReadGeneration = 0;
  const emit = () => {
    const disconnected = observationEnd !== undefined && ['queued', 'running', 'waiting'].includes(snapshot.runtimeSource?.executionStatus!);
    if (Boolean(snapshot.observationDisconnected) !== disconnected) snapshot = { ...snapshot, observationDisconnected: disconnected };
    const members = snapshot.activeState.pendingSubtasks.map(card => {
      if (!card.memberTarget) return card;
      const checking = memberStop.pending(card.memberTarget);
      const available = checking || Boolean(state && !hostCheckpointed && ['queued', 'running', 'waiting'].includes(card.status)
        && ['running', 'waiting'].includes(snapshot.runtimeSource?.executionStatus!));
      return card.memberStopAvailable === available && card.memberStopPending === checking ? card
        : { ...card, memberStopAvailable: available, memberStopPending: checking };
    });
    if (members.some((card, index) => card !== snapshot.activeState.pendingSubtasks[index])) {
      snapshot = { ...snapshot, activeState: { ...snapshot.activeState, pendingSubtasks: members } };
    }
    const checking = steer.pending(identity.run_id);
    const available = capabilities.composerSteer && (checking || Boolean(connected && snapshot.runtimeSource?.steerTarget
      && !snapshot.runtimeSource.pendingInteraction && ['running', 'waiting'].includes(snapshot.runtimeSource.executionStatus!)));
    if (snapshot.chatSteerAvailable !== available || snapshot.chatSteerPending !== checking) {
      snapshot = { ...snapshot, chatSteerAvailable: available, chatSteerPending: checking };
    }
    const sendChecking = send.pending(identity.run_id);
    const sendAvailable = capabilities.composerSend && (sendChecking || Boolean(state && snapshot.runtimeSource?.executionId
      && !snapshot.runtimeSource.pendingInteraction
      && ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(snapshot.runtimeSource.executionStatus!)));
    if (snapshot.chatSendAvailable !== sendAvailable || snapshot.chatSendPending !== sendChecking) {
      snapshot = { ...snapshot, chatSendAvailable: sendAvailable, chatSendPending: sendChecking };
    }
    if (committed) for (const listener of listeners) listener();
  };
  const validate = (source: PragmaMissionRead) => {
    if (source.runId !== identity.run_id || source.missionId !== identity.runtime_ref.missionId
      || source.workspacePath !== identity.runtime_ref.workspacePath || source.scope.kind !== 'root') {
      throw new Error('原任务来源与保存身份不符，未改用其他任务或引擎。');
    }
  };
  const read = async (runId: string, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (runId !== identity.run_id) throw new Error('任务来源身份不匹配，未读取其他任务。');
    const source = await readSource(runId, signal);
    signal?.throwIfAborted();
    validate(source);
    return source;
  };
  const stopObservation = () => {
    releasePreparation();
    abort?.abort();
    pageAbort?.abort();
    batcher?.dispose();
    abort = null;
    batcher = null;
    connected = false;
  };
  const dispose = () => {
    stopObservation();
    memberReadGeneration++;
    for (const reader of memberReaders) reader.abort();
    memberReaders.clear();
    pending = null;
    state = null;
    hostCheckpointed = false;
    observationEnd = undefined;
  };
  const unsupported = () => { throw new Error('此专家任务尚未接通此操作。'); };
  const implementation = {
    ...Object.fromEntries(commandNames.map(key => [key, unsupported])),
    ...identifiers,
    async sendChatMessage(request: YunbaoRuntimeSendRequest) {
      const source = snapshot.runtimeSource;
      if (source?.executorKind === 'flow') throw new Error('Flow 不支持普通会话续做；草稿保留，请通过流程任务入口准备新执行。');
      const checking = send.pending(identity.run_id);
      if (!committed || !state || source?.scope.kind !== 'root' || (!checking && (!source.executionId
        || source.pendingInteraction || !['succeeded', 'failed', 'cancelled', 'interrupted'].includes(source.executionStatus!)))) {
        throw new Error('只有已结束的原任务可继续；未排队或创建其他任务。');
      }
      if (request.agentId || request.expertId || request.modelId) throw new Error('继续沿用原角色与模型；未更换任务配置。');
      if (request.skillInvocations?.length || request.productContext || request.preserveLifecycle) throw new Error('继续原任务可追加文字和文件，沿用原 Skill 与任务配置；当前选择保留，请移除新增 Skill 或其他上下文后重试。');
      const prompt = request.text.replaceAll('\r\n', '\n').replaceAll('\r', '\n').trim();
      if (!prompt && !checking) throw new Error('请填写本次继续或修改的要求。');
      const reading = state;
      const assertCurrent = () => { if (state !== reading) throw new Error('已切换任务；原请求回执保留，草稿未清除。'); };
      try {
        const receipt = await send.submit(identity.run_id, checking ? undefined : source.executionId, prompt, request.responseMaxChars, request.attachments);
        assertCurrent();
        const updated = await read(identity.run_id);
        assertCurrent();
        const users = updated.acceptedUsers ?? (updated.acceptedUser ? [updated.acceptedUser] : []);
        if (updated.execution?.executionId !== receipt.executionId || !users.some(user => user.messageId === receipt.request.requestId)) {
          throw new Error('原继续命令已处理，新执行与送达记录尚未确认；草稿保留，再次发送只核对原请求。');
        }
        const advance = snapshot.runtimeSource?.executionId !== receipt.executionId;
        if (advance || !connected) {
          stopObservation();
          if (advance) reading.advanceExecution(updated);
          else reading.consume({ kind: 'source', value: updated });
          snapshot = reduceYunbaoRunSnapshot(reading.decode(), snapshot);
          emit();
          try { await observeExecution(updated, reading); }
          catch (error) {
            assertCurrent();
            observationEnd = 'error';
            snapshot = { ...snapshot,
              notices: [...snapshot.notices, { id: 'pragma:observation', severity: 'warning', title: '实时观察未连接',
                message: '原任务已接收，草稿保留；再次点击只核对并打开原执行，不重发。' }] };
            throw error;
          }
        } else {
          reading.consume({ kind: 'source', value: updated });
          snapshot = reduceYunbaoRunSnapshot(reading.decode(), snapshot);
        }
        assertCurrent();
        send.confirmed(identity.run_id, receipt.request.requestId);
        // Picker IDs can change on an explicit retry; compare submitted references.
        const materials = (items: PragmaContinuationRequest['attachments']) => JSON.stringify((items ?? []).map(({ kind, name, path }) => ({ kind, name, path })));
        if ((prompt && prompt !== receipt.request.prompt) || request.responseMaxChars !== receipt.request.responseMaxChars
          || materials(request.attachments) !== materials(receipt.request.attachments)) throw new Error('上一条继续请求已确认；修改稿保留，请再次明确提交新内容。');
        return receipt.request.requestId;
      } finally { emit(); }
    },
    async steerComposerMessage(runId: string, text: string, clientMessageId: string,
      materials?: readonly unknown[], skills?: readonly string[]) {
      const source = snapshot.runtimeSource;
      if (source?.executorKind === 'flow') throw new Error('Flow 不支持普通会话补充；请回应原流程的人工请求。');
      const checking = steer.pending(identity.run_id);
      if (!committed || !state || runId !== identity.run_id || source?.scope.kind !== 'root'
        || (!checking && (!connected || !source.steerTarget || source.pendingInteraction
          || !['running', 'waiting'].includes(source.executionStatus!)))) throw new Error('原补充目标不可用；未改用其他任务、排队或普通发送。');
      if (materials?.length || skills?.length) throw new Error('运行中补充暂只支持纯文字，材料和 Skill 选择保留，未静默丢弃。');
      const prompt = text.replaceAll('\r\n', '\n').replaceAll('\r', '\n').trim();
      if (!prompt && !checking) throw new Error('请先填写补充内容。');
      const reading = state;
      try {
        const request = await steer.submit(identity.run_id, checking ? undefined : source.steerTarget, prompt);
        if (state !== reading) throw new Error('已切换任务；原补充回执保留，草稿未清除。');
        // Acceptance is not delivery: the original confirmed PromptRequest
        // must own the user bubble. Never synthesize an optimistic message.
        const updated = await read(identity.run_id);
        if (state !== reading) throw new Error('已切换任务；原补充回执保留，草稿未清除。');
        if (updated.execution?.executionId !== request.executionId
          || !updated.acceptedUsers?.some(user => user.messageId === request.requestId)) {
          throw new Error('原补充命令已处理，送达记录尚未确认；草稿保留，再次点击只核对原请求。');
        }
        reading.consume({ kind: 'source', value: updated });
        const decoded = reading.decode();
        snapshot = reduceYunbaoRunSnapshot({ ...decoded,
          notices: connected ? decoded.notices
            : [...new Map([...snapshot.notices, ...decoded.notices].map(notice => [notice.id, notice])).values()],
        }, snapshot);
        steer.confirmed(identity.run_id, request.requestId);
        if (prompt && prompt !== request.prompt) throw new Error('上一条补充已确认送达；修改稿保留，请再次明确提交新内容。');
        return { status: 'consumed', runId, clientMessageId,
          target: { turnId: request.turnId, executionId: request.executionId } };
      } finally { emit(); }
    },
    async submitHumanDecision(decision: YunbaoHumanDecision) {
      if (typeof decision === 'string') throw new Error('原人工请求需要明确目标与回应，未改为匿名或会话批准。');
      const source = snapshot.runtimeSource;
      const interaction = source?.pendingInteraction;
      if (!committed || !state || source?.scope.kind !== 'root' || !['running', 'waiting'].includes(source.executionStatus!)
        || !interaction || decision.target.runId !== identity.run_id || decision.target.executionId !== interaction.executionId
        || decision.target.interactionId !== interaction.interactionId) throw new Error('原人工请求目标已变化，未回答其他任务或轮次。');
      const reading = state;
      const response = pragmaInteractionResponse(interaction, decision.response);
      await respondInteraction(identity.run_id, interaction.executionId, interaction.interactionId, response);
      if (state !== reading || snapshot.runtimeSource?.pendingInteraction?.interactionId !== interaction.interactionId) return;
      // An applied response is neither task completion nor a synthetic answer
      // receipt. Read the original source once, through the existing owner.
      const updated = await read(identity.run_id);
      if (state !== reading || snapshot.runtimeSource?.pendingInteraction?.interactionId !== interaction.interactionId) return;
      if (updated.execution?.executionId !== interaction.executionId) throw new Error('原回应轮次已变化，请重新打开核对；未更新其他轮次。');
      if (updated.pendingInteraction?.interactionId === interaction.interactionId) throw new Error('原回应已处理，任务仍在等待同一请求；答案保留，再次提交只核对原结果。');
      reading.consume({ kind: 'source', value: updated });
      const decoded = reading.decode();
      snapshot = reduceYunbaoRunSnapshot({ ...decoded,
        notices: connected ? decoded.notices
          : [...new Map([...snapshot.notices, ...decoded.notices].map(notice => [notice.id, notice])).values()],
      }, snapshot);
      emit();
      // A host can detach before its waiting snapshot reaches the UI, even
      // while this decision is in flight. Follow the confirmed execution once.
      // Transport failures alone never trigger recovery or another response.
      if (!connected && (source.executionStatus === 'waiting' || observationEnd === 'detached')) {
        stopObservation();
        try { await observeExecution(updated, reading); }
        catch (error) {
          if (state !== reading) return;
          observationEnd = 'error';
          emit();
          throw error;
        }
      }
    },
    async stopMemberInvocation(target: YunbaoMemberTarget) {
      const source = snapshot.runtimeSource;
      const card = snapshot.activeState.pendingSubtasks.find(item => item.memberTarget?.invocationId === target.invocationId
        && item.memberTarget.executionId === target.executionId && item.memberTarget.runId === target.runId);
      if (!committed || !state || target.runId !== identity.run_id || target.executionId !== source?.executionId
        || !card?.memberStopAvailable || source.scope.kind !== 'root') {
        throw new Error('原成员调用已变化或当前不可操作，未停止其他调用或整项任务。');
      }
      const reading = state;
      try {
        await memberStop.submit(target);
        if (state !== reading) return;
        // Read original member state once, even when the root remains running.
        const updated = await read(identity.run_id);
        if (state !== reading) return;
        if (updated.execution?.executionId !== target.executionId) throw new Error('原成员轮次已变化，请返回原任务核对。');
        reading.consume({ kind: 'source', value: updated });
        const decoded = reading.decode();
        snapshot = reduceYunbaoRunSnapshot({ ...decoded,
          notices: connected ? decoded.notices
            : [...new Map([...snapshot.notices, ...decoded.notices].map(notice => [notice.id, notice])).values()],
        }, snapshot);
        const result = updated.invocations.find(item => item.invocationId === target.invocationId);
        if (!result || ['queued', 'running', 'waiting'].includes(result.status)) {
          throw new Error('停止命令已处理，尚未收到本次调用的终态；再次点击只核对原结果。');
        }
        memberStop.confirmed(target);
      } finally { emit(); }
    },
    async stopRun() {
      const source = snapshot.runtimeSource;
      if (!committed || !state || source?.runtime !== 'pragma' || source.scope.kind !== 'root'
        || !source.executionId || !['queued', 'running', 'waiting'].includes(source.executionStatus!)) {
        throw new Error('当前原任务没有活动执行，未改为停止其他任务。');
      }
      const reading = state;
      await interruptExecution(identity.run_id, source.executionId);
      // An applied operation is not terminal execution or final projection.
      // If observation has failed, this explicit action may read its original
      // result once. It never reopens a Host or starts a polling recovery loop.
      if (state !== reading || connected || !['queued', 'running', 'waiting'].includes(snapshot.runtimeSource!.executionStatus!)) return;
      const final = await read(identity.run_id);
      if (state !== reading || !['queued', 'running', 'waiting'].includes(snapshot.runtimeSource!.executionStatus!)) return;
      if (final.execution?.executionId !== source.executionId) throw new Error('原停止目标已变化，请重新打开任务核对；未停止新的执行。');
      if (['queued', 'running', 'waiting'].includes(final.execution.status)) throw new Error('停止命令已处理，尚未收到原终态；再次点击停止只核对原结果。');
      reading.consume({ kind: 'source', value: final });
      snapshot = reduceYunbaoRunSnapshot(reading.decode(), snapshot);
      emit();
    },
    readRunSnapshot: async (runId: string) => reduceYunbaoRunSnapshot(decodePragmaRuntime(await read(runId))),
    async prepareRunSwitch(runId: string, signal?: AbortSignal) {
      dispose();
      const source = await read(runId, signal);
      const observation = createPragmaRuntimeObservation(source);
      state = observation;
      pending = reduceYunbaoRunSnapshot(observation.decode());
      try { await observeExecution(source, observation, signal); }
      catch (error) { dispose(); throw error; }
      return { agentId: null, hasTerminalHistory: false };
    },
    connect(runId: string) {
      if (runId !== identity.run_id || !pending) throw new Error('请先读取准确的专家任务结果，原消息未清空。');
      snapshot = pending;
      pending = null;
      committed = true;
      releasePreparation();
      emit();
      return Promise.resolve();
    },
    scheduleBackgroundHydrate() { /* Durable explicit reads must not pretend to be live polling. */ },
    dismissRuntimeNotice(noticeId: string) {
      // Only this driver's displayed warning; never a Mission command or write.
      snapshot = { ...snapshot, notices: snapshot.notices.filter(notice => notice.id !== noticeId) };
      for (const listener of listeners) listener();
    },
  } as unknown as YunbaoRuntimeCommands;
  async function observeExecution(source: PragmaMissionRead, observation: ReturnType<typeof createPragmaRuntimeObservation>, signal?: AbortSignal) {
      if (source.execution && ['queued', 'running', 'waiting'].includes(source.execution.status)) {
        const controller = new AbortController();
        abort = controller;
        const cancel = () => controller.abort();
        signal?.addEventListener('abort', cancel, { once: true });
        releasePreparation = () => signal?.removeEventListener('abort', cancel);
        if (signal?.aborted) controller.abort();
        let seeded = false;
        let ready = false;
        let terminal = false;
        let resolveReady!: () => void;
        let rejectReady!: (error: unknown) => void;
        const preparation = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
        const failed = (error: unknown) => {
          if (abort !== controller) return;
          if (controller.signal.aborted) { rejectReady(controller.signal.reason); return; }
          connected = false;
          const message = error instanceof Error ? error.message : String(error);
          if (!ready) { rejectReady(error); return; }
          const current = committed ? snapshot : pending!;
          observationEnd = 'error';
          const next = { ...current, notices: [...current.notices, {
            id: 'pragma:observation', severity: 'warning' as const, title: '实时观察已断开',
            message: `${message} 当前进度待核实，保留断线前的记录；未重发或停止任务。`,
          }] };
          if (committed) snapshot = next; else pending = next;
          emit();
        };
        // A resumed Host can persist the next question or result between GET
        // and watch. Only an explicit idle Host or orderly detach permits one
        // read of the original Execution. A transport error never does.
        const confirmSavedState = async (inactive?: unknown) => {
          terminal = true;
          connected = false;
          const current = () => committed ? snapshot : pending!;
          const origin = current().runtimeSource!;
          const target = origin.pendingInteraction?.interactionId;
          if (!(inactive && source.execution?.status === 'waiting' && source.pendingInteraction)) {
            const saved = await read(identity.run_id, controller.signal);
            if (abort !== controller || controller.signal.aborted || state !== observation
              || current().runtimeSource?.pendingInteraction?.interactionId !== target) return;
            const waiting = saved.execution?.status === 'waiting' && saved.pendingInteraction
              && saved.pendingInteraction.executionId === origin.executionId
              && (!target || saved.pendingInteraction.interactionId === target);
            const ended = !saved.pendingInteraction && saved.execution
              && ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(saved.execution.status);
            if (saved.execution?.executionId !== origin.executionId || !(waiting || ended)) {
              if (!ready) throw inactive ?? new Error('原任务的等待状态尚未确认，请重新打开核对。');
              emit();
              return;
            }
            observation.consume({ kind: 'source', value: saved });
            const next = reduceYunbaoRunSnapshot(observation.decode(), current());
            if (committed) snapshot = next; else pending = next;
          }
          hostCheckpointed = current().runtimeSource?.executionStatus === 'waiting';
          observationEnd = undefined;
          resolveReady();
          emit();
        };
        batcher = createFrameEventBatcher(events => {
          try {
          let changed = false;
          for (const event of events) {
            if (event.kind === 'source') {
              validate(event.value);
              if (event.value.execution?.executionId !== source.execution!.executionId) throw new Error('观察 Execution 已变化，未替换当前任务。');
              seeded = true;
            }
            if (event.kind === 'error') { terminal = true; throw new Error(`${event.error.code}: ${event.error.message}`); }
            changed = observation.consume(event) || changed;
            if (event.kind === 'mission' && event.value.type === 'watch.ready') {
              if (!seeded) throw new Error('任务观察尚未提供准确来源。');
              ready = true;
              connected = true;
              observationEnd = undefined;
              hostCheckpointed = false;
            }
            if (event.kind === 'done') {
              terminal = true;
              connected = false;
              observationEnd = event.value.status === 'detached' ? 'detached' : undefined;
              if (observationEnd && (committed ? snapshot : pending)?.runtimeSource?.pendingInteraction) {
                void confirmSavedState().catch(failed);
                return;
              }
              if (!ready) throw new Error('任务观察未就绪就已结束，请重新打开核对。');
            }
          }
          if (changed) {
            const next = reduceYunbaoRunSnapshot(observation.decode(), committed ? snapshot : pending);
            if (committed) snapshot = next; else pending = next;
          }
          if (ready) resolveReady();
          if (changed || events.some(event => event.kind !== 'output')) emit();
          } catch (error) {
            failed(error);
            controller.abort();
            batcher?.dispose();
          }
        }, event => event.kind === 'output');
        const queue = batcher;
        // Observe before switching the displayed snapshot. Control frames
        // flush all earlier output and are never reordered behind rendering.
        void observeSource(identity.run_id, controller.signal, event => {
          if (controller.signal.aborted || abort !== controller) return;
          if (event.kind !== 'output') queue.flush();
          queue(event);
        }).then(() => {
          queue.flush();
          if (!terminal) throw new Error('任务观察提前断开，真实收尾尚未收到。');
        }).catch(async error => {
          queue.flush();
          if (abort !== controller || controller.signal.aborted) return;
          if (!seeded && isPragmaHostInactive(error)) {
            try { await confirmSavedState(error); }
            catch (reason) { failed(reason); }
            return;
          }
          failed(error);
          controller.abort();
        });
        const cancelled = () => rejectReady(controller.signal.reason);
        controller.signal.addEventListener('abort', cancelled, { once: true });
        try { await preparation; signal?.throwIfAborted(); }
        catch (error) { if (abort === controller) stopObservation(); throw error; }
        finally { controller.signal.removeEventListener('abort', cancelled); }
      }
  }
  return {
    id: 'pragma', capabilities,
    commands: guardYunbaoRuntimeCommands(capabilities, implementation),
    getSnapshot: () => snapshot, isConnected: () => connected && committed, dispose,
    async openMemberProcess(target, signal, onSnapshot) {
      if (!committed || target.runId !== identity.run_id) throw new Error('请在准确的原任务中打开成员过程。');
      const generation = memberReadGeneration;
      const withMemberSources = (value: YunbaoRunSnapshot): YunbaoRunSnapshot => {
        const member = value.runtimeSource, root = snapshot.runtimeSource;
        if (!member || !root || root.missionId !== member.missionId) return value;
        const order = [...new Set(snapshot.messageEnvelopes.flatMap(message =>
          message.sourceRef?.missionId === root.missionId ? [message.sourceRef.executionId] : []))];
        const before = order.indexOf(target.executionId);
        const contexts = new Set(value.messageEnvelopes.flatMap(message =>
          message.sourceRef?.invocationId === target.invocationId ? [message.sourceRef.contextId] : []));
        const prior = (root.skillReferences ?? []).filter(receipt => {
          const index = order.indexOf(receipt.executionId);
          return index >= 0 && index < before && contexts.has(receipt.contextId);
        });
        // Intersect the actual member input with the host's accepted paths.
        // Neither the coordinator's prose nor a sibling's filename is evidence.
        const inputs = value.turns.flatMap(turn => turn.blocks.flatMap(block =>
          block.kind === 'system' && 'text' in block.payload ? block.payload.text.split('\n') : []));
        const acceptedDocuments = (root.acceptedDocuments ?? []).filter(file =>
          file.executionId === target.executionId && inputs.some(line => line.startsWith('## ') && line.endsWith(': ' + file.path)));
        return { ...value, runtimeSource: { ...member, priorMemberSkillReferences: prior, acceptedDocuments } };
      };
      const attach = async (signal: AbortSignal, onSnapshot: (snapshot: YunbaoRunSnapshot) => void,
        previous?: YunbaoMemberProcessReader): Promise<YunbaoMemberProcessReader> => {
        signal.throwIfAborted();
        if (generation !== memberReadGeneration) throw new Error('原任务阅读已关闭，请重新打开准确成员。');
        const controller = new AbortController();
        memberReaders.add(controller);
        const cancel = () => controller.abort();
        const release = () => { memberReaders.delete(controller); signal.removeEventListener('abort', cancel); };
        signal.addEventListener('abort', cancel, { once: true });
        controller.signal.addEventListener('abort', release, { once: true });
        try {
          const receive = (value: YunbaoRunSnapshot) => onSnapshot(withMemberSources(value));
          const reader = previous ? await previous.resume(controller.signal, receive)
            : await openPragmaMemberProcess(target, identity.runtime_ref, controller.signal, receive, readSource, observeSource);
          return { loadEarlierMessages: reader.loadEarlierMessages,
            resume: (nextSignal, nextSnapshot) => attach(nextSignal, nextSnapshot, reader) };
        } catch (error) { controller.abort(); throw error; }
      };
      return attach(signal, onSnapshot);
    },
    async loadEarlierMessages(runId, signal) {
      if (!committed || runId !== identity.run_id || !state) throw new Error('请先打开准确的原任务。');
      const cursor = state.historyCursor();
      if (!cursor) return;
      if (pageAbort && !pageAbort.signal.aborted) throw new Error('已有历史页正在读取。');
      const controller = new AbortController();
      pageAbort = controller;
      const cancel = () => controller.abort();
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) controller.abort();
      const reading = state;
      try {
        controller.signal.throwIfAborted();
        const page = await readSource(runId, controller.signal, cursor);
        controller.signal.throwIfAborted();
        validate(page);
        reading.consumeHistory(page);
        const decoded = reading.decode();
        snapshot = reduceYunbaoRunSnapshot({ ...decoded, status: snapshot.status,
          notices: [...new Map([...snapshot.notices, ...decoded.notices].map(notice => [notice.id, notice])).values()] }, snapshot);
        emit();
      } finally {
        signal?.removeEventListener('abort', cancel);
        if (pageAbort === controller) pageAbort = null;
      }
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

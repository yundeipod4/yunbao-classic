import { describe, expect, it, vi } from 'vitest';
import { discardComposerDraft } from './composerDraft';

import { projectChatFeedState } from '../components/chatFeedProjection';
import { createInMemoryYunbaoRuntimePort } from './inMemoryYunbaoRuntimePort';
import type { PragmaMissionRead } from './pragmaRuntimeDecoder';
import type { SessionRuntimeIdentity } from './runApi';
import { fetchYunbaoRunSnapshot } from './yunbaoRunSnapshotApi';
import { createTaskRoutedYunbaoRuntimePort } from './yunbaoRuntimeComposition';
import { createEmptyYunbaoRunSnapshot } from './yunbaoRuntimePort';
import type { PragmaObservationEvent } from './pragmaRuntimeObservation';
import { PragmaCommandRejected, type PragmaRespondRequest, type PragmaSteerRequest, type PragmaContinuationRequest } from './pragmaRuntimeCommandApi';

function native(runId = 'native-a'): PragmaMissionRead {
  return {
    runId, missionId: `mission:${runId}`, workspacePath: '/exact/project', scope: { kind: 'root' },
    execution: { executionId: 'execution', rootInvocationId: 'lead', status: 'succeeded', lastAppliedSequence: 4,
      terminalText: `Result ${runId}` },
    invocations: [{ invocationId: 'lead', contextId: 'context', status: 'succeeded' }],
    histories: [{ invocationId: 'lead', contextId: 'context', messages: [
      { sequence: 1, message: { role: 'user', content: 'INTERNAL_TEAM_CONTEXT', timestamp: 1000 } },
      { sequence: 4, message: { role: 'assistant', content: [{ type: 'text', text: `Result ${runId}` }],
        stopReason: 'stop', timestamp: 2000 } },
    ] }], pendingInteraction: null, issues: [],
    acceptedUser: { messageId: 'accepted-user', text: 'Original user request', time: '2026-10-03T01:00:00.000Z' },
  };
}

function fixture() {
  discardComposerDraft('native-a');
  const clutch = createInMemoryYunbaoRuntimePort(createEmptyYunbaoRunSnapshot('legacy'));
  const readClutch = vi.spyOn(clutch.commands, 'readRunSnapshot');
  const connectClutch = vi.spyOn(clutch.commands, 'connect');
  const readIdentity = vi.fn(async (runId: string): Promise<SessionRuntimeIdentity> => runId.startsWith('native')
    ? { run_id: runId, runtime: 'pragma', runtime_ref: { runtime: 'pragma', missionId: `mission:${runId}`, workspacePath: '/exact/project' } }
    : { run_id: runId, runtime: 'clutch', runtime_ref: null });
  const readNative = vi.fn(async (runId: string) => native(runId));
  const observeNative = vi.fn(async (_runId: string, _signal: AbortSignal, _onEvent: (event: PragmaObservationEvent) => void): Promise<void> => {
    throw new Error('实时观察不可用');
  });
  const interruptNative = vi.fn(async (_runId: string, _request: { requestId: string; executionId: string }, _checkOnly: boolean): Promise<void> => {});
  const respondNative = vi.fn(async (_runId: string, _request: PragmaRespondRequest, _checkOnly: boolean): Promise<void> => {});
  const steerNative = vi.fn(async (_runId: string, _request: PragmaSteerRequest, _checkOnly: boolean): Promise<void> => {});
  const sendNative = vi.fn(async (_runId: string, _request: PragmaContinuationRequest, _checkOnly: boolean) => ({ executionId: 'next-execution' }));
  const port = createTaskRoutedYunbaoRuntimePort({ clutchPort: clutch, readRuntimeIdentity: readIdentity,
    readPragmaSource: readNative, observePragmaSource: observeNative, interruptPragmaExecution: interruptNative,
    respondPragmaInteraction: respondNative, steerPragmaExecution: steerNative, sendPragmaContinuation: sendNative });
  return { port, clutch, readClutch, connectClutch, readIdentity, readNative, observeNative, interruptNative, respondNative, steerNative, sendNative };
}

describe('per-task Runtime composition without changing the default engine', () => {
  const memberSource = (): PragmaMissionRead => ({ ...native(),
    execution: { ...native().execution!, status: 'running' },
    invocations: [{ invocationId: 'lead', contextId: 'context', status: 'running' },
      { invocationId: 'first', parentInvocationId: 'lead', contextId: 'member-context', agentId: 'agent', name: '同名专家', status: 'waiting' },
      { invocationId: 'next', parentInvocationId: 'lead', contextId: 'member-context', agentId: 'agent', name: '同名专家', status: 'queued' }],
  });
  const connectMembers = async (f: ReturnType<typeof fixture>, read: PragmaMissionRead) => {
    f.readNative.mockResolvedValue(read);
    f.observeNative.mockImplementation((_run, signal, event) => new Promise<void>(resolve => {
      event({ kind: 'source', value: read });
      event({ kind: 'mission', value: { type: 'watch.ready' } });
      signal.addEventListener('abort', () => resolve(), { once: true });
    }));
    await f.port.commands.prepareRunSwitch('native-a');
    await f.port.commands.connect('native-a');
  };
  it('stops only the selected member call and reconciles unknown receipts across A-B-A', async () => {
    const f = fixture(), read = memberSource();
    await connectMembers(f, read);
    const cards = () => f.port.getSnapshot().activeState.pendingSubtasks;
    const target = cards()[0].memberTarget!;
    expect(cards().map(card => card.memberStopAvailable)).toEqual([true, true]);
    await expect(f.port.commands.stopMemberInvocation({ ...target, runId: 'native-b' })).rejects.toThrow(/原成员/);
    await expect(f.port.commands.stopMemberInvocation({ ...target, invocationId: 'lead' })).rejects.toThrow(/原成员/);
    f.interruptNative.mockRejectedValueOnce(new Error('lost receipt'));
    await expect(f.port.commands.stopMemberInvocation(target)).rejects.toThrow('lost receipt');
    const original = f.interruptNative.mock.calls[0][1];
    expect(original).toMatchObject({ executionId: 'execution', invocationId: 'first' });
    expect(cards()[0].memberStopPending).toBe(true);
    await f.port.commands.prepareRunSwitch('legacy'); await f.port.commands.connect('legacy');
    read.invocations[1].status = 'interrupted';
    await connectMembers(f, read);
    expect(cards()[0]).toMatchObject({ status: 'stopped', memberStopPending: true, memberStopAvailable: true });
    await f.port.commands.stopMemberInvocation(target);
    expect(f.interruptNative).toHaveBeenLastCalledWith('native-a', original, true);
    expect(cards()[0]).toMatchObject({ status: 'stopped', memberStopPending: false, memberStopAvailable: false });
    expect(cards()[1]).toMatchObject({ status: 'queued', memberStopAvailable: true });
    expect(f.port.getSnapshot().runtimeSource?.executionStatus).toBe('running');
    f.port.dispose?.();
  });
  it('keeps each FIFO invocation and whole-task stop separate and discards only explicit rejection', async () => {
    const f = fixture(), read = memberSource(); await connectMembers(f, read);
    const first = f.port.getSnapshot().activeState.pendingSubtasks[0].memberTarget!;
    f.interruptNative.mockRejectedValueOnce(new PragmaCommandRejected('not active'));
    await expect(f.port.commands.stopMemberInvocation(first)).rejects.toThrow('not active');
    expect(f.port.getSnapshot().activeState.pendingSubtasks[0].memberStopPending).toBe(false);
    f.interruptNative.mockImplementation(async (_id, request) => {
      const target = (request as typeof request & { invocationId?: string }).invocationId;
      if (target) read.invocations.find(item => item.invocationId === target)!.status = 'cancelled';
    });
    await f.port.commands.stopMemberInvocation(first);
    await f.port.commands.stopMemberInvocation({ ...first, invocationId: 'next' });
    await f.port.commands.stopRun();
    expect(new Set(f.interruptNative.mock.calls.map(([, request]) => request.requestId)).size).toBe(4);
    expect(f.interruptNative.mock.calls.at(-1)![1]).not.toHaveProperty('invocationId');
    f.port.dispose?.();
  });
  it('allows an explicit exact member stop after observation loss without recovering a Host', async () => {
    const f = fixture(), read = memberSource();
    await connectMembers(f, read);
    f.observeNative.mock.calls[0][2]({ kind: 'error', error: { code: 'disconnected', message: 'Original observation lost' } });
    expect(f.port.isConnected()).toBe(false);
    const card = f.port.getSnapshot().activeState.pendingSubtasks[0];
    expect(card.memberStopAvailable).toBe(true);
    f.interruptNative.mockImplementation(async () => { read.invocations[1].status = 'interrupted'; });
    await f.port.commands.stopMemberInvocation(card.memberTarget!);
    expect(f.port.getSnapshot().activeState.pendingSubtasks[0].status).toBe('stopped');
    expect(f.port.isConnected()).toBe(false);
    expect(f.observeNative).toHaveBeenCalledTimes(1);
    expect(f.port.getSnapshot().runtimeSource?.executionStatus).toBe('running');
    expect(f.port.getSnapshot().status).toBe('running');
    expect(f.port.getSnapshot().observationDisconnected).toBe(true);
    expect(f.port.getSnapshot().notices.some(notice => notice.message.includes('Original observation lost'))).toBe(true);
    f.port.dispose?.();
  });

  const continued = (request: PragmaContinuationRequest, status: 'running' | 'succeeded' = 'running'): PragmaMissionRead => ({ ...native(),
    execution: { executionId: 'next-execution', rootInvocationId: 'next-lead', status, lastAppliedSequence: 2 },
    invocations: [{ invocationId: 'next-lead', contextId: 'context', status }],
    histories: [{ invocationId: 'next-lead', contextId: 'context', messages: [] }],
    acceptedUser: { messageId: request.requestId, text: request.prompt, time: '2026-10-08T01:00:00Z', attachments: request.attachments },
    historyPage: { turns: [{ ...native(), acceptedUsers: [native().acceptedUser!] }], nextBeforeCursor: null, complete: true },
  });
  it('preserves continuation files through lost receipts and retains a replacement with identical text', async () => {
    const f = fixture();
    await f.port.commands.connect('native-a');
    const attachment = { id: crypto.randomUUID(), kind: 'file' as const, name: 'training.log', path: '/exact/project/training.log' };
    f.sendNative.mockRejectedValueOnce(new Error('lost reply'));
    await expect(f.port.commands.sendChatMessage({ text: '核查日志', attachments: [attachment] })).rejects.toThrow('lost reply');
    const original = f.sendNative.mock.calls[0][1];
    expect(original.attachments).toEqual([attachment]);
    await f.port.commands.connect('legacy');
    await f.port.commands.connect('native-a');
    f.sendNative.mockImplementation(async () => {
      f.readNative.mockResolvedValue(continued(original, 'succeeded'));
      return { executionId: 'next-execution' };
    });
    f.observeNative.mockImplementation((_run, signal, event) => new Promise<void>(resolve => {
      event({ kind: 'source', value: continued(original, 'succeeded') });
      event({ kind: 'mission', value: { type: 'watch.ready' } });
      signal.addEventListener('abort', () => resolve(), { once: true });
    }));
    await expect(f.port.commands.sendChatMessage({ text: '核查日志', attachments: [{ ...attachment, path: '/exact/project/new.log' }] }))
      .rejects.toThrow('修改稿保留');
    expect(f.sendNative.mock.calls[1]).toEqual(['native-a', original, true]);
    expect(f.port.getSnapshot().messageEnvelopes.some(message => message.transportText === '核查日志')).toBe(true);
    f.port.dispose?.();
  });
  it.each(['succeeded', 'failed', 'cancelled', 'interrupted'] as const)('does not offer or submit expert followups for a %s Flow', async status => {
    const f = fixture();
    f.readNative.mockResolvedValue({ ...native(), executorKind: 'flow', execution: { ...native().execution!, status } });
    await f.port.commands.connect('native-a');
    expect(f.port.capabilities.composerSend).toBe(false);
    expect(f.port.capabilities.composerSteer).toBe(false);
    expect(f.port.getSnapshot().chatSendAvailable).toBe(false);
    expect(f.port.getSnapshot().chatSteerAvailable).toBe(false);
    await expect(Promise.resolve().then(() => f.port.commands.sendChatMessage({ text: 'keep draft' }))).rejects.toThrow(/composerSend/);
    await expect(Promise.resolve().then(() => f.port.commands.steerComposerMessage('native-a', 'keep draft', 'message'))).rejects.toThrow(/composerSteer/);
    expect(f.sendNative).not.toHaveBeenCalled();
    expect(f.steerNative).not.toHaveBeenCalled();
    f.port.dispose?.();
  });

  it('continues the original ended task, retains loaded history and reconnects its new execution', async () => {
    const f = fixture();
    const oldest = { ...native(), execution: { ...native().execution!, executionId: 'oldest' },
      acceptedUsers: [{ ...native().acceptedUser!, messageId: 'oldest-user', text: 'Oldest request' }] };
    f.readNative.mockResolvedValue({ ...native(), historyPage: { turns: [oldest, { ...native(), acceptedUsers: [native().acceptedUser!] }], nextBeforeCursor: null, complete: true } });
    await f.port.commands.connect('native-a');
    expect(f.port.capabilities.composerSend).toBe(true);
    expect(f.port.capabilities.conversation).toBe(false);
    expect(f.port.capabilities.queue).toBe(false);
    expect(f.port.getSnapshot().chatSendAvailable).toBe(true);
    f.sendNative.mockImplementation(async (_id, request) => {
      const next = continued(request);
      f.readNative.mockResolvedValue(next);
      f.observeNative.mockImplementation((_run, signal, event) => new Promise<void>(resolve => {
        event({ kind: 'source', value: next });
        event({ kind: 'mission', value: { type: 'watch.ready' } });
        signal.addEventListener('abort', () => resolve(), { once: true });
      }));
      return { executionId: 'next-execution' };
    });
    const id = await f.port.commands.sendChatMessage({ text: '继续原任务', optimistic: false });
    expect(f.sendNative).toHaveBeenCalledWith('native-a', { executionId: 'execution', requestId: id, prompt: '继续原任务' }, false);
    expect(f.port.getSnapshot().runtimeSource?.executionId).toBe('next-execution');
    expect(f.port.getSnapshot().messageEnvelopes.map(message => message.transportText)).toEqual(expect.arrayContaining(['Oldest request', 'Original user request', '继续原任务']));
    expect(f.port.getSnapshot().messageEnvelopes.filter(message => message.transportText === '继续原任务')).toHaveLength(1);
    expect(f.port.isConnected()).toBe(true);
    expect(f.port.getSnapshot().chatSendAvailable).toBe(false);
    await expect(f.port.commands.sendChatMessage({ text: 'do not queue' })).rejects.toThrow(/已结束/);
    f.port.dispose?.();
  });

  it('keeps unknown continuation across switching and never sends the edited draft during receipt checking', async () => {
    const f = fixture();
    await f.port.commands.connect('native-a');
    f.sendNative.mockRejectedValueOnce(new Error('lost response'));
    await expect(f.port.commands.sendChatMessage({ text: '原继续内容', responseMaxChars: 300 })).rejects.toThrow('lost response');
    const request = f.sendNative.mock.calls[0][1];
    expect(request.responseMaxChars).toBe(300);
    expect(f.port.getSnapshot().messageEnvelopes.some(message => message.transportText === '原继续内容')).toBe(false);
    expect(f.port.getSnapshot().chatSendPending).toBe(true);
    await f.port.commands.prepareRunSwitch('legacy');
    await f.port.commands.connect('legacy');
    f.readNative.mockResolvedValue(continued(request, 'succeeded'));
    await f.port.commands.prepareRunSwitch('native-a');
    await f.port.commands.connect('native-a');
    await expect(f.port.commands.sendChatMessage({ text: '修改稿', responseMaxChars: 180 })).rejects.toThrow(/修改稿保留/);
    expect(f.sendNative).toHaveBeenLastCalledWith('native-a', request, true);
    expect(f.port.getSnapshot().chatSendPending).toBe(false);
    f.port.dispose?.();
  });

  it('keeps applied receipt when observation fails and reconnects without reposting', async () => {
    const f = fixture();
    await f.port.commands.connect('native-a');
    f.sendNative.mockImplementation(async (_id, request) => {
      f.readNative.mockResolvedValue(continued(request));
      return { executionId: 'next-execution' };
    });
    await expect(f.port.commands.sendChatMessage({ text: '继续' })).rejects.toThrow('实时观察不可用');
    expect(f.port.getSnapshot().messageEnvelopes.some(message => message.transportText === '继续')).toBe(true);
    expect(f.port.getSnapshot().chatSendPending).toBe(true);
    f.readNative.mockResolvedValue(continued(f.sendNative.mock.calls[0][1], 'succeeded'));
    await expect(f.port.commands.sendChatMessage({ text: '' })).resolves.toBe(f.sendNative.mock.calls[0][1].requestId);
    expect(f.sendNative).toHaveBeenCalledTimes(1);
    f.port.dispose?.();
  });

  it('recreates the runtime from the public draft and checks only the original continuation receipt', async () => {
    const f = fixture();
    await f.port.commands.connect('native-a');
    const attachments = [{ id: crypto.randomUUID(), kind: 'file' as const, name: 'training.log', path: 'training.log' }];
    f.sendNative.mockRejectedValueOnce(new Error('lost response'));
    await expect(f.port.commands.sendChatMessage({ text: '读取日志', attachments })).rejects.toThrow('lost response');
    const original = f.sendNative.mock.calls[0][1];
    f.port.dispose?.();
    f.readNative.mockResolvedValue(continued(original, 'succeeded'));
    const restored = createTaskRoutedYunbaoRuntimePort({ clutchPort: f.clutch, readRuntimeIdentity: f.readIdentity,
      readPragmaSource: f.readNative, observePragmaSource: f.observeNative, sendPragmaContinuation: f.sendNative });
    await restored.commands.connect('native-a');
    expect(restored.getSnapshot().chatSendPending).toBe(true);
    await restored.commands.sendChatMessage({ text: '读取日志', attachments: [{ ...attachments[0], id: crypto.randomUUID() }] });
    expect(f.sendNative.mock.calls[1]).toEqual(['native-a', original, true]);
    expect(restored.getSnapshot().chatSendPending).toBe(false);
    restored.dispose?.();
  });

  it('rejects unsupported context and a late continuation cannot overwrite the next task', async () => {
    const f = fixture();
    await f.port.commands.connect('native-a');
    await expect(f.port.commands.sendChatMessage({ text: '继续', modelId: 'changed' })).rejects.toThrow(/原角色/);
    await expect(f.port.commands.sendChatMessage({ text: '继续', skillInvocations: ['other/skill'] })).rejects.toThrow(/沿用原 Skill/);
    let finish!: (receipt: { executionId: string }) => void;
    f.sendNative.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const sending = f.port.commands.sendChatMessage({ text: '继续' });
    const rejected = expect(sending).rejects.toThrow(/切换/);
    await f.port.commands.prepareRunSwitch('legacy');
    await f.port.commands.connect('legacy');
    finish({ executionId: 'next-execution' });
    await rejected;
    expect(f.port.getSnapshot().runId).toBe('legacy');
    expect(f.observeNative).not.toHaveBeenCalled();
    f.port.dispose?.();
  });
  async function openRunning(f: ReturnType<typeof fixture>, source?: PragmaMissionRead) {
    const running = source ?? { ...native(), execution: { ...native().execution!, status: 'running' as const } };
    f.readNative.mockResolvedValue(running);
    let send!: (event: PragmaObservationEvent) => void;
    f.observeNative.mockImplementation((_id, signal, onEvent) => new Promise<void>(resolve => {
      send = onEvent;
      signal.addEventListener('abort', () => resolve(), { once: true });
      onEvent({ kind: 'source', value: running });
      onEvent({ kind: 'mission', value: { type: 'watch.ready' } });
    }));
    await f.port.commands.prepareRunSwitch('native-a');
    await f.port.commands.connect('native-a');
    return { running, send };
  }

  const waiting = (): PragmaMissionRead => ({ ...native(), execution: { ...native().execution!, status: 'waiting' },
    pendingInteraction: { missionId: 'mission:native-a', executionId: 'execution', interactionId: 'question-a',
      interaction: { kind: 'question', title: '先确认', questions: [{ header: '范围', question: '处理哪些文件？',
        kind: 'single_choice', options: [{ label: '目录 A' }, { label: '目录 B' }] }] } } });
  const answer = { target: { runId: 'native-a', executionId: 'execution', interactionId: 'question-a' },
    response: { answers: { q_1: { kind: 'single' as const, optionId: 'option_1' } } } };

  const steerable = (): PragmaMissionRead => ({ ...native(), execution: { ...native().execution!, status: 'running' },
    steerTarget: { executionId: 'execution', turnId: 'exact-turn' } });
  const delivered = (source: PragmaMissionRead, request: PragmaSteerRequest): PragmaMissionRead => ({ ...source,
    acceptedUsers: [source.acceptedUser!, { messageId: request.requestId, text: request.prompt, time: '2026-10-08T01:00:00Z' }] });

  it('steers the original coordinator through its active exact target without enabling queue or ordinary send', async () => {
    const f = fixture();
    const { running } = await openRunning(f, steerable());
    const legacy = vi.spyOn(f.clutch.commands, 'steerComposerMessage');
    f.steerNative.mockImplementation(async (_id, request) => { f.readNative.mockResolvedValue(delivered(running, request)); });
    expect(f.port.capabilities.composerSteer).toBe(true);
    expect(f.port.capabilities.queue).toBe(false);
    expect(projectChatFeedState(f.port.getSnapshot()).chatSteerAvailable).toBe(true);
    await expect(f.port.commands.steerComposerMessage('native-a', '只核对目录 A', 'client-a')).resolves.toMatchObject({ status: 'consumed' });
    expect(f.steerNative).toHaveBeenCalledWith('native-a', { requestId: expect.any(String), executionId: 'execution',
      turnId: 'exact-turn', prompt: '只核对目录 A' }, false);
    expect(f.port.getSnapshot().messageEnvelopes.filter(message => message.transportText === '只核对目录 A')).toHaveLength(1);
    expect(f.port.getSnapshot().status).toBe('running');
    expect(f.readIdentity).toHaveBeenCalledTimes(1); // Reuse the committed driver, not an unprepared second Port.
    expect(legacy).not.toHaveBeenCalled();
    f.port.dispose?.();
  });

  it('retains unknown steer across A→B→A, checks original text after editing, and preserves the edited draft', async () => {
    const f = fixture();
    await openRunning(f, steerable());
    f.steerNative.mockRejectedValueOnce(new Error('lost receipt'));
    await expect(f.port.commands.steerComposerMessage('native-a', '原补充', 'client-a')).rejects.toThrow('lost receipt');
    const original = f.steerNative.mock.calls[0][1];
    await f.port.commands.prepareRunSwitch('legacy');
    await f.port.commands.connect('legacy');
    await openRunning(f, { ...steerable(), steerTarget: { executionId: 'execution', turnId: 'new-turn' } });
    f.readNative.mockResolvedValue(delivered(steerable(), original));
    await expect(f.port.commands.steerComposerMessage('native-a', '修改后的补充', 'client-b')).rejects.toThrow(/修改稿保留/);
    expect(f.steerNative.mock.calls).toEqual([['native-a', original, false], ['native-a', original, true]]);
    expect(f.port.getSnapshot().messageEnvelopes.filter(message => message.transportText === '原补充')).toHaveLength(1);
    expect(f.port.getSnapshot().messageEnvelopes.some(message => message.transportText === '修改后的补充')).toBe(false);
    f.port.dispose?.();
  });

  it('can explicitly check the original unknown steer after termination without reviving Working or posting another command', async () => {
    const f = fixture();
    await openRunning(f, steerable());
    f.steerNative.mockRejectedValueOnce(new Error('lost receipt'));
    await expect(f.port.commands.steerComposerMessage('native-a', '原补充', 'client-a')).rejects.toThrow();
    const original = f.steerNative.mock.calls[0][1];
    await f.port.commands.prepareRunSwitch('legacy');
    await f.port.commands.connect('legacy');
    f.readNative.mockResolvedValue(native());
    await f.port.commands.prepareRunSwitch('native-a');
    await f.port.commands.connect('native-a');
    expect(projectChatFeedState(f.port.getSnapshot()).chatSteerAvailable).toBe(true);
    f.readNative.mockResolvedValue(delivered(native(), original));
    await expect(f.port.commands.steerComposerMessage('native-a', '原补充', 'client-a')).resolves.toMatchObject({ status: 'consumed' });
    expect(f.steerNative.mock.calls[1]).toEqual(['native-a', original, true]);
    expect(f.port.getSnapshot().status).toBe('passed');
    expect(f.port.getSnapshot().chatSteerAvailable).toBe(false);
    f.port.dispose?.();
  });

  it('keeps original steer receipt checking available with an empty replacement draft', async () => {
    const f = fixture();
    await openRunning(f, steerable());
    f.steerNative.mockRejectedValueOnce(new Error('lost receipt'));
    await expect(f.port.commands.steerComposerMessage('native-a', '原补充', 'client-a')).rejects.toThrow();
    const original = f.steerNative.mock.calls[0][1];
    expect(projectChatFeedState(f.port.getSnapshot()).chatSteerPending).toBe(true);
    f.readNative.mockResolvedValue(delivered(steerable(), original));
    await expect(f.port.commands.steerComposerMessage('native-a', '', 'client-b')).resolves.toMatchObject({ status: 'consumed' });
    expect(f.steerNative.mock.calls).toEqual([['native-a', original, false], ['native-a', original, true]]);
    expect(projectChatFeedState(f.port.getSnapshot()).chatSteerPending).toBe(false);
    expect(f.port.getSnapshot().messageEnvelopes.filter(message => message.transportText === '原补充')).toHaveLength(1);
    f.port.dispose?.();
  });

  it('deduplicates an in-flight steer and its late receipt cannot overwrite another task', async () => {
    const f = fixture();
    await openRunning(f, steerable());
    let accept!: () => void;
    f.steerNative.mockImplementationOnce(() => new Promise(resolve => { accept = resolve; }));
    const first = f.port.commands.steerComposerMessage('native-a', '原补充', 'client-a');
    const duplicate = f.port.commands.steerComposerMessage('native-a', '原补充', 'client-a');
    await vi.waitFor(() => expect(f.steerNative).toHaveBeenCalledTimes(1));
    const original = f.steerNative.mock.calls[0][1];
    await f.port.commands.prepareRunSwitch('legacy');
    await f.port.commands.connect('legacy');
    const displayed = f.port.getSnapshot();
    const reads = f.readNative.mock.calls.length;
    accept();
    await expect(first).rejects.toThrow(/已切换任务/);
    await expect(duplicate).rejects.toThrow(/已切换任务/);
    expect(f.port.getSnapshot()).toBe(displayed);
    expect(f.readNative).toHaveBeenCalledTimes(reads);
    await openRunning(f, steerable());
    f.readNative.mockResolvedValue(delivered(steerable(), original));
    await expect(f.port.commands.steerComposerMessage('native-a', '原补充', 'client-a')).resolves.toMatchObject({ status: 'consumed' });
    expect(f.steerNative).toHaveBeenCalledTimes(1); // Applied original receipt, not another submit.
    f.port.dispose?.();
  });

  it('permits a new request only after explicit rejection; disconnected and cold targets cannot steer', async () => {
    const f = fixture();
    const { send } = await openRunning(f, steerable());
    f.steerNative.mockRejectedValueOnce(new PragmaCommandRejected('original target changed'));
    await expect(f.port.commands.steerComposerMessage('native-a', '原补充', 'client-a')).rejects.toThrow(/target changed/);
    f.steerNative.mockImplementation(async (_id, request) => { f.readNative.mockResolvedValue(delivered(steerable(), request)); });
    await expect(f.port.commands.steerComposerMessage('native-a', '改正后的补充', 'client-b')).resolves.toMatchObject({ status: 'consumed' });
    expect(f.steerNative.mock.calls[0][1].requestId).not.toBe(f.steerNative.mock.calls[1][1].requestId);
    expect(f.steerNative.mock.calls[1][2]).toBe(false);
    send({ kind: 'error', error: { code: 'EOF', message: 'disconnected' } });
    await vi.waitFor(() => expect(f.port.getSnapshot().chatSteerAvailable).toBe(false));
    await expect(f.port.commands.steerComposerMessage('native-a', '不可新发', 'client-c')).rejects.toThrow(/目标/);
    expect(f.steerNative).toHaveBeenCalledTimes(2);
    f.port.dispose?.();
    const cold = fixture();
    await cold.port.commands.prepareRunSwitch('native-a');
    await cold.port.commands.connect('native-a');
    await expect(cold.port.commands.steerComposerMessage('native-a', '不可新发', 'client')).rejects.toThrow(/目标/);
    expect(cold.steerNative).not.toHaveBeenCalled();
    cold.port.dispose?.();
  });

  it('requires a connected exact target for a new steer, never treats acceptance as a user message', async () => {
    const f = fixture();
    const { send } = await openRunning(f, steerable());
    await expect(f.port.commands.steerComposerMessage('native-a', '补充', 'client')).rejects.toThrow(/送达/);
    expect(f.port.getSnapshot().messageEnvelopes.some(message => message.transportText === '补充')).toBe(false);
    send({ kind: 'error', error: { code: 'EOF', message: 'disconnected' } });
    // Already applied but unreadable delivery may be checked, not submitted again.
    await expect(f.port.commands.steerComposerMessage('native-a', '补充', 'client')).rejects.toThrow(/送达/);
    expect(f.steerNative).toHaveBeenCalledTimes(1);
    f.port.dispose?.();
    const waitingFixture = fixture();
    await openRunning(waitingFixture, waiting());
    await expect(waitingFixture.port.commands.steerComposerMessage('native-a', '补充', 'client')).rejects.toThrow(/目标/);
    expect(waitingFixture.steerNative).not.toHaveBeenCalled();
    waitingFixture.port.dispose?.();
  });

  it.each(['team', 'flow'] as const)('responds to the exact %s question through its existing card, then resumes without inventing completion', async executorKind => {
    const f = fixture();
    const { running, send } = await openRunning(f, { ...waiting(), executorKind });
    const legacy = vi.spyOn(f.clutch.commands, 'submitHumanDecision');
    expect(f.port.capabilities.humanDecision).toBe(true);
    expect(projectChatFeedState(f.port.getSnapshot()).pendingInteraction).toMatchObject({ kind: 'question', card: { allowSkip: false } });
    f.readNative.mockResolvedValue({ ...running, execution: { ...running.execution!, status: 'running' }, pendingInteraction: null });
    await f.port.commands.submitHumanDecision(answer);
    expect(f.respondNative).toHaveBeenCalledWith('native-a', { requestId: expect.any(String), executionId: 'execution',
      interactionId: 'question-a', response: { answers: { '处理哪些文件？': '目录 A' } } }, false);
    expect(f.port.getSnapshot().status).toBe('running');
    expect(projectChatFeedState(f.port.getSnapshot()).pendingInteraction).toBeNull();
    expect(JSON.stringify(projectChatFeedState(f.port.getSnapshot()).presentationRows)).toContain('Original user request');
    expect(legacy).not.toHaveBeenCalled();
    send({ kind: 'source', value: native() });
    f.port.dispose?.();
  });

  it.each(['team', 'flow'] as const)('reopens a cold %s question without a Host, then observes only after its explicit response', async executorKind => {
    const f = fixture();
    f.readNative.mockResolvedValue({ ...waiting(), executorKind });
    f.observeNative.mockRejectedValueOnce(Object.assign(new Error('原宿主已退出'), { code: 'PRAGMA_HOST_NOT_ACTIVE', status: 409 }));
    await f.port.commands.prepareRunSwitch('native-a');
    await f.port.commands.connect('native-a');
    expect(f.port.isConnected()).toBe(false);
    expect(f.port.getSnapshot().status).toBe('awaiting_human');
    expect(f.port.capabilities.executionStop).toBe(false);
    expect(() => f.port.commands.stopRun()).toThrow(/executionStop/);
    expect(f.interruptNative).not.toHaveBeenCalled();
    expect(projectChatFeedState(f.port.getSnapshot()).pendingInteraction).toMatchObject({ kind: 'question' });
    expect(f.respondNative).not.toHaveBeenCalled();
    expect(f.port.getSnapshot().notices).not.toContainEqual(expect.objectContaining({ title: '实时观察已断开' }));
    const resumed = { ...waiting(), executorKind, execution: { ...waiting().execution!, status: 'running' as const }, pendingInteraction: null };
    f.readNative.mockResolvedValue(resumed);
    f.observeNative.mockImplementation((_run, signal, event) => new Promise<void>(resolve => {
      event({ kind: 'source', value: resumed });
      event({ kind: 'mission', value: { type: 'watch.ready' } });
      signal.addEventListener('abort', () => resolve(), { once: true });
    }));
    await f.port.commands.submitHumanDecision(answer);
    expect(f.respondNative).toHaveBeenCalledTimes(1);
    expect(f.observeNative).toHaveBeenCalledTimes(2);
    expect(f.port.isConnected()).toBe(true);
    expect(f.port.capabilities.executionStop).toBe(true);
    expect(f.port.getSnapshot().status).toBe('running');
    expect(projectChatFeedState(f.port.getSnapshot()).pendingInteraction).toBeNull();
    f.port.dispose?.();
  });

  it.each(['before', 'during'])('follows the same execution when a pending Flow detaches %s the decision', async phase => {
    const f = fixture();
    const question = { ...waiting(), executorKind: 'flow' as const,
      execution: { ...waiting().execution!, status: 'running' as const } };
    const { send } = await openRunning(f, question);
    const detach = () => send({ kind: 'done', value: { status: 'detached', observedStatus: 'detached' } });
    if (phase === 'before') detach();
    else f.respondNative.mockImplementationOnce(async () => { detach(); });
    const resumed = { ...question, pendingInteraction: null };
    f.readNative.mockResolvedValue(resumed);
    const next = { ...question, pendingInteraction: { ...question.pendingInteraction!, interactionId: 'question-b' } };
    f.observeNative.mockImplementationOnce((_run, signal, event) => new Promise<void>(resolve => {
      event({ kind: 'source', value: resumed });
      event({ kind: 'mission', value: { type: 'watch.ready' } });
      event({ kind: 'source', value: next });
      signal.addEventListener('abort', () => resolve(), { once: true });
    }));
    expect(f.observeNative).toHaveBeenCalledTimes(1);
    await f.port.commands.submitHumanDecision(answer);
    expect(f.observeNative).toHaveBeenCalledTimes(2);
    expect(f.port.isConnected()).toBe(true);
    expect(f.port.getSnapshot().runtimeSource?.pendingInteraction?.interactionId).toBe('question-b');
    await expect(f.port.commands.submitHumanDecision(answer)).rejects.toThrow(/目标已变化/);
    expect(f.respondNative).toHaveBeenCalledTimes(1);
    f.port.dispose?.();
  });

  const inactive = () => Object.assign(new Error('Host inactive'), { code: 'PRAGMA_HOST_NOT_ACTIVE', status: 409 });

  it('verifies the next saved question if its Host finishes between the source and the watch', async () => {
    const f = fixture();
    const next = { ...waiting(), pendingInteraction: { ...waiting().pendingInteraction!, interactionId: 'question-b' } };
    f.readNative.mockResolvedValueOnce(waiting())
      .mockResolvedValueOnce({ ...next, execution: { ...next.execution!, status: 'running' } })
      .mockResolvedValueOnce(next);
    f.observeNative.mockRejectedValue(inactive());
    await f.port.commands.prepareRunSwitch('native-a');
    await f.port.commands.connect('native-a');
    await f.port.commands.submitHumanDecision(answer);
    expect(f.port.getSnapshot().runtimeSource).toMatchObject({ executionStatus: 'waiting',
      pendingInteraction: { interactionId: 'question-b' } });
    expect(f.port.getSnapshot().observationDisconnected).not.toBe(true);
    expect(f.port.capabilities.executionStop).toBe(false);
    expect(f.port.isConnected()).toBe(false);
    expect(f.readNative).toHaveBeenCalledTimes(3);
    expect(f.observeNative).toHaveBeenCalledTimes(2);
    await expect(f.port.commands.submitHumanDecision(answer)).rejects.toThrow(/目标已变化/);
    expect(f.respondNative).toHaveBeenCalledTimes(1);
    f.port.dispose?.();
  });

  it('reads the sealed result when the original Host completes after answering but before the new watch', async () => {
    const f = fixture();
    f.readNative.mockResolvedValueOnce(waiting()).mockResolvedValueOnce({ ...native(),
      execution: { ...native().execution!, status: 'running' } }).mockResolvedValueOnce(native());
    f.observeNative.mockRejectedValue(inactive());
    await f.port.commands.prepareRunSwitch('native-a');
    await f.port.commands.connect('native-a');
    await f.port.commands.submitHumanDecision(answer);
    expect(f.port.getSnapshot().runtimeSource?.executionStatus).toBe('succeeded');
    expect(f.port.getSnapshot().observationDisconnected).not.toBe(true);
    expect(f.port.getSnapshot().chatSendAvailable).toBe(true);
    expect(f.respondNative).toHaveBeenCalledTimes(1);
    f.port.dispose?.();
  });

  it('ignores a late confirmation after a different session opens', async () => {
    const f = fixture();
    const { send } = await openRunning(f, { ...waiting(), execution: { ...waiting().execution!, status: 'running' } });
    let finish!: (value: PragmaMissionRead) => void;
    f.readNative.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    send({ kind: 'done', value: { status: 'detached' } });
    expect(f.readNative).toHaveBeenCalledTimes(2);
    f.readNative.mockResolvedValue(native('native-b'));
    await f.port.commands.prepareRunSwitch('native-b');
    await f.port.commands.connect('native-b');
    finish(waiting());
    await Promise.resolve();
    await Promise.resolve();
    expect(f.port.getSnapshot().runtimeSource).toMatchObject({ missionId: 'mission:native-b', executionStatus: 'succeeded' });
    expect(f.observeNative).toHaveBeenCalledTimes(1);
    expect(f.respondNative).not.toHaveBeenCalled();
    f.port.dispose?.();
  });

  it('confirms a pending decision on orderly detach without clearing a real stream failure', async () => {
    const f = fixture();
    const { send } = await openRunning(f, { ...waiting(), execution: { ...waiting().execution!, status: 'running' } });
    f.readNative.mockResolvedValue(waiting());
    send({ kind: 'done', value: { status: 'detached', observedStatus: 'detached' } });
    await vi.waitFor(() => expect(f.port.getSnapshot().runtimeSource?.executionStatus).toBe('waiting'));
    expect(f.port.getSnapshot().observationDisconnected).not.toBe(true);
    expect(f.port.capabilities.executionStop).toBe(false);
    expect(f.port.isConnected()).toBe(false);
    expect(f.observeNative).toHaveBeenCalledTimes(1);
    expect(f.respondNative).not.toHaveBeenCalled();
    f.port.dispose?.();
  });

  it.each(['other execution', 'other interaction', 'still running', 'read error'])(
    'does not certify a stale question on detach with %s', async reason => {
      const f = fixture();
      const { running, send } = await openRunning(f, { ...waiting(), execution: { ...waiting().execution!, status: 'running' } });
      if (reason === 'read error') f.readNative.mockRejectedValue(new Error('offline'));
      else if (reason === 'other execution') f.readNative.mockResolvedValue({ ...waiting(), execution: { ...waiting().execution!, executionId: 'another' } });
      else if (reason === 'other interaction') f.readNative.mockResolvedValue({ ...waiting(), pendingInteraction: {
        ...waiting().pendingInteraction!, interactionId: 'another' } });
      send({ kind: 'done', value: { status: 'detached', observedStatus: 'detached' } });
      await vi.waitFor(() => expect(f.port.getSnapshot().observationDisconnected).toBe(true));
      expect(f.port.getSnapshot().runtimeSource).toMatchObject({ executionId: running.execution!.executionId,
        pendingInteraction: { interactionId: 'question-a' } });
      expect(f.readNative).toHaveBeenCalledTimes(2);
      expect(f.respondNative).not.toHaveBeenCalled();
      f.port.dispose?.();
    },
  );

  it('publishes the accepted human decision even if reattachment fails before its first frame', async () => {
    const f = fixture();
    f.readNative.mockResolvedValue(waiting());
    f.observeNative.mockRejectedValueOnce(Object.assign(new Error('Host inactive'), { code: 'PRAGMA_HOST_NOT_ACTIVE', status: 409 }));
    await f.port.commands.prepareRunSwitch('native-a');
    await f.port.commands.connect('native-a');
    f.readNative.mockResolvedValue({ ...waiting(), execution: { ...waiting().execution!, status: 'running' }, pendingInteraction: null });
    f.observeNative.mockRejectedValueOnce(new Error('Stream closed'));
    await expect(f.port.commands.submitHumanDecision(answer)).rejects.toThrow('Stream closed');
    expect(f.port.getSnapshot().observationDisconnected).toBe(true);
    expect(projectChatFeedState(f.port.getSnapshot()).pendingInteraction).toBeNull();
    await expect(f.port.commands.submitHumanDecision(answer)).rejects.toThrow(/目标已变化/);
    expect(f.respondNative).toHaveBeenCalledTimes(1);
    f.port.dispose?.();
  });

  it('does not hide an unknown transport failure as a saved human checkpoint', async () => {
    const f = fixture();
    f.readNative.mockResolvedValue(waiting());
    await expect(f.port.commands.prepareRunSwitch('native-a')).rejects.toThrow('实时观察不可用');
    expect(f.respondNative).not.toHaveBeenCalled();
    f.port.dispose?.();
  });

  it('retains the exact unanswered question on observation loss instead of hiding it as idle', async () => {
    const f = fixture();
    const { running, send } = await openRunning(f, { ...waiting(), execution: { ...waiting().execution!, status: 'running' } });
    send({ kind: 'error', error: { code: 'disconnected', message: '原观察断开' } });
    expect(f.port.isConnected()).toBe(false);
    expect(f.port.getSnapshot().status).toBe('awaiting_human');
    expect(projectChatFeedState(f.port.getSnapshot()).pendingInteraction).toMatchObject({ kind: 'question' });
    f.readNative.mockResolvedValue({ ...running, pendingInteraction: null });
    await f.port.commands.submitHumanDecision(answer);
    expect(f.respondNative).toHaveBeenCalledTimes(1);
    expect(f.observeNative).toHaveBeenCalledTimes(1); // No automatic reattachment or recovery.
    expect(f.port.getSnapshot().status).toBe('running');
    expect(f.port.getSnapshot().observationDisconnected).toBe(true);
    expect(f.port.getSnapshot().runtimeSource?.executionStatus).toBe('running');
    expect(f.port.getSnapshot().notices).toContainEqual(expect.objectContaining({ title: '实时观察已断开' }));
    f.port.dispose?.();
  });

  it('rejects stale task/Execution/interaction and anonymous approval without entering any host or fallback', async () => {
    const f = fixture();
    await openRunning(f, waiting());
    for (const target of [{ ...answer.target, runId: 'native-b' }, { ...answer.target, executionId: 'other' },
      { ...answer.target, interactionId: 'other' }]) await expect(f.port.commands.submitHumanDecision({ ...answer, target })).rejects.toThrow(/目标/);
    await expect(f.port.commands.submitHumanDecision('approve_session')).rejects.toThrow(/明确目标/);
    expect(f.respondNative).not.toHaveBeenCalled();
    f.port.dispose?.();
  });

  it('retains an unknown answer across A→B→A and only reads its exact original operation', async () => {
    const f = fixture();
    await openRunning(f, waiting());
    f.respondNative.mockRejectedValueOnce(new Error('Unknown response'));
    await expect(f.port.commands.submitHumanDecision(answer)).rejects.toThrow('Unknown response');
    const original = f.respondNative.mock.calls[0][1];
    await f.port.commands.prepareRunSwitch('legacy');
    await f.port.commands.connect('legacy');
    await openRunning(f, waiting());
    f.readNative.mockResolvedValue({ ...waiting(), execution: { ...waiting().execution!, status: 'running' }, pendingInteraction: null });
    await f.port.commands.submitHumanDecision({ ...answer, response: { answers: { q_1: { kind: 'single', optionId: 'option_2' } } } });
    expect(f.respondNative.mock.calls).toEqual([['native-a', original, false], ['native-a', original, true]]);
    expect(original.response).toEqual({ answers: { '处理哪些文件？': '目录 A' } });
    f.port.dispose?.();
  });

  it('deduplicates a response in flight and never clears a newer task after its late receipt', async () => {
    const f = fixture();
    await openRunning(f, waiting());
    let accept!: () => void;
    f.respondNative.mockImplementationOnce(() => new Promise(resolve => { accept = resolve; }));
    const first = f.port.commands.submitHumanDecision(answer);
    const duplicate = f.port.commands.submitHumanDecision(answer);
    expect(f.respondNative).toHaveBeenCalledTimes(1);
    await f.port.commands.prepareRunSwitch('legacy');
    await f.port.commands.connect('legacy');
    const displayed = f.port.getSnapshot();
    const reads = f.readNative.mock.calls.length;
    accept();
    await Promise.all([first, duplicate]);
    expect(f.port.getSnapshot()).toBe(displayed);
    expect(f.readNative).toHaveBeenCalledTimes(reads);
    f.port.dispose?.();
  });

  it('keeps applied-but-still-waiting explicit and reconciles without posting another response', async () => {
    const f = fixture();
    await openRunning(f, waiting());
    await expect(f.port.commands.submitHumanDecision(answer)).rejects.toThrow(/仍在等待/);
    expect(projectChatFeedState(f.port.getSnapshot()).pendingInteraction).toMatchObject({ kind: 'question' });
    f.readNative.mockResolvedValue({ ...waiting(), pendingInteraction: null, execution: { ...waiting().execution!, status: 'running' } });
    await f.port.commands.submitHumanDecision(answer);
    expect(f.respondNative).toHaveBeenCalledTimes(1);
    expect(f.port.getSnapshot().status).toBe('running');
    f.port.dispose?.();
  });

  it('allows correction after an explicit native rejection, not an unknown receipt', async () => {
    const f = fixture();
    await openRunning(f, waiting());
    f.respondNative.mockRejectedValueOnce(new PragmaCommandRejected('not pending'));
    await expect(f.port.commands.submitHumanDecision(answer)).rejects.toThrow('not pending');
    f.readNative.mockResolvedValue({ ...waiting(), pendingInteraction: null, execution: { ...waiting().execution!, status: 'running' } });
    await f.port.commands.submitHumanDecision(answer);
    expect(f.respondNative.mock.calls[0][1].requestId).not.toBe(f.respondNative.mock.calls[1][1].requestId);
    expect(f.respondNative.mock.calls.map(call => call[2])).toEqual([false, false]);
    f.port.dispose?.();
  });

  it('stops only the exact current native execution and waits for its original terminal fact', async () => {
    const f = fixture();
    const { running, send } = await openRunning(f);
    const stopLegacy = vi.spyOn(f.clutch.commands, 'stopRun');
    let accept!: () => void;
    f.interruptNative.mockImplementationOnce(() => new Promise(resolve => { accept = resolve; }));
    expect(f.port.capabilities.executionStop).toBe(true);
    expect(f.port.capabilities.conversation).toBe(false);
    const first = f.port.commands.stopRun();
    const duplicate = f.port.commands.stopRun();
    expect(f.interruptNative).toHaveBeenCalledTimes(1);
    expect(f.interruptNative).toHaveBeenCalledWith('native-a', { requestId: expect.any(String), executionId: 'execution' }, false);
    accept();
    await Promise.all([first, duplicate]);
    expect(f.port.getSnapshot().status).toBe('running');
    await f.port.commands.stopRun(); // Applied is not yet the final execution fact.
    expect(f.interruptNative).toHaveBeenCalledTimes(1);
    await expect(f.port.commands.sendChatMessage({ text: 'do not queue' })).rejects.toThrow(/已结束/);
    await expect(f.port.commands.submitHumanDecision('approve')).rejects.toThrow(/明确目标/);
    send({ kind: 'source', value: { ...running, execution: { ...running.execution!, status: 'cancelled' } } });
    send({ kind: 'done', value: { status: 'completed', observedStatus: 'cancelled' } });
    expect(f.port.getSnapshot().status).toBe('idle');
    await expect(f.port.commands.stopRun()).rejects.toThrow(/没有活动/);
    expect(stopLegacy).not.toHaveBeenCalled();
    f.port.dispose?.();
  });

  it('reconciles an unknown stop with the same request after A→B→A, without posting or falling back', async () => {
    const f = fixture();
    await openRunning(f);
    const stopLegacy = vi.spyOn(f.clutch.commands, 'stopRun');
    f.interruptNative.mockRejectedValueOnce(new Error('Original receipt not confirmed'));
    await expect(f.port.commands.stopRun()).rejects.toThrow(/not confirmed/);
    const request = f.interruptNative.mock.calls[0][1];
    await f.port.commands.prepareRunSwitch('legacy');
    await f.port.commands.connect('legacy');
    await openRunning(f);
    await f.port.commands.stopRun();
    expect(f.interruptNative.mock.calls).toEqual([
      ['native-a', request, false], ['native-a', request, true],
    ]);
    expect(f.port.getSnapshot().status).toBe('running');
    expect(stopLegacy).not.toHaveBeenCalled();
    f.port.dispose?.();
  });

  it('detaches an observation without ending its execution', async () => {
    const f = fixture();
    const { send } = await openRunning(f);
    send({ kind: 'done', value: { status: 'detached', observedStatus: 'detached' } });
    expect(f.port.isConnected()).toBe(false);
    expect(f.port.getSnapshot()).toMatchObject({ status: 'running', observationDisconnected: true, chatSteerAvailable: false });
    f.port.dispose?.();
  });

  it('can stop after observation disconnects and explicitly read the original final result without reposting', async () => {
    const f = fixture();
    const { running, send } = await openRunning(f);
    send({ kind: 'error', error: { code: 'original-disconnect', message: 'Observation lost' } });
    expect(f.port.getSnapshot().status).toBe('running');
    expect(f.port.getSnapshot().observationDisconnected).toBe(true);
    expect(f.port.getSnapshot().runtimeSource?.executionStatus).toBe('running');
    await expect(f.port.commands.stopRun()).rejects.toThrow(/尚未收到原终态/);
    const cancelled = { ...running, execution: { ...running.execution!, status: 'cancelled' as const } };
    f.readNative.mockResolvedValueOnce(cancelled);
    await f.port.commands.stopRun();
    expect(f.port.getSnapshot().runtimeSource?.executionStatus).toBe('cancelled');
    expect(f.interruptNative).toHaveBeenCalledTimes(1);
    f.port.dispose?.();
  });

  it('loads earlier executions through the active Port without another driver or a task command', async () => {
    const { port, readNative, readIdentity, clutch } = fixture();
    const current = native();
    current.historyPage = { turns: [current], nextBeforeCursor: 'before-latest', complete: true };
    readNative.mockResolvedValueOnce(current);
    await port.commands.prepareRunSwitch('native-a');
    await port.commands.connect('native-a');
    const older = { ...native(), execution: { ...native().execution!, executionId: 'older', status: 'failed' as const },
      acceptedUsers: [{ messageId: 'older-user', text: 'Earlier request', time: '2026-10-01T01:00:00Z' }] };
    readNative.mockResolvedValueOnce({ ...current, execution: { ...current.execution!, status: 'running' },
      historyPage: { turns: [older], nextBeforeCursor: null, complete: true } });
    const stop = vi.spyOn(clutch.commands, 'stopRun');
    await port.loadEarlierMessages!('native-a');
    expect(readNative).toHaveBeenLastCalledWith('native-a', expect.any(AbortSignal), 'before-latest');
    expect(readIdentity).toHaveBeenCalledTimes(1);
    expect(port.getSnapshot().status).toBe('passed');
    expect(port.getSnapshot().messageEnvelopes.filter(message => message.messageId === 'older-user')).toHaveLength(1);
    expect(stop).not.toHaveBeenCalled();
    await expect(port.loadEarlierMessages!('native-b')).rejects.toThrow(/其他任务/);
  });

  it('failed, duplicate and late cancelled page reads cannot erase messages or overwrite the next task', async () => {
    const { port, readNative } = fixture();
    const current = native();
    current.historyPage = { turns: [current], nextBeforeCursor: 'before-latest', complete: true };
    readNative.mockResolvedValueOnce(current);
    await port.commands.prepareRunSwitch('native-a');
    await port.commands.connect('native-a');
    const before = port.getSnapshot();
    readNative.mockRejectedValueOnce(new Error('Original page failed'));
    await expect(port.loadEarlierMessages!('native-a')).rejects.toThrow('Original page failed');
    expect(port.getSnapshot()).toBe(before);
    let finish!: (read: PragmaMissionRead) => void;
    let signal!: AbortSignal;
    readNative.mockImplementationOnce((_id, ...args: unknown[]) => {
      signal = args[0] as AbortSignal;
      return new Promise(resolve => { finish = resolve; });
    });
    const pending = port.loadEarlierMessages!('native-a').catch(error => error);
    await expect(port.loadEarlierMessages!('native-a')).rejects.toThrow(/正在读取/);
    await port.commands.prepareRunSwitch('legacy');
    await port.commands.connect('legacy');
    expect(signal.aborted).toBe(true);
    finish(current);
    expect((await pending).name).toBe('AbortError');
    expect(port.getSnapshot().runId).toBe('legacy');
    expect(port.getSnapshot().messageEnvelopes).toHaveLength(0);
  });

  it('reads an inactive native task through the existing snapshot loader without changing the displayed task', async () => {
    const { port, readClutch } = fixture();
    const before = port.getSnapshot();
    const read = await fetchYunbaoRunSnapshot('native-a', port);
    expect(read.runtimeSource).toMatchObject({ runtime: 'pragma', missionId: 'mission:native-a' });
    expect(projectChatFeedState(read).presentationRows.length).toBeGreaterThan(0);
    expect(read.messageEnvelopes[0]).toMatchObject({ messageId: 'accepted-user', origin: 'user', transportText: 'Original user request' });
    expect(JSON.stringify(read.turns)).not.toContain('INTERNAL_TEAM_CONTEXT');
    expect(port.getSnapshot()).toBe(before);
    expect(readClutch).not.toHaveBeenCalled();
  });

  it('prefetches before committing native messages and atomically switches back to the default driver', async () => {
    const { port, connectClutch, readNative } = fixture();
    const listener = vi.fn();
    const unsubscribe = port.subscribe(listener);
    const before = port.getSnapshot();
    await port.commands.prepareRunSwitch('native-a');
    expect(port.getSnapshot()).toBe(before);
    const connecting = port.commands.connect('native-a');
    expect(port.getSnapshot().runId).toBe('native-a');
    expect(port.capabilities.conversation).toBe(false);
    expect(port.isConnected()).toBe(false); // A durable read is not a live connection.
    await connecting;
    await port.commands.connect('native-a'); // App's ordinary effect must not re-read or open a Clutch socket.
    port.commands.scheduleBackgroundHydrate('native-a');
    expect(readNative).toHaveBeenCalledTimes(1);
    expect(connectClutch).not.toHaveBeenCalled();
    await expect(port.commands.submitHumanDecision('approve')).rejects.toThrow(/明确目标/);
    expect(() => port.commands.clearConversation()).toThrow(/unavailable/);
    await port.commands.prepareRunSwitch('legacy');
    await port.commands.connect('legacy');
    expect(port.getSnapshot().runId).toBe('legacy');
    expect(port.capabilities.conversation).toBe(true);
    expect(connectClutch).toHaveBeenCalledWith('legacy');
    unsubscribe();
    expect(listener).toHaveBeenCalled();
  });

  it('retains the old task if the original live observation cannot be established', async () => {
    const { port, readNative, connectClutch } = fixture();
    readNative.mockResolvedValue({ ...native(), execution: { ...native().execution!, status: 'running' } });
    const before = port.getSnapshot();
    await expect(port.commands.prepareRunSwitch('native-a')).rejects.toThrow(/实时/);
    expect(port.getSnapshot()).toBe(before);
    expect(connectClutch).not.toHaveBeenCalled();
  });

  it('opens active original tasks only after ready, detaches on leaving, replays once on return and seals in place', async () => {
    const { port, readNative, observeNative, clutch } = fixture();
    const running = { ...native(), execution: { ...native().execution!, status: 'running' as const },
      invocations: [{ invocationId: 'lead', contextId: 'context', status: 'running' as const }],
      histories: [{ invocationId: 'lead', contextId: 'context', messages: [] }] };
    readNative.mockResolvedValue(running);
    const stop = vi.spyOn(clutch.commands, 'stopRun');
    const observers: Array<{ signal: AbortSignal; send: (event: PragmaObservationEvent) => void; end: () => void }> = [];
    observeNative.mockImplementation((_run, signal, send) => new Promise<void>(end => {
      observers.push({ signal, send, end });
      signal.addEventListener('abort', () => end(), { once: true });
      send({ kind: 'source', value: structuredClone(running) });
    }));
    const before = port.getSnapshot();
    const preparing = port.commands.prepareRunSwitch('native-a');
    await vi.waitFor(() => expect(observers).toHaveLength(1));
    expect(port.getSnapshot()).toBe(before);
    observers[0].send({ kind: 'mission', value: { type: 'watch.ready' } });
    await preparing;
    await port.commands.connect('native-a');
    expect(port.isConnected()).toBe(true);
    const prefix: PragmaObservationEvent = { kind: 'output', value: { sourceEventId: 'original-prefix',
      executionId: 'execution', invocationId: 'lead', contextId: 'context', runId: 'native-model',
      source: { kind: 'runtime' }, channel: 'message', delta: '准确的_', occurredAt: '2026-10-07T01:00:01Z' } };
    observers[0].send(prefix);
    observers[0].send({ kind: 'mission', value: { type: 'barrier' } });
    const blockId = port.getSnapshot().turns.at(-1)!.blocks[0].blockId;
    await port.commands.prepareRunSwitch('legacy');
    await port.commands.connect('legacy');
    expect(observers[0].signal.aborted).toBe(true);
    observers[0].send(prefix); // A queued old callback cannot change B.
    expect(port.getSnapshot().runId).toBe('legacy');
    const returning = port.commands.prepareRunSwitch('native-a');
    await vi.waitFor(() => expect(observers).toHaveLength(2));
    observers[1].send(prefix);
    observers[1].send(prefix);
    observers[1].send({ kind: 'mission', value: { type: 'watch.ready' } });
    await returning;
    await port.commands.connect('native-a');
    expect(port.getSnapshot().turns.at(-1)!.blocks).toEqual([expect.objectContaining({ blockId, payload: { text: '准确的_' } })]);
    const final = native();
    final.execution!.terminalText = '准确的_结果';
    final.histories[0].messages = [{ sequence: 9, runId: 'native-model', message: { role: 'assistant',
      content: [{ type: 'text', text: '准确的_结果' }], stopReason: 'stop', timestamp: 2000 } }];
    observers[1].send({ kind: 'source', value: final });
    observers[1].send({ kind: 'done', value: { status: 'completed', observedStatus: 'succeeded' } });
    observers[1].end();
    expect(port.getSnapshot().status).toBe('passed');
    expect(port.getSnapshot().turns.at(-1)!.blocks).toEqual([expect.objectContaining({ blockId, kind: 'answer', payload: { text: '准确的_结果' } })]);
    expect(port.isConnected()).toBe(false);
    expect(stop).not.toHaveBeenCalled();
    expect(port.capabilities.conversation).toBe(false);
    port.dispose?.();
  });

  it('reports a broken observation without discarding its partial text or claiming the task stopped', async () => {
    const { port, readNative, observeNative } = fixture();
    const running = { ...native(), execution: { ...native().execution!, status: 'running' as const } };
    running.historyPage = { turns: [running], nextBeforeCursor: 'before-current', complete: true };
    readNative.mockResolvedValue(running);
    let fail!: (error: Error) => void;
    observeNative.mockImplementation((_run, _signal, send) => new Promise((_resolve, reject) => {
      fail = reject;
      send({ kind: 'source', value: running });
      send({ kind: 'mission', value: { type: 'watch.ready' } });
      send({ kind: 'output', value: { sourceEventId: 'prefix', executionId: 'execution', invocationId: 'lead',
        contextId: 'context', runId: 'model-b', source: { kind: 'runtime' }, channel: 'message', delta: '保留片段',
        occurredAt: '2026-10-07T01:00:01Z' } });
    }));
    await port.commands.prepareRunSwitch('native-a');
    await port.commands.connect('native-a');
    fail(new Error('Connection reset'));
    await vi.waitFor(() => expect(port.isConnected()).toBe(false));
    expect(JSON.stringify(port.getSnapshot().turns)).toContain('保留片段');
    expect(port.getSnapshot().runtimeSource?.executionStatus).toBe('running');
    expect(port.getSnapshot().notices).toContainEqual(expect.objectContaining({ title: '实时观察已断开', message: expect.stringContaining('未重发或停止任务') }));
    expect(port.getSnapshot().status).not.toBe('passed');
    const older = { ...native(), execution: { ...native().execution!, executionId: 'older' } };
    readNative.mockResolvedValueOnce({ ...running,
      historyPage: { turns: [older], nextBeforeCursor: null, complete: true } });
    await port.loadEarlierMessages!('native-a');
    expect(port.getSnapshot().status).toBe('running');
    expect(port.getSnapshot().observationDisconnected).toBe(true);
    expect(port.getSnapshot().runtimeSource?.executionStatus).toBe('running');
    expect(port.getSnapshot().notices).toContainEqual(expect.objectContaining({ title: '实时观察已断开' }));
    expect(JSON.stringify(port.getSnapshot().turns)).toContain('保留片段');
    port.dispose?.();
  });

  it('detaches if a prepared selection is cancelled before App commits it', async () => {
    const { port, readNative, observeNative } = fixture();
    const running = { ...native(), execution: { ...native().execution!, status: 'running' as const } };
    readNative.mockResolvedValue(running);
    let observedSignal!: AbortSignal;
    observeNative.mockImplementation((_run, signal, send) => new Promise<void>(resolve => {
      observedSignal = signal;
      signal.addEventListener('abort', () => resolve(), { once: true });
      send({ kind: 'source', value: running });
      send({ kind: 'mission', value: { type: 'watch.ready' } });
    }));
    const selection = new AbortController();
    await port.commands.prepareRunSwitch('native-a', selection.signal);
    selection.abort();
    expect(observedSignal.aborted).toBe(true);
    expect(() => port.commands.connect('native-a')).toThrow(expect.objectContaining({ name: 'AbortError' }));
    expect(port.getSnapshot().runId).toBe('legacy');
    port.dispose?.();
  });

  it('dismisses read warnings locally without changing native history or calling the default engine', async () => {
    const { port, readNative, clutch } = fixture();
    const dismissDefault = vi.spyOn(clutch.commands, 'dismissRuntimeNotice');
    readNative.mockResolvedValue({ ...native(), issues: [
      { code: 'PRAGMA_ACCEPTED_USER_MISSING', message: '原用户请求未保留。' },
    ] });
    await port.commands.prepareRunSwitch('native-a');
    await port.commands.connect('native-a');
    const before = port.getSnapshot();
    port.commands.dismissRuntimeNotice('pragma:PRAGMA_ACCEPTED_USER_MISSING');
    expect(port.getSnapshot().notices).toEqual([]);
    expect(port.getSnapshot().turns).toBe(before.turns);
    expect(port.getSnapshot().runtimeSource).toBe(before.runtimeSource);
    expect(dismissDefault).not.toHaveBeenCalled();
    expect(readNative).toHaveBeenCalledTimes(1);
  });

  it('keeps missing, unsupported and mismatched native sources as visible errors, never empty Clutch success', async () => {
    const { port, readIdentity, readNative, readClutch } = fixture();
    readIdentity.mockRejectedValueOnce(new Error('TASK_NOT_FOUND'));
    await expect(port.commands.readRunSnapshot('missing')).rejects.toThrow('TASK_NOT_FOUND');
    readNative.mockResolvedValueOnce({ ...native(), missionId: 'another-mission' });
    await expect(port.commands.prepareRunSwitch('native-a')).rejects.toThrow(/来源/);
    readNative.mockResolvedValueOnce({ ...native(), scope: { kind: 'invocation', invocationId: 'member' } });
    await expect(port.commands.readRunSnapshot('native-a')).rejects.toThrow(/来源/);
    readIdentity.mockResolvedValueOnce({ run_id: 'native-a', runtime: 'other' } as unknown as SessionRuntimeIdentity);
    await expect(port.commands.readRunSnapshot('native-a')).rejects.toThrow(/来源/);
    expect(readClutch).not.toHaveBeenCalled();
    expect(port.getSnapshot().runId).toBe('legacy');
  });

  it('a late A prefetch cannot overwrite B, and switching does not send any native stop command', async () => {
    const { port, readNative } = fixture();
    let finishA!: (value: PragmaMissionRead) => void;
    readNative.mockImplementationOnce(() => new Promise(resolve => { finishA = resolve; }));
    const a = port.commands.prepareRunSwitch('native-a').catch(error => error);
    await vi.waitFor(() => expect(readNative).toHaveBeenCalledTimes(1));
    await port.commands.prepareRunSwitch('native-b');
    await port.commands.connect('native-b');
    finishA(native());
    expect((await a).name).toBe('AbortError');
    expect(port.getSnapshot().runId).toBe('native-b');
    const abort = new AbortController();
    abort.abort();
    await expect(port.commands.prepareRunSwitch('native-a', abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(port.getSnapshot().runId).toBe('native-b');
  });

  it('creates a fresh default draft locally but still resolves explicit commands for other tasks', async () => {
    const { port, readIdentity, clutch } = fixture();
    const id = port.commands.createRunId();
    await port.commands.connect(id);
    expect(readIdentity).not.toHaveBeenCalled();
    const compact = vi.spyOn(clutch.commands, 'compactConversation');
    await expect(port.commands.compactConversation('native-a')).rejects.toThrow(/unavailable/);
    expect(compact).not.toHaveBeenCalled();
  });

  it('does not keep a once-connected draft as a permanent bypass of the stored task identity', async () => {
    const { port, readIdentity, readClutch } = fixture();
    const fresh = port.commands.createRunId();
    await port.commands.connect(fresh);
    await port.commands.prepareRunSwitch('legacy');
    await port.commands.connect('legacy');
    readIdentity.mockRejectedValueOnce(new Error('TASK_NOT_FOUND'));
    await expect(port.commands.readRunSnapshot(fresh)).rejects.toThrow('TASK_NOT_FOUND');
    expect(readIdentity).toHaveBeenCalledWith(fresh, undefined);
    expect(readClutch).not.toHaveBeenCalled();
  });

  it('restores only an explicit unsent draft without looking up a nonexistent session', async () => {
    const { port, readIdentity, clutch } = fixture();
    const id = port.commands.createRunId('restored-unsent');
    expect(id).toBe('restored-unsent');
    await port.commands.connect(id);
    expect(clutch.getSnapshot().runId).toBe(id);
    expect(readIdentity).not.toHaveBeenCalled();
    await port.commands.prepareRunSwitch('legacy');
    await port.commands.connect('legacy');
    readIdentity.mockRejectedValueOnce(new Error('TASK_NOT_FOUND'));
    await expect(port.commands.readRunSnapshot(id)).rejects.toThrow('TASK_NOT_FOUND');
    expect(readIdentity).toHaveBeenCalledWith(id, undefined);
  });

  it('cancels even a caller without a signal before the default driver can write a stale pending hydrate', async () => {
    const { port, clutch } = fixture();
    let release!: () => void;
    let oldSignal!: AbortSignal;
    const hydrates: string[] = [];
    vi.spyOn(clutch.commands, 'prepareRunSwitch').mockImplementation(async (id, signal) => {
      if (id === 'slow-legacy') {
        oldSignal = signal!;
        await new Promise<void>(resolve => { release = resolve; });
      }
      signal?.throwIfAborted();
      hydrates.push(id);
      return { agentId: null, hasTerminalHistory: false };
    });
    const slow = port.commands.prepareRunSwitch('slow-legacy').catch(error => error);
    await vi.waitFor(() => expect(release).toBeDefined());
    await port.commands.prepareRunSwitch('fast-legacy');
    expect(oldSignal.aborted).toBe(true);
    release();
    expect((await slow).name).toBe('AbortError');
    await port.commands.connect('fast-legacy');
    expect(hydrates).toEqual(['fast-legacy']);
    expect(port.getSnapshot().runId).toBe('fast-legacy');
  });
});

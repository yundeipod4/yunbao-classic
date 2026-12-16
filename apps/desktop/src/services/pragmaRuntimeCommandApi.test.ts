import { beforeEach, describe, expect, it, vi } from 'vitest';
import { interruptPragmaExecution, respondPragmaInteraction, steerPragmaExecution, sendPragmaContinuation, PragmaCommandRejected } from './pragmaRuntimeCommandApi';
import { sidecarFetch } from './sidecarUrl';

vi.mock('./sidecarUrl', () => ({ sidecarFetch: vi.fn(), sidecarHttpUrl: (path: string) => path }));
const fetch = vi.mocked(sidecarFetch);
const request = { requestId: 'native-request', executionId: 'native-execution' };
const operation = (state: string, extra = {}) => ({ requestId: request.requestId, kind: 'interrupt', state, ...extra });
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
beforeEach(() => fetch.mockReset());

describe('ended-task continuation HTTP boundary', () => {
  const continuation = { ...request, prompt: '继续核对' };
  const result = { executionId: 'new-execution', turnId: request.requestId, mode: 'enqueue' };
  const receipt = (extra = {}) => ({ requestId: request.requestId, kind: 'send', state: 'applied', result, ...extra });
  it('sends typed file references once and only reads that receipt after a lost reply', async () => {
    const attachments = [{ id: crypto.randomUUID(), kind: 'file' as const, name: 'training.log', path: 'training.log' }];
    fetch.mockRejectedValueOnce(new Error('lost reply'));
    await expect(sendPragmaContinuation('native', { ...continuation, attachments })).rejects.toThrow('核对原请求');
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toMatchObject({ attachments, prompt: continuation.prompt });
    fetch.mockResolvedValueOnce(reply(receipt()));
    await sendPragmaContinuation('native', { ...continuation, attachments }, true);
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });
  it('carries the explicit response bound without rewriting the user text', async () => {
    fetch.mockResolvedValueOnce(reply({ operation: receipt() }));
    await sendPragmaContinuation('native', { ...continuation, responseMaxChars: 180 });
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toMatchObject({
      prompt: continuation.prompt, response_max_chars: 180, kind: 'send',
    });
  });
  it('targets the ended execution, returns the new one, and only reads an uncertain receipt', async () => {
    fetch.mockRejectedValueOnce(new Error('lost response'));
    await expect(sendPragmaContinuation('native', continuation)).rejects.toThrow(/核对原请求/);
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toEqual({ kind: 'send', request_id: request.requestId,
      execution_id: request.executionId, prompt: continuation.prompt });
    fetch.mockResolvedValueOnce(reply(receipt()));
    await expect(sendPragmaContinuation('native', continuation, true)).resolves.toEqual({ executionId: 'new-execution' });
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });
  it('requires a new execution, the original prompt ID and enqueue mode', async () => {
    for (const wrong of [{ ...result, executionId: request.executionId }, { ...result, executionId: '' },
      { ...result, turnId: 'other' }, { ...result, mode: 'steer' }]) {
      fetch.mockResolvedValueOnce(reply(receipt({ result: wrong })));
      await expect(sendPragmaContinuation('native', continuation, true)).rejects.toThrow(/尚未确认/);
    }
  });
  it('keeps non-JSON HTTP failure uncertain and exposes status without reposting', async () => {
    fetch.mockResolvedValueOnce(new Response('Internal Server Error', { status: 500 }));
    await expect(sendPragmaContinuation('native', continuation)).rejects.toThrow(/HTTP 500.*核对原请求/);
    fetch.mockResolvedValueOnce(reply(receipt()));
    await expect(sendPragmaContinuation('native', continuation, true)).resolves.toEqual({ executionId: 'new-execution' });
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });
  it('releases pre-execution missing-credential rejection for continuation and response', async () => {
    fetch.mockResolvedValueOnce(reply({ detail: { code: 'PRAGMA_CONTINUE_BINDING_REJECTED', message: '补齐模型凭据' } }, 409));
    await expect(sendPragmaContinuation('native', continuation)).rejects.toBeInstanceOf(PragmaCommandRejected);
    fetch.mockResolvedValueOnce(reply({ detail: { code: 'PRAGMA_RESPONSE_BINDING_REJECTED', message: '补齐模型凭据' } }, 409));
    await expect(respondPragmaInteraction('native', { ...request, interactionId: 'approval', response: { approved: true } }))
      .rejects.toBeInstanceOf(PragmaCommandRejected);
  });
  it('preserves explicit rejection instead of reserving an unknown request forever', async () => {
    fetch.mockResolvedValueOnce(reply({ detail: { code: 'PRAGMA_CONTINUE_TARGET_CHANGED', message: 'Original target changed' } }, 409));
    await expect(sendPragmaContinuation('native', continuation)).rejects.toThrow(PragmaCommandRejected);
  });
});

describe('original Pragma strict steer HTTP boundary', () => {
  const steer = { ...request, turnId: 'original-turn', prompt: '只核对目录 A' };
  const receipt = (extra = {}) => ({ requestId: request.requestId, kind: 'steer', state: 'applied',
    result: { executionId: request.executionId, turnId: request.requestId, mode: 'steer' }, ...extra });
  it('submits the exact Execution/Turn and plain prompt once', async () => {
    fetch.mockResolvedValueOnce(reply({ operation: receipt({ state: 'queued' }) })).mockResolvedValueOnce(reply(receipt()));
    await steerPragmaExecution('native', steer);
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toEqual({ kind: 'steer', request_id: request.requestId,
      execution_id: request.executionId, turn_id: steer.turnId, prompt: steer.prompt });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('only checks the same operation after a lost receipt, even after the target turn ends', async () => {
    fetch.mockRejectedValueOnce(new Error('lost response'));
    await expect(steerPragmaExecution('native', steer)).rejects.toThrow(/核对原请求/);
    fetch.mockResolvedValueOnce(reply(receipt()));
    await steerPragmaExecution('native', steer, true);
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });
  it('rejects a different delivery target or delivery mode and preserves native rejection', async () => {
    for (const result of [{ executionId: 'other', turnId: request.requestId, mode: 'steer' },
      { executionId: request.executionId, turnId: 'other', mode: 'steer' },
      { executionId: request.executionId, turnId: request.requestId, mode: 'enqueue' }]) {
      fetch.mockResolvedValueOnce(reply(receipt({ result })));
      await expect(steerPragmaExecution('native', steer, true)).rejects.toThrow(/尚未确认/);
    }
    fetch.mockResolvedValueOnce(reply(receipt({ state: 'rejected', error: { message: 'STEER_TARGET_CHANGED' } })));
    await expect(steerPragmaExecution('native', steer, true)).rejects.toThrow(PragmaCommandRejected);
  });
  it('keeps a pre-append strict-target rejection distinct from an unknown transport receipt', async () => {
    fetch.mockResolvedValueOnce(reply({ detail: { code: 'STEER_TARGET_CHANGED', message: 'Original target changed' } }, 409));
    await expect(steerPragmaExecution('native', steer)).rejects.toThrow(PragmaCommandRejected);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('original Pragma interrupt HTTP boundary', () => {
  it('addresses one member and validates its applied receipt without retrying a lost POST', async () => {
    const member = { ...request, invocationId: 'member-call' };
    fetch.mockRejectedValueOnce(new Error('lost'));
    await expect(interruptPragmaExecution('native', member)).rejects.toThrow(/核对原请求/);
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toEqual({ kind: 'interrupt',
      request_id: member.requestId, execution_id: member.executionId, invocation_id: member.invocationId });
    for (const result of [undefined, { executionId: 'other', invocationId: member.invocationId },
      { executionId: member.executionId, invocationId: 'next-call' }]) {
      fetch.mockResolvedValueOnce(reply(operation('applied', { result })));
      await expect(interruptPragmaExecution('native', member, true)).rejects.toThrow(/尚未确认/);
    }
    fetch.mockResolvedValueOnce(reply(operation('applied', { result: { executionId: member.executionId, invocationId: member.invocationId } })));
    await interruptPragmaExecution('native', member, true);
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });

  it('submits the exact execution once and reads its original queued receipt without a poller', async () => {
    fetch.mockResolvedValueOnce(reply({ operation: operation('queued') })).mockResolvedValueOnce(reply(operation('applied')));
    await interruptPragmaExecution('task/with space', request);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0][0]).toBe('/api/runs/task%2Fwith%20space/runtime/commands');
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toEqual({ request_id: request.requestId, execution_id: request.executionId, kind: 'interrupt' });
    expect(fetch.mock.calls[1]).toEqual(['/api/runs/task%2Fwith%20space/runtime/commands/native-request?wait=true']);
  });

  it('an unknown POST and subsequent reconciliation cannot repost the command', async () => {
    fetch.mockRejectedValueOnce(new Error('lost response'));
    await expect(interruptPragmaExecution('native', request)).rejects.toThrow(/核对原请求/);
    fetch.mockResolvedValueOnce(reply(operation('applied')));
    await interruptPragmaExecution('native', request, true);
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
    expect(fetch.mock.calls.at(-1)).toEqual(['/api/runs/native/runtime/commands/native-request?wait=true']);
  });

  it('cannot accept a mismatched, missing or still pending operation as stopped', async () => {
    for (const value of [null, operation('applied', { requestId: 'another-request' }), operation('applied', { kind: 'respond' }), operation('applying')]) {
      fetch.mockResolvedValueOnce(reply(value));
      await expect(interruptPragmaExecution('native', request, true)).rejects.toThrow(/尚未确认/);
    }
    expect(fetch.mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true);
  });

  it('preserves the original terminal rejection instead of claiming success or an unknown receipt', async () => {
    fetch.mockResolvedValueOnce(reply(operation('rejected', { error: { message: 'Original execution changed' } })));
    await expect(interruptPragmaExecution('native', request, true)).rejects.toThrow(PragmaCommandRejected);
    fetch.mockResolvedValueOnce(reply(operation('failed', { error: { message: 'Original tool cannot stop' } })));
    await expect(interruptPragmaExecution('native', request, true)).rejects.toThrow('Original tool cannot stop');
  });
});

describe('original Pragma respond HTTP boundary', () => {
  const responseRequest = { ...request, interactionId: 'exact-question', response: { answers: { '处理哪些文件？': ['目录 A'] } } };
  const responded = (state: string, extra = {}) => ({ requestId: request.requestId, kind: 'respond', state,
    result: { executionId: request.executionId, interactionId: responseRequest.interactionId }, ...extra });

  it('submits the exact original question and native answer once, then reads its queued operation', async () => {
    fetch.mockResolvedValueOnce(reply({ operation: responded('queued') })).mockResolvedValueOnce(reply(responded('applied')));
    await respondPragmaInteraction('native', responseRequest);
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toEqual({ request_id: request.requestId,
      execution_id: request.executionId, interaction_id: responseRequest.interactionId, kind: 'respond', response: responseRequest.response });
    expect(fetch.mock.calls[1]).toEqual(['/api/runs/native/runtime/commands/native-request?wait=true']);
  });

  it('keeps an unknown response for read-only reconciliation without changing or reposting the answer', async () => {
    fetch.mockRejectedValueOnce(new Error('lost response'));
    await expect(respondPragmaInteraction('native', responseRequest)).rejects.toThrow(/核对原请求/);
    fetch.mockResolvedValueOnce(reply(responded('applied')));
    await respondPragmaInteraction('native', responseRequest, true);
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });

  it('cannot accept a receipt for another operation, Execution or interaction', async () => {
    for (const receipt of [responded('applied', { kind: 'interrupt' }), responded('applied', { requestId: 'other' }),
      responded('applied', { result: { executionId: 'other', interactionId: 'exact-question' } }),
      responded('applied', { result: { executionId: request.executionId, interactionId: 'other' } }),
      responded('applied', { result: undefined }), responded('applying')]) {
      fetch.mockResolvedValueOnce(reply(receipt));
      await expect(respondPragmaInteraction('native', responseRequest, true)).rejects.toThrow(/尚未确认/);
    }
  });

  it('reports original terminal rejection so a new explicit correction may be made', async () => {
    fetch.mockResolvedValueOnce(reply(responded('rejected', { error: { message: 'INTERACTION_NOT_PENDING' } })));
    await expect(respondPragmaInteraction('native', responseRequest, true)).rejects.toThrow(PragmaCommandRejected);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';

import { observePragmaRuntime } from './pragmaRuntimeObservationApi';

afterEach(() => vi.unstubAllGlobals());

function response(chunks: Uint8Array[]) {
  return new Response(new ReadableStream<Uint8Array>({ start(controller) {
    chunks.forEach(chunk => controller.enqueue(chunk));
    controller.close();
  } }));
}

describe('original Host NDJSON observation transport', () => {
  it('preserves the exact inactive-host code without starting or retrying a task', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ detail: {
      code: 'PRAGMA_HOST_NOT_ACTIVE', message: '原宿主已退出',
    } }), { status: 409 }));
    vi.stubGlobal('fetch', fetch);
    const seen = vi.fn();
    await expect(observePragmaRuntime('task', new AbortController().signal, seen))
      .rejects.toMatchObject({ code: 'PRAGMA_HOST_NOT_ACTIVE', status: 409 });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(seen).not.toHaveBeenCalled();
  });
  it('decodes split UTF-8 and split frames, preserving native IDs and the supplied abort signal', async () => {
    const frames = [
      { kind: 'output', value: { sourceEventId: '原始-id', delta: '中文片段' } },
      { kind: 'done', value: { status: 'completed', observedStatus: 'input_required' } },
    ];
    const bytes = new TextEncoder().encode(frames.map(frame => JSON.stringify(frame)).join('\n'));
    const fetch = vi.fn(async () => response([bytes.slice(0, 54), bytes.slice(54, 56), bytes.slice(56)]));
    vi.stubGlobal('fetch', fetch);
    const controller = new AbortController();
    const seen = vi.fn();
    await observePragmaRuntime('task/a', controller.signal, seen);
    expect(fetch).toHaveBeenCalledWith('/api/runs/task%2Fa/runtime/watch', expect.objectContaining({ signal: controller.signal }));
    expect(seen.mock.calls.map(([event]) => event)).toEqual(frames);
  });

  it('rejects early EOF without fabricating task completion or resubmitting', async () => {
    const fetch = vi.fn(async () => response([new TextEncoder().encode(JSON.stringify({ kind: 'output', value: { delta: '保留' } }) + '\n')]));
    vi.stubGlobal('fetch', fetch);
    const seen = vi.fn();
    await expect(observePragmaRuntime('task-a', new AbortController().signal, seen)).rejects.toThrow(/提前断开/);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('surfaces original host errors and rejects extra or invalid frames after terminal', async () => {
    const fetch = vi.fn(async () => response([new TextEncoder().encode([
      { kind: 'error', error: { code: 'PRAGMA_OBSERVER_TOO_SLOW', message: '原观察者过慢' } },
    ].map(frame => JSON.stringify(frame)).join('\n'))]));
    vi.stubGlobal('fetch', fetch);
    const seen = vi.fn();
    await observePragmaRuntime('task-a', new AbortController().signal, seen);
    expect(seen).toHaveBeenCalledWith({ kind: 'error', error: { code: 'PRAGMA_OBSERVER_TOO_SLOW', message: '原观察者过慢' } });
    fetch.mockImplementationOnce(async () => response([new TextEncoder().encode(
      JSON.stringify({ kind: 'done', value: { status: 'completed' } }) + '\n' + JSON.stringify({ kind: 'output', value: {} }),
    )]));
    await expect(observePragmaRuntime('task-a', new AbortController().signal, seen)).rejects.toThrow(/帧无效/);
    fetch.mockImplementationOnce(async () => new Response(JSON.stringify({ detail: { message: '原 Host 不活跃' } }), { status: 409 }));
    await expect(observePragmaRuntime('task-a', new AbortController().signal, seen)).rejects.toThrow('原 Host 不活跃');
  });

  it('releases an aborted read without retries, stop commands or swallowed failures', async () => {
    const controller = new AbortController();
    const fetch = vi.fn(async (_url, init: RequestInit) => new Response(new ReadableStream<Uint8Array>({ start(stream) {
      init.signal!.addEventListener('abort', () => stream.error(new DOMException('Observer detached', 'AbortError')), { once: true });
    } })));
    vi.stubGlobal('fetch', fetch);
    const watching = observePragmaRuntime('task-a', controller.signal, vi.fn());
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    controller.abort();
    await expect(watching).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

class TestWorker {
  static instance: TestWorker;
  messages: { id: number; content: string }[] = [];
  listeners = new Map<string, (event: any) => void>();
  terminated = false;
  failPost = false;
  constructor() { TestWorker.instance = this; }
  addEventListener(type: string, callback: (event: any) => void) { this.listeners.set(type, callback); }
  postMessage(message: {id: number; content: string}) {
    if (this.failPost) throw new Error('Worker transport failed');
    this.messages.push(message);
  }
  terminate() { this.terminated = true; }
}

beforeEach(() => { vi.resetModules(); vi.stubGlobal('Worker', TestWorker); });
afterEach(() => vi.unstubAllGlobals());

it('routes out-of-order replies by request id', async () => {
  const { renderMathInWorker } = await import('./markdownMathWorker');
  const first = renderMathInWorker('old', false), second = renderMathInWorker('new', true);
  const worker = TestWorker.instance;
  worker.listeners.get('message')!({ data: { id: worker.messages[1].id, result: { html: 'new' } } });
  worker.listeners.get('message')!({ data: { id: worker.messages[0].id, result: { html: 'old' } } });
  expect(await first).toEqual({ html: 'old' });
  expect(await second).toEqual({ html: 'new' });
});

it('resolves pending work visibly on worker failure and can create a new worker', async () => {
  const { renderMathInWorker } = await import('./markdownMathWorker');
  const pending = [renderMathInWorker('a', false), renderMathInWorker('b', true)];
  const old = TestWorker.instance;
  old.listeners.get('error')!({ message: 'Worker unavailable' });
  expect(await Promise.all(pending)).toEqual([{ error: 'Worker unavailable' }, { error: 'Worker unavailable' }]);
  expect(old.terminated).toBe(true);
  const next = renderMathInWorker('c', false), worker = TestWorker.instance;
  expect(worker).not.toBe(old);
  worker.listeners.get('message')!({ data: { id: worker.messages[0].id, result: { html: 'c' } } });
  expect(await next).toEqual({ html: 'c' });
});

it('does not leave a rejected postMessage promise outside the visible error path', async () => {
  const { renderMathInWorker } = await import('./markdownMathWorker');
  const first = renderMathInWorker('initial', false), worker = TestWorker.instance;
  worker.listeners.get('message')!({ data: { id: worker.messages[0].id, result: { html: 'ok' } } });
  await first;
  worker.failPost = true;
  await expect(renderMathInWorker('new', false)).resolves.toEqual({ error: 'Worker transport failed' });
});

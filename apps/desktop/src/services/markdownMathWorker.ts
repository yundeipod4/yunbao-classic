import type { MathResult } from '../workers/markdownMathEngine';

let worker: Worker | undefined;
let requestId = 0;
const pending = new Map<number, (result: MathResult) => void>();

/** KaTeX work stays off the conversation rendering thread. */
export function renderMathInWorker(content: string, displayMode: boolean): Promise<MathResult> {
  try {
    if (!worker) {
      worker = new Worker(new URL('../workers/markdownMath.worker.ts', import.meta.url), {
        type: 'module', name: 'yunbao-markdown-math',
      });
      worker.addEventListener('message', (event: MessageEvent<{id: number; result: MathResult}>) => {
        pending.get(event.data.id)?.(event.data.result);
        pending.delete(event.data.id);
      });
      worker.addEventListener('error', event => {
        worker?.terminate(); worker = undefined;
        for (const resolve of pending.values()) resolve({ error: event.message || 'Math worker failed' });
        pending.clear();
      });
    }
    const id = ++requestId;
    return new Promise(resolve => {
      pending.set(id, resolve);
      try {
        worker!.postMessage({ id, content, displayMode });
      } catch (error) {
        pending.delete(id);
        resolve({ error: error instanceof Error ? error.message : String(error) });
      }
    });
  } catch (error) {
    return Promise.resolve({ error: error instanceof Error ? error.message : String(error) });
  }
}

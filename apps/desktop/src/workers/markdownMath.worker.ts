import { renderFormula } from './markdownMathEngine';

self.addEventListener('message', (event: MessageEvent<{id: number; content: string; displayMode: boolean}>) => {
  const { id, content, displayMode } = event.data;
  self.postMessage({ id, result: renderFormula(content, displayMode) });
});

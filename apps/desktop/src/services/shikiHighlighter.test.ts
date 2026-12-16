import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  highlightCodeInWorker,
  normalizeShikiLanguage,
  shikiThemeForBackground,
} from './shikiHighlighter';

describe('shikiHighlighter', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('reports a failed request without source text and still accepts a later successful result', async () => {
    vi.resetModules();
    let worker!: EventTarget;
    const requests: any[] = [];
    vi.stubGlobal('Worker', class extends EventTarget {
      constructor() { super(); worker=this; }
      postMessage(request: any) { requests.push(request); }
      terminate() {}
    });
    const warn=vi.spyOn(console,'warn').mockImplementation(() => {});
    const {highlightCodeInWorker: highlight}=await import('./shikiHighlighter');
    const first=highlight('SECRET_SOURCE', 'ts', 'github-light');
    worker.dispatchEvent(new MessageEvent('message', {data:{type:'highlight-result',id:requests[0].id,
      result:null,failure:{errorType:'TypeError'}}}));
    expect(await first).toBeNull();
    expect(warn).toHaveBeenCalledWith('Code highlighting failed', expect.objectContaining({
      stage:'highlight',language:'typescript',errorType:'TypeError',requestId:requests[0].id,
    }));
    expect(JSON.stringify(warn.mock.calls)).not.toContain('SECRET_SOURCE');
    const second=highlight('second', 'py', 'github-dark');
    const result={lines:[[{content:'second'}]]};
    worker.dispatchEvent(new MessageEvent('message', {data:{type:'highlight-result',id:requests[1].id,result}}));
    expect(await second).toEqual(result);
    worker.dispatchEvent(new MessageEvent('message', {data:{type:'highlight-result',id:requests[0].id,
      result:null,failure:{errorType:'TypeError'}}}));
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each(['error','messageerror'])('settles all pending requests once after worker %s', async (kind) => {
    vi.resetModules(); let worker!: EventTarget;
    const terminate=vi.fn();
    vi.stubGlobal('Worker', class extends EventTarget {
      constructor(){super();worker=this;}
      postMessage(){} terminate=terminate;
    });
    const warn=vi.spyOn(console,'warn').mockImplementation(() => {});
    const {highlightCodeInWorker:highlight}=await import('./shikiHighlighter');
    const pending=[highlight('one','ts','github-light'), highlight('two','py','github-light')];
    worker.dispatchEvent(new Event(kind));
    expect(await Promise.all(pending)).toEqual([null,null]);
    expect(await highlight('three','ts','github-light')).toBeNull();
    expect(terminate).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each(['construct','dispatch'])('reports worker %s failure once without rejecting the code renderer', async(stage) => {
    vi.resetModules();
    vi.stubGlobal('Worker', class extends EventTarget {
      constructor(){super();if(stage==='construct')throw new Error('SECRET_SOURCE');}
      postMessage(){throw new Error('SECRET_SOURCE');} terminate(){}
    });
    const warn=vi.spyOn(console,'warn').mockImplementation(() => {});
    const {highlightCodeInWorker:highlight}=await import('./shikiHighlighter');
    expect(await highlight('secret','ts','github-light')).toBeNull();
    expect(await highlight('again','ts','github-light')).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('SECRET_SOURCE');
  });
  it('normalizes the common upstream language aliases loaded by the worker', () => {
    expect(normalizeShikiLanguage('ts')).toBe('typescript');
    expect(normalizeShikiLanguage('py')).toBe('python');
    expect(normalizeShikiLanguage('rs')).toBe('rust');
    expect(normalizeShikiLanguage('zsh')).toBe('bash');
    expect(normalizeShikiLanguage('JSON')).toBe('json');
    expect(normalizeShikiLanguage('unknown-language')).toBe('text');
  });

  it('selects a matching Shiki theme from the semantic workbench background', () => {
    expect(shikiThemeForBackground('#ffffff')).toBe('github-light');
    expect(shikiThemeForBackground('#111827')).toBe('github-dark');
    expect(shikiThemeForBackground('rgb(244, 247, 250)')).toBe('github-light');
  });

  it('falls back without hiding code when a Worker is unavailable', async () => {
    expect(await highlightCodeInWorker('const visible = true;', 'ts', 'github-light')).toBeNull();
  });
});

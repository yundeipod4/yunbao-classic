export type ShikiThemeName = 'github-dark' | 'github-light';

export interface HighlightedCodeToken {
  content: string;
  color?: string;
  bgColor?: string;
  fontStyle?: number;
}

export interface HighlightedCode {
  lines: HighlightedCodeToken[][];
  foreground?: string;
  background?: string;
}

export interface ShikiHighlightRequest {
  id: number;
  type: 'highlight';
  code: string;
  language: string;
  theme: ShikiThemeName;
}

export interface ShikiHighlightResponse {
  id: number;
  type: 'highlight-result';
  result: HighlightedCode | null;
  failure?: { errorType: string };
}

const LANGUAGE_ALIASES: Record<string, string> = {
  bash: 'bash',
  cjs: 'javascript',
  js: 'javascript',
  javascript: 'javascript',
  json: 'json',
  jsx: 'jsx',
  mjs: 'javascript',
  py: 'python',
  python: 'python',
  rs: 'rust',
  rust: 'rust',
  sh: 'bash',
  shell: 'bash',
  ts: 'typescript',
  tsx: 'tsx',
  typescript: 'typescript',
  zsh: 'bash',
};

export function normalizeShikiLanguage(language: string): string {
  const normalized = language.trim().toLowerCase();
  return LANGUAGE_ALIASES[normalized] ?? 'text';
}

function parseBackground(value: string): [number, number, number] | null {
  const input = value.trim();
  const shortHex = input.match(/^#([\da-f])([\da-f])([\da-f])$/i);
  if (shortHex) {
    return shortHex.slice(1).map((part) => Number.parseInt(`${part}${part}`, 16)) as [number, number, number];
  }
  const hex = input.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})(?:[\da-f]{2})?$/i);
  if (hex) {
    return hex.slice(1, 4).map((part) => Number.parseInt(part, 16)) as [number, number, number];
  }
  const rgb = input.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if (rgb) {
    return rgb.slice(1, 4).map((part) => Number.parseFloat(part)) as [number, number, number];
  }
  return null;
}

export function shikiThemeForBackground(background: string): ShikiThemeName {
  const rgb = parseBackground(background);
  if (!rgb) return 'github-light';
  const [red, green, blue] = rgb.map((channel) => {
    const normalized = Math.min(255, Math.max(0, channel)) / 255;
    return normalized <= 0.03928
      ? normalized / 12.92
      : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  return luminance < 0.35 ? 'github-dark' : 'github-light';
}

export function currentShikiTheme(): ShikiThemeName {
  if (typeof document === 'undefined' || typeof getComputedStyle === 'undefined') {
    return 'github-light';
  }
  const background = getComputedStyle(document.body)
    .getPropertyValue('--color-background')
    || getComputedStyle(document.body).backgroundColor;
  return shikiThemeForBackground(background);
}

type ThemeListener = () => void;
const themeListeners = new Set<ThemeListener>();
let observedTheme: ShikiThemeName = 'github-light';
let themeObserver: MutationObserver | null = null;
let themeMediaQuery: MediaQueryList | null = null;

function publishThemeIfChanged(): void {
  const nextTheme = currentShikiTheme();
  if (nextTheme === observedTheme) return;
  observedTheme = nextTheme;
  themeListeners.forEach((listener) => listener());
}

export function shikiThemeSnapshot(): ShikiThemeName {
  observedTheme = currentShikiTheme();
  return observedTheme;
}

export function subscribeShikiTheme(listener: ThemeListener): () => void {
  themeListeners.add(listener);
  if (!themeObserver && typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
    observedTheme = currentShikiTheme();
    themeObserver = new MutationObserver(publishThemeIfChanged);
    themeObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme', 'data-color-scheme'],
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme', 'data-color-scheme'],
    });
    themeMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    themeMediaQuery.addEventListener('change', publishThemeIfChanged);
  }
  return () => {
    themeListeners.delete(listener);
    if (themeListeners.size === 0) {
      themeObserver?.disconnect();
      themeObserver = null;
      themeMediaQuery?.removeEventListener('change', publishThemeIfChanged);
      themeMediaQuery = null;
    }
  };
}

type PendingHighlight = {
  resolve: (result: HighlightedCode | null) => void;
  language: string;
  theme: ShikiThemeName;
};

let highlighterWorker: Worker | null = null;
let workerUnavailable = false;
let nextRequestId = 1;
let highlightFailureReported = false;
const pendingHighlights = new Map<number, PendingHighlight>();

function resolvePendingWithFallback(): void {
  pendingHighlights.forEach(({ resolve }) => resolve(null));
  pendingHighlights.clear();
}

function failWorker(stage: string, errorType: string): void {
  if (workerUnavailable) return;
  console.warn('Code highlighting failed', { stage, errorType, pendingRequests: pendingHighlights.size });
  workerUnavailable = true;
  highlighterWorker?.terminate();
  highlighterWorker = null;
  resolvePendingWithFallback();
}

function getHighlighterWorker(): Worker | null {
  if (workerUnavailable || typeof Worker === 'undefined') return null;
  if (highlighterWorker) return highlighterWorker;
  try {
    highlighterWorker = new Worker(
      new URL('../workers/shikiHighlighter.worker.ts', import.meta.url),
      { type: 'module', name: 'yunbao-shiki-highlighter' },
    );
    highlighterWorker.addEventListener('message', (event: MessageEvent<ShikiHighlightResponse>) => {
      if (event.data?.type !== 'highlight-result') return;
      const pending = pendingHighlights.get(event.data.id);
      if (!pending) return;
      pendingHighlights.delete(event.data.id);
      if (event.data.failure) {
        if (!highlightFailureReported) console.warn('Code highlighting failed', {
          stage: 'highlight', requestId: event.data.id, language: pending.language,
          theme: pending.theme, errorType: event.data.failure.errorType,
        });
        highlightFailureReported = true;
      } else {
        highlightFailureReported = false;
      }
      pending.resolve(event.data.result);
    });
    highlighterWorker.addEventListener('error', () => {
      failWorker('worker', 'WorkerError');
    });
    highlighterWorker.addEventListener('messageerror', () => failWorker('message', 'DataCloneError'));
    return highlighterWorker;
  } catch (error) {
    failWorker('initialization', error instanceof Error ? error.name : 'UnknownError');
    return null;
  }
}

export function highlightCodeInWorker(
  code: string,
  language: string,
  theme: ShikiThemeName,
): Promise<HighlightedCode | null> {
  const worker = getHighlighterWorker();
  if (!worker) return Promise.resolve(null);
  const id = nextRequestId;
  nextRequestId += 1;
  const request: ShikiHighlightRequest = {
    id,
    type: 'highlight',
    code,
    language: normalizeShikiLanguage(language),
    theme,
  };
  return new Promise((resolve) => {
    pendingHighlights.set(id, { resolve, language: request.language, theme });
    try {
      worker.postMessage(request);
    } catch (error) {
      failWorker('dispatch', error instanceof Error ? error.name : 'UnknownError');
    }
  });
}

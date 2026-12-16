export type MarkdownCodeRenderer = 'pre' | 'shiki';

export interface MarkdownRenderPlan {
  codeRenderer: MarkdownCodeRenderer;
  codeFenceCount: number;
  codeChars: number;
}

export interface MarkdownRenderPlanOptions {
  streaming?: boolean;
}

// Kept in lockstep with the pinned Kimi Web performance guard. Settled,
// unusually large history should be readable immediately instead of asking
// the syntax worker to tokenize an unbounded payload.
const HEAVY_TEXT_CHARS = 120_000;
const HEAVY_CODE_CHARS = 60_000;
const HEAVY_CODE_FENCES = 32;
const HEAVY_SINGLE_FENCE_CHARS = 30_000;

export function markdownRenderPlan(
  text: string,
  options: MarkdownRenderPlanOptions = {},
): MarkdownRenderPlan {
  let codeFenceCount = 0;
  let codeChars = 0;
  let longestFence = 0;
  // Kimi 2.3.1 Gle/dK: scan whole lines and match marker + minimum length.
  // A backreference regex can shorten an opener to match an invalid closer.
  let open: { marker: string; length: number; contentStart: number } | undefined;
  for (let start = 0; start < text.length;) {
    const newline = text.indexOf('\n', start);
    const end = newline === -1 ? text.length : newline;
    const line = text.slice(start, end).replace(/\r$/, '');
    const fence = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
    if (fence) {
      const marker = fence[1][0], length = fence[1].length, info = fence[2].trim();
      if (open) {
        if (marker === open.marker && length >= open.length && info === '') {
          const contentEnd = Math.max(open.contentStart, start - (text[start - 2] === '\r' ? 2 : 1));
          const size = contentEnd - open.contentStart;
          codeFenceCount += 1;
          codeChars += size;
          longestFence = Math.max(longestFence, size);
          open = undefined;
        }
      } else if (newline !== -1 && (marker !== '`' || !info.includes('`'))) {
        open = { marker, length, contentStart: end + 1 };
      }
    }
    start = end + 1;
  }

  const heavy =
    text.length >= HEAVY_TEXT_CHARS
    || codeChars >= HEAVY_CODE_CHARS
    || codeFenceCount >= HEAVY_CODE_FENCES
    || longestFence >= HEAVY_SINGLE_FENCE_CHARS;

  return {
    // Kimi keeps Shiki mounted for the whole stream. Flipping renderer as the
    // payload grows causes a visible remount exactly while the user is reading.
    codeRenderer: options.streaming ? 'shiki' : heavy ? 'pre' : 'shiki',
    codeFenceCount,
    codeChars,
  };
}

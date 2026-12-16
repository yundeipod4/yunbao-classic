import { createHighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import bash from 'shiki/langs/bash.mjs';
import javascript from 'shiki/langs/javascript.mjs';
import json from 'shiki/langs/json.mjs';
import jsx from 'shiki/langs/jsx.mjs';
import python from 'shiki/langs/python.mjs';
import rust from 'shiki/langs/rust.mjs';
import tsx from 'shiki/langs/tsx.mjs';
import typescript from 'shiki/langs/typescript.mjs';
import githubDark from 'shiki/themes/github-dark.mjs';
import githubLight from 'shiki/themes/github-light.mjs';
import type {
  HighlightedCode,
  HighlightedCodeToken,
  ShikiHighlightRequest,
} from '../services/shikiHighlighter';

const highlighterOptions = {
  engine: createJavaScriptRegexEngine(),
  langs: [bash, javascript, json, jsx, python, rust, tsx, typescript],
  themes: [githubDark, githubLight],
  warnings: false,
};
let highlighterPromise: ReturnType<typeof createHighlighterCore> | undefined;

export async function highlightWithShiki(
  request: ShikiHighlightRequest,
): Promise<HighlightedCode | null> {
  const highlighter = await (highlighterPromise ??= createHighlighterCore(highlighterOptions));
  const result = highlighter.codeToTokens(request.code, {
    lang: request.language,
    theme: request.theme,
  });
  return {
    // The published Shiki HTML path applies mergeWhitespaces=true. Port
    // that step into this existing token adapter instead of emitting extra
    // whitespace spans or building a second HTML renderer in the Worker.
    lines: result.tokens.map((line) => {
      const merged: HighlightedCodeToken[] = [];
      let whitespace = '';
      line.forEach((token, index) => {
        const canMerge = !((token.fontStyle ?? 0) & (4 | 8)); // underline / strike
        if (canMerge && /^\s+$/.test(token.content) && line[index + 1]) {
          whitespace += token.content;
          return;
        }
        if (whitespace && !canMerge) merged.push({ content: whitespace });
        merged.push({
          content: (canMerge ? whitespace : '') + token.content,
          color: token.color,
          bgColor: token.bgColor,
          fontStyle: token.fontStyle,
        });
        whitespace = '';
      });
      return merged;
    }),
    foreground: result.fg,
    background: result.bg,
  };
}

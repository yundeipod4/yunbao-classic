import { renderToString } from 'katex';
import 'katex/contrib/mhchem';

export type MathResult = { html: string; error?: never } | { html?: never; error: string };

export function renderFormula(content: string, displayMode: boolean): MathResult {
  try {
    return { html: renderToString(content, {
      displayMode, output: 'html', throwOnError: true, strict: 'ignore', trust: false,
    }) };
  } catch (error) {
    // A syntax error is a visible source fallback, never an empty message.
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

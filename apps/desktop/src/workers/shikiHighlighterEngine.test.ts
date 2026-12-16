import { describe, expect, it } from 'vitest';
import { highlightWithShiki } from './shikiHighlighterEngine';

describe('shikiHighlighterEngine', () => {
  it('propagates real grammar failures to the worker receipt instead of silent null', async () => {
    await expect(highlightWithShiki({id:3,type:'highlight',code:'private source',
      language:'missing-grammar',theme:'github-light'})).rejects.toThrow();
  });
  it('uses the published whitespace token grouping without extra DOM spans', async () => {
    const code = '\tconst value = 1;  ';
    const result = await highlightWithShiki({id:2,type:'highlight',code,language:'javascript',theme:'github-light'});
    const contents = result?.lines[0].map((token) => token.content) ?? [];
    // Shiki may join adjacent syntax scopes with identical presentation (for
    // example `1;`) depending on grammar initialization order. The published
    // DOM contract is lossless text with no whitespace-only span, not that
    // invisible internal syntax boundary.
    expect(contents.join('')).toBe(code);
    expect(contents).not.toContainEqual(expect.stringMatching(/^\s+$/u));
    expect(contents[0]).toBe('\tconst');
    expect(contents.at(-1)).toMatch(/ {2}$/u);
  });

  it.each([
    ['typescript', 'const answer: number = 42;'],
    ['python', 'def answer() -> int:\n    return 42'],
    ['rust', 'fn answer() -> i32 { 42 }'],
    ['bash', 'answer="${VALUE:-42}"'],
    ['json', '{"answer": 42}'],
  ])('tokenizes %s with colored output', async (language, code) => {
    const result = await highlightWithShiki({
      id: 1,
      type: 'highlight',
      code,
      language,
      theme: 'github-light',
    });

    expect(result?.lines.flat().map((token) => token.content).join('\n')).toContain('42');
    expect(result?.lines.flat().some((token) => Boolean(token.color))).toBe(true);
  });
});

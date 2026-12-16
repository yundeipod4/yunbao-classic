import { describe, expect, it } from 'vitest';
import { createInlineMathMatcher } from './markdownMath';
import { parseMarkdownBlocks } from './markdownBlocks';
import { G2_LIVE_DIST_JS } from '../testSupport/g2LiveDistTestReference';
import { renderFormula } from '../workers/markdownMathEngine';

const start = G2_LIVE_DIST_JS.indexOf('function s8(');
const end = G2_LIVE_DIST_JS.indexOf('const JU=new WeakMap', start);
if (start < 0 || end < 0) throw new Error('2.4.0 inline math source not found');
// Test-only evaluation of the fixed published lexical routine, not app code.
const native = new Function(G2_LIVE_DIST_JS.slice(start, end) + '; return tnt')() as typeof createInlineMathMatcher;
const collect = (source: string, factory: typeof createInlineMathMatcher) => {
  const matcher = factory(source), result: unknown[] = [];
  let lastEnd = -1;
  for (let pos = 0; pos < source.length; pos++) {
    const match = matcher(pos, lastEnd);
    if (match) { result.push({ start: pos, ...match }); lastEnd = match.end; pos = match.end - 1; }
  }
  return result;
};

describe('2.4.0 mathematical content', () => {
  it.each([
    '$x^2$ and $y$', '$a$$b$', '$1 + 2$', '$1$ $2$', '$5 and $10', 'USD$5 HK$10',
    '价格 5$和10$，$x$', String.raw`\$x$ and $y$`, '`$x$` and $y$', '``$x$`` $y$',
    '$HOME ${PATH} $PATH', '${HOME:-x} and $y$', 'https://example.org/$x$/query?a=$b$',
    '[label](https://example.com/$x$) and $y$', '<span title="$x$">$y$</span>',
    '<!-- $x$ --> $y$', '<a$b@example.com> $y$', '$\\frac{a}{b}$', '$α + β$', '$中文$',
    '$ hello world $', '$x never closed', '$$block$$', '成本 $5,000 至 $10,000。',
  ])('matches published currency/escape/link rules: %s', source => {
    expect(collect(source, createInlineMathMatcher)).toEqual(collect(source, native));
  });
  it('keeps block source and never interprets formulas inside code or incomplete fences', () => {
    expect(parseMarkdownBlocks('$$\nx^2\n$$')).toEqual([{ type: 'math', content: 'x^2', source: '$$\nx^2\n$$' }]);
    expect(parseMarkdownBlocks('\\[x^2\\]')[0]).toMatchObject({ type: 'math', content: 'x^2' });
    expect(parseMarkdownBlocks('\\[x^2\\] 尾文')[0].type).toBe('text');
    expect(parseMarkdownBlocks('```txt\n$$x$$\n```')[0].type).toBe('code');
    expect(parseMarkdownBlocks('$$\nx^2')[0]).toMatchObject({ type: 'text', text: '$$\nx^2' });
  });
  it('renders chemical formulas, exposes syntax errors, and refuses trusted HTML commands', () => {
    expect(renderFormula(String.raw`\frac{a}{b}`, true).html).toContain('katex-display');
    expect(renderFormula(String.raw`\ce{H2O}`, false).html).toContain('katex');
    expect(renderFormula(String.raw`\frac{`, false).error).toContain('parse error');
    const html = renderFormula(String.raw`\href{javascript:alert(1)}{click}`, false).html;
    expect(html).not.toContain('href=');
    expect(renderFormula(String.raw`\def\a{\a}\a`, false).error).toBeTruthy();
  });
  it.each(['$$x^2$$ 尾文', '$$\nx^2\n$$ 尾文', '\\[\nx^2\n\\] 尾文'])(
    'retains display math and trailing prose separately: %s', source => {
      const blocks = parseMarkdownBlocks(source);
      expect(blocks).toHaveLength(2);
      expect(blocks[0]).toMatchObject({ type: 'math', content: 'x^2' });
      expect(blocks[1]).toEqual({ type: 'text', text: ' 尾文' });
    },
  );
  it('bounds unclosed display and numeric-list scans', () => {
    const started = performance.now();
    const source = '$$unfinished\n' + 'still unfinished\n'.repeat(10_000);
    expect(parseMarkdownBlocks(source).every(block => block.type === 'text')).toBe(true);
    collect(`1$${'1,'.repeat(15_000)}bad$`, createInlineMathMatcher);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

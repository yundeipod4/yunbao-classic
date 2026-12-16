import { describe, expect, it } from 'vitest';
import { markdownRenderPlan } from './markdownRenderPlan';

describe('markdownRenderPlan', () => {
  it.each([0, 1, 2, 3])('counts legal %s-space indented fences and longer closers', indent => {
    for (const marker of ['`', '~']) {
      const prefix = ' '.repeat(indent);
      const text = [prefix + marker.repeat(3) + 'js', 'x'.repeat(30_000), prefix + marker.repeat(5)].join('\n');
      expect(markdownRenderPlan(text)).toEqual({codeRenderer:'pre',codeFenceCount:1,codeChars:30_000});
      expect(markdownRenderPlan(text, {streaming:true}).codeRenderer).toBe('shiki');
    }
  });
  it('counts CRLF payload without either line-ending character at the closing boundary', () => {
    expect(markdownRenderPlan('```js\r\n' + 'x'.repeat(30_000) + '\r\n```')).toEqual({codeRenderer:'pre',codeFenceCount:1,codeChars:30_000});
  });
  it.each([
    '    ```js\nx\n    ```',
    '```js\nx',
    '````js\nx\n```',
    '```js\nx\n~~~',
    '```bad`info\nx\n```',
  ])('does not count non-fences or unclosed blocks: %s', text => {
    expect(markdownRenderPlan(text)).toMatchObject({codeFenceCount:0,codeChars:0});
  });
  it('keeps shorter closers as content and resumes scanning after a real close', () => {
    expect(markdownRenderPlan('````js\nx\n```\ny\n````\n~~~\nz\n~~~')).toMatchObject({codeFenceCount:2,codeChars:8});
  });
  it('uses Shiki for ordinary settled messages', () => {
    expect(markdownRenderPlan('```ts\nconst ok = true;\n```')).toEqual({
      codeRenderer: 'shiki',
      codeFenceCount: 1,
      codeChars: 16,
    });
  });

  it('falls back to plain pre blocks for upstream heavy-history thresholds', () => {
    const manyFences = Array.from({ length: 32 }, () => '```ts\nx\n```').join('\n');
    expect(markdownRenderPlan('x'.repeat(120_000)).codeRenderer).toBe('pre');
    expect(markdownRenderPlan(`\`\`\`ts\n${'x'.repeat(60_000)}\n\`\`\``).codeRenderer).toBe('pre');
    expect(markdownRenderPlan(manyFences).codeRenderer).toBe('pre');
    expect(markdownRenderPlan(`\`\`\`ts\n${'x'.repeat(30_000)}\n\`\`\``).codeRenderer).toBe('pre');
  });

  it('keeps one renderer throughout streaming even when content crosses a threshold', () => {
    expect(markdownRenderPlan('x'.repeat(120_000), { streaming: true }).codeRenderer).toBe('shiki');
  });

  it.each([
    ['total text', 'x'.repeat(120_000)],
    ['total code', `\`\`\`ts\n${'x'.repeat(60_000)}\n\`\`\``],
    ['fence count', Array.from({ length: 32 }, () => '```ts\nx\n```').join('\n')],
    ['single fence', `\`\`\`ts\n${'x'.repeat(30_000)}\n\`\`\``],
  ])('pins Shiki while streaming across the %s threshold', (_threshold, text) => {
    expect(markdownRenderPlan(text, { streaming: true }).codeRenderer).toBe('shiki');
  });
});

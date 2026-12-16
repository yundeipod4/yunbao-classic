import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ThinkingBlock } from './ThinkingBlock';

const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
const rule = (selector: string) => css.slice(css.indexOf(`${selector} {`)).split('}')[0];

describe('2.1.1 message disclosure presentation', () => {
  it('aligns thinking and tools on the same 20px icon gutter and 8px gap', () => {
    expect(rule('.think')).toContain('--think-gutter: 20px');
    expect(rule('.tool-line')).toContain('--tl-gutter: 20px');
    expect(rule('.think-body-inner')).toContain('padding-left: calc(var(--think-gutter) + var(--think-gap))');
    expect(rule('.tl-body-inner')).toContain('padding-left: var(--tl-indent)');
    expect(rule('.tl-body-content')).toContain('padding-top: 6px');
    const html = renderToStaticMarkup(<ThinkingBlock text="原始思考" />);
    expect(html).toContain('class="think-ic"');
    expect(html).toContain('inert=""');
  });
  it('uses theme hairlines and the lighter official dialog overlay', () => {
    expect(rule('.ui-menu')).toContain('border: var(--p-hairline) solid var(--color-line)');
    expect(rule('.ui-card')).toContain('border: var(--p-hairline) solid var(--color-line)');
    expect(rule('.ui-dialog__overlay')).toContain('background: #0d111747');
    expect(rule('.a-msg-ft')).toContain('gap: 6px');
  });
});

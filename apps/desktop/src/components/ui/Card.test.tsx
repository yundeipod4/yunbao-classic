import { readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { Card, CardBody, CardFoot, CardHead } from './Card';

describe('fixed G2 Card', () => {
  it('keeps the default density while exposing the published compact consumer', () => {
    expect(renderToStaticMarkup(<Card>普通正文</Card>)).toContain('ui-card--md');
    const compact = renderToStaticMarkup(<Card size="sm"><CardBody>元数据</CardBody></Card>);
    expect(compact).toContain('ui-card--sm');
    expect(compact).not.toContain(' size=');
  });

  it('owns the shared head, body and foot anatomy', () => {
    const html = renderToStaticMarkup(
      <Card>
        <CardHead>标题</CardHead>
        <CardBody>正文</CardBody>
        <CardFoot>操作</CardFoot>
      </Card>,
    );

    expect(html).toContain('data-surface-owner="ui-card"');
    expect(html).toContain('class="ui-card__head"');
    expect(html).toContain('class="ui-card__body"');
    expect(html).toContain('class="ui-card__foot"');
  });

  it('uses the 2.1.1 density-aware hairline and preserves slot spacing', () => {
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

    expect(css).toMatch(/\.ui-card\s*\{[^}]*border:\s*var\(--p-hairline\) solid var\(--color-line\)[^}]*border-radius:\s*var\(--radius-md\)[^}]*overflow:\s*hidden/su);
    expect(css).toMatch(/\.ui-card__head\s*\{[^}]*padding:\s*10px 14px[^}]*border-bottom:\s*var\(--p-hairline\) solid var\(--color-line\)/su);
    expect(css).toMatch(/\.ui-card__head\s*\{[^}]*font-family:\s*var\(--font-ui\)[^}]*font-size:\s*var\(--text-sm\)[^}]*font-weight:\s*var\(--weight-medium\)/su);
    expect(css).toMatch(/\.ui-card__body\s*\{[^}]*padding:\s*14px/su);
    expect(css).toMatch(/\.ui-card__foot\s*\{[^}]*padding:\s*10px 14px[^}]*border-top:\s*var\(--p-hairline\) solid var\(--color-line\)/su);
    expect(css).toMatch(/\.ui-card\.is-elevated\s*\{[^}]*border-color:\s*transparent[^}]*box-shadow:\s*var\(--shadow-md\)/su);
  });
});

import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { Button } from './Button';
import { G2_LIVE_DIST_CSS } from '../../testSupport/g2LiveDistTestReference';

const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

describe('current dist-web Button', () => {
  it('uses the 2.1.1 capsule action and integrated shortcut without changing standard buttons', () => {
    const html = renderToStaticMarkup(
      <Button capsule shortcut="1" variant="primary">批准</Button>,
    );
    expect(G2_LIVE_DIST_CSS).toMatch(/\.cbtn-cap\[data-v-[^\]]+\]\{[^}]*min-width:24px;height:18px/u);
    expect(html).toContain('cbtn cbtn--primary');
    expect(html).toContain('class="cbtn-cap-text">1</span>');
    expect(html).not.toContain('ui-button--primary');
    expect(css).toMatch(/\.cbtn\s*\{[^}]*border:\s*none;/su);
    expect(css).toMatch(/\.cbtn--primary\s*\{[^}]*background:\s*var\(--color-send-bg\)/su);
    expect(css).toContain('backdrop-filter: blur(15px)');
  });
  it('owns semantic variant and exact size instead of accepting local geometry', () => {
    const html = renderToStaticMarkup(
      <Button variant="secondary" size="sm">取消</Button>,
    );

    expect(html).toContain('data-button-variant="secondary"');
    expect(html).toContain('data-button-size="sm"');
    expect(html).toContain('ui-button');
    expect(html).toContain('ui-button--sm');
    expect(html).toContain('ui-button--secondary');
    expect(html).not.toContain('font-semibold');
    expect(html).not.toContain('rounded-xl');
    expect(css).toMatch(/\.ui-button\s*\{[^}]*border:\s*1px solid transparent;/su);
  });

  it('supports the fixed G2 danger-soft and loading contracts', () => {
    const html = renderToStaticMarkup(
      <Button variant="danger-soft" loading>退出</Button>,
    );

    expect(html).toContain('data-button-variant="danger-soft"');
    expect(html).toContain('data-button-loading="true"');
    expect(html).toContain('disabled=""');
    expect(html).toContain('ui-spinner ui-spinner--sm ui-button__spinner');
    expect(html).toContain('ui-spinner__track');
    expect(html).toContain('ui-spinner__arc');
  });
});

import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { G2_LIVE_DIST_CSS } from '../testSupport/g2LiveDistTestReference';

const component = readFileSync(
  new URL('./ContinuationPicker.tsx', import.meta.url),
  'utf8',
);
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const fixedG2Css = G2_LIVE_DIST_CSS;

describe('memory continuation fixed-G2 presentation contract', () => {
  it('keeps Yunbao memory data behind one product command boundary', () => {
    expect(component).toContain("from '../services/memoryApi'");
    expect(component).toContain('setContinueFrom(c.run_id);');
    expect(component.match(/setContinueFrom\(c\.run_id\);/gu)).toHaveLength(1);
    expect(component).not.toMatch(/clutchState|clutchStore|useClutchState/iu);
    expect(component).not.toContain('默认 Clutch');
  });

  it('composes the fixed G2 dialog and input primitives without a second frame owner', () => {
    expect(component).toContain("from './ui/Dialog'");
    expect(component).toContain("from './ui/Input'");
    expect(component).toContain('<Dialog');
    expect(component).toContain('<Input');
    expect(component).toContain('panelClassName="g2-continuation-dialog"');
    expect(component).toContain('bodyClassName="g2-continuation-dialog__body"');
    expect(component).not.toContain('<FullscreenModalOverlay');
    expect(component).not.toContain('yunbao-dialog-surface');

    expect(fixedG2Css).toContain('.ui-dialog');
    expect(fixedG2Css).toContain('.ui-input');
    expect(fixedG2Css).toContain('.sessions .se');
  });

  it('owns only product-body layout while type, color and interaction use G2 tokens', () => {
    expect(css).toMatch(
      /\.g2-continuation-dialog__body\s*\{[^}]*padding:\s*4px 0 0;/su,
    );
    expect(css).toMatch(
      /\.g2-continuation-dialog__list\s*\{[^}]*padding:\s*0 8px 8px;/su,
    );
    expect(css).toMatch(
      /\.g2-continuation-dialog__item\s*\{[^}]*padding:\s*8px 12px;/su,
    );
    expect(css).toMatch(
      /\.g2-continuation-dialog__item-title[^{]*\{[^}]*font:\s*var\(--yunbao-g2-weight-medium\) var\(--yunbao-product-text-control\)\/1\.5 var\(--yunbao-font-ui\);/su,
    );
    expect(css).toMatch(
      /\.g2-continuation-dialog__item-preview[^{]*\{[^}]*font:\s*var\(--yunbao-g2-weight-regular\) var\(--yunbao-product-text-meta\)\/1\.5 var\(--yunbao-font-ui\);/su,
    );
    expect(css).toMatch(
      /\.g2-continuation-dialog__item[^{]*\{[^}]*border-radius:\s*var\(--yunbao-g2-radius-md\);[^}]*background:\s*transparent;/su,
    );
    expect(css).toMatch(
      /\.g2-continuation-dialog__item:hover[^{]*\{[^}]*border-color:\s*var\(--yunbao-g2-line\);[^}]*background:\s*var\(--yunbao-g2-hover\);/su,
    );
  });
});

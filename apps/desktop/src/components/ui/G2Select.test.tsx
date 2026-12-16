import { readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import {
  computeG2SelectMenuPlacement,
  G2Select,
  nextG2SelectEnabledIndex,
} from './G2Select';

const source = readFileSync(new URL('./G2Select.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
const tokenCss = readFileSync(new URL('../../styles/chatTokens.css', import.meta.url), 'utf8');

describe('fixed G2 Select', () => {
  it('uses the exact direct-dist combobox trigger and one portalled listbox owner', () => {
    const html = renderToStaticMarkup(
      <G2Select
        value="3d"
        options={[{ value: '3d', label: '3 天' }]}
        onChange={vi.fn()}
        ariaLabel="自动清理"
      />,
    );

    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-haspopup="listbox"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('class="g2-select g2-select--md"');
    expect(html).toContain('class="g2-select__trigger"');
    expect(html).toContain('class="g2-select__value"');
    expect(html).toContain('class="g2-select__value-text">3 天</span>');
    expect(source).toContain("import { createPortal } from 'react-dom'");
    expect(source).toContain('role="listbox"');
    expect(source).toContain('role="option"');
    expect(source).toContain("event.key === 'Escape' && open");
    expect(source.match(/onKeyDown=\{handleTriggerKeyDown\}/gu)).toHaveLength(2);
    expect(source).not.toContain('<select');
    expect(source).not.toContain('<option');
    expect(css).toMatch(/\.g2-select\s*\{[^}]*position:\s*relative;[^}]*font-family:\s*var\(--yunbao-font-ui\)/su);
    expect(css).toMatch(/\.g2-select__trigger\s*\{[^}]*border:\s*1px solid var\(--yunbao-g2-line-strong\);[^}]*background:\s*var\(--yunbao-g2-surface-raised\);[^}]*box-shadow:\s*var\(--yunbao-g2-shadow-xs\)/su);
    expect(css).toMatch(/\.g2-select--md\s*\{[^}]*height:\s*38px/su);
    expect(css).toMatch(/\.g2-select--sm \.g2-select__trigger\s*\{[^}]*font-size:\s*var\(--yunbao-product-text-code\)/su);
    expect(css).toMatch(/\.g2-select__menu\s*\{[^}]*position:\s*fixed;[^}]*z-index:\s*var\(--yunbao-g2-z-modal-dropdown\);[^}]*max-height:\s*260px;[^}]*padding:\s*4px;[^}]*border:\s*1px solid var\(--yunbao-g2-line\);[^}]*background:\s*var\(--yunbao-g2-surface-raised\);[^}]*box-shadow:\s*var\(--yunbao-g2-shadow-sm\)/su);
    expect(css).toMatch(/\.g2-select__option\s*\{[^}]*min-height:\s*32px;[^}]*padding:\s*4px 8px;[^}]*border-radius:\s*var\(--yunbao-g2-radius-select-option\)/su);
    expect(tokenCss).not.toContain('.yunbao-g2-select');
  });

  it('ports the fixed Dist viewport placement and enabled-option navigation', () => {
    expect(computeG2SelectMenuPlacement({
      anchor: { left: 920, top: 700, right: 1120, bottom: 738, width: 200 },
      menuHeight: 260,
      viewportWidth: 1024,
      viewportHeight: 768,
    })).toEqual({
      style: {
        left: '816px',
        width: '200px',
        top: 'auto',
        bottom: '72px',
      },
      flipUp: true,
    });

    const options = [
      { value: 'a', label: 'A', disabled: true },
      { value: 'b', label: 'B' },
      { value: 'c', label: 'C', disabled: true },
      { value: 'd', label: 'D' },
    ];
    expect(nextG2SelectEnabledIndex(options, 1, 1)).toBe(3);
    expect(nextG2SelectEnabledIndex(options, 3, 1)).toBe(1);
    expect(nextG2SelectEnabledIndex(options, 1, -1)).toBe(3);
  });

  it('keeps descriptions readable without exceeding the viewport at either edge', () => {
    const base = {anchor:{left:920,top:700,right:1120,bottom:738,width:200},menuHeight:260,viewportWidth:1024,viewportHeight:768,minWidth:360};
    expect(computeG2SelectMenuPlacement(base).style).toMatchObject({width:'360px',left:'656px',bottom:'72px'});
    expect(computeG2SelectMenuPlacement({...base,viewportWidth:320}).style).toMatchObject({width:'304px',left:'8px'});
    expect(computeG2SelectMenuPlacement({...base,anchor:{...base.anchor,left:-12}}).style.left).toBe('8px');
  });
});

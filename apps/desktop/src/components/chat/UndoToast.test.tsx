import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { G2_LIVE_DIST_CSS, G2_LIVE_DIST_JS } from '../../testSupport/g2LiveDistTestReference';
import { UndoToast } from './UndoToast';

const fixedCss = G2_LIVE_DIST_CSS;
const fixedJs = G2_LIVE_DIST_JS;

describe('fixed G2 conversation undo toast', () => {
  it('keeps the exact lightweight undo anatomy outside the transcript', () => {
    const html = renderToStaticMarkup(
      <UndoToast onDismiss={vi.fn()}>已回退 Agent 文件改动：answer.txt</UndoToast>,
    );

    expect(html).toContain('data-surface-owner="g2-undo-toast"');
    expect(html).toContain('class="undo-toast"');
    expect(html).toContain('role="status"');
    expect(html).toContain('class="undo-toast-text"');
    expect(html).toContain('已回退 Agent 文件改动：answer.txt');
    expect(html).not.toContain('yunbao-icon');
    expect(fixedJs).toContain('class:"undo-toast",role:"status"');
    expect(fixedJs).toContain('class:"undo-toast-text"');
  });

  it('ports the fixed G2 geometry and visual tokens exactly', () => {
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    expect(fixedCss).toMatch(/\.undo-toast\[data-v-[^\]]+\]\{position:absolute;left:50%;top:60px;transform:translate\(-50%\);padding:8px 14px;border-radius:var\(--radius-sm\);background:var\(--color-text\);color:var\(--bg\);font-size:var\(--ui-font-size-sm\);z-index:var\(--z-sticky\);box-shadow:var\(--shadow-sm\)\}/u);

    expect(css).toMatch(/\.undo-toast\s*\{[^}]*position:\s*absolute;[^}]*left:\s*50%;[^}]*top:\s*60px;[^}]*transform:\s*translate\(-50%\);/su);
    expect(css).toMatch(/\.undo-toast\s*\{[^}]*padding:\s*8px 14px;[^}]*border-radius:\s*var\(--radius-sm\);[^}]*background:\s*var\(--color-text\);[^}]*color:\s*var\(--bg\);/su);
    expect(css).toMatch(/\.undo-toast\s*\{[^}]*font-size:\s*var\(--ui-font-size-sm\);[^}]*z-index:\s*var\(--z-sticky\);[^}]*box-shadow:\s*var\(--shadow-sm\);/su);
    expect(css).not.toContain('.undo-toast-enter-active');
    expect(css).not.toContain('.g2-undo-toast');
  });

  it('keeps the fixed 3s lifetime without the retired abort-toast transition owner', () => {
    const source = readFileSync(new URL('./UndoToast.tsx', import.meta.url), 'utf8');
    expect(source).toContain('duration = 3_000');
    expect(source).toContain('window.setTimeout(() => dismissRef.current(), duration)');
    expect(source).not.toContain('setMotion');
    expect(source).toContain('<span className="undo-toast-text">{children}</span>');
  });
});

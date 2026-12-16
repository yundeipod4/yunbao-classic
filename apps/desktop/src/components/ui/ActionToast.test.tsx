import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { ActionToast } from './ActionToast';

describe('fixed G2 ActionToast', () => {
  it('ports the action body and shared close control without a local surface stack', () => {
    const html = renderToStaticMarkup(
      <ActionToast onDismiss={vi.fn()} dismissLabel="Dismiss">
        New result <button type="button">Open</button>
      </ActionToast>,
    );

    expect(html).toContain('data-surface-owner="g2-action-toast"');
    expect(html).toContain('class="g2-action-toast-host"');
    expect(html).toContain('class="g2-action-toast"');
    expect(html).toContain('class="g2-action-toast__body"');
    expect(html).toContain('g2-action-toast__close');
    expect(html).not.toMatch(/rounded-|shadow-|bg-surface|border-outline/u);
  });

  it('keeps exact fixed-G2 geometry in the stylesheet owner', () => {
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

    expect(css).toMatch(/\.g2-action-toast-host\s*\{[^}]*top:\s*calc\(48px \+ 8px\)[^}]*z-index:\s*var\(--yunbao-g2-z-toast\)/su);
    expect(css).toMatch(/\.g2-action-toast\s*\{[^}]*padding:\s*4px 6px 4px 14px[^}]*border:\s*\.5px solid var\(--yunbao-g2-line\)[^}]*border-radius:\s*var\(--yunbao-g2-radius-lg\)[^}]*box-shadow:\s*var\(--yunbao-g2-shadow-sm\)/su);
  });
});

import { readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { Dialog } from './Dialog';

const dialogSource = readFileSync(new URL('./Dialog.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

describe('current dist-web Dialog primitive', () => {
  it('gives confirmations an explicit entry target and blocks closing while the action is saving', () => {
    const app = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
    expect(app).toContain('initialFocus={hasInput ?');
    expect(app).toContain('data-prompt-confirm');
    expect(app).toContain('closeOnOverlay={!saving}');
    expect(app).toContain('closeOnEsc={!saving}');
    expect(app).toContain('closeDisabled={saving}');
  });
  it('owns the exact shared anatomy instead of requiring caller-built headers', () => {
    const html = renderToStaticMarkup(
      <Dialog
        title="共享标题"
        description="共享说明"
        onClose={() => undefined}
        footer={<button type="button">确认</button>}
      >
        正文
      </Dialog>,
    );

    expect(html).toContain('data-surface-owner="ui-dialog"');
    expect(html).toContain('ui-dialog ui-dialog--md');
    expect(html).toContain('ui-dialog__head');
    expect(html).toContain('ui-dialog__title');
    expect(html).toContain('ui-dialog__desc');
    expect(html).toContain('ui-dialog__close');
    expect(html).toContain('ui-dialog__body');
    expect(html).toContain('ui-dialog__foot');
    expect(html).not.toContain('yunbao-dialog-surface');
  });

  it('ports the G2 focus trap, Escape and focus restoration lifecycle', () => {
    expect(dialogSource).toContain('DIALOG_FOCUSABLE_SELECTOR');
    expect(dialogSource).toContain("event.key === 'Escape'");
    expect(dialogSource).toContain("event.key !== 'Tab'");
    expect(dialogSource).toContain('previouslyFocusedRef');
    expect(dialogSource).toContain('previouslyFocused.focus()');
    expect(dialogSource).toContain('panelRef.current?.focus()');
    expect(dialogSource).toContain('tabIndex={-1}');
  });

  it('supports explicit initial focus without resetting focus on callback or loading changes', () => {
    expect(dialogSource).toContain('initialFocus?: string | (() => HTMLElement | null);');
    expect(dialogSource).toContain('initialFocusRef');
    expect(dialogSource).toContain('onCloseRef.current()');
    expect(dialogSource).not.toContain('}, [closeOnEsc, onClose]);');
    expect(dialogSource).toContain("element.closest('[hidden], [inert]')");
  });

  it('locks the current md, lg, xl, fixed and flush frame variants', () => {
    expect(css).toMatch(/\.ui-dialog\s*\{[^}]*background:\s*var\(--color-surface-raised\)[^}]*border:\s*var\(--p-hairline\) solid var\(--color-line\)[^}]*border-radius:\s*var\(--radius-xl\)[^}]*box-shadow:\s*var\(--shadow-xl\)/su);
    expect(css).not.toContain('.ui-dialog--sm {');
    expect(css).toContain('.ui-dialog--md {');
    expect(css).toContain('.ui-dialog--lg {');
    expect(css).toContain('.ui-dialog--xl {');
    expect(css).toContain('.ui-dialog--fixed-height {');
    expect(css).not.toContain('.ui-dialog--grouped {');
    expect(css).toContain('.ui-dialog--flush .ui-dialog__body {');
  });

  it('exposes the current xl, fixed-height and flush variants through the sole React owner', () => {
    const html = renderToStaticMarkup(
      <Dialog size="xl" height="fixed" padded={false} onClose={() => undefined}>正文</Dialog>,
    );

    expect(html).toContain('ui-dialog--xl');
    expect(html).toContain('ui-dialog--fixed-height');
    expect(html).toContain('ui-dialog--flush');
  });

  it('uses the current centered overlay and removes the stale mobile bottom-sheet fork', () => {
    expect(css).toMatch(/\.ui-dialog__overlay\s*\{[^}]*align-items:\s*center[^}]*padding:\s*var\(--space-6\)[^}]*background:\s*#0d111747[^}]*animation:\s*kimi-dialog-overlay-in var\(--duration-base\) var\(--ease-out\)/su);
    expect(css).not.toContain('g2-dialog-sheet-up');
    expect(css).not.toContain('.g2-dialog-overlay');
  });
});

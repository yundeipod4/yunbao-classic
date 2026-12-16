import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { G2_LIVE_DIST_CSS } from '../../testSupport/g2LiveDistTestReference';

describe('current dist-web dialog surface contract', () => {
  it('retains the actual dist title weight and narrow bottom-sheet height on the shared owner', () => {
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    expect(G2_LIVE_DIST_CSS).toMatch(/\.ui-dialog__title[^{}]*\{[^}]*font-weight:500[^}]*line-height:var\(--leading-tight\)/u);
    expect(G2_LIVE_DIST_CSS).toContain('@media(max-width:640px){.ui-dialog__overlay');
    expect(G2_LIVE_DIST_CSS).toContain('max-height:calc(var(--app-height, 100dvh) * .86)');
    expect(G2_LIVE_DIST_CSS).toContain('height:calc(var(--app-height, 100dvh) * .86)');
    expect(css).toMatch(/@media \(max-width: 640px\)\s*\{\s*\.ui-dialog__overlay\s*\{\s*align-items: flex-end;\s*padding: 0;/u);
    expect(css).toContain('max-height: calc(var(--app-height, 100dvh) * .86);');
    expect(css).toContain('animation: ui-dialog-sheet-up var(--duration-slow) var(--ease-out);');
    expect(css).toContain('height: calc(var(--app-height, 100dvh) * .86);');
  });

  it('locks the direct overlay, frame radius and shadow', () => {
    const dialog = readFileSync(new URL('./Dialog.tsx', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    const tokens = readFileSync(new URL('../../styles/chatTokens.css', import.meta.url), 'utf8');

    expect(dialog).toContain('className="ui-dialog__overlay"');
    expect(dialog).toContain('event.target === event.currentTarget');
    expect(dialog).not.toContain('FullscreenModalOverlay');
    expect(tokens).toContain('--yunbao-g2-shadow-xl: 0 24px 64px rgba(16, 24, 40, 0.18), 0 8px 20px rgba(16, 24, 40, 0.1);');
    expect(css).toContain('.ui-dialog__overlay {');
    expect(css).toContain('padding: var(--space-6);');
    expect(css).toContain('background: #0d111747;');
    expect(css).toContain('box-shadow: var(--shadow-xl);');
  });

  it('routes PromptModal through the shared fixed G2 overlay and dialog anatomy', () => {
    const app = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
    const dialog = readFileSync(new URL('./Dialog.tsx', import.meta.url), 'utf8');

    expect(app).toContain("import { Dialog } from './components/ui/Dialog';");
    expect(app).toContain('<Dialog');
    expect(app).toContain('purpose="note-share"');
    expect(dialog).toContain('data-surface-owner="ui-dialog"');
    expect(dialog).toContain('className="ui-dialog__head"');
    expect(dialog).toContain('className={`ui-dialog__body');
    expect(dialog).toContain('className="ui-dialog__foot"');
    expect(app).not.toContain('<FullscreenModalOverlay');
    expect(app).not.toContain('yunbao-dialog-surface');
    expect(app).not.toContain('fixed inset-0 z-[120] flex items-center justify-center bg-on-surface/25');
    expect(app).not.toContain('rounded-[18px]');
    expect(app).not.toContain('fixed inset-0 bg-on-surface/40 backdrop-blur-[2px]');
    expect(app).not.toContain('uppercase tracking-wider text-on-surface');
  });
});

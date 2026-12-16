import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import { g2LiveCssDeclarations } from '../../testSupport/g2LiveDistTestReference';

const input = readFileSync(new URL('../ChatInputBar.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

describe('fixed G2 Composer toolbar contract', () => {
  it('keeps main chat configuration separate while retaining the existing compact composer toolbar', () => {
    const inputWrap = input.indexOf('className="yunbao-composer-input-wrap"');
    const toolbarLeft = input.indexOf('className="yunbao-composer-toolbar-left"');
    const configuration = input.indexOf('className="g2-composer-configuration"');
    const right = input.indexOf('{/* Right controls */}');

    expect(inputWrap).toBeGreaterThanOrEqual(0);
    expect(toolbarLeft).toBeGreaterThan(inputWrap);
    expect(right).toBeGreaterThan(toolbarLeft);
    expect(configuration).toBeGreaterThan(right);
    expect(input).toContain('workspaceControl === undefined ? configurationControls : null');
    expect(input).toContain('<span className="g2-permission-pill-label">{permissionLabel}</span>');
    expect(input).toContain('disabled={permissionLocked}');
    expect(input).toContain('permissionMenuOpen && !permissionLocked');
    expect(input).toContain('<G2Menu className="g2-permission-dropdown" ref={permissionMenuRef}>');
  });

  it('keeps Yunbao extensions available without occupying the default G2 toolbar', () => {
    expect(input).toContain("notesMode || scenarioId !== 'general'");
    expect(input).toContain('data-testid="open-scenario-picker"');
    expect(input).toContain('data-testid="clear-conversation-menu-item"');
    expect(input).toContain("voice.supported && plainChatControl === 'send'");
  });

  it('ports the fixed Composer input-wrap and independent toolbar geometry exactly', () => {
    expect(css).toMatch(/\.yunbao-composer-card\s*\{[^}]*container-type:\s*inline-size/s);
    expect(css).toMatch(/\.yunbao-composer-card\s*\{[^}]*border:\s*\.5px solid var\(--yunbao-g2-composer-line\)[^}]*border-radius:\s*var\(--yunbao-radius-composer\)[^}]*box-shadow:\s*var\(--yunbao-shadow-input\)/s);
    expect(input).toContain('className="yunbao-composer-input-wrap"');
    expect(input).toContain('className="yunbao-composer-input-row"');
    expect(input).toContain('className="yunbao-composer-toolbar"');
    expect(input).toContain('className="yunbao-composer-toolbar-left"');
    expect(css).toMatch(/\.yunbao-composer-input-wrap\s*\{[^}]*position:\s*relative[^}]*padding:\s*14px 16px 8px/s);
    expect(css).toMatch(/\.yunbao-composer-input-row\s*\{[^}]*display:\s*flex[^}]*align-items:\s*flex-start[^}]*gap:\s*8px/s);
    expect(css).toMatch(/\.yunbao-composer-toolbar\s*\{[^}]*display:\s*flex[^}]*justify-content:\s*space-between[^}]*gap:\s*8px[^}]*padding:\s*4px 8px 8px/s);
    expect(css).not.toMatch(/\.yunbao-composer-main\s*\{[^}]*display:\s*grid/s);
    expect(css).toMatch(/\.g2-permission-pill\s*\{[^}]*height:\s*32px[^}]*gap:\s*4px[^}]*padding:\s*0 12px[^}]*border:\s*\.5px solid transparent[^}]*border-radius:\s*var\(--yunbao-g2-radius-full\)[^}]*font:\s*var\(--yunbao-g2-weight-medium\) var\(--yunbao-product-text-code\)\/1 var\(--yunbao-font-ui\)/s);
    // The active direct Dist emits a base `line-height: 1` rule and then an equal-specificity
    // responsive Composer rule whose computed value is `--leading-normal`.
    expect(css).toMatch(/\.g2-model-pill\s*\{[^}]*height:\s*32px[^}]*gap:\s*4px[^}]*padding:\s*0 12px[^}]*border-radius:\s*var\(--yunbao-g2-radius-full\)[^}]*font:\s*var\(--yunbao-g2-weight-medium\) var\(--yunbao-product-text-control\)\/var\(--yunbao-g2-leading-normal\) var\(--yunbao-font-ui\)/s);
    expect(css).toMatch(/\.g2-model-dropdown\s*\{[^}]*bottom:\s*calc\(100% \+ 4px\)/s);
    expect(css).not.toMatch(/\.yunbao-composer-toolbar-left\s*>\s*div\s*>\s*button[^{]*\{[^}]*height:\s*32px/s);
    expect(css).not.toMatch(/\.yunbao-composer-toolbar-right\s*>\s*\[data-composer-accessory='context'\][^{]*\{[^}]*height:\s*(?:32|36)px/s);
  });

  it('uses the fixed CSS-owned 36px to 25vh autosize and 70vh expanded editor', () => {
    // Actual grow/shrink, wrapping, IME and shortcuts are covered by the browser
    // fixture. Do not pin the retired per-keystroke JS height implementation.
    for (const [selector, property, value] of [
      ['.yunbao-composer-input', 'min-height', '36px'],
      ['.yunbao-composer-input', 'max-height', '25vh'],
      ['.yunbao-composer-input', 'line-height', '1.5'],
      ['.yunbao-composer-card.is-expanded .yunbao-composer-input', 'min-height', '70vh'],
      ['.yunbao-composer-card.is-expanded .yunbao-composer-input', 'max-height', '70vh'],
    ]) expect(g2LiveCssDeclarations(selector, property, css)).toContainEqual({value, important:false, conditions:[]});
  });

  it('keeps the fixed 640px mobile dock insets and input-row gap', () => {
    expect(css).toMatch(/@media \(max-width:\s*640px\)\s*\{[\s\S]*?\.g2-chat-composer-host\s*\{[^}]*padding:\s*9px max\(12px, var\(--safe-right\)\) max\(24px, var\(--safe-bottom\)\) max\(12px, var\(--safe-left\)\)/s);
    expect(css).toMatch(/@media \(max-width:\s*640px\)\s*\{[\s\S]*?\.yunbao-composer-input-row\s*\{[^}]*gap:\s*6px[^}]*min-width:\s*0/s);
  });

  it('uses the exact G2 IconButton owner for the unified add trigger', () => {
    expect(input).toMatch(/<IconButton\s+size="md"\s+label=\{t\('Attach'\)\}/su);
    expect(input).not.toContain('className="flex h-7 w-7 items-center justify-center rounded-lg');
  });

  it('keeps fixed G2 queue, steer, Stop and Send as independent owners', () => {
    const rightControls = input.slice(
      input.indexOf('{/* Right controls */}'),
      input.indexOf('{/* ── Agent picker (@) ── */}'),
    );

    expect(input).toContain("type ComposerSubmitIntent = 'submit' | 'steer';");
    expect(input).toContain("handleSend('steer')");
    expect(input).toContain('queuedPromptCount > 0');
    expect(input).toContain('⌘/Ctrl+Enter 补充当前回合');
    expect(input).toContain("e.key === 'Enter' || e.key.toLowerCase() === 's'");
    expect(input).toContain('runtimeSteerAvailable');
    expect(rightControls).toContain('data-testid="chat-steer"');
    expect(rightControls).toContain('data-testid="chat-stop"');
    expect(rightControls).toContain('data-testid="chat-send"');
    expect(rightControls).not.toContain('停止/发送同一颗按钮');
    expect(rightControls).not.toContain('flex h-7 w-7');
    expect(rightControls.indexOf('data-testid="chat-stop"')).toBeLessThan(
      rightControls.indexOf('data-testid="chat-send"'),
    );
    expect(css).toMatch(/\.g2-composer-action\s*\{[^}]*width:\s*32px[^}]*height:\s*32px/s);
    expect(css).toMatch(/\.g2-composer-action\.is-send\s*>\s*\.yunbao-icon\s*\{[^}]*width:\s*28px[^}]*height:\s*28px/s);
    expect(css).toMatch(/\.g2-composer-action\.is-voice\s*>\s*\.yunbao-icon\s*\{[^}]*width:\s*16px[^}]*height:\s*16px/s);
    expect(css).toMatch(/\.g2-composer-action\.is-send\s*\{[^}]*background:\s*var\(--yunbao-g2-send-bg\)[^}]*color:\s*var\(--yunbao-g2-send-icon\)/s);
    expect(css).toMatch(/\.g2-composer-action\.is-stop\s*\{[^}]*border:\s*0[^}]*background:\s*var\(--yunbao-g2-line-soft\)[^}]*color:\s*var\(--yunbao-chat-state-danger\)[^}]*box-shadow:\s*var\(--yunbao-g2-shadow-xs\)/s);
  });

  it('removes local utility owners from the fixed G2 composer frame', () => {
    expect(input).toContain('className={`yunbao-composer-card ${');
    expect(input).toContain('className="yunbao-composer-input"');
    expect(input).toContain('className="yunbao-composer-toolbar"');
    expect(input).toContain('className="yunbao-composer-toolbar-right"');
    expect(input).toContain('className="g2-composer-context-accessory"');
    expect(css).toMatch(/\.yunbao-composer-card\s*\{[^}]*position:\s*relative[^}]*width:\s*100%/s);
    expect(css).toMatch(/\.yunbao-composer-toolbar-right\s*\{[^}]*display:\s*flex[^}]*align-items:\s*center/s);
    expect(css).toMatch(/\.yunbao-composer-toolbar-left\s*\{[^}]*flex:\s*none[^}]*padding-right:\s*8px/s);
    expect(css).not.toMatch(/\.yunbao-composer-toolbar-left\s*\{[^}]*overflow:\s*(?:hidden|clip|auto|scroll)/s);
    expect(css).toMatch(/\.yunbao-composer-toolbar-right\s*\{[^}]*flex:\s*1 1 auto[^}]*justify-content:\s*flex-end/s);
  });
});

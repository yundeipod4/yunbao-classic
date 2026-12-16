import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { G2Toast, G2TooltipBubble } from './G2Toast';

describe('fixed G2 floating notice primitives', () => {
  it('ports the fixed Toast DOM and exposes one semantic owner', () => {
    const html = renderToStaticMarkup(
      <G2Toast
        variant="danger"
        title="请求失败"
        message="请稍后重试"
        dismissLabel="关闭"
        onDismiss={() => {}}
      />,
    );

    expect(html).toContain('data-surface-owner="g2-toast"');
    expect(html).toContain('data-toast-variant="danger"');
    expect(html).toContain('class="g2-toast__icon"');
    expect(html).toContain('class="g2-toast__title"');
    expect(html).toContain('class="g2-toast__message"');
    expect(html).toContain('data-icon-button-size="sm"');
  });

  it('uses the exact fixed-G2 status glyphs and always renders the close action', () => {
    const success = renderToStaticMarkup(
      <G2Toast variant="success" title="完成" onDismiss={() => {}} />,
    );
    const danger = renderToStaticMarkup(
      <G2Toast variant="danger" title="失败" onDismiss={() => {}} />,
    );
    const source = readFileSync(new URL('./G2Toast.tsx', import.meta.url), 'utf8');

    expect(success).toContain('data-g2-icon-name="check"');
    expect(danger).toContain('data-g2-icon-name="close"');
    expect(source).not.toContain('{onDismiss ? (');
  });

  it('ports the fixed compact Tooltip bubble instead of inventing another dark pill', () => {
    const html = renderToStaticMarkup(
      <G2TooltipBubble>按住说话</G2TooltipBubble>,
    );

    expect(html).toContain('data-surface-owner="g2-tooltip"');
    expect(html).toContain('role="tooltip"');
    expect(html).toContain('g2-tooltip-bubble');
  });

  it('locks exact fixed G2 Toast and Tooltip geometry', () => {
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    const tokens = readFileSync(new URL('../../styles/chatTokens.css', import.meta.url), 'utf8');

    expect(css).toContain('.g2-toast {');
    expect(css).toContain('gap: 11px;');
    expect(css).toContain('width: 360px;');
    expect(css).toContain('padding: 13px 14px;');
    expect(css).toMatch(/\.g2-toast\s*\{[^}]*border:\s*\.5px solid var\(--yunbao-g2-line\);/su);
    expect(css).toContain('border-radius: var(--yunbao-g2-radius-lg);');
    expect(css).toContain('box-shadow: var(--yunbao-g2-shadow-sm);');
    expect(css).toContain('.g2-tooltip-bubble {');
    expect(css).toContain('padding: 4px 8px;');
    expect(css).toContain('font: var(--yunbao-product-text-meta)/1.35 var(--yunbao-font-ui);');
    expect(css).toContain('background: var(--yunbao-g2-tooltip-bg);');
    expect(css).toContain('color: var(--yunbao-g2-tooltip-text);');
    expect(tokens).toContain('--yunbao-g2-tooltip-bg: var(--yunbao-g2-text);');
    expect(tokens).toContain('--yunbao-g2-tooltip-text: var(--yunbao-g2-bg);');
    expect(tokens).toContain('--yunbao-g2-tooltip-text-muted: color-mix(in srgb, var(--yunbao-g2-bg) 70%, transparent);');
    expect(tokens).not.toMatch(/--yunbao-g2-tooltip-bg:\s*rgba\(/u);
    expect(tokens).not.toContain('--yunbao-g2-tooltip-text: #1f1f1f;');
    expect(tokens).not.toMatch(/--yunbao-g2-tooltip-text-muted:\s*rgba\(/u);
  });

  it('removes the reachable hand-written dark toast shells', () => {
    const input = readFileSync(new URL('../ChatInputBar.tsx', import.meta.url), 'utf8');
    const app = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
    const feed = readFileSync(new URL('../ChatFeed.tsx', import.meta.url), 'utf8');

    expect(input).toContain("import { G2Toast, G2TooltipBubble } from './ui/G2Toast';");
    expect(input).not.toContain('bg-on-surface text-on-primary');
    expect(input).not.toContain('rounded-xl border border-outline-variant bg-on-surface');
    expect(app).toContain("import { G2Toast } from './components/ui/G2Toast';");
    expect(app).not.toContain('rounded-xl bg-on-surface text-on-primary');
    expect(feed).toContain("import { G2Toast } from './ui/G2Toast';");
    expect(feed).not.toContain('fixed bottom-24 left-1/2 -translate-x-1/2 z-[100] px-3.5 py-2');
  });
});

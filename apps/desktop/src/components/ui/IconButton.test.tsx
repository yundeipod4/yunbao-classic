import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { IconButton } from './IconButton';
import { YunbaoIcon } from './YunbaoIcon';

describe('current dist-web IconButton primitive', () => {
  it.each([
    ['sm', '26'],
    ['md', '32'],
    ['lg', '44'],
  ] as const)('owns the %s control geometry', (size, pixels) => {
    const html = renderToStaticMarkup(
      <IconButton size={size} label="更多">
        <YunbaoIcon name="more_horiz" role="control" />
      </IconButton>,
    );

    expect(html).toContain(`data-icon-button-size="${size}"`);
    expect(html).toContain(`class="ui-icon-button ui-icon-button--${size}"`);
    expect(html).not.toContain('--g2-icon-button-size');
    expect(html).toContain('aria-label="更多"');
    expect(html).toContain('class="g2-tooltip-trigger"');

    const indexCss = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    expect(indexCss).toMatch(new RegExp(`\\.ui-icon-button--${size}\\s*\\{[^}]*width:\\s*${pixels}px;[^}]*height:\\s*${pixels}px;`, 'su'));
  });

  it('matches the fixed G2 border, radius, icon scale and rejects local header geometry', () => {
    const source = readFileSync(new URL('./IconButton.tsx', import.meta.url), 'utf8');
    const indexCss = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

    expect(source).not.toContain('ICON_BUTTON_SIZE_PX');
    expect(source).not.toContain('CSSProperties');
    expect(source).toContain("import { G2Tooltip }");
    expect(source).toContain('<G2Tooltip content={title ?? label}');
    expect(source).toContain('title,');
    expect(source).not.toContain('title={title}');
    expect(indexCss).toMatch(/\.ui-icon-button\s*\{[^}]*border:\s*var\(--p-hairline\) solid transparent;[^}]*border-radius:\s*var\(--radius-md\)/su);
    expect(indexCss).toMatch(/\.ui-icon-button:hover:not\(:disabled\)\s*\{[^}]*background:\s*color-mix\(in srgb, var\(--color-text\) 8%, transparent\)/su);
    expect(indexCss).toMatch(/\.ui-icon-button\[aria-pressed=['"]?true['"]?\]\s*\{[^}]*background:\s*var\(--color-selected\);[^}]*color:\s*var\(--color-text\);/su);
    expect(indexCss).toMatch(/\.ui-icon-button\[aria-pressed=['"]?true['"]?\]:hover\s*\{[^}]*background:\s*var\(--color-selected-hover\);/su);
    expect(indexCss).not.toContain('.ui-icon-button--xs');
    expect(indexCss).toMatch(/\.ui-icon-button--sm\s*\{[^}]*border-radius:\s*var\(--radius-sm\)/su);
    expect(indexCss).toMatch(/\.ui-icon-button--lg svg\s*\{[^}]*width:\s*var\(--p-ic-lg\);[^}]*height:\s*var\(--p-ic-lg\)/su);
    expect(indexCss).not.toContain('.yunbao-chat-header .ui-icon-button {');
  });

  it('is the sole reachable icon-button owner across product surfaces', () => {
    const sources = [
      '../HandoffCard.tsx',
      '../ChatFeed.tsx',
      '../NotesMode.tsx',
      '../ArtifactRevisionTrigger.tsx',
      '../ScratchDiscussionPanel.tsx',
      '../YunbaoFeaturePanel.tsx',
    ].map((path) => readFileSync(new URL(path, import.meta.url), 'utf8'));

    expect(sources.join('\n')).not.toContain('yunbao-icon-button');
    const indexCss = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    expect(indexCss.includes('.yunbao-icon-button')).toBe(false);
  });
});

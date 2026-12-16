import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  DIRECT_DIST_ICON_SIZES,
  G2_ICON_BODIES,
} from './G2IconGlyph';
import {
  isLegacyIconMapped,
  resolveYunbaoIconName,
  YUNBAO_ICON_NAMES,
  YUNBAO_G2_ICON_MAP,
  YunbaoIcon,
  yunbaoIconSize,
} from './YunbaoIcon';

describe('YunbaoIcon design system', () => {
  it('uses only generated direct-dist optical roles with no legacy pixel override path', () => {
    expect(yunbaoIconSize('metadata')).toBe(DIRECT_DIST_ICON_SIZES.small);
    expect(yunbaoIconSize('control')).toBe(DIRECT_DIST_ICON_SIZES.medium);
    expect(yunbaoIconSize('navigation')).toBe(DIRECT_DIST_ICON_SIZES.medium);
    expect(yunbaoIconSize('empty')).toBe(DIRECT_DIST_ICON_SIZES.large);

    const source = readFileSync(new URL('./YunbaoIcon.tsx', import.meta.url), 'utf8');
    expect(source).not.toContain('legacySizeOverride');
    expect(source).not.toContain('legacyUiIconSizeFromClassName');
    expect(source).not.toContain('normalizeUiIconSize');
    expect(source).not.toMatch(/pointer-events-none|shrink-0|inline-block|animate-spin/u);
  });

  it('keeps ordinary icon geometry and opt-in spin on the semantic CSS owner', () => {
    const source = readFileSync(new URL('./YunbaoIcon.tsx', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    const html = renderToStaticMarkup(createElement(YunbaoIcon, {
      name: 'refresh',
      spin: true,
    }));

    expect(html).toContain('class="yunbao-icon is-spinning"');
    expect(css).toMatch(/\.yunbao-icon\s*\{[^}]*display:\s*inline-block;[^}]*flex:\s*none;[^}]*pointer-events:\s*none;/su);
    expect(css).toMatch(/\.yunbao-icon\.is-spinning\s*\{[^}]*animation:\s*yunbao-icon-rotate 0\.85s linear infinite;/su);
    expect(css).toContain('@keyframes yunbao-icon-rotate');
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.yunbao-icon\.is-spinning\s*\{[^}]*animation:\s*none;/su);
    expect(source).not.toContain("className.includes('animate-spin')");
  });

  it('resolves dynamic product metadata through the canonical registry', () => {
    expect(resolveYunbaoIconName('settings')).toBe('settings');
    expect(resolveYunbaoIconName('travel_explore')).toBe('travel_explore');
    expect(resolveYunbaoIconName('expand_less')).toBe('expand_less');
    expect(resolveYunbaoIconName('unknown-product-icon')).toBe('help');
  });

  it.each([
    'all_inclusive',
    'approval',
    'arrow_forward',
    'auto_fix_high',
    'delete_sweep',
    'drive_file_move',
    'flag',
    'folder_search',
    'fullscreen',
    'link',
    'map_pin',
    'quote',
    'search',
    'send',
    'segment',
    'summarize',
    'target',
    'title',
    'travel_explore',
    'tune',
    'undo',
    'view_list',
    'circle',
  ])('renders product icon %s without the question-mark fallback', (name) => {
    expect(isLegacyIconMapped(name)).toBe(true);
  });

  it('renders navigation icons at the fixed G2 medium size rather than legacy pixel classes', () => {
    const html = renderToStaticMarkup(
      createElement(YunbaoIcon, {
        name: 'settings',
        role: 'navigation',
        className: 'text-[11px]',
      }),
    );

    expect(html).toContain('width="16"');
    expect(html).toContain('height="16"');
    expect(html).toContain('data-icon-role="navigation"');
    expect(html).toContain('data-icon-source="lucide"');
    expect(html).toContain('data-icon-glyph="settings"');
    expect(html).toContain('data-g2-icon-name="setting"');
    expect(html).not.toContain('stroke-width="1.5"');
  });

  it.each([
    ['more_horiz', 'more', 'ellipsis'],
    ['folder_open', 'folder-open', 'folder-open'],
    ['terminal', 'terminal', 'terminal'],
  ] as const)('uses the licensed glyph assigned to %s', (name, intent, glyph) => {
    const markup = renderToStaticMarkup(createElement(YunbaoIcon, { name }));
    expect(markup).toContain('data-icon-source="lucide"');
    expect(markup).toContain(`data-g2-icon-name="${intent}"`);
    expect(markup).toContain(`data-icon-glyph="${glyph}"`);
    expect(markup).toContain(G2_ICON_BODIES[intent]);
  });

  it('includes every active direct-dist settings navigation glyph', () => {
    expect(G2_ICON_BODIES).toHaveProperty('sliders');
    expect(G2_ICON_BODIES).toHaveProperty('robot');
    expect(G2_ICON_BODIES).toHaveProperty('user');
    expect(G2_ICON_BODIES).toHaveProperty('bolt');
    expect(G2_ICON_BODIES).toHaveProperty('microscope');
    expect(G2_ICON_BODIES).toHaveProperty('flask');
    expect(G2_ICON_BODIES).toHaveProperty('archive');
  });

  it.each([
    ['side_panel', 'right-panel'],
    ['person', 'user'],
    ['add_circle', 'add'],
    ['cancel', 'close'],
  ] as const)('keeps the reference intent for %s on a licensed resource', (name, g2Name) => {
    const html = renderToStaticMarkup(createElement(YunbaoIcon, { name }));
    expect(html).toMatch(/data-icon-source="(?:yunbao|lucide)"/u);
    expect(html).toContain(`data-g2-icon-name="${g2Name}"`);
    expect(html).not.toContain('stroke-width="1.5"');
  });

  it.each([
    'delete',
    'visibility',
    'history',
    'lightbulb',
    'museum',
    'upload_file',
  ] as const)('keeps Yunbao-only %s inside the fixed G2 icon mechanism', (name) => {
    const html = renderToStaticMarkup(createElement(YunbaoIcon, { name }));
    expect(html).toContain('data-icon-source="lucide"');
    expect(html).not.toContain('stroke-width="1.5"');
  });

  it('has no second Lucide icon renderer behind the G2 registry', () => {
    const source = readFileSync(new URL('./YunbaoIcon.tsx', import.meta.url), 'utf8');
    const packageJson = readFileSync(new URL('../../../package.json', import.meta.url), 'utf8');
    expect(source).not.toContain("from 'lucide-react'");
    expect(source).not.toContain('strokeWidth={1.5}');
    expect(packageJson).not.toContain('lucide-react');
  });

  it.each(YUNBAO_ICON_NAMES)('renders registered intent %s through the single G2 owner', (name) => {
    const html = renderToStaticMarkup(createElement(YunbaoIcon, { name }));
    if (name === 'progress_activity') {
      expect(html).toContain('data-icon-source="yunbao"');
    } else {
      expect(html).toMatch(/data-icon-source="(?:yunbao|lucide)"/u);
      expect(html).toContain(G2_ICON_BODIES[YUNBAO_G2_ICON_MAP[name]]);
    }
    expect(html).not.toContain('class="lucide');
  });

  it('uses the exact G2 SVG ring spinner for progress instead of a Lucide loader', () => {
    const html = renderToStaticMarkup(createElement(YunbaoIcon, {
      name: 'progress_activity',
      role: 'control',
    }));

    expect(html).toContain('class="ui-spinner ui-spinner--md');
    expect(html).toContain('data-icon-source="yunbao"');
    expect(html).toContain('class="ui-spinner__track"');
    expect(html).toContain('class="ui-spinner__arc"');
    expect(html).not.toContain('lucide-loader-circle');

    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.ui-spinner--md\s*\{[^}]*width:\s*18px[^}]*height:\s*18px/su);
    expect(css).not.toContain('ui-spinner-rotate');
    const spinner = readFileSync(new URL('./G2Spinner.tsx', import.meta.url), 'utf8');
    expect(spinner).toContain('duration: 850, iterations: Infinity');
    expect(spinner).toContain('animation.startTime = 0');
    expect(spinner).toContain("motion.removeEventListener('change', syncMotion)");
    expect(spinner).toContain('animation?.cancel()');
  });

  it.each([
    ['glob', 'file-search'],
    ['pencil', 'pencil'],
    ['help-circle', 'circle-help'],
    ['git-pull-request', 'git-pull-request'],
  ] as const)('keeps the %s tool recognizable', (name, glyph) => {
    const html = renderToStaticMarkup(createElement(YunbaoIcon, { name }));
    expect(html).toContain('data-icon-source="lucide"');
    expect(html).toContain(`data-icon-glyph="${glyph}"`);
    expect(html).not.toContain('stroke-width="1.5"');
  });
});

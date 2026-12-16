import { existsSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

describe('fixed G2 primitive ownership', () => {
  it('has no umbrella Workbench primitive or legacy generic card owner', () => {
    expect(existsSync(new URL('./WorkbenchPrimitives.tsx', import.meta.url))).toBe(false);

    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    expect(css).not.toContain('.yunbao-surface-card');
    expect(css).not.toContain('.yunbao-interactive-card');
    expect(css).not.toContain('.yunbao-g2-card');
  });

  it('makes the feature surface consume fine-grained fixed G2 owners directly', () => {
    const feature = readFileSync(new URL('../YunbaoFeaturePanel.tsx', import.meta.url), 'utf8');

    for (const owner of ['TopBar', 'IconButton', 'Dialog', 'Card', 'EmptyState'] as const) {
      expect(feature).toContain(`from './ui/${owner}'`);
    }
    expect(feature).not.toContain('WorkbenchPrimitives');
    expect(feature).not.toContain('yunbao-surface-card');
  });

  it('keeps the application feature close action on the exact IconButton owner', () => {
    const app = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');

    expect(app).toContain('className="yunbao-feature-overlay-close"');
    expect(app).toContain("from './components/ui/IconButton'");
    expect(app).not.toContain('top-[6px]');
  });
});

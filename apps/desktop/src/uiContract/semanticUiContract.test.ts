import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { PRODUCT_SURFACE_MANIFEST } from './productSurfaceManifest';

const SOURCE_PREFIX = 'apps/desktop/src/';

function readOwner(owner: string): string {
  const relative = owner.startsWith(SOURCE_PREFIX) ? owner.slice(SOURCE_PREFIX.length) : owner;
  return readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');
}

describe('semantic UI guard', () => {
  it('keeps every registered presentation module off legacy transition and font shortcuts', () => {
    const modules = [...new Set(PRODUCT_SURFACE_MANIFEST.flatMap(
      (surface) => [...surface.owners, ...surface.members],
    ))];
    for (const modulePath of modules) {
      const source = readOwner(modulePath);
      expect(source, `${modulePath} revived transition-all`).not.toMatch(/\btransition-all\b/u);
      expect(source, `${modulePath} bypassed the product font contract`).not.toMatch(/\bfont-(?:sans|serif)\b/u);
      const arbitraryFamilies: string[] = [
        ...(source.match(/\[font-family:[^\]]+\]/gu) ?? []),
      ];
      expect(
        arbitraryFamilies.filter((value) => !value.includes('var(--yunbao-font-')),
        `${modulePath} introduced a local font family`,
      ).toEqual([]);
    }
  });

  it('keeps the root and portal-inherited text on the same Yunbao font owner', () => {
    const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    expect(indexCss).toContain('body {');
    expect(indexCss).toContain('font-family: var(--yunbao-font-ui)');
    expect(indexCss).toContain('overflow-x: hidden');
  });
});

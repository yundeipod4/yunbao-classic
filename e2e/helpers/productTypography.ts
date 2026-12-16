import { expect, type Page } from '@playwright/test';

/** Custom product surfaces retain their roles, but consume the same appearance
 * owner and packaged faces as the separately compared 2.1.1 components. */
export async function checkProductTypography(page: Page, theme: 'light' | 'dark',
  roles: { selector: string; offset: number; mono?: boolean; reading?: boolean }[]) {
  const measurements = [];
  for (const [scale, base] of [['small', 12], ['medium', 14], ['large', 16], ['xlarge', 18]] as const) {
    await page.evaluate(async ({ scale, theme }) => {
      const { applyDocumentAppearance } = await import('/src/services/documentAppearance.ts');
      applyDocumentAppearance(document.documentElement, scale, 'macos', theme);
      await document.fonts.ready;
    }, { scale, theme });
    const values = [];
    for (const role of roles) {
      const node = page.locator(role.selector).first();
      await expect(node).toBeVisible();
      const value = await node.evaluate(node => {
        const css = getComputedStyle(node);
        return Object.fromEntries(['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'color']
          .map(key => [key, css[key as any]]));
      });
      expect(value.fontFamily).toContain(role.mono ? 'JetBrains Mono Variable'
        : role.reading ? 'system-ui' : 'Schibsted Grotesk Variable');
      expect(value.fontSize, `${scale}: ${role.selector}`).toBe(`${base + role.offset}px`);
      expect(Number.parseFloat(value.lineHeight)).toBeGreaterThanOrEqual(base + role.offset);
      values.push({ selector: role.selector, ...value });
    }
    measurements.push({ scale, values });
  }
  return measurements;
}

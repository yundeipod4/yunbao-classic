import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const visualGate = readFileSync(
  new URL('../../../../e2e/tests/desktop/g2-visual-gate.spec.ts', import.meta.url),
  'utf8',
);

describe('installed direct-dist visual gate contract', () => {
  it('measures approved CSS Working geometry and sealing without a canvas lifecycle', () => {
    expect(visualGate).toContain('working-css-980');
    expect(visualGate).toContain('working-css-sealed-980');
    expect(visualGate).toContain("width: 24, height: 16.125, gap: '12px'");
    expect(visualGate).toContain('eyes: 2, canvasCount: 0');
    expect(visualGate).toContain("expect(await page.locator('.wi-face').count()).toBe(0)");
    expect(visualGate).not.toContain('RIVE_MASCOT_CONTENT_SCALE');
    expect(visualGate).not.toContain('resolveRiveCanvasPixelRatio');
  });

  it('keeps geometry, lifecycle and no-flash evidence in the real four-width gate', () => {
    expect(visualGate).toContain('expect(workingGeometry).toEqual');
    expect(visualGate).toContain("display: 'inline-flex'");
    expect(visualGate).toContain("'[data-testid=\"working-indicator\"]'");
    expect(visualGate).toContain("'[data-message-role=\"user\"] .u-bub'");
    expect(visualGate).toContain('window.__g2SessionContinuitySamples');
    expect(visualGate).toContain('for (const width of [438, 640, 980, 1440])');
  });
});

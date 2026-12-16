import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

describe('ChatFeed fixed-G2 surface ownership', () => {
  const source = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

  it('uses the shared Banner for inline warnings and archived-state explanation', () => {
    expect(source).toContain("from './ui/Banner'");
    expect(source).toContain('<Banner variant="warning"');
    expect(source).toContain('data-testid="workspace-readonly-banner"');
    expect(source).not.toContain('data-testid="workspace-view-readonly-label"');
  });

  it('uses the shared Toast for minimized artifact progress without a legacy glass pill', () => {
    expect(source).toContain('className="g2-artifact-minimized"');
    expect(source).toContain('data-testid="artifact-minimized-toast"');
    expect(source).not.toContain('backdrop-blur-xl');
    expect(css).toMatch(/\.g2-artifact-minimized\s*\{[^}]*position:\s*fixed[^}]*right:\s*24px[^}]*bottom:\s*24px/s);
  });
});

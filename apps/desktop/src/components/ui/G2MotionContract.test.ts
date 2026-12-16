import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const sourceRoot = path.resolve(__dirname, '../..');
const indexCssPath = path.resolve(sourceRoot, 'index.css');

function reachablePresentationSources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) return reachablePresentationSources(absolutePath);
    if (!/\.(?:css|tsx?)$/u.test(entry.name) || /\.test\./u.test(entry.name)) return [];
    return [absolutePath];
  });
}

describe('active direct-dist transient motion contract', () => {
  it('removes the legacy Yunbao popover and dialog animation owners globally', () => {
    for (const filePath of reachablePresentationSources(sourceRoot)) {
      const source = readFileSync(filePath, 'utf8');
      expect(source, path.relative(sourceRoot, filePath)).not.toMatch(
        /yunbao-(?:popover-in|dialog-in|motion-popover)/u,
      );
    }
  });

  it('pins menus to the exact fixed Dist scale, shift, duration and easing', () => {
    const css = readFileSync(indexCssPath, 'utf8');

    expect(css).toMatch(
      /@keyframes g2-popover-in\s*\{\s*from\s*\{\s*opacity:\s*0;\s*transform:\s*scale\(\.97\) translateY\(var\(--menu-pop-shift, -2px\)\);\s*\}\s*to\s*\{\s*opacity:\s*1;\s*transform:\s*scale\(1\) translateY\(0\);\s*\}\s*\}/su,
    );
    expect(css).toMatch(
      /\.g2-popover-in-up\s*\{[^}]*--menu-pop-shift:\s*2px;[^}]*animation:\s*g2-popover-in var\(--yunbao-g2-duration-base\) var\(--yunbao-ease-out\) both;/su,
    );
    expect(css).toMatch(
      /\.g2-popover-in-down(?:-right)?\s*\{[^}]*--menu-pop-shift:\s*-2px;[^}]*animation:\s*g2-popover-in var\(--yunbao-g2-duration-base\) var\(--yunbao-ease-out\) both;/su,
    );
  });

  it('pins Dialog to the exact current Dist card entrance without a legacy owner', () => {
    const css = readFileSync(indexCssPath, 'utf8');

    expect(css).toMatch(
      /@keyframes kimi-card-in\s*\{\s*from\s*\{\s*opacity:\s*0;\s*transform:\s*translateY\(8px\) scale\(0?\.995\);\s*\}\s*to\s*\{\s*opacity:\s*1;\s*transform:\s*translateY\(0\) scale\(1\);\s*\}\s*\}/su,
    );
    expect(css).toMatch(
      /\.ui-dialog\s*\{[^}]*animation:\s*kimi-card-in var\(--duration-slow\) var\(--ease-out\);/su,
    );
    expect(css).not.toContain('.g2-dialog-in');
    expect(css).not.toContain('@keyframes g2-dialog-in');
  });
});

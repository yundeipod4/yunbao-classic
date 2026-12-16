import { readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { G2BottomSheet } from './G2BottomSheet';

const source = readFileSync(new URL('./G2BottomSheet.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
const tokens = readFileSync(new URL('../../styles/chatTokens.css', import.meta.url), 'utf8');

describe('active direct-dist BottomSheet', () => {
  it('owns the exact sheet anatomy and stays absent while closed', () => {
    expect(renderToStaticMarkup(
      <G2BottomSheet open={false} label="项目与会话" onClose={() => undefined}>
        内容
      </G2BottomSheet>,
    )).toBe('');

    const html = renderToStaticMarkup(
      <G2BottomSheet open label="项目与会话" title="设置" onClose={() => undefined}>
        内容
      </G2BottomSheet>,
    );
    expect(html).toContain('class="g2-mobile-sheet-root"');
    expect(html).toContain('class="g2-mobile-sheet-scrim"');
    expect(html).toContain('class="g2-mobile-sheet-panel"');
    expect(html).toContain('class="g2-mobile-sheet-grab"');
    expect(html).toContain('class="g2-mobile-sheet-body"');
  });

  it('pins the exact Dist scrim, hairline, app-height and safe-area geometry', () => {
    expect(tokens).toContain('--yunbao-g2-sheet-scrim: rgba(0, 0, 0, 0.6);');
    expect(tokens).toMatch(
      /html\[data-color-scheme="dark"\]\s*\{[^}]*--yunbao-g2-sheet-scrim:\s*rgba\(0, 0, 0, 0\.75\);/su,
    );
    expect(css).toMatch(/\.g2-mobile-sheet-scrim\s*\{[^}]*background:\s*var\(--yunbao-g2-sheet-scrim\);/su);
    expect(css).toMatch(/\.g2-mobile-sheet-panel\s*\{[^}]*max-height:\s*calc\(var\(--app-height, 100dvh\) \* \.86\);[^}]*border:\s*\.5px solid var\(--yunbao-g2-line\);/su);
    expect(css).toMatch(/\.g2-mobile-sheet-body\s*\{[^}]*padding-bottom:\s*max\(16px, var\(--safe-bottom\)\);/su);
  });

  it('keeps the exact enter/leave endpoint and unloads only after close motion', () => {
    expect(source).toContain('const [present, setPresent] = useState(open);');
    expect(source).toContain('const [closing, setClosing] = useState(false);');
    expect(source).toContain('onAnimationEnd={finishClose}');
    expect(source).toContain("closing ? ' is-closing' : ''");
    expect(css).toMatch(/\.g2-mobile-sheet-root\.is-closing\s*\{[^}]*animation:\s*g2-mobile-sheet-fade-out var\(--yunbao-g2-duration-slow\) var\(--yunbao-ease-out\) both;/su);
    expect(css).toMatch(/\.g2-mobile-sheet-root\.is-closing \.g2-mobile-sheet-panel\s*\{[^}]*animation:\s*g2-mobile-sheet-fall var\(--yunbao-g2-duration-slow\) var\(--yunbao-ease-out\) both;/su);
    expect(css).toMatch(/@keyframes g2-mobile-sheet-fall\s*\{\s*from\s*\{\s*transform:\s*translateY\(0\);\s*\}\s*to\s*\{\s*transform:\s*translateY\(102%\);/su);
  });
});

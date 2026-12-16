import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const REFERENCE_FONT_HASHES = {
  'SchibstedGrotesk-Italic_wght_-DjkBGo1z.woff2': 'da16fdbb94a068ef75d1a27b5b136234bf0930e51ec24e8bf05ac1964e968d6c',
  'SchibstedGrotesk_wght_-DIzGrWVg.woff2': '2b3e47ab920343dfac1030548c09056f857bde58054202a2e64faef75dbb506a',
  'NotoSansSC_wght_-BkPpiACN.woff2': '43c2f58299a21aaa962886e536c9e69f3c284f6cb6be39c57ce54a89d05205aa',
  'JetBrainsMono-cyrillic.woff2': 'd274604c40757f98f07df623a8b8fb5194508a6fa4f5413a7a107f09e3b7452a',
  'JetBrainsMono-greek.woff2': 'ee863198077f3093ffa81c072581cc4bd608a04e60a8a9c0b846396ce4f14109',
  'JetBrainsMono-latin-ext.woff2': '79bfdab9ba467e26eea4122e6f2567e188dd8a09a8c730d501fc487c4ab99c6e',
  'JetBrainsMono-latin.woff2': '18be452724bfdc236c074ca94a249a7f41a86752c7d04ab258ce9ed5651f6a7e',
  'JetBrainsMono-vietnamese.woff2': '2288795da89dd97e648954b96e22b4501bd85dfc453264460b252f888b582ca2',
} as const;

describe('G2 reference font assets', () => {
  it('packages byte-identical reference fonts instead of relying on local installs', () => {
    for (const [filename, expectedHash] of Object.entries(REFERENCE_FONT_HASHES)) {
      const bytes = readFileSync(new URL(`../../public/fonts/${filename}`, import.meta.url));
      expect(createHash('sha256').update(bytes).digest('hex'), filename).toBe(expectedHash);
    }

    const fontFiles = readdirSync(new URL('../../public/fonts/', import.meta.url));
    expect(fontFiles).not.toEqual(expect.arrayContaining([
      'inter-latin-opsz-normal-BwkfbSeq.woff2',
      'inter-latin-opsz-italic-BbqH_2Ar.woff2',
    ]));
  });

  it('loads the packaged font files through the canonical chat font families', () => {
    const css = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');
    expect(css).toContain('url("/fonts/SchibstedGrotesk_wght_-DIzGrWVg.woff2")');
    expect(css).toContain('url("/fonts/SchibstedGrotesk-Italic_wght_-DjkBGo1z.woff2")');
    expect(css).toContain('url("/fonts/NotoSansSC_wght_-BkPpiACN.woff2")');
    expect(css).toContain('url("/fonts/JetBrainsMono-latin.woff2")');
    expect(css).toContain('font-family: "Schibsted Grotesk Variable"');
    expect(css).toContain('font-family: "Noto Sans SC Variable"');
    expect(css).toContain('font-family: "JetBrains Mono Variable"');
    expect(css).not.toContain('font-family: "Inter Variable"');
  });
});

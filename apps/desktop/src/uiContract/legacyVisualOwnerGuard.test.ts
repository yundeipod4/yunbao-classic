import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { G2_LIVE_DIST_CSS } from '../testSupport/g2LiveDistTestReference';

const desktopRoot = new URL('../', import.meta.url);
const componentsRoot = new URL('../components/', import.meta.url);
const platformRoot = new URL('../platform/', import.meta.url);

function productionTsxFiles(directory: URL): string[] {
  const root = directory.pathname;
  const files: string[] = [];
  const visit = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        visit(path);
      } else if (entry.name.endsWith('.tsx') && !entry.name.includes('.test.')) {
        files.push(path);
      }
    }
  };
  visit(root);
  return files;
}

const productionFiles = [
  ...productionTsxFiles(componentsRoot),
  ...productionTsxFiles(platformRoot),
  new URL('../App.tsx', import.meta.url).pathname,
  new URL('../sidebar.tsx', import.meta.url).pathname,
];

const sources = productionFiles.map((path) => ({ path, source: readFileSync(path, 'utf8') }));

describe('fixed G2 visual owner guard', () => {
  it('does not allow feature-local pixel radii, shadows, blur, icon sizes or anonymous weights', () => {
    const forbidden = /rounded-\[[0-9.]+px\]|shadow-\[[^\]]+\]|backdrop-blur(?:-[^\s"'`]+)?|text-\[[0-9.]+px\]|\[font-size:var\(--[^)]+\)\](?:\/[^\s"'`]+)?|font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black)\b/gu;
    const violations = sources.flatMap(({ path, source }) => (
      Array.from(source.matchAll(forbidden), (match) => `${path.replace(desktopRoot.pathname, '')}:${match[0]}`)
    ));
    expect(violations).toEqual([]);
  });

  it('does not allow production components to own raw UI colors or numeric inline font weights', () => {
    const rawColorString = /(['"`])#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})\1/giu;
    const arbitraryColorClass = /\b(?:bg|text|border|fill|stroke)-\[#[0-9a-f]{3,8}\](?:\/[0-9]+)?/giu;
    const numericInlineWeight = /fontWeight\s*:\s*(?:['"]\d{3}['"]|\d{3})/gu;
    const violations = sources.flatMap(({ path, source }) => {
      const forbiddenOwners = [rawColorString, arbitraryColorClass, numericInlineWeight];
      return forbiddenOwners.flatMap((forbidden) => (
        Array.from(source.matchAll(forbidden), (match) => `${path.replace(desktopRoot.pathname, '')}:${match[0]}`)
      ));
    });
    expect(violations).toEqual([]);
  });

  it('does not use Clutch-branded translation keys as visible presentation contracts', () => {
    const legacyVisibleKey = /\bt\(\s*['"`][^'"`]*Clutch[^'"`]*['"`]/gu;
    const violations = sources.flatMap(({ path, source }) => (
      Array.from(source.matchAll(legacyVisibleKey), (match) => (
        `${path.replace(desktopRoot.pathname, '')}:${match[0]}`
      ))
    ));

    expect(violations).toEqual([]);
  });

  it('normalizes legacy Runtime copy to the active language without a Chinese brand leak', () => {
    const languageContext = readFileSync(
      new URL('../components/LanguageContext.tsx', import.meta.url),
      'utf8',
    );

    expect(languageContext).toContain(
      "language === 'en' ? 'Yunbao Workstation' : '云宝工作台'",
    );
    expect(languageContext).not.toContain("replace(/Clutch/g, '云宝工作台')");
  });

  it('uses original brand artwork at the actual home entry with no extra runtime', () => {
    const source = readFileSync(new URL('../components/ChatFeed.tsx', import.meta.url), 'utf8');
    expect(source).toContain('<YunbaoHomePeek />');
    const obsolete = sources.filter(({ source }) => /@rive-app\/|\.riv\b|useRiveMascot/u.test(source));
    expect(obsolete.map(({ path }) => path)).toEqual([]);
  });

  it('does not let JSX restate token colors or font families through arbitrary utilities', () => {
    const forbidden = /\b(?:bg|text|border|ring|fill|stroke|from|via|to|accent)-\[var\(--[^)]+\)\](?:\/[0-9]+)?|font-\[family-name:var\(--[^)]+\)\]|\[font-family:var\(--[^)]+\)\]/gu;
    const violations = sources.flatMap(({ path, source }) => (
      Array.from(source.matchAll(forbidden), (match) => `${path.replace(desktopRoot.pathname, '')}:${match[0]}`)
    ));
    expect(violations).toEqual([]);
  });

  it('keeps line height and letter spacing at semantic type owners', () => {
    const forbidden = /\b(?:leading|tracking)-(?:\[[^\]]+\]|none|tight|snug|normal|relaxed|loose|tighter|wide|wider|widest)\b/gu;
    const violations = sources.flatMap(({ path, source }) => (
      Array.from(source.matchAll(forbidden), (match) => `${path.replace(desktopRoot.pathname, '')}:${match[0]}`)
    ));
    expect(violations).toEqual([]);
  });

  it('keeps mono and uppercase typography at complete fixed-G2 type roles', () => {
    const forbidden = /(?<![\w-])font-mono(?![\w-])|(?<![\w-])uppercase(?![\w-])/gu;
    const violations = sources.flatMap(({ path, source }) => (
      Array.from(source.matchAll(forbidden), (match) => `${path.replace(desktopRoot.pathname, '')}:${match[0]}`)
    ));
    expect(violations).toEqual([]);
  });

  it('keeps fixed geometry at named component owners instead of JSX utility literals', () => {
    const arbitraryGeometry = /\b(?:w|h|min-w|max-w|min-h|max-h|p[trblxy]?|m[trblxy]?|gap|space-[xy]|top|right|bottom|left|translate-[xy]|z|rotate|scale)-\[[^\]]+\]/gu;
    const arbitraryUtility = /\b(?:[a-z][a-z0-9-]*:)*[a-z][a-z0-9-]*-\[[^\]]+\]/gu;
    const arbitraryOpacity = /\b(?:bg|text|border|ring|fill|stroke)-[a-z0-9-]+\/\[[^\]]+\]/gu;
    const staticInlineGeometry = /style=\{\{[^}]*\b(?:gridTemplateColumns|transform)\s*:\s*['"][^'"]+['"]/gsu;
    const violations = sources.flatMap(({ path, source }) => [
      ...Array.from(source.matchAll(arbitraryGeometry), (match) => (
        `${path.replace(desktopRoot.pathname, '')}:${match[0]}`
      )),
      ...Array.from(source.matchAll(arbitraryUtility), (match) => (
        `${path.replace(desktopRoot.pathname, '')}:${match[0]}`
      )),
      ...Array.from(source.matchAll(arbitraryOpacity), (match) => (
        `${path.replace(desktopRoot.pathname, '')}:${match[0]}`
      )),
      ...Array.from(source.matchAll(staticInlineGeometry), (match) => (
        `${path.replace(desktopRoot.pathname, '')}:${match[0].replace(/\s+/gu, ' ')}`
      )),
    ]);
    expect(violations).toEqual([]);
  });

  it('routes checkbox and switch chrome through the fixed G2 primitives', () => {
    const rawCheckbox = /<input\b(?:(?!>).)*\btype\s*=\s*["']checkbox["'][^>]*>/gsu;
    const rawSwitch = /<(?:button|input)\b(?:(?!>).)*\brole\s*=\s*["']switch["'][^>]*>/gsu;
    const violations = sources.flatMap(({ path, source }) => {
      const relativePath = path.replace(desktopRoot.pathname, '');
      return [
        ...(relativePath === 'components/ui/Checkbox.tsx'
          ? []
          : Array.from(source.matchAll(rawCheckbox), () => `${relativePath}:raw-checkbox`)),
        ...(relativePath === 'components/ui/Switch.tsx'
          ? []
          : Array.from(source.matchAll(rawSwitch), () => `${relativePath}:raw-switch`)),
      ];
    });

    expect(violations).toEqual([]);
  });

  it('routes visible select chrome through the fixed G2 Select primitive', () => {
    const rawSelect = /<select\b/gu;
    const violations = sources.flatMap(({ path, source }) => {
      const relativePath = path.replace(desktopRoot.pathname, '');
      return relativePath === 'components/ui/G2Select.tsx'
        ? []
        : Array.from(source.matchAll(rawSelect), () => `${relativePath}:raw-select`);
    });

    expect(violations).toEqual([]);
  });

  it('routes text entry through the G2 primitives or an explicitly named specialized owner', () => {
    const violations = sources.flatMap(({ path, source }) => {
      const relativePath = path.replace(desktopRoot.pathname, '');
      const rawInputs = source.match(/<input\b/gu)?.length ?? 0;
      const namedInputs = source.match(/data-input-owner=/gu)?.length ?? 0;
      const rawTextareas = source.match(/<textarea\b/gu)?.length ?? 0;
      const namedTextareas = source.match(/data-textarea-owner=/gu)?.length ?? 0;
      const allowsRawInputs = relativePath === 'components/ui/Input.tsx'
        || relativePath === 'components/ui/Checkbox.tsx'
        || namedInputs >= rawInputs;
      const allowsRawTextareas = relativePath === 'components/ui/Textarea.tsx'
        || namedTextareas >= rawTextareas;

      return [
        ...(allowsRawInputs
          ? []
          : [`${relativePath}:raw-input=${rawInputs},named-owner=${namedInputs}`]),
        ...(allowsRawTextareas
          ? []
          : [`${relativePath}:raw-textarea=${rawTextareas},named-owner=${namedTextareas}`]),
      ];
    });

    expect(violations).toEqual([]);
  });

  it('keeps G2 blue and the fixed Dist text-black pair at the token owner only', () => {
    const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    const tokens = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');
    expect(indexCss).not.toMatch(/#1783ff|#191c1f/iu);
    expect(tokens.match(/--yunbao-g2-accent:\s*#1783ff;/giu)).toHaveLength(1);
    expect(tokens.match(/--yunbao-annotation-accent:\s*#1783ff;/giu)).toHaveLength(1);
    const strong = G2_LIVE_DIST_CSS.match(/--color-text-strong:\s*([^;]+)/u)![1].trim();
    expect(tokens).toContain(`--yunbao-g2-text-strong: ${strong};`);
    expect(tokens).toContain('--yunbao-g2-text: rgba(0, 0, 0, 0.9);');
    expect(tokens).not.toContain('#191c1f');
    expect(indexCss).not.toMatch(/--yunbao-(?:blue|action|ice|running-warm)/u);
  });

  it('routes fixed G2 radii through semantic tokens instead of restating pixels', () => {
    const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    const tokens = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');
    const forbiddenRadius = /border-radius:\s*(?:4|6|7|8|10|12|16|20|22|999)px\b/gu;
    const violations = [
      ...Array.from(indexCss.matchAll(forbiddenRadius), (match) => `index.css:${match[0]}`),
      ...Array.from(tokens.matchAll(forbiddenRadius), (match) => `chatTokens.css:${match[0]}`),
    ];
    expect(violations).toEqual([]);
  });
});

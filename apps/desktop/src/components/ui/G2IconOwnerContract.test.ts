import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  DIRECT_DIST_ICON_REGISTRY,
  G2_ICON_BODIES,
} from './G2IconGlyph';
import { YUNBAO_G2_ICON_MAP } from './YunbaoIcon';
import { MARKDOWN_CODE_ICONS, markdownCodeHeader } from './markdownCodeIcons';

const componentsRoot = path.resolve(__dirname, '..');
function componentSources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) return componentSources(absolute);
    if (!entry.name.endsWith('.tsx') || entry.name.includes('.test.')) return [];
    return [absolute];
  });
}

describe('active direct-dist icon owner closure', () => {
  it('never sends upstream artwork to the app and rejects active SVG content', () => {
    for (const [name, reference] of Object.entries(DIRECT_DIST_ICON_REGISTRY)) {
      expect(reference, name).not.toHaveProperty('body');
      expect(reference, name).not.toHaveProperty('rootAttributes');
      expect(G2_ICON_BODIES, name).toHaveProperty(name);
    }
    for (const [name, body] of Object.entries(G2_ICON_BODIES)) {
      expect(body, name).toMatch(/<(path|circle|rect|line|polyline|ellipse|polygon)\b/u);
      expect(body, name).not.toMatch(/<(script|image|use|foreignObject|style|a)\b|\s(on\w+|style|(?:xlink:)?href)=|url\(/iu);
    }
  });

  it('resolves all language symbols from the same attributed local library', () => {
    for (const [name, icon] of Object.entries(MARKDOWN_CODE_ICONS)) {
      expect(['material-icon-theme', 'lucide']).toContain(icon.source);
      expect(G2_ICON_BODIES[name as keyof typeof MARKDOWN_CODE_ICONS]).toBe(icon.body);
    }
    expect(markdownCodeHeader('')).toEqual({label:'Plain Text',icon:'code-language-plain'});
    expect(markdownCodeHeader(' TS ')).toEqual({label:'TypeScript',icon:'code-language-typescript'});
    expect(markdownCodeHeader('unknown')).toEqual({label:'Unknown',icon:'code-language-unknown'});
  });

  it('keeps direct SVG markup limited to fixed primitives and semantic visualization canvases', () => {
    const directSvgOwners = componentSources(componentsRoot)
      .filter((file) => readFileSync(file, 'utf8').includes('<svg'))
      .map((file) => path.relative(componentsRoot, file))
      .sort();

    expect(directSvgOwners).toEqual([
      'TaskNoteEvolutionPath.tsx', // measured saved-stage relations, not an icon renderer
      'TaskNoteTracePanel.tsx', // bounded message-position visualization, not an icon renderer
      'YunbaoFeaturePanel.tsx',
      'ui/ContextRing.tsx',
      'ui/G2IconGlyph.tsx',
      'ui/G2Spinner.tsx',
      'ui/YunbaoBrandMark.tsx', // approved product mascot, not a UI icon registry
    ]);
  });

  it('has no second icon package or material-font renderer in product components', () => {
    const source = componentSources(componentsRoot)
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n');

    expect(source).not.toMatch(/from ['"](?:lucide-react|@heroicons\/|react-icons\/)/u);
    expect(source).not.toMatch(/material-symbols|material-icons/u);
  });

  it('retains upstream semantic coverage without replacing extension names', () => {
    expect(Object.keys(DIRECT_DIST_ICON_REGISTRY)).toHaveLength(90);
    const names = Object.keys(G2_ICON_BODIES);
    for (const name of Object.values(YUNBAO_G2_ICON_MAP)) expect(names).toContain(name);
    for (const name of Object.keys(MARKDOWN_CODE_ICONS)) expect(DIRECT_DIST_ICON_REGISTRY).not.toHaveProperty(name);
    expect(DIRECT_DIST_ICON_REGISTRY.send.componentName).toBe('kimi-send');
    expect(G2_ICON_BODIES.send).toContain('currentColor');
  });

  it('keeps the active thinking intent distinct from a terminal command', () => {
    expect(DIRECT_DIST_ICON_REGISTRY.thinking).toMatchObject({
      componentName: 'kimi-thinking',
      viewBox: '0 0 24 24',
    });
    expect(G2_ICON_BODIES.thinking).not.toBe(G2_ICON_BODIES.terminal);
    expect(YUNBAO_G2_ICON_MAP.thinking).toBe('thinking');
  });
});

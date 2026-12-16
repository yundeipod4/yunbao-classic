import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const componentPath = path.resolve(__dirname, 'YunbaoFeaturePanel.tsx');
const cssPath = path.resolve(__dirname, '../index.css');

function classNamePayloads(source: string): string {
  const payloads: string[] = [];
  const patterns = [
    /className\s*=\s*"([^"]*)"/gsu,
    /className\s*=\s*\{`([^`]*)`\}/gsu,
    /className\s*=\s*\{[^}]*?'([^']*)'[^}]*\}/gsu,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) payloads.push(match[1] ?? '');
  }
  return payloads.join(' ');
}

describe('Yunbao feature fixed G2 presentation owner', () => {
  it('keeps Museum, Cloud Map and preview anatomy free of local utility owners', () => {
    const source = fs.readFileSync(componentPath, 'utf8');
    const classes = classNamePayloads(source);

    expect(source).toContain('className="g2-feature-surface"');
    expect(source).toContain('className="g2-museum-card__actions"');
    expect(source).toContain('className="g2-museum-toolbar"');
    expect(source).toContain('className="g2-museum-storage"');
    expect(source).toContain('className="g2-museum-preview"');
    expect(source).toContain('className="g2-cloudmap-surface g2-dark-visualization"');
    expect(source).toContain('className="g2-cloudmap-toolbar"');
    expect(source).toContain('className="g2-cloudmap-detail g2-dark-panel g2-dark-panel--detail"');

    expect(classes).not.toMatch(
      /(?:^|\s)(?:group|hidden|absolute|relative|fixed|flex|grid|block|inline-flex|select-none|truncate|italic|pointer-events-(?:none|auto)|cursor-[\w-]+|object-[\w-]+|overflow-[\w-]+|line-clamp-\d+|opacity-\d+|z-\d+|items-[\w-]+|justify-[\w-]+|flex-[\w-]+|shrink-\d+|grow|gap-[\d.]+|[mp][trblxy]?-[\d.]+|[wh]-(?:full|\d+(?:\.\d+)?)|min-[wh]-\d+|max-[wh]-[\w.]+|rounded(?:-[\w.]+)?|border(?:-[\w/.-]+)?|bg-[\w/.-]+|text-[\w/.-]+|transition-[\w-]+)(?=\s|$)/u,
    );
    expect(classes).not.toMatch(/(?:^|\s)(?:yunbao-product-[\w-]+|g2-weight-[\w-]+)(?=\s|$)/u);
  });

  it('owns G2 geometry and type through semantic selectors', () => {
    const css = fs.readFileSync(cssPath, 'utf8');

    expect(css).toMatch(/\.g2-museum-card\s*\{[^}]*padding:\s*22px;/su);
    expect(css).toMatch(/\.g2-museum-card__title\s*\{[^}]*font:\s*var\(--yunbao-g2-weight-section\) var\(--ui-t0\)\/1\.4 var\(--yunbao-font-ui\);/su);
    expect(css).toMatch(/\.g2-museum-toolbar\s*\{[^}]*display:\s*flex;[^}]*gap:\s*12px;[^}]*padding-bottom:\s*12px;/su);
    expect(css).toMatch(/\.g2-cloudmap-surface\s*\{[^}]*position:\s*relative;[^}]*overflow:\s*hidden;/su);
    expect(css).toMatch(/\.g2-feature-body\.is-museum\s*\{[^}]*max-width:\s*1152px;[^}]*padding:\s*32px;/su);
  });

  it('gives records a compact content header instead of a decorative empty thumbnail', () => {
    const source = fs.readFileSync(componentPath, 'utf8');
    const css = fs.readFileSync(cssPath, 'utf8');

    expect(source).toContain('taskNoteExperienceKinds');
    expect(source).toContain('className="g2-museum-card__kind"');
    expect(source).toContain('data-content-kind={record?.kind ??');
    expect(source).toContain('image ? <div className="g2-museum-card__cover">{cover}');
    expect(source).toContain("record.kind === 'experience' ? '阅读经验' : '阅读记录'");
    expect(css).toMatch(/\.ui-icon-button\.g2-museum-cover-action\s*\{[^}]*background:\s*transparent;/su);
    expect(css).toContain('@container museum-collection (max-width: 620px)');
    expect(css).toMatch(/\.g2-museum-card:focus-visible\s*\{[^}]*outline:\s*2px solid/su);
    expect(css).toMatch(/\.g2-museum-card__media\s*\{[^}]*object-fit:\s*contain;/su);
  });
});

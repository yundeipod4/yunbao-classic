import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const componentPath = path.resolve(__dirname, 'McpServerHub.tsx');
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

describe('MCP Hub fixed G2 settings presentation owner', () => {
  it('uses one G2 settings-section and flat-row anatomy for Yunbao MCP semantics', () => {
    const source = fs.readFileSync(componentPath, 'utf8');

    expect(source).toContain('<SettingsPageShell wide>');
    expect(source).toContain('className="g2-mcp-summary g2-mcp-section"');
    expect(source).toContain('className="g2-mcp-summary__item"');
    expect(source).toContain('className="g2-mcp-summary__label"');
    expect(source).toContain('className="g2-mcp-summary__value"');
    expect(source).toContain('className="g2-mcp-pins g2-mcp-section"');
    expect(source).toContain('className="g2-mcp-pins-row"');
    expect(source).toContain('className="g2-mcp-config g2-mcp-section"');
    expect(source).toContain('className="g2-mcp-config-head"');
    expect(source).toContain('className="g2-mcp-register-grid"');
    expect(source).toContain('className="g2-mcp-server-list"');
    expect(source).toContain('className="g2-mcp-server-copy"');
    expect(source).toContain('className="g2-mcp-server-heading"');
    expect(source).toContain('className="g2-mcp-tool-row"');
    expect(source).toContain('className="g2-mcp-resource-row"');
    expect(source).toContain('className="g2-mcp-server-status"');
    expect(source).toContain('className="g2-mcp-server-actions"');
    expect(source).not.toContain('<Card');
  });

  it('does not leave utility layout, legacy palette, or local type owners in reachable JSX', () => {
    const source = fs.readFileSync(componentPath, 'utf8');
    const classes = classNamePayloads(source);

    expect(classes).not.toMatch(
      /(?:^|\s)(?:group|hidden|absolute|relative|fixed|flex|grid|block|inline-flex|select-none|select-text|truncate|italic|tabular-nums|pointer-events-(?:none|auto)|cursor-[\w-]+|object-[\w-]+|overflow-[\w-]+|line-clamp-\d+|opacity-\d+|z-\d+|items-[\w-]+|justify-[\w-]+|flex-[\w-]+|shrink-\d+|grow|gap-[\d.]+|space-[xy]-[\d.]+|[mp][trblxy]?-[\d.]+|[wh]-(?:full|screen|\d+(?:\.\d+)?)|min-[wh]-[\w.]+|max-[wh]-[\w.]+|col-span-[\w-]+|grid-cols-[\w-]+|md:[\w:-]+|rounded(?:-[\w.]+)?|border(?:-[\w/.-]+)?|bg-[\w/.-]+|text-(?:left|center|right|on-[\w-]+)|transition-[\w-]+|group-hover:[\w:-]+)(?=\s|$)/u,
    );
    expect(classes).not.toMatch(
      /(?:^|\s)(?:yunbao-product-[\w-]+|g2-product-[\w-]+|g2-type-[\w-]+|g2-weight-[\w-]+|text-status-[\w-]+|text-primary|text-on-[\w-]+)(?=\s|$)/u,
    );
    expect(source).not.toContain('statusTextClass');
  });

  it('owns fixed G2 section, list row, state, and four-width behavior in semantic CSS', () => {
    const css = fs.readFileSync(cssPath, 'utf8');

    expect(css).toMatch(/\.g2-mcp-section\s*\{[^}]*padding:\s*16px 0;[^}]*border-bottom:\s*1px solid var\(--yunbao-g2-line\);/su);
    expect(css).toMatch(/\.g2-mcp-summary\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\);/su);
    expect(css).toMatch(/\.g2-mcp-summary__item\s*\{[^}]*min-height:\s*38px;[^}]*padding:\s*4px 0;/su);
    expect(css).toMatch(/\.g2-mcp-server-list\s*\{[^}]*overflow:\s*hidden;[^}]*border:\s*1px solid var\(--yunbao-g2-line\);[^}]*border-radius:\s*var\(--yunbao-g2-radius-xl\);/su);
    expect(css).toMatch(/\.g2-mcp-server-row\s*\{[^}]*padding:\s*12px 16px;[^}]*border-top:\s*1px solid var\(--yunbao-g2-line\);/su);
    expect(css).toMatch(/\.g2-mcp-server-state\.is-success\s*\{[^}]*color:\s*var\(--yunbao-chat-state-success\);/su);
    expect(css).toMatch(/@media \(max-width:\s*980px\)[\s\S]*?\.g2-mcp-server-row\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) auto;/su);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*?\.g2-mcp-register-grid\s*\{[^}]*grid-template-columns:\s*1fr;/su);
    expect(css).toMatch(/@media \(max-width:\s*480px\)[\s\S]*?\.g2-mcp-server-row\s*\{[^}]*padding:\s*12px;/su);
  });
});

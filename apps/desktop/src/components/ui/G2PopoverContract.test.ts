import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

describe('fixed G2 informational popover contract', () => {
  it('keeps the MCP detail overlay on the shared opaque popover owner', () => {
    const mcp = readFileSync(new URL('../McpBindingBadge.tsx', import.meta.url), 'utf8');

    expect(mcp).toContain("from './ui/G2Menu'");
    expect(mcp).toContain('<G2Menu\n          data-testid="chat-mcp-badge-popover"');
    expect(mcp).toContain('<G2MenuItem');
    expect(mcp).not.toContain('yunbao-g2-popover');
    expect(mcp).not.toContain("const menuRowClass = 'g2-menu-item'");
    expect(mcp).not.toContain('className="g2-menu-item"');
    expect(mcp).not.toMatch(/(?:rounded-(?:lg|xl|2xl)|border-outline|bg-surface-bright|shadow-lg)[^\n]*(?:p-2|p-3)/u);
  });

  it('keeps note previews and drag feedback on named G2 popover projections', () => {
    const rail = readFileSync(new URL('../CollapsedNoteRail.tsx', import.meta.url), 'utf8');
    const notes = readFileSync(new URL('../NotesMode.tsx', import.meta.url), 'utf8');

    expect(rail).toContain('className="notes-document-map__preview yunbao-g2-popover"');
    expect(notes).toContain('className="notes-hover-card yunbao-g2-popover"');
    expect(notes).toContain('className="notes-drag-popover yunbao-g2-popover"');
    expect(`${rail}\n${notes}`).not.toMatch(/yunbao-g2-popover[^"'`\n]*(?:w-\[|max-w-\[|px-|py-|p-)/u);
  });
});

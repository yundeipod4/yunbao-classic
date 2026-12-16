import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./NotesMode.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

describe('Notes fixed-G2 presentation contract', () => {
  it('composes shared G2 controls instead of rebuilding local button families', () => {
    expect(source).toContain("from './ui/Button'");
    expect(source).toContain("from './ui/PanelHeader'");
    expect(source).toContain("from './ui/SegmentedControl'");
    expect(source.match(/<Button\b/gu)?.length ?? 0).toBeGreaterThanOrEqual(8);
    expect(source.match(/<IconButton\b/gu)?.length ?? 0).toBeGreaterThanOrEqual(12);
    expect(source).toContain('<PanelHeader');
    expect(source).toContain('<SegmentedControl');
  });

  it('removes old utility-owned control geometry from editor, history and side chat', () => {
    expect(source).not.toMatch(/className="w-7 h-7 flex items-center justify-center rounded-lg/u);
    expect(source).not.toMatch(/className="w-6 h-6 flex items-center justify-center rounded/u);
    expect(source).not.toMatch(/className="flex items-center gap-1 px-2\.5 py-1 rounded-lg/u);
    expect(source).not.toContain('yunbao-agent-logo');
    expect(source).not.toContain('animate-pulse');
  });

  it('keeps Yunbao-only note rows on named tokenized projections', () => {
    for (const selector of [
      '.notes-editor-toolbar',
      '.notes-history-row',
      '.notes-chat-pane',
    ]) {
      expect(css, selector).toContain(`${selector} {`);
    }
    const noteCss = css.slice(css.indexOf('.notes-sidebar-shell {'), css.indexOf('@container notes-sidebar'));
    expect(noteCss).not.toMatch(/#[\da-f]{3,8}|rgba?\(/iu);
  });
});

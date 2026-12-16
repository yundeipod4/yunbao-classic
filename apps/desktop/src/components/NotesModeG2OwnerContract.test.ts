import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const componentPath = path.resolve(__dirname, 'NotesMode.tsx');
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

describe('Notes fixed G2 structural presentation owner', () => {
  it('has one semantic three-pane anatomy and one visible list-collapse owner', () => {
    const source = fs.readFileSync(componentPath, 'utf8');

    expect(source).toContain('className="notes-mode-shell"');
    expect(source).toContain('className={`notes-sidebar-shell');
    expect(source).toContain('className="notes-editor-shell"');
    expect(source).toContain('className="notes-editor-drop-zone');
    expect(source).toContain('className="notes-chat-pane"');
    expect(source).toContain('className="notes-sidebar-header__collapse"');
    expect(source).not.toContain('notes-list-collapse-handle');
    expect(source).not.toContain('onDoubleClick={collapseNoteList}');
    expect(source.match(/<WindowChrome\b/gu)).toHaveLength(2);
    expect(source).toContain('data-notes-chrome-owner="list"');
    expect(source).toContain('data-notes-chrome-owner="document"');
    expect(source).toContain('data-notes-chrome-owner="companion"');
    expect(source).toContain("from './ui/PanelShell'");
    expect(source).toContain('<PanelShell edge="left" className="g2-notes-history-panel notes-history-sheet">');
    expect(source).not.toContain('yunbao-side-sheet-surface');
    expect(source).not.toContain('yunbao-history-panel');
  });

  it('routes dynamic measurement through CSS inputs and removes JSX utility/type owners', () => {
    const source = fs.readFileSync(componentPath, 'utf8');
    const classes = classNamePayloads(source);

    expect(source).toContain("'--g2-notes-list-width'");
    expect(source).toContain("'--g2-notes-chat-width'");
    expect(source).toContain("'--g2-notes-popover-top'");
    expect(source).toContain("'--g2-notes-popover-left'");
    expect(classes).not.toMatch(
      /(?:^|\s)(?:group|hidden|absolute|relative|fixed|flex|grid|block|inline-flex|select-none|select-text|touch-none|truncate|italic|whitespace-[\w-]+|tabular-nums|pointer-events-(?:none|auto)|cursor-[\w-]+|active:[\w:-]+|object-[\w-]+|overflow-[\w-]+|line-clamp-\d+|opacity-\d+|z-\d+|items-[\w-]+|justify-[\w-]+|flex-[\w-]+|flex-\d+|shrink-\d+|grow|gap-[\d.]+|space-[xy]-[\d.]+|[mp][trblxy]?-[\d.]+|[wh]-(?:full|screen|\d+(?:\.\d+)?)|min-[wh]-[\w.]+|max-[wh]-[\w.]+|col-span-[\w-]+|grid-cols-[\w-]+|md:[\w:-]+|rounded(?:-[\w.]+)?|border(?:-[\w/.-]+)?|bg-[\w/.-]+|text-(?:left|center|right|on-[\w/-]+|error|primary)|transition-[\w-]+|group-hover:[\w:-]+)(?=\s|$)/u,
    );
    expect(classes).not.toMatch(
      /(?:^|\s)(?:yunbao-product-[\w-]+|g2-product-[\w-]+|g2-type-[\w-]+|g2-weight-[\w-]+)(?=\s|$)/u,
    );
  });

  it('owns desktop and 980/640/438 geometry in semantic CSS', () => {
    const css = fs.readFileSync(cssPath, 'utf8');

    expect(css).toMatch(/\.notes-mode-shell\s*\{[^}]*display:\s*flex;[^}]*min-width:\s*0;[^}]*min-height:\s*0;[^}]*flex:\s*1;[^}]*overflow:\s*hidden;/su);
    expect(css).toMatch(/\.notes-sidebar-shell\s*\{[^}]*display:\s*flex;[^}]*width:\s*var\(--g2-notes-list-width\);[^}]*flex-direction:\s*column;[^}]*overflow:\s*hidden;/su);
    expect(css).toMatch(/\.notes-editor-shell\s*\{[^}]*display:\s*flex;[^}]*min-width:\s*0;[^}]*flex:\s*1;[^}]*flex-direction:\s*column;[^}]*overflow:\s*hidden;/su);
    expect(css).toMatch(/\.notes-chat-pane\s*\{[^}]*width:\s*var\(--g2-notes-chat-width\);/su);
    expect(css).toMatch(/@media \(max-width:\s*980px\)[\s\S]*?\.notes-chat-pane\s*\{[^}]*max-width:\s*42vw;/su);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*?\.notes-mode-shell\[data-mobile-pane='editor'\] \.notes-editor-shell/su);
    expect(css).toMatch(/@media \(max-width:\s*480px\)[\s\S]*?\.notes-editor-actions\s*\{[^}]*gap:\s*2px;/su);
  });

  it('uses the fixed G2 hairline for every pane and chrome boundary', () => {
    const css = fs.readFileSync(cssPath, 'utf8');

    expect(css).toMatch(/\.notes-sidebar-shell\s*\{[^}]*border-right:\s*\.5px solid var\(--yunbao-g2-line\);/su);
    expect(css).toMatch(/\.notes-editor-toolbar\s*\{[^}]*border-bottom:\s*\.5px solid var\(--yunbao-g2-line\);/su);
    expect(css).toMatch(/\.notes-version-preview-bar\s*\{[^}]*border-bottom:\s*\.5px solid var\(--yunbao-chat-state-warning-line\);/su);
    expect(css).toMatch(/\.notes-history-row\s*\{[^}]*border:\s*\.5px solid transparent;/su);
    expect(css).toMatch(/\.notes-chat-pane\s*\{[^}]*border-left:\s*\.5px solid var\(--yunbao-g2-line\);/su);
    expect(css).not.toContain('.notes-chat-rail');
    expect(css).not.toMatch(/\.notes-(?:sidebar-shell|editor-toolbar|chat-pane)\s*\{[^}]*(?:border-right|border-left|border-bottom):\s*1px solid var\(--yunbao-g2-line\);/su);
  });
});

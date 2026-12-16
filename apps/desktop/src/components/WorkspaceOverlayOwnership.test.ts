import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

const desktopRoot = new URL('../', import.meta.url).pathname;
const componentsRoot = new URL('./', import.meta.url).pathname;

function productionTsxFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...productionTsxFiles(path));
    else if (entry.name.endsWith('.tsx') && !entry.name.includes('.test.')) files.push(path);
  }
  return files;
}

const productionFiles = [
  ...productionTsxFiles(componentsRoot),
  new URL('../App.tsx', import.meta.url).pathname,
  new URL('../sidebar.tsx', import.meta.url).pathname,
];

const directPortalOwners = new Map([
  // Task records reuse the original positional annotation bubble.
  ['components/chat/AnnotationAffordances.tsx', 1],
  ['components/ChatFeed.tsx', 4],
  // Voice feedback and the full-width Composer add menu are the two anchored
  // portals owned by ChatInputBar. The latter targets the input-wrap itself,
  // not document.body, so the 32px add button cannot become its layout owner.
  // Permission now uses the shared anchored G2 popup outside the clipped composer.
  ['components/ChatInputBar.tsx', 3],
  // NotesMode owns one active menu target; the adapter positions its G2 menu.
  ['components/NotesActionMenu.tsx', 1],
  // Only the anchored file-actions menu escapes RightPanel's layout containment.
  ['components/G2FilePreview.tsx', 1],
  ['components/NotesMode.tsx', 1],
  ['components/YunbaoFeaturePanel.tsx', 1],
  ['components/chat/TranscriptSearch.tsx', 1],
  // Expert selection is an anchored G2 menu above the Composer, not a dialog.
  ['components/chat/ExpertDockControl.tsx', 1],
  ['components/sidebar/SidebarViewMenu.tsx', 1],
  ['components/ui/Dialog.tsx', 1],
  ['components/ui/G2Select.tsx', 1],
  ['components/ui/G2Tooltip.tsx', 1],
  ['sidebar.tsx', 1],
]);

const rightDetailFiles = [
  './G2FilePreview.tsx',
  './HandoffDetailPanel.tsx',
  './ScratchDiscussionPanel.tsx',
  './chat/AgentDetailPanel.tsx',
  './chat/ExpertDefinitionPanel.tsx',
  './chat/AnnotationsManagerPanel.tsx',
  './chat/DiffSummaryDetailPanel.tsx',
  './chat/RepositoryDiffPanel.tsx',
  './chat/ThinkingPanel.tsx',
  './chat/ToolDiffPanel.tsx',
] as const;

describe('fixed-G2 overlay and right-detail ownership', () => {
  it('allows direct portals only for positional feedback, anchored G2 popovers and the shared dialog host', () => {
    const actual = new Map<string, number>();
    for (const path of productionFiles) {
      const source = readFileSync(path, 'utf8');
      const count = source.match(/(?:createPortal|ReactDOM\.createPortal)\(/gu)?.length ?? 0;
      if (count > 0) actual.set(relative(desktopRoot, path), count);
      expect(source, relative(desktopRoot, path)).not.toContain('document.getElementById');
    }

    expect(actual).toEqual(directPortalOwners);
  });

  it('keeps every right-detail renderer inline under RightPanel and on PanelHeader', () => {
    for (const relativePath of rightDetailFiles) {
      const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
      expect(source, relativePath).toContain('<PanelHeader');
      expect(source, relativePath).not.toMatch(/<Dialog|FullscreenModalOverlay/u);
      if (relativePath === './G2FilePreview.tsx') {
        expect(source).toMatch(/menuOpen \? createPortal\(\s*<G2Menu/u);
      } else {
        expect(source, relativePath).not.toContain('createPortal(');
      }
      expect(source, relativePath).not.toMatch(/className=[^\n]{0,200}\b(?:fixed|absolute)\b/u);
      expect(source, relativePath).not.toMatch(/style=\{\{[^}]*\bposition\s*:/u);
    }

    const rightPanel = readFileSync(new URL('./RightPanel.tsx', import.meta.url), 'utf8');
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const chatFeed = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
    expect(app.match(/<RightPanel\b/gu)).toHaveLength(1);
    expect(rightPanel).toContain('<AnnotationsManagerPanel');
    expect(chatFeed).not.toContain('AnnotationsManagerPanel');
    expect(chatFeed).not.toContain('annotationDetailHost');
  });

  it('keeps dialogs on the shared primitive and Museum portal ownership on its drag ghost only', () => {
    for (const path of productionFiles) {
      const source = readFileSync(path, 'utf8');
      if (relative(desktopRoot, path) !== 'components/ui/Dialog.tsx') {
        expect(source, relative(desktopRoot, path)).not.toContain('<FullscreenModalOverlay');
      }
    }

    const museum = readFileSync(new URL('./YunbaoFeaturePanel.tsx', import.meta.url), 'utf8');
    expect(museum.match(/createPortal\(/gu)).toHaveLength(1);
    expect(museum).toContain('className="g2-museum-drag-ghost"');
    expect(museum).toContain('<Dialog');
    expect(museum).toContain('<PanelHeader title={openItem.title}');
  });
});

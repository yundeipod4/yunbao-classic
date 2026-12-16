import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const scratch = readFileSync(new URL('./ScratchDiscussionPanel.tsx', import.meta.url), 'utf8');
const annotations = readFileSync(new URL('./ComposerAnnotationsPopover.tsx', import.meta.url), 'utf8');
const annotationManager = readFileSync(new URL('./chat/AnnotationsManagerPanel.tsx', import.meta.url), 'utf8');
const rightPanel = readFileSync(new URL('./RightPanel.tsx', import.meta.url), 'utf8');
const tabBar = readFileSync(new URL('./WorkspacePanelTabBar.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

describe('fixed G2 extension panel family', () => {
  it('keeps side chat and annotations on the one fixed G2 right-detail host', () => {
    expect(scratch).toContain('<PanelHeader');
    expect(annotationManager).toContain('<PanelHeader');
    expect(annotationManager).not.toContain('FloatingToolPanel');
    expect(rightPanel).toContain('<AnnotationsManagerPanel');
    expect(rightPanel).not.toContain('yunbao-workspace-annotation-detail-host');
    expect(css).not.toContain('.g2-floating-panel-host');
    expect(css).not.toContain('.g2-floating-panel-header');
  });

  it('ports the G2 SideChat body, quote and empty rows while keeping sync in the shared tab tail', () => {
    for (const className of [
      'className="sc"',
      'className="sc-body"',
      'g2-side-chat-anchor',
      'g2-side-chat-quote',
      'className="sc-empty"',
      'g2-side-chat-transcript',
    ]) expect(scratch).toContain(className);
    expect(scratch).not.toContain('g2-side-chat-sync');
    expect(tabBar).toContain('onSideChatSync');
    expect(tabBar).toContain('detail?.kind === \'sideChat\'');
    expect(scratch).not.toContain('FloatingToolPanel');
    expect(scratch).not.toMatch(/\[font-size:|text-on-surface|border-\[|px-\d|py-\d|max-w-\[/u);
  });

  it('uses PanelHeader and IconButton for one annotation editor surface', () => {
    expect(annotations).toContain('<PanelHeader');
    expect(annotations).toContain('<IconButton');
    for (const className of [
      'g2-composer-annotations',
      'g2-annotation-editor',
      'g2-annotation-index',
      'g2-annotation-quote',
      'g2-annotation-list',
    ]) expect(annotations).toContain(className);
    expect(annotations).not.toMatch(/(?:^|\s|["'])(?:yunbao-product-|text-on-surface|rounded-|px-|py-|mt-)/u);
    expect(css).toMatch(/\.g2-annotation-quote\s*\{[^}]*max-height:\s*8\.5lh[^}]*overflow-y:\s*scroll[^}]*white-space:\s*pre-wrap/su);
    expect(css).not.toMatch(/\.g2-annotation-quote\s*\{[^}]*var\(--yunbao-annotation-accent/);
  });
});

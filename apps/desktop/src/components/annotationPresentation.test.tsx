import { readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ComposerAnnotationsPopover } from './ComposerAnnotationsPopover';
import { ComposerProductContext } from './ComposerProductContext';
import { SelectionActionBubble } from './chat/AnnotationAffordances';

const feedSource = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
const inputSource = readFileSync(new URL('./ChatInputBar.tsx', import.meta.url), 'utf8');
const affordanceSource = readFileSync(new URL('./chat/AnnotationAffordances.tsx', import.meta.url), 'utf8');
const managerSource = readFileSync(new URL('./chat/AnnotationsManagerPanel.tsx', import.meta.url), 'utf8');
const rightPanelSource = readFileSync(new URL('./RightPanel.tsx', import.meta.url), 'utf8');
const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const chatTokensCss = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');

describe('annotation presentation contract', () => {
  it('offers comment, Yunbao side chat and the released add-to-conversation action in one bubble', () => {
    const html = renderToStaticMarkup(
      <SelectionActionBubble
        x={120}
        y={80}
        bottom={100}
        quote="选中的消息"
        onAddComment={() => undefined}
        onAskInSideChat={() => undefined}
        onAddToConversation={() => undefined}
        onClose={() => undefined}
      />,
    );

    expect(html.match(/role="menuitem"/gu)).toHaveLength(3);
    expect(html).toContain('评论');
    expect(html).toContain('在侧聊中提问');
    expect(html).toContain('添加到对话');
    expect(html).toContain('data-icon-name="message"');
    expect(html).toContain('data-icon-name="side_panel"');
    expect(html).toContain('data-icon-name="add"');
  });

  it('uses the same semantic annotation contract for selection, manager and editor', () => {
    expect(affordanceSource).toContain('data-annotation-surface="selection-action-bubble"');
    expect(affordanceSource.match(/<AnnotationBubble\b/gu)).toHaveLength(2);
    expect(managerSource).toContain('data-annotation-surface="manager"');
    expect(managerSource).toContain('data-annotation-surface="saved-comment"');
    for (const source of [feedSource, affordanceSource, managerSource]) {
      expect(source).not.toContain('<LegacyIcon');
      expect(source).not.toMatch(/text-\[(11|11\.5)px\]/u);
    }
    expect(rightPanelSource).toContain('<AnnotationsManagerPanel');
    expect(feedSource).not.toContain('AnnotationsManagerPanel');
    expect(feedSource).not.toContain('annotationDetailHost');
    expect(feedSource).toContain('<SelectionActionBubble');
    expect(feedSource).toContain('<AnnotationQuickEditor');
    expect(feedSource).not.toContain('<AnnotationSelectionToolbar');
  });

  it('projects each attachment by its identity into the published quote pill', () => {
    expect(inputSource).toContain("from './ComposerProductContext'");
    expect(inputSource).toContain('<ComposerProductContext');
    expect(inputSource).not.toContain('data-annotation-surface="context-pill"');

    const contextSource = readFileSync(
      new URL('./ComposerProductContext.tsx', import.meta.url),
      'utf8',
    );
    const html = renderToStaticMarkup(<ComposerProductContext
      annotations={['first','second'].map(id=>({id,quote:'同一段原文',comment:id,sourceLabel:'来源',persistedComment:id}))}
      annotationsOpen={false} annotationsBusy={false} scratchContext={null} scratchOpen={false}
    />);
    expect(html.match(/class="quote-pill"/gu)).toHaveLength(2);
    expect(html).toContain('data-annotation-id="first"');
    expect(html).toContain('data-annotation-id="second"');
    expect(html.match(/data-surface-owner="g2-tooltip-trigger"/gu)).toHaveLength(1);
    expect(html).toContain('quote-pill-icon');
    expect(html).not.toContain('g2-composer-context-chip');
    expect(contextSource).not.toContain('is-annotation');
    expect(contextSource).not.toContain('data-message-card');
  });

  it('renders editable comments with the semantic icon and typography roles', () => {
    const html = renderToStaticMarkup(
      <ComposerAnnotationsPopover
        annotations={[{
          id: 'ann-contract',
          sourceLabel: '所选文本',
          quote: '批注引用',
          comment: '可直接修改的评论',
          persistedComment: '可直接修改的评论',
        }]}
        onChange={() => undefined}
        onRemove={() => undefined}
        onSave={() => undefined}
      />,
    );

    expect(html).toContain('data-surface-contract="annotation"');
    expect(html).toContain('data-annotation-surface="composer-editor"');
    expect(html).toContain('data-icon-name="close"');
    expect(html).toContain('data-text-role="body"');
    expect(html).toContain('data-text-role="control"');
    expect(html).toContain('yunbao-g2-textarea');
    expect(html).toContain('g2-panel-header');
    expect(html).toContain('g2-annotation-index');
    expect(html).toContain('g2-annotation-quote');
    expect(html).toContain('g2-annotation-input');
    expect(html).not.toContain('yunbao-product-');
    expect(html).not.toContain('--chat-text-');
  });

  it('uses G2 product primitives throughout the annotation extension', () => {
    expect(managerSource).toContain('<G2Select');
    expect(managerSource).not.toContain('role="listbox"');
    expect(managerSource).toContain('g2-saved-annotation');
    expect(managerSource).toContain('g2-annotation-retention');
    expect(managerSource).toContain('g2-annotation-retention-label');
    expect(managerSource).toContain('g2-annotation-retention-select');
    expect(managerSource).toContain('<Button');
    expect(managerSource).toContain('<IconButton');
    expect(managerSource).not.toContain('yunbao-product-');
    expect(managerSource).not.toContain('--chat-text-');
    expect(managerSource).toContain("import { PanelHeader } from '../ui/PanelHeader';");
    expect(managerSource).toContain('<PanelHeader');
    expect(managerSource).not.toContain('FloatingToolPanel');

    expect(indexCss).toMatch(/\.g2-select\s*\{[^}]*position:\s*relative[^}]*width:\s*100%[^}]*font-family:\s*var\(--yunbao-font-ui\)/s);
    expect(indexCss).toMatch(/\.g2-select--sm\s*\{[^}]*height:\s*32px/s);
    expect(indexCss).toMatch(/\.g2-select--sm \.g2-select__trigger\s*\{[^}]*font-size:\s*var\(--yunbao-product-text-code\)/s);
    expect(indexCss).toMatch(/\.g2-select__menu\s*\{[^}]*position:\s*fixed[^}]*z-index:\s*var\(--yunbao-g2-z-modal-dropdown\)/s);
    expect(chatTokensCss).not.toContain('.yunbao-g2-select');
    expect(indexCss).toMatch(/\.g2-annotation-retention-label\s*\{[^}]*flex:\s*none[^}]*white-space:\s*nowrap/s);
    expect(indexCss).toMatch(/\.g2-annotation-retention-select\s*\{[^}]*width:\s*112px[^}]*flex:\s*none/s);
    expect(chatTokensCss).not.toContain('.yunbao-annotation-retention-label');
    expect(chatTokensCss).not.toContain('.yunbao-annotation-retention-select');
    expect(indexCss).toMatch(/\.yunbao-g2-textarea\s*\{[^}]*min-height:\s*84px[^}]*border-radius:\s*var\(--yunbao-g2-radius-md\)[^}]*font-size:\s*var\(--yunbao-product-text-control\)/s);
    expect(chatTokensCss).not.toContain('.yunbao-g2-textarea');
  });
});

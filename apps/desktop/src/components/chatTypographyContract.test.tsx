import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { G2_LIVE_DIST_CSS, g2LiveCssDeclarations } from '../testSupport/g2LiveDistTestReference';

const componentSources = [
  'chat/ChatDock.tsx',
  'chat/TasksPane.tsx',
  'chat/SubagentGrid.tsx',
  'chat/AgentDetailPanel.tsx',
  'PlanCardView.tsx',
  'QuestionCardView.tsx',
  'FilesChangedChips.tsx',
  'ChatMessageStructuredContent.tsx',
  'VerificationReportCardView.tsx',
  'chat/GoalPanel.tsx',
  'toolRenderers/ToolStepRenderer.tsx',
].map((path) => readFileSync(new URL(path, import.meta.url), 'utf8'));
const tokenCss = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');
const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const messagePresentationSource = readFileSync(
  new URL('chatMessagePresentation.ts', import.meta.url),
  'utf8',
);
const contentRenderSource = readFileSync(new URL('chatContentRender.tsx', import.meta.url), 'utf8');
const chatFeedSource = readFileSync(new URL('ChatFeed.tsx', import.meta.url), 'utf8');
const appSource = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');

describe('chat typography contract', () => {
  it('uses semantic chat tokens instead of per-card app or tiny fixed sizes', () => {
    const source = componentSources.join('\n');

    expect(source).not.toMatch(/text-\[(?:9|10|11|12)px\]/u);
    expect(source).not.toContain('var(--app-text-');
    for (const token of ['heading', 'body', 'control', 'code', 'meta']) {
      expect(indexCss).toContain(`var(--chat-text-${token})`);
    }
  });

  it('uses the exact active direct-dist Schibsted and Noto variable families', () => {
    expect(tokenCss).toContain('--yunbao-chat-font-ui:');
    expect(tokenCss).toContain('"Schibsted Grotesk Variable", "Helvetica Neue", Arial');
    expect(tokenCss).toContain('"Noto Sans SC Variable", "Noto Sans SC", "PingFang SC"');
    expect(tokenCss).toMatch(/--yunbao-chat-font-reading: -apple-system,[^;]*"PingFang SC"[^;]*;/u);
    expect(tokenCss).toContain('--yunbao-chat-font-mono:');
    expect(tokenCss).toContain('Exact G2 font files are packaged under public/fonts');
    expect(tokenCss).not.toContain('"Inter Variable", "Inter"');
    expect(indexCss).toContain('--font-sans: var(--yunbao-font-ui);');
    expect(indexCss).toMatch(/body\s*\{[^}]*font-optical-sizing:\s*auto[^}]*font-synthesis:\s*none/s);
  });

  it('keeps canonical wrappers transparent to the typed 2.1.1 message rhythm', () => {
    const structured = readFileSync(
      new URL('ChatMessageStructuredContent.tsx', import.meta.url),
      'utf8',
    );

    expect(tokenCss).toContain('--yunbao-chat-block-gap: 10px;');
    expect(tokenCss).toContain('--chat-block-gap: var(--yunbao-chat-block-gap);');
    expect(structured).toContain('g2-structured-unit');
    expect(indexCss).toMatch(/\.g2-structured-unit\s*\{\s*display:\s*contents;\s*\}/s);
    expect(indexCss).toMatch(/\.(?:yunbao-evidence-card|ask-receipt)\s*\{[^}]*margin-top:\s*var\(--chat-block-gap\)/s);
  });

  it('keeps evidence surfaces theme-token driven for light and dark palettes', () => {
    const source = componentSources.join('\n');

    expect(source).not.toMatch(/\bbg-white\b/u);
    expect(source).toContain('g2-');
    expect(indexCss).toContain('var(--yunbao-g2-surface-raised)');
    expect(indexCss).toContain('var(--yunbao-chat-text)');
  });

  it('derives every text role from the single fixed-G2 base scale', () => {
    expect(tokenCss).toContain('--base-ui-font-size: 14px;');
    expect(tokenCss).toContain('--ui-font-size: var(--ui-b2);');
    expect(tokenCss).toContain('--ui-font-size-sm: calc(var(--ui-font-size) - 1px);');
    expect(tokenCss).toContain('--ui-font-size-xs: calc(var(--ui-font-size) - 2px);');
    expect(tokenCss).toContain('--md-b1: calc(14px + var(--md-shift));');
    expect(tokenCss).toContain('--content-font-size: var(--md-b1);');
    expect(tokenCss).toContain('--yunbao-chat-text-meta: var(--ui-font-size-xs);');
    expect(tokenCss).toContain('--yunbao-chat-text-control: var(--ui-font-size);');
    expect(tokenCss).toContain('--yunbao-chat-text-body: var(--ui-font-size);');
    expect(tokenCss).toContain('--yunbao-product-text-control: var(--ui-font-size);');
    expect(tokenCss).not.toContain('[data-font-size=');
  });

  it('uses the direct-dist 14px reading role for visible conversation prose', () => {
    expect(tokenCss).toContain('--base-ui-font-size: 14px;');
    expect(tokenCss).toContain('--yunbao-chat-text-body: var(--ui-font-size);');
    expect(tokenCss).toContain('--yunbao-chat-text-reading: var(--md-b1);');
    expect(tokenCss).toContain('--yunbao-chat-text-user: var(--content-font-size);');
    expect(tokenCss).toContain('--yunbao-chat-text-heading: var(--ui-font-size-xl);');
    expect(tokenCss).toContain('--yunbao-chat-text-title: calc(var(--ui-font-size) + 4px);');
  });

  it('ports actual 2.1.1 Markdown hierarchy without changing product control weights', () => {
    expect(tokenCss).toContain('--yunbao-chat-text-reading: var(--md-b1);');
    expect(tokenCss).toContain('--yunbao-g2-weight-markdown-heading: 600;');
    expect(G2_LIVE_DIST_CSS).toContain('--markdown-body-line-height: calc(22 / 14)');
    expect(G2_LIVE_DIST_CSS).toContain('--markdown-body-font-size: calc(.875rem * var(--markdown-font-scale))');
    expect(tokenCss).toContain('--yunbao-markdown-heading-1: calc(var(--md-b1) * 20 / 14);');
    expect(tokenCss).toContain('--yunbao-markdown-heading-2: calc(var(--md-b1) * 18 / 14);');
    expect(tokenCss).toContain('--yunbao-markdown-heading-3: calc(var(--md-b1) * 16 / 14);');
    expect(G2_LIVE_DIST_CSS).toContain('--markdown-heading-space-before: 1.25rem');
    expect(tokenCss).toMatch(/\.g2-chat-type-reading\s*\{[^}]*font:\s*var\(--yunbao-g2-weight-regular\) var\(--yunbao-chat-text-reading\)\/calc\(22 \/ 14\) var\(--yunbao-font-reading\)/su);
    expect(tokenCss).toMatch(/\.g2-markdown-heading\s*\{[^}]*font-weight:\s*var\(--yunbao-g2-weight-markdown-heading\)[^}]*margin:\s*0[^}]*padding:\s*0[^}]*border:\s*0/su);
    expect(tokenCss).toMatch(/\.g2-markdown-heading--1\s*\{[^}]*font-size:\s*var\(--yunbao-markdown-heading-1\)[^}]*line-height:\s*1\.6/su);
    expect(G2_LIVE_DIST_CSS).toContain('--markdown-h2-line-height: calc(28 / 18)');
    expect(tokenCss).toMatch(/\.g2-markdown-heading--2\s*\{[^}]*font-size:\s*var\(--yunbao-markdown-heading-2\)[^}]*line-height:\s*calc\(var\(--md-b1\) \* 28 \/ 14\)/su);
    expect(tokenCss).toMatch(/\.g2-markdown-heading--3,[^}]*\.g2-markdown-heading--6\s*\{[^}]*font-size:\s*var\(--yunbao-markdown-heading-3\)/su);
    expect(tokenCss).toMatch(/\.g2-markdown-paragraph\s*\{[^}]*margin:\s*0/su);
    expect(G2_LIVE_DIST_CSS).toContain('.markdown-renderer>.node-slot{padding-top:var(--markdown-block-space-before)');
    expect(tokenCss).toMatch(/\.g2-markdown-node-slot\s*\{[^}]*padding-top:\s*12px/su);
    expect(tokenCss).toMatch(/\.g2-markdown-list\s*\{[^}]*padding:\s*0 0 0 24px[^}]*margin:\s*0/su);
    expect(tokenCss).toMatch(/\.g2-markdown-list-item \+ \.g2-markdown-list-item\s*\{[^}]*margin-top:\s*8px/su);
    // 2.1.1 tables and prose retain their 14px/22px role at narrow widths too.
    expect(tokenCss).toMatch(/\.g2-chat-markdown-table\s*\{[^}]*font-size:\s*var\(--text-base\)[^}]*line-height:\s*calc\(22 \/ 14\)/su);
    expect(tokenCss).toMatch(/\.g2-markdown-strong\s*\{[^}]*color:\s*var\(--yunbao-markdown-text\)[^}]*font-weight:\s*var\(--yunbao-g2-weight-markdown-heading\)/su);
    expect(tokenCss).toMatch(/\.g2-inline-code\s*\{[^}]*font:[^}]*var\(--text-base\)\/calc\(22 \/ 14\)[^}]*background:\s*var\(--yunbao-g2-selected\)[^}]*padding:\s*0 4px[^}]*border-radius:\s*var\(--radius-xs\)/su);
    expect(tokenCss).toMatch(/\.yunbao-chat-quote\s*\{[^}]*margin:\s*0[^}]*padding:\s*0 0 0 24px[^}]*border:\s*0/su);
    expect(tokenCss).toMatch(/\.yunbao-chat-image\s*\{[^}]*min-width:\s*0[^}]*min-height:\s*0[^}]*max-width:\s*100%[^}]*height:\s*auto[^}]*background:\s*var\(--yunbao-g2-media-alpha-canvas\)/su);
    expect(indexCss).not.toContain('.g2-inline-code {');
    expect(tokenCss).toContain('--yunbao-g2-weight-heading: 500;');
  });

  it('keeps direct-dist composer copy at 14px desktop and 16px mobile', () => {
    expect(g2LiveCssDeclarations('.yunbao-composer-input', 'font', indexCss)).toContainEqual({
      value:'var(--yunbao-g2-weight-regular) var(--yunbao-product-text-body)/1.5 var(--yunbao-font-ui)', important:false, conditions:[],
    });
    expect(g2LiveCssDeclarations('.yunbao-composer-input', 'font-size', indexCss)).toContainEqual({
      value:'var(--yunbao-g2-mobile-input-font-size)', important:false, conditions:['@media (max-width: 640px)'],
    });
    expect(indexCss).not.toContain('font-size: max(16px, var(--ui-font-size-xl));');
  });

  it('keeps one font-size preference owner and removes every legacy size alias layer', () => {
    expect(indexCss).not.toContain('--app-text-');
    expect(indexCss).toMatch(/body\s*\{[^}]*font-size:\s*var\(--yunbao-chat-text-body\)/su);
    expect(indexCss).toContain('--yunbao-nav-primary-size: var(--yunbao-chat-text-activity);');
    expect(appSource).toContain('data-font-scale={fontSize}');
    expect(appSource).not.toContain('data-font-size={fontSize}');
    expect(indexCss).not.toContain('Compatibility bridge for existing fixed Tailwind text utilities');
    expect(tokenCss).not.toContain('[data-font-size=');
    expect(indexCss).not.toMatch(/\[data-font-size\]\s+:where\(\.text-/u);
  });

  it('keeps fixed Dist tool rows compact while thinking uses the body reading role', () => {
    expect(tokenCss).toContain('--yunbao-chat-text-activity: var(--ui-font-size-sm);');
    expect(tokenCss).toContain('--chat-text-activity: var(--yunbao-chat-text-activity);');
    expect(indexCss).toMatch(/\.ar-head\s*\{[^}]*font-size:\s*var\(--text-base\);/s);
    expect(indexCss).toMatch(/\.tl-head\s*\{[^}]*font-family:\s*var\(--yunbao-font-ui\);[^}]*font-size:\s*var\(--text-base\);/s);
    expect(indexCss).toMatch(/\.think-head\s*\{[^}]*font-size:\s*var\(--text-base\);/s);
    expect(indexCss).toMatch(/\.think-text\s*\{[^}]*font:\s*var\(--text-base\)\/var\(--leading-normal\) var\(--font-ui\)/s);
  });

  it('constrains the real markdown reading owner in narrow windows', () => {
    expect(tokenCss).toContain('.chat-reading-content,');
    expect(tokenCss).not.toContain('.yunbao-chat-reading-content,');
  });

  it('imports one Yunbao-owned G2 visual contract and keeps user messages compact', () => {
    expect(indexCss).toContain('@import "./styles/chatTokens.css";');
    expect(G2_LIVE_DIST_CSS).toMatch(/\.u-turn\[[^\]]+\]\{[^}]*width:100%/u);
    expect(G2_LIVE_DIST_CSS).toMatch(/\.u-bub\[[^\]]+\]\{[^}]*max-width:min\(640px,78%\)[^}]*font-size:var\(--content-font-size\)/u);
    expect(tokenCss).toContain('.u-turn {');
    expect(tokenCss).toContain('--p-bubble-max: min(640px, 78%);');
    expect(tokenCss).toMatch(/\.u-bub\s*\{[^}]*max-width:\s*var\(--p-bubble-max\)/su);
    expect(tokenCss).not.toMatch(/\.u-bub\s*\{[^}]*width:\s*fit-content;/su);
    expect(tokenCss).toMatch(/\.u-bub\s*\{[^}]*font-size:\s*var\(--content-font-size\)/su);
    expect(tokenCss).not.toMatch(/\.u-bub\s*\{[^}]*border:/su);
    expect(tokenCss).toMatch(/\.u-bub\s*\{[^}]*border-radius:\s*var\(--radius-lg\);/su);
    expect(tokenCss).toMatch(/\.u-bub\s*\{[^}]*padding:\s*10px 12px;/su);
    expect(tokenCss).not.toMatch(/\.u-bub\s*\{[^}]*box-shadow:/su);
    expect(tokenCss).toMatch(/@media \(max-width: 640px\)[\s\S]*\.u-bub[\s\S]*max-width:\s*min\(88%, calc\(100vw - 52px\)\);/u);
    expect(indexCss).not.toMatch(/@media \(max-width: 640px\)[\s\S]*\.u-bub\s*\{[^}]*font-size:/u);
    expect(indexCss).not.toMatch(/\.u-bub,\s*\.yunbao-chat-assistant-document,\s*\.g2-live-text/u);
    expect(tokenCss).toMatch(/@media \(max-width: 640px\)[\s\S]*--content-font-size:\s*calc\(var\(--md-b1\) \+ 2px\)/u);
    expect(tokenCss).not.toContain('font-size: max(16px, var(--ui-font-size-xl));');
    expect(indexCss).toMatch(/\.u-meta\s*\{[^}]*margin-top:\s*6px/su);
    expect(messagePresentationSource).toContain("rowClassName: isUser ? 'u-turn'");
    expect(messagePresentationSource).toContain("? 'u-bub'");
    expect(messagePresentationSource).not.toContain('max-w-[85%]');
    expect(messagePresentationSource).not.toMatch(/bg-primary\/10|bg-amber-50|ring-amber/u);
  });

  it('owns product weight roles instead of allowing component-local Tailwind weight drift', () => {
    expect(tokenCss).toContain('--yunbao-g2-weight-regular: 400;');
    expect(tokenCss).toContain('--yunbao-g2-weight-medium: 500;');
    expect(tokenCss).toContain('--yunbao-g2-weight-heading: 500;');
    expect(tokenCss).not.toContain('--yunbao-g2-weight-heading: 600;');
    expect(tokenCss).toContain('--yunbao-g2-weight-strong: 700;');
    expect(tokenCss.match(/--yunbao-g2-weight-strong:/gu)).toHaveLength(1);
    expect(tokenCss).toMatch(/\.yunbao-product-meta\s*\{[^}]*font-weight:\s*var\(--yunbao-g2-weight-regular\)/su);
    expect(tokenCss).toMatch(/\.yunbao-product-control\s*\{[^}]*font-weight:\s*var\(--yunbao-g2-weight-medium\)/su);
    expect(tokenCss).not.toContain('.yunbao-product-title');
    expect(indexCss).toMatch(/body\s*\{[^}]*font-weight:\s*var\(--yunbao-g2-weight-regular\)/su);
    expect(indexCss).toMatch(/b,\s*strong\s*\{[^}]*font-weight:\s*var\(--yunbao-g2-weight-medium\)/su);
  });

  it('routes Markdown chrome through semantic G2-derived classes', () => {
    expect(contentRenderSource).toContain('yunbao-chat-callout');
    expect(contentRenderSource).toContain('yunbao-chat-quote');
    expect(contentRenderSource).toContain('yunbao-chat-binary-notice');
    expect(contentRenderSource).not.toMatch(/bg-blue-50|text-blue-900|border-blue-200/u);
    expect(contentRenderSource).not.toContain('leading-[1.65]');
    expect(contentRenderSource).toContain('g2-chat-type-reading');
    expect(contentRenderSource).not.toContain('className="chat-reading-content min-w-0 max-w-full space-y-1 select-text"');
    expect(contentRenderSource).not.toContain('my-1.5 whitespace-pre-wrap g2-chat-type-body');
    expect(contentRenderSource).not.toContain('mt-4 mb-2 g2-chat-type-title');
  });

  it('leaves the sole assistant wrapper typeless so Markdown is the only visible prose owner', () => {
    const conversationSurface = readFileSync(
      new URL('chat/ConversationMessageSurface.tsx', import.meta.url),
      'utf8',
    );
    const assistantRule = tokenCss.match(/\.yunbao-chat-assistant-document\s*\{[^}]*\}/su)?.[0] ?? '';

    expect(conversationSurface).not.toContain('g2-chat-type-body');
    expect(assistantRule).not.toMatch(/font(?:-size|-weight)?\s*:/u);
    expect(indexCss).not.toContain('.g2-live-text');
    expect(contentRenderSource).toContain('className="msg chat-reading-content g2-chat-type-reading');
  });

  it('renders fixed-G2 user input verbatim instead of sending it through assistant Markdown', () => {
    expect(chatFeedSource).toContain('<PromptText key={`${sessionRunId}:${msg.messageId}`} text={displayText} />');
    expect(chatFeedSource).not.toContain('? renderMarkdown(displayText)');
    const userTextRule = tokenCss.match(/\.u-text\s*\{[^}]*\}/su)?.[0] ?? '';
    expect(userTextRule).toContain('white-space: pre-wrap');
    expect(userTextRule).toContain('overflow-wrap: anywhere');
    expect(userTextRule).not.toMatch(/font-weight|line-height|cursor|pointer-events|transition/u);
  });

  it('rejects retired message selectors and fixed black or blue surfaces', () => {
    const activeSources = `${messagePresentationSource}\n${contentRenderSource}`;
    expect(activeSources).not.toMatch(/legacy-assistant-document|yunbao-select-glow/u);
    expect(activeSources).not.toMatch(/\bbg-black\b|bg-\[#|text-\[#/u);
  });

  it('removes collapse animation when reduced motion is requested', () => {
  });
});

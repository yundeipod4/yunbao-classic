import { existsSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const componentUrl = new URL('./TranscriptSearch.tsx', import.meta.url);
const component = existsSync(componentUrl) ? readFileSync(componentUrl, 'utf8') : '';
const chatFeed = readFileSync(new URL('../ChatFeed.tsx', import.meta.url), 'utf8');
const sidebar = readFileSync(new URL('../../sidebar.tsx', import.meta.url), 'utf8');
const app = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../styles/chatTokens.css', import.meta.url), 'utf8');

describe('active direct-dist transcript-search owner', () => {
  it('ports the upstream Unicode, whitespace, block and CSS Highlight search engine', () => {
    expect(component).toContain('TRANSCRIPT_SEARCH_HIGHLIGHT = \'kimi-transcript-search\'');
    expect(component).toContain('TRANSCRIPT_SEARCH_CURRENT_HIGHLIGHT = \'kimi-transcript-search-current\'');
    expect(component).toContain("'ς': 'σ'");
    expect(component).toContain("'ß': 'ss'");
    expect(component).toContain("'ﬃ': 'ffi'");
    expect(component).toContain("'K': 'k'");
    expect(component).toContain("'script, style, noscript, template, [inert], .top-sentinel'");
    expect(component).toContain("const SEARCH_RESULT_LIMIT = 1_000;");
    expect(component).toContain('document.createTreeWalker');
    expect(component).toContain('NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT');
    expect(component).toContain('getClientRects().length === 0');
    expect(component).toContain('globalThis.Highlight');
    expect(component).toContain('CSS.highlights');
  });

  it('ports the upstream debounce, observation, keyboard and reveal mechanics', () => {
    expect(component).toContain('const INPUT_DEBOUNCE_MS = 800;');
    expect(component).toContain('const MUTATION_THROTTLE_MS = 400;');
    expect(component).toContain('const MUTATION_MAX_STALE_MS = 1_500;');
    expect(component).toContain('const RING_REMEASURE_MS = 120;');
    expect(component).toContain('new MutationObserver');
    expect(component).toContain('new ResizeObserver');
    expect(component).toContain("attributeFilter: ['inert', 'style', 'class']");
    expect(component).toContain("event.key === 'Enter'");
    expect(component).toContain("event.key === 'Escape'");
    expect(component).toContain('range.getClientRects()');
    expect(component).toContain('createPortal');
  });

  it('keeps transcript search in the canonical ConversationPane and separate from global Sidebar search', () => {
    expect(chatFeed).toContain('openConversationSearch(): void;');
    expect(chatFeed).toContain('<TranscriptSearch');
    expect(chatFeed).toContain("pane={scrollSectionRef.current}");
    expect(chatFeed).toContain("className={`g2-chat-message-frame chat");
    expect(chatFeed).toContain('isTranscriptSearchShortcut(event)');
    expect(sidebar).toContain('data-testid="nav-search-conversation"');
    expect(sidebar).toContain('<SidebarSearchDialog');
    expect(sidebar).not.toContain('onSearchConversation');
    expect(app).not.toContain('onSearchConversation={() => chatFeedRef.current?.openConversationSearch()}');
  });

  it('uses the exact fixed-Dist floating search geometry and highlight palette', () => {
    expect(css).toContain('--yunbao-g2-search-match: #ffe066;');
    expect(css).toContain('--yunbao-g2-search-current: #ffc531;');
    expect(css).toMatch(/::highlight\(kimi-transcript-search\)\s*\{[^}]*background-color:\s*var\(--yunbao-g2-search-match\)/su);
    expect(css).toMatch(/\.tsearch\s*\{[^}]*top:\s*calc\(48px \+ 12px\)[^}]*right:\s*12px[^}]*width:\s*min\(340px, calc\(100% - 24px\)\)[^}]*border:\s*\.5px solid var\(--yunbao-g2-line\)[^}]*border-radius:\s*var\(--yunbao-g2-radius-2xl\)[^}]*box-shadow:\s*var\(--yunbao-g2-shadow-menu\)/su);
    expect(css).toMatch(/\.tsearch-main\s*\{[^}]*gap:\s*8px[^}]*padding:\s*4px 8px[^}]*min-height:\s*40px/su);
    expect(css).toMatch(/\.tsearch-input\s*\{[^}]*height:\s*32px[^}]*font-size:\s*var\(--ui-font-size\)/su);
    expect(css).toMatch(/\.tsearch-foot-wrap\s*\{[^}]*grid-template-rows:\s*0fr[^}]*var\(--yunbao-g2-duration-slow\)/su);
    expect(css).toMatch(/\.tsearch-ring\s*\{[^}]*border:\s*2px solid var\(--yunbao-chat-state-warning\)/su);
  });
});

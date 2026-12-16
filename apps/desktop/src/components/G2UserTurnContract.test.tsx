import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';

import { describe, expect, it } from 'vitest';

import { G2_LIVE_DIST_CSS, G2_LIVE_DIST_JS, G2_LIVE_DIST_MANIFEST } from '../testSupport/g2LiveDistTestReference';
import { G2_DIRECT_DIST_PRESENTATION_ABI } from '../uiContract/g2ReferenceVisualContract';
import { ConversationMessageSurface } from './chat/ConversationMessageSurface';

const chatTokens = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');
const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const feed = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
const presentation = readFileSync(new URL('./chatMessagePresentation.ts', import.meta.url), 'utf8');

describe('shared user-turn owner with selective 2.1.1 updates', () => {
  it('uses the active 2.1.1 reference for shared user turns', () => {
    expect(G2_LIVE_DIST_MANIFEST.artifacts).toEqual(
      G2_DIRECT_DIST_PRESENTATION_ABI.artifacts,
    );
    expect(G2_LIVE_DIST_JS).toContain('class:"u-turn"');
    expect(G2_LIVE_DIST_CSS).toMatch(
      /\.u-turn\[data-v-[^\]]+\]\{display:flex;flex-direction:column;align-items:flex-end;align-self:flex-start;width:100%\}/u,
    );
    expect(G2_LIVE_DIST_CSS).toMatch(
      /\.u-bub\[data-v-[^\]]+\]\{align-self:flex-end;max-width:min\(640px,78%\);background:var\(--color-user-bubble-bg\);color:var\(--color-text\);border-radius:var\(--radius-lg\);padding:10px 12px;font-size:var\(--content-font-size\);line-height:var\(--leading-normal\)\}/u,
    );
    expect(G2_LIVE_DIST_CSS).toMatch(
      /\.u-meta\[data-v-[^\]]+\]\{[^}]*gap:6px;max-width:78%;margin-top:6px\}/u,
    );
  });

  it('uses one exact u-turn/u-bub owner across timeline and secondary conversations', () => {
    const html = renderToStaticMarkup(
      <ConversationMessageSurface role="user" density="panel">
        用户问题
      </ConversationMessageSurface>,
    );

    expect(html).toContain('class="g2-conversation-message-row u-turn"');
    expect(html).toContain('class="u-bub"');
    expect(feed).toMatch(/className=\{isUser\s*\?\s*'u-turn'\s*:\s*'yunbao-chat-assistant-content'\}/u);
    expect(feed).toContain("turn.origin === 'user' ? 'is-user'");

    for (const source of [feed, presentation, chatTokens]) {
      expect(source).not.toMatch(/yunbao-chat-user-(?:turn|message|content)/u);
    }
  });

  it('ports the direct selector declarations and shared bubble token without a second visual owner', () => {
    expect(chatTokens).toContain('--p-bubble-max: min(640px, 78%);');
    expect(chatTokens).toMatch(
      /\.u-turn\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*align-items:\s*flex-end;[^}]*align-self:\s*flex-start;[^}]*width:\s*100%;/su,
    );
    expect(chatTokens).toMatch(
      /\.u-bub\s*\{[^}]*align-self:\s*flex-end;[^}]*max-width:\s*var\(--p-bubble-max\);[^}]*background:\s*var\(--color-user-bubble-bg\);[^}]*color:\s*var\(--color-text\);[^}]*border-radius:\s*var\(--radius-lg\);[^}]*padding:\s*10px 12px;[^}]*font-size:\s*var\(--content-font-size\);[^}]*line-height:\s*var\(--leading-normal\);/su,
    );
    expect(chatTokens).toMatch(
      /@media \(max-width: 640px\)[\s\S]*?\.u-bub\s*\{[^}]*max-width:\s*min\(88%, calc\(100vw - 52px\)\);/u,
    );
    expect(indexCss).toMatch(
      /\.u-meta\s*\{[^}]*align-self:\s*flex-end;[^}]*display:\s*flex;[^}]*justify-content:\s*flex-end;[^}]*align-items:\s*center;[^}]*gap:\s*6px;[^}]*max-width:\s*78%;[^}]*margin-top:\s*6px;/su,
    );
    const bubbleRule = chatTokens.slice(
      chatTokens.indexOf('.u-bub {'),
      chatTokens.indexOf('/* Fixed G2 ChatPane renders user input verbatim'),
    );
    expect(bubbleRule).not.toContain('width: fit-content;');
    expect(bubbleRule).not.toContain('--yunbao-chat-text-user');
    expect(chatTokens).toMatch(/@media \(max-width: 640px\)[\s\S]*--content-font-size:\s*calc\(var\(--md-b1\) \+ 2px\)/u);
    expect(chatTokens).not.toContain('font-size: max(16px, var(--ui-font-size-xl));');
    expect(chatTokens).toMatch(
      /\.g2-message-segment\s*\{[^}]*width:\s*100%;[^}]*min-width:\s*0;/su,
    );
  });
});

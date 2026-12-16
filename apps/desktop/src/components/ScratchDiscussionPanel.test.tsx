import { readFileSync } from 'node:fs';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { G2_LIVE_DIST_CSS, G2_LIVE_DIST_JS } from '../testSupport/g2LiveDistTestReference';
import { ScratchDiscussionPanel } from './ScratchDiscussionPanel';

vi.stubGlobal('window', {
  innerWidth: 1280,
  innerHeight: 800,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  matchMedia: () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }),
});

const panelSource = readFileSync(new URL('./ScratchDiscussionPanel.tsx', import.meta.url), 'utf8');
const feedSource = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
const appSource = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
const rightPanelSource = readFileSync(new URL('./RightPanel.tsx', import.meta.url), 'utf8');
const inputSource = readFileSync(new URL('./ChatInputBar.tsx', import.meta.url), 'utf8');
const controllerSource = readFileSync(
  new URL('./chat/useScratchDiscussionController.ts', import.meta.url),
  'utf8',
);

describe('ephemeral side-chat presentation', () => {
  it('uses canonical user, assistant and CSS-only working owners exactly once', () => {
    const html = renderToStaticMarkup(
      <ScratchDiscussionPanel
        anchor="所选引用"
        anchorExpanded
        messages={[
          { role: 'user', content: '帮我解释' },
          { role: 'assistant', content: '这是解释' },
          { role: 'user', content: '再说一点' },
        ]}
        input=""
        loading
        error={null}
        onToggleAnchor={() => undefined}
        onInputChange={() => undefined}
        onSubmit={() => undefined}
      />,
    );

    expect(html).toContain('data-surface-contract="side-chat"');
    expect(html).toContain('data-side-chat-surface="panel"');
    expect(html).toContain('data-message-presentation="open-assistant"');
    expect(html).toContain('data-message-presentation="compact-user"');
    expect(html).not.toContain('data-testid="yunbao-mascot"');
    expect(html).not.toContain('<canvas');
    expect(html.match(/data-testid="working-indicator"/gu)).toHaveLength(1);
    expect(html).toContain('class="wi-face"');
    expect(panelSource).toContain("from './chat/WorkingIndicator'");
    expect(panelSource).not.toContain('size={18}');
  });

  it('has no local legacy icon or raw 11/12/14/15px type scale', () => {
    expect(panelSource).toContain("from './chat/ConversationMessageSurface'");
    expect(panelSource).toContain("from './ui/YunbaoIcon'");
    expect(panelSource).toContain("from './ui/Button'");
    expect(panelSource).not.toContain('LegacyIcon');
    expect(panelSource).not.toMatch(/text-\[(11|12|14|15)px\]/u);
  });

  it('uses the fixed G2 side-chat composer and shared Button owners', () => {
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

    expect(G2_LIVE_DIST_JS).toContain('__name:"SideChatPanel"');
    expect(G2_LIVE_DIST_JS).toContain('new ResizeObserver');
    expect(G2_LIVE_DIST_JS).toContain('paddingBottom:');
    expect(G2_LIVE_DIST_CSS).toMatch(/\.sc\[[^\]]+\]\{[^}]*position:relative/u);
    expect(G2_LIVE_DIST_CSS).toMatch(/\.sc-composer\[[^\]]+\]\{[^}]*position:absolute[^}]*left:0[^}]*right:0[^}]*bottom:0/u);
    expect(panelSource).toContain('className="sc-composer"');
    expect(panelSource).toContain('className="sc-input"');
    expect(panelSource).toContain('className="sc-send"');
    expect(panelSource).toContain('const composerRef = useRef<HTMLDivElement>(null);');
    expect(panelSource).toContain('new ResizeObserver(updateComposerHeight)');
    expect(panelSource).toContain("paddingBottom: `${composerHeight}px`");
    expect(panelSource).not.toContain('className="sc-footer"');
    expect(panelSource.match(/<Button/gu)?.length ?? 0).toBeGreaterThanOrEqual(1);
    expect(panelSource).not.toContain('yunbao-product-composer');
    expect(panelSource).not.toMatch(/\bh-7\b|rounded-\[10px\]|\bfont-semibold\b|h-\[58px\]/u);

    expect(css).toMatch(/\.sc\s*\{[^}]*position:\s*relative;/s);
    expect(css).toMatch(/\.sc-composer\s*\{[^}]*position:\s*absolute;[^}]*left:\s*0;[^}]*right:\s*0;[^}]*bottom:\s*0;[^}]*padding:\s*8px 10px[^}]*border-top:\s*var\(--p-hairline\) solid var\(--yunbao-g2-line\)/s);
    expect(css).toMatch(/\.sc-input\s*\{[^}]*border-radius:\s*var\(--yunbao-g2-radius-sm\)[^}]*padding:\s*7px 9px[^}]*font:\s*var\(--yunbao-product-text-control\)\/1\.5 var\(--yunbao-font-ui\)/s);
    expect(css).toMatch(/\.sc-send\s*\{[^}]*background:\s*var\(--yunbao-g2-accent\)[^}]*color:\s*var\(--yunbao-g2-text-on-accent\)/s);
  });

  it('keeps side chat ephemeral and returns only an explicit compact summary', () => {
    expect(controllerSource).toContain('Record<string, ScratchDiscussionSessionState>');
    expect(controllerSource).toContain('requestVersionsRef');
    expect(controllerSource).toContain('summarizeScratchDiscussion(current)');
    expect(appSource).toContain('chatFeedRef.current?.attachScratchDiscussion(summary)');
    expect(appSource).toContain('scratchDiscussion.close(current.runId)');
    expect(rightPanelSource).toContain('<ScratchDiscussionPanel');
    expect(feedSource).not.toContain('<ScratchDiscussionPanel');
    expect(panelSource).toContain('aria-expanded={anchorExpanded}');
    expect(panelSource).not.toMatch(/createRun|createSession|memoryApi|runApi/u);
  });

  it('projects the explicit summary through one composer product-context owner', () => {
    expect(inputSource).toContain("from './ComposerProductContext'");
    expect(inputSource).toContain('<ComposerProductContext');
    expect(inputSource).not.toContain('className="g2-composer-scratch-popover');

    const contextSource = readFileSync(
      new URL('./ComposerProductContext.tsx', import.meta.url),
      'utf8',
    );
    expect(contextSource).toContain('data-surface-contract="side-chat"');
    expect(contextSource).toContain('data-side-chat-surface="composer-context"');
    expect(contextSource).toContain('1 条侧聊结论');
  });

  it('routes assistant file links through the same run-owned workspace detail chain', () => {
    expect(panelSource).toContain('onOpenWorkspaceFile?: (path: string, line?: number) => void;');
    expect(panelSource).toContain('{ onOpenPath: onOpenWorkspaceFile },');
    expect(rightPanelSource).toContain('<MessagePathScope runId={detail.runId} cwd="" evidence={[]} onOpenFile={onOpenWorkspaceFile}>');
    expect(rightPanelSource).toContain('renderHandlers={handlers}');
    expect(panelSource).toContain('renderHandlers ?? { onOpenPath: onOpenWorkspaceFile }');
  });

  it('renders streamed assistant deltas in place and uses the exact G2 first-token mascot', () => {
    const streamingHtml = renderToStaticMarkup(
      <ScratchDiscussionPanel
        anchor=""
        anchorExpanded={false}
        messages={[{
          id: 'scratch-assistant:1',
          role: 'assistant',
          content: '正在逐步回答',
          thinking: '先梳理',
          lifecycle: 'streaming',
        }]}
        input=""
        loading
        error={null}
        onToggleAnchor={() => undefined}
        onInputChange={() => undefined}
        onSubmit={() => undefined}
      />,
    );
    expect(streamingHtml).toContain('data-streaming-markdown="true"');
    expect(streamingHtml).toContain('data-testid="activity-thinking-row"');
    expect(streamingHtml).not.toContain('data-testid="working-indicator"');

    const waitingHtml = renderToStaticMarkup(
      <ScratchDiscussionPanel
        anchor=""
        anchorExpanded={false}
        messages={[{ id: 'scratch-user:1', role: 'user', content: '请解释' }]}
        input=""
        loading
        error={null}
        onToggleAnchor={() => undefined}
        onInputChange={() => undefined}
        onSubmit={() => undefined}
      />,
    );
    expect(waitingHtml).toContain('data-testid="working-indicator"');
    expect(waitingHtml).toContain('class="wi-face"');
    expect(waitingHtml).not.toContain('--yunbao-mascot-width:18px');
  });

  it('uses a cancellable incremental stream instead of the one-shot reply path', () => {
    expect(controllerSource).toContain('streamScratchDiscussion');
    expect(controllerSource).toContain('AbortController');
    expect(controllerSource).toContain("event.lifecycle === 'delta'");
    expect(controllerSource).not.toContain('await requestScratchDiscussion({');
  });
});

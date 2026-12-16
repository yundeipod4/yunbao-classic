import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  resolveChatDockGeometry,
  resolveChatFrameGeometry,
  resolveDownstreamCueBottom,
  shouldPinChatAfterContentResize,
  shouldPinChatAfterDockResize,
} from './chatFeedLayout';

describe('chat feed layout ownership', () => {
  it('keeps the fixed G2 Dock as a bottom overlay and reserves its measured height plus 48px', () => {
    expect(resolveChatDockGeometry({
      dockHeight: 176,
      contentGap: 48,
    })).toEqual({
      dockViewportClearance: 176,
      transcriptBottomPad: 224,
      downstreamCueBottom: 188,
    });

    const timeline = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
    const chatCss = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');
    const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    const layoutConstants = readFileSync(new URL('../constants/layout.ts', import.meta.url), 'utf8');
    expect(timeline).toContain('data-chat-dock-layout="absolute-overlay"');
    expect(timeline).toContain('prelude={(');
    expect(layoutConstants).toContain('CHAT_SCROLL_ABOVE_DOCK_GAP_PX = 48');
    expect(timeline).toContain("'--g2-chat-scroll-bottom': `${chatScrollBottomPad}px`");
    expect(chatCss).toMatch(/\.g2-chat-message-frame\s*\{[^}]*flex-shrink:\s*0;/su);
    expect(chatCss).not.toMatch(/\.g2-chat-feed-scroll\s*\{[^}]*padding-bottom:/su);
    expect(indexCss).toMatch(/\.g2-chat-transcript\s*\{[^}]*padding:\s*22px 20px calc\(26px \+ var\(--g2-chat-scroll-bottom\)\);/su);
    expect(indexCss).toMatch(/\.g2-chat-dock-shell\s*\{[^}]*position:\s*absolute;[^}]*right:\s*0;[^}]*bottom:\s*0;[^}]*left:\s*0;/su);
    expect(timeline).not.toContain('APP_FOOTER_HEIGHT_PX');
    expect(timeline).not.toContain('APP_INPUT_DOCK_FOOTER_GAP_PX');
    expect(timeline).not.toContain('APP_INPUT_DOCK_BOTTOM_PX');
    expect(timeline).not.toContain('className={`${dockPositioning} flex justify-center');
    expect(timeline).not.toContain('paddingBottom: isTerminalLayout ? terminalInputReservePx');
  });

  it('uses the fixed-G2 centred empty-session owner instead of the legacy Clutch welcome dashboard', () => {
    const source = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
    const chatCss = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');

    expect(source).toContain('data-empty-session-layout="g2-centered-composer"');
    expect(source).toContain("className={`g2-chat-feed-host ${showEmptyState ? 'is-empty' : 'is-active'}`}");
    expect(chatCss).toMatch(/\.g2-chat-feed-host\.is-empty\s*\{[^}]*grid-template-rows:\s*minmax\(0, 1fr\) auto auto minmax\(0, 1fr\);/su);
    expect(source).toContain('data-testid="g2-empty-session-title"');
    expect(source).toContain('data-testid="g2-empty-session-text"');
    expect(source).toContain('data-testid="g2-empty-workspace-picker"');
    expect(source).toContain('contextIndicator={composerContextIndicator}');
    expect(source).toContain('const composerContextIndicator = showEmptyState ? null : contextUsageIndicator;');

    expect(source).not.toContain("import { clutchMarkUrl } from '../assets/brand'");
    expect(source).not.toContain('WELCOME_CARDS');
    expect(source).not.toContain('fetchWelcome');
    expect(source).not.toContain('welcomePoeticLine');
    expect(source).not.toContain('welcomeContinuePicked');
    expect(source).not.toContain('w-[72px] h-[72px]');
  });

  it('keeps panel geometry outside ChatFeed and leaves inline padding to the fixed-G2 surface owners', () => {
    const source = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

    expect(source).not.toContain('leftChromePad');
    expect(source).not.toContain('rightChromePad');
    expect(source).not.toContain('paddingLeft:');
    expect(source).not.toContain('paddingRight:');
    expect(source).not.toContain('resolveChatCanvasInsets');
    expect(source).not.toContain('selectedSidebarWidth');
    expect(source).not.toContain('rightSidebarWidth');
    expect(css).toMatch(/\.g2-chat-transcript\s*\{[^}]*padding:\s*22px 20px calc\(26px \+ var\(--g2-chat-scroll-bottom\)\)/su);
    expect(css).toMatch(
      /@media \(max-width: 640px\)\s*\{[\s\S]*?\.g2-chat-transcript\s*\{[^}]*padding:\s*14px max\(12px, var\(--safe-right\)\) calc\(18px \+ var\(--g2-chat-scroll-bottom\)\) max\(12px, var\(--safe-left\)\)/su,
    );
    expect(css).toMatch(/\.g2-downstream-cue-host\s*\{[^}]*left:\s*0[^}]*right:\s*0/su);
    expect(css).toMatch(/\.g2-message-selection-host\s*\{[^}]*left:\s*0[^}]*right:\s*0/su);
  });

  it('keeps one Composer and the original expert owner when adding the G2 home artwork', () => {
    const source = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
    const chatCss = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');
    const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

    expect(source.includes('className="g2-home-mascot"')).toBe(true);
    expect(source).toContain('<NewTaskExpertShortcuts controls={runtimeControls.expert}');
    expect(source).toContain("showEmptyState && isPlainLlmChat && dockPositioning === 'fixed' && !notesCompanion");
    expect(source).toContain('showTaskHome && runtimeControls?.expert');
    expect(source).toContain('workspaceControl={isPlainLlmChat');
    expect(source).not.toContain('<ExpertDockControl');
    expect((source.match(/<ChatInputBar\b/gu) ?? [])).toHaveLength(1);
    expect(chatCss).toMatch(/\.g2-chat-feed-host\[data-task-home='true'\]\s*\{[^}]*overflow-y:\s*auto;/su);
    expect(indexCss).toMatch(/\.g2-chat-feed-host\[data-task-home='true'\]\s+\.g2-chat-dock-shell\s*\{[^}]*padding-right:\s*0;/su);
    expect(indexCss).toMatch(/\.g2-chat-feed-host\[data-task-home='true'\]\s+\.g2-chat-frame\s*\{[^}]*max-width:\s*780px;/su);
    expect(indexCss).toMatch(/\.g2-chat-feed-host\[data-task-home='true'\]\s+\.yunbao-composer-card\s*\{[^}]*min-height:\s*204px;/su);
  });

  it.each([
    { canvasWidth: 480, frameWidth: 480, frameLeft: 0 },
    { canvasWidth: 640, frameWidth: 640, frameLeft: 0 },
    { canvasWidth: 980, frameWidth: 760, frameLeft: 110 },
    { canvasWidth: 1_440, frameWidth: 760, frameLeft: 340 },
  ])(
    'keeps Timeline, WorkingIdentity, WorkPanel and composer on one 760px frame at $canvasWidth px',
    ({ canvasWidth, frameWidth, frameLeft }) => {
      const geometry = resolveChatFrameGeometry({ canvasWidth });

      expect(geometry).toEqual({
        frameWidth,
        frameLeft,
        frameRight: frameLeft + frameWidth,
      });
    },
  );

  it('uses the measured Dock geometry as the only transcript-bottom owner', () => {
    const source = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');

    expect(source).toContain('const chatScrollBottomPad = dockGeometry.transcriptBottomPad;');
    expect(source).not.toContain('isTerminalLayout');
    expect(source).not.toContain('terminalInputReserve');
  });

  it.each([
    { canvasWidth: 438, dockClearance: 228, cueBottom: 240 },
    { canvasWidth: 640, dockClearance: 196, cueBottom: 208 },
    { canvasWidth: 980, dockClearance: 176, cueBottom: 188 },
    { canvasWidth: 1_440, dockClearance: 176, cueBottom: 188 },
  ])(
    'keeps the transparent latest-message cue exactly 12px above the measured Dock at $canvasWidth px',
    ({ dockClearance, cueBottom }) => {
      expect(resolveDownstreamCueBottom(dockClearance)).toBe(cueBottom);
    },
  );

  it('starts without a fabricated Dock height and waits for the fixed-G2 measurement owner', () => {
    const source = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');

    expect(source).toContain('const [dockHeight, setDockHeight] = useState(0);');
    expect(source).not.toContain('const [dockHeight, setDockHeight] = useState(120);');
  });

  it('pins the latest message after the measured Dock height changes while following', () => {
    expect(shouldPinChatAfterDockResize({
      previousClearance: 160,
      nextClearance: 202,
      following: true,
    })).toBe(true);
    expect(shouldPinChatAfterDockResize({
      previousClearance: 202,
      nextClearance: 160,
      following: true,
    })).toBe(true);
  });

  it('does not move a reader browsing history when the Dock height changes', () => {
    expect(shouldPinChatAfterDockResize({
      previousClearance: 160,
      nextClearance: 202,
      following: false,
    })).toBe(false);
    expect(shouldPinChatAfterDockResize({
      previousClearance: 160,
      nextClearance: 160,
      following: true,
    })).toBe(false);
  });

  it('pins image and Markdown reflow only while the canonical follow state owns latest', () => {
    expect(shouldPinChatAfterContentResize({
      following: true,
      hydrating: false,
      layoutAnimating: false,
      userIntentActive: false,
    })).toBe(true);
    expect(shouldPinChatAfterContentResize({
      following: false,
      hydrating: false,
      layoutAnimating: false,
      userIntentActive: false,
    })).toBe(false);
    expect(shouldPinChatAfterContentResize({
      following: true,
      hydrating: false,
      layoutAnimating: false,
      userIntentActive: true,
    })).toBe(false);
  });

  it('has one in-flow activity region and no duplicate foreground or fallback surface', () => {
    const source = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');

    expect(source).not.toContain('thinkingHeight');
    expect(source).not.toContain('<ForegroundShellBar');
    expect(source).not.toContain('feedFallbackBgJobs.map');
  });

  it('never allocates backend identity chrome in sealed Timeline rows', () => {
    const source = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
    const timeline = source.slice(
      source.indexOf('const renderTurn = useCallback('),
      source.indexOf('<SubmittedPromptStack', source.indexOf('chatPresentationRows.map')),
    );

    expect(timeline).not.toContain('<YunbaoAssistantMark');
    expect(timeline).not.toContain('<WorkingIndicator');
    expect(timeline).not.toContain('<AgentChatAvatar');
    expect(timeline).not.toContain('external-agent-turn');
    expect(timeline).not.toContain('shouldShowMessageHeader');
    expect(timeline).not.toContain('isBuiltinAssistantAgent');
    expect(timeline).toContain("timelineMessagePresentation.turnRole === 'user'");
  });

  it('keeps pending approval actions in the single Dock interaction slot', () => {
    const feedSource = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
    const dockSource = readFileSync(new URL('./chat/ChatDock.tsx', import.meta.url), 'utf8');
    const timelineSource = readFileSync(
      new URL('./ChatMessageStructuredContent.tsx', import.meta.url),
      'utf8',
    );
    const projectionSource = readFileSync(
      new URL('./chatFeedProjection.ts', import.meta.url),
      'utf8',
    );
    const cardSource = readFileSync(new URL('./PlanCardView.tsx', import.meta.url), 'utf8');

    expect(feedSource).toContain('pendingApproval={pendingApprovalCard ? {');
    expect(feedSource).toContain(
      "chatFeedProjection.pendingInteraction?.kind === 'approval'",
    );
    expect(feedSource).not.toContain('data-testid="approval-dock-status"');
    expect(dockSource).toContain("if (question?.status === 'pending') return 'question'");
    expect(dockSource).toContain('<ApprovalCard');
    expect(projectionSource).toContain("(block.payload.kind ?? 'plan_review') === 'plan_review'");
    expect(timelineSource).toContain('<PlanPanel');
    expect(timelineSource).not.toContain('<PlanCardView');
    expect(timelineSource).not.toContain('message.planCard');
    expect(feedSource).not.toContain('data-testid="chat-approve"');
    expect(feedSource).not.toContain('data-testid="chat-reject"');
    expect(cardSource).toContain('data-testid="approval-actions"');
    expect(cardSource).toContain('data-testid="approval-approve-session"');
  });

  it('keeps the same ChatDock and composer mounted while a run is streaming', () => {
    const source = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
    const dockStart = source.indexOf('data-chat-frame-owner="dock"');
    const dockOwner = source.slice(dockStart, source.indexOf('{scratchOpen &&', dockStart));

    expect(dockStart).toBeGreaterThan(-1);
    expect(dockOwner).toContain('<ChatDock');
    expect(dockOwner).toContain('<ChatInputBar');
    expect(dockOwner).toContain('isRunning={isRunning}');
    expect(dockOwner).toContain(
      'onStopRun={runtimeCapabilities.executionStop ? onStopRun : undefined}',
    );
    expect(dockOwner).toContain('stopExecutionActive={nativeExecutionStopActive}');
    expect(dockOwner).toContain('runtimeSendAvailable={!runtimeControls?.expert?.teamSubmission && runtimeCapabilities.composerSend && chatFeedProjection.chatSendAvailable && (');
    expect(dockOwner).not.toContain("t('Workflow running')");
    expect(dockOwner).not.toContain("t('Receiving sidecar events')");
    expect(dockOwner).not.toContain('isRunning && !awaitingHuman && !isPlainLlmChat && !isRefining');
  });

  it('ports one centred absolute Dock owner without legacy sidebar-derived insets', () => {
    const source = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
    const dockStart = source.indexOf('data-chat-dock-layout="absolute-overlay"');
    const dockEnd = source.indexOf('{annotationMarkers.length > 0', dockStart);
    const dockOwner = source.slice(dockStart, dockEnd);

    expect(dockStart).toBeGreaterThan(-1);
    expect(dockEnd).toBeGreaterThan(dockStart);
    expect(dockOwner).not.toContain('chatChrome.chatEdgePaddingClass');
    expect(source).not.toContain('chatChrome.chatEdgePaddingClass');
    expect(dockOwner).not.toContain('position: fixed');
    expect(source).not.toContain('chatChrome.sidebarContentInset');
    expect(source).not.toContain('chatChrome.rightContentInset');
  });

  it('marks every message surface as a child of the one frame contract', () => {
    const feedSource = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
    const workingIdentitySource = readFileSync(new URL('./ChatFeedWorkingIdentity.tsx', import.meta.url), 'utf8');
    const dockSource = readFileSync(new URL('./chat/ChatDock.tsx', import.meta.url), 'utf8');

    expect(feedSource).toContain('data-chat-frame-owner="timeline"');
    expect(feedSource).toContain('data-chat-frame-owner="dock"');
    expect(workingIdentitySource).toContain('data-chat-frame-surface="working-identity"');
    expect(dockSource).toContain('data-chat-frame-surface="work-panel"');
    expect(dockSource).toContain('data-chat-frame-surface="composer"');
  });

  it('keeps wide tables, code and paths inside the frame without a body scrollbar', () => {
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    const messageCss = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');

    expect(css).toContain('.g2-chat-frame {');
    expect(messageCss).toContain('overflow-wrap: anywhere;');
    expect(messageCss).toContain('.chat-reading-content :where(pre, table)');
    expect(messageCss).toContain('overscroll-behavior-inline: contain;');
    expect(css).toContain('body {\n  overflow-x: hidden;');
  });

  it('has one follow-state owner instead of a second near-bottom ref', () => {
    const source = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');

    expect(source).not.toContain('nearBottomRef');
    expect(source).toContain('chatFollowStateRef.current.following');
  });
});

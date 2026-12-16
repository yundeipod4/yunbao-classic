import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const componentPath = path.resolve(__dirname, 'ChatFeed.tsx');
const cssPath = path.resolve(__dirname, '../styles/chatTokens.css');
const indexCssPath = path.resolve(__dirname, '../index.css');
const legacyChromeAdapterPath = path.resolve(__dirname, '../platform/chrome/chatChrome.ts');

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

describe('ChatFeed fixed G2 owner contract', () => {
  it('captures explicit Skill commands before attaching note, quote, annotation, or side-chat text', () => {
    const source = fs.readFileSync(componentPath, 'utf8');
    const submit = source.slice(source.indexOf('const handleSendWithAttachments = async'),
      source.indexOf('const isDefaultNewSessionTitle'));
    expect(submit).toContain('collectComposerSkillInvocations(text)');
    expect(submit.indexOf('collectComposerSkillInvocations(text)'))
      .toBeLessThan(submit.indexOf('for (const att of attachments)'));
    expect(submit).not.toContain('collectComposerSkillInvocations(fullText)');
    expect(submit).not.toContain('collectComposerSkillInvocations(trimmed)');
    expect(submit).toContain("classicSteerPending ? [] : taskNoteMaterials");
    expect(submit).toContain("classicSteerPending ? [] : skillInvocations");
    expect(submit).toMatch(/onSendMessage\(trimmed, attachments, \{\s*clientMessageId,\s*skillInvocations,/u);
  });

  it('consumes the single projected feed instead of interpreting Clutch or rebuilding projections', () => {
    const source = fs.readFileSync(componentPath, 'utf8');

    expect(source).toContain('const messages = chatFeedProjection.messageEnvelopes;');
    expect(source).toContain('const timelineMessages = chatFeedProjection.timelineMessages;');
    expect(source).toContain('const chatPresentationRows = chatFeedProjection.presentationRows;');
    expect(source).toContain('projection={chatFeedProjection.dock}');
    expect(source).not.toContain('projectChatFeedState(');
    expect(source).not.toMatch(/(?:ClutchState|clutchStore|useClutch)/u);
  });

  it('uses semantic G2 ConversationPane anatomy with no utility or inline geometry owner', () => {
    const source = fs.readFileSync(componentPath, 'utf8');

    expect(source).toContain("className={`g2-chat-feed-host ${showEmptyState ? 'is-empty' : 'is-active'}`}");
    expect(source).toContain('data-active-run-id={sessionRunId}');
    expect(source).toContain("className={`g2-chat-feed-scroll ${showEmptyState");
    expect(source).toContain('className={`g2-chat-message-frame');
    expect(source).toContain('className="g2-workspace-chrome-row is-chat"');
    expect(source).toContain('className="g2-chat-composer-host"');
    expect(source).toContain('g2-chat-frame g2-chat-transcript');
    expect(source).not.toContain('motion="down"');
    expect(source).toContain('className="g2-chat-message-menu"');

    expect(source).not.toContain('workspaceChromeRowClass');
    expect(source).not.toContain("className=\"group/msg g2-message-segment w-full\"");
    expect(source).not.toContain('className="yunbao-composer-shell w-full flex justify-center"');
    expect(source).not.toContain('className="g2-chat-message-menu fixed');
    expect(source).not.toContain('gridTemplateRows:');
    expect(source).not.toContain('paddingBottom: chatScrollBottomPad');
    expect(source).not.toContain('style={{ height: terminalBarHeight }}');
    expect(source).not.toContain('chatChromeForHost');
    expect(source).not.toContain('chatChrome.');
    expect(source).not.toContain('g2-terminal-');
    expect(source).not.toContain('isTerminalLayout');
    expect(source).not.toContain('terminalInputReserve');
    expect(source).not.toContain('yunbao-chat-frame');
    expect(source).not.toContain('yunbao-chat-transcript');
    expect(fs.existsSync(legacyChromeAdapterPath)).toBe(false);

    expect(classNamePayloads(source)).not.toMatch(
      /(?:^|\s)(?:group(?:\/msg)?|hidden|absolute|relative|fixed|flex|grid|block|inline-flex|truncate|overflow-hidden|overflow-visible|overflow-y-auto|items-[\w-]+|justify-[\w-]+|flex-[\w-]+|shrink-\d+|gap-[\d.]+|[mp][trblxy]?-[\d.]+|[wh]-full|min-[wh]-[\w.]+|max-[wh]-[\w.]+|px-[\d.]+|pb-[\d.]+|box-border|text-on-[\w/-]+|g2-weight-[\w-]+|yunbao-product-[\w-]+)(?=\s|$)/u,
    );
  });

  it('keeps Yunbao note and document semantics inside one G2 card presentation owner', () => {
    const source = fs.readFileSync(componentPath, 'utf8');

    expect(source).toContain('className="g2-note-artifact"');
    expect(source).toContain('className="g2-note-artifact-identity"');
    expect(source).toContain('className="g2-note-artifact-copy"');
    expect(source).toContain('className="g2-note-artifact-footer-row"');
    expect(source).toContain('className="g2-docs-card"');
    expect(source).toContain('className="g2-docs-card-title"');
    expect(source).toContain('className="g2-docs-card-row-copy"');

    expect(source).not.toMatch(/className="[^"]*(?:my-[\d.]+|overflow-hidden|text-on-surface|min-w-0|flex-1|truncate|g2-weight-|yunbao-product-|text-error)[^"]*"/u);
  });

  it('owns the fixed G2 ConversationPane geometry and dynamic measurements in CSS', () => {
    const css = `${fs.readFileSync(cssPath, 'utf8')}\n${fs.readFileSync(indexCssPath, 'utf8')}`;

    const hostRule = css.match(/\.g2-chat-feed-host\s*\{[^}]*\}/su)?.[0] ?? '';
    expect(hostRule).toMatch(/display:\s*flex;/u);
    expect(hostRule).toMatch(/flex-direction:\s*column;/u);
    expect(hostRule).toMatch(/min-width:\s*0;/u);
    expect(hostRule).toMatch(/height:\s*100%;/u);
    expect(hostRule).toMatch(/position:\s*relative;/u);
    expect(hostRule).toMatch(/container-type:\s*inline-size;/u);
    expect(css).toMatch(/\.g2-chat-feed-host\.is-empty\s*\{[^}]*display:\s*grid;[^}]*grid-template-rows:\s*minmax\(0, 1fr\) auto auto minmax\(0, 1fr\);/su);
    const scrollRule = css.match(/\.g2-chat-feed-scroll\s*\{[^}]*\}/su)?.[0] ?? '';
    expect(scrollRule).toMatch(/flex:\s*1;/u);
    expect(scrollRule).toMatch(/min-height:\s*0;/u);
    expect(scrollRule).toMatch(/overflow-y:\s*auto;/u);
    expect(scrollRule).toMatch(/scrollbar-gutter:\s*stable;/u);
    expect(scrollRule).not.toMatch(/padding-bottom:/u);
    expect(css).toMatch(/\.g2-chat-feed-scroll\.is-following\s*\{[^}]*overflow-anchor:\s*none;/su);
    expect(css).toMatch(/\.g2-chat-message-frame\s*\{[^}]*width:\s*100%;[^}]*min-width:\s*0;/su);
    expect(css).toMatch(/\.g2-chat-message-frame\s*\{[^}]*flex-shrink:\s*0;/su);
    expect(css).toMatch(/\.g2-chat-frame\s*\{[^}]*max-width:\s*var\(--yunbao-chat-frame-max\);/su);
    expect(css).toMatch(/\.g2-chat-transcript\s*\{[^}]*padding:\s*22px 20px calc\(26px \+ var\(--g2-chat-scroll-bottom\)\);/su);
    expect(css).not.toContain('.yunbao-chat-frame');
    expect(css).not.toContain('.yunbao-chat-transcript');
    expect(css).toMatch(/\.g2-downstream-cue-host\s*\{[^}]*bottom:\s*var\(--g2-downstream-cue-bottom\);/su);
    expect(css).not.toContain('.g2-terminal-');
    expect(css).not.toContain('--g2-terminal-');
    expect(css).toMatch(/\.g2-chat-message-menu\s*\{[^}]*position:\s*fixed;/su);
  });

  it('keeps the conversation surface mounted and visible during an atomic hydrated session swap', () => {
    const source = fs.readFileSync(componentPath, 'utf8');
    const app = fs.readFileSync(path.resolve(__dirname, '../App.tsx'), 'utf8');
    const css = fs.readFileSync(indexCssPath, 'utf8');
    const switchStart = app.indexOf('const applySelectedSession = async');
    const switchEnd = app.indexOf('const handleSelectSession = async', switchStart);
    const sessionSwitch = app.slice(switchStart, switchEnd);

    expect(sessionSwitch).toContain('await runtimeCommands.prepareRunSwitch(session.run_id, selection.signal)');
    expect(sessionSwitch).toContain('runtimeCommands.connect(session.run_id)');
    expect(sessionSwitch).toContain('setSessionRunId(session.run_id)');
    expect(sessionSwitch.indexOf('runtimeCommands.connect(session.run_id)'))
      .toBeLessThan(sessionSwitch.indexOf('setSessionRunId(session.run_id)'));

    expect(sessionSwitch).not.toMatch(/sessionTransitioning|setTimeout|requestAnimationFrame/u);
    expect(source).not.toContain('sessionTransitioning');
    // The conversation stays mounted; queue-only pending/drag UI must not leak
    // across sessions. Do not apply the old whole-file ban to that local owner.
    expect(source.replace(/<QueuedPromptStack\s+key=\{sessionRunId\}/u, '<QueuedPromptStack'))
      .not.toContain('key={sessionRunId}');
    expect(app).not.toMatch(/<ChatFeed\b[^>]*key=\{sessionRunId\}/u);
    expect(source).not.toContain('g2-chat-session-transition');
    expect(css).not.toContain('.g2-chat-session-transition');
  });

  it('does not leave a delayed send-time scroll writer outside the canonical pin controller', () => {
    const source = fs.readFileSync(componentPath, 'utf8');

    expect(source).not.toMatch(/setTimeout\(\(\) => scrollChatToBottom\(\),\s*50\)/u);
  });
});

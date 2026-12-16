import { existsSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { G2_LIVE_DIST_CSS, G2_LIVE_DIST_JS } from '../testSupport/g2LiveDistTestReference';

const workingIdentitySource = readFileSync(new URL('./ChatFeedWorkingIdentity.tsx', import.meta.url), 'utf8');
const feedSource = readFileSync(new URL('./ChatFeed.tsx', import.meta.url), 'utf8');
const projectionSource = readFileSync(new URL('./chatFeedProjection.ts', import.meta.url), 'utf8');
const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const referenceCss = G2_LIVE_DIST_CSS;
const referenceJs = G2_LIVE_DIST_JS;
const bashToolSource = readFileSync(
  new URL('./toolRenderers/BashTool.tsx', import.meta.url),
  'utf8',
);
const grepToolSource = readFileSync(
  new URL('./toolRenderers/GrepTool.tsx', import.meta.url),
  'utf8',
);
const globToolSource = readFileSync(
  new URL('./toolRenderers/GlobTool.tsx', import.meta.url),
  'utf8',
);
const toolRendererPrimitivesSource = readFileSync(
  new URL('./toolRenderers/ToolRendererPrimitives.tsx', import.meta.url),
  'utf8',
);
const toolLineSource = readFileSync(
  new URL('./toolRenderers/ToolLine.tsx', import.meta.url),
  'utf8',
);
const toolStepRendererSource = readFileSync(
  new URL('./toolRenderers/ToolStepRenderer.tsx', import.meta.url),
  'utf8',
);
const swarmToolSource = readFileSync(
  new URL('./toolRenderers/SwarmTool.tsx', import.meta.url),
  'utf8',
);
const activityRunSource = readFileSync(
  new URL('./chat/ActivityRun.tsx', import.meta.url),
  'utf8',
);
const rendererSources = [
  './chat/ActivityRun.tsx',
  './toolRenderers/ToolRendererPrimitives.tsx',
  './toolRenderers/ToolLine.tsx',
  './toolRenderers/ToolStepRenderer.tsx',
  './toolRenderers/ReadTool.tsx',
  './toolRenderers/MediaTool.tsx',
  './toolRenderers/GoalTool.tsx',
  './toolRenderers/WaitForTool.tsx',
  './toolRenderers/AgentTool.tsx',
  './toolRenderers/ForegroundShellAction.tsx',
].map((path) => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n');

function cssRule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return indexCss.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{[^}]*\\}`, 'su'))?.[0] ?? '';
}

describe('fixed G2 live transcript and activity surfaces', () => {
  it('keeps active and sealed assistant blocks in one turn-level G2 renderer', () => {
    expect(workingIdentitySource).not.toContain('export function ChatFeedLiveFrames');
    expect(workingIdentitySource).toContain('export function ChatFeedWorkingIdentity');
    expect(projectionSource).toContain('orderedPresentation: ChatFeedStructuredMessagePresentation | null;');
    expect(projectionSource).not.toContain('liveFrames: readonly ChatFeedLiveOrderedFrame[];');
    expect(feedSource).not.toContain('<ChatFeedLiveFrames');
    expect(feedSource).toContain('presentation={row.orderedPresentation}');
    expect(feedSource).toContain('key={isAssistantTurnOwner ? turn.turnId : msg.messageId}');
    expect(feedSource).toContain('<ChatFeedWorkingIdentity');
    expect(indexCss).not.toContain('.g2-live-blocks');
    expect(indexCss).not.toContain('.g2-live-text');
    expect(workingIdentitySource).not.toContain('chatChrome');
    expect(workingIdentitySource).not.toContain('AgentChatAvatar');
    expect(workingIdentitySource).not.toContain('thinkingAgentName');
    expect(workingIdentitySource).not.toContain('agentLabel');
    expect(workingIdentitySource).not.toContain('g2-live-external');
    expect(workingIdentitySource).not.toContain('showLiveFooter');
    expect(feedSource).not.toContain('thinkingAgentLogo=');
    expect(feedSource).not.toContain('activeAgentAvatar=');
    expect(workingIdentitySource).not.toMatch(/w-full flex justify-start mb-4|whitespace-pre-wrap \[font-size:|text-on-surface-variant\/55/u);
    expect(feedSource).not.toContain('chatChrome={chatChrome}');
    expect(workingIdentitySource).not.toContain("import { ActivityRun } from './chat/ActivityRun'");
    expect(workingIdentitySource).not.toContain('AgentLiveActivity');
  });

  it('lets the transcript own G2 turn rhythm instead of a generic space utility', () => {
    expect(feedSource).toContain('g2-chat-frame g2-chat-transcript');
    expect(feedSource).not.toContain('chatChromeForHost');
    expect(feedSource).toContain("data-message-role={isUser ? 'user' : 'assistant'}");
    expect(indexCss).toMatch(/\.g2-chat-transcript\s*>\s*\[data-message-role='user'\][^{]*\{[^}]*margin-top:\s*16px/su);
    expect(indexCss).toMatch(/\.g2-chat-transcript\s*>\s*\[data-message-role='assistant'\][^{]*\{[^}]*margin-top:\s*10px/su);
  });

  it('ports the current direct Dist ActivityRun disclosure and ToolLine geometry', () => {
    const activityRun = cssRule('.activity-run');
    const activityHead = cssRule('.ar-head');
    const activityBody = cssRule('.ar-body');
    const activityItems = cssRule('.ar-body-inner');
    const toolLine = cssRule('.tool-line');
    const toolHead = cssRule('.tl-head');
    const toolCarHover = cssRule('.tl-car:hover');

    expect(referenceJs).toContain('__name:"ActivityRun"');
    expect(referenceCss).toContain('.ar-head[');
    expect(referenceCss).toContain('.ar-body[');
    expect(referenceCss).toContain('.ar-body-inner[');
    expect(referenceJs).toMatch(/class:[A-Za-z_$][\w$]*\(\["tool-line",\{open:[A-Za-z_$][\w$]*\.open,expandable:[A-Za-z_$][\w$]*\.expandable,err:[A-Za-z_$][\w$]*\.status==="error"\}\]\)/u);
    expect(referenceCss).toContain('.tool-line.open .tl-car-ic');
    expect(existsSync(new URL('./toolRenderers/ToolRow.tsx', import.meta.url))).toBe(false);

    expect(activityRun).toContain('display: flex');
    expect(activityRun).toContain('flex-direction: column');
    expect(activityRun).not.toContain('border:');
    expect(activityRun).not.toContain('background:');
    expect(activityHead).toContain('padding: 0');
    expect(activityHead).toContain('gap: var(--space-2)');
    expect(activityHead).toContain('font-size: var(--text-base)');
    expect(activityHead).toContain('min-height: 20px');
    expect(referenceCss).toContain('.ar-sr-only[');
    expect(referenceCss).not.toContain('.ar-glyph[');
    expect(activityRunSource).toContain('className="ar-sr-only"');
    expect(activityRunSource).not.toContain('className={`ar-glyph');
    expect(activityBody).toContain('display: grid');
    expect(activityBody).toContain('grid-template-rows: minmax(0, 0fr)');
    expect(activityItems).toContain('gap: var(--space-1)');
    expect(activityItems).toContain('padding-top: 6px');

    expect(toolLine).not.toContain('border:');
    expect(toolLine).not.toContain('background:');
    expect(toolHead).toContain('min-height: var(--tl-gutter)');
    expect(toolHead).toContain('gap: var(--tl-gap)');
    expect(toolHead).toContain('font-family: var(--yunbao-font-ui)');
    expect(toolHead).toContain('font-size: var(--text-base)');
    expect(toolHead).toContain('line-height: var(--tl-gutter)');
    expect(toolCarHover).not.toContain('background:');
    expect(toolCarHover).toContain('color: var(--yunbao-chat-text)');
  });

  it('uses the fixed G2 div roots instead of the legacy list-shell owner', () => {
    expect(referenceJs).toContain('["tool-line",{open:');
    expect(referenceJs).toContain('expandable:');
    expect(referenceJs).toContain('err:');
    expect(toolLineSource).not.toMatch(/<\/?li\b/u);
    expect(toolStepRendererSource).not.toMatch(/<\/?li\b/u);
    expect(swarmToolSource).not.toMatch(/<\/?li\b/u);
    expect(activityRunSource).not.toMatch(/<\/?ol\b/u);
    expect(indexCss).not.toContain('.activity-items');
    expect(indexCss).not.toContain('.g2-tool-card-item');
  });

  it('ports the fixed G2 mixed thinking/tool grouping instead of the retired split pipelines', () => {
    expect(referenceJs).toMatch(/function [A-Za-z_$][\w$]*\([A-Za-z_$][\w$]*\)\{return [A-Za-z_$][\w$]*\.tool\.name===[A-Za-z_$][\w$]*\?!0:!\([A-Za-z_$][\w$]*\.tool\.status==="ok"&&[A-Za-z_$][\w$]*\.tool\.media\)\}/u);
    expect(referenceJs).toMatch(/[A-Za-z_$][\w$]*\.length>1&&[A-Za-z_$][\w$]*\.push\(\{kind:"activity-run",items:[A-Za-z_$][\w$]*\}\)/u);
    expect(referenceJs).toMatch(/if\([A-Za-z_$][\w$]*\.kind==="thinking"\)/u);
    expect(referenceJs).toMatch(/[A-Za-z_$][\w$]*\.push\(\{kind:"thinking",thinking:[A-Za-z_$][\w$]*\.thinking/u);
    expect(referenceJs).toMatch(/[A-Za-z_$][\w$]*\.push\(\{kind:"tool",tool:[A-Za-z_$][\w$]*\.tool,sourceIndex:[A-Za-z_$][\w$]*\}\)/u);
  });

  it('keeps tool bodies and live status on semantic G2 classes after expansion', () => {
    expect(rendererSources).not.toContain('g2-agent-live-activity');
    expect(rendererSources).not.toContain('g2-agent-live-footer');
    expect(rendererSources).toContain('g2-tool-chip');
    expect(rendererSources).toContain('g2-tool-artifact-actions');
    expect(rendererSources).toContain('g2-tool-output');
    expect(rendererSources).toContain('g2-tool-output-action');
    expect(rendererSources).toContain('g2-tool-body-stack');
    expect(rendererSources).toContain('className={`agent-card');
    expect(rendererSources).not.toContain('g2-tool-agent-prompt');
    expect(rendererSources).toContain('g2-foreground-shell-action');
    expect(rendererSources).not.toMatch(/\[font-size:|space-y-|rounded-|text-on-surface|bg-surface|px-|py-|mt-1\.5/u);
  });

  it('keeps argument and line-range translation in the registry instead of row renderers', () => {
    const registryOwnedRenderers = [
      './toolRenderers/BashTool.tsx',
      './toolRenderers/WebFetchTool.tsx',
      './toolRenderers/GenericTool.tsx',
      './toolRenderers/ToolStepRenderer.tsx',
    ].map((path) => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n');

    expect(registryOwnedRenderers).not.toContain('step.arguments');
    const swarmSource = readFileSync(
      new URL('./toolRenderers/SwarmTool.tsx', import.meta.url),
      'utf8',
    );
    expect(swarmSource).not.toMatch(/matchAll|step\.arguments|<agent_swarm_result>/u);
  });

  it('uses separate published compact panels and the shared code renderer for Bash', () => {
    expect(bashToolSource).toContain('testId="bash-command-panel"');
    expect(bashToolSource).toContain('testId="bash-output-panel"');
    expect(bashToolSource).toContain('<ChatCodeBlock');
    expect(bashToolSource).not.toContain('g2-tool-command-echo');
  });

  it('shares ToolPanel for Glob, Grep and Generic without another visual owner', () => {
    const genericSource = readFileSync(new URL('./toolRenderers/GenericTool.tsx', import.meta.url), 'utf8');
    for (const source of [globToolSource, grepToolSource, genericSource]) expect(source).toContain('<ToolPanel');
    // Actual released panel, rows, output, glyph and four-scale typography are
    // compared by g2-component-reference.spec.ts. Do not assert the old skin.
    for (const selector of ['.g2-tool-match-list', '.g2-tool-file-list']) {
      expect(cssRule(selector)).not.toMatch(/border:|padding:|background:|max-height:/u);
    }
  });

  it('retains bounded output scrolling in legacy consumers pending direct comparison', () => {
    const output = cssRule('.g2-tool-output-content');

    expect(toolRendererPrimitivesSource).not.toContain('OUTPUT_SCROLL_LINE_COUNT');
    expect(toolRendererPrimitivesSource).not.toContain("' is-scrollable'");
    expect(output).toContain('margin: 0');
    expect(output).toContain('padding: 8px 12px');
    expect(output).toContain('border: .5px solid var(--yunbao-g2-line)');
    expect(output).toContain('border-radius: var(--yunbao-g2-radius-md)');
    expect(output).toContain('background: var(--yunbao-g2-surface-sunken)');
    expect(output).toContain('max-height: 12lh');
    expect(output).toContain('overflow-y: auto');
    expect(output).toContain('scrollbar-gutter: stable');
    expect(indexCss).not.toContain('.g2-tool-output-content.is-scrollable');
  });

  it('keeps the fixed G2 standalone media dimensions and alpha canvas', () => {
    const media = cssRule('.g2-media-tool');
    const imageButton = cssRule('.g2-media-tool-image-button');
    const image = cssRule('.g2-media-tool-image');

    expect(media).toContain('display: inline-flex');
    expect(media).toContain('gap: 6px');
    expect(media).toContain('max-width: 320px');
    expect(imageButton).toContain('padding: 0');
    expect(imageButton).toContain('border-radius: var(--yunbao-g2-radius-md)');
    expect(image).toContain('max-width: 100%');
    expect(image).toContain('background: var(--yunbao-g2-media-alpha-canvas)');
  });
});

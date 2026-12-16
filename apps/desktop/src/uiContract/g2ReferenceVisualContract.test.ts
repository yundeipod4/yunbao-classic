import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { G2_LIVE_DIST_CSS, G2_LIVE_DIST_MANIFEST, g2LiveCssDeclarations } from '../testSupport/g2LiveDistTestReference';
import directDistPresentationAbi from './directDistPresentationAbi.generated.json';
import {
  G2_DIRECT_DIST_PRESENTATION_ABI,
  G2_REFERENCE_VISUAL_CONTRACT,
} from './g2ReferenceVisualContract';

const upstreamSync = JSON.parse(readFileSync(
  new URL('../../../../docs/upstream-message-sync.v1.json', import.meta.url),
  'utf8',
)) as {
  sources: Array<{
    id: string;
    kind: string;
    direct_dist_root?: string;
    manifest_path?: string;
    manifest_role?: string;
    presentation_authority?: string;
    conflict_rule?: string;
    runtime_version?: string;
  }>;
};

describe('G2 reference visual contract', () => {
  it('derives exact presentation measurements from the generated direct-dist ABI', () => {
    expect(G2_DIRECT_DIST_PRESENTATION_ABI).toEqual(directDistPresentationAbi);
    expect(G2_REFERENCE_VISUAL_CONTRACT.reference).toMatchObject({
      index: directDistPresentationAbi.artifacts.index.path,
      indexSha256: directDistPresentationAbi.artifacts.index.sha256,
      script: directDistPresentationAbi.artifacts.script.path,
      scriptSha256: directDistPresentationAbi.artifacts.script.sha256,
      stylesheet: directDistPresentationAbi.artifacts.stylesheet.path,
      sha256: directDistPresentationAbi.artifacts.stylesheet.sha256,
      provenance: `${directDistPresentationAbi.authority.directDistRoot}/index.html`,
    });
    expect(G2_REFERENCE_VISUAL_CONTRACT.geometry).toMatchObject({
      headerHeight: '48px',
      headerOverflowControl: '26px',
      contentMax: '760px',
      contentWide: '920px',
      composerRadius: '32px',
      composerCornerShape: 'superellipse(1.5)',
      composerSendGlyph: '28px inside 32px host',
      workingIndicatorHost: '24 × 16.125px CSS face (WorkingIndicator 2.4.0)',
      hairline: '.5px',
      iconSmall: '14px',
      iconMedium: '16px',
      iconLarge: '20px',
      touchTarget: '44px',
    });
  });

  it('reads the official versioned dist-web entry without a donor-build manifest owner', () => {
    const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

    expect(G2_LIVE_DIST_MANIFEST.authority).toEqual({
      kind: 'official-versioned-dist-web',
      conflictRule: 'direct-dist-web-wins',
      referenceVersion: '2.4.0',
    });
    expect(G2_LIVE_DIST_MANIFEST.artifacts).toEqual(
      G2_DIRECT_DIST_PRESENTATION_ABI.artifacts,
    );

    for (const selector of [
      'ui-button',
      'ui-icon-button',
      'ui-card',
      'ui-badge',
      'ui-input',
      'ui-kbd',
      'ui-seg',
      'ui-dialog',
      'ui-spinner',
    ]) {
      expect(indexCss).toContain(`.${selector} {`);
    }
    expect(indexCss).not.toMatch(
      /\.(?:g2-button|g2-icon-button|g2-ui-card|g2-badge|g2-input|g2-kbd|g2-dialog)(?:\s|\{|--|__)/u,
    );
  });

  it('records the active direct bundle and exact source selectors without claiming runtime ownership', () => {
    expect(G2_REFERENCE_VISUAL_CONTRACT.reference).toMatchObject({
      index: 'index.html',
      indexSha256: G2_LIVE_DIST_MANIFEST.artifacts.index.sha256,
      script: G2_LIVE_DIST_MANIFEST.artifacts.script.path,
      scriptSha256: G2_LIVE_DIST_MANIFEST.artifacts.script.sha256,
      stylesheet: G2_LIVE_DIST_MANIFEST.artifacts.stylesheet.path,
      sha256: G2_LIVE_DIST_MANIFEST.artifacts.stylesheet.sha256,
      sourceRootRole: 'official-versioned-dist-authority',
      presentationAuthority: 'official-versioned-dist-web',
      conflictRule: 'direct-dist-web-wins',
    });
    expect(G2_REFERENCE_VISUAL_CONTRACT.reference).not.toHaveProperty('runtime');
    expect(G2_REFERENCE_VISUAL_CONTRACT.reference).not.toHaveProperty('sourceVersion');
    expect(G2_REFERENCE_VISUAL_CONTRACT.evidenceSelectors).toEqual(expect.arrayContaining([
      ':root',
      '.chat',
      '.a-msg',
      '.tool-line',
      '.chat-dock',
      '.dock-work-panel',
      '.dock-workbar .ui-pill',
      '.sg-grid',
      '.qcard',
      '.qopt',
      '.composer-card',
      '.newmsg-pill',
    ]));
  });

  it('uses the same official 2.4.0 bytes as the machine-readable evidence ledger', () => {
    const source = upstreamSync.sources.find(({ id }) => id === 'kimi-web-2.4.0-reference');

    expect(source).toBeDefined();
    expect(source).toMatchObject({
      kind: 'dist-manifest',
      direct_dist_root: directDistPresentationAbi.authority.directDistRoot,
      manifest_path: 'apps/desktop/src/uiContract/directDistPresentationAbi.generated.json',
      manifest_role: 'generated-evidence-only',
      presentation_authority: 'official-versioned-dist-web',
      conflict_rule: 'direct-dist-web-wins',
      runtime_version: '2.4.0',
    });
    expect(G2_REFERENCE_VISUAL_CONTRACT.reference).toMatchObject({
      stylesheet: G2_LIVE_DIST_MANIFEST.artifacts.stylesheet.path,
      sha256: G2_LIVE_DIST_MANIFEST.artifacts.stylesheet.sha256,
      script: G2_LIVE_DIST_MANIFEST.artifacts.script.path,
      scriptSha256: G2_LIVE_DIST_MANIFEST.artifacts.script.sha256,
      index: G2_LIVE_DIST_MANIFEST.artifacts.index.path,
      indexSha256: G2_LIVE_DIST_MANIFEST.artifacts.index.sha256,
      provenance: `${source?.direct_dist_root}/index.html`,
    });
  });

  it('does not let presentation contracts read the retired Dist bundle beside the active manifest', () => {
    const presentationContractSources = [
      '../components/ApprovalCardContract.test.tsx',
      '../components/ContinuationPickerG2Contract.test.tsx',
      '../components/G2ComposerMenuContract.test.ts',
      '../components/G2LiveActivitySurfaceContract.test.ts',
      '../components/QuestionCardContract.test.tsx',
      '../components/chat/UndoToast.test.tsx',
      '../components/chat/WorkingIndicator.test.tsx',
      '../components/settingsVisualContract.test.ts',
      '../components/ui/G2IconOwnerContract.test.ts',
      './productSurfaceManifest.test.ts',
    ].map((sourcePath) => readFileSync(new URL(sourcePath, import.meta.url), 'utf8')).join('\n');

    expect(presentationContractSources).not.toContain('index-DcRE9HaH.js');
    expect(presentationContractSources).not.toContain('index-DqTZ2G4o.css');
    expect(presentationContractSources).toContain('g2LiveDistTestReference');
  });

  it('freezes the exact reference scale and the Yunbao adaptation target', () => {
    expect(G2_REFERENCE_VISUAL_CONTRACT.typography).toMatchObject({
      meta: { reference: '12px', target: 'var(--ui-font-size-xs)' },
      control: { reference: '14px', target: 'var(--ui-font-size)' },
      body: { reference: '14px', target: 'var(--content-font-size)' },
      userMessageBody: { reference: '14px', target: 'var(--content-font-size)' },
      messageBody: { reference: '14px', target: 'var(--md-b1)' },
      heading: { reference: '16px', target: 'var(--ui-font-size-xl)' },
      title: { reference: '18px', target: 'calc(var(--ui-font-size) + 4px)' },
    });
    expect(G2_REFERENCE_VISUAL_CONTRACT.spacing).toEqual([
      '2px', '4px', '6px', '8px', '12px', '16px', '20px', '24px', '32px',
    ]);
    expect(G2_REFERENCE_VISUAL_CONTRACT.geometry).toMatchObject({
      headerHeight: '48px',
      headerOverflowControl: '26px',
      contentMax: '760px',
      dockPanelHeight: 'min(300px,50vh)',
      dockPanelFixedHeight: 'min(320px, 50vh)',
      composerRadius: '32px',
      composerCornerShape: 'superellipse(1.5)',
      composerInput: '36px min / calc(var(--app-height, 100dvh) / 4) max / calc(var(--app-height, 100dvh) * .7) expanded',
      composerInputPadding: '14px 16px 8px',
      composerToolbarPadding: 'var(--space-1) var(--composer-control-inset) var(--composer-control-inset)',
      composerSendGlyph: '28px inside 32px host',
      latestMessageBottom: '12px',
      hairline: '.5px',
      workingIndicatorHost: '24 × 16.125px CSS face (WorkingIndicator 2.4.0)',
      contextRing: '16px',
      spinnerSizes: '14px sm / 18px md / 28px lg',
      statusGlyphColumn: '18px column',
      subagentCardMin: '180px',
    });
    expect(G2_REFERENCE_VISUAL_CONTRACT.motion).toEqual({
      fast: '120ms',
      base: '160ms',
      slow: '260ms',
      panelShift: '2px',
      panelScale: 0.97,
    });
    expect(G2_REFERENCE_VISUAL_CONTRACT.palette.accent).toMatchObject({
      reference: '#1783ff',
      target: '--yunbao-g2-accent',
    });
    expect(G2_REFERENCE_VISUAL_CONTRACT.palette.background).toMatchObject({
      reference: '#ffffff',
      darkReference: '#121212',
      target: '--yunbao-g2-bg',
    });
    expect(G2_REFERENCE_VISUAL_CONTRACT.structure.assistantTurn.target)
      .toBe('open 100% reading surface without a built-in role header or sealed avatar');
    expect(G2_REFERENCE_VISUAL_CONTRACT.scenes.sideChat).toMatchObject({
      reference: 'SideChatPanel + ChatPane + detailPanel + PanelHeader',
      target: 'one right-detail slot reusing G2 message rows and the shared KimiMascot working identity; Yunbao close clears the ephemeral lifecycle',
    });
  });

  it('binds every direct-dist screenshot audit surface to one implementation owner and one executable contract', () => {
    expect(Object.keys(G2_REFERENCE_VISUAL_CONTRACT.screenshotSurfaces)).toEqual([
      'modelPicker',
      'composerAddMenu',
      'settingsNavigation',
      'chromeTooltipMotion',
      'changesDetailPanel',
      'sidebarSearch',
      'sessionOverflowMenu',
      'sidebarViewMenu',
      'backgroundBashPanel',
      'markdownCodeBlock',
      'fileDirectOpen',
      'userTurn',
    ]);

    for (const surface of Object.values(G2_REFERENCE_VISUAL_CONTRACT.screenshotSurfaces)) {
      expect(surface.reference.length).toBeGreaterThan(0);
      expect(surface.owner).toMatch(/^apps\/desktop\/src\//u);
      expect(surface.test).toMatch(/\.test\.(?:ts|tsx)$/u);
      expect(surface.acceptance.length).toBeGreaterThan(0);
    }

    expect(G2_REFERENCE_VISUAL_CONTRACT.screenshotSurfaces.modelPicker.acceptance)
      .toContain('Clutch supplies provider and model data only');
    expect(G2_REFERENCE_VISUAL_CONTRACT.screenshotSurfaces.userTurn.reference)
      .toContain('.u-turn > .u-bub + .u-meta');
  });

  it('keeps the executable Yunbao token layer aligned with the target values', () => {
    const chatTokens = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');
    const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    const chatFeed = readFileSync(new URL('../components/ChatFeed.tsx', import.meta.url), 'utf8');

    for (const role of Object.values(G2_REFERENCE_VISUAL_CONTRACT.typography)) {
      expect(chatTokens).toContain(`${role.variable}: ${role.target}`);
    }
    expect(indexCss).toContain('--yunbao-chat-frame-max: 760px');
    expect(indexCss).toContain('--yunbao-radius-composer: 32px');
    expect(indexCss).toContain('--yunbao-corner-shape-composer: superellipse(1.5)');
    expect(indexCss).toContain('--yunbao-shadow-input: 0 5px 16px -4px rgba(0, 0, 0, 0.07)');
    expect(indexCss).toContain('--yunbao-radius-control: var(--yunbao-g2-radius-md)');
    expect(indexCss).toContain('--yunbao-radius-card: var(--yunbao-g2-radius-md)');
    expect(indexCss).toContain('--yunbao-subagent-card-min: 180px');
    expect(chatFeed).toContain('chatMessagePresentation({');
    expect(chatTokens).toMatch(/\.g2-chat-type-reading\s*\{[^}]*font:\s*var\(--yunbao-g2-weight-regular\) var\(--yunbao-chat-text-reading\)\/calc\(22 \/ 14\) var\(--yunbao-font-reading\)/s);
    expect(chatTokens).toMatch(/\.yunbao-chat-assistant-document\s*\{[^}]*width:\s*100%[^}]*max-width:\s*100%/s);
    expect(indexCss).not.toContain('.g2-live-open-turn');
    expect(indexCss).not.toContain('.g2-live-blocks');
    expect(chatFeed).toContain('presentation={row.orderedPresentation}');
    expect(indexCss).toMatch(/\.g2-timeline-turn\.a-msg\s*\{[^}]*width:\s*100%[^}]*max-width:\s*100%/s);
    expect(chatFeed).toContain("'yunbao-chat-assistant-content'");
    expect(chatFeed).not.toContain('external-agent-turn');
    expect(chatFeed).not.toContain('font-mono [font-size:var(--chat-text-meta)]');
  });

  it('freezes Dist-owned Header, Composer, Context and work-Dock selectors', () => {
    const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    const chatTokens = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');
    const workPanelRule = indexCss.match(/\.g2-dock-work-panel\s*\{[^}]*\}/s)?.[0] ?? '';

    expect(indexCss).toMatch(/\.yunbao-window-chrome\s*\{[^}]*height:\s*var\(--yunbao-window-chrome-height\)/s);
    const chatHeaderRule = indexCss.match(/\.yunbao-chat-header\s*\{[^}]*\}/s)?.[0] ?? '';
    expect(chatHeaderRule).not.toMatch(/height:|padding:|border-bottom:|background:/u);
    expect(indexCss).toMatch(/\.yunbao-composer-card\s*\{[^}]*border:\s*\.5px solid var\(--yunbao-g2-composer-line\)[^}]*border-radius:\s*var\(--yunbao-radius-composer\)[^}]*corner-shape:\s*var\(--yunbao-corner-shape-composer\)[^}]*box-shadow:\s*var\(--yunbao-shadow-input\)/s);
    expect(indexCss).toMatch(/\.yunbao-composer-card\s*\{[^}]*background:\s*var\(--yunbao-g2-composer-bg\)/s);
    expect(indexCss).toMatch(/\.yunbao-composer-card::after\s*\{[^}]*border:\s*inherit[^}]*border-color:\s*var\(--yunbao-g2-composer-focus-line\)[^}]*opacity:\s*0/s);
    expect(indexCss).toMatch(/\.yunbao-composer-card:focus-within::after\s*\{[^}]*opacity:\s*1/s);
    expect(indexCss).toMatch(/\.yunbao-composer-input::placeholder\s*\{[^}]*color:\s*var\(--yunbao-g2-text-muted\)/s);
    expect(indexCss).toMatch(/\.g2-chat-dock\s*\{[^}]*background:\s*transparent/s);
    expect(indexCss).toMatch(/\.g2-chat-dock::before\s*\{[^}]*linear-gradient\(/s);
    expect(indexCss).toMatch(/\.ctx-group\s*\{[^}]*padding:\s*2px 0/s);
    // Approved 2.4.0 work-Dock spacing uses the composer gutter, not 0.41's fixed inset.
    expect(workPanelRule).toContain('left: calc(var(--dock-inline-left) + 4px)');
    expect(workPanelRule).toContain('right: calc(var(--dock-inline-right) + 4px)');
    expect(workPanelRule).toContain('bottom: 100%');
    expect(workPanelRule).toContain('max-height: min(300px, 50vh)');
    expect(workPanelRule).toContain('margin-bottom: 0');
    const borderDeclarations = g2LiveCssDeclarations('.dock-work-panel', 'border');
    expect(borderDeclarations).toHaveLength(1);
    expect(borderDeclarations[0]).toMatchObject({ conditions: [], important: false });
    const publishedBorder = borderDeclarations[0].value;
    expect(workPanelRule.replace(/\s+/gu, '')).toContain(`border:${publishedBorder.replace(/\s+/gu, '')};`);
    expect(workPanelRule).toContain('border-radius: var(--yunbao-g2-radius-2xl)');
    const backgroundDeclarations = g2LiveCssDeclarations('.dock-work-panel', 'background');
    expect(backgroundDeclarations).toHaveLength(1);
    expect(backgroundDeclarations[0]).toMatchObject({ conditions: [], important: false });
    const publishedBackground = backgroundDeclarations[0].value;
    expect(workPanelRule.replace(/\s+/gu, '')).toContain(`background:${publishedBackground.replace(/\s+/gu, '')};`);
    const publishedFill = G2_LIVE_DIST_CSS.match(/--color-dock-panel-bg:([^;]+);/u)![0];
    const localFill = chatTokens.match(/--color-dock-panel-bg:([^;]+);/u)![0];
    expect(localFill.replace(/\s+/gu, '')).toBe(publishedFill.replace(/\s+/gu, ''));
    expect(workPanelRule).toContain('backdrop-filter: var(--yunbao-g2-menu-backdrop)');
    expect(workPanelRule).toContain('box-shadow: none');
  });

  it('ports the active direct-dist neutral user bubble and compact completed-turn footer', () => {
    const chatTokens = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');
    const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

    expect(chatTokens).toContain('--yunbao-g2-user-bubble-bg: #f5f5f5;');
    expect(chatTokens).toContain('--yunbao-chat-surface-user: var(--yunbao-g2-user-bubble-bg);');
    expect(chatTokens).not.toContain('--yunbao-chat-surface-user-line:');
    expect(indexCss).toMatch(/\.a-time,\s*\.u-time\s*\{[^}]*font-size:\s*var\(--text-base\)[^}]*line-height:\s*20px/su);
    expect(indexCss).toMatch(/\.a-cpbtn,\s*\.u-copy,\s*\.u-edit,\s*\.message-extra-action\s*\{[^}]*font-size:\s*var\(--yunbao-product-text-control\)/su);
    expect(indexCss).toMatch(/\.a-cpbtn,\s*\.u-copy,\s*\.u-edit,\s*\.message-extra-action\s*\{[^}]*opacity:\s*0\.7/su);
  });

  it('keeps the latest-message host transparent and ports the exact fixed-G2 pill surface', () => {
    const chatTokens = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');
    const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

    expect(chatTokens).toMatch(/\.g2-newmsg-pill\s*\{[^}]*border:\s*\.5px solid var\(--yunbao-g2-line\)[^}]*background:\s*var\(--yunbao-g2-surface\)/su);
    expect(indexCss).toMatch(/\.g2-downstream-cue-host\s*\{[^}]*background:\s*transparent/su);
  });

  it('freezes the current fixed-G2 Dist palette instead of the retired approximation', () => {
    const chatTokens = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');
    const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

    expect(chatTokens).toContain('--yunbao-g2-sidebar-bg: #f9fbfc;');
    expect(chatTokens).toContain('--yunbao-g2-bg: #ffffff;');
    expect(chatTokens).toMatch(/html\[data-color-scheme="dark"\]\s*\{[^}]*--yunbao-g2-bg:\s*#121212;/s);
    expect(chatTokens).toMatch(/html\[data-color-scheme="system"\]\s*\{[^}]*--yunbao-g2-bg:\s*#121212;/s);
    expect(chatTokens).toContain('--yunbao-g2-surface: #f5f5f5;');
    expect(chatTokens).toContain('--yunbao-g2-surface-sunken: #f5f5f5;');
    expect(chatTokens).toContain('--yunbao-g2-line: rgba(0, 0, 0, 0.13);');
    expect(chatTokens).toContain('--yunbao-g2-text-muted: rgba(0, 0, 0, 0.6);');
    expect(chatTokens).toContain('--yunbao-g2-text-faint: rgba(0, 0, 0, 0.45);');
    expect(chatTokens).toContain('--yunbao-g2-selected: rgba(0, 0, 0, 0.05);');
    expect(chatTokens).toContain('--yunbao-g2-hover: rgba(0, 0, 0, 0.03);');
    expect(chatTokens).toContain('--yunbao-g2-accent-hover: #167ff7;');
    expect(chatTokens).toContain('--yunbao-g2-accent-border: rgba(23, 131, 255, 0.25);');

    expect(indexCss).toContain('--color-background: var(--yunbao-g2-bg);');
    expect(indexCss).toContain('--color-surface: var(--yunbao-g2-surface);');
    expect(indexCss).toContain('--color-surface-container-low: var(--yunbao-g2-surface);');
    expect(indexCss).toContain('--color-surface-container: var(--yunbao-g2-surface-sunken);');
    expect(indexCss).toContain('--color-on-surface: var(--yunbao-g2-text);');
    expect(indexCss).toContain('--color-on-surface-variant: var(--yunbao-g2-text-muted);');
    expect(indexCss).toContain('--color-outline: var(--yunbao-g2-line-strong);');
    expect(indexCss).toContain('--color-outline-variant: var(--yunbao-g2-line);');
    expect(indexCss).toContain('--color-primary: var(--yunbao-g2-accent);');
  });

  it('ports the active ApprovalCard hierarchy instead of retaining the retired generic shell', () => {
    const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    const cardSource = readFileSync(new URL('../components/PlanCardView.tsx', import.meta.url), 'utf8');

    const cardRule = indexCss.match(/\.appr\s*\{[^}]*\}/s)?.[0] ?? '';
    const headerRule = indexCss.match(/\.ah\s*\{[^}]*\}/s)?.[0] ?? '';
    expect(cardRule).toContain('margin: var(--space-2) 0');
    expect(cardRule).toContain('border: var(--p-hairline) solid var(--color-line)');
    expect(cardRule).toContain('border-radius: var(--radius-2xl)');
    expect(cardRule).toContain('box-shadow: var(--shadow-input)');
    expect(cardRule).toContain('overflow: hidden auto');
    expect(headerRule).toContain('align-items: center');
    expect(headerRule).toContain('gap: 6px');
    expect(headerRule).toContain('padding: var(--space-4) var(--space-4) 0');
    expect(indexCss).toMatch(/\.akind\s*\{[^}]*font-size:\s*var\(--text-lg\)[^}]*font-weight:\s*var\(--weight-medium\)/s);
    expect(indexCss).toContain('.appr::before');
    expect(indexCss).toContain('.abtns');
    expect(indexCss).toContain('.cbtn-cap');
    expect(cardSource).toContain('className={`appr');
    expect(cardSource).toContain('className="akind"');
    expect(cardSource).toContain("from './ui/Button'");
    expect(cardSource).not.toContain("from './ui/Card'");
    expect(cardSource).not.toContain("from './ui/Badge'");
    expect(cardSource).not.toContain("from './ui/Kbd'");
    expect(cardSource).toContain('className="ab"');
    expect(cardSource).toContain('className="af"');
    expect(cardSource).toContain('className="abtns"');
    expect(cardSource).not.toContain('yunbao-approval-attention');
  });

  it('keeps ToolDisclosure flat and uses the fixed base background for standalone error borders', () => {
    const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

    expect(indexCss).not.toMatch(/\.tool-line\[data-status='failed'\]/s);
    expect(indexCss).not.toMatch(/\.tool-row|\.tr-(?:head|body|glyph|text|name|summary|right|status|time|car)/s);
    // 2.4.0 AgentTool uses the flat disclosure's status, not a second error frame.
    expect(indexCss).not.toContain('.agent-card.err {');
    expect(indexCss).not.toContain('.g2-swarm-card.err {');
    expect(indexCss).not.toMatch(
      /(?:\.agent-card\.err|\.g2-swarm-card\.err)[^{]*\{[^}]*var\(--yunbao-g2-surface-raised\)/s,
    );
  });

  it('uses the fixed G2 surface-to-base hover mix for swarm members', () => {
    const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

    expect(indexCss).toMatch(
      /\.g2-tool-swarm-member-head:hover,[^{]*\{[^}]*color-mix\(in srgb, var\(--yunbao-g2-surface\) 55%, var\(--yunbao-g2-bg\)\)/s,
    );
  });

  it('ports the active direct QuestionCard and sealed answer receipt hierarchy', () => {
    const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    const cardSource = readFileSync(new URL('../components/QuestionCardView.tsx', import.meta.url), 'utf8');

    expect(cardSource).not.toContain('CHAT_AGENT_CARD');
    expect(cardSource).not.toContain('ChatAgentCardHeader');
    expect(cardSource).not.toContain('ChatAgentCardStatus');
    expect(cardSource).toContain("from './ui/Button'");
    expect(cardSource).toContain("from './ui/IconButton'");
    expect(cardSource).not.toContain("from './ui/Card'");
    expect(cardSource).not.toContain("from './ui/Badge'");
    expect(cardSource).toContain('className={`qcard');
    expect(cardSource).toContain("className={`qh${expanded ? '' : ' clickable'}`}");
    expect(cardSource).toContain('className="qh-chip"');
    expect(cardSource).toContain('className="qtitle"');
    expect(cardSource).toContain('className="qbody"');
    expect(cardSource).toContain('className="qopts"');
    expect(cardSource).toContain('className="qfoot"');
    expect(cardSource).toContain('className="qbtns"');
    expect(cardSource).toContain('ask-receipt');
    expect(indexCss).toMatch(/\.qcard\s*\{[^}]*margin:\s*var\(--space-2\) 0[^}]*border:\s*var\(--p-hairline\) solid var\(--color-text-quaternary\)[^}]*border-radius:\s*var\(--radius-2xl\)[^}]*box-shadow:\s*var\(--shadow-input\)/s);
    expect(indexCss).toMatch(/\.qh\s*\{[^}]*align-items:\s*center[^}]*gap:\s*var\(--space-1\)[^}]*padding:\s*var\(--space-3\) var\(--space-3\) 0/s);
    expect(indexCss).toMatch(/\.qtitle\s*\{[^}]*font-size:\s*var\(--text-base\)[^}]*font-weight:\s*var\(--weight-medium\)/s);
    expect(indexCss).toMatch(/\.qbody\s*\{[^}]*min-height:\s*min\(var\(--question-card-body-min-h\)[^}]*padding:\s*0 var\(--space-3\)[^}]*overflow-y:\s*auto/s);
    expect(indexCss).toMatch(/\.qopt\s*\{[^}]*align-items:\s*center[^}]*gap:\s*var\(--space-2\)[^}]*padding:\s*6px var\(--space-2\)[^}]*border-radius:\s*var\(--radius-md\)/s);
    expect(indexCss).toMatch(/\.qfoot\s*\{[^}]*align-items:\s*center[^}]*gap:\s*var\(--space-2\)[^}]*margin-top:\s*10px/s);
    expect(indexCss).toMatch(/\.ask-receipt\s*\{[^}]*width:\s*100%[^}]*border-radius:\s*var\(--radius-md\)[^}]*background:\s*var\(--color-fill-1\)/s);
  });
});

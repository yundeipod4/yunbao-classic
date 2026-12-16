import directDistPresentationAbi from './directDistPresentationAbi.generated.json';

type VisualMapping = {
  readonly reference: string;
  readonly current: string;
  readonly target: string;
  readonly variable: string;
  readonly owner: string;
  readonly test: string;
  readonly evidence: string;
};

type DirectDistRule = (typeof directDistPresentationAbi.css.rules)[number];

/**
 * Generated from the active dist-web entry by scripts/g2_presentation_abi.py.
 * Presentation code may adapt these values semantically, but must not hand-copy
 * another measurement, asset name or icon inventory as a competing authority.
 */
export const G2_DIRECT_DIST_PRESENTATION_ABI = directDistPresentationAbi;

function directDistDeclaration(
  selector: DirectDistRule['selector'],
  property: string,
  scope = 'global',
): string {
  const rule = [...G2_DIRECT_DIST_PRESENTATION_ABI.css.rules]
    .reverse()
    .find((candidate) => (
      candidate.scope === scope
      && candidate.selector === selector
      && property in candidate.declarations
    ));
  const value = rule?.declarations[property as keyof typeof rule.declarations];
  if (typeof value !== 'string') {
    throw new Error(`Direct-dist ABI is missing ${scope} ${selector} ${property}`);
  }
  return value;
}

function directDistToken(property: string): string {
  return directDistDeclaration(':root', property);
}

function directDistDurationMs(property: string): string {
  const duration = directDistToken(property).trim();
  if (duration.endsWith('ms')) return duration;
  if (duration.endsWith('s')) {
    const seconds = Number.parseFloat(duration.slice(0, -1));
    if (Number.isFinite(seconds)) return `${Math.round(seconds * 1000)}ms`;
  }
  throw new Error(`Direct-dist ABI contains an invalid duration ${property}: ${duration}`);
}

function directDistNumber(property: string): number {
  const value = Number.parseFloat(directDistToken(property));
  if (!Number.isFinite(value)) {
    throw new Error(`Direct-dist ABI contains an invalid number ${property}`);
  }
  return value;
}

function directDistResolvedDeclaration(selector: DirectDistRule['selector'], property: string): string {
  const value = directDistDeclaration(selector, property);
  const variable = value.match(/^var\((--[^,)]+)(?:,\s*([^)]+))?\)$/u);
  if (!variable) return value;
  try {
    return directDistToken(variable[1]);
  } catch {
    if (variable[2]) return variable[2].trim();
    throw new Error(`Direct-dist ABI cannot resolve ${selector} ${property}: ${value}`);
  }
}

type ScreenshotSurfaceMapping = {
  readonly reference: string;
  readonly owner: string;
  readonly test: string;
  readonly acceptance: string;
};

/**
 * Executable visual baseline extracted directly from the active dist-web bytes.
 * The tracked values below are derived audit
 * evidence; contract tests resolve the entry assets from the direct dist-web
 * index so an older copied bundle cannot remain a second presentation owner.
 */
export const G2_REFERENCE_VISUAL_CONTRACT = {
  // Historical adoption provenance, not the selector for active comparisons.
  // All active component regressions and the generated ABI now read 2.4.0.
  componentReferences: {
    WorkingIndicator: {
      version: '2.1.1',
      commit: 'f67e6398fb3210ad8ace970e2dfd5bcc984ed61f',
      script: 'assets/index-CiJ6FDOC.js',
      stylesheet: 'assets/index-zbwnJKhO.css',
    },
    SegmentedControl: {
      version: '2.1.1',
      commit: 'f67e6398fb3210ad8ace970e2dfd5bcc984ed61f',
      script: 'assets/index-CiJ6FDOC.js',
      stylesheet: 'assets/index-zbwnJKhO.css',
    },
  },
  reference: {
    index: G2_DIRECT_DIST_PRESENTATION_ABI.artifacts.index.path,
    indexSha256: G2_DIRECT_DIST_PRESENTATION_ABI.artifacts.index.sha256,
    script: G2_DIRECT_DIST_PRESENTATION_ABI.artifacts.script.path,
    scriptSha256: G2_DIRECT_DIST_PRESENTATION_ABI.artifacts.script.sha256,
    stylesheet: G2_DIRECT_DIST_PRESENTATION_ABI.artifacts.stylesheet.path,
    sha256: G2_DIRECT_DIST_PRESENTATION_ABI.artifacts.stylesheet.sha256,
    sourceRootRole: 'official-versioned-dist-authority',
    presentationAuthority: 'official-versioned-dist-web',
    conflictRule: G2_DIRECT_DIST_PRESENTATION_ABI.authority.conflictRule,
    provenance: `${G2_DIRECT_DIST_PRESENTATION_ABI.authority.directDistRoot}/${G2_DIRECT_DIST_PRESENTATION_ABI.artifacts.index.path}`,
  },
  evidenceSelectors: [
    ':root',
    '.chat',
    '.u-turn',
    '.u-bub',
    '.u-meta',
    '.a-msg',
    '.side',
    '.se',
    '.tool-line',
    '.box',
    '.swarm-card',
    '.chat-dock',
    '.dock-work-panel',
    '.dock-workbar .ui-pill',
    '.sg-grid',
    '.qcard',
    '.qopt',
    '.composer-card',
    '.newmsg-pill',
  ],
  typography: {
    meta: {
      reference: '12px',
      current: '12px',
      target: 'var(--ui-font-size-xs)',
      variable: '--yunbao-product-text-meta',
      owner: 'apps/desktop/src/styles/chatTokens.css',
      test: 'g2ReferenceVisualContract.test.ts',
      evidence: ':root --ui-c1 and --text-xs',
    },
    activity: {
      reference: '13px',
      current: '13px',
      target: 'var(--ui-font-size-sm)',
      variable: '--yunbao-chat-text-activity',
      owner: 'apps/desktop/src/styles/chatTokens.css',
      test: 'chatTypographyContract.test.tsx',
      evidence: '.ar-head + .tl-head use --text-sm; AgentCard uses --ui-font-size; ThinkingBlock uses --text-base',
    },
    control: {
      reference: '14px',
      current: '14px',
      target: 'var(--ui-font-size)',
      variable: '--yunbao-product-text-control',
      owner: 'apps/desktop/src/styles/chatTokens.css',
      test: 'g2ReferenceVisualContract.test.ts',
      evidence: ':root --ui-b2 and --text-base',
    },
    body: {
      reference: '14px',
      current: '14px',
      target: 'var(--content-font-size)',
      variable: '--yunbao-product-text-body',
      owner: 'apps/desktop/src/styles/chatTokens.css',
      test: 'g2ReferenceVisualContract.test.ts',
      evidence: ':root --ui-b1',
    },
    messageBody: {
      reference: '14px',
      current: '14px',
      target: 'var(--md-b1)',
      variable: '--yunbao-chat-text-reading',
      owner: 'apps/desktop/src/styles/chatTokens.css',
      test: 'chatTypographyContract.test.tsx',
      evidence: 'Markdown.vue .md + .markdown-renderer p/li/blockquote/td/th',
    },
    userMessageBody: {
      reference: '14px',
      current: '14px',
      target: 'var(--content-font-size)',
      variable: '--yunbao-chat-text-user',
      owner: 'apps/desktop/src/styles/chatTokens.css',
      test: 'chatTypographyContract.test.tsx',
      evidence: ':root --content-font-size + .u-bub',
    },
    composerBody: {
      reference: '14px',
      current: '14px',
      target: 'var(--content-font-size)',
      variable: '--yunbao-product-text-body',
      owner: 'apps/desktop/src/index.css',
      test: 'chatTypographyContract.test.tsx',
      evidence: ':root --content-font-size + Composer.vue .ph; mobile is pinned to 16px',
    },
    heading: {
      reference: '16px',
      current: '16px',
      target: 'var(--ui-font-size-xl)',
      variable: '--yunbao-product-text-heading',
      owner: 'apps/desktop/src/styles/chatTokens.css',
      test: 'g2ReferenceVisualContract.test.ts',
      evidence: ':root --ui-t2',
    },
    title: {
      reference: '18px',
      current: '18px',
      target: 'calc(var(--ui-font-size) + 4px)',
      variable: '--yunbao-product-text-title',
      owner: 'apps/desktop/src/styles/chatTokens.css',
      test: 'g2ReferenceVisualContract.test.ts',
      evidence: ':root --ui-t1',
    },
  } satisfies Record<string, VisualMapping>,
  palette: {
    background: {
      reference: directDistToken('--color-bg'),
      darkReference: directDistDeclaration('html[data-color-scheme=dark]', '--color-bg'),
      target: '--yunbao-g2-bg',
    },
    sidebar: { reference: directDistToken('--color-sidebar-bg'), target: '--yunbao-g2-sidebar-bg' },
    raised: { reference: directDistToken('--color-surface-raised'), target: '--color-surface-bright' },
    surface: { reference: directDistToken('--color-surface'), target: '--yunbao-g2-surface' },
    sunken: { reference: directDistToken('--color-surface-sunken'), target: '--color-surface-container-low' },
    text: { reference: directDistToken('--color-text'), target: '--color-on-surface' },
    textMuted: { reference: directDistToken('--color-text-muted'), target: '--color-on-surface-variant' },
    textFaint: { reference: directDistToken('--color-text-faint'), target: '--yunbao-g2-text-faint' },
    line: { reference: directDistToken('--color-line'), target: '--color-outline-variant' },
    accent: {
      reference: directDistToken('--color-accent'),
      target: '--yunbao-g2-accent',
      adaptation: 'Exact fixed G2 display colour for actions, annotations and selection; it is not translated through theme primary.',
    },
  },
  geometry: {
    headerHeight: directDistResolvedDeclaration('.chat-header', 'height'),
    headerOverflowControl: directDistResolvedDeclaration('.ui-icon-button--sm', 'width'),
    contentMax: directDistToken('--p-content-max'),
    contentWide: directDistToken('--p-content-wide'),
    dockPanelHeight: directDistDeclaration('.dock-work-panel', 'max-height'),
    dockPanelFixedHeight: `min(${directDistToken('--p-dock-panel-h')}, 50vh)`,
    composerRadius: directDistToken('--radius-composer'),
    composerCornerShape: directDistToken('--corner-shape-composer'),
    composerInput: `${directDistDeclaration('.ph', 'min-height')} min / ${directDistDeclaration('.ph', 'max-height')} max / ${directDistDeclaration('.composer.expanded .ph', 'min-height')} expanded`,
    composerInputPadding: directDistDeclaration('.cin-wrap', 'padding'),
    composerToolbarPadding: directDistDeclaration('.toolbar', 'padding'),
    composerSendGlyph: `${directDistToken('--composer-send-icon-size')} inside ${directDistDeclaration('.ui-icon-button--md', 'width')} host`,
    workingIndicatorHost: `24 × 16.125px CSS face (WorkingIndicator ${directDistPresentationAbi.authority.referenceVersion})`,
    contextRing: directDistDeclaration('.ctx-ring', 'width'),
    spinnerSizes: `${directDistDeclaration('.ui-spinner--sm', 'width')} sm / ${directDistDeclaration('.ui-spinner--md', 'width')} md / ${directDistDeclaration('.ui-spinner--lg', 'width')} lg`,
    statusGlyphColumn: `${directDistDeclaration('.status-glyph', 'width')} column`,
    subagentCardMin: directDistToken('--p-subagent-card-min'),
    latestMessageBottom: directDistDeclaration('.newmsg-pill', 'bottom'),
    hairline: directDistToken('--p-hairline'),
    iconSmall: directDistToken('--p-ic-sm'),
    iconMedium: directDistToken('--p-ic-md'),
    iconLarge: directDistToken('--p-ic-lg'),
    touchTarget: directDistToken('--touch-target-min'),
    evidence: ':root, .con, .chat-dock, .dock-work-panel, .composer-card, .newmsg-pill',
  },
  structure: {
    userTurn: {
      reference: '.u-turn > .u-bub + .u-meta',
      target: 'full-width end-aligned turn; content-fit bubble owns 78%, metadata stays outside',
      forbidden: 'avatar + gap + flex-grow content inside the 78% constraint',
    },
    assistantTurn: {
      reference: '.a-msg',
      target: 'open 100% reading surface without a built-in role header or sealed avatar',
      forbidden: 'generic Clutch message row/card shell',
    },
    activeTurn: {
      reference: 'ordered assistant/tool blocks followed by one trailing KimiMascot working identity',
      target: 'live frames embedded in the active assistant turn; one trailing Working row unmounts on seal',
      forbidden: 'independent live turn, placement anchors, duplicate sealed text, or a second lifecycle-derived footer',
    },
    sidebar: {
      reference: '.side + .btn-new-chat + .se',
      target: 'one #f9fbfc plane with a 50px chrome, flat 6px rows and exact #0000000d/#00000014 hover/selected washes',
      forbidden: 'G2 accent-soft blue plane or elevated white selection cards',
    },
  },
  spacing: [
    '--space-05',
    '--space-1',
    '--space-1-5',
    '--space-2',
    '--space-3',
    '--space-4',
    '--space-5',
    '--space-6',
    '--space-8',
  ].map(directDistToken),
  radii: [
    '--radius-xs',
    '--radius-sm',
    '--radius-md',
    '--radius-lg',
    '--radius-xl',
    '--radius-2xl',
    '--radius-full',
  ].map(directDistToken),
  motion: {
    fast: directDistDurationMs('--duration-fast'),
    base: directDistDurationMs('--duration-base'),
    slow: directDistDurationMs('--duration-slow'),
    panelShift: directDistToken('--motion-panel-shift'),
    panelScale: directDistNumber('--motion-panel-scale'),
  },
  scenes: {
    timeline: {
      reference: '.chat + .a-msg',
      target: 'open assistant document with ordered structured blocks',
      owner: 'apps/desktop/src/components/ChatFeed.tsx',
      test: 'messageUiOwnershipContract.test.ts',
    },
    toolRows: {
      reference: '.tool-line + .tool-group',
      target: 'one folded group with semantic per-kind rows and expandable output',
      owner: 'apps/desktop/src/components/toolRenderers/ToolStepRenderer.tsx',
      test: 'structuredAgentCards.test.tsx',
    },
    commandActivityOverview: {
      reference: '.tool-line + .tool-group; secondary records use the fixed StatusPanel family',
      target: 'command and dispatch records remain secondary activity; they never recreate a second conversation or terminal workspace',
      owner: 'apps/desktop/src/components/chat/CommandActivityOverview.tsx',
      test: 'messageUiOwnershipContract.test.ts',
    },
    workPanels: {
      reference: '.dock-work-panel',
      target: 'Todo, Goal, Plan, Agent and Bash details open above the Dock',
      owner: 'apps/desktop/src/components/chat/ChatDock.tsx',
      test: 'workPanels.test.tsx',
    },
    workPills: {
      reference: '.dock-workbar .ui-pill',
      target: 'compact live-status controls only; no duplicate timeline owner',
      owner: 'apps/desktop/src/components/chat/WorkPill.tsx',
      test: 'WorkPillRail.test.tsx',
    },
    composer: {
      reference: '.composer-card',
      target: 'one measured Dock composer shared by cue and popup geometry',
      owner: 'apps/desktop/src/components/ChatInputBar.tsx',
      test: 'ChatDock.test.tsx',
    },
    latestMessage: {
      reference: '.newmsg-pill',
      target: '12px above the measured Dock envelope',
      owner: 'apps/desktop/src/components/ChatFeed.tsx',
      test: 'chatFeedLayout.test.ts',
    },
    annotation: {
      reference: '.ui-card + .ui-textarea',
      target: 'Yunbao-only extension assembled from exact G2 Card, Select, Textarea, popover and accent primitives',
      owner: 'apps/desktop/src/components/ComposerAnnotationsPopover.tsx',
      test: 'annotationPresentation.test.tsx',
    },
    sideChat: {
      reference: 'SideChatPanel + ChatPane + detailPanel + PanelHeader',
      target: 'one right-detail slot reusing G2 message rows and the shared KimiMascot working identity; Yunbao close clears the ephemeral lifecycle',
      owner: 'apps/desktop/src/components/ScratchDiscussionPanel.tsx',
      test: 'ScratchDiscussionPanel.test.tsx',
    },
    handoff: {
      reference: '.ui-dialog + .ui-card',
      target: 'G2 primitive composition preserving Yunbao lineage and Runtime execution truth',
      owner: 'apps/desktop/src/components/HandoffCard.tsx',
      test: 'handoffPresentation.test.tsx',
    },
  },
  screenshotSurfaces: {
    modelPicker: {
      reference: '.model-dropdown + active direct-dist ModelPicker search/chip/list anatomy',
      owner: 'apps/desktop/src/components/chat/G2ModelPicker.tsx',
      test: 'apps/desktop/src/components/chat/G2ModelPicker.test.tsx',
      acceptance: 'Exact menu geometry, typography, selection and reasoning controls; Clutch supplies provider and model data only.',
    },
    composerAddMenu: {
      reference: '.slash-menu + .mention-menu full-composer-width frost surface',
      owner: 'apps/desktop/src/components/chat/ComposerPickerMenu.tsx',
      test: 'apps/desktop/src/components/G2ComposerMenuContract.test.ts',
      acceptance: 'One active direct-dist popup owner for add, slash and mention rows, including hover, touch and 520px stacking.',
    },
    settingsNavigation: {
      reference: '.settings + .tab + .pp-item.open > .pp-row',
      owner: 'apps/desktop/src/components/SystemPreferencesModal.tsx',
      test: 'apps/desktop/src/components/settingsVisualContract.test.ts',
      acceptance: 'G2 taxonomy, 16px glyphs, neutral selected rows and one scroll owner; Yunbao and Clutch capabilities stay behind these tabs.',
    },
    chromeTooltipMotion: {
      reference: '.ui-tooltip + fixed left/right bar and new-chat SVG motion bytes',
      owner: 'apps/desktop/src/components/ui/WindowChrome.tsx',
      test: 'apps/desktop/src/components/ui/G2IconMotionContract.test.ts',
      acceptance: 'Semantic black tooltip pair, exact glyph body, hover animation, reduced-motion fallback and one 32px control hit area.',
    },
    changesDetailPanel: {
      reference: 'useDetailPanel + PanelHeader + fixed Changes list/tree controls',
      owner: 'apps/desktop/src/components/RightPanel.tsx',
      test: 'apps/desktop/src/components/RightPanelG2Contract.test.ts',
      acceptance: 'One right-detail host with one header and close action; list/tree presentation never creates another pane owner.',
    },
    sidebarSearch: {
      reference: 'fixed G2 dialog search field, results list, keyboard loop and footer anatomy',
      owner: 'apps/desktop/src/components/sidebar/SidebarSearchDialog.tsx',
      test: 'apps/desktop/src/components/sidebar/SidebarSearchDialogG2Contract.test.tsx',
      acceptance: 'Global session search uses the G2 dialog primitive and is distinct from in-transcript .tsearch.',
    },
    sessionOverflowMenu: {
      reference: '48px ChatHeader overflow + fixed .ui-menu rows and separators',
      owner: 'apps/desktop/src/components/Header.tsx',
      test: 'apps/desktop/src/components/HeaderG2SessionMenuContract.test.ts',
      acceptance: 'One measured portalled menu owns copy, pin, rename, fork, export and complete actions without inline geometry.',
    },
    sidebarViewMenu: {
      reference: 'fixed .ui-menu label, checked row, separator and pop transition anatomy',
      owner: 'apps/desktop/src/components/sidebar/SidebarViewMenu.tsx',
      test: 'apps/desktop/src/components/sidebar/SidebarViewMenuG2Contract.test.tsx',
      acceptance: 'View, sort and session-management controls share the same G2 menu row, glyph and motion owners.',
    },
    backgroundBashPanel: {
      reference: '.dock-workbar .ui-pill + .dock-work-panel',
      owner: 'apps/desktop/src/components/chat/ChatDock.tsx',
      test: 'apps/desktop/src/components/chat/WorkPillRail.test.tsx',
      acceptance: 'Background commands stay in the Dock overlay with exact pills, filters and rows; Timeline does not duplicate their live state.',
    },
    markdownCodeBlock: {
      reference: 'Markdown renderer code container, language header and line/wrap/copy actions',
      owner: 'apps/desktop/src/components/chatContentRender.tsx',
      test: 'apps/desktop/src/components/MarkdownCodeBlockG2Contract.test.ts',
      acceptance: 'Half-pixel sunken code surface, pinned mono type, exact action glyphs and local horizontal scrolling only.',
    },
    fileDirectOpen: {
      reference: 'canonical artifact/path action -> useDetailPanel file target',
      owner: 'apps/desktop/src/services/workspacePathLinks.ts',
      test: 'apps/desktop/src/services/workspacePathLinks.test.ts',
      acceptance: 'Visible file/path actions open the canonical file detail directly; Markdown, tool and message renderers do not invent a second preview.',
    },
    userTurn: {
      reference: '.u-turn > .u-bub + .u-meta',
      owner: 'apps/desktop/src/components/chat/ConversationMessageSurface.tsx',
      test: 'apps/desktop/src/components/G2UserTurnContract.test.tsx',
      acceptance: 'Content-fit neutral G2 bubble with no border or shadow, uniform 12px corners, 10px/12px padding, max 78%, no avatar slot, metadata outside and verbatim text rendering at every supported width.',
    },
  } satisfies Record<string, ScreenshotSurfaceMapping>,
  exceptions: {
    visualizationDataColours: 'YunbaoFeaturePanel museum and cloud-map data encodings',
    fontAssets: 'Exact latest G2 Schibsted Grotesk Latin, Noto Sans SC CJK and JetBrains Mono bytes are packaged and fingerprinted locally.',
    brandIdentity: 'Working uses the approved 2.1.1 CSS face in the shared WorkingIndicator; independent mascot and desktop-pet consumers retain their own assets and lifecycle.',
  },
} as const;

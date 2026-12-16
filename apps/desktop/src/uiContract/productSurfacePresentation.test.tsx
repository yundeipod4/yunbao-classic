import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { PRODUCT_SURFACE_MANIFEST } from './productSurfaceManifest';

const SOURCE_PREFIX = 'apps/desktop/src/';
const PRODUCT_PRESENTATION_OWNERS = [...new Set(
  PRODUCT_SURFACE_MANIFEST.flatMap(
    (surface) => [...surface.owners, ...surface.members],
  ),
)].sort();
// Brand/visualization artwork may own literal data colours; surrounding chrome may not.
const PRODUCT_CHROME_OWNERS = PRODUCT_PRESENTATION_OWNERS.filter(
  (owner) => owner !== 'apps/desktop/src/components/YunbaoFeaturePanel.tsx',
);

function ownerUrl(owner: string): URL {
  const sourceRelative = owner.startsWith(SOURCE_PREFIX)
    ? owner.slice(SOURCE_PREFIX.length)
    : owner;
  return new URL(`../${sourceRelative}`, import.meta.url);
}

type SourceIssue = {
  owner: string;
  line: number;
  kind: string;
  excerpt: string;
};

function sourceIssues(pattern: RegExp, kind: string): SourceIssue[] {
  const issues: SourceIssue[] = [];
  for (const owner of PRODUCT_PRESENTATION_OWNERS) {
    const source = readFileSync(ownerUrl(owner), 'utf8');
    source.split('\n').forEach((line, index) => {
      pattern.lastIndex = 0;
      if (pattern.test(line)) {
        issues.push({ owner, line: index + 1, kind, excerpt: line.trim() });
      }
    });
  }
  return issues;
}

function ownerIssues(
  owners: readonly string[],
  pattern: RegExp,
  kind: string,
): SourceIssue[] {
  const issues: SourceIssue[] = [];
  for (const owner of owners) {
    const source = readFileSync(ownerUrl(owner), 'utf8');
    source.split('\n').forEach((line, index) => {
      pattern.lastIndex = 0;
      if (pattern.test(line)) {
        issues.push({ owner, line: index + 1, kind, excerpt: line.trim() });
      }
    });
  }
  return issues;
}

function formatIssues(issues: readonly SourceIssue[]): string {
  return issues
    .map((issue) => `${issue.owner}:${issue.line} [${issue.kind}] ${issue.excerpt}`)
    .join('\n');
}

function legacySurfaceIssues(): SourceIssue[] {
  const issues: SourceIssue[] = [];
  const localSurfaceBackground = /(?<![:\w-])bg-(?:surface-bright|surface-container(?:-low)?(?:\/\d+)?|status-(?:success|warning|error)-bg)(?![\w-])/u;
  const localBorder = /(?<![:\w-])border(?:-[\w/.-]+)?(?![\w-])/u;
  const localLargeRadius = /\brounded-(?:lg|xl|2xl)\b/u;
  const localShadow = /\bshadow-(?:xs|sm|md|lg|xl|2xl|3xs)\b/u;

  for (const owner of PRODUCT_PRESENTATION_OWNERS) {
    const source = readFileSync(ownerUrl(owner), 'utf8');
    source.split('\n').forEach((line, index) => {
      const hasLocalCard = localSurfaceBackground.test(line)
        && localBorder.test(line)
        && localLargeRadius.test(line);
      const hasLocalElevatedShell = localLargeRadius.test(line) && localShadow.test(line);
      if (hasLocalCard || hasLocalElevatedShell) {
        issues.push({
          owner,
          line: index + 1,
          kind: 'local-surface-owner',
          excerpt: line.trim(),
        });
      }
    });
  }
  return issues;
}

describe('active Yunbao product surface presentation contract', () => {
  it('uses the responsive semantic type scale instead of fixed pixel utilities', () => {
    const issues = sourceIssues(
      /(?<![\w-])(?:text-\[(?:\d+(?:\.\d+)?)px\]|text-(?:xs|sm|base|lg|xl|2xl|3xl))(?![\w-])|--app-text-(?:xs|sm|base)/u,
      'raw-font-size',
    );
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  it('does not revive the retired icon bridge', () => {
    const issues = sourceIssues(/\bLegacyIcon\b/u, 'retired-icon-owner');
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  it('does not revive retired message, task or Dock presentation owners', () => {
    const issues = sourceIssues(
      /\b(?:TypingDots|TaskActivityStrip|BackgroundJobsBar|ChatDockAccessoryRail|ChatTerminalView|TerminalPanel|TodoCardView|SubtaskCardView|YunbaoAssistantMark)\b|legacy-assistant-document/u,
      'retired-presentation-owner',
    );
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  it('keeps only consumed G2-derived product type roles executable', () => {
    const styles = readFileSync(new URL('../styles/chatTokens.css', import.meta.url), 'utf8');
    expect(styles).toContain('--yunbao-product-text-meta: var(--ui-font-size-xs)');
    expect(styles).toContain('--yunbao-product-text-code: var(--ui-font-size-sm)');
    expect(styles).toContain('--yunbao-product-text-control: var(--ui-font-size)');
    expect(styles).toContain('--yunbao-product-text-body: var(--content-font-size)');
    expect(styles).toContain('.yunbao-product-meta');
    expect(styles).toContain('.yunbao-product-control');
    expect(styles).not.toContain('.yunbao-product-title');
    expect(styles).not.toContain('.yunbao-product-heading');
  });

  it('keeps third-party editor and command-output font metrics on their fixed G2 owners', () => {
    const notesEditor = readFileSync(
      ownerUrl('apps/desktop/src/components/NotesEditor.tsx'),
      'utf8',
    );
    const styles = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

    expect(styles).toMatch(/\.g2-workspace-panel__command-output-log\s*\{[^}]*font:\s*var\(--yunbao-g2-weight-regular\) var\(--yunbao-product-text-code\)\/1\.55 var\(--yunbao-font-mono\)/su);
    expect(notesEditor).toContain("lineHeight: 'var(--yunbao-chat-leading-body)'");
    expect(notesEditor).not.toContain("lineHeight: '1.75'");
  });

  it('keeps floating product panels out of the timeline and Dock ownership path', () => {
    for (const owner of [
      'apps/desktop/src/components/RightPanel.tsx',
      'apps/desktop/src/components/CurrentContextPanel.tsx',
    ]) {
      const source = readFileSync(ownerUrl(owner), 'utf8');
      expect(source, owner).not.toMatch(/<ChatFeed|<ChatDock|assistant_stream|live_response/u);
    }
  });

  it('keeps every remaining product overlay inside the manifest-driven guard', () => {
    expect(PRODUCT_PRESENTATION_OWNERS).toEqual(expect.arrayContaining([
      'apps/desktop/src/components/RightPanel.tsx',
      'apps/desktop/src/components/CurrentContextPanel.tsx',
      'apps/desktop/src/components/ScheduledTasksBar.tsx',
      'apps/desktop/src/components/FilesChangedChips.tsx',
      'apps/desktop/src/components/G2FilePreview.tsx',
      'apps/desktop/src/components/chat/DiffLines.tsx',
      'apps/desktop/src/components/chat/ToolDiffPanel.tsx',
      'apps/desktop/src/components/chat/DiffSummaryDetailPanel.tsx',
      'apps/desktop/src/components/chat/RepositoryDiffPanel.tsx',
      'apps/desktop/src/components/chat/AnnotationsManagerPanel.tsx',
      'apps/desktop/src/components/chat/AnnotationAffordances.tsx',
      'apps/desktop/src/components/chat/MessageSelectionToolbar.tsx',
    ]));
  });

  it('keeps every canonical message, activity, Dock and structured-card owner inside the manifest guard', () => {
    expect(PRODUCT_PRESENTATION_OWNERS).toEqual(expect.arrayContaining([
      'apps/desktop/src/components/chatFeedProjection.ts',
      'apps/desktop/src/components/chatMessagePresentation.ts',
      'apps/desktop/src/components/ChatMessageRail.tsx',
      'apps/desktop/src/components/chat/ActivityRun.tsx',
      'apps/desktop/src/components/chat/ThinkingBlock.tsx',
      'apps/desktop/src/components/chat/ThinkingPanel.tsx',
      'apps/desktop/src/components/chat/ConversationMessageSurface.tsx',
      'apps/desktop/src/components/chat/WorkingIndicator.tsx',
      'apps/desktop/src/components/chat/ChatContextIndicator.tsx',
      'apps/desktop/src/components/chat/WorkPill.tsx',
      'apps/desktop/src/components/chat/QueuedPromptStack.tsx',
      'apps/desktop/src/components/chat/ApprovalCard.tsx',
      'apps/desktop/src/components/chat/QuestionCard.tsx',
      'apps/desktop/src/components/chat/TodoCard.tsx',
      'apps/desktop/src/components/chat/PlanPanel.tsx',
      'apps/desktop/src/components/toolRenderers/ToolRendererPrimitives.tsx',
      'apps/desktop/src/components/toolRenderers/ToolLine.tsx',
      'apps/desktop/src/components/toolRenderers/AgentTool.tsx',
      'apps/desktop/src/components/toolRenderers/AskUserTool.tsx',
      'apps/desktop/src/components/toolRenderers/toolRegistry.ts',
    ]));
  });

  it('marks every remaining product shell with one semantic surface contract', () => {
    const markers = new Map<string, string>([
      ['apps/desktop/src/components/NotesMode.tsx', 'data-surface-contract="notes"'],
      ['apps/desktop/src/components/YunbaoFeaturePanel.tsx', 'data-surface-contract={feature}'],
      ['apps/desktop/src/components/RightPanel.tsx', 'data-surface-contract="workspace-panel"'],
      ['apps/desktop/src/components/CurrentContextPanel.tsx', 'data-surface-contract="context-panel"'],
      ['apps/desktop/src/components/ScheduledTasksBar.tsx', 'data-surface-contract="scheduled-work"'],
      ['apps/desktop/src/components/FilesChangedChips.tsx', 'data-surface-contract="output-files"'],
    ]);
    for (const [owner, marker] of markers) {
      const source = readFileSync(ownerUrl(owner), 'utf8');
      expect(source, owner).toContain(marker);
    }
  });

  it('routes dialogs, menus and the Notes history sheet through shared surface owners', () => {
    const chat = readFileSync(ownerUrl('apps/desktop/src/components/ChatFeed.tsx'), 'utf8');
    const continuation = readFileSync(
      ownerUrl('apps/desktop/src/components/ContinuationPicker.tsx'),
      'utf8',
    );
    const workflow = readFileSync(
      ownerUrl('apps/desktop/src/components/WorkflowOrchestration.tsx'),
      'utf8',
    );
    const notes = readFileSync(ownerUrl('apps/desktop/src/components/NotesMode.tsx'), 'utf8');
    const sidebar = readFileSync(ownerUrl('apps/desktop/src/sidebar.tsx'), 'utf8');
    const g2Menu = readFileSync(ownerUrl('apps/desktop/src/components/ui/G2Menu.tsx'), 'utf8');

    expect(chat.match(/<Dialog/gu)?.length ?? 0).toBeGreaterThanOrEqual(4);
    expect(chat).not.toContain('yunbao-dialog-surface');
    expect(continuation).toContain("from './ui/Dialog'");
    expect(continuation).toContain('<Dialog');
    expect(continuation).not.toContain('<FullscreenModalOverlay');
    expect(continuation).not.toContain('className="fixed inset-0');
    expect(workflow).toContain('<Dialog');
    expect(workflow).not.toContain('yunbao-dialog-surface');
    expect(notes).toContain("from './ui/PanelShell'");
    expect(notes).not.toContain('yunbao-side-sheet-surface');
    expect(sidebar).toContain("import { G2Menu, G2MenuItem, positionG2AnchoredMenu } from './components/ui/G2Menu'");
    expect(sidebar.match(/<G2Menu(?:\s|>)/gu)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(sidebar).not.toContain('yunbao-popover-surface');
    expect(g2Menu).toContain("className={classes('ui-menu', className)}");
    expect(g2Menu).not.toContain('g2-menu');
    expect(g2Menu).not.toContain('yunbao-popover-surface');
  });

  it('keeps product chrome on the semantic palette while allowing visualization data colours', () => {
    const issues = ownerIssues(
      PRODUCT_CHROME_OWNERS,
      /(?<![\w-])(?:bg|text|border|ring|accent|fill|stroke|from|via|to)-(?:black|white|zinc|neutral|slate|sky|blue|indigo|violet|rose|red|amber|yellow|green|emerald)(?:-\d+)?(?:\/\d+)?(?![\w-])|(?:bg|text|border|ring|fill|stroke|from|via|to)-\[rgba\([^)]*\)\]|#[\da-fA-F]{6,8}/u,
      'raw-product-palette',
    );
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  it('routes cards, banners and elevated shells through shared G2 surface owners', () => {
    const issues = legacySurfaceIssues();
    expect(issues, formatIssues(issues)).toEqual([]);
  });
});

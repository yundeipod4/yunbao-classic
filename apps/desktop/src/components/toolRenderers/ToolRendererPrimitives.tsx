import { useEffect, useRef, useState, type ReactNode } from 'react';

import type { ParsedToolDetail } from '../../services/agentActivitySteps';
import { parseChatTextForDisplay } from '../../services/chatMediaContent';
import { isToolOutputOpenable } from '../../services/chatOutputTarget';
import { isBinaryWorkspacePath } from '../../services/workspacePathLinks';
import type { McpToolResult, ToolStep } from '../../types';
import { copySessionText } from '../../services/sessionMarkdown';
import { IconButton } from '../ui/IconButton';
import { G2IconGlyph } from '../ui/G2IconGlyph';
import { G2StatusDot } from '../ui/G2StatusDot';
import { YunbaoIcon } from '../ui/YunbaoIcon';
import { useChatReadingScroll } from '../chat/chatReadingState';
import { PlainPathText } from '../chatContentRender';
import type {
  ToolArtifactTarget,
  ToolChip,
  ToolGlyph,
  ToolStepMetadata,
} from './toolRegistry';

export type Translate = (key: string) => string;

export type ToolShellProps = {
  sourceBlockId?: string;
  step: ToolStep;
  metadata: ToolStepMetadata;
  t: Translate;
  summary?: ReactNode;
  trailing?: ReactNode;
  open: boolean;
  expandable: boolean;
  onToggle: () => void;
  children?: ReactNode;
};

export function ToolStatusIcon({ status }: { status: ToolStep['status'] }) {
  if (status === 'completed') {
    return <YunbaoIcon name="check" role="metadata" className="g2-tool-status-icon is-ok" />;
  }
  if (status === 'failed') {
    return <YunbaoIcon name="close" role="metadata" className="g2-tool-status-icon is-error" />;
  }
  if (status === 'awaiting') {
    return <G2StatusDot status="suspended" />;
  }
  if (status === 'cancelled') {
    return <YunbaoIcon name="stop" role="metadata" className="g2-tool-status-icon" />;
  }
  return <G2StatusDot status="running" />;
}

export function ToolGlyphIcon({ glyph }: { glyph: ToolGlyph }) {
  switch (glyph) {
    case 'bolt': return <YunbaoIcon name="bolt" role="metadata" />;
    case 'calendar-close': return <YunbaoIcon name="calendar-close" role="metadata" />;
    case 'calendar-schedule': return <YunbaoIcon name="calendar-schedule" role="metadata" />;
    case 'calendar-todo': return <YunbaoIcon name="calendar-todo" role="metadata" />;
    case 'check-list': return <YunbaoIcon name="checklist" role="metadata" />;
    case 'clock': return <YunbaoIcon name="clock" role="metadata" />;
    case 'file-plus': return <YunbaoIcon name="file_plus" role="metadata" />;
    case 'file-text': return <YunbaoIcon name="description" role="metadata" />;
    case 'folder': return <YunbaoIcon name="folder" role="metadata" />;
    case 'git-pull-request': return <YunbaoIcon name="git-pull-request" role="metadata" />;
    case 'glob': return <YunbaoIcon name="glob" role="metadata" />;
    case 'globe': return <YunbaoIcon name="public" role="metadata" />;
    case 'help-circle': return <YunbaoIcon name="help-circle" role="metadata" />;
    case 'image': return <YunbaoIcon name="image" role="metadata" />;
    case 'list': return <YunbaoIcon name="list" role="metadata" />;
    case 'pencil': return <YunbaoIcon name="pencil" role="metadata" />;
    case 'search': return <YunbaoIcon name="search" role="metadata" />;
    case 'sparkles': return <YunbaoIcon name="sparkles" role="metadata" />;
    case 'target': return <YunbaoIcon name="target" role="metadata" />;
    case 'terminal': return <YunbaoIcon name="terminal" role="metadata" />;
    case 'tree-view': return <YunbaoIcon name="tree-view" role="metadata" />;
    default: return <YunbaoIcon name="handyman" role="metadata" />;
  }
}

export function ToolChipLabel({ chip, t }: { chip: ToolChip | null; t: Translate }) {
  if (!chip) return null;
  if (chip.kind === 'diff') {
    return (
      <span data-testid="tool-diff-chip" className="g2-tool-chip is-diff">
        {chip.added ? `+${chip.added}` : ''}
        {chip.added && chip.removed ? ' ' : ''}
        {chip.removed ? `−${chip.removed}` : ''}
      </span>
    );
  }
  if (chip.kind === 'label') {
    return (
      <span data-testid="tool-label-chip" className="g2-tool-chip">
        {t(chip.labelKey)}
      </span>
    );
  }
  if (chip.kind === 'progress') {
    return (
      <span data-testid="tool-progress-chip" className="g2-tool-chip">
        {`${chip.done}/${chip.total}`}
      </span>
    );
  }
  if (chip.kind === 'status') {
    return (
      <span data-testid="tool-status-chip" className="g2-tool-chip is-status">
        {chip.text}
      </span>
    );
  }
  const text = chip.kind === 'lines'
    ? t('{n} lines').replace('{n}', String(chip.count))
    : chip.kind === 'results'
      ? t('{n} results').replace('{n}', String(chip.count))
      : chip.text;
  return (
    <span data-testid="tool-stat-chip" className={chip.kind === 'lines' || chip.kind === 'results' ? 'tl-faint' : 'g2-tool-chip'}>
      {text}
    </span>
  );
}

export function ToolArtifactActions({
  artifact,
  t,
  onOpenFile,
  onRevealFile,
}: {
  artifact: ToolArtifactTarget | null;
  t: Translate;
  onOpenFile?: (path: string) => void;
  onRevealFile?: (path: string) => void;
}) {
  if (!artifact || (!onOpenFile && !onRevealFile)) return null;
  return (
    <div className="g2-tool-artifact-actions" data-testid="tool-artifact-actions">
      {onOpenFile ? (
        <button
          type="button"
          data-testid="tool-artifact-open"
          onClick={() => onOpenFile(artifact.path)}
          className="g2-tool-artifact-open"
        >
          {t('Open file')}: {artifact.path}
        </button>
      ) : null}
      {onRevealFile ? (
        <button
          type="button"
          data-testid="tool-artifact-reveal"
          aria-label={`${t('Show in Finder')}: ${artifact.path}`}
          onClick={() => onRevealFile(artifact.path)}
          className="g2-tool-artifact-reveal"
        >
          <YunbaoIcon name="folder_open" role="metadata" />
        </button>
      ) : null}
    </div>
  );
}

/** Published ToolPanel, isolated from the right-detail ThinkingPanel scope. */
export function ToolPanel({ children, testId, title, meta, actions, copyText, copyLabel, readingSource, compact = false, t = key => key }: {
  children: ReactNode; testId: string; title?: string; meta?: string; actions?: ReactNode;
  copyText?: string; copyLabel?: string; readingSource?: string; compact?: boolean; t?: Translate;
}) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  useChatReadingScroll(bodyRef, `${testId}:scroll`, readingSource ?? copyText);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return <div className={`g2-tool-panel${compact ? ' is-compact' : ''}`} data-testid={testId}>
    {title ? <div className="g2-tool-panel-head">
      <div className="g2-tool-panel-titles"><span className="g2-tool-panel-title">{title}</span>{meta ? <span className="g2-tool-panel-meta">{meta}</span> : null}</div>
      {actions}
      {copyText ? <IconButton size="sm" label={copied ? t('Copied') : copyLabel ?? t('Copy code')} onClick={async () => {
        try {
          await copySessionText(copyText);
          setCopied(true); setCopyError('');
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), 1500);
        } catch (error) {
          setCopyError(error instanceof Error ? error.message : String(error));
        }
      }}><G2IconGlyph name={copied ? 'check' : 'copy'} size={16} aria-hidden /></IconButton> : null}
    </div> : null}
    {copyError ? <div role="alert">{copyError}</div> : null}
    <div ref={bodyRef} className="g2-tool-panel-body">{children}</div>
  </div>;
}

const toolEmptyLabels: Record<ToolStep['status'], string> = {
  running: 'Waiting for output…', awaiting: 'Awaiting approval',
  completed: 'No output', failed: 'Failed', cancelled: 'Cancelled',
};

export function ToolOutput({
  parsed,
  step,
  metadata,
  t,
  showEmptyState,
  onOpenOutput,
}: {
  parsed: ParsedToolDetail;
  step: ToolStep;
  metadata: ToolStepMetadata;
  t: Translate;
  showEmptyState?: boolean;
  onOpenOutput?: (step: ToolStep) => void;
}) {
  const suppressBinary = Boolean(
    metadata.artifact && isBinaryWorkspacePath(metadata.artifact.path),
  );
  const resultBody = step.mcpResult && step.status === 'completed'
    ? step.mcpResult.textPreview ?? ''
    : parsed.body;
  const body = resultBody && !suppressBinary && step.result?.status !== 'withheld'
    ? parseChatTextForDisplay(resultBody).text
    : '';
  const hasSeparateResult = Boolean(step.mcpResult || (step.result &&
    (step.result.status !== 'complete' || step.result.characters > 0)));
  const emptyText = showEmptyState && !hasSeparateResult && !suppressBinary ? t(toolEmptyLabels[step.status]) : '';
  const displayBody = body || emptyText;
  const isEmpty = !body && Boolean(emptyText);
  const canOpenOutput = Boolean(onOpenOutput) && isToolOutputOpenable(step);
  const outputRef = useRef<HTMLPreElement>(null);
  useChatReadingScroll(outputRef, 'output-scroll', displayBody);
  if (!displayBody && !canOpenOutput) return null;
  return (
    <div className="g2-tool-output">
      {displayBody ? (
        <pre
          ref={outputRef}
          data-testid="agent-tool-step-detail"
          className={`g2-tool-output-content${isEmpty ? ' is-empty' : ''}${parsed.isError ? ' is-error' : ''}`}
        >
          <PlainPathText text={displayBody} />
        </pre>
      ) : null}
      {canOpenOutput ? (
        <button
          type="button"
          data-testid="chat-open-tool-output"
          onClick={() => onOpenOutput?.(step)}
          className="g2-tool-output-action"
        >
          <YunbaoIcon name="terminal" role="metadata" />
          {t('View call log')}
        </button>
      ) : null}
    </div>
  );
}

/** Additional server facts stay inside the same tool disclosure. Resource URIs
 * are not workspace paths or permission to fetch; only saved images are openable. */
export function McpResultMaterial({ result, t, onOpenFile }: {
  result: McpToolResult;
  t: Translate;
  onOpenFile?: (path: string) => void;
}) {
  return <div className="g2-tool-body-stack" data-testid="mcp-result-material">
    {result.content?.map(item => <div key={item.index} className="g2-tool-output">
      <pre className="g2-tool-output-content">{[
        `${item.type}${item.mimeType ? ` · ${item.mimeType}` : ''}`,
        item.name, item.uri, item.text, item.notice,
        !onOpenFile ? item.path : undefined,
      ].filter(Boolean).join('\n')}</pre>
      {item.path ? <ToolArtifactActions
        artifact={{path:item.path,kind:'media'}} t={t} onOpenFile={onOpenFile}
      /> : null}
    </div>)}
    {result.structuredContent !== undefined || result.structuredPreview ? <div className="g2-tool-output">
      <pre className="g2-tool-output-content">{`MCP structuredContent\n${result.structuredPreview ?? JSON.stringify(result.structuredContent, null, 2)}`}</pre>
    </div> : null}
    {result.notices?.map((notice, index) => <pre key={index} className="g2-tool-output-content">{notice}</pre>)}
  </div>;
}

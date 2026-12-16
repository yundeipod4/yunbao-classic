import type { SubtaskCard, ToolStep } from '../../types';
import { parseToolResultForStep } from '../../services/toolSemantics';
import { isToolOutputOpenable } from '../../services/chatOutputTarget';
import { resolveToolFamily, teamToolForStep, toolRegistryEntryForStep, toolSearchForStep, type ToolReadMetadata } from './toolRegistry';
import { ForegroundShellAction } from './ForegroundShellAction';
import { ToolLine } from './ToolLine';
import { McpResultMaterial, type Translate } from './ToolRendererPrimitives';
import { BashTool } from './BashTool';
import { ReadTool } from './ReadTool';
import { GrepTool } from './GrepTool';
import { GlobTool } from './GlobTool';
import { WebFetchTool } from './WebFetchTool';
import { GoalTool } from './GoalTool';
import { WaitForTool } from './WaitForTool';
import { MediaTool } from './MediaTool';
import { SkillTool } from './SkillTool';
import { TodoTool } from './TodoTool';
import { VerificationReportCardView } from '../VerificationReportCardView';
import { PlanTool } from './PlanTool';
import { EditTool } from './EditTool';
import { AgentTool } from './AgentTool';
import { SwarmTool } from './SwarmTool';
import { GenericTool } from './GenericTool';
import { projectSwarmTool } from './toolSwarmProjection';
import { AskUserTool } from './AskUserTool';
import { ToolRetainedResult } from './ToolRetainedResult';

function ReadHeaderSummary({
  read,
  onOpenFile,
}: {
  read: ToolReadMetadata;
  onOpenFile?: (path: string, line?: number) => void;
}) {
  const path = read.path ?? '';
  const separator = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const fileName = separator >= 0 ? path.slice(separator + 1) : path;
  const directory = separator >= 0 ? path.slice(0, separator) : '';
  const { start, end } = read;
  const range = start !== null && end !== null
    ? `:${start}-${end}`
    : start !== null
      ? `:${start}`
      : '';

  return (
    <>
      <button
        type="button"
        className="tl-file"
        data-testid="tool-read-header-open"
        data-path={path}
        data-line={start ?? undefined}
        onClick={(event) => {
          event.stopPropagation();
          onOpenFile?.(path, start ?? undefined);
        }}
      >
        {fileName}
      </button>
      {directory ? <span className="tl-faint">{directory}</span> : null}
      {range ? <span className="tl-faint">{range}</span> : null}
    </>
  );
}

export function ToolStepRenderer({
  step,
  open,
  onToggle,
  t,
  onOpenFile,
  onRevealFile,
  onOpenOutput,
  onOpenToolDiff,
  onOpenAgent,
  swarmMembers = [],
  workspaceRunId,
  onMoveToBackground,
  sourceBlockId,
}: {
  step: ToolStep;
  sourceBlockId?: string;
  open: boolean;
  onToggle: () => void;
  t: Translate;
  onOpenFile?: (path: string, line?: number) => void;
  onRevealFile?: (path: string) => void;
  onOpenOutput?: (step: ToolStep) => void;
  onOpenToolDiff?: (toolId: string) => void;
  onOpenAgent?: () => void;
  swarmMembers?: readonly SubtaskCard[];
  workspaceRunId?: string;
  onMoveToBackground?: () => void | Promise<void>;
}) {
  // Complete inline native evidence has no retained-result endpoint. Keep the
  // original bounded preview only when another reader owns the full result.
  const inlineResult = step.result?.storage === 'inline';
  const retainedResultAvailable = Boolean(!inlineResult && workspaceRunId && step.result?.turnId);
  const inlineSkillResult = resolveToolFamily(step) === 'skill' && !retainedResultAvailable;
  const parsed = parseToolResultForStep(step,
    inlineSkillResult || ((inlineResult || !workspaceRunId) && step.result?.status === 'complete') ? Infinity : undefined);
  const metadata = toolRegistryEntryForStep(step, parsed, t);
  const swarmProjection = metadata.family === 'swarm'
    ? projectSwarmTool({
        status: step.status,
        itemCount: metadata.swarm?.itemCount ?? 0,
        output: parsed.body,
        members: swarmMembers,
      })
    : null;
  const canOpenOutput = Boolean(onOpenOutput) && isToolOutputOpenable(step);

  if (metadata.hidden) return null;

  const questionReceipt = metadata.questionReceipt;
  if (step.verificationReport) {
    return (
      <div
        data-testid="agent-tool-step"
        data-tool-shell={metadata.shell}
        data-tool-renderer="verification"
        data-status={step.status}
      >
        <VerificationReportCardView
          report={step.verificationReport}
          t={t}
          onOpenChangedFile={onOpenFile}
        />
      </div>
    );
  }

  if (metadata.family === 'media' && metadata.media && step.status === 'completed') {
    return (
      <div
        className="g2-media-tool-host"
        data-testid="agent-tool-step"
        data-tool-shell={metadata.shell}
        data-tool-renderer="media"
        data-tool-family="media"
        data-status={step.status}
      >
        <MediaTool
          step={step}
          parsed={parsed}
          metadata={metadata}
          t={t}
          workspaceRunId={workspaceRunId}
          onOpenFile={onOpenFile}
          onRevealFile={onRevealFile}
        />
      </div>
    );
  }

  if (metadata.family === 'swarm' && swarmProjection) {
    return (
      <SwarmTool
        sourceBlockId={sourceBlockId}
        step={step}
        metadata={metadata}
        projection={swarmProjection}
        t={t}
        open={open}
        onToggle={onToggle}
      />
    );
  }

  if (metadata.family === 'question' && questionReceipt) {
    return (
      <div
        data-testid="agent-tool-step"
        data-tool-shell={metadata.shell}
        data-tool-renderer="question"
        data-tool-family="question"
        data-tool-glyph={metadata.glyph}
        data-status={step.status}
      >
        <AskUserTool card={questionReceipt} t={t} />
      </div>
    );
  }

  if (metadata.family === 'agent') {
    return (
        <AgentTool
          sourceBlockId={sourceBlockId}
          step={step}
          parsed={parsed}
          metadata={metadata}
          t={t}
          open={open}
          onToggle={onToggle}
          onOpenAgent={onOpenAgent}
          onOpenOutput={onOpenOutput}
        />
    );
  }

  const hasArtifactActions = Boolean(
    metadata.artifact && (onOpenFile || onRevealFile),
  );
  const toolDiffPanel = metadata.directOpen === 'diff' && onOpenToolDiff;
  const expandable = Boolean(toolDiffPanel)
    || (metadata.family === 'skill'
      ? (retainedResultAvailable && step.result!.characters > 0) || step.result?.status === 'withheld'
      : Boolean(step.result && workspaceRunId))
    || metadata.expandable
    || (metadata.family !== 'skill' && canOpenOutput)
    || hasArtifactActions;
  const foregroundAction = metadata.family === 'bash' && onMoveToBackground ? (
    <ForegroundShellAction
      command={metadata.summary || step.title}
      label={t('Move to background')}
      onMoveToBackground={onMoveToBackground}
    />
  ) : undefined;
  let body;
  switch (metadata.family) {
    case 'bash':
      body = (
        <BashTool
          open={open}
          step={step}
          parsed={parsed}
          metadata={metadata}
          t={t}
          onOpenOutput={onOpenOutput}
        />
      );
      break;
    case 'read':
      body = (
        <ReadTool
          step={step}
          parsed={parsed}
          metadata={metadata}
          t={t}
          onOpenFile={onOpenFile}
          onRevealFile={onRevealFile}
          onOpenOutput={onOpenOutput}
        />
      );
      break;
    case 'grep':
      body = <GrepTool step={step} parsed={parsed} metadata={metadata} t={t} onOpenFile={onOpenFile} />;
      break;
    case 'glob':
      body = <GlobTool step={step} parsed={parsed} metadata={metadata} t={t} onOpenFile={onOpenFile} />;
      break;
    case 'web_fetch':
      body = <WebFetchTool step={step} parsed={parsed} metadata={metadata} t={t} />;
      break;
    case 'goal':
      body = <GoalTool step={step} parsed={parsed} metadata={metadata} t={t} />;
      break;
    case 'wait_for':
      body = <WaitForTool step={step} parsed={parsed} metadata={metadata} t={t} />;
      break;
    case 'media':
      body = (
        <MediaTool
          step={step}
          parsed={parsed}
          metadata={metadata}
          t={t}
          workspaceRunId={workspaceRunId}
          onOpenFile={onOpenFile}
          onRevealFile={onRevealFile}
        />
      );
      break;
    case 'skill':
      body = <SkillTool step={step} parsed={parsed} metadata={metadata} t={t} workspaceRunId={workspaceRunId}
        retainedResultAvailable={retainedResultAvailable} />;
      break;
    case 'todo':
      body = <TodoTool step={step} parsed={parsed} metadata={metadata} t={t} />;
      break;
    case 'plan':
      body = (
        <PlanTool
          step={step}
          parsed={parsed}
          metadata={metadata}
          t={t}
          onOpenFile={onOpenFile}
          onOpenOutput={onOpenOutput}
        />
      );
      break;
    case 'question':
      body = (
        <GenericTool
          parsed={parsed}
          step={step}
          metadata={metadata}
          t={t}
          onOpenOutput={onOpenOutput}
        />
      );
      break;
    case 'edit':
      body = (
        <EditTool
          step={step}
          parsed={parsed}
          metadata={metadata}
          t={t}
          onOpenFile={onOpenFile}
          onRevealFile={onRevealFile}
          onOpenOutput={onOpenOutput}
        />
      );
      break;
    case 'diff':
      body = null;
      break;
    default:
      // Parse potentially large per-member results only on disclosure.
      body = !open && teamToolForStep(step) ? null : (
        <GenericTool
          parsed={parsed}
          step={step}
          metadata={metadata}
          t={t}
          onOpenOutput={onOpenOutput}
        />
      );
  }

  const search = toolSearchForStep(step);
  const summary = (metadata.family === 'todo' || metadata.family === 'bash') && open ? undefined : metadata.family === 'bash' && metadata.summary
    ? <span data-testid="tool-shell-command">{metadata.summary}</span>
    : metadata.family === 'read' && metadata.read?.path
        ? (
          <ReadHeaderSummary
            read={metadata.read}
            onOpenFile={onOpenFile}
          />
        )
        : search?.query
          ? <><span className="tl-mono">{search.query}</span>{search.scope ? <span className="tl-faint">{search.scope}</span> : null}</>
          : metadata.summary;
  const trailing = foregroundAction;
  const shellOpen = toolDiffPanel ? false : open;
  const shellToggle = toolDiffPanel
    ? () => onOpenToolDiff(step.id)
    : onToggle;

  return (
    <ToolLine
      sourceBlockId={sourceBlockId}
      step={step}
      metadata={metadata}
      t={t}
      summary={summary}
      trailing={trailing}
      open={shellOpen}
      expandable={expandable}
      onToggle={shellToggle}
    >
      {body}
      {open && step.mcpResult ? <McpResultMaterial result={step.mcpResult} t={t} onOpenFile={onOpenFile} /> : null}
      {open && step.result && workspaceRunId && (!inlineResult || step.result.status === 'withheld') ? <ToolRetainedResult
        key={JSON.stringify([workspaceRunId, step.result.turnId, step.id])} step={step} runId={workspaceRunId}
      /> : null}
    </ToolLine>
  );
}

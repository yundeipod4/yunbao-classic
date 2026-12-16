import { useCallback, useRef, type ReactNode } from 'react';
import { useMessageRenderHandlers, type OpenMessageFile } from './chatContentRender';
import type { TaskSourceReveal } from './chat/taskNoteSourceTarget';
import type { SubtaskCard } from '../types';
import type { ToolLogResolver } from '../services/chatOutputTarget';
import { DiffSummaryCardView } from './DiffSummaryCardView';
import { FilesChangedChips } from './FilesChangedChips';
import { VerificationReportCardView } from './VerificationReportCardView';
import { SkillActivationCard } from './SkillActivationCard';
import { ToolStepRenderer } from './toolRenderers/ToolStepRenderer';
import { toolDiffDetailId } from './chat/toolDiffDetail';
import { ActivityRun } from './chat/ActivityRun';
import { ThinkingBlock } from './chat/ThinkingBlock';
import { TurnFold } from './chat/TurnFold';
import { ChatReadingBranch, ChatReadingScope } from './chat/chatReadingState';
import { TodoCard } from './chat/TodoCard';
import { PlanPanel } from './chat/PlanPanel';
import { NotificationCard } from './chat/NotificationCard';
import type { MessageActivityUnit } from './chat/activityProjection';
import type { ChatFeedStructuredMessagePresentation } from './chatFeedProjection';

export type ChatMessageStructuredContentProps = {
  sourceReveal?: TaskSourceReveal;
  presentation: ChatFeedStructuredMessagePresentation;
  t: (key: string) => string;
  placement?: 'all' | 'leading' | 'trailing';
  onOpenWorkspaceFile?: OpenMessageFile;
  onRevealWorkspaceFile?: (path: string, runId?: string) => void;
  resolveToolLog?: ToolLogResolver;
  detailTurnId?: string;
  onOpenToolDiff?: (detailId: string) => void;
  resolveAgentTaskId?: (toolCallId: string) => string | undefined;
  resolveSwarmMembers?: (toolCallId: string) => readonly SubtaskCard[];
  onOpenAgent?: (subtaskId: string) => void;
  foregroundShellStepId?: string;
  onMoveForegroundToBackground?: () => void | Promise<void>;
  workspaceRunId?: string;
  preserveOpenOnSeal?: boolean;
  renderOrderedText?: (text: string, blockId: string) => ReactNode;
};

/** Ordered 2.1.1 presentation for one assistant message; no state ownership lives here. */
export function ChatMessageStructuredContent({
  presentation,
  t,
  placement = 'all',
  onOpenWorkspaceFile,
  onRevealWorkspaceFile,
  resolveToolLog,
  detailTurnId,
  onOpenToolDiff,
  resolveAgentTaskId,
  resolveSwarmMembers,
  onOpenAgent,
  foregroundShellStepId,
  onMoveForegroundToBackground,
  workspaceRunId,
  preserveOpenOnSeal = false,
  renderOrderedText,
  sourceReveal,
}: ChatMessageStructuredContentProps) {
  const renderHandlers = useMessageRenderHandlers();
  const openToolDetail = useCallback((id: string) => {
    if (detailTurnId) onOpenToolDiff?.(toolDiffDetailId(detailTurnId, 'tool', id));
  }, [detailTurnId, onOpenToolDiff]);
  const rootRef = useRef<HTMLDivElement>(null);
  const onSourceReady = useCallback(() => {
    if (!sourceReveal) return;
    const anchor = Array.from(rootRef.current?.querySelectorAll<HTMLElement>('[data-ordered-block]') ?? [])
      .find(node => node.dataset.orderedBlock === sourceReveal.blockId && node.dataset.toolId === sourceReveal.toolId && !node.closest('[inert]'));
    if (anchor && !anchor.querySelector('.tl-body[inert]')) sourceReveal.onReady(anchor);
  }, [sourceReveal]);
  const { leading, trailing } = presentation;
  const hasLeading = Boolean(leading?.orderedUnits.length);
  const hasTrailing = Boolean(
    trailing.filesChanged.length
      || trailing.workspaceChanges?.length
      || trailing.plan
      || trailing.todos.length
      || trailing.verificationReport
      || trailing.diffSummary,
  );
  const showLeading = (placement === 'all' || placement === 'leading') && hasLeading;
  const showTrailing = (placement === 'all' || placement === 'trailing') && hasTrailing;
  if (!showLeading && !showTrailing) return null;
  const openOwnedWorkspaceFile = renderHandlers?.onOpenExplicitPath ?? (onOpenWorkspaceFile
    ? (path: string, line?: number) => onOpenWorkspaceFile(path, workspaceRunId, line, {kind:'cwd-assumed',path})
    : undefined);
  const revealOwnedWorkspaceFile = onRevealWorkspaceFile
    ? (path: string) => onRevealWorkspaceFile(path, workspaceRunId)
    : undefined;

  const renderActivityUnit = (unit: MessageActivityUnit): ReactNode => {
    if (unit.type === 'thinking') {
      return (
        <ChatReadingScope key={unit.unitId} blockId={unit.blockId}><div className="g2-structured-thinking" data-ordered-block={unit.blockId}>
          <ThinkingBlock
            text={unit.text}
            streaming={unit.streaming}
          />
        </div></ChatReadingScope>
      );
    }
    if (unit.type === 'activity') {
      return (
        <ChatReadingScope key={unit.unitId} blockId={`activity:${unit.items[0].blockId}`}><ActivityRun
          sourceReveal={sourceReveal}
          onSourceReady={onSourceReady}
          items={unit.items}
          t={t}
          onOpenFile={openOwnedWorkspaceFile}
          onRevealFile={revealOwnedWorkspaceFile}
          resolveToolLog={resolveToolLog}
          onOpenToolDiff={detailTurnId && onOpenToolDiff ? openToolDetail : undefined}
          resolveAgentTaskId={resolveAgentTaskId}
          resolveSwarmMembers={resolveSwarmMembers}
          onOpenAgent={onOpenAgent}
          foregroundShellStepId={foregroundShellStepId}
          onMoveToBackground={onMoveForegroundToBackground}
          workspaceRunId={workspaceRunId}
        /></ChatReadingScope>
      );
    }
    if (unit.type === 'tool') {
      return (
        <ChatReadingScope key={unit.unitId} blockId={`activity:${unit.blockId}`}><ActivityRun
          sourceReveal={sourceReveal}
          onSourceReady={onSourceReady}
          items={[{ type: 'tool', blockId: unit.blockId, step: unit.step }]}
          t={t}
          onOpenFile={openOwnedWorkspaceFile}
          onRevealFile={revealOwnedWorkspaceFile}
          resolveToolLog={resolveToolLog}
          onOpenToolDiff={detailTurnId && onOpenToolDiff ? openToolDetail : undefined}
          resolveAgentTaskId={resolveAgentTaskId}
          resolveSwarmMembers={resolveSwarmMembers}
          onOpenAgent={onOpenAgent}
          foregroundShellStepId={foregroundShellStepId}
          onMoveToBackground={onMoveForegroundToBackground}
          workspaceRunId={workspaceRunId}
        /></ChatReadingScope>
      );
    }
    if (unit.type === 'notice') {
      return (
        <NotificationCard key={unit.unitId} items={unit.items} t={t} />
      );
    }
    if (unit.type === 'media') {
      return (
        <div
          key={unit.unitId}
          className="g2-structured-media"
          data-testid="activity-media"
          data-ordered-block={unit.blockId}
        >
          <ToolStepRenderer
            step={unit.step}
            open={false}
            onToggle={() => undefined}
            t={t}
            onOpenFile={openOwnedWorkspaceFile}
            onRevealFile={revealOwnedWorkspaceFile}
            onOpenOutput={resolveToolLog?.(unit.step)}
            onOpenToolDiff={detailTurnId && onOpenToolDiff ? openToolDetail : undefined}
            workspaceRunId={workspaceRunId}
          />
        </div>
      );
    }
    if (unit.type === 'text') {
      return (
        <div
          key={unit.unitId}
          className="g2-structured-text"
          data-testid="ordered-message-text"
          data-ordered-block={unit.blockId}
          data-ordered-blocks={unit.sourceBlockIds ? JSON.stringify(unit.sourceBlockIds) : undefined}
          data-block-kind={unit.sourceKind}
          aria-live={unit.streaming ? 'polite' : undefined}
        >
          <ChatReadingScope blockId={unit.blockId}>
            {renderOrderedText ? renderOrderedText(unit.text, unit.blockId) : unit.text}
          </ChatReadingScope>
        </div>
      );
    }
    if (unit.type === 'skill') {
      return (
        <SkillActivationCard key={unit.unitId} activation={unit.activation} t={t} />
      );
    }
    return (
      <div
        key={unit.unitId}
        data-testid="activity-unknown"
        className="g2-structured-unknown"
      >
        {unit.type === 'unknown'
          ? unit.sourceKind
          : t('Activity')}
      </div>
    );
  };

  // Fold contiguous work in place. Notifications remain visible at their
  // canonical position, including when an earlier work section is collapsed.
  const leadingContent: ReactNode[] = [];
  if (showLeading && leading) {
    const folded = new Set(leading.foldedUnits);
    let after = '';
    for (let i = 0; i < leading.orderedUnits.length;) {
      const unit = leading.orderedUnits[i++]!;
      if (!folded.has(unit)) {
        leadingContent.push(<div key={unit.unitId} className="g2-structured-unit">{renderActivityUnit(unit)}</div>);
        after = unit.unitId;
        continue;
      }
      const units = [unit];
      while (i < leading.orderedUnits.length && folded.has(leading.orderedUnits[i]!)) units.push(leading.orderedUnits[i++]!);
      const containsTarget = sourceReveal && units.some(item =>
        item.type === 'tool' ? item.blockId === sourceReveal.blockId && item.step.id === sourceReveal.toolId
          : item.type === 'activity' && item.items.some(leaf => leaf.type === 'tool'
            && leaf.blockId === sourceReveal.blockId && leaf.step.id === sourceReveal.toolId));
      const section = <TurnFold unitCount={units.length} live={presentation.live} t={t}
        preserveOpenOnSeal={preserveOpenOnSeal} revealRequest={containsTarget ? sourceReveal : undefined}
        onRevealReady={onSourceReady}>{units.map(renderActivityUnit)}</TurnFold>;
      leadingContent.push(<ChatReadingScope key={`fold:${after}`} blockId={`fold:${presentation.messageId}`}>
        {after ? <ChatReadingBranch name={after} source={after}>{section}</ChatReadingBranch> : section}
      </ChatReadingScope>);
    }
  }

  return (
    <div ref={rootRef} className="g2-structured-content" data-testid="chat-message-structured-content">
      {leadingContent}
      {showTrailing && trailing.filesChanged.length ? (
        <FilesChangedChips
          paths={trailing.filesChanged}
          changeTime={trailing.fileChangeTime}
          onOpen={openOwnedWorkspaceFile ? path => openOwnedWorkspaceFile(path) : undefined}
          onReveal={onRevealWorkspaceFile}
          label={t('{n} files changed').replace('{n}', String(trailing.filesChanged.length))}
          revealLabel={t('Show in Finder')}
          runId={workspaceRunId}
          t={t}
        />
      ) : null}
      {showTrailing && trailing.workspaceChanges?.length ? (
        <FilesChangedChips
          paths={trailing.workspaceChanges}
          onOpen={onOpenWorkspaceFile}
          onReveal={onRevealWorkspaceFile}
          label={t('Workspace changes · source unconfirmed')}
          revealLabel={t('Show in Finder')}
          runId={workspaceRunId}
          t={t}
        />
      ) : null}
      {showTrailing && trailing.plan ? (
        <PlanPanel plan={trailing.plan} t={t} />
      ) : null}
      {showTrailing && trailing.todos.length ? (
        <TodoCard todos={trailing.todos} t={t} />
      ) : null}
      {showTrailing && trailing.verificationReport ? (
        <VerificationReportCardView
          report={trailing.verificationReport}
          t={t}
          onOpenChangedFile={openOwnedWorkspaceFile}
        />
      ) : null}
      {showTrailing && trailing.diffSummary ? (
        <DiffSummaryCardView
          summary={trailing.diffSummary}
          t={t}
          onOpenDetail={detailTurnId && onOpenToolDiff ? () => onOpenToolDiff(toolDiffDetailId(detailTurnId, 'diff', presentation.messageId)) : undefined}
        />
      ) : null}
    </div>
  );
}

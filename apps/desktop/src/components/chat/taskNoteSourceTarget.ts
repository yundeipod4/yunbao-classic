import type { TaskNoteSourceKey } from '@yunbao/workstation-shared-types';
import type { ChatFeedStateProjection } from '../chatFeedProjection';
import type { YunbaoOrderedBlock } from '../../types';
import { isSemanticToolStep } from './canonicalBlockRoute';
import { toolDiffDetailId, type ToolDiffDetailTarget } from './toolDiffDetail';
import type { ChatDockSourceTarget } from './ChatDock';
import { toolMetadataForStep } from '../toolRenderers/toolRegistry';

export type TaskNoteSourceTarget = {
  turnId: string;
  messageId: string;
  blockId?: string;
  diff: ToolDiffDetailTarget | null;
  dock?: ChatDockSourceTarget;
  revealToolId?: string;
};

/** One explicit UI action. Disclosure state stays in TurnFold/ActivityRun. */
export type TaskSourceReveal = { blockId: string; toolId: string; onReady: (anchor: HTMLElement) => void };

/** An explicit navigation lookup, not another transcript or Runtime projection. */
export function taskNoteSourceTarget(
  projection: ChatFeedStateProjection,
  key: TaskNoteSourceKey,
): TaskNoteSourceTarget | null {
  if (!('run_id' in key) || key.run_id !== projection.runId) return null;
  const turns = projection.activeTurn
    ? [...projection.canonicalTurns, projection.activeTurn]
    : projection.canonicalTurns;
  let block: YunbaoOrderedBlock | undefined;
  if (key.kind === 'message' || key.kind === 'block') {
    const turn = turns.find((item) => item.messageIds.includes(key.message_id));
    if (!turn) return null;
    if (key.kind === 'message') return { turnId: turn.turnId, messageId: key.message_id, diff: null };
    block = turn.blocks.find((item) => item.messageId === key.message_id && item.blockId === key.block_id);
  } else if (key.kind === 'tool') {
    // materializeTurns uses this exact canonical identity for backend provider turns.
    const turn = turns.find((item) => item.turnId === `turn:assistant:${key.turn_id}`);
    block = turn?.blocks.find((item) => item.kind === 'tool'
      && isSemanticToolStep(item.payload) && item.payload.id === key.tool_id);
  } else if (key.kind === 'interaction') {
    const matches = turns.flatMap((turn) => turn.blocks).filter((item) => item.kind === 'interaction-receipt'
      && ('question' in item.payload ? item.payload.questionId : item.payload.toolCallId) === key.interaction_id);
    if (matches.length === 1) block = matches[0];
  }
  if (!block || block.kind === 'system' || block.kind === 'thinking') return null;
  const target = { turnId: block.turnId, messageId: block.messageId, blockId: block.blockId };
  const question = block.kind === 'interaction-receipt' && 'question' in block.payload ? block.payload
    : block.kind === 'tool' && isSemanticToolStep(block.payload) ? toolMetadataForStep(block.payload).questionReceipt : null;
  if (question) {
    const receipt = projection.dock.questionReceipts.find((item) => question.questionId
      ? item.turnId === block.turnId && item.card.questionId === question.questionId
      : item.id === `block:${block.blockId}`);
    return receipt ? { ...target, diff: null, dock: { panel: 'questions', receiptId: receipt.id } } : null;
  }
  if (block.kind === 'interaction-receipt' && !('question' in block.payload)
    && block.payload.toolCallId && projection.dock.plan?.toolCallId === block.payload.toolCallId) {
    return { ...target, diff: null, dock: { panel: 'plan' } };
  }
  let diff: ToolDiffDetailTarget | null = null;
  if (block.kind === 'tool' && isSemanticToolStep(block.payload)) {
    diff = projection.toolDiffDetailById[toolDiffDetailId(block.turnId, 'tool', block.payload.id)] ?? null;
  } else if (block.kind === 'diff') {
    diff = projection.toolDiffDetailById[toolDiffDetailId(block.turnId, 'diff', block.messageId)] ?? null;
  }
  const tool = block.kind === 'tool' && isSemanticToolStep(block.payload) ? block.payload : null;
  const metadata = tool ? toolMetadataForStep(tool) : null;
  if (metadata?.directOpen === 'diff' && !diff) return null;
  const revealToolId = tool && metadata?.shell === 'line' && metadata.directOpen !== 'diff'
    ? tool.id : undefined;
  return { ...target, diff, ...(revealToolId ? { revealToolId } : {}) };
}

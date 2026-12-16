import { USER_CHAT_AVATAR } from './chatIdentity';
import { yunbaoRuntimePort } from './yunbaoRuntimeComposition';
import type { TaskNoteMaterial } from '../types';
import type { YunbaoMemberTarget } from '@yunbao/workstation-shared-types';
import type { YunbaoSteerReceipt, YunbaoSteerOptions } from './yunbaoRuntimePort';

export function stopMemberInvocation(target: YunbaoMemberTarget): Promise<void> {
  return yunbaoRuntimePort.commands.stopMemberInvocation(target);
}

export function loadEarlierRuntimeMessages(runId: string, signal?: AbortSignal): Promise<void> {
  return yunbaoRuntimePort.loadEarlierMessages!(runId, signal);
}

export function approvalDecisionForRun(
  workflowId: string,
  scope: 'once' | 'session',
): 'approve' | 'approve_once' | 'approve_session' {
  if (workflowId.trim()) return 'approve';
  return scope === 'once' ? 'approve_once' : 'approve_session';
}

export function currentUserChatAvatar(): string {
  return USER_CHAT_AVATAR;
}

export function reservePlainChatMessageId(text: string): string {
  return yunbaoRuntimePort.commands.reserveMessageId(text);
}

export function detachInteractiveTerminal(laneId?: string): void {
  void yunbaoRuntimePort.commands.detachInteractiveTerminal(laneId);
}

export function removeQueuedChatMessage(runId: string, clientMessageId: string): Promise<boolean> {
  return yunbaoRuntimePort.commands.removeQueuedMessage(runId, clientMessageId);
}

export function reorderQueuedChatMessages(
  runId: string,
  clientMessageIds: string[],
): Promise<boolean> {
  return yunbaoRuntimePort.commands.reorderQueuedMessages(runId, clientMessageIds);
}

export function steerQueuedChatMessage(
  runId: string,
  clientMessageId: string,
  expectedTurnId?: string | null,
): Promise<YunbaoSteerReceipt> {
  return yunbaoRuntimePort.commands.steerQueuedMessage(runId, clientMessageId, expectedTurnId);
}

export function steerComposerChatMessage(
  runId: string,
  text: string,
  clientMessageId: string,
  taskNoteMaterials?: readonly TaskNoteMaterial[],
  skillInvocations?: readonly string[],
  checkOnly = false,
  options?: YunbaoSteerOptions,
): Promise<YunbaoSteerReceipt> {
  return yunbaoRuntimePort.commands.steerComposerMessage(runId, text, clientMessageId, taskNoteMaterials, skillInvocations, checkOnly, options);
}

export interface UndoLatestConversationTurnResult {
  undoneTurns: number;
  removedMessageIds: string[];
}

export function undoLatestConversationTurn(
  runId: string,
  messageId: string,
): Promise<UndoLatestConversationTurnResult> {
  return yunbaoRuntimePort.commands.undoLatestConversationTurn(runId, messageId);
}

export function rewindLatestFileWrites(runId: string): Promise<string> {
  return yunbaoRuntimePort.commands.rewindLatestFileWrites(runId);
}

export function moveForegroundCommandToBackground(commandId: string): Promise<void> {
  return yunbaoRuntimePort.commands.moveForegroundCommandToBackground(commandId);
}

export function stopBackgroundJob(jobId: string): Promise<void> {
  return yunbaoRuntimePort.commands.stopBackgroundJob(jobId);
}

export function dismissShellSessionNotice(): void {
  yunbaoRuntimePort.commands.dismissShellSessionNotice();
}

export function clearConversation(taskNotesConfirmation?: import('@yunbao/workstation-shared-types').TaskNoteClearConfirmation): Promise<void> {
  return yunbaoRuntimePort.commands.clearConversation(taskNotesConfirmation);
}

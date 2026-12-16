import { SCENARIO_STORAGE_KEY } from './ctyunScenarios';
import type {
  YunbaoRuntimeCommands,
  YunbaoRuntimeProductContext,
  YunbaoRuntimeSendRequest,
} from './yunbaoRuntimePort';

export const PENDING_CONTINUATION_STORAGE_KEY = 'ctyun_continue_from';
export const PENDING_HANDOFF_SUMMARY_STORAGE_KEY = 'ctyun_handoff_summary';

export interface YunbaoConversationContextStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function browserStorage(): YunbaoConversationContextStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function withStorage(
  storage: YunbaoConversationContextStorage | undefined,
  action: (resolved: YunbaoConversationContextStorage) => void,
): void {
  const resolved = storage ?? browserStorage();
  if (!resolved) return;
  try {
    action(resolved);
  } catch {
    // Product context is additive; unavailable storage must not block ordinary chat.
  }
}

export function setPendingConversationContinuation(
  runId: string,
  storage?: YunbaoConversationContextStorage,
): void {
  const value = runId.trim();
  if (!value) return;
  withStorage(storage, (resolved) => {
    resolved.setItem(PENDING_CONTINUATION_STORAGE_KEY, value);
  });
}

export function setPendingConversationHandoffSummary(
  summary: string,
  storage?: YunbaoConversationContextStorage,
  target?: { runId: string; sourceRunId: string },
): void {
  const value = summary.trim();
  if (!value) return;
  withStorage(storage, (resolved) => {
    resolved.setItem(PENDING_HANDOFF_SUMMARY_STORAGE_KEY, target
      ? JSON.stringify({ targetRunId: target.runId, continuationRunId: target.sourceRunId, summary: value }) : value);
  });
}

function readProductContext(
  storage: YunbaoConversationContextStorage | null,
  runId?: string,
): { context: YunbaoRuntimeProductContext; handoffValue?: string } {
  if (!storage) return { context: {} };
  try {
    const scenarioId = storage.getItem(SCENARIO_STORAGE_KEY)?.trim() ?? '';
    let continuationRunId = storage.getItem(PENDING_CONTINUATION_STORAGE_KEY)?.trim() ?? '';
    const handoffValue = storage.getItem(PENDING_HANDOFF_SUMMARY_STORAGE_KEY)?.trim() ?? '';
    let handoffSummary = handoffValue;
    let bound: { targetRunId?: string; summary?: unknown; continuationRunId?: string } | null = null;
    try { bound = JSON.parse(handoffValue); } catch { /* Legacy plain-text handoff. */ }
    if (bound && typeof bound.targetRunId === 'string' && typeof bound.summary === 'string') {
      handoffSummary = bound.targetRunId === runId ? bound.summary : '';
      if (handoffSummary) continuationRunId = bound.continuationRunId || '';
    }
    return { handoffValue, context: {
      ...(scenarioId && scenarioId !== 'general' ? { scenarioId } : {}),
      ...(continuationRunId ? { continuationRunId } : {}),
      ...(handoffSummary ? { handoffSummary } : {}),
    } };
  } catch {
    return { context: {} };
  }
}

function clearMatchingOneShotContext(
  storage: YunbaoConversationContextStorage | null,
  context: YunbaoRuntimeProductContext,
  handoffValue?: string,
): void {
  if (!storage) return;
  try {
    if (
      context.continuationRunId
      && storage.getItem(PENDING_CONTINUATION_STORAGE_KEY) === context.continuationRunId
    ) {
      storage.removeItem(PENDING_CONTINUATION_STORAGE_KEY);
    }
    if (
      context.handoffSummary
      && storage.getItem(PENDING_HANDOFF_SUMMARY_STORAGE_KEY) === handoffValue
    ) {
      storage.removeItem(PENDING_HANDOFF_SUMMARY_STORAGE_KEY);
    }
  } catch {
    // Sending already succeeded; retain product state if storage cannot be updated safely.
  }
}

/**
 * Sole Yunbao Product -> Runtime message bridge.
 *
 * Product context is captured into the neutral request before dispatch and its
 * one-shot values are cleared only after a successful Runtime acknowledgement.
 */
export async function sendYunbaoConversationMessage(
  commands: Pick<YunbaoRuntimeCommands, 'sendChatMessage'>,
  request: YunbaoRuntimeSendRequest,
  storage: YunbaoConversationContextStorage | undefined = undefined,
  runId?: string,
): Promise<string> {
  const resolvedStorage = storage ?? browserStorage();
  const { context: storedContext, handoffValue } = readProductContext(resolvedStorage, runId);
  const productContext = {
    ...storedContext,
    ...request.productContext,
  };
  const hasProductContext = Object.values(productContext).some(Boolean);
  const messageId = await commands.sendChatMessage({
    ...request,
    ...(hasProductContext ? { productContext } : {}),
  });
  clearMatchingOneShotContext(resolvedStorage, {
    ...(storedContext.continuationRunId === productContext.continuationRunId ? { continuationRunId: storedContext.continuationRunId } : {}),
    ...(storedContext.handoffSummary === productContext.handoffSummary ? { handoffSummary: storedContext.handoffSummary } : {}),
  }, handoffValue);
  return messageId;
}

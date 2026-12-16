import type { ChatMessage } from '../types';

/**
 * Canonical compaction provenance gate.
 *
 * Current messages must carry `metadata.origin.kind`; the id/badge branch is
 * read-only compatibility for sessions persisted before that field existed.
 */
export function isCompactionSummaryMessage(message: ChatMessage): boolean {
  if (message.contentBlocks?.some((block) => block.kind === 'compaction')) return true;
  if (message.metadata?.origin?.kind === 'compaction_summary') return true;
  if (message.agent !== 'System') return false;
  if (message.id.startsWith('system_digest_')) return true;
  const badge = message.badgeText?.trim() ?? '';
  return badge.includes('COMPACTION') || badge.includes('压缩');
}

/** Persisted pre-contract Monitor/Supervisor rows whose payload now belongs to ChatDock. */
export function isLegacyOperationalMessage(message: ChatMessage): boolean {
  if (!message.bgJob) return false;
  const agent = message.agent.trim().toLowerCase();
  if (agent !== 'supervisor' && agent !== 'monitor') return false;
  const text = message.text.trim();
  return text.length === 0 || /^\[monitor\]\s*background job\b/iu.test(text);
}

/** Current status is authoritative; badge parsing is saved-session compatibility only. */
export function isFailedChatMessage(message: ChatMessage | undefined): boolean {
  if (!message) return false;
  if (message.status === 'FAILED') return true;
  const legacyBadge = message.badgeText?.toUpperCase() ?? '';
  return legacyBadge.includes('FAILED') || legacyBadge.includes('NEEDS');
}

/** Read-only dedupe key for approval rows persisted before stable message ids. */
export function legacyApprovalMergeKey(message: ChatMessage): string | null {
  if (message.agent !== 'Supervisor') return null;
  const key = (message as ChatMessage & { approvalKey?: unknown }).approvalKey;
  return typeof key === 'string' && key.trim() ? key : null;
}

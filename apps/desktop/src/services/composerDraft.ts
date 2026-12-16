import type { Attachment, ComposerEditSource, ExpertTeamDraft, ExpertTeamSubmission } from './composerTypes';

export type ComposerDraft = {
  inputValue: string;
  /** Text edits only, so an ABA retype cannot be cleared by an older receipt. */
  textRevision?: number;
  attachments: Attachment[];
  editSource?: ComposerEditSource;
  editNotice?: string;
  expertId?: string | null;
  teamTask?: ExpertTeamDraft;
  /** Explicit per-reply constraint, separate from the expert/team definition. */
  responseMaxChars?: number;
  teamSubmission?: ExpertTeamSubmission;
  /** Original native send receipt identity, retained with its public draft. */
  nativeContinuation?: import('./pragmaRuntimeCommandApi').PragmaContinuationRequest;
  /** One input identity; submit/steer only select delivery, never a new input. */
  inputAttempt?: { key: string; id: string; textRevision?: number; delivery: 'submit' | 'steer'; attachmentIds?: string[]; checkedMissing?: boolean };
  // References the same immutable attachment, not another payload buffer.
  transferCommits?: Array<{ transferId: string; attachment: Attachment }>;
};

// The original Composer draft owner, shared with the unsent expert selector.
const composerDraftsByRun = new Map<string, ComposerDraft>();
const MAX_COMPOSER_DRAFTS = 40;
export const emptyComposerDraft: ComposerDraft = { inputValue: '', attachments: [] };
const composerDraftListeners = new Map<string, Set<() => void>>();
const storagePrefix = 'yunbao.composer-draft.';
const persistenceErrors = new Map<string, string>();
const failedWrites = new Set<string>();
const unreadDrafts = new Set<string>();
export const isComposerDraftUnread = (runId: string): boolean => unreadDrafts.has(runId);
let pendingRunId: string | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
const notify = (runId: string) => [...(composerDraftListeners.get(runId) ?? [])].forEach(listener => listener());
export const readComposerDraftPersistenceError = (runId: string): string | null => persistenceErrors.get(runId) ?? null;

function persistenceError(runId: string, message: string | null): void {
  if (readComposerDraftPersistenceError(runId) === message) return;
  if (message) persistenceErrors.set(runId, message);
  else persistenceErrors.delete(runId);
  notify(runId);
}

function restoreDraft(raw: string): ComposerDraft {
  const value = JSON.parse(raw) as ComposerDraft;
  const validAttachments = (items: Attachment[]) => Array.isArray(items) && items.every(item => item
    && typeof item.id === 'string' && typeof item.name === 'string'
    && ['image', 'video', 'file', 'folder', 'note', 'quote', 'task-record'].includes(item.kind));
  if (!value || typeof value.inputValue !== 'string' || !validAttachments(value.attachments)
    || (value.textRevision !== undefined && !Number.isSafeInteger(value.textRevision))
    || (value.expertId !== undefined && value.expertId !== null && typeof value.expertId !== 'string')
    || (value.nativeContinuation && (typeof value.nativeContinuation.requestId !== 'string'
      || typeof value.nativeContinuation.executionId !== 'string' || typeof value.nativeContinuation.prompt !== 'string'
      || (value.nativeContinuation.attachments !== undefined && (!Array.isArray(value.nativeContinuation.attachments)
        || value.nativeContinuation.attachments.some(item => !item || typeof item.id !== 'string'
          || !['file', 'directory'].includes(item.kind) || typeof item.name !== 'string' || typeof item.path !== 'string')))))
    || (value.teamSubmission && (!['submitting', 'unknown', 'accepted'].includes(value.teamSubmission.state)
      || typeof value.teamSubmission.request?.request_id !== 'string'
      || typeof value.teamSubmission.submitted?.inputValue !== 'string'
      || !validAttachments(value.teamSubmission.submitted.attachments)))) {
    throw new Error('Invalid saved Composer draft');
  }
  for (const item of value.attachments) {
    if (item.importState === 'reading') {
      item.importState = 'failed';
      item.importError = '附件读取已中断，请移除后重新选择。';
    }
  }
  // JSON cannot retain shared object identity. Rejoin unchanged immutable
  // attachments so the original acceptance/transfer consumers still clear only
  // the submitted material; a later replacement with the same ID stays intact.
  const originalAttachment = (item: Attachment) => value.attachments.find(candidate => candidate.id === item.id
    && JSON.stringify(candidate) === JSON.stringify(item)) ?? item;
  if (value.teamSubmission) {
    if (value.teamSubmission.state === 'submitting') value.teamSubmission.state = 'unknown';
    value.teamSubmission.submitted.attachments = value.teamSubmission.submitted.attachments.map(originalAttachment);
  }
  if (value.transferCommits) value.transferCommits = value.transferCommits.map(item => ({
    ...item, attachment: originalAttachment(item.attachment),
  }));
  return value;
}

export function readComposerDraft(runId: string): ComposerDraft {
  const current = composerDraftsByRun.get(runId);
  if (current) return current;
  let restored = emptyComposerDraft;
  try {
    const raw = globalThis.localStorage?.getItem(storagePrefix + encodeURIComponent(runId));
    if (raw) restored = restoreDraft(raw);
  } catch {
    // Storage is an external boundary. Keep the original entry for recovery;
    // the mounted Composer exposes the failure instead of claiming an empty save.
    unreadDrafts.add(runId);
    persistenceErrors.set(runId, '无法读取原草稿。新输入暂存在此窗口，重试读取后可继续发送。');
  }
  composerDraftsByRun.set(runId, restored);
  return restored;
}

function persistDraft(runId: string): void {
  if (unreadDrafts.has(runId)) return;
  try {
    const storage = globalThis.localStorage;
    if (!storage) return; // Non-browser consumers have no persistence surface.
    const draft = composerDraftsByRun.get(runId);
    const key = storagePrefix + encodeURIComponent(runId);
    if (!draft || isEmptyDraft(draft)) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(draft));
    failedWrites.delete(runId);
    persistenceError(runId, null);
  } catch {
    failedWrites.add(runId);
    persistenceError(runId, '草稿未保存到本机，当前输入仍保留。请暂勿关闭或刷新，可重试保存。');
  }
}

/** Pragma's per-Mission debounce/flush, adapted inside the existing draft owner. */
export function flushComposerDraft(): void {
  clearTimeout(timer);
  timer = undefined;
  const ids = new Set(failedWrites);
  if (pendingRunId) ids.add(pendingRunId);
  pendingRunId = undefined;
  ids.forEach(persistDraft);
}

export function retryComposerDraftPersistence(runId: string): void {
  if (unreadDrafts.has(runId)) {
    const edits = composerDraftsByRun.get(runId) ?? emptyComposerDraft;
    composerDraftsByRun.delete(runId);
    unreadDrafts.delete(runId);
    const saved = readComposerDraft(runId);
    if (unreadDrafts.has(runId)) {
      composerDraftsByRun.set(runId, edits);
      return;
    }
    if (edits !== emptyComposerDraft) {
      const merged = { ...edits, ...saved,
        inputValue: [saved.inputValue, edits.inputValue].filter(Boolean).join('\n\n'),
        textRevision: (saved.textRevision ?? 0) + (edits.textRevision ?? 0),
        attachments: [...saved.attachments.filter(item => !edits.attachments.some(added => added.id === item.id)), ...edits.attachments],
      };
      if (edits.transferCommits?.length) merged.transferCommits = [
        ...(saved.transferCommits ?? []), ...edits.transferCommits.filter(item =>
          !saved.transferCommits?.some(original => original.transferId === item.transferId)),
      ];
      composerDraftsByRun.set(runId, merged);
      persistDraft(runId);
    } else {
      persistenceError(runId, null);
    }
    notify(runId);
    return;
  }
  if (failedWrites.has(runId) || pendingRunId === runId) { flushComposerDraft(); return; }
  composerDraftsByRun.delete(runId);
  persistenceErrors.delete(runId);
  readComposerDraft(runId);
  notify(runId);
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushComposerDraft);
}

function isEmptyDraft(draft: ComposerDraft): boolean {
  const { inputValue, attachments, textRevision: _revision, ...context } = draft;
  // Even an explicit default role is an unsent choice. New context fields are
  // retained by default; only absent fields and empty transfer lists are empty.
  return inputValue.length === 0 && attachments.length === 0
    && Object.values(context).every(value => value === undefined || (Array.isArray(value) && value.length === 0));
}

/** Called only after the existing backend deletion has succeeded. */
export function discardComposerDraft(runId: string): void {
  if (pendingRunId === runId) { clearTimeout(timer); timer = undefined; pendingRunId = undefined; }
  unreadDrafts.delete(runId);
  composerDraftsByRun.delete(runId);
  persistDraft(runId);
  notify(runId);
}

/** A removed selection or discarded run has no destination for a late read. */
export function hasComposerAttachmentSlot(runId: string, slot: Attachment): boolean {
  return composerDraftsByRun.get(runId)?.attachments.includes(slot) ?? false;
}

export function finishComposerAttachmentImport(runId: string, slot: Attachment, result: Attachment): void {
  if (!hasComposerAttachmentSlot(runId, slot)) return;
  updateComposerDraft(runId, draft => ({
    ...draft, attachments: draft.attachments.map(item => item === slot ? result : item),
  }));
}

export function subscribeComposerDraft(runId: string, listener: () => void) {
  const listeners = composerDraftListeners.get(runId) ?? new Set<() => void>();
  listeners.add(listener);
  composerDraftListeners.set(runId, listeners);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      composerDraftListeners.delete(runId);
      if (pendingRunId === runId) flushComposerDraft();
    }
  };
}

export function updateComposerDraft(runId: string, update: (current: ComposerDraft) => ComposerDraft) {
  const current = readComposerDraft(runId);
  const next = update(current);
  if (next === current) return;
  composerDraftsByRun.delete(runId);
  composerDraftsByRun.set(runId, next.inputValue === current.inputValue ? next
    : { ...next, textRevision: (current.textRevision ?? 0) + 1 });
  if (pendingRunId && pendingRunId !== runId) flushComposerDraft();
  clearTimeout(timer);
  pendingRunId = runId;
  // Receipts, attachments and role choices are persisted synchronously, before
  // transport or unmount. Only text typing uses Pragma's 400 ms debounce.
  const contextChanged = [...new Set([...Object.keys(current), ...Object.keys(next)])]
    .some(key => key !== 'inputValue' && key !== 'textRevision'
      && current[key as keyof ComposerDraft] !== next[key as keyof ComposerDraft]);
  if (!next.inputValue || contextChanged) flushComposerDraft();
  else timer = setTimeout(flushComposerDraft, 400);
  for (const [key, candidate] of composerDraftsByRun) {
    if (composerDraftsByRun.size <= MAX_COMPOSER_DRAFTS) break;
    if (key !== runId && !unreadDrafts.has(key) && !composerDraftListeners.has(key) && isEmptyDraft(candidate)) {
      composerDraftsByRun.delete(key);
    }
  }
  notify(runId);
}

import { isTauri } from '@tauri-apps/api/core';
import type { ExpertNoteSelection, TaskNoteMaterial } from '@yunbao/workstation-shared-types';

export const COMPOSER_TRANSFER_EVENT = 'yunbao:composer-transfer-ready';
export const COMPOSER_TRANSFER_WINDOW_EVENT = 'yunbao:composer-transfer';
export const COMPOSER_TRANSFER_ACK_EVENT = 'yunbao:composer-transfer-ack';
export const COMPOSER_MESSAGE_QUOTE_START = '【云宝跨对话引用】';
export const COMPOSER_MESSAGE_QUOTE_END = '【/云宝跨对话引用】';
const COMPOSER_TRANSFER_BROADCAST_CHANNEL = 'yunbao-composer-transfer';

interface ComposerTransferBase {
  transferId: string;
  sourceScope: 'task' | 'note_companion';
  targetScope: 'task';
  sourceRunId?: string;
  targetRunId: string;
  createdAt: string;
  /** Explicit user retry; ordinary transport duplicates must not reopen a target. */
  retry?: boolean;
}

export type TaskComposerTransferEnvelope =
  | (ComposerTransferBase & { kind: 'task_note_selection'; payload: TaskNoteMaterial })
  | (ComposerTransferBase & {
      kind: 'message_quote';
      payload: {
        kind: 'message_quote';
        text: string;
        sourceTitle?: string;
      };
    })
  | (ComposerTransferBase & {
      kind: 'note_snapshot';
      payload: {
        kind: 'note_snapshot';
        id: string;
        name: string;
        path: string;
        content: string;
      };
    });

export type ComposerTransferEnvelope = TaskComposerTransferEnvelope | (
  Omit<ComposerTransferBase, 'sourceScope' | 'targetScope' | 'targetRunId'> & {
    kind: 'note_selection';
    sourceScope: 'note_companion';
    targetScope: 'expert_authoring';
    targetRunId: null;
    payload: ExpertNoteSelection;
  }
);

export interface ComposerTransferStore {
  pending: ComposerTransferEnvelope[];
  receipts: Map<string, { ack: ComposerTransferAck; replyToNotes: boolean }>;
}

export interface ComposerTransferAck {
  transferId: string;
  ok: boolean;
  targetRunId: string | null;
  targetTitle?: string;
  error?: string;
  /** In-memory handoff only. Neither stage proves durable storage or sending. */
  stage?: 'queued' | 'attached';
}

export interface ComposerTransferTransport {
  emit(
    target: 'main' | 'notes',
    event: string,
    payload: ComposerTransferEnvelope | ComposerTransferAck,
  ): Promise<void>;
}

type ComposerTransferWindow = Window & {
  __yunbaoComposerTransferStore?: ComposerTransferStore;
};

export function createComposerTransferStore(): ComposerTransferStore {
  return {
    pending: [],
    receipts: new Map(),
  };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isValidComposerTransferEnvelope(
  envelope: unknown,
): envelope is ComposerTransferEnvelope {
  if (!envelope || typeof envelope !== 'object') return false;
  const candidate = envelope as Partial<ComposerTransferEnvelope>;
  if (
    !isNonEmptyString(candidate.transferId)
    || !isNonEmptyString(candidate.createdAt)
    || (candidate.retry !== undefined && typeof candidate.retry !== 'boolean')
    || (candidate.sourceScope !== 'task' && candidate.sourceScope !== 'note_companion')
    || !candidate.payload
    || typeof candidate.payload !== 'object'
  ) {
    return false;
  }
  if (candidate.kind === 'note_selection') {
    const note = candidate.payload;
    return candidate.targetScope === 'expert_authoring' && candidate.targetRunId === null
      && candidate.sourceScope === 'note_companion' && note.kind === 'note_selection'
      && [note.id, note.name, note.path, note.content, note.captured_at].every(isNonEmptyString)
      && note.content.length <= 12_000 && Number.isInteger(note.from) && note.from >= 0
      && Number.isInteger(note.to) && note.to > note.from;
  }
  if (candidate.targetScope !== 'task' || !isNonEmptyString(candidate.targetRunId)) return false;
  if (candidate.kind === 'message_quote') {
    return (
      candidate.payload.kind === 'message_quote'
      && isNonEmptyString(candidate.payload.text)
    );
  }
  if (candidate.kind === 'task_note_selection' && candidate.sourceScope === 'task') {
    const payload = candidate.payload;
    if (payload.kind === 'task_note_selection') return isNonEmptyString(payload.selection?.selection_id) && Array.isArray(payload.selection.entries) && payload.selection.entries.length > 0 && Boolean(payload.selection.source);
    if (payload.kind === 'experience') return isNonEmptyString(payload.experience?.selection_id) && isNonEmptyString(payload.experience.text) && Boolean(payload.experience.context);
    return false;
  }
  if (candidate.kind === 'note_snapshot') {
    return (
      candidate.payload.kind === 'note_snapshot'
      && isNonEmptyString(candidate.payload.id)
      && isNonEmptyString(candidate.payload.name)
      && isNonEmptyString(candidate.payload.path)
      && typeof candidate.payload.content === 'string'
    );
  }
  return false;
}

export function queueComposerTransferInStore(
  store: ComposerTransferStore,
  envelope: ComposerTransferEnvelope,
  replyToNotes = false,
): boolean {
  if (!isValidComposerTransferEnvelope(envelope)) return false;
  const previous = store.receipts.get(envelope.transferId);
  if (
    previous && !(envelope.retry === true && !previous.ack.ok && !previous.ack.stage
      && previous.ack.targetRunId === envelope.targetRunId)
  ) {
    return false;
  }
  store.receipts.set(envelope.transferId, { replyToNotes, ack: {
    transferId: envelope.transferId, targetRunId: envelope.targetRunId, ok: true, stage: 'queued',
  } });
  store.pending.push(envelope);
  return true;
}

export function composerTransferAckFromStore(store: ComposerTransferStore, transferId: string, targetRunId: string | null): ComposerTransferAck | undefined {
  const receipt = store.receipts.get(transferId);
  return receipt?.ack.targetRunId === targetRunId ? { ...receipt.ack } : undefined;
}

export function markComposerTransferAttachedInStore(store: ComposerTransferStore, transferId: string, targetRunId: string | null): boolean {
  const receipt = store.receipts.get(transferId);
  if (!receipt || receipt.ack.targetRunId !== targetRunId || receipt.ack.stage === 'attached') return false;
  receipt.ack = { transferId, targetRunId, ok: true, stage: 'attached' };
  store.pending = store.pending.filter(item => item.transferId !== transferId || item.targetRunId !== targetRunId);
  return true;
}

export function failComposerTransferInStore(store: ComposerTransferStore, transferId: string, targetRunId: string | null, error: string): ComposerTransferAck | undefined {
  const receipt = store.receipts.get(transferId);
  if (!receipt) {
    const ack = { transferId, targetRunId, ok: false, error };
    store.receipts.set(transferId, { ack, replyToNotes: true });
    return { ...ack };
  }
  if (receipt.ack.targetRunId !== targetRunId) return undefined;
  if (receipt.ack.stage !== 'attached') receipt.ack = { ...receipt.ack, ok: false, error };
  return { ...receipt.ack };
}

export function retryComposerTransferInStore(store: ComposerTransferStore, transferId: string, targetRunId: string | null): boolean {
  const receipt = store.receipts.get(transferId);
  if (!receipt || receipt.ack.targetRunId !== targetRunId || receipt.ack.stage === 'attached'
    || !store.pending.some(item => item.transferId === transferId && item.targetRunId === targetRunId)) return false;
  // Use the original buffered payload. A retry cannot replace the fixed snapshot.
  receipt.ack = { transferId, targetRunId, ok: true, stage: 'queued' };
  return true;
}

export function takeComposerTransfersFromStore(
  store: ComposerTransferStore,
  targetRunId: string,
): TaskComposerTransferEnvelope[] {
  if (!targetRunId) return [];
  const matches = store.pending.filter((item): item is TaskComposerTransferEnvelope => item.targetScope === 'task' && item.targetRunId === targetRunId);
  store.pending = store.pending.filter((item) => item.targetRunId !== targetRunId);
  return matches;
}

function browserTransferStore(): ComposerTransferStore {
  const target = window as ComposerTransferWindow;
  target.__yunbaoComposerTransferStore ??= createComposerTransferStore();
  return target.__yunbaoComposerTransferStore;
}

export function notifyComposerTransfers(targetRunId: string): void {
  window.dispatchEvent(new CustomEvent(COMPOSER_TRANSFER_EVENT, { detail: { targetRunId } }));
}

export function queueComposerTransfer(envelope: ComposerTransferEnvelope, replyToNotes = false, notify = true): boolean {
  const accepted = queueComposerTransferInStore(browserTransferStore(), envelope, replyToNotes);
  if (accepted && notify && envelope.targetScope === 'task') notifyComposerTransfers(envelope.targetRunId);
  return accepted;
}

export function failComposerTransfer(transferId: string, targetRunId: string | null, error: string, notify = false): ComposerTransferAck | undefined {
  const store = browserTransferStore();
  const ack = failComposerTransferInStore(store, transferId, targetRunId, error);
  if (notify && ack && store.receipts.get(transferId)?.replyToNotes) {
    void dispatchComposerTransferAck(ack).catch(error => {
      console.warn('[Yunbao] composer attachment rejection ACK failed:', error);
    });
  }
  return ack;
}

export function retryComposerTransfer(transferId: string, targetRunId: string | null): boolean {
  return retryComposerTransferInStore(browserTransferStore(), transferId, targetRunId);
}

export function composerTransferAck(transferId: string, targetRunId: string | null): ComposerTransferAck | undefined {
  return composerTransferAckFromStore(browserTransferStore(), transferId, targetRunId);
}

/** Called after the original Composer or authoring editor mounts the material, not when queued. */
export function markComposerTransferAttached(transferId: string, targetRunId: string | null): void {
  const store = browserTransferStore();
  if (!markComposerTransferAttachedInStore(store, transferId, targetRunId)) return;
  const receipt = store.receipts.get(transferId)!;
  if (receipt.replyToNotes) {
    void dispatchComposerTransferAck(receipt.ack).catch(error => {
      console.warn('[Yunbao] composer attachment ACK failed:', error);
    });
  }
}

export function takeComposerTransfers(targetRunId: string): TaskComposerTransferEnvelope[] {
  return takeComposerTransfersFromStore(browserTransferStore(), targetRunId);
}

export function pendingComposerTransfer(transferId: string, targetRunId: string | null): ComposerTransferEnvelope | undefined {
  return browserTransferStore().pending.find(item => item.transferId === transferId && item.targetRunId === targetRunId);
}

function createTransferId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `transfer-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function createTaskNoteTransfer(input: { sourceRunId?: string; targetRunId: string; material: TaskNoteMaterial }): Extract<ComposerTransferEnvelope, { kind: 'task_note_selection' }> {
  return { transferId: createTransferId(), kind: 'task_note_selection', sourceScope: 'task', targetScope: 'task', sourceRunId: input.sourceRunId, targetRunId: input.targetRunId, createdAt: new Date().toISOString(), payload: structuredClone(input.material) };
}

export function createMessageQuoteTransfer(input: {
  sourceRunId: string;
  sourceTitle?: string;
  targetRunId: string;
  text: string;
}): Extract<ComposerTransferEnvelope, { kind: 'message_quote' }> {
  return {
    transferId: createTransferId(),
    kind: 'message_quote',
    sourceScope: 'task',
    targetScope: 'task',
    sourceRunId: input.sourceRunId,
    targetRunId: input.targetRunId,
    createdAt: new Date().toISOString(),
    payload: {
      kind: 'message_quote',
      text: input.text,
      sourceTitle: input.sourceTitle,
    },
  };
}

export function createNoteSnapshotTransfer(input: {
  sourceRunId?: string;
  targetRunId: string;
  note: {
    id: string;
    name: string;
    path: string;
    content: string;
  };
}): Extract<ComposerTransferEnvelope, { kind: 'note_snapshot' }> {
  return {
    transferId: createTransferId(),
    kind: 'note_snapshot',
    sourceScope: 'note_companion',
    targetScope: 'task',
    sourceRunId: input.sourceRunId,
    targetRunId: input.targetRunId,
    createdAt: new Date().toISOString(),
    payload: {
      kind: 'note_snapshot',
      ...input.note,
    },
  };
}

export function createNoteSelectionTransfer(input: { sourceRunId?: string; selection: ExpertNoteSelection }): Extract<ComposerTransferEnvelope, { kind: 'note_selection' }> {
  return { transferId: createTransferId(), kind: 'note_selection', sourceScope: 'note_companion',
    targetScope: 'expert_authoring', targetRunId: null, sourceRunId: input.sourceRunId,
    createdAt: new Date().toISOString(), payload: structuredClone(input.selection) };
}

function createDefaultComposerTransferTransport(): ComposerTransferTransport {
  return {
    emit: async (target, event, payload) => {
      if (isTauri()) {
        const { emitTo } = await import('@tauri-apps/api/event');
        await emitTo(target === 'main' ? 'main' : 'yunbao-notes', event, payload);
        return;
      }
      if (typeof BroadcastChannel !== 'undefined') {
        const channel = new BroadcastChannel(COMPOSER_TRANSFER_BROADCAST_CHANNEL);
        channel.postMessage({ target, event, payload });
        channel.close();
        return;
      }
      window.dispatchEvent(new CustomEvent(event, { detail: payload }));
    },
  };
}

export async function dispatchComposerTransferToMain(
  envelope: ComposerTransferEnvelope,
  transport: ComposerTransferTransport = createDefaultComposerTransferTransport(),
): Promise<void> {
  if (!isValidComposerTransferEnvelope(envelope)) {
    throw new Error('无效的跨会话投递内容');
  }
  await transport.emit('main', COMPOSER_TRANSFER_WINDOW_EVENT, envelope);
}

export async function dispatchComposerTransferAck(
  ack: ComposerTransferAck,
  transport: ComposerTransferTransport = createDefaultComposerTransferTransport(),
): Promise<void> {
  await transport.emit('notes', COMPOSER_TRANSFER_ACK_EVENT, ack);
}

export async function listenForComposerTransferEvent<T>(
  target: 'main' | 'notes',
  event: string,
  handler: (payload: T) => void,
): Promise<() => void> {
  if (isTauri()) {
    const { listen } = await import('@tauri-apps/api/event');
    return listen<T>(event, (incoming) => handler(incoming.payload));
  }
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel(COMPOSER_TRANSFER_BROADCAST_CHANNEL);
    const onMessage = (incoming: MessageEvent<{
      target?: string;
      event?: string;
      payload?: T;
    }>) => {
      if (
        incoming.data?.target === target
        && incoming.data?.event === event
        && incoming.data.payload
      ) {
        handler(incoming.data.payload);
      }
    };
    channel.addEventListener('message', onMessage);
    return () => {
      channel.removeEventListener('message', onMessage);
      channel.close();
    };
  }
  const onCustomEvent = (incoming: Event) => {
    handler((incoming as CustomEvent<T>).detail);
  };
  window.addEventListener(event, onCustomEvent);
  return () => window.removeEventListener(event, onCustomEvent);
}

export function formatComposerMessageQuotes(
  quotes: readonly { sourceRunId?: string; sourceTitle?: string; text: string }[],
  prompt = '',
): string {
  if (quotes.length === 0) return prompt;
  const entries = quotes.flatMap((quote, index) => {
    const sourceRunId = quote.sourceRunId?.trim();
    return [
      `${index + 1}. 来源：${quote.sourceTitle?.trim() || '另一段对话'}`,
      ...(sourceRunId ? [`来源会话ID：${sourceRunId}`] : []),
      quote.text.trim(),
    ];
  });
  return [
    `${COMPOSER_MESSAGE_QUOTE_START} ${quotes.length} 条`,
    ...entries,
    COMPOSER_MESSAGE_QUOTE_END,
    prompt.trim(),
  ].filter(Boolean).join('\n\n');
}

export function splitComposerMessageQuotes(text: string): {
  visibleText: string;
  quoteCount: number;
  sourceTitles: string[];
} {
  if (!text.startsWith(COMPOSER_MESSAGE_QUOTE_START)) {
    return { visibleText: text, quoteCount: 0, sourceTitles: [] };
  }
  const endIndex = text.indexOf(COMPOSER_MESSAGE_QUOTE_END);
  if (endIndex < 0) {
    return { visibleText: text, quoteCount: 0, sourceTitles: [] };
  }
  const firstLineEnd = text.indexOf('\n');
  const countText = text.slice(
    COMPOSER_MESSAGE_QUOTE_START.length,
    firstLineEnd < 0 ? undefined : firstLineEnd,
  );
  const contextText = text.slice(
    firstLineEnd < 0 ? COMPOSER_MESSAGE_QUOTE_START.length : firstLineEnd + 1,
    endIndex,
  );
  const sourceTitles = Array.from(
    contextText.matchAll(/^\d+\.\s+来源：(.*)$/gmu),
    (match) => match[1].trim(),
  ).filter(Boolean);
  const parsedCount = Number.parseInt(countText, 10);
  return {
    visibleText: text.slice(endIndex + COMPOSER_MESSAGE_QUOTE_END.length).trimStart(),
    quoteCount: Number.isFinite(parsedCount) ? parsedCount : sourceTitles.length,
    sourceTitles,
  };
}

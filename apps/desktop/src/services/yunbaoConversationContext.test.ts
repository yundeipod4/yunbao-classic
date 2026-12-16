import { readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import {
  PENDING_CONTINUATION_STORAGE_KEY,
  PENDING_HANDOFF_SUMMARY_STORAGE_KEY,
  sendYunbaoConversationMessage,
  setPendingConversationContinuation,
  setPendingConversationHandoffSummary,
  type YunbaoConversationContextStorage,
} from './yunbaoConversationContext';
import type { YunbaoRuntimeCommands } from './yunbaoRuntimePort';
import type { TaskNoteMaterial } from '../types';

function memoryStorage(initial: Record<string, string> = {}): YunbaoConversationContextStorage {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  };
}

function commandsWithSend(
  sendChatMessage: YunbaoRuntimeCommands['sendChatMessage'],
): YunbaoRuntimeCommands {
  return { sendChatMessage } as YunbaoRuntimeCommands;
}

describe('Yunbao conversation product context boundary', () => {
  it('only consumes a confirmed handoff in its receiving task, including after a reload', async () => {
    const storage = memoryStorage();
    setPendingConversationHandoffSummary('fixed package', storage, { runId: 'target', sourceRunId: 'source' });
    const saved = storage.getItem(PENDING_HANDOFF_SUMMARY_STORAGE_KEY);
    const send = vi.fn(async () => 'sent');
    await sendYunbaoConversationMessage(commandsWithSend(send), { text: 'unrelated' }, storage, 'other');
    expect(send).toHaveBeenLastCalledWith({ text: 'unrelated' });
    expect(storage.getItem(PENDING_HANDOFF_SUMMARY_STORAGE_KEY)).toBe(saved);
    await sendYunbaoConversationMessage(commandsWithSend(send), { text: 'continue' }, storage, 'target');
    expect(send).toHaveBeenLastCalledWith({ text: 'continue', productContext: { continuationRunId: 'source', handoffSummary: 'fixed package' } });
    expect(storage.getItem(PENDING_HANDOFF_SUMMARY_STORAGE_KEY)).toBeNull();
  });
  it('keeps selected materials on send failure without mixing them into user text or stored context', async () => {
    const material: TaskNoteMaterial = { kind: 'experience', experience: {
      selection_id: 'one', context: { kind: 'collection', artifact_id: 'saved' },
      text: '旧的同意', sources: [], origin: 'user_selection',
    } };
    const request = { text: '只核对', productContext: { taskNoteMaterials: [material] } };
    const before = structuredClone(request);
    const storage = memoryStorage();
    setPendingConversationContinuation('source', storage);
    const send = vi.fn(async () => { throw new Error('offline'); });
    await expect(sendYunbaoConversationMessage(commandsWithSend(send), request, storage)).rejects.toThrow('offline');
    expect(request).toEqual(before);
    expect(send).toHaveBeenCalledWith({ ...request, productContext: { ...request.productContext, continuationRunId: 'source' } });
    expect(storage.getItem(PENDING_CONTINUATION_STORAGE_KEY)).toBe('source');
  });
  it('passes product context through the neutral request and consumes one-shot values after success', async () => {
    const storage = memoryStorage({ ctyun_scenario: 'research' });
    setPendingConversationContinuation('run-source', storage);
    setPendingConversationHandoffSummary('verified handoff', storage);
    const sendChatMessage = vi.fn(async () => 'message-1');

    await expect(sendYunbaoConversationMessage(
      commandsWithSend(sendChatMessage),
      { text: 'continue' },
      storage,
    )).resolves.toBe('message-1');

    expect(sendChatMessage).toHaveBeenCalledWith({
      text: 'continue',
      productContext: {
        scenarioId: 'research',
        continuationRunId: 'run-source',
        handoffSummary: 'verified handoff',
      },
    });
    expect(storage.getItem('ctyun_scenario')).toBe('research');
    expect(storage.getItem(PENDING_CONTINUATION_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(PENDING_HANDOFF_SUMMARY_STORAGE_KEY)).toBeNull();
  });

  it('preserves one-shot context when the Runtime rejects the send', async () => {
    const storage = memoryStorage();
    setPendingConversationContinuation('run-source', storage);
    setPendingConversationHandoffSummary('verified handoff', storage);
    const error = new Error('transport unavailable');

    await expect(sendYunbaoConversationMessage(
      commandsWithSend(vi.fn(async () => { throw error; })),
      { text: 'continue' },
      storage,
    )).rejects.toBe(error);

    expect(storage.getItem(PENDING_CONTINUATION_STORAGE_KEY)).toBe('run-source');
    expect(storage.getItem(PENDING_HANDOFF_SUMMARY_STORAGE_KEY)).toBe('verified handoff');
  });

  it('does not clear a newer context selected while an earlier send is in flight', async () => {
    const storage = memoryStorage();
    setPendingConversationContinuation('run-old', storage);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const send = sendYunbaoConversationMessage(
      commandsWithSend(vi.fn(async () => { await pending; return 'message-1'; })),
      { text: 'continue' },
      storage,
    );

    setPendingConversationContinuation('run-new', storage);
    release();
    await send;

    expect(storage.getItem(PENDING_CONTINUATION_STORAGE_KEY)).toBe('run-new');
  });

  it('keeps product storage out of the Clutch store and maps it only in the driver', () => {
    const clutchState = readFileSync(new URL('./clutchState.ts', import.meta.url), 'utf8');
    const driver = readFileSync(new URL('./clutchYunbaoRuntimePort.ts', import.meta.url), 'utf8');

    expect(clutchState).not.toMatch(/ctyun_scenario|ctyun_continue_from|ctyun_handoff_summary/u);
    expect(driver).toContain('request.productContext');
    expect(driver).toContain('continuationRunId');
    expect(driver).toContain('handoffSummary');
  });
});

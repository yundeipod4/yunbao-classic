import { afterEach, describe, expect, it, vi } from 'vitest';
const nativeEvents=vi.hoisted(()=>({listen:vi.fn(),emitTo:vi.fn()}));
vi.mock('@tauri-apps/api/event',()=>nativeEvents);

import {
  createNoteSelectionTransfer,
  createTaskNoteTransfer,
  createComposerTransferStore,
  dispatchComposerTransferAck,
  dispatchComposerTransferToMain,
  formatComposerMessageQuotes,
  listenForComposerTransferEvent,
  queueComposerTransferInStore,
  composerTransferAckFromStore,
  markComposerTransferAttachedInStore,
  failComposerTransferInStore,
  retryComposerTransferInStore,
  splitComposerMessageQuotes,
  takeComposerTransfersFromStore,
  type ComposerTransferEnvelope,
  type ComposerTransferTransport,
} from './composerTransfer';
import fixture from '../../../../packages/shared-types/fixtures/task-notes.json';
import experienceExample from '../../../../packages/shared-types/fixtures/task-note-experience.json';
import type { TaskNoteExperienceContent, TaskNoteMaterial, TaskNotesDocument } from '@yunbao/workstation-shared-types';
import { captureTaskNoteExperienceUse, captureTaskNoteSelection, checkTaskNoteMaterialSize, taskNoteExperienceText, taskNoteCollectRequest, taskNoteMaterialAttachment, taskNoteTargetUnavailable, taskNoteMaterialSourceStatus } from './taskNoteMaterial';

it('routes fixed note selections to authoring without a fake task or consuming them in a chat', () => {
  const envelope = { transferId: 'note-authoring', kind: 'note_selection', sourceScope: 'note_companion',
    targetScope: 'expert_authoring', targetRunId: null, createdAt: '2026-10-10T01:00:00Z',
    payload: { kind: 'note_selection', id: 'fixed-note', name: '规则', path: '/notes/rules.md', content: '只选这一段', from: 3, to: 9, captured_at: '2026-10-10T01:00:00Z' },
  } satisfies ComposerTransferEnvelope;
  const store = createComposerTransferStore();
  expect(queueComposerTransferInStore(store, envelope, true)).toBe(true);
  expect(queueComposerTransferInStore(store, envelope, true)).toBe(false);
  expect(takeComposerTransfersFromStore(store, 'task')).toEqual([]);
  expect(store.pending).toEqual([envelope]);
  expect(markComposerTransferAttachedInStore(store, envelope.transferId, 'another-task')).toBe(false);
  expect(failComposerTransferInStore(store, envelope.transferId, null, '创建器正在使用')).toMatchObject({ ok: false, stage: 'queued' });
  const changed = { ...envelope, retry: true, payload: { ...envelope.payload, content: '不得用重试替换原选文' } };
  expect(queueComposerTransferInStore(store, changed, true)).toBe(false);
  expect(retryComposerTransferInStore(store, envelope.transferId, null)).toBe(true);
  expect(store.pending).toEqual([envelope]);
  expect(markComposerTransferAttachedInStore(store, envelope.transferId, null)).toBe(true);
  expect(store.pending).toEqual([]);
  expect(composerTransferAckFromStore(store, envelope.transferId, null)).toMatchObject({ ok: true, stage: 'attached', targetRunId: null });
  expect(retryComposerTransferInStore(store, envelope.transferId, null)).toBe(false);
  expect(queueComposerTransferInStore(store, changed, true)).toBe(false);
  expect(failComposerTransferInStore(store, envelope.transferId, null, '迟到失败')).toMatchObject({ ok: true, stage: 'attached' });
});

it('copies selected note text at capture and rejects invalid authoring destinations', () => {
  const selection = { kind: 'note_selection' as const, id: 'selection', name: '业务判断', path: '/notes/rules.md',
    content: '只捕获本段', from: 0, to: 5, captured_at: '2026-10-10T01:00:00Z' };
  const envelope = createNoteSelectionTransfer({ selection });
  selection.content = '后来编辑了原材料';
  expect(envelope.payload.content).toBe('只捕获本段');
  for (const bad of [
    { ...envelope, targetRunId: 'fake-run' },
    { ...envelope, targetScope: 'task' },
    { ...envelope, payload: { ...envelope.payload, from: 5, to: 5 } },
    { ...envelope, payload: { ...envelope.payload, content: ' ' } },
  ]) {
    const store = createComposerTransferStore();
    expect(queueComposerTransferInStore(store, bad as ComposerTransferEnvelope)).toBe(false);
    expect(store.pending).toEqual([]);
    expect(store.receipts.size).toBe(0);
  }
});

describe('task record selection into the existing composer', () => {
  it('freezes reference and concrete-output purposes through the original transfer without changing a saved revision', () => {
    const content = experienceExample.content as TaskNoteExperienceContent;
    const source: TaskNoteMaterial = { kind: 'experience', experience: { content: structuredClone(content), text: taskNoteExperienceText(content), origin: 'user_selection',
      sources: [], selection_id: 'saved-original', context: { kind: 'live', run_id: 'source-run', document_id: 'source-record', revision: 7 },
      reference: { run_id: 'source-run', document_id: 'source-record', experience_id: 'kept', revision: 7 } } };
    const original = structuredClone(source);
    const reference = captureTaskNoteExperienceUse(source, 'reference');
    const make = captureTaskNoteExperienceUse(source, 'make');
    expect(source).toEqual(original);
    expect(reference.experience.selection_id).not.toBe(source.experience.selection_id);
    expect(make.experience.selection_id).not.toBe(reference.experience.selection_id);
    expect(make.experience.reference).toEqual(source.experience.reference);
    expect(make.use.text).toContain('制作检查清单');
    expect(reference.use.text).toContain('不要把原任务的结果当作本次验证');
    const store = createComposerTransferStore();
    const transfer = createTaskNoteTransfer({ sourceRunId: 'source-run', targetRunId: 'explicit-target', material: make });
    expect(queueComposerTransferInStore(store, transfer)).toBe(true);
    expect(takeComposerTransfersFromStore(store, 'other-target')).toEqual([]);
    const queued = takeComposerTransfersFromStore(store, 'explicit-target')[0];
    expect(queued).toEqual(transfer);
    expect(taskNoteMaterialAttachment(make).taskNoteMaterial).toEqual(make);
    expect(taskNoteCollectRequest(make)).not.toHaveProperty('use');
    expect(taskNoteCollectRequest(make)).toMatchObject({ experience: { text: source.experience.text, reference: source.experience.reference } });
    const fixed = structuredClone(make);
    source.experience.content!.body = '来源后来发生了变化';
    expect(make).toEqual(fixed);
    expect(() => checkTaskNoteMaterialSize([make, { ...make, use: { ...make.use, text: '另一用法' } }])).toThrow('冲突');
  });
  it('checks original record identity and selected revisions without replacing fixed material or verifying raw evidence', () => {
    const document = structuredClone(fixture.document) as TaskNotesDocument;
    const entry = document.entries[0];
    const material = captureTaskNoteSelection(document, { [entry.id]: entry.updated_revision });
    const fixed = structuredClone(material);
    expect(taskNoteMaterialSourceStatus(material, document)).toContain('所选事项修订一致');
    expect(taskNoteMaterialSourceStatus(material, { ...document, revision: document.revision + 1 })).toContain('所选事项修订一致');
    expect(taskNoteMaterialSourceStatus(material, null)).toContain('来源记录已不存在');
    expect(taskNoteMaterialSourceStatus(material, { ...document, id: 'replacement' })).toContain('已被替换');
    expect(taskNoteMaterialSourceStatus(material, { ...document, entries: [] })).toContain('所选事项已缺失');
    expect(taskNoteMaterialSourceStatus(material, { ...document, entries: [{ ...entry, updated_revision: entry.updated_revision + 1 }] })).toContain('所选事项已变化');
    expect(material).toEqual(fixed);
  });
  it('rejects unavailable targets without treating active ordinary tasks as unavailable', () => {
    const session = { run_id: 'target', workflow_id: '', status: 'running', started_at: '2026-09-10' };
    expect(taskNoteTargetUnavailable(session)).toBeNull();
    expect(taskNoteTargetUnavailable(undefined)).toContain('删除');
    expect(taskNoteTargetUnavailable({ ...session, frozen: true })).toContain('冻结');
    expect(taskNoteTargetUnavailable({ ...session, archived: true })).toContain('归档');
    expect(taskNoteTargetUnavailable({ ...session, workflow_id: 'sop' })).toContain('工作流');
    for (const status of ['refining', 'passed', 'failed']) {
      expect(taskNoteTargetUnavailable({ ...session, workflow_id: 'sop', status })).toBeNull();
    }
    for (const status of ['awaiting_human', 'idle']) {
      expect(taskNoteTargetUnavailable({ ...session, workflow_id: 'sop', status })).toContain('工作流');
    }
    expect(taskNoteTargetUnavailable({ ...session, conversation_scope: 'note_companion' })).toContain('笔记陪写');
    expect(taskNoteTargetUnavailable({ ...session, is_notes: true })).toContain('笔记陪写');
  });
  it('preflights the existing Unicode/count limits without truncating or confusing object key order', () => {
    const material = { kind: 'experience' as const, experience: { selection_id: 'one', context: { kind: 'collection' as const, artifact_id: 'saved' }, text: '😀'.repeat(40000), sources: [], origin: 'user_selection' as const } };
    expect(() => checkTaskNoteMaterialSize([material, { experience: material.experience, kind: 'experience' }])).not.toThrow();
    expect(() => checkTaskNoteMaterialSize([{ ...material, experience: { ...material.experience, text: material.experience.text + 'x' } }])).toThrow('40,000');
    expect(() => checkTaskNoteMaterialSize([material, { ...material, experience: { ...material.experience, text: 'changed' } }])).toThrow('冲突');
    expect(() => checkTaskNoteMaterialSize(Array.from({ length: 51 }, (_, i) => ({ ...material, experience: { ...material.experience, selection_id: String(i), text: 'x' } })))).toThrow('50');
  });
  it('captures only selected revisions and retains immutable evidence and source', () => {
    const document = structuredClone(fixture.document) as TaskNotesDocument;
    const entry = document.entries[0];
    const material = captureTaskNoteSelection(document, { [entry.id]: entry.updated_revision });
    expect(material.selection.entries).toEqual([entry]);
    expect(material.selection.source).toEqual({ kind: 'live', run_id: document.run_id, document_id: document.id, revision: document.revision });
    document.entries[0].title = 'later source update';
    expect(material.selection.entries[0].title).not.toBe('later source update');
    expect(() => captureTaskNoteSelection(document, { missing: 1 })).toThrow();
    expect(() => captureTaskNoteSelection(document, { [entry.id]: -1 })).toThrow();
  });
  it('uses the original targeted transfer and keeps payload separate from text/file markers', () => {
    const document = fixture.document as TaskNotesDocument;
    const entry = document.entries[0];
    const material = captureTaskNoteSelection(document, { [entry.id]: entry.updated_revision });
    const envelope = createTaskNoteTransfer({ sourceRunId: document.run_id, targetRunId: 'target', material });
    const store = createComposerTransferStore();
    expect(queueComposerTransferInStore(store, envelope)).toBe(true);
    expect(queueComposerTransferInStore(store, envelope)).toBe(false);
    expect(takeComposerTransfersFromStore(store, 'other')).toEqual([]);
    expect(takeComposerTransfersFromStore(store, 'target')).toEqual([envelope]);
    const attachment = taskNoteMaterialAttachment(material);
    expect(attachment.kind).toBe('task-record');
    expect(attachment.taskNoteMaterial).toEqual(material);
    expect(attachment.path).toBeUndefined();
    expect(attachment.content).toBeUndefined();
  });
});

describe('composer transfer host transport', () => {
  afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks();});
  it('uses browser transport with a partial internal bridge and native events only in Tauri', async () => {
    const close=vi.fn(), postMessage=vi.fn(), addEventListener=vi.fn(), removeEventListener=vi.fn();
    vi.stubGlobal('window',{__TAURI_INTERNALS__:{}});
    vi.stubGlobal('isTauri',false);
    vi.stubGlobal('BroadcastChannel',class {close=close;postMessage=postMessage;addEventListener=addEventListener;removeEventListener=removeEventListener;});
    const unlisten=await listenForComposerTransferEvent('main','transfer',vi.fn());
    expect(addEventListener).toHaveBeenCalledOnce();
    unlisten();expect(close).toHaveBeenCalledOnce();
    await dispatchComposerTransferAck({transferId:'one',ok:true,targetRunId:'run'});
    expect(postMessage).toHaveBeenCalledOnce();
    expect(nativeEvents.listen).not.toHaveBeenCalled();
    expect(nativeEvents.emitTo).not.toHaveBeenCalled();
    vi.stubGlobal('isTauri',true);
    nativeEvents.listen.mockResolvedValueOnce(close);
    await listenForComposerTransferEvent('main','transfer',vi.fn());
    await dispatchComposerTransferAck({transferId:'two',ok:true,targetRunId:'run'});
    expect(nativeEvents.listen).toHaveBeenCalledOnce();
    expect(nativeEvents.emitTo).toHaveBeenCalledOnce();
    expect(postMessage).toHaveBeenCalledOnce();
  });
});

function messageTransfer(
  transferId: string,
  targetRunId: string,
): Extract<ComposerTransferEnvelope, { kind: 'message_quote' }> {
  return {
    transferId,
    kind: 'message_quote',
    sourceScope: 'task',
    targetScope: 'task',
    sourceRunId: 'source',
    targetRunId,
    createdAt: '2026-07-30T00:00:00.000Z',
    payload: {
      kind: 'message_quote',
      text: '来自源会话的内容',
      sourceTitle: '源会话',
    },
  };
}

describe('composer transfer store', () => {
  it('remembers rejection before buffering and admits only an explicit retry for the same target', () => {
    const store = createComposerTransferStore();
    const envelope = messageTransfer('rejected', 'target-a');
    expect(failComposerTransferInStore(store,'rejected','target-a','目标不可用')).toMatchObject({ok:false,error:'目标不可用'});
    expect(composerTransferAckFromStore(store,'rejected','target-a')?.ok).toBe(false);
    expect(queueComposerTransferInStore(store,envelope,true)).toBe(false);
    expect(queueComposerTransferInStore(store,{...envelope,targetRunId:'target-b',retry:true},true)).toBe(false);
    expect(queueComposerTransferInStore(store,{...envelope,retry:true},true)).toBe(true);
    expect(store.pending).toHaveLength(1);
  });
  it('retains the fixed pending envelope after failure and retries its identity without duplicating or regressing attached', () => {
    const store = createComposerTransferStore();
    const envelope = messageTransfer('retry', 'target-a');
    queueComposerTransferInStore(store,envelope,true);
    expect(failComposerTransferInStore(store,'retry','target-a','读取失败')).toMatchObject({ok:false,stage:'queued',error:'读取失败'});
    expect(retryComposerTransferInStore(store,'retry','target-b')).toBe(false);
    expect(retryComposerTransferInStore(store,'retry','target-a')).toBe(true);
    expect(store.pending).toEqual([envelope]);
    expect(composerTransferAckFromStore(store,'retry','target-a')).toMatchObject({ok:true,stage:'queued'});
    expect(composerTransferAckFromStore(store,'retry','target-a')?.error).toBeUndefined();
    takeComposerTransfersFromStore(store,'target-a');
    expect(retryComposerTransferInStore(store,'retry','target-a')).toBe(false);
    markComposerTransferAttachedInStore(store,'retry','target-a');
    expect(failComposerTransferInStore(store,'retry','target-a','迟到失败')).toMatchObject({ok:true,stage:'attached'});
    expect(retryComposerTransferInStore(store,'retry','target-a')).toBe(false);
  });
  it('acknowledges queued and attached separately, and replays the same receipt without requeueing', () => {
    const store = createComposerTransferStore();
    const envelope = messageTransfer('receipt', 'target-a');
    queueComposerTransferInStore(store, envelope);
    expect(composerTransferAckFromStore(store, 'receipt', 'target-a')).toMatchObject({ok:true,stage:'queued'});
    takeComposerTransfersFromStore(store, 'target-a');
    expect(composerTransferAckFromStore(store, 'receipt', 'target-a')?.stage).toBe('queued');
    expect(markComposerTransferAttachedInStore(store, 'receipt', 'target-b')).toBe(false);
    expect(markComposerTransferAttachedInStore(store, 'missing', 'target-a')).toBe(false);
    expect(markComposerTransferAttachedInStore(store, 'receipt', 'target-a')).toBe(true);
    expect(queueComposerTransferInStore(store, envelope)).toBe(false);
    expect(composerTransferAckFromStore(store, 'receipt', 'target-a')).toMatchObject({ok:true,stage:'attached'});
    expect(composerTransferAckFromStore(store, 'receipt', 'target-b')).toBeUndefined();
    expect(markComposerTransferAttachedInStore(store, 'receipt', 'target-a')).toBe(false);
    expect(store.pending).toEqual([]);
  });
  it('delivers an envelope only to its declared target run', () => {
    const store = createComposerTransferStore();
    expect(queueComposerTransferInStore(store, messageTransfer('one', 'target-a'))).toBe(true);

    expect(takeComposerTransfersFromStore(store, 'target-b')).toEqual([]);
    expect(takeComposerTransfersFromStore(store, 'target-a')).toHaveLength(1);
    expect(takeComposerTransfersFromStore(store, 'target-a')).toEqual([]);
  });

  it('keeps transfers for other targets when one target consumes its queue', () => {
    const store = createComposerTransferStore();
    queueComposerTransferInStore(store, messageTransfer('one', 'target-a'));
    queueComposerTransferInStore(store, messageTransfer('two', 'target-b'));

    expect(takeComposerTransfersFromStore(store, 'target-a').map((item) => item.transferId))
      .toEqual(['one']);
    expect(takeComposerTransfersFromStore(store, 'target-b').map((item) => item.transferId))
      .toEqual(['two']);
  });

  it('deduplicates a transfer id even after the first envelope was consumed', () => {
    const store = createComposerTransferStore();
    const envelope = messageTransfer('stable-id', 'target-a');
    expect(queueComposerTransferInStore(store, envelope)).toBe(true);
    expect(takeComposerTransfersFromStore(store, 'target-a')).toHaveLength(1);
    expect(queueComposerTransferInStore(store, envelope)).toBe(false);
    expect(takeComposerTransfersFromStore(store, 'target-a')).toEqual([]);
  });

  it('accepts note snapshots targeting a task conversation', () => {
    const store = createComposerTransferStore();
    const envelope: ComposerTransferEnvelope = {
      transferId: 'note-one',
      kind: 'note_snapshot',
      sourceScope: 'note_companion',
      targetScope: 'task',
      sourceRunId: 'note-run',
      targetRunId: 'task-run',
      createdAt: '2026-07-30T00:00:00.000Z',
      payload: {
        kind: 'note_snapshot',
        id: 'note-id',
        name: '方案.md',
        path: '/tmp/方案.md',
        content: '# 方案',
      },
    };

    expect(queueComposerTransferInStore(store, envelope)).toBe(true);
    expect(takeComposerTransfersFromStore(store, 'task-run')).toEqual([envelope]);
  });

  it('rejects malformed or note-companion targets at runtime', () => {
    const store = createComposerTransferStore();
    const invalidTarget = {
      ...messageTransfer('invalid-target', 'note-run'),
      targetScope: 'note_companion',
    } as unknown as ComposerTransferEnvelope;
    const mismatchedPayload = {
      ...messageTransfer('mismatch', 'task-run'),
      payload: {
        kind: 'note_snapshot',
        id: 'note-id',
        name: '方案.md',
        path: '/tmp/方案.md',
        content: '# 方案',
      },
    } as unknown as ComposerTransferEnvelope;

    expect(queueComposerTransferInStore(store, invalidTarget)).toBe(false);
    expect(queueComposerTransferInStore(store, mismatchedPayload)).toBe(false);
    expect(store.pending).toEqual([]);
  });

  it('serializes message quotes as explicit current-turn context', () => {
    const formatted = formatComposerMessageQuotes(
      [{
        sourceRunId: 'source-run',
        sourceTitle: '源任务',
        text: '需要带到目标的结论',
      }],
      '请继续分析',
    );
    expect(formatted).toBe([
      '【云宝跨对话引用】 1 条',
      '1. 来源：源任务',
      '来源会话ID：source-run',
      '需要带到目标的结论',
      '【/云宝跨对话引用】',
      '请继续分析',
    ].join('\n\n'));
    expect(splitComposerMessageQuotes(formatted)).toEqual({
      visibleText: '请继续分析',
      quoteCount: 1,
      sourceTitles: ['源任务'],
    });
  });

  it('sends a valid note snapshot to the main window and returns an ACK', async () => {
    const calls: Array<{ target: 'main' | 'notes'; event: string; payload: unknown }> = [];
    const transport: ComposerTransferTransport = {
      emit: async (target, event, payload) => {
        calls.push({ target, event, payload });
      },
    };
    const envelope: ComposerTransferEnvelope = {
      transferId: 'note-cross-window',
      kind: 'note_snapshot',
      sourceScope: 'note_companion',
      targetScope: 'task',
      sourceRunId: 'note-run',
      targetRunId: 'task-run',
      createdAt: '2026-07-30T00:00:00.000Z',
      payload: {
        kind: 'note_snapshot',
        id: 'note-id',
        name: '方案.md',
        path: '/tmp/方案.md',
        content: '# 方案',
      },
    };

    await dispatchComposerTransferToMain(envelope, transport);
    await dispatchComposerTransferAck({
      transferId: envelope.transferId,
      ok: true,
      targetRunId: envelope.targetRunId,
      targetTitle: '目标任务',
    }, transport);

    expect(calls).toEqual([
      {
        target: 'main',
        event: 'yunbao:composer-transfer',
        payload: envelope,
      },
      {
        target: 'notes',
        event: 'yunbao:composer-transfer-ack',
        payload: {
          transferId: envelope.transferId,
          ok: true,
          targetRunId: envelope.targetRunId,
          targetTitle: '目标任务',
        },
      },
    ]);
  });
});

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let storage: Storage;
let page: EventTarget;
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  const values = new Map<string, string>();
  storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); },
    clear: () => values.clear(), key: index => [...values.keys()][index] ?? null,
    get length() { return values.size; },
  };
  page = new EventTarget();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', page);
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const reload = async () => { vi.resetModules(); return import('./composerDraft'); };

it('restores the original continuation and material IDs while keeping a changed unsent draft', async () => {
  const owner = await reload();
  const request = { requestId: crypto.randomUUID(), executionId: crypto.randomUUID(), prompt: '原要求',
    attachments: [{ id: crypto.randomUUID(), kind: 'file' as const, name: 'training.log', path: 'training.log' }] };
  owner.updateComposerDraft('research', draft => ({ ...draft, inputValue: '下一条修改稿', nativeContinuation: request,
    attachments: [{ id: 'picker-id', kind: 'file', name: 'new.log', path: 'new.log' }] }));
  const restored = (await reload()).readComposerDraft('research');
  expect(restored.nativeContinuation).toEqual(request);
  expect(restored.inputValue).toBe('下一条修改稿');
  expect(restored.attachments[0].name).toBe('new.log');
});

it('restores the complete research draft after pagehide, without sending anything', async () => {
  const owner = await reload();
  const attachment = { id: 'a', kind: 'file' as const, name: '依据.md', path: '/research/依据.md', content: '虚构材料' };
  owner.updateComposerDraft('research', draft => ({ ...draft, inputValue: '只核对材料', attachments: [attachment],
    expertId: 'researcher', responseMaxChars: 300, editSource: { text: '原文', sourceText: '准确来源' },
    transferCommits: [{ transferId: 'transfer', attachment }] }));
  page.dispatchEvent(new Event('pagehide'));
  const restored = (await reload()).readComposerDraft('research');
  expect(restored).toEqual(owner.readComposerDraft('research'));
  expect(restored.transferCommits![0].attachment).toBe(restored.attachments[0]);
});

it('debounces typing, flushes on switching, and immediately clears accepted text', async () => {
  const owner = await reload();
  const writes = vi.spyOn(storage, 'setItem');
  owner.updateComposerDraft('a', draft => ({ ...draft, inputValue: 'A' }));
  owner.updateComposerDraft('a', draft => ({ ...draft, inputValue: 'AB' }));
  expect(writes).not.toHaveBeenCalled();
  owner.updateComposerDraft('b', draft => ({ ...draft, inputValue: 'other' }));
  expect(writes).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(400);
  expect(writes).toHaveBeenCalledTimes(2);
  owner.updateComposerDraft('a', draft => ({ ...draft, inputValue: '' }));
  const restored = await reload();
  expect(restored.readComposerDraft('a').inputValue).toBe('');
  expect(restored.readComposerDraft('b').inputValue).toBe('other');
});

it('keeps explicit default, send identity and ABA revision across reload', async () => {
  const owner = await reload();
  owner.updateComposerDraft('a', draft => ({ ...draft, inputValue: 'same' }));
  const revision = owner.readComposerDraft('a').textRevision;
  owner.updateComposerDraft('a', draft => ({ ...draft, inputValue: '' }));
  owner.updateComposerDraft('a', draft => ({ ...draft, inputValue: 'same', expertId: null,
    inputAttempt: { key: 'request', id: 'original', delivery: 'steer', textRevision: revision } }));
  const restored = (await reload()).readComposerDraft('a');
  expect(restored.expertId).toBeNull();
  expect(restored.inputAttempt?.id).toBe('original');
  expect(restored.textRevision).not.toBe(restored.inputAttempt?.textRevision);
});

it('does not resurrect a deleted draft from a pending timer or an unread persisted entry', async () => {
  const owner = await reload();
  owner.updateComposerDraft('a', draft => ({ ...draft, inputValue: 'pending' }));
  owner.discardComposerDraft('a');
  await vi.advanceTimersByTimeAsync(500);
  expect((await reload()).readComposerDraft('a').inputValue).toBe('');
  owner.updateComposerDraft('b', draft => ({ ...draft, inputValue: 'saved' }));
  page.dispatchEvent(new Event('pagehide'));
  const restored = await reload();
  restored.discardComposerDraft('b');
  expect((await reload()).readComposerDraft('b').inputValue).toBe('');
});

it('keeps the in-memory draft and exposes a storage failure, clearing it after retry', async () => {
  const owner = await reload();
  const write = vi.spyOn(storage, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
  owner.updateComposerDraft('a', draft => ({ ...draft, inputValue: 'do not lose' }));
  await vi.advanceTimersByTimeAsync(400);
  expect(owner.readComposerDraft('a').inputValue).toBe('do not lose');
  expect(owner.readComposerDraftPersistenceError('a')).toContain('未保存');
  write.mockRestore();
  owner.flushComposerDraft();
  expect(owner.readComposerDraftPersistenceError('a')).toBeNull();
  expect((await reload()).readComposerDraft('a').inputValue).toBe('do not lose');
});

it('retains the unread original through typing, attachment changes, switching and another failed retry', async () => {
  const key = 'yunbao.composer-draft.research';
  const attachment = { id: 'a', name: '原日志', kind: 'file' as const };
  const added = { ...attachment, id: 'b', name: '新增日志' };
  const original = JSON.stringify({ inputValue: '先看两台机器', expertId: 'original',
    attachments: [attachment], inputAttempt: { key: 'first', id: 'sent', delivery: 'submit' } });
  storage.setItem(key, original);
  const owner = await reload();
  const read = vi.spyOn(storage, 'getItem').mockImplementation(() => { throw Error('temporarily unavailable'); });
  owner.updateComposerDraft('research', draft => ({ ...draft, inputValue: '只调整 B', attachments: [added] }));
  owner.retryComposerDraftPersistence('research');
  page.dispatchEvent(new Event('pagehide'));
  expect(owner.isComposerDraftUnread('research')).toBe(true);
  expect(owner.readComposerDraft('research').inputValue).toBe('只调整 B');
  read.mockRestore();
  owner.updateComposerDraft('other', draft => ({ ...draft, inputValue: '其他会话' }));
  expect(storage.getItem(key)).toBe(original);
  owner.retryComposerDraftPersistence('research');
  expect(owner.isComposerDraftUnread('research')).toBe(false);
  expect((await reload()).readComposerDraft('research')).toMatchObject({
    inputValue: '先看两台机器\n\n只调整 B', attachments: [attachment, added], expertId: 'original',
    inputAttempt: { id: 'sent' },
  });
});

it('reports malformed saved data without deleting it', async () => {
  const owner = await reload();
  owner.updateComposerDraft('a', draft => ({ ...draft, inputValue: 'saved' }));
  page.dispatchEvent(new Event('pagehide'));
  const key = storage.key(0)!;
  storage.setItem(key, '{');
  const restored = await reload();
  expect(restored.readComposerDraft('a').inputValue).toBe('');
  expect(restored.readComposerDraftPersistenceError('a')).toContain('无法读取');
  expect(storage.getItem(key)).toBe('{');
});

it('reconciles a reloaded team submission through its original source and clears only accepted materials', async () => {
  const owner = await reload();
  const team = { workspaceId: 'research', coordinator: { expertId: 'lead', modelId: 'deepseek' },
    members: [{ expertId: 'researcher', modelId: 'deepseek' }], instructions: '依据原始材料' };
  const attachment = { id: 'a', kind: 'file' as const, name: '依据.md', path: '/research/依据.md' };
  owner.updateComposerDraft('draft', draft => ({ ...draft, inputValue: '核对', attachments: [attachment], teamTask: team }));
  const submitted = owner.readComposerDraft('draft');
  const api = await import('./expertTeamTask');
  const request = api.createExpertTeamRequest(team, submitted.inputValue, submitted.attachments, []);
  owner.updateComposerDraft('draft', draft => ({ ...draft, teamSubmission: { state: 'submitting', request, submitted } }));
  const fresh = await reload();
  expect(fresh.readComposerDraft('draft').teamSubmission?.state).toBe('unknown');
  const added = { ...attachment, id: 'b', name: '后来新增.md' };
  fresh.updateComposerDraft('draft', draft => ({ ...draft, inputValue: '新补充', attachments: [...draft.attachments, added] }));
  const runId = `run_${request.request_id.replaceAll('-', '')}`;
  const fetch = vi.fn().mockResolvedValue(Response.json({ runId, missionId: 'original', scope: { kind: 'root' },
    acceptedUser: { messageId: request.request_id, text: request.prompt } }));
  vi.stubGlobal('fetch', fetch);
  await (await import('./expertTeamTask')).submitExpertTeamTask('draft', team, 'ignored', [], []);
  expect(fetch.mock.calls).toHaveLength(1);
  expect(fetch.mock.calls[0][1]?.method ?? 'GET').toBe('GET');
  expect(fresh.readComposerDraft('draft')).toMatchObject({ inputValue: '新补充', attachments: [added], teamSubmission: { state: 'accepted' } });
  expect((await reload()).readComposerDraft(runId).attachments).toEqual([added]);
});


it('restores an interrupted file read as a removable failure with the original draft text', async () => {
  const owner = await reload();
  owner.updateComposerDraft('incomplete', draft => ({ ...draft, inputValue: 'compare both',
    attachments: [{ id: 'A', name: 'one.png', kind: 'image', importState: 'reading' }] }));
  expect((await reload()).readComposerDraft('incomplete')).toMatchObject({
    inputValue: 'compare both', attachments: [{ id: 'A', name: 'one.png', importState: 'failed' }],
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('./sidecarUrl', () => ({ sidecarFetch: vi.fn(), sidecarHttpUrl: (path: string) => path }));
import { sidecarFetch } from './sidecarUrl';
import { deleteSessionTree } from './runApi';
import { readTaskNotesClearConfirmations, taskNotesClearDescription } from './taskNotesApi';

describe('existing deletion confirmation with task records', () => {
  it('warns that saved direction is removed even when there are no item rows', () => {
    expect(taskNotesClearDescription({ run: { document_id: 'doc', revision: 2, entry_count: 0, observation_count: 0 } })).toContain('主线');
    expect(taskNotesClearDescription({ run: { document_id: 'doc', revision: 2, entry_count: 0, observation_count: 0 } })).toContain('收藏不受影响');
  });
  beforeEach(() => vi.mocked(sidecarFetch).mockReset());
  it('reads every exact target, preserves revisions and sends the same confirmations', async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(Response.json({ document: { id: 'a', revision: 3, entries: [{ origin: 'manual' }] } }))
      .mockResolvedValueOnce(Response.json({ document: null }))
      .mockResolvedValueOnce(Response.json({ deleted_run_ids: ['a', 'b'] }));
    const confirmations = await readTaskNotesClearConfirmations(['a', 'b', 'a']);
    expect(sidecarFetch).toHaveBeenCalledTimes(2);
    expect(taskNotesClearDescription(confirmations)).toContain('人工观察 1 项');
    await deleteSessionTree('a', confirmations);
    expect(sidecarFetch).toHaveBeenLastCalledWith('/api/sessions/tree/delete', expect.objectContaining({ body: JSON.stringify({ run_id: 'a', task_notes_confirmations: confirmations }) }));
  });
  it('surfaces a changed-record refusal rather than silently returning null', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue(Response.json({ detail: { message_zh: '任务记录已变化，请重新确认' } }, { status: 409 }));
    await expect(deleteSessionTree('a', {})).rejects.toThrow('任务记录已变化，请重新确认');
  });
  it('does not delete when any target record cannot be read', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue(Response.json({ detail: { message_zh: '文件无法读取' } }, { status: 503 }));
    await expect(readTaskNotesClearConfirmations(['a'])).rejects.toThrow('文件无法读取');
    expect(vi.mocked(sidecarFetch).mock.calls.every(([, init]) => !init?.method)).toBe(true);
  });
});

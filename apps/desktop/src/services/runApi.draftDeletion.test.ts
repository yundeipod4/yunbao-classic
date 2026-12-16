import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('./sidecarUrl', () => ({ sidecarHttpUrl: (path: string) => path, sidecarFetch: vi.fn() }));
import { sidecarFetch } from './sidecarUrl';
import { deleteSession, deleteSessionTree } from './runApi';
import { readComposerDraft, subscribeComposerDraft, updateComposerDraft } from './composerDraft';

beforeEach(() => {
  vi.resetAllMocks();
  for (const id of ['deleted', 'child', 'retained']) {
    updateComposerDraft(id, () => ({ inputValue: `draft ${id}`, attachments: [] }));
  }
});

describe('session deletion settles its original draft', () => {
  it('clears a deleted companion only after success and notifies its mounted input', async () => {
    let resolve!: (response: Response) => void;
    vi.mocked(sidecarFetch).mockReturnValue(new Promise(finish => { resolve = finish; }));
    const changed = vi.fn();
    const unsubscribe = subscribeComposerDraft('deleted', changed);
    const deleting = deleteSession('deleted');
    expect(readComposerDraft('deleted').inputValue).toBe('draft deleted');
    resolve(Response.json({ deleted: true }));
    await deleting;
    expect(readComposerDraft('deleted').inputValue).toBe('');
    expect(changed).toHaveBeenCalledOnce();
    expect(readComposerDraft('retained').inputValue).toBe('draft retained');
    unsubscribe();
  });

  it('uses the actual deleted tree ids instead of clearing an unrelated draft', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue(Response.json({ deleted_run_ids: ['deleted', 'child'] }));
    await deleteSessionTree('deleted');
    expect(readComposerDraft('deleted').inputValue).toBe('');
    expect(readComposerDraft('child').inputValue).toBe('');
    expect(readComposerDraft('retained').inputValue).toBe('draft retained');
  });

  it('retains drafts when either deletion path fails', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue(Response.json({ detail: { message: 'failed' } }, { status: 503 }));
    await expect(deleteSession('deleted')).rejects.toThrow();
    await expect(deleteSessionTree('child')).rejects.toThrow();
    expect(readComposerDraft('deleted').inputValue).toBe('draft deleted');
    expect(readComposerDraft('child').inputValue).toBe('draft child');
  });
});

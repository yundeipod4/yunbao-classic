import { afterEach, describe, expect, it, vi } from 'vitest';

import { workspaceMediaUrl } from './sidecarUrl';
import { fetchWorkspaceFile, resolveWorkspaceFile, resolveWorkspaceMediaUrl, fetchWorkspaceTree } from './workspaceApi';

describe('run-scoped workspace file URLs', () => {
  it('normalizes media through exact permission checks before constructing a relative URL', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ok:true,path:'a/image.svg',workspace_path:'/private/work'})))
      .mockResolvedValueOnce(new Response(JSON.stringify({ok:false,reason:'not_found'})));
    vi.stubGlobal('fetch', fetchMock);
    await expect(resolveWorkspaceMediaUrl('/work/a/image.svg', 'owner')).resolves.toBe('/api/workspace/media?path=a%2Fimage.svg&run_id=owner');
    expect(new URL(fetchMock.mock.calls[0][0], 'http://fixture').searchParams.get('exact_only')).toBe('true');
    await expect(resolveWorkspaceMediaUrl('/work/missing.svg', 'owner')).rejects.toThrow('文件不存在');
  });
  it('keeps a message candidate exact instead of searching another basename', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ok:false,reason:'not_found'})));
    vi.stubGlobal('fetch', fetchMock);
    await expect(resolveWorkspaceFile('/owned/missing/report.md', 'run-owned', {exactOnly:true}))
      .resolves.toEqual({ok:false,reason:'not_found'});
    const url = new URL(fetchMock.mock.calls[0][0], 'http://fixture');
    expect(url.searchParams.get('path')).toBe('/owned/missing/report.md');
    expect(url.searchParams.get('run_id')).toBe('run-owned');
    expect(url.searchParams.get('exact_only')).toBe('true');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('binds resolve and text preview requests to the owning run', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, path: 'out.docx' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ content: 'hello' })));
    vi.stubGlobal('fetch', fetchMock);

    await resolveWorkspaceFile('out.docx', 'run-owned');
    await fetchWorkspaceFile('notes.md', 'run-owned');

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      '/api/workspace/file/resolve?path=out.docx&run_id=run-owned',
    );
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      '/api/workspace/file?path=notes.md&run_id=run-owned',
    );
  });

  it('binds media previews to the owning run', async () => {
    await expect(workspaceMediaUrl('images/final.png', 'run-owned')).resolves.toBe(
      '/api/workspace/media?path=images%2Ffinal.png&run_id=run-owned',
    );
  });
  it('lists files from the same run as the click target', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ nodes: [] })));
    vi.stubGlobal('fetch', fetchMock);
    await fetchWorkspaceTree('run-owned');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/workspace/tree?run_id=run-owned&path=.');
  });
  it('expands a directory with the owning run and cancellation signal', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ nodes: [] })));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    await fetchWorkspaceTree('run-owned', 'deep/中文 #目录', controller.signal);
    const url = new URL(fetchMock.mock.calls[0][0], 'http://fixture');
    expect(url.searchParams.get('path')).toBe('deep/中文 #目录');
    expect(url.searchParams.get('run_id')).toBe('run-owned');
    expect(fetchMock.mock.calls[0][1].signal).toBe(controller.signal);
  });
  it('preserves a directory failure instead of returning an empty list', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ detail: { message: 'directory denied' } }), { status: 403 }),
    ));
    await expect(fetchWorkspaceTree('run-owned', 'nested')).rejects.toThrow('directory denied');
  });
});

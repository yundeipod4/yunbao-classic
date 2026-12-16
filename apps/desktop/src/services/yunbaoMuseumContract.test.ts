import { afterEach, describe, expect, it, vi } from 'vitest';

import { assignMuseumRoom, deleteMuseumItem, exportMuseumItem, fetchMuseumRooms, fetchYunbaoMuseum, museumItemKey, museumItemSelector, renameMuseumItem } from './yunbaoApi';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Yunbao museum data contract', () => {
  it('queries only an explicitly chosen source project with bounded metadata paging', async () => {
    const payload = { artifacts: [{ id: 'experience-a', type: 'task-note', title: '检查纠偏', room: '', created_at: 'now', project: { workspace_id: 'project-a', name: '项目 A' }, content_kind: 'experience' }], images: [], next_offset: 3 };
    const fetchMock = vi.fn().mockResolvedValue(Response.json(payload));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    expect(await fetchYunbaoMuseum({ kind: 'experience', workspace_id: 'project-a', query: '验证 纠偏', limit: 3, offset: 0 }, controller.signal)).toEqual(payload);
    const url = new URL(fetchMock.mock.calls[0][0], 'http://localhost');
    expect(Object.fromEntries(url.searchParams)).toEqual({ kind: 'experience', workspace_id: 'project-a', query: '验证 纠偏', limit: '3', offset: '0' });
    expect(fetchMock.mock.calls[0][1].signal).toBe(controller.signal);
  });
  it('uses artifact ID for records and preserves original paths for web and image actions', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => Response.json({ deleted: true }));
    vi.stubGlobal('fetch', fetchMock);
    const item = { id: 'record-a', type: 'task-note' as const, title: '记录', room: '', created_at: 'now' };
    const selector = museumItemSelector(item);
    expect(selector).toEqual({ artifact_id: 'record-a' });
    expect(museumItemKey(selector)).not.toBe(museumItemKey('record-a'));
    await assignMuseumRoom(selector, 'room-a');
    await renameMuseumItem(selector, '新标题');
    await exportMuseumItem(selector);
    expect(await deleteMuseumItem(selector)).toBe(true);
    const bodies = fetchMock.mock.calls.map(call => JSON.parse(call[1].body));
    expect(bodies).toEqual([{ artifact_id: 'record-a', room: 'room-a' }, { artifact_id: 'record-a', title: '新标题' }, { artifact_id: 'record-a' }, { artifact_id: 'record-a' }]);
    await exportMuseumItem('wsimages/image.png');
    expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body)).toEqual({ path: 'wsimages/image.png' });
  });
  it('preserves every museum item and its persisted identity fields', async () => {
    const payload = {
      artifacts: [
        {
          id: 'artifact-1',
          title: '月度运营网页',
          created_at: '2026-08-23T10:00:00+08:00',
          mode: 'web',
          path: 'wsartifacts/monthly.html',
          room: 'room-1',
        },
        {
          id: 'artifact-2',
          title: '项目复盘',
          created_at: '2026-08-23T11:00:00+08:00',
          mode: 'note',
          path: 'wsartifacts/review.html',
        },
      ],
      images: [
        { name: 'cover.png', path: 'wsartifacts/cover.png', mtime: 1_776_000_000 },
      ],
    };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchYunbaoMuseum();

    expect(result).toEqual(payload);
    expect(result.artifacts).toHaveLength(2);
    expect(result.images).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/yunbao\/museum$/u),
      expect.objectContaining({ headers: expect.any(Headers) }),
    );
  });

  it('preserves museum room ids, names and creation metadata', async () => {
    const payload = {
      rooms: [
        { id: 'room-1', name: '项目成果', createdAt: '2026-08-23T09:00:00+08:00' },
        { id: 'room-2', name: '设计参考' },
      ],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })));

    await expect(fetchMuseumRooms()).resolves.toEqual(payload);
  });
});

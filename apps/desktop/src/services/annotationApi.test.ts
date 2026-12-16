import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sidecarUrl', () => ({
  SIDECAR_BASE: 'http://sidecar',
  sidecarFetch: vi.fn(),
}));

import { sidecarFetch } from './sidecarUrl';
import {
  createAnnotation,
  deleteAnnotation,
  findQuoteRange,
  formatAnnotationForMain,
  formatComposerAnnotations,
  getAnnotationSettings,
  listAnnotations,
  splitComposerAnnotations,
  updateAnnotationComment,
  updateAnnotationSettings,
  updateAnnotationStatus,
  type AnnotationRecord,
} from './annotationApi';

const record: AnnotationRecord = {
  id: 'ann_1',
  workspace: '/project',
  source_type: 'message',
  run_id: 'run-1',
  message_id: 'message-1',
  note_path: '',
  quote: '协议适配层',
  range_start: 2,
  range_end: 7,
  comment: '补充边界。',
  status: 'open',
  created_at: '2026-07-25T00:00:00Z',
  updated_at: '2026-07-25T00:00:00Z',
};

describe('annotationApi', () => {
  beforeEach(() => vi.mocked(sidecarFetch).mockReset());

  it('sends the canonical trace key through the existing comment API', async () => {
    const traceSource = { kind: 'tool' as const, run_id: 'run-1', turn_id: 'a', tool_id: 'same-tool' };
    const saved: AnnotationRecord = { ...record, source_type: 'trace', message_id: '', trace_source: traceSource };
    vi.mocked(sidecarFetch).mockImplementation(async (_url, init) => Response.json(init?.method === 'POST' ? { annotation: saved } : { annotations: [saved] }));
    await createAnnotation({ sourceType: 'trace', runId: 'run-1', traceSource, quote: '失败', comment: '核查原因' });
    expect(JSON.parse(String(vi.mocked(sidecarFetch).mock.calls[0][1]?.body))).toMatchObject({ source_type: 'trace', run_id: 'run-1', trace_source: traceSource, message_id: '' });
    await listAnnotations({ sourceType: 'trace', runId: 'run-1', traceSource });
    const query = new URL(String(vi.mocked(sidecarFetch).mock.calls[1][0])).searchParams;
    expect(JSON.parse(query.get('trace_source')!)).toEqual(traceSource);
    expect(formatAnnotationForMain(saved)).toContain('轨迹来源');
  });

  it('preserves record or collection identity through the original API and composer text', async () => {
    const saved: AnnotationRecord = { ...record, source_type: 'artifact', run_id: '', message_id: '', artifact_id: 'saved/a', content_id: 'selected' };
    vi.mocked(sidecarFetch).mockImplementation(async (_url, init) => Response.json(init?.method === 'POST' ? { annotation: saved } : { annotations: [saved] }));
    await createAnnotation({ sourceType: 'artifact', artifactId: 'saved/a', contentId: 'selected', quote: '原文', comment: '反馈', anchorKind: 'dom-text-v1' });
    expect(JSON.parse(String(vi.mocked(sidecarFetch).mock.calls[0][1]?.body))).toMatchObject({ source_type: 'artifact', artifact_id: 'saved/a', content_id: 'selected', run_id: '', message_id: '', note_path: '' });
    await listAnnotations({ artifactId: 'saved/a', contentId: 'selected', sourceType: 'artifact' });
    expect(String(vi.mocked(sidecarFetch).mock.calls[1][0])).toContain('artifact_id=saved%2Fa');
    expect(formatComposerAnnotations([saved], '核对')).toContain('藏品「saved/a」内容「selected」');
    expect(formatAnnotationForMain(saved)).not.toContain('当前会话回复');
    const live: AnnotationRecord = { ...record, source_type: 'task_note', document_id: 'doc', entry_id: 'entry' };
    expect(formatAnnotationForMain(live)).toContain('任务记录「doc」事项「entry」');
  });

  it('finds a stable source range for selected text', () => {
    expect(findQuoteRange('这是协议适配层说明', '协议适配层')).toEqual({
      start: 2,
      end: 7,
    });
    expect(findQuoteRange('正文', '不存在')).toBeNull();
  });

  it('creates metadata without sending chat content', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue({
      ok: true,
      json: async () => ({ annotation: record }),
    } as Response);

    await expect(createAnnotation({
      sourceType: 'message',
      runId: 'run-1',
      messageId: 'message-1',
      quote: '协议适配层',
      rangeStart: 2,
      rangeEnd: 7,
      comment: '补充边界。',
    })).resolves.toEqual(record);

    expect(sidecarFetch).toHaveBeenCalledWith(
      'http://sidecar/api/yunbao/annotations',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('lists by run and formats only an explicit main-chat handoff', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue({
      ok: true,
      json: async () => ({ annotations: [record] }),
    } as Response);

    await expect(listAnnotations({ runId: 'run-1' })).resolves.toEqual([record]);
    expect(sidecarFetch).toHaveBeenCalledWith(
      'http://sidecar/api/yunbao/annotations?run_id=run-1',
    );
    expect(formatAnnotationForMain(record)).toContain('【带入评论】当前会话回复');
    expect(formatAnnotationForMain(record)).toContain('评论：补充边界。');
  });

  it('updates status independently from the source content', async () => {
    const resolved = { ...record, status: 'resolved' as const };
    vi.mocked(sidecarFetch).mockResolvedValue({
      ok: true,
      json: async () => ({ annotation: resolved }),
    } as Response);

    await expect(updateAnnotationStatus(record.id, 'resolved')).resolves.toEqual(resolved);
    expect(sidecarFetch).toHaveBeenCalledWith(
      'http://sidecar/api/yunbao/annotations/ann_1/status',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ status: 'resolved' }),
      }),
    );
  });

  it('updates the editable comment without replacing its source anchor', async () => {
    const edited = {
      ...record,
      comment: '删除手机推送能力。',
      updated_at: '2026-08-16T06:00:00Z',
    };
    vi.mocked(sidecarFetch).mockResolvedValue({
      ok: true,
      json: async () => ({ annotation: edited }),
    } as Response);

    await expect(
      updateAnnotationComment(record.id, '删除手机推送能力。'),
    ).resolves.toEqual(edited);
    expect(sidecarFetch).toHaveBeenCalledWith(
      'http://sidecar/api/yunbao/annotations/ann_1',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ comment: '删除手机推送能力。' }),
      }),
    );
  });

  it('deletes one explicit comment without a message-level cascade', async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ deleted: true }),
    } as Response);

    await expect(deleteAnnotation('ann_1')).resolves.toBeUndefined();
    expect(sidecarFetch).toHaveBeenCalledWith(
      'http://sidecar/api/yunbao/annotations/ann_1',
      { method: 'DELETE' },
    );
  });

  it('reads and updates the comment retention policy', async () => {
    vi.mocked(sidecarFetch)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ retention_days: 3 }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ retention_days: 30 }),
      } as Response);

    await expect(getAnnotationSettings()).resolves.toEqual({ retention_days: 3 });
    await expect(updateAnnotationSettings(30)).resolves.toEqual({ retention_days: 30 });
    expect(sidecarFetch).toHaveBeenNthCalledWith(
      2,
      'http://sidecar/api/yunbao/annotations/settings',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ retention_days: 30 }),
      }),
    );
  });

  it('attaches comment context while keeping the visible prompt compact', () => {
    const outbound = formatComposerAnnotations([record], '请继续修正这一段。');
    expect(outbound).toContain('【云宝评论上下文】 1 条');
    expect(outbound).toContain('原文：协议适配层');
    expect(outbound).toContain('评论：补充边界。');
    expect(splitComposerAnnotations(outbound)).toEqual({
      visibleText: '请继续修正这一段。',
      annotationCount: 1,
    });
    expect(splitComposerAnnotations('普通消息')).toEqual({
      visibleText: '普通消息',
      annotationCount: 0,
    });
  });
});

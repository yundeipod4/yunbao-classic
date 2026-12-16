import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskNotesDocument } from '@yunbao/workstation-shared-types';

vi.mock('./sidecarUrl', () => ({ sidecarFetch: vi.fn(), sidecarHttpUrl: (path: string) => path }));
import { sidecarFetch } from './sidecarUrl';
import { compareTaskExperiences, extractTaskExperiences, saveTaskExperience, collectTaskNotes, readTaskNoteCollection, readTaskNoteCollectionSource, readTaskNoteDiagnostics, readTaskNoteSource, readTaskNotes, saveTaskObservation, taskNotesClearConfirmation, updateTaskNotes, cancelTaskNotes, readTaskNoteExperienceHistory, readTaskNoteExperienceUse, retryTaskNoteExperienceLink } from './taskNotesApi';
import { configureTaskNoteWatch, readTaskNoteWatchLimits } from './taskNotesApi';

describe('task record API boundary', () => {
  const updateRequest = { request_id: 'once', model_id: 'chosen', document_id: null, expected_revision: 0, range: null, entry_ids: null };

  it('reads model bounds separately and only enables the exact explicitly chosen scope', async () => {
    const limits = { input_tokens: 27904, output_tokens: 16384, max_checks: 4 as const };
    vi.mocked(sidecarFetch).mockResolvedValueOnce(Response.json(limits));
    expect(await readTaskNoteWatchLimits('run-a', 'chosen/model')).toEqual(limits);
    expect(sidecarFetch).toHaveBeenLastCalledWith('/api/yunbao/task-notes/run-a/watch-options?model_id=chosen%2Fmodel', { signal: undefined });
    vi.mocked(sidecarFetch).mockResolvedValueOnce(Response.json({ watch: { enabled: true } }));
    await configureTaskNoteWatch('run-a', { enabled: true, model_id: 'chosen/model', limits });
    expect(sidecarFetch).toHaveBeenLastCalledWith('/api/yunbao/task-notes/run-a/watch', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ enabled: true, model_id: 'chosen/model', limits }),
    }));
    expect(sidecarFetch).toHaveBeenCalledTimes(2);
  });

  function streamed(...chunks: Uint8Array[]) {
    return new Response(new ReadableStream({
      start(controller) {
        chunks.forEach((chunk) => controller.enqueue(chunk));
        controller.close();
      },
    }), { headers: { 'Content-Type': 'application/x-ndjson' } });
  }

  it('ignores keepalives and returns one complete result across split UTF-8 and JSON boundaries', async () => {
    const result = { document: { id: 'saved', title: '未完成核验' } };
    const bytes = new TextEncoder().encode(`\n\n${JSON.stringify({ type: 'result', data: result })}\n`);
    vi.mocked(sidecarFetch).mockResolvedValue(streamed(...Array.from(bytes, (byte) => new Uint8Array([byte]))));
    expect(await updateTaskNotes('run-a', updateRequest)).toEqual(result);
    expect(sidecarFetch).toHaveBeenCalledExactlyOnceWith('/api/yunbao/task-notes/run-a/update', expect.objectContaining({
      headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
    }));
  });

  it('keeps validated service errors visible after streaming headers without treating HTTP 200 as success', async () => {
    const bytes = new TextEncoder().encode('\n' + JSON.stringify({
      type: 'error', status: 409, detail: { code: 'DOCUMENT_CHANGED', message_zh: '记录已变化，请重新核对' },
    }) + '\n');
    vi.mocked(sidecarFetch).mockResolvedValue(streamed(bytes));
    await expect(updateTaskNotes('run-a', updateRequest)).rejects.toMatchObject({
      code: 'DOCUMENT_CHANGED', status: 409, message: '记录已变化，请重新核对',
    });
    expect(sidecarFetch).toHaveBeenCalledTimes(1);
  });

  it('retains failed transport measurements in both response formats without a client retry', async () => {
    const measured = { requests: [], omitted: 0, incomplete: 0 };
    const detail = { code: 'MODEL_STREAM_INTERRUPTED', message_zh: '连接中断，本次结果未保存', model_requests: measured };
    for (const response of [Response.json({ detail }, { status: 503 }),
      streamed(new TextEncoder().encode(JSON.stringify({ type: 'error', status: 503, detail })))]) {
      vi.mocked(sidecarFetch).mockResolvedValueOnce(response);
      await expect(updateTaskNotes('run-a', updateRequest)).rejects.toMatchObject({
        code: detail.code, status: 503, modelRequests: measured,
      });
    }
    expect(sidecarFetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    '\n\n',
    '\n{"type":"result","data":',
    '{"type":"result"}\n',
    '{"type":"progress","data":{}}\n',
    '{"type":"error","status":200,"detail":{"code":"INVALID_SUMMARY","message_zh":"无效"}}\n',
    '{"type":"result","data":{}}\n{"type":"result","data":{}}\n',
  ])('rejects incomplete or invalid result streams without saving an empty success: %s', async (text) => {
    vi.mocked(sidecarFetch).mockResolvedValue(streamed(new TextEncoder().encode(text)));
    await expect(updateTaskNotes('run-a', updateRequest)).rejects.toMatchObject({ code: 'INCOMPLETE_RESPONSE' });
    expect(sidecarFetch).toHaveBeenCalledTimes(1);
  });

  it('continues waiting after keepalives and preserves abort instead of retrying', async () => {
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const response = new Response(new ReadableStream({ start(controller) { body = controller; } }), {
      headers: { 'Content-Type': 'application/x-ndjson' },
    });
    const controller = new AbortController();
    const aborted = new DOMException('Aborted', 'AbortError');
    controller.signal.addEventListener('abort', () => body.error(aborted));
    vi.mocked(sidecarFetch).mockResolvedValue(response);
    const pending = updateTaskNotes('run-a', updateRequest, controller.signal);
    const rejected = expect(pending).rejects.toBe(aborted);
    body.enqueue(new TextEncoder().encode('\n'));
    await Promise.resolve();
    controller.abort();
    await rejected;
    expect(sidecarFetch).toHaveBeenCalledExactlyOnceWith('/api/yunbao/task-notes/run-a/update', expect.objectContaining({ signal: controller.signal }));
  });

  it('reads only the chosen source page and target identity, with an explicit pointer-only repair', async () => {
    const signal = new AbortController().signal;
    const origin = { artifact_id: 'saved/a' };
    const pointer = { message: { kind: 'message' as const, run_id: 'target/a', message_id: 'user/b' }, material_id: 'fixed/c' };
    vi.mocked(sidecarFetch).mockResolvedValueOnce(Response.json({ uses: [pointer], total: 11, target_titles: {} }));
    expect((await readTaskNoteExperienceHistory(origin, 10, signal)).total).toBe(11);
    expect(sidecarFetch).toHaveBeenLastCalledWith('/api/yunbao/task-note-experience-uses?offset=10', expect.objectContaining({ method: 'POST', signal, body: JSON.stringify(origin) }));
    vi.mocked(sidecarFetch).mockResolvedValueOnce(Response.json({ entries: [], link_errors: ['关联待补'] }));
    expect((await readTaskNoteExperienceUse(pointer, signal)).link_errors).toEqual(['关联待补']);
    expect(sidecarFetch).toHaveBeenLastCalledWith('/api/yunbao/task-notes/target%2Fa/experience-uses/user%2Fb/fixed%2Fc', { signal });
    vi.mocked(sidecarFetch).mockResolvedValueOnce(Response.json({ link_errors: [] }));
    await retryTaskNoteExperienceLink(pointer, signal);
    expect(sidecarFetch).toHaveBeenLastCalledWith('/api/yunbao/task-notes/target%2Fa/experience-uses/user%2Fb/fixed%2Fc/link', { method: 'POST', signal });
    expect(sidecarFetch).toHaveBeenCalledTimes(3);
  });
  it('compares only the explicitly selected source page against a named task through the original cancellable request', async () => {
    const body = { request_id: 'compare', model_id: 'chosen', document_id: null, expected_revision: 0, artifact_ids: ['one', 'two'], workspace_id: 'source-project', purpose: 'compare' as const };
    const signal = new AbortController().signal;
    vi.mocked(sidecarFetch).mockResolvedValue(streamed(new TextEncoder().encode('\n{"type":"result","data":{"candidates":[]}}\n')));
    await compareTaskExperiences('target/a', body, signal);
    expect(sidecarFetch).toHaveBeenCalledExactlyOnceWith('/api/yunbao/task-notes/target%2Fa/experiences/compare', expect.objectContaining({ method: 'POST', signal, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' } }));
  });
  it('extracts candidates without saving, then saves only through an explicit original-record action', async () => {
    const experience = { selection_id: 'fixed', origin: 'user_selection' as const, context: { kind: 'live' as const, run_id: 'run/a', document_id: 'doc', revision: 2 }, text: '待核对方法', sources: [] };
    const request = { request_id: 'extract', model_id: 'chosen', document_id: 'doc', expected_revision: 2, experience, purpose: 'extract' as const };
    const signal = new AbortController().signal;
    vi.mocked(sidecarFetch).mockResolvedValueOnce(streamed(new TextEncoder().encode('\n{"type":"result","data":{"candidates":[],"reason":"这段没有可复用的方法"}}\n')));
    expect(await extractTaskExperiences('run/a', request, signal)).toMatchObject({ candidates: [] });
    expect(sidecarFetch).toHaveBeenCalledExactlyOnceWith('/api/yunbao/task-notes/run%2Fa/experiences/extract', expect.objectContaining({ signal, body: JSON.stringify(request), headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' } }));
    const save = { request_id: 'save', document_id: 'doc', expected_revision: 2, experience };
    vi.mocked(sidecarFetch).mockResolvedValueOnce(Response.json({ document: { id: 'doc' }, experience_id: 'kept' }));
    expect(await saveTaskExperience('run/a', save, signal)).toMatchObject({ experience_id: 'kept' });
    expect(sidecarFetch).toHaveBeenLastCalledWith('/api/yunbao/task-notes/run%2Fa/experiences', expect.objectContaining({ signal, body: JSON.stringify(save) }));
  });
  it('reads a saved collection source without borrowing the active session', async () => {
    const key = { kind: 'message' as const, run_id: 'original', message_id: 'm-1' };
    const captured = { key, text: 'original evidence', data: {}, limitations: [] };
    vi.mocked(sidecarFetch).mockResolvedValue(Response.json(captured));
    const signal = new AbortController().signal;
    expect(await readTaskNoteCollectionSource('saved/a', key, signal)).toEqual(captured);
    expect(sidecarFetch).toHaveBeenCalledExactlyOnceWith('/api/yunbao/artifact/task-notes/saved%2Fa/source', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(key), signal,
    });
  });
  it('sends the explicit model and original request identity, and distinguishes cancelling from saved', async () => {
    const signal = new AbortController().signal;
    const body = { request_id: 'once', model_id: 'session-model', document_id: null, expected_revision: 0, range: null, entry_ids: null };
    vi.mocked(sidecarFetch).mockResolvedValueOnce(Response.json({ document: { id: 'saved' } }));
    await updateTaskNotes('run/a', body, signal);
    expect(sidecarFetch).toHaveBeenLastCalledWith('/api/yunbao/task-notes/run%2Fa/update', expect.objectContaining({ method: 'POST', body: JSON.stringify(body), signal }));
    vi.mocked(sidecarFetch).mockResolvedValueOnce(Response.json({ status: 'cancelling' }, { status: 202 }));
    expect(await cancelTaskNotes('run/a', 'once')).toEqual({ status: 'cancelling' });
    expect(sidecarFetch).toHaveBeenLastCalledWith('/api/yunbao/task-notes/run%2Fa/cancel', expect.objectContaining({ method: 'POST', body: JSON.stringify({ request_id: 'once' }), keepalive: true }));
    vi.mocked(sidecarFetch).mockResolvedValueOnce(Response.json({ status: 'saved', document: { id: 'saved' } }));
    expect(await cancelTaskNotes('run/a', 'once')).toMatchObject({ status: 'saved' });
  });
  it('collects and reads through existing artifact routes with the caller request and cancellation', async () => {
    const request = { request_id: 'pick-a', title: '记录', room: '', kind: 'entries' as const, run_id: 'run-a', document_id: 'doc-a', selected: [{ entry_id: 'entry-a', revision: 3 }] };
    const response = { artifact: { id: 'saved-a' } };
    vi.mocked(sidecarFetch).mockImplementation(async () => Response.json(response));
    expect(await collectTaskNotes(request)).toEqual(response);
    expect(sidecarFetch).toHaveBeenLastCalledWith('/api/yunbao/artifact/collect-task-notes', expect.objectContaining({ method: 'POST', body: JSON.stringify(request) }));
    const signal = new AbortController().signal;
    expect(await readTaskNoteCollection('saved/a', signal)).toEqual(response);
    expect(sidecarFetch).toHaveBeenLastCalledWith('/api/yunbao/artifact/task-notes/saved%2Fa', { signal });
  });
  beforeEach(() => vi.mocked(sidecarFetch).mockReset());
  it('reads without creating a document or calling an update operation', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue(Response.json({ document: null, operation: null }));
    const signal = new AbortController().signal;
    expect(await readTaskNotes('run/a', signal)).toEqual({ document: null, operation: null });
    expect(sidecarFetch).toHaveBeenCalledExactlyOnceWith('/api/yunbao/task-notes/run%2Fa', { signal });
  });
  it('passes the exact observed revision and idempotent request to the existing store', async () => {
    const request = { request_id: 'req-a', document_id: null, expected_revision: 0, text: '安装尚未验证', sources: [], related_entry_ids: [] };
    vi.mocked(sidecarFetch).mockResolvedValue(Response.json({ document: { id: 'doc-a' }, entry_id: 'ob-a' }));
    await saveTaskObservation('run-a', request);
    expect(sidecarFetch).toHaveBeenCalledWith('/api/yunbao/task-notes/run-a/observations', expect.objectContaining({ method: 'POST', body: JSON.stringify(request) }));
  });
  it('does not turn version conflicts or failed reads into an empty successful document', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue(Response.json({ detail: { code: 'DOCUMENT_CHANGED', message_zh: '记录已变化，请重新核对', retryable: false } }, { status: 409 }));
    await expect(readTaskNotes('a')).rejects.toMatchObject({ code: 'DOCUMENT_CHANGED', status: 409, message: '记录已变化，请重新核对' });
  });
  it('counts manual observations in the exact deletion confirmation', () => {
    expect(taskNotesClearConfirmation(null)).toBeUndefined();
    expect(taskNotesClearConfirmation({ id: 'doc-a', revision: 7, entries: [{ origin: 'machine' }, { origin: 'manual' }] } as TaskNotesDocument)).toEqual({ document_id: 'doc-a', revision: 7, entry_count: 2, observation_count: 1 });
  });

  it('reads only the explicit diagnostic range through the existing fetch owner', async () => {
    const response = { run_id: 'run/a', sources: [], tool_statistics: { failure_rate: null } };
    vi.mocked(sidecarFetch).mockResolvedValue(Response.json(response));
    const signal = new AbortController().signal;
    expect(await readTaskNoteDiagnostics('run/a', {
      first_message_id: 'm/1', last_message_id: 'm 2',
    }, signal)).toEqual(response);
    expect(sidecarFetch).toHaveBeenCalledExactlyOnceWith(
      '/api/yunbao/task-notes/run%2Fa/diagnostics?first_message_id=m%2F1&last_message_id=m+2', { signal },
    );
  });

  it('passes an explicit recent window without dropping cancellation', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue(Response.json({ sources: [] }));
    const signal = new AbortController().signal;
    await readTaskNoteDiagnostics('run-a', null, signal, 10);
    expect(sidecarFetch).toHaveBeenCalledExactlyOnceWith('/api/yunbao/task-notes/run-a/diagnostics?recent_messages=10', { signal });
  });

  it('keeps cancellation and range errors visible instead of retrying or returning empty statistics', async () => {
    const controller = new AbortController();
    const aborted = new DOMException('Aborted', 'AbortError');
    vi.mocked(sidecarFetch).mockRejectedValueOnce(aborted);
    await expect(readTaskNoteDiagnostics('run-a', null, controller.signal)).rejects.toBe(aborted);
    expect(sidecarFetch).toHaveBeenCalledExactlyOnceWith('/api/yunbao/task-notes/run-a/diagnostics', { signal: controller.signal });
    vi.mocked(sidecarFetch).mockResolvedValueOnce(Response.json({ detail: {
      code: 'MATERIAL_TOO_LARGE', message_zh: '请缩小范围',
    } }, { status: 413 }));
    await expect(readTaskNoteDiagnostics('run-a')).rejects.toMatchObject({ code: 'MATERIAL_TOO_LARGE', status: 413 });
    expect(sidecarFetch).toHaveBeenCalledTimes(2);
  });

  it('reads a single exact source with the current run scope and abort signal, never a diagnostic window', async () => {
    const key = { kind: 'tool' as const, run_id: 'run-a', turn_id: 'old-turn', tool_id: 'call-1' };
    const captured = { key, text: 'exit 1', data: { source_location: 'compaction_archive' }, limitations: ['结果预览'] };
    vi.mocked(sidecarFetch).mockResolvedValue(Response.json(captured));
    const signal = new AbortController().signal;
    expect(await readTaskNoteSource('run-a', key, signal)).toEqual(captured);
    expect(sidecarFetch).toHaveBeenCalledExactlyOnceWith('/api/yunbao/task-notes/run-a/source', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(key), signal,
    });
  });

  it('does not replace an absent archived source with the saved excerpt', async () => {
    vi.mocked(sidecarFetch).mockResolvedValue(Response.json({ detail: { code: 'SOURCE_NOT_FOUND', message_zh: '原压缩归档缺失' } }, { status: 404 }));
    await expect(readTaskNoteSource('run-a', { kind: 'message', run_id: 'run-a', message_id: 'old' })).rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND', status: 404 });
    expect(sidecarFetch).toHaveBeenCalledTimes(1);
  });
});

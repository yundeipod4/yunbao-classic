import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FlowEditorRequestError, fetchFlowEditorProject, validateFlowEditorDraft,
  createFlowPublication, publishFlowEditorDraft,
} from './expertFlowEditor';

const flow = { apiVersion: 'pragma/v5', kind: 'Flow' as const,
  metadata: { id: '1111111111111111', name: '核查与复核', description: '保留原输入与审核' },
  spec: { graph: { start: 'review', steps: { review: { human: { selectionMode: 'single' } } },
    loops: {}, transitions: { review: { end: true } } }, futurePolicy: { evidence: true } } };
const draft = { base_revision: 3, resource: flow, supporting_resources: [{
  apiVersion: 'pragma/v5', kind: 'RuntimeProfile' as const,
  metadata: { id: '2222222222222222', name: '节点模型' }, spec: { runtimeId: 'pi' },
}], required_unchanged_refs: ['expert:3333333333333333'] };
const snapshot = { schemaVersion: 'pragma.project-snapshot/v3' as const, projectId: 'workmethods' as const,
  revision: 3, resources: [flow], diagnostics: [], compilerVersion: 'original' };
const saved = { ...snapshot, revision: 4, savedRef: `flow:${flow.metadata.id}` };
afterEach(() => vi.unstubAllGlobals());

describe('original Flow editor product transport', () => {
  it('reads the selected revision and passes cancellation without writing', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json(snapshot));
    vi.stubGlobal('fetch', fetcher);
    const signal = new AbortController().signal;
    expect(await fetchFlowEditorProject(3, signal)).toEqual(snapshot);
    expect(fetcher.mock.calls[0][0]).toContain('/api/expert-teams/flow-editor?revision=3');
    expect(fetcher.mock.calls[0][1].signal).toBe(signal);
    expect(fetcher.mock.calls[0][1].method).toBeUndefined();
  });
  it('keeps revision zero for a new project and never falls back from a missing revision', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ ...snapshot, revision: 0, resources: [] }))
      .mockResolvedValueOnce(Response.json({ detail: { code: 'PROJECT_REVISION_MISSING', message: '原修订不存在' } }, { status: 409 }));
    vi.stubGlobal('fetch', fetcher);
    expect((await fetchFlowEditorProject(0)).revision).toBe(0);
    expect(fetcher.mock.calls[0][0]).toContain('?revision=0');
    await expect(fetchFlowEditorProject(9)).rejects.toMatchObject({ status: 409, code: 'PROJECT_REVISION_MISSING', message: '原修订不存在' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('preserves original graph, support profiles, dependency refs and all diagnostic paths', async () => {
    const diagnostics = [{ severity: 'error', code: 'invalid', message: '审核节点缺少选项',
      resourceRef: saved.savedRef, path: ['spec', 'graph', 'steps', 'review', 'human', 'options', 0] },
    { severity: 'warning', code: 'note', message: '节点尚未使用', path: [] }];
    const fetcher = vi.fn().mockResolvedValue(Response.json({ diagnostics }));
    vi.stubGlobal('fetch', fetcher);
    expect(await validateFlowEditorDraft(draft)).toEqual({ diagnostics });
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual(draft);
    expect(fetcher.mock.calls[0][0]).toContain('/flow-editor/validate');
    expect(fetcher).toHaveBeenCalledTimes(1); // validation is not publication or execution
  });
  it('reuses exact publication bytes after an unknown result despite subsequent draft edits', async () => {
    const editable = structuredClone(draft);
    const attempt = createFlowPublication(editable);
    const fetcher = vi.fn().mockRejectedValueOnce(new TypeError('connection closed')).mockResolvedValueOnce(Response.json(saved));
    vi.stubGlobal('fetch', fetcher);
    await expect(publishFlowEditorDraft(attempt)).rejects.toMatchObject({ outcome: 'unknown' });
    editable.resource.metadata.name = '尚未提交的后续改稿';
    editable.supporting_resources.length = 0;
    expect(await publishFlowEditorDraft(attempt)).toEqual(saved);
    const first = fetcher.mock.calls[0][1].body;
    expect(fetcher.mock.calls[1][1].body).toBe(first);
    expect(JSON.parse(first)).toEqual({ ...draft, publication_id: attempt.publicationId });
    expect(createFlowPublication(editable).publicationId).not.toBe(attempt.publicationId);
    expect(fetcher).toHaveBeenCalledTimes(2); // only explicit retries
  });
  it.each([400, 401, 403, 409, 422])('reports HTTP %s rejection without discarding the draft', async status => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ detail: { code: 'REJECTED', message: '请核对原流程' } }, { status }));
    vi.stubGlobal('fetch', fetcher);
    await expect(publishFlowEditorDraft(createFlowPublication(draft))).rejects.toMatchObject({ status, code: 'REJECTED', outcome: 'rejected', message: '请核对原流程' });
    expect(flow.spec.futurePolicy.evidence).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('keeps Pydantic field errors readable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ detail: [{ loc: ['body', 'resource', 'kind'], msg: 'Field required' }] }, { status: 422 })));
    await expect(validateFlowEditorDraft(draft)).rejects.toThrow('resource.kind: Field required');
  });
  it.each([408, 429, 500, 502, 503])('does not infer a failed publication from HTTP %s', async status => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('upstream unavailable', { status })));
    await expect(publishFlowEditorDraft(createFlowPublication(draft))).rejects.toMatchObject({ status, outcome: 'unknown' });
  });
  it.each([
    {}, { ...saved, savedRef: 'flow:4444444444444444' }, { ...saved, projectId: 'other' },
    { ...saved, revision: 3 }, { ...saved, resources: [] },
  ])('does not accept a malformed or unrelated publication response', async value => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(value)));
    await expect(publishFlowEditorDraft(createFlowPublication(draft))).rejects.toMatchObject({ outcome: 'unknown' });
  });
  it('treats a truncated successful response as unknown, not success or rejection', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"revision":4')));
    await expect(publishFlowEditorDraft(createFlowPublication(draft))).rejects.toBeInstanceOf(FlowEditorRequestError);
    await expect(publishFlowEditorDraft(createFlowPublication(draft))).rejects.toMatchObject({ outcome: 'unknown' });
  });
  it('propagates read cancellation and does not offer mutation cancellation', async () => {
    const aborted = new DOMException('aborted', 'AbortError');
    const fetcher = vi.fn().mockRejectedValueOnce(aborted).mockResolvedValueOnce(Response.json(saved));
    vi.stubGlobal('fetch', fetcher);
    await expect(fetchFlowEditorProject()).rejects.toBe(aborted);
    await publishFlowEditorDraft(createFlowPublication(draft));
    expect(fetcher.mock.calls[1][1].signal).toBeUndefined();
  });
});

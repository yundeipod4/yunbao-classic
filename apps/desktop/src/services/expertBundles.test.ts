import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkmethodBundleImport, WorkmethodBundleReview } from '@yunbao/workstation-shared-types';
import { bundleBindingOptions, bundleRequirementName, bundleResource, importWorkmethodBundle, prepareImportedWorkmethod, reviewWorkmethodBundle } from './expertBundles';

const ref = 'expert:1111111111111111';
const review: WorkmethodBundleReview = {
  projectId: 'workmethods', baseRevision: 4,
  resources: [
    { kind: 'Flow', metadata: { id: '1111111111111111', name: '同 ID 流程' }, spec: {} },
    { kind: 'Expert', metadata: { id: '1111111111111111', name: '科研专家' }, spec: {
      capabilities: [{ ref: 'capability:2222222222222222', kind: 'skill' }],
    } },
    { kind: 'Capability', metadata: { id: '2222222222222222', name: '科研方法' },
      spec: { adapter: 'pragma.capability.host@v1', config: { key: 'yunbao-builtin/ctyun-research' } } },
  ],
  manifest: { roots: [ref], createdAt: '2026-10-15', extensions: [], requirements: [] },
  conflicts: [], unboundExperts: [ref], skillPayloads: [],
  environmentOptions: { models: [], toolNames: [], skills: [
    { key: 'wrong/same-name', name: '科研方法', description: '' },
    { key: 'yunbao-builtin/ctyun-research', name: '科研方法', description: '' },
  ] },
};
const request: WorkmethodBundleImport = { content_base64: 'bundle', base_revision: 4,
  publication_id: 'same-request', conflicts: [], environment: [] };
afterEach(() => vi.unstubAllGlobals());
describe('native workmethod bundle UI transport', () => {
  it('matches both resource kind and ID, not the first identical ID', () => {
    expect(bundleResource(review, ref)?.metadata.name).toBe('科研专家');
    expect(bundleResource(review, 'team:1111111111111111')).toBeUndefined();
  });
  it('offers exact local method or explicit payload, never same-named substitutes', () => {
    const requirement = { id: 'method', kind: 'binding', path: ['spec', 'binding'], required: true,
      name: '科研方法', ownerRef: 'capability:2222222222222222' };
    expect(bundleBindingOptions(review, requirement)).toEqual([
      { value: 'skill', kind: 'skill', key: 'yunbao-builtin/ctyun-research', label: '使用本机方法：科研方法' },
    ]);
    expect(bundleBindingOptions({ ...review, environmentOptions: null }, requirement)).toEqual([]);
  });
  it('presents managed dependency names without changing their exact bindings or source', () => {
    const source = structuredClone(review);
    const capability = source.resources[2];
    capability.metadata.name = `科研方法 · ${capability.metadata.id}`;
    capability.metadata.tags = ['yunbao-managed', 'default-agent-option'];
    const requirement = { id: 'method', kind: 'binding', path: ['spec', 'binding'], required: true,
      name: capability.metadata.name, ownerRef: 'capability:2222222222222222' };
    const before = structuredClone(source);
    expect(bundleRequirementName(source, requirement)).toBe('科研方法');
    expect(bundleBindingOptions(source, requirement)).toEqual(bundleBindingOptions(review, requirement));
    expect(source).toEqual(before);
    // The native copy operation changes ID, but retains the original name and copy suffix.
    capability.metadata.id = '3333333333333333';
    capability.metadata.name += ' (copy 2)';
    expect(bundleRequirementName(source, { ...requirement, ownerRef: 'capability:3333333333333333' }))
      .toBe('科研方法 (copy 2)');
  });
  it('preserves authored names and uses bundled method titles only for their exact requirement', () => {
    const source = structuredClone(review);
    const capability = source.resources[2];
    capability.metadata.name = '研究项目 · 2222222222222222';
    const requirement = { id: 'method', kind: 'binding', path: ['spec', 'binding'], required: true,
      name: '来源名称', ownerRef: 'capability:2222222222222222' };
    expect(bundleRequirementName(source, requirement)).toBe(capability.metadata.name);
    source.skillPayloads = [{ requirementId: 'other-method', ownerRef: requirement.ownerRef,
      name: '另一个包内方法', description: '', files: [], totalBytes: 0 }];
    expect(bundleRequirementName(source, requirement)).toBe(capability.metadata.name);
    source.skillPayloads[0].requirementId = requirement.id;
    expect(bundleRequirementName(source, requirement)).toBe('另一个包内方法');
    expect(bundleRequirementName(source, { ...requirement, id: 'missing', ownerRef: 'capability:missing' }))
      .toBe('来源名称');
  });
  it('only shortens generated dependency labels, not Expert titles or arbitrary suffixes', () => {
    const source = structuredClone(review);
    for (const resource of source.resources) resource.metadata.tags = ['yunbao-managed', 'default-agent-option'];
    source.resources[1].metadata.name = '科研专家 · 1111111111111111';
    source.resources[2].metadata.name = '科研方法 · 自定义编号';
    const requirement = { id: 'model', kind: 'runtime', path: [], required: true, name: '名称', ownerRef: ref };
    expect(bundleRequirementName(source, requirement)).toBe(source.resources[1].metadata.name);
    expect(bundleRequirementName(source, { ...requirement, ownerRef: 'capability:2222222222222222' }))
      .toBe(source.resources[2].metadata.name);
    source.resources[2].kind = 'RuntimeProfile';
    source.resources[2].metadata.name = '本机模型 · 2222222222222222';
    expect(bundleRequirementName(source, { ...requirement, ownerRef: 'runtime-profile:2222222222222222' }))
      .toBe('本机模型');
  });
  it('reviews at the actual catalog revision without installing or publishing', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ revision: 4 })))
      .mockResolvedValueOnce(new Response(JSON.stringify(review)));
    vi.stubGlobal('fetch', fetcher);
    expect(await reviewWorkmethodBundle('bundle')).toEqual(review);
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ content_base64: 'bundle', base_revision: 4 });
    expect(String(fetcher.mock.calls[1][0])).toContain('/bundles/import-review');
  });
  it('requires a publication receipt and retains the original retry identity', async () => {
    const receipt = { snapshot: { projectId: 'workmethods', revision: 5, resources: review.resources },
      roots: [ref], mappings: {}, unresolvedRequirements: [], unboundExperts: [] };
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('{}'))
      .mockResolvedValueOnce(new Response(JSON.stringify(receipt)));
    vi.stubGlobal('fetch', fetcher);
    await expect(importWorkmethodBundle(request)).rejects.toThrow('完整导入回执');
    expect(await importWorkmethodBundle(request)).toEqual(receipt);
    expect(fetcher.mock.calls[0][1].body).toBe(fetcher.mock.calls[1][1].body);
  });
  it('prepares the imported Expert revision, without consulting the latest library or sending', async () => {
    const expert = { id: 'pragma:workmethods:' + ref, projectSource: { projectId: 'workmethods', revision: 5, ref },
      runtime: { providerId: 'research-model' } };
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ experts: [expert], teams: [] })));
    vi.stubGlobal('fetch', fetcher);
    const prepared = await prepareImportedWorkmethod(ref, 5, 'workspace', 'chat-model');
    expect(prepared.initial).toMatchObject({ executorKind: 'expert', source: expert.projectSource,
      coordinator: { modelId: 'research-model' }, permissionMode: 'read_only' });
    expect(String(fetcher.mock.calls[0][0])).toContain('?revision=5');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('reports a missing imported identity instead of falling back to a same-named Expert', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ experts: [], teams: [] }))));
    await expect(prepareImportedWorkmethod(ref, 5, 'workspace', 'model')).rejects.toThrow('原修订');
  });
  it('prepares imported teams with original member models, not the current chat model', async () => {
    const source = { projectId: 'workmethods', ref: 'team:3333333333333333', revision: 5 };
    const experts = [{ id: 'lead', runtime: { providerId: 'original-lead-model' } },
      { id: 'member', runtime: { providerId: 'original-member-model' } }];
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ experts, teams: [{
      source, missingRefs: [], coordinatorId: 'lead', memberIds: ['member'], instructions: '原工作方式',
    }] })));
    vi.stubGlobal('fetch', fetcher);
    const { initial } = await prepareImportedWorkmethod(source.ref, 5, 'workspace', 'chat-model');
    expect(initial).toMatchObject({ source, coordinator: { expertId: 'lead', modelId: 'original-lead-model' },
      members: [{ expertId: 'member', modelId: 'original-member-model' }], permissionMode: 'read_only' });
    expect(String(fetcher.mock.calls[0][0])).toContain('?revision=5');
  });
  it('uses the native Flow source and original input preparer at the imported revision', async () => {
    const source = { projectId: 'workmethods', ref: 'flow:3333333333333333', revision: 5 };
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...source, resources: [], preparation: {
      name: '科研检查', description: '按原步骤核对', participants: [], contextSources: [],
      inputSchema: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] },
    } })));
    vi.stubGlobal('fetch', fetcher);
    const { initial } = await prepareImportedWorkmethod(source.ref, 5, 'workspace', 'chat-model');
    expect(initial).toMatchObject({ source, executorKind: 'flow', flowInput: { target: '' }, permissionMode: 'read_only' });
    expect(String(fetcher.mock.calls[0][0])).toContain('/flow-source');
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual(source);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('retains an explicit rejection status without replaying the import', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: { message: '目录已更新，请重新检查' } }), { status: 409 }));
    vi.stubGlobal('fetch', fetcher);
    await expect(importWorkmethodBundle(request)).rejects.toMatchObject({ status: 409, message: '目录已更新，请重新检查' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

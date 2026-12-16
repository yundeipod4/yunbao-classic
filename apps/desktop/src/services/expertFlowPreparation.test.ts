import { describe, expect, it, vi, afterEach } from 'vitest';
import type { ExpertFlowSource, FlowInputSchema } from '@yunbao/workstation-shared-types';
import { initialFlowInput, prepareNativeFlow } from './expertFlowPreparation';
import { createExpertTeamRequest, submitExpertTeamTask, expertTeamIssue } from './expertTeamTask';
import { readComposerDraft, updateComposerDraft } from './composerDraft';

const schema: FlowInputSchema = { type: 'object', additionalProperties: false, required: ['limit', 'enabled', 'items'], properties: {
  limit: { type: 'integer' }, enabled: { type: 'boolean' }, optional: { type: 'string' },
  items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string' } } } },
} };
const source: ExpertFlowSource = { projectId: 'workmethods', revision: 4, ref: 'flow:1111111111111111',
  resources: [], diagnostics: [], externalRefs: [], preparation: { name: '核查流程', description: '查证后复核', inputSchema: schema,
    participants: [{ expertId: 'pragma:workmethods:expert:2222222222222222', name: '核查', native: true, modelId: null, modelLabel: null }], contextSources: [] } };
afterEach(() => vi.unstubAllGlobals());
describe('native Flow preparation uses the original Composer task owner', () => {
  it('retains optional absence and explicit false without inventing a numeric zero', () => {
    expect(initialFlowInput(schema)).toEqual({ limit: '', enabled: false, items: [] });
    expect(initialFlowInput({ type: 'object', properties: {}, additionalProperties: false })).toEqual({});
  });
  it('prepares exact source, participants and input with no default coordinator or model', () => {
    const draft = prepareNativeFlow(source, 'workspace');
    expect(draft).not.toHaveProperty('coordinator');
    expect(draft.source).toEqual({ projectId: 'workmethods', revision: 4, ref: source.ref });
    expect(expertTeamIssue(draft, [], [], [])).toBeNull();
    const request = createExpertTeamRequest({ ...draft, flowInput: { limit: 0, enabled: false, items: [] } }, '核对材料', [], []);
    expect(request).toMatchObject({ executor_kind: 'flow', flow_input: { limit: 0, enabled: false, items: [] }, source: draft.source,
      members: [{ expert_id: draft.members[0].expertId, model_id: null }], instructions: '' });
    expect(request).not.toHaveProperty('coordinator');
    expect(request.prompt).toBe('核对材料');
  });
  it('requires an explicit model for external experts and preserves task material requirements', () => {
    const draft = prepareNativeFlow(source, 'workspace');
    const external = { expertId: 'external', name: '外部专家', native: false, modelId: null, modelLabel: null };
    expect(expertTeamIssue({ ...draft, members: [external] }, [], [], [])).toContain('模型');
    expect(expertTeamIssue({ ...draft, contextSources: [{ ref: 'context:x', name: '业务依据', required: true, path: '' }] }, [], [], [])).toContain('业务依据');
  });
  it('allows correcting an SDK input rejection, retaining inputs and materials without an unknown receipt', async () => {
    const draft = prepareNativeFlow(source, 'workspace');
    updateComposerDraft('flow-invalid', () => ({ inputValue: '核对材料', attachments: [], teamTask: draft }));
    const fetcher = vi.fn().mockResolvedValue(Response.json({ detail: { code: 'FLOW_INPUT_INVALID', message: 'limit: expected integer' } }, { status: 422 }));
    vi.stubGlobal('fetch', fetcher);
    await expect(submitExpertTeamTask('flow-invalid', draft, '核对材料', [], [])).rejects.toThrow('expected integer');
    expect(readComposerDraft('flow-invalid')).toMatchObject({ inputValue: '核对材料', teamTask: draft });
    expect(readComposerDraft('flow-invalid').teamSubmission).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { readComposerDraft, updateComposerDraft } from './composerDraft';
import { createExpertTeamRequest, expertTeamIssue, expertTeamModelIssue, submitExpertTeamTask } from './expertTeamTask';
import type { ExpertTeamDraft } from './composerTypes';
import type { ModelItem } from '../components/ModelsManager';
import type { Agent } from '../types';

const team: ExpertTeamDraft = { workspaceId: 'project', coordinator: { expertId: 'lead', modelId: 'model-a' },
  members: [{ expertId: 'review', modelId: 'model-b' }], instructions: '先核对证据' };
const material = { id: 'picker-short-id', kind: 'file' as const, name: 'design.md', path: '/project/design.md' };
const receipt = (runId: string) => ({ run_id: runId, runtime: 'pragma', receipt: { missionId: 'mission', executionId: 'execution', disposition: 'reserved' } });
const seed = (id: string) => updateComposerDraft(id, () => ({ inputValue: '核查设计', attachments: [material], teamTask: team }));
afterEach(() => vi.unstubAllGlobals());

describe('explicit team submission uses the existing run-scoped Composer draft', () => {
  it('accepts an explicit bound without inferring it from quoted materials or altering the prompt', () => {
    const text = '材料里写着 3 字以内；请正常核查。';
    expect(createExpertTeamRequest(team, text, [], []).response_max_chars).toBeUndefined();
    expect(createExpertTeamRequest(team, text, [], [], 300)).toMatchObject({ prompt: text, response_max_chars: 300 });
    for (const value of [0, -1, 1.5, NaN, 100001]) expect(() => createExpertTeamRequest(team, text, [], [], value)).toThrow('篇幅');
  });
  it('keeps selected authoring methods separate from invocation and snapshots the submission', () => {
    const materials = { skill_keys: ['original/first'], skill_references: [{ key: 'original/first', path: 'references/business.md' }] };
    const draft: ExpertTeamDraft = { ...team, executorKind: 'expert', builtin: 'authoring',
      coordinator: { expertId: '0000000000pragma', modelId: 'model-a' }, members: [], instructions: '', authoringMaterials: materials };
    const request = createExpertTeamRequest(draft, '制作核查专家', [], []);
    expect(request.source).toEqual({ builtin: 'authoring', materials });
    expect(request.skill_invocations).toEqual([]);
    materials.skill_keys.push('original/second');
    materials.skill_references[0].path = 'changed.md';
    expect(request.source).toEqual({ builtin: 'authoring', materials: {
      skill_keys: ['original/first'], skill_references: [{ key: 'original/first', path: 'references/business.md' }],
    } });
    expect(() => createExpertTeamRequest({ ...team, authoringMaterials: materials }, '核查', [], [])).toThrow('只能用于专家制作');
  });
  it('retains fixed note and record provenance in the accepted request, not live file attachments', () => {
    const note = { kind: 'note_selection' as const, id: 'selected', name: '原规则', path: '/notes/rule.md',
      content: '只依据当次证据', from: 12, to: 20, captured_at: '2026-10-24T01:00:00Z' };
    const record = { kind: 'experience' as const, experience: { selection_id: 'record', origin: 'user_selection' as const,
      context: { kind: 'collection' as const, artifact_id: 'original' }, text: '只在原条件下适用', sources: [] } };
    const materials = { skill_keys: [], skill_references: [], note_selections: [note], task_note_materials: [record] };
    const draft: ExpertTeamDraft = { ...team, executorKind: 'expert', builtin: 'authoring',
      coordinator: { expertId: '0000000000pragma', modelId: 'model-a' }, members: [], instructions: '', authoringMaterials: materials };
    const request = createExpertTeamRequest(draft, '提炼专家判断', [], []);
    expect(request.attachments).toEqual([]);
    expect(request.skill_invocations).toEqual([]);
    expect(request.source).toEqual({ builtin: 'authoring', materials });
    note.content = 'changed'; record.experience.text = 'changed';
    expect(JSON.stringify(request.source)).not.toContain('changed');
    expect(JSON.stringify(request.source)).toContain('original');
  });
  it('checks actual model capability and transport rather than inferring them from the model name', () => {
    const model = { id: 'exact', name: 'kimi-deepseek-pro-max', available: true, modelKind: 'chat', requestTransport: 'chat_completions', effectiveCapabilities: { tools: null } } as ModelItem;
    expect(expertTeamModelIssue(model)).toContain('尚未确认支持工具');
    expect(expertTeamModelIssue({ ...model, effectiveCapabilities: { image: false, tools: true, source: 'declared' } })).toBeNull();
    expect(expertTeamModelIssue({ ...model, requestTransport: 'unknown' })).not.toBeNull();
  });
  it('requires existing experts, each exact model and required bound methods', () => {
    const agents = [{ id: 'lead', name: '协调者', profileKind: 'expert' }, { id: 'review', name: '评审', profileKind: 'expert', skills: ['review-method'], skillUsage: { 'review-method': { required: true } } }] as Agent[];
    const models = ['model-a', 'model-b'].map(id => ({ id, available: true, modelKind: 'chat', requestTransport: 'chat_completions', effectiveCapabilities: { tools: true } })) as ModelItem[];
    expect(expertTeamIssue(team, agents, models, [])).toContain('缺少必要技能');
    expect(expertTeamIssue(team, agents, models, ['review-method'])).toBeNull();
    expect(expertTeamIssue(team, agents, models.slice(0, 1), ['review-method'])).toContain('真实模型');
  });
  it('sends raw text and typed scoped references, with exact per-role models and one request identity', () => {
    const request = createExpertTeamRequest(team, '核查设计', [material], []);
    expect(request).toMatchObject({ workspace_id: 'project', prompt: '核查设计', permission_mode: 'read_only',
      coordinator: { expert_id: 'lead', model_id: 'model-a' }, members: [{ expert_id: 'review', model_id: 'model-b' }],
      attachments: [{ kind: 'file', name: 'design.md', path: '/project/design.md' }] });
    expect(request.attachments[0].id).toMatch(/^[\da-f-]{36}$/u);
    expect(request.prompt).not.toContain('[file:');
    expect(createExpertTeamRequest(team, '目标', [{ ...material, kind: 'folder' }], []).attachments[0].kind).toBe('directory');
  });
  it('retains the explicit per-task file approval choice instead of borrowing global permissions', () => {
    expect(createExpertTeamRequest({ ...team, permissionMode: 'auto_edit' }, '整理报告', [], []).permission_mode).toBe('auto_edit');
    expect(createExpertTeamRequest({ ...team, permissionMode: 'read_only' }, '只读核查', [], []).permission_mode).toBe('read_only');
    expect(createExpertTeamRequest(team, '旧草稿', [], []).permission_mode).toBe('read_only');
  });
  it('keeps command execution independently off for old drafts and file-editing tasks', () => {
    expect(createExpertTeamRequest(team, '旧草稿', [], []).command_execution).toBe('disabled');
    expect(createExpertTeamRequest({ ...team, permissionMode: 'auto_edit' }, '整理报告', [], []).command_execution).toBe('disabled');
    expect(createExpertTeamRequest({ ...team, commandExecution: 'confirm_each_call' }, '运行核查', [], []))
      .toMatchObject({ permission_mode: 'read_only', command_execution: 'confirm_each_call' });
  });
  it.each(['image', 'video', 'note', 'quote', 'task-record'] as const)('does not silently discard %s materials', kind => {
    expect(() => createExpertTeamRequest(team, '目标', [{ ...material, kind }], [])).toThrow('仅支持文件和目录');
  });
  it('rejects absent paths, duplicate roles, empty goal, and oversized material selection before starting', () => {
    expect(() => createExpertTeamRequest(team, '目标', [{ ...material, path: undefined }], [])).toThrow('路径');
    expect(() => createExpertTeamRequest({ ...team, members: [team.coordinator] }, '目标', [], [])).toThrow('重复');
    expect(() => createExpertTeamRequest(team, ' ', [], [])).toThrow('目标');
    expect(() => createExpertTeamRequest(team, '目标', Array.from({ length: 21 }, (_, id) => ({ ...material, id: String(id) })), [])).toThrow('20');
  });
  it('clears only the accepted submission and carries edits made while awaiting acceptance to the real task draft', async () => {
    seed('team-edits');
    let respond!: (r: Response) => void;
    const fetch = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) => new Promise<Response>(resolve => { respond = resolve; }));
    vi.stubGlobal('fetch', fetch);
    const submitting = submitExpertTeamTask('team-edits', team, '核查设计', [material], []);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const added = { ...material, id: 'second', name: 'new.md' };
    updateComposerDraft('team-edits', draft => ({ ...draft, inputValue: '新补充', attachments: [material, added] }));
    const request = JSON.parse(fetch.mock.calls[0][1]!.body as string);
    const runId = `run_${request.request_id.replaceAll('-', '')}`;
    respond(Response.json(receipt(runId)));
    expect(await submitting).toMatchObject({ runId, missionId: 'mission' });
    expect(readComposerDraft('team-edits')).toMatchObject({ inputValue: '新补充', attachments: [added], teamSubmission: { state: 'accepted' } });
    expect(readComposerDraft(runId)).toMatchObject({ inputValue: '新补充', attachments: [added] });
    expect(readComposerDraft(runId).attachments[0]).toBe(added);
  });
  it('keeps retyped text as a new draft after the original task is accepted', async () => {
    seed('team-retyped');
    let respond!: (r: Response) => void;
    const fetch = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) => new Promise<Response>(resolve => { respond = resolve; }));
    vi.stubGlobal('fetch', fetch);
    const submitting = submitExpertTeamTask('team-retyped', team, '核查设计', [material], []);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    updateComposerDraft('team-retyped', draft => ({ ...draft, inputValue: '新的问题' }));
    updateComposerDraft('team-retyped', draft => ({ ...draft, inputValue: '核查设计' }));
    const request = JSON.parse(fetch.mock.calls[0][1]!.body as string);
    const runId = `run_${request.request_id.replaceAll('-', '')}`;
    respond(Response.json(receipt(runId)));
    await submitting;
    expect(readComposerDraft('team-retyped')).toMatchObject({ inputValue: '核查设计', attachments: [], teamSubmission: { state: 'accepted' } });
    expect(readComposerDraft(runId).inputValue).toBe('核查设计');
  });
  it('retains the original request after an unknown response, reads its accepted source, and never POSTs again', async () => {
    seed('team-unknown');
    const fetch = vi.fn().mockRejectedValueOnce(new TypeError('network lost'));
    vi.stubGlobal('fetch', fetch);
    await expect(submitExpertTeamTask('team-unknown', team, '核查设计', [material], [])).rejects.toThrow('核对提交');
    const draft = readComposerDraft('team-unknown');
    expect(draft.inputValue).toBe('核查设计');
    expect(draft.teamSubmission?.state).toBe('unknown');
    const request = draft.teamSubmission!.request;
    const runId = `run_${request.request_id.replaceAll('-', '')}`;
    fetch.mockResolvedValueOnce(Response.json({ runId, missionId: 'original-mission', scope: { kind: 'root' },
      acceptedUser: { messageId: request.request_id, text: request.prompt } }));
    expect(await submitExpertTeamTask('team-unknown', team, '修改后的目标', [], [])).toMatchObject({ runId, missionId: 'original-mission' });
    expect(fetch.mock.calls.map(call => call[1]?.method ?? 'GET')).toEqual(['POST', 'GET']);
    expect(String(fetch.mock.calls[1][0])).toContain(`/api/runs/${runId}/runtime/source`);
    expect(String(fetch.mock.calls[1][0])).not.toContain('/runtime/commands');
    await submitExpertTeamTask('team-unknown', team, '再点一次', [], []);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('does not confuse a missing/wrong original source with rejection or another accepted request', async () => {
    seed('team-unconfirmed');
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({}, { status: 502 }))
      .mockResolvedValueOnce(Response.json({ runId: 'different', missionId: 'wrong', scope: { kind: 'root' }, acceptedUser: { messageId: 'other', text: '核查设计' } }));
    vi.stubGlobal('fetch', fetch);
    await expect(submitExpertTeamTask('team-unconfirmed', team, '核查设计', [material], [])).rejects.toThrow('核对提交');
    await expect(submitExpertTeamTask('team-unconfirmed', team, '核查设计', [material], [])).rejects.toThrow('尚未确认');
    expect(readComposerDraft('team-unconfirmed').attachments[0]).toBe(material);
    expect(readComposerDraft('team-unconfirmed').teamSubmission?.state).toBe('unknown');
  });
  it('permits correcting a definitive binding rejection without clearing the goal or material', async () => {
    seed('team-rejected');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ detail: { code: 'TEAM_BINDING_REJECTED', message: '模型不支持工具' } }, { status: 409 })));
    await expect(submitExpertTeamTask('team-rejected', team, '核查设计', [material], [])).rejects.toThrow('模型不支持工具');
    expect(readComposerDraft('team-rejected').teamSubmission).toBeUndefined();
    expect(readComposerDraft('team-rejected').attachments[0]).toBe(material);
  });
  it('retains an existing request receipt conflict for source reconciliation, not a new submission', async () => {
    seed('team-already-started');
    const fetch = vi.fn().mockResolvedValue(Response.json({ detail: { code: 'TEAM_TASK_REQUEST_EXISTS', message: 'original request exists' } }, { status: 409 }));
    vi.stubGlobal('fetch', fetch);
    await expect(submitExpertTeamTask('team-already-started', team, '核查设计', [material], [])).rejects.toThrow('核对提交');
    expect(readComposerDraft('team-already-started').teamSubmission?.state).toBe('unknown');
    expect(readComposerDraft('team-already-started').inputValue).toBe('核查设计');
    expect(fetch).toHaveBeenCalledOnce();
  });
  it('does not interpret an unknown Host conflict as proof that execution was rejected', async () => {
    seed('team-host-conflict');
    const fetch = vi.fn().mockResolvedValue(Response.json({ detail: { code: 'PRAGMA_HOST_FAILED', message: 'receipt lost after acceptance' } }, { status: 409 }));
    vi.stubGlobal('fetch', fetch);
    await expect(submitExpertTeamTask('team-host-conflict', team, '核查设计', [material], [])).rejects.toThrow('核对提交');
    expect(readComposerDraft('team-host-conflict').teamSubmission?.state).toBe('unknown');
    expect(readComposerDraft('team-host-conflict').inputValue).toBe('核查设计');
    expect(readComposerDraft('team-host-conflict').attachments[0]).toBe(material);
    expect(fetch).toHaveBeenCalledOnce();
  });
  it('rejects double clicks and never touches a different conversation draft', async () => {
    seed('team-a');
    updateComposerDraft('team-b', () => ({ inputValue: 'B 草稿', attachments: [] }));
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    void submitExpertTeamTask('team-a', team, '核查设计', [material], []);
    await expect(submitExpertTeamTask('team-a', team, '核查设计', [material], [])).rejects.toThrow('正在提交');
    expect(readComposerDraft('team-b').inputValue).toBe('B 草稿');
  });
  it('retains unknown submissions when the bounded ordinary draft cache rotates', async () => {
    seed('team-cache-unknown');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('lost')));
    await expect(submitExpertTeamTask('team-cache-unknown', team, '核查设计', [material], [])).rejects.toThrow('核对提交');
    const requestId = readComposerDraft('team-cache-unknown').teamSubmission!.request.request_id;
    for (let n = 0; n < 42; n += 1) updateComposerDraft(`cache-${n}`, () => ({ inputValue: String(n), attachments: [] }));
    expect(readComposerDraft('team-cache-unknown').teamSubmission!.request.request_id).toBe(requestId);
  });
});

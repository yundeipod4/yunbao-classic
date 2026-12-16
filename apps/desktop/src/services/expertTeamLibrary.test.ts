import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SavedExpertTeam, SaveExpertTeamRequest } from '@yunbao/workstation-shared-types';
import { pruneTeamCollaboration, teamContextViewers, teamPermissionTargets } from '@yunbao/workstation-shared-types';
import { createTeamRepairRequest, ExpertTeamSaveError, fetchExpertTeamLibrary, fetchExpertFlowSource, prepareSavedTeam, saveExpertTeam } from './expertTeamLibrary';
import { createExpertTeamRequest } from './expertTeamTask';

const saved: SavedExpertTeam = { source: { projectId: 'workmethods', revision: 3, ref: 'team:1111111111111111' },
  name: '核查团队', description: '证据复核', coordinatorId: 'original-lead', memberIds: ['original-member'],
  instructions: '先读取材料再判断', missingRefs: [], roleRefs: { coordinator: 'expert:1111111111111111', members: ['expert:2222222222222222'] } };
const request: SaveExpertTeamRequest = { publication_id: 'original-publication', base_revision: 2,
  name: saved.name, description: saved.description, coordinator_id: saved.coordinatorId,
  member_ids: saved.memberIds, instructions: saved.instructions };
afterEach(() => vi.unstubAllGlobals());

describe('saved teams retain the original definition and task-local bindings', () => {
  it('reads an exact native Flow closure without task creation or current model substitution', async () => {
    const target = { projectId: 'workmethods' as const, revision: 3, ref: 'flow:1111111111111111' };
    const source = { ...target, resources: [{ kind: 'Flow', metadata: { id: '1111111111111111' },
      spec: { input: { schema: { type: 'object', properties: {} } } } }], externalRefs: ['expert:2222222222222222'] };
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(source)));
    vi.stubGlobal('fetch', fetcher);
    const signal = new AbortController().signal;
    expect(await fetchExpertFlowSource(target, signal)).toEqual(source);
    expect(String(fetcher.mock.calls[0][0])).toContain('/api/expert-teams/flow-source');
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual(target);
    expect(fetcher.mock.calls[0][1].signal).toBe(signal);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('reports a missing Flow revision without retrying latest or replacing the original selection', async () => {
    const target = { projectId: 'workmethods' as const, revision: 7, ref: 'flow:1111111111111111' };
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: { code: 'PROJECT_REVISION_MISSING', message: '原修订不可用' } }), { status: 409 }));
    vi.stubGlobal('fetch', fetcher);
    await expect(fetchExpertFlowSource(target)).rejects.toThrow('原修订不可用');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(target.revision).toBe(7);
  });
  it('reads native coordinator authority and member edges without widening unset permissions', () => {
    const lead = saved.roleRefs.coordinator, member = saved.roleRefs.members[0];
    const team = { ...saved, referenceView: { maxConcurrency: 3, maxDepth: 4, spawnRefs: {}, interactRefs: {}, contexts: [] } };
    expect(teamPermissionTargets(saved, lead)).toBeNull(); // an older reader is unknown, not all
    expect(teamPermissionTargets(team, lead)).toEqual({ spawn: [member], interact: [lead, member] });
    expect(teamPermissionTargets(team, member)).toEqual({ spawn: [], interact: [] });
    const scoped = { ...team, referenceView: { ...team.referenceView, spawnRefs: { [member]: [lead] }, interactRefs: { [member]: [member] } } };
    expect(teamPermissionTargets(scoped, member)).toEqual({ spawn: [lead], interact: [member] });
    // Deleting the product role must not erase the original collaboration definition.
    expect(teamPermissionTargets({ ...scoped, memberIds: [''], missingRefs: [member] }, member)).toEqual({ spawn: [lead], interact: [member] });
    expect(team.referenceView.spawnRefs).toEqual({});
  });
  it.each(['all', 'whitelist', 'blacklist'] as const)('reads %s Context visibility using exact original refs', mode => {
    const lead = saved.roleRefs.coordinator, member = saved.roleRefs.members[0];
    const context = { ref: 'context-store:3333333333333333', name: '业务依据', namespace: 'evidence', required: true,
      kind: 'task-file' as const, mode, expertRefs: mode === 'all' ? [] : [member] };
    const before = structuredClone(context);
    const viewers = mode === 'all' ? [lead, member] : mode === 'whitelist' ? [member] : [lead];
    expect(teamContextViewers(saved, context)).toEqual(viewers);
    expect(teamContextViewers({ ...saved, memberIds: [''], missingRefs: [member] }, context)).toEqual(viewers);
    expect(context).toEqual(before);
  });
  it('adopts native membership pruning without granting new edges or removing self interaction', () => {
    const original = { spawn: { lead: ['a'], a: ['a', 'b', 'removed'], removed: ['b'] },
      interact: { a: ['a', 'lead', 'removed'] }, maxConcurrency: 2, maxDepth: 3 };
    expect(pruneTeamCollaboration(original, 'lead', ['a', 'b'])).toEqual({
      spawn: { a: ['b'] }, interact: { a: ['a', 'lead'] }, maxConcurrency: 2, maxDepth: 3 });
    expect(original.spawn.a).toEqual(['a', 'b', 'removed']);
  });
  it('reopens exact role IDs/revision, choosing this task workspace/model and read-only permission', () => {
    const draft = prepareSavedTeam(saved, 'current-project', 'chosen-model');
    expect(draft).toEqual({ workspaceId: 'current-project', source: saved.source, instructions: saved.instructions,
      coordinator: { expertId: 'original-lead', modelId: 'chosen-model' },
      members: [{ expertId: 'original-member', modelId: 'chosen-model' }], permissionMode: 'read_only' });
    expect(createExpertTeamRequest(draft, '本次目标', [], []).source).toEqual(saved.source);
    expect(createExpertTeamRequest({ ...draft, source: undefined }, '临时目标', [], []).source).toBeUndefined();
    expect(saved).not.toHaveProperty('modelId');
    expect(saved).not.toHaveProperty('workspaceId');
  });
  it('does not substitute another same-named expert for a missing original reference', () => {
    expect(() => prepareSavedTeam({ ...saved, memberIds: [''], missingRefs: ['expert:2222222222222222'] }, 'project', 'model')).toThrow('删除或不可用');
  });
  it('repairs exact missing slots without replacing metadata, source revision or native configuration', () => {
    const ref = saved.roleRefs.members[0];
    const broken = { ...saved, memberIds: [''], missingRefs: [ref] };
    expect(() => createTeamRepairRequest(broken, {}, 'same-request')).toThrow('每个失效角色');
    expect(() => createTeamRepairRequest(broken, { [ref]: null }, 'same-request')).toThrow('至少保留');
    expect(() => createTeamRepairRequest(broken, { [ref]: saved.coordinatorId }, 'same-request')).toThrow('各不相同');
    expect(() => createTeamRepairRequest(broken, { invented: 'new-expert' }, 'same-request')).toThrow('失效引用已变化');
    expect(createTeamRepairRequest(broken, { [ref]: 'new-expert' }, 'same-request')).toEqual({
      ...request, publication_id: 'same-request', base_revision: 3, ref: saved.source.ref,
      member_ids: ['new-expert'], repair_refs: { [ref]: 'new-expert' },
    });
    expect(broken.memberIds).toEqual(['']);
  });
  it('can remove one missing member and replace a coordinator without changing other roles or order', () => {
    const broken = { ...saved, coordinatorId: '', memberIds: ['', 'retained'],
      roleRefs: { coordinator: saved.roleRefs.coordinator, members: [...saved.roleRefs.members, 'expert:3333333333333333'] },
      missingRefs: [saved.roleRefs.coordinator, saved.roleRefs.members[0]] };
    const choices = { [saved.roleRefs.coordinator]: 'new-lead', [saved.roleRefs.members[0]]: null };
    const repaired = createTeamRepairRequest(broken, choices, 'request');
    expect(repaired.coordinator_id).toBe('new-lead');
    expect(repaired.member_ids).toEqual(['retained']);
    expect(repaired).not.toHaveProperty('collaboration');
    expect(repaired).not.toHaveProperty('context_sources');
    expect(() => createTeamRepairRequest(broken, { ...choices, [saved.roleRefs.coordinator]: null }, 'request')).toThrow('协调专家');
  });
  it('keeps reusable material requirements separate from this task files and temporary composition', () => {
    const context = { ref: 'context-store:2222222222222222', name: '业务依据', namespace: 'evidence', required: true,
      kind: 'task-file' as const, mode: 'whitelist' as const, expertIds: ['original-member'] };
    const draft = prepareSavedTeam({ ...saved, contextSources: [context] }, 'project', 'model');
    expect(draft.contextSources).toEqual([{ ref: context.ref, name: context.name, required: true, path: '' }]);
    expect(() => createExpertTeamRequest(draft, '核对资料', [], [])).toThrow('业务依据');
    const selected = { ...draft, contextSources: [{ ...draft.contextSources![0], path: ' business.md ' }] };
    expect(createExpertTeamRequest(selected, '核对资料', [], []).context_sources).toEqual([{ ref: context.ref, path: 'business.md' }]);
    expect(createExpertTeamRequest({ ...selected, source: undefined }, '临时组合', [], [])).not.toHaveProperty('context_sources');
    expect(context).not.toHaveProperty('path');
  });
  it('browses without writing and submits only the explicit publication payload', async () => {
    const response = { projectId: 'workmethods', revision: 3, teams: [saved], savedRef: saved.source.ref };
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify(response)));
    vi.stubGlobal('fetch', fetcher);
    await expect(fetchExpertTeamLibrary()).resolves.toEqual(response);
    expect(fetcher.mock.calls[0][1]).not.toHaveProperty('method');
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify(response)));
    await expect(saveExpertTeam(request)).resolves.toEqual(response);
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual(request);
    expect(fetcher.mock.calls[1][1].method).toBe('POST');
  });
  it('reads an explicitly prepared revision without replacing it with the current library head', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ projectId: 'workmethods', revision: 3, teams: [saved] })));
    vi.stubGlobal('fetch', fetcher);
    await fetchExpertTeamLibrary(undefined, 3);
    expect(String(fetcher.mock.calls[0][0])).toContain('/api/expert-teams/library?revision=3');
    expect(fetcher.mock.calls[0][1]).not.toHaveProperty('method');
  });
  it('preserves known rejection status and never automatically replays an unknown write', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ detail: { message: '原团队已修改' } }), { status: 409 }))
      .mockRejectedValueOnce(new TypeError('connection lost'));
    vi.stubGlobal('fetch', fetcher);
    await expect(saveExpertTeam(request)).rejects.toMatchObject({ status: 409, message: '原团队已修改' });
    await expect(saveExpertTeam(request)).rejects.toThrow('connection lost');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(new ExpertTeamSaveError('未确认', 502).status).toBe(502);
  });
  it('shows the rejected field instead of treating a validation failure as an unknown save', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: [
      { loc: ['body', 'collaboration', 'maxConcurrency'], msg: 'Input should be greater than 0' },
    ] }), { status: 422 })));
    await expect(saveExpertTeam(request)).rejects.toMatchObject({ status: 422,
      message: 'collaboration.maxConcurrency: Input should be greater than 0' });
  });
});

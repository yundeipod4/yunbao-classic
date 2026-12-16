import { describe, expect, it } from 'vitest';
import { expertMethodIssue, expertTeamIssue, expertTeamModelIssue,
  type Agent, type ExpertTeamDraft, type ExpertTeamModelCapabilities } from '@yunbao/workstation-shared-types';

// No React, Vue, ModelsManager, Composer, Port or browser globals are needed.
const team: ExpertTeamDraft = { workspaceId: 'workspace', coordinator: { expertId: 'lead', modelId: 'model' },
  members: [{ expertId: 'member', modelId: 'model' }], instructions: '' };
const roles: Pick<Agent, 'id' | 'name' | 'profileKind' | 'skills' | 'skillUsage'>[] = [
  { id: 'lead', name: '协调专家', profileKind: 'expert' },
  { id: 'member', name: '成员', profileKind: 'expert', skills: ['source/required', 'source/optional'],
    skillUsage: { 'source/required': { required: true, when: '核对结果' } } },
];
const model: ExpertTeamModelCapabilities = { id: 'model', available: true, modelKind: 'chat',
  effectiveCapabilities: { tools: true }, requestTransport: 'chat_completions' };

describe('shared role capability checks with shell-neutral product projections', () => {
  it('checks exact methods without requiring a UI Agent object or loading their bodies', () => {
    expect(expertMethodIssue(roles[1], null)).toContain('尚未核对');
    expect(expertMethodIssue(roles[1], ['another/required'])).toContain('source/required');
    expect(expertMethodIssue(roles[1], ['source/required'])).toBeNull();
    expect(expertTeamIssue(team, roles, [model], ['source/required'])).toBeNull();
    expect(roles[1].skills).toEqual(['source/required', 'source/optional']);
  });
  it.each([
    { ...model, available: false }, { ...model, modelKind: 'image' as const },
    { ...model, effectiveCapabilities: { tools: null } }, { ...model, requestTransport: undefined },
  ])('does not infer capabilities absent from the host projection: %j', candidate => {
    expect(expertTeamModelIssue(candidate)).not.toBeNull();
  });
  it('retains exact role/model identities rather than using names or the active global model', () => {
    expect(expertTeamIssue({ ...team, coordinator: { expertId: '协调专家', modelId: 'model' } }, roles, [model], ['source/required'])).toContain('专家已删除');
    expect(expertTeamIssue({ ...team, coordinator: { expertId: 'lead', modelId: 'wire-name' } }, roles, [model], ['source/required'])).toContain('真实模型');
    expect(expertTeamIssue(team, [{ ...roles[0], profileKind: 'execution' }, roles[1]], [model], ['source/required'])).toContain('专家已删除');
  });
  it('requires a project, distinct roles and a bounded team, without creating any state', () => {
    expect(expertTeamIssue({ ...team, workspaceId: '' }, roles, [model], ['source/required'])).toContain('项目');
    expect(expertTeamIssue({ ...team, members: [team.coordinator] }, roles, [model], ['source/required'])).toContain('重复');
    expect(expertTeamIssue({ ...team, members: [] }, roles, [model], ['source/required'])).toContain('1–16');
    expect(expertTeamIssue({ ...team, members: Array(17).fill(team.members[0]) }, roles, [model], ['source/required'])).toContain('1–16');
  });
});

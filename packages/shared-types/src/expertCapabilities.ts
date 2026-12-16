import type { Agent } from './agents';
import type { ExpertTeamDraft, ExpertTeamModelCapabilities, ProjectExpert } from './expertTeams';
import { AUTHORING_EXPERT_ID } from './expertTeams';

/** UI prechecks only. The accepting service still checks exact IDs, files and permissions. */
export function expertMethodIssue(agent: Pick<Agent, 'skills' | 'skillUsage'>, skillKeys: readonly string[] | null): string | null {
  const required = (agent.skills ?? []).filter(key => agent.skillUsage?.[key]?.required);
  if (!required.length) return null;
  if (skillKeys === null) return '必要技能尚未核对，请刷新后再召唤。';
  const missing = required.filter(key => !skillKeys.includes(key));
  return missing.length ? `缺少必要技能：${missing.join('、')}` : null;
}

export function expertTeamModelIssue(model: ExpertTeamModelCapabilities): string | null {
  if (!model.available) return '模型尚未可用';
  if ((model.modelKind ?? 'chat') !== 'chat') return '不是对话模型';
  if (model.effectiveCapabilities?.tools !== true) return '尚未确认支持工具';
  if (!['chat_completions', 'anthropic_messages'].includes(model.requestTransport ?? '')) return '模型请求协议尚不支持';
  return null;
}

export function expertTeamIssue(team: ExpertTeamDraft,
  agents: readonly (Pick<Agent, 'id' | 'name' | 'profileKind' | 'skills' | 'skillUsage'> | ProjectExpert)[],
  models: readonly ExpertTeamModelCapabilities[], skillKeys: readonly string[] | null): string | null {
  if (!team.workspaceId) return '请先选择项目';
  if (team.executorKind === 'flow') {
    if (!team.source.ref.startsWith('flow:')) return '请选择准确流程';
    const missing = team.contextSources?.find(item => item.required && !item.path.trim());
    if (missing) return `请为「${missing.name}」选择本次资料文件`;
    for (const role of team.members) {
      if (role.native && role.modelId === null) continue; // Node models belong to the original Flow.
      const model = models.find(item => item.id === role.modelId);
      const issue = model ? expertTeamModelIssue(model) : '请选择真实模型';
      if (issue) return `${role.name}：${issue}`;
      if (!role.native) {
        const agent = agents.find(item => item.id === role.expertId && item.profileKind === 'expert');
        if (!agent) return `${role.name}：专家已不可用`;
        const methodIssue = expertMethodIssue(agent, skillKeys);
        if (methodIssue) return `${role.name}：${methodIssue}`;
      }
    }
    return null;
  }
  if (team.authoringTarget && (team.builtin !== 'authoring' || !team.authoringTarget.source.ref.startsWith('expert:'))) return '定向修改需要原生专家及制作任务';
  if (Boolean(team.builtin === 'authoring')) {
    if (team.executorKind !== 'expert' || team.coordinator.expertId !== AUTHORING_EXPERT_ID
      || team.source || team.members.length || team.instructions || team.contextSources?.length) return '专家制作需要原内置身份，不能混入角色或团队配置';
    const model = models.find(item => item.id === team.coordinator.modelId);
    return model ? expertTeamModelIssue(model) : '请选择真实模型';
  }
  const missing = team.contextSources?.find(item => item.required && !item.path.trim());
  if (team.source && missing) return `请为「${missing.name}」选择本次资料文件`;
  const single = team.executorKind === 'expert';
  if (!team.coordinator.expertId) return single ? '请选择专家' : '请选择协调专家';
  if (single && (!team.source?.ref.startsWith('expert:') || team.members.length || team.instructions || team.contextSources?.length)) return '单专家任务需要原定义，不能混入团队配置';
  if (!single && (!team.members.length || team.members.length > 16 || team.source?.ref.startsWith('expert:'))) return '请选择 1–16 位成员及准确团队';
  const roles = [team.coordinator, ...team.members];
  if (new Set(roles.map(role => role.expertId)).size !== roles.length) return '协调专家与成员不能重复';
  for (const role of roles) {
    const agent = agents.find(item => item.id === role.expertId && item.profileKind === 'expert');
    if (!agent) return '所选专家已删除或不可用';
    if (single && (!('projectSource' in agent) || agent.projectSource.ref !== team.source?.ref)) return '所选专家与原定义不符';
    if ('projectSource' in agent) {
      if (!team.source) return '原生专家需先保存团队，再准备任务';
      if (agent.projectSource.projectId !== team.source.projectId || agent.projectSource.revision !== team.source.revision) return '专家定义修订已变化，请重新读取所选团队';
      if (agent.configurationIssue) return `${agent.name}：${agent.configurationIssue}`;
      if (!agent.runtime?.providerId || role.modelId !== agent.runtime.providerId) return `${agent.name}：模型必须沿用原专家配置`;
    }
    const methodIssue = expertMethodIssue(agent, skillKeys);
    if (methodIssue) return `${agent.name}：${methodIssue}`;
    const model = models.find(item => item.id === role.modelId);
    const modelIssue = model ? expertTeamModelIssue(model) : '请选择真实模型';
    if (modelIssue) return `${agent.name}：${modelIssue}`;
  }
  return null;
}

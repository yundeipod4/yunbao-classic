import type { Agent } from '../types';

export const BUILTIN_AGENT_ID = 'clutch-agent';

export function normalizeAgentDisplayName(name: string): string {
  return name.trim() === 'Clutch Agent' ? '云宝助手' : name;
}

export function getBuiltinAgent(): Agent {
  return {
    id: BUILTIN_AGENT_ID,
    name: '云宝助手',
    description: '云宝工作台内置通用智能体，使用当前选择的模型和云宝工具，在受监督的工作空间中执行任务。',
    markdownDoc: [
      '# 云宝助手',
      '',
      'You are 云宝助手, the default system agent for single-agent sessions.',
      '',
      '## Protocol',
      '- Understand the user\'s goal in the active workspace.',
      '- Propose clear, incremental steps before making changes.',
      '- Ask for approval when execution is risky or ambiguous.',
    ].join('\n'),
    lastModified: 'Built-in',
    avatar: '',
    deliverables: [],
    mcpTools: [],
    mcpServerIds: [],
    agentType: 'clutch',
    skills: [],
    builtin: true,
  };
}

export function mergeAgentsWithBuiltin(agents: Agent[]): Agent[] {
  const savedBuiltin = agents.find(
    (agent) => agent.id === BUILTIN_AGENT_ID,
  );
  const userAgents = agents.filter(
    (agent) => agent.id !== BUILTIN_AGENT_ID,
  );
  const base = getBuiltinAgent();
  const builtin = savedBuiltin
    ? {
        ...base,
        ...savedBuiltin,
        // ⭐ 强制云宝品牌，覆盖历史持久化的 "Clutch Agent" 旧名/旧描述/旧类型
        // （保留用户在此内置体上配过的 mcpTools/skills 等可编辑字段）
        name: base.name,
        description: base.description,
        agentType: base.agentType,
        id: BUILTIN_AGENT_ID,
        builtin: true,
      }
    : base;
  return [builtin, ...userAgents];
}

export function isBuiltinAgent(agent: Pick<Agent, 'id' | 'builtin'> | null | undefined): boolean {
  return Boolean(agent?.builtin || agent?.id === BUILTIN_AGENT_ID);
}

/** The default assistant retains its existing configurable capabilities. */
export function isReadonlyBuiltinExpert(agent: Pick<Agent, 'builtin' | 'profileKind'>): boolean {
  return agent.builtin === true && agent.profileKind === 'expert';
}

export function getAgentDisplayName(agent: Agent | undefined): string {
  if (!agent) return '—';
  return agent.name;
}

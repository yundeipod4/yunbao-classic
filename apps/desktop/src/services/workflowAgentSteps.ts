/** Resolve ordered workflow agent steps and in-progress step for chat Thinking UI. */

import type { Agent, YunbaoMessageEnvelope, YunbaoRunSnapshot } from '../types';
import { agentTypeFromAgent, agentTypeLabel, type AgentTypeId } from './agentTypes';
import type { CompilerWorkflow } from './workflowFormat';

/** Workflow projection only needs routing/display fields, not a full editable agent record. */
export type WorkflowAgentRecord = Pick<Agent, 'id' | 'name' | 'agentType' | 'aiEngine'>;

export interface WorkflowAgentStep {
  nodeId: string;
  label: string;
  agentRef: string;
  agentName: string;
  agentType: string;
  toolId: string;
}

export type WorkflowRunHistory = Pick<
  YunbaoRunSnapshot,
  'messageEnvelopes' | 'turns'
> & { coordination?: Pick<YunbaoRunSnapshot['coordination'], 'workflowStartMessageId'>;
  workflowStartMessageId?: string };

function workflowExecutionMessages(history: WorkflowRunHistory): readonly YunbaoMessageEnvelope[] {
  const startId = history.workflowStartMessageId ?? history.coordination?.workflowStartMessageId;
  if (!startId) return history.messageEnvelopes;
  const startIndex = history.messageEnvelopes.findIndex(message => message.messageId === startId);
  return history.messageEnvelopes.slice(startIndex >= 0 ? startIndex : 0).filter(message =>
    !message.workflow || message.workflow.startMessageId === startId);
}

const WORKFLOW_SYSTEM_AGENTS = new Set(['Builder', 'Orchestrator', 'Evaluator', 'Supervisor']);

const TOOL_LABELS: Record<string, string> = {
  clutch: '云宝',
  llm: '云宝',
  'claude-cli': 'Claude CLI',
  'ollama-cli': 'Ollama CLI',
  'antigravity-cli': 'Antigravity CLI',
  'codex-cli': 'Codex CLI',
  'opencode-cli': 'OpenCode CLI',
  'mimo-cli': 'MiMo Code CLI',
  'codebuddy-cli': 'CodeBuddy CLI',
  'grok-cli': 'Grok CLI',
  'agy-cli': 'Antigravity CLI',
  agy: 'Antigravity CLI',
};

export function workflowToolLabel(tool?: string): string {
  const key = (tool ?? '').trim().toLowerCase();
  if (!key) return '云宝';
  return TOOL_LABELS[key] ?? tool.trim();
}

export function isWorkflowSystemAgent(name: string | undefined): boolean {
  if (!name?.trim()) return false;
  return WORKFLOW_SYSTEM_AGENTS.has(name.trim());
}

/** Flow refine: pause mid-run, or tweak after passed/failed. */
export function isWorkflowRefineEligible(
  status: string | undefined,
  workflowId: string | null | undefined,
): boolean {
  if (!workflowId?.trim()) return false;
  return status === 'refining' || status === 'passed' || status === 'failed';
}

export function isWorkflowContinueMessage(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/^\/(continue|resume)\b/i.test(trimmed)) return true;
  return trimmed === '继续' || trimmed === '继续执行' || trimmed === '继续工作流';
}

export function isWorkflowRefineMessage(text: string, status: string | undefined): boolean {
  if (status === 'refining') return true;
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (isWorkflowContinueMessage(trimmed)) return true;
  return /^@\S/.test(trimmed);
}

export function shouldRouteWorkflowRefine(
  status: string | undefined,
  workflowId: string | null | undefined,
  text: string,
): boolean {
  if (!isWorkflowRefineEligible(status, workflowId)) return false;
  return isWorkflowRefineMessage(text, status);
}

export function parseWorkflowMention(
  text: string,
  steps: WorkflowAgentStep[],
): { mention: string | null; body: string } {
  const trimmed = text.trim();
  if (!trimmed.startsWith('@')) {
    return { mention: null, body: trimmed };
  }
  const rest = trimmed.slice(1).trimStart();
  const candidates = new Map<string, WorkflowAgentStep>();
  for (const step of steps) {
    if (step.label.trim()) candidates.set(step.label.trim(), step);
    if (step.agentName.trim()) candidates.set(step.agentName.trim(), step);
  }
  const sorted = [...candidates.keys()].sort((a, b) => b.length - a.length);
  for (const name of sorted) {
    if (rest === name || rest.startsWith(`${name} `)) {
      return { mention: name, body: rest.slice(name.length).trim() };
    }
  }
  const fallback = rest.match(/^(\S+)\s*(.*)$/s);
  if (!fallback) return { mention: null, body: trimmed };
  return { mention: fallback[1], body: fallback[2].trim() };
}

/** Resolve @mention in flow refine mode to a configured agent id. */
export function resolveWorkflowMentionAgentId(
  text: string,
  steps: WorkflowAgentStep[],
  agents: Agent[],
): string | null {
  const { mention } = parseWorkflowMention(text, steps);
  if (!mention) return null;
  const token = mention.trim();
  const lower = token.toLowerCase();
  // Match the backend's explicit-step precedence before matching Agent names.
  const labeled = steps.filter((step) => step.label.trim() === token);
  if (labeled.length) {
    return labeled.length === 1 ? resolveAgentRecord(labeled[0].agentRef, agents)?.id ?? null : null;
  }
  for (const step of steps) {
    if (
      step.agentName === token
      || step.label === token
      || step.agentName.toLowerCase() === lower
      || step.label.toLowerCase() === lower
    ) {
      const rec = resolveAgentRecord(step.agentRef, agents);
      if (rec?.id) return rec.id;
    }
  }
  const direct = agents.find(
    (agent) =>
      agent.id === token
      || agent.name === token
      || agent.name === token
      || agent.name.toLowerCase() === lower
      || agent.name.toLowerCase() === lower,
  );
  return direct?.id ?? null;
}

export function resolveAgentDisplayName(agentRef: string, agents: WorkflowAgentRecord[]): string {
  const matched = resolveAgentRecord(agentRef, agents);
  if (matched) return matched.name;
  return agentRef.trim();
}

/** Match execution configuration by the same exact ID/name rule as the runtime. */
export function resolveAgentRecord(agentRef: string, agents: WorkflowAgentRecord[]): WorkflowAgentRecord | undefined {
  const ref = agentRef.trim();
  if (!ref) return undefined;
  const lower = ref.toLowerCase();
  return agents.find(agent => agent.id === ref || agent.name === ref)
    ?? agents.find(agent => agent.id.toLowerCase() === lower || agent.name.toLowerCase() === lower);
}

function nodeToolToAgentTypeId(tool?: string): AgentTypeId {
  const key = (tool ?? '').trim().toLowerCase();
  if (key === 'claude-cli') return 'claude-cli';
  if (key === 'ollama-cli' || key === 'ollama') return 'ollama-cli';
  if (key === 'antigravity-cli' || key === 'agy-cli' || key === 'agy') return 'antigravity-cli';
  if (key === 'codex-cli' || key === 'codex') return 'codex-cli';
  if (key === 'aider-cli' || key === 'aider') return 'aider-cli';
  return 'clutch';
}

function resolveStepAgentType(agentRef: string, tool: string | undefined, agents: WorkflowAgentRecord[]): {
  agentType: string;
  toolId: string;
} {
  const matched = resolveAgentRecord(agentRef, agents);
  const typeId = matched ? agentTypeFromAgent(matched) : nodeToolToAgentTypeId(tool);
  return {
    agentType: agentTypeLabel(typeId),
    toolId: typeId,
  };
}

export function findWorkflowStep(
  steps: readonly WorkflowAgentStep[],
  params: { activeNodeId?: string; activeAgentName?: string },
): WorkflowAgentStep | undefined {
  const { activeNodeId, activeAgentName } = params;
  if (activeNodeId) {
    const byNode = steps.find((step) => step.nodeId === activeNodeId);
    if (byNode) return byNode;
  }
  const ref = (activeAgentName ?? '').trim().toLowerCase();
  if (!ref) return undefined;
  const exact = steps.filter(
    (step) =>
      step.agentName.toLowerCase() === ref
      || step.agentRef.toLowerCase() === ref
      || step.label.toLowerCase() === ref,
  );
  if (exact.length) return exact.length === 1 ? exact[0] : undefined;
  const compatible = steps.filter(step => [step.agentName, step.agentRef].some(value =>
    value && (value.toLowerCase().includes(ref) || ref.includes(value.toLowerCase()))));
  return compatible.length === 1 ? compatible[0] : undefined;
}

export function orderedWorkflowAgentSteps(
  workflow: CompilerWorkflow,
  agents: WorkflowAgentRecord[],
): WorkflowAgentStep[] {
  const agentNodes = workflow.nodes.filter((node) => node.type === 'agent_task');
  if (agentNodes.length === 0) return [];

  const nodeById = new Map(agentNodes.map((node) => [node.id, node]));
  const edgesBySource = new Map<string, string[]>();
  for (const edge of workflow.edges) {
    const targets = edgesBySource.get(edge.source) ?? [];
    targets.push(edge.target);
    edgesBySource.set(edge.source, targets);
  }

  const ordered: WorkflowAgentStep[] = [];
  const visited = new Set<string>();
  const queue = ['start'];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const target of edgesBySource.get(current) ?? []) {
      if (visited.has(target) || target === 'end') continue;
      visited.add(target);
      const node = nodeById.get(target);
      if (node) {
        const data = node.data as { label?: string; agent?: string; tool?: string };
        const agentRef = String(data.agent ?? '').trim() || 'clutch-agent';
        const label = String(data.label ?? node.id);
        const tool = String(data.tool ?? 'clutch').trim().toLowerCase() || 'clutch';
        const { agentType, toolId } = resolveStepAgentType(agentRef, tool, agents);
        ordered.push({
          nodeId: node.id,
          label,
          agentRef,
          agentName: resolveAgentDisplayName(agentRef, agents),
          agentType,
          toolId,
        });
      }
      queue.push(target);
    }
  }

  if (ordered.length > 0) return ordered;

  return agentNodes.map((node) => {
    const data = node.data as { label?: string; agent?: string; tool?: string };
    const agentRef = String(data.agent ?? '').trim() || 'clutch-agent';
    const label = String(data.label ?? node.id);
    const tool = String(data.tool ?? 'clutch').trim().toLowerCase() || 'clutch';
    const { agentType, toolId } = resolveStepAgentType(agentRef, tool, agents);
    return {
      nodeId: node.id,
      label,
      agentRef,
      agentName: resolveAgentDisplayName(agentRef, agents),
      agentType,
      toolId,
    };
  });
}

/** First in-progress workflow step — prefers backend active node, then reply count. */
export function resolveInProgressWorkflowStep(
  steps: readonly WorkflowAgentStep[],
  history: WorkflowRunHistory,
  options?: { activeNodeId?: string; activeAgentName?: string },
): WorkflowAgentStep | null {
  if (steps.length === 0) return null;

  const fromActive = findWorkflowStep(steps, {
    activeNodeId: options?.activeNodeId,
    activeAgentName: options?.activeAgentName,
  });
  if (fromActive) return fromActive;

  const messages = workflowExecutionMessages(history);
  const lastUserIndex = findLastMessageIndex(messages, (message) => message.origin === 'user');
  const afterUser = messages.slice(lastUserIndex + 1);
  const agentReplyCount = afterUser.filter(
    (message) => message.origin === 'assistant' && message.workflow?.completed !== false,
  ).length;
  if (agentReplyCount >= steps.length) return null;
  return steps[agentReplyCount] ?? null;
}

/** Map workflow agent reply index (after latest user message) for agent-type labels. */
export function buildWorkflowReplyStepIndex(
  steps: readonly WorkflowAgentStep[],
  history: WorkflowRunHistory,
): Map<string, number> {
  const map = new Map<string, number>();
  if (steps.length === 0) return map;
  const messages = workflowExecutionMessages(history);

  const indexByName = new Map<string, number>();
  const ambiguousNames = new Set<string>();
  steps.forEach((step, idx) => {
    if (step.agentName) {
      const name = step.agentName.toLowerCase();
      if (indexByName.has(name)) ambiguousNames.add(name);
      indexByName.set(name, idx);
    }
    if (step.label) indexByName.set(step.label.toLowerCase(), idx);
  });

  for (const message of messages) {
    if (message.origin !== 'assistant') continue;
    if (message.workflow) {
      const index = steps.findIndex(step => step.nodeId === message.workflow!.nodeId);
      if (index >= 0 && message.workflow.completed) map.set(message.messageId, index);
      continue;
    }
    const lowerAgent = (message.actorName ?? '').trim().toLowerCase();
    if (indexByName.has(lowerAgent) && !ambiguousNames.has(lowerAgent)) {
      map.set(message.messageId, indexByName.get(lowerAgent)!);
    }
  }

  const lastUserIndex = findLastMessageIndex(messages, (message) => message.origin === 'user');
  let replyIndex = 0;
  for (const message of messages.slice(lastUserIndex + 1)) {
    if (message.origin !== 'assistant' || message.workflow) continue;
    if (!map.has(message.messageId)) {
      map.set(message.messageId, replyIndex);
      replyIndex += 1;
    }
  }
  return map;
}

/** ES2022-compatible equivalent of Array.findLastIndex for message history. */
export function findLastMessageIndex<T>(
  messages: readonly T[],
  predicate: (message: T) => boolean,
): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (predicate(messages[index])) return index;
  }
  return -1;
}

export type WorkflowStepExecutionStatus = 'pending' | 'in_progress' | 'completed' | 'passed' | 'failed';

function workflowStepIndex(steps: readonly WorkflowAgentStep[], nodeId: string): number {
  return steps.findIndex((step) => step.nodeId === nodeId);
}

/** Per-node execution status for Overview / Flow step lists. */
export function resolveWorkflowStepStatuses(
  steps: readonly WorkflowAgentStep[],
  history: WorkflowRunHistory,
  options: {
    activeNodeId?: string;
    activeAgentName?: string;
    runStatus?: string;
  } = {},
): Map<string, WorkflowStepExecutionStatus> {
  const statuses = new Map<string, WorkflowStepExecutionStatus>();
  if (steps.length === 0) return statuses;

  const runStatus = (options.runStatus ?? 'idle').trim().toLowerCase();
  const isActiveRun = runStatus === 'running' || runStatus === 'awaiting_human' || runStatus === 'refining';
  const isPassedRun = runStatus === 'passed';
  const isFailedRun = runStatus === 'failed';

  const replyIndex = buildWorkflowReplyStepIndex(steps, history);
  const messagesById = new Map(history.messageEnvelopes.map((message) => [
    message.messageId,
    message,
  ]));
  const messagesByStep = new Map<number, YunbaoMessageEnvelope>();
  for (const [messageId, stepIndex] of replyIndex) {
    const message = messagesById.get(messageId);
    if (message) messagesByStep.set(stepIndex, message);
  }
  const failedMessageIds = new Set(history.turns.flatMap((turn) => (
    turn.blocks
      .filter((block) => block.lifecycle === 'failed' || block.kind === 'error')
      .map((block) => block.messageId)
  )));

  const inProgressStep = isActiveRun
    ? resolveInProgressWorkflowStep(steps, history, {
        activeNodeId: options.activeNodeId,
        activeAgentName: options.activeAgentName,
      })
    : null;
  const inProgressIndex = inProgressStep
    ? workflowStepIndex(steps, inProgressStep.nodeId)
    : -1;

  const failedStepIndex = (() => {
    for (let index = 0; index < steps.length; index += 1) {
      const message = messagesByStep.get(index);
      if (message && failedMessageIds.has(message.messageId)) return index;
    }
    if (isFailedRun) {
      const activeIndex = options.activeNodeId
        ? workflowStepIndex(steps, options.activeNodeId)
        : inProgressIndex;
      if (activeIndex >= 0) return activeIndex;
    }
    return -1;
  })();

  steps.forEach((step, index) => {
    if (failedStepIndex >= 0 && index === failedStepIndex) {
      statuses.set(step.nodeId, 'failed');
      return;
    }
    if (failedStepIndex >= 0 && index > failedStepIndex) {
      statuses.set(step.nodeId, 'pending');
      return;
    }

    if (inProgressIndex >= 0 && index === inProgressIndex && isActiveRun) {
      statuses.set(step.nodeId, 'in_progress');
      return;
    }

    const hasReply = messagesByStep.has(index) || (inProgressIndex >= 0 && index < inProgressIndex);
    if (!hasReply) {
      statuses.set(step.nodeId, 'pending');
      return;
    }

    if (isPassedRun) {
      statuses.set(step.nodeId, 'passed');
      return;
    }

    statuses.set(step.nodeId, 'completed');
  });

  return statuses;
}

import { describe, expect, it } from 'vitest';

import type { ChatMessage } from '../types';
import { canonicalSnapshotForMessages } from '../testSupport/canonicalProjectionFixtures';
import {
  buildWorkflowReplyStepIndex,
  findWorkflowStep,
  orderedWorkflowAgentSteps,
  resolveAgentRecord,
  resolveInProgressWorkflowStep,
  resolveWorkflowStepStatuses,
  resolveWorkflowMentionAgentId,
  workflowToolLabel,
} from './workflowAgentSteps';
import type { CompilerWorkflow } from './workflowFormat';

const workflow: CompilerWorkflow = {
  id: 'weather-to-vision',
  name: 'Weather-to-Vision',
  version: 1,
  nodes: [
    { id: 'n1', type: 'agent_task', data: { label: 'Research', agent: 'agent-a', tool: 'llm' } },
    { id: 'n2', type: 'agent_task', data: { label: 'Draw', agent: 'agent-b', tool: 'llm' } },
    { id: 'end', type: 'end', data: {} },
  ],
  edges: [
    { id: 'e1', source: 'start', target: 'n1' },
    { id: 'e2', source: 'n1', target: 'n2' },
    { id: 'e3', source: 'n2', target: 'end' },
  ],
};

const agents = [
  { id: 'agent-a', name: 'The Researcher', agentType: 'claude-cli' },
  { id: 'agent-b', name: 'The Artist', agentType: 'clutch', modelId: 'agnes-image' },
] as const;

function history(
  messages: readonly ChatMessage[],
  status: 'idle' | 'running' | 'passed' | 'failed' = 'idle',
) {
  const snapshot = canonicalSnapshotForMessages(messages, status);
  return {
    messageEnvelopes: snapshot.messageEnvelopes,
    turns: snapshot.turns,
  };
}

describe('workflowAgentSteps', () => {
  it('does not present a fuzzy executor reference as a usable configuration', () => {
    const configured = [{ id: 'clutch-agent', name: '云宝助手', agentType: 'clutch' }];
    expect(resolveAgentRecord('clutch', configured)).toBeUndefined();
    expect(resolveAgentRecord('CLUTCH-AGENT', configured)?.id).toBe('clutch-agent');
  });
  it('presents an unbound step as the actual default Yunbao executor', () => {
    const steps = orderedWorkflowAgentSteps({ ...workflow, nodes: workflow.nodes.map(node =>
      node.type === 'agent_task' ? { ...node, data: { ...node.data, agent: '' } } : node),
    }, [{ id: 'clutch-agent', name: '云宝助手', agentType: 'clutch' }]);
    expect(steps.map(step => step.agentRef)).toEqual(['clutch-agent', 'clutch-agent']);
    expect(steps.map(step => step.agentName)).toEqual(['云宝助手', '云宝助手']);
  });
  it('does not guess the first step from a shared executor name', () => {
    const steps = orderedWorkflowAgentSteps({ ...workflow, nodes: workflow.nodes.map(node =>
      node.type === 'agent_task' ? { ...node, data: { ...node.data, agent: 'clutch-agent' } } : node),
    }, [{ id: 'clutch-agent', name: '云宝助手', agentType: 'clutch' }]);
    expect(findWorkflowStep(steps, { activeAgentName: '云宝助手' })).toBeUndefined();
    expect(findWorkflowStep(steps, { activeNodeId: 'n2', activeAgentName: '云宝助手' })?.nodeId).toBe('n2');
  });
  it('does not project old SOP results or a pending question into the current execution', () => {
    const steps = orderedWorkflowAgentSteps(workflow, [...agents]);
    const messages: ChatMessage[] = [
      { id: 'old', agent: 'The Researcher', text: '旧执行', timestamp: '1',
        metadata: { workflow: { nodeId: 'n1', startMessageId: 'old-start', completed: true } } },
      { id: 'new-start', agent: 'User', text: '新的执行', timestamp: '2' },
      { id: 'pending', agent: 'The Researcher', text: '待回答', timestamp: '3',
        metadata: { workflow: { nodeId: 'n1', startMessageId: 'new-start', completed: false } } },
    ];
    const current = { ...history(messages, 'running'), workflowStartMessageId: 'new-start' };
    const statuses = resolveWorkflowStepStatuses(steps, current, { runStatus: 'running' });
    expect(statuses.get('n1')).toBe('in_progress');
    expect(statuses.get('n2')).toBe('pending');
    expect(buildWorkflowReplyStepIndex(steps, current).has('old')).toBe(false);
    expect(resolveInProgressWorkflowStep(steps, current)?.nodeId).toBe('n1');
  });
  it('uses node identity when every SOP step is executed by the same Yunbao agent', () => {
    const steps = orderedWorkflowAgentSteps({ ...workflow, nodes: workflow.nodes.map(node =>
      node.type === 'agent_task' ? { ...node, data: { ...node.data, agent: 'clutch-agent' } } : node),
    }, [{ id: 'clutch-agent', name: '云宝助手', agentType: 'clutch' }]);
    const snapshot = history([
      { id: 'user', agent: 'User', text: '执行 SOP', timestamp: '0' },
      { id: 'first', agent: '云宝助手', text: '初稿', timestamp: '1',
        metadata: { workflow: { nodeId: 'n1', startMessageId: 'user', completed: true } } },
      { id: 'answer', agent: '云宝助手', text: '已回答问题', timestamp: '2',
        metadata: { workflow: { nodeId: 'n2', startMessageId: 'user', completed: false } } },
      { id: 'second', agent: '云宝助手', text: '终稿', timestamp: '3',
        metadata: { workflow: { nodeId: 'n2', startMessageId: 'user', completed: true } } },
    ]);
    const index = buildWorkflowReplyStepIndex(steps, snapshot);
    expect(index.get('first')).toBe(0);
    expect(index.get('second')).toBe(1);
    expect(index.has('answer')).toBe(false);
  });
  it('resolves an explicit step label before another steps Agent name', () => {
    const configured = [
      { id: 'agent-a', name: 'Draw', agentType: 'clutch' },
      { id: 'agent-b', name: 'Artist', agentType: 'clutch' },
    ].map(agent => ({ ...agent, description: '', markdownDoc: '', lastModified: '', avatar: '', deliverables: [] }));
    const steps = orderedWorkflowAgentSteps({ ...workflow, nodes: [
      { id: 'n1', type: 'agent_task', data: { label: 'Research', agent: 'agent-a' } },
      { id: 'n2', type: 'agent_task', data: { label: 'Draw', agent: 'agent-b' } },
    ] }, configured);
    expect(resolveWorkflowMentionAgentId('@Draw 核验材料', steps, configured)).toBe('agent-b');
  });
  it('orders agent steps from start and resolves display names', () => {
    const steps = orderedWorkflowAgentSteps(workflow, [...agents]);
    expect(steps.map((step) => step.agentName)).toEqual(['The Researcher', 'The Artist']);
    expect(steps[0].agentType).toBe('Claude CLI');
    expect(steps[0].toolId).toBe('claude-cli');
    expect(steps[1].agentType).toBe('云宝');
  });

  it('resolves agent type from configured agent when workflow tool is llm', () => {
    const steps = orderedWorkflowAgentSteps(workflow, [...agents]);
    expect(steps[0].toolId).toBe('claude-cli');
    expect(steps[0].agentType).toBe('Claude CLI');
  });

  it('maps workflow tool ids to labels', () => {
    expect(workflowToolLabel('claude-cli')).toBe('Claude CLI');
    expect(workflowToolLabel('clutch')).toBe('云宝');
  });

  it('prefers active node over reply-count when backend is on a later step', () => {
    const steps = orderedWorkflowAgentSteps(workflow, [...agents]);
    const messages: ChatMessage[] = [
      { id: 'u1', agent: 'User', text: 'hello', timestamp: '1' },
    ];
    const inProgress = resolveInProgressWorkflowStep(steps, history(messages), {
      activeNodeId: 'n2',
      activeAgentName: 'The Artist',
    });
    expect(inProgress?.agentName).toBe('The Artist');
    expect(inProgress?.toolId).toBe('clutch');
  });

  it('picks first step before any agent reply', () => {
    const steps = orderedWorkflowAgentSteps(workflow, [...agents]);
    const beforeReply: ChatMessage[] = [
      { id: 'u1', agent: 'User', text: 'hello', timestamp: '1' },
    ];
    expect(resolveInProgressWorkflowStep(steps, history(beforeReply))?.agentName).toBe('The Researcher');
    expect(resolveInProgressWorkflowStep(steps, history(beforeReply))?.toolId).toBe('claude-cli');
  });

  it('picks in-progress step by reply count, not agent name spelling', () => {
    const steps = orderedWorkflowAgentSteps(workflow, [...agents]);
    const afterFirst: ChatMessage[] = [
      { id: 'u1', agent: 'User', text: 'hello', timestamp: '1' },
      { id: 'a1', agent: 'The Researcher', text: 'weather', timestamp: '2' },
    ];
    expect(resolveInProgressWorkflowStep(steps, history(afterFirst))?.agentName).toBe('The Artist');
  });

  it('builds per-message workflow step index', () => {
    const steps = orderedWorkflowAgentSteps(workflow, [...agents]);
    const messages: ChatMessage[] = [
      { id: 'u1', agent: 'User', text: 'hello', timestamp: '1' },
      { id: 'a1', agent: 'The Researcher', text: 'weather', timestamp: '2' },
      { id: 'a2', agent: 'The Artist', text: 'image', timestamp: '3' },
    ];
    const index = buildWorkflowReplyStepIndex(steps, history(messages));
    expect(index.get('a1')).toBe(0);
    expect(index.get('a2')).toBe(1);
  });

  it('resolves workflow step statuses for running and completed runs', () => {
    const steps = orderedWorkflowAgentSteps(workflow, [...agents]);
    const runningMessages: ChatMessage[] = [
      { id: 'u1', agent: 'User', text: 'hello', timestamp: '1' },
      { id: 'a1', agent: 'The Researcher', text: 'weather', timestamp: '2' },
    ];
    const running = resolveWorkflowStepStatuses(steps, history(runningMessages, 'running'), {
      activeNodeId: 'n2',
      runStatus: 'running',
    });
    expect(running.get('n1')).toBe('completed');
    expect(running.get('n2')).toBe('in_progress');

    const passed = resolveWorkflowStepStatuses(steps, history(runningMessages, 'passed'), {
      runStatus: 'passed',
    });
    expect(passed.get('n1')).toBe('passed');

    const failedMessages: ChatMessage[] = [
      ...runningMessages,
      { id: 'a2', agent: 'The Artist', text: 'nope', timestamp: '3', status: 'FAILED' },
    ];
    const failed = resolveWorkflowStepStatuses(steps, history(failedMessages, 'failed'), {
      activeNodeId: 'n2',
      runStatus: 'failed',
    });
    expect(failed.get('n1')).toBe('completed');
    expect(failed.get('n2')).toBe('failed');
  });
});

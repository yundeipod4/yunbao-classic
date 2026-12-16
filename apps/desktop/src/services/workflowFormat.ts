/**
 * Canvas ↔ compiler JSON mapping.
 *
 * Supported on the visual canvas: agent_task, human_gate, check, end.
 * Approval and check nodes may branch through typed conditional edges.
 */

import type { EdgeWhen, WorkflowCheck, WorkflowDef, WorkflowStep } from '../types';

export interface CompilerNode {
  id: string;
  type: string;
  position?: { x: number; y: number };
  data: Record<string, unknown>;
}

export interface CompilerEdge {
  id: string;
  source: string;
  target: string;
  data?: { when?: string | EdgeWhen[] };
}

export interface CompilerWorkflow {
  id: string;
  name: string;
  version: number;
  nodes: CompilerNode[];
  edges: CompilerEdge[];
  icon?: string;
  description?: string;
}

type WorkflowGraphForCanvas = {
  nodes: Array<Pick<CompilerNode, 'id' | 'type'>>;
  edges: CompilerEdge[];
};

const CANVAS_NODE_TYPES = new Set(['agent_task', 'human_gate', 'check', 'end']);
const GATE_WHEN_VALUES = new Set<EdgeWhen>(['approve', 'reject', 'retry']);
const CHECK_WHEN_VALUES = new Set<EdgeWhen>(['passed', 'failed']);
const MAX_BRANCH_OUT = 3;

export type CanvasIncompatibility =
  | { kind: 'multiple_end_nodes'; count: number }
  | { kind: 'unsupported_node_type'; nodeId: string; nodeType: string }
  | { kind: 'conditional_edge_on_linear'; edgeId: string; source: string; target: string; when: string }
  | { kind: 'invalid_start'; outDegree: number }
  | { kind: 'invalid_end'; nodeId: string; inDegree: number }
  | { kind: 'excessive_branching'; nodeId: string; outDegree: number; nodeType: string }
  | { kind: 'merge_or_cycle'; nodeId: string; inDegree: number }
  | { kind: 'isolated_node'; nodeId: string };

function slugId(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return base || `step-${Date.now()}`;
}

export function getCanvasIncompatibilities(
  workflow: WorkflowGraphForCanvas,
): CanvasIncompatibility[] {
  const reasons: CanvasIncompatibility[] = [];
  const endNodes = workflow.nodes.filter((node) => node.type === 'end');
  if (endNodes.length !== 1) {
    reasons.push({ kind: 'multiple_end_nodes', count: endNodes.length });
  }

  const nodeMap = new Map(workflow.nodes.map((node) => [node.id, node]));
  for (const node of workflow.nodes) {
    if (!CANVAS_NODE_TYPES.has(node.type)) {
      reasons.push({
        kind: 'unsupported_node_type',
        nodeId: node.id,
        nodeType: node.type,
      });
    }
  }

  const outCount: Record<string, number> = {};
  const inCount: Record<string, number> = {};
  for (const edge of workflow.edges) {
    outCount[edge.source] = (outCount[edge.source] ?? 0) + 1;
    inCount[edge.target] = (inCount[edge.target] ?? 0) + 1;
  }

  const startOut = outCount.start ?? 0;
  if (startOut !== 1) {
    reasons.push({ kind: 'invalid_start', outDegree: startOut });
  }

  for (const edge of workflow.edges) {
    if (!edge.data?.when) continue;
    const sourceNode = nodeMap.get(edge.source);
    if (!sourceNode) continue;
    const whenValues = Array.isArray(edge.data.when)
      ? edge.data.when
      : [edge.data.when as EdgeWhen];
    const valid = whenValues.every((when) => {
      if (sourceNode.type === 'human_gate') return GATE_WHEN_VALUES.has(when);
      if (sourceNode.type === 'check') return CHECK_WHEN_VALUES.has(when);
      return false;
    });
    if (!valid) {
      reasons.push({
        kind: 'conditional_edge_on_linear',
        edgeId: edge.id,
        source: edge.source,
        target: edge.target,
        when: String(edge.data.when),
      });
    }
  }

  const agentNodes = workflow.nodes.filter((node) => node.type === 'agent_task');
  if (agentNodes.length === 0 && endNodes.length === 1) {
    const endId = endNodes[0].id;
    const endIn = inCount[endId] ?? 0;
    const hasStartToEnd = workflow.edges.some(
      (edge) => edge.source === 'start' && edge.target === endId,
    );
    if (!(endIn >= 1 && hasStartToEnd)) {
      reasons.push({ kind: 'invalid_end', nodeId: endId, inDegree: endIn });
    }
    return reasons;
  }

  for (const node of workflow.nodes) {
    if (node.type === 'end') {
      const endIn = inCount[node.id] ?? 0;
      if (endIn < 1) {
        reasons.push({ kind: 'invalid_end', nodeId: node.id, inDegree: endIn });
      }
      continue;
    }
    if (node.type === 'start') continue;
    const outgoing = outCount[node.id] ?? 0;
    const incoming = inCount[node.id] ?? 0;
    if (outgoing > MAX_BRANCH_OUT) {
      reasons.push({
        kind: 'excessive_branching',
        nodeId: node.id,
        outDegree: outgoing,
        nodeType: node.type,
      });
    }
    if (incoming > 1) {
      const nonConditionalIncoming = workflow.edges
        .filter((edge) => edge.target === node.id)
        .filter((edge) => {
          const source = nodeMap.get(edge.source);
          return source && source.type !== 'human_gate' && source.type !== 'check';
        });
      if (nonConditionalIncoming.length > 1) {
        reasons.push({ kind: 'merge_or_cycle', nodeId: node.id, inDegree: incoming });
      }
    }
    if (outgoing === 0 && incoming === 0) {
      reasons.push({ kind: 'isolated_node', nodeId: node.id });
    }
  }

  return reasons;
}

export function formatCanvasIncompatibilities(reasons: CanvasIncompatibility[]): string {
  return reasons
    .map((reason) => {
      switch (reason.kind) {
        case 'multiple_end_nodes':
          return `end nodes: ${reason.count} (need 1)`;
        case 'unsupported_node_type':
          return `node ${reason.nodeId} (${reason.nodeType})`;
        case 'conditional_edge_on_linear':
          return `edge ${reason.edgeId} ${reason.source}→${reason.target} (when:${reason.when})`;
        case 'invalid_start':
          return `start out-degree ${reason.outDegree} (need 1)`;
        case 'invalid_end':
          return `end ${reason.nodeId} in-degree ${reason.inDegree} (need at least 1)`;
        case 'excessive_branching':
          return `node ${reason.nodeId} (${reason.nodeType}) has ${reason.outDegree} outgoing (max ${MAX_BRANCH_OUT})`;
        case 'merge_or_cycle':
          return `node ${reason.nodeId} merge/cycle (in:${reason.inDegree})`;
        case 'isolated_node':
          return `node ${reason.nodeId} isolated`;
        default:
          return 'unknown';
      }
    })
    .join('; ');
}

export function isCanvasCompatible(
  workflow: WorkflowGraphForCanvas,
): boolean {
  return getCanvasIncompatibilities(workflow).length === 0;
}

export function validWhenValues(nodeType: string | undefined): EdgeWhen[] {
  if (nodeType === 'human_gate') return ['approve', 'reject', 'retry'];
  if (nodeType === 'check') return ['passed', 'failed'];
  return [];
}

export function compilerToCanvas(workflow: CompilerWorkflow, icon = 'account_tree'): WorkflowDef {
  const entryId = workflow.edges.find(edge => edge.source === 'start')?.target;
  const terminalId = workflow.nodes.find(node => node.type === 'end')?.id;
  const canvasNodes = workflow.nodes.filter(
    (node) => CANVAS_NODE_TYPES.has(node.type) && node.type !== 'end',
  ).sort((a, b) => Number(b.id === entryId) - Number(a.id === entryId));

  const steps: WorkflowStep[] = canvasNodes.map((node) => {
    const data = node.data as {
      label?: string;
      agent?: string;
      tool?: string;
      instruction?: string;
      checks?: WorkflowCheck[];
    };
    const incoming = workflow.edges.filter((edge) => edge.target === node.id);
    const outgoing = workflow.edges.filter((edge) => edge.source === node.id);
    const edgeWhen: Record<string, EdgeWhen[]> = {};
    for (const edge of outgoing) {
      if (!edge.data?.when) continue;
      const values = Array.isArray(edge.data.when)
        ? edge.data.when
        : [edge.data.when as EdgeWhen];
      const target = edge.target === terminalId ? 'end' : edge.target;
      edgeWhen[target] = [...new Set([...(edgeWhen[target] ?? []), ...values])];
    }

    return {
      id: node.id,
      name: data.label ?? node.id,
      nodeType: node.type === 'human_gate' || node.type === 'check'
        ? node.type
        : 'agent_task',
      agent: data.agent ?? '',
      aiTool: data.tool,
      description: data.instruction ?? '',
      checks: node.type === 'check' && Array.isArray(data.checks)
        ? data.checks
        : undefined,
      nextSteps: [...new Set(outgoing.map((edge) => edge.target === terminalId ? 'end' : edge.target))],
      edgeWhen: Object.keys(edgeWhen).length > 0 ? edgeWhen : undefined,
      position: node.position,
      fromSteps: incoming.map((edge) => edge.source).filter((source) => source !== 'start'),
    } as WorkflowStep & { fromSteps?: string[] };
  });

  return {
    id: workflow.id,
    name: workflow.name,
    lastDeployed: '—',
    isActive: false,
    icon: workflow.icon ?? icon,
    description: workflow.description ?? '',
    steps,
  };
}

export function canvasToCompiler(
  canvas: WorkflowDef,
  base?: Partial<CompilerWorkflow>,
): CompilerWorkflow {
  const compilerNodes: CompilerNode[] = canvas.steps.map((step, index) => {
    const nodeType = step.nodeType ?? 'agent_task';
    const position = step.position ?? { x: 250, y: index * 120 + 80 };
    if (nodeType === 'human_gate' || nodeType === 'check') {
      return {
        id: String(step.id),
        type: nodeType,
        position,
        data: {
          label: step.name || (nodeType === 'human_gate' ? 'Human Approval' : 'Check'),
          ...(nodeType === 'check' ? { checks: step.checks ?? [] } : {}),
        },
      };
    }
    return {
      id: String(step.id),
      type: 'agent_task',
      position,
      data: {
        label: step.name,
        agent: step.agent,
        ...(step.aiTool ? { tool: step.aiTool } : {}),
        instruction: step.description || step.name,
      },
    };
  });

  const endNode: CompilerNode = base?.nodes?.find(node => node.type === 'end') ?? {
    id: 'end',
    type: 'end',
    position: { x: 250, y: canvas.steps.length * 120 + 80 },
    data: { label: 'Finish' },
  };
  const edges: CompilerEdge[] = [];
  let edgeIndex = 1;
  if (canvas.steps.length === 0) {
    edges.push({ id: `e${edgeIndex++}`, source: 'start', target: endNode.id });
  } else {
    edges.push({
      id: `e${edgeIndex++}`,
      source: 'start',
      target: String(canvas.steps[0].id),
    });
  }

  for (const step of canvas.steps) {
    const edgeWhen = step.edgeWhen;
    for (const target of step.nextSteps ?? []) {
      const targetId = String(target) === 'end' ? endNode.id : String(target);
      const whenValues = edgeWhen?.[String(target)];
      if (whenValues?.length) {
        for (const when of whenValues) {
          edges.push({
            id: `e${edgeIndex++}`,
            source: String(step.id),
            target: targetId,
            data: { when },
          });
        }
      } else {
        edges.push({
          id: `e${edgeIndex++}`,
          source: String(step.id),
          target: targetId,
        });
      }
    }
  }

  if (!edges.some((edge) => edge.target === endNode.id) && canvas.steps.length > 0) {
    const sourcesWithEdges = new Set(edges.map((edge) => edge.source));
    for (const step of canvas.steps.filter(
      (candidate) => !sourcesWithEdges.has(String(candidate.id)),
    )) {
      edges.push({
        id: `e${edgeIndex++}`,
        source: String(step.id),
        target: endNode.id,
      });
    }
  }

  const rawId = canvas.id || slugId(canvas.name);
  const id = rawId.match(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) ? rawId : slugId(canvas.name);
  return {
    id,
    name: canvas.name,
    version: base?.version ?? 1,
    nodes: [...compilerNodes, endNode],
    edges,
    icon: canvas.icon,
    description: canvas.description,
  };
}

export function parseCompilerJson(text: string): CompilerWorkflow {
  const parsed = JSON.parse(text) as CompilerWorkflow;
  if (typeof parsed?.id !== 'string' || !parsed.id.trim() || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) {
    throw new Error('JSON must contain id, nodes, and edges fields');
  }
  if (parsed.nodes.some(node => !node || typeof node.id !== 'string' || typeof node.type !== 'string' || !node.data || typeof node.data !== 'object' || Array.isArray(node.data))
    || parsed.edges.some(edge => !edge || typeof edge.id !== 'string' || typeof edge.source !== 'string' || typeof edge.target !== 'string')) {
    throw new Error('JSON nodes and edges must contain valid IDs, types and node data');
  }
  return parsed;
}

export function formatCompilerJson(workflow: CompilerWorkflow): string {
  return `${JSON.stringify(workflow, null, 2)}\n`;
}

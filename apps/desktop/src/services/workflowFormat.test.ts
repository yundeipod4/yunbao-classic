import { describe, expect, it } from 'vitest';
import {
  canvasToCompiler,
  compilerToCanvas,
  getCanvasIncompatibilities,
  isCanvasCompatible,
  validWhenValues,
  parseCompilerJson,
} from './workflowFormat';
import type { WorkflowDef } from '../types';

describe('workflowFormat', () => {
  it('preserves the real entry, custom terminal and version on roundtrip', () => {
    const flow = { id: 'ordered', name: 'Ordered', version: 7, nodes: [
      { id: 'later', type: 'agent_task', data: { label: 'Later', agent: 'a', instruction: 'Go' } },
      { id: 'entry', type: 'agent_task', data: { label: 'Entry', agent: 'a', instruction: 'Go' } },
      { id: 'finished', type: 'end', data: { label: 'Done' } },
    ], edges: [
      { id: 'e1', source: 'start', target: 'entry' },
      { id: 'e2', source: 'entry', target: 'later' },
      { id: 'e3', source: 'later', target: 'finished' },
    ] };
    const canvas = compilerToCanvas(flow);
    expect(canvas.steps[0].id).toBe('entry');
    expect(canvas.steps.find(step => step.id === 'later')?.nextSteps).toEqual(['end']);
    const result = canvasToCompiler(canvas, flow);
    expect(result.version).toBe(7);
    expect(result.nodes.find(node => node.type === 'end')).toEqual(flow.nodes[2]);
    expect(result.edges).toContainEqual(expect.objectContaining({ source: 'start', target: 'entry' }));
    expect(result.edges).toContainEqual(expect.objectContaining({ source: 'later', target: 'finished' }));
  });

  it('rejects malformed graph collections before rendering them', () => {
    expect(() => parseCompilerJson('{"id":"bad","nodes":{},"edges":[]}')).toThrow();
    expect(() => parseCompilerJson('{"id":"bad","nodes":[null],"edges":[]}')).toThrow();
  });
  it('keeps linear workflows canvas compatible', () => {
    const workflow = {
      nodes: [
        { id: 'n1', type: 'agent_task' },
        { id: 'end', type: 'end' },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'n1' },
        { id: 'e2', source: 'n1', target: 'end' },
      ],
    };

    expect(isCanvasCompatible(workflow)).toBe(true);
    expect(getCanvasIncompatibilities(workflow)).toEqual([]);
  });

  it('accepts an approval node with conditional multi-exit edges', () => {
    const workflow = {
      nodes: [
        { id: 'builder', type: 'agent_task' },
        { id: 'review-gate', type: 'human_gate' },
        { id: 'end', type: 'end' },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'builder' },
        { id: 'e2', source: 'builder', target: 'review-gate' },
        { id: 'e3', source: 'review-gate', target: 'end', data: { when: 'approve' } },
        { id: 'e4', source: 'review-gate', target: 'builder', data: { when: 'reject' } },
      ],
    };

    expect(isCanvasCompatible(workflow)).toBe(true);
    expect(getCanvasIncompatibilities(workflow)).toEqual([]);
  });

  it('accepts a check node with passed and failed exits', () => {
    const workflow = {
      nodes: [
        { id: 'build', type: 'agent_task' },
        { id: 'verify', type: 'check' },
        { id: 'end', type: 'end' },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'build' },
        { id: 'e2', source: 'build', target: 'verify' },
        { id: 'e3', source: 'verify', target: 'end', data: { when: 'passed' } },
        { id: 'e4', source: 'verify', target: 'build', data: { when: 'failed' } },
      ],
    };

    expect(isCanvasCompatible(workflow)).toBe(true);
    expect(getCanvasIncompatibilities(workflow)).toEqual([]);
  });

  it('rejects a conditional edge on an ordinary agent node', () => {
    const workflow = {
      nodes: [
        { id: 'n1', type: 'agent_task' },
        { id: 'end', type: 'end' },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'n1' },
        { id: 'e2', source: 'n1', target: 'end', data: { when: 'passed' } },
      ],
    };

    expect(getCanvasIncompatibilities(workflow)).toEqual([
      expect.objectContaining({
        kind: 'conditional_edge_on_linear',
        edgeId: 'e2',
      }),
    ]);
  });

  it('preserves approval and check semantics through compiler-to-canvas conversion', () => {
    const workflow = {
      id: 'release-flow',
      name: 'Release Flow',
      version: 1,
      nodes: [
        {
          id: 'write',
          type: 'agent_task',
          data: { label: 'Write', agent: 'a1', instruction: 'Write the change' },
        },
        { id: 'review', type: 'human_gate', data: { label: 'Review' } },
        {
          id: 'verify',
          type: 'check',
          data: { label: 'Verify', checks: [{ type: 'file_exists', path: 'result.md' }] },
        },
        { id: 'end', type: 'end', data: { label: 'Finish' } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'write' },
        { id: 'e2', source: 'write', target: 'review' },
        { id: 'e3', source: 'review', target: 'verify', data: { when: 'approve' } },
        { id: 'e4', source: 'review', target: 'write', data: { when: 'reject' } },
        { id: 'e5', source: 'verify', target: 'end', data: { when: 'passed' } },
        { id: 'e6', source: 'verify', target: 'write', data: { when: 'failed' } },
      ],
    };

    const canvas = compilerToCanvas(workflow);
    expect(canvas.steps.find((step) => step.id === 'review')).toMatchObject({
      nodeType: 'human_gate',
      nextSteps: ['verify', 'write'],
      edgeWhen: { verify: ['approve'], write: ['reject'] },
    });
    expect(canvas.steps.find((step) => step.id === 'verify')).toMatchObject({
      nodeType: 'check',
      checks: [{ type: 'file_exists', path: 'result.md' }],
      nextSteps: ['end', 'write'],
      edgeWhen: { end: ['passed'], write: ['failed'] },
    });
  });

  it('preserves conditional multi-exit edges through canvas-to-compiler conversion', () => {
    const canvas: WorkflowDef = {
      id: 'approval-flow',
      name: 'Approval Flow',
      lastDeployed: '—',
      isActive: false,
      icon: 'fork_right',
      description: '',
      steps: [
        {
          id: 'write',
          name: 'Write',
          nodeType: 'agent_task' as const,
          agent: 'a1',
          description: 'Write the change',
          nextSteps: ['review'],
        },
        {
          id: 'review',
          name: 'Review',
          nodeType: 'human_gate' as const,
          agent: '',
          description: '',
          nextSteps: ['end', 'write'],
          edgeWhen: { end: ['approve'], write: ['reject', 'retry'] },
        },
      ],
    };

    const compiler = canvasToCompiler(canvas);
    expect(compiler.nodes.find((node) => node.id === 'review')?.type).toBe('human_gate');
    expect(compiler.edges).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'review', target: 'end', data: { when: 'approve' } }),
      expect.objectContaining({ source: 'review', target: 'write', data: { when: 'reject' } }),
      expect.objectContaining({ source: 'review', target: 'write', data: { when: 'retry' } }),
    ]));
    expect(compiler.edges.every((edge) => !Array.isArray(edge.data?.when))).toBe(true);
  });

  it('serializes executable check definitions instead of an unsupported prompt field', () => {
    const canvas: WorkflowDef = {
      id: 'check-flow',
      name: 'Check Flow',
      lastDeployed: '—',
      isActive: false,
      icon: 'shield_check',
      steps: [{
        id: 'verify',
        name: 'Verify output',
        nodeType: 'check',
        agent: '',
        description: '',
        checks: [
          { type: 'file_exists', path: 'dist/result.json' },
          { type: 'lint', command: 'pnpm lint' },
        ],
        nextSteps: ['end'],
        edgeWhen: { end: ['passed'] },
      }],
    };

    const compiler = canvasToCompiler(canvas);
    const checkNode = compiler.nodes.find((node) => node.id === 'verify');
    expect(checkNode?.data).toEqual({
      label: 'Verify output',
      checks: [
        { type: 'file_exists', path: 'dist/result.json' },
        { type: 'lint', command: 'pnpm lint' },
      ],
    });
    expect(checkNode?.data).not.toHaveProperty('prompt');
  });

  it('returns the allowed branch values for each node type', () => {
    expect(validWhenValues('human_gate')).toEqual(['approve', 'reject', 'retry']);
    expect(validWhenValues('check')).toEqual(['passed', 'failed']);
    expect(validWhenValues('agent_task')).toEqual([]);
    expect(validWhenValues(undefined)).toEqual([]);
  });
});

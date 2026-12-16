import { describe, expect, it } from 'vitest';

import type { SubtaskCard, ToolStep } from '../../types';
import { normalizeSubtaskCards } from '../../services/structuredStateNormalization';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { AgentDetailPanel } from '../chat/AgentDetailPanel';
import {
  parseSwarmToolResult,
  projectSwarmTool,
} from './toolSwarmProjection';

const step = (patch: Partial<ToolStep> = {}): ToolStep => ({
  id: 'swarm-call-1',
  kind: 'other',
  tool: 'AgentSwarm',
  status: 'running',
  title: 'Agent swarm',
  arguments: {
    description: 'Audit owners',
    items: [{ id: 'one' }, { id: 'two' }],
  },
  ...patch,
});

describe('fixed-G2 swarm projection', () => {
  it('keeps stopped/cancelled receipts terminal and partial results readable through decoding', () => {
    const statuses = ['queued', 'waiting', 'running', 'done', 'failed', 'stopped', 'cancelled'];
    const members = normalizeSubtaskCards(statuses.map(status => ({
      id: status, title: status, status, summary: 'verified partial result', error: 'execution stopped',
    })))!;
    expect(members.map(member => member.status)).toEqual(statuses);
    const projection = projectSwarmTool({ status: 'cancelled', itemCount: 7, output: null, members });
    expect(projection).toMatchObject({ done: 4, inProgress: 3, failed: 1 });
    expect(projection.rows.map(row => row.phase)).toEqual([
      'queued', 'suspended', 'working', 'completed', 'failed', 'stopped', 'cancelled',
    ]);
    expect(projection.rows[4].body).toContain('execution stopped');
    expect(projection.rows[4].body).toContain('verified partial result');
    const html = renderToStaticMarkup(createElement(AgentDetailPanel, {
      card: { ...members[6], toolSteps: [{ name: 'read_file', status: 'cancelled' }] }, t: value => value,
    }));
    expect(html).toContain('data-agent-state="cancelled"');
    expect(html).toContain('ap-step-state">Cancelled');
    expect(html).toContain('verified partial result');
    expect(html).toContain('execution stopped');
  });

  it('parses nested literal subagent tags without inventing extra rows', () => {
    const result = parseSwarmToolResult([
      '<agent_swarm_result>',
      '<summary>completed: 1, failed: 0, aborted: 0</summary>',
      '<subagent outcome="completed" item="源码" agent_id="source">',
      'literal <subagent outcome="failed">nested</subagent> stays in body',
      '</subagent>',
      '</agent_swarm_result>',
    ].join('\n'));

    expect(result).toMatchObject({ completed: 1, failed: 0, aborted: 0, total: 1 });
    expect(result?.subagents).toHaveLength(1);
    expect(result?.subagents[0]?.body).toContain('literal <subagent');
  });

  it('merges live Dock members with uncovered result rows into one phase model', () => {
    const members: SubtaskCard[] = [
      {
        id: 'source',
        parentToolCallId: 'swarm-call-1',
        type: 'explore',
        title: '源码',
        currentStep: '正在核对 registry',
        status: 'running',
      },
    ];
    const projection = projectSwarmTool({
      status: 'completed',
      itemCount: 2,
      output: [
        '<agent_swarm_result>',
        '<summary>completed: 1, failed: 0, aborted: 1</summary>',
        '<subagent outcome="completed" item="源码" agent_id="source">source ok</subagent>',
        '<subagent outcome="aborted" state="not_started" item="测试" agent_id="tests">not started</subagent>',
        '</agent_swarm_result>',
      ].join('\n'),
      members,
    });

    expect(projection.rows).toEqual([
      expect.objectContaining({
        id: 'source',
        name: '源码',
        activity: '正在核对 registry',
        phase: 'working',
      }),
      expect.objectContaining({ id: 'tests', name: '测试', phase: 'failed' }),
    ]);
    expect(projection).toMatchObject({ total: 2, done: 1, inProgress: 1 });
  });
});

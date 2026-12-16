import { describe, expect, it } from 'vitest';

import type { ClutchState } from '../types';
import { normalizeChatMessage } from './clutchStateUtils';
import { adaptClutchStateToYunbaoRunSnapshot } from './yunbaoRuntimeAdapter';

function runtimeState(overrides: Partial<ClutchState> = {}): ClutchState {
  return {
    run_id: 'run-canonical',
    workflow_id: '',
    current_instruction: '',
    active_node_id: '',
    active_agent: '云宝助手',
    status: 'running',
    messages: [],
    terminal_logs: [],
    changed_files: [],
    ...overrides,
  };
}

describe('canonical Yunbao run handshake', () => {
  it('gives every ordered block stable runtime identity and lifecycle', () => {
    const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      messages: [
        { id: 'user-1', agent: 'User', text: '检查' },
        {
          id: 'assistant-1',
          agent: '云宝助手',
          turnId: 'provider-turn-1',
          status: 'RUNNING',
          text: '处理中',
          contentBlocks: [{ id: 'answer-1', kind: 'text', text: '处理中' }],
        },
      ],
    }));

    expect(snapshot.turns[0]?.blocks[0]).toEqual({
      runId: 'run-canonical',
      messageId: 'user-1',
      turnId: 'turn:user-1',
      blockId: 'block:user-1:text',
      seq: 0,
      ordinal: 0,
      kind: 'user-text',
      lifecycle: 'sealed',
      payload: { text: '检查' },
      source: 'legacy-compat',
    });
    expect(snapshot.turns[1]?.blocks[0]).toEqual({
      runId: 'run-canonical',
      messageId: 'assistant-1',
      turnId: 'turn:assistant:provider-turn-1',
      blockId: 'answer-1',
      seq: 0,
      ordinal: 0,
      kind: 'answer',
      lifecycle: 'delta',
      payload: { text: '处理中' },
      source: 'canonical',
    });
    expect(snapshot.messageEnvelopes).toEqual([
      {
        messageId: 'user-1',
        turnId: 'turn:user-1',
        origin: 'user',
        actorName: 'User',
        transportText: '检查',
      },
      {
        messageId: 'assistant-1',
        turnId: 'turn:assistant:provider-turn-1',
        origin: 'assistant',
        actorName: '云宝助手',
        transportText: '处理中',
      },
    ]);
  });

  it('keeps pending interaction and work in activeState instead of sealed blocks', () => {
    const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      messages: [{
        id: 'assistant-pending',
        agent: '云宝助手',
        text: '',
        planCard: {
          title: '执行计划',
          steps: ['确认'],
          status: 'pending',
          toolCallId: 'plan-1',
        },
      }],
      question_card: {
        questionId: 'question-1',
        question: '继续吗？',
        status: 'pending',
        options: [{ id: 'yes', label: '继续' }],
      },
      agent_todos: [{ id: 'todo-1', content: '等待确认', status: 'in_progress' }],
      bg_jobs: [{
        id: 'job-1',
        command: 'pnpm test',
        title: '后台检查',
        status: 'running',
      }],
    }));

    expect(snapshot.turns[0]?.blocks).toEqual([]);
    expect(snapshot.activeState).toMatchObject({
      pendingInteraction: {
        question: { questionId: 'question-1', status: 'pending' },
        plan: { toolCallId: 'plan-1', status: 'pending' },
      },
      todos: [{ id: 'todo-1', status: 'in_progress' }],
      backgroundJobs: [{ id: 'job-1', status: 'running' }],
    });
  });

  it('maps an unknown transport block to an explicit system fallback', () => {
    const message = normalizeChatMessage({
      id: 'assistant-future',
      agent: '云宝助手',
      text: '',
      contentBlocks: [{
        id: 'future-1',
        kind: 'future-media',
        source: { uri: 'asset://future' },
      }],
    });
    const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      messages: message ? [message] : [],
    }));

    expect(snapshot.turns[0]?.blocks[0]).toMatchObject({
      kind: 'system',
      source: 'legacy-compat',
      payload: {
        sourceKind: 'future-media',
        raw: {
          id: 'future-1',
          kind: 'future-media',
          source: { uri: 'asset://future' },
        },
      },
    });
  });

  it('treats failed and cancelled lifecycles as terminal sealed evidence', () => {
    const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      status: 'failed',
      messages: [{
        id: 'assistant-failed',
        agent: '云宝助手',
        status: 'FAILED',
        text: '执行失败',
        contentBlocks: [{ id: 'failure-answer', kind: 'text', text: '执行失败' }],
      }],
    }));

    expect(snapshot.turns[0]?.blocks[0]).toMatchObject({
      lifecycle: 'failed',
    });
  });

  it('resolves canonical tool blocks to the full semantic ToolStep payload', () => {
    const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      messages: [{
        id: 'assistant-tool',
        agent: '云宝助手',
        text: '',
        toolSteps: [{
          id: 'read-1',
          kind: 'read',
          tool: 'Read',
          title: 'Read package.json',
          status: 'completed',
        }],
        contentBlocks: [{ id: 'tool-block-1', kind: 'tool', toolStepId: 'read-1' }],
      }],
    }));

    expect(snapshot.turns[0]?.blocks[0]).toMatchObject({
      blockId: 'tool-block-1',
      kind: 'tool',
      payload: {
        id: 'read-1',
        tool: 'Read',
        status: 'completed',
      },
    });
  });
});

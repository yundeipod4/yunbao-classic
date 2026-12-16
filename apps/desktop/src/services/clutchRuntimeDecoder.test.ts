import { describe, expect, it } from 'vitest';

import type { ClutchState } from '../types';
import { decodeClutchRuntime } from './clutchRuntimeDecoder';

function runtimeState(overrides: Partial<ClutchState> = {}): ClutchState {
  return {
    run_id: 'run-decoder',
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

describe('Clutch Runtime decoder', () => {
  it('projects the accepted SOP permission from its exact starting User, not another run or step', () => {
    const state = runtimeState({ workflow_id: 'sop', workflow_start_message_id: 'current', messages: [
      { id: 'old', agent: 'User', text: 'old', metadata: { workflow: { executionContext: { permission_mode: 'ask' } } } },
      { id: 'current', agent: 'User', text: 'current', metadata: { workflow: { executionContext: { permission_mode: 'full' } } } },
      { id: 'last', agent: '云宝', text: 'step', metadata: { workflow: { startMessageId: 'current', nodeId: 'node', completed: true } } },
    ] } as unknown as Partial<ClutchState>);
    for (const status of ['running', 'awaiting_human', 'refining', 'passed', 'failed'] as const) {
      const decoded = decodeClutchRuntime({ ...state, status });
      expect(decoded.coordination.workflowPermissionMode).toBe('full');
      expect(decoded.messages[1].workflow).toBeUndefined();
      expect(decoded.messages[2].workflow).toMatchObject({ nodeId: 'node', completed: true });
    }
    expect(decodeClutchRuntime({ ...state, workflow_id: '' }).coordination.workflowPermissionMode).toBeUndefined();
    expect(decodeClutchRuntime({ ...state, workflow_start_message_id: 'missing' }).coordination.workflowPermissionMode).toBeUndefined();
  });
  it.each([['explore', 'ask'], ['plan', 'plan'], ['auto_edit', 'auto_edit'], ['future', undefined], [undefined, undefined]])('keeps legacy SOP permission %s factual', (mode, expected) => {
    const state = runtimeState({ workflow_id: 'sop', workflow_start_message_id: 'u', messages: [
      { id: 'u', agent: 'User', text: 'start', metadata: { workflow: { executionContext: { permission_mode: mode } } } },
    ] } as unknown as Partial<ClutchState>);
    expect(decodeClutchRuntime(state).coordination.workflowPermissionMode).toBe(expected);
  });
  it('keeps the active supplement segment separate from the preceding answer', () => {
    const state = runtimeState({
      assistant_stream: { turn_id: 'A', segment_id: 'B', last_seq: 5,
        blocks: [{ block_id: 'assistant-block-3', kind: 'provisional', text: 'G', sealed: false }] },
    });
    expect(decodeClutchRuntime(state).activeTurn?.providerTurnId).toBe('B');
    expect(decodeClutchRuntime(state).executionProgress?.sourceTurnId).toBe('A');
  });
  it('shows a pool-admitted receipt once, and exposes it in the queue after Stop or restart', () => {
    const state = runtimeState({ shell_session_status: 'queued_pool',
      assistant_stream: { turn_id: 'A', blocks: [], last_seq: 0 },
      pending_chat_queue: [{ text: 'accepted A', client_message_id: 'A' }, { text: 'later B', client_message_id: 'B' }],
    });
    expect(decodeClutchRuntime(state).pendingChatQueue.map(item => item.clientMessageId)).toEqual(['B']);
    expect(decodeClutchRuntime({ ...state, status: 'idle', shell_session_status: 'ready', awaiting_continue: true }).pendingChatQueue.map(item => item.clientMessageId)).toEqual(['A', 'B']);
  });
  it('requires a live loop lease rather than running status for current-turn input', () => {
    expect(decodeClutchRuntime(runtimeState()).chatSteerAvailable).toBe(false);
    expect(decodeClutchRuntime(runtimeState({ chat_steer_available: true })).chatSteerAvailable).toBe(true);
    for (const status of ['idle', 'failed', 'awaiting_human'] as const) {
      expect(decodeClutchRuntime(runtimeState({ status, chat_steer_available: true })).chatSteerAvailable).toBe(false);
    }
  });
  it('keeps retained-result identity on the same live and sealed tool', () => {
    const result = {status:'complete' as const,characters:2400,retainedCharacters:2400,turnId:'turn-1'};
    const step = {id:'result-1',tool:'test_tool',kind:'other' as const,title:'Test',status:'completed' as const,result};
    const sealed = decodeClutchRuntime(runtimeState({status:'idle',messages:[{id:'answer',agent:'云宝',text:'',toolSteps:[step]}]}));
    expect(sealed.messages[0].blocks).toHaveLength(1);
    expect(sealed.messages[0].blocks[0].payload).toMatchObject({id:'result-1',result});
    const live = decodeClutchRuntime(runtimeState({pending_tool_steps:[step]}));
    expect(live.activeTurn?.blocks).toHaveLength(1);
    expect(live.activeTurn?.blocks[0].payload).toMatchObject({id:'result-1',result});
  });
  it('preserves mixed MCP results in live and sealed tools without extra blocks', () => {
    const mcpResult = {content:[{type:'resource_link',index:1,uri:'mcp://fixture/report'}],structuredContent:{count:3}};
    const step = {id:'mixed',tool:'remote__plot',kind:'other' as const,title:'Plot',status:'completed' as const,mcpResult};
    const sealed = decodeClutchRuntime(runtimeState({status:'idle',messages:[{id:'answer',agent:'云宝',text:'',toolSteps:[step]}]}));
    expect(sealed.messages[0].blocks).toHaveLength(1);
    expect(sealed.messages[0].blocks[0].payload).toMatchObject({id:'mixed',mcpResult});
    const live = decodeClutchRuntime(runtimeState({pending_tool_steps:[step]}));
    expect(live.activeTurn?.blocks).toHaveLength(1);
    expect(live.activeTurn?.blocks[0].payload).toMatchObject({id:'mixed',mcpResult});
  });
  it('keeps actual Skill read provenance on the original tool in canonical and historical messages', () => {
    const skillRead = { key: 'skills/review', path: '/skills/review/SKILL.md', readAt: '2026-09-17T00:00:00Z',
      declaredVersion: null, bodyCharacters: 123, source: 'registered_skill_file' as const };
    for (const canonical of [false, true]) {
      const decoded = decodeClutchRuntime(runtimeState({ status: 'idle', messages: [{
        id: 'skill', agent: '云宝', text: '',
        toolSteps: [{ id: 'read', tool: 'read_skill', kind: 'read', title: 'Read Skill', status: 'completed', skillRead }],
        ...(canonical ? { contentBlocks: [{ id: 'tool-read', kind: 'tool' as const, seq: 0, lifecycle: 'sealed' as const, toolStepId: 'read' }] } : {}),
      }] }));
      expect(decoded.messages[0].blocks).toHaveLength(1);
      expect(decoded.messages[0].blocks[0].payload).toMatchObject({ skillRead });
    }
  });
  it('preserves executor timing through canonical and historical projection without creating another block', () => {
    const executionTiming = { startedAt: '2026-09-16T00:00:00Z', finishedAt: '2026-09-16T00:00:00.125Z', elapsedMs: 125, measurement: 'executor_wall' as const };
    for (const canonical of [false, true]) {
      const decoded = decodeClutchRuntime(runtimeState({ status: 'idle', messages: [{
        id: 'timed', agent: '云宝', text: '',
        toolSteps: [{ id: 'read', tool: 'Read', kind: 'read', title: 'Read', status: 'completed', executionTiming }],
        ...(canonical ? { contentBlocks: [{ id: 'tool-read', kind: 'tool' as const, seq: 0, lifecycle: 'sealed' as const, toolStepId: 'read' }] } : {}),
      }] }));
      expect(decoded.messages[0].blocks).toHaveLength(1);
      expect(decoded.messages[0].blocks[0].payload).toMatchObject({ executionTiming });
    }
  });
  it('keeps cancelled tool facts terminal in canonical and historical input', () => {
    for (const canonical of [false, true]) {
      const decoded = decodeClutchRuntime(runtimeState({
        status: 'idle',
        messages: [{id:'interrupted',agent:'云宝',text:'',
          toolSteps:[{id:'stopped',tool:'Read',kind:'read',title:'Read',status:'cancelled'}],
          ...(canonical ? {contentBlocks:[{id:'tool-stopped',kind:'tool',seq:0,lifecycle:'cancelled',toolStepId:'stopped'}]} : {}),
        }],
      }));
      expect(decoded.messages[0].blocks).toMatchObject([
        { kind: 'tool', lifecycle: 'cancelled', payload: { id: 'stopped', status: 'cancelled' } },
      ]);
    }
  });

  it('translates every legacy transcript semantic exactly once before presentation', () => {
    const decoded = decodeClutchRuntime(runtimeState({
      messages: [{
        id: 'assistant-all-kinds',
        agent: 'Verifier',
        text: '完成',
        toolSteps: [{
          id: 'read-1',
          kind: 'read',
          tool: 'Read',
          title: 'Read package.json',
          status: 'completed',
        }],
        planCard: { title: 'Plan', steps: ['One'], status: 'approved' },
        questionCard: {
          question: 'Continue?',
          status: 'answered',
          options: [{ id: 'yes', label: 'Yes' }],
          answers: { primary: { kind: 'single', optionId: 'yes' } },
        },
        todoList: [{ id: 'todo-1', content: 'Audit', status: 'completed' }],
        verificationReport: {
          title: 'Checks',
          summary: 'Passed',
          conclusion: 'passed',
          steps: [],
        },
        diffSummary: { title: 'Diff', summary: '1 file', files: [] },
        subtaskCards: [{ id: 'subtask-1', title: 'Audit', type: 'explore', status: 'done' }],
        bgJob: { id: 'job-1', command: 'pnpm test', title: 'Tests', status: 'done' },
        filesChanged: ['src/app.ts'],
      }],
    }));

    expect(decoded.messages).toHaveLength(1);
    expect(decoded.messages[0]).toMatchObject({
      messageId: 'assistant-all-kinds',
      origin: 'assistant',
      actorName: 'Verifier',
      transportText: '完成',
    });
    expect(decoded.messages[0]?.blocks.map((block) => [block.kind, block.source])).toEqual([
      ['tool', 'legacy-compat'],
      ['answer', 'legacy-compat'],
      ['interaction-receipt', 'legacy-compat'],
      ['interaction-receipt', 'legacy-compat'],
      ['todo-receipt', 'legacy-compat'],
      ['verification', 'legacy-compat'],
      ['diff', 'legacy-compat'],
      ['subtask', 'legacy-compat'],
      ['background-job', 'legacy-compat'],
      ['artifact-ref', 'legacy-compat'],
    ]);
    expect(decoded).not.toHaveProperty('restoreMessages');
  });

  it('keeps fixed-G2 ordered blocks canonical and unknown kinds explicit', () => {
    const decoded = decodeClutchRuntime(runtimeState({
      messages: [{
        id: 'assistant-ordered',
        agent: '云宝助手',
        text: '',
        contentBlocks: [
          { id: 'thinking-1', kind: 'thinking', text: '分析' },
          { id: 'future-1', kind: 'future-media', payload: { src: 'asset.bin' } },
          { id: 'answer-1', kind: 'text', text: '完成' },
        ] as never,
      }],
    }));

    expect(decoded.messages[0]?.blocks).toEqual([
      expect.objectContaining({ blockId: 'thinking-1', kind: 'thinking', source: 'canonical' }),
      expect.objectContaining({
        blockId: 'future-1',
        kind: 'system',
        source: 'legacy-compat',
        payload: expect.objectContaining({ sourceKind: 'future-media' }),
      }),
      expect.objectContaining({ blockId: 'answer-1', kind: 'answer', source: 'canonical' }),
    ]);
  });

  it('prefers canonical semantic entity blocks over legacy card aliases', () => {
    const plan = { title: 'Plan', steps: ['One'], status: 'approved' as const };
    const decoded = decodeClutchRuntime(runtimeState({
      messages: [{
        id: 'assistant-canonical-receipt',
        agent: '云宝助手',
        text: '',
        planCard: plan,
        contentBlocks: [{
          id: 'receipt-plan',
          seq: 0,
          lifecycle: 'sealed',
          kind: 'interaction-receipt',
          interaction: 'plan',
          payload: plan,
        }] as never,
      }],
    }));

    expect(decoded.messages[0]?.blocks).toEqual([{
      blockId: 'receipt-plan',
      seq: 0,
      kind: 'interaction-receipt',
      lifecycle: 'sealed',
      payload: plan,
      source: 'canonical',
    }]);
  });

  it('uses the canonical interaction discriminator without a legacy pending alias', () => {
    const approval = { kind: 'tool_approval', status: 'pending' as const };
    const decoded = decodeClutchRuntime(runtimeState({
      messages: [{
        id: 'assistant-canonical-approval',
        agent: '云宝助手',
        text: '',
        contentBlocks: [{
          id: 'receipt-approval',
          seq: 0,
          lifecycle: 'awaiting',
          kind: 'interaction-receipt',
          interaction: 'plan',
          payload: approval,
        }] as never,
      }],
    }));

    expect(decoded.pendingInteractionCandidates.messagePlan).toEqual(approval);
    expect(decoded.messages[0]?.blocks).toEqual([expect.objectContaining({
      blockId: 'receipt-approval',
      kind: 'interaction-receipt',
      lifecycle: 'awaiting',
      source: 'canonical',
    })]);
  });
});

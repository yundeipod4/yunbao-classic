import { describe, expect, it } from 'vitest';

import type { ClutchState } from '../types';
import { normalizeChatMessage } from './clutchStateUtils';
import { adaptClutchStateToYunbaoRunSnapshot, createClutchStateAdapter } from './yunbaoRuntimeAdapter';

function runtimeState(overrides: Partial<ClutchState> = {}): ClutchState {
  return {
    run_id: 'run-42',
    workflow_id: '',
    current_instruction: '',
    active_node_id: '',
    active_agent: '云宝助手',
    status: 'running',
    messages: [{ id: 'm1', agent: 'User', text: '开始' }],
    terminal_logs: ['running command'],
    changed_files: [],
    ...overrides,
  };
}

describe('Yunbao runtime adapter', () => {
  it('projects only a reported live delivery phase, not a guessed or stale phase', () => {
    for (const phase of ['executing', 'model', 'tools', 'settling'] as const) {
      const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({ chat_delivery_phase: phase }));
      expect(snapshot.chatDeliveryPhase).toBe(phase);
      expect(snapshot.chatSteerAvailable).toBe(false);
      for (const status of ['idle', 'failed', 'awaiting_human'] as const) {
        expect(adaptClutchStateToYunbaoRunSnapshot(runtimeState({ status, chat_delivery_phase: phase })).chatDeliveryPhase).toBeUndefined();
      }
      expect(adaptClutchStateToYunbaoRunSnapshot(runtimeState({ awaiting_continue: true, chat_delivery_phase: phase })).chatDeliveryPhase).toBeUndefined();
    }
    expect(adaptClutchStateToYunbaoRunSnapshot(runtimeState()).chatDeliveryPhase).toBeUndefined();
  });

  it('projects runtime-owned state into the stable presentation snapshot', () => {
    const state = runtimeState({
      workflow_id: 'workflow-review',
      active_node_id: 'node-verify',
      active_agent: 'Verifier',
      current_instruction: '核对 G2 契约',
      refine_agent_id: 'agent-refine',
      agent_todos: [{ id: 'todo-1', content: '分析', status: 'in_progress' }],
      pending_chat_queue: [{
        text: '补充要求',
        client_message_id: 'queued-1',
        agent_id: 'agent-1',
      }],
      shell_pool_blockers: [{
        run_id: 'blocking-run',
        title: '构建',
        agent_name: 'Builder',
      }],
      focused_lane_id: 'lane-review',
      pty_lanes: [{
        lane_id: 'lane-review',
        agent_type: 'codex',
        label: 'Review',
        status: 'running',
        focused: true,
        collapsed: false,
        run_id: 'run-42',
      }],
      worktree_isolation: {
        id: 'wt-1',
        path: '/workspace',
        branch: 'main',
        enabled: true,
        workspace_root: '/workspace',
      },
      context_used: 1200,
      context_window: 32000,
      runtime_notices: [{
        id: 'runtime-error:session_frozen',
        severity: 'error',
        title: 'Request failed',
        message: '会话已冻结，请恢复后再继续。',
        details: [{ label: 'code', value: 'session_frozen' }],
      }],
    });

    const snapshot = adaptClutchStateToYunbaoRunSnapshot(state);

    expect(snapshot).not.toBe(state);
    expect(snapshot).toMatchObject({
      runId: 'run-42',
      status: 'running',
      coordination: {
        workflowId: 'workflow-review',
        activeNodeId: 'node-verify',
        activeAgentName: 'Verifier',
        currentInstruction: '核对 G2 契约',
        refineAgentId: 'agent-refine',
      },
      usage: {
        contextUsed: 1200,
        contextWindow: 32000,
      },
      pendingChatQueue: [{
        text: '补充要求',
        clientMessageId: 'queued-1',
        agentId: 'agent-1',
      }],
      shellPoolBlockers: [{
        runId: 'blocking-run',
        title: '构建',
        agentName: 'Builder',
      }],
      focusedPtyLaneId: 'lane-review',
      ptyLanes: [expect.objectContaining({ lane_id: 'lane-review' })],
      worktreeIsolation: {
        id: 'wt-1',
        path: '/workspace',
        branch: 'main',
        enabled: true,
        workspaceRoot: '/workspace',
      },
      notices: [{
        id: 'runtime-error:session_frozen',
        severity: 'error',
        title: 'Request failed',
        message: '会话已冻结，请恢复后再继续。',
      }],
    });
    expect(snapshot.activeState.todos).toEqual(state.agent_todos);
    expect(snapshot.messageEnvelopes).toEqual([
      expect.objectContaining({ messageId: 'm1', transportText: '开始' }),
    ]);
    expect(snapshot).not.toHaveProperty('messages');
    expect(snapshot).not.toHaveProperty('agent_todos');
    expect(snapshot).not.toHaveProperty('pending_chat_queue');
    expect(snapshot).not.toHaveProperty('workflow_id');
    expect(snapshot).not.toHaveProperty('active_node_id');
    expect(snapshot).not.toHaveProperty('active_agent');
    expect(snapshot).not.toHaveProperty('current_instruction');
    expect(snapshot).not.toHaveProperty('refine_agent_id');
  });

  it('normalizes absent optional runtime values without leaking undefined', () => {
    expect(adaptClutchStateToYunbaoRunSnapshot(runtimeState())).toMatchObject({
      activeTurn: null,
      activeState: {
        pendingInteraction: { approval: null, question: null, plan: null },
        todos: [],
        goal: null,
        pendingSubtasks: [],
        backgroundJobs: [],
        foregroundShell: null,
        artifacts: [],
      },
      diagnostics: [],
      awaitingContinue: false,
      pendingChatQueue: [],
      worktreeIsolation: null,
      shellPoolBlockers: [],
      focusedPtyLaneId: null,
      ptyLanes: [],
      dispatchLog: [],
      pendingHandoffDrafts: [],
      notices: [],
      coordination: {
        workflowId: '',
        activeNodeId: '',
        activeAgentName: '云宝助手',
        currentInstruction: '',
        refineAgentId: '',
      },
    });
  });

  it('projects live tool, Todo and foreground command patches through one snapshot', () => {
    const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      pending_tool_steps: [{
        id: 'tool-1',
        kind: 'execute',
        tool: 'shell',
        status: 'running',
        title: '运行测试',
      }],
      agent_todos: [
        { id: 'todo-1', content: '检查消息状态', status: 'completed' },
        { id: 'todo-2', content: '运行回归测试', status: 'in_progress' },
      ],
      foreground_shell: {
        command: 'pnpm test',
        title: '前台测试',
        status: 'running',
      },
    }));

    expect(snapshot.activeTurn?.blocks).toEqual([
      expect.objectContaining({
        kind: 'tool',
        payload: expect.objectContaining({ id: 'tool-1', status: 'running' }),
      }),
    ]);
    expect(snapshot.activeState.todos).toEqual([
      expect.objectContaining({ id: 'todo-1', status: 'completed' }),
      expect.objectContaining({ id: 'todo-2', status: 'in_progress' }),
    ]);
    expect(snapshot.activeState.foregroundShell).toEqual(
      expect.objectContaining({ command: 'pnpm test', status: 'running' }),
    );
  });

  it('projects one workflow validation gate without adding a synthetic message', () => {
    const state = runtimeState({
      status: 'awaiting_human',
      workflow_id: 'workflow-review',
      active_node_id: 'human-gate',
      validation_result: {
        node_id: 'human-gate',
        passed: false,
        message: 'Checks failed, waiting for approval.',
        timestamp: '2026-08-28T01:00:00Z',
      },
    });

    const snapshot = adaptClutchStateToYunbaoRunSnapshot(state);

    expect(snapshot.messageEnvelopes).toHaveLength(1);
    expect(snapshot).not.toHaveProperty('messages');
    expect(snapshot.activeState.pendingInteraction.plan).toMatchObject({
      kind: 'generic',
      status: 'pending',
      summary: 'Checks failed, waiting for approval.',
      toolCallId: 'workflow-gate:human-gate',
    });
  });

  it('materializes stable turns, ordered blocks, interactions, artifacts and usage', () => {
    const state = runtimeState({
      messages: [
        { id: 'user-1', agent: 'User', text: '开始' },
        {
          id: 'assistant-1',
          agent: '云宝助手',
          text: '完成',
          contentBlocks: [
            { id: 'thinking-1', kind: 'thinking', text: '分析' },
            { id: 'future-1', kind: 'future-media', payload: { src: 'asset.bin' } },
            { id: 'text-1', kind: 'text', text: '完成' },
          ] as never,
          filesChanged: ['报告.docx'],
          planCard: { title: '执行计划', steps: ['完成'], status: 'pending' },
        },
      ],
      approval_required: {
        tool_call_id: 'approval-1',
        func_name: 'Shell',
        func_args: { command: 'pnpm test' },
        kind: 'tool',
      },
      question_card: {
        question: '继续吗？',
        status: 'pending',
        options: [{ id: 'yes', label: '继续' }],
      },
      changed_files: ['报告.docx'],
      session_tokens: 3200,
      session_cost_usd: 0.42,
      token_input: 2400,
      token_output: 800,
      context_used: 2000,
      context_window: 32000,
    });

    const snapshot = adaptClutchStateToYunbaoRunSnapshot(state) as unknown as {
      turns: Array<{
        turnId: string;
        messageIds: string[];
        blocks: Array<{ blockId: string; kind: string; payload: unknown }>;
      }>;
      activeState: {
        pendingInteraction: { approval: unknown; question: unknown; plan: unknown };
        artifacts: Array<{ path: string; sealed: boolean }>;
      };
      usage: Record<string, number>;
    };

    expect(snapshot.turns).toHaveLength(2);
    expect(snapshot.turns[0]).toMatchObject({
      turnId: 'turn:user-1',
      origin: 'user',
      messageIds: ['user-1'],
    });
    expect(snapshot.turns[0].blocks.map((block) => [block.blockId, block.kind])).toEqual([
      ['block:user-1:text', 'user-text'],
    ]);
    expect(snapshot.turns[1]).toMatchObject({
      turnId: 'turn:assistant-1',
      origin: 'assistant',
      messageIds: ['assistant-1'],
    });
    expect(snapshot.turns[1].blocks.map((block) => [block.blockId, block.kind])).toEqual([
      ['thinking-1', 'thinking'],
      ['future-1', 'system'],
      ['text-1', 'answer'],
      ['block:assistant-1:artifacts', 'artifact-ref'],
    ]);
    expect(snapshot.turns[1].blocks[1]?.payload).toEqual({
      sourceKind: 'future-media',
      raw: {
        id: 'future-1',
        kind: 'future-media',
        payload: { src: 'asset.bin' },
      },
    });
    expect(snapshot.activeState.pendingInteraction).toMatchObject({
      approval: { toolCallId: 'approval-1', toolName: 'Shell' },
      question: { question: '继续吗？' },
      plan: { title: '执行计划' },
    });
    expect(snapshot.activeState.artifacts).toEqual([{ path: '报告.docx', sealed: true }]);
    expect(snapshot.usage).toEqual({
      sessionTokens: 3200,
      sessionCostUsd: 0.42,
      inputTokens: 2400,
      outputTokens: 800,
      contextUsed: 2000,
      contextWindow: 32000,
      contextEstimated: false,
    });
    expect(snapshot).not.toHaveProperty('sealedEvidence');
  });

  it('materializes legacy aggregate assistant content once at the adapter boundary', () => {
    const aggregate = {
      id: 'assistant-aggregate',
      agent: '云宝助手',
      text: '最终回答',
      toolSteps: [{
        id: 'read-aggregate',
        kind: 'read' as const,
        tool: 'Read',
        title: 'Read config',
        status: 'completed' as const,
      }],
    };
    const state = runtimeState({
      messages: [
        { id: 'user-aggregate', agent: 'User', text: '检查配置' },
        aggregate,
      ],
    });

    const snapshot = adaptClutchStateToYunbaoRunSnapshot(state);

    expect(aggregate).not.toHaveProperty('contentBlocks');
    expect(snapshot.turns[0]?.blocks.map((block) => [block.blockId, block.kind])).toEqual([
      ['block:user-aggregate:text', 'user-text'],
    ]);
    expect(snapshot.turns[1]?.blocks.map((block) => [block.blockId, block.kind])).toEqual([
      ['block:assistant-aggregate:tool:read-aggregate', 'tool'],
      ['block:assistant-aggregate:text', 'answer'],
    ]);
    expect(snapshot.messageEnvelopes[1]).toMatchObject({
      messageId: 'assistant-aggregate',
      transportText: '最终回答',
    });
    expect(snapshot).not.toHaveProperty('sealedEvidence');
  });

  it('translates the legacy codeHighlight presentation field into canonical file evidence', () => {
    const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      messages: [{
        id: 'assistant-legacy-code-highlight',
        agent: '云宝助手',
        text: '更新完成',
        filesChanged: ['src/existing.ts'],
        codeHighlight: { file: 'src/updated.ts', lineCount: 12 },
        executionTime: '3m 12s',
        tokens: '12K tokens',
      }],
    }));

    expect(snapshot).not.toHaveProperty('messages');
    expect(snapshot.turns[0]?.blocks.map((block) => block.kind)).toContain('artifact-ref');
    expect(snapshot.activeState.artifacts).toEqual([
      { path: 'src/existing.ts', sealed: true },
      { path: 'src/updated.ts', sealed: true },
    ]);
  });

  it('materializes Hybrid assistant output once without exposing the Clutch execution map', () => {
    const runtimeMessage = {
      id: 'assistant-hybrid',
      agent: 'Codex CLI',
      text: '',
      rawOutput: 'raw terminal bytes',
      outputEvents: [{
        type: 'assistant' as const,
        visible: true,
        content: 'stale message-local output',
      }],
    };
    const state = runtimeState({
      messages: [runtimeMessage],
      hybrid_executions: {
        'assistant-hybrid': {
          rawOutput: 'new raw terminal bytes',
          outputEvents: [
            { type: 'assistant', visible: true, content: '中间进度' },
            { type: 'assistant', visible: true, content: '# 最终正文\n\n实现完成' },
          ],
        },
      },
    });

    const snapshot = adaptClutchStateToYunbaoRunSnapshot(state);

    expect(snapshot.messageEnvelopes[0]).toMatchObject({
      messageId: 'assistant-hybrid',
      transportText: '# 最终正文\n\n实现完成',
    });
    expect(JSON.stringify(snapshot.turns)).not.toContain('outputEvents');
    expect(JSON.stringify(snapshot.turns)).not.toContain('rawOutput');
    expect(snapshot).not.toHaveProperty('hybridExecutions');
    expect(snapshot).not.toHaveProperty('sealedEvidence');
    expect(runtimeMessage.text).toBe('');
    expect(runtimeMessage.outputEvents).toHaveLength(1);
  });

  it('preserves an unknown future block through normalization and projection', () => {
    const message = normalizeChatMessage({
      id: 'assistant-future',
      agent: '云宝助手',
      text: '',
      contentBlocks: [{
        id: 'future-block',
        kind: 'future-media',
        source: { uri: 'asset://future' },
      }],
    });

    expect(message?.contentBlocks).toEqual([{
      id: 'future-block',
      kind: 'unknown',
      sourceKind: 'future-media',
      payload: {
        id: 'future-block',
        kind: 'future-media',
        source: { uri: 'asset://future' },
      },
    }]);
    const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      messages: message ? [message] : [],
    })) as unknown as {
      turns: Array<{ blocks: Array<{ kind: string; payload: unknown }> }>;
    };
    expect(snapshot.turns[0]?.blocks[0]).toMatchObject({
      kind: 'system',
      payload: {
        sourceKind: 'future-media',
        raw: {
          id: 'future-block',
          kind: 'future-media',
          source: { uri: 'asset://future' },
        },
      },
    });
  });

  it('uses the fixed G2 user, assistant and compaction boundaries', () => {
    const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      messages: [
        { id: 'user-a', agent: 'User', text: '第一轮' },
        { id: 'assistant-a1', agent: '云宝助手', text: '旁白' },
        { id: 'assistant-a2', agent: '云宝助手', text: '正文' },
        {
          id: 'compaction-a',
          agent: 'System',
          text: '压缩摘要',
          metadata: { origin: { kind: 'compaction_summary', trigger: 'auto' } },
        },
        { id: 'assistant-b1', agent: '云宝助手', text: '压缩后继续' },
        { id: 'user-b', agent: 'User', text: '第二轮' },
        { id: 'assistant-c1', agent: '云宝助手', text: '完成' },
      ],
    }));

    expect(snapshot.turns.map((turn) => ({
      id: turn.turnId,
      origin: turn.origin,
      messages: turn.messageIds,
    }))).toEqual([
      { id: 'turn:user-a', origin: 'user', messages: ['user-a'] },
      {
        id: 'turn:assistant-a1',
        origin: 'assistant',
        messages: ['assistant-a1', 'assistant-a2'],
      },
      {
        id: 'turn:compaction-a',
        origin: 'compaction',
        messages: ['compaction-a'],
      },
      { id: 'turn:assistant-b1', origin: 'assistant', messages: ['assistant-b1'] },
      { id: 'turn:user-b', origin: 'user', messages: ['user-b'] },
      { id: 'turn:assistant-c1', origin: 'assistant', messages: ['assistant-c1'] },
    ]);
    expect(snapshot.turns[1]?.blocks.map((block) => block.messageId)).toEqual([
      'assistant-a1',
      'assistant-a2',
    ]);
  });

  it('keeps canonical compaction and system blocks on their fixed G2 routes', () => {
    const compacted = normalizeChatMessage({
      id: 'semantic-compaction',
      role: 'assistant',
      text: '',
      contentBlocks: [{
        id: 'semantic-compaction:block',
        kind: 'compaction',
        text: '已压缩较早上下文',
        lifecycle: 'sealed',
      }],
    });
    const system = normalizeChatMessage({
      id: 'semantic-system',
      role: 'system',
      text: '',
      contentBlocks: [{
        id: 'semantic-system:block',
        kind: 'system',
        text: '运行时已恢复',
        lifecycle: 'sealed',
      }],
    });
    const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      messages: [compacted, system].filter((message) => message !== null),
    }));

    expect(snapshot.turns).toEqual([
      expect.objectContaining({
        origin: 'compaction',
        blocks: [expect.objectContaining({
          blockId: 'semantic-compaction:block',
          kind: 'compaction',
          payload: { text: '已压缩较早上下文' },
        })],
      }),
      expect.objectContaining({
        origin: 'system',
        blocks: [expect.objectContaining({
          blockId: 'semantic-system:block',
          kind: 'system',
          payload: { text: '运行时已恢复' },
        })],
      }),
    ]);
  });

  it('keeps sealed narration and answer on the same canonical kinds as the live turn', () => {
    const message = normalizeChatMessage({
      id: 'semantic-prose',
      role: 'assistant',
      text: '检查完成',
      contentBlocks: [
        {
          id: 'semantic-narration:block',
          seq: 0,
          kind: 'narration',
          text: '先检查配置',
          lifecycle: 'sealed',
        },
        {
          id: 'semantic-answer:block',
          seq: 1,
          kind: 'answer',
          text: '检查完成',
          lifecycle: 'sealed',
        },
      ],
    });
    const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      status: 'idle',
      messages: message ? [message] : [],
    }));

    expect(snapshot.turns[0]?.blocks).toMatchObject([
      {
        blockId: 'semantic-narration:block',
        kind: 'narration',
        payload: { text: '先检查配置' },
      },
      {
        blockId: 'semantic-answer:block',
        kind: 'answer',
        payload: { text: '检查完成' },
      },
    ]);
  });

  it('preserves the Runner turn identity on sealed assistant turns', () => {
    const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState({
      messages: [
        { id: 'user-provider-turn', agent: 'User', text: '检查稳定封存' },
        {
          id: 'assistant-provider-turn',
          agent: '云宝助手',
          text: '封存完成',
          ...({ turnId: 'user-provider-turn' } as Record<string, unknown>),
        },
      ],
    }));

    expect(snapshot.turns[1]?.turnId).toBe('turn:assistant:user-provider-turn');
    expect(snapshot.turns[1]?.blocks[0]?.turnId).toBe(
      'turn:assistant:user-provider-turn',
    );
  });
});


describe('incremental runtime history', () => {
  it('retains unchanged history while refreshing active fields and context fallback', () => {
    const adapt = createClutchStateAdapter();
    const base = runtimeState({messages:[{id:'history',agent:'Assistant',text:'Saved body'}],context_used:200});
    const first = adapt(base);
    const nextState = {...base,context_used:0,context_window:999,pending_chat_queue:[{text:'next',client_message_id:'q'}],
      assistant_stream:{turn_id:'live',last_seq:1,blocks:[{block_id:'live-answer',seq:1,kind:'answer' as const,text:'New body',sealed:false}]}};
    const second = adapt(nextState,first);
    expect(second).toEqual(adaptClutchStateToYunbaoRunSnapshot(nextState,first));
    expect(second.turns).toBe(first.turns);
    expect(second.messageEnvelopes).toBe(first.messageEnvelopes);
    expect(second.usage.contextEstimated).toBe(true);
  });
  it('invalidates edits, undo, hybrid receipts, cold replacement and run scope', () => {
    const adapt = createClutchStateAdapter();
    const initial = runtimeState({messages:[{id:'h',agent:'Codex CLI',text:'old',rawOutput:'raw'}]});
    let previous = adapt(initial);
    const edited = {...initial,messages:[{...initial.messages[0],text:'edited'}]};
    for (const state of [edited, {...edited,messages:[]}, initial,
      {...initial,hybrid_executions:{h:{outputEvents:[{type:'assistant' as const,visible:true,content:'late result'}]}}},
      structuredClone(initial), {...initial,run_id:'another'}]) {
      const next = adapt(state,previous);
      expect(next).toEqual(adaptClutchStateToYunbaoRunSnapshot(state,previous));
      expect(next.turns).not.toBe(previous.turns);
      previous = next;
    }
  });
});


it('does not cache SOP permission, completion or queue with unchanged messages', () => {
  const adapt=createClutchStateAdapter();
  const state=runtimeState({workflow_id:'sop',workflow_start_message_id:'a',messages:[
    {id:'a',agent:'User',text:'first',metadata:{workflow:{executionContext:{permission_mode:'full'}}}},
    {id:'b',agent:'User',text:'second',metadata:{workflow:{executionContext:{permission_mode:'ask'}}}},
  ]} as unknown as Partial<ClutchState>);
  const first=adapt(state);
  const changed={...state,workflow_start_message_id:'b',status:'failed' as const,chat_steer_available:true,
    pending_chat_queue:[{text:'waiting',client_message_id:'pending'}]};
  const next=adapt(changed,first);
  expect(next).toEqual(adaptClutchStateToYunbaoRunSnapshot(changed,first));
  expect(next.turns).toBe(first.turns);
  expect(next.coordination.workflowPermissionMode).toBe('ask');
  expect(next.chatSteerAvailable).toBe(false);
  expect(next.pendingChatQueue).toHaveLength(1);
});

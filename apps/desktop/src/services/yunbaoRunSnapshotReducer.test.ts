import { describe, expect, it } from 'vitest';

import type { ClutchState, TaskNoteMaterial, YunbaoRunSnapshotInput } from '../types';
import { projectChatFeedState } from '../components/chatFeedProjection';
import { decodeClutchRuntime } from './clutchRuntimeDecoder';
import { reduceYunbaoRunSnapshot } from './yunbaoRunSnapshotReducer';
import { createEmptyYunbaoRunSnapshot } from './yunbaoRuntimePort';

/** Product facts only: this fixture never creates or decodes provider wire state. */
function productInput(overrides: Partial<YunbaoRunSnapshotInput> = {}): YunbaoRunSnapshotInput {
  const empty = createEmptyYunbaoRunSnapshot('mission-input');
  return {
    ...empty,
    messages: [],
    activeTurn: null,
    pendingInteractionCandidates: {
      approval: null, stateQuestion: null, messageQuestion: null,
      runtimePlan: null, messagePlan: null,
    },
    stateArtifactPaths: [],
    messageArtifactPaths: [],
    todos: [],
    goal: null,
    stateSubtasks: [],
    messageSubtasks: [],
    stateBackgroundJobs: [],
    messageBackgroundJobs: [],
    foregroundShell: null,
    usage: { ...empty.usage, exactContextUsed: 0, estimatedContextUsed: 0 },
    chatSteerAvailable: false,
    ...overrides,
  };
}

describe('runtime-neutral input to the existing Yunbao projection', () => {
  it('never reconciles distinct supplement segments merely because the execution is shared', () => {
    const make = (id: string, revision: number) => productInput({
      activeTurn: { providerTurnId: id, executionTurnId: 'A', sourceRevision: revision,
        blocks: [{ blockId: id, kind: 'answer', payload: { text: id }, source: 'canonical' }] },
    });
    const first = reduceYunbaoRunSnapshot(make('A', 10));
    const next = reduceYunbaoRunSnapshot(make('B', 1), first);
    expect(next.activeTurn?.blocks.map(block => block.blockId)).toEqual(['B']);
    expect(next.activeTurn?.sourceTurnId).toBe('A');
  });
  it('carries settling to the original feed without extending steer availability and clears it', () => {
    const snapshot = reduceYunbaoRunSnapshot(productInput({ status: 'running', chatDeliveryPhase: 'settling' }));
    expect(projectChatFeedState(snapshot).chatDeliveryPhase).toBe('settling');
    expect(projectChatFeedState(snapshot).chatSteerAvailable).toBe(false);
    const ended = reduceYunbaoRunSnapshot(productInput({ status: 'idle' }), snapshot);
    expect(ended.chatDeliveryPhase).toBeUndefined();
    expect(projectChatFeedState(ended).chatDeliveryPhase).toBeUndefined();
  });

  it('keeps opaque source identities separate even when actors have the same display name', () => {
    const input = productInput({
      messages: [
        { messageId: 'request-a', sourceTurnId: '', origin: 'user', actorName: 'User',
          transportText: '核查登录', lifecycle: 'sealed',
          blocks: [{ blockId: 'user-a', kind: 'user-text', payload: { text: '核查登录' }, source: 'canonical' }] },
        ...['invocation-a', 'invocation-b'].map((sourceTurnId, index) => ({
          messageId: `reply-${index}`, sourceTurnId, origin: 'assistant' as const, actorName: '同名专家',
          transportText: '', lifecycle: 'sealed' as const,
          blocks: [{ blockId: `answer-${index}`, kind: 'answer' as const,
            payload: { text: `结果 ${index}` }, source: 'canonical' as const }],
        })),
      ],
    });
    const snapshot = reduceYunbaoRunSnapshot(input);
    expect(snapshot.turns.map(turn => [turn.sourceTurnId, turn.messageIds])).toEqual([
      [undefined, ['request-a']], ['invocation-a', ['reply-0']], ['invocation-b', ['reply-1']],
    ]);
    expect(snapshot.messageEnvelopes.map(message => message.actorName)).toEqual(['User', '同名专家', '同名专家']);
    expect(snapshot.turns.flatMap(turn => turn.blocks).every(block => block.runId === 'mission-input')).toBe(true);
    const replay = reduceYunbaoRunSnapshot(structuredClone(input), snapshot);
    expect(replay.turns).toEqual(snapshot.turns);
    expect(replay.messageEnvelopes).toEqual(snapshot.messageEnvelopes);
  });

  it('preserves source order and the live identity through replay, sealing and the same chat renderer', () => {
    const blocks = [
      { blockId: 'answer-live', seq: 2, kind: 'answer' as const, payload: { text: '已定位' }, source: 'canonical' as const },
      { blockId: 'thought-live', seq: 0, kind: 'thinking' as const, payload: { text: '核查依据' }, source: 'canonical' as const },
      { blockId: 'tool-live', seq: 1, kind: 'tool' as const, source: 'canonical' as const,
        payload: { id: 'read-a', kind: 'read' as const, tool: 'Read', status: 'completed' as const, title: 'Read' } },
    ];
    const input = productInput({ status: 'running', activeTurn: { providerTurnId: 'invocation-live', sourceRevision: 8, blocks } });
    const live = reduceYunbaoRunSnapshot(input);
    const replay = reduceYunbaoRunSnapshot(structuredClone(input), live);
    expect(replay.activeTurn).toBe(live.activeTurn);
    const stale = reduceYunbaoRunSnapshot(productInput({ status: 'running',
      activeTurn: { providerTurnId: 'invocation-live', sourceRevision: 7, blocks: blocks.slice(1) },
    }), replay);
    expect(stale.activeTurn).toBe(live.activeTurn);
    const sealed = reduceYunbaoRunSnapshot(productInput({ messages: [{
      messageId: 'reply-live', sourceTurnId: 'invocation-live', origin: 'assistant', actorName: '协调者',
      transportText: '', lifecycle: 'sealed', blocks,
    }] }), stale);
    expect(sealed.turns[0].turnId).toBe(live.activeTurn?.turnId);
    expect(sealed.turns[0].blocks.map(block => block.blockId)).toEqual(['thought-live', 'tool-live', 'answer-live']);
    expect(projectChatFeedState(live).presentationRows.filter(row => row.kind === 'working')).toHaveLength(1);
    expect(projectChatFeedState(sealed).presentationRows.filter(row => row.kind === 'working')).toHaveLength(0);
    expect(projectChatFeedState(sealed).toolDetailSteps[0].status).toBe('completed');
  });

  it('keeps separated fragments of one native execution unique without moving receipts or user messages', () => {
    const input = productInput({ messages: [
      ['start', 'execution-a', 'assistant'],
      ['approval-receipt', 'interaction-a', 'assistant'],
      ['after-approval', 'execution-a', 'assistant'],
      ['file-result', 'artifact-a', 'assistant'],
      ['after-file', 'execution-a', 'assistant'],
      ['followup', 'followup', 'user'],
      ['continued', 'execution-a', 'assistant'],
      ['answer', 'execution-a', 'assistant'],
    ].map(([messageId, sourceTurnId, origin]) => ({
      messageId, sourceTurnId, origin: origin as 'assistant' | 'user',
      actorName: '', transportText: '', lifecycle: 'sealed',
      blocks: [{ blockId: `block-${messageId}`, kind: 'answer', payload: { text: messageId }, source: 'canonical' }],
    })) });
    const beforeAnswer = reduceYunbaoRunSnapshot({ ...input, messages: input.messages.slice(0, -1) });
    const snapshot = reduceYunbaoRunSnapshot(input, beforeAnswer);
    expect(snapshot.turns).toHaveLength(7);
    expect(new Set(snapshot.turns.map(turn => turn.turnId)).size).toBe(snapshot.turns.length);
    expect(snapshot.turns.map(turn => turn.turnId)).toEqual(beforeAnswer.turns.map(turn => turn.turnId));
    expect(snapshot.turns.flatMap(turn => turn.messageIds)).toEqual(input.messages.map(message => message.messageId));
    expect(snapshot.turns.filter(turn => turn.sourceTurnId === 'execution-a')).toHaveLength(4);
    for (const turn of snapshot.turns) {
      expect(turn.blocks.every(block => block.turnId === turn.turnId)).toBe(true);
      expect(snapshot.messageEnvelopes.filter(message => turn.messageIds.includes(message.messageId))
        .every(message => message.turnId === turn.turnId)).toBe(true);
    }
    expect(reduceYunbaoRunSnapshot(structuredClone(input)).turns).toEqual(snapshot.turns);
  });

  it('uses the original interaction slot and retains cancelled evidence without marking it successful', () => {
    const question = { questionId: 'interaction-a', question: '是否实施？',
      options: [{ id: 'continue', label: '继续' }], status: 'pending' as const };
    const pending = reduceYunbaoRunSnapshot(productInput({ status: 'awaiting_human',
      pendingInteractionCandidates: { approval: null, stateQuestion: question, messageQuestion: null, runtimePlan: null, messagePlan: null },
    }));
    expect(projectChatFeedState(pending).pendingInteraction).toEqual({ kind: 'question', card: question });
    const cancelled = reduceYunbaoRunSnapshot(productInput({ messages: [{
      messageId: 'cancelled-a', sourceTurnId: 'invocation-a', origin: 'assistant', actorName: '协调者',
      transportText: '', lifecycle: 'cancelled', blocks: [
        { blockId: 'partial-a', kind: 'answer', payload: { text: '已有部分结果' }, source: 'canonical' },
        { blockId: 'cancelled-tool', kind: 'tool', source: 'canonical', payload: {
          id: 'tool-a', tool: 'Read', kind: 'read', title: 'Read', status: 'cancelled',
        } },
      ],
    }] }), pending);
    expect(cancelled.turns[0].blocks.map(block => block.lifecycle)).toEqual(['cancelled', 'cancelled']);
    const projection = projectChatFeedState(cancelled);
    expect(projection.pendingInteraction).toBeNull();
    expect(projection.toolDetailSteps[0].status).toBe('cancelled');
    expect(projection.presentationRows.some(row => row.kind === 'working')).toBe(false);
  });

  it('does not carry prior run facts into a different task or manufacture execution and usage measurements', () => {
    const first = reduceYunbaoRunSnapshot(productInput({ status: 'running',
      activeTurn: { providerTurnId: 'invocation-shared', sourceRevision: 20, blocks: [] },
      stateArtifactPaths: ['/task-a/output.txt'],
    }));
    const second = reduceYunbaoRunSnapshot(productInput({ runId: 'mission-other', status: 'running',
      activeTurn: { providerTurnId: 'invocation-shared', sourceRevision: 1, blocks: [] },
    }), first);
    expect(second.runId).toBe('mission-other');
    expect(second.activeTurn?.sourceRevision).toBe(1);
    expect(second.activeTurn).not.toBe(first.activeTurn);
    expect(second.activeState.artifacts).toEqual([]);
    expect(second.executionProgress).toBeNull();
    expect(second.usage.contextUsed).toBe(0);
    expect(second.usage.contextEstimated).toBe(false);
  });
});

function runtimeState(overrides: Partial<ClutchState> = {}): ClutchState {
  return {
    run_id: 'run-reducer',
    workflow_id: '',
    current_instruction: '',
    active_node_id: '',
    active_agent: '云宝助手',
    status: 'running',
    messages: [{ id: 'user-1', agent: 'User', text: '开始' }],
    terminal_logs: [],
    changed_files: [],
    ...overrides,
  };
}

describe('Yunbao run snapshot reducer', () => {
  it('projects real execution identity and loop position even before prose, never deriving it from tools', () => {
    const state = runtimeState({
      assistant_stream: { turn_id: 'real-turn', last_seq: 4, blocks: [], execution_steps: 2 },
      pending_tool_steps: [],
      pending_model_requests: { requests: [], omitted: 0, incomplete: 1 },
    });
    const live = reduceYunbaoRunSnapshot(decodeClutchRuntime(state));
    expect(live.activeTurn).toBeNull();
    expect(live.executionProgress).toEqual({ sourceTurnId: 'real-turn', executionSteps: 2,
      modelRequests: state.pending_model_requests });
    const restored = reduceYunbaoRunSnapshot(decodeClutchRuntime(runtimeState({ status: 'idle', messages: [
      { id: 'first', turnId: 'real-turn', agent: '云宝', text: 'first', executionSteps: 1 },
      { id: 'second', turnId: 'real-turn', agent: '云宝', text: 'done', executionSteps: 2 },
      { id: 'old', agent: '云宝', text: 'legacy', toolSteps: [{ id: 'tool', tool: 'Read', kind: 'read', status: 'completed', title: 'Read', stepIndex: 8 }] },
    ] })));
    expect(restored.turns[0]).toMatchObject({ sourceTurnId: 'real-turn', messageIds: ['first', 'second'], executionSteps: 2 });
    expect(restored.turns[1].sourceTurnId).toBeUndefined();
    expect(restored.turns[1].executionSteps).toBeUndefined();
    expect(restored.executionProgress).toBeNull();
    const stopped = reduceYunbaoRunSnapshot(decodeClutchRuntime(runtimeState({ status: 'idle', messages: [
      { id: 'user-1', agent: 'User', text: '开始', executionSteps: 1, executionTurnId: 'user-1' },
    ] })));
    expect(stopped.turns[0]).toMatchObject({ turnId: 'turn:user-1', sourceTurnId: 'user-1', executionSteps: 1 });
  });
  it('restores task materials as product metadata, never additional message blocks', () => {
    const material: TaskNoteMaterial = { kind: 'experience', experience: {
      selection_id: 'chosen', context: { kind: 'live', run_id: 'source', document_id: 'notes', revision: 2 },
      text: '旧的同意', sources: [], origin: 'user_selection',
    } };
    const state = runtimeState({
      messages: [{ id: 'u1', agent: 'User', text: '核对', task_note_materials: [material] }],
      pending_chat_queue: [{ client_message_id: 'u2', text: '后来核对', task_note_materials: [material] }],
    });
    const snapshot = reduceYunbaoRunSnapshot(decodeClutchRuntime(state));
    expect(snapshot.messageEnvelopes[0]).toMatchObject({ transportText: '核对', taskNoteMaterials: [material] });
    expect(snapshot.pendingChatQueue[0].taskNoteMaterials).toEqual([material]);
    expect(snapshot.turns.flatMap(turn => turn.blocks.map(block => block.kind))).toEqual(['user-text']);
    const replay = reduceYunbaoRunSnapshot(decodeClutchRuntime(JSON.parse(JSON.stringify(state))), snapshot);
    expect(replay.turns).toEqual(snapshot.turns);
    expect(replay.messageEnvelopes).toEqual(snapshot.messageEnvelopes);
  });
  it('uses canonical seq rather than payload array order for live and restored blocks', () => {
    const live = reduceYunbaoRunSnapshot(decodeClutchRuntime(runtimeState({
      assistant_stream: {
        turn_id: 'turn-seq',
        last_seq: 3,
        blocks: [
          { block_id: 'answer-seq', seq: 2, kind: 'answer', text: '完成', sealed: false },
          { block_id: 'thinking-seq', seq: 0, kind: 'thinking', text: '分析', sealed: true },
          {
            block_id: 'tool-seq',
            seq: 1,
            kind: 'tool',
            tool_step_id: 'read-seq',
            sealed: true,
          },
        ],
      },
      pending_tool_steps: [{
        id: 'read-seq',
        kind: 'read',
        tool: 'Read',
        status: 'completed',
        title: 'Read contract',
      }],
    })));

    expect(live.activeTurn?.blocks.map((block) => [block.blockId, block.seq])).toEqual([
      ['thinking-seq', 0],
      ['tool-seq', 1],
      ['answer-seq', 2],
    ]);

    const restored = reduceYunbaoRunSnapshot(decodeClutchRuntime(runtimeState({
      status: 'passed',
      messages: [{
        id: 'assistant-seq',
        agent: '云宝助手',
        text: '',
        contentBlocks: [
          { id: 'answer-seq', seq: 2, kind: 'answer', text: '完成' },
          { id: 'thinking-seq', seq: 0, kind: 'thinking', text: '分析' },
          { id: 'tool-seq', seq: 1, kind: 'tool', toolStepId: 'read-seq' },
        ],
        toolSteps: [{
          id: 'read-seq',
          kind: 'read',
          tool: 'Read',
          status: 'completed',
          title: 'Read contract',
        }],
      }],
    })));

    expect(restored.turns[0]?.blocks.map((block) => [block.blockId, block.seq])).toEqual([
      ['thinking-seq', 0],
      ['tool-seq', 1],
      ['answer-seq', 2],
    ]);
  });

  it('materializes the cumulative provider stream as canonical active-turn blocks', () => {
    const snapshot = reduceYunbaoRunSnapshot(decodeClutchRuntime(runtimeState({
      assistant_stream: {
        turn_id: 'turn-provider-canonical',
        last_seq: 3,
        blocks: [
          {
            block_id: 'thinking-active',
            seq: 0,
            kind: 'thinking',
            lifecycle: 'sealed',
            text: '先分析',
            sealed: true,
          },
          {
            block_id: 'tool-block:read-active',
            seq: 1,
            kind: 'tool',
            lifecycle: 'sealed',
            tool_step_id: 'read-active',
            sealed: true,
          },
          {
            block_id: 'answer-active',
            seq: 2,
            kind: 'answer',
            lifecycle: 'delta',
            text: '正在回答',
            sealed: false,
          },
        ],
      },
      pending_tool_steps: [{
        id: 'read-active',
        kind: 'read',
        tool: 'Read',
        status: 'completed',
        title: 'Read contract',
      }],
    })));

    expect(snapshot.activeTurn).toMatchObject({
      turnId: 'turn:assistant:turn-provider-canonical',
      origin: 'assistant',
      messageIds: ['live:turn-provider-canonical'],
      blocks: [
        {
          blockId: 'thinking-active',
          kind: 'thinking',
          seq: 0,
          lifecycle: 'sealed',
          payload: { text: '先分析' },
        },
        {
          blockId: 'tool-block:read-active',
          kind: 'tool',
          seq: 1,
          lifecycle: 'sealed',
          payload: { id: 'read-active' },
        },
        {
          blockId: 'answer-active',
          kind: 'answer',
          seq: 2,
          lifecycle: 'delta',
          payload: { text: '正在回答' },
        },
      ],
    });
  });

  it('does not materialize whitespace-only provider prose as an empty assistant turn', () => {
    const snapshot = reduceYunbaoRunSnapshot(decodeClutchRuntime(runtimeState({
      assistant_stream: {
        turn_id: 'turn-provider-empty',
        last_seq: 2,
        blocks: [
          {
            block_id: 'thinking-empty',
            kind: 'thinking',
            text: '   ',
            sealed: false,
          },
          {
            block_id: 'answer-empty',
            kind: 'answer',
            text: '',
            sealed: false,
          },
        ],
      },
    })));

    expect(snapshot.activeTurn).toBeNull();
  });

  it('keeps cumulative stream identity across replay and accepts the terminal seal', () => {
    const first = reduceYunbaoRunSnapshot(decodeClutchRuntime(runtimeState({
      assistant_stream: {
        turn_id: 'turn-provider-1',
        last_seq: 1,
        blocks: [{ block_id: 'answer-live', kind: 'answer', text: '正', sealed: false }],
      },
    })));
    const cumulative = reduceYunbaoRunSnapshot(decodeClutchRuntime(runtimeState({
      assistant_stream: {
        turn_id: 'turn-provider-1',
        last_seq: 2,
        blocks: [{ block_id: 'answer-live', kind: 'answer', text: '正在处理', sealed: false }],
      },
    })), first);
    const replay = reduceYunbaoRunSnapshot(decodeClutchRuntime(runtimeState({
      assistant_stream: {
        turn_id: 'turn-provider-1',
        last_seq: 1,
        blocks: [{ block_id: 'answer-live', kind: 'answer', text: '正', sealed: false }],
      },
    })), cumulative);
    const duplicateSequenceReplay = reduceYunbaoRunSnapshot(decodeClutchRuntime(runtimeState({
      assistant_stream: {
        turn_id: 'turn-provider-1',
        last_seq: 2,
        blocks: [{ block_id: 'answer-live', kind: 'answer', text: '错误回退', sealed: false }],
      },
    })), replay);

    expect(duplicateSequenceReplay.activeTurn).toEqual(cumulative.activeTurn);
    expect(duplicateSequenceReplay.activeTurn).toMatchObject({
      sourceTurnId: 'turn-provider-1',
      sourceRevision: 2,
    });
    expect(duplicateSequenceReplay.activeTurn?.blocks[0]).toMatchObject({
      blockId: 'answer-live',
      payload: { text: '正在处理' },
    });

    const sealed = reduceYunbaoRunSnapshot(decodeClutchRuntime(runtimeState({
      status: 'passed',
      messages: [
        { id: 'user-1', agent: 'User', text: '开始' },
        {
          id: 'assistant-final',
          agent: '云宝助手',
          text: '正在处理',
          contentBlocks: [{ id: 'answer-live', kind: 'text', text: '正在处理' }],
        },
      ],
      assistant_stream: { turn_id: 'turn-provider-1', last_seq: 0, blocks: [] },
    })), duplicateSequenceReplay);

    expect(sealed.activeTurn).toBeNull();
    expect(sealed.turns.at(-1)?.blocks).toEqual([
      expect.objectContaining({
        blockId: 'answer-live',
        lifecycle: 'sealed',
      }),
    ]);
  });

  it('accepts same-revision tool enrichment without replaying provider prose', () => {
    const first = reduceYunbaoRunSnapshot(decodeClutchRuntime(runtimeState({
      assistant_stream: {
        turn_id: 'turn-tool-enrichment',
        last_seq: 2,
        blocks: [
          {
            block_id: 'answer-tool-enrichment',
            seq: 0,
            kind: 'answer',
            text: '正在处理',
            sealed: false,
          },
          {
            block_id: 'tool-block:read-enrichment',
            seq: 1,
            kind: 'tool',
            tool_step_id: 'read-enrichment',
            sealed: true,
          },
        ],
      },
      pending_tool_steps: [{
        id: 'read-enrichment',
        kind: 'read',
        tool: 'Read',
        status: 'completed',
        title: 'Read contract',
      }],
    })));

    const enriched = reduceYunbaoRunSnapshot(decodeClutchRuntime(runtimeState({
      assistant_stream: {
        turn_id: 'turn-tool-enrichment',
        last_seq: 2,
        blocks: [
          {
            block_id: 'answer-tool-enrichment',
            seq: 0,
            kind: 'answer',
            text: '错误回放不得覆盖',
            sealed: false,
          },
          {
            block_id: 'tool-block:read-enrichment',
            seq: 1,
            kind: 'tool',
            tool_step_id: 'read-enrichment',
            sealed: true,
          },
        ],
      },
      pending_tool_steps: [{
        id: 'read-enrichment',
        kind: 'read',
        tool: 'Read',
        status: 'completed',
        title: 'Read contract',
        verificationReport: {
          title: 'Verification',
          conclusion: 'passed',
          steps: [{ id: 'typecheck', name: 'Typecheck', status: 'passed' }],
        },
        diffSummary: {
          title: 'Changes',
          files: [{ path: 'src/example.ts', status: 'M' }],
        },
      }],
    })), first);

    expect(enriched.activeTurn?.blocks[0]).toMatchObject({
      blockId: 'answer-tool-enrichment',
      payload: { text: '正在处理' },
    });
    expect(enriched.activeTurn?.blocks[1]).toMatchObject({
      blockId: 'tool-block:read-enrichment',
      payload: {
        id: 'read-enrichment',
        verificationReport: {
          conclusion: 'passed',
        },
        diffSummary: {
          files: [{ path: 'src/example.ts', status: 'M' }],
        },
      },
    });
  });

  it('does not deduplicate identical text across distinct turns', () => {
    const snapshot = reduceYunbaoRunSnapshot(decodeClutchRuntime(runtimeState({
      status: 'passed',
      messages: [
        { id: 'user-1', agent: 'User', text: '继续' },
        { id: 'assistant-1', agent: '云宝助手', text: '完成' },
        { id: 'user-2', agent: 'User', text: '继续' },
        { id: 'assistant-2', agent: '云宝助手', text: '完成' },
      ],
    })));

    expect(snapshot.turns.map((turn) => turn.messageIds)).toEqual([
      ['user-1'],
      ['assistant-1'],
      ['user-2'],
      ['assistant-2'],
    ]);
    expect(snapshot.messageEnvelopes.map((message) => message.messageId)).toEqual([
      'user-1',
      'assistant-1',
      'user-2',
      'assistant-2',
    ]);
  });
});

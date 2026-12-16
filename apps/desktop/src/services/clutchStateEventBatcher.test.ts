import { describe, expect, it } from 'vitest';
import {
  createFrameEventBatcher,
  type EventBatcherScheduler,
} from './clutchStateEventBatcher';
import { ClutchStateStore } from './clutchState';
import { coalesceAppRenderEvents } from './clutchState';
import { decodeClutchRuntime } from './clutchRuntimeDecoder';
import { reduceYunbaoRunSnapshot } from './yunbaoRunSnapshotReducer';
import { projectTaskNoteExecution } from '../components/taskNoteExecution';

class ManualScheduler implements EventBatcherScheduler {
  private nextHandle = 1;
  private frames = new Map<number, () => void>();
  private tasks = new Map<number, () => void>();

  requestFrame(callback: () => void): number | null {
    const handle = this.nextHandle++;
    this.frames.set(handle, callback);
    return handle;
  }

  cancelFrame(handle: number): void {
    this.frames.delete(handle);
  }

  requestTask(callback: () => void): number {
    const handle = this.nextHandle++;
    this.tasks.set(handle, callback);
    return handle;
  }

  cancelTask(handle: number): void {
    this.tasks.delete(handle);
  }

  runFrame(): void {
    const callback = this.frames.values().next().value as (() => void) | undefined;
    callback?.();
  }

  runTask(): void {
    const callback = this.tasks.values().next().value as (() => void) | undefined;
    callback?.();
  }

  hasPendingWork(): boolean {
    return this.frames.size > 0 || this.tasks.size > 0;
  }

  runAllFrames(limit = 10_000): void {
    let count = 0;
    while (this.frames.size > 0) {
      if (count >= limit) throw new Error('frame drain limit exceeded');
      count += 1;
      this.runFrame();
    }
  }
}

describe('createFrameEventBatcher', () => {
  it('applies same-frame render events once, in arrival order', () => {
    const scheduler = new ManualScheduler();
    const batches: string[][] = [];
    const batcher = createFrameEventBatcher<string>(
      (items) => batches.push(items),
      (item) => item.startsWith('render:'),
      { scheduler },
    );

    batcher('render:first');
    batcher('render:second');

    expect(batches).toEqual([]);
    scheduler.runFrame();
    expect(batches).toEqual([['render:first', 'render:second']]);
  });

  it('uses the task fallback when animation frames are suspended', () => {
    const scheduler = new ManualScheduler();
    const batches: string[][] = [];
    const batcher = createFrameEventBatcher<string>(
      (items) => batches.push(items),
      () => true,
      { scheduler },
    );

    batcher('render:fallback');
    scheduler.runTask();

    expect(batches).toEqual([['render:fallback']]);
    scheduler.runFrame();
    expect(batches).toEqual([['render:fallback']]);
  });

  it('treats a control event as an immediate ordered barrier', () => {
    const scheduler = new ManualScheduler();
    const batches: string[][] = [];
    const batcher = createFrameEventBatcher<string>(
      (items) => batches.push(items),
      (item) => item.startsWith('render:'),
      { scheduler },
    );

    batcher('render:first');
    batcher('control:completed');

    expect(batches).toEqual([['render:first', 'control:completed']]);
    scheduler.runFrame();
    expect(batches).toEqual([['render:first', 'control:completed']]);
  });

  it('lets a control event advance only one bounded slice without reordering', () => {
    const scheduler = new ManualScheduler();
    const batches: string[][] = [];
    const batcher = createFrameEventBatcher<string>(
      (items) => batches.push(items),
      (item) => item.startsWith('render:'),
      { scheduler, maxItemsPerFrame: 2 },
    );

    batcher('render:first');
    batcher('render:second');
    batcher('render:third');
    batcher('control:completed');

    expect(batches).toEqual([['render:first', 'render:second']]);

    scheduler.runFrame();

    expect(batches).toEqual([
      ['render:first', 'render:second'],
      ['render:third', 'control:completed'],
    ]);
  });

  it('keeps every long-stream slice bounded and preserves arrival order', () => {
    const scheduler = new ManualScheduler();
    const batches: number[][] = [];
    const batcher = createFrameEventBatcher<number>(
      (items) => batches.push(items),
      (item) => item >= 0,
      { scheduler, maxItemsPerFrame: 100 },
    );
    const items = Array.from({ length: 10_001 }, (_, index) => index);

    for (const item of items) batcher(item);
    batcher(-1);
    scheduler.runAllFrames();

    expect(batches.every((batch) => batch.length <= 100)).toBe(true);
    expect(batches.flat()).toEqual([...items, -1]);
  });

  it('discards only queued matches after a partial head advance', () => {
    const scheduler = new ManualScheduler();
    const batches: string[][] = [];
    const batcher = createFrameEventBatcher<string>(
      (items) => batches.push(items),
      () => true,
      { scheduler, maxItemsPerFrame: 2 },
    );

    batcher('first');
    batcher('second');
    batcher('discard-me');
    batcher('fourth');
    scheduler.runFrame();
    batcher.discard((item) => item === 'discard-me');
    scheduler.runAllFrames();

    expect(batches).toEqual([
      ['first', 'second'],
      ['fourth'],
    ]);
  });

  it('cancels scheduled work and drops the queue on dispose', () => {
    const scheduler = new ManualScheduler();
    const batches: string[][] = [];
    const batcher = createFrameEventBatcher<string>(
      (items) => batches.push(items),
      () => true,
      { scheduler },
    );

    batcher('render:stale');
    expect(scheduler.hasPendingWork()).toBe(true);

    batcher.dispose();

    expect(scheduler.hasPendingWork()).toBe(false);
    scheduler.runFrame();
    scheduler.runTask();
    expect(batches).toEqual([]);
  });
});

describe('ClutchStateStore WebSocket rendering', () => {
  it('does not treat the retired live_response patch as a canonical draft', () => {
    const runId = 'run-stream';
    const items = ['真', '真实', '真实流式'].map((liveResponse) => ({
      expectedRunId: runId,
      envelope: {
        event: 'state_patch' as const,
        data: { run_id: runId, patch: { live_response: liveResponse } },
      },
    }));

    expect(coalesceAppRenderEvents(items)).toEqual(items);
  });

  it('coalesces reconnect-safe assistant snapshots without crossing a state barrier', () => {
    const runId = 'run-stream-blocks';
    const stream = (lastSeq: number, text: string, turnId = 'turn-current') => ({
      expectedRunId: runId,
      envelope: {
        event: 'state_patch' as const,
        data: {
          run_id: runId,
          patch: {
            assistant_stream: {
              turn_id: turnId,
              last_seq: lastSeq,
              blocks: [{
                block_id: 'assistant-block-1',
                kind: 'provisional' as const,
                text,
                sealed: false,
              }],
            },
          },
        },
      },
    });
    const toolBarrier = {
      expectedRunId: runId,
      envelope: {
        event: 'state_patch' as const,
        data: { run_id: runId, patch: { pending_tool_steps: [] } },
      },
    };

    expect(coalesceAppRenderEvents([
      stream(1, '真'),
      stream(2, '真实'),
      toolBarrier,
      stream(3, '最终'),
    ])).toEqual([
      stream(2, '真实'),
      toolBarrier,
      stream(3, '最终'),
    ]);
    const packet = stream(2, '工具');
    const orderedTool = {...packet, envelope:{...packet.envelope,data:{run_id:runId,
      patch:{...packet.envelope.data.patch, pending_tool_steps:[]}}}};
    const mixed = [stream(1, '真'), orderedTool, stream(3, '最终')];
    expect(coalesceAppRenderEvents(mixed)).toEqual(mixed);
  });

  it('never coalesces cumulative snapshots from different G2 turn identities', () => {
    const runId = 'run-stream-turn-scope';
    const stream = (turnId: string, lastSeq: number, text: string) => ({
      expectedRunId: runId,
      envelope: {
        event: 'state_patch' as const,
        data: {
          run_id: runId,
          patch: {
            assistant_stream: {
              turn_id: turnId,
              last_seq: lastSeq,
              blocks: [{
                block_id: `${turnId}:answer`,
                kind: 'provisional' as const,
                text,
                sealed: false,
              }],
            },
          },
        },
      },
    });
    const previous = stream('turn-previous', 5, '上一轮');
    const current = stream('turn-current', 1, '这一轮');

    expect(coalesceAppRenderEvents([previous, current])).toEqual([
      previous,
      current,
    ]);
  });

  it('coalesces reasoning-bearing cumulative snapshots from the canonical runner', () => {
    const runId = 'run-reasoning-stream';
    const stream = (lastSeq: number, text: string) => ({
      expectedRunId: runId,
      envelope: {
        event: 'state_patch' as const,
        data: {
          run_id: runId,
          patch: {
            assistant_stream: {
              turn_id: 'turn-reasoning',
              last_seq: lastSeq,
              blocks: [{
                block_id: 'thinking-1',
                kind: 'thinking' as const,
                text,
                sealed: false,
              }],
            },
          },
        },
      },
    });

    expect(coalesceAppRenderEvents([
      stream(1, '先'),
      stream(2, '先检查'),
      stream(3, '先检查 owner'),
    ])).toEqual([stream(3, '先检查 owner')]);
  });

  it('keeps the highest cumulative sequence when same-frame delivery is out of order', () => {
    const runId = 'run-out-of-order-frame';
    const stream = (lastSeq: number, text: string) => ({
      expectedRunId: runId,
      envelope: {
        event: 'state_patch' as const,
        data: {
          run_id: runId,
          patch: {
            assistant_stream: {
              turn_id: 'turn-current',
              last_seq: lastSeq,
              blocks: [{
                block_id: 'assistant-block-1',
                kind: 'answer' as const,
                text,
                sealed: false,
              }],
            },
          },
        },
      },
    });

    expect(coalesceAppRenderEvents([
      stream(2, 'newer cumulative text'),
      stream(1, 'stale cumulative text'),
    ])).toEqual([stream(2, 'newer cumulative text')]);
  });

  it('does not let a late cumulative assistant snapshot rewind visible text', () => {
    const scheduler = new ManualScheduler();
    const store = new ClutchStateStore({ websocketEventScheduler: scheduler });
    const runId = store.getSnapshot().run_id;
    const stream = (lastSeq: number, text: string) => ({
      event: 'state_patch' as const,
      data: {
        run_id: runId,
        patch: {
          assistant_stream: {
            last_seq: lastSeq,
            blocks: [{
              block_id: 'assistant-block-1',
              kind: 'answer' as const,
              text,
              sealed: false,
            }],
          },
        },
      },
    });

    store.applyWebSocketEnvelope(stream(2, 'newer cumulative text'));
    scheduler.runFrame();
    store.applyWebSocketEnvelope(stream(1, 'stale text'));
    scheduler.runFrame();

    expect(store.getSnapshot().assistant_stream).toMatchObject({
      last_seq: 2,
      blocks: [{ text: 'newer cumulative text' }],
    });
  });

  it('rejects a delayed cumulative snapshot after the lifecycle opened a new turn', () => {
    const scheduler = new ManualScheduler();
    const store = new ClutchStateStore({ websocketEventScheduler: scheduler });
    const runId = store.getSnapshot().run_id;

    store.applyWebSocketEnvelope({
      event: 'state_patch',
      data: {
        run_id: runId,
        patch: {
          status: 'running',
          assistant_stream: { turn_id: 'turn-current', last_seq: 0, blocks: [] },
        },
      },
    });
    scheduler.runFrame();
    store.applyWebSocketEnvelope({
      event: 'state_patch',
      data: {
        run_id: runId,
        patch: {
          assistant_stream: {
            turn_id: 'turn-previous',
            last_seq: 9,
            blocks: [{
              block_id: 'turn-previous:answer',
              kind: 'answer',
              text: '不应串入的新旧内容',
              sealed: false,
            }],
          },
        },
      },
    });
    scheduler.runFrame();

    expect(store.getSnapshot().assistant_stream).toEqual({
      turn_id: 'turn-current',
      last_seq: 0,
      blocks: [],
    });
  });

  it('does not let a late reasoning snapshot bypass last-sequence monotonicity', () => {
    const scheduler = new ManualScheduler();
    const store = new ClutchStateStore({ websocketEventScheduler: scheduler });
    const runId = store.getSnapshot().run_id;
    const stream = (lastSeq: number, text: string) => ({
      event: 'state_patch' as const,
      data: {
        run_id: runId,
        patch: {
          assistant_stream: {
            last_seq: lastSeq,
            blocks: [{
              block_id: 'thinking-1',
              kind: 'thinking' as const,
              text,
              sealed: false,
            }],
          },
        },
      },
    });

    store.applyWebSocketEnvelope(stream(4, 'newer reasoning'));
    scheduler.runFrame();
    store.applyWebSocketEnvelope(stream(3, 'stale reasoning'));
    scheduler.runFrame();

    expect(store.getSnapshot().assistant_stream).toMatchObject({
      last_seq: 4,
      blocks: [{ text: 'newer reasoning' }],
    });
  });

  it('keeps real live steps through the original store, discards stale frames and restores the same sealed execution', () => {
    const scheduler = new ManualScheduler();
    const store = new ClutchStateStore({ websocketEventScheduler: scheduler });
    const runId = store.getSnapshot().run_id;
    const patch = (value: Record<string, unknown>) => store.applyWebSocketEnvelope({
      event: 'state_patch', data: { run_id: runId, patch: value },
    });
    const execution = () => projectTaskNoteExecution(reduceYunbaoRunSnapshot(decodeClutchRuntime(store.getSnapshot())));
    patch({ status: 'running', assistant_stream: { turn_id: 'u-live', last_seq: 0, blocks: [] } });
    scheduler.runAllFrames();
    expect(execution().rounds[0].executionSteps).toBeNull();
    patch({ assistant_stream: { turn_id: 'u-live', last_seq: 2, execution_steps: 2, blocks: [] } });
    patch({ assistant_stream: { turn_id: 'u-live', last_seq: 1, execution_steps: 1, blocks: [] } });
    scheduler.runAllFrames();
    expect(execution().rounds[0]).toMatchObject({ id: 'u-live', active: true, executionSteps: 2, items: [] });
    patch({ status: 'idle', assistant_stream: { last_seq: 0, blocks: [] }, messages: [
      { id: 'u-live', agent: 'User', text: '开始', executionSteps: 2, executionTurnId: 'u-live' },
    ] });
    scheduler.runAllFrames();
    expect(store.getSnapshot().messages[0]).not.toHaveProperty('turnId');
    expect(execution().rounds[0]).toMatchObject({ id: 'u-live', active: false, executionSteps: 2 });
    expect(execution().rounds).toHaveLength(1);
  });

  it('still accepts sequence-zero stream cleanup when lifecycle state is the barrier', () => {
    const scheduler = new ManualScheduler();
    const store = new ClutchStateStore({ websocketEventScheduler: scheduler });
    const runId = store.getSnapshot().run_id;

    store.applyWebSocketEnvelope({
      event: 'state_patch',
      data: {
        run_id: runId,
        patch: {
          status: 'running',
          assistant_stream: {
            last_seq: 4,
            blocks: [{
              block_id: 'answer-1',
              kind: 'answer',
              text: 'sealed soon',
              sealed: false,
            }],
          },
        },
      },
    });
    scheduler.runFrame();
    store.applyWebSocketEnvelope({
      event: 'state_patch',
      data: {
        run_id: runId,
        patch: {
          status: 'idle',
          assistant_stream: { last_seq: 0, blocks: [] },
        },
      },
    });
    scheduler.runFrame();

    expect(store.getSnapshot()).toMatchObject({
      status: 'idle',
      assistant_stream: { last_seq: 0, blocks: [] },
    });
  });

  it('keeps lifecycle and non-draft patches as ordering barriers', () => {
    const runId = 'run-stream';
    const draft = (lastSeq: number, value: string) => ({
      expectedRunId: runId,
      envelope: {
        event: 'state_patch' as const,
        data: {
          run_id: runId,
          patch: {
            assistant_stream: {
              turn_id: 'turn-barrier',
              last_seq: lastSeq,
              blocks: [{
                block_id: 'assistant-block-1',
                kind: 'provisional' as const,
                text: value,
                sealed: false,
              }],
            },
          },
        },
      },
    });
    const status = {
      expectedRunId: runId,
      envelope: {
        event: 'state_patch' as const,
        data: {
          run_id: runId,
          patch: {
            status: 'idle' as const,
            assistant_stream: { turn_id: 'turn-barrier', last_seq: 0, blocks: [] },
          },
        },
      },
    };

    expect(coalesceAppRenderEvents([
      draft(1, 'a'),
      draft(2, 'ab'),
      status,
      draft(1, 'x'),
    ])).toEqual([
      draft(2, 'ab'),
      status,
      draft(1, 'x'),
    ]);
  });

  it('publishes multiple render patches through one snapshot notification', () => {
    const scheduler = new ManualScheduler();
    const store = new ClutchStateStore({ websocketEventScheduler: scheduler });
    const snapshots: Array<{ activeAgent: string; activeNodeId: string }> = [];
    store.subscribe(() => {
      const snapshot = store.getSnapshot();
      snapshots.push({
        activeAgent: snapshot.active_agent,
        activeNodeId: snapshot.active_node_id,
      });
    });

    store.applyWebSocketEnvelope({
      event: 'state_patch',
      data: { run_id: store.getSnapshot().run_id, patch: { active_agent: 'Builder' } },
    });
    store.applyWebSocketEnvelope({
      event: 'state_patch',
      data: { run_id: store.getSnapshot().run_id, patch: { active_node_id: 'implement' } },
    });

    expect(snapshots).toEqual([]);
    expect(store.getSnapshot().active_agent).not.toBe('Builder');

    scheduler.runFrame();

    expect(snapshots).toEqual([
      { activeAgent: 'Builder', activeNodeId: 'implement' },
    ]);
  });

  it('does not delay lifecycle state behind a pending render frame', () => {
    const scheduler = new ManualScheduler();
    const store = new ClutchStateStore({ websocketEventScheduler: scheduler });
    let notifications = 0;
    store.subscribe(() => {
      notifications += 1;
    });

    store.applyWebSocketEnvelope({
      event: 'state_patch',
      data: { run_id: store.getSnapshot().run_id, patch: { status: 'running' } },
    });
    store.applyWebSocketEnvelope({
      event: 'human_required',
      data: { run_id: store.getSnapshot().run_id },
    });

    expect(store.getSnapshot().status).toBe('awaiting_human');
    expect(notifications).toBe(1);
    scheduler.runFrame();
    expect(notifications).toBe(1);
  });

  it('cancels queued envelopes when canonical state switches to another run', () => {
    const scheduler = new ManualScheduler();
    const store = new ClutchStateStore({ websocketEventScheduler: scheduler });
    const previousRunId = store.getSnapshot().run_id;

    store.applyWebSocketEnvelope({
      event: 'state_patch',
      data: { run_id: previousRunId, patch: { active_agent: 'Stale Agent' } },
    });

    expect(scheduler.hasPendingWork()).toBe(true);

    store.replaceState({
      ...store.getSnapshot(),
      run_id: 'run-next',
      active_agent: 'Current Agent',
    });

    expect(scheduler.hasPendingWork()).toBe(false);
    scheduler.runFrame();
    expect(store.getSnapshot().active_agent).toBe('Current Agent');
  });
});

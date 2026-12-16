import { createServer } from 'node:http';
import { describe, expect, it, vi } from 'vitest';

import { projectChatFeedState } from '../components/chatFeedProjection';
import type { PragmaMissionRead } from './pragmaRuntimeDecoder';
import { createPragmaRuntimeObservation, type PragmaOutputItem } from './pragmaRuntimeObservation';
import { reduceYunbaoRunSnapshot } from './yunbaoRunSnapshotReducer';
import { parseToolStepDetail, toolArgumentsForStep } from './toolSemantics';
import { openPragmaMemberProcess } from './pragmaMemberProcess';
import { normalizeToolSteps } from './structuredStateNormalization';
import { observePragmaRuntime } from './pragmaRuntimeObservationApi';

export function runningSource(): PragmaMissionRead {
  return { runId: 'task-a', missionId: 'mission-a', workspacePath: '/task-a', scope: { kind: 'root' },
    execution: { executionId: 'execution-a', rootInvocationId: 'lead', status: 'running', lastAppliedSequence: 1 },
    invocations: [{ invocationId: 'lead', contextId: 'context-a', status: 'running' }],
    histories: [{ invocationId: 'lead', contextId: 'context-a', messages: [] }],
    acceptedUser: { messageId: 'user-a', text: '核查任务', time: '2026-10-07T01:00:00Z' },
    pendingInteraction: null, issues: [] };
}

export function output(id: string, channel: PragmaOutputItem['channel'], rest: Partial<PragmaOutputItem> = {}): PragmaOutputItem {
  return { sourceEventId: id, executionId: 'execution-a', invocationId: 'lead', contextId: 'context-a',
    runId: 'native-a', source: { kind: 'runtime', sessionId: 'root' }, channel,
    occurredAt: '2026-10-07T01:00:01Z', ...rest };
}

describe('original output replay through the sole decoder and reducer', () => {
  it.each([
    ['root', false], ['invocation', false], ['root', true], ['invocation', true],
  ] as const)('consumes HTTP failure in %s with changed retry=%s without duplicate answer, including reconnect and continuation', async (kind, changedRetry) => {
    const answer = '无法判断：brief.md:2 规划为24GB，training.log:3 记为16GiB，日志缺少作业或设备标识；材料不一致，所以不能据此判定是否为同一设备。\n退出码在 training.log:4 的“run exited 1”，属于虚构记载，并非核实结果。\n最少需补充：作业或资源ID、主机、采集时点，以及GB/GiB口径统一的显存。\n更正：撤回“不存在其他材料”，改为仅称“本轮只读取了上述材料”。';
    expect(Array.from(answer)).toHaveLength(204);
    const initial = runningSource();
    initial.executorKind = 'team';
    initial.scope = kind === 'root' ? { kind } : { kind, invocationId: 'lead' };
    const state = createPragmaRuntimeObservation(initial);
    // An earlier durable message with identical text is still a separate fact.
    const older = { ...runningSource(), execution: { ...initial.execution!, executionId: 'older', status: 'succeeded' as const, terminalText: answer },
      invocations: [{ ...initial.invocations[0], status: 'succeeded' as const }],
      histories: [{ ...initial.histories[0], messages: [{ sequence: 2, runId: 'old-run',
        message: { role: 'assistant', timestamp: 1, stopReason: 'stop', content: [{ type: 'text', text: answer }] } }] }] };
    if (kind === 'root') state.consumeHistory({ ...initial, historyPage: { turns: [older], nextBeforeCursor: null, complete: true } });
    let live = reduceYunbaoRunSnapshot(state.decode());
    const failed = structuredClone(initial);
    failed.execution!.status = 'failed';
    failed.execution!.lastAppliedSequence = 53;
    failed.invocations[0].status = 'failed';
    failed.invocations[0].error = JSON.stringify([{ code: 'custom', path: [], message:
      'Final answer exceeds 180 characters (including punctuation and whitespace). Actual length: 204 characters. Shorten by at least 24 characters.' }], null, 2) + '\nRaw output:\n' + answer;
    const firstAttempt = '纠正前的不同回答：' + answer;
    const frames = [
      { kind: 'output', value: output('tool', 'tool', { value: { toolCallId: 'skill', toolName: 'read_skill',
        inputPreview: { key: 'yunbao-builtin/ctyun-research' }, outputPreview: 'original revision receipt' } }) },
      ...(changedRetry ? [{ kind: 'output', value: output('first-attempt', 'message', { value: { role: 'assistant', timestamp: 1,
        stopReason: 'stop', content: [{ type: 'text', text: firstAttempt }] } }) }] : []),
      { kind: 'output', value: output('partial', 'message', { delta: answer }) },
      { kind: 'output', value: output('completion', 'message', { value: { role: 'assistant', timestamp: 2,
        stopReason: 'stop', content: [{ type: 'text', text: answer }] } }) },
      { kind: 'source', value: failed }, { kind: 'done', value: { status: 'failed' } },
    ];
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(`${request.method} ${request.url}`);
      response.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      const bytes = Buffer.from(frames.map(frame => JSON.stringify(frame)).join('\n') + '\n');
      // Use actual HTTP and split a multibyte character across writes.
      const split = bytes.indexOf(Buffer.from('无法判断')) + 1;
      response.write(bytes.subarray(0, split));
      setImmediate(() => response.end(bytes.subarray(split)));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as { port: number };
    const nativeFetch = globalThis.fetch;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) =>
      nativeFetch(new URL(String(url), `http://127.0.0.1:${address.port}`), init));
    try {
      await observePragmaRuntime('task-a', new AbortController().signal, event => {
        state.consume(event);
        if (event.kind === 'output' && event.value.sourceEventId === 'completion') {
          live = reduceYunbaoRunSnapshot(state.decode());
          if (kind === 'invocation') state.resumeMember(structuredClone(initial));
        }
      }, kind === 'root' ? undefined : { runId: 'task-a', executionId: 'execution-a', invocationId: 'lead' });
    } finally {
      fetch.mockRestore();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
    expect(requests).toEqual([`GET /api/runs/task-a/runtime/watch${kind === 'root' ? '' : '?execution_id=execution-a&invocation_id=lead'}`]);
    const result = reduceYunbaoRunSnapshot(state.decode(), live);
    expect(result.status).toBe('failed');
    const blocks = result.turns.flatMap(turn => turn.blocks);
    expect(blocks.filter(block => block.kind === 'narration' && block.payload.text === answer)).toHaveLength(0);
    expect(blocks.filter(block => block.kind === 'narration' && block.payload.text === firstAttempt)).toHaveLength(0);
    expect(blocks.filter(block => block.kind === 'answer')).toHaveLength(kind === 'root' ? 1 : 0);
    expect(blocks.filter(block => block.kind === 'tool')).toHaveLength(1);
    const failure = blocks.find(block => block.kind === 'error')!;
    expect(failure.payload).toMatchObject({ message: failed.invocations[0].error,
      summary: '回答为 204 字，超过 180 字限制。可在当前任务中继续调整。' });
    const cold = createPragmaRuntimeObservation(failed).decode();
    expect(cold.messages.flatMap(message => message.blocks).find(block => block.kind === 'error')!.payload).toEqual(failure.payload);
    if (kind === 'root') {
      const next = runningSource();
      next.execution!.executionId = 'continued';
      state.advanceExecution({ ...next, historyPage: { turns: [failed], nextBeforeCursor: null, complete: true } });
      state.consume({ kind: 'output', value: output('new', 'message', { executionId: 'continued', delta: answer }) });
      // The new task round must not be suppressed by an older failure.
      expect(state.decode().messages.flatMap(message => message.blocks).filter(block => block.kind === 'narration')).toHaveLength(1);
    }
  });

  it('keeps partial output on unrelated failures and on a non-matching rejected answer', () => {
    for (const error of ['network disconnected', 'Final answer exceeds 5 characters.\nRaw output:\ndifferent text']) {
      const initial = runningSource();
      const state = createPragmaRuntimeObservation(initial);
      state.consume({ kind: 'output', value: output('partial', 'message', { delta: 'partial evidence' }) });
      state.consume({ kind: 'source', value: { ...initial, execution: { ...initial.execution!, status: 'failed' },
        invocations: [{ ...initial.invocations[0], status: 'failed', error }] } });
      expect(JSON.stringify(state.decode())).toContain('partial evidence');
    }
  });

  it('keeps a nested member completion and tool-use narration when its parent answer is rejected', () => {
    const initial = runningSource();
    initial.scope = { kind: 'invocation', invocationId: 'lead' };
    const state = createPragmaRuntimeObservation(initial);
    const nestedAnswer = 'nested exact evidence';
    state.consume({ kind: 'output', value: output('nested-stop', 'message', { runId: 'nested-run',
      source: { kind: 'runtime', sessionId: 'nested', parentSessionId: 'root' },
      value: { role: 'assistant', timestamp: 1, stopReason: 'stop', content: [{ type: 'text', text: nestedAnswer }] } }) });
    state.consume({ kind: 'output', value: output('tool-use-text', 'message', { value: { role: 'assistant', timestamp: 2,
      stopReason: 'toolUse', content: [{ type: 'text', text: '读取材料的过程说明' }] } }) });
    state.resumeMember(structuredClone(initial));
    state.consume({ kind: 'source', value: { ...initial, execution: { ...initial.execution!, status: 'failed' },
      invocations: [{ ...initial.invocations[0], status: 'failed',
        error: 'Final answer exceeds 5 characters.\nRaw output:\n' + nestedAnswer }] } });
    const text = state.decode().messages.flatMap(message => message.blocks)
      .filter(block => block.kind === 'narration').map(block => block.payload.text);
    expect(text).toEqual(expect.arrayContaining([nestedAnswer, '读取材料的过程说明']));
  });

  it.each([false, true])('keeps known tool-use text after reconnect with an earlier stop=%s', earlierStop => {
    const initial = runningSource();
    initial.scope = { kind: 'invocation', invocationId: 'lead' };
    const state = createPragmaRuntimeObservation(initial);
    if (earlierStop) {
      state.consume({ kind: 'output', value: output('attempt', 'message', { value: { role: 'assistant', timestamp: 1,
        stopReason: 'stop', content: [{ type: 'text', text: '先前未通过的完整答复' }] } }) });
      state.resumeMember(structuredClone(initial));
    }
    const process = '工具调用前的过程说明';
    state.consume({ kind: 'output', value: output('process', 'message', { value: { role: 'assistant', timestamp: 2,
      stopReason: 'toolUse', content: [{ type: 'text', text: process }] } }) });
    state.resumeMember(structuredClone(initial));
    const texts = () => state.decode().messages.flatMap(message => message.blocks)
      .filter(block => block.kind === 'narration').map(block => block.payload.text);
    expect(texts()).toContain(process);
    state.consume({ kind: 'source', value: { ...initial, execution: { ...initial.execution!, status: 'failed' },
      invocations: [{ ...initial.invocations[0], status: 'failed',
        error: 'Final answer exceeds 5 characters.\nRaw output:\n' + (earlierStop ? '最后未通过的答复' : process) }] } });
    expect(texts()).toEqual([process]);
  });

  it.each(['read_skill', 'read_file', 'custom_tool'])('renders %s streaming/completed/failed native tool bodies through the production parser', toolName => {
    for (const isError of [false, true]) {
      const state = createPragmaRuntimeObservation(runningSource());
      const args = { path: '/exact/file.md' };
      state.consume({ kind: 'output', value: output('start', 'tool', {
        value: { toolCallId: 'call', toolName, inputPreview: args },
      }) });
      const step = () => projectChatFeedState(reduceYunbaoRunSnapshot(state.decode())).toolDetailSteps[0];
      for (const [index, delta] of ['first ', 'second\n'].entries()) {
        state.consume({ kind: 'output', value: output(`delta-${index}`, 'tool', {
          source: { kind: 'runtime', toolCallId: 'call' }, delta,
        }) });
      }
      expect(step().status).toBe('running');
      expect(parseToolStepDetail(step().detail).body).toBe('first second');
      expect(normalizeToolSteps([step()])[0].result).toMatchObject({ characters: 13, retainedCharacters: 13, storage: 'inline' });
      const body = '  exact final\nbody  ';
      state.consume({ kind: 'output', value: output('finish', 'tool', { value: {
        toolCallId: 'call', toolName, ...(isError ? { message: body } : { outputPreview: body }),
      } }) });
      expect(step().status).toBe(isError ? 'failed' : 'completed');
      expect(parseToolStepDetail(step().detail)).toMatchObject({ body: body.trim(), isError });
      expect(toolArgumentsForStep(step())).toEqual(args);
      expect(step().detail).toBe(`${JSON.stringify(args)}\n\n── ${isError ? 'error' : 'result'} ──\n${body}`);
      expect(normalizeToolSteps([step()])[0].result).toMatchObject({ characters: body.length, retainedCharacters: body.length, storage: 'inline' });
    }
  });
  it('anchors replay outside the loaded member page and keeps ordinals through prepend and seal', () => {
    const current = runningSource();
    current.scope = { kind: 'invocation', invocationId: 'lead' };
    current.acceptedUser = null;
    current.histories[0].messages = [{ sequence: 9, runId: 'native-a', textOrdinalStart: { assistant: 2, thinking: 0 },
      message: { role: 'assistant', timestamp: 3000, stopReason: 'toolUse', content: [{ type: 'text', text: 'latest sealed' }] } }];
    current.memberPage = { nextBeforeCursor: 'before-nine', complete: false, replayAnchors: [
      { contextId: 'context-a', runId: 'native-a', sequence: 3, timestamp: 1000, assistantAfter: 1, thinkingAfter: 0 },
      { contextId: 'context-a', runId: 'native-a', sequence: 6, timestamp: 2000, assistantAfter: 2, thinkingAfter: 0 },
      { contextId: 'context-a', runId: 'native-a', sequence: 9, timestamp: 3000, assistantAfter: 3, thinkingAfter: 0 },
    ] };
    const state = createPragmaRuntimeObservation(current);
    state.consume({ kind: 'source', value: structuredClone(current) });
    state.consume({ kind: 'output', value: output('old-completion', 'message', { value: { role: 'assistant', timestamp: 1000,
      stopReason: 'toolUse', content: [{ type: 'text', text: 'page-external old message' }] } }) });
    state.consume({ kind: 'output', value: output('middle-delta', 'message', { delta: 'must stay hidden' }) });
    state.consume({ kind: 'output', value: output('old-tool', 'tool', { value: {
      toolCallId: 'page-external-tool', toolName: 'old_read', outputPreview: 'old tool result' } }) });
    expect(JSON.stringify(state.decode().messages)).not.toContain('must stay hidden');
    expect(JSON.stringify(state.decode().messages)).not.toContain('page-external old message');
    expect(JSON.stringify(state.decode().messages)).not.toContain('page-external-tool');
    state.consume({ kind: 'output', value: output('latest-completion', 'message', { value: current.histories[0].messages[0].message }) });
    state.consume({ kind: 'output', value: output('new-delta', 'message', { delta: 'new live' }) });
    expect(JSON.stringify(state.decode().messages)).not.toContain('page-external-tool');
    const liveId = state.decode().messages.at(-1)!.blocks[0].blockId;
    expect(liveId).toContain('"assistant",3]');
    const earlier = structuredClone(current);
    earlier.invocations[0].status = 'succeeded';
    earlier.histories[0].messages = [{ sequence: 3, runId: 'native-a', textOrdinalStart: { assistant: 0, thinking: 0 },
      message: { role: 'assistant', timestamp: 1000, stopReason: 'toolUse', content: [{ type: 'text', text: 'older loaded' }] } }];
    earlier.memberPage = { ...earlier.memberPage!, nextBeforeCursor: null, complete: true };
    state.consumeHistory(earlier);
    state.consume({ kind: 'source', value: structuredClone(current) });
    expect(state.historyCursor()).toBeNull();
    expect(state.decode().status).toBe('running');
    expect(JSON.stringify(state.decode().messages)).toContain('older loaded');
    expect(state.decode().messages.at(-1)!.blocks[0].blockId).toBe(liveId);
    const sealed = structuredClone(current);
    sealed.histories[0].messages = [{ sequence: 12, runId: 'native-a', textOrdinalStart: { assistant: 3, thinking: 0 },
      message: { role: 'assistant', timestamp: 4000, stopReason: 'stop', content: [{ type: 'text', text: 'new live' }] } }];
    state.consume({ kind: 'execution', value: { executionId: 'execution-a', invocationId: 'lead',
      cursor: { executionId: 'execution-a', sequence: 12 }, type: 'invocation.message.appended',
      data: { runId: 'native-a', message: sealed.histories[0].messages[0].message } } });
    expect(state.decode().messages.flatMap(message => message.blocks).filter(block => block.blockId === liveId)).toHaveLength(1);
    state.consume({ kind: 'source', value: sealed });
    expect(state.decode().messages.flatMap(message => message.blocks).filter(block => block.blockId === liveId)).toHaveLength(1);
    expect(() => state.consumeHistory({ ...earlier, execution: { ...earlier.execution!, executionId: 'other' } })).toThrow(/不属于/);
    expect(() => state.consumeHistory({ ...earlier, scope: { kind: 'invocation', invocationId: 'other' } })).toThrow(/不属于/);
  });

  it('finishes member paging when a larger watch seed already includes the missing prefix', () => {
    const initial = runningSource();
    initial.scope = { kind: 'invocation', invocationId: 'lead' };
    initial.memberPage = { nextBeforeCursor: 'before-small-read', complete: false, replayAnchors: [] };
    const state = createPragmaRuntimeObservation(initial);
    state.consume({ kind: 'source', value: { ...initial,
      memberPage: { nextBeforeCursor: null, complete: true, replayAnchors: [] } } });
    expect(state.historyCursor()).toBeNull();
    expect(state.decode().runtimeSource?.history?.complete).toBe(true);
  });

  it('still updates a loaded member tool during partial replay and after its anchor', () => {
    const initial = runningSource();
    initial.scope = { kind: 'invocation', invocationId: 'lead' };
    initial.histories[0].messages = [{ sequence: 3, runId: 'native-a', textOrdinalStart: { assistant: 2, thinking: 0 },
      message: { role: 'assistant', timestamp: 1000, stopReason: 'toolUse', content: [
        { type: 'toolCall', id: 'loaded-tool', name: 'read', arguments: {} } ] } }];
    initial.memberPage = { nextBeforeCursor: 'earlier', complete: false, replayAnchors: [
      { contextId: 'context-a', runId: 'native-a', sequence: 3, timestamp: 1000, assistantAfter: 2, thinkingAfter: 0 },
    ] };
    const state = createPragmaRuntimeObservation(initial);
    state.consume({ kind: 'output', value: output('result', 'tool', { value: {
      toolCallId: 'loaded-tool', toolName: 'read', outputPreview: 'new result' } }) });
    const toolBlocks = () => state.decode().messages.flatMap(message => message.blocks).filter(block => block.kind === 'tool');
    expect(toolBlocks()).toHaveLength(1);
    expect(toolBlocks()[0].payload).toMatchObject({ status: 'completed', detail: '{}\n\n── result ──\nnew result' });
    state.consume({ kind: 'output', value: output('anchor', 'message', { value: initial.histories[0].messages[0].message }) });
    expect(toolBlocks()).toHaveLength(1);
    expect(toolBlocks()[0].payload).toMatchObject({ status: 'completed', detail: '{}\n\n── result ──\nnew result' });
  });

  it('seals appended member messages at absolute ordinals when the latest page has no assistant', () => {
    const initial = runningSource();
    initial.scope = { kind: 'invocation', invocationId: 'lead' };
    initial.histories[0].messages = [{ sequence: 5, runId: 'native-a', message: {
      role: 'custom', content: 'current context', timestamp: 2000 } }];
    initial.memberPage = { nextBeforeCursor: 'earlier', complete: false, replayAnchors: [
      { contextId: 'context-a', runId: 'native-a', sequence: 3, timestamp: 1000, assistantAfter: 2, thinkingAfter: 1 },
    ] };
    const state = createPragmaRuntimeObservation(initial);
    state.consume({ kind: 'output', value: output('anchor', 'message', { value: {
      role: 'assistant', timestamp: 1000, stopReason: 'toolUse', content: [{ type: 'text', text: 'outside page' },
        { type: 'toolCall', id: 'page-external-latest-tool', name: 'read', arguments: {} }] } }) });
    state.consume({ kind: 'output', value: output('tool-after-anchor', 'tool', { value: {
      toolCallId: 'page-external-latest-tool', toolName: 'read', outputPreview: 'old result' } }) });
    expect(state.decode().messages.flatMap(message => message.blocks).filter(block => block.kind === 'tool')).toHaveLength(0);
    for (const sequence of [8, 10]) {
      state.consume({ kind: 'output', value: output(`live-${sequence}`, 'message', { delta: `new ${sequence}` }) });
      const message = { role: 'assistant', timestamp: sequence * 1000, stopReason: 'toolUse',
        content: [{ type: 'text', text: `new ${sequence}` }] };
      state.consume({ kind: 'output', value: output(`complete-${sequence}`, 'message', { value: message }) });
      state.consume({ kind: 'execution', value: { executionId: 'execution-a', invocationId: 'lead',
        cursor: { executionId: 'execution-a', sequence }, type: 'invocation.message.appended',
        data: { runId: 'native-a', message } } });
    }
    const blocks = state.decode().messages.flatMap(message => message.blocks).filter(block => block.kind === 'narration');
    expect(blocks).toHaveLength(2);
    expect(blocks.map(block => block.blockId)).toEqual([
      'pragma-message:["mission-a","execution-a","lead","context-a","native-a","assistant",2]',
      'pragma-message:["mission-a","execution-a","lead","context-a","native-a","assistant",3]',
    ]);
  });

  it('resumes the exact member retaining loaded pages and resetting live replay to the newest seed', () => {
    const initial = runningSource();
    initial.scope = { kind: 'invocation', invocationId: 'lead' };
    initial.histories[0].messages = [{ sequence: 3, runId: 'native-a', textOrdinalStart: { assistant: 1, thinking: 0 },
      message: { role: 'assistant', timestamp: 3000, stopReason: 'toolUse', content: [{ type: 'text', text: 'current sealed' }] } }];
    initial.memberPage = { nextBeforeCursor: 'before-three', complete: false, replayAnchors: [
      { contextId: 'context-a', runId: 'native-a', sequence: 1, timestamp: 1000, assistantAfter: 1, thinkingAfter: 0 },
      { contextId: 'context-a', runId: 'native-a', sequence: 3, timestamp: 3000, assistantAfter: 2, thinkingAfter: 0 },
    ] };
    const state = createPragmaRuntimeObservation(initial);
    const earlier = structuredClone(initial);
    earlier.histories[0].messages = [{ sequence: 1, runId: 'native-a', textOrdinalStart: { assistant: 0, thinking: 0 },
      message: { role: 'assistant', timestamp: 1000, stopReason: 'toolUse', content: [{ type: 'text', text: 'earliest loaded' }] } }];
    earlier.memberPage = { ...earlier.memberPage!, complete: true, nextBeforeCursor: null };
    state.consumeHistory(earlier);
    state.consume({ kind: 'output', value: output('anchor-before-close', 'message', { value: initial.histories[0].messages[0].message }) });
    state.consume({ kind: 'output', value: output('reused-event-id', 'message', { delta: 'discard old live' }) });
    const latest = structuredClone(initial);
    latest.histories[0].messages = [{ sequence: 8, runId: 'native-a', textOrdinalStart: { assistant: 2, thinking: 0 },
      message: { role: 'assistant', timestamp: 8000, stopReason: 'toolUse', content: [{ type: 'text', text: 'newly sealed' }] } }];
    latest.memberPage!.replayAnchors.push({ contextId: 'context-a', runId: 'native-a', sequence: 8, timestamp: 8000,
      assistantAfter: 3, thinkingAfter: 0 });
    state.resumeMember(latest);
    expect(state.historyCursor()).toBeNull();
    expect(JSON.stringify(state.decode().messages)).toContain('earliest loaded');
    expect(JSON.stringify(state.decode().messages)).not.toContain('discard old live');
    state.consume({ kind: 'source', value: latest });
    state.consume({ kind: 'output', value: output('latest-anchor', 'message', { value: latest.histories[0].messages[0].message }) });
    state.consume({ kind: 'output', value: output('reused-event-id', 'message', { delta: 'new resumed live' }) });
    expect(state.decode().messages.at(-1)!.blocks[0].blockId).toContain('"assistant",3]');
    expect(JSON.stringify(state.decode().messages)).toContain('new resumed live');
    expect(() => state.resumeMember({ ...latest, execution: { ...latest.execution!, executionId: 'other' } })).toThrow(/不属于/);
  });

  it('fills more than one page of hidden-time messages without auto-expanding older unread history', () => {
    const page = (first: number, last: number): PragmaMissionRead => {
      const read = runningSource();
      read.scope = { kind: 'invocation', invocationId: 'lead' };
      read.histories[0].messages = Array.from({ length: last - first + 1 }, (_, index) => {
        const sequence = first + index;
        return { sequence, runId: 'native-a', textOrdinalStart: { assistant: sequence - 1, thinking: 0 }, message: {
          role: 'assistant', timestamp: sequence * 1000, stopReason: 'toolUse', content: [{ type: 'text', text: `record ${sequence}` }],
        } };
      });
      read.memberPage = { complete: first === 1, nextBeforeCursor: first === 1 ? null : `before-${first}`, replayAnchors: [] };
      return read;
    };
    for (const first of [1, 3]) {
      const state = createPragmaRuntimeObservation(page(first, 5));
      const boundary = state.memberReadBoundary()!;
      expect(boundary).toBe(5);
      // Reading the seam is non-mutating; a failed page request can retry it.
      expect(state.memberReadBoundary()).toBe(5);
      expect(state.decode().messages.filter(message => message.sourceRef).at(-1)?.sourceRef?.sequence).toBe(5);
      state.resumeMember(page(26, 30));
      for (const start of [21, 16, 11, 6, 1]) state.consumeResumeHistory(page(start, start + 4), boundary);
      expect(state.decode().messages.filter(message => message.sourceRef).map(message => message.sourceRef!.sequence))
        .toEqual(Array.from({ length: 31 - first }, (_, index) => first + index));
      expect(state.historyCursor()).toBe(first === 1 ? null : 'before-3');
      expect(state.decode().runtimeSource?.history?.complete).toBe(first === 1);
    }
  });

  it('rechecks an older loaded unfinished call across real adapter pages when its result arrives while hidden', async () => {
    const adapterPath = '../../../../scripts/pragma-mission-source.mjs';
    const { readPragmaMissionSource } = await import(adapterPath);
    const records: PragmaMissionRead['histories'][number]['messages'] = Array.from({ length: 14 }, (_, index) => ({
      sequence: index + 1, runId: 'native-a', message: { role: 'custom', timestamp: index * 1000, content: `context ${index + 1}` },
    }));
    records[9] = { sequence: 10, runId: 'native-a', message: { role: 'assistant', timestamp: 10000,
      stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'old-call', name: 'read_file', arguments: { path: 'original.md' } }] } };
    let status: 'running' | 'succeeded' = 'running';
    const read = async (_runId: string, _signal?: AbortSignal, beforeCursor?: string): Promise<PragmaMissionRead> => readPragmaMissionSource({
      runId: 'task-a', missionId: 'mission-a', executionId: 'execution-a', scope: { kind: 'invocation', invocationId: 'member' },
      pageLimit: 5, beforeCursor, redact: (value: unknown) => value,
      queryMission: async () => ({ workspace: { canonicalPath: '/task-a' }, execution: { id: 'execution-a' } }),
      readSession: async () => ({ executionIds: ['execution-a'] }),
      openExecutionView: () => ({ getState: async () => ({ executionId: 'execution-a', rootInvocationId: 'lead', status, lastAppliedSequence: 31 }),
        getInvocation: async () => ({ invocationId: 'member', contextId: 'context-a', status }),
        listEvents: async () => ({ items: [] }),
        getMessageHistory: async () => [{ invocationId: 'member', contextId: 'context-a', messages: records }] }),
    });
    const previous = createPragmaRuntimeObservation(await read('task-a'));
    expect(previous.memberReadBoundary()).toBe(10);
    for (let sequence = 15; sequence <= 30; sequence++) records.push({ sequence, runId: 'native-a',
      message: { role: 'custom', timestamp: sequence * 1000, content: `context ${sequence}` } });
    records.push({ sequence: 31, runId: 'native-a', message: { role: 'toolResult', timestamp: 31000,
      toolCallId: 'old-call', content: 'original final tool result' } });
    status = 'succeeded';
    await openPragmaMemberProcess({ runId: 'task-a', executionId: 'execution-a', invocationId: 'member' },
      { missionId: 'mission-a', workspacePath: '/task-a' }, new AbortController().signal, snapshot => {
        const step = projectChatFeedState(snapshot).toolDetailSteps[0];
        expect(step.status).toBe('completed');
        expect(parseToolStepDetail(step.detail).body).toBe('original final tool result');
        expect(snapshot.messageEnvelopes.some(message => (message.sourceRef?.sequence ?? 10) < 10)).toBe(false);
      }, read, async () => { throw new Error('A sealed member cannot start observation'); }, previous);
  });

  it('retains a displayed unsealed prefix on reconnect without concatenating or replacing it with finite replay tails', () => {
    const initial = runningSource();
    initial.scope = { kind: 'invocation', invocationId: 'lead' };
    initial.acceptedUser = null;
    initial.memberPage = { complete: true, nextBeforeCursor: null, replayAnchors: [] };
    const state = createPragmaRuntimeObservation(initial);
    state.consume({ kind: 'output', value: output('before-hide', 'message', { delta: 'previously visible prefix' }) });
    const blockId = state.decode().messages[0].blocks[0].blockId;
    state.resumeMember(structuredClone(initial));
    expect(JSON.stringify(state.decode().messages)).toContain('previously visible prefix');
    state.consume({ kind: 'source', value: structuredClone(initial) });
    state.consume({ kind: 'output', value: output('finite-tail', 'message', { delta: 'unverified replay tail' }) });
    expect(JSON.stringify(state.decode().messages)).toContain('previously visible prefix');
    expect(JSON.stringify(state.decode().messages)).not.toContain('unverified replay tail');
    expect(state.decode().notices.some(notice => notice.id === 'pragma:PRAGMA_MEMBER_RECONNECT_PENDING')).toBe(true);
    state.consume({ kind: 'output', value: output('full-completion', 'message', { value: { role: 'assistant',
      timestamp: 4000, stopReason: 'stop', content: [{ type: 'text', text: 'authoritative complete message' }] } }) });
    const blocks = state.decode().messages.flatMap(message => message.blocks);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ blockId, payload: { text: 'authoritative complete message' } });
    expect(state.decode().notices.some(notice => notice.id === 'pragma:PRAGMA_MEMBER_RECONNECT_PENDING')).toBe(false);
  });

  it('retains a displayed streaming tool body over its durable call until the original full result arrives', () => {
    const initial = runningSource();
    initial.scope = { kind: 'invocation', invocationId: 'lead' };
    initial.histories[0].messages = [{ sequence: 3, runId: 'native-a', textOrdinalStart: { assistant: 0, thinking: 0 },
      message: { role: 'assistant', timestamp: 1000, stopReason: 'toolUse', content: [
        { type: 'toolCall', id: 'call', name: 'read_file', arguments: { path: 'original.md' } } ] } }];
    initial.memberPage = { complete: true, nextBeforeCursor: null, replayAnchors: [
      { contextId: 'context-a', runId: 'native-a', sequence: 3, timestamp: 1000, assistantAfter: 0, thinkingAfter: 0 },
    ] };
    const state = createPragmaRuntimeObservation(initial);
    const start = () => state.consume({ kind: 'output', value: output('start', 'tool', { value: {
      toolCallId: 'call', toolName: 'read_file', inputPreview: { path: 'original.md' } } }) });
    const body = () => parseToolStepDetail(projectChatFeedState(reduceYunbaoRunSnapshot(state.decode())).toolDetailSteps[0].detail).body;
    start();
    state.consume({ kind: 'output', value: output('prefix', 'tool', { source: { kind: 'tool', toolCallId: 'call' }, delta: 'visible tool prefix' }) });
    expect(body()).toBe('visible tool prefix');
    state.resumeMember(structuredClone(initial));
    expect(body()).toBe('visible tool prefix');
    start();
    state.consume({ kind: 'output', value: output('tail', 'tool', { source: { kind: 'tool', toolCallId: 'call' }, delta: 'incomplete tail' }) });
    expect(body()).toBe('visible tool prefix');
    state.consume({ kind: 'output', value: output('final', 'tool', { value: {
      toolCallId: 'call', toolName: 'read_file', outputPreview: 'authoritative full tool result' } }) });
    expect(body()).toBe('authoritative full tool result');
  });

  it('uses the loaded original call when finite tool replay starts at a delta without its start event', () => {
    const initial = runningSource();
    initial.scope = { kind: 'invocation', invocationId: 'lead' };
    initial.histories[0].messages = [{ sequence: 3, runId: 'native-a', message: { role: 'assistant', timestamp: 1000,
      stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'call', name: 'read_file', arguments: { path: 'original.md' } }] } }];
    const state = createPragmaRuntimeObservation(initial);
    state.consume({ kind: 'output', value: output('only-delta', 'tool', { source: { kind: 'tool', toolCallId: 'call' }, delta: 'available tail' }) });
    const steps = projectChatFeedState(reduceYunbaoRunSnapshot(state.decode())).toolDetailSteps;
    expect(steps).toHaveLength(1);
    expect(parseToolStepDetail(steps[0].detail)).toMatchObject({ target: 'original.md', body: 'available tail' });
    expect(steps[0].status).toBe('running');
  });
  it('advances only explicitly, discards old live deltas and retains loaded page coverage', () => {
    const previous = runningSource();
    const older = { ...previous, execution: { ...previous.execution!, executionId: 'oldest', status: 'succeeded' as const },
      acceptedUsers: [{ messageId: 'oldest-user', text: 'oldest question', time: '2026-10-06T01:00:00Z' }] };
    previous.historyPage = { turns: [older], complete: true, nextBeforeCursor: 'before-oldest' };
    const state = createPragmaRuntimeObservation(previous);
    state.consume({ kind: 'output', value: output('live', 'message', { delta: 'Unsealed old delta' }) });
    const next = { ...runningSource(), execution: { ...previous.execution!, executionId: 'next' },
      acceptedUser: { ...previous.acceptedUser!, messageId: 'next-user', text: 'Continue' },
      historyPage: { turns: [{ ...runningSource(), acceptedUsers: [previous.acceptedUser!] }], complete: true, nextBeforeCursor: 'before-previous' } };
    state.advanceExecution(next);
    expect(state.historyCursor()).toBe('before-oldest');
    expect(state.decode().messages.map(message => message.messageId)).toEqual(['oldest-user', 'user-a', 'next-user']);
    expect(JSON.stringify(state.decode())).not.toContain('Unsealed old delta');
    expect(() => state.consume({ kind: 'output', value: output('late-old', 'message', { delta: 'wrong round' }) })).toThrow(/当前 Execution/);
    state.consume({ kind: 'output', value: output('live', 'message', { executionId: 'next', delta: 'New delta' }) });
    expect(JSON.stringify(state.decode())).toContain('New delta');
  });

  it('keeps loaded older pages across live source/seal updates and ignores a stale page current status', () => {
    const current = runningSource();
    current.historyPage = { turns: [], complete: true, nextBeforeCursor: 'before-first-page' };
    const state = createPragmaRuntimeObservation(current);
    const older = { ...runningSource(), execution: { ...current.execution!, executionId: 'older-execution', status: 'succeeded' as const },
      acceptedUsers: [{ messageId: 'older-user', text: 'Older human request', time: '2026-10-06T01:00:00Z' }] };
    state.consumeHistory({ ...current, execution: { ...current.execution!, status: 'succeeded' },
      historyPage: { turns: [older], complete: true, nextBeforeCursor: null } });
    state.consume({ kind: 'output', value: output('live', 'message', { delta: 'Live result' }) });
    state.consume({ kind: 'source', value: structuredClone(current) });
    const snapshot = reduceYunbaoRunSnapshot(state.decode());
    expect(snapshot.status).toBe('running');
    expect(snapshot.messageEnvelopes.filter(message => message.messageId === 'older-user')).toHaveLength(1);
    expect(snapshot.runtimeSource?.history?.nextBeforeCursor).toBeNull();
    expect(JSON.stringify(snapshot.turns)).toContain('Live result');
    expect(() => state.consumeHistory({ ...current, missionId: 'different', historyPage: current.historyPage })).toThrow(/不属于/);
  });

  it('deduplicates native IDs, isolates members and keeps the same block on native seal', () => {
    const state = createPragmaRuntimeObservation(runningSource());
    const first = output('prefix', 'message', { delta: '原始_' });
    state.consume({ kind: 'output', value: first });
    state.consume({ kind: 'output', value: first });
    state.consume({ kind: 'output', value: output('member', 'message', { invocationId: 'member', delta: 'PRIVATE' }) });
    const live = reduceYunbaoRunSnapshot(state.decode());
    const liveBlock = live.turns.flatMap(turn => turn.blocks).find(block => block.kind === 'narration')!;
    expect(liveBlock.payload).toEqual({ text: '原始_' });
    expect(live.messageEnvelopes.at(-1)?.sourceRef).toBeUndefined(); // No invented durable sequence.
    expect(projectChatFeedState(live).presentationRows.filter(row => row.kind === 'working')).toHaveLength(1);
    state.consume({ kind: 'output', value: output('tail', 'message', { delta: '结果' }) });
    const sealed = runningSource();
    sealed.execution = { ...sealed.execution!, status: 'succeeded', terminalText: '原始_结果', lastAppliedSequence: 9 };
    sealed.invocations[0].status = 'succeeded';
    sealed.histories[0].messages.push({ sequence: 9, runId: 'native-a', message: {
      role: 'assistant', content: [{ type: 'text', text: '原始_结果' }], stopReason: 'stop', timestamp: 1791334802000,
    } });
    state.consume({ kind: 'source', value: sealed });
    const final = reduceYunbaoRunSnapshot(state.decode(), live);
    const finalBlock = final.turns.flatMap(turn => turn.blocks).find(block => block.kind === 'answer')!;
    expect(finalBlock.blockId).toBe(liveBlock.blockId);
    expect(final.turns.flatMap(turn => turn.blocks).filter(block => ['narration', 'answer'].includes(block.kind))).toHaveLength(1);
    expect(final.status).toBe('passed');
    expect(projectChatFeedState(final).presentationRows.some(row => row.kind === 'working')).toBe(false);
    expect(JSON.stringify(final)).not.toContain('PRIVATE');
  });

  it('keeps tools and thinking in source order, updates results in place and separates post-tool prose', () => {
    const state = createPragmaRuntimeObservation(runningSource());
    state.consume({ kind: 'output', value: output('thought', 'thought', { delta: '先核查' }) });
    state.consume({ kind: 'output', value: output('text', 'message', { delta: '读取文件' }) });
    state.consume({ kind: 'output', value: output('started', 'tool', {
      value: { toolCallId: 'read-1', toolName: 'read_file', inputPreview: { path: 'README.md' } },
    }) });
    const before = reduceYunbaoRunSnapshot(state.decode());
    const toolId = projectChatFeedState(before).toolDetailSteps[0].id;
    state.consume({ kind: 'output', value: output('completed', 'tool', {
      value: { toolCallId: 'read-1', toolName: 'read_file', outputPreview: '确切证据' },
    }) });
    state.consume({ kind: 'output', value: output('next', 'message', { delta: '根据证据' }) });
    const after = reduceYunbaoRunSnapshot(state.decode(), before);
    expect(after.turns.flatMap(turn => turn.blocks).map(block => block.kind)).toEqual([
      'user-text', 'thinking', 'narration', 'tool', 'narration',
    ]);
    expect(projectChatFeedState(after).toolDetailSteps).toEqual([expect.objectContaining({
      id: toolId, status: 'completed', detail: '{"path":"README.md"}\n\n── result ──\n确切证据',
    })]);
  });

  it('does not promote watch completion into task success or task-wide Mission events into coordinator prose', () => {
    const state = createPragmaRuntimeObservation(runningSource());
    state.consume({ kind: 'output', value: output('prefix', 'message', { delta: '未封存片段' }) });
    state.consume({ kind: 'mission', value: { type: 'runtime.event', data: { text: 'PRIVATE' } } });
    state.consume({ kind: 'done', value: { status: 'completed', observedStatus: 'input_required' } });
    const result = reduceYunbaoRunSnapshot(state.decode());
    expect(result.status).not.toBe('passed');
    expect(result.turns.flatMap(turn => turn.blocks).some(block => block.kind === 'answer')).toBe(false);
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    expect(JSON.stringify(result)).toContain('未封存片段');
  });

  it('anchors replay by native message identity, not text equality or a fabricated delta cursor', () => {
    const source = runningSource();
    source.histories[0].messages.push({ sequence: 3, runId: 'native-a', message: { role: 'assistant',
      content: [{ type: 'text', text: '已封存旧消息' }], timestamp: 1000, stopReason: 'toolUse' } });
    const state = createPragmaRuntimeObservation(source);
    state.consume({ kind: 'output', value: output('old-prefix', 'message', { delta: '旧消息回放' }) });
    expect(JSON.stringify(reduceYunbaoRunSnapshot(state.decode()).turns)).not.toContain('旧消息回放');
    state.consume({ kind: 'output', value: output('old-complete', 'message', { value: source.histories[0].messages[0].message }) });
    state.consume({ kind: 'output', value: output('new-prefix', 'message', { delta: '新的覆盖片段' }) });
    const result = reduceYunbaoRunSnapshot(state.decode());
    expect(result.turns.at(-1)!.blocks.map(block => block.payload)).toEqual([{ text: '已封存旧消息' }, { text: '新的覆盖片段' }]);
  });

  it('does not misidentify a truncated replay as an old sealed message and recovers on an authoritative completion', () => {
    const source = runningSource();
    source.histories[0].messages.push({ sequence: 3, runId: 'native-a', message: { role: 'assistant',
      content: [{ type: 'text', text: '原封存记录' }], timestamp: 1000, stopReason: 'toolUse' } });
    const state = createPragmaRuntimeObservation(source);
    state.consume({ kind: 'output', value: output('truncated', 'message', { delta: '只有尾部' }) });
    const partial = reduceYunbaoRunSnapshot(state.decode());
    expect(partial.turns.at(-1)!.blocks[0].payload).toEqual({ text: '原封存记录' });
    expect(partial.notices.some(notice => notice.id === 'pragma:PRAGMA_REPLAY_BOUNDARY_MISSING')).toBe(true);
    state.consume({ kind: 'output', value: output('authoritative', 'message', { value: { role: 'assistant',
      content: [{ type: 'text', text: '准确的完整本次消息' }], timestamp: 2000, stopReason: 'stop' } }) });
    state.consume({ kind: 'output', value: output('late-delta', 'message', { delta: '不能再拼接' }) });
    const complete = reduceYunbaoRunSnapshot(state.decode());
    expect(complete.turns.at(-1)!.blocks.map(block => block.payload)).toEqual([
      { text: '原封存记录' }, { text: '准确的完整本次消息' },
    ]);
    expect(complete.notices.some(notice => notice.id === 'pragma:PRAGMA_REPLAY_BOUNDARY_MISSING')).toBe(false);
  });

  it('anchors on the watch source when an assistant seals between the preparatory read and subscription', () => {
    const state = createPragmaRuntimeObservation(runningSource());
    const latest = runningSource();
    latest.histories[0].messages.push({ sequence: 3, runId: 'native-a', message: { role: 'assistant',
      content: [{ type: 'text', text: '刚封存的消息' }], timestamp: 1000, stopReason: 'toolUse' } });
    state.consume({ kind: 'source', value: latest });
    state.consume({ kind: 'output', value: output('old-tail', 'message', { delta: '不能拼进新回复的尾部' }) });
    expect(JSON.stringify(state.decode().messages)).not.toContain('不能拼进新回复的尾部');
    state.consume({ kind: 'output', value: output('old-complete', 'message', { value: latest.histories[0].messages[0].message }) });
    state.consume({ kind: 'output', value: output('new', 'message', { delta: '新的回复' }) });
    expect(reduceYunbaoRunSnapshot(state.decode()).turns.at(-1)!.blocks.map(block => block.payload)).toEqual([
      { text: '刚封存的消息' }, { text: '新的回复' },
    ]);
  });

  it('retains separate native content parts and their IDs when a completion replaces streamed text', () => {
    const state = createPragmaRuntimeObservation(runningSource());
    state.consume({ kind: 'output', value: output('prefix', 'message', { delta: '第一' }) });
    state.consume({ kind: 'output', value: output('complete', 'message', { value: { role: 'assistant',
      content: [{ type: 'text', text: '第一段' }, { type: 'text', text: '第二段' }], timestamp: 2000, stopReason: 'stop' } }) });
    const before = reduceYunbaoRunSnapshot(state.decode());
    expect(before.turns.at(-1)!.blocks.map(block => block.payload)).toEqual([{ text: '第一段' }, { text: '第二段' }]);
    const sealed = runningSource();
    sealed.execution!.status = 'succeeded';
    sealed.histories[0].messages.push({ sequence: 3, runId: 'native-a', message: { role: 'assistant',
      content: [{ type: 'text', text: '第一段' }, { type: 'text', text: '第二段' }], timestamp: 2000, stopReason: 'stop' } });
    state.consume({ kind: 'source', value: sealed });
    const after = reduceYunbaoRunSnapshot(state.decode(), before);
    expect(after.turns.at(-1)!.blocks.map(block => block.blockId)).toEqual(before.turns.at(-1)!.blocks.map(block => block.blockId));
    expect(after.turns.at(-1)!.blocks).toHaveLength(2);
  });
});

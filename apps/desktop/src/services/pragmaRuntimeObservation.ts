import type { DecodedYunbaoBlockSeed, DecodedYunbaoMessage, ToolStep, YunbaoRunSnapshotInput } from '../types';
import { decodePragmaRuntime, pragmaSourceTurnId, pragmaTextBlockId, pragmaToolDetail,
  type NativeMessage, type PragmaMissionRead } from './pragmaRuntimeDecoder';
import { formatDispatchTime } from './formatTime';
import { pragmaOutputFailure } from './pragmaOutputFailure';

/** Structural subsets of the adopted Core subscriptions, not a new protocol. */
export interface PragmaOutputItem {
  sourceEventId: string;
  executionId: string;
  invocationId: string;
  contextId: string;
  parentInvocationId?: string;
  runId: string;
  source: { kind: string; parentSessionId?: string; sessionId?: string; toolCallId?: string; displayName?: string };
  channel: 'message' | 'thought' | 'tool' | 'progress' | 'result' | 'agent' | 'telemetry';
  delta?: string;
  value?: unknown;
  occurredAt: string;
}
export type PragmaObservationEvent =
  | { kind: 'source'; value: PragmaMissionRead }
  | { kind: 'output'; value: PragmaOutputItem }
  | { kind: 'execution'; value: { executionId: string; invocationId: string;
      cursor: { executionId: string; sequence: number }; type: string;
      data: { message?: NativeMessage; runId?: string; source?: { parentSessionId?: string; displayName?: string } } } }
  | { kind: 'mission'; value: { type: string; data?: unknown } }
  | { kind: 'done'; value: { status: string; observedStatus?: string } }
  | { kind: 'error'; error: { code: string; message: string } };

type TextBlock = Extract<DecodedYunbaoBlockSeed, { kind: 'narration' | 'thinking' }>;
interface RunOutput {
  item: PragmaOutputItem;
  blocks: DecodedYunbaoBlockSeed[];
  ordinals: { assistant: number; thinking: number };
  text?: TextBlock;
  thinking?: TextBlock;
  needsAnchor: boolean;
  completed: boolean;
  replayedToolBlocks: Set<string>;
  authoritativeBlocks: Set<string>;
}

/** Ephemeral decoder state only: the Port/reducer still owns the sole snapshot.
 * Absorbs original live IDs/kind ordinals and native tool boundaries. Mission
 * events are task-wide, so they can never supply main-chat token content.
 */
export function createPragmaRuntimeObservation(initial: PragmaMissionRead) {
  let source = initial;
  // Output deltas update runs; reads and durable history events replace source.
  let decodedSource: { read: PragmaMissionRead; snapshot: YunbaoRunSnapshotInput } | undefined;
  let replaySeed = initial;
  let seeded = false;
  const seen = new Set<string>();
  const runs = new Map<string, RunOutput>();
  const retainedLive = new Map<string, DecodedYunbaoMessage>();
  // Core withholds completed root attempts until output validation succeeds.
  // Keep their native identities through a member reconnect, not their text.
  const rootRuntimeTurns = new Set<string>();
  const assistantCompletions = new Map<string, 'attempt' | 'process'>();
  const mergeHistory = (incoming: PragmaMissionRead, earlier: boolean) => {
    const previous = source.historyPage;
    const page = incoming.historyPage;
    if (!page || !previous) return page ?? previous;
    const ordered = earlier ? [...page.turns, ...previous.turns] : [...previous.turns, ...page.turns];
    const turns = [...new Map(ordered.map(turn => [turn.execution!.executionId, turn])).values()];
    const oldestStillCovered = page.turns.some(turn => turn.execution?.executionId === previous.turns[0]?.execution?.executionId);
    return { turns, complete: previous.complete && page.complete,
      nextBeforeCursor: earlier || oldestStillCovered ? page.nextBeforeCursor : previous.nextBeforeCursor };
  };
  const assertMember = (incoming: PragmaMissionRead) => {
    if (incoming.runId !== source.runId || incoming.missionId !== source.missionId
      || incoming.workspacePath !== source.workspacePath || incoming.execution?.executionId !== source.execution?.executionId
      || source.scope.kind !== 'invocation' || incoming.scope.kind !== 'invocation'
      || incoming.scope.invocationId !== source.scope.invocationId) {
      throw new Error('成员页不属于当前原调用，未替换消息。');
    }
  };
  const mergeMember = (incoming: PragmaMissionRead, earlier: boolean): PragmaMissionRead => {
    assertMember(incoming);
    const previous = source.memberPage;
    const page = incoming.memberPage;
    return { ...(earlier ? source : incoming), histories: incoming.histories.map(history => {
      const previousHistory = source.histories.find(item => item.invocationId === history.invocationId
        && item.contextId === history.contextId);
      const records = earlier ? [...history.messages, ...(previousHistory?.messages ?? [])]
        : [...(previousHistory?.messages ?? []), ...history.messages];
      return { ...history, messages: [...new Map(records.map(record => [record.sequence, record])).values()]
        .sort((a, b) => a.sequence - b.sequence) };
    }), memberPage: page && previous ? { ...page,
      replayAnchors: earlier ? previous.replayAnchors : page.replayAnchors,
      complete: previous.complete || page.complete,
      nextBeforeCursor: previous.complete || page.complete ? null : earlier ? page.nextBeforeCursor : previous.nextBeforeCursor,
    } : page ?? previous };
  };
  const seedAssistants = (item: PragmaOutputItem) => replaySeed.histories
    .filter(history => history.invocationId === item.invocationId && history.contextId === item.contextId)
    .flatMap(history => history.messages)
    .filter(record => record.runId === item.runId && record.message.role === 'assistant'
      && record.source?.parentSessionId === undefined)
    .sort((a, b) => a.sequence - b.sequence);
  const seedAnchors = (item: PragmaOutputItem) => {
    if (replaySeed.memberPage) return replaySeed.memberPage.replayAnchors
      .filter(anchor => anchor.contextId === item.contextId && anchor.runId === item.runId)
      .sort((a, b) => a.sequence - b.sequence);
    const counts = { assistant: 0, thinking: 0 };
    return seedAssistants(item).map(record => {
      for (const content of typeof record.message.content === 'string' ? [] : record.message.content ?? []) {
        if (content.type === 'text' && content.text) counts.assistant++;
        if (content.type === 'thinking' && !content.redacted && content.thinking) counts.thinking++;
      }
      return { sequence: record.sequence, timestamp: record.message.timestamp,
        assistantAfter: counts.assistant, thinkingAfter: counts.thinking };
    });
  };
  const seedOrdinals = (item: PragmaOutputItem, through = Number.POSITIVE_INFINITY) => {
    const anchor = seedAnchors(item).findLast(anchor => anchor.sequence <= through);
    return { assistant: anchor?.assistantAfter ?? 0, thinking: anchor?.thinkingAfter ?? 0 };
  };
  const visible = (item: PragmaOutputItem) => source.scope.kind === 'root'
    ? item.invocationId === source.execution?.rootInvocationId && item.source.parentSessionId === undefined
    : item.invocationId === source.scope.invocationId;
  const finishText = (run: RunOutput) => {
    if (run.text) run.text.lifecycle = 'sealed';
    if (run.thinking) run.thinking.lifecycle = 'sealed';
    run.text = undefined;
    run.thinking = undefined;
  };
  const retainAnchoredTools = (run: RunOutput) => {
    const known = source.memberPage ? new Set(source.histories
      .filter(history => history.invocationId === run.item.invocationId && history.contextId === run.item.contextId)
      .flatMap(history => history.messages.filter(record => record.runId === run.item.runId && record.message.role === 'assistant')
        .flatMap(record => (typeof record.message.content === 'string' ? [] : record.message.content ?? [])
          .filter(part => part.type === 'toolCall').map(part => `${pragmaSourceTurnId(source, history.invocationId,
            history.contextId, record.runId)}:tool:${part.id}:block`)))) : undefined;
    run.blocks = run.blocks.filter(block => block.kind === 'tool' && (!known || known.has(block.blockId)));
  };
  const text = (run: RunOutput, kind: 'assistant' | 'thinking', value: string, append: boolean) => {
    if (!value) return;
    const field = kind === 'assistant' ? 'text' : 'thinking';
    let block = run[field];
    if (!block) {
      block = { blockId: pragmaTextBlockId(source, run.item.invocationId, run.item.contextId,
        run.item.runId, kind, run.ordinals[kind]++), kind: kind === 'assistant' ? 'narration' : 'thinking',
      payload: { text: '' }, source: 'canonical', lifecycle: 'delta' };
      run[field] = block;
      run.blocks.push(block);
    }
    block.payload = { text: append ? block.payload.text + value : value };
  };
  const tool = (run: RunOutput, payload: Record<string, unknown>, delta?: string, sourceToolCallId?: string) => {
    const callId = payload.toolCallId as string | undefined ?? sourceToolCallId;
    if (!callId) return;
    const turnId = pragmaSourceTurnId(source, run.item.invocationId, run.item.contextId, run.item.runId);
    const id = `${turnId}:tool:${callId}`;
    const existing = run.blocks.find((block): block is Extract<DecodedYunbaoBlockSeed, { kind: 'tool' }> => (
      block.kind === 'tool' && 'id' in block.payload && block.payload.id === id
    ));
    if (delta !== undefined) {
      if (!existing) {
        const original = source.histories.filter(history => history.invocationId === run.item.invocationId
          && history.contextId === run.item.contextId).flatMap(history => history.messages)
          .filter(record => record.runId === run.item.runId && record.message.role === 'assistant')
          .flatMap(record => typeof record.message.content === 'string' ? [] : record.message.content ?? [])
          .find(part => part.type === 'toolCall' && part.id === callId);
        if (original) {
          tool(run, { toolCallId: callId, toolName: original.name, inputPreview: original.arguments });
          tool(run, {}, delta, callId);
        }
        return;
      }
      if (existing && 'id' in existing.payload) {
        const previous = existing.payload;
        const characters = (previous.result?.characters ?? 0) + delta.length;
        existing.payload = { ...previous,
          detail: previous.result ? `${previous.detail ?? ''}${delta}` : pragmaToolDetail(previous.arguments, delta),
          result: { status: 'complete', characters, retainedCharacters: characters, turnId, storage: 'inline' } };
      }
      return;
    }
    if (!existing) finishText(run);
    if (payload.outputPreview === undefined && payload.message === undefined) run.completed = false;
    const name = payload.toolName as string;
    const detail = payload.message ?? payload.outputPreview;
    const status: ToolStep['status'] = payload.message !== undefined ? 'failed'
      : payload.outputPreview !== undefined ? 'completed' : 'running';
    const detailText = detail === undefined ? undefined : typeof detail === 'string' ? detail : JSON.stringify(detail);
    const input = payload.inputPreview ?? (existing && 'id' in existing.payload ? existing.payload.arguments : undefined);
    const step: ToolStep = { id, tool: name, title: name, kind: name === 'read_skill' ? 'read' : 'other',
      ...(existing && 'id' in existing.payload ? existing.payload : {}),
      ...(payload.inputPreview === undefined ? {} : { arguments: payload.inputPreview as Record<string, unknown> }),
      status,
      ...(detailText === undefined ? {} : { detail: pragmaToolDetail(input, detailText, status === 'failed'), result: { status: 'complete',
        characters: detailText.length, retainedCharacters: detailText.length, turnId, storage: 'inline' } }) };
    const lifecycle = status === 'running' ? 'started' : status === 'failed' ? 'failed' : 'sealed';
    if (detailText !== undefined) run.authoritativeBlocks.add(`${id}:block`);
    if (existing) { existing.payload = step; existing.lifecycle = lifecycle; }
    else run.blocks.push({ blockId: `${id}:block`, kind: 'tool', payload: step, source: 'canonical', lifecycle });
  };
  const consumeOutput = (item: PragmaOutputItem) => {
    if (item.executionId !== source.execution?.executionId) throw new Error('观察输出不属于当前 Execution。');
    if (!visible(item) || seen.has(item.sourceEventId)) return false;
    const invocation = source.invocations.find(candidate => candidate.invocationId === item.invocationId);
    if (invocation?.contextId !== item.contextId) throw new Error('观察输出不属于准确 Context。');
    seen.add(item.sourceEventId);
    const key = pragmaSourceTurnId(source, item.invocationId, item.contextId, item.runId);
    if (item.source.parentSessionId === undefined) rootRuntimeTurns.add(key);
    let run = runs.get(key);
    if (!run) { run = { item, blocks: [], ordinals: { assistant: 0, thinking: 0 },
      needsAnchor: seedAnchors(item).length > 0 || retainedLive.has(key), completed: false,
      replayedToolBlocks: new Set(), authoritativeBlocks: new Set() }; runs.set(key, run); }
    // Native IDs are scoped by Invocation/context/run, not actor display names.
    if (item.contextId !== run.item.contextId) throw new Error('观察 Context 已变化。');
    if (item.channel === 'thought') {
      if (run.completed) return false;
      text(run, 'thinking', item.delta ?? '', true);
    }
    else if (item.channel === 'message') {
      if (item.delta !== undefined) {
        if (run.completed) return false;
        text(run, 'assistant', item.delta, true);
      }
      else {
        const message = item.value as NativeMessage | string;
        const sealed = typeof message !== 'string' && message?.role === 'assistant'
          ? seedAnchors(item).find(anchor => anchor.timestamp === message.timestamp) : undefined;
        if (sealed) {
          // Full/native completion gives a provenance anchor even when the
          // finite replay starts halfway through an earlier message. Never
          // identify a sealed block by comparing or containing its text.
          finishText(run);
          if (source.memberPage && typeof message !== 'string') {
            for (const part of typeof message.content === 'string' ? [] : message.content ?? []) {
              if (part.type === 'toolCall') run.replayedToolBlocks.add(`${key}:tool:${part.id}:block`);
            }
          }
          retainAnchoredTools(run);
          run.ordinals = seedOrdinals(item, sealed.sequence);
          run.needsAnchor = sealed.sequence !== seedAnchors(item).at(-1)?.sequence;
          run.completed = typeof message !== 'string' && message.stopReason !== 'toolUse';
          return true;
        }
        if (run.needsAnchor && typeof message !== 'string' && message?.role === 'assistant') {
          finishText(run);
          retainAnchoredTools(run);
          run.ordinals = seedOrdinals(item);
          run.needsAnchor = false;
        }
        if (typeof message === 'string') text(run, 'assistant', message, false);
        else if (message?.role === 'assistant') {
          for (const part of typeof message.content === 'string' ? [] : message.content ?? []) {
            if (part.type === 'thinking' && !part.redacted) {
              text(run, 'thinking', part.thinking ?? '', false);
              if (run.thinking) { run.thinking.lifecycle = 'sealed'; run.authoritativeBlocks.add(run.thinking.blockId); }
              run.thinking = undefined;
            } else if (part.type === 'text') {
              text(run, 'assistant', part.text ?? '', false);
              if (run.text) {
                run.text.lifecycle = 'sealed'; run.authoritativeBlocks.add(run.text.blockId);
                // A reconnect can reuse an ordinal outside the durable page.
                // The current complete message replaces its old provenance.
                assistantCompletions.set(run.text.blockId,
                  message.stopReason === 'stop' && item.source.parentSessionId === undefined ? 'attempt' : 'process');
              }
              run.text = undefined;
            }
            else if (part.type === 'toolCall') tool(run, { toolCallId: part.id, toolName: part.name, inputPreview: part.arguments });
          }
        }
        finishText(run); // Native message completion is not Mission success.
        run.completed = typeof message !== 'string' && message?.stopReason !== 'toolUse';
      }
    } else if (item.channel === 'tool') {
      tool(run, (item.value ?? {}) as Record<string, unknown>, item.delta, item.source.toolCallId);
    } else return false;
    return true;
  };
  return {
    historyCursor: () => source.scope.kind === 'invocation' ? source.memberPage?.nextBeforeCursor : source.historyPage?.nextBeforeCursor,
    memberReadBoundary: (): number | undefined => {
      if (source.scope.kind !== 'invocation') return undefined;
      const records = source.histories.flatMap(history => history.messages.map(record => ({ history, record })));
      const results = new Set(records.filter(({ record }) => record.message.role === 'toolResult')
        .map(({ history, record }) => JSON.stringify([history.contextId, record.runId ?? '', record.message.toolCallId])));
      let boundary = records.filter(({ record }) => record.message.role !== 'toolResult'
        && !(record.message.role === 'custom' && record.message.display === false))
        .reduce((latest, { record }) => Math.max(latest, record.sequence), 0);
      // Recheck an already-loaded unfinished call as well as newer records:
      // the adapter attaches a later result only to the page owning its call.
      for (const { history, record } of records) {
        if (record.message.role !== 'assistant') continue;
        const parts = typeof record.message.content === 'string' ? [] : record.message.content ?? [];
        if (parts.some(part => part.type === 'toolCall'
          && !results.has(JSON.stringify([history.contextId, record.runId ?? '', part.id])))) {
          boundary = Math.min(boundary, record.sequence);
        }
      }
      return boundary;
    },
    resumeMember(next: PragmaMissionRead) {
      assertMember(next);
      const liveIds = new Set([...runs.values()].flatMap(run => run.blocks.map(block => block.blockId))
        .concat([...retainedLive.values()].flatMap(message => message.blocks.map(block => block.blockId))));
      const displayed = this.decode().messages.map(message => ({ ...message,
        messageId: `pragma-live:${message.sourceTurnId}`, blocks: message.blocks.filter(block => liveIds.has(block.blockId)) }))
        .filter(message => message.blocks.length);
      // Preserve only previously displayed original blocks while the new
      // connection waits for a complete message, never splice finite tails.
      source = mergeMember(next, false);
      retainedLive.clear();
      for (const message of displayed) {
        const previous = retainedLive.get(message.sourceTurnId);
        retainedLive.set(message.sourceTurnId, { ...message, sourceRef: undefined,
          blocks: [...(previous?.blocks ?? []), ...message.blocks] });
      }
      replaySeed = source;
      seeded = false;
      seen.clear();
      runs.clear();
    },
    consumeResumeHistory(page: PragmaMissionRead, afterSequence: number) {
      if (!page.memberPage) throw new Error('补读页不属于当前成员原调用，未替换消息。');
      const pagination = source.memberPage;
      source = mergeMember({ ...page, histories: page.histories.map(history => ({ ...history,
        messages: history.messages.filter(record => record.sequence > afterSequence) })) }, true);
      source = { ...source, memberPage: pagination };
    },
    advanceExecution(next: PragmaMissionRead) {
      // The Port verifies the send receipt and identity before explicitly
      // advancing. Carry paged history, never stale live deltas, into this run.
      source = { ...next, historyPage: mergeHistory(next, false) };
      replaySeed = source;
      seeded = false;
      seen.clear();
      runs.clear();
      rootRuntimeTurns.clear();
      assistantCompletions.clear();
    },
    consumeHistory(page: PragmaMissionRead) {
      if (source.scope.kind === 'invocation') {
        if (!page.memberPage) throw new Error('历史页不属于当前成员原调用，未替换消息。');
        source = mergeMember(page, true);
        return;
      }
      if (page.runId !== source.runId || page.missionId !== source.missionId || page.workspacePath !== source.workspacePath
        || source.scope.kind !== 'root' || page.scope.kind !== 'root' || !page.historyPage) {
        throw new Error('历史页不属于当前原任务，未替换消息。');
      }
      source = { ...source, historyPage: mergeHistory(page, true),
        issues: [...new Map([...source.issues, ...page.issues].map(issue => [issue.code, issue])).values()] };
    },
    consume(event: PragmaObservationEvent) {
      if (event.kind === 'source') {
        source = source.scope.kind === 'invocation' ? mergeMember(event.value, false)
          : { ...event.value, historyPage: mergeHistory(event.value, false) };
        // Watch's initial source is newer than the preparatory HTTP read.
        // It is the anchor for history replay, not subsequent seal refreshes.
        if (!seeded && !runs.size) replaySeed = source;
        seeded = true;
        return true;
      }
      if (event.kind === 'output') return consumeOutput(event.value);
      if (event.kind !== 'execution' || event.value.type !== 'invocation.message.appended') return false;
      const eventSource = event.value;
      if (eventSource.executionId !== source.execution?.executionId) throw new Error('观察事件不属于当前 Execution。');
      const history = source.histories.find(item => item.invocationId === eventSource.invocationId);
      if (!history || !eventSource.data.message) return false;
      if (history.messages.some(item => item.sequence === eventSource.cursor.sequence)) return false;
      source = { ...source, histories: source.histories.map(item => item !== history ? item : {
        ...item, messages: [...item.messages, { sequence: eventSource.cursor.sequence, ...eventSource.data,
          message: eventSource.data.message! }],
      }) };
      return true;
    },
    decode(): YunbaoRunSnapshotInput {
      if (decodedSource?.read !== source) decodedSource = { read: source, snapshot: decodePragmaRuntime(source) };
      const decoded = decodedSource.snapshot;
      const invocationId = source.scope.kind === 'root' ? source.execution?.rootInvocationId : source.scope.invocationId;
      const invocation = source.invocations.find(item => item.invocationId === invocationId);
      const rejected = source.executorKind !== 'flow' && invocation?.status === 'failed' && invocation.error
        ? pragmaOutputFailure(invocation.error) : null;
      const durable = new Map(decoded.messages.flatMap(message => message.blocks.map(block => [block.blockId, block] as const)));
      // Retry attempts may differ. Only completed root attempts without an
      // accepted history entry yield to this invocation's durable failure.
      // Preserve tool-use narration, unfinished fragments and nested runs.
      const replacedByFailure = (turnId: string, block: DecodedYunbaoBlockSeed) => {
        if (!rejected || block.kind !== 'narration' || durable.has(block.blockId) || !rootRuntimeTurns.has(turnId)
          || (assistantCompletions.get(block.blockId) !== 'attempt'
            && (assistantCompletions.has(block.blockId) || block.payload.text !== rejected.output))) return false;
        const [executionId, sourceInvocationId, contextId] = JSON.parse(turnId);
        return executionId === source.execution?.executionId && sourceInvocationId === invocation!.invocationId
          && contextId === invocation!.contextId;
      };
      const overlays = new Map<string, DecodedYunbaoBlockSeed>();
      const live: DecodedYunbaoMessage[] = [];
      let unanchored = false;
      let retainedPending = false;
      for (const [turnId, run] of runs) {
        const blocks = run.blocks.flatMap(block => {
          if (replacedByFailure(turnId, block)) return [];
          if (run.needsAnchor && block.kind !== 'tool') { unanchored = true; return []; }
          const sealed = durable.get(block.blockId);
          // Full history used to deduplicate every replayed tool. A bounded
          // member page must not expose an unloaded old call as a new one.
          if (source.memberPage && block.kind === 'tool' && !sealed
            && (run.needsAnchor || run.replayedToolBlocks.has(block.blockId))) {
            if (run.needsAnchor) unanchored = true;
            return [];
          }
          if (run.needsAnchor && block.kind === 'tool' && 'detail' in block.payload && block.payload.detail
            && !run.authoritativeBlocks.has(block.blockId)) unanchored = true;
          if (!sealed) return [block];
          if (block.kind === 'tool' && sealed.kind === 'tool' && 'status' in sealed.payload && sealed.payload.status === 'running') {
            overlays.set(block.blockId, { ...block, seq: sealed.seq });
          }
          return [];
        });
        if (blocks.length) live.push({ messageId: `pragma-live:${turnId}`, sourceTurnId: turnId,
          actorName: run.item.source.displayName ?? '', origin: 'assistant', transportText: '', lifecycle: 'delta',
          time: formatDispatchTime(run.item.occurredAt), blocks });
      }
      for (const [turnId, retained] of retainedLive) {
        const blocks = retained.blocks.filter(block => {
          if (replacedByFailure(turnId, block)) return false;
          if (runs.get(turnId)?.authoritativeBlocks.has(block.blockId)) return false;
          const sealed = durable.get(block.blockId);
          if (sealed?.kind === 'tool' && block.kind === 'tool' && 'status' in sealed.payload && sealed.payload.status === 'running') {
            overlays.set(block.blockId, { ...block, seq: sealed.seq });
            retainedPending = true;
          }
          return !sealed;
        });
        if (!blocks.length) continue;
        retainedPending = true;
        const current = live.find(message => message.sourceTurnId === turnId);
        if (current) {
          const retainedIds = new Set(blocks.map(block => block.blockId));
          current.blocks = [...blocks, ...current.blocks.filter(block => !retainedIds.has(block.blockId))];
        } else live.push({ ...retained, blocks });
      }
      const notices = [...decoded.notices];
      if (unanchored) notices.push({
        id: 'pragma:PRAGMA_REPLAY_BOUNDARY_MISSING', severity: 'warning', title: '途中回放范围待确认',
        message: '原有限输出中尚未找到已封存消息边界；保留原记录，待原消息封存后更新，不拼接未知片段。',
      });
      if (retainedPending) notices.push({ id: 'pragma:PRAGMA_MEMBER_RECONNECT_PENDING', severity: 'warning', title: '重接内容待确认',
        message: '保留重接前已显示的原片段；等待完整原消息或结果，不拼接未知尾片段。' });
      return { ...decoded, notices, messages: [...(overlays.size ? decoded.messages.map(message => ({ ...message,
        blocks: message.blocks.map(block => overlays.get(block.blockId) ?? block),
      })) : decoded.messages), ...live] };
    },
  };
}

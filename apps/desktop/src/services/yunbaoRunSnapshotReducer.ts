import type {
  DecodedYunbaoMessage,
  YunbaoOrderedBlock,
  YunbaoRunSnapshot,
  YunbaoRunSnapshotInput,
} from '../types';

type MutableTurn = {
  turnId: string;
  sourceTurnId: string;
  executionSteps?: number;
  executionTurnId?: string;
  modelRequests?: NonNullable<YunbaoRunSnapshot['executionProgress']>['modelRequests'];
  ordinal: number;
  origin: YunbaoRunSnapshot['turns'][number]['origin'];
  messageIds: string[];
  blocks: YunbaoOrderedBlock[];
};

const LEGACY_FALLBACK_SEQ = Number.MAX_SAFE_INTEGER;

function materializeTurns(
  messages: readonly DecodedYunbaoMessage[],
  runId: string,
): YunbaoRunSnapshot['turns'] {
  const turns: MutableTurn[] = [];
  const turnIds = new Set<string>();
  let current: MutableTurn | null = null;
  for (const message of messages) {
    const continuesAssistantTurn = message.origin === 'assistant'
      && current?.origin === 'assistant'
      && current.sourceTurnId === message.sourceTurnId;
    if (!continuesAssistantTurn) {
      const sourceId = message.sourceTurnId
        ? `turn:${message.origin}:${message.sourceTurnId}`
        : `turn:${message.messageId}`;
      // A native execution can resume after a receipt, artifact or user entry.
      // Keep its execution identity, but give each ordered UI fragment a stable
      // identity from its first message instead of colliding with the earlier one.
      const turnId = turnIds.has(sourceId) ? `${sourceId}:segment:${message.messageId}` : sourceId;
      turnIds.add(turnId);
      current = {
        turnId,
        sourceTurnId: message.sourceTurnId,
        ordinal: turns.length,
        origin: message.origin,
        messageIds: [],
        blocks: [],
      };
      turns.push(current);
    }
    if (!current.messageIds.includes(message.messageId)) {
      current.messageIds.push(message.messageId);
    }
    if (message.executionSteps !== undefined) current.executionSteps = message.executionSteps;
    if (message.executionTurnId) current.executionTurnId = message.executionTurnId;
    if (message.modelRequests) current.modelRequests = message.modelRequests;
    for (const seed of message.blocks) {
      const existingIndex = current.blocks.findIndex((block) => block.blockId === seed.blockId);
      const ordinal = existingIndex >= 0 ? existingIndex : current.blocks.length;
      const lifecycle = seed.lifecycle ?? message.lifecycle;
      const block = {
        ...seed,
        runId,
        messageId: message.messageId,
        turnId: current.turnId,
        seq: seed.seq ?? LEGACY_FALLBACK_SEQ,
        ordinal,
        lifecycle,
      } as YunbaoOrderedBlock;
      if (existingIndex >= 0) current.blocks[existingIndex] = block;
      else current.blocks.push(block);
    }
  }
  return turns.map(({ sourceTurnId, executionTurnId, ...turn }) => {
    const ordered = [...turn.blocks].sort((left, right) => (
      left.seq - right.seq || left.ordinal - right.ordinal
    ));
    const maxCanonicalSeq = ordered.reduce(
      (maximum, block) => block.seq === LEGACY_FALLBACK_SEQ
        ? maximum
        : Math.max(maximum, block.seq),
      -1,
    );
    let compatibilitySeq = maxCanonicalSeq + 1;
    return {
      ...turn,
      ...(executionTurnId || sourceTurnId ? { sourceTurnId: executionTurnId || sourceTurnId } : {}),
      blocks: ordered.map((block, ordinal) => ({
        ...block,
        seq: block.seq === LEGACY_FALLBACK_SEQ ? compatibilitySeq++ : block.seq,
        ordinal,
      })),
    };
  });
}

function materializeMessageEnvelopes(
  messages: readonly DecodedYunbaoMessage[],
  turns: YunbaoRunSnapshot['turns'],
): YunbaoRunSnapshot['messageEnvelopes'] {
  const turnByMessageId = new Map(turns.flatMap((turn) => (
    turn.messageIds.map((messageId) => [messageId, turn] as const)
  )));
  return messages.map((message) => {
    const turn = turnByMessageId.get(message.messageId);
    return {
      messageId: message.messageId,
      turnId: turn?.turnId ?? `turn:${message.messageId}`,
      ...(message.steerTurnId ? { steerTurnId: message.steerTurnId, steerExecutionNumber: message.steerExecutionNumber } : {}),
      origin: turn?.origin ?? message.origin,
      actorName: message.actorName,
      ...(message.workflow ? { workflow: message.workflow } : {}),
      transportText: message.transportText,
      ...(message.sourcePrompts ? { sourcePrompts: message.sourcePrompts } : {}),
      ...(message.sourceRef ? { sourceRef: message.sourceRef } : {}),
      ...(message.taskNoteMaterials ? { taskNoteMaterials: message.taskNoteMaterials } : {}),
      ...(message.time ? { time: message.time } : {}),
      ...(message.badgeLabel ? { badgeLabel: message.badgeLabel } : {}),
    };
  });
}

function mergeEntitiesById<T extends { id: string }>(
  ...groups: ReadonlyArray<readonly T[]>
): T[] {
  const entities = new Map<string, T>();
  for (const group of groups) {
    for (const entity of group) entities.set(entity.id, entity);
  }
  return [...entities.values()];
}

function materializeActiveTurn(
  decoded: YunbaoRunSnapshotInput,
  turns: YunbaoRunSnapshot['turns'],
): YunbaoRunSnapshot['activeTurn'] {
  const activeTurn = decoded.activeTurn;
  if (!activeTurn) return null;
  const providerTurnId = activeTurn.providerTurnId;
  const latestAssistantTurn = [...turns]
    .reverse()
    .find((turn) => turn.origin === 'assistant');
  const segmentId = providerTurnId
    || latestAssistantTurn?.turnId
    || decoded.runId;
  const turnId = providerTurnId
    ? `turn:assistant:${providerTurnId}`
    : latestAssistantTurn?.turnId ?? `turn:assistant:${decoded.runId}`;
  const messageId = `live:${segmentId}`;
  return {
    turnId,
    sourceTurnId: activeTurn.executionTurnId || segmentId,
    sourceRevision: activeTurn.sourceRevision,
    ordinal: 0,
    origin: 'assistant',
    messageIds: [messageId],
    blocks: activeTurn.blocks.map((seed, seq) => {
      const lifecycle = seed.lifecycle ?? 'delta';
      return {
        ...seed,
        runId: decoded.runId,
        messageId,
        turnId,
        seq: seed.seq ?? seq,
        ordinal: seq,
        lifecycle,
      } as YunbaoOrderedBlock;
    }),
  };
}

const CUMULATIVE_PROSE_KINDS = new Set<YunbaoOrderedBlock['kind']>([
  'narration',
  'thinking',
  'answer',
]);

function sameCanonicalBlock(
  left: YunbaoOrderedBlock,
  right: YunbaoOrderedBlock,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function reconcileEqualRevisionActiveTurn(
  current: NonNullable<YunbaoRunSnapshot['activeTurn']>,
  next: NonNullable<YunbaoRunSnapshot['activeTurn']>,
): NonNullable<YunbaoRunSnapshot['activeTurn']> {
  const nextById = new Map(next.blocks.map((block) => [block.blockId, block]));
  const currentIds = new Set(current.blocks.map((block) => block.blockId));
  let changed = false;
  const blocks = current.blocks.map((block) => {
    const candidate = nextById.get(block.blockId);
    if (!candidate || CUMULATIVE_PROSE_KINDS.has(block.kind)) return block;
    if (sameCanonicalBlock(block, candidate)) return block;
    changed = true;
    return candidate;
  });

  for (const block of next.blocks) {
    if (currentIds.has(block.blockId) || CUMULATIVE_PROSE_KINDS.has(block.kind)) continue;
    blocks.push(block);
    changed = true;
  }

  if (!changed) return current;
  return {
    ...next,
    blocks: blocks
      .sort((left, right) => left.seq - right.seq || left.ordinal - right.ordinal)
      .map((block, ordinal) => ({ ...block, ordinal } as YunbaoOrderedBlock)),
  };
}

function reconcileActiveTurn(
  decoded: YunbaoRunSnapshotInput,
  next: YunbaoRunSnapshot['activeTurn'],
  previous: YunbaoRunSnapshot | null,
): YunbaoRunSnapshot['activeTurn'] {
  if (!next || !previous || previous.runId !== decoded.runId) return next;
  const current = previous.activeTurn;
  if (!current || current.turnId !== next.turnId) return next;
  if (next.sourceRevision < current.sourceRevision) return current;
  if (next.sourceRevision > current.sourceRevision) return next;
  return reconcileEqualRevisionActiveTurn(current, next);
}

/** The sole history materializer, shared by cold and incremental callers. */
export function materializeYunbaoHistory(messages: readonly DecodedYunbaoMessage[], runId: string) {
  const turns = materializeTurns(messages, runId);
  return { turns, messageEnvelopes: materializeMessageEnvelopes(messages, turns) };
}

/**
 * Sole canonical snapshot materializer. It owns turn order, stable block IDs,
 * active entity merge and cumulative-stream replay protection, but no socket
 * or React state.
 */
export function reduceYunbaoRunSnapshot(
  decoded: YunbaoRunSnapshotInput,
  previous: YunbaoRunSnapshot | null = null,
  history = materializeYunbaoHistory(decoded.messages, decoded.runId),
): YunbaoRunSnapshot {
  const { turns, messageEnvelopes } = history;
  const activeTurn = reconcileActiveTurn(
    decoded,
    materializeActiveTurn(decoded, turns),
    previous,
  );
  const pendingInteraction: YunbaoRunSnapshot['activeState']['pendingInteraction'] = {
    approval: decoded.pendingInteractionCandidates.approval,
    question: decoded.pendingInteractionCandidates.stateQuestion
      ?? decoded.pendingInteractionCandidates.messageQuestion,
    plan: decoded.pendingInteractionCandidates.messagePlan
      ?? decoded.pendingInteractionCandidates.runtimePlan,
  };
  const artifactPaths = Array.from(new Set([
    ...decoded.stateArtifactPaths,
    ...decoded.messageArtifactPaths,
  ].map((path) => path.trim()).filter(Boolean)));
  const artifacts = artifactPaths.map((path) => ({ path, sealed: true }));
  const pendingSubtasks = mergeEntitiesById(
    decoded.messageSubtasks,
    decoded.stateSubtasks,
  );
  const backgroundJobs = mergeEntitiesById(
    decoded.messageBackgroundJobs,
    decoded.stateBackgroundJobs,
  );
  const contextUsed = decoded.usage.exactContextUsed || decoded.usage.estimatedContextUsed;
  const usage: YunbaoRunSnapshot['usage'] = {
    sessionTokens: decoded.usage.sessionTokens,
    sessionCostUsd: decoded.usage.sessionCostUsd,
    inputTokens: decoded.usage.inputTokens,
    outputTokens: decoded.usage.outputTokens,
    contextUsed,
    contextWindow: decoded.usage.contextWindow,
    contextEstimated: decoded.usage.exactContextUsed === 0
      && decoded.usage.estimatedContextUsed > 0,
  };

  return {
    runId: decoded.runId,
    ...(decoded.messagePageStart ? { messagePageStart: decoded.messagePageStart } : {}),
    ...(decoded.messagePageExecutions ? { messagePageExecutions: decoded.messagePageExecutions } : {}),
    ...(decoded.runtimeSource ? { runtimeSource: decoded.runtimeSource } : {}),
    ...(decoded.selectedExpertId === undefined ? {} : { selectedExpertId: decoded.selectedExpertId }),
    status: decoded.status,
    coordination: decoded.coordination,
    turns,
    activeTurn,
    executionProgress: decoded.executionProgress ?? null,
    messageEnvelopes,
    activeState: {
      pendingInteraction,
      todos: decoded.todos,
      todoTurnIds: decoded.todoTurnIds,
      goal: decoded.goal,
      pendingSubtasks,
      backgroundJobs,
      foregroundShell: decoded.foregroundShell?.status === 'running'
        ? decoded.foregroundShell
        : null,
      artifacts,
    },
    usage,
    terminalLogs: decoded.terminalLogs,
    legacyCommandHistory: decoded.legacyCommandHistory,
    diagnostics: decoded.diagnostics,
    notices: decoded.notices,
    awaitingContinue: decoded.awaitingContinue,
    pendingChatQueue: decoded.pendingChatQueue,
    chatSteerAvailable: decoded.chatSteerAvailable,
    chatDeliveryPhase: decoded.chatDeliveryPhase,
    chatSteerTargetTurnId: decoded.chatSteerTargetTurnId,
    worktreeIsolation: decoded.worktreeIsolation,
    shellSessionStatus: decoded.shellSessionStatus,
    shellPoolBlockerRunIds: decoded.shellPoolBlockerRunIds,
    shellPoolBlockers: decoded.shellPoolBlockers,
    shellPoolQueuePosition: decoded.shellPoolQueuePosition,
    shellPoolQueueDepth: decoded.shellPoolQueueDepth,
    focusedPtyLaneId: decoded.focusedPtyLaneId,
    ptyLanes: decoded.ptyLanes,
    dispatchEdges: decoded.dispatchEdges,
    dispatchLog: decoded.dispatchLog,
    pendingPtyInject: decoded.pendingPtyInject,
    pendingHandoffDrafts: decoded.pendingHandoffDrafts,
  };
}

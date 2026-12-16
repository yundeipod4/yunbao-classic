import type {
  AssistantStreamBlock,
  ChatMessage,
  ChatMessageContentBlock,
  ClutchState,
  DecodedYunbaoActiveTurn,
  DecodedYunbaoBlockSeed,
  DecodedYunbaoMessage,
  HybridExecutionPayload,
  PlanCard,
  ToolStep,
  YunbaoCanonicalRunBlockKind,
  YunbaoRunBlockLifecycle,
  YunbaoRunSnapshot,
  YunbaoRunSnapshotInput,
  YunbaoRunTurn,
} from '../types';
import {
  isCompactionSummaryMessage,
  isLegacyOperationalMessage,
} from './messageProvenance';

function fixedG2TurnOrigin(message: ChatMessage): YunbaoRunTurn['origin'] {
  if (message.agent === 'User') return 'user';
  if (isCompactionSummaryMessage(message)) return 'compaction';
  if (message.agent === 'System') return 'system';
  return 'assistant';
}

function interactionBlockShape(
  block: ChatMessageContentBlock,
): 'plan' | 'question' | null {
  if (block.kind !== 'interaction-receipt') return null;
  if (block.interaction === 'plan' || block.interaction === 'question') {
    return block.interaction;
  }
  const payload = block.payload as unknown as Record<string, unknown>;
  if ('question' in payload || 'questions' in payload || 'options' in payload) {
    return 'question';
  }
  if ('steps' in payload || 'toolName' in payload || 'toolCallId' in payload) {
    return 'plan';
  }
  return null;
}

function canonicalInteractionPayload(
  message: ChatMessage,
  shape: 'plan',
): PlanCard | null;
function canonicalInteractionPayload(
  message: ChatMessage,
  shape: 'question',
): NonNullable<ChatMessage['questionCard']> | null;
function canonicalInteractionPayload(
  message: ChatMessage,
  shape: 'plan' | 'question',
): PlanCard | NonNullable<ChatMessage['questionCard']> | null {
  const block = message.contentBlocks?.find(
    (candidate) => interactionBlockShape(candidate) === shape,
  );
  if (!block || block.kind !== 'interaction-receipt') return null;
  return block.payload as PlanCard | NonNullable<ChatMessage['questionCard']>;
}

function materializeDisplayMessage(message: ChatMessage): ChatMessage {
  if (message.agent === 'User') return message;

  const contentBlocks: ChatMessageContentBlock[] = message.contentBlocks
    ? [...message.contentBlocks]
    : (message.toolSteps ?? []).map((step) => ({
        id: `block:${message.id}:tool:${step.id}`,
        kind: 'tool' as const,
        toolStepId: step.id,
      }));
  if (!contentBlocks.length) return message;

  const hasPendingInteraction = (
    canonicalInteractionPayload(message, 'plan')?.status === 'pending'
    || canonicalInteractionPayload(message, 'question')?.status === 'pending'
    || message.planCard?.status === 'pending'
    || message.questionCard?.status === 'pending'
  );
  const hasVisibleTextBlock = contentBlocks.some((block) => (
    ((block.kind === 'text'
      || block.kind === 'narration'
      || block.kind === 'answer') && Boolean(block.text.trim()))
    || block.kind === 'skill'
    || (block.kind === 'error' && Boolean(block.payload.message.trim()))
  ));
  if (!hasPendingInteraction && !hasVisibleTextBlock && message.text.trim()) {
    contentBlocks.push({
      id: `block:${message.id}:text`,
      kind: 'text',
      text: message.text,
    });
  }
  if (
    message.contentBlocks
    && contentBlocks.length === message.contentBlocks.length
  ) return message;
  return { ...message, contentBlocks };
}

function latestVisibleHybridAssistantText(
  message: ChatMessage,
  execution?: HybridExecutionPayload,
): string {
  if (message.agent === 'User') return '';
  const hasVisibleContentBlock = message.contentBlocks?.some((block) => (
    ((block.kind === 'text'
      || block.kind === 'narration'
      || block.kind === 'answer') && Boolean(block.text.trim()))
    || block.kind === 'skill'
    || (block.kind === 'error' && Boolean(block.payload.message.trim()))
  ));
  if (hasVisibleContentBlock) return '';
  const events = execution?.outputEvents ?? message.outputEvents ?? [];
  return [...events]
    .reverse()
    .find((event) => (
      event.type === 'assistant'
      && event.visible !== false
      && event.content.trim()
    ))
    ?.content.trim() ?? '';
}

function materializeHybridMessage(
  message: ChatMessage,
  execution?: HybridExecutionPayload,
): ChatMessage {
  const carriesRuntimeDetails = Boolean(
    execution
    || message.rawOutput !== undefined
    || message.outputEvents !== undefined,
  );
  if (!carriesRuntimeDetails) return materializeDisplayMessage(message);

  const hybridText = latestVisibleHybridAssistantText(message, execution);
  const {
    rawOutput: _rawOutput,
    outputEvents: _outputEvents,
    ...presentationMessage
  } = message;
  return materializeDisplayMessage({
    ...presentationMessage,
    text: hybridText || message.text,
  });
}

function translateLegacyMessagePresentation(message: ChatMessage): ChatMessage {
  if (
    !message.codeHighlight
    && message.executionTime === undefined
    && message.tokens === undefined
  ) return message;
  const legacyPath = message.codeHighlight?.file.trim() ?? '';
  const filesChanged = Array.from(new Set([
    ...(message.filesChanged ?? []),
    ...(legacyPath ? [legacyPath] : []),
  ].map((path) => path.trim()).filter(Boolean)));
  const {
    codeHighlight: _codeHighlight,
    executionTime: _executionTime,
    tokens: _tokens,
    ...canonicalMessage
  } = message;
  return {
    ...canonicalMessage,
    ...(filesChanged.length ? { filesChanged } : {}),
  };
}

function materializeDisplayMessages(
  messages: readonly ChatMessage[],
  hybridExecutions: Readonly<Record<string, HybridExecutionPayload>>,
): readonly ChatMessage[] {
  let changed = false;
  const materialized = messages.map((message) => {
    const next = translateLegacyMessagePresentation(
      materializeHybridMessage(message, hybridExecutions[message.id]),
    );
    if (next !== message) changed = true;
    return next;
  });
  return changed ? materialized : messages;
}

function textBlockKind(origin: YunbaoRunTurn['origin']):
  | 'user-text'
  | 'answer'
  | 'compaction'
  | 'system' {
  if (origin === 'user') return 'user-text';
  if (origin === 'compaction') return 'compaction';
  if (origin === 'system') return 'system';
  return 'answer';
}

function textBlockSeed(
  origin: YunbaoRunTurn['origin'],
  blockId: string,
  text: string,
  source: DecodedYunbaoBlockSeed['source'],
): DecodedYunbaoBlockSeed {
  const kind = textBlockKind(origin);
  if (kind === 'system') {
    return { blockId, kind, payload: { text }, source };
  }
  return { blockId, kind, payload: { text }, source };
}

function messageBlockSeeds(
  message: ChatMessage,
  origin: YunbaoRunTurn['origin'],
  sourceHadContentBlocks: boolean,
): DecodedYunbaoBlockSeed[] {
  const seeds: DecodedYunbaoBlockSeed[] = [];
  const toolStepsById = new Map(
    (message.toolSteps ?? []).map((step) => [step.id, step] as const),
  );
  const hasContentSkill = message.contentBlocks?.some((block) => block.kind === 'skill') ?? false;
  if (message.contentBlocks?.length) {
    for (const block of message.contentBlocks) {
      const seedStart = seeds.length;
      const source = sourceHadContentBlocks ? 'canonical' as const : 'legacy-compat' as const;
      const lifecycle = block.lifecycle ? { lifecycle: block.lifecycle } : {};
      if (block.kind === 'text') {
        seeds.push({
          ...textBlockSeed(origin, block.id, block.text, source),
          ...lifecycle,
        } as DecodedYunbaoBlockSeed);
      } else if (block.kind === 'narration' || block.kind === 'answer') {
        seeds.push({
          blockId: block.id,
          kind: block.kind,
          payload: { text: block.text,
            ...(block.kind === 'answer' && block.continues ? { continues: true } : {}) },
          source,
          ...lifecycle,
        });
      } else if (block.kind === 'compaction') {
        seeds.push({
          blockId: block.id,
          kind: 'compaction',
          payload: { text: block.text },
          source,
          ...lifecycle,
        });
      } else if (block.kind === 'system') {
        seeds.push({
          blockId: block.id,
          kind: 'system',
          payload: { text: block.text },
          source,
          ...lifecycle,
        });
      } else if (block.kind === 'thinking') {
        seeds.push({
          blockId: block.id,
          kind: 'thinking',
          payload: { text: block.text },
          source,
          ...lifecycle,
        });
      } else if (block.kind === 'tool') {
        const step = toolStepsById.get(block.toolStepId);
        seeds.push({
          blockId: block.id,
          kind: 'tool',
          payload: step ?? { toolStepId: block.toolStepId },
          source,
          ...(step ? { lifecycle: toolStepLifecycle(step) } : {}),
          ...lifecycle,
        });
      } else if (block.kind === 'skill') {
        seeds.push({
          blockId: block.id,
          kind: 'skill-activation',
          payload: block.activation,
          source,
          ...lifecycle,
        });
      } else if (block.kind === 'notification') {
        seeds.push({
          blockId: block.id,
          kind: 'notification',
          payload: block.items,
          source,
          ...lifecycle,
        });
      } else if (block.kind === 'interaction-receipt'
        || block.kind === 'todo-receipt'
        || block.kind === 'verification'
        || block.kind === 'diff'
        || block.kind === 'subtask'
        || block.kind === 'background-job'
        || block.kind === 'artifact-ref'
        || block.kind === 'error') {
        seeds.push({
          blockId: block.id,
          kind: block.kind,
          payload: block.payload,
          source,
          ...lifecycle,
        } as DecodedYunbaoBlockSeed);
      } else {
        const fallback = block as {
          kind: string;
          sourceKind?: string;
          payload?: unknown;
        };
        seeds.push({
          blockId: block.id,
          kind: 'system',
          payload: {
            sourceKind: fallback.sourceKind ?? fallback.kind,
            raw: fallback.sourceKind ? fallback.payload : block,
          },
          source: 'legacy-compat',
        });
      }
      if (Number.isInteger(block.seq) && Number(block.seq) >= 0) {
        for (let index = seedStart; index < seeds.length; index += 1) {
          seeds[index] = {
            ...seeds[index],
            seq: Number(block.seq),
          } as DecodedYunbaoBlockSeed;
        }
      }
    }
  } else if (
    message.text.trim()
    && !isLegacyOperationalMessage(message)
    && !message.skillActivation
    && message.planCard?.status !== 'pending'
    && message.questionCard?.status !== 'pending'
  ) {
    seeds.push(textBlockSeed(
      origin,
      `block:${message.id}:text`,
      message.text,
      'legacy-compat',
    ));
  }

  const hasCanonicalKind = (kind: DecodedYunbaoBlockSeed['kind']) => (
    seeds.some((seed) => seed.source === 'canonical' && seed.kind === kind)
  );
  const hasCanonicalInteraction = (shape: 'plan' | 'question') => (
    sourceHadContentBlocks
    && message.contentBlocks?.some(
      (block) => interactionBlockShape(block) === shape,
    ) === true
  );

  if (message.skillActivation && !hasContentSkill) {
    seeds.push({
      blockId: message.skillActivation.id,
      kind: 'skill-activation',
      payload: message.skillActivation,
      source: 'legacy-compat',
    });
  }

  for (const step of message.toolSteps ?? []) {
    if (message.contentBlocks?.some(
      (block) => block.kind === 'tool' && block.toolStepId === step.id,
    )) continue;
    seeds.push({
      blockId: `block:${message.id}:tool:${step.id}`,
      kind: 'tool',
      payload: step,
      source: 'legacy-compat',
      lifecycle: toolStepLifecycle(step),
    });
  }
  if (message.planCard && message.planCard.status !== 'pending' && !hasCanonicalInteraction('plan')) {
    seeds.push({
      blockId: `block:${message.id}:plan`,
      kind: 'interaction-receipt',
      payload: message.planCard,
      source: 'legacy-compat',
    });
  }
  if (message.questionCard && message.questionCard.status !== 'pending' && !hasCanonicalInteraction('question')) {
    seeds.push({
      blockId: `block:${message.id}:question`,
      kind: 'interaction-receipt',
      payload: message.questionCard,
      source: 'legacy-compat',
    });
  }
  if (message.todoList?.length && !hasCanonicalKind('todo-receipt')) {
    seeds.push({
      blockId: `block:${message.id}:todo`,
      kind: 'todo-receipt',
      payload: message.todoList,
      source: 'legacy-compat',
    });
  }
  if (message.verificationReport && !hasCanonicalKind('verification')) {
    seeds.push({
      blockId: `block:${message.id}:verification`,
      kind: 'verification',
      payload: message.verificationReport,
      source: 'legacy-compat',
    });
  }
  if (message.diffSummary && !hasCanonicalKind('diff')) {
    seeds.push({
      blockId: `block:${message.id}:diff`,
      kind: 'diff',
      payload: message.diffSummary,
      source: 'legacy-compat',
    });
  }
  if (message.subtaskCards?.length && !hasCanonicalKind('subtask')) {
    seeds.push({
      blockId: `block:${message.id}:subtasks`,
      kind: 'subtask',
      payload: message.subtaskCards,
      source: 'legacy-compat',
    });
  }
  if (message.bgJob && message.bgJob.status !== 'running' && !hasCanonicalKind('background-job')) {
    seeds.push({
      blockId: `block:${message.id}:background-job`,
      kind: 'background-job',
      payload: message.bgJob,
      source: 'legacy-compat',
    });
  }
  if (message.filesChanged?.length && !hasCanonicalKind('artifact-ref')) {
    seeds.push({
      blockId: `block:${message.id}:artifacts`,
      kind: 'artifact-ref',
      payload: { paths: message.filesChanged },
      source: 'legacy-compat',
    });
  }
  // Legacy failure prose has no typed error block. Migrate it here once;
  // canonical partial answers keep their own identity and are never error text.
  return !sourceHadContentBlocks && message.status === 'FAILED'
    ? seeds.map((seed) => seed.kind === 'answer' ? {
        ...seed, kind: 'error' as const, payload: { message: seed.payload.text }, lifecycle: 'failed' as const,
      } : seed)
    : seeds;
}

function messageLifecycle(message: ChatMessage): YunbaoRunBlockLifecycle {
  if (message.status === 'RUNNING') return 'delta';
  if (message.status === 'FAILED') return 'failed';
  return 'sealed';
}

const LEGACY_STREAM_FALLBACK_SEQ = Number.MAX_SAFE_INTEGER;

function orderedStreamBlocks<T extends { seq?: number }>(values: readonly T[]): T[] {
  return values
    .map((value, inputOrdinal) => ({ value, inputOrdinal }))
    .sort((left, right) => {
      const leftSeq = left.value.seq ?? LEGACY_STREAM_FALLBACK_SEQ;
      const rightSeq = right.value.seq ?? LEGACY_STREAM_FALLBACK_SEQ;
      return leftSeq - rightSeq || left.inputOrdinal - right.inputOrdinal;
    })
    .map(({ value }) => value);
}

function toolStepLifecycle(step: ToolStep): YunbaoRunBlockLifecycle {
  if (step.status === 'completed') return 'sealed';
  if (step.status === 'failed') return 'failed';
  if (step.status === 'cancelled') return 'cancelled';
  if (step.status === 'awaiting') return 'awaiting';
  return 'delta';
}

function streamBlockLifecycle(
  block: AssistantStreamBlock,
  step?: ToolStep,
): YunbaoRunBlockLifecycle {
  if (block.lifecycle) return block.lifecycle;
  if (step) return toolStepLifecycle(step);
  return block.sealed ? 'sealed' : 'delta';
}

function decodeActiveStreamBlock(
  block: AssistantStreamBlock,
  stepsById: ReadonlyMap<string, ToolStep>,
): DecodedYunbaoBlockSeed | null {
  const source = block.seq !== undefined && block.lifecycle
    ? 'canonical' as const
    : 'legacy-compat' as const;
  if (block.kind === 'tool') {
    const step = stepsById.get(block.tool_step_id);
    return {
      blockId: block.block_id,
      ...(block.seq === undefined ? {} : { seq: block.seq }),
      kind: 'tool',
      payload: step ?? { toolStepId: block.tool_step_id },
      source,
      lifecycle: streamBlockLifecycle(block, step),
    };
  }
  if (!block.text.trim()) return null;
  const lifecycle = streamBlockLifecycle(block);
  if (block.kind === 'thinking') {
    return {
      blockId: block.block_id,
      ...(block.seq === undefined ? {} : { seq: block.seq }),
      kind: 'thinking',
      payload: { text: block.text },
      source,
      lifecycle,
    };
  }
  return {
    blockId: block.block_id,
    ...(block.seq === undefined ? {} : { seq: block.seq }),
    kind: block.kind === 'narration' || block.kind === 'provisional'
      ? 'narration'
      : 'answer',
    payload: { text: block.text, ...(block.continues ? { continues: true } : {}) },
    source,
    lifecycle,
  };
}

function compatibilityToolSeed(step: ToolStep): DecodedYunbaoBlockSeed {
  return {
    blockId: `tool-block:${step.id}`,
    kind: 'tool',
    payload: step,
    source: 'legacy-compat',
    lifecycle: toolStepLifecycle(step),
  };
}

function decodeActiveTurn(
  status: YunbaoRunSnapshot['status'],
  stream: NonNullable<ClutchState['assistant_stream']>,
  pendingToolSteps: readonly ToolStep[],
): DecodedYunbaoActiveTurn | null {
  if (
    status !== 'running'
    && status !== 'refining'
    && status !== 'awaiting_human'
  ) return null;

  const stepsById = new Map(pendingToolSteps.map((step) => [step.id, step]));
  const streamBlocks = orderedStreamBlocks(stream.blocks);
  const directToolStepIds = new Set(streamBlocks.flatMap((block) => (
    block.kind === 'tool' ? [block.tool_step_id] : []
  )));
  const streamBlockIds = new Set(streamBlocks.map((block) => block.block_id));
  const anchored = new Map<string, ToolStep[]>();
  const unanchored: ToolStep[] = [];
  for (const step of pendingToolSteps) {
    if (directToolStepIds.has(step.id)) continue;
    const anchor = step.afterBlockId?.trim() ?? '';
    if (anchor && streamBlockIds.has(anchor)) {
      anchored.set(anchor, [...(anchored.get(anchor) ?? []), step]);
    } else {
      unanchored.push(step);
    }
  }

  const blocks: DecodedYunbaoBlockSeed[] = [];
  const appendCompatibilityTools = (steps: readonly ToolStep[]) => {
    steps.forEach((step) => blocks.push(compatibilityToolSeed(step)));
  };
  let insertedUnanchored = false;
  for (const block of streamBlocks) {
    if (
      block.kind !== 'narration'
      && block.kind !== 'thinking'
      && !insertedUnanchored
    ) {
      appendCompatibilityTools(unanchored);
      insertedUnanchored = true;
    }
    const decoded = decodeActiveStreamBlock(block, stepsById);
    if (decoded) blocks.push(decoded);
    appendCompatibilityTools(anchored.get(block.block_id) ?? []);
    anchored.delete(block.block_id);
  }
  for (const steps of anchored.values()) appendCompatibilityTools(steps);
  if (!insertedUnanchored) appendCompatibilityTools(unanchored);
  if (!blocks.length) return null;
  return {
    providerTurnId: (stream.segment_id ?? stream.turn_id)?.trim() ?? '',
    executionTurnId: stream.turn_id?.trim(),
    sourceRevision: Math.max(0, stream.last_seq),
    blocks,
  };
}

function latestPendingPlan(messages: readonly ChatMessage[], stepId?: string) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message) continue;
    const plan = canonicalInteractionPayload(message, 'plan') ?? message.planCard;
    if (plan?.status === 'pending' && (!stepId || plan.toolCallId === stepId)) return plan;
  }
  return null;
}

function latestPendingQuestion(messages: readonly ChatMessage[], stepId?: string) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message) continue;
    const question = canonicalInteractionPayload(message, 'question') ?? message.questionCard;
    if (question?.status === 'pending' && (!stepId || question.questionId === stepId)) return question;
  }
  return null;
}

function runtimeApprovalPlan(state: ClutchState): PlanCard | null {
  const approval = state.approval_required;
  if (approval) {
    const toolName = approval.func_name?.trim() || 'Approval';
    return {
      title: toolName,
      steps: [],
      summary: toolName,
      status: 'pending',
      kind: approval.kind === 'plan' ? 'plan_review' : 'generic',
      ...(approval.step_id || approval.tool_call_id ? { toolCallId: approval.step_id || approval.tool_call_id } : {}),
      ...(approval.func_name ? { toolName: approval.func_name } : {}),
    };
  }
  if (state.status !== 'awaiting_human' || !state.workflow_id?.trim()) return null;
  const activeNodeId = state.active_node_id?.trim() || 'workflow';
  const validation = state.validation_result;
  const validationMatchesGate = validation?.passed === false
    && (!validation.node_id || validation.node_id === activeNodeId);
  return {
    title: 'Workflow validation',
    steps: [],
    summary: validationMatchesGate && validation.message.trim()
      ? validation.message.trim()
      : 'Human review required.',
    status: 'pending',
    kind: 'generic',
    toolCallId: `workflow-gate:${state.human_checkpoint_id || activeNodeId}`,
    toolName: 'workflow_validation',
  };
}

export function estimatedContextTokens(messages: readonly Pick<ChatMessage, 'text'>[]): number {
  return messages.reduce((sum, message) => {
    const text = message.text;
    let cjk = 0;
    for (let index = 0; index < text.length; index += 1) {
      const value = text.charCodeAt(index);
      if (
        (value >= 0x4e00 && value <= 0x9fff)
        || (value >= 0x3400 && value <= 0x4dbf)
        || (value >= 0x3040 && value <= 0x30ff)
        || (value >= 0xac00 && value <= 0xd7af)
      ) cjk += 1;
    }
    return sum + Math.round(cjk + (text.length - cjk) * 0.25) + 4;
  }, 0);
}

/** History depends only on immutable source messages and Hybrid receipts. */
export function decodeClutchHistory(state: Pick<ClutchState, 'messages' | 'hybrid_executions'>) {
  const sourceMessages = state.messages;
  const restoreMessages = materializeDisplayMessages(
    sourceMessages,
    state.hybrid_executions ?? {},
  );
  const messages = restoreMessages.map((message, index): DecodedYunbaoMessage => {
    const source = sourceMessages[index];
    const origin = fixedG2TurnOrigin(message);
    return {
      messageId: message.id,
      ...(origin === 'user' && message.metadata?.steer?.turnId
        ? { steerTurnId: message.metadata.steer.turnId } : {}),
      sourceTurnId: message.turnId?.trim() ?? '',
      ...(message.executionSteps === undefined ? {} : { executionSteps: message.executionSteps }),
      ...(message.executionTurnId === undefined ? {} : { executionTurnId: message.executionTurnId }),
      ...(message.modelRequests === undefined ? {} : { modelRequests: message.modelRequests }),
      origin,
      actorName: message.agent,
      ...(source?.metadata?.workflow?.nodeId && source.metadata.workflow.startMessageId
        && typeof source.metadata.workflow.completed === 'boolean'
        ? { workflow: { nodeId: source.metadata.workflow.nodeId,
          startMessageId: source.metadata.workflow.startMessageId, completed: source.metadata.workflow.completed } } : {}),
      transportText: message.text,
      ...(message.source_prompts?.length ? { sourcePrompts: message.source_prompts } : {}),
      ...(origin === 'user' && message.task_note_materials?.length
        ? { taskNoteMaterials: message.task_note_materials } : {}),
      ...(message.time ? { time: message.time } : {}),
      ...(message.badgeText ? { badgeLabel: message.badgeText } : {}),
      lifecycle: messageLifecycle(message),
      blocks: messageBlockSeeds(message, origin, Boolean(source?.contentBlocks?.length)).map(block =>
        block.kind === 'user-text' && message.source_prompts?.length
          ? { ...block, payload: { ...block.payload, sourcePrompts: message.source_prompts } } : block),
    };
  });
  return {
    messages,
    messageQuestion: latestPendingQuestion(restoreMessages),
    messagePlan: latestPendingPlan(restoreMessages),
    messageArtifactPaths: restoreMessages.flatMap(message => message.filesChanged ?? []),
    messageSubtasks: restoreMessages.flatMap(message => message.subtaskCards ?? []),
    messageBackgroundJobs: restoreMessages.flatMap(message => message.bgJob ? [message.bgJob] : []),
    estimatedContextUsed: estimatedContextTokens(restoreMessages),
  };
}

/** Stateless Clutch wire/store schema decoder. It owns no ordering or UI placement. */
export function decodeClutchRuntime(
  state: ClutchState,
  history = decodeClutchHistory(state),
): YunbaoRunSnapshotInput {
  const sourceMessages = state.messages;
  const acceptedPermission = state.workflow_id
    ? sourceMessages.find(message => message.id === state.workflow_start_message_id && message.agent === 'User')
      ?.metadata?.workflow?.executionContext?.permission_mode : undefined;
  const workflowPermissionMode = acceptedPermission === 'explore' ? 'ask'
    : acceptedPermission === 'ask' || acceptedPermission === 'auto_edit' || acceptedPermission === 'plan' || acceptedPermission === 'full'
      ? acceptedPermission : undefined;
  const assistantStream = state.assistant_stream ?? { last_seq: 0, blocks: [] };
  const pendingToolSteps = state.pending_tool_steps ?? [];
  const exactContextUsed = Math.max(0, state.context_used ?? 0);
  const estimatedContextUsed = exactContextUsed > 0
    ? 0
    : history.estimatedContextUsed;
  const worktreeIsolation = state.worktree_isolation
    ? {
        id: state.worktree_isolation.id,
        path: state.worktree_isolation.path,
        branch: state.worktree_isolation.branch,
        enabled: state.worktree_isolation.enabled,
        ...(state.worktree_isolation.dirty === undefined
          ? {}
          : { dirty: state.worktree_isolation.dirty }),
        ...(state.worktree_isolation.workspace_root
          ? { workspaceRoot: state.worktree_isolation.workspace_root }
          : {}),
      }
    : null;

  const approvalStepId = state.approval_required?.step_id;
  const question = state.question_card ?? null;
  const scopedQuestion = !approvalStepId || question?.questionId === approvalStepId ? question : null;
  return {
    runId: state.run_id,
    ...(state.message_page?.start ? { messagePageStart: state.message_page.start } : {}),
    ...(state.message_page?.executions ? { messagePageExecutions: state.message_page?.executions } : {}),
    ...(state.selected_expert_id === undefined ? {} : { selectedExpertId: state.selected_expert_id }),
    status: state.status,
    coordination: {
      workflowId: state.workflow_id ?? '',
      workflowStartMessageId: state.workflow_start_message_id ?? '',
      ...(workflowPermissionMode ? { workflowPermissionMode } : {}),
      activeNodeId: state.active_node_id ?? '',
      activeAgentName: state.active_agent ?? '',
      currentInstruction: state.current_instruction ?? '',
      refineAgentId: state.refine_agent_id ?? '',
    },
    messages: history.messages,
    activeTurn: decodeActiveTurn(state.status, assistantStream, pendingToolSteps),
    executionProgress: assistantStream.turn_id?.trim() && ['running', 'refining', 'awaiting_human'].includes(state.status)
      ? { sourceTurnId: assistantStream.turn_id.trim(),
        ...(assistantStream.execution_steps === undefined ? {} : { executionSteps: assistantStream.execution_steps }),
        ...(state.pending_model_requests ? { modelRequests: state.pending_model_requests } : {}),
      } : null,
    pendingInteractionCandidates: {
      approval: state.approval_required
        ? {
            ...(state.approval_required.tool_call_id
              ? { toolCallId: state.approval_required.tool_call_id }
              : {}),
            ...(state.approval_required.func_name
              ? { toolName: state.approval_required.func_name }
              : {}),
            ...(state.approval_required.func_args
              ? { arguments: state.approval_required.func_args }
              : {}),
            ...(state.approval_required.kind
              ? { kind: state.approval_required.kind }
              : {}),
            ...(state.approval_required.step_id
              ? { stepId: state.approval_required.step_id }
              : {}),
          }
        : null,
      stateQuestion: scopedQuestion,
      messageQuestion: approvalStepId ? latestPendingQuestion(state.messages, approvalStepId) : history.messageQuestion,
      runtimePlan: runtimeApprovalPlan(state),
      messagePlan: approvalStepId ? latestPendingPlan(state.messages, approvalStepId) : history.messagePlan,
    },
    stateArtifactPaths: state.changed_files ?? [],
    messageArtifactPaths: history.messageArtifactPaths,
    todos: state.agent_todos ?? [],
    todoTurnIds: state.agent_todo_turn_ids,
    goal: state.agent_goal ?? null,
    stateSubtasks: state.pending_subtasks ?? [],
    messageSubtasks: history.messageSubtasks,
    stateBackgroundJobs: state.bg_jobs ?? [],
    messageBackgroundJobs: history.messageBackgroundJobs,
    foregroundShell: state.foreground_shell ?? null,
    usage: {
      sessionTokens: state.session_tokens ?? 0,
      sessionCostUsd: state.session_cost_usd ?? 0,
      inputTokens: state.token_input ?? 0,
      outputTokens: state.token_output ?? 0,
      contextWindow: state.context_window ?? 0,
      exactContextUsed,
      estimatedContextUsed,
    },
    terminalLogs: state.terminal_logs ?? [],
    legacyCommandHistory: state.legacy_shell_history ?? [],
    diagnostics: state.chat_diagnostics ?? [],
    notices: state.runtime_notices ?? [],
    awaitingContinue: Boolean(state.awaiting_continue),
    chatSteerAvailable: state.status === 'running' && state.chat_steer_available === true,
    chatDeliveryPhase: state.status === 'running' && !state.awaiting_continue
      && (state.chat_delivery_phase === 'executing' || state.chat_delivery_phase === 'model'
        || state.chat_delivery_phase === 'tools' || state.chat_delivery_phase === 'settling')
      ? state.chat_delivery_phase : undefined,
    chatSteerTargetTurnId: state.assistant_stream?.turn_id || undefined,
    pendingChatQueue: (state.pending_chat_queue ?? [])
      .filter(item => state.shell_session_status !== 'queued_pool'
        || item.client_message_id !== state.assistant_stream?.turn_id)
      .map((item) => ({
      text: item.text,
      ...(item.source_prompts?.length ? { sourcePrompts: item.source_prompts } : {}),
      clientMessageId: item.client_message_id,
      ...(item.steer ? { steerRequested: true } : {}),
      ...(item.submitted_at ? { submittedAt: item.submitted_at } : {}),
      ...(item.agent_id === undefined ? {} : { agentId: item.agent_id }),
      ...(item.model_id === undefined ? {} : { modelId: item.model_id }),
      ...(item.scenario === undefined ? {} : { scenario: item.scenario }),
      ...(item.continue_from === undefined ? {} : { continueFrom: item.continue_from }),
      ...(item.handoff_summary === undefined ? {} : { handoffSummary: item.handoff_summary }),
      ...(item.task_note_materials?.length ? { taskNoteMaterials: item.task_note_materials } : {}),
    })),
    worktreeIsolation,
    shellSessionStatus: state.shell_session_status ?? '',
    shellPoolBlockerRunIds: state.shell_pool_blocker_run_ids ?? [],
    shellPoolBlockers: (state.shell_pool_blockers ?? []).map((blocker) => ({
      runId: blocker.run_id,
      ...(blocker.title === undefined ? {} : { title: blocker.title }),
      ...(blocker.agent_name === undefined ? {} : { agentName: blocker.agent_name }),
    })),
    shellPoolQueuePosition: state.shell_pool_queue_position ?? 0,
    shellPoolQueueDepth: state.shell_pool_queue_depth ?? 0,
    focusedPtyLaneId: state.focused_lane_id?.trim() || null,
    ptyLanes: state.pty_lanes ?? [],
    dispatchEdges: state.dispatch_edges ?? [],
    dispatchLog: state.dispatch_log ?? [],
    pendingPtyInject: state.pending_pty_inject ?? null,
    pendingHandoffDrafts: state.pending_handoff_drafts ?? [],
  };
}

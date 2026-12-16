import type { DecodedYunbaoBlockSeed, DecodedYunbaoMessage, ToolStep, YunbaoCanonicalRunBlockPayloadMap, YunbaoRunSnapshotInput } from '../types';
import { formatDispatchTime } from './formatTime';
import { pragmaMemberReason, pragmaOutputFailure } from './pragmaOutputFailure';
import type { SkillReadProvenance, YunbaoSkillReference } from '@yunbao/workstation-shared-types';
import type { SubtaskCard } from '../types';
import { confirmedFlowSelection, pragmaInteractionCard, pragmaInteractionReceipt, type PragmaHumanResponse } from './pragmaHumanInteraction';

/**
 * Structural read subset of Core ExecutionView.getMessageHistory, not a new
 * Pragma protocol/schema. The Host validates records with the adopted SDK.
 * No SDK dependency, filesystem access, scheduler or control command in UI.
 */
type NativeStatus = 'queued' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';

function memberStatus(status: NativeStatus): SubtaskCard['status'] {
  return status === 'succeeded' ? 'done' : status === 'interrupted' ? 'stopped' : status;
}

interface NativeContent {
  type: string;
  text?: string;
  thinking?: string;
  redacted?: boolean;
  id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
}
interface NativeUsage {
  measurement: string;
  input: number;
  output: number;
  totalTokens: number;
  cost: { total: number };
}
export interface NativeMessage {
  role: string;
  content?: string | NativeContent[];
  timestamp: number;
  stopReason?: string;
  errorMessage?: string;
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  details?: { skillRead?: SkillReadProvenance };
  display?: boolean;
  summary?: string;
  command?: string;
  output?: string;
  exitCode?: number;
  cancelled?: boolean;
  usage?: NativeUsage;
}
interface NativeRecord {
  sequence: number;
  runId?: string;
  textOrdinalStart?: { assistant: number; thinking: number };
  source?: { parentSessionId?: string; displayName?: string };
  message: NativeMessage;
}
interface NativeAcceptedUser {
  steerTurnId?: string;
  steerExecutionNumber?: number;
  messageId: string;
  text: string;
  time: string;
  attachments?: YunbaoCanonicalRunBlockPayloadMap['user-text']['attachments'];
}
export interface PragmaMissionRead {
  runId: string;
  missionId: string;
  executorKind?: 'expert' | 'team' | 'flow';
  coordinatorName?: string;
  workspacePath?: string;
  recordModelId?: string;
  permissionMode?: NonNullable<YunbaoRunSnapshotInput['runtimeSource']>['permissionMode'];
  commandExecution?: NonNullable<YunbaoRunSnapshotInput['runtimeSource']>['commandExecution'];
  scope: { kind: 'root' } | { kind: 'invocation'; invocationId: string };
  execution: { executionId: string; rootInvocationId: string; status: NativeStatus; lastAppliedSequence: number;
    terminalText?: string; usage?: NativeUsage; updatedAt?: string;
    output?: { type: 'inline'; value: unknown } | { type: 'context'; summary: string;
      contexts: Array<{ namespace: string; id: string; revision: string; sizeBytes: number; mediaType: string }> } } | null;
  invocations: Array<{ invocationId: string; contextId: string; parentInvocationId?: string; executorId?: string;
    agentId?: string; name?: string; model?: string; prompt?: string; createdAt?: string; updatedAt?: string; error?: string;
    status: NativeStatus; terminalText?: string; usage?: NativeUsage }>;
  histories: Array<{ invocationId: string; contextId: string; messages: NativeRecord[] }>;
  skillReferences?: Array<Omit<YunbaoSkillReference, 'executionId'>>;
  /** Original run.cancelled facts, scoped to these invocation histories. */
  cancelledRunIds?: string[];
  /** Tool receipts or explicitly unassigned workspace observations, never quality/existence guarantees. */
  fileChanges?: Array<{ invocationId: string; contextId: string; sequence: number; runId?: string; timestamp: number;
    paths: string[]; provenance?: 'workspace-observation' }>;
  /** Human request accepted by the Mission owner, never a model-injected User. */
  acceptedUser?: NativeAcceptedUser | null;
  /** Genuine PromptRequests; synthetic recovery/unconfirmed steer are excluded by the owner reader. */
  acceptedUsers?: NativeAcceptedUser[];
  interactionReceipts?: Array<{ request: NonNullable<PragmaMissionRead['pendingInteraction']>;
    response: PragmaHumanResponse; sequence: number; time: string }>;
  historyPage?: {
    turns: Array<Pick<PragmaMissionRead, 'execution' | 'invocations' | 'histories' | 'acceptedUsers' | 'interactionReceipts' | 'fileChanges' | 'cancelledRunIds' | 'skillReferences'>>;
    nextBeforeCursor: string | null;
    complete: boolean;
  };
  memberPage?: {
    nextBeforeCursor: string | null;
    complete: boolean;
    replayAnchors: Array<{ contextId: string; runId: string; sequence: number; timestamp: number;
      assistantAfter: number; thinkingAfter: number }>;
  };
  pendingInteraction: NonNullable<YunbaoRunSnapshotInput['runtimeSource']>['pendingInteraction'];
  steerTarget?: NonNullable<YunbaoRunSnapshotInput['runtimeSource']>['steerTarget'];
  issues: Array<{ code: string; message: string }>;
}

function textContent(message: NativeMessage): string {
  if (typeof message.content === 'string') return message.content;
  return (message.content ?? []).filter(content => content.type === 'text').map(content => content.text ?? '').join('\n');
}

// Adapted from fixed Pragma mission-chat-projection-common.ts. Native kind
// ordinals, not the durable journal sequence, own a live -> sealed text block.
export function pragmaSourceTurnId(read: PragmaMissionRead, invocationId: string, contextId: string, runId = ''): string {
  return JSON.stringify([read.execution!.executionId, invocationId, contextId, runId]);
}

function skillReferencesForRead(read: PragmaMissionRead): YunbaoSkillReference[] {
  if (!read.execution) return [];
  const actual = read.histories.flatMap(history => history.messages.flatMap(record => {
    const message = record.message, skillRead = message.details?.skillRead;
    if (message.role !== 'toolResult' || message.toolName !== 'read_skill' || message.isError
      || !message.toolCallId || !skillRead?.nativeRevision || skillRead.source !== 'registered_skill_file') return [];
    return [{ invocationId: history.invocationId, contextId: history.contextId, sequence: record.sequence,
      toolCallId: message.toolCallId, skillRead }];
  }));
  return [...new Map([...(read.skillReferences ?? []), ...actual]
    .map(ref => [JSON.stringify([ref.invocationId, ref.sequence]), { ...ref, executionId: read.execution!.executionId }])).values()];
}

export function pragmaTextBlockId(read: PragmaMissionRead, invocationId: string, contextId: string,
  runId: string, kind: 'assistant' | 'thinking', ordinal: number): string {
  return `pragma-message:${JSON.stringify([read.missionId, read.execution!.executionId, invocationId, contextId, runId, kind, ordinal])}`;
}

/** Existing Tool semantics envelope; the native result body stays verbatim. */
export function pragmaToolDetail(input: unknown, body: string, isError = false): string {
  return `${JSON.stringify(input ?? {})}\n\n── ${isError ? 'error' : 'result'} ──\n${body}`;
}

/** Stateless native history decoder; the existing reducer owns presentation. */
function decodePragmaExecution(read: PragmaMissionRead): YunbaoRunSnapshotInput {
  const execution = read.execution;
  const memberNames = Object.fromEntries(read.invocations.flatMap(item =>
    item.agentId && item.name && item.invocationId !== execution?.rootInvocationId
      ? [[item.invocationId, item.name]] : []));
  const invocationId = read.scope.kind === 'root' ? execution?.rootInvocationId : read.scope.invocationId;
  const invocation = read.invocations.find(item => item.invocationId === invocationId);
  if (execution && !invocation) throw new Error(`Pragma Invocation not found: ${invocationId}`);
  const records = read.histories.filter(history => history.invocationId === invocationId)
    .flatMap(history => history.messages.map(record => ({ history, record })))
    .filter(({ record }) => !(read.scope.kind === 'root' && record.source?.parentSessionId !== undefined)
      // Core user messages are model input, possibly including injected
      // Context. Main chat must obtain accepted User entries from its owner.
      && !(read.scope.kind === 'root' && record.message.role === 'user')
      && !(record.message.role === 'custom' && record.message.display === false))
    .sort((left, right) => left.record.sequence - right.record.sequence);
  // Core accumulates native tool events per run; a resumed run may reuse an ID.
  const toolResults = new Map(records.filter(({ record }) => record.message.role === 'toolResult')
    .map(({ history, record }) => [JSON.stringify([history.contextId, record.runId ?? '', record.message.toolCallId]), record.message]));
  const terminalText = read.scope.kind === 'root' ? execution?.terminalText : invocation?.terminalText;
  const finalSequence = invocation?.status === 'succeeded' && terminalText !== undefined
    ? records.findLast(({ record }) => record.message.role === 'assistant' && record.message.stopReason === 'stop'
      && textContent(record.message) === terminalText)?.record.sequence
    : undefined;
  const messages: DecodedYunbaoMessage[] = [];
  const ordinals = new Map<string, number>();
  const users = read.scope.kind === 'root' ? (read.acceptedUsers ?? (read.acceptedUser ? [read.acceptedUser] : [])) : [];
  const userMessage = (user: typeof users[number]): DecodedYunbaoMessage => {
    return { messageId: user.messageId, ...(user.steerTurnId ? { steerTurnId: user.steerTurnId, steerExecutionNumber: user.steerExecutionNumber } : {}), sourceTurnId: `pragma-user:${read.missionId}:${user.messageId}`,
      origin: 'user', lifecycle: 'sealed', actorName: 'User', transportText: user.text, time: formatDispatchTime(user.time),
      blocks: [{ blockId: `pragma-user:${read.missionId}:${user.messageId}:text`, kind: 'user-text',
        payload: { text: user.text, ...(user.attachments ? { attachments: user.attachments } : {}) }, source: 'canonical', seq: 0 }] };
  };
  const pendingUsers = [...users].sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  // Initial enqueue is accepted before its execution. Followups keep their
  // original request time between sealed messages, not at the top of every read.
  if (pendingUsers.length) {
    const user = pendingUsers.shift()!;
    messages.push(userMessage(user));
  }
  const pendingHumanMessages = [
    ...pendingUsers.map(user => ({ time: user.time, message: userMessage(user) })),
    ...(read.scope.kind === 'root' ? read.interactionReceipts ?? [] : []).map(receipt => {
      if (receipt.request.missionId !== read.missionId || receipt.request.executionId !== execution?.executionId) {
        throw new Error('原人工回执不属于当前任务执行，未借用其他任务的回答。');
      }
      const messageId = `pragma-human:${JSON.stringify([read.missionId, receipt.request.executionId, receipt.request.interactionId])}`;
      const message: DecodedYunbaoMessage = { messageId, sourceTurnId: messageId, origin: 'assistant',
        lifecycle: 'sealed', actorName: '', transportText: '', time: formatDispatchTime(receipt.time),
        // Mission sequence is not a Core history cursor. Keep its own evidence
        // identity and route through the existing interaction-receipt owner.
        blocks: [{ blockId: messageId, kind: 'interaction-receipt', source: 'canonical', seq: receipt.sequence,
          payload: pragmaInteractionReceipt(receipt.request, receipt.response, read.runId) }] };
      return { time: receipt.time, message };
    }),
    ...(read.fileChanges ?? []).map(change => {
      const messageId = `pragma-files:${JSON.stringify([read.missionId, execution!.executionId, change.invocationId, change.sequence])}`;
      const time = new Date(change.timestamp).toISOString();
      const message: DecodedYunbaoMessage = { messageId, sourceTurnId: messageId, origin: 'assistant',
        lifecycle: 'sealed', actorName: '', transportText: '', time: formatDispatchTime(time),
        sourceRef: { runtime: 'pragma', missionId: read.missionId, executionId: execution!.executionId,
          invocationId: change.invocationId, contextId: change.contextId, sequence: change.sequence,
          ...(change.runId ? { sourceRunId: change.runId } : {}) },
        blocks: [{ blockId: messageId, kind: 'artifact-ref', payload: { paths: change.paths,
          ...(change.provenance ? { provenance: change.provenance } : {}) }, source: 'canonical', seq: change.sequence }] };
      return { time, message };
    }),
  ].sort((a, b) => Date.parse(a.time) - Date.parse(b.time));

  for (const { history, record } of records) {
    const message = record.message;
    while (pendingHumanMessages.length && Date.parse(pendingHumanMessages[0].time) <= message.timestamp) {
      messages.push(pendingHumanMessages.shift()!.message);
    }
    const messageId = `pragma:${JSON.stringify([read.missionId, execution!.executionId, history.invocationId, history.contextId, record.sequence])}`;
    const sourceTurnId = pragmaSourceTurnId(read, history.invocationId, history.contextId, record.runId);
    if (record.textOrdinalStart) for (const kind of ['assistant', 'thinking'] as const) {
      ordinals.set(JSON.stringify([sourceTurnId, kind]), record.textOrdinalStart[kind]);
    }
    else if (read.memberPage && record.runId !== undefined && message.role === 'assistant') {
      // A raw append has no adapter annotation. The latest page may contain
      // only custom/input records, so seed from its original earlier anchor.
      const anchor = read.memberPage.replayAnchors.findLast(item => item.contextId === history.contextId
        && item.runId === record.runId && item.sequence < record.sequence);
      if (anchor) for (const kind of ['assistant', 'thinking'] as const) {
        const key = JSON.stringify([sourceTurnId, kind]);
        ordinals.set(key, Math.max(ordinals.get(key) ?? 0, kind === 'assistant' ? anchor.assistantAfter : anchor.thinkingAfter));
      }
    }
    const blocks: DecodedYunbaoBlockSeed[] = [];
    const add = (seed: DecodedYunbaoBlockSeed) => blocks.push({ ...seed,
      blockId: seed.blockId || `${messageId}:${blocks.length}`, seq: record.sequence, source: 'canonical' });
    const textId = (kind: 'assistant' | 'thinking') => {
      if (record.runId === undefined) return '';
      const key = JSON.stringify([sourceTurnId, kind]);
      const ordinal = ordinals.get(key) ?? 0;
      ordinals.set(key, ordinal + 1);
      return pragmaTextBlockId(read, history.invocationId, history.contextId, record.runId, kind, ordinal);
    };
    const text = textContent(message);
    let origin: DecodedYunbaoMessage['origin'] = 'assistant';
    let lifecycle: DecodedYunbaoMessage['lifecycle'] = 'sealed';
    switch (message.role) {
      case 'user':
        // A member's input belongs to its read-only process, not to the human.
        origin = 'system';
        if (text) add({ blockId: '', kind: 'system', payload: { text }, source: 'canonical' });
        break;
      case 'assistant': {
        const content = typeof message.content === 'string' ? [] : message.content ?? [];
        for (const item of content) {
          if (item.type === 'thinking' && !item.redacted && item.thinking) {
            add({ blockId: textId('thinking'), kind: 'thinking', payload: { text: item.thinking }, source: 'canonical' });
          } else if (item.type === 'text' && item.text) {
            add({ blockId: textId('assistant'), kind: record.sequence === finalSequence ? 'answer' : 'narration',
              payload: { text: item.text }, source: 'canonical' });
          } else if (item.type === 'toolCall') {
            const result = toolResults.get(JSON.stringify([history.contextId, record.runId ?? '', item.id]));
            const cancelled = ['interrupted', 'cancelled'].includes(invocation!.status)
              || Boolean(record.runId && read.cancelledRunIds?.includes(record.runId));
            const detail = result ? textContent(result) : undefined;
            if (!result && cancelled && item.name === 'run_command') {
              add({ blockId: '', kind: 'error', payload: { code: 'PRAGMA_COMMAND_RESULT_UNKNOWN',
                message: '任务已取消，命令执行结果未完整记录；可能已修改文件或外部资源，请核对后继续，未自动重新执行。' }, source: 'canonical' });
            }
            if (!result && !cancelled && ['succeeded', 'failed'].includes(invocation!.status)) {
              add({ blockId: '', kind: 'error', payload: { code: 'PRAGMA_TOOL_RESULT_MISSING',
                message: `${item.name} 未保留工具结果，不能确认已经执行。` }, source: 'canonical' });
              continue;
            }
            const tool: ToolStep = {
              id: `${sourceTurnId}:tool:${item.id}`, tool: item.name!,
              kind: item.name === 'read_skill' ? 'read' : 'other', title: item.name!,
              status: result ? (result.isError ? 'failed' : 'completed') : (cancelled ? 'cancelled' : 'running'),
              arguments: item.arguments,
              ...(['wait_experts', 'spawn_expert', 'continue_expert'].includes(item.name!) ? { memberNames } : {}),
              ...(result?.details?.skillRead && !result.isError ? { skillRead: result.details.skillRead } : {}),
              ...(detail === undefined ? {} : { detail: pragmaToolDetail(item.arguments, detail, result!.isError), result: { status: 'complete', characters: detail.length,
                retainedCharacters: detail.length, turnId: sourceTurnId, storage: 'inline' } }),
            };
            add({ blockId: `${tool.id}:block`, kind: 'tool', payload: tool, source: 'canonical',
              lifecycle: tool.status === 'running' ? 'started' : tool.status === 'failed' ? 'failed'
                : tool.status === 'cancelled' ? 'cancelled' : 'sealed' });
          }
        }
        if (message.stopReason === 'length' || message.stopReason === 'error') {
          lifecycle = 'failed';
          add({ blockId: '', kind: 'error', payload: { code: message.stopReason,
            message: message.errorMessage ?? (message.stopReason === 'length' ? '模型输出截断，不能作为完整结果。' : '模型请求失败。') }, source: 'canonical' });
        } else if (message.stopReason === 'aborted') lifecycle = 'cancelled';
        break;
      }
      case 'toolResult':
        // Keep its exact source envelope, but update the original call rather
        // than rendering a second tool card or treating output as final prose.
        break;
      case 'compactionSummary':
      case 'branchSummary':
        origin = 'compaction';
        if (message.summary) add({ blockId: '', kind: 'compaction', payload: { text: message.summary }, source: 'canonical' });
        break;
      case 'bashExecution':
        add({ blockId: '', kind: 'tool', payload: { id: messageId, kind: 'execute', tool: 'bash',
          arguments: { command: message.command },
          title: message.command!, status: message.cancelled ? 'cancelled'
            : (message.exitCode === undefined || message.exitCode === 0 ? 'completed' : 'failed'),
          ...(message.output === undefined ? {} : { detail: pragmaToolDetail({ command: message.command }, message.output,
            message.exitCode !== undefined && message.exitCode !== 0), result: { status: 'complete',
            characters: message.output.length, retainedCharacters: message.output.length, turnId: sourceTurnId, storage: 'inline' } }) }, source: 'canonical' });
        break;
      case 'custom':
        origin = 'system';
        if (text) add({ blockId: '', kind: 'system', payload: { text }, source: 'canonical' });
        break;
      default:
        throw new Error(`Unsupported Pragma message role: ${message.role}`);
    }
    messages.push({ messageId, sourceTurnId, origin, lifecycle, blocks,
      actorName: record.source?.displayName ?? '',
      transportText: '', time: formatDispatchTime(new Date(message.timestamp).toISOString()),
      sourceRef: { runtime: 'pragma', missionId: read.missionId, executionId: execution!.executionId,
        invocationId: history.invocationId, contextId: history.contextId, sequence: record.sequence,
        ...(record.runId ? { sourceRunId: record.runId } : {}) },
    });
  }
  messages.push(...pendingHumanMessages.map(item => item.message));
  // Validation can fail before the Runtime appends an assistant history item.
  // Its original invocation error retains the attempted output. Surface that
  // failure after cold reads as well; never manufacture a successful answer.
  if (read.executorKind !== 'flow' && execution && invocation?.status === 'failed' && invocation.error
    && !messages.some(message => message.blocks.some(block => block.kind === 'error' && block.payload.message === invocation.error))) {
    const failure = pragmaOutputFailure(invocation.error);
    const messageId = `pragma-expert-error:${JSON.stringify([read.missionId, execution.executionId, invocation.invocationId])}`;
    messages.push({ messageId, sourceTurnId: messageId, origin: 'assistant', actorName: '', transportText: '', lifecycle: 'failed',
      time: formatDispatchTime(invocation.updatedAt ?? execution.updatedAt ?? ''),
      sourceRef: { runtime: 'pragma', missionId: read.missionId, executionId: execution.executionId,
        invocationId: invocation.invocationId, contextId: invocation.contextId, sequence: execution.lastAppliedSequence },
      blocks: [{ blockId: messageId, seq: execution.lastAppliedSequence, kind: 'error',
        payload: { code: 'PRAGMA_EXPERT_FAILED', message: invocation.error,
          ...(failure ? { summary: failure.summary } : {}) }, source: 'canonical' }] });
  }
  // Flow root output is an Execution value, not an ExpertSession assistant
  // message. Keep the existing answer/error renderer and exact source identity.
  if (read.executorKind === 'flow' && read.scope.kind === 'root' && execution && invocation) {
    let block: DecodedYunbaoBlockSeed | undefined;
    const json = (value: unknown): string => {
      const text = JSON.stringify(value, null, 2);
      const fence = '`'.repeat(Math.max(3, ...Array.from(text.matchAll(/`+/g), match => match[0].length + 1)));
      return `${fence}json\n${text}\n${fence}`;
    };
    const output = execution.output;
    if (execution.status === 'succeeded' && output && (output.type !== 'inline' || output.value !== undefined)) {
      const last = read.invocations.at(-1);
      const receipt = read.interactionReceipts?.at(-1);
      const choice = output.type === 'inline' && last?.status === 'succeeded'
        && last.parentInvocationId === execution.rootInvocationId
        && receipt?.request.origin?.invocationId === last.invocationId
        ? confirmedFlowSelection(receipt.request, receipt.response, output.value) : undefined;
      const text = output.type === 'inline'
        ? typeof output.value === 'string' ? output.value : choice ?? json(output.value)
        : `${output.summary}\n\n上下文引用（未读取正文）\n\n${json(output.contexts)}`;
      block = { blockId: '', kind: 'answer', payload: { text }, source: 'canonical' };
    } else if (execution.status === 'failed' && invocation.error) {
      block = { blockId: '', kind: 'error', payload: { code: 'PRAGMA_FLOW_FAILED', message: invocation.error }, source: 'canonical' };
    }
    if (block) {
      const messageId = `pragma-flow-result:${JSON.stringify([read.missionId, execution.executionId])}`;
      messages.push({ messageId, sourceTurnId: messageId, origin: 'assistant', actorName: '', transportText: '',
        lifecycle: execution.status === 'failed' ? 'failed' : 'sealed',
        time: formatDispatchTime(execution.updatedAt ?? ''),
        sourceRef: { runtime: 'pragma', missionId: read.missionId, executionId: execution.executionId,
          invocationId: invocation.invocationId, contextId: invocation.contextId, sequence: execution.lastAppliedSequence },
        blocks: [{ ...block, blockId: messageId, seq: execution.lastAppliedSequence }] });
    }
  }
  const status = read.scope.kind === 'root' ? execution?.status : invocation?.status;
  const usage = read.scope.kind === 'root' ? execution?.usage : invocation?.usage;
  const measured = usage && usage.measurement !== 'unknown' ? usage : null;
  const interaction = execution && ['running', 'waiting'].includes(execution.status) && read.scope.kind === 'root'
    ? read.pendingInteraction : null;
  if (interaction && (interaction.missionId !== read.missionId || interaction.executionId !== execution!.executionId)) {
    throw new Error('原人工请求不属于当前任务执行，未开放回应。');
  }
  return {
    runId: read.runId,
    runtimeSource: { runtime: 'pragma', missionId: read.missionId, scope: read.scope, historyScope: 'current-execution',
      ...(read.scope.kind === 'invocation' && invocation ? { memberStatus: memberStatus(invocation.status) } : {}),
      skillReferences: skillReferencesForRead(read),
      acceptedDocuments: execution ? users.flatMap(user => (user.attachments ?? []).flatMap(file =>
        file.kind === 'file' ? [{ executionId: execution.executionId, messageId: user.messageId, path: file.path }] : [])) : [],
      ...(read.executorKind ? { executorKind: read.executorKind } : {}),
      ...(read.coordinatorName ? { coordinatorName: read.coordinatorName } : {}),
      ...(read.workspacePath ? { workspacePath: read.workspacePath } : {}),
      ...(read.recordModelId ? { recordModelId: read.recordModelId } : {}),
      ...(read.permissionMode ? { permissionMode: read.permissionMode } : {}),
      ...(read.commandExecution ? { commandExecution: read.commandExecution } : {}),
      ...(execution ? { executionId: execution.executionId, executionStatus: execution.status,
        rootInvocationId: execution.rootInvocationId } : {}),
      pendingInteraction: interaction,
      ...(execution && read.steerTarget && read.scope.kind === 'root' && !interaction
        && read.steerTarget.executionId === execution.executionId
        && ['running', 'waiting'].includes(execution.status) ? { steerTarget: read.steerTarget } : {}) },
    status: status === 'succeeded' ? 'passed' : status === 'failed' ? 'failed'
      : interaction || (status === 'waiting' && read.pendingInteraction) ? 'awaiting_human'
      : status === 'cancelled' || status === 'interrupted' ? 'idle' : 'running',
    coordination: { workflowId: '', activeNodeId: '', activeAgentName: records.findLast(({ record }) => record.source?.displayName)?.record.source?.displayName ?? '',
      currentInstruction: '', refineAgentId: '' },
    messages, activeTurn: null, executionProgress: null,
    // The same Dock question owner; only an exact-target native response may act.
    pendingInteractionCandidates: { approval: null, stateQuestion: interaction ? pragmaInteractionCard(interaction, read.runId) : null,
      messageQuestion: null, runtimePlan: null, messagePlan: null },
    stateArtifactPaths: [], messageArtifactPaths: (read.fileChanges ?? [])
      .filter(change => change.provenance !== 'workspace-observation').flatMap(change => change.paths), todos: [], goal: null,
    stateSubtasks: execution && read.scope.kind === 'root' ? read.invocations
      .filter(item => item.agentId && item.invocationId !== execution.rootInvocationId)
      .map((item): SubtaskCard => ({
        id: `pragma-member:${JSON.stringify([read.missionId, execution.executionId, item.invocationId])}`,
        memberTarget: { runId: read.runId, executionId: execution.executionId, invocationId: item.invocationId },
        runInBackground: true, type: 'implement', title: item.name ?? item.executorId ?? item.invocationId,
        goal: item.prompt, model: item.model, summary: item.terminalText,
        error: pragmaMemberReason(item.status, item.error),
        createdAt: item.createdAt,
        ...(['succeeded', 'failed', 'interrupted', 'cancelled'].includes(item.status) ? { completedAt: item.updatedAt } : {}),
        status: memberStatus(item.status),
      })) : [],
    messageSubtasks: [], stateBackgroundJobs: [], messageBackgroundJobs: [], foregroundShell: null,
    usage: { sessionTokens: measured?.totalTokens ?? 0, sessionCostUsd: measured?.cost.total ?? 0,
      inputTokens: measured?.input ?? 0, outputTokens: measured?.output ?? 0,
      exactContextUsed: 0, estimatedContextUsed: 0, contextWindow: 0 },
    terminalLogs: [], legacyCommandHistory: [],
    diagnostics: [], notices: read.issues.map(issue => ({ id: `pragma:${issue.code}`, severity: 'warning',
      title: '任务读取不完整', message: issue.message, details: [{ label: '错误码', value: issue.code }] })),
    awaitingContinue: status === 'interrupted', chatSteerAvailable: false, pendingChatQueue: [], worktreeIsolation: null,
    shellSessionStatus: '', shellPoolBlockerRunIds: [], shellPoolBlockers: [], shellPoolQueuePosition: 0, shellPoolQueueDepth: 0,
    focusedPtyLaneId: null, ptyLanes: [], dispatchEdges: [], dispatchLog: [], pendingPtyInject: null, pendingHandoffDrafts: [],
  };
}

/** Reuse the same native decoder for older root executions, retaining the
 * current execution's status/control/live facts and the sole reducer. */
export function decodePragmaRuntime(read: PragmaMissionRead): YunbaoRunSnapshotInput {
  const current = decodePragmaExecution(read);
  if (read.scope.kind === 'invocation' && read.memberPage) return { ...current, runtimeSource: { ...current.runtimeSource!,
    historyScope: 'invocation', history: { nextBeforeCursor: read.memberPage.nextBeforeCursor,
      complete: read.memberPage.complete, loadedExecutions: 1 } } };
  if (read.scope.kind !== 'root' || !read.historyPage) return current;
  const older = read.historyPage.turns.filter(turn => turn.execution?.executionId !== read.execution?.executionId)
    .map(turn => decodePragmaExecution({ ...read, ...turn, acceptedUser: null, acceptedUsers: turn.acceptedUsers,
      historyPage: undefined, fileChanges: turn.fileChanges,
      cancelledRunIds: turn.cancelledRunIds, skillReferences: turn.skillReferences,
      interactionReceipts: turn.interactionReceipts ?? [], pendingInteraction: null, issues: [] }));
  return { ...current, messages: [...older.flatMap(turn => turn.messages), ...current.messages],
    messageArtifactPaths: [...older.flatMap(turn => turn.messageArtifactPaths), ...current.messageArtifactPaths], runtimeSource: { ...current.runtimeSource!,
    skillReferences: [...older.flatMap(turn => turn.runtimeSource?.skillReferences ?? []), ...(current.runtimeSource?.skillReferences ?? [])],
    acceptedDocuments: [...older, current].flatMap(turn => turn.runtimeSource?.acceptedDocuments ?? []),
    historyScope: 'session-executions', history: { nextBeforeCursor: read.historyPage.nextBeforeCursor,
      complete: read.historyPage.complete, loadedExecutions: read.historyPage.turns.length } } };
}

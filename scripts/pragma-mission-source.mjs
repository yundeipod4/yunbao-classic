/**
 * Read-only composition over the adopted SDK's Mission query and
 * ExecutionView. No file format reader, cache, timer, queue or repair writes.
 * The Host supplies its existing original ports, not another Runtime.
 */
/** Internal explicit-send preparation, using original stores only. Called
 * again inside the native command consumer's owner fence before Runtime work.
 * No model, lease acquisition, new Mission or checkpoint recovery here. */
async function readOriginalResumeBinding({ missionId, expectedWorkspacePath,
  readMissionSnapshot, findMissionPinnedBinding, requireReleasedOwner = false }, reject) {
  const snapshot = await readMissionSnapshot({ missionId });
  const pin = findMissionPinnedBinding(snapshot.events);
  const binding = snapshot.events.find(event => event.type === 'yunbao.resources.bound')?.data;
  const kind = binding?.executorKind ?? 'team';
  const originalExecutor = binding?.project
    ? pin?.executor?.source === 'project' && pin.executor.ref.kind === kind
      && `${kind}:${pin.executor.ref.id}` === binding.project.ref
      && pin.executor.project?.projectId === binding.project.projectId
      && pin.executor.project?.revision === binding.project.revision
    : pin?.executor?.source === 'built_in' && (kind === 'team'
      || (kind === 'expert' && binding.builtin === 'authoring'
        && pin.executor.ref.kind === 'expert' && pin.executor.ref.id === '0000000000pragma'));
  if (!['team', 'expert', 'flow'].includes(kind) || pin?.command !== `${kind}.run` || !originalExecutor
    || !['read_only', 'auto_edit'].includes(binding?.permissionMode) || binding.workspace?.workspace_path !== expectedWorkspacePath
    || pin.workspace.canonicalPath !== expectedWorkspacePath) {
    throw reject('原任务的专家配置、执行者或工作区不完整；未创建替代任务。');
  }
  if (requireReleasedOwner && snapshot.snapshot.lease && Date.parse(snapshot.snapshot.lease.expiresAt) > Date.now()) {
    throw reject('上一轮宿主仍在收尾；请稍后重新读取，未接管活动执行。');
  }
  return { binding, pin };
}

export async function readPragmaContinuation(options) {
  const { missionId, executionId, readSession, listPrompts, openExecutionView } = options;
  const reject = message => Object.assign(new Error(message), { code: 'PRAGMA_CONTINUE_TARGET_CHANGED', status: 409 });
  const original = await readOriginalResumeBinding(options, reject);
  if (original.binding.executorKind === 'flow') {
    throw reject('Flow 不支持追加专家会话轮次；请回应原检查点，或按流程输入另建任务。');
  }
  const [session, prompts] = await Promise.all([readSession(missionId), listPrompts(missionId)]);
  if (!session || session.status === 'closed' || session.activeExecutionId
    || session.executionIds.at(-1) !== executionId || prompts.some(prompt => ['queued', 'running'].includes(prompt.status))) {
    throw reject('原任务仍在运行、待答、排队或目标已变化；请重新读取，未自动恢复。');
  }
  const execution = await openExecutionView(executionId).getState();
  if (!['succeeded', 'failed', 'cancelled', 'interrupted'].includes(execution.status)) {
    throw reject('原执行尚未结束；继续与活动补充、人工回应分开处理。');
  }
  return original;
}

/** Explicit response preparation is distinct from sending a new prompt. The
 * original queued checkpoint, Execution and pending Interaction must agree. */
export async function readPragmaHumanResponse(options) {
  const { missionId, executionId, interactionId, readSession, listPrompts, openExecutionView, readPendingInteraction } = options;
  const reject = message => Object.assign(new Error(message), { code: 'PRAGMA_RESPONSE_TARGET_CHANGED', status: 409 });
  const original = await readOriginalResumeBinding(options, reject);
  if (original.binding.executorKind === 'flow') {
    // Original Local Host starts and recovers Flow directly by Mission ID;
    // there is no ExpertSession or synthetic checkpoint prompt to inspect.
    if (executionId !== missionId) throw reject('Flow 回应必须属于原 Mission 的 Execution；未恢复其他执行。');
  } else {
    const [session, prompts] = await Promise.all([readSession(missionId), listPrompts(missionId)]);
    if (!session || session.status === 'closed' || session.activeExecutionId || session.executionIds.at(-1) !== executionId
      || prompts.some(prompt => prompt.status === 'running')
      || !prompts.some(prompt => prompt.executionId === executionId && prompt.mode === 'enqueue'
        && prompt.purpose === 'human_checkpoint_recovery' && prompt.status === 'queued')) {
      throw reject('原问题不处于已保存的待答检查点；未创建新轮次或恢复其他执行。');
    }
  }
  const execution = await openExecutionView(executionId).getState();
  const pending = execution.status === 'waiting' ? await readPendingInteraction(executionId) : undefined;
  if (pending?.missionId !== missionId || pending?.executionId !== executionId || pending?.interactionId !== interactionId) {
    throw reject('原问题已结束或目标变化；请重新读取，未回答其他问题。');
  }
  return original;
}

/** One explicit original approval read, including resolved historical requests.
 * The client selects an interaction, not an arbitrary candidate or latest role. */
export async function readPragmaPreparedDefinition({ missionId, executionId, interactionId,
  ref, offset, limitChars, expectedWorkspacePath, readMissionSnapshot, readPreparedDefinition }) {
  const { events } = await readMissionSnapshot({ missionId });
  const binding = events.find(event => event.type === 'yunbao.resources.bound')?.data;
  const original = events.find(event => event.type === 'human.interaction.requested'
    && event.data.missionId === missionId && event.data.executionId === executionId
    && event.data.interactionId === interactionId)?.data.interaction;
  if (binding?.builtin !== 'authoring' || binding.workspace?.workspace_path !== expectedWorkspacePath
    || original?.kind !== 'approval' || original.data?.toolName !== 'commit_dsl_changes') {
    throw Object.assign(new Error('无法匹配原保存确认请求；未读取其他任务或当前目录配置。'), {
      code: 'PRAGMA_REVIEW_TARGET_INVALID', status: 409,
    });
  }
  return await readPreparedDefinition({ missionId, changeSetId: original.data.input?.changeSetId, ref, offset, limitChars });
}

/** Lightweight original read coordinates, including members behind a root summary.
 * No quoted model text, current catalog lookup or failed tool result is evidence. */
export function skillReferenceReceipts(histories) {
  return histories.flatMap(history => history.messages.flatMap(record => {
    const message = record.message, read = message.details?.skillRead;
    if (message.role !== 'toolResult' || message.toolName !== 'read_skill' || message.isError
      || read?.source !== 'registered_skill_file' || !read.nativeRevision
      || typeof read.key !== 'string' || typeof read.path !== 'string' || !message.toolCallId) return [];
    return [{ invocationId: history.invocationId, contextId: history.contextId, sequence: record.sequence,
      toolCallId: message.toolCallId, skillRead: read }];
  }));
}

/** Select a real member receipt before the native immutable capability reader.
 * Reuse the existing Mission/Execution membership checks; the client selects
 * neither a package revision nor a filesystem path. */
export async function readPragmaSkillSource({ target, readSkillFile, ...ports }) {
  const source = await readPragmaTaskSource({ ...ports, executionId: target.executionId,
    scope: { kind: 'invocation', invocationId: target.invocationId }, pageLimit: 1 });
  const receipt = source.skillReferences.find(item => item.sequence === target.sequence);
  const reject = message => Object.assign(new Error(message), { code: 'PRAGMA_SKILL_SOURCE_UNAVAILABLE', status: 404 });
  if (!receipt) throw reject('此读取未保留可回查的方法来源；未改读当前工作区或同名 Skill。');
  const { events } = await ports.readMissionSnapshot({ missionId: source.missionId });
  const binding = events.find(event => event.type === 'yunbao.resources.bound')?.data;
  const caller = source.invocations.find(item => item.invocationId === receipt.invocationId);
  const participants = [...(binding?.coordinator ? [binding.coordinator] : []), ...(binding?.members ?? [])];
  const member = participants.find(item => (binding.project ? item.role.pragmaResourceId : item.role.id) === caller?.executorId);
  const skill = member?.skills.find(item => item.key === receipt.skillRead.key);
  const pin = skill?.nativeRevision, readPin = receipt.skillRead.nativeRevision;
  if (!pin || pin.capabilityId !== readPin.capabilityId || pin.revision !== readPin.revision || pin.contentHash !== readPin.contentHash) {
    throw reject('实际读取与原任务接受的方法修订不一致；未替换来源。');
  }
  const path = receipt.skillRead.relativePath ?? 'SKILL.md';
  const file = await readSkillFile({ skill, path });
  if (typeof file.content !== 'string') throw reject('原方法文件不能作为文本预览。');
  return { name: path, content: file.content, key: skill.key, nativeRevision: pin };
}

export async function readPragmaMissionSource({ runId, missionId, scope = { kind: 'root' }, executionId,
  queryMission, openExecutionView, redact, expectedWorkspacePath, readMissionSnapshot,
  readSession, listPrompts, listSessionEvents, parsePromptInput, readPendingInteraction, readAuthoringReview, resolveSteerTarget, beforeCursor, pageLimit = 5 }) {
  if (scope.kind !== 'root' && scope.kind !== 'invocation') {
    throw new Error(`Unsupported Pragma read scope: ${scope.kind}`);
  }
  const invalid = (code, message) => Object.assign(new Error(message), { code, status: 400 });
  if (scope.kind === 'invocation'
    ? typeof executionId !== 'string' || !executionId.trim()
      || typeof scope.invocationId !== 'string' || !scope.invocationId.trim()
    : executionId !== undefined) {
    throw invalid('PRAGMA_MEMBER_TARGET_INVALID', 'Member reads require an exact Execution and Invocation; root reads cannot override Execution identity.');
  }
  if (!Number.isInteger(pageLimit) || pageLimit < 1 || pageLimit > 20) {
    throw invalid('PRAGMA_HISTORY_LIMIT_INVALID', 'History page limit must be an integer between 1 and 20.');
  }
  let memberBefore;
  if (beforeCursor !== undefined && scope.kind === 'invocation') {
    let cursor;
    try { cursor = JSON.parse(beforeCursor); }
    catch { throw invalid('PRAGMA_HISTORY_CURSOR_INVALID', 'The member history cursor is invalid.'); }
    if (Array.isArray(cursor) && cursor.length === 2) {
      throw invalid('PRAGMA_HISTORY_SCOPE_INVALID', 'Member processes cannot expand to Mission history.');
    }
    if (!Array.isArray(cursor) || cursor.length !== 4 || cursor[0] !== missionId
      || cursor[1] !== executionId || cursor[2] !== scope.invocationId || !Number.isSafeInteger(cursor[3]) || cursor[3] < 1) {
      throw invalid('PRAGMA_HISTORY_CURSOR_INVALID', 'The member history cursor does not belong to this exact call.');
    }
    memberBefore = cursor[3];
  }
  const summary = await queryMission({ missionId, view: 'summary', limit: 1 });
  // Summary's executor comes from the original mission.created event, not a
  // client type switch. A member read needs no root journal or user content.
  const isFlow = summary.executor?.kind === 'flow';
  if (isFlow && summary.execution && summary.execution.id !== missionId) {
    throw Object.assign(new Error('The original Flow Execution does not match its Mission identity.'), {
      code: 'RUN_RUNTIME_MISMATCH', status: 409,
    });
  }
  if (isFlow && scope.kind === 'root' && beforeCursor !== undefined) {
    throw invalid('PRAGMA_HISTORY_CURSOR_INVALID', 'Flow has one original Execution, not an ExpertSession history cursor.');
  }
  if (expectedWorkspacePath !== undefined && summary.workspace?.canonicalPath !== expectedWorkspacePath) {
    throw Object.assign(new Error('The original Mission workspace does not match its saved product task.'), {
      code: 'RUN_RUNTIME_MISMATCH', status: 409,
    });
  }
  const result = { runId, missionId, scope,
    ...(summary.executor ? { executorKind: summary.executor.kind } : {}),
    ...(summary.workspace ? { workspacePath: summary.workspace.canonicalPath } : {}),
    execution: null, invocations: [], histories: [], acceptedUser: null, pendingInteraction: null, issues: [] };
  const receipts = [];
  const interactionOrigins = new Map();
  const withInteractionOrigin = envelope => {
    const origin = interactionOrigins.get(JSON.stringify([envelope.executionId, envelope.interactionId]));
    return origin ? { ...envelope, origin } : envelope;
  };
  let boundParticipants = [];
  let boundProject = false;
  let boundFlow = false;
  const session = !isFlow && readSession ? await readSession(missionId) : undefined;
  // Only a started root owns a current Execution. A new accepted prompt must
  // not borrow an earlier turn's state. Native sends advance the Session even
  // without a second Mission run.started anchor.
  const currentId = scope.kind === 'root' && summary.execution
    ? session?.activeExecutionId ?? session?.executionIds.at(-1) ?? summary.execution.id
    : undefined;
  // Read state before its receipts. If an approval settles during this read,
  // a terminal state must not be paired with the pre-approval Mission journal.
  const currentView = currentId === undefined ? undefined : openExecutionView(currentId);
  const currentState = await currentView?.getState();
  const snapshot = scope.kind === 'root' && readMissionSnapshot ? await readMissionSnapshot({ missionId }) : undefined;
  const authoring = snapshot?.events.find(event => event.type === 'yunbao.resources.bound')?.data?.builtin === 'authoring';
  const withAuthoringReview = async envelope => {
    const request = envelope.interaction;
    if (!authoring || request.kind !== 'approval' || request.data?.toolName !== 'commit_dsl_changes') return envelope;
    try {
      if (!readAuthoringReview) throw new Error('The prepared authoring review reader is unavailable.');
      const review = await readAuthoringReview({ missionId, changeSetId: request.data.input?.changeSetId });
      return { ...envelope, authoringReview: { status: 'ready', ...review } };
    } catch (error) {
      // Keep the original pending decision / receipt. A read failure is not a
      // rejection, a successful review or permission to publish a candidate.
      return { ...envelope, authoringReview: { status: 'unavailable',
        message: error instanceof Error ? error.message : String(error) } };
    }
  };
  if (scope.kind === 'root' && snapshot) {
    // Reuse the already-read original Mission journal, not a second history
    // store. A resolved response needs its retained matching request.
    const pending = new Map();
    for (const event of snapshot.events) {
      if (!['human.interaction.requested', 'human.interaction.resolved'].includes(event.type)) continue;
      const envelope = event.data;
      if (envelope.missionId !== missionId) continue;
      const key = JSON.stringify([envelope.executionId, envelope.interactionId]);
      if (event.type === 'human.interaction.requested') pending.set(key, envelope);
      else if (pending.has(key)) {
        receipts.push({ request: pending.get(key), response: envelope.interaction,
          sequence: event.sequence, time: event.occurredAt });
        pending.delete(key);
      }
    }
    const event = snapshot.events.find(event => event.type === 'yunbao.resources.bound');
    const coordinatorName = event?.data?.coordinator?.role?.name;
    if (typeof coordinatorName === 'string' && coordinatorName) result.coordinatorName = coordinatorName;
    boundParticipants = [...(event?.data?.coordinator ? [event.data.coordinator] : []), ...(event?.data?.members ?? [])];
    boundProject = Boolean(event?.data?.project);
    boundFlow = event?.data?.executorKind === 'flow';
    // A record summary is a separate explicit model request. Expose only the
    // accepted root connection ID, never credentials or a current global model.
    const recordModelId = event?.data?.coordinator?.modelSelection?.model?.providerId;
    if (typeof recordModelId === 'string' && recordModelId) result.recordModelId = recordModelId;
    if (['read_only', 'auto_edit'].includes(event?.data?.permissionMode)) result.permissionMode = event.data.permissionMode;
    if (event && ['disabled', 'confirm_each_call'].includes(event.data?.commandExecution ?? 'disabled')) {
      result.commandExecution = event.data.commandExecution ?? 'disabled';
    }
    const user = event?.data?.acceptedUser;
    if (user === undefined) {
      result.issues.push({ code: 'PRAGMA_ACCEPTED_USER_MISSING',
        message: '原任务未保留或已裁去产品用户请求；未用模型内部输入补造。' });
    } else {
      if (!user || typeof user !== 'object' || typeof user.messageId !== 'string' || !user.messageId || typeof user.text !== 'string'
        || !user.text || typeof event.occurredAt !== 'string' || !Number.isFinite(Date.parse(event.occurredAt))) {
        throw Object.assign(new Error('The original accepted product User record is invalid.'), {
          code: 'PRAGMA_ACCEPTED_USER_INVALID', status: 502,
        });
      }
      result.acceptedUser = { messageId: user.messageId, text: user.text, time: event.occurredAt,
        ...(user.attachments === undefined ? {} : {
          attachments: parsePromptInput({ text: user.text, attachments: user.attachments }).attachments,
        }) };
    }
  }
  // Core stores prompt attachments in Execution.input, not PromptRequest or
  // prompt.enqueued. Reuse the Execution read already needed for each page.
  const promptAttachments = new Map();
  const executionAttachments = execution => typeof execution.input === 'object' && execution.input?.attachments !== undefined
    ? parsePromptInput(execution.input).attachments : undefined;
  const readExecution = async (executionId, current = false) => {
    const view = current ? currentView : openExecutionView(executionId);
    const member = scope.kind === 'invocation' ? await view.getInvocation(scope.invocationId) : undefined;
    if (scope.kind === 'invocation' && !member) {
      throw Object.assign(new Error(`Pragma Invocation not found: ${scope.invocationId}`), {
        code: 'INVOCATION_NOT_FOUND', status: 404,
      });
    }
    const execution = current ? currentState : await view.getState();
    if (scope.kind === 'root' && !isFlow) promptAttachments.set(executionId, executionAttachments(execution));
    // Read current control before its caller tree and journal. A newly asked
    // question must not be joined against an earlier snapshot of that tree.
    // Control failure must still preserve the durable conversation below.
    let interaction;
    if (current && ['running', 'waiting'].includes(execution.status)) {
      try {
        const control = readPendingInteraction
          ? { interaction: await readPendingInteraction(executionId) }
          : await queryMission({ missionId, view: 'result', limit: 1 });
        if (control.interaction?.executionId === executionId) interaction = control.interaction;
      } catch (error) {
        result.issues.push({ code: 'PRAGMA_CONTROL_READ_FAILED',
          message: error instanceof Error ? error.message : String(error) });
      }
    }
    const [tree, histories] = await Promise.all([
      scope.kind === 'root' ? view.getTree() : undefined,
      view.getMessageHistory({ scope: scope.kind === 'root' ? { kind: 'all' } : scope }),
    ]);
    const flatten = node => [node.invocation, ...node.children.flatMap(flatten)];
    const invocations = scope.kind === 'root' ? flatten(tree) : [member];
    // Mission event tails may be pruned. Core owns cancellation and the exact
    // caller of each human request; no private event bodies are transported.
    // A selected member still reads only its own journal, never root control.
    const executionCancelledRuns = new Set();
    let after;
    do {
      const page = await view.listEvents({ scope: scope.kind === 'root' ? { kind: 'all' } : scope, limit: 1000, after });
      for (const event of page.items) {
        if (event.type === 'runtime.event' && event.data.type === 'run.cancelled'
          && (scope.kind === 'invocation' || event.invocationId === execution.rootInvocationId)) executionCancelledRuns.add(event.data.runId);
        if (scope.kind === 'root' && event.type === 'human.requested') {
          const caller = invocations.find(invocation => invocation.invocationId === event.invocationId);
          if (caller) interactionOrigins.set(JSON.stringify([executionId, event.data.interactionId]), {
            invocationId: caller.invocationId,
            name: boundParticipants.find(member => (boundProject ? member.role.pragmaResourceId : member.role.id) === caller.executorId)?.role.name,
            ...(typeof caller.input === 'string' ? { task: caller.input } : {}),
          });
        }
      }
      after = page.nextCursor;
    } while (after);
    // Core owns tool receipts. A shell snapshot observes the shared workspace;
    // it cannot identify the writer. Correct old command receipts at read time
    // without rewriting history or discarding their useful file references.
    const fileChanges = histories.flatMap(history => history.messages.flatMap(record => {
      if (record.message.role !== 'toolResult') return [];
      const observation = record.message.toolName === 'run_command';
      const paths = observation ? record.message.details?.workspaceChanges ?? record.message.details?.filesChanged
        : record.message.details?.filesChanged;
      if (!Array.isArray(paths) || !paths.length || !paths.every(path => typeof path === 'string')) return [];
      return [{ invocationId: history.invocationId, contextId: history.contextId, sequence: record.sequence,
        ...(observation ? { provenance: 'workspace-observation' } : {}),
        ...(record.runId ? { runId: record.runId } : {}), timestamp: record.message.timestamp, paths }];
    })).sort((a, b) => a.sequence - b.sequence);
    const visibleHistories = scope.kind === 'root' ? histories.filter(history => history.invocationId === execution.rootInvocationId) : histories;
    return { execution: { executionId: execution.executionId, rootInvocationId: execution.rootInvocationId,
      status: execution.status, lastAppliedSequence: execution.lastAppliedSequence,
      ...(isFlow && scope.kind === 'root' ? { updatedAt: execution.updatedAt,
        ...(execution.output !== undefined ? { output: execution.output } : {}) } : {}),
      ...(scope.kind === 'root' && execution.usage ? { usage: execution.usage } : {}),
      ...(scope.kind === 'root' && execution.output?.type === 'inline' && typeof execution.output.value === 'string'
        ? { terminalText: execution.output.value } : {}) },
    invocations: invocations.map(invocation => ({ invocationId: invocation.invocationId,
      contextId: invocation.contextId, status: invocation.status,
      ...(invocation.parentInvocationId ? { parentInvocationId: invocation.parentInvocationId } : {}),
      ...(invocation.executorId ? { executorId: invocation.executorId } : {}),
      ...(invocation.agentId ? {
        agentId: invocation.agentId,
        name: boundParticipants.find(member => (boundProject ? member.role.pragmaResourceId : member.role.id) === invocation.executorId)?.role.name,
        // A Flow can invoke this Expert under different node models. The
        // accepted Expert default is not evidence of this invocation's model.
        model: boundFlow ? undefined : boundParticipants.find(member => (boundProject ? member.role.pragmaResourceId : member.role.id) === invocation.executorId)?.modelSelection.model.modelId,
        ...(typeof invocation.input === 'string' ? { prompt: invocation.input } : {}),
        createdAt: invocation.createdAt, updatedAt: invocation.updatedAt,
      } : {}),
      ...(typeof invocation.error === 'string' ? { error: invocation.error }
        : typeof invocation.error?.message === 'string' ? { error: invocation.error.message } : {}),
      ...(invocation.usage ? { usage: invocation.usage } : {}),
      ...(typeof invocation.output === 'string' ? { terminalText: invocation.output }
        : invocation.output?.type === 'inline' && typeof invocation.output.value === 'string'
          ? { terminalText: invocation.output.value } : {}) })),
    histories: visibleHistories,
    ...(current ? { pendingInteraction: interaction ? await withAuthoringReview(withInteractionOrigin(interaction)) : null } : {}),
    cancelledRunIds: [...new Set(visibleHistories.flatMap(history => history.messages)
      .filter(record => record.runId && executionCancelledRuns.has(record.runId)).map(record => record.runId))],
    fileChanges,
    skillReferences: skillReferenceReceipts(histories),
    interactionReceipts: await Promise.all(receipts.filter(receipt => receipt.request.executionId === executionId)
      .map(async receipt => ({ ...receipt, request: await withAuthoringReview(withInteractionOrigin(receipt.request)) }))) };
  };
  if (scope.kind === 'invocation') {
    if (isFlow ? executionId !== missionId || summary.execution?.id !== executionId
      : !session || !session.executionIds.includes(executionId)) {
      throw Object.assign(new Error('The requested member Execution does not belong to the original Mission.'), {
        code: 'PRAGMA_MEMBER_EXECUTION_NOT_FOUND', status: 404,
      });
    }
    Object.assign(result, await readExecution(executionId));
    // Core owns the complete immutable journal. Assign full-history ordinals
    // and pair native tools before bounding the transported message bodies.
    const ordinals = new Map();
    const replayAnchors = [];
    const records = result.histories.flatMap(history => history.messages.map(record => ({ history, record })))
      .sort((a, b) => a.record.sequence - b.record.sequence);
    const results = new Map();
    const primary = [];
    for (const { history, record } of records) {
      const message = record.message;
      if (message.role === 'toolResult') {
        results.set(JSON.stringify([history.contextId, record.runId ?? '', message.toolCallId]), { history, record });
        continue;
      }
      if (message.role === 'custom' && message.display === false) continue;
      let projected = record;
      if (message.role === 'assistant' && record.runId !== undefined) {
        const key = JSON.stringify([history.contextId, record.runId]);
        const counts = ordinals.get(key) ?? { assistant: 0, thinking: 0 };
        projected = { ...record, textOrdinalStart: { ...counts } };
        for (const part of typeof message.content === 'string' ? [] : message.content ?? []) {
          if (part.type === 'text' && part.text) counts.assistant++;
          if (part.type === 'thinking' && !part.redacted && part.thinking) counts.thinking++;
        }
        ordinals.set(key, counts);
        if (record.source?.parentSessionId === undefined) replayAnchors.push({ contextId: history.contextId,
          runId: record.runId, sequence: record.sequence, timestamp: message.timestamp,
          assistantAfter: counts.assistant, thinkingAfter: counts.thinking });
      }
      primary.push({ history, record: projected });
    }
    const end = memberBefore === undefined ? primary.length : primary.findIndex(({ record }) => record.sequence === memberBefore);
    if (end < 0) throw invalid('PRAGMA_HISTORY_CURSOR_INVALID', 'The original member page boundary is unavailable.');
    const start = Math.max(0, end - pageLimit);
    const selected = primary.slice(start, end);
    const included = new Map(selected.map(item => [item.record.sequence, item]));
    for (const { history, record } of selected) {
      if (record.message.role !== 'assistant') continue;
      for (const part of typeof record.message.content === 'string' ? [] : record.message.content ?? []) {
        if (part.type !== 'toolCall') continue;
        const result = results.get(JSON.stringify([history.contextId, record.runId ?? '', part.id]));
        if (result) included.set(result.record.sequence, result);
      }
    }
    result.histories = result.histories.map(history => ({ ...history, messages: [...included.values()]
      .filter(item => item.history === history).sort((a, b) => a.record.sequence - b.record.sequence).map(item => item.record) }));
    result.memberPage = { nextBeforeCursor: start === 0 ? null
      : JSON.stringify([missionId, executionId, scope.invocationId, primary[start].record.sequence]),
    complete: start === 0, replayAnchors };
  } else if (currentId !== undefined) {
    Object.assign(result, await readExecution(currentId, true));
  }
  if (scope.kind === 'root' && isFlow) {
    // Reuse the existing transport page shape, retaining the one actual Flow
    // execution. Do not manufacture turns, user prompts or a coordinator.
    result.acceptedUsers = result.acceptedUser ? [result.acceptedUser] : [];
    result.historyPage = { turns: result.execution ? [{ execution: result.execution,
      invocations: result.invocations, histories: result.histories, fileChanges: result.fileChanges, skillReferences: result.skillReferences,
      cancelledRunIds: result.cancelledRunIds, interactionReceipts: result.interactionReceipts,
      acceptedUsers: result.acceptedUsers }] : [], complete: true, nextBeforeCursor: null };
  } else if (scope.kind === 'root' && readSession && listPrompts) {
    if (!session) {
      if (beforeCursor !== undefined) throw invalid('PRAGMA_HISTORY_CURSOR_INVALID', 'The original history session is unavailable.');
      result.issues.push({ code: 'PRAGMA_HISTORY_SESSION_MISSING', message: '原 ExpertSession 不存在；当前执行保留，不能确认完整任务历史。' });
    } else {
      // Session owns execution order; mandatory Mission run.accepted anchors
      // alone cannot recover pruned run.started events or steer deliveries.
      const prompts = await listPrompts(missionId);
      // checkpointWaitingHuman mutates the genuine enqueue's current purpose.
      // Its immutable prompt.enqueued event proves user origin; a synthetic
      // execution.attached recovery has no such event and remains internal.
      const enqueueEvents = prompts.some(prompt => prompt.purpose === 'human_checkpoint_recovery') && listSessionEvents
        ? (await listSessionEvents(missionId)).filter(event => event.type === 'prompt.enqueued') : [];
      const originalEnqueues = new Map(enqueueEvents.map(event => [event.data.requestId, event]));
      const users = prompts.filter(prompt => (prompt.purpose === 'user'
        || originalEnqueues.get(prompt.requestId)?.data.executionId === prompt.executionId
        || result.acceptedUser?.messageId === prompt.requestId)
        && (prompt.mode !== 'steer' || prompt.deliveryAttempt?.state === 'confirmed'));
      if (prompts.some(prompt => prompt.purpose === 'user' && prompt.mode === 'steer' && prompt.deliveryAttempt?.state !== 'confirmed')) {
        result.issues.push({ code: 'PRAGMA_USER_DELIVERY_UNCONFIRMED', message: '有补充请求尚未确认送达；未投影为已执行的用户消息。' });
      }
      const acceptedPrompt = async prompt => {
        const target = prompt.mode === 'steer' && prompt.deliveryAttempt?.state === 'confirmed'
          && prompt.deliveryAttempt.targetExecutionId === prompt.executionId ? prompt.executionId : undefined;
        const ordinal = target ? session.executionIds.indexOf(target) + 1 : 0;
        const receipt = target ? { steerTurnId: target, ...(ordinal ? { steerExecutionNumber: ordinal } : {}) } : {};
        if (result.acceptedUser?.messageId === prompt.requestId) return { ...result.acceptedUser, ...receipt };
        const original = originalEnqueues.get(prompt.requestId);
        const text = original?.data.content ?? prompt.content;
        if (!promptAttachments.has(prompt.executionId)) {
          promptAttachments.set(prompt.executionId, executionAttachments(await openExecutionView(prompt.executionId).getState()));
        }
        // Strict steer is text-only; do not lend it its enclosing turn's files.
        const attachments = prompt.mode === 'steer' ? undefined : promptAttachments.get(prompt.executionId);
        return { messageId: prompt.requestId, text, ...receipt, time: original?.occurredAt ?? prompt.createdAt,
          ...(attachments?.length ? { attachments } : {}) };
      };
      const acceptedUsers = executionId => Promise.all(users.filter(prompt => prompt.executionId === executionId).map(acceptedPrompt));
      result.acceptedUsers = result.execution ? await acceptedUsers(result.execution.executionId)
        : await Promise.all(users.filter(prompt => prompt.status === 'queued').map(acceptedPrompt));
      if (users.length) result.issues = result.issues.filter(issue => issue.code !== 'PRAGMA_ACCEPTED_USER_MISSING');
      let end = session.executionIds.length;
      if (beforeCursor !== undefined) {
        let cursor;
        try { cursor = JSON.parse(beforeCursor); }
        catch { throw invalid('PRAGMA_HISTORY_CURSOR_INVALID', 'Invalid Execution history cursor.'); }
        if (!Array.isArray(cursor) || cursor.length !== 2 || cursor[0] !== missionId || typeof cursor[1] !== 'string'
          || (end = session.executionIds.indexOf(cursor[1])) < 0) {
          throw invalid('PRAGMA_HISTORY_CURSOR_INVALID', 'History cursor does not identify this original Mission Execution.');
        }
      }
      const start = Math.max(0, end - pageLimit);
      const turns = [];
      let complete = true;
      for (const id of session.executionIds.slice(start, end)) {
        try {
          const turn = id === result.execution?.executionId ? result : await readExecution(id);
          turns.push({ execution: turn.execution, invocations: turn.invocations, histories: turn.histories, fileChanges: turn.fileChanges, skillReferences: turn.skillReferences,
            cancelledRunIds: turn.cancelledRunIds,
            interactionReceipts: turn.interactionReceipts, acceptedUsers: await acceptedUsers(id) });
        } catch (error) {
          if (!(error instanceof Error) || error.message !== `Execution not found: ${id}`) throw error;
          complete = false;
          result.issues.push({ code: 'PRAGMA_HISTORY_EXECUTION_MISSING', message: `原历史 Execution ${id} 不存在；其他已读消息保留。` });
        }
      }
      result.historyPage = { turns, complete,
        nextBeforeCursor: start > 0 ? JSON.stringify([missionId, session.executionIds[start]]) : null };
    }
  } else if (beforeCursor !== undefined && scope.kind === 'root') {
    throw invalid('PRAGMA_HISTORY_CURSOR_INVALID', 'The original session history reader is unavailable.');
  }
  // A stopped member's historical question is excluded by native control.
  // Only an active root without a pending response may accept a steer target.
  if (!isFlow && scope.kind === 'root' && ['running', 'waiting'].includes(result.execution?.status)
    && !result.pendingInteraction && resolveSteerTarget
    && !result.issues.some(issue => issue.code === 'PRAGMA_CONTROL_READ_FAILED')) {
    try {
      const target = await resolveSteerTarget({ missionId, expectedExecutionId: result.execution.executionId });
      if (target) result.steerTarget = target;
    } catch (error) {
      result.issues.push({ code: 'PRAGMA_STEER_READ_FAILED',
        message: error instanceof Error ? error.message : String(error) });
    }
  }
  return redact(result);
}

/** The existing product task index owns Mission routing, including member reads. */
export async function readPragmaTaskSource({ runId, scope, executionId, getRunRecord,
  queryMission, openExecutionView, redact, readMissionSnapshot, readSession, listPrompts, listSessionEvents, parsePromptInput, readPendingInteraction, readAuthoringReview, beforeCursor, pageLimit }) {
  const record = await getRunRecord(runId);
  const ref = record?.runtime_ref;
  if (record?.run_id !== runId || ref?.runtime !== 'pragma'
    || typeof ref.missionId !== 'string' || !ref.missionId
    || typeof ref.workspacePath !== 'string' || !ref.workspacePath) {
    throw new Error('The product task has no supported native Mission source.');
  }
  return await readPragmaMissionSource({ runId, missionId: ref.missionId, scope, executionId,
    expectedWorkspacePath: ref.workspacePath, queryMission, openExecutionView, redact, readMissionSnapshot,
    readSession, listPrompts, listSessionEvents, parsePromptInput, readPendingInteraction, readAuthoringReview, beforeCursor, pageLimit });
}

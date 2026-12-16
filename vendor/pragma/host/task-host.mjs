/** Production stdio composition. The original SDK owns Team execution,
 * Mission commands, leases, histories and ordered finalization. Yunbao owns
 * role snapshots, model credentials and scoped workspace/Skill tools.
 */
import { createHash, randomUUID } from 'node:crypto';
import { access, readFile, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { loadPragmaSdk } from './sdk.mjs';
import { createWorkmethodProject } from './project-store.mjs';
import { createAuthoringExecutor } from './authoring-executor.mjs';
import { createMissionSessionPorts } from './mission-sessions.mjs';
import { hostTextResult } from './tool-result.mjs';
import { pinTaskSkills } from './skill-revisions.mjs';
import { createPreparedAuthoringReviewReader } from './project-authoring.mjs';
import { readPragmaMissionSource, readPragmaContinuation, readPragmaHumanResponse } from './pragma-mission-source.mjs';

// This is the packaged entrypoint; no PATH, source-checkout or extension fallback.
const bundle = dirname(dirname(fileURLToPath(import.meta.url)));
const sdk = await loadPragmaSdk({ bundle });
const { core, shared, host,
  pi: { createPiRuntime }, parseFrontmatter } = sdk;
const redactor = host.createRunRedactor();
const emit = frame => process.stdout.write(`${JSON.stringify(frame)}\n`);
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const ports = new Map();
const requests = new Set();
// Ordinary outer handles, not Core's shorter-lived event pumps.
const runs = new Map();
const touched = new Set();
// Disposable SDK subscriptions, not another execution/message owner. Long
// watchers must not enter `requests`, which final Host settlement awaits.
const observations = new Map();
let composition;
let closing;
let settling = false;
let continuationAccepted = false;
let continuedProjection;
let resolveContinuedSettlement;
const continuedSettlement = new Promise(resolve => { resolveContinuedSettlement = resolve; });

const descriptorFor = (ref, name, project) => ({ schemaVersion: 'pragma.integration-executor/v1', ref,
  name, description: 'Selected original Yunbao expert snapshots', source: project ? 'project' : 'built_in',
  ...(project ? { project } : {}),
  availability: { status: 'ready', blockingCodes: [] },
  workspace: { required: true, allowNonGitDirectory: true },
  capabilities: { interactive: true, resumable: true, steerable: ref.kind !== 'flow', supportsQueue: false } });

async function checkSavedTarget(command, requireReleasedOwner = false) {
  const { missionId, target: { executionId, interactionId } } = command;
  const { lifecycle, missionSessions, executions, binding } = composition;
  return await (command.kind === 'respond' ? readPragmaHumanResponse : readPragmaContinuation)({
    missionId, executionId, interactionId, requireReleasedOwner,
    expectedWorkspacePath: binding.workspace.workspace_path,
    readMissionSnapshot: value => lifecycle.controller.readSnapshot(value),
    findMissionPinnedBinding: host.findMissionPinnedBinding,
    ...missionSessions,
    openExecutionView: id => new core.StoredExecutionView(id, executions),
    readPendingInteraction: id => host.readPendingInteraction(executions, id, missionId, new Map()) });
}

async function closeContinuedProjection() {
  const projection = continuedProjection;
  if (!projection) return;
  await projection.subscription.close();
  await projection.completion;
  if (continuedProjection === projection) continuedProjection = undefined;
}

async function projectContinuedExecution(command, guard, executionId, mission) {
  await closeContinuedProjection();
  const { executions } = composition;
  const view = new core.StoredExecutionView(executionId, executions);
  // Subscribe before durable replay. The original projector deduplicates the
  // overlap by Core eventId; a fast completion cannot lose its first events.
  const subscription = await view.subscribeEvents({ scope: { kind: 'all' } });
  const projector = host.createLocalHostMissionEventProjector({ missionId: command.missionId, guard, mission, redactor });
  const pending = new Map();
  const append = event => projector.append(host.mapExecutionEvent(event, command.missionId, executionId, pending));
  try {
    if (command.kind === 'send') {
      await projector.append({ type: 'run.started', data: { executionId } });
      emit({ type: 'execution-started', missionId: command.missionId, executionId });
    }
    for (const event of await executions.readEvents(executionId)) await append(event);
  } catch (error) {
    await subscription.close();
    throw error;
  }
  const completion = (async () => {
    for await (const event of subscription) await append(event);
    await projector.flush();
  })();
  continuedProjection = { subscription, completion };
  void completion.catch(error => {
    closeFailed(error);
    void closeTransport().catch(closeFailed);
  });
}

async function finishTask(outcome) {
  settling = true;
  await Promise.all([...observations.values()].map(observation => observation.completion));
  emit({ type: 'outcome', outcome: redactor.redactJson(outcome) });
  await shutdown();
  await Promise.all(requests);
  lines.close();
  process.stdin.destroy();
}

async function port(method, input, signal) {
  signal?.throwIfAborted();
  if (closing) throw new Error('Yunbao task Host is closing; no new resource operation may start.');
  const id = randomUUID();
  const command = method === 'tool' && input.name === 'run_command';
  const pending = new Promise((resolve, reject) => ports.set(id, { resolve, reject, command }));
  const cancel = () => {
    emit({ type: 'port-cancel', id });
    // Commands stop through the original Python process owner. Keep their
    // result until that cleanup replies so partial output/effects reach PI's
    // existing bounded cancellation drain. Other synchronous tools retain
    // their immediate interruption behavior; EOF still rejects every port.
    if (!command) ports.get(id)?.reject(signal.reason);
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    emit({ type: 'port', id, method, input });
    return await pending;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

function encodeError(error) {
  const original = host.IntegrationErrorSchema.safeParse(error);
  return redactor.redactJson(original.success ? original.data : {
    code: error.code ?? 'PRAGMA_HOST_FAILED',
    ...(Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? { status: error.status } : {}),
    message: error instanceof Error ? error.message : String(error),
  });
}

async function boot({ pragmaHome, binding, restoring = false }) {
  if (composition) throw new Error('The Host has already been composed.');
  if (!['read_only', 'auto_edit'].includes(binding.permissionMode)) throw new Error('Unsupported task permission binding.');
  if (!['disabled', 'confirm_each_call'].includes(binding.commandExecution ?? 'disabled')) throw new Error('Unsupported command execution binding.');
  await pinTaskSkills({ sdk, pragmaHome, binding, restoring });
  const runtime = createPiRuntime({
    resourcePolicy: { explicitOnly: true, agentDir: join(pragmaHome, 'pi-config') },
    env: {},
    modelProviders: {
      listProviders: async () => binding.providers,
      resolveProvider: async id => {
        const provider = await port('model', { id });
        redactor.registerSecret(provider.apiKey);
        return provider;
      },
    },
    chatModelPolicy: {
      configureModel: (_id, model) => {
        const levels = model.thinking?.supportedLevels ?? [];
        return { compat: { supportsReasoningEffort: levels.some(level => level !== 'off') },
          thinkingLevelMap: Object.fromEntries(levels.filter(level => level !== 'off').map(level => [level, level])) };
      },
      requestFields: (model, level, request) => port('fields', {
        id: model.providerId, level, messages: request.messages, tools: request.tools,
      }),
    },
  });
  const loggerProvider = core.createNoopLoggerProvider();
  const runtimes = core.createStaticRuntimeResolver({ runtimes: [runtime], defaultRuntimeId: runtime.descriptor.id });
  const selectedMembers = [...(binding.coordinator ? [binding.coordinator] : []), ...binding.members];
  const toolsForMember = member => {
    const methods = new Map(member.skills.map(skill => [skill.key, skill.path]));
    return binding.tools.filter(tool => (!member.toolNames || member.toolNames.includes(tool.name))
      && (tool.name !== 'read_skill' || methods.size > 0)).map(tool => ({
      ...tool,
      // Native definitions may strengthen approval. The workspace port still
      // applies live Python policy and explicit write approval inside call().
      approval: { mode: 'none' },
      call: async (args, signal, context) => {
        signal?.throwIfAborted();
        const callIdentity = { executionId: context?.execution?.executionId,
          invocationId: context?.execution?.invocationId, toolCallId: context?.toolCallId };
        if (tool.name === 'run_command' && Object.values(callIdentity).some(value => typeof value !== 'string' || !value.trim())) {
          throw new Error('Command execution requires the original managed call identity.');
        }
        // The original parser determines explicit invocation. Model-supplied
        // arguments cannot opt out or make a material quote into user authority.
        const explicitSkillKeys = [];
        if (tool.name === 'read_skill' && methods.has(args.key)) {
          const parsed = parseFrontmatter(await readFile(methods.get(args.key), 'utf8'));
          if (parsed.frontmatter['disable-model-invocation'] === true) explicitSkillKeys.push(args.key);
        }
        const prepared = await port('tool-prepare', { expertId: member.role.id, name: tool.name, arguments: args }, signal);
        signal?.throwIfAborted();
        let approvalConfirmed = false;
        if (prepared.requiresApproval) {
          if (!context?.humanInteraction) throw new Error('This tool requires an explicit native human response.');
          const response = await context.humanInteraction({ kind: 'tool_approval', toolName: tool.name,
            toolCallId: context.toolCallId, input: prepared.arguments,
            reason: `${member.role.name} · ${binding.workspace.workspace_path}：仅确认本次操作，不改变其他调用的权限。` });
          signal?.throwIfAborted();
          if (response.kind !== 'tool_approval' || !response.approved) {
            return hostTextResult(sdk, { text: tool.name === 'run_command' ? '本次命令未获批准，未执行。' : '本次操作未获批准，未执行文件修改。', isError: true });
          }
          if (response.updatedInput !== undefined) {
            return hostTextResult(sdk, { text: '批准回应改变了参数，未执行；请重新提交并核对最终操作。', isError: true });
          }
          approvalConfirmed = true;
        }
        await context?.execution?.assertOwnership?.();
        signal?.throwIfAborted();
        return hostTextResult(sdk, await port('tool', { expertId: member.role.id, name: tool.name,
          arguments: prepared.arguments, explicitSkillKeys, approvalConfirmed, callIdentity }, signal));
      },
    }));
  };
  const scopedTools = new Map(selectedMembers.map(member => [member.role.id, toolsForMember(member)]));
  const participant = async member => {
    return await core.defineExpert({
      id: binding.project ? member.role.pragmaResourceId : member.role.id,
      name: member.role.name, description: member.role.description ?? '', tags: [],
      scope: member.role.description || 'Yunbao task',
      workspace: binding.workspace.workspace_path, pragmaHome, loggerProvider,
      instructions: member.instructions, models: { default: member.modelSelection },
      // Preserve Core's native Team/Context tools and their own permissions.
      // PI explicitOnly still prevents raw filesystem/bash tools from escaping
      // the accepted workspace/Skill ports supplied by this Host.
      tools: scopedTools.get(member.role.id),
    });
  };
  // Local Project Experts are compiled by the original compiler, not converted
  // to temporary legacy-role definitions that would drop native behavior.
  const participants = binding.builtin === 'authoring' ? []
    : await Promise.all(selectedMembers.filter(member => !member.role.projectSource).map(participant));
  let executor;
  let projectPin;
  let projectSnapshot;
  let authoringMissionId;
  if (binding.builtin === 'authoring') {
    executor = await createAuthoringExecutor({ sdk, pragmaHome, binding, runtimes, runtimeId: runtime.descriptor.id,
      loggerProvider, tools: scopedTools.get(binding.coordinator.role.id),
      readCatalogBindings: () => port('authoring-catalog', {}), getMissionId: () => authoringMissionId,
      readSession: id => missionSessions.readSession(id) });
    binding.coordinator.instructions = executor.instructions;
    binding.coordinator.role.markdownDoc = executor.instructions;
  } else if (binding.project) {
    const externals = new Map(participants.map(value => [`expert:${value.id}`, { value,
      resource: { apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind: 'Expert',
        metadata: { id: value.id, name: value.name, description: value.description, tags: [] },
        spec: { scope: value.scope, instructions: value.instructions, capabilities: [], tools: [] } } }]));
    const { service, projectId } = createWorkmethodProject({ sdk, pragmaHome,
      externalResourceRefs: new Set(externals.keys()) });
    projectSnapshot = await service.get(projectId, binding.project.revision);
    if (binding.project.projectId !== projectId || projectSnapshot.revision !== binding.project.revision) throw new Error('The selected original Project revision is unavailable.');
    const nativeMembers = new Map(selectedMembers.filter(member => member.role.projectSource)
      .map(member => [member.role.pragmaResourceId, member]));
    // The original managed-tool context identifies the actual invocation. A
    // shared host capability must never close over the coordinator's scope.
    const nativeTools = binding.tools.map(tool => ({ ...tool, approval: { mode: 'none' },
      call: async (args, signal, context) => {
        const member = nativeMembers.get(context?.runContext?.attributes?.[core.EXECUTION_CURRENT_EXPERT_ID_ATTR]);
        const accepted = member && scopedTools.get(member.role.id).find(item => item.name === tool.name);
        if (!accepted) throw new Error('Tool or member was not accepted for this task.');
        return await accepted.call(args, signal, context);
      } }));
    const compiled = await service.compile({ ...binding.project, workspace: binding.workspace.workspace_path,
      pragmaHome, environmentId: 'yunbao', runtimes, loggerProvider,
      // Only external roles need the original explicit root binding. A local
      // coordinator's authored RuntimeProfile must not be silently skipped.
      ...(binding.coordinator && !binding.coordinator.role.projectSource ? {
        rootExecutionOverride: { runtimeId: runtime.descriptor.id, modelSelection: binding.coordinator.modelSelection },
      } : {}),
      resolveExternalInvocable: async ref => externals.get(ref),
      // The compiler still constructs every native Expert, including indirect
      // Flow/tool targets. Supplement only the accepted role's method guidance.
      resolveExpertInstructions: resource => nativeMembers.get(resource.metadata.id)?.instructions,
      adapterHost: { resolveBinding: async ref => {
        if (ref === 'binding:yunbao.workspace-tools') {
          return { ref, revision: binding.acceptedUser.messageId,
            fingerprint: createHash('sha256').update(JSON.stringify(selectedMembers.map(member => [
              member.role.id, member.toolNames, binding.permissionMode, binding.commandExecution ?? 'disabled',
            ]))).digest('hex'), value: { contribution: { tools: nativeTools } } };
        }
        const capability = projectSnapshot.resources.find(item => item.kind === 'Capability'
          && item.spec.adapter === 'pragma.capability.host@v1' && item.spec.binding === ref
          && ref === `binding:yunbao.skill.${item.metadata.id}`);
        if (capability) {
          const key = capability.spec.config.key;
          const skill = [...nativeMembers.values()].flatMap(member => member.skills).find(item => item.key === key);
          if (!skill) {
            const consumers = projectSnapshot.resources.filter(item => item.kind === 'Expert'
              && nativeMembers.has(item.metadata.id)
              && item.spec.capabilities.some(item => item.kind === 'skill' && item.ref === `capability:${capability.metadata.id}`));
            if (!consumers.length || consumers.some(item => {
              const member = nativeMembers.get(item.metadata.id);
              return !member.role.skills.includes(key) || member.role.skillUsage?.[key]?.required === true;
            })) throw new Error(`Skill binding was not accepted: ${key}`);
            // An absent optional method is not installed, read or offered as a
            // fake method. Keep the authored reference with an empty contribution.
            return { ref, revision: binding.acceptedUser.messageId,
              fingerprint: createHash('sha256').update(JSON.stringify([ref, key, 'optional-unavailable'])).digest('hex'),
              value: { contribution: { skills: { skills: [] } } } };
          }
          const parsed = parseFrontmatter(await readFile(skill.path, 'utf8'));
          return { ref, revision: skill.nativeRevision ? String(skill.nativeRevision.revision) : binding.acceptedUser.messageId,
            fingerprint: skill.nativeRevision?.contentHash ?? createHash('sha256').update(JSON.stringify([ref, key, skill.path])).digest('hex'),
            value: { contribution: { skills: { skills: [{ type: 'local', name: key,
              description: String(parsed.frontmatter.description ?? ''), path: skill.path, baseDir: dirname(skill.path) }] } } } };
        }
        const selected = binding.contextBindings?.find(item => item.ref === ref);
        if (!selected) return undefined;
        // Immutable accepted material, not a live file mirror or another knowledge
        // database. Core applies the original Team visibility and Context tools.
        // Pragma's existing binding protocol requires a SHA-256 fingerprint;
        // the accepted message UUID remains the revision, not a new version store.
        return { ref, revision: binding.acceptedUser.messageId,
          fingerprint: createHash('sha256').update(JSON.stringify([ref, selected.name, selected.content])).digest('hex'),
          value: { storeName: selected.name, store: new core.StaticContextStore(selected.content ? [{
            id: 'document', content: selected.content, metadata: { description: selected.name },
          }] : []) } };
      }, resolveSecret: async () => undefined,
        resolveArtifact: async () => { throw new Error('This task has no configured Project artifact binding.'); } } });
    executor = compiled.value;
    // Flow node overrides remain in the original compiler; comparing a default
    // Expert model to every node would erase valid per-node choices.
    const compiledExperts = binding.executorKind === 'flow' ? []
      : binding.executorKind === 'expert' ? [executor] : [executor.coordinator, ...executor.members];
    for (const value of compiledExperts) {
      const member = nativeMembers.get(value.id);
      if (member && (!isDeepStrictEqual(value.models?.default, member.modelSelection)
          || value.defaultRuntimeId !== runtime.descriptor.id)) {
        throw new Error('The compiled native Expert model does not match its accepted RuntimeProfile.');
      }
    }
    if (!projectSnapshot.projectFingerprint || compiled.projectFingerprint !== projectSnapshot.projectFingerprint) throw new Error('The compiled executor does not match its original Project revision.');
    projectPin = { projectId, revision: binding.project.revision, fingerprint: projectSnapshot.projectFingerprint };
    if (binding.executorKind === 'flow' && executor.input) {
      const parsed = executor.input.safeParse(binding.flowInput);
      if (!parsed.success) throw Object.assign(new Error(parsed.error.message), {
        code: 'FLOW_INPUT_INVALID', status: 422,
      });
    }
  } else {
    executor = core.defineExpertTeam({ id: 'yunbao-selected-team', coordinator: participants[0], members: participants.slice(1),
      ...(binding.instructions ? { instructions: binding.instructions } : {}), delegation: {} });
  }
  const lifecycle = host.createLocalHostMissionController({ missionsPath: join(pragmaHome, 'data/missions'),
    retention: { additionalPermanentEventTypes: ['yunbao.resources.bound'] } });
  const { executions, sessions } = host.createLocalHostCoreStores({ pragmaHome });
  const missionSessions = createMissionSessionPorts({ sdk, controller: lifecycle.controller, executions, sessions });
  const definitions = new Map();
  const executors = async ({ ref }) => definitions.get(ref.id);
  const runExecutor = host.createCoreRunExecutorPort({ pragmaHome, executions, sessions,
    loggerProvider, runtimes, executors, resolveSessionId: missionSessions.resolveSessionId });
  const originalMission = host.createControllerRunMissionPort(lifecycle.controller, { ownerScope: lifecycle.ownerScope });
  const mission = {
    ...originalMission,
    ensurePinnedBinding: async input => {
      await originalMission.ensurePinnedBinding(input);
      // The original application allocates/pins the Mission before starting
      // Core. touched.add after run.start is too late for the first model tool.
      authoringMissionId = input.missionId;
      const snapshot = await lifecycle.controller.readSnapshot({ missionId: input.missionId });
      if (!snapshot.events.some(event => event.type === 'yunbao.resources.bound')) {
        // Original Mission owns acceptance evidence. No separate prompt DB,
        // editable Team JSON or user credential values are introduced.
        await originalMission.append(input.missionId, input.guard, 'yunbao.resources.bound', binding);
      }
    },
  };
  const pendingCommands = async missionId => (await lifecycle.controller.listOperations({ missionId }))
    .some(operation => ['queued', 'applying'].includes(operation.state));
  const control = host.createLocalHostCoreMissionControlAdapter({ pragmaHome, executions, sessions,
    ownerAccess: runExecutor.ownerAccess,
    resolveSessionId: missionSessions.resolveSessionId,
    loggerProvider, runtimes, executors, mission, resolveActiveOwner: runExecutor.resolveActiveOwner,
    resolveMissionBinding: async missionId => host.findMissionPinnedBinding(
      (await lifecycle.controller.readSnapshot({ missionId })).events),
    hasPendingMissionCommands: pendingCommands,
    assertMissionOwnership: (missionId, guard) => lifecycle.ownerScope.assertOwnership(missionId, guard),
    currentMissionGuard: missionId => lifecycle.ownerScope.currentGuard(missionId),
    releaseMissionOwner: async (missionId, guard) => {
      if (runs.has(missionId)) return; // Ordinary Host outcome still owns final projection/release.
      if (await pendingCommands(missionId)) return;
      if (continuationAccepted) await closeContinuedProjection();
      // A new decision may arrive while projection drains. Let the original
      // SDK check the queue and release this lease under the same lock.
      if (!await lifecycle.ownerScope.releaseIfIdle(missionId, guard)) return;
      if (!continuationAccepted) return;
      const session = binding.executorKind === 'flow' ? undefined : await missionSessions.readSession(missionId);
      const executionId = binding.executorKind === 'flow' ? missionId : session?.executionIds.at(-1);
      const execution = executionId ? await executions.get(executionId) : undefined;
      if (execution && ['succeeded', 'failed', 'cancelled', 'interrupted', 'waiting'].includes(execution.status)) {
        const outcome = { missionId, executionId,
          status: execution.status === 'waiting' ? 'input_required'
            : execution.status === 'cancelled' ? 'interrupted' : execution.status };
        if (closing) emit({ type: 'outcome', outcome: redactor.redactJson(outcome) });
        resolveContinuedSettlement();
        if (!closing) void finishTask(outcome).catch(closeFailed);
      }
    },
  });
  const controlled = { ...control, consumer: { ...control.consumer,
    async apply(input) {
      if (input.command.kind === 'send') {
        // This runs inside the original Mission owner fence. A stale UI
        // cannot convert ended rework into queueing onto a newer execution.
        await checkSavedTarget(input.command);
      }
      const applied = await control.consumer.apply(input);
      if (continuationAccepted || input.command.kind === 'send') {
        const executionId = applied.result?.executionId;
        if (executionId && ['send', 'respond'].includes(input.command.kind)) {
          await projectContinuedExecution(input.command, input.guard, executionId, mission);
        }
      }
      return applied;
    },
  } };
  const unavailable = async () => { throw new Error('Shared Board is not bound by this task Host.'); };
  // Use the SDK's explicit port composition. The newer Node convenience
  // composition owns a complete CLI/Desktop repository and no longer accepts
  // the injected Yunbao application; invoking it would create a second owner.
  const commands = host.createMissionControlApplication({
    controller: lifecycle.controller, ownerScope: lifecycle.ownerScope,
    consumer: controlled.consumer,
    client: { surface: 'desktop', version: 'yunbao', instanceId: randomUUID() },
    assertMission: async missionId => {
      if (!touched.has(missionId)) throw new Error('The Mission does not belong to this task Host.');
      await lifecycle.query.queryMission({ missionId, view: 'summary', limit: 1 });
    },
    assertAcquisitionAllowed: controlled.assertAcquisitionAllowed,
    resolveStrictTarget: controlled.resolveStrictTarget,
    resolveExecutionTarget: controlled.resolveExecutionTarget,
    waitExecution: controlled.waitExecution,
  });
  const app = host.createLocalHostApplication({
    runtime: { resolver: runtimes },
    integrationCapability: async () => ({ schemaVersion: 'pragma.integration-capability/v1',
      protocol: 'pragma.integration/v2', readableVersions: ['pragma.integration/v1', 'pragma.integration/v2'],
      migratableFromVersions: [], features: ['run', 'mission.query', 'mission.watch', 'mission.interrupt', 'mission.respond', 'mission.steer'] }),
    workspace: { stat, realpath, access: (path, mode) => access(path, mode === 'read' ? constants.R_OK : constants.W_OK) },
      catalog: { listProjects: async () => projectPin ? [{ id: projectPin.projectId, ...projectPin }] : [],
        getProjectRevision: async (id, revision) => projectPin?.projectId === id && projectPin.revision === revision
          ? { id, revision, fingerprint: projectPin.fingerprint, resources: projectSnapshot.resources } : undefined,
        listExecutors: async () => [...definitions.values()].map(item => item.descriptor) },
      missions: { get: missionId => lifecycle.controller.readSnapshot({ missionId }),
        list: unavailable, query: lifecycle.query.queryMission },
      watch: host.createMissionWatchApplication({ controller: lifecycle.controller }),
      board: { list: unavailable, read: unavailable, search: unavailable },
  });
  const run = host.createLocalHostRunApplication({ executors: runExecutor, mission, redactor,
    commandConsumer: controlled.consumer });
  composition = { app, run, commands, executor, definitions, lifecycle, control, binding, executions, sessions, missionSessions, projectPin,
    readAuthoringReview: createPreparedAuthoringReviewReader({ sdk, stateRoot: join(pragmaHome, 'state/pragma') }),
    bindAuthoringMission: id => { authoringMissionId = id; } };
  return { ...await app.integrationCapability(), skillBindings: selectedMembers.map(member => ({
    expertId: member.role.id, skills: member.skills,
  })) };
}

async function readSource(input) {
  const { lifecycle, executions, missionSessions, binding, control, runId } = composition;
  if (input.runId !== runId || !touched.has(input.missionId)) throw Object.assign(new Error('Source does not belong to this original task.'), {
    code: 'RUN_RUNTIME_MISMATCH', status: 409,
  });
  return await readPragmaMissionSource({ runId, missionId: input.missionId, scope: input.scope, executionId: input.executionId,
    queryMission: lifecycle.query.queryMission,
    readMissionSnapshot: value => lifecycle.controller.readSnapshot(value),
    ...missionSessions,
    readPendingInteraction: id => host.readPendingInteraction(executions, id, input.missionId, new Map()),
    readAuthoringReview: composition.readAuthoringReview,
    parsePromptInput: input => shared.ExpertPromptInputSchema.parse(input),
    openExecutionView: id => new core.StoredExecutionView(id, executions),
    resolveSteerTarget: input => control.resolveStrictTarget(input),
    expectedWorkspacePath: binding.workspace.workspace_path,
    beforeCursor: input.beforeCursor, pageLimit: input.pageLimit,
    redact: value => redactor.redactJson(value) });
}

async function observe(input) {
  const { app, lifecycle, executions, sessions, binding, runId } = composition;
  if (input.runId !== runId || !touched.has(input.missionId)) {
    throw Object.assign(new Error('Observation does not belong to this original task.'), {
      code: 'RUN_RUNTIME_MISMATCH', status: 409,
    });
  }
  if (input.scope.kind === 'invocation' && input.after !== undefined) {
    throw Object.assign(new Error('A member observation cannot use a Mission event cursor.'), {
      code: 'PRAGMA_OBSERVATION_SCOPE_INVALID', status: 400,
    });
  }
  if (observations.has(input.id)) throw new Error('This observation is already registered.');
  const abort = new AbortController();
  let resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const observation = { abort, missionId: input.missionId, completion: undefined };
  // Register before any async read: a cancelled HTTP preparation can already
  // detach this handle without racing a later subscription into existence.
  observations.set(input.id, observation);
  let established = false;
  let executionId;
  const send = event => new Promise((resolve, reject) => {
    const frame = redactor.redactJson({ type: 'observation', id: input.id,
      runId, missionId: input.missionId, executionId, event });
    const line = `${JSON.stringify(frame)}\n`;
    // Match the existing Sidecar's 4 MiB stdio reader. An oversized source
    // closes this disposable observation, never the task's shared RPC pipe.
    if (Buffer.byteLength(line, 'utf8') > 4 * 1024 * 1024) {
      reject(Object.assign(new Error('Original observation exceeds the transport frame limit; read its durable source.'), {
        code: 'PRAGMA_OBSERVATION_FRAME_TOO_LARGE', status: 413,
      }));
      return;
    }
    process.stdout.write(line, error => error ? reject(error) : resolve());
  });
  observation.completion = (async () => {
    let output, events;
    let pumpFailure;
    const pumps = [];
    const readObservedSource = async () => {
      const source = await readSource(input);
      if (!source.execution || (executionId && source.execution.executionId !== executionId)) {
        throw Object.assign(new Error('The original current Execution changed or is unavailable.'), {
          code: 'PRAGMA_OBSERVATION_EXECUTION_CHANGED', status: 409,
        });
      }
      return source;
    };
    try {
      const source = await readSource(input);
      if (!source.execution) throw Object.assign(new Error('This original task has no current Execution.'), {
        code: 'PRAGMA_OBSERVATION_EXECUTION_MISSING', status: 409,
      });
      executionId = source.execution.executionId;
      const view = new core.StoredExecutionView(executionId, executions);
      if (input.scope.kind !== 'root' && input.scope.kind !== 'invocation') throw new Error('Unsupported observation scope.');
      if (input.scope.kind === 'invocation' && !(await view.getInvocation(input.scope.invocationId))) {
        throw Object.assign(new Error('The original Invocation does not exist in this Execution.'), {
          code: 'INVOCATION_NOT_FOUND', status: 404,
        });
      }
      // Durable history excludes unfinished output. Reuse Core's bounded
      // replay and original sourceEventId on reentry, not a second token log.
      output = await view.subscribeOutput({ scope: input.scope, sourceScope: { kind: 'root' }, replay: 'history' });
      events = await view.subscribeEvents({ scope: input.scope });
      if (abort.signal.aborted) throw new Error('The observation preparation was detached.');
      // Both original LiveBus subscriptions are already registered. This seed
      // never borrows Clutch and never opens a cold reader or model session.
      const seed = await readObservedSource();
      await send({ kind: 'source', value: seed });
      if (input.scope.kind === 'invocation') {
        // Mission watch follows the latest task turn and exposes its complete
        // journal. A member follows only these already-scoped Core queues.
        let finish;
        const finished = new Promise(resolve => { finish = resolve; });
        const detached = () => finish();
        abort.signal.addEventListener('abort', detached, { once: true });
        const pumpMember = async (subscription, kind) => {
          try {
            for await (const item of subscription) {
              await send({ kind, value: item });
              if (kind === 'execution' && ['human.waiting', 'human.resumed', 'invocation.queued',
                'invocation.started', 'invocation.succeeded', 'invocation.failed',
                'invocation.interrupted', 'invocation.cancelled'].includes(item.type)) {
                const current = await readObservedSource();
                await send({ kind: 'source', value: current });
                if (shared.isTerminalExecutionStatus(current.invocations[0].status)) finish();
              }
            }
          } catch (error) {
            pumpFailure ??= error;
            abort.abort();
          } finally {
            // Queue closure alone is not member completion. The outer reader
            // checks the exact durable state after both queues have drained.
            finish();
          }
        };
        try {
          if (abort.signal.aborted) throw new Error('The observation preparation was detached.');
          established = true;
          resolveReady({ missionId: input.missionId, executionId, scope: input.scope });
          pumps.push(pumpMember(output, 'output'), pumpMember(events, 'execution'));
          if (shared.isTerminalExecutionStatus(seed.invocations[0].status)) finish();
          await finished;
          await Promise.all([output.close(), events.close()]);
          await Promise.all(pumps);
          if (pumpFailure) throw pumpFailure;
          const final = abort.signal.aborted ? undefined : await readObservedSource();
          if (abort.signal.aborted) {
            await send({ kind: 'done', value: { status: 'detached', observedStatus: 'detached' } });
            return;
          }
          if (!shared.isTerminalExecutionStatus(final.invocations[0].status)) {
            throw Object.assign(new Error('The original member observation ended before its terminal state.'), {
              code: 'PRAGMA_OBSERVATION_INTERRUPTED', status: 502,
            });
          }
          await send({ kind: 'source', value: final });
          await send({ kind: 'done', value: { status: 'completed', observedStatus: final.invocations[0].status } });
          return;
        } finally {
          abort.signal.removeEventListener('abort', detached);
        }
      }
      const pump = async (subscription, kind) => {
        try {
          for await (const item of subscription) await send({ kind, value: item });
        } catch (error) {
          pumpFailure = error;
          abort.abort();
        }
      };
      const result = await app.watchMission({ missionId: input.missionId,
        ...(input.after === undefined ? { replay: 50 } : { after: input.after }),
        until: 'terminal', signal: abort.signal,
        onEvent: async event => {
          if (!established) {
            // The first native callback follows cursor/scope validation, but
            // precedes its possibly unbounded durable replay. Release the
            // HTTP reader now, not at watch.ready after replay has finished.
            established = true;
            resolveReady({ missionId: input.missionId, executionId, scope: input.scope });
            pumps.push(pump(output, 'output'), pump(events, 'execution'));
          }
          await send({ kind: 'mission', value: event });
          // Human waiting is an active task, not the end of its observation.
          // Member interruption also invalidates its human request without
          // manufacturing an answer. Use the same original watch boundary.
          if (['human.waiting', 'human.resumed', 'invocation.queued', 'invocation.started',
            'invocation.succeeded', 'invocation.failed', 'invocation.interrupted', 'invocation.cancelled'].includes(event.type)) {
            await send({ kind: 'source', value: await readObservedSource() });
          }
        } });
      // Closing the native queues drains their already accepted items. An
      // Execution's final projection is read only after those pumps settle.
      await Promise.all([output.close(), events.close()]);
      await Promise.all(pumps);
      if (pumpFailure) throw pumpFailure;
      if (result.status !== 'detached') await send({ kind: 'source', value: await readObservedSource() });
      // `completed` describes this observation, never a success inferred from
      // answering or approval. Keep the original terminal result as-is.
      await send({ kind: 'done', value: result });
    } finally {
      abort.abort();
      try {
        await Promise.all([output?.close(), events?.close()]);
        await Promise.all(pumps);
      } finally {
        observations.delete(input.id);
      }
    }
  })().catch(async error => {
    if (!established) rejectReady(error);
    else await send({ kind: 'error', error: encodeError(error) });
  });
  // A transport failure remains visible to the existing Host error path; it
  // must not become an unhandled subscription rejection.
  void observation.completion.catch(closeFailed);
  return await ready;
}

async function unobserve({ id, missionId }) {
  const observation = observations.get(id);
  if (observation) {
    if (observation.missionId !== missionId) throw new Error('Observation Mission mismatch.');
    observation.abort.abort();
    await observation.completion;
  }
  return { detached: true };
}

async function shutdown() {
  if (closing) return await closing;
  closing = (async () => {
    if (!composition) return;
    const watching = [...observations.values()];
    for (const observation of watching) observation.abort.abort();
    await Promise.all(watching.map(observation => observation.completion));
    for (const handle of runs.values()) {
      const pending = await host.readPendingInteraction(composition.executions, handle.executionId, handle.missionId, new Map());
      if (pending) await handle.checkpointWaitingHuman();
      else await handle.cancel('YUNBAO_HOST_CLOSED');
      await handle.outcome;
    }
    if (continuationAccepted && !settling) {
      const missionId = [...touched][0];
      const executionId = await composition.control.resolveExecutionTarget({ missionId });
      if (executionId) {
        const pending = await host.readPendingInteraction(composition.executions, executionId, missionId, new Map());
        if (pending) await composition.control.checkpointWaitingHuman({ missionId, executionId });
        else {
          const submission = await composition.commands.submit({ missionId, requestId: randomUUID(), kind: 'interrupt',
            expectedExecutionId: executionId, payload: { kind: 'interrupt', reason: 'YUNBAO_HOST_CLOSED' } });
          await composition.commands.waitForTerminal({ missionId, requestId: submission.command.request.requestId, timeoutMs: 10_000 });
          await composition.control.waitExecution({ missionId, executionId });
        }
      }
      await continuedSettlement;
    }
    await closeContinuedProjection();
    for (const missionId of touched) {
      await composition.control.release(missionId);
      await composition.lifecycle.ownerScope.release(missionId);
    }
  })();
  return await closing;
}

async function dispatch(frame) {
  if (frame.method === 'boot') return await boot(frame.input);
  if (frame.method === 'shutdown') { await shutdown(); return; }
  if (frame.method === 'unobserve') return await unobserve(frame.input);
  if (!composition) throw new Error('The original Host is unavailable.');
  if (closing) throw Object.assign(new Error('The original Host is settling; read its durable source.'), {
    code: 'PRAGMA_HOST_SETTLING', status: 409,
  });
  const { app, executor, definitions, binding, projectPin } = composition;
  const input = frame.input;
  switch (frame.method) {
    case 'start': {
      if (touched.size) throw new Error('This Host already accepted its independent task.');
      const kind = binding.executorKind ?? 'team';
      const id = projectPin || binding.builtin === 'authoring' ? executor.id : input.requestId.replaceAll('-', '').slice(0, 16);
      const descriptor = descriptorFor({ kind, id }, input.title, projectPin);
      definitions.set(id, { descriptor, definition: executor });
      const workspace = await app.resolveWorkspace(binding.workspace.workspace_path);
      const promptInput = kind === 'flow' ? binding.flowInput
        : { text: input.prompt, attachments: binding.acceptedUser.attachments ?? [],
          ...(binding.acceptedUser.responseMaxChars === undefined ? {}
            : { responseMaxChars: binding.acceptedUser.responseMaxChars }) };
      const handle = await composition.run.start({ requestId: input.requestId, command: `${kind}.run`,
        executor: descriptor.ref, ...(projectPin ? { project: { projectId: projectPin.projectId, revision: projectPin.revision } } : {}),
        workspace, prompt: input.prompt, input: promptInput, detach: false },
      { onHumanInteraction: async () => ({ kind: 'await_external_response' }) });
      touched.add(handle.missionId);
      composition.runId = input.runId;
      runs.set(handle.missionId, handle);
      try {
        await port('accepted', { missionId: handle.missionId });
      } catch (error) {
        await handle.cancel('YUNBAO_TASK_BINDING_FAILED');
        await handle.outcome;
        runs.delete(handle.missionId);
        throw error;
      }
      void handle.outcome.then(async outcome => {
        runs.delete(handle.missionId);
        // Do not let automatic Host exit truncate the final original watch
        // barrier, output queue or source read. No long watch is in `requests`.
        // A terminal receipt is not enough: final projection has already been
        // awaited through detach:false before closing the same original owner.
        await finishTask(outcome);
      }).catch(async error => {
        runs.delete(handle.missionId);
        emit({ type: 'host-error', error: encodeError(error) });
        await closeTransport().catch(closeFailed);
        process.exitCode = 1;
      });
      return { missionId: handle.missionId, executionId: handle.executionId, disposition: handle.disposition };
    }
    case 'continue':
    case 'resume': {
      if (touched.size) throw new Error('This Host already accepted its independent task.');
      const { command, runId } = input;
      const original = await checkSavedTarget(command, true);
      const workspace = await app.resolveWorkspace(binding.workspace.workspace_path);
      if (workspace.identityHash !== original.pin.workspace.identityHash) throw Object.assign(new Error('原工作区身份已变化；未启动替代任务。'), {
        code: command.kind === 'respond' ? 'PRAGMA_RESPONSE_TARGET_CHANGED' : 'PRAGMA_CONTINUE_TARGET_CHANGED', status: 409,
      });
      definitions.set(original.pin.executor.ref.id, {
        descriptor: descriptorFor(original.pin.executor.ref, binding.coordinator?.role.name ?? executor.id, projectPin), definition: executor,
      });
      composition.runId = runId;
      composition.bindAuthoringMission(command.missionId);
      touched.add(command.missionId);
      const submission = await composition.commands.submit(command);
      continuationAccepted = true;
      return submission;
    }
    case 'submit':
      if (!['interrupt', 'respond', 'steer'].includes(input.kind)) throw new Error('This command is not implemented by the product Host.');
      return await composition.commands.submit(input);
    case 'source': return await readSource(input);
    case 'operation': return await composition.commands.waitForTerminal({ ...input, timeoutMs: 10_000 });
    case 'query': return await app.queryMission({ limit: 100, ...input });
    case 'observe':
      if (settling) throw Object.assign(new Error('The original task Host is settling; read its durable source.'), {
        code: 'PRAGMA_HOST_NOT_ACTIVE', status: 409,
      });
      return await observe(input);
    default: throw new Error('Unknown task Host request.');
  }
}

lines.on('line', line => {
  let frame;
  try { frame = JSON.parse(line); } catch (error) {
    emit({ type: 'host-error', error: encodeError(error) });
    return;
  }
  if (frame.type === 'port-result') {
    const waiting = ports.get(frame.id);
    if (!waiting) { emit({ type: 'host-error', error: encodeError(new Error('Unknown original port reply.')) }); return; }
    ports.delete(frame.id);
    if (frame.error) waiting.reject(frame.error);
    else waiting.resolve(frame.value);
    return;
  }
  const task = dispatch(frame).then(
    value => emit({ type: 'reply', id: frame.id, value: redactor.redactJson(value ?? null) }),
    error => emit({ type: 'reply', id: frame.id, error: encodeError(error) }));
  requests.add(task);
  void task.finally(() => requests.delete(task));
});

async function closeTransport() {
  // EOF cannot satisfy port requests. Reject them before cancellation/settlement.
  for (const [id, waiting] of ports) {
    // A rejected JS Promise cannot stop a Python-owned command. Preserve the
    // exact port cancellation path even when EOF precedes the SDK's abort.
    emit({ type: 'port-cancel', id });
    waiting.reject(new Error(waiting.command
      ? '命令传输已断开，执行结果未确认；可能已修改文件或外部资源，请核对后继续，未自动重新执行。'
      : 'Yunbao transport closed.'));
  }
  ports.clear();
  await shutdown();
  await Promise.all(requests);
  lines.close();
  process.stdin.destroy();
}
function closeFailed(error) {
  emit({ type: 'host-error', error: encodeError(error) });
  process.exitCode = 1;
}
lines.on('close', () => { void closeTransport().catch(closeFailed); });
process.once('SIGTERM', () => { void closeTransport().catch(closeFailed); });

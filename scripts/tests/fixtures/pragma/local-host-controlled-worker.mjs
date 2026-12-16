/** Isolated Host wrapper. Original SDK owns commands, queues, leases and execution.
 * This executable is not a production service or a second scheduler.
 * Python ports deliberately use the fixture registry/configuration, never formal Home.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { readPragmaTaskSource } from '../../../pragma-mission-source.mjs';
import { loadPragmaSdk } from '../../../../vendor/pragma/host/sdk.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const source = process.env.YUNBAO_PRAGMA_SOURCE;
const bundle = process.env.YUNBAO_PRAGMA_BUNDLE;
const python = process.env.YUNBAO_POLICY_PYTHON;
const owner = process.env.YUNBAO_POLICY_ROOT;
if ((!source && !bundle) || !python || !owner) throw new Error('The isolated SDK and Python owner must be explicit.');
const here = dirname(fileURLToPath(import.meta.url));
const sdk = await loadPragmaSdk({ source, bundle });
const { core, host, shared: { isTerminalExecutionStatus },
  pi: { createPiRuntime },
  parseFrontmatter } = sdk;
const { createWorkmethodProject } = await import(bundle
  ? pathToFileURL(join(bundle, 'host/project-store.mjs')).href
  : '../../../../vendor/pragma/host/project-store.mjs');
const { hostTextResult } = await import(bundle
  ? pathToFileURL(join(bundle, 'host/tool-result.mjs')).href
  : '../../../../vendor/pragma/host/tool-result.mjs');

const emit = frame => process.stdout.write(`${JSON.stringify(frame)}\n`);
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
let composition;
let closing;
const inFlight = new Set();
// Ephemeral handles only; the original Mission/Core stores are the durable owners.
const runs = new Map();
const touchedMissions = new Set();
const checkpointing = new Set();

async function boot(config) {
  if (composition) throw new Error('This Host is already composed.');
  const port = (action, input) => JSON.parse(execFileSync(python, [
    join(here, 'yunbao-local-host-ports-fixture.py'), owner, config.root, action,
    JSON.stringify(input),
  ], { encoding: 'utf8', timeout: 15_000 }));
  const { providers } = port('catalog', { endpoints: config.endpoints });
  const { usage, resources } = port('init', {});
  const acceptedKeys = resources.map(resource => resource.key);
  const explicitKeys = [];
  for (const resource of resources) {
    if (parseFrontmatter(await readFile(resource.path, 'utf8')).frontmatter['disable-model-invocation'] === true) {
      explicitKeys.push(resource.key);
    }
  }
  const runtime = createPiRuntime({
    resourcePolicy: { explicitOnly: true, agentDir: join(config.root, 'pi-config') },
    modelProviders: {
      listProviders: async () => providers,
      resolveProvider: async id => {
        const value = port('resolve', { endpoints: config.endpoints, id });
        if (value.error) throw new Error(value.message);
        return value;
      },
    },
    chatModelPolicy: {
      configureModel: () => ({ compat: { supportsReasoningEffort: true },
        thinkingLevelMap: { low: 'low', high: 'high', max: 'max' } }),
      requestFields: async (model, level) => {
        const value = port('fields', { endpoints: config.endpoints, id: model.providerId, level });
        if (value.error) throw new Error(value.message);
        return value.fields;
      },
    },
  });
  const loggerProvider = core.createNoopLoggerProvider();
  const runtimes = core.createStaticRuntimeResolver({ runtimes: [runtime], defaultRuntimeId: runtime.descriptor.id });
  const common = { description: 'Controlled isolated original Host proof', tags: [], scope: 'test',
    workspace: config.workspace, pragmaHome: config.root, loggerProvider };
  const lead = await core.defineExpert({ ...common, id: config.savedTeam ? '1'.repeat(16) : 'lead', name: 'Coordinator', instructions: 'ROLE_LEAD_ONLY',
    models: { default: { model: { providerId: 'selected-lead', modelId: 'kimi-k3' } } },
  });
  const builder = await core.defineExpert({ ...common, id: config.savedTeam ? '2'.repeat(16) : 'builder', name: 'Builder', instructions: `ROLE_BUILDER_ONLY\n${usage}`,
    models: { default: { model: { providerId: 'selected-builder', modelId: 'kimi-k3' } } },
    toolPolicy: { mode: 'allow', allowedTools: ['read_skill', 'verify_artifact'] },
    tools: [{ name: 'read_skill', description: 'Read the exact accepted original method.',
      inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'], additionalProperties: false },
      call: async args => {
        const result = port('read_skill', { arguments: args, skill_keys: acceptedKeys,
          explicit_skill_keys: explicitKeys, skill_invocations: [] });
        if (result.text.startsWith('Error executing tool:')) throw new Error(result.text);
        return hostTextResult(sdk, result);
      },
    }, { name: 'verify_artifact', description: 'Write one fixture artifact and run the real syntax checker.',
      inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false },
      approval: { mode: 'required', reason: 'Host approval is mandatory before writing the fixture artifact.' },
      call: async args => {
        const artifact = join(config.workspace, 'proof.mjs');
        await writeFile(artifact, `export const proof = ${JSON.stringify(args.value)};\n`, { flag: 'wx' });
        execFileSync(process.execPath, ['--check', artifact], { encoding: 'utf8' });
        return hostTextResult(sdk, { text: 'ACTUAL_HOST_EVIDENCE', details: { artifact: 'proof.mjs', command: 'node --check proof.mjs', exitCode: 0 } });
      },
    }],
  });
  let team;
  if (config.savedTeam) {
    const references = new Map([lead, builder].map(value => [`expert:${value.id}`, {
      value,
      resource: { apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind: 'Expert',
        metadata: { id: value.id, name: value.name, description: common.description, tags: [] },
        spec: { scope: common.scope, instructions: value.instructions, capabilities: [], tools: [] } },
    }]));
    const { projectId, service } = createWorkmethodProject({ sdk, pragmaHome: config.root,
      externalResourceRefs: new Set(references.keys()) });
    if ((await service.get(projectId)).revision === 0) {
      await service.publish({ projectId, expectedRevision: 0, resources: [{
        apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind: 'ExpertTeam',
        metadata: { id: 'b'.repeat(16), name: 'Saved controlled team', description: 'Original Project proof', tags: [] },
        spec: { coordinator: { ref: `expert:${lead.id}` }, members: [{ ref: `expert:${builder.id}` }],
          instructions: 'TEAM_KEEP_ACTUAL_EVIDENCE', contextStores: [],
          delegation: { permissions: { spawn: { [builder.id]: [] }, interact: {} }, maxConcurrency: 2, maxDepth: 3, runtimes: {} } },
      }] });
    }
    const compiled = await service.compile({ projectId, revision: 1, ref: `team:${'b'.repeat(16)}`,
      workspace: config.workspace, environmentId: 'controlled-fixture', runtimes,
      rootExecutionOverride: { runtimeId: runtime.descriptor.id,
        modelSelection: { model: { providerId: 'selected-lead', modelId: 'kimi-k3' } } },
      resolveExternalInvocable: async ref => references.get(ref),
      adapterHost: { bindings: { resolve: async () => undefined },
        resolveArtifact: async () => { throw new Error('No implicit fixture artifacts.'); },
        resolveSecret: async () => undefined },
    });
    team = compiled.value;
    emit({ type: 'probe', stage: 'project-loaded', projectId, revision: 1,
      teamId: team.id, coordinatorId: team.coordinator.id, memberIds: team.members.map(member => member.id) });
  } else {
    team = core.defineExpertTeam({ id: 'controlled-team', coordinator: lead, members: [builder],
      instructions: 'TEAM_KEEP_ACTUAL_EVIDENCE', delegation: {} });
  }
  const descriptor = { schemaVersion: 'pragma.integration-executor/v1', ref: { kind: 'team', id: 'b'.repeat(16) },
    name: 'Controlled Yunbao team fixture', description: 'Isolated Host process proof', source: 'built_in',
    availability: { status: 'ready', blockingCodes: [] }, workspace: { required: true, allowNonGitDirectory: true },
    capabilities: { interactive: true, resumable: true, steerable: false, supportsQueue: false } };
  const definitions = [{ descriptor, definition: team }];
  const lifecycle = host.createLocalHostMissionController({ missionsPath: join(config.root, 'data', 'missions') });
  const { executions, sessions } = host.createLocalHostCoreStores({ pragmaHome: config.root });
  const runExecutor = host.createCoreRunExecutorPort({ pragmaHome: config.root, executions, sessions,
    loggerProvider, runtimes, executors: definitions });
  const originalMission = host.createControllerRunMissionPort(lifecycle.controller, { ownerScope: lifecycle.ownerScope });
  const mission = { ...originalMission,
    append: async (...args) => {
      // Fault injection: Core has stopped while Host final projection is still pending.
      if (config.mode === 'interrupt' && args[2] === 'run.interrupted') {
        emit({ type: 'probe', stage: 'projection-delayed', missionId: args[0], time: Date.now() });
        await new Promise(resolve => setTimeout(resolve, 2_000));
        await lifecycle.ownerScope.assertOwnership(args[0], args[1]);
        emit({ type: 'probe', stage: 'projection-owned', missionId: args[0], liveRun: runs.has(args[0]) });
      }
      return await originalMission.append(...args);
    },
  };
  const pendingCommands = async missionId => (await lifecycle.controller.listOperations({ missionId }))
    .some(operation => operation.state === 'queued' || operation.state === 'applying');
  const control = host.createLocalHostCoreMissionControlAdapter({ pragmaHome: config.root, executions, sessions,
    ownerAccess: runExecutor.ownerAccess,
    loggerProvider, runtimes, executors: definitions, mission, resolveActiveOwner: runExecutor.resolveActiveOwner,
    resolveMissionBinding: async missionId => host.findMissionPinnedBinding(
      (await lifecycle.controller.readSnapshot({ missionId })).events),
    hasPendingMissionCommands: pendingCommands,
    releaseMissionOwner: async missionId => {
      emit({ type: 'probe', stage: 'release-requested', missionId, liveRun: runs.has(missionId), time: Date.now() });
      // Core's event pump is not the outer Host outcome. A live ordinary run
      // still owns projection and releaseAfterLowerLevel; do not fence it.
      if (runs.has(missionId)) return;
      if (!(await pendingCommands(missionId))) await lifecycle.ownerScope.release(missionId);
    },
  });
  const afterOutcome = control.consumer.afterOutcome;
  control.consumer.afterOutcome = async input => {
    if (config.mode === 'interrupt') {
      // Exercise the opposite ordering: Core's event pump has drained but the
      // original Host still owns its delayed durable terminal projection.
      const deadline = Date.now() + 3_000;
      while (await runExecutor.resolveActiveOwner(input.command.missionId)) {
        if (Date.now() >= deadline) throw new Error('The original Core owner did not settle.');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      emit({ type: 'probe', stage: 'command-settled', time: Date.now() });
    }
    return afterOutcome(input);
  };
  const unavailable = async () => { throw new Error('This isolated Host does not bind a shared board.'); };
  // Match the production Host's explicit ports. The Node convenience app owns
  // its own repository and no longer consumes the old injected application.
  const commands = host.createMissionControlApplication({
    controller: lifecycle.controller, ownerScope: lifecycle.ownerScope,
    consumer: control.consumer,
    client: { surface: 'desktop', version: 'isolated-probe', instanceId: randomUUID() },
    assertMission: async missionId => { await lifecycle.query.queryMission({ missionId, view: 'summary', limit: 1 }); },
    assertAcquisitionAllowed: control.assertAcquisitionAllowed,
    resolveStrictTarget: control.resolveStrictTarget,
    resolveExecutionTarget: control.resolveExecutionTarget,
    waitExecution: control.waitExecution,
  });
  const app = host.createLocalHostApplication({
    runtime: { resolver: runtimes },
    integrationCapability: async () => ({
      schemaVersion: 'pragma.integration-capability/v1', protocol: 'pragma.integration/v2',
      readableVersions: ['pragma.integration/v1', 'pragma.integration/v2'], migratableFromVersions: [],
      features: ['run', 'human-interaction', 'idempotency', 'mission.query', 'mission.respond', 'mission.interrupt', 'workspace.resolve'] }),
    workspace: { stat, realpath, access: async (path, mode) => await access(path, mode === 'read' ? constants.R_OK : constants.W_OK) },
    catalog: { listProjects: async () => [], getProjectRevision: async () => undefined,
      listExecutors: async () => [descriptor] },
    missions: { get: async missionId => await lifecycle.controller.readSnapshot({ missionId }),
      list: async () => { throw new Error('This proof does not bind the product task list.'); },
      query: lifecycle.query.queryMission },
    board: { list: unavailable, read: unavailable, search: unavailable },
  });
  const run = host.createLocalHostRunApplication({ executors: runExecutor, mission,
    commandConsumer: control.consumer });
  composition = { app, run, commands, lifecycle, control, config, descriptor, executions, sessions, port };
  return await app.integrationCapability();
}

async function shutdown() {
  if (closing) return await closing;
  closing = (async () => {
    if (!composition) return;
    for (const handle of runs.values()) {
      const execution = await composition.executions.get(handle.executionId);
      if (!execution) throw new Error(`Original execution missing: ${handle.executionId}`);
      if (!checkpointing.has(handle.missionId) && !isTerminalExecutionStatus(execution.status)) {
        await handle.cancel('HOST_TRANSPORT_CLOSED');
      }
      await handle.outcome;
    }
    for (const missionId of touchedMissions) {
      await composition.control.release(missionId);
      await composition.lifecycle.ownerScope.release(missionId);
    }
  })();
  return await closing;
}

async function dispatch(frame) {
  if (frame.method === 'boot') return await boot(frame.input);
  if (frame.method === 'shutdown') {
    await shutdown();
    return;
  }
  if (!composition || closing) throw new Error('Host is not available for this request.');
  const { app, run, commands, config, descriptor, port } = composition;
  const input = frame.input;
  switch (frame.method) {
    case 'run': {
      const workspace = await app.resolveWorkspace(config.workspace);
      const { runId, ...nativeRequest } = input;
      const handle = await run.start({ ...nativeRequest, command: 'team.run', executor: descriptor.ref, workspace, detach: false }, {
        onEvent: event => emit({ type: 'event', requestId: input.requestId, event }),
        onHumanInteraction: async interaction => {
          if (config.mode === 'checkpoint' && !closing) {
            checkpointing.add(interaction.missionId);
            return { kind: 'checkpoint' };
          }
          return { kind: 'await_external_response' };
        },
      });
      touchedMissions.add(handle.missionId);
      runs.set(handle.missionId, handle);
      try {
        port('register_task', { runId, missionId: handle.missionId,
          workspacePath: workspace.canonicalPath, title: nativeRequest.prompt.slice(0, 24) });
      } catch (error) {
        // A product write failure is not a successful start receipt. Keep the
        // original request identity and stop work through the original handle.
        await handle.cancel('PRODUCT_TASK_BINDING_FAILED');
        await handle.outcome;
        throw error;
      }
      void handle.outcome.then(outcome => {
        runs.delete(handle.missionId);
        checkpointing.delete(handle.missionId);
        emit({ type: 'outcome', requestId: input.requestId, outcome });
      }).catch(error => { emit({ type: 'host-error', requestId: input.requestId, error: encodeError(error) }); });
      if (closing) {
        await handle.cancel('HOST_TRANSPORT_CLOSED');
        await handle.outcome;
      }
      return { missionId: handle.missionId, executionId: handle.executionId, disposition: handle.disposition };
    }
    case 'query': return await app.queryMission({ limit: 100, ...input });
    case 'task_record': return port('task_record', input);
    case 'api_source': return port('api_source', input);
    case 'source': return await readPragmaTaskSource({ ...input,
      getRunRecord: runId => port('task_record', { runId }),
      queryMission: request => app.queryMission(request),
      readMissionSnapshot: request => composition.lifecycle.controller.readSnapshot(request),
      readSession: id => composition.sessions.get(id), listPrompts: id => composition.sessions.listPrompts(id),
      listSessionEvents: id => composition.sessions.listEvents(id),
      openExecutionView: executionId => new core.StoredExecutionView(executionId, composition.executions),
      redact: value => host.createRunRedactor().redactJson(value),
    });
    case 'submit':
      touchedMissions.add(input.missionId);
      return await commands.submit(input);
    case 'operation': return await commands.waitForTerminal({ ...input, timeoutMs: 10_000 });
    case 'execution': return await commands.waitExecution(input);
    default: throw new Error(`Unsupported controlled Host method: ${frame.method}`);
  }
}

function encodeError(error) {
  const original = host.IntegrationErrorSchema.safeParse(error);
  if (original.success) return original.data;
  return { code: 'HOST_TRANSPORT_ERROR', message: error instanceof Error ? error.message : String(error) };
}

lines.on('line', line => {
  let frame;
  try { frame = JSON.parse(line); } catch (error) { emit({ type: 'host-error', error: encodeError(error) }); return; }
  const task = dispatch(frame).then(value => emit({ type: 'reply', id: frame.id, value }),
    error => emit({ type: 'reply', id: frame.id, error: encodeError(error) }));
  inFlight.add(task);
  void task.finally(() => inFlight.delete(task));
});
async function closeTransport() {
  await shutdown();
  await Promise.all(inFlight);
  lines.close();
  process.stdin.destroy();
}
lines.on('close', () => { void closeTransport().catch(error => { process.stderr.write(`${JSON.stringify(encodeError(error))}\n`); process.exitCode = 1; }); });
process.once('SIGTERM', () => { void closeTransport().catch(error => { process.stderr.write(`${JSON.stringify(encodeError(error))}\n`); process.exitCode = 1; }); });

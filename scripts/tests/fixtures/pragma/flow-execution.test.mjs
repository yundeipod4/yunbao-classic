/** Original Project compiler + Flow execution/recovery, with a scripted Runtime.
 * No provider credentials, product Home, replacement scheduler or UI claims.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { loadPragmaSdk } from '../../../../vendor/pragma/host/sdk.mjs';
import { hostTextResult } from '../../../../vendor/pragma/host/tool-result.mjs';

const { YUNBAO_PRAGMA_SOURCE: source, YUNBAO_PRAGMA_BUNDLE: bundle } = process.env;
assert.ok(source || bundle, 'Select an isolated SDK or packaged runtime explicitly.');
const sdk = await loadPragmaSdk({ source, bundle });
const requireSdk = createRequire(join(bundle ? join(bundle, 'sdk') : join(source, 'packages/core'), 'package.json'));
const { defineRuntimeTestDriver } = await import(pathToFileURL(requireSdk.resolve('@pragma/core/testing')).href);
const { createWorkmethodProject } = await import(bundle
  ? pathToFileURL(join(bundle, 'host/project-store.mjs')).href
  : '../../../../vendor/pragma/host/project-store.mjs');
const expertId = '1'.repeat(16);
const flowId = '2'.repeat(16);
const expertRef = `expert:${expertId}`;
const flowRef = `flow:${flowId}`;

const definition = () => ({
  apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind: 'Flow',
  metadata: { id: flowId, name: 'Evidence review', description: 'Produce, review and bounded rework.', tags: [] },
  spec: {
    input: { schema: { type: 'object', properties: { goal: { type: 'string' } },
      required: ['goal'], additionalProperties: false } },
    limits: { maxNodeVisits: 10 },
    graph: {
      start: 'produce',
      steps: {
        produce: { expert: { ref: expertRef }, prompt: { segments: [
          { text: 'Verify the original material: ' }, { variable: { source: 'flow-input', path: ['goal'] } },
        ] } },
        review: { human: { selectionMode: 'single', prompt: { segments: [{ text: 'Accept this evidence?' }] },
          options: [{ value: 'accept', label: 'Accept' }, { value: 'revise', label: 'Revise' }] } },
      },
      transitions: { produce: 'review', review: { route: 'selection',
        cases: { accept: { end: true }, revise: { repeat: { loop: 'rework', goto: 'produce' } } },
        fallback: { fail: 'Unknown review choice' } } },
      loops: { rework: { entry: 'produce', maxIterations: 2, onLimit: { fail: 'Rework limit reached' } } },
    },
  },
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'yunbao-flow-execution-'));
  const pragmaHome = join(root, 'native');
  const calls = [];
  const handles = [];
  const cleanup = [];
  const loggerProvider = sdk.core.createNoopLoggerProvider();
  const runtime = defineRuntimeTestDriver({
    descriptor: { id: 'flow-fixture', kind: 'fixture', displayName: 'Scripted Flow test' },
    createSession: context => ({ context, id: context.systemSessionId }),
    readSession: session => ({ runtimeSessionId: session.id }),
    async startTurn(session, turn) {
      assert.equal(session.context.agent.id, expertId);
      assert.match(turn.rawQuery, /Verify the original material: ORIGINAL_EVIDENCE/);
      const tool = session.context.agent.tools.find(item => item.name === 'write_evidence');
      assert.ok(tool, 'The original Expert runner must expose its managed tool.');
      const result = await tool.call({}, turn.signal, { execution: session.context.request.executionContext });
      assert.notEqual(result.isError, true);
      const text = sdk.core.getToolResultText ? sdk.core.getToolResultText(result) : result.text;
      calls.push({ expertId: session.context.agent.id, prompt: turn.rawQuery, result: text });
      turn.stream.write({ runId: turn.runId, source: turn.source, type: 'message.delta',
        payload: { role: 'assistant', contentType: 'text', delta: text } });
      return { outputText: text, runtimeSessionId: session.id };
    },
    mapEvent: () => ({ events: [] }), cancelTurn: () => {}, closeSession: () => {},
  });
  const runtimes = sdk.core.createStaticRuntimeResolver({ runtimes: [runtime], defaultRuntimeId: runtime.descriptor.id });
  const expert = await sdk.core.defineExpert({ id: expertId, name: 'Evidence writer', description: 'Fixture only',
    tags: [], scope: 'Use original material', instructions: 'Preserve evidence.', workspace: root, pragmaHome, loggerProvider,
    tools: [{ name: 'write_evidence', description: 'Write a numbered isolated evidence file.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      call: async () => {
        const material = await readFile(join(root, 'material.txt'), 'utf8');
        const name = `report-${calls.length + 1}.txt`;
        await writeFile(join(root, name), material, { flag: 'wx' });
        return hostTextResult(sdk, { text: name, details: { path: join(root, name), content: material } });
      } }],
  });
  await writeFile(join(root, 'material.txt'), 'ORIGINAL_EVIDENCE\n');
  const externalResourceRefs = new Set([expertRef]);
  const openProject = () => createWorkmethodProject({ sdk, pragmaHome, externalResourceRefs });
  const { service, projectId } = openProject();
  const external = { value: expert,
    resource: { apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind: 'Expert',
      metadata: { id: expertId, name: 'Evidence writer', description: 'Fixture only', tags: [] },
      spec: { scope: 'Use original material', instructions: 'Preserve evidence.', capabilities: [], tools: [] } } };
  const compile = async (revision = 1) => (await openProject().service.compile({ projectId, revision, ref: flowRef,
    workspace: root, pragmaHome, environmentId: 'test', runtimes, loggerProvider,
    resolveExternalInvocable: async ref => ref === expertRef ? external : undefined,
    adapterHost: { resolveBinding: async () => undefined, resolveSecret: async () => undefined,
      resolveArtifact: async () => { throw new Error('No implicit artifacts'); } },
  })).value;
  const { executions, sessions } = sdk.host.createLocalHostCoreStores({ pragmaHome });
  const app = () => sdk.core.createPragma({ pragmaHome, runtimes, loggerProvider,
    executionStore: executions, expertSessionStore: sessions });
  const track = handle => {
    // Flow.result follows durable terminal state, not the lifetime of this handle.
    const outcome = handle.result.then(value => ({ value }), error => ({ error }));
    handles.push({ handle, outcome });
    return { handle, outcome };
  };
  t.after(async () => {
    for (const close of cleanup.reverse()) await close();
    const latest = new Map(handles.map(entry => [entry.handle.executionId, entry]));
    for (const { handle } of latest.values()) {
      const state = await handle.getState();
      if (!['succeeded', 'failed', 'cancelled', 'interrupted'].includes(state.status)) {
        await handle.cancel('Fixture cleanup');
      }
    }
    await Promise.all(handles.map(entry => entry.outcome));
    await rm(root, { recursive: true, force: true });
  });
  return { root, pragmaHome, calls, service, projectId, compile, app, track, runtimes, loggerProvider, cleanup };
}

async function waitFor(read, description) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(20);
  }
  throw new Error(`Timed out: ${description}`);
}

async function pending(handle, previous = new Set()) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const { items } = await handle.listEvents({ scope: { kind: 'all' }, limit: 1000 });
    const request = items.find(event => event.type === 'human.requested' && !previous.has(event.data.interactionId));
    if (request && items.some(event => event.type === 'human.waiting' && event.data.interactionId === request.data.interactionId)) {
      return request.data.interactionId;
    }
    await delay(20);
  }
  throw new Error('The original Flow did not reach the expected human review.');
}

const answer = (handle, interactionId, value, requestId) => handle.respondToHumanInteraction(interactionId,
  { kind: 'user_question', answered: true, answers: { 'Accept this evidence?': value } }, { requestId });

test('compiled Project Flow checkpoints and recovers the same execution without replaying completed work', { timeout: 30_000 }, async t => {
  const f = await fixture(t);
  await f.service.publish({ projectId: f.projectId, expectedRevision: 0, resources: [definition()] });
  const original = f.track(await f.app().flows.start(await f.compile(), { input: { goal: 'ORIGINAL_EVIDENCE' } }));
  const first = await pending(original.handle);
  assert.equal(f.calls.length, 1);
  assert.equal(await readFile(join(f.root, 'report-1.txt'), 'utf8'), 'ORIGINAL_EVIDENCE\n');
  await original.handle.checkpointWaitingHuman();
  assert.equal((await original.handle.getState()).status, 'waiting');
  assert.equal(await sdk.core.createFileExpertSessionStore({ pragmaHome: f.pragmaHome }).get(original.handle.executionId), undefined);

  const changed = definition();
  changed.spec.graph.steps.produce.prompt.segments = [{ text: 'CHANGED_LIBRARY_PROMPT' }];
  await f.service.applyChangeSet({ projectId: f.projectId, changeSet: { baseRevision: 1, upserts: [changed] } });
  await assert.rejects(f.app().flows.recover(await f.compile(2), { executionId: original.handle.executionId }), /definition graph mismatch/);
  const recovered = f.track(await f.app().flows.recover(await f.compile(1), { executionId: original.handle.executionId }));
  assert.equal(recovered.handle.executionId, original.handle.executionId);
  assert.equal(f.calls.length, 1);
  await answer(recovered.handle, first, 'revise', 'review-revise');
  const second = await pending(recovered.handle, new Set([first]));
  assert.equal(f.calls.length, 2);
  assert.equal(await readFile(join(f.root, 'report-2.txt'), 'utf8'), 'ORIGINAL_EVIDENCE\n');
  await answer(recovered.handle, second, 'accept', 'review-accept');
  assert.deepEqual(await recovered.outcome, { value: { selection: 'accept' } });
  assert.deepEqual(await original.outcome, { value: { selection: 'accept' } });
  assert.equal((await recovered.handle.getState()).status, 'succeeded');
  const events = (await recovered.handle.listEvents({ scope: { kind: 'all' }, limit: 1000 })).items;
  assert.equal(events.filter(event => event.type === 'human.requested').length, 2);
  assert.equal(events.filter(event => event.type === 'human.responded').length, 2);
  assert.deepEqual((await readdir(f.root)).filter(name => name.startsWith('report-')).sort(), ['report-1.txt', 'report-2.txt']);
});

test('declared rework limit fails instead of silently creating a third artifact or reporting success', { timeout: 30_000 }, async t => {
  const f = await fixture(t);
  await f.service.publish({ projectId: f.projectId, expectedRevision: 0, resources: [definition()] });
  const execution = f.track(await f.app().flows.start(await f.compile(), { input: { goal: 'ORIGINAL_EVIDENCE' } }));
  const seen = new Set();
  for (let index = 0; index < 2; index++) {
    const interaction = await pending(execution.handle, seen);
    seen.add(interaction);
    await answer(execution.handle, interaction, 'revise', `revise-${index}`);
  }
  assert.match((await execution.outcome).error?.message ?? '', /Rework limit reached/);
  assert.equal((await execution.handle.getState()).status, 'failed');
  assert.equal(f.calls.length, 2);
  assert.deepEqual((await readdir(f.root)).filter(name => name.startsWith('report-')).sort(), ['report-1.txt', 'report-2.txt']);
});

test('invalid cycles and missing original references are rejected before Project publication', async t => {
  const f = await fixture(t);
  const cycle = definition();
  cycle.spec.graph.transitions.review = 'produce';
  cycle.spec.graph.loops = {};
  await assert.rejects(f.service.publish({ projectId: f.projectId, expectedRevision: 0, resources: [cycle] }));
  const missing = definition();
  missing.spec.graph.steps.produce.expert.ref = `expert:${'3'.repeat(16)}`;
  await assert.rejects(f.service.publish({ projectId: f.projectId, expectedRevision: 0, resources: [missing] }));
  assert.equal((await f.service.get(f.projectId)).revision, 0);
  assert.equal(f.calls.length, 0);
});

test('original Local Host checkpoints a Project Flow, reads its product source and applies one exact recovered human receipt', { timeout: 45_000 }, async t => {
  const f = await fixture(t);
  const published = await f.service.publish({ projectId: f.projectId, expectedRevision: 0, resources: [definition()] });
  const descriptor = { schemaVersion: 'pragma.integration-executor/v1', ref: { kind: 'flow', id: flowId },
    name: 'Evidence review', description: 'Original Project Flow', source: 'project',
    project: { projectId: f.projectId, revision: 1, fingerprint: published.projectFingerprint },
    availability: { status: 'ready', blockingCodes: [] }, workspace: { required: true, allowNonGitDirectory: true },
    capabilities: { interactive: true, resumable: true, steerable: false, supportsQueue: false } };
  const executors = [{ descriptor, definition: await f.compile() }];
  const { executions, sessions } = sdk.host.createLocalHostCoreStores({ pragmaHome: f.pragmaHome });
  const controller = sdk.host.createMissionControllerStore({ missionsPath: join(f.pragmaHome, 'data/missions') });
  const ownerScope = sdk.host.createMissionOwnerScope({ controller });
  const runExecutor = sdk.host.createCoreRunExecutorPort({ pragmaHome: f.pragmaHome, runtimes: f.runtimes,
    loggerProvider: f.loggerProvider, executions, sessions, executors });
  const binding = { executorKind: 'flow', project: { projectId: f.projectId, revision: 1, ref: flowRef },
    workspace: { workspace_path: f.root }, permissionMode: 'auto_edit',
    acceptedUser: { messageId: randomUUID(), text: 'Produce and review ORIGINAL_EVIDENCE' },
    members: [{ role: { id: 'fixture-expert', pragmaResourceId: expertId, name: 'Evidence writer' },
      modelSelection: { model: { providerId: 'fixture', modelId: 'scripted' } } }] };
  const originalMission = sdk.host.createControllerRunMissionPort(controller, { ownerScope });
  const run = sdk.host.createLocalHostRunApplication({ executors: runExecutor,
    mission: { ...originalMission, ensurePinnedBinding: async input => {
      await originalMission.ensurePinnedBinding(input);
      await originalMission.append(input.missionId, input.guard, 'yunbao.resources.bound', binding);
    } } });
  const workspace = { schemaVersion: 'pragma.integration-workspace/v1', requestedPath: f.root,
    canonicalPath: f.root, displayName: 'isolated fixture', identityHash: `sha256:${'d'.repeat(64)}`,
    access: { exists: true, readable: true, writable: true }, source: 'explicit' };
  const request = { requestId: randomUUID(), command: 'flow.run', executor: descriptor.ref,
    project: { projectId: f.projectId, revision: 1 }, input: { goal: 'ORIGINAL_EVIDENCE' }, workspace, detach: false };
  await assert.rejects(run.start({ ...request, input: {} }), error => error.code === 'INPUT_SCHEMA_INVALID');
  assert.equal(f.calls.length, 0);
  const started = await run.start(request, { onHumanInteraction: async () => ({ kind: 'checkpoint' }) });
  f.cleanup.push(async () => {
    if ((await executions.get(started.missionId))?.status === 'running') await started.cancel('Fixture cleanup');
    await started.outcome;
  });
  const outcome = await started.outcome;
  assert.equal(outcome.status, 'input_required');
  assert.equal(outcome.executionId, started.missionId);
  assert.equal(f.calls.length, 1);
  assert.equal(await sessions.get(started.missionId), undefined);
  const snapshot = await controller.readSnapshot({ missionId: started.missionId });
  assert.equal(snapshot.snapshot.lease, undefined);
  assert.equal(sdk.host.findMissionPinnedBinding(snapshot.events).command, 'flow.run');
  const pendingRequest = snapshot.events.find(event => event.type === 'human.interaction.requested').data;

  // Real packaged reader in a separate process, with no Host, PATH credentials,
  // synthetic Session or product database. Reading never resumes the Flow.
  const cold = async (input, missionId = started.missionId) => {
    // Keep the original controller's async finalization free to settle locks;
    // a synchronous child wait would suspend that owner in the parent process.
    const child = spawn(join(bundle, 'bin/node'), [join(bundle, 'host/read-source.mjs')], {
      timeout: 10_000, env: { ...process.env, PATH: '', HOME: f.root, NODE_OPTIONS: '', NODE_PATH: '' },
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const closed = once(child, 'close');
    child.stdin.end(JSON.stringify({ pragmaHome: f.pragmaHome,
      record: { run_id: 'flow-reader-test', runtime_ref: { runtime: 'pragma',
        missionId, workspacePath: f.root } }, ...input }));
    const [status, signal] = await closed;
    assert.equal(signal, null, stderr);
    return { status, ...JSON.parse(stdout) };
  };
  if (bundle) {
    const read = await cold({});
    assert.equal(read.status, 0, JSON.stringify(read.error));
    assert.equal(read.source.execution.executionId, started.missionId);
    assert.equal(read.source.execution.status, 'waiting');
    assert.deepEqual(read.source.issues, []);
    assert.equal(read.source.pendingInteraction.interactionId, pendingRequest.interactionId);
    assert.equal(read.source.acceptedUser.text, binding.acceptedUser.text);
    assert.equal(read.source.historyPage.turns.length, 1);
    assert.equal(read.source.historyPage.complete, true);
    assert.equal(read.source.steerTarget, undefined);
    const member = read.source.invocations.find(invocation => invocation.executorId === expertId);
    assert.ok(member, 'The original Flow node must remain individually readable.');
    const detail = await cold({ executionId: started.missionId, scope: { kind: 'invocation', invocationId: member.invocationId } });
    assert.equal(detail.status, 0, JSON.stringify(detail.error));
    assert.deepEqual(detail.source.invocations.map(item => item.invocationId), [member.invocationId]);
    assert.equal(detail.source.invocations[0].terminalText, 'report-1.txt');
    assert.equal(detail.source.acceptedUser, null);
    assert.equal(detail.source.pendingInteraction, null);
    const response = { requestId: randomUUID(), executionId: started.missionId,
      interactionId: pendingRequest.interactionId, response: { answers: { 'Accept this evidence?': 'accept' } } };
    const prepared = await cold({ humanResponse: response });
    assert.equal(prepared.status, 0, JSON.stringify(prepared.error));
    assert.deepEqual(prepared.humanResponse.binding, binding);
    assert.equal(prepared.humanResponse.pin.command, 'flow.run');
    assert.equal((await cold({ humanResponse: { ...response, interactionId: 'another-question' } })).error.code, 'PRAGMA_RESPONSE_TARGET_CHANGED');
    assert.equal((await cold({ executionId: randomUUID(), scope: { kind: 'invocation', invocationId: member.invocationId } })).error.code,
      'PRAGMA_MEMBER_EXECUTION_NOT_FOUND');
    assert.equal((await cold({ continuation: { requestId: randomUUID(), executionId: started.missionId, prompt: 'Do more' } })).error.code,
      'PRAGMA_CONTINUE_TARGET_CHANGED');
    assert.equal((await controller.readSnapshot({ missionId: started.missionId })).snapshot.eventSequence, snapshot.snapshot.eventSequence);
    assert.equal(f.calls.length, 1);
    assert.equal(await sessions.get(started.missionId), undefined);
  }

  // Recompose from persisted stores and Project revision, with no old active owner.
  const coreControl = sdk.host.createLocalHostCoreMissionControlAdapter({ pragmaHome: f.pragmaHome,
    runtimes: f.runtimes, loggerProvider: f.loggerProvider, executions, sessions,
    resolveActiveOwner: runExecutor.resolveActiveOwner,
    executors: [{ descriptor, definition: await f.compile(1) }],
    mission: sdk.host.createControllerRunMissionPort(controller, { ownerScope }),
    resolveMissionBinding: async missionId => sdk.host.findMissionPinnedBinding((await controller.readSnapshot({ missionId })).events),
    hasPendingMissionCommands: async missionId => (await controller.listOperations({ missionId }))
      .some(operation => ['queued', 'applying'].includes(operation.state)),
    releaseMissionOwner: async missionId => await ownerScope.release(missionId),
  });
  const control = sdk.host.createMissionControlApplication({ controller, ownerScope,
    consumer: coreControl.consumer, assertAcquisitionAllowed: coreControl.assertAcquisitionAllowed,
    waitExecution: coreControl.waitExecution });
  f.cleanup.push(async () => {
    await coreControl.release(started.missionId);
    await ownerScope.release(started.missionId);
  });
  const command = { missionId: started.missionId, requestId: randomUUID(), kind: 'respond',
    payload: { kind: 'respond', response: { answers: { 'Accept this evidence?': 'accept' } } },
    target: { executionId: started.missionId, interactionId: pendingRequest.interactionId } };
  await control.submit(command);
  assert.equal((await control.waitForTerminal({ missionId: started.missionId, requestId: command.requestId, timeoutMs: 10_000 })).state, 'applied');
  // The native settlement worker uses unref timers. Keep the existing durable
  // receipt observer active while waiting, just as the live Host does.
  const [terminal] = await Promise.all([
    control.waitExecution({ missionId: started.missionId, executionId: started.missionId, pollIntervalMs: 10 }),
    waitFor(async () => {
      const current = await controller.readSnapshot({ missionId: started.missionId });
      return current.snapshot.lease === undefined && current.events.some(event => event.type === 'run.succeeded');
    }, 'original Mission settlement and owner release'),
  ]);
  assert.equal(terminal.status, 'succeeded');
  assert.deepEqual(terminal.result, { selection: 'accept' });
  assert.equal((await control.submit(command)).operation.state, 'applied');
  const final = await controller.readSnapshot({ missionId: started.missionId });
  const receipts = final.events.filter(event => event.type === 'human.interaction.resolved');
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].data.missionId, started.missionId);
  assert.equal(receipts[0].data.interactionId, pendingRequest.interactionId);
  assert.equal(receipts[0].data.executionId, started.missionId);
  assert.deepEqual(receipts[0].data.interaction, command.payload.response);
  assert.equal(final.events.filter(event => event.type === 'run.succeeded').length, 1);
  assert.equal(f.calls.length, 1);
  assert.equal(await readFile(join(f.root, 'report-1.txt'), 'utf8'), 'ORIGINAL_EVIDENCE\n');
  if (bundle) {
    const read = await cold({});
    assert.equal(read.status, 0, JSON.stringify(read.error));
    assert.equal(read.source.execution.status, 'succeeded');
    assert.equal(read.source.executorKind, 'flow');
    assert.deepEqual(read.source.execution.output, { type: 'inline', value: { selection: 'accept' } });
    assert.ok(read.source.execution.updatedAt);
    assert.equal(read.source.pendingInteraction, null);
    assert.deepEqual(read.source.issues, []);
    assert.equal(read.source.historyPage.turns.length, 1);
    assert.equal(read.source.interactionReceipts.length, 1);
    assert.equal(read.source.interactionReceipts[0].request.interactionId, pendingRequest.interactionId);
    assert.deepEqual(read.source.interactionReceipts[0].response, command.payload.response);
    assert.equal(f.calls.length, 1);

    const failed = await run.start({ ...request, requestId: randomUUID() }, {
      onHumanInteraction: async () => ({ kind: 'await_external_response' }),
    });
    f.cleanup.push(async () => {
      if ((await executions.get(failed.missionId))?.status === 'running') await failed.cancel('Fixture cleanup');
      await failed.outcome;
      await coreControl.release(failed.missionId);
      await ownerScope.release(failed.missionId);
    });
    const seen = new Set();
    for (let index = 0; index < 2; index++) {
      const question = await waitFor(async () => {
        const current = await sdk.host.readPendingInteraction(executions, failed.missionId, failed.missionId, new Map());
        return current && !seen.has(current.interactionId) ? current : undefined;
      }, 'next original Flow review');
      seen.add(question.interactionId);
      // The product uses native commands with a distinct identity for each
      // answer, not the CLI presentation callback's shared run request ID.
      const requestId = randomUUID();
      await control.submit({ missionId: failed.missionId, requestId, kind: 'respond',
        target: { executionId: failed.missionId, interactionId: question.interactionId },
        payload: { kind: 'respond', response: { answers: { 'Accept this evidence?': 'revise' } } } });
      const operation = await control.waitForTerminal({ missionId: failed.missionId, requestId, timeoutMs: 10_000 });
      assert.equal(operation.state, 'applied', JSON.stringify(operation));
    }
    assert.equal((await failed.outcome).status, 'failed');
    const failedRead = await cold({}, failed.missionId);
    assert.equal(failedRead.status, 0, JSON.stringify(failedRead.error));
    assert.equal(failedRead.source.execution.status, 'failed');
    const failedRoot = failedRead.source.invocations.find(item => item.invocationId === failedRead.source.execution.rootInvocationId);
    assert.equal(failedRoot.agentId, undefined);
    assert.match(failedRoot.error, /Rework limit reached/);
    assert.deepEqual(failedRead.source.issues, []);
    assert.equal(f.calls.length, 3, 'The second Mission stops after its two permitted production visits.');
  }
});

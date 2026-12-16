/** Actual built-in compiler and tools; no model, formal Home or approval bypass. */
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { loadPragmaSdk } from '../../../../vendor/pragma/host/sdk.mjs';
import { createMissionSessionPorts } from '../../../../vendor/pragma/host/mission-sessions.mjs';
import { hostTextResult } from '../../../../vendor/pragma/host/tool-result.mjs';

const { YUNBAO_PRAGMA_SOURCE: source, YUNBAO_PRAGMA_BUNDLE: bundle } = process.env;
assert.ok(source || bundle, 'Select the actual isolated SDK or runtime bundle.');
const sdk = await loadPragmaSdk({ source, bundle });
const { createAuthoringExecutor } = await import(bundle
  ? pathToFileURL(join(bundle, 'host/authoring-executor.mjs')).href
  : new URL('../../../../vendor/pragma/host/authoring-executor.mjs', import.meta.url).href);

async function writable(path) {
  await chmod(path, 0o700);
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) await writable(join(path, entry.name));
    else await chmod(join(path, entry.name), 0o600);
  }
}

for (const permissionMode of ['read_only', 'auto_edit']) test(`authoring ${permissionMode} keeps native policies and exact execution ownership`, async t => {
  const root = await mkdtemp(join(tmpdir(), 'yunbao-authoring-executor-'));
  t.after(async () => { await writable(root); await rm(root, { recursive: true }); });
  const workspace = join(root, 'workspace');
  await mkdir(workspace);
  const runtime = sdk.pi.createPiRuntime({ resourcePolicy: { explicitOnly: true, agentDir: join(root, 'pi') }, env: {},
    modelProviders: { listProviders: async () => [], resolveProvider: async () => { throw new Error('No model in this test.'); } } });
  const expertId = sdk.builtInAgents.BUILT_IN_PRAGMA_ID;
  const executor = await createAuthoringExecutor({ sdk, pragmaHome: join(root, 'native'),
    binding: { executorKind: 'expert', members: [], permissionMode, workspace: { workspace_path: workspace },
      authoringTarget: { projectId: 'workmethods', revision: 3, ref: 'expert:2222222222222222', name: '待修复专家' },
      coordinator: { role: { id: expertId }, modelSelection: { model: { providerId: 'test', modelId: 'test' } } } },
    runtimes: sdk.core.createStaticRuntimeResolver({ runtimes: [runtime], defaultRuntimeId: runtime.descriptor.id }),
    runtimeId: runtime.descriptor.id, loggerProvider: sdk.core.createNoopLoggerProvider(), tools: [],
    readCatalogBindings: async () => ({ models: [], skills: [], externalRefs: [], toolNames: [], unavailable: [] }),
    getMissionId: () => 'mission', readSession: async id => {
      assert.equal(id, 'mission');
      return { executionIds: ['execution'] };
    } });
  assert.equal(executor.id, expertId);
  assert.equal(executor.name, '云宝专家助手');
  assert.match(executor.instructions, /expert:2222222222222222/);
  assert.match(executor.instructions, /"revision":3/);
  assert.match(executor.instructions, /mode: "edit"/);
  const tools = new Map(executor.tools.map(tool => [tool.name, tool]));
  assert.equal(tools.has('start_dsl_draft'), permissionMode === 'auto_edit');
  assert.equal(tools.has('commit_dsl_changes'), permissionMode === 'auto_edit');
  if (permissionMode === 'auto_edit') assert.equal(tools.get('commit_dsl_changes').approval.mode, 'required');
  for (const name of ['create_mission', 'save_automation', 'bash', 'create_flow_draft']) assert.equal(tools.has(name), false);
  const context = { execution: { executionId: 'execution', assertOwnership: async () => {} },
    runContext: { attributes: { [sdk.core.EXECUTION_CURRENT_EXPERT_ID_ATTR]: expertId } } };
  const guide = tools.get('read_authoring_reference');
  const read = () => guide.call({ path: 'references/expert.md' }, undefined, context);
  const textOf = result => sdk.core.getToolResultText ? sdk.core.getToolResultText(result) : result.text;
  assert.match(textOf(await read()), /runtimeProfileRef/);
  assert.match(textOf(await guide.call({ path: 'references/avatars.md' }, undefined, context)), /avatar/i);
  const method = textOf(await guide.call({ path: 'SKILL.md' }, undefined, context));
  for (const tool of ['start_dsl_draft', 'inspect_dsl_draft', 'prepare_dsl_draft', 'commit_dsl_changes']) {
    assert.ok(method.includes(tool), `The packaged guide must describe the callable ${tool}.`);
  }
  if (sdk.builtInAgents.builtInSkill) {
    assert.equal(executor.skills?.skills?.some(skill => skill.name === 'Manage Pragma') ?? false, false);
    assert.doesNotMatch(method, /pragma manage dsl/);
    assert.doesNotMatch(method, /Flow|Evaluation|Automations|--input|--help/);
    assert.match(method, /read_authoring_reference: references\/expert-team\.md/);
    assert.match(textOf(await read()), /read_authoring_reference: references\/avatars\.md/);
  }
  await assert.rejects(guide.call({ path: '../../private.md' }, undefined, context), /Unknown packaged/);
  await assert.rejects(guide.call({ path: 'SKILL.md' }, undefined, {}), /original Expert execution/);
  await assert.rejects(guide.call({ path: 'SKILL.md' }, undefined, { ...context,
    runContext: { attributes: { [sdk.core.EXECUTION_CURRENT_EXPERT_ID_ATTR]: 'another-expert' } } }), /original Expert execution/);
  context.execution.executionId = 'foreign-execution';
  await assert.rejects(read(), /another Mission/);
  context.execution.executionId = 'execution';
  context.execution.assertOwnership = async () => { throw new Error('Execution ownership lost'); };
  await assert.rejects(read(), /ownership lost/);
});

test('native Mission association selects a distinct Session for reads, prompts and ownership', async () => {
  const id = sdk.host.createMissionSessionAssociationResolver ? 'native-session' : 'mission';
  const record = { sessionId: id, status: 'idle', executionIds: ['execution'] };
  let missing = false;
  const ports = createMissionSessionPorts({ sdk,
    controller: { readSnapshot: async ({ missionId }) => {
      assert.equal(missionId, 'mission');
      return { snapshot: { operations: {} }, events: [{ type: 'run.started',
        data: { executionId: 'execution', sessionId: id } }] };
    } }, executions: {}, sessions: {
      get: async target => { assert.equal(target, id); return missing ? undefined : record; },
      listPrompts: async target => { assert.equal(target, id); return ['accepted-prompt']; },
      listEvents: async target => { assert.equal(target, id); return ['original-event']; },
    } });
  assert.equal(await ports.readSession('mission'), record);
  assert.deepEqual(await ports.listPrompts('mission'), ['accepted-prompt']);
  assert.deepEqual(await ports.listSessionEvents('mission'), ['original-event']);
  if (sdk.host.createMissionSessionAssociationResolver) {
    missing = true;
    await assert.rejects(ports.readSession('mission'), { code: 'COMMAND_REJECTED',
      details: { missionId: 'mission', executionId: 'execution', reason: 'session_association_invalid' } });
  }
});

test('Python text results retain native errors and Host details', () => {
  const result = hostTextResult(sdk, { text: 'declined', isError: true, details: { original: 'receipt' } });
  assert.equal(result.isError, true);
  assert.deepEqual(result.details, { original: 'receipt' });
  if (sdk.core.createTextToolResult) {
    assert.deepEqual(result.content, [{ type: 'text', text: 'declined' }]);
    assert.equal(result.text, undefined);
  } else assert.equal(result.text, 'declined');
});

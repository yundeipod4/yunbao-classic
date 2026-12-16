/** Real SDK Project/authoring, using Yunbao's production catalog adapter. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { loadPragmaSdk } from '../../../../vendor/pragma/host/sdk.mjs';

const { YUNBAO_PRAGMA_SOURCE: source, YUNBAO_PRAGMA_BUNDLE: bundle } = process.env;
assert.ok(source || bundle, 'Select the actual isolated SDK or runtime bundle.');
const sdk = await loadPragmaSdk({ source, bundle });
const moduleAt = name => bundle ? pathToFileURL(join(bundle, 'host', name)).href
  : new URL(`../../../../vendor/pragma/host/${name}`, import.meta.url).href;
const { createWorkmethodProject } = await import(moduleAt('project-store.mjs'));
const { createWorkmethodAuthoring } = await import(moduleAt('project-authoring.mjs'));
const { createAuthoringCatalog } = await import(moduleAt('authoring-catalog.mjs'));
const refOf = sdk.ast.canonicalPragmaResourceRef;
const bindings = () => ({ models: [{ key: 'connection', name: '原模型', providerName: 'custom',
  runtimeId: 'cloud-pi-agent', providerId: 'connection', modelId: 'kimi-k3', isDefault: true,
  thinkingLevels: ['low', 'high', 'max'], thinkingLevel: 'low' }],
  skills: [{ key: 'original/first', name: '同名方法', description: '' },
    { key: 'original/second', name: '同名方法', description: '' }],
  toolNames: ['read_file', 'read_skill', 'apply_patch'], unavailable: [] });

async function writable(path) {
  await chmod(path, 0o700);
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) await writable(join(path, entry.name));
    else await chmod(join(path, entry.name), 0o600);
  }
}
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'yunbao-live-authoring-'));
  t.after(async () => { await writable(root); await rm(root, { recursive: true }); });
  const workspacePath = join(root, 'workspace');
  await mkdir(workspacePath);
  const project = createWorkmethodProject({ sdk, pragmaHome: join(root, 'native') });
  const current = bindings();
  const catalog = async () => createAuthoringCatalog({ sdk, bindings: current, snapshot: await project.authoring.get() });
  const port = createWorkmethodAuthoring({ sdk, project: project.authoring, stateRoot: join(root, 'authoring'),
    getCatalog: catalog, systemExperts: { getResource: () => undefined } });
  const missionId = randomUUID();
  const draft = await port.startDslDraft({ missionId, workspacePath,
    targets: [{ mode: 'create', key: 'expert', kind: 'Expert', name: '云宝证据专家', description: '核对实际材料' }] });
  const selected = await catalog();
  const item = draft.resources[0];
  const expert = sdk.interpreter.parsePragmaYaml(await readFile(item.filePath, 'utf8'));
  expert.spec = { ...expert.spec, scope: '按证据判断', instructions: '核对原文后形成结论。',
    runtime: { ref: selected.options.runtimeModels[0].runtimeProfileRef },
    capabilities: selected.options.capabilities.filter(value => value.key !== 'original/second').map(value => ({
      kind: value.kind, ref: value.ref, ...(value.kind === 'tools' ? { tools: ['read_file', 'read_skill'] } : {}) })) };
  const write = async () => writeFile(item.filePath, sdk.interpreter.formatPragmaYaml(expert));
  await write();
  return { current, project, port, catalog, expert, write, owned: { missionId, draftId: draft.draftId } };
}

test('options preserve exact identities, reuse existing definitions and never publish while reading', async t => {
  const f = await fixture(t);
  const first = await f.catalog();
  assert.notEqual(first.options.capabilities[1].ref, first.options.capabilities[2].ref);
  assert.deepEqual((await f.catalog()).options, first.options);
  assert.equal((await f.project.authoring.get()).revision, 0);
  const chosen = [...first.resources.values()].map(item => structuredClone(item));
  for (const item of chosen) {
    item.metadata.id = sdk.core.generatePragmaResourceId();
    if (item.kind === 'Capability' && item.spec.binding.startsWith('binding:yunbao.skill.'))
      item.spec.binding = `binding:yunbao.skill.${item.metadata.id}`;
  }
  await f.project.authoring.apply({ baseRevision: 0, upserts: chosen });
  const next = await f.catalog();
  assert.deepEqual(new Set(next.resources.keys()), new Set(chosen.map(refOf)));
  assert.equal((await f.project.authoring.get()).revision, 1);
});

test('the original transaction saves only selected live dependencies; repeat reads reuse their IDs', async t => {
  const f = await fixture(t);
  const prepared = await f.port.prepareDslDraft(f.owned);
  assert.equal(prepared.status, 'prepared', JSON.stringify(prepared));
  // A direct port invocation tests publication, NOT human approval. Native Core
  // approval is a separate integration test and must not be inferred here.
  await f.port.commit({ missionId: f.owned.missionId, changeSetId: prepared.changeSet.changeSetId, operationId: randomUUID() });
  const snapshot = await f.project.authoring.get();
  assert.equal(snapshot.revision, 1);
  assert.equal(snapshot.resources.length, 4);
  assert.ok(!snapshot.resources.some(item => item.spec.config?.key === 'original/second'));
  assert.equal((await f.catalog()).options.runtimeModels[0].runtimeProfileRef, f.expert.spec.runtime.ref);
});

for (const removed of ['model', 'skill', 'tool']) test(`prepare rechecks a removed ${removed}, without changing the Project`, async t => {
  const f = await fixture(t);
  if (removed === 'model') f.current.models = [];
  if (removed === 'skill') f.current.skills = [];
  if (removed === 'tool') f.current.toolNames = ['apply_patch'];
  const prepared = await f.port.prepareDslDraft(f.owned);
  assert.equal(prepared.status, 'invalid');
  assert.equal((await f.project.authoring.get()).revision, 0);
});

test('commit rechecks missing methods after prepare and does not publish a broken expert', async t => {
  const f = await fixture(t);
  const prepared = await f.port.prepareDslDraft(f.owned);
  assert.equal(prepared.status, 'prepared');
  f.current.skills = [];
  await assert.rejects(f.port.commit({ missionId: f.owned.missionId,
    changeSetId: prepared.changeSet.changeSetId, operationId: randomUUID() }), /capability is unavailable/);
  assert.equal((await f.project.authoring.get()).revision, 0);
});

test('invalid native thinking profiles are not offered as ready or silently rewritten', async t => {
  const f = await fixture(t);
  const current = await f.catalog();
  const profile = structuredClone(current.resources.get(f.expert.spec.runtime.ref));
  profile.spec.config.thinkingLevel = 'ultra';
  await f.project.authoring.apply({ baseRevision: 0, upserts: [profile] });
  const refreshed = await f.catalog();
  assert.ok(!refreshed.readyRuntimeRefs.has(refOf(profile)));
  assert.equal((await f.project.authoring.get()).resources[0].spec.config.thinkingLevel, 'ultra');
});

test('an existing option ID with another binding is never silently trusted or overwritten', async t => {
  const f = await fixture(t);
  const catalog = await f.catalog();
  const selected = catalog.options.capabilities.find(item => item.key === 'original/first');
  const resource = structuredClone(catalog.resources.get(selected.ref));
  resource.spec.config.key = 'foreign/method';
  await f.project.authoring.apply({ baseRevision: 0, upserts: [resource] });
  const refreshed = await f.catalog();
  assert.ok(!refreshed.readyCapabilityRefs.has(selected.ref));
  assert.equal((await f.project.authoring.get()).resources[0].spec.config.key, 'foreign/method');
});

test('a tools capability cannot be misdeclared as a Skill in the authored role', async t => {
  const f = await fixture(t);
  f.expert.spec.capabilities[0] = { ref: f.expert.spec.capabilities[0].ref, kind: 'skill' };
  await f.write();
  assert.equal((await f.port.prepareDslDraft(f.owned)).status, 'invalid');
  assert.equal((await f.project.authoring.get()).revision, 0);
});

test('long catalog previews respect native limits without truncating the exact key', () => {
  const current = bindings();
  current.skills[0] = { key: 'original/first', name: '研究📚'.repeat(35), description: '资料🔎'.repeat(400) };
  const result = createAuthoringCatalog({ sdk, bindings: current, snapshot: { resources: [] } });
  const option = result.options.capabilities.find(item => item.key === 'original/first');
  assert.equal(option.name, current.skills[0].name);
  const saved = result.resources.get(option.ref);
  assert.ok([...saved.metadata.name].length <= sdk.shared.PRAGMA_TEXT_LIMITS.capability.name);
  assert.ok([...saved.metadata.description].length <= sdk.shared.PRAGMA_TEXT_LIMITS.capability.description);
  assert.equal(saved.spec.config.key, 'original/first');
});

test('host labels exceeding option limits are bounded without splitting emoji or changing identities', () => {
  const current = bindings();
  current.models[0].name = '原'.repeat(199) + '📚'.repeat(100);
  current.skills[0].name = '方'.repeat(199) + '🔎'.repeat(100);
  current.skills[0].description = '料'.repeat(1999) + '📚'.repeat(100);
  const result = createAuthoringCatalog({ sdk, bindings: current, snapshot: { resources: [] } });
  assert.equal(result.options.runtimeModels[0].modelName, '原'.repeat(199));
  const option = result.options.capabilities.find(item => item.key === 'original/first');
  assert.equal(option.name, '方'.repeat(199));
  assert.equal(option.description, '料'.repeat(1999));
  assert.equal(result.resources.get(option.ref).spec.config.key, 'original/first');
});

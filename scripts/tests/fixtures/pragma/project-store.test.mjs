/** Original ProjectService + adopted Desktop repository, never a model or formal Home. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { loadPragmaSdk } from '../../../../vendor/pragma/host/sdk.mjs';

const { YUNBAO_PRAGMA_SOURCE: source, YUNBAO_PRAGMA_BUNDLE: bundle } = process.env;
assert.ok(source || bundle, 'Select an isolated SDK or packaged runtime explicitly.');
const sdk = await loadPragmaSdk({ source, bundle });
const { createWorkmethodProject } = await import(bundle
  ? pathToFileURL(join(bundle, 'host/project-store.mjs')).href
  : '../../../../vendor/pragma/host/project-store.mjs');
const ids = { lead: '1'.repeat(16), member: '2'.repeat(16), team: '3'.repeat(16), other: '4'.repeat(16) };
const externalResourceRefs = new Set([`expert:${ids.lead}`, `expert:${ids.member}`]);
const team = (id = ids.team, instructions = '先读取材料，再交付可核对的结果。') => ({
  apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind: 'ExpertTeam',
  metadata: { id, name: `Team ${id}`, description: 'Reusable expert collaboration', tags: ['review'],
    avatarId: 'pragma.avatar.team.default' },
  spec: { coordinator: { ref: `expert:${ids.lead}` }, members: [{ ref: `expert:${ids.member}` }],
    instructions, contextStores: [], delegation: { permissions: { spawn: { [ids.member]: [] }, interact: {} },
      maxConcurrency: 2, maxDepth: 3, runtimes: {} } },
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'yunbao-pragma-project-'));
  const pragmaHome = join(root, 'native');
  t.after(() => rm(root, { recursive: true, force: true }));
  const open = () => createWorkmethodProject({ sdk, pragmaHome, externalResourceRefs });
  return { root, pragmaHome, open, ...open() };
}

test('empty library reads do not create a project, runtime, model configuration or Home', async t => {
  const { pragmaHome, service, projectId } = await fixture(t);
  assert.equal((await service.get(projectId)).revision, 0);
  await assert.rejects(access(pragmaHome), { code: 'ENOENT' });
});

test('Flow task preparation reads the native closure, exact revision and all execution contexts', { skip: !bundle }, async t => {
  const { service, projectId, pragmaHome, readResourceClosure } = await fixture(t);
  const make = (kind, id, spec) => ({ apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind,
    metadata: { id: id.repeat(16), name: `${kind} ${id}`, description: 'Flow source fixture', tags: [] }, spec });
  const profile = make('RuntimeProfile', '5', { adapter: 'pragma.runtime.profile@v1',
    config: { runtimeId: 'cloud-pi-agent', providerId: 'connection-a', model: 'original-model' } });
  const context = make('ContextStore', '6', { adapter: 'pragma.context.static@v1',
    config: { entries: [{ id: 'rules', content: 'SELECTED_RULES' }] } });
  const local = make('Expert', '7', { scope: 'Evidence', instructions: 'LOCAL_RULE',
    runtime: { ref: `runtime-profile:${profile.metadata.id}` }, capabilities: [],
    tools: [{ adapter: 'pragma.tool.expert@v1', target: { ref: `expert:${ids.lead}` } }] });
  const group = team();
  group.spec.coordinator.ref = `expert:${local.metadata.id}`;
  group.spec.contextStores = [{ ref: `context-store:${context.metadata.id}`, namespace: 'rules', required: true,
    visibility: { mode: 'whitelist', expertIds: [ids.member] } }];
  const child = make('Flow', '8', { graph: { start: 'team', steps: { team: { team: { ref: `team:${ids.team}` } } },
    transitions: { team: { end: true } }, loops: {} }, limits: { maxNodeVisits: 5 } });
  const runtime = { ref: `runtime-profile:${profile.metadata.id}`,
    modelSelection: { model: { providerId: 'connection-b', modelId: 'other-model' }, thinkingLevel: 'low' } };
  const parent = make('Flow', '9', {
    input: { schema: { type: 'object', properties: { goal: { type: 'string' } }, required: ['goal'], additionalProperties: false } },
    graph: { start: 'nested', steps: {
      nested: { flow: { ref: `flow:${child.metadata.id}` }, input: { source: 'flow-input' } },
      first: { expert: { ref: `expert:${local.metadata.id}` } },
      second: { expert: { ref: `expert:${local.metadata.id}` }, runtime },
    }, transitions: { nested: 'first', first: 'second', second: { end: true } }, loops: {} },
    limits: { maxNodeVisits: 10 },
  });
  const unused = make('RuntimeProfile', 'a', { adapter: 'pragma.runtime.profile@v1',
    config: { runtimeId: 'cloud-pi-agent', providerId: 'UNRELATED_CONNECTION', model: 'unrelated' } });
  const resources = [parent, child, group, local, profile, context, unused];
  for (const item of resources) {
    const parsed = sdk.ast.PragmaForwardCompatibleResourceSchema.safeParse(item);
    assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
  }
  await service.publish({ projectId, expectedRevision: 0, resources });
  const original = await readResourceClosure(1, `flow:${parent.metadata.id}`);
  assert.equal(original.resources.length, 6);
  assert.ok(!original.resources.some(item => item.metadata.id === unused.metadata.id));
  assert.deepEqual(original.resources.find(item => item.kind === 'Flow' && item.metadata.id === parent.metadata.id).spec.graph.steps.second.runtime, runtime);
  const manifest = join(pragmaHome, 'data/projects', projectId, 'project.json');
  const before = await readFile(manifest, 'utf8');
  const command = async values => await new Promise((resolve, reject) => {
    const child = execFile(join(bundle, 'bin/node'), [join(bundle, 'host/project-command.mjs')],
      { env: { PATH: '', HOME: pragmaHome }, timeout: 15_000 }, (error, stdout, stderr) => {
        if (error && !stdout) reject(new Error(stderr || error.message));
        else resolve({ error, result: JSON.parse(stdout) });
      });
    child.stdin.end(JSON.stringify({ operation: 'flow-source', pragmaHome,
      externalRefs: [...externalResourceRefs], revision: 1, ref: `flow:${parent.metadata.id}`, ...values }));
  });
  const read = await command({});
  assert.equal(read.error, null);
  assert.deepEqual(read.result.project.resources, original.resources);
  assert.deepEqual(read.result.project.externalRefs, [`expert:${ids.lead}`, `expert:${ids.member}`]);
  assert.ok(!JSON.stringify(read.result).includes('UNRELATED_CONNECTION'));
  assert.equal(await readFile(manifest, 'utf8'), before);
  await assert.rejects(access(join(pragmaHome, 'data/missions')), { code: 'ENOENT' });
  await service.applyChangeSet({ projectId, changeSet: { baseRevision: 1, upserts: [{ ...parent,
    spec: { ...parent.spec, limits: { maxNodeVisits: 20 } } }] } });
  assert.deepEqual((await command({})).result.project.resources, original.resources, 'No fallback to later definition');
  for (const changed of [{ revision: 99 }, { ref: `flow:${'b'.repeat(16)}` },
    { ref: `team:${ids.team}` }, { revision: 0 }, { externalRefs: [] }]) {
    const rejected = await command(changed);
    assert.ok(rejected.error, JSON.stringify(changed));
    assert.ok(rejected.result.error);
    assert.equal(rejected.result.error.status, changed.revision === 99 || changed.ref === `flow:${'b'.repeat(16)}` ? 409 : 422);
    assert.equal(rejected.result.project, undefined);
  }
  assert.equal((await service.get(projectId)).revision, 2, 'Rejected reads must not publish');
});

test('publishes original Project resources and reopens exact revisions with no role copies', async t => {
  const { service, repository, projectId, open, pragmaHome } = await fixture(t);
  const resource = team();
  const first = await service.publish({ projectId, expectedRevision: 0, resources: [resource] });
  assert.equal(first.revision, 1);
  assert.deepEqual(first.resources, [resource]);
  const updated = { ...resource, spec: { ...resource.spec, instructions: 'Second revision' } };
  assert.equal((await service.applyChangeSet({ projectId,
    changeSet: { baseRevision: 1, upserts: [updated] } })).revision, 2);
  const reopened = open();
  assert.deepEqual((await reopened.service.get(projectId, 1)).resources, [resource]);
  assert.deepEqual((await reopened.service.get(projectId)).resources, [updated]);
  const manifest = JSON.parse(await readFile(join(pragmaHome, 'data/projects', projectId, 'project.json'), 'utf8'));
  assert.equal(manifest.schemaVersion, 'pragma.desktop-project/v5');
  const location = await repository.getRevision(projectId, 1);
  const files = await repository.readFiles(location);
  assert.ok([...files.keys()].some(path => path.startsWith('teams/')));
  assert.ok(![...files.keys()].some(path => path.startsWith('experts/')));
  await assert.rejects(access(join(pragmaHome, 'data/missions')), { code: 'ENOENT' });
});

test('unchanged publication does not create a second revision; exact publication receipt is retained', async t => {
  const { service, repository, projectId, open } = await fixture(t);
  const resources = [team()];
  const publicationId = randomUUID();
  await service.publish({ projectId, expectedRevision: 0, resources, publicationId });
  assert.equal((await service.publish({ projectId, expectedRevision: 1, resources })).revision, 1);
  await service.applyChangeSet({ projectId, changeSet: { baseRevision: 1, upserts: [team(ids.other)] } });
  const receipt = await open().repository.getRevisionByPublicationId(projectId, publicationId);
  assert.equal(receipt.revision, 1);
  assert.deepEqual((await service.get(projectId, receipt.revision)).resources, resources);
  assert.equal(await repository.getRevisionByPublicationId(projectId, randomUUID()), undefined);
});

test('native publication and later definition edits retain binary and BOM artifacts byte for byte', async t => {
  const { service, repository, projectId, open, pragmaHome } = await fixture(t);
  const artifacts = new Map([
    ['evidence/figure.png', Buffer.from('89504e470d0a1a0a00ff80c328', 'hex')],
    ['evidence/data.csv', Buffer.from('\uFEFF课题,状态\r\nA,待验证\r\n', 'utf8')],
  ]);
  const resource = team();
  await service.publish({ projectId, expectedRevision: 0, resources: [resource], artifacts });
  await service.applyChangeSet({ projectId, changeSet: { baseRevision: 1,
    upserts: [{ ...resource, spec: { ...resource.spec, instructions: 'Review after publication.' } }] } });
  await sdk.core.clearRebuildableCache(new sdk.core.PragmaPaths({ pragmaHome }));
  const reopened = open();
  for (const revision of [1, 2]) {
    const location = await reopened.repository.getRevision(projectId, revision);
    await reopened.repository.withCheckout(location, async checkout => {
      const files = await reopened.repository.readFiles(checkout);
      for (const [path, contents] of artifacts) {
        assert.deepEqual(await readFile(join(checkout.rootDir, path)), contents, `${path}@${revision}`);
        assert.deepEqual(Buffer.from(files.get(path)), contents, `readFiles ${path}@${revision}`);
      }
    });
  }
  assert.equal((await repository.getHead(projectId)).revision, 2);
});

test('separate writers rebase different resources but reject a conflicting same-resource edit', async t => {
  const { service, projectId, open } = await fixture(t);
  const first = team();
  const second = team(ids.other);
  await service.publish({ projectId, expectedRevision: 0, resources: [first, second] });
  const left = team(ids.team, 'Left update');
  const right = team(ids.other, 'Right update');
  await Promise.all([service, open().service].map((writer, index) => writer.applyChangeSet({ projectId,
    changeSet: { baseRevision: 1, upserts: [index === 0 ? left : right] } })));
  const after = await open().service.get(projectId);
  assert.equal(after.revision, 3);
  assert.deepEqual(after.resources.find(resource => resource.metadata.id === ids.team), left);
  assert.deepEqual(after.resources.find(resource => resource.metadata.id === ids.other), right);
  await assert.rejects(service.applyChangeSet({ projectId,
    changeSet: { baseRevision: 1, upserts: [team(ids.team, 'Losing stale editor')] } }), error => {
    assert.ok(error instanceof sdk.interpreter.PragmaProjectRevisionConflictError);
    assert.ok(error.conflictingRefs.includes(`team:${ids.team}`));
    return true;
  });
  assert.equal((await service.get(projectId)).revision, 3);
});

test('an original publication remains idempotent even after the caller rebases to the latest head', async t => {
  const { service, projectId } = await fixture(t);
  const publicationId = randomUUID();
  const first = await service.publish({ projectId, expectedRevision: 0, resources: [team()], publicationId });
  const duplicate = await service.publish({ projectId, expectedRevision: 1,
    resources: [team(), team(ids.other)], publicationId });
  assert.deepEqual(duplicate, first);
  assert.equal((await service.get(projectId)).revision, 1);
});

test('native schema rejects invalid IDs, missing exact references and invalid delegation before writing', async t => {
  const { service, projectId, pragmaHome } = await fixture(t);
  for (const invalid of [team('old-agent-with-dashes'), {
    ...team(), spec: { ...team().spec, coordinator: { ref: `expert:${'7'.repeat(16)}` } },
  }, { ...team(), spec: { ...team().spec, delegation: { ...team().spec.delegation,
    permissions: { spawn: { [ids.member]: [ids.member] }, interact: {} } } } }]) {
    await assert.rejects(service.publish({ projectId, expectedRevision: 0, resources: [invalid] }));
  }
  assert.equal((await service.get(projectId)).revision, 0);
  await assert.rejects(access(pragmaHome), { code: 'ENOENT' });
});

test('cold cached views are rebuilt from original objects and concurrent readers release their leases', async t => {
  const { service, repository, projectId, open, pragmaHome } = await fixture(t);
  const resources = [team()];
  await service.publish({ projectId, expectedRevision: 0, resources });
  const location = await repository.getRevision(projectId, 1);
  await rm(location.rootDir, { recursive: true });
  const snapshots = await Promise.all(Array.from({ length: 10 }, () => open().service.get(projectId)));
  assert.ok(snapshots.every(value => value.revision === 1));
  for (const snapshot of snapshots) assert.deepEqual(snapshot.resources, resources);
  assert.equal((await readFile(join(location.rootDir, '.pragma-snapshot'), 'utf8')).trim(), location.snapshotHash);
  assert.deepEqual(await readdir(join(pragmaHome, 'cache/project-view-leases')), []);
});

test('corrupt manifests are errors, not an empty library or a new revision', async t => {
  const { service, projectId, pragmaHome } = await fixture(t);
  await service.publish({ projectId, expectedRevision: 0, resources: [team()] });
  const path = join(pragmaHome, 'data/projects', projectId, 'project.json');
  await writeFile(path, '{corrupt');
  await assert.rejects(service.get(projectId), SyntaxError);
  await assert.rejects(service.publish({ projectId, expectedRevision: 0, resources: [team()] }), SyntaxError);
  assert.equal(await readFile(path, 'utf8'), '{corrupt');
});

test('repository rejects path escapes before materializing any user file', async t => {
  const { repository, root, projectId } = await fixture(t);
  for (const path of ['../../outside.txt', '/outside.txt', '.pragma-snapshot', '.pragma-compiler-view']) {
    await assert.rejects(repository.commit({ projectId, expectedRevision: 0,
      files: new Map([[path, 'not allowed']]) }), /escapes|reserved/);
  }
  await assert.rejects(access(join(root, 'outside.txt')), { code: 'ENOENT' });
});

test('external experts compile by exact reference and keep shared Context visibility through edits and reloads', async t => {
  const { service, projectId, root, open } = await fixture(t);
  const resource = team();
  await service.publish({ projectId, expectedRevision: 0, resources: [resource] });
  const resolved = [];
  const values = new Map();
  for (const [id, name] of [[ids.lead, 'Same name'], [ids.member, 'Same name']]) {
    values.set(`expert:${id}`, {
      resource: { apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind: 'Expert',
        metadata: { id, name, description: 'Existing Yunbao role', tags: [] },
        spec: { scope: 'Explicit task', instructions: `ROLE_${id}`, capabilities: [], tools: [] } },
      value: await sdk.core.defineExpert({ id, name, description: '', tags: [], scope: 'Explicit task',
        instructions: `ROLE_${id}`, workspace: root, loggerProvider: sdk.core.createNoopLoggerProvider() }),
    });
  }
  const options = { projectId, revision: 1, ref: `team:${ids.team}`, workspace: root, environmentId: 'test',
    rootExecutionOverride: { runtimeId: 'cloud-pi-agent' },
    resolveExternalInvocable: async ref => { resolved.push(ref); return values.get(ref); },
    adapterHost: { bindings: { resolve: async () => undefined },
      resolveArtifact: async () => { throw new Error('No implicit project artifacts.'); },
      resolveSecret: async () => undefined } };
  const compiled = await service.compile(options);
  assert.equal(compiled.value.id, ids.team);
  assert.equal(compiled.value.coordinator.id, ids.lead);
  assert.deepEqual(compiled.value.members.map(member => member.id), [ids.member]);
  assert.deepEqual(resolved, [`expert:${ids.lead}`, `expert:${ids.member}`]);
  assert.equal(compiled.rootRuntimeId, 'cloud-pi-agent');
  assert.deepEqual([...compiled.value.delegation.permissions.spawn.entries()].map(([id, values]) => [id, [...values]]),
    [[ids.member, []]]);
  assert.equal(compiled.value.delegation.permissions.interact.size, 0);
  await assert.rejects(service.compile({ ...options, resolveExternalInvocable: async () => undefined }), /not found/);
  const context = { apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind: 'ContextStore',
    metadata: { id: '5'.repeat(16), name: 'Selected rules', description: 'Explicit team material', tags: [] },
    spec: { adapter: 'pragma.context.static@v1',
      config: { entries: [{ id: 'rules', content: 'ONLY_SELECTED_TEAM_RULES' }] } } };
  let revision = 1;
  for (const visibility of [{ mode: 'whitelist', expertIds: [ids.member] },
    { mode: 'blacklist', expertIds: [ids.lead] }, { mode: 'all' }]) {
    const updated = { ...resource, spec: { ...resource.spec, contextStores: [{
      ref: `context-store:${context.metadata.id}`, namespace: 'rules', required: true, visibility,
    }] } };
    await service.applyChangeSet({ projectId, changeSet: { baseRevision: revision, upserts: [updated, context] } });
    revision += 1;
    const reopened = open().service;
    const saved = (await reopened.get(projectId)).resources.find(item => item.kind === 'ExpertTeam');
    assert.deepEqual(saved.spec.contextStores, updated.spec.contextStores);
    const recompiled = await reopened.compile({ ...options, revision });
    assert.deepEqual(recompiled.value.contextStores.map(({ namespace, required, visibility: actual }) => ({
      namespace, required, visibility: actual,
    })), [{ namespace: 'rules', required: true, visibility }]);
  }
});

test('an older editor preserves unknown nested Team fields through the native Project merge', async t => {
  const { service, projectId, open } = await fixture(t);
  const current = team();
  current.spec.delegation.futurePolicyLabel = 'Retained by the original service';
  await service.publish({ projectId, expectedRevision: 0, resources: [current] });
  await service.applyChangeSet({ projectId, changeSet: { baseRevision: 1, upserts: [team(ids.team, 'Known-field edit')] } });
  const [reloaded] = (await open().service.get(projectId)).resources;
  assert.equal(reloaded.spec.instructions, 'Known-field edit');
  assert.equal(reloaded.spec.delegation.futurePolicyLabel, current.spec.delegation.futurePolicyLabel);
});

test('packaged product save preserves Context visibility, delegation and unknown fields', { skip: !bundle }, async t => {
  const { service, projectId, pragmaHome } = await fixture(t);
  const context = { apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind: 'ContextStore',
    metadata: { id: '5'.repeat(16), name: 'Selected rules', description: 'Explicit team material', tags: [] },
    spec: { adapter: 'pragma.context.static@v1', config: { entries: [{ id: 'rules', content: 'SELECTED_RULES' }] } } };
  const current = team();
  current.spec.contextStores = [{ ref: `context-store:${context.metadata.id}`, namespace: 'rules', required: true,
    visibility: { mode: 'whitelist', expertIds: [ids.member] } }];
  current.spec.delegation.futurePolicyLabel = 'Preserve future policy';
  await service.publish({ projectId, expectedRevision: 0, resources: [current, context] });
  const request = { operation: 'save', pragmaHome, externalRefs: [...externalResourceRefs], team: {
    publicationId: randomUUID(), baseRevision: 1, ref: `team:${ids.team}`, name: 'Renamed team',
    description: 'Adjusted purpose', coordinatorRef: `expert:${ids.lead}`, memberRefs: [`expert:${ids.member}`], instructions: '',
  } };
  const save = () => new Promise((resolve, reject) => {
    const child = execFile(join(bundle, 'bin/node'), [join(bundle, 'host/project-command.mjs')],
      { timeout: 30_000, env: { PATH: '' } }, (error, stdout) => {
        if (error) reject(new Error(`${error.message}: ${stdout}`));
        else resolve(JSON.parse(stdout).project);
      });
    child.stdin.end(JSON.stringify(request));
  });
  const result = await save();
  const saved = result.resources.find(resource => resource.kind === 'ExpertTeam');
  assert.equal(saved.metadata.name, 'Renamed team');
  assert.equal(saved.spec.instructions, undefined);
  assert.deepEqual(saved.spec.contextStores, current.spec.contextStores);
  assert.deepEqual(saved.spec.delegation, current.spec.delegation);
  assert.deepEqual(result.resources.find(resource => resource.kind === 'ContextStore'), context);
  assert.deepEqual(await save(), result);

  const collaboration = { spawn: { [ids.member]: [ids.lead] }, interact: { [ids.member]: [ids.member] },
    maxConcurrency: 3, maxDepth: 4 };
  for (const visibility of [{ mode: 'blacklist', expertIds: [ids.lead] }, { mode: 'all' },
    { mode: 'whitelist', expertIds: [ids.member] }]) {
    request.team = { ...request.team, publicationId: randomUUID(), baseRevision: (await service.get(projectId)).revision,
      collaboration, contextVisibility: [{ ref: `context-store:${context.metadata.id}`, ...visibility, expertIds: visibility.expertIds ?? [] }] };
    const edited = await save();
    const actual = edited.resources.find(resource => resource.kind === 'ExpertTeam');
    assert.deepEqual(actual.spec.contextStores, [{ ...current.spec.contextStores[0], visibility }]);
    assert.deepEqual(actual.spec.delegation, { ...current.spec.delegation, maxConcurrency: 3, maxDepth: 4,
      permissions: { spawn: collaboration.spawn, interact: collaboration.interact } });
    assert.deepEqual(edited.resources.find(resource => resource.kind === 'ContextStore'), context);
    assert.deepEqual(await save(), edited);
  }
  const beforeCopy = await service.get(projectId);
  const validVisibility = request.team.contextVisibility;
  for (const contextVisibility of [[], [...validVisibility, ...validVisibility],
    [{ ...validVisibility[0], ref: `context-store:${'6'.repeat(16)}` }]]) {
    request.team = { ...request.team, publicationId: randomUUID(), baseRevision: beforeCopy.revision, contextVisibility };
    await assert.rejects(save(), /TEAM_CONTEXT_MISMATCH/);
    assert.equal((await service.get(projectId)).revision, beforeCopy.revision);
  }
  for (const visibility of [{ mode: 'whitelist', expertIds: [] },
    { mode: 'blacklist', expertIds: [ids.lead, ids.member] }]) {
    request.team = { ...request.team, publicationId: randomUUID(),
      contextVisibility: [{ ref: `context-store:${context.metadata.id}`, ...visibility }] };
    await assert.rejects(save(), /TEAM_PROJECT_REJECTED/);
    assert.equal((await service.get(projectId)).revision, beforeCopy.revision);
  }
  request.team = { ...request.team, publicationId: randomUUID(), baseRevision: beforeCopy.revision,
    ref: undefined, copyFrom: `team:${ids.team}`, name: 'Copied team', contextVisibility: validVisibility };
  const copied = await save();
  assert.notEqual(copied.savedRef, `team:${ids.team}`);
  const original = copied.resources.find(resource => resource.metadata.id === ids.team);
  const duplicate = copied.resources.find(resource => `team:${resource.metadata.id}` === copied.savedRef);
  assert.deepEqual(original, beforeCopy.resources.find(resource => resource.metadata.id === ids.team));
  assert.deepEqual(duplicate.spec, original.spec);
  assert.deepEqual(await save(), copied);
  assert.deepEqual((await service.get(projectId, 1)).resources.find(resource => resource.kind === 'ExpertTeam'), current);
});

test('compiling a selected Team does not require unrelated library experts or expand its callable members', async t => {
  const { pragmaHome, projectId, root } = await fixture(t);
  const otherRefs = ['expert:' + '6'.repeat(16), 'expert:' + '7'.repeat(16)];
  const writer = createWorkmethodProject({ sdk, pragmaHome, externalResourceRefs: new Set([...externalResourceRefs, ...otherRefs]) });
  const other = team(ids.other);
  other.spec.coordinator = { ref: otherRefs[0] };
  other.spec.members = [{ ref: otherRefs[1] }];
  other.spec.delegation.permissions.spawn = {};
  await writer.service.publish({ projectId, expectedRevision: 0, resources: [team(), other] });
  const selected = createWorkmethodProject({ sdk, pragmaHome, externalResourceRefs });
  const resolved = [];
  const compiled = await selected.service.compile({ projectId, revision: 1, ref: `team:${ids.team}`,
    workspace: root, pragmaHome, environmentId: 'test', rootExecutionOverride: { runtimeId: 'cloud-pi-agent' },
    resolveExternalInvocable: async ref => {
      assert.ok(externalResourceRefs.has(ref));
      resolved.push(ref);
      const id = ref.slice('expert:'.length);
      return { resource: { apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind: 'Expert',
        metadata: { id, name: 'Original expert', description: 'Original role', tags: [] },
        spec: { scope: 'Selected task', instructions: 'Read source.', capabilities: [], tools: [] } },
        value: await sdk.core.defineExpert({ id, name: 'Original expert', description: '', tags: [], scope: 'Selected task',
          instructions: 'Read source.', workspace: root, loggerProvider: sdk.core.createNoopLoggerProvider() }) };
    }, adapterHost: { bindings: { resolve: async () => undefined }, resolveSecret: async () => undefined,
      resolveArtifact: async () => { throw new Error('No implicit artifact'); } } });
  assert.deepEqual(resolved, [...externalResourceRefs]);
  assert.deepEqual(compiled.value.members.map(member => member.id), [ids.member]);
});

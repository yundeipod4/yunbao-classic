/** Original Pragma file drafts + Yunbao's existing Project owner. No model or formal Home. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { loadPragmaSdk } from '../../../../vendor/pragma/host/sdk.mjs';

const { YUNBAO_PRAGMA_SOURCE: source, YUNBAO_PRAGMA_BUNDLE: bundle } = process.env;
assert.ok(source || bundle, 'Select an isolated SDK or packaged runtime explicitly.');
const sdk = await loadPragmaSdk({ source, bundle });
const moduleAt = name => bundle ? pathToFileURL(join(bundle, 'host', name)).href
  : new URL(`../../../../vendor/pragma/host/${name}`, import.meta.url).href;
const { createWorkmethodProject } = await import(moduleAt('project-store.mjs'));
const { createWorkmethodAuthoring } = await import(moduleAt('project-authoring.mjs'));
const authoringModule = await import(moduleAt('project-authoring.mjs'));
const { parsePragmaYaml: parse, formatPragmaYaml: format } = sdk.interpreter;
const refOf = sdk.ast.canonicalPragmaResourceRef;
const runtime = { apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind: 'RuntimeProfile',
  metadata: { id: '1'.repeat(16), name: 'Selected model', description: 'Host option, no credentials', tags: [] },
  spec: { adapter: 'pragma.runtime.profile@v1', config: {
    runtimeId: 'cloud-pi-agent', providerId: 'controlled', model: 'controlled-model' } } };
const runtimeRef = refOf(runtime);
const capability = { apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind: 'Capability',
  metadata: { id: '2'.repeat(16), name: 'Selected method', description: 'Original Skill reference', tags: [] },
  spec: { adapter: 'pragma.capability.host@v1', binding: 'binding:yunbao.skill.selected', config: { key: 'selected' } } };
const capabilityRef = refOf(capability);
const runtimeIdentity = JSON.stringify(['cloud-pi-agent', 'controlled', 'controlled-model']);

async function writable(path) {
  await chmod(path, 0o700);
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) await writable(join(path, entry.name));
    else await chmod(join(path, entry.name), 0o600);
  }
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'yunbao-authoring-'));
  const workspacePath = join(root, 'workspace');
  await mkdir(workspacePath);
  await writeFile(join(workspacePath, 'SKILL.md'), '---\nname: selected\ndescription: Check selected evidence\n---\nRead supplied material.\n');
  t.after(async () => { await writable(root); await rm(root, { recursive: true }); });
  const options = {
    runtimeModels: [{ key: runtimeRef, runtimeProfileRef: runtimeRef, runtimeName: 'PI',
      providerName: 'Controlled', modelName: 'Selected model', isDefault: true }],
    capabilities: [{ key: capabilityRef, ref: capabilityRef, name: 'Selected method', description: '',
      kind: 'skill', toolNames: [] }], avatars: [], builtinExperts: [],
  };
  const catalog = { options, resources: new Map([[runtimeRef, runtime], [capabilityRef, capability]]),
    availableModels: new Set([runtimeIdentity]), readyRuntimeRefs: new Set([runtimeRef]),
    readyCapabilityRefs: new Set([capabilityRef]), capabilityTools: new Map() };
  const open = () => {
    const project = createWorkmethodProject({ sdk, pragmaHome: join(root, 'native') });
    const port = createWorkmethodAuthoring({ sdk, project: project.authoring, stateRoot: join(root, 'authoring'),
      getCatalog: async () => catalog, systemExperts: { getResource: () => undefined } });
    return { project, port };
  };
  return { root, workspacePath, catalog, missionId: randomUUID(), open, ...open() };
}

async function newDraft(f, team = true) {
  const draft = await f.port.startDslDraft({ missionId: f.missionId, workspacePath: f.workspacePath,
    targets: [
      { mode: 'create', key: 'lead', kind: 'Expert', name: '云宝核查专家', description: '负责核对证据' },
      ...(team ? [
        { mode: 'create', key: 'member', kind: 'Expert', name: '云宝写作专家', description: '按证据完成文字交付' },
        { mode: 'create', key: 'team', kind: 'ExpertTeam', name: '证据交付团队', description: '核查并交付有据可查的内容' },
      ] : []),
    ] });
  const refs = Object.fromEntries(draft.resources.map(item => [item.key, item.ref]));
  for (const item of draft.resources) {
    const resource = parse(await readFile(item.filePath, 'utf8'));
    if (item.kind === 'Expert') {
      Object.assign(resource.spec, { scope: 'Evidence-based work', instructions: `ROLE_${item.key}: read evidence first.`,
        runtime: { ref: runtimeRef }, capabilities: [{ ref: capabilityRef, kind: 'skill' }] });
    } else {
      Object.assign(resource.spec, { coordinator: { ref: refs.lead }, members: [{ ref: refs.member }],
        instructions: 'Delegate writing after checking the evidence.' });
    }
    await writeFile(item.filePath, format(resource));
  }
  return draft;
}
const owned = (f, draft) => ({ missionId: f.missionId, draftId: draft.draftId });
test('definition reader pages the retained candidate, not later draft edits or saved Project resources', async t => {
  const f = await fixture(t);
  const draft = await newDraft(f, false);
  const prepared = await f.port.prepareDslDraft(owned(f, draft));
  const ref = draft.resources[0].ref;
  const original = prepared.changeSet.changes.find(item => item.ref === ref).source;
  assert.equal(typeof authoringModule.createPreparedAuthoringDefinitionReader, 'function');
  const read = authoringModule.createPreparedAuthoringDefinitionReader({ sdk, stateRoot: join(f.root, 'authoring') });
  const target = { missionId: f.missionId, changeSetId: prepared.changeSet.changeSetId, ref, offset: 0, limitChars: 37 };
  let content = '', offset = 0;
  do {
    const page = await read({ ...target, offset });
    assert.equal(page.ref, ref);
    assert.equal(page.source.offset, offset);
    assert.equal(page.source.totalChars, original.length);
    content += page.source.content;
    offset = page.source.nextOffset;
    assert.equal(page.source.complete, offset === undefined);
  } while (offset !== undefined);
  assert.equal(content, original);
  assert.match(content, /ROLE_lead: read evidence first/);
  assert.equal((await f.project.service.get('workmethods')).revision, 0);
  await assert.rejects(read({ ...target, missionId: randomUUID() }));
  await assert.rejects(read({ ...target, ref: 'expert:does-not-exist' }));
  await assert.rejects(read({ ...target, offset: -1 }));
  await f.port.commit({ ...target, operationId: randomUUID() });
  const edit = await f.port.startDslDraft({ missionId: f.missionId, workspacePath: f.workspacePath,
    targets: [{ mode: 'edit', ref }] });
  const revised = parse(await readFile(edit.resources[0].filePath, 'utf8'));
  revised.spec.instructions = 'CHANGED AFTER SAVE';
  await writeFile(edit.resources[0].filePath, format(revised));
  assert.equal((await read({ ...target, limitChars: 24000 })).source.content, original);
  await commit(f, edit);
  assert.equal((await f.project.service.get('workmethods')).revision, 2);
  assert.equal((await read({ ...target, limitChars: 24000 })).source.content, original);
});
test('approval review reads the exact prepared resources without a catalog, model or publication', async t => {
  const f = await fixture(t);
  const draft = await newDraft(f);
  const prepared = await f.port.prepareDslDraft(owned(f, draft));
  assert.equal(prepared.status, 'prepared');
  const readReview = authoringModule.createPreparedAuthoringReviewReader({ sdk, stateRoot: join(f.root, 'authoring') });
  const target = { missionId: f.missionId, changeSetId: prepared.changeSet.changeSetId };
  const review = await readReview(target);
  assert.equal(review.changeSetId, target.changeSetId);
  assert.equal(review.projectRevision, 0);
  assert.deepEqual(review.changes.map(item => item.name).sort(),
    ['云宝核查专家', '云宝写作专家', '证据交付团队', 'Selected model', 'Selected method'].sort());
  assert.equal(review.changes.find(item => item.resourceKind === 'ExpertTeam').action, 'created');
  assert.ok(review.changes.every(item => item.source === undefined), 'observation frames do not repeat full YAML');
  assert.deepEqual(review.review, prepared.changeSet.review);
  assert.equal((await f.project.service.get('workmethods')).revision, 0, 'reading does not publish');
  await assert.rejects(readReview({ ...target, missionId: randomUUID() }), /owned by another/);
  await assert.rejects(readReview({ ...target, changeSetId: randomUUID() }), /not found/);
  await f.port.commit({ ...target, operationId: randomUUID() });
  assert.deepEqual(await readReview(target), review, 'receipt retains the prepared revision, not current Project state');
});
async function commit(f, draft, operationId = randomUUID()) {
  const result = await f.port.prepareDslDraft(owned(f, draft));
  assert.equal(result.status, 'prepared', JSON.stringify(result));
  return { receipt: await f.port.commit({ changeSetId: result.changeSet.changeSetId,
    missionId: f.missionId, operationId }), changeSet: result.changeSet };
}

test('one file draft creates a team, its new members and dependencies in one original Project revision', async t => {
  const f = await fixture(t);
  const draft = await newDraft(f);
  const inspection = await f.port.inspectDslDraft(owned(f, draft));
  assert.equal(inspection.review.summary.errorCount, 0);
  assert.equal(inspection.review.summary.changedResourceCount, 3);
  assert.equal((await f.project.service.get('workmethods')).revision, 0, 'files are not saved definitions');
  const prepared = await f.port.prepareDslDraft(owned(f, draft));
  assert.equal(prepared.status, 'prepared', JSON.stringify(prepared));
  assert.equal((await f.project.service.get('workmethods')).revision, 0, 'prepare is not commit');
  const changeSetId = prepared.changeSet.changeSetId;
  const receipt = await f.port.commit({ changeSetId, missionId: f.missionId, operationId: randomUUID() });
  assert.equal(receipt.projectRevision, 1);
  assert.equal(receipt.changedRefs.length, 5);
  const reopened = f.open();
  const snapshot = await reopened.project.service.get('workmethods');
  assert.equal(snapshot.resources.filter(item => item.kind === 'Expert').length, 2);
  assert.equal(snapshot.resources.filter(item => item.kind === 'ExpertTeam').length, 1);
  assert.deepEqual(await reopened.port.commit({ changeSetId, missionId: f.missionId,
    operationId: randomUUID() }), receipt, 'cold retry reuses original publication');
  assert.equal((await reopened.project.service.get('workmethods')).revision, 1);
  assert.deepEqual((await reopened.port.listDslDrafts({ missionId: f.missionId, limit: 25 })).items
    .map(item => [item.state, item.committedProjectRevision]), [['committed', 1]]);
  assert.deepEqual(await f.port.listDslDrafts({ missionId: randomUUID(), limit: 25 }), { items: [] });
});

test('an original native team compiles with authored identities and original host capabilities', async t => {
  const f = await fixture(t);
  const draft = await newDraft(f);
  await commit(f, draft);
  const item = draft.resources.find(resource => resource.kind === 'ExpertTeam');
  const resolutions = [];
  const compiled = await f.project.service.compile({ projectId: 'workmethods', revision: 1, ref: item.ref,
    workspace: f.workspacePath, environmentId: 'yunbao-test',
    adapterHost: { resolveBinding: async ref => {
      resolutions.push(ref);
      if (ref !== capability.spec.binding) throw new Error('Unexpected binding');
      return { ref, revision: 'selected', fingerprint: 'a'.repeat(64), value: { contribution: {
        skills: { skills: [{ type: 'local', name: 'selected', description: 'Check evidence',
          path: join(f.workspacePath, 'SKILL.md'), baseDir: f.workspacePath }] } } } };
    }, resolveArtifact: async () => { throw new Error('No artifacts'); }, resolveSecret: async () => undefined },
  });
  assert.equal(compiled.value.id, item.ref.slice(5));
  assert.equal(compiled.value.coordinator.id, draft.resources[0].ref.slice(7));
  assert.equal(compiled.value.members[0].id, draft.resources[1].ref.slice(7));
  assert.match(compiled.value.coordinator.instructions, /ROLE_lead/);
  assert.match(compiled.value.members[0].instructions, /ROLE_member/);
  assert.ok(resolutions.includes(capability.spec.binding));
});

test('fragment edits expose a bounded review and preserve omitted additive fields', async t => {
  const f = await fixture(t);
  const initial = await newDraft(f, false);
  const file = initial.resources[0].filePath;
  const resource = parse(await readFile(file, 'utf8'));
  resource.spec.futureBusinessRules = { source: 'User material', priority: 'evidence' };
  await writeFile(file, format(resource));
  await commit(f, initial);
  const draft = await f.port.startDslDraft({ missionId: f.missionId, workspacePath: f.workspacePath,
    targets: [{ mode: 'edit', ref: initial.resources[0].ref }] });
  const edited = parse(await readFile(draft.resources[0].filePath, 'utf8'));
  edited.spec.instructions = 'Preserve evidence; ask only for missing input.';
  delete edited.spec.futureBusinessRules;
  await writeFile(draft.resources[0].filePath, format(edited));
  const review = (await f.port.inspectDslDraft(owned(f, draft))).review;
  assert.equal(review.unknownFieldPolicy, 'preserve-additive');
  assert.ok(review.fieldChanges.some(item => item.path.join('.') === 'spec.instructions'));
  assert.ok(review.omittedFields.some(item => item.path.join('.') === 'spec.futureBusinessRules'));
  assert.ok(Buffer.byteLength(JSON.stringify(review)) <= 8192);
  await commit(f, draft);
  const saved = parse((await f.open().port.read(initial.resources[0].ref)).source);
  assert.deepEqual(saved.spec.futureBusinessRules, resource.spec.futureBusinessRules);
  assert.deepEqual(saved.spec.runtime, resource.spec.runtime);
  assert.deepEqual(saved.spec.capabilities, resource.spec.capabilities);
  assert.equal(saved.spec.instructions, edited.spec.instructions);
});

test('identity changes and invalid files fail without losing the editable worktree', async t => {
  const f = await fixture(t);
  const draft = await newDraft(f, false);
  const file = draft.resources[0].filePath;
  const original = await readFile(file, 'utf8');
  const resource = parse(original);
  resource.metadata.id = '9'.repeat(16);
  await writeFile(file, format(resource));
  const invalid = await f.port.prepareDslDraft(owned(f, draft));
  assert.equal(invalid.status, 'invalid');
  assert.ok(invalid.diagnostics.some(item => item.code === 'resource.identity_changed'));
  assert.equal(parse(await readFile(file, 'utf8')).metadata.id, resource.metadata.id);
  await writeFile(file, original);
  await commit(f, draft);
});

test('prepare and commit both reject cross-Mission requests and stale live capabilities', async t => {
  const f = await fixture(t);
  const draft = await newDraft(f, false);
  await assert.rejects(f.port.prepareDslDraft({ ...owned(f, draft), missionId: randomUUID() }), /owned by another/);
  f.catalog.availableModels.clear();
  assert.equal((await f.port.prepareDslDraft(owned(f, draft))).status, 'invalid');
  f.catalog.availableModels.add(runtimeIdentity);
  const prepared = await f.port.prepareDslDraft(owned(f, draft));
  assert.equal(prepared.status, 'prepared');
  const request = { changeSetId: prepared.changeSet.changeSetId, missionId: f.missionId, operationId: randomUUID() };
  await assert.rejects(f.port.getChangeSet(request.changeSetId, randomUUID()), /owned by another/);
  await assert.rejects(f.port.commit({ ...request, missionId: randomUUID() }), /owned by another/);
  f.catalog.readyCapabilityRefs.clear();
  await assert.rejects(f.port.commit(request), /capability is unavailable/);
  assert.equal((await f.project.service.get('workmethods')).revision, 0);
  f.catalog.readyCapabilityRefs.add(capabilityRef);
  assert.equal((await f.port.commit(request)).projectRevision, 1);
});

test('same-target conflict keeps the latest definition and creates an explicit rebase with old files for review', async t => {
  const f = await fixture(t);
  const initial = await newDraft(f, false);
  await commit(f, initial);
  const target = initial.resources[0].ref;
  const draft = await f.port.startDslDraft({ missionId: f.missionId, workspacePath: f.workspacePath,
    targets: [{ mode: 'edit', ref: target }] });
  const oldCandidate = parse(await readFile(draft.resources[0].filePath, 'utf8'));
  oldCandidate.spec.instructions = 'My candidate';
  await writeFile(draft.resources[0].filePath, format(oldCandidate));
  const current = parse((await f.port.read(target)).source);
  current.spec.instructions = 'Another editor already saved this';
  await f.project.service.applyChangeSet({ projectId: 'workmethods', changeSet: { baseRevision: 1, upserts: [current] } });
  const invalid = await f.port.prepareDslDraft(owned(f, draft));
  assert.equal(invalid.status, 'invalid');
  assert.ok(invalid.diagnostics.some(item => item.code === 'project.resource_conflict'));
  const replacement = await f.open().port.restartDslDraft(owned(f, draft));
  assert.notEqual(replacement.draftId, draft.draftId);
  assert.equal(replacement.baseProjectRevision, 2);
  assert.equal(parse(await readFile(replacement.resources[0].filePath, 'utf8')).spec.instructions, current.spec.instructions);
  const prior = parse(await readFile(join(replacement.referencePath, draft.resources[0].relativePath), 'utf8'));
  assert.equal(prior.spec.instructions, 'My candidate');
  assert.equal((await f.project.service.get('workmethods')).revision, 2);
});

test('discarded prepared resources are recoverable but cannot be committed', async t => {
  const f = await fixture(t);
  const draft = await newDraft(f, false);
  const prepared = await f.port.prepareDslDraft(owned(f, draft));
  assert.equal(prepared.status, 'prepared');
  await f.port.discardDslDraft(owned(f, draft));
  await assert.rejects(f.port.commit({ changeSetId: prepared.changeSet.changeSetId,
    missionId: f.missionId, operationId: randomUUID() }), /no longer matches/);
  assert.equal((await f.project.service.get('workmethods')).revision, 0);
  assert.equal((await f.port.listDslDrafts({ missionId: f.missionId, limit: 25 })).items[0].state, 'discarded');
  const trash = await readdir(join(f.root, 'authoring', 'trash', 'dsl-resource-drafts'));
  assert.equal(trash.length, 1, 'discard preserves original candidate for recovery');
});

test('a symlinked draft root cannot create or erase files outside the selected workspace', async t => {
  const f = await fixture(t);
  const outside = join(f.root, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'keep.txt'), 'USER FILE');
  await symlink(outside, join(f.workspacePath, '.pragma'));
  await assert.rejects(newDraft(f, false), /escapes workspace/);
  assert.deepEqual(await readdir(outside), ['keep.txt']);
  assert.equal(await readFile(join(outside, 'keep.txt'), 'utf8'), 'USER FILE');
});

test('the packaged native tools bind Mission scope, return compact receipts and require approval for commit', async t => {
  const f = await fixture(t);
  // Mission operations are outside this test and must not be invoked by authoring.
  const missions = new Proxy({}, { get: () => { throw new Error('No Mission operation requested'); } });
  const tools = new Map(sdk.builtInAgents.createPragmaManagementTools({ project: f.port, missions },
    { missionId: f.missionId, workspacePath: f.workspacePath }).map(tool => [tool.name, tool]));
  const call = (name, args, context) => tools.get(name).call(args, undefined, context);
  const bad = await call('start_dsl_draft', { missionId: randomUUID(), targets: [] });
  assert.equal(bad.isError, true);
  const started = await call('start_dsl_draft', { targets: [{ mode: 'create', key: 'writer', kind: 'Expert',
    name: '云宝写作专家', description: '按资料写作' }] });
  assert.notEqual(started.isError, true, started.text);
  const draft = started.details;
  assert.equal(draft.missionId, f.missionId);
  const file = draft.resources[0].filePath;
  const resource = parse(await readFile(file, 'utf8'));
  resource.spec = { ...resource.spec, scope: 'Write from evidence', instructions: 'Do not invent evidence.',
    runtime: { ref: runtimeRef } };
  await writeFile(file, format(resource));
  const inspect = await call('inspect_dsl_draft', { draftId: draft.draftId });
  assert.notEqual(inspect.isError, true, inspect.text);
  assert.equal(inspect.details.review.summary.errorCount, 0);
  const prepared = await call('prepare_dsl_draft', { draftId: draft.draftId });
  assert.equal(prepared.details.status, 'prepared', prepared.text);
  assert.ok(prepared.details.changeSet.changes.every(change => !('source' in change)));
  const detail = await call('read_prepared_dsl_change', { changeSetId: prepared.details.changeSet.changeSetId,
    ref: draft.resources[0].ref, offset: 0, limitChars: 40 });
  assert.equal(detail.details.source.sizeChars, 40);
  assert.equal(detail.details.source.complete, false);
  assert.equal(tools.get('commit_dsl_changes').approval.mode, 'required');
  const noContext = await call('commit_dsl_changes', { changeSetId: prepared.details.changeSet.changeSetId });
  assert.equal(noContext.isError, true);
  assert.equal((await f.project.service.get('workmethods')).revision, 0);
  // Actual permission resolution belongs to the caller/Core. This test proves
  // the native approved-tool handler, not a user click or an implicit approval.
  const receipt = await call('commit_dsl_changes', { changeSetId: prepared.details.changeSet.changeSetId },
    { toolCallId: randomUUID() });
  assert.notEqual(receipt.isError, true, receipt.text);
  assert.equal(receipt.details.projectRevision, 1);
});

test('a cold process recovers an interrupted published commit with the original publication receipt', async t => {
  const f = await fixture(t);
  const draft = await newDraft(f);
  const prepared = await f.port.prepareDslDraft(owned(f, draft));
  assert.equal(prepared.status, 'prepared');
  const changeSet = prepared.changeSet;
  const operationId = randomUUID();
  const recordRoot = join(f.root, 'authoring', 'dsl-resource-drafts', sdk.core.encodePragmaPathSegment(draft.draftId));
  await writeFile(join(recordRoot, 'commit.json'), JSON.stringify({ schemaVersion: 'pragma.dsl-draft-commit/v1',
    draftId: draft.draftId, changeSetId: changeSet.changeSetId, operationId, state: 'initiated' }));
  const published = await f.project.authoring.applyTransactional({ baseRevision: changeSet.projectRevision,
    upserts: changeSet.changes.map(item => parse(item.source)) }, changeSet.changeSetId);
  const cold = f.open();
  const recovered = await cold.port.commit({ changeSetId: changeSet.changeSetId, operationId, missionId: f.missionId });
  assert.equal(recovered.projectRevision, published.revision);
  assert.equal((await cold.project.service.get('workmethods')).revision, 1);
  assert.deepEqual(await cold.port.commit({ changeSetId: changeSet.changeSetId,
    operationId: randomUUID(), missionId: f.missionId }), recovered);
});

test('a foreign Mission cannot trigger pending commit recovery through a read, prepare, discard or restart', async t => {
  for (const method of ['inspectDslDraft', 'readDslDraftReview', 'prepareDslDraft', 'discardDslDraft', 'restartDslDraft']) {
    const f = await fixture(t);
    const draft = await newDraft(f, false);
    const prepared = await f.port.prepareDslDraft(owned(f, draft));
    assert.equal(prepared.status, 'prepared');
    const journal = join(f.root, 'authoring', 'dsl-resource-drafts',
      sdk.core.encodePragmaPathSegment(draft.draftId), 'commit.json');
    await writeFile(journal, JSON.stringify({ schemaVersion: 'pragma.dsl-draft-commit/v1',
      draftId: draft.draftId, changeSetId: prepared.changeSet.changeSetId,
      operationId: randomUUID(), state: 'initiated' }));
    await assert.rejects(f.open().port[method]({ draftId: draft.draftId, missionId: randomUUID(),
      section: 'fieldChanges', limit: 10 }), /owned by another/);
    assert.equal((await f.project.service.get('workmethods')).revision, 0, `${method} must check ownership before recovery`);
    assert.equal(JSON.parse(await readFile(journal, 'utf8')).state, 'initiated');
    const recovered = await f.open().port.listDslDrafts({ missionId: f.missionId, limit: 25 });
    assert.deepEqual(recovered.items.map(item => [item.state, item.committedProjectRevision]), [['committed', 1]]);
    assert.equal((await f.project.service.get('workmethods')).revision, 1, 'the owning Mission can still recover its approved transaction');
  }
});

test('large semantic reviews retain their totals and paginate details without overwhelming the default response', async t => {
  const f = await fixture(t);
  const initial = await newDraft(f, false);
  const resource = parse(await readFile(initial.resources[0].filePath, 'utf8'));
  for (let i = 0; i < 120; i++) resource[`future${i}`] = `before-${i}`;
  await writeFile(initial.resources[0].filePath, format(resource));
  await commit(f, initial);
  const draft = await f.port.startDslDraft({ missionId: f.missionId, workspacePath: f.workspacePath,
    targets: [{ mode: 'edit', ref: initial.resources[0].ref }] });
  const file = draft.resources[0].filePath;
  const edited = parse(await readFile(file, 'utf8'));
  for (let i = 0; i < 120; i++) edited[`future${i}`] = `after-${'x'.repeat(200)}`;
  await writeFile(file, format(edited));
  const review = (await f.port.inspectDslDraft(owned(f, draft))).review;
  assert.ok(Buffer.byteLength(JSON.stringify(review)) <= 8192);
  assert.equal(review.summary.fieldsChanged, 120);
  assert.ok(review.truncation.fieldChanges.omitted > 0);
  let cursor;
  const details = [];
  do {
    const page = await f.port.readDslDraftReview({ ...owned(f, draft), section: 'fieldChanges',
      ref: initial.resources[0].ref, limit: 30, cursor });
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 8192);
    details.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(details.length, review.summary.fieldsChanged);
  const prepared = await f.port.prepareDslDraft(owned(f, draft));
  assert.equal(prepared.status, 'prepared');
  const readReview = authoringModule.createPreparedAuthoringReviewReader({ sdk, stateRoot: join(f.root, 'authoring') });
  const projected = await readReview({ missionId: f.missionId, changeSetId: prepared.changeSet.changeSetId });
  assert.equal(projected.changes[0].action, 'updated');
  assert.equal(projected.review.summary.fieldsChanged, 120);
  assert.deepEqual(projected.review.truncation, prepared.changeSet.review.truncation);
  assert.ok(Buffer.byteLength(JSON.stringify(projected)) < 16384, 'large definitions retain a bounded observation summary');
});

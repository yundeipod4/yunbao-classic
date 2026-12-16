/** Product transport for the original ProjectService. No model or Host is started. */
import { dirname } from 'node:path';
import { text as readText } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { loadPragmaSdk } from './sdk.mjs';
import { createAuthoringCatalog } from './authoring-catalog.mjs';
import { createWorkmethodProject } from './project-store.mjs';
import { exportWorkmethodBundle, externalInvocableRefs, inspectWorkmethodBundle, readBundleSkillPayloads } from './project-bundle.mjs';
import { importWorkmethodBundle } from './bundle-import.mjs';

const sdk = await loadPragmaSdk({ bundle: dirname(dirname(fileURLToPath(import.meta.url))) });
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

/** Upstream FlowEditor publishes its Flow and supporting RuntimeProfiles through
 * the same Project change-set. Graph semantics, merge and CAS remain in the SDK. */
async function flowEditorCommand(input, { service, repository, projectId }) {
  const body = input.draft;
  const resource = sdk.ast.PragmaForwardCompatibleResourceSchema.parse(body.resource);
  const supporting = body.supportingResources.map(value => sdk.ast.PragmaForwardCompatibleResourceSchema.parse(value));
  if (resource.kind !== 'Flow' || supporting.some(value => value.kind !== 'RuntimeProfile')) {
    throw fail(422, 'FLOW_EDITOR_RESOURCE_INVALID', '流程编辑只发布所选 Flow 及节点 RuntimeProfile；其他资源请使用原制作入口。');
  }
  const changeSet = sdk.ast.PragmaProjectChangeSetSchema.parse({
    baseRevision: body.baseRevision, upserts: [...supporting, resource], removals: [],
    requiredUnchangedRefs: body.requiredUnchangedRefs,
  });
  if (input.operation === 'flow-validate') {
    return { diagnostics: await service.validateChangeSet({ projectId, changeSet }) };
  }
  return await publishEditorChange({ service, repository, projectId }, changeSet, body.publicationId, resource);
}

async function publishEditorChange({ service, repository, projectId }, changeSet, id, resource) {
  const publicationId = sdk.z.string().uuid().parse(id);
  const refOf = sdk.ast.canonicalPragmaResourceRef;
  const byRef = resources => new Map(resources.map(value => [refOf(value), value]));
  async function publicationResult(snapshot) {
    // A response may have been lost, or another request may have used this ID.
    // Check the actual publication against its parent, not today's head. The
    // original merge preserves forward-compatible fields just as publish does.
    const parent = await service.get(projectId, snapshot.revision - 1);
    const expected = byRef(parent.resources);
    for (const update of changeSet.upserts) {
      const ref = refOf(update), previous = expected.get(ref);
      expected.set(ref, previous === undefined ? update
        : sdk.ast.mergePragmaResourcePreservingUnknownFields(previous, update));
    }
    const base = await service.get(projectId, changeSet.baseRevision);
    const baseRefs = byRef(base.resources), parentRefs = byRef(parent.resources);
    if (base.revision !== changeSet.baseRevision || changeSet.baseRevision > parent.revision
      || changeSet.requiredUnchangedRefs.some(ref => !isDeepStrictEqual(baseRefs.get(ref), parentRefs.get(ref)))
      || !isDeepStrictEqual(expected, byRef(snapshot.resources))) {
      throw fail(409, resource.kind === 'Flow' ? 'FLOW_PUBLICATION_CONFLICT' : 'EXPERT_PUBLICATION_CONFLICT', '此保存请求的原回执与当前稿不符，请重新核对。');
    }
    return { ...snapshot, savedRef: refOf(resource) };
  }
  const prior = await repository.getRevisionByPublicationId(projectId, publicationId);
  if (prior) return await publicationResult(await service.get(projectId, prior.revision));
  let saved;
  try {
    saved = await service.applyChangeSet({ projectId, changeSet, publicationId });
  } catch (error) {
    // Only a durable receipt for this exact request resolves an uncertain save.
    const committed = await repository.getRevisionByPublicationId(projectId, publicationId);
    if (!committed) throw error;
    saved = await service.get(projectId, committed.revision);
  }
  return await publicationResult(saved);
}

/** Adapt upstream Team identity remapping for unavailable references, resolving
 * both Project-local and external roles. Only this Team changes; no fabricated
 * Expert bodies or global alias map. */
function repairTeamReferences(original, replacements, availableRefs, hasReceipt) {
  const refs = [original.spec.coordinator.ref, ...original.spec.members.map(item => item.ref)];
  const keys = Object.keys(replacements);
  const missing = refs.filter(ref => !availableRefs.has(ref));
  if (!keys.length || keys.some(ref => !refs.includes(ref))
      || (!hasReceipt && (keys.length !== missing.length || missing.some(ref => !keys.includes(ref))))) {
    throw fail(409, 'TEAM_REPAIR_CHANGED', '失效引用已变化，请重新读取原团队后核对；未覆盖。');
  }
  const ref = value => Object.hasOwn(replacements, value) ? replacements[value] : value;
  if (ref(original.spec.coordinator.ref) === null) throw fail(400, 'TEAM_INVALID', '协调专家必须明确替换，不能移除。');
  const id = value => ref(`expert:${value}`)?.slice('expert:'.length) ?? null;
  const result = structuredClone(original);
  result.spec.coordinator.ref = ref(original.spec.coordinator.ref);
  result.spec.members = original.spec.members.flatMap(member => ref(member.ref) === null ? [] : [{ ...member, ref: ref(member.ref) }]);
  for (const kind of ['spawn', 'interact']) {
    const permissions = original.spec.delegation.permissions[kind];
    if (permissions !== undefined) result.spec.delegation.permissions[kind] = Object.fromEntries(
      Object.entries(permissions).flatMap(([source, targets]) => id(source) === null ? []
        : [[id(source), targets.map(id).filter(target => target !== null)]]));
  }
  result.spec.delegation.runtimes = Object.fromEntries(Object.entries(original.spec.delegation.runtimes)
    .flatMap(([source, runtime]) => id(source) === null ? [] : [[id(source), runtime]]));
  result.spec.contextStores = original.spec.contextStores.map(store => {
    if (store.visibility.mode === 'all') return store;
    const expertIds = store.visibility.expertIds.map(id).filter(value => value !== null);
    if (store.visibility.mode === 'whitelist' && !expertIds.length) {
      throw fail(400, 'TEAM_REPAIR_CONTEXT', `移除后资料「${store.namespace}」没有可见成员，请改为替换专家；未扩大可见范围。`);
    }
    return { ...store, visibility: { ...store.visibility, expertIds } };
  });
  return result;
}

export async function projectCommand(input) {
  if (input.operation === 'bundle-inspect') return await inspectWorkmethodBundle(sdk, Buffer.from(input.bytes, 'base64'));
  if (input.operation === 'bundle-skill-source') return await readBundleSkillPayloads(sdk, Buffer.from(input.bytes, 'base64'), input.requirementIds);
  if (input.operation === 'allocate') {
    if (!Number.isInteger(input.count) || input.count < 1 || input.count > 17) throw fail(400, 'TEAM_INVALID', 'Invalid role count.');
    return { ids: Array.from({ length: input.count }, () => sdk.core.generatePragmaResourceId()) };
  }
  const externalResourceRefs = new Set(input.externalRefs);
  const owner = createWorkmethodProject({ sdk, pragmaHome: input.pragmaHome, externalResourceRefs });
  const { service, repository, projectId, readResourceClosure } = owner;
  if (['bundle-import-review', 'bundle-import', 'bundle-import-preflight', 'bundle-import-receipt'].includes(input.operation)) return await importWorkmethodBundle(sdk, owner, input);
  if (input.operation === 'bundle-export') return await exportWorkmethodBundle(sdk, owner, input);
  if (input.operation === 'get') return await service.get(projectId, input.revision);
  if (input.operation === 'expert-create-options' || input.operation === 'expert-create') {
    const snapshot = await service.get(projectId, input.revision);
    const catalog = createAuthoringCatalog({ sdk, snapshot, bindings: input.bindings });
    const { runtimeModels, capabilities } = catalog.options;
    const skills = capabilities.filter(item => item.kind === 'skill');
    const toolset = capabilities.find(item => item.kind === 'tools');
    if (input.operation === 'expert-create-options') return {
      revision: snapshot.revision, profiles: Object.fromEntries(runtimeModels.map(item => {
        const config = catalog.resources.get(item.runtimeProfileRef).spec.config;
        return [item.runtimeProfileRef, { name: item.modelName, model: config.model, connection: config.providerId, thinking: config.thinkingLevel }];
      })), skills: Object.fromEntries(skills.map(item => [item.ref, { key: item.key, name: item.name, description: item.description }])),
      toolNames: toolset?.toolNames ?? [], methods: {}, deliverables: [],
    };
    const c = input.changes;
    const profile = runtimeModels.find(item => item.runtimeProfileRef === c.runtimeRef);
    const methods = Object.entries(c.methods ?? {});
    const tools = [...new Set([...input.tools, ...(methods.length ? ['read_skill'] : [])])];
    if (snapshot.revision !== input.revision || !profile || methods.some(([ref]) => !skills.some(item => item.ref === ref))
      || tools.some(name => !toolset?.toolNames.includes(name))) {
      throw fail(409, 'EXPERT_BINDINGS_CHANGED', '项目或可用配置已变化，请重新打开创建入口核对。');
    }
    const bindings = methods.map(([ref]) => ({ kind: 'skill', ref }));
    if (tools.length) bindings.push({ kind: 'tools', ref: toolset.ref, tools });
    const refs = [profile.runtimeProfileRef, ...bindings.map(item => item.ref)];
    const id = sdk.core.derivePragmaResourceId('yunbao:expert-create:' + input.publicationId);
    const resource = sdk.ast.PragmaForwardCompatibleResourceSchema.parse({
      apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind: 'Expert',
      metadata: { id, name: c.name, description: c.description, tags: c.tags ?? [] },
      spec: { scope: c.scope, instructions: c.instructions, runtime: { ref: profile.runtimeProfileRef },
        capabilities: bindings, yunbaoRole: { avatar: c.avatar ?? 'yunbao-form:base', examplePrompts: c.examplePrompts ?? [],
          deliverables: c.deliverables ?? [], skillUsage: Object.fromEntries(methods.map(([ref, rule]) =>
            [skills.find(item => item.ref === ref).key, rule])) } },
    });
    const refOf = sdk.ast.canonicalPragmaResourceRef;
    const existing = new Set(snapshot.resources.map(refOf));
    if (existing.has(refOf(resource))) throw fail(409, 'EXPERT_ALREADY_EXISTS', '创建请求与已有专家冲突。');
    const changeSet = sdk.ast.PragmaProjectChangeSetSchema.parse({ baseRevision: snapshot.revision,
      upserts: [...refs.filter(ref => !existing.has(ref)).map(ref => catalog.resources.get(ref)), resource],
      requiredUnchangedRefs: [refOf(resource), ...refs.filter(ref => existing.has(ref))], removals: [] });
    return await publishEditorChange(owner, changeSet, input.publicationId, resource);
  }
  if (input.operation === 'expert-publish') {
    const resource = sdk.ast.PragmaForwardCompatibleResourceSchema.parse(input.resource);
    if (resource.kind !== 'Expert' || sdk.ast.canonicalPragmaResourceRef(resource) !== input.ref) {
      throw fail(422, 'EXPERT_TARGET_INVALID', '保存目标与所选专家不一致。');
    }
    const changeSet = sdk.ast.PragmaProjectChangeSetSchema.parse({
      baseRevision: input.revision, upserts: [resource], removals: [],
      requiredUnchangedRefs: [input.ref, ...input.changedBindings],
    });
    return await publishEditorChange(owner, changeSet, input.publicationId, resource);
  }
  if (input.operation === 'flow-validate' || input.operation === 'flow-publish') {
    return await flowEditorCommand(input, { service, repository, projectId });
  }
  if (input.operation === 'flow-source' || input.operation === 'bundle-source') {
    const ref = input.operation === 'flow-source'
      ? sdk.z.string().regex(/^flow:[0-9abcdefghjkmnpqrstvwxyz]{16}$/).parse(input.ref)
      : sdk.ast.PragmaBundleRootRefSchema.parse(input.ref);
    const revision = sdk.z.number().int().positive().parse(input.revision);
    const closure = await readResourceClosure(revision, ref);
    // listResourceClosure owns traversal, including Team/sub-Flow/tool targets.
    // Its result deliberately omits external definitions. Expose only actual
    // invocable slots from that validated closure, not the global Agent catalog.
    return { ...closure, ref, externalRefs: externalInvocableRefs(sdk, closure.resources) };
  }
  if (input.operation !== 'save') throw fail(400, 'TEAM_INVALID', 'Unknown Project operation.');
  const body = input.team;
  const base = await service.get(projectId, body.baseRevision);
  if (base.revision !== body.baseRevision) throw fail(409, 'TEAM_REVISION_MISSING', '团队原修订已不可用，请重新读取。');
  if (body.ref && body.copyFrom) throw fail(400, 'TEAM_INVALID', '编辑与另存不能同时提交。');
  const originalRef = body.ref ?? body.copyFrom;
  let original = originalRef ? base.resources.find(item => item.kind === 'ExpertTeam' && `team:${item.metadata.id}` === originalRef) : undefined;
  if (originalRef && !original) throw fail(409, 'TEAM_REFERENCE_MISSING', '原团队在所选修订中不存在。');
  const receipt = await repository.getRevisionByPublicationId(projectId, body.publicationId);
  const prior = receipt ? await service.get(projectId, receipt.revision) : undefined;
  const availableRefs = snapshot => new Set([...input.externalRefs, ...snapshot.resources
    .filter(item => item.kind === 'Expert').map(item => `expert:${item.metadata.id}`)]);
  if (body.repairRefs !== undefined) {
    if (!body.ref || body.copyFrom || body.collaboration || body.contextVisibility || body.contextSources) {
      throw fail(400, 'TEAM_INVALID', '修复需保留原团队配置。');
    }
    original = repairTeamReferences(original, body.repairRefs, availableRefs(base), Boolean(prior));
    if (original.spec.coordinator.ref !== body.coordinatorRef
        || !isDeepStrictEqual(original.spec.members.map(item => item.ref), body.memberRefs)) {
      throw fail(400, 'TEAM_REPAIR_MISMATCH', '修复后的角色与原引用不符；未更换其他成员。');
    }
  }
  const id = body.ref ? original.metadata.id : sdk.core.generatePragmaResourceId();
  // Same structure as upstream TeamEditor, preserving unseen Context visibility,
  // delegation and extension fields rather than resetting them on a metadata edit.
  const resource = { ...(original ?? {}), apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind: 'ExpertTeam',
    metadata: { ...(original?.metadata ?? {}), id, name: body.name, description: body.description,
      tags: original?.metadata.tags ?? [] },
    spec: { ...(original?.spec ?? {}), coordinator: { ref: body.coordinatorRef },
      members: body.memberRefs.map(ref => ({ ref })), instructions: body.instructions,
      contextStores: original?.spec.contextStores ?? [],
      delegation: original?.spec.delegation ?? { permissions: { spawn: {}, interact: {} },
        maxConcurrency: 4, maxDepth: 3, runtimes: {} } } };
  if (body.collaboration) {
    const { spawn, interact, maxConcurrency, maxDepth } = body.collaboration;
    resource.spec.delegation = { ...resource.spec.delegation, maxConcurrency, maxDepth,
      permissions: { ...resource.spec.delegation.permissions, spawn, interact } };
  }
  if (body.contextVisibility) {
    const scopes = new Map(body.contextVisibility.map(item => [item.ref, item]));
    if (scopes.size !== body.contextVisibility.length || scopes.size !== resource.spec.contextStores.length
      || resource.spec.contextStores.some(item => !scopes.has(item.ref))) {
      throw fail(400, 'TEAM_CONTEXT_MISMATCH', '共享资料必须匹配原团队引用；未添加或移除其他资料。');
    }
    resource.spec.contextStores = resource.spec.contextStores.map(item => {
      const scope = scopes.get(item.ref);
      const { expertIds, ...previous } = item.visibility;
      return { ...item, visibility: { ...previous, mode: scope.mode,
        ...(scope.mode === 'all' ? {} : { expertIds: scope.expertIds }) } };
    });
  }
  const newContexts = [];
  if (body.contextSources) {
    if (body.contextVisibility) throw fail(400, 'TEAM_INVALID', '资料绑定与旧范围字段不能同时提交。');
    resource.spec.contextStores = body.contextSources.map(source => {
      let context;
      if (source.ref) {
        context = base.resources.find(item => item.kind === 'ContextStore' && `context-store:${item.metadata.id}` === source.ref);
        if (!context) throw fail(409, 'TEAM_CONTEXT_MISSING', '所选资料来源已不可用；未按名称替换。');
        if (context.metadata.name !== source.name) throw fail(400, 'TEAM_CONTEXT_MISMATCH', '共享来源名称不在团队编辑中修改。');
      } else {
        if (source.kind !== 'task-file') throw fail(400, 'TEAM_CONTEXT_MISMATCH', '新增资料位需在本次任务中绑定文件。');
        const contextId = sdk.core.generatePragmaResourceId();
        context = { apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind: 'ContextStore',
          metadata: { id: contextId, name: source.name, description: '在本次任务中明确提供的只读资料。', tags: [] },
          spec: { adapter: 'pragma.context.host@v1', binding: `binding:yunbao.task-file.${contextId}`, config: { key: contextId } } };
        newContexts.push(context);
      }
      const ref = `context-store:${context.metadata.id}`;
      const previous = original?.spec.contextStores.find(item => item.ref === ref);
      const { expertIds, ...visibility } = previous?.visibility ?? {};
      return { ...previous, ref, namespace: source.namespace, required: source.required,
        visibility: { ...visibility, mode: source.mode, ...(source.mode === 'all' ? {} : { expertIds: source.expertIds }) } };
    });
  }
  if (!body.instructions.trim()) delete resource.spec.instructions;
  const candidate = sdk.ast.PragmaForwardCompatibleResourceSchema.parse(resource);
  async function publicationResult(snapshot) {
    const parent = body.ref ? undefined : await service.get(projectId, snapshot.revision - 1);
    const published = snapshot.resources.find(item => item.kind === 'ExpertTeam'
      && (body.ref ? `team:${item.metadata.id}` === body.ref : !parent.resources.some(old => old.metadata.id === item.metadata.id)));
    let expected = published && !body.ref ? { ...candidate, metadata: { ...candidate.metadata, id: published.metadata.id } } : candidate;
    // New resources receive IDs from the original SDK. A concurrent/retried
    // publication must compare against the IDs actually committed, not invent a
    // second Context or depend on the order of resources in the receipt.
    for (const context of newContexts) {
      const pendingRef = `context-store:${context.metadata.id}`;
      const slot = candidate.spec.contextStores.find(item => item.ref === pendingRef);
      const publishedSlot = published?.spec.contextStores.find(item => item.namespace === slot.namespace);
      const stored = snapshot.resources.find(item => item.kind === 'ContextStore' && `context-store:${item.metadata.id}` === publishedSlot?.ref);
      const expectedContext = stored && { ...context, metadata: { ...context.metadata, id: stored.metadata.id },
        spec: { ...context.spec, binding: `binding:yunbao.task-file.${stored.metadata.id}`, config: { key: stored.metadata.id } } };
      if (!stored || !isDeepStrictEqual(sdk.ast.PragmaForwardCompatibleResourceSchema.parse(stored),
        sdk.ast.PragmaForwardCompatibleResourceSchema.parse(expectedContext))) {
        throw fail(409, 'TEAM_PUBLICATION_CONFLICT', '原保存回执的资料位内容不符；未覆盖。');
      }
      expected = { ...expected, spec: { ...expected.spec, contextStores: expected.spec.contextStores.map(item =>
        item.ref === pendingRef ? { ...item, ref: publishedSlot.ref } : item) } };
    }
    if (!published || !isDeepStrictEqual(sdk.ast.PragmaForwardCompatibleResourceSchema.parse(published), expected)) {
      throw fail(409, 'TEAM_PUBLICATION_CONFLICT', '此保存请求已有不同内容的回执；未覆盖原团队。');
    }
    return { ...snapshot, savedRef: `team:${published.metadata.id}` };
  }
  if (prior) return await publicationResult(prior);
  let saved;
  try {
    const head = await service.get(projectId);
    const liveRefs = availableRefs(head);
    if ([body.coordinatorRef, ...body.memberRefs].some(ref => !liveRefs.has(ref))) {
      throw fail(409, 'TEAM_REFERENCE_MISSING', '本次保存的团队仍有不可用专家；未按旧引用放行。');
    }
    if (head.resources.some(item => item.kind === 'ExpertTeam' && item.metadata.id !== id && item.metadata.name === body.name)) {
      throw fail(409, 'TEAM_NAME_CONFLICT', '已有同名专家团，请更换名称；原团队未覆盖。');
    }
    // Project publish validates every resource. Preserve already-declared
    // external identities of untouched Teams so one broken Team cannot prevent
    // repairing another. This does not resolve them: catalog still marks them
    // missing, task acceptance requires live roles, and native compile validates
    // the selected resource with its actual external invocables (validateFor).
    for (const item of head.resources) {
      if (item.kind !== 'ExpertTeam' || item.metadata.id === id) continue;
      for (const ref of [item.spec.coordinator.ref, ...item.spec.members.map(member => member.ref)]) externalResourceRefs.add(ref);
    }
    saved = await service.applyChangeSet({ projectId, publicationId: body.publicationId,
      changeSet: { baseRevision: body.baseRevision, upserts: [resource, ...newContexts] } });
  } catch (error) {
    // A concurrent delivery may commit after our initial lookup. Only its exact
    // durable receipt can resolve an uncertain result; all other errors survive.
    const committed = await repository.getRevisionByPublicationId(projectId, body.publicationId);
    if (!committed) throw error;
    saved = await service.get(projectId, committed.revision);
  }
  return await publicationResult(saved);
}

try {
  const result = await projectCommand(JSON.parse(await readText(process.stdin)));
  process.stdout.write(JSON.stringify({ project: result }));
} catch (error) {
  process.stdout.write(JSON.stringify({ error: {
    status: error instanceof sdk.interpreter.PragmaProjectRevisionConflictError ? 409
      : error instanceof sdk.interpreter.PragmaProjectValidationError || error instanceof sdk.z.ZodError
        || error instanceof sdk.interpreter.PragmaBundleFormatError || error instanceof sdk.interpreter.PragmaDslError ? 422 : error.status ?? 502,
    code: error.code ?? 'TEAM_PROJECT_REJECTED', message: error instanceof Error ? error.message : String(error),
  } }));
  process.exitCode = 1;
}

/** Native definition import: original localization + Project transaction.
 * No installation database, Skill installer, credentials or task execution. */
import { isDeepStrictEqual } from 'node:util';
import { bundleLimits, inspectWorkmethodBundle } from './project-bundle.mjs';
import { findBundleConflicts, resolveBundleIdentities } from './bundle-identities.mjs';
import { bindBundleEnvironment, bindUnconfiguredExperts } from './bundle-environment.mjs';
import { selectedSkillPayloads } from './bundle-skills.mjs';

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

export async function importWorkmethodBundle(sdk, owner, input) {
  const { service, repository, projectId } = owner;
  const readFiles = location => repository.withCheckout(location, checkedOut => repository.readFiles(checkedOut));
  const bytes = Buffer.from(input.bytes, 'base64');
  const inspected = await inspectWorkmethodBundle(sdk, bytes);
  const decoded = await sdk.interpreter.decodePragmaBundle({ kind: 'bytes', bytes }, bundleLimits);
  const revision = sdk.z.number().int().nonnegative().parse(input.baseRevision);
  const preflight = input.operation === 'bundle-import-preflight';
  const publicationId = input.operation !== 'bundle-import-review' ? sdk.z.string().uuid().parse(input.publicationId) : undefined;
  const receiptPath = `imports/${publicationId}/receipt.json`;
  const request = { bundleFingerprint: inspected.manifest.bundleFingerprint, baseRevision: revision, conflicts: input.conflicts,
    ...(input.environment?.length ? { environment: input.environment } : {}) };
  async function confirmed(location) {
    const files = await readFiles(location);
    const record = files.get(receiptPath);
    const receipt = record === undefined ? undefined : JSON.parse(record.toString('utf8'));
    if (location.revision !== revision + 1 || !receipt || !isDeepStrictEqual(receipt.request, request)) {
      throw fail(409, 'BUNDLE_PUBLICATION_CONFLICT', '此导入请求的原回执与当前内容不符，未另建修订。');
    }
    return { ...receipt.result, snapshot: await service.get(projectId, location.revision) };
  }
  // The original publication is authoritative after acceptance. Never resolve
  // a lost response against today's Agent names, membership or Project head.
  if (publicationId) {
    const prior = await repository.getRevisionByPublicationId(projectId, publicationId);
    if (prior) {
      const result = await confirmed(prior);
      return input.operation === 'bundle-import' ? result : { committed: result };
    }
  }
  if (input.operation === 'bundle-import-receipt') return { committed: null };
  const base = await service.get(projectId, revision);
  if (base.revision !== revision) throw fail(409, 'BUNDLE_BASE_MISSING', '导入审阅的原修订不存在，请重新检查。');
  const refOf = sdk.ast.canonicalPragmaResourceRef;
  // Metadata from the established Agent owner is only a conflict participant,
  // never a resource to be copied into the Project or an editable local target.
  const external = input.externalRoles.map(role => ({ kind: 'Expert', metadata: { id: role.pragmaResourceId, name: role.name } }));
  const externalRefs = new Set(external.map(refOf));
  if (base.resources.some(resource => externalRefs.has(refOf(resource)))) {
    throw fail(409, 'BUNDLE_ROLE_IDENTITY_CONFLICT', 'Project 与云宝角色身份冲突，请先明确来源。');
  }
  const local = [...base.resources, ...external];
  const conflicts = findBundleConflicts(sdk, inspected.resources, local).map(conflict => ({ ...conflict,
    external: conflict.matches.some(match => externalRefs.has(match.localRef)),
  }));
  if (input.operation === 'bundle-import-review') return { ...inspected, projectId, baseRevision: revision, conflicts,
    environmentOptions: input.bindings ?? null };
  const resolutions = sdk.z.array(sdk.z.object({ resourceRef: sdk.ast.PragmaResourceRefSchema,
    action: sdk.z.enum(['update', 'copy', 'keep_local']), localRefs: sdk.z.array(sdk.ast.PragmaResourceRefSchema).min(1) }).strict()).parse(input.conflicts);
  if (conflicts.some(conflict => conflict.external && resolutions.some(item => item.resourceRef === conflict.ref && item.action === 'update'))) {
    throw fail(409, 'BUNDLE_EXTERNAL_UPDATE', '原 Agent 角色请在原编辑器修改；导入可保留本地或另存副本。');
  }
  if (inspected.manifest.extensions.some(extension => extension.required)) {
    throw fail(422, 'BUNDLE_EXTENSION_UNSUPPORTED', '包需要当前宿主未支持的扩展，未导入。');
  }
  let identities;
  try { identities = resolveBundleIdentities(sdk, inspected.resources, local, resolutions, publicationId); }
  catch (error) { throw fail(409, 'BUNDLE_CONFLICT_UNRESOLVED', error.message); }
  const environment = bindBundleEnvironment(sdk, inspected, identities, resolutions, input.bindings, input.environment,
    { preflight, installedSkills: input.installedSkills, instructionSuffixes: input.instructionSuffixes });
  const paths = sdk.interpreter.collectPragmaProjectArtifactPaths(inspected.resources);
  const localized = sdk.interpreter.localizePragmaBundleResources({ resources: environment.resources,
    manifest: inspected.manifest, identities, requirements: environment.requirements,
    projectArtifactPaths: Object.fromEntries(paths.map(path => [path, `imports/${publicationId}/project/${path}`])),
  });
  const kept = new Set(resolutions.filter(item => item.action === 'keep_local').map(item => localized.resourceMappings.get(item.resourceRef)));
  const imported = localized.resources.filter(resource => !kept.has(refOf(resource)));
  const importedRefs = new Set(imported.map(refOf));
  const changedSkillRefs = new Set(environment.payloadIds.map(id => localized.resourceMappings.get(
    inspected.manifest.requirements.find(item => item.id === id).ownerRef)));
  if (base.resources.some(resource => resource.kind === 'Expert' && !importedRefs.has(refOf(resource))
    && resource.spec.capabilities.some(item => changedSkillRefs.has(item.ref)))) {
    throw fail(409, 'BUNDLE_SKILL_SHARED_CONSUMER', '所选方法会改变保留本地或包外专家的绑定；请另存方法副本，或明确更新完整消费关系。');
  }
  // Full import is intentionally one explicit publication at the reviewed head.
  // Do not rebase a conflict decision onto later resources or half-install files.
  const head = await repository.getHead(projectId);
  if ((head?.revision ?? 0) !== revision) {
    const concurrent = await repository.getRevisionByPublicationId(projectId, publicationId);
    if (concurrent) {
      const result = await confirmed(concurrent);
      return preflight ? { committed: result } : result;
    }
    throw fail(409, 'BUNDLE_TARGET_CHANGED', '目标 Project 已变化，请重新审阅导入冲突。');
  }
  const resources = new Map(base.resources.map(resource => [refOf(resource), resource]));
  for (const resource of imported) {
    const previous = resources.get(refOf(resource));
    resources.set(refOf(resource), previous ? sdk.ast.mergePragmaResourcePreservingUnknownFields(previous, resource) : resource);
  }
  bindUnconfiguredExperts(sdk, resources, localized.resourceMappings, environment.boundExperts);
  // Read original artifacts at the accepted base, not today's head. The SDK's
  // lock identifies generated resource files; all other existing files survive.
  const artifacts = new Map();
  if (revision) {
    const location = await repository.getRevision(projectId, revision);
    const files = await readFiles(location);
    const managed = new Set(['pragma.yaml', 'pragma.lock.yaml', ...base.lock.resources.map(item => item.source)]);
    for (const [path, contents] of files) if (!managed.has(path)) artifacts.set(path, contents);
  }
  const selectedPaths = sdk.interpreter.collectPragmaProjectArtifactPaths(imported);
  for (const [path, contents] of decoded.files) {
    if (!path.startsWith('project/')) continue;
    const target = `imports/${publicationId}/${path}`;
    if (!selectedPaths.some(source => target === source || target.startsWith(`${source.replace(/\/+$/, '')}/`))) continue;
    // The original codec already validated these bytes and paths. ProjectService
    // stages them with writeFile; decoding here would damage binaries or BOMs.
    // Skill payload installation remains with its own existing owner.
    artifacts.set(target, contents);
  }
  const values = [...resources.values()];
  const result = { roots: inspected.manifest.roots.map(ref => localized.resourceMappings.get(ref)),
      mappings: Object.fromEntries(localized.resourceMappings),
      unresolvedRequirements: localized.unresolvedRequirements,
      unboundExperts: inspected.unboundExperts.filter(ref => !environment.boundExperts.some(item => item.sourceRef === ref)).map(ref => localized.resourceMappings.get(ref)),
  };
  // Small import provenance lives in the SAME atomic Project publication, not
  // a separate installation DB or receipt ledger. Original bundle identity and
  // reviewed choices suffice; no custom hash or executable payload is stored.
  if (artifacts.has(receiptPath)) throw fail(409, 'BUNDLE_RECEIPT_PATH_CONFLICT', '导入来源记录路径已存在，未覆盖。');
  artifacts.set(receiptPath, JSON.stringify({ request, result }));
  if (preflight) {
    // The original serializer validates the entire candidate including retained
    // resources and artifacts. This is not a reservation: publish checks again.
    await service.renderProjectFiles({ resources: values, artifacts });
    return { committed: null, resources: inspected.resources,
      skillSource: { bundleFingerprint: inspected.manifest.bundleFingerprint,
        skills: selectedSkillPayloads(sdk, decoded, inspected.resources, environment.payloadIds, bundleLimits) } };
  }
  try { await service.publish({ projectId, expectedRevision: revision, resources: values, artifacts, publicationId, forceRevision: true }); }
  catch (error) {
    const committed = await repository.getRevisionByPublicationId(projectId, publicationId);
    if (!committed) throw error;
    return await confirmed(committed);
  }
  return await confirmed(await repository.getRevisionByPublicationId(projectId, publicationId));
}

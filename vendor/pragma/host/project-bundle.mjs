/** Pragma's native closure, serializers and .pragma codec. This module only
 * bridges Yunbao's existing role owner; it never registers a second role copy.
 * Reference: interpreter/project-loader and Desktop pragma-bundle-service,
 * pqpo/pragma 5232703. See ../LICENSE and ../NOTICE. */
import { createAuthoringCatalog } from './authoring-catalog.mjs';
import { createSkillPayload, inspectSkillPayloads, selectedSkillPayloads } from './bundle-skills.mjs';

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
export const bundleLimits = { maxArchiveBytes: 32 * 1024 * 1024, maxUnpackedBytes: 64 * 1024 * 1024, maxFiles: 4096 };

/** The SDK owns traversal; these are only the external slots it omits. */
export function externalInvocableRefs(sdk, resources) {
  const local = new Set(resources.map(sdk.ast.canonicalPragmaResourceRef));
  const referenced = resources.flatMap(resource => {
    if (resource.kind === 'ExpertTeam') return [resource.spec.coordinator.ref, ...resource.spec.members.map(item => item.ref)];
    if (resource.kind === 'Expert') return resource.spec.tools.flatMap(item =>
      item.target ? [item.target.ref] : item.targets.map(target => target.ref));
    if (resource.kind === 'Flow') return Object.values(resource.spec.graph.steps).flatMap(step => {
      const target = step.expert ?? step.team ?? step.flow;
      return target ? [target.ref] : [];
    });
    return [];
  });
  return [...new Set(referenced.filter(ref => !local.has(ref)))].sort();
}

export async function inspectWorkmethodBundle(sdk, bytes) {
  const decoded = await sdk.interpreter.decodePragmaBundle({ kind: 'bytes', bytes }, bundleLimits);
  const project = await sdk.interpreter.loadPragmaProject({ kind: 'decoded-bundle', bundle: decoded });
  try {
    const diagnostics = await project.validate();
    if (diagnostics.some(item => item.severity === 'error')) throw new sdk.interpreter.PragmaProjectValidationError(diagnostics);
    const resources = project.listResources();
    // Environment readiness is separate from structural validity. In particular,
    // a portable pure role must not borrow a machine's default model.
    return { manifest: decoded.manifest, resources, diagnostics, skillPayloads: inspectSkillPayloads(sdk, decoded, resources),
      unboundExperts: resources.filter(item => item.kind === 'Expert' && !item.spec.runtime)
        .map(sdk.ast.canonicalPragmaResourceRef) };
  } finally {
    await project.dispose();
  }
}

export async function readBundleSkillPayloads(sdk, bytes, requirementIds) {
  const inspected = await inspectWorkmethodBundle(sdk, bytes);
  const decoded = await sdk.interpreter.decodePragmaBundle({ kind: 'bytes', bytes }, bundleLimits);
  return { bundleFingerprint: inspected.manifest.bundleFingerprint,
    skills: selectedSkillPayloads(sdk, decoded, inspected.resources, requirementIds, bundleLimits) };
}

export async function exportWorkmethodBundle(sdk, owner, input) {
  const ref = sdk.ast.PragmaBundleRootRefSchema.parse(input.ref);
  const revision = sdk.z.number().int().positive().parse(input.revision);
  return await owner.readResourceClosure(revision, ref, async (closure, checkedOut) => {
    const refs = externalInvocableRefs(sdk, closure.resources);
    const roles = input.roles ?? [];
    const byRef = new Map(roles.map(role => [`expert:${role.pragmaResourceId}`, role]));
    if (byRef.size !== roles.length || refs.length !== roles.length || refs.some(value => !byRef.has(value))) {
      throw fail(409, 'BUNDLE_EXTERNAL_ROLES_CHANGED', '导出所需的外部专家已变化或缺失，请重新读取；未导出悬空引用。');
    }
    const skills = [...new Set(roles.flatMap(role => role.skills ?? []))];
    const catalog = createAuthoringCatalog({ sdk, snapshot: closure,
      bindings: { models: [], toolNames: roles.length ? input.toolNames : [],
        skills: skills.map(key => ({ key, name: key, description: key })) } });
    const resources = new Map(closure.resources.map(resource => [sdk.ast.canonicalPragmaResourceRef(resource), resource]));
    for (const role of roles) {
      const capabilities = (role.skills ?? []).map(key => {
        const selected = catalog.options.capabilities.find(item => item.kind === 'skill' && item.key === key);
        if (!selected) throw fail(409, 'BUNDLE_SKILL_CONFLICT', `方法引用冲突：${key}；未借用同名方法。`);
        resources.set(selected.ref, catalog.resources.get(selected.ref));
        return { ref: selected.ref, kind: 'skill' };
      });
      // A pure Yunbao role inherits scoped tools at task acceptance. Once it
      // becomes a native Expert, the compiler requires an explicit contribution.
      // Keep this a visible environment requirement; import is not permission.
      const hostTools = catalog.options.capabilities.find(item => item.kind === 'tools');
      if (!hostTools) throw fail(409, 'BUNDLE_HOST_TOOLS_CONFLICT', '工作区工具引用冲突；未导出缺少工具的专家。');
      resources.set(hostTools.ref, catalog.resources.get(hostTools.ref));
      capabilities.unshift({ ref: hostTools.ref, kind: 'tools', tools: input.toolNames });
      const resource = sdk.ast.PragmaForwardCompatibleResourceSchema.parse({
        apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind: 'Expert',
        metadata: { id: role.pragmaResourceId, name: role.name, description: role.description || role.name,
          tags: role.tags ?? [] },
        spec: { scope: role.description || role.name,
          instructions: role.instructions, capabilities, tools: [],
          // Additive native fields preserve product method semantics on return.
          // Other Hosts still receive the readable method rules in instructions.
          yunbaoRole: { skillUsage: role.skillUsage ?? {}, deliverables: role.deliverables ?? [],
            examplePrompts: role.examplePrompts ?? [],
            // Pragma avatarId names its own catalog, not a Yunbao form or image.
            ...(role.avatar ? { avatar: role.avatar } : {}),
            ...(role.expertSource ? { expertSource: role.expertSource } : {}) } },
      });
      resources.set(sdk.ast.canonicalPragmaResourceRef(resource), resource);
    }
    const serializers = new sdk.interpreter.DefinitionSerializerRegistry();
    for (const kind of new Set([...resources.values()].map(item => item.kind))) serializers.register({
      id: `yunbao-resource-${kind}`, version: 'v1', kind,
      canSerialize: value => value.kind === kind,
      serialize: value => sdk.ast.PragmaForwardCompatibleResourceSchema.parse(value),
    });
    // Keep the original repository checkout lease until artifact collection and
    // encoding complete. Never resolve project artifacts against the caller cwd.
    const skillRefs = new Set([...resources.values()].filter(item => item.kind === 'Expert')
      .flatMap(expert => expert.spec.capabilities.filter(binding => binding.kind === 'skill').map(binding => binding.ref)));
    const payloads = new Map();
    for (const inputSkill of input.skillPayloads ?? []) {
      if (payloads.has(inputSkill.key)) throw fail(422, 'BUNDLE_SKILL_SELECTION', '方法不能重复选择。');
      const capability = [...resources.values()].find(item => item.kind === 'Capability'
        && item.spec.adapter === 'pragma.capability.host@v1' && item.spec.config.key === inputSkill.key
        && skillRefs.has(sdk.ast.canonicalPragmaResourceRef(item)));
      if (!capability) throw fail(422, 'BUNDLE_SKILL_SELECTION', `所选方法不在准确闭包中：${inputSkill.key}`);
      payloads.set(inputSkill.key, createSkillPayload(sdk, inputSkill, capability.metadata.id));
    }
    let payloadBytes = 0, payloadFiles = 0;
    let exported = await sdk.interpreter.exportPragmaBundle({
      roots: [ref], include: [...resources.values()], serializers, projectRoot: checkedOut.rootDir,
      host: { exportPayload: async ({ requirement }) => {
        const resource = resources.get(requirement.ownerRef);
        const payload = requirement.kind === 'binding' && resource?.kind === 'Capability'
          && resource.spec.adapter === 'pragma.capability.host@v1' && skillRefs.has(requirement.ownerRef)
          ? payloads.get(resource.spec.config.key) : undefined;
        if (payload) {
          payloadFiles += payload.files.size;
          payloadBytes += [...payload.files.values()].reduce((sum, bytes) => sum + bytes.length, 0);
          if (payloadFiles > bundleLimits.maxFiles || payloadBytes > bundleLimits.maxUnpackedBytes) {
            throw fail(413, 'BUNDLE_TOO_LARGE', '所选方法及依赖副本超过当前包大小或文件数上限。');
          }
        }
        return payload;
      } },
    });
    // Native DSL Capability bindings have no optional flag, but native Bundle
    // requirements do. Only mark a method optional if EVERY consuming role
    // has validated Yunbao method rules and none requires it. Native consumers
    // without these recognized fields retain the SDK's original semantics.
    const optionalRefs = new Set([...resources].filter(([, resource]) => {
      if (resource.kind !== 'Capability') return false;
      const consumers = [...resources.values()].filter(item => item.kind === 'Expert'
        && item.spec.capabilities.some(binding => binding.ref === sdk.ast.canonicalPragmaResourceRef(resource)));
      return consumers.length > 0 && consumers.every(item => {
        if (!item.spec.capabilities.filter(binding => binding.ref === sdk.ast.canonicalPragmaResourceRef(resource)).every(binding => binding.kind === 'skill')) return false;
        const external = byRef.get(sdk.ast.canonicalPragmaResourceRef(item));
        if (external) return !external.skillUsage?.[resource.spec.config.key]?.required;
        const usage = item.spec.yunbaoRole?.skillUsage;
        if (usage === undefined) return false;
        const parsed = sdk.z.record(sdk.z.string(), sdk.z.object({ required: sdk.z.boolean(), when: sdk.z.string(), avoid: sdk.z.string().optional() })).parse(usage);
        const keys = new Set(item.spec.capabilities.filter(binding => binding.kind === 'skill')
          .map(binding => resources.get(binding.ref)?.spec.config.key));
        if (Object.keys(parsed).some(key => !keys.has(key))) throw fail(422, 'BUNDLE_METHOD_RULES_INVALID', '专家方法规则引用未绑定的准确键。');
        return !parsed[resource.spec.config.key]?.required;
      });
    }).map(([ref]) => ref));
    if (optionalRefs.size) {
      const decoded = await sdk.interpreter.decodePragmaBundle({ kind: 'bytes', bytes: exported.bytes }, bundleLimits);
      const { bundleFingerprint, files, ...manifest } = decoded.manifest;
      const payloadFiles = new Map(decoded.files);
      payloadFiles.delete('bundle.json');
      exported = await sdk.interpreter.encodePragmaBundle({ files: payloadFiles, limits: bundleLimits,
        manifest: { ...manifest, requirements: manifest.requirements.map(item =>
          item.kind === 'binding' && optionalRefs.has(item.ownerRef) ? { ...item, required: false } : item) } });
    }
    const inspected = await inspectWorkmethodBundle(sdk, exported.bytes);
    return { ...inspected, bytes: Buffer.from(exported.bytes).toString('base64'),
      source: { projectId: closure.projectId, revision, ref },
      externalRoles: roles.map(role => ({ ref: `expert:${role.pragmaResourceId}`, id: role.id, lastModified: role.lastModified })) };
  });
}

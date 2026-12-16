/** Adapt Pragma Desktop buildExpertCatalog / desktop-bound-resource-policy.
 * Uses the original deterministic ID derivation, not a new stored catalog. Existing
 * exact Project bindings stay valid; only selected dependencies are published
 * by the original authoring transaction. Copyright The Pragma Authors;
 * see ../LICENSE and ../NOTICE. */
import { isDeepStrictEqual } from 'node:util';

export function createAuthoringCatalog({ sdk, bindings, snapshot }) {
  const refOf = sdk.ast.canonicalPragmaResourceRef;
  const identity = config => JSON.stringify([config.runtimeId, config.providerId, config.model]);
  // Option schemas use UTF-16 limits, unlike resource metadata's Unicode limits.
  // Bound display text only; exact source keys and binding identities stay whole.
  const optionText = (value, limit) => value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '');
  const resource = (kind, seed, name, description, spec) => {
    const id = sdk.core.derivePragmaResourceId(seed);
    const limits = sdk.shared.PRAGMA_TEXT_LIMITS[kind === 'Capability' ? 'capability' : 'defaultMetadata'];
    const suffix = ` · ${id}`;
    // Project requires unique names per kind. The option keeps the readable
    // label; the dependency's name includes its original stable resource ID.
    return sdk.ast.PragmaForwardCompatibleResourceSchema.parse({
      apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind,
      metadata: { id, name: sdk.shared.truncatePragmaUnicode(name, limits.name - suffix.length) + suffix,
        description: sdk.shared.truncatePragmaUnicode(description || `云宝已登记能力：${name}`, limits.description),
        tags: ['yunbao-managed', 'default-agent-option'] }, spec,
    });
  };
  const resources = new Map();
  const availableModels = new Set();
  const readyRuntimeRefs = new Set();
  const readyCapabilityRefs = new Set();
  const capabilityTools = new Map();
  const options = { runtimeModels: [], capabilities: [], avatars: [], builtinExperts: [] };
  // Prefer an existing exact resource. Never borrow identity by display name,
  // rewrite an authored profile, or change a previously accepted task binding.
  const select = candidate => {
    const matches = snapshot.resources.filter(item => item.kind === candidate.kind
      && isDeepStrictEqual(item.spec, candidate.spec)).toSorted((a, b) => refOf(a).localeCompare(refOf(b)));
    return matches.find(item => refOf(item) === refOf(candidate)) ?? matches[0]
      ?? (snapshot.resources.some(item => refOf(item) === refOf(candidate)) ? undefined : candidate);
  };
  for (const model of bindings.models) {
    const config = { runtimeId: model.runtimeId, providerId: model.providerId, model: model.modelId,
      ...(model.thinkingLevel === undefined ? {} : { thinkingLevel: model.thinkingLevel }) };
    availableModels.add(identity(config));
    const candidate = resource('RuntimeProfile', `default-agent:runtime:${JSON.stringify(config)}`,
      model.name, '云宝模型连接；不包含凭据。', { adapter: 'pragma.runtime.profile@v1', config });
    const selected = select(candidate);
    if (selected) {
      resources.set(refOf(selected), selected);
      readyRuntimeRefs.add(refOf(selected));
    }
    for (const existing of snapshot.resources.filter(item => item.kind === 'RuntimeProfile')) {
      const value = existing.spec.config;
      if (existing.spec.adapter === 'pragma.runtime.profile@v1' && identity(value) === identity(config)
          && (value.thinkingLevel === undefined || model.thinkingLevels.includes(value.thinkingLevel))) {
        readyRuntimeRefs.add(refOf(existing));
      }
    }
    if (selected) options.runtimeModels.push({ key: model.key, runtimeProfileRef: refOf(selected),
      runtimeName: model.runtimeId, providerName: optionText(model.providerName, 200), modelName: optionText(model.name, 200),
      isDefault: model.isDefault });
  }
  const capabilities = [
    { key: 'workspace-tools', name: '工作区文件与方法', description: '读取文件、搜索和修改；实际执行仍受本次任务权限与人工批准约束。',
      kind: 'tools', toolNames: bindings.toolNames },
    ...bindings.skills.map(skill => ({ ...skill, kind: 'skill', toolNames: [] })),
  ];
  for (const capability of capabilities) {
    const candidate = resource('Capability', `yunbao:capability:${capability.kind}:${capability.key}`,
      capability.name, capability.description,
      { adapter: 'pragma.capability.host@v1', config: { key: capability.key } });
    const bindingOf = item => capability.kind === 'tools' ? 'binding:yunbao.workspace-tools'
      : `binding:yunbao.skill.${item.metadata.id}`;
    candidate.spec.binding = bindingOf(candidate);
    const matches = snapshot.resources.filter(item => item.kind === 'Capability'
      && item.spec.adapter === candidate.spec.adapter && isDeepStrictEqual(item.spec.config, candidate.spec.config)
      && item.spec.binding === bindingOf(item)).toSorted((a, b) => refOf(a).localeCompare(refOf(b)));
    const selected = matches.find(item => refOf(item) === refOf(candidate)) ?? matches[0]
      ?? (snapshot.resources.some(item => refOf(item) === refOf(candidate)) ? undefined : candidate);
    if (selected) resources.set(refOf(selected), selected);
    for (const item of [...(selected ? [selected] : []), ...matches]) {
      readyCapabilityRefs.add(refOf(item));
      if (capability.kind === 'tools') capabilityTools.set(refOf(item), new Set(capability.toolNames));
    }
    if (selected) options.capabilities.push({ ...capability, ref: refOf(selected),
      name: optionText(capability.name, 200), description: optionText(capability.description, 2000) });
  }
  return { options: sdk.builtInAgents.PragmaAgentExpertOptionCatalogSchema.parse(options), resources,
    availableModels, readyRuntimeRefs, readyCapabilityRefs, capabilityTools };
}

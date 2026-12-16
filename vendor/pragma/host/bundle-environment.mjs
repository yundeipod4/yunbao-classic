/** Explicit portable slots -> existing Yunbao Host bindings. The native
 * localizer still owns identity/path rewrites; no installer or model registry. */
import { isDeepStrictEqual } from 'node:util';
import { createAuthoringCatalog } from './authoring-catalog.mjs';

const fail = message => Object.assign(new Error(message), { status: 422, code: 'BUNDLE_ENVIRONMENT_INVALID' });

export function bindBundleEnvironment(sdk, inspected, identities, resolutions, bindings, input,
  { preflight = false, installedSkills = [], instructionSuffixes = [] } = {}) {
  const z = sdk.z, refOf = sdk.ast.canonicalPragmaResourceRef;
  const model = { key: z.string().min(1), modelId: z.string().min(1), thinkingLevel: z.string().nullable() };
  const choices = z.array(z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('runtime'), requirementId: z.string(), ...model }).strict(),
    z.object({ kind: z.literal('expert-runtime'), expertRef: sdk.ast.PragmaResourceRefSchema, ...model }).strict(),
    z.object({ kind: z.literal('skill'), requirementId: z.string(), key: z.string().min(1) }).strict(),
    z.object({ kind: z.literal('skill-payload'), requirementId: z.string() }).strict(),
    z.object({ kind: z.literal('tools'), requirementId: z.string() }).strict(),
    z.object({ kind: z.literal('task-file'), requirementId: z.string() }).strict(),
  ])).parse(input ?? []);
  const payloadIds = choices.filter(item => item.kind === 'skill-payload').map(item => item.requirementId);
  if (!preflight && (installedSkills.length !== payloadIds.length
    || new Set(installedSkills.map(item => item.requirementId)).size !== payloadIds.length
    || installedSkills.some(item => !payloadIds.includes(item.requirementId)))) throw fail('包内方法安装回执与明确选择不一致。');
  if (!choices.length) return { requirements: [], resources: inspected.resources, boundExperts: [], payloadIds };
  if (!bindings) throw fail('当前宿主目录不可用；未猜测模型或方法。');
  const resources = structuredClone(inspected.resources);
  const byRef = new Map(resources.map(item => [refOf(item), item]));
  const mapped = new Map(identities.map(item => [item.sourceRef, item.targetId]));
  const kept = new Set(resolutions.filter(item => item.action === 'keep_local').map(item => item.resourceRef));
  const selected = new Set(), requirements = [], boundExperts = [], skillKeys = new Map();
  const configFor = choice => {
    const entry = bindings.models.find(item => item.key === choice.key && item.modelId === choice.modelId);
    if (!entry || (choice.thinkingLevel !== null && !entry.thinkingLevels.includes(choice.thinkingLevel))) {
      throw fail('所选模型连接或思考档位已不可用，请重新选择；未使用默认模型。');
    }
    return { runtimeId: entry.runtimeId, providerId: entry.providerId, model: entry.modelId,
      ...(choice.thinkingLevel === null ? {} : { thinkingLevel: choice.thinkingLevel }) };
  };
  for (const choice of choices) {
    const selection = choice.expertRef ?? choice.requirementId;
    if (selected.has(selection)) throw fail('同一环境位置不能重复绑定。');
    selected.add(selection);
    const requirement = inspected.manifest.requirements.find(item => item.id === choice.requirementId);
    const ownerRef = choice.kind === 'expert-runtime' ? choice.expertRef : requirement?.ownerRef;
    const owner = byRef.get(ownerRef);
    if (!owner || kept.has(ownerRef)) throw fail('所选环境位置不存在或已保留本地定义，不能借导入修改。');
    if (choice.kind === 'expert-runtime') {
      if (owner.kind !== 'Expert' || owner.spec.runtime) throw fail('仅无 Runtime 的专家可在此明确配置；已有配置请选择原依赖位置。');
      const config = configFor(choice);
      const entry = bindings.models.find(item => item.key === choice.key);
      const { thinkingLevel: ignored, ...baseModel } = entry;
      boundExperts.push({ sourceRef: ownerRef, model: { ...baseModel,
        ...(config.thinkingLevel === undefined ? {} : { thinkingLevel: config.thinkingLevel }) } });
    } else if (choice.kind === 'runtime') {
      if (requirement.kind !== 'runtime' || owner.kind !== 'RuntimeProfile'
          || owner.spec.adapter !== 'pragma.runtime.profile@v1') throw fail('所选依赖不是可配置的原生 Runtime。');
      requirements.push({ requirementId: requirement.id, kind: 'runtime', config: configFor(choice) });
    } else {
      if (requirement.kind !== 'binding' || !isDeepStrictEqual(requirement.path, ['spec', 'binding'])) throw fail('当前依赖不是宿主绑定位置。');
      const id = mapped.get(ownerRef) ?? owner.metadata.id;
      let replacement;
      if (choice.kind === 'task-file') {
        if (owner.kind !== 'ContextStore' || owner.spec.adapter !== 'pragma.context.host@v1') throw fail('当前资料类型不能绑定为任务文件。');
        owner.spec.config = { key: id };
        replacement = `binding:yunbao.task-file.${id}`;
      } else {
        if (owner.kind !== 'Capability' || owner.spec.adapter !== 'pragma.capability.host@v1') throw fail('当前能力类型不能绑定到云宝宿主。');
        const consumers = resources.filter(item => item.kind === 'Expert').flatMap(item => item.spec.capabilities.filter(item => item.ref === ownerRef));
        const skill = choice.kind === 'skill' || choice.kind === 'skill-payload';
        if (!consumers.length || consumers.some(item => item.kind !== (skill ? 'skill' : 'tools'))) throw fail('能力用途与所选绑定不符。');
        if (skill) {
          let key = choice.key;
          if (choice.kind === 'skill-payload') {
            if (!inspected.skillPayloads.some(item => item.requirementId === requirement.id && item.ownerRef === ownerRef)) throw fail('所选依赖没有可安装的原生 Skill 内容。');
            const installed = installedSkills.find(item => item.requirementId === requirement.id && item.ownerRef === ownerRef);
            key = preflight ? owner.spec.config.key : installed?.key;
            if (typeof key !== 'string' || !key) throw fail('包内方法缺少准确安装键。');
            skillKeys.set(ownerRef, { before: owner.spec.config.key, after: key });
            owner.spec.config = { ...owner.spec.config, key };
          } else if (owner.spec.config.key !== key) throw fail('方法必须使用原准确键，不能用同名方法静默替换。');
          if (!(preflight && choice.kind === 'skill-payload') && !bindings.skills.some(item => item.key === key)
            && (requirement.required || choice.kind === 'skill-payload')) throw fail(`所选方法不可用：${key}`);
          replacement = `binding:yunbao.skill.${id}`;
        } else {
          if (consumers.some(item => (item.tools ?? []).some(name => !bindings.toolNames.includes(name)))) throw fail('声明的工具未全部接入当前宿主；未删减工具定义。');
          owner.spec.config = { key: 'workspace-tools' };
          replacement = 'binding:yunbao.workspace-tools';
        }
      }
      requirements.push({ requirementId: requirement.id, kind: 'binding', replacement });
    }
  }
  for (const expert of resources.filter(item => item.kind === 'Expert' && !kept.has(refOf(item)))) {
    const methods = expert.spec.capabilities.filter(item => item.kind === 'skill');
    if (!methods.some(item => skillKeys.has(item.ref))) continue;
    const usage = expert.spec.yunbaoRole?.skillUsage;
    if (usage !== undefined) {
      // Derive from each Capability, not sequential key renames: two selected
      // capabilities may share one source key and acquire separate local keys.
      const next = {};
      for (const method of methods) {
        const change = skillKeys.get(method.ref);
        const before = change?.before ?? byRef.get(method.ref)?.spec.config.key;
        const after = change?.after ?? before;
        if (Object.hasOwn(usage, before)) next[after] = usage[before];
      }
      expert.spec.yunbaoRole.skillUsage = next;
    }
    const suffix = instructionSuffixes.find(item => item.expertRef === refOf(expert));
    if (suffix?.before && expert.spec.instructions.endsWith(`\n${suffix.before}`)) {
      expert.spec.instructions = expert.spec.instructions.slice(0, -suffix.before.length) + suffix.after;
    }
  }
  return { resources, requirements, boundExperts, payloadIds };
}

/** Select pure-role runtimes only from the final target candidate, after copy,
 * update and keep-local. Incoming source resources are not local dependencies. */
export function bindUnconfiguredExperts(sdk, resources, mappings, choices) {
  for (const choice of choices) {
    const catalog = createAuthoringCatalog({ sdk, snapshot: { resources: [...resources.values()] },
      bindings: { models: [choice.model], skills: [], toolNames: [] } });
    const runtimeRef = catalog.options.runtimeModels[0]?.runtimeProfileRef;
    if (!runtimeRef) throw fail('目标 Runtime 身份冲突，未覆盖已有配置。');
    resources.set(runtimeRef, catalog.resources.get(runtimeRef));
    resources.get(mappings.get(choice.sourceRef)).spec.runtime = { ref: runtimeRef };
  }
}

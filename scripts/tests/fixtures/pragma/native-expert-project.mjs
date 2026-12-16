/** Test setup through the adopted production authoring port, not handwritten manifests. */
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadPragmaSdk } from '../../../../vendor/pragma/host/sdk.mjs';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw);
const sdk = await loadPragmaSdk({ bundle: input.bundle });
const { createWorkmethodProject } = await import(pathToFileURL(join(input.bundle, 'host/project-store.mjs')));
const { createWorkmethodAuthoring } = await import(pathToFileURL(join(input.bundle, 'host/project-authoring.mjs')));
const { createAuthoringCatalog } = await import(pathToFileURL(join(input.bundle, 'host/authoring-catalog.mjs')));
const resource = (kind, name, spec) => ({ apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind,
  metadata: { id: sdk.core.generatePragmaResourceId(), name, description: 'Controlled native fixture', tags: [] }, spec });
const refOf = sdk.ast.canonicalPragmaResourceRef;
const catalog = input.bindings ? createAuthoringCatalog({ sdk, bindings: input.bindings, snapshot: { resources: [] } }) : undefined;
const runtimes = input.models.map(model => catalog
  ? catalog.resources.get(catalog.options.runtimeModels.find(item => item.key === model.providerId).runtimeProfileRef)
  : resource('RuntimeProfile', model.providerId,
  { adapter: 'pragma.runtime.profile@v1', config: { runtimeId: 'cloud-pi-agent', ...model } }));
const tools = catalog ? catalog.resources.get(catalog.options.capabilities.find(item => item.key === 'workspace-tools').ref)
  : resource('Capability', 'Selected workspace tools', { adapter: 'pragma.capability.host@v1',
  binding: 'binding:yunbao.workspace-tools', config: { key: 'workspace-tools' } });
const skills = ['exact/allowed', 'exact/manual'].map(key => {
  if (catalog) return catalog.resources.get(catalog.options.capabilities.find(item => item.key === key).ref);
  const item = resource('Capability', key, { adapter: 'pragma.capability.host@v1', config: { key } });
  item.spec.binding = `binding:yunbao.skill.${item.metadata.id}`;
  return item;
});
if (input.bundleDuplicateSkill) {
  const duplicate = resource('Capability', 'Second evidence method', {
    adapter: 'pragma.capability.host@v1', config: { key: 'exact/allowed' },
  });
  duplicate.spec.binding = `binding:yunbao.skill.${duplicate.metadata.id}`;
  skills.push(duplicate);
}
const resources = [...runtimes, tools, ...skills];
const project = createWorkmethodProject({ sdk, pragmaHome: input.pragmaHome,
  externalResourceRefs: new Set(input.externalCoordinator ? [input.externalCoordinator] : []) });
if (input.removeExpert) {
  const previous = await project.authoring.get();
  const removals = previous.resources.filter(item => item.kind === 'ExpertTeam' || refOf(item) === input.removeExpert).map(refOf);
  const saved = await project.authoring.apply({ baseRevision: previous.revision, removals });
  process.stdout.write(JSON.stringify({ revision: saved.revision }));
  process.exit(0);
}
if (input.revise) {
  const previous = await project.authoring.get();
  const changed = previous.resources.filter(item => item.kind === 'Expert').map(item => ({ ...item,
    spec: { ...item.spec, instructions: input.revisionInstructions ?? 'LATER_NATIVE_DEFINITION_MUST_NOT_REPLACE_ACCEPTED_TASK' } }));
  if (input.flowRework) {
    const flow = previous.resources.find(item => item.kind === 'Flow' && item.spec.graph.loops.rework);
    changed.push({ ...flow, spec: { ...flow.spec, graph: { ...flow.spec.graph,
      loops: { rework: { ...flow.spec.graph.loops.rework, maxIterations: 4 } },
      steps: { ...flow.spec.graph.steps, produce: { ...flow.spec.graph.steps.produce,
        prompt: { segments: [{ text: 'LATER_FLOW_MUST_NOT_REPLACE_ACCEPTED_TASK' }] } } },
    } } });
  }
  const saved = await project.authoring.apply({ baseRevision: previous.revision, upserts: changed });
  process.stdout.write(JSON.stringify({ revision: saved.revision }));
  process.exit(0);
}
const port = createWorkmethodAuthoring({ sdk, project: project.authoring, stateRoot: join(input.pragmaHome, 'state/pragma'),
  getCatalog: async () => catalog ? createAuthoringCatalog({ sdk, bindings: input.bindings, snapshot: await project.authoring.get() })
    : ({ resources: new Map(resources.map(item => [refOf(item), item])),
    availableModels: new Set(runtimes.map(item => JSON.stringify([
      item.spec.config.runtimeId, item.spec.config.providerId, item.spec.config.model]))),
    readyRuntimeRefs: new Set(runtimes.map(refOf)),
    capabilityTools: new Map([[refOf(tools), new Set(['read_file', 'read_skill', 'apply_patch', 'list_dir', ...(input.commandTools ? ['run_command'] : [])])]]),
    readyCapabilityRefs: new Set([tools, ...skills].map(refOf)),
    options: { runtimeModels: [], capabilities: [], avatars: [], builtinExperts: [] } }),
  systemExperts: { getResource: () => undefined } });
const missionId = randomUUID();
const draft = await port.startDslDraft({ missionId, workspacePath: input.workspace,
  targets: [{ mode: 'create', key: 'lead', kind: 'Expert', name: '云宝核查专家', description: '分配核查工作，组织复核与结论汇总。' },
    { mode: 'create', key: 'member', kind: 'Expert', name: '云宝交付专家', description: '核对材料与结论，让每份交付有据可查。' },
    { mode: 'create', key: 'team', kind: 'ExpertTeam', name: '原生证据团队', description: '从原始材料到核查报告，协作完成取证、复核与交付。' }] });
const refs = Object.fromEntries(draft.resources.map(item => [item.key, item.ref]));
for (const item of draft.resources) {
  const value = sdk.interpreter.parsePragmaYaml(await readFile(item.filePath, 'utf8'));
  if (item.kind === 'Expert') {
    const member = item.key === 'member';
    value.metadata.tags = member ? ['材料核查', '报告交付'] : ['事实核对', '团队协调'];
    value.spec = { ...value.spec, scope: member ? '阅读原始材料，记录差异与证据，并在确认后生成交付报告。' : '拆分核查事项，协调成员复核，汇总可追溯的交付结论。',
      instructions: `ROLE_${item.key}: use the exact Skill key and check actual evidence.`,
      runtime: { ref: refOf(runtimes[member ? 1 : 0]) },
      capabilities: [{ kind: 'tools', ref: refOf(tools), tools: member ? ['read_file', 'read_skill', 'apply_patch', ...(input.commandTools ? ['run_command'] : [])] : ['list_dir'] },
        ...(member ? skills.map(skill => ({ kind: 'skill', ref: refOf(skill) })) : [])] };
    if (member && input.bundleRules) value.spec.yunbaoRole = {
      skillUsage: { 'exact/allowed': { required: true, when: 'Check evidence', avoid: 'Do not invent sources' },
        'exact/manual': { required: false, when: 'Only on request' } }, deliverables: ['核查报告'],
    };
    // An unrelated Project expert can require the SAME missing method without
    // blocking a single-expert task whose selected consumer marks it optional.
    if (!member && input.bundleRules) value.spec.capabilities.push({ kind: 'skill', ref: refOf(skills[1]) });
    if (member && input.bundleOpaqueRole) value.spec.yunbaoRole = 'future-extension';
    if (input.examplePrompts !== undefined) value.spec.yunbaoRole = {
      ...value.spec.yunbaoRole, examplePrompts: input.examplePrompts,
    };
  } else {
    value.spec = { ...value.spec, coordinator: { ref: input.externalCoordinator ?? refs.lead }, members: [{ ref: refs.member }],
      instructions: 'Keep the original native business rules.' };
  }
  await writeFile(item.filePath, sdk.interpreter.formatPragmaYaml(value));
}
const prepared = await port.prepareDslDraft({ missionId, draftId: draft.draftId });
if (prepared.status !== 'prepared') throw new Error(JSON.stringify(prepared));
// Fixture preparation is not user approval evidence. The real runtime below
// must still ask and consume an actual native operation response for writes.
const receipt = await port.commit({ missionId, changeSetId: prepared.changeSet.changeSetId, operationId: randomUUID() });
if (input.bundleMixed) {
  const current = await project.authoring.get();
  const experts = current.resources.filter(item => item.kind === 'Expert').map(item => structuredClone(item));
  const lead = experts.find(item => refOf(item) === refs.lead);
  const member = experts.find(item => refOf(item) === refs.member);
  delete lead.spec.runtime;
  member.spec.runtime = { ref: refOf(runtimes[0]) };
  await project.authoring.apply({ baseRevision: current.revision, upserts: experts });
}
if (input.flowSource) {
  const schema = { type: 'object', properties: { goal: { type: 'string' } }, required: ['goal'], additionalProperties: false };
  if (input.browserFields) {
    Object.assign(schema.properties, { count: { type: 'integer', description: '保留零值，不将空白变成零' },
      enabled: { type: 'boolean' }, ratio: { type: 'number' },
      rows: { type: 'array', items: { type: 'object', properties: { note: { type: 'string' } }, required: ['note'], additionalProperties: false } } });
    schema.required.push('count', 'enabled', 'rows');
  }
  const flow = resource('Flow', '原生审核流程', {
    input: { schema },
    graph: { start: 'team', steps: {
      team: { team: { ref: refs.team } },
      review: { human: { selectionMode: 'single', prompt: { segments: [{ text: '是否接受？' }] },
        options: [{ value: 'accept', label: '接受' }, { value: 'reject', label: '不接受' }] } },
    }, transitions: { team: 'review', review: { route: 'selection',
      cases: { accept: { end: true }, reject: { fail: 'Review rejected' } },
      fallback: { fail: 'Unknown review response' } } }, loops: {} }, limits: { maxNodeVisits: 5 },
  });
  const additions = [];
  if (input.flowCollaboration) {
    const context = resource('ContextStore', '成员专用依据', {
      adapter: 'pragma.context.host@v1', config: { key: 'flow-evidence' },
    });
    context.spec.binding = `binding:yunbao.task-file.${context.metadata.id}`;
    context.spec.config = { key: context.metadata.id };
    const team = (await project.authoring.get()).resources.find(item => refOf(item) === refs.team);
    const reviewer = resource('Expert', '工具目标复核专家', {
      scope: 'Review a receipt without private source access.', instructions: 'ROLE_indirect: verify the supplied receipt.',
      runtime: { ref: refOf(runtimes[1]) }, capabilities: [],
    });
    const member = (await project.authoring.get()).resources.find(item => refOf(item) === refs.member);
    additions.push(reviewer, { ...member, spec: { ...member.spec, tools: [{
      adapter: 'pragma.tool.call@v1', target: { ref: refOf(reviewer) },
      tool: { name: 'review_receipt', description: 'Ask the independent reviewer to check the verification receipt.', approval: 'none' },
    }] } });
    refs.indirect = refOf(reviewer);
    additions.push(context, { ...team, spec: { ...team.spec,
      ...(input.bundlePermissions ? { delegation: { ...team.spec.delegation,
        permissions: { spawn: { [refs.member.split(':')[1]]: [refs.lead.split(':')[1]] },
          interact: { [refs.member.split(':')[1]]: [refs.lead.split(':')[1]] } },
        runtimes: { [refs.member.split(':')[1]]: refOf(runtimes[1]) },
      }, futureImportField: { keep: 'original' } } : {}),
      contextStores: [{ ref: refOf(context), namespace: 'evidence', required: true,
        visibility: { mode: 'whitelist', expertIds: [refs.member.split(':')[1]] } }],
    } });
    refs.context = refOf(context);
  }
  if (input.nodeOnly) {
    const member = (await project.authoring.get()).resources.find(item => refOf(item) === refs.member);
    const { runtime: _runtime, ...spec } = member.spec;
    additions.push({ ...member, spec });
  }
  if (input.flowExecution) {
    const child = resource('Flow', '原生团队子流程', {
      graph: { start: 'team', steps: { team: { team: { ref: refs.team },
        prompt: { segments: [{ text: 'Review original evidence.' }] } } },
      transitions: { team: { end: true } }, loops: {} }, limits: { maxNodeVisits: 5 },
    });
    additions.push(child);
    flow.spec.graph.steps.team = { flow: { ref: refOf(child) } };
    flow.spec.graph.steps.produce = { expert: { ref: refs.member },
      runtime: { ref: refOf(runtimes[0]), modelSelection: {
        model: { providerId: input.models[0].providerId, modelId: input.models[0].model }, thinkingLevel: 'high' } },
      prompt: { segments: [{ text: 'FLOW_PRODUCE ' }, { variable: { source: 'flow-input', path: ['goal'] } }] } };
    flow.spec.graph.transitions.team = 'produce';
    flow.spec.graph.transitions.produce = 'review';
  }
  if (input.flowRework) {
    flow.spec.limits.maxNodeVisits = 10;
    flow.spec.graph.steps.review.human.options[1] = { value: 'revise', label: '返工' };
    flow.spec.graph.transitions.review.cases = {
      accept: { end: true }, revise: { repeat: { loop: 'rework', goto: 'produce' } },
    };
    flow.spec.graph.loops = { rework: { entry: 'produce', maxIterations: 2,
      onLimit: { fail: 'Rework limit reached' } } };
  }
  refs.flow = refOf(flow);
  await project.authoring.apply({ baseRevision: (await project.authoring.get()).revision, upserts: [...additions, flow] });
}
process.stdout.write(JSON.stringify({ refs, receipt, snapshot: await project.authoring.get() }));

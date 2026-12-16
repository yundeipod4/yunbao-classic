import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Agent, ExpertTeamLibrary, ProjectExpert, SavedExpertTeam } from '@yunbao/workstation-shared-types';
import { expertTeamIssue } from '@yunbao/workstation-shared-types';
import { ExpertCatalog } from './ExpertCatalog';
import { ExpertDefinitionPanel } from './chat/ExpertDefinitionPanel';
import { ExpertDockControl } from './chat/ExpertDockControl';
import { NewTaskExpertShortcuts } from './chat/NewTaskExpertShortcuts';
import { ExpertTeamTaskDialog } from './ExpertTeamTaskDialog';
import { ExpertTeamDetail } from './ExpertTeamDetail';
import type { ExpertControls } from '../services/expertPresentation';
import { workMethodMenuEntries } from '../services/expertPresentation';
import { prepareExpertAuthoring, prepareProjectExpert, prepareSavedTeam } from '../services/expertTeamLibrary';
import { createExpertTeamRequest } from '../services/expertTeamTask';
import type { ModelItem } from './ModelsManager';

const native: ProjectExpert = {
  id: 'pragma:workmethods:expert:2222222222222222', profileKind: 'expert', name: '云宝项目专家', description: '按原始证据交付',
  avatar: 'yunbao-form:f_05', markdownDoc: 'ORIGINAL_NATIVE_INSTRUCTIONS', scope: '核对真实证据并交付', deliverables: [], skills: [],
  projectSource: { projectId: 'workmethods', revision: 3, ref: 'expert:2222222222222222' }, configurationIssue: null,
  runtime: { ref: 'runtime-profile:4444444444444444', runtimeId: 'cloud-pi-agent', providerId: 'native-connection', model: 'kimi-k3', thinkingLevel: 'low' },
};
const legacy: Agent = { id: 'lead', profileKind: 'expert', name: '既有协调专家', description: '协调任务',
  avatar: '', markdownDoc: '', deliverables: [], lastModified: '' };
const saved: SavedExpertTeam = { source: { projectId: 'workmethods', revision: 3, ref: 'team:3333333333333333' },
  name: '混合来源团队', description: '按证据交付', coordinatorId: legacy.id, memberIds: [native.id], instructions: '', missingRefs: [],
  roleRefs: { coordinator: 'expert:1111111111111111', members: [native.projectSource.ref] } };
const library: ExpertTeamLibrary = { projectId: 'workmethods', revision: 3, teams: [saved], experts: [native] };
const controls: ExpertControls = { scope: 'draft', agents: [legacy], teamLibrary: library,
  selectedId: undefined, favoriteIds: [], skillKeys: [], running: false, loading: false, busy: false,
  error: null, notice: null, disabledReason: null, onRefresh: vi.fn(), onFavorite: vi.fn(), onInspect: vi.fn(),
  onBrowse: vi.fn(), onSelect: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn() };
const model: ModelItem = { id: 'legacy-model', name: '本次模型', provider: 'fixture', providerId: 'fixture',
  available: true, modelKind: 'chat', contextWindow: 0, temperature: 0, sourceSummary: '', credentialSourceLabel: null,
  endpoint: null, clutchManaged: false, isCcSwitch: false, requestTransport: 'chat_completions',
  effectiveCapabilities: { tools: true, image: false, source: 'test' } };

describe('Project-local experts share existing readers without legacy identity substitution', () => {
  it('keeps the prepared identity readable in old and new drafts after the directory advances', () => {
    const teamTask = prepareProjectExpert(native, 'project');
    const advanced = { ...native, name: '新版名称', projectSource: { ...native.projectSource, revision: 4 } };
    const show = (draft: typeof teamTask) => renderToStaticMarkup(<ExpertDockControl controls={{ ...controls,
      teamTask: draft, agents: [{ ...legacy, id: native.id, name: advanced.name }],
      teamLibrary: { ...library, revision: 4, experts: [advanced] } }} />);
    expect(show(teamTask)).toContain('专家：云宝项目专家');
    const old = { ...teamTask, name: undefined };
    expect(show(old)).toContain('专家：项目专家 · 修订 3');
    expect(show(old)).not.toContain('新版名称');
    const home = renderToStaticMarkup(<NewTaskExpertShortcuts language="zh" controls={{ ...controls, teamTask,
      shortcuts: [{ kind: 'project-expert', projectId: 'workmethods', ref: native.projectSource.ref }],
      teamLibrary: { ...library, revision: 4, experts: [advanced] } }} />);
    expect(home).toContain('召唤 新版名称');
    expect(home).not.toContain('aria-pressed="true"');
    const request = createExpertTeamRequest(teamTask, '核对', [], []);
    expect(request.source).toEqual(native.projectSource);
    expect(request).not.toHaveProperty('name');
  });
  it('offers the original settings only for missing task dependencies, without preparing or widening bindings', () => {
    const prepare = vi.fn();
    const configure = vi.fn();
    const expert = { ...native, skills: ['exact/research'], skillUsage: { 'exact/research': { required: true, when: '核对科研依据' } } };
    const props = { initial: prepareProjectExpert(expert, 'workspace'), agents: [expert],
      models: [{ ...model, id: 'native-connection', available: false }], skillKeys: [], createsNewDraft: false,
      onClose: vi.fn(), onPrepare: prepare, onOpenSettings: configure };
    const html = renderToStaticMarkup(<ExpertTeamTaskDialog {...props} />);
    expect(html).toContain('配置模型');
    expect(html).toContain('管理技能');
    expect(html).toContain('缺少必要技能：exact/research');
    expect(html).toContain('沿用专家配置');
    const ready = renderToStaticMarkup(<ExpertTeamTaskDialog {...props}
      models={[{ ...model, id: 'native-connection' }]} skillKeys={['exact/research']} />);
    expect(ready).not.toContain('配置模型');
    expect(ready).not.toContain('管理技能');
    expect(prepare).not.toHaveBeenCalled();
    expect(configure).not.toHaveBeenCalled();
  });
  it('prepares optional authoring materials in the original dialog without reading or sending', () => {
    const draft = { ...prepareExpertAuthoring('workspace', model.id), authoringMaterials: {
      skill_keys: ['exact/method'], skill_references: [{ key: 'exact/method', path: 'reference.md' }],
    } };
    const prepare = vi.fn();
    const props = { initial: draft, agents: [], models: [model], skillKeys: ['exact/method'],
      createsNewDraft: false, onClose: vi.fn(), onPrepare: prepare };
    const html = renderToStaticMarkup(<ExpertTeamTaskDialog {...props} skillCatalog={[
      { key: 'exact/method', label: '核查方法', source: '/methods', desc: '', isActiveGlobally: false },
    ]} />);
    expect(html).toContain('参考方法（可选）');
    expect(html).toContain('参考文件（可选）');
    expect(html).toContain('移除参考方法 exact/method');
    expect(html).toContain('reference.md');
    expect(prepare).not.toHaveBeenCalled();
    const missing = renderToStaticMarkup(<ExpertTeamTaskDialog {...props} skillCatalog={[]} />);
    expect(missing).toContain('参考方法已不可用：exact/method');
    const button = missing.indexOf('准备制作');
    expect(missing.slice(missing.lastIndexOf('<button', button), button)).toContain('disabled=""');
  });
  it('shows only saved example questions as keyboard actions, separate from the full role', () => {
    const question = '请核对材料，列出还缺哪些依据。';
    const expert = { ...native, examplePrompts: [question] };
    const callbacks = { ...controls, onUseExample: vi.fn() };
    const html = renderToStaticMarkup(<ExpertDefinitionPanel agent={expert} controls={callbacks} />);
    expect(html).toContain('试试这样问');
    expect(html).toContain(`aria-label="使用示例：${question}"`);
    expect(html.indexOf(question)).toBeLessThan(html.indexOf('完整角色正文'));
    expect(html).not.toContain('使用的方法');
    expect(callbacks.onUseExample).not.toHaveBeenCalled();
    expect(renderToStaticMarkup(<ExpertDefinitionPanel agent={native} controls={callbacks} />)).not.toContain('试试这样问');
    const busy = renderToStaticMarkup(<ExpertDefinitionPanel agent={expert} controls={{ ...callbacks, busy: true }} />);
    expect(busy.match(/<button[^>]*aria-label="使用示例[^>]*>/u)?.[0]).toContain('disabled=""');
  });
  it('offers the same native favorite in the catalog, detail and Home without substituting a legacy role', () => {
    const target = { kind: 'project-expert' as const, projectId: native.projectSource.projectId, ref: native.projectSource.ref };
    const favorites: ExpertControls = { ...controls, shortcuts: [target], onFavoriteProjectExpert: vi.fn(), onPrepareProjectExpert: vi.fn() };
    expect(renderToStaticMarkup(<ExpertCatalog controls={favorites} onClose={vi.fn()} />)).toContain('移出常用');
    expect(renderToStaticMarkup(<ExpertDefinitionPanel agent={native} controls={favorites} />)).toContain('移出常用');
    const home = renderToStaticMarkup(<NewTaskExpertShortcuts controls={{ ...favorites, supportsExperts: false, disabledReason: '当前使用工作流' }} language="zh" />);
    expect(home).toContain(`data-home-project-expert-ref="${target.ref}"`);
    expect(home).toContain(`aria-label="召唤 ${native.name}"`);
    expect(home).not.toContain('disabled=""');
    expect(favorites.onSelect).not.toHaveBeenCalled();
    expect(favorites.onPrepareProjectExpert).not.toHaveBeenCalled();
    for (const state of [{ teamsLoading: true }, { teamLibraryError: '项目读取失败' }]) {
      const cached = { ...favorites, ...state };
      const unavailable = renderToStaticMarkup(<NewTaskExpertShortcuts controls={cached} language="zh" />);
      expect(unavailable).toContain('disabled=""');
      for (const view of [<ExpertCatalog controls={cached} onClose={vi.fn()} />, <ExpertDefinitionPanel agent={native} controls={cached} />]) {
        const html = renderToStaticMarkup(view);
        const label = html.indexOf('移出常用');
        expect(label).toBeGreaterThanOrEqual(0);
        expect(html.slice(html.lastIndexOf('<button', label), label)).not.toContain('disabled=""');
      }
    }
    const newer = { ...native, name: '更新后的专家', projectSource: { ...native.projectSource, revision: 4 } };
    expect(workMethodMenuEntries({ ...favorites, teamLibrary: { ...library, experts: [newer] } })[0].agent).toBe(newer);
    const missing = { ...favorites, agents: [{ ...legacy, id: native.id, name: native.name }], teamLibrary: { ...library, experts: [] } };
    expect(workMethodMenuEntries(missing)[0].agent).toBeUndefined();
    expect(renderToStaticMarkup(<NewTaskExpertShortcuts controls={missing} language="zh" />)).toContain('专家已删除');
  });
  it('carries the selected definition into authoring without executing that expert or changing the user prompt', () => {
    const draft = prepareExpertAuthoring('workspace', model.id, native);
    expect(draft.authoringTarget).toEqual({ source: native.projectSource, name: native.name, avatar: native.avatar });
    expect(expertTeamIssue(draft, [], [model], [])).toBeNull();
    const request = createExpertTeamRequest(draft, '补充失败后的核查方法', [], []);
    expect(request.source).toEqual({ builtin: 'authoring', editTarget: native.projectSource });
    expect(request.prompt).toBe('补充失败后的核查方法');
    expect(request.coordinator).toEqual({ expert_id: '0000000000pragma', model_id: model.id });
    const html = renderToStaticMarkup(<ExpertTeamTaskDialog initial={draft} agents={[]}
      models={[model]} skillKeys={[]} createsNewDraft={true} onClose={vi.fn()} onPrepare={vi.fn()} />);
    expect(html).toContain('对话修改专家');
    expect(html).toContain(native.name);
    expect(html).toContain('修订 3');
    expect(html).toContain('来源对话和草稿保留');
    expect(html).not.toContain('kimi-k3'); // The authoring model is not the target's model.
    const editable = { ...controls, onEditProjectExpert: vi.fn() };
    expect(renderToStaticMarkup(<ExpertCatalog controls={editable} onClose={vi.fn()} />)).toContain(`更多操作：${native.name}`);
    expect(renderToStaticMarkup(<ExpertDefinitionPanel agent={native} controls={editable} />)).toContain('更多专家操作');
    const failed = renderToStaticMarkup(<ExpertDefinitionPanel agent={native} controls={{ ...editable, error: '本次修改准备失败' }} />);
    expect(failed).toContain('role="alert">本次修改准备失败');
    expect(failed).not.toMatch(/<button[^>]*disabled[^>]*>对话修改/);
    const dock = renderToStaticMarkup(<ExpertDockControl controls={{ ...controls, teamTask: draft }} />);
    expect(dock).toContain(`修改：${native.name}`);
    expect(() => createExpertTeamRequest({ ...prepareProjectExpert(native, 'workspace'), authoringTarget: draft.authoringTarget }, '目标', [], [])).toThrow();
  });
  it('prepares the built-in authoring Expert without a saved role or a fake team', () => {
    const draft = { executorKind: 'expert' as const, builtin: 'authoring' as const, workspaceId: 'workspace',
      coordinator: { expertId: '0000000000pragma', modelId: model.id }, members: [], instructions: '', permissionMode: 'auto_edit' as const };
    expect(expertTeamIssue(draft, [], [model], [])).toBeNull();
    expect(createExpertTeamRequest(draft, '创建一位材料核查专家', [], [])).toMatchObject({ executor_kind: 'expert',
      source: { builtin: 'authoring' }, coordinator: { expert_id: '0000000000pragma', model_id: model.id }, members: [], permission_mode: 'auto_edit' });
    expect(expertTeamIssue(draft, [], [], [])).toContain('模型');
    for (const changed of [{ source: native.projectSource }, { members: [{ expertId: 'lead', modelId: model.id }] },
      { instructions: 'role override' }, { coordinator: { expertId: 'lead', modelId: model.id } }, { executorKind: 'team' as const }]) {
      expect(expertTeamIssue({ ...draft, ...changed }, [legacy], [model], [])).not.toBeNull();
      expect(() => createExpertTeamRequest({ ...draft, ...changed }, '目标', [], [])).toThrow();
    }
    expect(() => createExpertTeamRequest(draft, '目标', [], ['ungranted/skill'])).toThrow('技能');
    const html = renderToStaticMarkup(<ExpertTeamTaskDialog initial={draft} agents={[]}
      models={[model]} skillKeys={[]} createsNewDraft={false} onClose={vi.fn()} onPrepare={vi.fn()} />);
    expect(html).toContain('对话制作专家');
    expect(html).toContain('本次模型');
    expect(html).toContain('保存');
    expect(html).not.toContain('协调专家');
    expect(html).not.toContain('团队工作方式');
    expect(html).not.toContain('保存为可复用团队');
    const dock = renderToStaticMarkup(<ExpertDockControl controls={{ ...controls, teamTask: draft }} />);
    expect(dock).toContain('专家：云宝专家助手');
    expect(dock).not.toContain('位成员');
    const catalog = renderToStaticMarkup(<ExpertCatalog controls={{ ...controls, onCreate: vi.fn(), onAuthor: vi.fn(), onImport: vi.fn() }} onClose={vi.fn()} />);
    expect(catalog).toContain('创建专家');
    expect(catalog).not.toContain('>导入</button>');
    expect(catalog).not.toContain('对话制作');
  });
  it('prepares an actual single Expert with no team fields or implicit model switch', () => {
    const draft = prepareProjectExpert(native, 'workspace');
    const models = [{ ...model, id: 'native-connection' }];
    expect(draft).toMatchObject({ executorKind: 'expert', source: native.projectSource, members: [],
      coordinator: { expertId: native.id, modelId: 'native-connection' } });
    expect(expertTeamIssue(draft, [native], models, [])).toBeNull();
    expect(createExpertTeamRequest(draft, '核查本次材料', [], [])).toMatchObject({ executor_kind: 'expert',
      members: [], source: native.projectSource, permission_mode: 'read_only' });
    for (const changed of [{ members: [{ expertId: legacy.id, modelId: model.id }] }, { instructions: 'team rules' },
      { source: saved.source }, { source: undefined }, { executorKind: undefined }]) {
      expect(expertTeamIssue({ ...draft, ...changed }, [native, legacy], models, [])).not.toBeNull();
      expect(() => createExpertTeamRequest({ ...draft, ...changed }, '目标', [], [])).toThrow();
    }
    const html = renderToStaticMarkup(<ExpertTeamTaskDialog initial={draft} agents={[native, legacy]}
      models={models} skillKeys={[]} createsNewDraft={false} onClose={vi.fn()} onPrepare={vi.fn()} />);
    expect(html).toContain('召唤专家');
    expect(html).toContain('kimi-k3');
    expect(html).toContain('思考 低');
    expect(html).not.toContain('团队工作方式');
    expect(html).not.toContain('协调专家');
    expect(html).not.toContain('保存为可复用团队');
    expect(html).not.toContain('既有协调专家');
    const dock = renderToStaticMarkup(<ExpertDockControl controls={{ ...controls, teamTask: draft }} />);
    expect(dock).toContain('专家：云宝项目专家');
    expect(dock).not.toContain('位成员');
  });
  it('lists native definitions with honest actions, not legacy summon/edit/delete callbacks', () => {
    const html = renderToStaticMarkup(<ExpertCatalog controls={controls} onClose={vi.fn()} />);
    expect(html).toContain('云宝项目专家');
    expect(html).toContain('项目专家 · 在专家团中使用');
    expect(html).not.toContain('编辑 云宝项目专家');
    expect(html).not.toContain('删除 云宝项目专家');
    expect(html).toContain('更多操作：既有协调专家');
    expect(controls.onSelect).not.toHaveBeenCalled();
    const shortcut = workMethodMenuEntries({ ...controls, shortcuts: [{ kind: 'team', ...saved.source }],
      teamLibrary: { ...library, teams: [{ ...saved, coordinatorId: native.id, memberIds: [legacy.id] }] } });
    expect(shortcut[0].agent).toEqual(native);
  });
  it('reads the real native body and source; unavailable configuration is not a deleted expert', () => {
    const html = renderToStaticMarkup(<ExpertDefinitionPanel agent={native} controls={controls} />);
    expect(html).toContain('核对真实证据并交付');
    expect(html).toContain('ORIGINAL_NATIVE_INSTRUCTIONS');
    expect(html).toMatch(/<details class="g2-expert-definition__disclosure"><summary>.*?模型与来源.*?<\/summary>/u);
    expect(html).toContain('kimi-k3');
    expect(html).not.toContain('专家已删除');
    expect(html).not.toContain('>召唤<');
    expect(html).not.toContain('>编辑<');
    expect(html).not.toContain('原定义没有单独列出');
    const pending = renderToStaticMarkup(<ExpertDefinitionPanel agent={native} controls={{ ...controls, teamLibrary: null,
      teamLibraryError: '库暂时断开' }} />);
    expect(pending).toContain('库暂时断开');
    expect(pending).toContain('ORIGINAL_NATIVE_INSTRUCTIONS');
    expect(pending).not.toContain('专家已删除');
    const unavailable = renderToStaticMarkup(<ExpertDefinitionPanel agent={{ ...native, configurationIssue: 'Runtime 未配置' }} />);
    expect(unavailable).toContain('能力配置尚未就绪');
    expect(unavailable).not.toContain('无额外 Skill 绑定');
  });
  it('keeps the inspected native revision when the catalog refreshes', () => {
    const newer = { ...native, markdownDoc: 'NEWER_ROLE_NOT_SELECTED', projectSource: { ...native.projectSource, revision: 4 } };
    const html = renderToStaticMarkup(<ExpertDefinitionPanel agent={native} controls={{ ...controls,
      onPrepareProjectExpert: vi.fn(), teamLibrary: { ...library, revision: 4, experts: [newer] } }} />);
    expect(html).toContain('ORIGINAL_NATIVE_INSTRUCTIONS');
    expect(html).toContain('修订 3');
    expect(html).not.toContain('NEWER_ROLE_NOT_SELECTED');
    expect(html).not.toContain('专家已删除');
    expect(html).toContain('>召唤<');
  });
  it('keeps the original model read-only, distinct from the task model, and hides unrelated members', () => {
    const initial = prepareSavedTeam(saved, 'workspace', model.id, [native]);
    expect(initial.members[0].modelId).toBe('native-connection');
    expect(initial.coordinator.modelId).toBe(model.id);
    const html = renderToStaticMarkup(<ExpertTeamTaskDialog initial={initial}
      agents={[legacy, native, { ...legacy, id: 'unrelated', name: '不属于本团队的专家' }]}
      models={[model, { ...model, id: 'native-connection' }]} skillKeys={[]} createsNewDraft={false} onClose={vi.fn()} onPrepare={vi.fn()} />);
    expect(html).toContain('kimi-k3');
    expect(html).toContain('思考 低');
    expect(html).toContain('沿用专家配置');
    expect(html).not.toContain('不属于本团队的专家');
    expect(html).not.toContain('调整为临时组队');
    expect(initial.source).toEqual(saved.source);
    expect(prepareSavedTeam(saved, 'workspace', model.id).members[0].modelId).toBe('');
  });
  it('requires the exact Project revision and connection; never widens an unavailable model', () => {
    const initial = prepareSavedTeam(saved, 'workspace', model.id, [native]);
    const models = [model, { ...model, id: 'native-connection' }];
    expect(expertTeamIssue(initial, [legacy, native], models, [])).toBeNull();
    expect(expertTeamIssue({ ...initial, source: undefined }, [legacy, native], models, [])).toContain('先保存团队');
    expect(expertTeamIssue(initial, [legacy, { ...native, projectSource: { ...native.projectSource, revision: 4 } }], models, [])).toContain('修订已变化');
    expect(expertTeamIssue(initial, [legacy, { ...native, configurationIssue: 'Runtime 未配置' }], models, [])).toContain('Runtime 未配置');
    expect(expertTeamIssue({ ...initial, members: [{ expertId: native.id, modelId: model.id }] }, [legacy, native], models, [])).toContain('原专家配置');
  });
  it('does not call a prepared native coordinator missing, or substitute the name from a newer revision', () => {
    const teamTask = prepareSavedTeam({ ...saved, coordinatorId: native.id, memberIds: [legacy.id] }, 'workspace', model.id, [native]);
    const render = (value: ExpertControls) => renderToStaticMarkup(<ExpertDockControl controls={value} />);
    expect(render({ ...controls, teamTask })).toContain('云宝项目专家 · 1 位成员');
    const reloaded = render({ ...controls, teamTask, teamLibrary: null });
    expect(reloaded).toContain('已准备专家团');
    expect(reloaded).not.toContain('不可用');
    const changed = render({ ...controls, teamTask, teamLibrary: { ...library, experts: [{ ...native,
      name: '新修订的角色名', projectSource: { ...native.projectSource, revision: 4 } }] } });
    expect(changed).not.toContain('新修订的角色名');
  });
  it('reads native members in the same restrained Team detail, without default technical panels', () => {
    const html = renderToStaticMarkup(<ExpertTeamDetail team={saved} agents={[legacy, native]} disabled={false} canPrepare
      titleRef={{ current: null }} onBack={vi.fn()} onPrepare={vi.fn()} onEdit={vi.fn()} onRepair={vi.fn()} onInspect={vi.fn()} />);
    expect(html).toContain('云宝项目专家');
    expect(html).not.toContain('成员 1 不可用');
    expect(html).not.toContain('可委派给');
    expect(html).toContain('aria-expanded="false"');
  });
});

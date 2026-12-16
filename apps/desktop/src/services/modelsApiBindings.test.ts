import { describe, expect, it } from 'vitest';
import { expertTeamIssue, type ExpertRoleTaskDraft, type ProjectExpert, type SavedTeamSource } from '@yunbao/workstation-shared-types';
import { mapModelConfigToUi, type ModelConfig, type ModelEntry } from './modelsApi';

const original: ModelEntry = {
  id: 'original', name: 'Same model', provider_id: 'custom', api_model: 'kimi-k3',
  available: true, reasoning_effort: 'low', request_transport: 'chat_completions',
  effective_capabilities: { image: false, tools: true, source: 'configured' },
};
const alias: ModelEntry = { ...original, id: 'cc-switch-copy', reasoning_effort: 'high' };
const source: SavedTeamSource = { projectId: 'workmethods', revision: 1, ref: 'expert:original' };
const expert: ProjectExpert = {
  id: 'pragma:workmethods:expert:original', name: '科研专家', profileKind: 'expert',
  description: '核对科研依据', markdownDoc: '使用原始科研资料核对结论。', avatar: '', deliverables: [],
  projectSource: source, scope: '核对科研依据', configurationIssue: null,
  runtime: { ref: 'runtime:original', providerId: 'original', model: 'kimi-k3' },
};
const task: ExpertRoleTaskDraft = {
  executorKind: 'expert', workspaceId: 'workspace', source,
  coordinator: { expertId: expert.id, modelId: 'original' }, members: [], instructions: '',
};
const config = (models: ModelEntry[], aliases: ModelEntry[] = []): ModelConfig => ({
  active_model_id: models[0].id, models, model_aliases: aliases,
  provider_catalog: { providers: [], default_model_ids: {} },
});

describe('model presentation and exact expert bindings share the original catalog', () => {
  it('keeps one chat option while preparing the original expert across active-alias changes', () => {
    for (const [primary, secondary] of [[original, alias], [alias, original]]) {
      const mapped = mapModelConfigToUi(config([primary], [secondary]));
      expect(mapped.models.map(model => model.id)).toEqual([primary.id]);
      expect(expertTeamIssue(task, [expert], mapped.bindingModels, [])).toBeNull();
      expect(mapped.bindingModels.find(model => model.id === 'original')?.reasoningEffort).toBe('low');
      expect(mapped.bindingModels.find(model => model.id === 'cc-switch-copy')?.reasoningEffort).toBe('high');
      expect(task.coordinator.modelId).toBe('original');
    }
  });

  it('never replaces a missing or unusable exact connection with a same-name alias', () => {
    expect(expertTeamIssue(task, [expert], mapModelConfigToUi(config([alias])).bindingModels, []))
      .toContain('真实模型');
    const unavailable = { ...original, is_custom: true, available: false };
    expect(expertTeamIssue(task, [expert], mapModelConfigToUi(config([alias], [unavailable])).bindingModels, []))
      .toContain('尚未可用');
    const noTools = { ...original, effective_capabilities: { image: false, tools: false, source: 'configured' } };
    expect(expertTeamIssue(task, [expert], mapModelConfigToUi(config([alias], [noTools])).bindingModels, []))
      .toContain('支持工具');
  });

  it('retains old config responses without introducing duplicate chat entries', () => {
    const legacy = config([original]);
    delete legacy.model_aliases;
    const mapped = mapModelConfigToUi(legacy);
    expect(mapped.bindingModels).toEqual(mapped.models);
  });
});

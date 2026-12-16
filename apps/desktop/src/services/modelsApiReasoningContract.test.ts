import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  mapModelConfigToUi,
  modelReasoningEffortOptions,
  type ModelConfig,
} from './modelsApi';

describe('model reasoning request contract', () => {
  it.each([
    ['glm-5.3', false, '', '默认'],
    ['deepseek-v4-pro-0813', true, 'high', '默认（高）'],
  ] as const)('projects %s capabilities into exact Dock options', (apiModel, toggle, defaultEffort, defaultLabel) => {
    const config: ModelConfig = {
      active_model_id: 'custom-glm-5-3',
      provider_catalog: {
        default_model_ids: { chat: 'custom-glm-5-3' },
        providers: [{
          id: 'custom',
          model_kinds: ['chat', 'image', 'video'],
          default_model_ids: {},
          credential_mode: 'required',
          custom_model_allowed: true,
          remote_catalog: null,
        }],
      },
      models: [{
        id: 'custom-glm-5-3',
        name: 'GLM 5.3',
        provider_id: 'custom',
        api_model: apiModel,
        available: true,
        is_custom: true,
        reasoning_toggle_supported: toggle,
        reasoning_efforts_supported: ['low', 'high', 'max'],
        reasoning_default_effort: defaultEffort,
        reasoning_effort: 'high',
        default_max_output_tokens: 4096,
      }],
    };

    const model = mapModelConfigToUi(config).models[0];
    expect(model.reasoningToggleSupported).toBe(toggle);
    expect(model.reasoningEffort).toBe('high');
    expect(model.reasoningEffortsSupported).toEqual(['low', 'high', 'max']);
    expect(model.defaultMaxOutputTokens).toBe(4096);
    expect(modelReasoningEffortOptions(model.reasoningEffortsSupported, model.reasoningDefaultEffort)).toEqual([
      { id: '', label: defaultLabel },
      { id: 'low', label: '低' },
      { id: 'high', label: '高' },
      { id: 'max', label: '最大' },
    ]);
  });

  it('does not fabricate generic effort controls when the backend declares none', () => {
    expect(modelReasoningEffortOptions([])).toEqual([]);
    expect(modelReasoningEffortOptions(undefined)).toEqual([]);
    expect(modelReasoningEffortOptions(['low', 'high', 'max'], 'max')).toEqual([
      { id: '', label: '默认（最大）' },
      { id: 'low', label: '低' },
      { id: 'high', label: '高' },
      { id: 'max', label: '最大' },
    ]);
  });

  it('preserves connection declarations without inventing unknown capability support', () => {
    const config: ModelConfig = { active_model_id: 'gateway', provider_catalog: { providers: [], default_model_ids: {} }, models: [{
      id: 'gateway', name: 'Custom', provider_id: 'custom', available: true,
      reasoning_capabilities: { toggle_supported: false, efforts_supported: ['medium'] },
      reasoning_efforts_supported: ['medium'], reasoning_effort: 'medium',
      reasoning_capability_source: 'configured', reasoning_capability_note: '未实测',
      request_transport: 'chat_completions',
    }] };
    const model = mapModelConfigToUi(config).models[0];
    expect(model.reasoningToggleSupported).toBe(false);
    expect(model.reasoningCapabilities).toEqual(config.models[0].reasoning_capabilities);
    expect(model.reasoningCapabilitySource).toBe('configured');
    expect(model.reasoningCapabilityNote).toBe('未实测');
    expect(model.reasoningEffort).toBe('medium');
    expect(model.requestTransport).toBe('chat_completions');
  });

  it('does not offer active effort controls while thinking is explicitly disabled', () => {
    expect(modelReasoningEffortOptions(['low', 'high', 'max'], 'high', true)).toEqual([]);
  });

  it.each([undefined, null])('does not invent an output cap for unknown capability %s', (budget) => {
    const config: ModelConfig = { active_model_id: 'unknown', provider_catalog: {
      providers: [], default_model_ids: {},
    }, models: [{
      id: 'unknown', name: 'Unknown', provider_id: 'custom', available: true,
      max_output_tokens: 0, default_max_output_tokens: budget,
    }] };
    const model = mapModelConfigToUi(config).models[0];
    expect(model.defaultMaxOutputTokens).toBeUndefined();
    expect(model.maxOutputTokens).toBe(0);
  });

  it('keeps Settings and Dock on the projected contract instead of a second hardcoded owner', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const manager = readFileSync(new URL('../components/ModelsManager.tsx', import.meta.url), 'utf8');

    expect(app).not.toContain('const COMPOSER_EFFORT_LEVELS');
    expect(app).toContain('modelReasoningEffortOptions(');
    expect(manager).toContain('reasoningEffortsSupported');
    expect(manager).toContain('reasoningToggleSupported');
    expect(manager).toContain("setEditCustomApiModel(model.apiModel || model.name)");
    expect(manager).toContain('defaultMaxOutputTokens');
    expect(manager).not.toContain('placeholder="默认 32768"');
  });
});

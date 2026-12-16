import { describe, expect, it } from 'vitest';

import {
  defaultModelForProviderKind,
  defaultProviderForModelKind,
  modelsForProviderKind,
  providerRequiresApiKey,
  providersForModelKind,
  resolveDefaultTextModelId,
  type ModelConfig,
} from './modelsApi';

const runtimeConfig: ModelConfig = {
  active_model_id: 'runtime-chat-fallback',
  provider_catalog: {
    default_model_ids: {
      chat: 'runtime-chat-default',
      image: 'runtime-image-default',
      video: 'runtime-video-default',
    },
    providers: [
      {
        id: 'runtime-chat-provider',
        model_kinds: ['chat'],
        default_model_ids: { chat: 'runtime-chat-default' },
        credential_mode: 'required',
        custom_model_allowed: false,
        remote_catalog: null,
      },
      {
        id: 'runtime-media-provider',
        model_kinds: ['image', 'video'],
        default_model_ids: {
          image: 'runtime-image-default',
          video: 'runtime-video-default',
        },
        credential_mode: 'none',
        custom_model_allowed: false,
        remote_catalog: null,
      },
      {
        id: 'runtime-custom-provider',
        model_kinds: ['chat', 'image', 'video'],
        default_model_ids: {},
        credential_mode: 'optional',
        custom_model_allowed: true,
        remote_catalog: null,
      },
    ],
  },
  providers: {},
  models: [
    {
      id: 'runtime-chat-fallback',
      name: 'Runtime Chat Fallback',
      provider_id: 'runtime-chat-provider',
      model_kind: 'chat',
      api_model: 'chat-fallback',
      available: true,
    },
    {
      id: 'runtime-chat-default',
      name: 'Runtime Chat Default',
      provider_id: 'runtime-chat-provider',
      model_kind: 'chat',
      api_model: 'chat-default',
      available: true,
    },
    {
      id: 'runtime-image-default',
      name: 'Runtime Image Default',
      provider_id: 'runtime-media-provider',
      model_kind: 'image',
      api_model: 'image-default',
      available: true,
    },
    {
      id: 'runtime-video-default',
      name: 'Runtime Video Default',
      provider_id: 'runtime-media-provider',
      model_kind: 'video',
      api_model: 'video-default',
      available: true,
    },
  ],
};

describe('runtime-owned provider catalog projection', () => {
  it('derives provider choices and defaults from the runtime catalog', () => {
    expect(providersForModelKind(runtimeConfig, 'image').map((provider) => provider.id)).toEqual([
      'runtime-media-provider',
      'runtime-custom-provider',
    ]);
    expect(defaultProviderForModelKind(runtimeConfig, 'chat')).toBe('runtime-chat-provider');
    expect(defaultModelForProviderKind(runtimeConfig, 'runtime-media-provider', 'video')?.id).toBe(
      'runtime-video-default',
    );
  });

  it('uses runtime model rows and credential policy without provider-name branches', () => {
    expect(modelsForProviderKind(runtimeConfig, 'runtime-chat-provider', 'chat').map((model) => model.id)).toEqual([
      'runtime-chat-fallback',
      'runtime-chat-default',
    ]);
    expect(providerRequiresApiKey(runtimeConfig, 'runtime-chat-provider')).toBe(true);
    expect(providerRequiresApiKey(runtimeConfig, 'runtime-media-provider')).toBe(false);
  });

  it('resolves the default chat model declared by the runtime instead of a frontend constant', () => {
    expect(resolveDefaultTextModelId(runtimeConfig)).toBe('runtime-chat-default');
  });
});

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { isImeEnter } from './chatInputKeyboard';
import {
  addCustomChatModel,
  addCustomImageModel,
  addCustomVideoModel,
  defaultModelForProviderKind,
  defaultProviderForModelKind,
  deleteCustomModel,
  fetchOpencodeZenModels,
  fetchProviderApiKey,
  fetchModelsConfig,
  loadModelVerifyState,
  mapModelConfigToUi,
  modelsForProviderKind,
  modelReasoningEffortOptions,
  ModelsConfigError,
  pruneModelVerifyCache,
  PROVIDER_LABELS,
  providerRequiresApiKey,
  providersForModelKind,
  removeModelVerifyResults,
  rehydrateCcSwitchModels,
  probeCustomGateway,
  saveModelVerifyResult,
  saveModelsConfig,
  testModelConnection,
  updateCustomModel,
  type ProviderEntry,
  type ModelConfig,
  type ModelKind,
  type ModelVerifyState,
  type ReasoningCapabilities,
  type UpdateCustomModelInput,
} from '../services/modelsApi';
import { SettingsPageHeader, SettingsPageShell } from './ui/SettingsPageHeader';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { Dialog } from './ui/Dialog';
import { AgentCapabilityTabs } from './AgentCapabilityTabs';
import { ClaudeCodeModelsPanel } from './ClaudeCodeModelsPanel';
import { OpenCodeModelsPanel, MiMoModelsPanel } from './OpenCodeModelsPanel';
import { AdditionalCliAgents } from './AdditionalCliAgents';
import type { AgentCapabilityTabId } from '../services/agentCapabilityTiers';
import { consumeSettingsAgentTab } from '../services/cliConfigApi';
import { G2Select } from './ui/G2Select';
import { Banner } from './ui/Banner';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { Input } from './ui/Input';
import { Field } from './ui/Field';
import { Badge } from './ui/Badge';
import { Card } from './ui/Card';
import { EmptyState } from './ui/EmptyState';
import { G2Menu, G2MenuItem } from './ui/G2Menu';
import { G2Spinner } from './ui/G2Spinner';
import { G2Toast } from './ui/G2Toast';
import { Pill } from './ui/Pill';

export interface ModelItem {
  id: string;
  name: string;
  provider: string;
  providerId: string;
  modelKind?: 'chat' | 'image' | 'video';
  imageBackend?: string;
  available: boolean;
  /** Manual context-window override. Zero means use the catalog value. */
  contextWindow: number;
  temperature: number;
  sourceSummary: string;
  credentialSourceLabel: string | null;
  endpoint: string | null;
  apiModel?: string;
  clutchManaged: boolean;
  isCcSwitch: boolean;
  isCustom?: boolean;
  reasoning?: string;
  reasoningEffort?: string;
  reasoningToggleSupported?: boolean;
  reasoningEffortsSupported?: string[];
  reasoningDefaultEffort?: string;
  reasoningCapabilities?: ReasoningCapabilities;
  reasoningCapabilityNote?: string;
  reasoningCapabilitySource?: string;
  automaticReasoning?: ReasoningCapabilities & { default_effort?: string };
  effectiveCapabilities?: { image: boolean | null; tools: boolean | null; source: string };
  requestTransport?: string;
  defaultMaxOutputTokens?: number;
  maxOutputTokens?: number;
  contextWindowEffective?: number;
  capabilities?: string[];
}

type VerifyState = 'idle' | 'testing' | ModelVerifyState;
type ModelsModal =
  | { type: 'add'; modelKind: ModelKind }
  | { type: 'edit-key'; providerId: string }
  | { type: 'edit-custom'; modelId: string; modelKind: ModelKind; baseUrl: string; apiModel: string;
      initialValues: UpdateCustomModelInput };

interface ModelsManagerProps {
  activeModelId: string;
  setActiveModelId: (id: string) => void;
  selectedModel: string;
  setSelectedModel: (name: string) => void;
  configuredModels: ModelItem[];
  setConfiguredModels: React.Dispatch<React.SetStateAction<ModelItem[]>>;
  setConfiguredBindingModels: React.Dispatch<React.SetStateAction<ModelItem[]>>;
}

import { useLanguage } from './LanguageContext';

function remoteCatalogProvider(config: ModelConfig | null) {
  return config?.provider_catalog.providers.find(
    (provider) => provider.remote_catalog === 'opencode_zen',
  );
}

function remoteCatalogModels(config: ModelConfig | null) {
  const provider = remoteCatalogProvider(config);
  if (!config || !provider) return [];
  return modelsForProviderKind(config, provider.id, 'chat').map((model) => ({
    id: model.id,
    api_model: model.api_model ?? model.id,
    name: model.name,
    supported: true,
  }));
}

export const ModelsManager: React.FC<ModelsManagerProps> = ({
  activeModelId,
  setActiveModelId,
  selectedModel,
  setSelectedModel,
  configuredModels,
  setConfiguredModels,
  setConfiguredBindingModels,
}) => {
  const { t } = useLanguage();

  const verifyStatusLabel = (verify: VerifyState): string | null => {
    if (verify === 'testing') return t('Testing…');
    if (verify === 'ok') return t('Ready');
    if (verify === 'connected') return t('Connection verified');
    if (verify === 'failed') return t('Connection failed');
    return null;
  };

  const [activeModal, setActiveModal] = useState<ModelsModal | null>(null);
  const mounted = useRef(true);
  const modalVisit = useRef(0);
  const modalSaveFlight = useRef<number | null>(null);
  const probeRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      modalVisit.current += 1;
      configReadSequence.current += 1;
      probeRequest.current?.abort();
    };
  }, []);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const addTriggerRef = useRef<HTMLButtonElement>(null);
  const [addModelProviderId, setAddModelProviderId] = useState<string>('');
  const [addModelApiKey, setAddModelApiKey] = useState('');
  const [addModelCustomBaseUrl, setAddModelCustomBaseUrl] = useState('');
  const [addModelCustomApiModel, setAddModelCustomApiModel] = useState('');
  // 云宝式填写：多模型标签（chat 专用），选中标签 = 保存后的 active 模型
  const [customModelTags, setCustomModelTags] = useState<string[]>([]);
  const [customActiveTag, setCustomActiveTag] = useState<string | null>(null);
  const [probeMessage, setProbeMessage] = useState<string | null>(null);
  const [probeModels, setProbeModels] = useState<string[]>([]);
  const [probing, setProbing] = useState(false);
  const [opencodeModels, setOpencodeModels] = useState<
    Array<{ id: string; api_model: string; name: string; supported: boolean }>
  >([]);
  const [loadingOpencodeModels, setLoadingOpencodeModels] = useState(false);
  const [opencodeListMessage, setOpencodeListMessage] = useState<string | null>(null);
  const [selectedOpencodeModelId, setSelectedOpencodeModelId] = useState('');
  const [editCustomBaseUrl, setEditCustomBaseUrl] = useState('');
  const [editCustomApiModel, setEditCustomApiModel] = useState('');
  // #36：思考开关（GLM thinking 二态）与输出上限覆盖
  const [editCustomReasoning, setEditCustomReasoning] = useState('');
  // Image#208：思考程度档（low/medium/high/xhigh/max）
  const [editCustomEffort, setEditCustomEffort] = useState('');
  const [editCustomMaxTokens, setEditCustomMaxTokens] = useState('');
  // #73：上下文窗口手动覆盖（context 徽标分母）。弹窗预填自动识别值（用户可见默认、可改）；
  // 未改动时保存回 0=继续自动跟随规格库，改了才落覆盖值。
  const [editCustomContextWindow, setEditCustomContextWindow] = useState('');
  const [editCustomContextWindowAuto, setEditCustomContextWindowAuto] = useState(0);
  // 多模态拍板：能力多选（text/image/video/audio；空数组=自动判定）
  const [editCustomCapabilities, setEditCustomCapabilities] = useState<string[]>([]);
  const [editReasoningCapabilities, setEditReasoningCapabilities] = useState<ReasoningCapabilities>({});
  const [editCustomApiKey, setEditCustomApiKey] = useState('');
  const [savingAddModel, setSavingAddModel] = useState(false);
  const [savingEditModel, setSavingEditModel] = useState(false);
  const [deletingModelId, setDeletingModelId] = useState<string | null>(null);
  const [providerId, setProviderId] = useState<string>('');
  const [apiKey, setApiKey] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [loading, setLoading] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const [activatingModelId, setActivatingModelId] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState(false);
  const [loadingKey, setLoadingKey] = useState(false);
  const [syncingCcSwitch, setSyncingCcSwitch] = useState(false);
  const [ccSwitchSyncMessage, setCcSwitchSyncMessage] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const configReadSequence = useRef(0);
  const [activeAvailable, setActiveAvailable] = useState(true);
  const [providers, setProviders] = useState<Record<string, ProviderEntry>>({});
  const [runtimeModelConfig, setRuntimeModelConfig] = useState<ModelConfig | null>(null);
  const initialVerify = loadModelVerifyState();
  const [verifyByModel, setVerifyByModel] = useState<Record<string, VerifyState>>(() => ({
    ...initialVerify.verifyByModel,
  }));
  const [verifyMessageByModel, setVerifyMessageByModel] = useState<Record<string, string>>(
    () => ({ ...initialVerify.verifyMessageByModel }),
  );
  const [capabilityTab, setCapabilityTab] = useState<AgentCapabilityTabId>('clutch');

  useEffect(() => {
    const stashed = consumeSettingsAgentTab();
    if (stashed) setCapabilityTab(stashed);
  }, []);

  const applyConfig = useCallback(
    (config: Awaited<ReturnType<typeof fetchModelsConfig>>, updateFormDefaults = true) => {
      if (!mounted.current) return [];
      const mapped = mapModelConfigToUi(config);
      const defaultChatProvider = defaultProviderForModelKind(config, 'chat');
      const remoteProvider = remoteCatalogProvider(config);
      const remoteModels = remoteCatalogModels(config);
      const remoteDefaultModel = remoteProvider
        ? defaultModelForProviderKind(config, remoteProvider.id, 'chat')?.id ?? ''
        : '';
      setRuntimeModelConfig(config);
      setConfiguredModels(mapped.models);
      setConfiguredBindingModels(mapped.bindingModels);
      setProviders(mapped.providers);
      if (updateFormDefaults) {
        setProviderId((current) => (
          config.provider_catalog.providers.some((provider) => provider.id === current)
            ? current
            : defaultChatProvider
        ));
        setAddModelProviderId((current) => (
          providersForModelKind(config, 'chat').some((provider) => provider.id === current)
            ? current
            : defaultChatProvider
        ));
        setOpencodeModels(remoteModels);
        setSelectedOpencodeModelId((current) => (
          remoteModels.some((model) => model.id === current) ? current : remoteDefaultModel
        ));
      }
      setActiveModelId(mapped.activeModelId);
      setActiveAvailable(mapped.activeAvailable);
      const active = mapped.models.find((m) => m.id === mapped.activeModelId);
      setSelectedModel(active?.name ?? '');
      pruneModelVerifyCache(mapped.models.map((model) => model.id));
      return mapped.models;
    },
    [setActiveModelId, setConfiguredModels, setConfiguredBindingModels, setSelectedModel],
  );

  const refresh = useCallback(async (options?: { silent?: boolean; visit?: number }) => {
    if (!mounted.current) return [];
    const visit = options?.visit ?? modalVisit.current;
    const request = ++configReadSequence.current;
    if (!options?.silent) setLoading(true);
    setConfigError(null);
    try {
      const config = await fetchModelsConfig();
      if (configReadSequence.current !== request) return [];
      return applyConfig(config, modalVisit.current === visit);
    } catch (err) {
      if (configReadSequence.current !== request) return [];
      setConfiguredModels([]);
      setConfiguredBindingModels([]);
      setProviders({});
      setRuntimeModelConfig(null);
      if (err instanceof ModelsConfigError) {
        if (err.kind === 'unauthorized') {
          setConfigError(t('Sidecar session expired — quit Yunbao Workstation (Cmd+Q) and reopen the app.'));
        } else if (err.kind === 'server') {
          setConfigError(t('Sidecar backend error — quit Yunbao Workstation (Cmd+Q) and reopen the app.'));
        } else {
          setConfigError(t('Cannot reach Yunbao Workstation sidecar — start the backend on port 8124 (dev) or reopen the packaged app.'));
        }
      } else {
        setConfigError(t('Cannot reach Yunbao Workstation sidecar — start the backend on port 8124 (dev) or reopen the packaged app.'));
      }
      return [];
    } finally {
      if (configReadSequence.current === request) setLoading(false);
    }
  }, [applyConfig, setConfiguredModels, setConfiguredBindingModels]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const resync = () => {
      void refresh({ silent: true });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') resync();
    };
    window.addEventListener('focus', resync);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', resync);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refresh]);

  const handleRescan = useCallback(async () => {
    setRescanning(true);
    try {
      await refresh({ silent: true });
    } finally {
      setRescanning(false);
    }
  }, [refresh]);

  const handleTestConnection = useCallback(async (modelId: string) => {
    if (!mounted.current) return;
    setVerifyByModel((prev) => ({ ...prev, [modelId]: 'testing' }));
    try {
      const result = await testModelConnection(modelId);
      const nextState = saveModelVerifyResult(modelId, result.ok, result.message, result.response_complete);
      setVerifyByModel((prev) => ({ ...prev, [modelId]: nextState }));
      setVerifyMessageByModel((prev) => ({ ...prev, [modelId]: result.message }));
    } catch (err) {
      const message = err instanceof Error ? err.message : t('Connection test failed.');
      setVerifyByModel((prev) => ({ ...prev, [modelId]: 'failed' }));
      setVerifyMessageByModel((prev) => ({ ...prev, [modelId]: message }));
      saveModelVerifyResult(modelId, false, message);
    }
  }, []);

  useEffect(() => {
    if (!addMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (addMenuRef.current && !addMenuRef.current.contains(event.target as Node)) {
        setAddMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [addMenuOpen]);

  const clearGatewayProbe = () => {
    probeRequest.current?.abort();
    probeRequest.current = null;
    setProbeMessage(null);
    setProbeModels([]);
    setProbing(false);
  };

  const resetAddModelForm = (kind?: ModelKind) => {
    setAddModelProviderId(
      runtimeModelConfig
        ? defaultProviderForModelKind(runtimeModelConfig, kind ?? 'chat')
        : '',
    );
    setAddModelApiKey('');
    setAddModelCustomBaseUrl('');
    setAddModelCustomApiModel('');
    setCustomModelTags([]);
    setCustomActiveTag(null);
    clearGatewayProbe();
    applyOpencodeProviderDefaults();
  };

  // 云宝式：把输入框里的模型 id 收为标签
  const commitCustomTag = (raw?: string) => {
    const value = (raw ?? addModelCustomApiModel).trim();
    if (!value) return;
    setCustomModelTags((prev) => (prev.includes(value) ? prev : [...prev, value]));
    setCustomActiveTag((prev) => prev ?? value);
    setAddModelCustomApiModel('');
  };

  const handleProbeGateway = async () => {
    if (probeRequest.current) return;
    const visit = modalVisit.current;
    const editing = activeModal?.type === 'edit-custom' ? activeModal : null;
    const baseUrl = (editing ? editCustomBaseUrl : addModelCustomBaseUrl).trim();
    const key = (editing ? editCustomApiKey : addModelApiKey).trim();
    if (!baseUrl) {
      setProbeMessage(t('Enter the API Base URL to fetch models.'));
      return;
    }
    const request = new AbortController();
    probeRequest.current = request;
    setProbing(true);
    setProbeMessage(null);
    setProbeModels([]);
    try {
      const input = editing && baseUrl === editing.baseUrl.trim() && !key
        ? { model_id: editing.modelId }
        : { base_url: baseUrl, api_key: key || undefined };
      const result = await probeCustomGateway(input, request.signal);
      if (modalVisit.current !== visit || request.signal.aborted) return;
      setProbeMessage(result.message);
      setProbeModels(result.ok ? result.models : []);
    } catch (err) {
      if (modalVisit.current !== visit || request.signal.aborted) return;
      setProbeMessage(err instanceof Error ? err.message : String(err));
      setProbeModels([]);
    } finally {
      if (probeRequest.current === request) {
        probeRequest.current = null;
        if (modalVisit.current === visit) setProbing(false);
      }
    }
  };

  const resetOpencodeForm = () => {
    const provider = remoteCatalogProvider(runtimeModelConfig);
    const models = remoteCatalogModels(runtimeModelConfig);
    setOpencodeModels(models);
    setLoadingOpencodeModels(false);
    setOpencodeListMessage(null);
    setSelectedOpencodeModelId(
      runtimeModelConfig && provider
        ? defaultModelForProviderKind(runtimeModelConfig, provider.id, 'chat')?.id ?? ''
        : '',
    );
  };

  const applyOpencodeProviderDefaults = () => {
    const provider = remoteCatalogProvider(runtimeModelConfig);
    const models = remoteCatalogModels(runtimeModelConfig);
    setOpencodeModels(models);
    setOpencodeListMessage(null);
    setSelectedOpencodeModelId(
      runtimeModelConfig && provider
        ? defaultModelForProviderKind(runtimeModelConfig, provider.id, 'chat')?.id ?? ''
        : '',
    );
  };

  const resetEditCustomForm = () => {
    setEditCustomBaseUrl('');
    setEditCustomApiModel('');
    setEditCustomApiKey('');
  };

  const changeModal = (next: ModelsModal | null) => {
    clearGatewayProbe();
    modalVisit.current += 1;
    modalSaveFlight.current = null;
    setSavingAddModel(false);
    setSavingEditModel(false);
    setSavingKey(false);
    setLoadingKey(false);
    setActiveModal(next);
  };

  const closeModal = () => {
    changeModal(null);
    resetAddModelForm();
    resetEditCustomForm();
    resetOpencodeForm();
    setApiKey('');
    setShowApiKey(false);
    setError(null);
  };

  const refreshOpencodeCatalog = useCallback(async () => {
    const visit = modalVisit.current;
    setLoadingOpencodeModels(true);
    setOpencodeListMessage(null);
    try {
      const result = await fetchOpencodeZenModels();
      if (modalVisit.current !== visit) return;
      if (!result.ok || result.models.length === 0) {
        setOpencodeListMessage(result.message ?? t('Could not refresh model list from opencode.ai.'));
        return;
      }
      setOpencodeModels(result.models);
      setSelectedOpencodeModelId((current) => {
        if (current && result.models.some((model) => model.id === current)) return current;
        const free = result.models.find((model) => model.api_model.endsWith('-free'));
        const provider = remoteCatalogProvider(runtimeModelConfig);
        const declared = runtimeModelConfig && provider
          ? defaultModelForProviderKind(runtimeModelConfig, provider.id, 'chat')?.id
          : undefined;
        return free?.id ?? result.models[0]?.id ?? declared ?? '';
      });
      setOpencodeListMessage(t('Model list updated from opencode.ai.'));
    } catch (err) {
      if (modalVisit.current !== visit) return;
      setOpencodeListMessage(
        err instanceof Error ? err.message : t('Could not refresh model list from opencode.ai.'),
      );
    } finally {
      if (modalVisit.current === visit) setLoadingOpencodeModels(false);
    }
  }, [runtimeModelConfig, t]);

  const renderOpencodeModelPicker = () => (
    <Field
      className="g2-model-field is-wide"
      label={(
        <span className="g2-model-field__label-row">
          <span>{t('Model')}</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void refreshOpencodeCatalog()}
            loading={loadingOpencodeModels}
          >
            {t('Refresh models')}
          </Button>
        </span>
      )}
    >
      <G2Select
        value={selectedOpencodeModelId}
        onChange={(value) => {
          setSelectedOpencodeModelId(String(value));
          setOpencodeListMessage(null);
        }}
        options={opencodeModels.map((model) => ({
          value: model.id,
          label: model.name,
        }))}
        ariaLabel={t('Model')}
      />
      {opencodeListMessage && (
        <p
          className={`g2-model-form__message ${
            opencodeListMessage.toLowerCase().includes('rejected') ||
            opencodeListMessage.toLowerCase().includes('no longer')
              ? 'is-danger'
              : ''
          }`}
        >
          {opencodeListMessage}
        </p>
      )}
    </Field>
  );

  const openAddModal = (kind: ModelKind) => {
    // The selected menu item unmounts. The persistent trigger, not that removed
    // item, is the model editor's return-focus target (including WebKit).
    addTriggerRef.current?.focus({ preventScroll: true });
    setAddMenuOpen(false);
    changeModal({ type: 'add', modelKind: kind });
    setError(null);
    resetAddModelForm(kind);
    resetEditCustomForm();
    setApiKey('');
    setShowApiKey(false);
  };

  const openEditKeyModal = (provider?: string) => {
    const nextProviderId = provider
      ?? (runtimeModelConfig ? defaultProviderForModelKind(runtimeModelConfig, 'chat') : '');
    if (!nextProviderId) return;
    changeModal({ type: 'edit-key', providerId: nextProviderId });
    const visit = modalVisit.current;
    setProviderId(nextProviderId);
    setApiKey('');
    resetOpencodeForm();
    setShowApiKey(false);
    setError(null);
    void (async () => {
      setLoadingKey(true);
      try {
        const key = await fetchProviderApiKey(nextProviderId);
        if (modalVisit.current !== visit) return;
        if (key) {
          setApiKey(key);
          const nextProvider = runtimeModelConfig?.provider_catalog.providers.find(
            (entry) => entry.id === nextProviderId,
          );
          const activeModel = runtimeModelConfig?.models.find((model) => model.id === activeModelId);
          if (
            nextProvider?.remote_catalog === 'opencode_zen'
            && activeModel?.provider_id === nextProviderId
          ) {
            setSelectedOpencodeModelId(activeModelId);
          }
        }
      } catch (err) {
        if (modalVisit.current === visit) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (modalVisit.current === visit) setLoadingKey(false);
      }
    })();
  };

  const openEditCustomModal = (model: ModelItem) => {
    changeModal({
      type: 'edit-custom',
      modelId: model.id,
      modelKind: model.modelKind ?? 'chat',
      baseUrl: model.endpoint ?? '',
      apiModel: model.apiModel || model.name,
      // Compare against the opened form, not a catalog refreshed by another caller.
      initialValues: {
        name: (model.apiModel || model.name).trim(),
        api_model: (model.apiModel || model.name).trim(),
        base_url: (model.endpoint ?? '').trim().replace(/\/+$/, ''),
        reasoning: model.reasoning ?? '',
        reasoning_effort: model.reasoningEffort ?? '',
        reasoning_capabilities: model.reasoningCapabilities ?? {},
        max_output_tokens: model.maxOutputTokens ?? 0,
        context_window: model.contextWindow ?? 0,
        capabilities: model.capabilities ?? [],
      },
    });
    setEditCustomBaseUrl(model.endpoint ?? '');
    setEditCustomApiModel(model.apiModel || model.name);
    setEditCustomApiKey('');
    setEditCustomReasoning(model.reasoning ?? '');
    setEditCustomEffort(model.reasoningEffort ?? '');
    setEditReasoningCapabilities(model.reasoningCapabilities ?? {});
    setEditCustomMaxTokens(model.maxOutputTokens ? String(model.maxOutputTokens) : '');
    const cwEffective = model.contextWindowEffective ?? 0;
    setEditCustomContextWindow(
      model.contextWindow ? String(model.contextWindow) : cwEffective ? String(cwEffective) : '',
    );
    setEditCustomContextWindowAuto(model.contextWindow ? 0 : cwEffective);
    setEditCustomCapabilities(model.capabilities ?? []);
    setError(null);
  };

  const addModelKind: ModelKind | null =
    activeModal?.type === 'add' ? activeModal.modelKind : null;
  const addProviderContract = runtimeModelConfig?.provider_catalog.providers.find(
    (provider) => provider.id === addModelProviderId,
  );
  const addProviderRequiresKey = runtimeModelConfig
    ? providerRequiresApiKey(runtimeModelConfig, addModelProviderId)
    : true;

  const editingProviderId =
    activeModal?.type === 'edit-key' ? activeModal.providerId : null;
  const editingProviderContract = runtimeModelConfig?.provider_catalog.providers.find(
    (provider) => provider.id === providerId,
  );

  const editingCustomModel = activeModal?.type === 'edit-custom'
    ? configuredModels.find((model) => model.id === activeModal.modelId)
    : undefined;
  const hasReasoningDeclaration = editReasoningCapabilities.toggle_supported !== undefined;
  const editingReasoningToggleSupported = hasReasoningDeclaration && editingCustomModel?.requestTransport === 'chat_completions'
    ? editReasoningCapabilities.toggle_supported : (editingCustomModel?.automaticReasoning?.toggle_supported ?? editingCustomModel?.reasoningToggleSupported ?? false);
  const editingEffortOptions = modelReasoningEffortOptions(
    hasReasoningDeclaration && editingCustomModel?.requestTransport === 'chat_completions'
      ? editReasoningCapabilities.efforts_supported : (editingCustomModel?.automaticReasoning?.efforts_supported ?? editingCustomModel?.reasoningEffortsSupported),
    hasReasoningDeclaration ? '' : (editingCustomModel?.automaticReasoning?.default_effort ?? editingCustomModel?.reasoningDefaultEffort),
  );

  const handleAddModel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addModelKind || !runtimeModelConfig) return;
    const visit = modalVisit.current;
    if (modalSaveFlight.current === visit) return;
    const providerContract = runtimeModelConfig.provider_catalog.providers.find(
      (provider) => provider.id === addModelProviderId,
    );
    if (!providerContract) {
      setError(t('Provider catalog is unavailable. Refresh and try again.'));
      return;
    }
    if (providerRequiresApiKey(runtimeModelConfig, addModelProviderId) && !addModelApiKey.trim()) {
      setError(t('Enter an API key for this provider'));
      return;
    }
    modalSaveFlight.current = visit;
    setSavingAddModel(true);
    setError(null);
    try {
      if (!providerContract.custom_model_allowed) {
        const builtinId = providerContract.remote_catalog === 'opencode_zen'
          ? selectedOpencodeModelId
          : defaultModelForProviderKind(
              runtimeModelConfig,
              addModelProviderId,
              addModelKind,
            )?.id ?? '';
        if (!builtinId) {
          setError(t('No model available for this provider yet'));
          return;
        }
        await saveModelsConfig({
          provider_id: addModelProviderId,
          api_key: addModelApiKey.trim() || undefined,
          active_model_id: builtinId,
        });
        if (modalVisit.current === visit) closeModal();
        const models = await refresh({ silent: true, visit });
        const created = models.find((m) => m.id === builtinId);
        if (created?.available) void handleTestConnection(builtinId);
        return;
      }

      const baseUrl = addModelCustomBaseUrl.trim();
      // 云宝式：多模型标签；输入框残留内容自动并入
      const pendingTag = addModelCustomApiModel.trim();
      const chatTags = [...customModelTags, ...(pendingTag && !customModelTags.includes(pendingTag) ? [pendingTag] : [])];
      const apiModel = pendingTag;
      if (!baseUrl || (addModelKind === 'chat' ? chatTags.length === 0 : !apiModel)) {
        setError(t('Base URL and model id are required for custom gateways.'));
        return;
      }

      if (addModelKind === 'chat') {
        const created: Record<string, string> = {};
        for (const tag of chatTags) {
          const result = await addCustomChatModel({
            name: tag,
            api_model: tag,
            base_url: baseUrl,
            provider_id: addModelProviderId,
            api_key: addModelApiKey.trim() || undefined,
          });
          created[tag] = result.model_id;
        }
        const activeTag = customActiveTag && created[customActiveTag] ? customActiveTag : chatTags[0];
        await saveModelsConfig({ active_model_id: created[activeTag] });
        if (modalVisit.current === visit) closeModal();
        const models = await refresh({ silent: true, visit });
        const activeCreated = models.find((m) => m.id === created[activeTag]);
        if (activeCreated?.available) void handleTestConnection(created[activeTag]);
      } else if (addModelKind === 'image') {
        const result = await addCustomImageModel({
          name: apiModel,
          api_model: apiModel,
          base_url: baseUrl,
          provider_id: addModelProviderId,
          api_key: addModelApiKey.trim() || undefined,
        });
        if (modalVisit.current === visit) closeModal();
        const models = await refresh({ silent: true, visit });
        const created = models.find((m) => m.id === result.model_id);
        if (created?.available) void handleTestConnection(result.model_id);
      } else {
        const result = await addCustomVideoModel({
          name: apiModel,
          api_model: apiModel,
          base_url: baseUrl,
          provider_id: addModelProviderId,
          api_key: addModelApiKey.trim() || undefined,
        });
        if (modalVisit.current === visit) closeModal();
        const models = await refresh({ silent: true, visit });
        const created = models.find((m) => m.id === result.model_id);
        if (created?.available) void handleTestConnection(result.model_id);
      }
    } catch (err) {
      if (modalVisit.current !== visit) return;
      const message = err instanceof Error ? err.message : t('Could not save model.');
      setError(message);
      if (providerContract.remote_catalog === 'opencode_zen') {
        setOpencodeListMessage(message);
      }
    } finally {
      if (modalVisit.current === visit) { modalSaveFlight.current = null; setSavingAddModel(false); }
    }
  };

  const handleEditCustomModel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (activeModal?.type !== 'edit-custom') return;
    const visit = modalVisit.current;
    if (modalSaveFlight.current === visit) return;
    const baseUrl = editCustomBaseUrl.trim().replace(/\/+$/, '');
    const apiModel = editCustomApiModel.trim();
    if (!baseUrl || !apiModel) return;
    const contextWindow = Math.max(0, parseInt(editCustomContextWindow, 10) || 0);
    const edited: UpdateCustomModelInput = {
      name: apiModel,
      api_model: apiModel,
      base_url: baseUrl,
      reasoning: editCustomReasoning,
      reasoning_effort: editCustomEffort,
      reasoning_capabilities: editReasoningCapabilities,
      max_output_tokens: Math.max(0, parseInt(editCustomMaxTokens, 10) || 0),
      context_window: editCustomContextWindowAuto > 0 && contextWindow === editCustomContextWindowAuto
        ? 0 : contextWindow,
      capabilities: editCustomCapabilities,
    };
    const changes: UpdateCustomModelInput = Object.fromEntries(Object.entries(edited).filter(([key, value]) =>
      JSON.stringify(value) !== JSON.stringify(activeModal.initialValues[key as keyof UpdateCustomModelInput]),
    ));
    if (editCustomApiKey.trim()) changes.api_key = editCustomApiKey.trim();
    if (Object.keys(changes).length === 0) {
      closeModal();
      return;
    }
    modalSaveFlight.current = visit;
    setSavingEditModel(true);
    setError(null);
    try {
      await updateCustomModel(activeModal.modelId, changes);
      await refresh({ silent: true, visit });
      if (modalVisit.current === visit) closeModal();
      void handleTestConnection(activeModal.modelId);
    } catch (err) {
      if (modalVisit.current === visit) setError(err instanceof Error ? err.message : t('Could not save model.'));
    } finally {
      if (modalVisit.current === visit) { modalSaveFlight.current = null; setSavingEditModel(false); }
    }
  };

  const handleRemoveModel = async (modelId: string, modelName: string) => {
    let message = t('Remove {name} from your model list?').replace('{name}', modelName);
    if (modelId.startsWith('custom-')) {
      message += ` ${t('Remove custom model permanently')}`;
    } else if (modelId.startsWith('cc-switch-')) {
      message += ` ${t('Hide CC Switch imported models')}`;
    } else {
      message += ` ${t('Hide built-in model')}`;
    }
    if (!window.confirm(message)) return;
    setDeletingModelId(modelId);
    setError(null);
    try {
      const config = await deleteCustomModel(modelId);
      removeModelVerifyResults([modelId]);
      applyConfig(config);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not remove "${modelName}".`);
    } finally {
      setDeletingModelId(null);
    }
  };

  const handleActivate = async (modelId: string) => {
    const model = configuredModels.find((item) => item.id === modelId);
    if (!model) return;
    setActivatingModelId(modelId);
    setError(null);
    setActiveModelId(modelId);
    setSelectedModel(model.name);
    try {
      await saveModelsConfig({ active_model_id: modelId });
      void refresh({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Could not switch to this model.'));
      void refresh({ silent: true });
    } finally {
      setActivatingModelId(null);
    }
  };

  const handleConnectProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiKey.trim()) return;
    const visit = modalVisit.current;
    if (modalSaveFlight.current === visit) return;
    modalSaveFlight.current = visit;
    const savedProviderId = providerId;
    setSavingKey(true);
    setError(null);
    try {
      const savedProviderContract = runtimeModelConfig?.provider_catalog.providers.find(
        (entry) => entry.id === savedProviderId,
      );
      await saveModelsConfig({
        provider_id: savedProviderId,
        api_key: apiKey.trim(),
        ...(savedProviderContract?.remote_catalog === 'opencode_zen' && selectedOpencodeModelId
          ? { active_model_id: selectedOpencodeModelId }
          : {}),
      });
      if (modalVisit.current === visit) closeModal();
      const models = await refresh({ silent: true, visit });
      const providerModels = models.filter((model) => model.providerId === savedProviderId);
      void Promise.all(providerModels.map((model) => handleTestConnection(model.id)));
    } catch (err) {
      if (modalVisit.current === visit) setError(err instanceof Error ? err.message : t('Could not save API key.'));
    } finally {
      if (modalVisit.current === visit) { modalSaveFlight.current = null; setSavingKey(false); }
    }
  };

  const handleRehydrateCcSwitch = async () => {
    setSyncingCcSwitch(true);
    setCcSwitchSyncMessage(null);
    setError(null);
    try {
      const result = await rehydrateCcSwitchModels();
      await refresh({ silent: true });
      setCcSwitchSyncMessage({
        tone: result.ok ? 'success' : 'error',
        text: result.message,
      });
    } catch (err) {
      setCcSwitchSyncMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : t('CC Switch import failed.'),
      });
    } finally {
      setSyncingCcSwitch(false);
    }
  };

  const activeVerify = activeModelId ? verifyByModel[activeModelId] ?? 'idle' : 'idle';
  const activeVerifyMessage = activeModelId ? verifyMessageByModel[activeModelId] : undefined;

  const currentStatusLine = (() => {
    if (!activeModelId || !activeAvailable) {
      return t('Pick a model below or add an API key to get started.');
    }
    if (activeVerify === 'testing') return t('Testing connection…');
    if (activeVerify === 'ok') return activeVerifyMessage ? t(activeVerifyMessage) : t('Ready to use.');
    if (activeVerify === 'connected') return activeVerifyMessage ? t(activeVerifyMessage) : t('Connection verified');
    if (activeVerify === 'failed') {
      return activeVerifyMessage ? t(activeVerifyMessage) : t('Last test failed — fix the key or choose another model.');
    }
    return t('Not tested yet — press Test when you want to verify.');
  })();

  const statusTone =
    !activeAvailable || activeVerify === 'failed'
      ? 'rose'
      : activeVerify === 'ok'
        ? 'emerald'
        : 'neutral';

  return (
    <>
    <SettingsPageShell wide>
      <SettingsPageHeader
        isModalStyle
        icon="layers"
        title={t('Models by Agent')}
        description={t('Yunbao Workstation models power the built-in agent. CLI tabs show each tool native model configuration.')}
        actions={
          capabilityTab === 'clutch' ? (
            <div className="g2-models-header-actions">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void handleRescan()}
                loading={loading || rescanning}
                className="g2-models-rescan"
              >
                <YunbaoIcon name="sync" />
                {t('Rescan')}
              </Button>
              <div className="g2-models-add-menu-host" ref={addMenuRef}>
                <Button
                  ref={addTriggerRef}
                  size="sm"
                  onClick={() => setAddMenuOpen((open) => !open)}
                  aria-haspopup="menu"
                  aria-expanded={addMenuOpen}
                >
                  <YunbaoIcon name="add" />
                  {t('Add model')}
                  <YunbaoIcon name="keyboard_arrow_down" />
                </Button>
                {addMenuOpen ? (
                  <G2Menu className="g2-model-add-menu">
                    <G2MenuItem
                      onClick={() => openAddModal('chat')}
                    >
                      {t('Add text model')}
                    </G2MenuItem>
                    <G2MenuItem
                      onClick={() => openAddModal('image')}
                    >
                      {t('Add image model')}
                    </G2MenuItem>
                    <G2MenuItem
                      onClick={() => openAddModal('video')}
                    >
                      {t('Add video model')}
                    </G2MenuItem>
                  </G2Menu>
                ) : null}
              </div>
            </div>
          ) : null
        }
      />

        <AgentCapabilityTabs activeTab={capabilityTab} onTabChange={setCapabilityTab} className="g2-models-capability-tabs" />

        <div hidden={capabilityTab !== 'claude-cli'}>
          <ClaudeCodeModelsPanel />
        </div>
        <div hidden={capabilityTab !== 'opencode-cli'}>
          <OpenCodeModelsPanel />
        </div>
        <div hidden={capabilityTab !== 'mimo-cli'}>
          <MiMoModelsPanel />
        </div>
        <div hidden={capabilityTab !== 'more'}>
          <AdditionalCliAgents />
        </div>

        {capabilityTab === 'clutch' ? (
        <>
        {(configError || (error && !activeModal)) && (
          <Banner variant="danger" className="g2-models-error-banner">
            {configError || error}
          </Banner>
        )}

        <Card
          className={`g2-model-current-card ${
            statusTone === 'rose'
              ? 'is-rose'
              : statusTone === 'emerald'
                ? 'is-emerald'
                : 'is-neutral'
          }`}
        >
          <p className="g2-model-current-card__kicker">{t('Current model')}</p>
          <p className="g2-model-current-card__name">{selectedModel || t('None selected')}</p>
          <p
            className={`g2-model-current-card__status ${
              statusTone === 'rose'
                ? 'is-danger'
                : statusTone === 'emerald'
                  ? 'is-success'
                  : ''
            }`}
          >
            {currentStatusLine}
          </p>
        </Card>

        <section className="g2-models-section">
          <div className="g2-models-section__head">
            <h3 className="g2-models-section__title">{t('Available models')}</h3>
            <span className="g2-models-section__count">{configuredModels.length} {t('listed')}</span>
          </div>

          {loading && configuredModels.length === 0 ? (
            <div className="g2-models-loading" role="status">
              <G2Spinner size="sm" label={t('Loading models…')} />
              <span>{t('Loading models…')}</span>
            </div>
          ) : configuredModels.length === 0 ? (
            <EmptyState
              title={t('No models yet')}
              hint={t('Add an API key or import from CC Switch.')}
            >
              <Button
                size="sm"
                onClick={() => openEditKeyModal()}
              >
                {t('Add API key')}
              </Button>
            </EmptyState>
          ) : (
            <div className="g2-model-list">
              {configuredModels.map((model) => {
                const isActive = activeModelId === model.id;
                const verify = verifyByModel[model.id] ?? 'idle';
                const statusLabel = verifyStatusLabel(verify);
                const rowMessage = verifyMessageByModel[model.id];
                const canUse = model.available;
                const canRemove = !isActive;
                const canEdit = model.clutchManaged || model.isCustom;
                return (
                  <div
                    key={model.id}
                    role={canUse && !isActive ? 'button' : undefined}
                    tabIndex={canUse && !isActive ? 0 : undefined}
                    onClick={() => {
                      if (canUse && !isActive && !activatingModelId) {
                        void handleActivate(model.id);
                      }
                    }}
                    onKeyDown={(event) => {
                      if ((event.key === 'Enter' || event.key === ' ') && canUse && !isActive && !activatingModelId) {
                        event.preventDefault();
                        void handleActivate(model.id);
                      }
                    }}
                    className={`g2-model-row${isActive ? ' is-active' : ''}${canUse && !activatingModelId ? ' is-clickable' : ''}${!canUse ? ' is-unavailable' : ''}`}
                  >
                    <div className="g2-model-row__copy">
                      <div className="g2-model-row__heading">
                        <span className="g2-model-row__name">{model.name}</span>
                        <span className="g2-model-row__provider">{model.provider}</span>
                        {/* Image#200（参考智谱列表）：上下文长度徽标——三层解析的有效值（#73），编辑弹窗可手调 */}
                        {(model.contextWindow || model.contextWindowEffective) ? (
                          <Badge
                            size="sm"
                            className="g2-product-code-meta"
                            title={model.contextWindow ? '手动设置的上下文窗口（编辑可改）' : '自动识别的上下文窗口（模型规格库）'}
                          >
                            {(() => {
                              const cw = model.contextWindow || model.contextWindowEffective || 0;
                              return cw >= 10000 ? `${(cw / 10000).toFixed(cw % 10000 === 0 ? 0 : 1)}万` : String(cw);
                            })()}
                          </Badge>
                        ) : null}
                        {/* 多模态拍板：能力徽标（用户勾选集；空=自动判定不显示） */}
                        {(model.capabilities ?? []).includes('image') && (
                          <Badge
                            variant="info"
                            size="sm"
                            title="已声明支持图片输入（多模态）"
                          >
                            图
                          </Badge>
                        )}
                        {(model.capabilities ?? []).includes('video') && (
                          <Badge
                            variant="info"
                            size="sm"
                            title="已声明支持视频输入（多模态）"
                          >
                            影
                          </Badge>
                        )}
                        {(model.capabilities ?? []).includes('audio') && (
                          <Badge
                            variant="info"
                            size="sm"
                            title="已声明支持音频输入（多模态）"
                          >
                            音
                          </Badge>
                        )}
                        {model.modelKind === 'image' && (
                          <Badge variant="info">{t('Image')}</Badge>
                        )}
                        {model.modelKind === 'video' && (
                          <Badge variant="info">{t('Video')}</Badge>
                        )}
                        {model.isCustom && (
                          <Badge>{t('Custom')}</Badge>
                        )}
                        {!canUse && (
                          <Badge>{t('Needs key')}</Badge>
                        )}
                        {isActive && (
                          <Badge variant="info">{t('In use')}</Badge>
                        )}
                        {statusLabel && (
                          <Badge variant={verify === 'ok' ? 'success' : verify === 'failed' ? 'danger' : 'neutral'}>
                            {statusLabel}
                          </Badge>
                        )}
                      </div>
                      <p className="g2-model-row__description">{model.sourceSummary}</p>
                      {model.endpoint && (
                        <p className="g2-model-row__endpoint">{model.endpoint}</p>
                      )}
                      {verify === 'failed' && rowMessage && (
                        <p className="g2-model-row__error">{t(rowMessage)}</p>
                      )}
                      {verify === 'connected' && rowMessage && (
                        <p className="g2-model-row__description">{t(rowMessage)}</p>
                      )}
                    </div>
                    <div
                      className={`g2-model-row__actions ${
                        verify === 'testing' || deletingModelId === model.id
                          ? 'is-busy'
                          : ''
                      }`}
                    >
                      <IconButton
                        size="sm"
                        disabled={!canUse || verify === 'testing'}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleTestConnection(model.id);
                        }}
                        label={
                          verify === 'testing'
                            ? t('Testing connection')
                            : verify === 'idle'
                              ? t('Test connection')
                              : t('Retest connection')
                        }
                      >
                        <YunbaoIcon
                          name={verify === 'testing' ? 'progress_activity' : 'activity_circle'}
                          spin={verify === 'testing'}
                        />
                      </IconButton>
                      {canEdit && (
                        <IconButton
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (model.isCustom) openEditCustomModal(model);
                            else openEditKeyModal(model.providerId);
                          }}
                          label={t('Edit model')}
                        >
                          <YunbaoIcon name="edit" />
                        </IconButton>
                      )}
                      {canRemove && (
                        <IconButton
                          size="sm"
                          disabled={deletingModelId === model.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleRemoveModel(model.id, model.name);
                          }}
                          className="g2-model-remove-action"
                          label={t('Remove model')}
                        >
                          <YunbaoIcon name="delete" />
                        </IconButton>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="g2-model-import-row">
            <span className="g2-model-import-row__copy">
              {t('Import CC Switch providers into Yunbao Workstation (built-in agent credentials only).')}
            </span>
            <Button
                variant="ghost"
                size="sm"
                loading={syncingCcSwitch}
                onClick={() => void handleRehydrateCcSwitch()}
              >
                {t('Import models')}
            </Button>
            {ccSwitchSyncMessage && (
              <G2Toast
                variant={ccSwitchSyncMessage.tone === 'success' ? 'success' : 'danger'}
                title={ccSwitchSyncMessage.text}
                dismissLabel={t('Dismiss')}
                onDismiss={() => setCcSwitchSyncMessage(null)}
              />
            )}
          </div>
        </section>
        </>
        ) : null}
    </SettingsPageShell>

      {activeModal && (
        <Dialog
          title={activeModal.type === 'add'
            ? activeModal.modelKind === 'chat'
              ? t('Add text model')
              : activeModal.modelKind === 'image'
                ? t('Add image model')
                : t('Add video model')
            : activeModal.type === 'edit-key'
              ? t('Update API key')
              : t('Edit custom model')}
          description={t('Configure the provider and model runtime contract')}
          onClose={closeModal}
          closeOnOverlay={false}
          size="lg"
          height="fixed"
          panelClassName="g2-model-editor-dialog"
          bodyClassName="g2-model-editor-dialog__body"
          purpose="model-editor"
          footer={(
            <>
              <Button type="button" variant="ghost" size="sm" onClick={closeModal}>
                {t('Cancel')}
              </Button>
              {activeModal.type === 'add' && (
                <Button
                  type="submit"
                  size="sm"
                  form="models-add-form"
                  loading={savingAddModel}
                >
                  {t('Save')}
                </Button>
              )}
              {activeModal.type === 'edit-key' && (
                <Button
                  type="submit"
                  size="sm"
                  form="models-edit-key-form"
                  loading={savingKey}
                >
                  {t('Save')}
                </Button>
              )}
              {activeModal.type === 'edit-custom' && (
                <Button
                  type="submit"
                  size="sm"
                  form="models-edit-custom-form"
                  loading={savingEditModel}
                >
                  {t('Save')}
                </Button>
              )}
            </>
          )}
        >
              {error && (
                <Banner variant="danger">
                  {error}
                </Banner>
              )}

              {activeModal.type === 'add' && addModelKind && (
                <form id="models-add-form" onSubmit={(e) => void handleAddModel(e)} className="g2-model-form">
                  <p className="g2-model-form__intro">
                    {addProviderContract?.custom_model_allowed
                      ? t('Custom gateway — non-built-in model. Fill in the endpoint details below.')
                      : t('Built-in provider — enter your API key to enable this model.')}
                  </p>
                  <div className="g2-model-form__grid">
                    <Field label={t('Provider')}>
                      <G2Select
                        value={addModelProviderId}
                        onChange={(value) => {
                          const next = String(value);
                          setAddModelProviderId(next);
                          setAddModelApiKey('');
                          clearGatewayProbe();
                          setError(null);
                          const nextProvider = runtimeModelConfig?.provider_catalog.providers.find(
                            (provider) => provider.id === next,
                          );
                          if (nextProvider?.remote_catalog === 'opencode_zen') {
                            applyOpencodeProviderDefaults();
                          } else {
                            resetOpencodeForm();
                          }
                          setShowApiKey(false);
                        }}
                        options={(runtimeModelConfig
                          ? providersForModelKind(runtimeModelConfig, addModelKind)
                          : []).map((provider) => ({
                          value: provider.id,
                          label: PROVIDER_LABELS[provider.id] ?? provider.id,
                        }))}
                        ariaLabel={t('Provider')}
                      />
                    </Field>
                    <Field label={addProviderRequiresKey ? t('API key') : t('API key (optional)')}>
                      <div className="g2-secret-field">
                        <Input
                          type={showApiKey ? 'text' : 'password'}
                          required={addProviderRequiresKey}
                          value={addModelApiKey}
                          onChange={(e) => {
                            setAddModelApiKey(e.target.value);
                            clearGatewayProbe();
                            setError(null);
                            setOpencodeListMessage(null);
                          }}
                          placeholder="sk-••••••••"
                          autoComplete="off"
                          className="g2-secret-input"
                        />
                        <IconButton
                          size="sm"
                          disabled={!addModelApiKey}
                          onClick={() => setShowApiKey((visible) => !visible)}
                          className="g2-secret-input-toggle"
                          label={showApiKey ? t('Hide API key') : t('Show API key')}
                        >
                          <YunbaoIcon name={showApiKey ? 'visibility' : 'visibility_off'} />
                        </IconButton>
                      </div>
                    </Field>
                    {addModelKind === 'chat'
                      && addProviderContract?.remote_catalog === 'opencode_zen'
                      && renderOpencodeModelPicker()}
                    {addProviderContract?.custom_model_allowed && (
                      <>
                        <Field className="g2-model-field is-wide" label={t('Base URL')}>
                          <Input
                            required
                            value={addModelCustomBaseUrl}
                            onChange={(e) => {
                              setAddModelCustomBaseUrl(e.target.value);
                              clearGatewayProbe();
                            }}
                            placeholder={
                              addModelKind === 'chat'
                                ? 'https://api.example.com/v1'
                                : 'https://api.example.com'
                            }
                          />
                        </Field>
                        <Field
                          className="g2-model-field is-wide"
                          label={addModelKind === 'chat' ? t('Models') : t('API model id')}
                        >
                          {addModelKind === 'chat' && customModelTags.length > 0 && (
                            <div className="g2-model-tag-list">
                              {customModelTags.map((tag) => (
                                <span key={tag} className="g2-model-tag-item">
                                  <Pill
                                    active={customActiveTag === tag}
                                    ariaPressed={customActiveTag === tag}
                                    title={t('Click tag to set the active model.')}
                                    onClick={() => setCustomActiveTag(tag)}
                                  >
                                    {tag}
                                  </Pill>
                                  <IconButton
                                    size="sm"
                                    label={t('Remove model tag')}
                                    onClick={() => {
                                      setCustomModelTags((prev) => prev.filter((item) => item !== tag));
                                      setCustomActiveTag((prev) => (prev === tag ? null : prev));
                                    }}
                                  >
                                    <YunbaoIcon name="close" />
                                  </IconButton>
                                </span>
                              ))}
                            </div>
                          )}
                          <div className="g2-model-form__inline">
                            <Input
                              required={addModelKind !== 'chat' || customModelTags.length === 0}
                              value={addModelCustomApiModel}
                              onChange={(e) => setAddModelCustomApiModel(e.target.value)}
                              onKeyDown={
                                addModelKind === 'chat'
                                  ? (e) => {
                                      if (e.key === 'Enter') {
                                        e.preventDefault();
                                        if (isImeEnter(e.nativeEvent)) return; // IME 确认候选词的 Enter 不提交
                                        commitCustomTag();
                                      }
                                    }
                                  : undefined
                              }
                              placeholder={addModelKind === 'chat' ? 'model-id' : `${addModelKind}-model-id`}
                              className="g2-model-form__grow"
                            />
                            {addModelKind === 'chat' && (
                              <IconButton
                                size="md"
                                label={t('Add model tag')}
                                onClick={() => commitCustomTag()}
                                disabled={!addModelCustomApiModel.trim()}
                                title={t('Add model tag')}
                              >
                                <YunbaoIcon name="add" role="control" />
                              </IconButton>
                            )}
                          </div>
                          {addModelKind === 'chat' && (
                            <>
                              <div className="g2-model-form__probe-row">
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => void handleProbeGateway()}
                                  disabled={probing || !addModelCustomBaseUrl.trim()}
                                >
                                  <YunbaoIcon name={probing ? 'progress_activity' : 'bolt'} role="control" />
                                  {t('Fetch models')}
                                </Button>
                                {probeMessage && (
                                  <span className="g2-model-form__probe-message" role="status">{probeMessage}</span>
                                )}
                              </div>
                              {probeModels.length > 0 && (
                                <div className="g2-model-form__probe-results">
                                  {probeModels
                                    .filter((m) => !customModelTags.includes(m))
                                    .slice(0, 30)
                                    .map((m) => (
                                      <Pill
                                        key={m}
                                        onClick={() => commitCustomTag(m)}
                                      >
                                        + {m}
                                      </Pill>
                                    ))}
                                </div>
                              )}
                              <p className="g2-model-form__hint">
                                {t('Click tag to set the active model (red = active).')}
                              </p>
                            </>
                          )}
                        </Field>
                      </>
                    )}
                  </div>
                </form>
              )}

              {activeModal.type === 'edit-key' && (
                <form id="models-edit-key-form" onSubmit={(e) => void handleConnectProvider(e)} className="g2-model-form">
                  <p className="g2-model-form__intro">
                    {t('Saved in Yunbao Workstation and used for built-in models of this provider.')}
                  </p>
                  <div className="g2-model-form__grid">
                    <Field label={t('Provider')}>
                      <G2Select
                        value={providerId}
                        onChange={(value) => setProviderId(String(value))}
                        disabled={Boolean(editingProviderId)}
                        options={(runtimeModelConfig?.provider_catalog.providers ?? []).map((provider) => ({
                          value: provider.id,
                          label: PROVIDER_LABELS[provider.id] ?? provider.id,
                        }))}
                        ariaLabel={t('Provider')}
                      />
                    </Field>
                    <Field label={t('API key')}>
                      <div className="g2-secret-field">
                        <Input
                          type={showApiKey ? 'text' : 'password'}
                          required
                          disabled={loadingKey}
                          value={apiKey}
                          onChange={(e) => {
                            setApiKey(e.target.value);
                            setError(null);
                            setOpencodeListMessage(null);
                          }}
                          placeholder={loadingKey ? t('Loading…') : 'sk-••••••••'}
                          className="g2-secret-input"
                        />
                        <IconButton
                          size="sm"
                          disabled={loadingKey || !apiKey}
                          onClick={() => setShowApiKey((visible) => !visible)}
                          className="g2-secret-input-toggle"
                          label={showApiKey ? t('Hide API key') : t('Show API key')}
                        >
                          <YunbaoIcon name={showApiKey ? 'visibility' : 'visibility_off'} />
                        </IconButton>
                      </div>
                    </Field>
                    {editingProviderContract?.remote_catalog === 'opencode_zen' && renderOpencodeModelPicker()}
                  </div>
                </form>
              )}

              {activeModal.type === 'edit-custom' && (
                <form id="models-edit-custom-form" onSubmit={(e) => void handleEditCustomModel(e)} className="g2-model-form">
                  <p className="g2-model-form__intro">
                    {t('Custom gateway — non-built-in model. Fill in the endpoint details below.')}
                  </p>
                  <div className="g2-model-form__stack">
                    <Field label={t('Base URL')}>
                      <Input
                        required
                        value={editCustomBaseUrl}
                        onChange={(e) => { clearGatewayProbe(); setEditCustomBaseUrl(e.target.value); }}
                        placeholder={
                          activeModal.modelKind === 'chat'
                            ? 'https://api.example.com/v1'
                            : 'https://api.example.com'
                        }
                      />
                    </Field>
                    <Field label={t('API model id')}>
                      <Input
                        required
                        value={editCustomApiModel}
                        onChange={(e) => setEditCustomApiModel(e.target.value)}
                        placeholder={`${activeModal.modelKind}-model-id`}
                      />
                    </Field>
                    <Field label={t('API key (optional)')}>
                      <Input
                        type="password"
                        value={editCustomApiKey}
                        onChange={(e) => { clearGatewayProbe(); setEditCustomApiKey(e.target.value); }}
                        placeholder="sk-••••••••"
                      />
                    </Field>
                    {activeModal.modelKind === 'chat' && (
                      <div className="g2-model-form__stack">
                        <div className="g2-model-form__probe-row">
                          <Button variant="secondary" size="sm" disabled={probing || !editCustomBaseUrl.trim()}
                            onClick={() => void handleProbeGateway()}>
                            <YunbaoIcon name={probing ? 'progress_activity' : 'refresh'} role="control" />
                            {t('Fetch models')}
                          </Button>
                          {probeMessage && <span className="g2-model-form__probe-message" role="status">{probeMessage}</span>}
                        </div>
                        <p className="g2-model-form__hint">{t('Refresh uses the saved connection. After changing the URL, enter a key or save first. Manual models and limits stay unchanged.')}</p>
                        {probeModels.length > 0 && <G2Select
                          value={editCustomApiModel}
                          onChange={value => setEditCustomApiModel(String(value))}
                          ariaLabel={t('Available models')}
                          options={[...new Set([editCustomApiModel, ...probeModels])].filter(Boolean)
                            .map(value => ({ value, label: value }))}
                        />}
                      </div>
                    )}
                    {activeModal.modelKind === 'chat' && (
                      <div className="g2-model-form__capability-grid">
                        <Field className="g2-model-field is-wide" label="当前连接的思考能力"
                          hint={editingCustomModel?.reasoningCapabilityNote || '自动采用已知模型声明；网关有差异时可显式配置，不代表已经实测。'}>
                          <G2Select ariaLabel="当前连接的思考能力"
                            value={hasReasoningDeclaration ? 'configured' : 'auto'}
                            disabled={editingCustomModel?.requestTransport !== 'chat_completions' && !hasReasoningDeclaration}
                            options={[
                              { value: 'auto', label: '自动（模型声明）', description: '采用已知模型声明，不代表此网关已经实测。' },
                              { value: 'configured', label: '显式声明此连接的能力', description: '按当前网关实际支持的思考开关和档位配置，仅作用于此连接。' },
                            ]}
                            onChange={(value) => {
                              setEditReasoningCapabilities(value === 'auto' ? {} : {
                                toggle_supported: editingReasoningToggleSupported ?? false,
                                efforts_supported: editingEffortOptions.filter(option => option.id).map(option => option.id),
                              });
                            }} />
                          {hasReasoningDeclaration && editingCustomModel?.requestTransport === 'chat_completions' && <div className="g2-model-form__capability-pills">
                            <Pill active={Boolean(editReasoningCapabilities.toggle_supported)}
                              ariaPressed={Boolean(editReasoningCapabilities.toggle_supported)}
                              onClick={() => setEditReasoningCapabilities(prev => ({ ...prev, toggle_supported: !prev.toggle_supported }))}>思考开关</Pill>
                            {modelReasoningEffortOptions(['low', 'medium', 'high', 'xhigh', 'max']).filter(option => option.id).map(option => (
                              <Pill key={option.id} active={Boolean(editReasoningCapabilities.efforts_supported?.includes(option.id))}
                                ariaPressed={Boolean(editReasoningCapabilities.efforts_supported?.includes(option.id))}
                                onClick={() => setEditReasoningCapabilities(prev => ({ ...prev, efforts_supported:
                                  prev.efforts_supported?.includes(option.id) ? prev.efforts_supported.filter(id => id !== option.id)
                                    : [...(prev.efforts_supported ?? []), option.id] }))}>{option.label}</Pill>
                            ))}
                          </div>}
                        </Field>
                        {/* 模型能力由 runtime adapter 投影；这里不再维护第二份 GLM 档位表。 */}
                        <Field label="思考（Reasoning）">
                          <G2Select
                            value={editCustomReasoning}
                            onChange={(value) => setEditCustomReasoning(String(value))}
                            options={editingReasoningToggleSupported
                              ? [
                                  { value: '', label: '跟随模型默认' },
                                  { value: 'enabled', label: '开启（深度思考）' },
                                  { value: 'disabled', label: '关闭（快速回答）' },
                                ]
                              : [{ value: '', label: '此连接不提供思考开关' },
                                  ...(editCustomReasoning ? [{ value: editCustomReasoning, label: `${editCustomReasoning}（旧值未确认，请重新选择）`, disabled: true }] : [])]}
                            ariaLabel="思考（Reasoning）"
                            disabled={!editingReasoningToggleSupported && !editCustomReasoning}
                          />
                        </Field>
                        {/* 仅呈现后端声明的 reasoning_effort 档位。 */}
                        <Field label="思考程度（Effort）">
                          <G2Select
                            value={editCustomEffort}
                            onChange={(value) => setEditCustomEffort(String(value))}
                            options={[...(editingEffortOptions.length > 0
                              ? editingEffortOptions.map((option) => ({
                                  value: option.id,
                                  label: option.label,
                                }))
                              : [{ value: '', label: '未提供强度档位（跟随默认）' }]),
                                  ...(editCustomEffort && !editingEffortOptions.some(option => option.id === editCustomEffort)
                                    ? [{ value: editCustomEffort, label: `${editCustomEffort}（旧值未确认，请重新选择）`, disabled: true }] : [])]}
                            ariaLabel="思考程度（Effort）"
                            disabled={(editingEffortOptions.length === 0 && !editCustomEffort)
                              || (editingReasoningToggleSupported && editCustomReasoning === 'disabled')}
                          />
                        </Field>
                        <Field label="输出上限 tokens" hint="留空或 0 使用连接默认策略；未声明额度时由服务端决定，不表示无限输出。填写数值可限制单次输出。">
                          <Input
                            type="number"
                            min={0}
                            step={1024}
                            value={editCustomMaxTokens}
                            onChange={(e) => setEditCustomMaxTokens(e.target.value)}
                            placeholder={editingCustomModel?.defaultMaxOutputTokens == null
                              ? '服务端默认（未声明输出上限）'
                              : `默认 ${editingCustomModel.defaultMaxOutputTokens}`}
                          />
                        </Field>
                        {/* #73：上下文窗口手动覆盖——中转/自部署限窗时校正 context 徽标分母（0=自动） */}
                        <Field
                          label="上下文窗口 tokens"
                          hint="默认为自动识别的模型规格（如 glm-5.2 → 1000000）；中转站限窗时改成实际值"
                        >
                          <Input
                            type="number"
                            min={0}
                            step={1024}
                            value={editCustomContextWindow}
                            onChange={(e) => setEditCustomContextWindow(e.target.value)}
                            placeholder="自动识别"
                          />
                        </Field>
                        <Field label="工具调用" hint="未确认工具能力的连接仍可用于文本请求，但执行 Agent 任务前需补齐声明。">
                          <G2Select ariaLabel="工具调用能力"
                            value={editCustomCapabilities.includes('tools') ? 'tools' : editCustomCapabilities.includes('no_tools') ? 'no_tools' : 'auto'}
                            options={[{ value: 'auto', label: '自动（已知规格）' }, { value: 'tools', label: '此连接支持工具调用' }, { value: 'no_tools', label: '此连接不支持工具调用' }]}
                            onChange={(value) => setEditCustomCapabilities(prev => [
                              ...prev.filter(cap => cap !== 'tools' && cap !== 'no_tools'),
                              ...(value === 'auto' ? [] : [String(value)]),
                            ])} />
                        </Field>
                        {/* 多模态拍板：能力多选——勾选即声明模型支持该输入模态（空=自动判定） */}
                        <Field
                          className="g2-model-field is-wide"
                          label="输入能力（多选）"
                          hint="勾选是此连接的能力声明，不代表实测通过；未声明时使用已知规格，未知图片能力不会自动启用。"
                        >
                          <div className="g2-model-form__capability-pills">
                            {(['text', 'image', 'video', 'audio'] as const).map((cap) => {
                              const active = editCustomCapabilities.includes(cap);
                              const label = { text: '文本', image: '图片', video: '视频', audio: '音频' }[cap];
                              return (
                                <Pill
                                  key={cap}
                                  active={active}
                                  ariaPressed={active}
                                  onClick={() =>
                                    setEditCustomCapabilities((prev) =>
                                      active ? prev.filter((c) => c !== cap) : [...prev, cap],
                                    )
                                  }
                                >
                                  {label}
                                </Pill>
                              );
                            })}
                          </div>
                        </Field>
                      </div>
                    )}
                  </div>
                </form>
              )}
        </Dialog>
      )}
    </>
  );
};

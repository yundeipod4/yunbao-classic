import { SIDECAR_BASE as BASE, sidecarFetch } from './sidecarUrl';

export type ModelKind = 'chat' | 'image' | 'video';

export interface ModelEntry {
  id: string;
  name: string;
  provider_id: string;
  model_kind?: ModelKind;
  image_backend?: string;
  available: boolean;
  credential_source?: string | null;
  credential_source_label?: string | null;
  source_summary?: string | null;
  endpoint?: string | null;
  /** Image#212(new)：API 模型 ID（可能与显示名不同，PATCH 回传用） */
  api_model?: string;
  clutch_managed?: boolean;
  is_cc_switch?: boolean;
  is_custom?: boolean;
  reasoning?: string;
  /** Image#208：思考程度档（low/medium/high/xhigh/max；""=未设置） */
  reasoning_effort?: string;
  reasoning_toggle_supported?: boolean;
  reasoning_efforts_supported?: string[];
  reasoning_default_effort?: string;
  reasoning_capabilities?: ReasoningCapabilities;
  automatic_reasoning?: ReasoningCapabilities & { default_effort?: string };
  effective_capabilities?: { image: boolean | null; tools: boolean | null; source: string };
  reasoning_capability_source?: string;
  reasoning_capability_note?: string;
  request_transport?: string;
  default_max_output_tokens?: number | null;
  max_output_tokens?: number;
  context_window?: number;
  context_window_effective?: number;
  /** 多模态拍板：用户勾选的能力集（text/image/video/audio…；空=自动判定） */
  capabilities?: string[];
}

export interface ProviderEntry {
  configured: boolean;
  source: string | null;
  source_label: string | null;
  clutch_managed?: boolean;
  cc_switch_fallback_available?: boolean;
}

export type ReasoningCapabilities = {
  toggle_supported?: boolean;
  efforts_supported?: string[];
};

export interface ProviderCatalogEntry {
  id: string;
  model_kinds: ModelKind[];
  default_model_ids: Partial<Record<ModelKind, string>>;
  credential_mode: 'required' | 'optional' | 'none';
  custom_model_allowed: boolean;
  remote_catalog: 'opencode_zen' | null;
}

export interface ProviderCatalog {
  default_model_ids: Partial<Record<ModelKind, string>>;
  providers: ProviderCatalogEntry[];
}

export interface ModelConfig {
  active_model_id: string;
  models: ModelEntry[];
  /** Exact connections folded out of the chat picker, not hidden/deleted models. */
  model_aliases?: ModelEntry[];
  provider_catalog: ProviderCatalog;
  providers?: Record<string, ProviderEntry>;
}

export interface ModelTestResult {
  ok: boolean;
  model_id: string;
  message: string;
  response_complete?: boolean;
}

export type ModelsConfigErrorKind = 'unauthorized' | 'unreachable' | 'server' | 'other';

export class ModelsConfigError extends Error {
  readonly kind: ModelsConfigErrorKind;

  constructor(kind: ModelsConfigErrorKind, message: string) {
    super(message);
    this.name = 'ModelsConfigError';
    this.kind = kind;
  }
}

export const REASONING_EFFORT_LABELS: Readonly<Record<string, string>> = {
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最大',
};

/** Dock and Settings consume the backend capability projection; no second model table. */
export function modelReasoningEffortOptions(
  supported: readonly string[] | undefined,
  defaultEffort?: string,
  thinkingDisabled = false,
): Array<{ id: string; label: string }> {
  if (thinkingDisabled) return [];
  const values = supported ?? [];
  const normalized = values.filter((value) => value in REASONING_EFFORT_LABELS);
  if (normalized.length === 0) return [];
  return [
    { id: '', label: defaultEffort && normalized.includes(defaultEffort)
      ? `默认（${REASONING_EFFORT_LABELS[defaultEffort]}）` : '默认' },
    ...normalized.map((id) => ({ id, label: REASONING_EFFORT_LABELS[id] })),
  ];
}

export async function fetchModelsConfig(): Promise<ModelConfig> {
  let response: Response;
  try {
    response = await sidecarFetch(`${BASE}/api/models/config`, { cache: 'no-store' });
  } catch {
    throw new ModelsConfigError('unreachable', 'sidecar unreachable');
  }
  if (response.status === 401) {
    throw new ModelsConfigError('unauthorized', 'sidecar unauthorized');
  }
  if (response.status >= 500) {
    throw new ModelsConfigError('server', `sidecar server error (${response.status})`);
  }
  if (!response.ok) {
    throw new ModelsConfigError('other', `models config failed (${response.status})`);
  }
  const config = (await response.json()) as ModelConfig;
  // Image#158：缓存活动模型的有效上下文窗口——context 徽标在 state 尚无 cw 时按当前模型兜底
  //（此前硬编码 128K，glm-5.2 等 1M 窗口模型显示失真）。App 启动/换模型都会走本函数刷新。
  const active = config.models?.find((m) => m.id === config.active_model_id);
  lastActiveContextWindow =
    Number(active?.context_window_effective ?? active?.context_window ?? 0) || 0;
  return config;
}

let lastActiveContextWindow = 0;

/** Image#158：最近一次同步的「活动模型有效上下文窗口」（未同步/未知=0，调用方自兜底）。 */
export function getActiveModelContextWindow(): number {
  return lastActiveContextWindow;
}

export async function saveModelsConfig(payload: {
  active_model_id?: string;
  provider_id?: string;
  api_key?: string;
}): Promise<void> {
  const response = await sidecarFetch(`${BASE}/api/models/config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { detail?: { message?: string } };
    throw new Error(body.detail?.message ?? `models save failed (${response.status})`);
  }
}

export async function deleteProviderCredential(providerId: string): Promise<void> {
  const response = await sidecarFetch(`${BASE}/api/models/credentials/${encodeURIComponent(providerId)}`, {
    method: 'DELETE',
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { detail?: { message?: string } };
    throw new Error(body.detail?.message ?? `credential delete failed (${response.status})`);
  }
}

export async function fetchProviderApiKey(providerId: string): Promise<string | null> {
  const response = await sidecarFetch(
    `${BASE}/api/models/credentials/${encodeURIComponent(providerId)}`,
    { cache: 'no-store' },
  );
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`credential fetch failed (${response.status})`);
  }
  const body = (await response.json()) as { api_key?: string; configured?: boolean };
  return body.configured && body.api_key ? body.api_key : null;
}

export interface CcSwitchRehydrateResult {
  ok: boolean;
  message: string;
  cc_switch_found: boolean;
  models_imported: number;
  model_names?: string[];
}

export async function rehydrateCcSwitchModels(): Promise<CcSwitchRehydrateResult> {
  const response = await sidecarFetch(`${BASE}/api/models/rehydrate-cc-switch`, { method: 'POST' });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { detail?: { message?: string } };
    throw new Error(body.detail?.message ?? `cc-switch rehydrate failed (${response.status})`);
  }
  return response.json() as Promise<CcSwitchRehydrateResult>;
}

export async function testModelConnection(modelId: string): Promise<ModelTestResult> {
  const response = await sidecarFetch(`${BASE}/api/models/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model_id: modelId }),
  });
  if (!response.ok) throw new Error(`model test failed (${response.status})`);
  return response.json() as Promise<ModelTestResult>;
}

export interface AddCustomImageModelInput {
  name: string;
  api_model: string;
  base_url: string;
  provider_id?: string;
  api_key?: string;
}

export interface AddCustomChatModelInput {
  name: string;
  api_model: string;
  base_url: string;
  provider_id?: string;
  api_key?: string;
  /** 多模态拍板：能力勾选（text/image/video/audio…；空=自动判定） */
  capabilities?: string[];
}

export async function addCustomChatModel(
  input: AddCustomChatModelInput,
): Promise<{ model_id: string; config: ModelConfig }> {
  const response = await sidecarFetch(`${BASE}/api/models/custom/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { detail?: { message?: string } };
    throw new Error(body.detail?.message ?? `add chat model failed (${response.status})`);
  }
  return response.json() as Promise<{ model_id: string; config: ModelConfig }>;
}

/** Read the gateway's model list only; this does not test chat generation. */
export async function probeCustomGateway(input: {
  base_url: string;
  api_key?: string;
} | { model_id: string }, signal?: AbortSignal): Promise<{ ok: boolean; models: string[]; message: string }> {
  const response = await sidecarFetch(`${BASE}/api/models/custom/probe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    signal,
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { detail?: { message?: string } };
    throw new Error(body.detail?.message ?? `probe failed (${response.status})`);
  }
  return response.json() as Promise<{ ok: boolean; models: string[]; message: string }>;
}

export interface AddCustomVideoModelInput {
  name: string;
  api_model: string;
  base_url: string;
  provider_id?: string;
  api_key?: string;
}

export async function addCustomImageModel(
  input: AddCustomImageModelInput,
): Promise<{ model_id: string; config: ModelConfig }> {
  const response = await sidecarFetch(`${BASE}/api/models/custom/image`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { detail?: { message?: string } };
    throw new Error(body.detail?.message ?? `add image model failed (${response.status})`);
  }
  return response.json() as Promise<{ model_id: string; config: ModelConfig }>;
}

export async function addCustomVideoModel(
  input: AddCustomVideoModelInput,
): Promise<{ model_id: string; config: ModelConfig }> {
  const response = await sidecarFetch(`${BASE}/api/models/custom/video`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { detail?: { message?: string } };
    throw new Error(body.detail?.message ?? `add video model failed (${response.status})`);
  }
  return response.json() as Promise<{ model_id: string; config: ModelConfig }>;
}

export interface UpdateCustomModelInput {
  name?: string;
  api_model?: string;
  base_url?: string;
  api_key?: string;
  /** 未传字段保留原值；输出上限 0 恢复模型自动预算。 */
  reasoning?: string;
  /** Image#208：思考程度档（low/medium/high/xhigh/max；""=未设置） */
  reasoning_effort?: string;
  reasoning_capabilities?: ReasoningCapabilities;
  max_output_tokens?: number;
  /** #73：上下文窗口手动覆盖（0=自动：models.dev → 家族兜底表） */
  context_window?: number;
  /** 多模态拍板：能力勾选（text/image/video/audio…；不传=不动原值） */
  capabilities?: string[];
}

export async function updateCustomModel(
  modelId: string,
  input: UpdateCustomModelInput,
): Promise<ModelConfig> {
  const response = await sidecarFetch(`${BASE}/api/models/custom/${encodeURIComponent(modelId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { detail?: { message?: string } };
    throw new Error(body.detail?.message ?? `update custom model failed (${response.status})`);
  }
  const body = (await response.json()) as { config: ModelConfig };
  return body.config;
}

export async function deleteCustomModel(modelId: string): Promise<ModelConfig> {
  const response = await sidecarFetch(`${BASE}/api/models/custom/${encodeURIComponent(modelId)}`, {
    method: 'DELETE',
    cache: 'no-store',
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { detail?: { message?: string } };
    throw new Error(body.detail?.message ?? `delete custom model failed (${response.status})`);
  }
  const body = (await response.json()) as { config: ModelConfig };
  return body.config;
}

export interface OpencodeZenModelOption {
  id: string;
  api_model: string;
  name: string;
  supported: boolean;
}

export async function fetchOpencodeZenModels(): Promise<{
  ok: boolean;
  models: OpencodeZenModelOption[];
  message?: string;
}> {
  const response = await sidecarFetch(`${BASE}/api/models/opencode-zen/list`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  if (!response.ok) {
    throw new Error(`OpenCode Zen model list failed (${response.status})`);
  }
  return response.json() as Promise<{
    ok: boolean;
    models: OpencodeZenModelOption[];
    message?: string;
  }>;
}

export const PROVIDER_LABELS: Record<string, string> = {
  deepseek: 'DeepSeek',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google',
  ollama: 'Ollama',
  agnes: 'Agnes',
  opencode: 'OpenCode Zen',
  custom: 'Custom',
};

const VERIFY_CACHE_KEY = 'clutch.model-verify-cache';

export type ModelVerifyState = 'ok' | 'connected' | 'failed';

interface ModelVerifyCacheEntry {
  state: ModelVerifyState;
  message: string;
  testedAt: string;
}

type ModelVerifyCache = Record<string, ModelVerifyCacheEntry>;

function readVerifyCache(): ModelVerifyCache {
  try {
    const raw = localStorage.getItem(VERIFY_CACHE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as ModelVerifyCache;
  } catch {
    return {};
  }
}

function writeVerifyCache(cache: ModelVerifyCache): void {
  localStorage.setItem(VERIFY_CACHE_KEY, JSON.stringify(cache));
}

export function loadModelVerifyState(): {
  verifyByModel: Record<string, ModelVerifyState>;
  verifyMessageByModel: Record<string, string>;
} {
  const verifyByModel: Record<string, ModelVerifyState> = {};
  const verifyMessageByModel: Record<string, string> = {};
  for (const [modelId, entry] of Object.entries(readVerifyCache())) {
    verifyByModel[modelId] = entry.state;
    verifyMessageByModel[modelId] = entry.message;
  }
  return { verifyByModel, verifyMessageByModel };
}

export function saveModelVerifyResult(
  modelId: string, ok: boolean, message: string, responseComplete?: boolean,
): ModelVerifyState {
  const cache = readVerifyCache();
  const state = !ok ? 'failed' : responseComplete === false ? 'connected' : 'ok';
  cache[modelId] = {
    state,
    message,
    testedAt: new Date().toISOString(),
  };
  writeVerifyCache(cache);
  return state;
}

export function removeModelVerifyResults(modelIds: Iterable<string>): void {
  const remove = new Set(modelIds);
  if (remove.size === 0) return;
  const cache = readVerifyCache();
  let changed = false;
  for (const modelId of remove) {
    if (modelId in cache) {
      delete cache[modelId];
      changed = true;
    }
  }
  if (changed) writeVerifyCache(cache);
}

export function pruneModelVerifyCache(validModelIds: Iterable<string>): void {
  const valid = new Set(validModelIds);
  const cache = readVerifyCache();
  const pruned = Object.fromEntries(Object.entries(cache).filter(([modelId]) => valid.has(modelId)));
  if (Object.keys(pruned).length !== Object.keys(cache).length) {
    writeVerifyCache(pruned);
  }
}

export const MODEL_KIND_ORDER: Record<string, number> = { chat: 0, image: 1, video: 2 };

export function sortModelsByKind<T extends { modelKind?: string; name: string }>(models: T[]): T[] {
  return [...models].sort((a, b) => {
    const kindA = MODEL_KIND_ORDER[a.modelKind ?? 'chat'] ?? 0;
    const kindB = MODEL_KIND_ORDER[b.modelKind ?? 'chat'] ?? 0;
    if (kindA !== kindB) return kindA - kindB;
    return a.name.localeCompare(b.name);
  });
}

export function modelKindMenuSuffix(modelKind?: string): string {
  if (modelKind === 'image') return ' (image)';
  if (modelKind === 'video') return ' (video)';
  return '';
}

export function providersForModelKind(
  config: ModelConfig,
  kind: ModelKind,
): ProviderCatalogEntry[] {
  return config.provider_catalog.providers.filter((provider) => provider.model_kinds.includes(kind));
}

export function modelsForProviderKind(
  config: ModelConfig,
  providerId: string,
  kind: ModelKind,
): ModelEntry[] {
  return config.models.filter(
    (model) => model.provider_id === providerId && (model.model_kind ?? 'chat') === kind,
  );
}

export function defaultProviderForModelKind(config: ModelConfig, kind: ModelKind): string {
  const runtimeDefaultModelId = config.provider_catalog.default_model_ids[kind];
  const runtimeDefaultModel = config.models.find((model) => model.id === runtimeDefaultModelId);
  if (runtimeDefaultModel) return runtimeDefaultModel.provider_id;

  const declaredOwner = config.provider_catalog.providers.find(
    (provider) => provider.default_model_ids[kind] === runtimeDefaultModelId,
  );
  return declaredOwner?.id ?? providersForModelKind(config, kind)[0]?.id ?? '';
}

export function defaultModelForProviderKind(
  config: ModelConfig,
  providerId: string,
  kind: ModelKind,
): ModelEntry | undefined {
  const provider = config.provider_catalog.providers.find((entry) => entry.id === providerId);
  const declaredModelId = provider?.default_model_ids[kind];
  return (
    config.models.find((model) => model.id === declaredModelId)
    ?? modelsForProviderKind(config, providerId, kind)[0]
  );
}

export function providerRequiresApiKey(config: ModelConfig, providerId: string): boolean {
  const mode = config.provider_catalog.providers.find((provider) => provider.id === providerId)
    ?.credential_mode;
  return mode !== 'none' && mode !== 'optional';
}

/** Resolve the Runtime-declared default; presentation does not own provider or model preference. */
export function resolveDefaultTextModelId(config: ModelConfig): string {
  const chatModels = config.models.filter(
    (model) => model.available && !['image', 'video'].includes(model.model_kind ?? 'chat'),
  );
  const declaredDefault = chatModels.find(
    (model) => model.id === config.provider_catalog.default_model_ids.chat,
  );
  return declaredDefault?.id ?? chatModels[0]?.id ?? config.active_model_id;
}

export function mapModelConfigToUi(config: ModelConfig) {
  const visible = config.models.filter((m) => m.available || m.is_custom);
  const available = visible.filter((m) => m.available);
  return {
    activeModelId: config.active_model_id,
    providerCatalog: config.provider_catalog,
    providers: config.providers ?? {},
    models: mapModelEntriesToUi(visible),
    bindingModels: mapModelEntriesToUi([
      ...visible,
      ...(config.model_aliases ?? []).filter(model => model.available || model.is_custom),
    ]),
    activeAvailable: available.some((m) => m.id === config.active_model_id),
  };
}

function mapModelEntriesToUi(entries: ModelEntry[]) {
  return sortModelsByKind(entries.map((m) => ({
      id: m.id,
      name: m.name,
      provider: PROVIDER_LABELS[m.provider_id] ?? m.provider_id,
      providerId: m.provider_id,
      modelKind: m.model_kind ?? 'chat',
      imageBackend: m.image_backend ?? '',
      available: m.available,
      temperature: 0.3,
      sourceSummary: m.available
        ? (m.source_summary ?? 'Credentials configured')
        : 'Add an API key for this provider to enable this model.',
      credentialSourceLabel: m.credential_source_label ?? null,
      endpoint: m.endpoint ?? null,
      apiModel: m.api_model ?? '',
      clutchManaged: Boolean(m.clutch_managed),
      isCcSwitch: Boolean(m.is_cc_switch),
      isCustom: Boolean(m.is_custom),
      reasoning: m.reasoning ?? '',
      reasoningEffort: m.reasoning_effort ?? '',
      reasoningToggleSupported: m.reasoning_toggle_supported ?? false,
      reasoningCapabilities: m.reasoning_capabilities ?? {},
      automaticReasoning: m.automatic_reasoning,
      effectiveCapabilities: m.effective_capabilities,
      reasoningCapabilityNote: m.reasoning_capability_note ?? '',
      reasoningCapabilitySource: m.reasoning_capability_source ?? 'unknown',
      requestTransport: m.request_transport,
      reasoningEffortsSupported: m.reasoning_efforts_supported,
      reasoningDefaultEffort: m.reasoning_default_effort,
      defaultMaxOutputTokens: m.default_max_output_tokens ?? undefined,
      maxOutputTokens: m.max_output_tokens ?? 0,
      contextWindow: m.context_window ?? 0,
      contextWindowEffective: m.context_window_effective ?? 0,
      capabilities: m.capabilities ?? [],
    })));
}

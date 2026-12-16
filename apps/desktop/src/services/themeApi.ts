import { SIDECAR_BASE as BASE, sidecarFetch } from './sidecarUrl';
import { normalizeAppFontSize, type AppFontSize } from './fontSizePreference';
import { readExpertShortcuts, type ExpertShortcut } from '@yunbao/workstation-shared-types';

export const THEME_PRESET_IDS = ['light', 'dark', 'system'] as const;
export type ThemePresetId = (typeof THEME_PRESET_IDS)[number];
export type AppLanguage = 'en' | 'zh';
export interface WorkingMascotPreference {
  shape: 'square' | 'cloud' | 'tuft';
  palette: 'milk' | 'night' | 'coral';
}
export const DEFAULT_WORKING_MASCOT: WorkingMascotPreference = { shape: 'square', palette: 'night' };

function readWorkingMascot(value: unknown): WorkingMascotPreference {
  // Older preferences have no mascot field; do not migrate the user's avatar.
  if (value === undefined) return DEFAULT_WORKING_MASCOT;
  const mascot = value as WorkingMascotPreference | null;
  if (!mascot || !['square', 'cloud', 'tuft'].includes(mascot.shape)
    || !['milk', 'night', 'coral'].includes(mascot.palette)) {
    throw new Error('工作形象配置读取失败，请核对偏好文件。');
  }
  return { shape: mascot.shape, palette: mascot.palette };
}

const LEGACY_LIGHT_THEME_IDS = new Set(['pristine-light', 'nordic-frost', 'amber-warm']);

/** Read old stored light palettes through the fixed-G2 appearance boundary. */
export function normalizeThemePresetId(value: unknown): ThemePresetId {
  const normalized = String(value ?? '').trim().toLowerCase();
  if ((THEME_PRESET_IDS as readonly string[]).includes(normalized)) {
    return normalized as ThemePresetId;
  }
  if (LEGACY_LIGHT_THEME_IDS.has(normalized)) return 'light';
  return 'system';
}

export interface UserPreferences {
  active_theme_id: ThemePresetId;
  active_language: AppLanguage;
  font_size?: AppFontSize;
  user_avatar?: string;
  user_name?: string;
  onboarding_completed?: boolean | 'true' | 'false';
  expert_shortcut_ids?: string[];
  expert_shortcuts?: ExpertShortcut[];
  working_mascot?: WorkingMascotPreference;
}

function readExpertShortcutIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !id || id !== id.trim())) {
    throw new Error('常用专家列表读取失败，请重新加载。');
  }
  return [...new Set(value)];
}

export async function fetchPreferences(signal?: AbortSignal): Promise<UserPreferences> {
  const response = await sidecarFetch(`${BASE}/api/preferences`, { signal });
  if (!response.ok) throw new Error(`preferences failed (${response.status})`);
  const body = (await response.json()) as UserPreferences;
  const themeId = normalizeThemePresetId(body.active_theme_id);
  const language = body.active_language === 'zh' ? 'zh' : 'en';
  const fontSize = normalizeAppFontSize(body.font_size);
  const onboardingRaw = body.onboarding_completed;
  const onboarding_completed =
    onboardingRaw === true || onboardingRaw === 'true';
  const shortcuts = body.expert_shortcuts === undefined
    ? readExpertShortcutIds(body.expert_shortcut_ids ?? []).map(id => ({ kind: 'expert' as const, id }))
    : readExpertShortcuts(body.expert_shortcuts);
  return {
    active_theme_id: themeId,
    active_language: language,
    font_size: fontSize,
    user_avatar: body.user_avatar,
    user_name: body.user_name || 'User',
    onboarding_completed,
    expert_shortcuts: shortcuts,
    expert_shortcut_ids: shortcuts.flatMap(item => item.kind === 'expert' ? [item.id] : []),
    working_mascot: readWorkingMascot(body.working_mascot),
  };
}

/** Mutate one favorite; selecting a conversation role is a separate Runtime command. */
export async function saveExpertShortcut(agentId: string, pinned: boolean): Promise<string[]> {
  const response = await sidecarFetch(`${BASE}/api/preferences/expert-shortcuts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agent_id: agentId, pinned }),
  });
  if (!response.ok) {
    const body = await response.json() as { detail?: { message?: string } };
    throw new Error(body.detail?.message ?? `常用专家保存失败 (${response.status})`);
  }
  const saved = await response.json() as UserPreferences;
  return readExpertShortcutIds(saved.expert_shortcut_ids);
}

/** Same preference endpoint and atomic writer for experts and saved teams. */
export async function saveWorkMethodShortcut(target: ExpertShortcut, pinned: boolean): Promise<ExpertShortcut[]> {
  const response = await sidecarFetch(`${BASE}/api/preferences/expert-shortcuts`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target, pinned }),
  });
  const saved = await response.json();
  if (!response.ok) throw new Error(saved.detail?.message ?? `常用入口保存失败 (${response.status})`);
  return readExpertShortcuts(saved.expert_shortcuts);
}

export async function fetchThemePreference(): Promise<ThemePresetId> {
  const prefs = await fetchPreferences();
  return prefs.active_theme_id;
}

export async function saveWorkingMascotPreference(mascot: WorkingMascotPreference): Promise<WorkingMascotPreference> {
  const response = await sidecarFetch(`${BASE}/api/preferences/working-mascot`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(mascot),
  });
  if (!response.ok) throw new Error(`工作形象保存失败 (${response.status})`);
  const saved = await response.json() as UserPreferences;
  if (saved.working_mascot === undefined) throw new Error('工作形象保存响应缺少配置，请重试。');
  return readWorkingMascot(saved.working_mascot);
}

export async function saveThemePreference(themeId: ThemePresetId): Promise<ThemePresetId> {
  const response = await sidecarFetch(`${BASE}/api/preferences/theme`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ theme_id: themeId }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { detail?: { message?: string } };
    throw new Error(body.detail?.message ?? `theme save failed (${response.status})`);
  }
  const saved = (await response.json()) as UserPreferences;
  return normalizeThemePresetId(saved.active_theme_id);
}

export async function fetchLanguagePreference(): Promise<AppLanguage> {
  const response = await sidecarFetch(`${BASE}/api/preferences/language`);
  if (!response.ok) throw new Error(`language preference failed (${response.status})`);
  const body = (await response.json()) as { active_language?: string };
  return body.active_language === 'zh' ? 'zh' : 'en';
}

export async function saveLanguagePreference(language: AppLanguage): Promise<AppLanguage> {
  const response = await sidecarFetch(`${BASE}/api/preferences/language`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ language }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { detail?: { message?: string } };
    throw new Error(body.detail?.message ?? `language save failed (${response.status})`);
  }
  const saved = (await response.json()) as UserPreferences;
  return saved.active_language;
}

export async function saveFontSizePreference(fontSize: AppFontSize): Promise<AppFontSize> {
  const response = await sidecarFetch(`${BASE}/api/preferences/font-size`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ font_size: fontSize }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { detail?: { message?: string } };
    throw new Error(body.detail?.message ?? `font size save failed (${response.status})`);
  }
  const saved = (await response.json()) as UserPreferences;
  return normalizeAppFontSize(saved.font_size);
}

export async function saveAvatarPreference(avatar: string): Promise<string> {
  const response = await sidecarFetch(`${BASE}/api/preferences/avatar`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ avatar }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { detail?: { message?: string } };
    throw new Error(body.detail?.message ?? `avatar save failed (${response.status})`);
  }
  const saved = (await response.json()) as UserPreferences;
  if (saved.user_avatar !== avatar) throw new Error('未确认头像已写入');
  return saved.user_avatar;
}

export async function saveUserNamePreference(userName: string): Promise<string> {
  const response = await sidecarFetch(`${BASE}/api/preferences/name`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_name: userName }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { detail?: { message?: string } };
    throw new Error(body.detail?.message ?? `username save failed (${response.status})`);
  }
  const saved = (await response.json()) as UserPreferences;
  return saved.user_name || 'User';
}

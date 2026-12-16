import React, { Dispatch, SetStateAction, useEffect, useRef, useState } from 'react';
import { Agent, MainView } from '../types';
import { AgentManager } from './AgentManager';
import type { AgentPreferences, PreferenceStatus } from '../services/agentRuntimeCapabilities';
import type { ModelItem } from './ModelsManager';
import { ThemeAppearanceField } from './ThemeManager';
import { WorkingAppearanceField } from './WorkingAppearanceField';
import type { WorkingMascotPreference } from '../services/themeApi';
import { useLanguage } from './LanguageContext';
import { Dialog } from './ui/Dialog';
import { G2IconGlyph, type G2IconName } from './ui/G2IconGlyph';
import { IconButton } from './ui/IconButton';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { SegmentedControl } from './ui/SegmentedControl';
import { Button } from './ui/Button';
import { Switch } from './ui/Switch';
import { Input } from './ui/Input';
import { EmptyState } from './ui/EmptyState';
import { saveAvatarPreference } from '../services/themeApi';
import {
  clearCrossSessionMemory,
  fetchAllowNetwork,
  fetchCrossSessionMemory,
  fetchStrictSandbox,
  saveAllowNetwork,
  saveCrossSessionMemory,
  saveStrictSandbox,
} from '../services/permissionApi';
import { FONT_SIZE_LABELS, FONT_SIZE_OPTIONS, type AppFontSize } from '../services/fontSizePreference';
import type { YunbaoRuntimeCapabilities } from '../services/yunbaoRuntimePort';
import defaultAvatar from '../assets/default_avatar.jpg';
import { YUNBAO_FORMS } from '../assets/forms';
import { YunbaoFormPicker } from './YunbaoFormPicker';
import { RuntimeCapabilityUnavailable } from './ui/RuntimeCapabilityUnavailable';
import { PermissionRulesSettings } from './PermissionRulesSettings';
import type { SessionRecord } from '../services/runApi';
import type { WorkspaceInfo } from '../services/workspaceApi';
type SettingsView = Extract<MainView, 'settings' | 'tools' | 'agents' | 'models' | 'skills' | 'mcp' | 'appearance' | 'ctyun' | 'archived'>;

interface SettingsNavItem {
  id: SettingsView;
  label: string;
  icon: G2IconName;
  testId: string;
}

/**
 * MainView owns Yunbao settings destinations. G2 supplies their controls and
 * visual primitives, not another business taxonomy or selection state.
 */
const SETTINGS_NAV_ITEMS: readonly SettingsNavItem[] = [
  { id: 'settings', label: 'General', icon: 'sliders', testId: 'settings-nav-general' },
  { id: 'tools', label: 'AI Tools', icon: 'tool', testId: 'settings-nav-tools' },
  { id: 'agents', label: 'AI Agents', icon: 'robot', testId: 'settings-nav-agents' },
  { id: 'models', label: 'Models Config', icon: 'stack', testId: 'settings-nav-models' },
  { id: 'skills', label: 'Skills Registry', icon: 'school', testId: 'settings-nav-skills' },
  { id: 'mcp', label: 'MCP Server Hub', icon: 'plug', testId: 'settings-nav-mcp' },
  { id: 'appearance', label: 'Appearance', icon: 'palette', testId: 'settings-nav-appearance' },
  { id: 'ctyun', label: 'Yunbao Settings', icon: 'cloud', testId: 'settings-nav-ctyun' },
  { id: 'archived', label: 'Archived', icon: 'archive', testId: 'settings-nav-archived' },
];

// Keep the Dialog and its focus owner mounted while only the selected settings
// content loads. A second loading Dialog loses the original return-focus target.
const AiToolsManager = React.lazy(() => import('./AiToolsManager'));
const SkillsRegistry = React.lazy(() => import('./SkillsRegistry').then(module => ({ default: module.SkillsRegistry })));
const McpServerHub = React.lazy(() => import('./McpServerHub').then(module => ({ default: module.McpServerHub })));
const ModelsManager = React.lazy(() => import('./ModelsManager').then(module => ({ default: module.ModelsManager })));
const YunbaoSettingsPanel = React.lazy(() => import('./YunbaoSettingsPanel').then(module => ({ default: module.YunbaoSettingsPanel })));
const ArchivedSessionsSettings = React.lazy(() => import('./ArchivedSessionsSettings').then(module => ({ default: module.ArchivedSessionsSettings })));

interface SystemPreferencesModalProps {
  currentView: MainView;
  setView: (view: MainView) => void;
  onClose?: () => void;
  selectedModel: string;
  setSelectedModel: Dispatch<SetStateAction<string>>;
  activeModelId: string;
  setActiveModelId: Dispatch<SetStateAction<string>>;
  configuredModels: ModelItem[];
  setConfiguredModels: Dispatch<SetStateAction<ModelItem[]>>;
  setConfiguredBindingModels: Dispatch<SetStateAction<ModelItem[]>>;
  themeId: string;
  setThemeId: (themeId: string) => void;
  workspaceLabel?: string | null;
  sessionActive?: boolean;
  activeAgentId?: string | null;
  onActivateAgent?: (agent: Agent) => void;
  userAvatar: string;
  setUserAvatar: (avatar: string) => void;
  userName?: string;
  setUserName?: (name: string) => void;
  fontSize: AppFontSize;
  setFontSize: (fontSize: AppFontSize) => void;
  saveWorkingMascot: (value: WorkingMascotPreference) => Promise<void>;
  runtimeCapabilities?: Pick<YunbaoRuntimeCapabilities, 'agentManager'>;
  sessions?: SessionRecord[];
  workspaces?: WorkspaceInfo[];
  onArchiveSession?: (runId: string, archived: boolean) => Promise<void>;
}

function readAvatar(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function readFormAvatar(src: string) {
  const response = await fetch(src);
  if (!response.ok) throw new Error('未能读取云宝形象');
  return readAvatar(await response.blob());
}

export const SystemPreferencesModal: React.FC<SystemPreferencesModalProps> = ({
  currentView,
  setView,
  onClose,
  selectedModel,
  setSelectedModel,
  activeModelId,
  setActiveModelId,
  configuredModels,
  setConfiguredModels,
  setConfiguredBindingModels,
  themeId,
  setThemeId,
  activeAgentId = null,
  onActivateAgent,
  userAvatar,
  setUserAvatar,
  userName = 'User',
  setUserName,
  fontSize,
  setFontSize,
  saveWorkingMascot,
  runtimeCapabilities,
  sessions = [],
  workspaces = [],
  onArchiveSession,
}) => {
  const { t, language, setLanguage } = useLanguage();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [strictSandbox, setStrictSandbox] = useState(false);
  const [strictSandboxLoading, setStrictSandboxLoading] = useState(true);
  const [allowNetwork, setAllowNetwork] = useState(true);
  const [allowNetworkLoading, setAllowNetworkLoading] = useState(true);
  const [crossSessionMemory, setCrossSessionMemory] = useState(false);
  const [memoryEntryCount, setMemoryEntryCount] = useState(0);
  const [crossSessionMemoryLoading, setCrossSessionMemoryLoading] = useState(true);
  const [settingsScrolling, setSettingsScrolling] = useState(false);
  const settingsScrollTimerRef = useRef<number | null>(null);
  const [preferenceReadErrors, setPreferenceReadErrors] = useState<Record<string, string>>({});
  const [preferenceWriteError, setPreferenceWriteError] = useState('');
  const [preferenceRetry, setPreferenceRetry] = useState(0);
  const [preferenceSaving, setPreferenceSaving] = useState<string[]>([]);
  const preferenceFlight = useRef(new Set<string>());
  const preferenceVisit = useRef(0);
  const usesPreferences = currentView === 'settings' ||
    (currentView === 'agents' && runtimeCapabilities?.agentManager !== false);

  useEffect(() => {
    if (!usesPreferences) return;
    let cancelled = false;
    preferenceVisit.current++;
    // Avatar writes update App even when the dialog is temporarily closed.
    preferenceFlight.current = new Set(preferenceFlight.current.has('avatar') ? ['avatar'] : []);
    setPreferenceSaving([...preferenceFlight.current]);
    setPreferenceReadErrors({}); setPreferenceWriteError('');
    setStrictSandboxLoading(true); setAllowNetworkLoading(true); setCrossSessionMemoryLoading(true);
    const failed = (key: string, error: unknown) => {
      if (!cancelled) setPreferenceReadErrors(current => ({ ...current, [key]: error instanceof Error ? error.message : String(error) }));
    };
    void fetchStrictSandbox()
      .then((enabled) => {
        if (!cancelled) setStrictSandbox(enabled);
      })
      .catch(error => failed('sandbox', error))
      .finally(() => {
        if (!cancelled) setStrictSandboxLoading(false);
      });
    void fetchAllowNetwork()
      .then((enabled) => {
        if (!cancelled) setAllowNetwork(enabled);
      })
      .catch(error => failed('network', error))
      .finally(() => {
        if (!cancelled) setAllowNetworkLoading(false);
      });
    void fetchCrossSessionMemory()
      .then((payload) => {
        if (!cancelled) {
          setCrossSessionMemory(payload.enabled);
          setMemoryEntryCount(payload.entries?.length ?? 0);
        }
      })
      .catch(error => failed('memory', error))
      .finally(() => {
        if (!cancelled) setCrossSessionMemoryLoading(false);
      });
    return () => {
      cancelled = true;
      preferenceVisit.current++;
    };
  }, [usesPreferences, preferenceRetry]);

  function readStatus(key: string, loading: boolean, enabled: boolean): PreferenceStatus {
    if (preferenceReadErrors[key]) return 'unavailable';
    if (loading) return 'loading';
    if (preferenceSaving.includes(key)) return 'saving';
    return enabled;
  }
  const preferences: AgentPreferences = {
    strictSandbox: readStatus('sandbox', strictSandboxLoading, strictSandbox),
    allowNetwork: readStatus('network', allowNetworkLoading, allowNetwork),
    crossSessionMemory: readStatus('memory', crossSessionMemoryLoading, crossSessionMemory),
  };
  // An unchecked switch conveys “off” to both sighted and screen reader users.
  // Until a read succeeds, keep the same control slot without exposing a false choice.
  function preferenceControl(id: string, label: string, status: PreferenceStatus, last: boolean, change: (next: boolean) => void) {
    if (status === 'loading' || status === 'unavailable') {
      return <Button data-testid={id} size="sm" variant="ghost" disabled aria-label={label + ' ' + t(status === 'loading' ? 'Loading...' : 'Not confirmed')}>
        {t(status === 'loading' ? 'Loading...' : 'Not confirmed')}
      </Button>;
    }
    return <Switch data-testid={id} disabled={status === 'saving'} checked={last} label={label} onCheckedChange={change} />;
  }

  async function savePreference<T>(key: string, write: () => Promise<T>, apply: (value: T) => void) {
    if (preferenceFlight.current.has(key) || preferenceReadErrors[key]) return;
    const visit = preferenceVisit.current;
    preferenceFlight.current.add(key); setPreferenceSaving([...preferenceFlight.current]);
    setPreferenceWriteError('');
    try {
      const saved = await write();
      if (visit === preferenceVisit.current || key === 'avatar') apply(saved);
    } catch (error) {
      if (visit === preferenceVisit.current) setPreferenceWriteError(`保存失败：${error instanceof Error ? error.message : String(error)}。保留上次确认的设置，请重试。`);
    } finally {
      if (visit === preferenceVisit.current || key === 'avatar') {
        preferenceFlight.current.delete(key); setPreferenceSaving([...preferenceFlight.current]);
      }
    }
  }

  useEffect(() => () => {
    if (settingsScrollTimerRef.current !== null) {
      window.clearTimeout(settingsScrollTimerRef.current);
    }
  }, []);

  const handleSettingsScroll = () => {
    setSettingsScrolling(true);
    if (settingsScrollTimerRef.current !== null) {
      window.clearTimeout(settingsScrollTimerRef.current);
    }
    settingsScrollTimerRef.current = window.setTimeout(() => {
      setSettingsScrolling(false);
      settingsScrollTimerRef.current = null;
    }, 900);
  };

  const [selectedForm, setSelectedForm] = useState<{id: string; avatar: string} | null>(null);
  const selectedFormId = selectedForm?.avatar === userAvatar ? selectedForm.id : null;
  const avatarSaving = preferenceSaving.includes('avatar');

  useEffect(() => {
    if (currentView !== 'settings' || !userAvatar || selectedFormId) return;
    // The local ID is only a lookup hint. A restored profile may have another photo.
    let id: string | null;
    try { id = localStorage.getItem('ctyun_avatar_form'); } catch { return; }
    const form = YUNBAO_FORMS.find(item => item.id === id);
    if (!form) return;
    let cancelled = false;
    void readFormAvatar(form.src).then(avatar => {
      if (!cancelled && avatar === userAvatar) setSelectedForm({ id: form.id, avatar });
    }).catch(error => {
      if (!cancelled) console.warn('Could not verify the saved avatar against its preset', error);
    });
    return () => { cancelled = true; };
  }, [currentView, userAvatar, selectedFormId]);

  function updateAvatar(read: () => Promise<string>, formId?: string) {
    return savePreference('avatar', async () => saveAvatarPreference(await read()), avatar => {
      setUserAvatar(avatar);
      setSelectedForm(formId ? { id: formId, avatar } : null);
      try {
        if (formId) localStorage.setItem('ctyun_avatar_form', formId);
        else localStorage.removeItem('ctyun_avatar_form');
      } catch { /* The photo is saved in preferences even if the optional hint is unavailable. */ }
    });
  }

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setPreferenceWriteError(t("Supported formats: PNG, JPG, GIF. Max file size: 5MB."));
      return;
    }
    void updateAvatar(() => readAvatar(file));
  };

  // 工作流、笔记、云图与博物馆由 App.tsx 的主工作区渲染，不走设置模态，
  // 否则会带出「系统设置」外壳（用户报 Image#28「这个框不应该出现了」）。仅 'ctyun'（云宝设置）留在模态内。
  const isModalOpen = SETTINGS_NAV_ITEMS.some(item => item.id === currentView);
  if (!isModalOpen) return null;

  return (
    <Dialog
      onClose={onClose ?? (() => setView('chat'))}
      ariaLabel={t("System Preferences")}
      size="xl"
      height="fixed"
      padded={false}
      panelClassName="g2-settings-dialog"
      bodyClassName="g2-settings-dialog__body"
      purpose="system-preferences"
    >
      <div className="g2-settings-layout">
        <nav className="g2-settings-tabs" role="tablist" aria-label={t("System Preferences")}>
          <header className="g2-settings-tabs__header">
            <h2 className="g2-settings-dialog__title">{t("System Preferences")}</h2>
          </header>
          <div className="g2-settings-tabs__items">
            {SETTINGS_NAV_ITEMS.map(({ id, label, icon, testId }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={currentView === id}
                data-testid={testId}
                onClick={() => setView(id)}
                className={`g2-settings-tab${currentView === id ? ' is-on' : ''}`}
              >
                <G2IconGlyph name={icon} size={16} aria-hidden="true" />
                <span>{t(label)}</span>
              </button>
            ))}
          </div>
        </nav>

        <section className="g2-settings-region">
          <header className="g2-settings-region__header">
            <IconButton
              size="sm"
              label={t("Close Panel")}
              title={t("Close Panel")}
              onClick={() => setView('chat')}
            >
              <G2IconGlyph name="close" size={16} aria-hidden="true" />
            </IconButton>
          </header>
          <div
            className={`g2-settings-content${settingsScrolling ? ' scrolling' : ''}`}
            data-settings-tab={currentView}
            onScroll={handleSettingsScroll}
          >
            <React.Suspense fallback={<p role="status">{t('Loading…')}</p>}>
            {currentView === 'agents' ? (
              runtimeCapabilities?.agentManager === false ? (
                <div className="g2-settings-capability-state">
                  <RuntimeCapabilityUnavailable capability="agentManager" t={t} />
                </div>
              ) : (
                <AgentManager
                  preferences={preferences}
                  isModalStyle={true}
                  activeAgentId={activeAgentId}
                  onActivateAgent={onActivateAgent}
                  onOpenMcpHub={() => setView('mcp')}
                  onOpenSkills={() => setView('skills')}
                  onOpenRuntimeSettings={() => setView('settings')}
                />
              )
            ) : currentView === 'tools' ? (
              <AiToolsManager isModalStyle={true} />
            ) : currentView === 'skills' ? (
              <SkillsRegistry />
            ) : currentView === 'mcp' ? (
              <McpServerHub />
            ) : currentView === 'models' ? (
              <ModelsManager
                selectedModel={selectedModel}
                setSelectedModel={setSelectedModel}
                activeModelId={activeModelId}
                setActiveModelId={setActiveModelId}
                configuredModels={configuredModels}
                setConfiguredModels={setConfiguredModels}
                setConfiguredBindingModels={setConfiguredBindingModels}
              />
            ) : currentView === 'appearance' ? (
              <div className="g2-settings-panel">
                <section className="g2-settings-section">
                  <h3 className="g2-settings-section__title">{t('Appearance')}</h3>
                  <ThemeAppearanceField currentThemeId={themeId} setThemeId={setThemeId} />
                  <WorkingAppearanceField onSave={saveWorkingMascot} />
                </section>
              </div>
            ) : currentView === 'ctyun' ? (
              <YunbaoSettingsPanel />
            ) : currentView === 'archived' ? (
              <ArchivedSessionsSettings sessions={sessions} workspaces={workspaces} onArchive={onArchiveSession} />
            ) : currentView === 'settings' ? (
              <div className="g2-settings-panel">
                {Object.keys(preferenceReadErrors).length > 0 || preferenceWriteError ? (
                  <section data-testid="settings-preference-status" className="g2-settings-section" role="alert">
                    {Object.entries(preferenceReadErrors).map(([key, error]) => <p key={key} className="g2-settings-hint">
                      {{ sandbox: '严格沙箱', network: '网络访问', memory: '跨会话偏好' }[key]}状态未确认：{error}。尚未读取成功，不能修改。
                    </p>)}
                    {preferenceWriteError ? <p className="g2-settings-hint">{preferenceWriteError}</p> : null}
                    {Object.keys(preferenceReadErrors).length ? <Button variant="secondary" size="sm"
                      disabled={preferenceSaving.length > 0} onClick={() => setPreferenceRetry(value => value + 1)}>重试</Button> : null}
                  </section>
                ) : null}
                {/* Avatar Settings Section */}
                <section className="g2-settings-section">
                  <h3 className="g2-settings-section__title">
                    {t("Profile Avatar")}
                  </h3>
                  <div className="g2-settings-profile">
                    <div className="g2-settings-profile-avatar">
                      <img
                        className="g2-settings-profile-avatar__image"
                        src={userAvatar || defaultAvatar}
                        alt="User Avatar"
                      />
                    </div>

                    <div className="g2-settings-profile__controls">
                      <div className="g2-settings-profile__actions">
                        <Button
                          variant="inverted"
                          size="sm"
                          disabled={avatarSaving}
                          onClick={() => fileInputRef.current?.click()}
                        >
                          <YunbaoIcon name="upload" role="control" />
                          {t("Choose Photo")}
                        </Button>

                        {userAvatar && (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={avatarSaving}
                            onClick={() => void updateAvatar(async () => '')}
                          >
                            <YunbaoIcon name="restart_alt" role="control" />
                            {t("Reset to Default")}
                          </Button>
                        )}
                      </div>
                      <p className="g2-settings-hint">
                        {t("Supported formats: PNG, JPG, GIF. Max file size: 5MB.")}
                      </p>
                    </div>
                  </div>

                  <input
                    data-input-owner="settings-avatar-file-picker"
                    type="file"
                    ref={fileInputRef}
                    className="g2-settings-file-input"
                    accept="image/*"
                    onChange={handleFileChange}
                  />

                  {/* 云宝形象画廊：选一个云宝形象作头像 */}
                  <div className="g2-settings-avatar-gallery">
                    <div className="g2-settings-avatar-gallery__head">
                      <h4 className="g2-settings-row-label">{t("Yunbao avatar")}</h4>
                      <p className="g2-settings-hint">
                        {t("Pick a Yunbao look as your avatar (or choose a photo above).")}
                      </p>
                    </div>
                    <YunbaoFormPicker
                      selected={selectedFormId}
                      disabled={avatarSaving}
                      onChoose={form => void updateAvatar(() => readFormAvatar(form.src), form.id)}
                    />
                  </div>
                </section>

                {/* Profile Name Settings Section */}
                <section className="g2-settings-section">
                  <h3 className="g2-settings-section__title">
                    {t("Profile Name")}
                  </h3>
                  <div className="g2-settings-control">
                    <Input
                      type="text"
                      value={userName}
                      onChange={(e) => setUserName?.(e.target.value)}
                      placeholder={t("Enter your name")}
                    />
                  </div>
                </section>
                <section className="g2-settings-section">
                  <h3 className="g2-settings-section__title">{t('Font Size')}</h3>
                  <div className="g2-settings-control">
                    <SegmentedControl<AppFontSize>
                      value={fontSize}
                      options={FONT_SIZE_OPTIONS.map((option) => ({
                        id: option,
                        label: FONT_SIZE_LABELS[option],
                      }))}
                      onChange={setFontSize}
                      ariaLabel={t('Font Size')}
                    />
                  </div>
                  <div className="g2-settings-font-preview" aria-label={t('Font preview')}>
                    <span data-font-role="ui">{t('Navigation')}</span>
                    <span className="g2-chat-type-reading">{t('Conversation body')}</span>
                    <code className="g2-chat-type-code">read_file("notes.md")</code>
                  </div>
                </section>

                <section className="g2-settings-section">
                  <div className="g2-settings-row">
                    <span className="g2-settings-row__label">
                      <span>{t('Strict sandbox')}</span>
                      <span className="g2-settings-hint">
                        {t('Reject shell commands and paths that escape the authorized workspace.')}
                      </span>
                    </span>
                    {preferenceControl('strict-sandbox-toggle', t('Strict sandbox'), preferences.strictSandbox, strictSandbox,
                      next => void savePreference('sandbox', () => saveStrictSandbox(next), setStrictSandbox))}
                  </div>
                </section>

                <PermissionRulesSettings />

                <section className="g2-settings-section">
                  <div className="g2-settings-row">
                    <span className="g2-settings-row__label">
                      <span>{t('Allow network')}</span>
                      <span className="g2-settings-hint">
                        {t('Enable live web search and page fetching for Yunbao Agent. On by default.')}
                      </span>
                    </span>
                    {preferenceControl('allow-network-toggle', t('Allow network'), preferences.allowNetwork, allowNetwork,
                      next => void savePreference('network', () => saveAllowNetwork(next), setAllowNetwork))}
                  </div>
                </section>

                <section className="g2-settings-section">
                  <div className="g2-settings-row">
                    <span className="g2-settings-row__label">
                      <span>{t('Explicit cross-session preferences')}</span>
                      <span className="g2-settings-hint">
                        {t('Let Yunbao remember preferences you explicitly ask it to keep. This is separate from the existing long-term profile and project memory.')}
                      </span>
                    </span>
                    {preferenceControl('cross-session-memory-toggle', t('Explicit cross-session preferences'), preferences.crossSessionMemory, crossSessionMemory,
                      next => void savePreference('memory', () => saveCrossSessionMemory(next), setCrossSessionMemory))}
                  </div>
                  <div className="g2-settings-actions">
                    <Button
                      variant="secondary"
                      size="sm"
                      data-testid="clear-cross-session-memory"
                      disabled={memoryEntryCount === 0 || crossSessionMemoryLoading || !!preferenceReadErrors.memory || preferenceSaving.includes('memory')}
                      onClick={() => {
                        void savePreference('memory', clearCrossSessionMemory, () => setMemoryEntryCount(0));
                      }}
                    >
                      {t('Clear explicit preferences')}{!crossSessionMemoryLoading && !preferenceReadErrors.memory ? ' (' + memoryEntryCount + ')' : ''}
                    </Button>
                  </div>
                </section>
                <section className="g2-settings-section">
                  <h3 className="g2-settings-section__title">
                    {t('Language')}
                  </h3>
                  <div className="g2-settings-control">
                    <SegmentedControl
                      value={language}
                      ariaLabel={t('Language')}
                      options={[
                        { id: 'en', label: 'English' },
                        { id: 'zh', label: '中文' },
                      ]}
                      onChange={setLanguage}
                    />
                  </div>
                </section>
              </div>
            ) : (
              <EmptyState
                className="g2-settings-empty"
                icon={<YunbaoIcon name="construction" role="empty" />}
                title={t("Feature under active development")}
              />
            )}
            </React.Suspense>
          </div>
        </section>
      </div>
    </Dialog>
  );
};

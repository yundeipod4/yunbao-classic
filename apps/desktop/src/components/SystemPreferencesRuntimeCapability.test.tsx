import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { YunbaoRuntimeCapabilities } from '../services/yunbaoRuntimePort';
import { LanguageProvider } from './LanguageContext';
import { SystemPreferencesModal } from './SystemPreferencesModal';

afterEach(() => vi.unstubAllGlobals());

function renderSettings(currentView: 'settings' | 'appearance', language = 'en') {
  vi.stubGlobal('localStorage', { getItem: () => language, setItem: () => undefined });
  return renderToStaticMarkup(
    <LanguageProvider>
      <SystemPreferencesModal
        currentView={currentView}
        setView={() => undefined}
        selectedModel=""
        setSelectedModel={() => undefined}
        activeModelId=""
        setActiveModelId={() => undefined}
        configuredModels={[]}
        setConfiguredModels={() => undefined}
        setConfiguredBindingModels={() => undefined}
        themeId="system"
        setThemeId={() => undefined}
        userAvatar=""
        setUserAvatar={() => undefined}
        fontSize="medium"
        setFontSize={() => undefined}
        saveWorkingMascot={async () => undefined}
      />
    </LanguageProvider>,
  );
}

const runtimeCapabilities: YunbaoRuntimeCapabilities = {
  sessionLifecycle: true,
  conversation: true,
  composerSend: true,
  executionStop: true,
  memberStop: true,
  queue: true,
  composerSteer: true,
  conversationEdit: true,
  humanDecision: true,
  backgroundCommands: true,
  interactiveTerminal: true,
  workflow: true,
  worktree: true,
  agentManager: false,
  fileArtifacts: true,
  runtimeNotices: true,
};

describe('SystemPreferences Runtime capability boundary', () => {
  it('offers the original square and both CSS Yunbao shapes only in Appearance', () => {
    const html = renderSettings('appearance', 'zh');
    for (const label of ['工作形象', '蓝色方块', '微云弧顶', '飘动发梢']) expect(html).toContain(label);
    expect(html).toContain('data-working-shape="square"');
    expect(html).not.toContain('aria-label="形象配色"');
    expect(renderSettings('settings', 'zh')).not.toContain('aria-label="工作形象"');
  });
  it('localizes Yunbao permission and explicit preference fields in Chinese', () => {
    const html = renderSettings('settings', 'zh');
    for (const label of ['严格沙盒', '命令权限规则', '允许网络访问', '显式跨会话偏好', '清除显式偏好']) {
      expect(html).toContain(label);
    }
    expect(html).not.toContain('Reject shell commands');
    expect(html).not.toContain('Enable live web search');
    expect(html).not.toContain('Let Yunbao remember');
  });

  it('keeps Yunbao settings destinations accessible instead of Kimi business categories', () => {
    const html = renderSettings('settings');
    const routes = [...html.matchAll(/data-testid="settings-nav-([^"]+)"/g)].map((match) => match[1]);
    expect(routes).toEqual(['general', 'tools', 'agents', 'models', 'skills', 'mcp', 'appearance', 'ctyun', 'archived']);
  });

  it('keeps identity and runtime preferences in General without moving them to account or advanced', () => {
    const html = renderSettings('settings');
    for (const field of ['Profile Avatar', 'Profile Name', 'Font Size', 'Language']) {
      expect(html).toContain(field);
    }
    for (const control of ['strict-sandbox-toggle', 'allow-network-toggle', 'cross-session-memory-toggle']) {
      expect(html).toContain(`data-testid="${control}"`);
    }
  });

  it('opens the independent Yunbao Appearance destination without General account fields', () => {
    const html = renderSettings('appearance');
    expect(html).toContain('data-settings-tab="appearance"');
    expect(html).not.toContain('settings-avatar-file-picker');
    expect(html).not.toContain('strict-sandbox-toggle');
  });

  it('renders one G2 unavailable state and does not mount Agent Manager', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => 'en',
      setItem: () => undefined,
    });
    const html = renderToStaticMarkup(
      <LanguageProvider>
        <SystemPreferencesModal
          currentView="agents"
          setView={() => undefined}
          selectedModel=""
          setSelectedModel={() => undefined}
          activeModelId=""
          setActiveModelId={() => undefined}
          configuredModels={[]}
          setConfiguredModels={() => undefined}
          setConfiguredBindingModels={() => undefined}
          themeId="system"
          setThemeId={() => undefined}
          userAvatar=""
          setUserAvatar={() => undefined}
          fontSize="medium"
          setFontSize={() => undefined}
          saveWorkingMascot={async () => undefined}
          runtimeCapabilities={runtimeCapabilities}
        />
      </LanguageProvider>,
    );

    expect(html).toContain('data-runtime-capability-unavailable="agentManager"');
    expect(html).toContain('Current Runtime does not support this action');
    expect(html).not.toContain('AI Agent Controller');
  });
});

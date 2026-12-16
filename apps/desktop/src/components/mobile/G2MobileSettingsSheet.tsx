import type { CSSProperties } from 'react';

import type { Language } from '../LanguageContext';
import { workflowPermissionLabel, type WorkflowPermissionMode, type PermissionMode } from '../../services/permissionApi';
import type { AppFontSize } from '../../services/fontSizePreference';
import type { ThemePresetId } from '../../services/themeApi';
import {
  SegmentedControl,
  type SegmentedControlOption,
} from '../ui/SegmentedControl';
import { G2BottomSheet } from './G2BottomSheet';

type G2MobileSettingsSheetProps = {
  open: boolean;
  modelLabel: string;
  effortId: string;
  effortOptions: ReadonlyArray<SegmentedControlOption<string>>;
  permissionMode: PermissionMode;
  workflowPermissionMode?: WorkflowPermissionMode;
  contextUsed: number;
  contextWindow: number;
  themeId: ThemePresetId;
  fontSize: AppFontSize;
  language: Language;
  appVersion: string;
  onClose: () => void;
  onOpenModels: () => void;
  onSelectEffort: (effortId: string) => void;
  onPermissionModeChange: (mode: PermissionMode) => void;
  onThemeChange: (theme: ThemePresetId) => void;
  onFontSizeChange: (size: AppFontSize) => void;
  onLanguageChange: (language: Language) => void;
  onOpenSettings: () => void;
};

const PERMISSION_OPTIONS: ReadonlyArray<SegmentedControlOption<Exclude<PermissionMode, 'explore'>>> = [
  { id: 'auto_edit', label: 'Agent' },
  { id: 'plan', label: 'Plan' },
  { id: 'full', label: 'Full' },
  { id: 'ask', label: 'Ask' },
];

const PERMISSION_DESCRIPTIONS: Readonly<Record<Exclude<PermissionMode, 'explore'>, string>> = {
  auto_edit: '编辑与工具；高风险操作仍确认',
  plan: '只读规划，不执行变更',
  full: '普通工具自主执行；危险操作仍确认',
  ask: '仅对话、读取与搜索',
};

function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}K`;
  return String(Math.max(0, Math.round(value)));
}

/** Fixed G2 MobileSettingsSheet geometry with Yunbao runtime preferences. */
export function G2MobileSettingsSheet({
  open,
  modelLabel,
  effortId,
  effortOptions,
  permissionMode,
  workflowPermissionMode,
  contextUsed,
  contextWindow,
  themeId,
  fontSize,
  language,
  appVersion,
  onClose,
  onOpenModels,
  onSelectEffort,
  onPermissionModeChange,
  onThemeChange,
  onFontSizeChange,
  onLanguageChange,
  onOpenSettings,
}: G2MobileSettingsSheetProps) {
  const normalizedPermission = permissionMode === 'explore' ? 'ask' : permissionMode;
  const contextPercent = contextWindow > 0
    ? Math.min(100, Math.max(0, Math.ceil((contextUsed / contextWindow) * 100)))
    : 0;
  const contextLabel = contextWindow > 0
    ? `${formatTokens(contextUsed)}/${formatTokens(contextWindow)}`
    : '—';

  const closeThen = (action: () => void) => {
    onClose();
    action();
  };

  return (
    <G2BottomSheet open={open} title="设置" label="移动端设置" onClose={onClose}>
      <div className="g2-mobile-settings-group-title">当前任务</div>
      <button type="button" className="g2-mobile-settings-row" onClick={() => closeThen(onOpenModels)}>
        <span className="g2-mobile-settings-copy">
          <strong>模型</strong>
          <span>{modelLabel}</span>
        </span>
        <span className="g2-mobile-settings-chevron">›</span>
      </button>

      <div className="g2-mobile-settings-row is-readonly">
        <span className="g2-mobile-settings-copy"><strong>思考强度</strong></span>
        {effortOptions.length > 1 ? (
          <SegmentedControl
            value={effortId}
            options={effortOptions}
            ariaLabel="思考强度"
            size="sm"
            onChange={onSelectEffort}
          />
        ) : (
          <span className="g2-mobile-settings-value">{effortOptions[0]?.label || '默认'}</span>
        )}
      </div>
      <p className="g2-mobile-settings-note">切换模型或思考强度会重置提示缓存。</p>

      <div className="g2-mobile-settings-row is-readonly is-wrap">
        <span className="g2-mobile-settings-copy">
          <strong>权限</strong>
          <span>{workflowPermissionMode ? workflowPermissionLabel(workflowPermissionMode) : PERMISSION_DESCRIPTIONS[normalizedPermission]}</span>
        </span>
        {!workflowPermissionMode && <SegmentedControl
          value={normalizedPermission}
          options={PERMISSION_OPTIONS}
          ariaLabel="权限模式"
          size="sm"
          onChange={onPermissionModeChange}
        />}
      </div>

      <div className="g2-mobile-settings-row is-readonly">
        <span className="g2-mobile-settings-copy">
          <strong>上下文</strong>
          <span>{contextLabel}</span>
        </span>
        <span className="g2-mobile-context-meter" aria-label={contextLabel}>
          <i style={{ '--g2-mobile-context-width': `${contextPercent}%` } as CSSProperties} />
        </span>
      </div>

      <div className="g2-mobile-settings-group-title">应用</div>
      <div className="g2-mobile-settings-row is-readonly is-wrap">
        <span className="g2-mobile-settings-copy"><strong>外观</strong></span>
        <SegmentedControl
          value={themeId}
          options={[
            { id: 'light', label: '浅色' },
            { id: 'dark', label: '深色' },
            { id: 'system', label: '系统' },
          ]}
          ariaLabel="外观"
          onChange={onThemeChange}
        />
      </div>
      <div className="g2-mobile-settings-row is-readonly is-wrap">
        <span className="g2-mobile-settings-copy"><strong>界面字号</strong></span>
        <SegmentedControl
          value={fontSize}
          options={[
            { id: 'small', label: 'S' },
            { id: 'medium', label: 'M' },
            { id: 'large', label: 'L' },
            { id: 'xlarge', label: 'XL' },
          ]}
          ariaLabel="界面字号"
          onChange={onFontSizeChange}
        />
      </div>
      <div className="g2-mobile-settings-row is-readonly is-wrap">
        <span className="g2-mobile-settings-copy"><strong>语言</strong></span>
        <SegmentedControl
          value={language}
          options={[
            { id: 'zh', label: '中文' },
            { id: 'en', label: 'English' },
          ]}
          ariaLabel="语言"
          onChange={onLanguageChange}
        />
      </div>
      <button type="button" className="g2-mobile-settings-row" onClick={() => closeThen(onOpenSettings)}>
        <span className="g2-mobile-settings-copy">
          <strong>完整设置</strong>
          <span>智能体、工具、技能和云宝能力</span>
        </span>
        <span className="g2-mobile-settings-chevron">›</span>
      </button>
      <div className="g2-mobile-settings-row is-readonly">
        <span className="g2-mobile-settings-copy"><strong>版本</strong></span>
        <span className="g2-mobile-settings-value is-dim">{appVersion}</span>
      </div>
    </G2BottomSheet>
  );
}

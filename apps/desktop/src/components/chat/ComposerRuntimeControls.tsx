import { useEffect, useRef, useState } from 'react';

import { G2IconGlyph } from '../ui/G2IconGlyph';
import { G2Menu, G2MenuItem, G2MenuSeparator } from '../ui/G2Menu';
import { SegmentedControl } from '../ui/SegmentedControl';
import { G2ModelPicker } from './G2ModelPicker';
import type { G2ModelPickerOption } from './G2ModelPicker';
import type { ExpertControls } from '../../services/expertPresentation';

const STARRED_MODELS_STORAGE_KEY = 'yunbao.g2.starred-models.v1';

export interface ComposerRuntimeOption {
  id: string;
  label: string;
  kind?: string;
  provider?: string;
  contextWindow?: number;
  capabilities?: string[];
  available?: boolean;
}

export interface ComposerRuntimeControlsContract {
  expert?: ExpertControls;
  modelId?: string;
  modelLabel: string;
  modelSelectable?: boolean;
  models: ComposerRuntimeOption[];
  effortId?: string;
  effortLabel?: string;
  efforts: ComposerRuntimeOption[];
  effortSelectable?: boolean;
  branchLabel?: string;
  agentId?: string;
  agentLabel?: string;
  agents: ComposerRuntimeOption[];
  workflowId?: string;
  workflowLabel?: string;
  workflows: ComposerRuntimeOption[];
  appVersion?: string;
  onOpen?: () => void | Promise<void>;
  onSelectModel: (modelId: string) => void;
  onSelectEffort: (effortId: string) => void;
  onSelectAgent: (agentId: string) => void;
  onSelectWorkflow: (workflowId: string) => void;
  onClearWorkflow: () => void;
  onManageModels: () => void;
  onManageAgents: () => void;
  onManageWorkflows: () => void;
}

function MenuSection({ children }: { children: string }) {
  return <div className="g2-model-menu-section">{children}</div>;
}

function MenuRow({
  selected,
  label,
  meta,
  onClick,
}: {
  selected?: boolean;
  label: string;
  meta?: string;
  onClick: () => void;
}) {
  return (
    <G2MenuItem
      active={selected}
      data-selected={selected ? 'true' : undefined}
      className="g2-model-menu-row"
      onClick={onClick}
    >
      <span className="g2-model-menu-check" aria-hidden>
        {selected ? <G2IconGlyph name="check" size={16} aria-hidden="true" /> : null}
      </span>
      <span className="g2-model-menu-name">{label}</span>
      {meta ? <span className="g2-model-menu-meta">{meta}</span> : null}
    </G2MenuItem>
  );
}

function readStarredModelIds(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const value = JSON.parse(window.localStorage.getItem(STARRED_MODELS_STORAGE_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function writeStarredModelIds(ids: string[]) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STARRED_MODELS_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Presentation preference storage must never block Runtime model selection.
  }
}

/**
 * The fixed-G2 Composer model/thinking owner. App/runtime state is normalized
 * into this small contract; backend names and Clutch menus never leak into the
 * presentation tree. Yunbao-only agent/workflow/branch controls remain
 * available behind one advanced row instead of forming a second global bar.
 */
export function ComposerRuntimeControls({
  contract,
}: {
  contract: ComposerRuntimeControlsContract;
}) {
  const [open, setOpen] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [starredModelIds, setStarredModelIds] = useState<string[]>(readStarredModelIds);
  const rootRef = useRef<HTMLDivElement>(null);
  const pickerModels: G2ModelPickerOption[] = contract.models.map((model) => ({
    id: model.id,
    label: model.label,
    provider: model.provider || '其他',
    contextWindow: model.contextWindow,
    capabilities: model.capabilities,
    available: model.available,
  }));
  const currentProvider = pickerModels.find((model) => model.id === contract.modelId)?.provider
    ?? pickerModels[0]?.provider
    ?? '';
  const currentProviderModels = pickerModels.filter((model) => model.provider === currentProvider);
  const starredOtherModels = pickerModels.filter(
    (model) => starredModelIds.includes(model.id) && model.provider !== currentProvider,
  );
  const fallbackProviderGroups = currentProvider
    ? []
    : Array.from(new Set(pickerModels.map((model) => model.provider))).map((provider) => ({
      provider,
      models: pickerModels.filter((model) => model.provider === provider),
    }));

  useEffect(() => {
    if (!open) return undefined;
    const closeOutside = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    setAdvanced(false);
  };
  const openMenu = () => {
    setOpen((current) => {
      const next = !current;
      if (next) void contract.onOpen?.();
      else setAdvanced(false);
      return next;
    });
  };
  const selectQuickModel = (modelId: string) => {
    if (contract.modelSelectable !== false) contract.onSelectModel(modelId);
  };
  const toggleStar = (modelId: string) => {
    setStarredModelIds((current) => {
      const next = current.includes(modelId)
        ? current.filter((id) => id !== modelId)
        : [...current, modelId];
      writeStarredModelIds(next);
      return next;
    });
  };

  const modelDescription = `模型 ${contract.modelLabel}${contract.effortLabel ? `，${contract.effortLabel}` : ''}`;
  return (
    <div ref={rootRef} className="g2-composer-runtime-controls">
      <button
        type="button"
        data-testid="composer-model-trigger"
        className="g2-model-pill"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={modelDescription}
        title={modelDescription}
        onClick={openMenu}
      >
        <G2IconGlyph className="g2-model-pill-icon" name="box" size={16} aria-hidden="true" />
        <b className="g2-model-pill-name">{contract.modelLabel}</b>
        {contract.effortLabel ? (
          <span className="g2-model-pill-thinking">· {contract.effortLabel}</span>
        ) : null}
        <G2IconGlyph className="g2-model-pill-chevron" name="chevron-down" size={16} aria-hidden="true" />
      </button>

      {open ? (
        <G2Menu className="g2-model-dropdown" aria-label="模型与会话设置">
          <div className="g2-model-quick-list">
            {starredOtherModels.length > 0 ? <MenuSection>收藏</MenuSection> : null}
            {starredOtherModels.map((model) => (
              <MenuRow
                key={`starred:${model.id}`}
                selected={model.id === contract.modelId}
                label={model.label}
                meta={model.provider}
                onClick={() => selectQuickModel(model.id)}
              />
            ))}

            {currentProviderModels.length > 0 ? <MenuSection>{currentProvider}</MenuSection> : null}
            {currentProviderModels.map((model) => (
              <MenuRow
                key={model.id}
                selected={model.id === contract.modelId}
                label={model.label}
                onClick={() => selectQuickModel(model.id)}
              />
            ))}

            {fallbackProviderGroups.map((group) => (
              <div key={group.provider}>
                <MenuSection>{group.provider}</MenuSection>
                {group.models.map((model) => (
                  <MenuRow
                    key={model.id}
                    selected={model.id === contract.modelId}
                    label={model.label}
                    onClick={() => selectQuickModel(model.id)}
                  />
                ))}
              </div>
            ))}
          </div>

          {contract.efforts.length > 0 ? (
            <div className="g2-model-thinking-row">
              <span className="g2-model-thinking-label">思考</span>
              {contract.efforts.length > 1 ? (
                <SegmentedControl
                  value={contract.effortId ?? contract.efforts[0].id}
                  options={contract.efforts}
                  size="xs"
                  disabled={contract.effortSelectable === false}
                  ariaLabel="思考程度"
                  onChange={contract.onSelectEffort}
                />
              ) : (
                <span className="g2-model-thinking-note">{contract.efforts[0].label}</span>
              )}
            </div>
          ) : null}

          <p className="g2-model-menu-cache-note">
            提示：切换模型或思考程度会使已有的提示词缓存失效。建议新建会话，避免额外的 token 消耗。
          </p>
          <G2MenuSeparator className="g2-model-menu-divider" />
          <G2MenuItem
            className="g2-model-menu-row g2-model-menu-more"
            onClick={() => {
              close();
              setPickerOpen(true);
              void contract.onOpen?.();
            }}
          >
            <span className="g2-model-menu-check" aria-hidden>
              <G2IconGlyph className="g2-model-menu-more-icon" name="list" size={16} aria-hidden="true" />
            </span>
            <span className="g2-model-menu-name">更多模型…</span>
            <G2IconGlyph className="g2-model-menu-more-arrow" name="chevron-right" size={16} aria-hidden="true" />
          </G2MenuItem>

          <G2MenuSeparator className="g2-model-menu-divider" />
          <G2MenuItem
            className="g2-model-menu-row g2-model-menu-session"
            aria-expanded={advanced}
            onClick={() => setAdvanced((current) => !current)}
          >
            <span className="g2-model-menu-check" aria-hidden>
              <G2IconGlyph name={advanced ? 'chevron-up' : 'chevron-down'} size={16} aria-hidden="true" />
            </span>
            <span className="g2-model-menu-name">会话设置</span>
          </G2MenuItem>

          {advanced ? (
            <div className="g2-model-advanced">
              {contract.agents.length > 0 ? <MenuSection>智能体</MenuSection> : null}
              {contract.agents.map((agent) => (
                <MenuRow
                  key={agent.id}
                  selected={agent.id === contract.agentId}
                  label={agent.label}
                  onClick={() => {
                    contract.onSelectAgent(agent.id);
                    close();
                  }}
                />
              ))}
              {contract.workflows.length > 0 ? <MenuSection>工作流</MenuSection> : null}
              {contract.workflowId ? (
                <MenuRow
                  selected={false}
                  label="不使用工作流"
                  onClick={() => {
                    contract.onClearWorkflow();
                    close();
                  }}
                />
              ) : null}
              {contract.workflows.map((workflow) => (
                <MenuRow
                  key={workflow.id}
                  selected={workflow.id === contract.workflowId}
                  label={workflow.label}
                  onClick={() => {
                    contract.onSelectWorkflow(workflow.id);
                    close();
                  }}
                />
              ))}
              <G2MenuSeparator className="g2-model-menu-divider" />
              <div className="g2-model-runtime-meta">
                <span>分支 {contract.branchLabel || '—'}</span>
                {contract.appVersion ? <span>云宝工作台 {contract.appVersion}</span> : null}
              </div>
              <div className="g2-model-management-actions">
                <button type="button" onClick={contract.onManageModels}>模型</button>
                <button type="button" onClick={contract.onManageAgents}>智能体</button>
                <button type="button" onClick={contract.onManageWorkflows}>工作流</button>
              </div>
            </div>
          ) : null}
        </G2Menu>
      ) : null}

      {pickerOpen ? (
        <G2ModelPicker
          models={pickerModels}
          currentId={contract.modelId}
          starredIds={starredModelIds}
          onSelect={(modelId) => {
            if (contract.modelSelectable !== false) contract.onSelectModel(modelId);
          }}
          onToggleStar={toggleStar}
          onClose={() => setPickerOpen(false)}
        />
      ) : null}
    </div>
  );
}

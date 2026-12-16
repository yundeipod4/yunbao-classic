import React, { useState } from 'react';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { useLanguage } from './LanguageContext';
import { CliScanNotice, CliScanRescanButton } from './CliScanNotice';
import { CcSwitchCliSetupBanner } from './CcSwitchCliSetupBanner';
import { useCliModelsScan } from '../hooks/useCliModelsScan';
import {
  activateCliModel,
  activateCliProvider,
} from '../services/cliConfigApi';
import { Badge } from './ui/Badge';
import { Banner } from './ui/Banner';
import { Button } from './ui/Button';
import { G2Toast } from './ui/G2Toast';
import { Link } from './ui/Link';

type NativeCliAgentType = 'opencode-cli' | 'mimo-cli';

const PANEL_META: Record<
  NativeCliAgentType,
  {
    intro: string;
    docsUrl: string;
    docsLabel: string;
    missingConfig: string;
    switchModelsHint: string;
    installCliHint: string;
    showCcSwitch: boolean;
  }
> = {
  'opencode-cli': {
    intro:
      'Models used by the OpenCode CLI (opencode run). This is separate from OpenCode Zen models configured for the Yunbao Workstation built-in agent.',
    docsUrl: 'https://dev.opencode.ai/docs/config/',
    docsLabel: 'OpenCode config docs',
    missingConfig: 'No opencode.json found. Run opencode once or create ~/.config/opencode/opencode.json.',
    switchModelsHint: 'Select a model to set the OpenCode CLI default. Free built-in models are included.',
    installCliHint: 'Install the opencode CLI on PATH to switch models from Yunbao Workstation.',
    showCcSwitch: true,
  },
  'mimo-cli': {
    intro:
      'Models used by the MiMo Code CLI (mimo run). Configure providers in the MiMo Code TUI or ~/.config/mimocode/.',
    docsUrl: 'https://mimo.xiaomi.com/mimocode/config-overrides',
    docsLabel: 'MiMo Code config docs',
    missingConfig: 'No mimocode.json found. Run mimo once or create ~/.config/mimocode/mimocode.json.',
    switchModelsHint: 'Select a model to set the MiMo Code CLI default. MiMo Auto and Xiaomi models are included.',
    installCliHint: 'Install the mimo CLI on PATH to switch models from Yunbao Workstation.',
    showCcSwitch: false,
  },
};

function modelRefForItem(item: { model_ref?: string; provider: string; model_id: string }): string {
  return item.model_ref ?? `${item.provider}/${item.model_id}`;
}

type NativeCliModelsPanelProps = {
  agentType: NativeCliAgentType;
};

export const NativeCliModelsPanel: React.FC<NativeCliModelsPanelProps> = ({ agentType }) => {
  const { t } = useLanguage();
  const meta = PANEL_META[agentType];
  const { data, loading, error, notice, dismissNotice, refresh, refreshSilent } =
    useCliModelsScan(agentType);
  const [activatingRef, setActivatingRef] = useState<string | null>(null);
  const [activatingProviderId, setActivatingProviderId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [messageTone, setMessageTone] = useState<'success' | 'danger'>('success');

  const handleActivateModel = async (modelRef: string) => {
    setActivatingRef(modelRef);
    setMessage(null);
    try {
      const result = await activateCliModel(agentType, modelRef);
      setMessage(result.message);
      setMessageTone('success');
      await refreshSilent();
    } catch (err) {
      setMessageTone('danger');
      setMessage(err instanceof Error ? err.message : t('Failed to switch model.'));
    } finally {
      setActivatingRef(null);
    }
  };

  const handleActivateProvider = async (providerId: string) => {
    setActivatingProviderId(providerId);
    setMessage(null);
    try {
      const result = await activateCliProvider(agentType, providerId);
      setMessage(result.message);
      setMessageTone('success');
      await refreshSilent();
    } catch (err) {
      setMessageTone('danger');
      setMessage(err instanceof Error ? err.message : t('Failed to switch provider.'));
    } finally {
      setActivatingProviderId(null);
    }
  };

  const activeModel = data?.active_model_id ?? null;
  const canSwitchModels =
    agentType === 'mimo-cli'
      ? data?.mimo_cli_available !== false
      : data?.opencode_cli_available !== false;

  return (
    <div className="g2-cli-settings-panel">
      <p className="g2-cli-settings-intro">{t(meta.intro)}</p>

      <div className="g2-cli-settings-scan">
        <div className="g2-cli-settings-actions">
          <CliScanRescanButton loading={loading} onClick={() => void refresh()} />
          <Link
            href={meta.docsUrl}
            external
            className="g2-cli-doc-link"
          >
            <YunbaoIcon name="open_in_new" role="navigation" />
            {t(meta.docsLabel)}
          </Link>
        </div>
        <CliScanNotice notice={notice} onDismiss={dismissNotice} />
      </div>

      {error ? (
        <Banner variant="danger">{error}</Banner>
      ) : null}
      {message ? (
        <G2Toast
          variant={messageTone}
          title={message}
          dismissLabel={t('Dismiss')}
          onDismiss={() => setMessage(null)}
        />
      ) : null}

      {data ? (
        <>
          <section className="g2-cli-settings-summary">
            <h3 className="g2-cli-settings-summary__label">{t('Current model')}</h3>
            <p className="g2-cli-settings-summary__value">{activeModel ?? t('Not detected')}</p>
            {data.default_agent ? (
              <p className="g2-cli-settings-meta">{t('Default agent')}: {String(data.default_agent)}</p>
            ) : null}
            {data.config_paths && data.config_paths.length > 0 ? (
              <p className="g2-cli-settings-meta is-code">
                {t('Config')}: {data.config_paths.join(', ')}
              </p>
            ) : (
              <Banner variant="warning">
                {t(meta.missingConfig)}
              </Banner>
            )}
            {data.auth_path ? (
              <p className="g2-cli-settings-meta is-code">{t('Credentials')}: {data.auth_path}</p>
            ) : null}
          </section>

          {data.auth_providers && data.auth_providers.length > 0 ? (
            <section className="g2-cli-settings-section">
              <h3 className="g2-cli-settings-section__title">
                {t('Configured credentials')}
              </h3>
              <div className="g2-cli-settings-list">
                {data.auth_providers.map((provider) => (
                  <div
                    key={provider.id}
                    className="g2-cli-settings-row"
                  >
                    <div className="g2-cli-settings-row__main">
                      <div className="g2-cli-settings-row__title">{provider.name}</div>
                      <div className="g2-cli-settings-row__meta">{provider.auth_type}</div>
                    </div>
                    <Badge variant="success" size="sm">
                      {t('Connected')}
                    </Badge>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {data.catalog && data.catalog.length > 0 ? (
            <section className="g2-cli-settings-section">
              <h3 className="g2-cli-settings-section__title">
                {t('Available models')}
              </h3>
              <p className="g2-cli-settings-section__hint">
                {canSwitchModels ? t(meta.switchModelsHint) : t(meta.installCliHint)}
              </p>
              <div className="g2-cli-settings-list">
                {data.catalog.map((item) => {
                  const modelRef = modelRefForItem(item);
                  const isActive = activeModel === modelRef || activeModel === item.model_id;
                  return (
                    <div
                      key={modelRef}
                      className={`g2-cli-settings-row${isActive ? ' is-active' : ''}`}
                    >
                      <div className="g2-cli-settings-row__main">
                        <div className="g2-cli-settings-row__head">
                          <div className="g2-cli-settings-row__title">{item.name}</div>
                          {item.is_builtin ? (
                            <Badge variant="info" size="sm">
                              {t('Free')}
                            </Badge>
                          ) : null}
                        </div>
                        <div className="g2-cli-settings-row__code">{modelRef}</div>
                        {isActive ? (
                          <Badge variant="success" size="sm" className="g2-cli-settings-row__badge">
                            {t('In use')}
                          </Badge>
                        ) : null}
                      </div>
                      {!isActive && canSwitchModels ? (
                        <Button
                          variant="primary"
                          size="sm"
                          loading={activatingRef === modelRef}
                          onClick={() => void handleActivateModel(modelRef)}
                          className="g2-cli-settings-row__action"
                        >
                          {activatingRef === modelRef ? t('Switching…') : t('Use model')}
                        </Button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}

          {meta.showCcSwitch && data.providers.length > 0 ? (
            <section className="g2-cli-settings-section">
              <h3 className="g2-cli-settings-section__title">
                {t('CC Switch providers')}
              </h3>
              {!data.cc_switch_cli_available && data.cc_switch_found ? (
                <CcSwitchCliSetupBanner
                  message={t('CC Switch app data detected. Install the cc-switch CLI on PATH to switch providers from Yunbao Workstation, or switch in the CC Switch desktop app.')}
                  onInstalled={() => void refreshSilent()}
                />
              ) : null}
              <div className="g2-cli-settings-list">
                {data.providers.map((provider) => (
                  <div
                    key={provider.id}
                    className={`g2-cli-settings-row${provider.is_active ? ' is-active' : ''}`}
                  >
                    <div className="g2-cli-settings-row__main">
                      <div className="g2-cli-settings-row__title">{provider.name}</div>
                      <div className="g2-cli-settings-row__code">
                        {provider.model_id ?? t('No model id')}
                      </div>
                      {provider.is_active ? (
                        <Badge variant="success" size="sm" className="g2-cli-settings-row__badge">
                          {t('In use')}
                        </Badge>
                      ) : null}
                    </div>
                    {!provider.is_active && data.cc_switch_cli_available ? (
                      <Button
                        variant="primary"
                        size="sm"
                        loading={activatingProviderId === provider.id}
                        onClick={() => void handleActivateProvider(provider.id)}
                        className="g2-cli-settings-row__action"
                      >
                        {activatingProviderId === provider.id ? t('Switching…') : t('Activate')}
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
};

export const OpenCodeModelsPanel: React.FC = () => <NativeCliModelsPanel agentType="opencode-cli" />;

export const MiMoModelsPanel: React.FC = () => <NativeCliModelsPanel agentType="mimo-cli" />;

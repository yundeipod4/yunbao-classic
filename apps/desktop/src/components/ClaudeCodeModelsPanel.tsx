import React, { useState } from 'react';
import { useLanguage } from './LanguageContext';
import { CliScanNotice, CliScanRescanButton } from './CliScanNotice';
import { CcSwitchCliSetupBanner } from './CcSwitchCliSetupBanner';
import { useCliModelsScan } from '../hooks/useCliModelsScan';
import { activateCliProvider, repairCliAgentConfig } from '../services/cliConfigApi';
import { Badge } from './ui/Badge';
import { Banner } from './ui/Banner';
import { Button } from './ui/Button';
import { G2Toast } from './ui/G2Toast';

export const ClaudeCodeModelsPanel: React.FC = () => {
  const { t } = useLanguage();
  const { data, loading, error, notice, dismissNotice, refresh, refreshSilent } =
    useCliModelsScan('claude-cli');
  const [activatingId, setActivatingId] = useState<string | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [messageTone, setMessageTone] = useState<'success' | 'danger'>('success');

  const handleRepair = async () => {
    setRepairing(true);
    setMessage(null);
    try {
      const result = await repairCliAgentConfig('claude-cli');
      const detail =
        result.changes && result.changes.length > 0
          ? `${result.message} (${result.changes.join('; ')})`
          : result.message;
      setMessage(detail);
      setMessageTone('success');
      await refreshSilent();
    } catch (err) {
      setMessageTone('danger');
      setMessage(err instanceof Error ? err.message : t('Failed to repair Claude Code settings.'));
    } finally {
      setRepairing(false);
    }
  };

  const handleActivate = async (providerId: string) => {
    setActivatingId(providerId);
    setMessage(null);
    try {
      const result = await activateCliProvider('claude-cli', providerId);
      setMessage(result.message);
      setMessageTone('success');
      await refreshSilent();
    } catch (err) {
      setMessageTone('danger');
      setMessage(err instanceof Error ? err.message : t('Failed to switch provider.'));
    } finally {
      setActivatingId(null);
    }
  };

  const ccSwitchHint = (() => {
    if (!data || data.cc_switch_cli_available) return null;
    if (data.cc_switch_found) {
      return t('CC Switch app data detected. Install the cc-switch CLI on PATH to switch providers from Yunbao Workstation, or switch in the CC Switch desktop app.');
    }
    return t('Install the cc-switch CLI on PATH to switch providers from Yunbao Workstation, or use the CC Switch desktop app.');
  })();

  return (
    <div className="g2-cli-settings-panel">
      <p className="g2-cli-settings-intro">
        {t('Models used by the Claude Code CLI subprocess. Yunbao Workstation does not inject Models Manager settings into Claude agents.')}
      </p>
      <p className="g2-cli-settings-intro">
        {t('Claude Code provider switching uses CC Switch. OpenCode uses its own native config and does not require cc-switch CLI.')}
      </p>

      <div className="g2-cli-settings-scan">
        <div className="g2-cli-settings-actions">
          <CliScanRescanButton loading={loading} onClick={() => void refresh()} />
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
            <p className="g2-cli-settings-summary__value">{data.active_model_id ?? t('Not detected')}</p>
            {data.base_url ? (
              <p className="g2-cli-settings-meta is-code">{t('Base URL')}: {data.base_url}</p>
            ) : null}
            {data.config_issues && data.config_issues.length > 0 ? (
              <div className="g2-cli-settings-alerts">
                {data.config_issues.map((issue) => (
                  <Banner key={issue.code} variant="danger">
                    {issue.message}
                  </Banner>
                ))}
                {data.config_repair_available ? (
                  <Button
                    variant="primary"
                    size="sm"
                    loading={repairing}
                    onClick={() => void handleRepair()}
                  >
                    {repairing ? t('Repairing…') : t('Repair CC Switch config')}
                  </Button>
                ) : null}
              </div>
            ) : null}
            <p className="g2-cli-settings-meta">
              {data.cc_switch_found ? t('CC Switch database detected') : t('CC Switch not found — showing ~/.claude/settings.json only')}
            </p>
            {ccSwitchHint && !data.cc_switch_cli_available ? (
              <CcSwitchCliSetupBanner message={ccSwitchHint} onInstalled={() => void refreshSilent()} />
            ) : null}
            {data.cc_switch_cli_available ? (
              <Badge variant="success" dot>
                {t('cc-switch CLI detected — you can switch providers below.')}
              </Badge>
            ) : null}
          </section>

          {data.providers.length > 0 ? (
            <section className="g2-cli-settings-section">
              <h3 className="g2-cli-settings-section__title">
                {t('CC Switch providers')}
              </h3>
              <p className="g2-cli-settings-section__hint">
                {data.cc_switch_cli_available
                  ? t('Activate a provider to change the Claude Code CLI model.')
                  : t('Read-only list. Switch providers in CC Switch or install cc-switch CLI for in-app switching.')}
              </p>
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
                        loading={activatingId === provider.id}
                        onClick={() => void handleActivate(provider.id)}
                        className="g2-cli-settings-row__action"
                      >
                        {activatingId === provider.id ? t('Switching…') : t('Activate')}
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {data.env_preview && Object.keys(data.env_preview).length > 0 ? (
            <section className="g2-cli-settings-section">
              <h3 className="g2-cli-settings-section__title">
                {t('Claude settings preview')}
              </h3>
              <dl className="g2-cli-settings-preview">
                {Object.entries(data.env_preview).map(([key, value]) => (
                  <div key={key} className="g2-cli-settings-preview__row">
                    <dt className="g2-cli-settings-preview__key">{key}</dt>
                    <dd className="g2-cli-settings-preview__value">{value}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
};

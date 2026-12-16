import { useCallback, useEffect, useState } from 'react';

import { useLanguage } from '../../LanguageContext';
import {
  defaultModelForProviderKind,
  defaultProviderForModelKind,
  fetchModelsConfig,
  mapModelConfigToUi,
  ModelsConfigError,
  PROVIDER_LABELS,
  providersForModelKind,
  saveModelsConfig,
  testModelConnection,
  type ModelConfig,
  type ModelTestResult,
} from '../../../services/modelsApi';
import { YunbaoIcon } from '../../ui/YunbaoIcon';
import { G2Select } from '../../ui/G2Select';
import { Input } from '../../ui/Input';
import { Banner } from '../../ui/Banner';
import { Button } from '../../ui/Button';
import { Field } from '../../ui/Field';
import { G2Toast } from '../../ui/G2Toast';
import { IconButton } from '../../ui/IconButton';

interface ModelsStepProps {
  modelReady: boolean;
  onModelReady: (ready: boolean) => void;
  onSkip: () => void;
}

export function ModelsStep({ onModelReady, onSkip }: ModelsStepProps) {
  const { t } = useLanguage();
  const [providerId, setProviderId] = useState<string>('');
  const [runtimeModelConfig, setRuntimeModelConfig] = useState<ModelConfig | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<ModelTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshModels = useCallback(async () => {
    try {
      const config = await fetchModelsConfig();
      const mapped = mapModelConfigToUi(config);
      const defaultProviderId = defaultProviderForModelKind(config, 'chat');
      setRuntimeModelConfig(config);
      setProviderId((current) => (
        providersForModelKind(config, 'chat').some((provider) => provider.id === current)
          ? current
          : defaultProviderId
      ));
      const active = mapped.models.find((m) => m.id === mapped.activeModelId);
      if (active?.available) {
        onModelReady(true);
      }
      return { config, mapped };
    } catch (err) {
      if (err instanceof ModelsConfigError && err.kind === 'server') {
        setError(t('Sidecar backend error — quit Yunbao Workstation (Cmd+Q) and reopen the app.'));
      } else if (err instanceof ModelsConfigError && err.kind === 'unauthorized') {
        setError(t('Sidecar session expired — quit Yunbao Workstation (Cmd+Q) and reopen the app.'));
      } else {
        setError(t('Cannot reach Yunbao Workstation sidecar'));
      }
      setRuntimeModelConfig(null);
      return null;
    }
  }, [onModelReady, t]);

  useEffect(() => {
    void refreshModels();
  }, [refreshModels]);

  const handleSaveAndTest = async () => {
    const providerContract = runtimeModelConfig?.provider_catalog.providers.find(
      (provider) => provider.id === providerId,
    );
    if (!providerContract) {
      setError(t('Provider catalog is unavailable. Refresh and try again.'));
      return;
    }
    if (providerContract.credential_mode === 'required' && !apiKey.trim()) {
      setError(t('Enter an API key for this provider'));
      return;
    }
    setSaving(true);
    setError(null);
    setTestResult(null);
    try {
      await saveModelsConfig({
        provider_id: providerId,
        api_key: apiKey.trim() || undefined,
      });
      const refreshed = await refreshModels();
      const declaredModelId = refreshed
        ? defaultModelForProviderKind(refreshed.config, providerId, 'chat')?.id
        : undefined;
      const target = refreshed?.mapped.models.find(
        (model) => model.id === declaredModelId && model.available,
      ) ?? refreshed?.mapped.models.find(
        (model) => model.providerId === providerId && model.available,
      ) ?? refreshed?.mapped.models.find(
        (model) => model.id === refreshed.mapped.activeModelId,
      );
      if (!target) {
        setError(t('No model available for this provider yet'));
        return;
      }
      setTesting(true);
      const result = await testModelConnection(target.id);
      setTestResult(result);
      if (result.ok) {
        onModelReady(true);
      } else {
        onModelReady(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Could not save model configuration'));
      onModelReady(false);
    } finally {
      setSaving(false);
      setTesting(false);
    }
  };

  const selectedProvider = runtimeModelConfig?.provider_catalog.providers.find(
    (provider) => provider.id === providerId,
  );

  return (
    <div className="g2-onboarding-step">
      <div className="g2-onboarding-intro">
        <h2 className="g2-onboarding-intro__title">{t('Connect a cloud model')}</h2>
        <p className="g2-onboarding-intro__description">
          {t('Onboarding models skip hint')}
        </p>
      </div>

      <div className="g2-onboarding-content">
        <Field label={t('Provider Platform')}>
          <G2Select
            testId="onboarding-model-provider"
            value={providerId}
            onChange={(value) => setProviderId(String(value))}
            options={(runtimeModelConfig
              ? providersForModelKind(runtimeModelConfig, 'chat')
              : []).map((provider) => ({
              value: provider.id,
              label: PROVIDER_LABELS[provider.id] ?? provider.id,
            }))}
            ariaLabel={t('Provider Platform')}
            className="g2-onboarding-field-spacing"
          />
        </Field>

        {selectedProvider?.credential_mode !== 'none' && (
          <Field label={selectedProvider?.credential_mode === 'required'
            ? t('API Key / Credentials')
            : t('API Key / Credentials (Optional)')}>
            <div className="g2-onboarding-input-wrap">
              <Input
                data-testid="onboarding-model-api-key"
                type={showApiKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                className="g2-onboarding-api-key"
                placeholder="sk-…"
              />
              <IconButton
                size="sm"
                onClick={() => setShowApiKey((v) => !v)}
                className="g2-onboarding-secret-toggle"
                label={showApiKey ? t('Hide') : t('Show')}
              >
                {showApiKey
                  ? <YunbaoIcon name="visibility_off" role="control" />
                  : <YunbaoIcon name="visibility" role="control" />}
              </IconButton>
            </div>
          </Field>
        )}

        <p className="g2-onboarding-supporting-copy">{t('Onboarding keychain note')}</p>

        {testResult && (
          <G2Toast
            variant={!testResult.ok ? 'danger' : testResult.response_complete === false ? 'info' : 'success'}
            title={t(testResult.message)}
            dismissLabel={t('Dismiss')}
            onDismiss={() => setTestResult(null)}
          />
        )}

        {error && (
          <Banner variant="danger">{error}</Banner>
        )}

        <div className="g2-onboarding-form-actions">
          <Button
            data-testid="onboarding-model-test"
            loading={saving || testing}
            onClick={() => void handleSaveAndTest()}
            className="g2-onboarding-form-actions__primary"
          >
            {t('Test connection')}
          </Button>
          <Button variant="ghost" data-testid="onboarding-model-skip" onClick={onSkip}>
            {t('Skip for now')}
          </Button>
        </div>
      </div>
    </div>
  );
}

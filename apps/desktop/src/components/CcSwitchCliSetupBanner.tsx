import React, { useEffect, useState } from 'react';
import { useLanguage } from './LanguageContext';
import { installCcSwitchCli, prefetchCcSwitchCli } from '../services/cliConfigApi';
import { Banner } from './ui/Banner';
import { Button } from './ui/Button';
import { G2Toast } from './ui/G2Toast';

type CcSwitchCliSetupBannerProps = {
  message: string;
  onInstalled?: () => void | Promise<void>;
};

export const CcSwitchCliSetupBanner: React.FC<CcSwitchCliSetupBannerProps> = ({
  message,
  onInstalled,
}) => {
  const { t } = useLanguage();
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [installSuccess, setInstallSuccess] = useState<string | null>(null);
  const [bundleReady, setBundleReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void prefetchCcSwitchCli()
      .then((result) => {
        if (!cancelled && result.ok) {
          setBundleReady(true);
        }
      })
      .catch(() => {
        // Prefetch is best-effort; install will retry download if needed.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleInstall = async () => {
    setInstalling(true);
    setInstallError(null);
    setInstallSuccess(null);
    try {
      const result = await installCcSwitchCli();
      setInstallSuccess(result.message);
      await onInstalled?.();
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : t('Failed to install cc-switch CLI.'));
    } finally {
      setInstalling(false);
    }
  };

  if (installSuccess) {
    return (
      <G2Toast
        variant="success"
        title={installSuccess}
        dismissLabel={t('Dismiss')}
        onDismiss={() => setInstallSuccess(null)}
      />
    );
  }

  return (
    <div className="g2-cc-switch-setup">
      <div className="g2-cc-switch-setup-row">
        <Banner variant="warning" className="g2-cc-switch-setup-banner">
          <span className="g2-cc-switch-setup-copy">
            <span>{message}</span>
          {bundleReady ? (
              <span className="g2-cc-switch-setup-ready">{t('Install package is ready — click to finish setup.')}</span>
          ) : null}
          </span>
        </Banner>
        <Button
          variant="primary"
          size="sm"
          loading={installing}
          onClick={() => void handleInstall()}
          className="g2-cc-switch-setup-action"
        >
          {installing ? t('Installing…') : t('Set up cc-switch CLI')}
        </Button>
      </div>
      {installError ? (
        <Banner variant="danger">{installError}</Banner>
      ) : null}
    </div>
  );
};

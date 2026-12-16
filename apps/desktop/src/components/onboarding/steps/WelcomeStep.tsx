import { useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';

import { useLanguage } from '../../LanguageContext';
import { pollHealth } from '../../../services/onboardingApi';
import {
  runEnvironmentChecks,
  type EnvCheckTier,
  type EnvRequirementId,
  type EnvRequirementResult,
} from '../../../services/environmentCheck';
import { YunbaoIcon } from '../../ui/YunbaoIcon';
import { YunbaoBrandMark } from '../../ui/YunbaoBrandMark';
import { Banner } from '../../ui/Banner';
import { Button } from '../../ui/Button';
import { G2Spinner } from '../../ui/G2Spinner';

interface WelcomeStepProps {
  onHealthyChange: (healthy: boolean) => void;
}

type Hint = { label: string; info: string } & Partial<Record<EnvCheckTier, string>>;
const REQUIREMENTS: Record<EnvRequirementId, Hint> = {
  os: {
    label: 'Operating system',
    ok: 'The system version meets the recommended minimum.',
    warn: 'The desktop build targets macOS 14 or later. You can continue in a browser.',
    info: 'The system version is unavailable. The Mac app requires macOS 14 or later.',
  },
  arch: {
    label: 'Processor',
    ok: 'Processor architecture recognized.',
    warn: 'The Mac build is optimized for Apple Silicon.',
    info: 'Processor details are unavailable in this environment.',
  },
  disk: {
    label: 'Local storage',
    ok: 'At least 500 MB of estimated storage is available.',
    warn: 'Less than 500 MB of estimated storage remains. Check space before saving files.',
    info: 'Storage could not be estimated. Keep at least 500 MB free.',
  },
  network: {
    label: 'Cloud models',
    warn: 'This device appears offline. You can still set up a project.',
    info: 'Cloud models need a network connection. No provider has been tested.',
  },
  installer: {
    label: 'Current mode',
    ok: 'You are using the desktop app.',
    info: 'Browser preview. The desktop companion requires the Mac app.',
  },
};

function EnvironmentDetails() {
  const { t } = useLanguage();
  const [checks, setChecks] = useState<EnvRequirementResult[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    void runEnvironmentChecks(isTauri()).then(results => {
      if (!cancelled) setChecks(results);
    });
    return () => { cancelled = true; };
  }, []);

  const hasWarnings = checks?.some(item => item.tier === 'warn');
  return (
    <details className="g2-onboarding-requirements">
      <summary>
        {t('Environment details')}
        {hasWarnings && <span>{t('Recommendations available')}</span>}
      </summary>
      {checks ? (
        <ul className="g2-onboarding-requirement-list">
          {checks.map(({ id, tier }) => (
            <li key={id} className="g2-onboarding-requirement" data-testid={`onboarding-env-${id}`} data-tier={tier}>
              <YunbaoIcon name={tier === 'ok' ? 'check_circle' : tier === 'warn' ? 'warning' : 'info'} role="metadata" />
              <div>
                <span className="g2-onboarding-requirement__title">{t(REQUIREMENTS[id].label)}</span>
                <p className="g2-onboarding-requirement__hint">{t(REQUIREMENTS[id][tier] ?? REQUIREMENTS[id].info)}</p>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="g2-onboarding-inline-status" role="status">{t('Checking environment…')}</p>
      )}
    </details>
  );
}

type Readiness = 'checking' | 'ready' | 'failed';

export function WelcomeStep({ onHealthyChange }: WelcomeStepProps) {
  const { t } = useLanguage();
  const [readiness, setReadiness] = useState<Readiness>('checking');
  const [error, setError] = useState<string>();

  useEffect(() => {
    onHealthyChange(readiness === 'ready');
  }, [readiness, onHealthyChange]);

  // Only the local service controls Continue. Optional device hints can settle later.
  useEffect(() => {
    if (readiness !== 'checking') return;
    const controller = new AbortController();
    let retry: number | undefined;
    const deadline = window.setTimeout(() => {
      controller.abort();
      setReadiness('failed');
    }, 10_000);
    const check = async () => {
      const result = await pollHealth(controller.signal);
      if (controller.signal.aborted) return;
      if (result.ok) {
        window.clearTimeout(deadline);
        setReadiness('ready');
      } else {
        setError(result.message);
        retry = window.setTimeout(check, 500);
      }
    };
    void check();
    return () => {
      controller.abort();
      window.clearTimeout(deadline);
      window.clearTimeout(retry);
    };
  }, [readiness]);

  return (
    <div className="g2-onboarding-step">
      <div className="g2-onboarding-mascot">
        <YunbaoBrandMark size={80} />
      </div>
      <div className="g2-onboarding-intro">
        <h1 className="g2-onboarding-intro__title">{t('Welcome to Yunbao Workstation')}</h1>
        <p className="g2-onboarding-intro__description">
          {t('Start with a project folder. Work with files, ask an expert and pick up where you left off.')}
        </p>
      </div>
      <div className="g2-onboarding-readiness">
        {readiness === 'failed' ? (
          <div className="g2-onboarding-failure">
            <Banner variant="danger">
              {t('The local service did not respond. Check that it is running and try again.')}
              {error && <span className="g2-onboarding-supporting-copy">{error}</span>}
            </Banner>
            <Button variant="ghost" size="sm" onClick={() => { setError(undefined); setReadiness('checking'); }}>
              <YunbaoIcon name="refresh" role="metadata" />
              {t('Retry')}
            </Button>
          </div>
        ) : (
          <p className="g2-onboarding-inline-status" role="status">
            {readiness === 'ready' ? (
              <><YunbaoIcon name="check_circle" role="metadata" />{t('Local service ready')}</>
            ) : (
              <><G2Spinner size="sm" aria-hidden />{t('Connecting to the local service…')}</>
            )}
          </p>
        )}
        <EnvironmentDetails />
      </div>
    </div>
  );
}

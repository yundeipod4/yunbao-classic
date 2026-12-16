import { useState } from 'react';

import { useLanguage } from '../LanguageContext';
import { OnboardingLanguageToggle } from './OnboardingLanguageToggle';
import { OnboardingShell } from './OnboardingShell';
import { OnboardingStepper } from './OnboardingStepper';
import { ToolsStep } from './steps/ToolsStep';
import { Button } from '../ui/Button';

/** Dev-only fullscreen preview: `http://localhost:3000/?dev_tools_empty=1` */
export function DevOnboardingToolsEmptyPreview() {
  const { t } = useLanguage();
  const [toolsReady, setToolsReady] = useState(false);

  const header = (
    <div className="g2-onboarding-wizard-header">
      <div className="g2-onboarding-wizard-header__spacer" />
      <OnboardingStepper current="tools" />
      <OnboardingLanguageToggle />
    </div>
  );

  const footer = (
    <div className="g2-onboarding-footer-actions">
      <Button variant="ghost" disabled>
        {t('Back')}
      </Button>
      <Button disabled>
        {t('Continue')}
      </Button>
    </div>
  );

  const footerNote = !toolsReady ? (
    <p className="g2-onboarding-footer-note">{t('Onboarding model or tools required')}</p>
  ) : null;

  return (
    <OnboardingShell
      testId="onboarding-tools-empty-preview"
      header={header}
      footer={footer}
      footerNote={footerNote}
    >
      <ToolsStep
        debugForceEmpty
        modelReady={false}
        toolsReady={toolsReady}
        onToolsReady={setToolsReady}
        onAgentProvisioned={() => undefined}
        onSkip={() => undefined}
      />
    </OnboardingShell>
  );
}

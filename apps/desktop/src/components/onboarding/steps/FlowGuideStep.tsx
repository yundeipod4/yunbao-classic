import { YunbaoIcon } from '../../ui/YunbaoIcon';

import { useLanguage } from '../../LanguageContext';
import { Badge } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { Pill } from '../../ui/Pill';

const SETUP_STEP_KEYS = [
  'Create a new workflow (or pick a built-in template)',
  'Drag nodes onto the canvas and connect them',
  'Bind an AI Agent to each task node, then Save',
  'In chat: Workflow menu → select your flow → send a task',
] as const;

export function FlowGuideStep() {
  const { t } = useLanguage();

  return (
    <div className="g2-onboarding-step">
      <div className="g2-onboarding-intro">
        <h2 className="g2-onboarding-intro__title">{t('Workflows (Flow)')}</h2>
        <p className="g2-onboarding-intro__description">{t('Chain multiple Agents with a visual workflow.')}</p>
      </div>

      <Card className="g2-onboarding-flow-entry-card">
        <p className="g2-onboarding-section-label">
          <YunbaoIcon name="map_pin" role="metadata" />
          {t('Where to find it')}
        </p>
        <div
          className="g2-onboarding-flow-entry"
          data-testid="onboarding-flow-entry"
        >
          <Pill clickable={false}>
            <YunbaoIcon name="tune" role="metadata" className="g2-onboarding-muted-icon" />
            {t('Settings')}
          </Pill>
          <YunbaoIcon name="chevron_right" role="control" className="g2-onboarding-muted-icon" />
          <Pill clickable={false} active>
            {t('Workflows SOP')}
          </Pill>
        </div>
      </Card>

      <Card className="g2-onboarding-flow-steps">
        <p className="g2-onboarding-section-label">
          {t('Quick setup')}
        </p>
        <ol className="g2-onboarding-flow-list">
          {SETUP_STEP_KEYS.map((key, index) => (
            <li key={key} className="g2-onboarding-flow-list__item">
              <Badge variant="solid" size="sm">
                {index + 1}
              </Badge>
              <span className="g2-onboarding-flow-list__copy">{t(key)}</span>
            </li>
          ))}
        </ol>
      </Card>

      <p className="g2-onboarding-step-note">
        {t('Single-Agent chat does not need a Flow.')}
      </p>
    </div>
  );
}

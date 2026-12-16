import { useLanguage } from '../../LanguageContext';
import { PERMISSION_MODES, type PermissionMode } from '../../../services/permissionApi';
import { resolveYunbaoIconName, YunbaoIcon } from '../../ui/YunbaoIcon';
import { ActionCard } from '../../ui/ActionCard';
import { Badge } from '../../ui/Badge';

interface PermissionsStepProps {
  mode: PermissionMode;
  onModeChange: (mode: PermissionMode) => void;
}

export function PermissionsStep({ mode, onModeChange }: PermissionsStepProps) {
  const { t } = useLanguage();
  const resolved = mode === 'explore' ? 'ask' : mode;

  return (
    <div className="g2-onboarding-step">
      <div className="g2-onboarding-intro">
        <h2 className="g2-onboarding-intro__title">{t('Permission mode')}</h2>
        <p className="g2-onboarding-intro__description">
          {t('Choose how the Agent may edit files and run tools. You can change this anytime in chat.')}
        </p>
      </div>

      <div className="g2-onboarding-choice-list">
        {PERMISSION_MODES.map((item) => {
          const selected = item.id === resolved;
          const isDefault = item.id === 'auto_edit';
          return (
            <ActionCard
              key={item.id}
              selected={selected}
              data-testid={`onboarding-permission-${item.id}`}
              data-active={selected ? 'true' : 'false'}
              onClick={() => onModeChange(item.id)}
              leading={(
                <YunbaoIcon
                  name={resolveYunbaoIconName(item.icon)}
                  className={`g2-onboarding-choice-icon${selected ? ' is-selected' : ''}`}
                />
              )}
              badge={isDefault ? (
                <Badge variant="info" size="sm">{t('Recommended default')}</Badge>
              ) : selected ? (
                <Badge size="sm">{t('Selected')}</Badge>
              ) : null}
              hint={t(item.description)}
            >
              {t(item.label)}
            </ActionCard>
          );
        })}
      </div>

      <p className="g2-onboarding-step-note">
        {t('Permission onboarding footnote')}
      </p>
    </div>
  );
}

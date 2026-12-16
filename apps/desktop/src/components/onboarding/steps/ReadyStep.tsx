import { useLanguage } from '../../LanguageContext';
import {
  normalizePermissionMode,
  PERMISSION_MODES,
  type PermissionMode,
} from '../../../services/permissionApi';
import type { WorkspaceInfo } from '../../../services/workspaceApi';
import { Card } from '../../ui/Card';

interface ReadyStepProps {
  workspace: WorkspaceInfo | null;
  modelReady: boolean;
  toolsReady: boolean;
  activeModelLabel: string;
  defaultAgentName: string | null;
  permissionMode: PermissionMode;
}

function executionPathLabel(modelReady: boolean, toolsReady: boolean, t: (key: string) => string): string {
  if (modelReady && toolsReady) return t('Both cloud model and local CLI');
  if (modelReady) return t('Cloud model');
  if (toolsReady) return t('Local CLI');
  return '—';
}

function credentialStoreLabel(t: (key: string) => string): string {
  const platform = typeof navigator !== 'undefined' ? navigator.platform : '';
  if (/Mac/i.test(platform)) return t('Keys stored in macOS Keychain');
  if (/Win/i.test(platform)) return t('Keys stored in Windows Credential Manager');
  return t('Keys stored securely by the operating system when supported');
}

export function ReadyStep({
  workspace,
  modelReady,
  toolsReady,
  activeModelLabel,
  defaultAgentName,
  permissionMode,
}: ReadyStepProps) {
  const { t } = useLanguage();
  const modeMeta = PERMISSION_MODES.find(
    (mode) => mode.id === normalizePermissionMode(permissionMode),
  ) ?? PERMISSION_MODES[0];

  const summary = [
    { label: t('Active model'), value: modelReady ? activeModelLabel : t('Not configured (CLI path)') },
    {
      label: t('Workspace'),
      value: workspace?.name ?? workspace?.workspace_path?.split('/').pop() ?? '—',
    },
    { label: t('Execution path'), value: executionPathLabel(modelReady, toolsReady, t) },
    { label: t('Permission'), value: t(modeMeta.label) },
  ];

  if (toolsReady && defaultAgentName) {
    summary.push({ label: t('Default agent'), value: defaultAgentName });
  }

  return (
    <div className="g2-onboarding-step">
      <div className="g2-onboarding-intro">
        <h2 className="g2-onboarding-intro__title">{t('Ready to launch')}</h2>
        <p className="g2-onboarding-intro__description">{t('Review your setup, then open the workspace.')}</p>
      </div>

      <div className="g2-onboarding-summary">
        {summary.map((row) => (
          <Card key={row.label} className="g2-onboarding-summary-card">
            <p className="g2-onboarding-summary-card__label">{row.label}</p>
            <p className="g2-onboarding-summary-card__value">{row.value}</p>
          </Card>
        ))}
      </div>

      <p className="g2-onboarding-step-note">
        {credentialStoreLabel(t)}
      </p>
      <p className="g2-onboarding-step-note">
        {t('Permission mode can be changed anytime from the chat composer.')}
      </p>
    </div>
  );
}

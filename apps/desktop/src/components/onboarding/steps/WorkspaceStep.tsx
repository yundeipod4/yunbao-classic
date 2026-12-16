import { useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';

import { useLanguage } from '../../LanguageContext';
import { addWorkspace, type WorkspaceInfo } from '../../../services/workspaceApi';
import { pickWorkspaceFolder } from '../../../services/pickWorkspaceFolder';
import { YunbaoIcon } from '../../ui/YunbaoIcon';
import { Banner } from '../../ui/Banner';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';

interface WorkspaceStepProps {
  workspace: WorkspaceInfo | null;
  onWorkspaceSelected: (workspace: WorkspaceInfo) => void;
}

export function WorkspaceStep({ workspace, onWorkspaceSelected }: WorkspaceStepProps) {
  const { t } = useLanguage();
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handlePick = async () => {
    if (!isTauri()) {
      setError(t('Use the Yunbao Workstation app to complete first-time setup'));
      return;
    }
    setPicking(true);
    setError(null);
    try {
      const path = await pickWorkspaceFolder(t('Select project folder'));
      if (!path) return;
      const info = await addWorkspace(path);
      onWorkspaceSelected(info);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Workspace authorize failed'));
    } finally {
      setPicking(false);
    }
  };

  return (
    <div className="g2-onboarding-step">
      <div className="g2-onboarding-intro">
        <h2 className="g2-onboarding-intro__title">{t('Choose your workspace')}</h2>
        <p className="g2-onboarding-intro__description">
          {t('Select a project folder to set up your first conversation. Yunbao uses this authorization for project files and tools.')}
        </p>
      </div>

      {!isTauri() && (
        <Banner variant="warning">
          {t('Use the Yunbao Workstation app to complete first-time setup')}
        </Banner>
      )}

      {workspace ? (
        <Card className="g2-onboarding-workspace-selected">
          <p className="g2-onboarding-workspace-selected__label">{t('Selected')}</p>
          <p className="g2-onboarding-workspace-selected__path">{workspace.workspace_path}</p>
        </Card>
      ) : (
        <div className="g2-onboarding-centered-action">
          <Button
            data-testid="onboarding-pick-workspace"
            loading={picking}
            disabled={!isTauri()}
            onClick={() => void handlePick()}
            className="g2-onboarding-workspace-action"
          >
            <YunbaoIcon name="folder_open" role="control" />
            {t('Select project folder')}
          </Button>
        </div>
      )}

      {error && (
        <Banner variant="danger">{error}</Banner>
      )}
    </div>
  );
}

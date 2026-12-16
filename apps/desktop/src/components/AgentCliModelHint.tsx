import React, { useCallback, useEffect, useState } from 'react';
import { useLanguage } from './LanguageContext';
import { agentTypeLabel, type AgentTypeId } from '../services/agentTypes';
import { openSettingsWithAgentTab, fetchCliModelsConfig } from '../services/cliConfigApi';
import { settingsTabForAgentType } from '../services/agentCapabilityTiers';
import { Button } from './ui/Button';
import { Card } from './ui/Card';

type AgentCliModelHintProps = {
  agentType: AgentTypeId;
};

export const AgentCliModelHint: React.FC<AgentCliModelHintProps> = ({ agentType }) => {
  const { t } = useLanguage();
  const [modelId, setModelId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const payload = await fetchCliModelsConfig(agentType);
      setModelId(payload.active_model_id);
    } catch {
      setModelId(null);
    } finally {
      setLoading(false);
    }
  }, [agentType]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const tab = settingsTabForAgentType(agentType);
  const label = agentTypeLabel(agentType);

  return (
    <div className="g2-agent-cli-model-hint">
      <label className="g2-agent-cli-model-label">
        {t('Model')}
      </label>
      <Card className="g2-agent-cli-model-value">
        {loading ? t('Scanning…') : modelId ?? t('Not detected in native config')}
      </Card>
      <p className="g2-agent-cli-model-description">
        {t('{label} models are managed outside Yunbao Workstation.').replace('{label}', label)}
      </p>
      {tab ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => openSettingsWithAgentTab('models', tab)}
          className="g2-agent-cli-model-action"
        >
          {t('Open Settings → Models ({label})').replace('{label}', label)}
        </Button>
      ) : null}
    </div>
  );
};

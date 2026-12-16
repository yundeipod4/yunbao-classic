import React from 'react';
import { Button } from './ui/Button';
import { useLanguage } from './LanguageContext';
import { agentTypeLabel, type AgentTypeId } from '../services/agentTypes';
import {
  capabilityPageLabel,
  getAgentCapabilityTier,
  settingsTabForAgentType,
} from '../services/agentCapabilityTiers';
import { openSettingsWithAgentTab } from '../services/cliConfigApi';
import type { MainView } from '../types';

type AgentNativeCapabilityHintProps = {
  agentType: AgentTypeId;
  kind: 'skills' | 'mcp';
};

export const AgentNativeCapabilityHint: React.FC<AgentNativeCapabilityHintProps> = ({
  agentType,
  kind,
}) => {
  const { t } = useLanguage();
  const label = agentTypeLabel(agentType);
  const settingsView: MainView = kind === 'skills' ? 'skills' : 'mcp';
  const settingsTab = settingsTabForAgentType(agentType) ?? 'more';
  const routedCli = getAgentCapabilityTier(agentType) === 'routedCli';
  const capabilityLabel = kind === 'skills' ? 'Skills' : 'MCP';

  const openSettings = () => {
    openSettingsWithAgentTab(settingsView, settingsTab);
  };

  return (
    <div className="g2-agent-native-capability-hint">
      <p className="g2-agent-native-capability-description">
        {routedCli
          ? t("{label} is available through Yunbao's routed command runtime when installed and connected. Native {capability} discovery is not available for this agent yet.")
              .replace('{label}', label)
              .replace('{capability}', capabilityLabel)
          : kind === 'skills'
            ? t('{label} uses built-in CLI skills. See the Skills Registry page for details.')
                .replace('{label}', label)
            : t('{label} uses built-in CLI MCP servers. See the MCP Server Hub page for details.')
                .replace('{label}', label)}
      </p>
      <Button variant="ghost" size="sm" onClick={openSettings}>
        {capabilityPageLabel(settingsView, agentType)}
      </Button>
    </div>
  );
};

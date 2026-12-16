import React, { useCallback, useEffect, useState } from 'react';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { Badge } from './ui/Badge';
import { Banner } from './ui/Banner';
import { Button } from './ui/Button';
import { useLanguage } from './LanguageContext';
import { agentTypeLabel, type AgentTypeId } from '../services/agentTypes';
import {
  capabilityPageLabel,
  settingsTabForAgentType,
} from '../services/agentCapabilityTiers';
import {
  fetchCliMcpConfig,
  fetchCliSkillsConfig,
  openSettingsWithAgentTab,
  type CliMcpScanItem,
  type CliSkillScanItem,
} from '../services/cliConfigApi';
import type { MainView } from '../types';

type AgentCliCapabilityPreviewProps = {
  agentType: AgentTypeId;
  kind: 'skills' | 'mcp';
};

export const AgentCliCapabilityPreview: React.FC<AgentCliCapabilityPreviewProps> = ({
  agentType,
  kind,
}) => {
  const { t } = useLanguage();
  const [skills, setSkills] = useState<CliSkillScanItem[]>([]);
  const [servers, setServers] = useState<CliMcpScanItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const settingsView: MainView = kind === 'skills' ? 'skills' : 'mcp';
  const settingsTab = settingsTabForAgentType(agentType);
  const label = agentTypeLabel(agentType);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (kind === 'skills') {
        const payload = await fetchCliSkillsConfig(agentType);
        setSkills(payload.skills);
      } else {
        const payload = await fetchCliMcpConfig(agentType);
        setServers(payload.servers);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Scan failed'));
      setSkills([]);
      setServers([]);
    } finally {
      setLoading(false);
    }
  }, [agentType, kind, t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const openSettings = () => {
    if (settingsTab) {
      openSettingsWithAgentTab(settingsView, settingsTab);
    }
  };

  return (
    <div className="g2-cli-settings-panel">
      <p className="g2-cli-settings-intro">
        {kind === 'skills'
          ? t('This agent uses {label} native skills — not the Yunbao Workstation Skills Registry.').replace('{label}', label)
          : t('This agent uses {label} native MCP servers — not Yunbao Workstation MCP Hub bindings.').replace('{label}', label)}
      </p>

      <div className="g2-cli-settings-actions">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void refresh()}
          loading={loading}
        >
          {!loading ? <YunbaoIcon name="sync" role="control" /> : null}
          {t('Rescan')}
        </Button>
        {settingsTab ? (
          <Button variant="ghost" size="sm" onClick={openSettings}>
            {capabilityPageLabel(settingsView, agentType)}
          </Button>
        ) : null}
      </div>

      {error ? <Banner variant="danger">{error}</Banner> : null}

      {kind === 'skills' ? (
        <div className="g2-cli-settings-list is-compact">
          {loading ? (
            <p className="g2-cli-settings-state">{t('Scanning skills…')}</p>
          ) : skills.length === 0 ? (
            <p className="g2-cli-settings-state">{t('No SKILL.md files found in native paths.')}</p>
          ) : (
            skills.map((skill) => (
              <div key={skill.key} className="g2-cli-settings-row">
                <div className="g2-cli-settings-row__main">
                  <div className="g2-cli-settings-row__title">{skill.label}</div>
                  <div className="g2-cli-settings-row__description">{skill.desc}</div>
                </div>
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="g2-cli-settings-list is-compact">
          {loading ? (
            <p className="g2-cli-settings-state">{t('Scanning MCP servers…')}</p>
          ) : servers.length === 0 ? (
            <p className="g2-cli-settings-state">
              {t('No MCP servers found in native config. Claude Code uses ~/.claude.json and project .mcp.json — Cursor MCP (~/.cursor/mcp.json) is separate.')}
            </p>
          ) : (
            servers.map((server) => (
              <div key={`${server.name}-${server.endpoint}`} className="g2-cli-settings-row">
                <div className="g2-cli-settings-row__main">
                  <div className="g2-cli-settings-row__head">
                    <div className="g2-cli-settings-row__title">{server.name}</div>
                    {server.enabled_for_agent === false ? (
                      <Badge variant="warning" size="sm">
                        {t('Disabled for this agent')}
                      </Badge>
                    ) : null}
                  </div>
                  <div className="g2-cli-settings-row__code">{server.endpoint}</div>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};

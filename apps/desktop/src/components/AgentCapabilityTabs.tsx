import React from 'react';
import { useLanguage } from './LanguageContext';
import { resolveBrandLogoSrc } from '../services/brandLogos';
import { ProviderMark } from './ui/ProviderMark';
import {
  AGENT_CAPABILITY_TABS,
  type AgentCapabilityTabId,
} from '../services/agentCapabilityTiers';

type AgentCapabilityTabsProps = {
  activeTab: AgentCapabilityTabId;
  onTabChange: (tab: AgentCapabilityTabId) => void;
  className?: string;
};

export const AgentCapabilityTabs: React.FC<AgentCapabilityTabsProps> = ({
  activeTab,
  onTabChange,
  className = '',
}) => {
  const { t } = useLanguage();

  return (
    <div className={`g2-agent-capability-tabs ${className}`.trim()} role="tablist" aria-label={t('Agent capability tabs')}>
      {AGENT_CAPABILITY_TABS.map((tab) => {
        const logo = tab.id === 'more' ? null : resolveBrandLogoSrc({ agentType: tab.agentType });
        const isActive = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={isActive}
            onClick={() => onTabChange(tab.id)}
            className={`g2-agent-capability-tab${isActive ? ' is-active' : ''}`}
          >
            {tab.id === 'more' ? (
              <span className="g2-agent-capability-more">···</span>
            ) : (
              <ProviderMark src={logo} alt="" size="sm" />
            )}
            {t(tab.labelKey)}
          </button>
        );
      })}
    </div>
  );
};

import React from 'react';
import { useLanguage } from './LanguageContext';
import { ADDITIONAL_ROUTED_CLI_TABS } from '../services/agentCapabilityTiers';
import { resolveBrandLogoSrc } from '../services/brandLogos';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { ProviderMark } from './ui/ProviderMark';
import { Banner } from './ui/Banner';
import { Card } from './ui/Card';

export const AdditionalCliAgents: React.FC = () => {
  const { t } = useLanguage();

  return (
    <div className="g2-additional-cli-agents">
      <Banner variant="info" icon={<YunbaoIcon name="terminal" role="control" />}>
        <p className="yunbao-product-meta ">
          {t("Additional CLI agents run through Yunbao's routed command runtime when installed and connected. Native Models, MCP, and Skills discovery is not available for them on this settings page yet.")}
        </p>
      </Banner>

      <section className="g2-additional-cli-agents__section">
        <h3 className="g2-additional-cli-agents__heading">
          {t('Supported routed CLIs')}
        </h3>
        <div className="g2-additional-cli-agents__grid">
          {ADDITIONAL_ROUTED_CLI_TABS.map((item) => {
            const logo = resolveBrandLogoSrc({ agentType: item.agentType });
            return (
              <Card
                key={item.id}
                className="g2-additional-cli-agent"
              >
                <ProviderMark src={logo} alt="" size="md" dimmed />
                <div className="g2-additional-cli-agent__copy">
                  <div className="g2-additional-cli-agent__title">{t(item.labelKey)}</div>
                  <div className="g2-additional-cli-agent__meta">{t('Routed command runtime')}</div>
                </div>
              </Card>
            );
          })}
        </div>
      </section>
    </div>
  );
};

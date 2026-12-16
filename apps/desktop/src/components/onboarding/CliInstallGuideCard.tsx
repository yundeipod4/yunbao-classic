import { useState } from 'react';
import { YunbaoIcon } from '../ui/YunbaoIcon';

import { useLanguage } from '../LanguageContext';
import { installGuideForTool, type CliInstallGuide } from '../../services/cliInstallGuides';
import type { AiToolStatus } from '../../services/toolsApi';
import { AiToolIcon } from '../AiToolIcon';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { IconButton } from '../ui/IconButton';
import { Link } from '../ui/Link';

interface CliInstallGuideCardProps {
  tool: Pick<AiToolStatus, 'id' | 'name' | 'description' | 'kind'>;
  defaultExpanded?: boolean;
}

export function CliInstallGuideCard({ tool, defaultExpanded = false }: CliInstallGuideCardProps) {
  const { t } = useLanguage();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [copied, setCopied] = useState(false);
  const guide: CliInstallGuide = installGuideForTool(tool.id, tool.name);

  const copyCmd = () => {
    void navigator.clipboard.writeText(guide.cmd);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Card className="g2-cli-install-card">
      <div className="g2-cli-install-card__head">
        <AiToolIcon tool={tool as AiToolStatus} dimmed />
        <div className="g2-cli-install-card__copy">
          <p className="g2-cli-install-card__title">{tool.name}</p>
          <p className="g2-cli-install-card__description">{tool.description}</p>
          <Badge className="g2-cli-install-card__badge" size="sm">
            {t('Not installed')}
          </Badge>
        </div>
      </div>
      <div className="g2-cli-install-card__actions">
        <Button
          variant="ghost"
          size="sm"
          data-testid={`install-guide-toggle-${tool.id}`}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? t('Hide install guide') : t('Show install guide')}
        </Button>
        {guide.url ? (
          <Link
            href={guide.url}
            external
          >
            {t('Visit website')}
            <YunbaoIcon name="open_in_new" role="metadata" />
          </Link>
        ) : null}
      </div>
      {expanded ? (
        <Card className="g2-cli-install-guide">
          <p className="g2-cli-install-guide__description">{guide.desc}</p>
          <div className="g2-cli-install-command">
            <code className="g2-cli-install-command__code">{guide.cmd}</code>
            <IconButton
              size="sm"
              onClick={copyCmd}
              className="g2-cli-install-command__copy"
              label={t('Copy command')}
            >
              {copied
                ? <YunbaoIcon name="check" role="metadata" className="g2-cli-install-command__success" />
                : <YunbaoIcon name="content_copy" role="metadata" />}
            </IconButton>
          </div>
        </Card>
      ) : null}
    </Card>
  );
}

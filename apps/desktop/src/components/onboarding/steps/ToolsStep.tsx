import { useCallback, useEffect, useMemo, useState } from 'react';

import { useLanguage } from '../../LanguageContext';
import { CliInstallGuideCard } from '../CliInstallGuideCard';
import { ensureAgentForConnectedTool } from '../../../services/agentProvisioning';
import { ONBOARDING_RECOMMENDED_CLI_IDS } from '../../../services/cliInstallGuides';
import { connectTool, fetchToolsStatus, type AiToolStatus } from '../../../services/toolsApi';
import { AiToolIcon } from '../../AiToolIcon';
import { YunbaoIcon } from '../../ui/YunbaoIcon';
import { Badge } from '../../ui/Badge';
import { Banner } from '../../ui/Banner';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { EmptyState } from '../../ui/EmptyState';
import { G2Spinner } from '../../ui/G2Spinner';
import { G2Toast } from '../../ui/G2Toast';

interface ToolsStepProps {
  modelReady: boolean;
  toolsReady: boolean;
  onToolsReady: (ready: boolean) => void;
  onAgentProvisioned: (agentId: string, agentName: string) => void;
  onSkip: () => void;
  /** Dev-only: force empty scan for UI preview (`?dev_tools_empty=1`). */
  debugForceEmpty?: boolean;
}

const MOCK_UNINSTALLED_TOOLS: AiToolStatus[] = [
  {
    id: 'claude-cli',
    name: 'Claude Code CLI',
    description: 'Terminal-based Claude Code for scripting and local agent execution.',
    icon: 'claude',
    kind: 'cli',
    installed: false,
    connected: false,
    registered: false,
    path: '',
    agentType: 'claude-cli',
  },
  {
    id: 'ollama-cli',
    name: 'Ollama',
    description: 'Run open-source LLMs locally via the Ollama CLI.',
    icon: 'ollama',
    kind: 'cli',
    installed: false,
    connected: false,
    registered: false,
    path: '',
    agentType: 'ollama-cli',
  },
  {
    id: 'codex-cli',
    name: 'Codex CLI',
    description: 'Codex command-line coding agent.',
    icon: 'codex',
    kind: 'cli',
    installed: false,
    connected: false,
    registered: false,
    path: '',
    agentType: 'codex-cli',
  },
  {
    id: 'agy-cli',
    name: 'Antigravity CLI',
    description: 'Antigravity command-line agent runtime.',
    icon: 'terminal',
    kind: 'cli',
    installed: false,
    connected: false,
    registered: false,
    path: '',
    agentType: 'antigravity-cli',
  },
];

export function ToolsStep({
  modelReady,
  toolsReady,
  onToolsReady,
  onAgentProvisioned,
  onSkip,
  debugForceEmpty = false,
}: ToolsStepProps) {
  const { t } = useLanguage();
  const [tools, setTools] = useState<AiToolStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [provisionNote, setProvisionNote] = useState<string | null>(null);
  const [ollamaNoModel, setOllamaNoModel] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (debugForceEmpty) {
        setTools(MOCK_UNINSTALLED_TOOLS);
        onToolsReady(false);
        return;
      }
      const list = await fetchToolsStatus();
      setTools(list);
      const ready = list.some((tool) => tool.installed && tool.connected);
      onToolsReady(ready);
    } catch {
      setTools([]);
      setError(t('Sidecar unavailable — start the orchestrator'));
    } finally {
      setLoading(false);
    }
  }, [debugForceEmpty, onToolsReady, t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleConnect = async (tool: AiToolStatus) => {
    setPendingId(tool.id);
    setError(null);
    setProvisionNote(null);
    setOllamaNoModel(false);
    try {
      await connectTool(tool.id);
      const list = await fetchToolsStatus();
      setTools(list);
      const connected = list.find((item) => item.id === tool.id);
      const ready = list.some((item) => item.installed && item.connected);
      onToolsReady(ready);
      if (connected) {
        const agent = await ensureAgentForConnectedTool(connected);
        if (agent) {
          onAgentProvisioned(agent.id, agent.name);
          setProvisionNote(t('Onboarding agent created').replace('{name}', agent.name));
        } else if (connected.agentType === 'ollama-cli' || connected.id === 'ollama-cli') {
          setOllamaNoModel(true);
        }
      }
    } catch {
      setError(t('Failed to connect tool'));
    } finally {
      setPendingId(null);
    }
  };

  const installed = tools.filter((tool) => tool.installed);
  const notInstalled = tools.filter((tool) => !tool.installed);
  const noCliInstalled = !loading && installed.length === 0 && tools.length > 0;

  const recommendedGuides = useMemo(() => {
    return ONBOARDING_RECOMMENDED_CLI_IDS.map((id) => notInstalled.find((tool) => tool.id === id)).filter(
      (tool): tool is AiToolStatus => Boolean(tool),
    );
  }, [notInstalled]);

  const otherGuides = useMemo(() => {
    const recommendedIds = new Set<string>(ONBOARDING_RECOMMENDED_CLI_IDS);
    return notInstalled.filter((tool) => !recommendedIds.has(tool.id));
  }, [notInstalled]);

  return (
    <div className="g2-onboarding-step">
      <div className="g2-onboarding-intro">
        <h2 className="g2-onboarding-intro__title">{t('Connect local CLI tools')}</h2>
        <p className="g2-onboarding-intro__description">
          {t('If you verified a cloud model above, you can skip; otherwise connect at least one CLI.')}
        </p>
      </div>

      <div className="g2-onboarding-centered-action">
        <Button variant="ghost" size="sm" onClick={() => void refresh()} loading={loading}>
          {t('Rescan')}
        </Button>
      </div>

      {loading ? (
        <div className="g2-onboarding-loading" role="status">
          <G2Spinner size="sm" label={t('Scanning local toolchains…')} />
          <span>{t('Scanning local toolchains…')}</span>
        </div>
      ) : noCliInstalled ? (
        <div className="g2-onboarding-content">
          <Banner variant="info">{t('No AI command-line tools detected yet')}</Banner>
          <p className="g2-onboarding-supporting-copy">
            {t('Install at least one recommended tool below (e.g. Claude Code, Ollama, Codex, or Antigravity). After installing in Terminal, click Rescan, then Connect. If you configured a cloud model, you can skip this step after verifying it.')}
          </p>
          <p className="g2-onboarding-supporting-copy">
            {t('Run a command below in Terminal, then return here and click Rescan.')}
          </p>

          <div className="g2-onboarding-guide-list">
            <p className="g2-onboarding-section-label">{t('Recommended to install')}</p>
            {recommendedGuides.map((tool, index) => (
              <CliInstallGuideCard key={tool.id} tool={tool} defaultExpanded={index === 0} />
            ))}
          </div>

          {otherGuides.length > 0 ? (
            <div className="g2-onboarding-guide-list">
              <p className="g2-onboarding-section-label is-muted">{t('More CLI options')}</p>
              {otherGuides.map((tool) => (
                <CliInstallGuideCard key={tool.id} tool={tool} />
              ))}
            </div>
          ) : null}
        </div>
      ) : installed.length === 0 ? (
        <EmptyState title={t('Onboarding no cli installed')} />
      ) : (
        <div className="g2-onboarding-tool-list">
          {installed.map((tool) => (
            <Card
              key={tool.id}
              className="g2-onboarding-tool-row"
            >
              <AiToolIcon tool={tool} />
              <div className="g2-onboarding-tool-row__copy">
                <p className="g2-onboarding-tool-row__title">{tool.name}</p>
                <p className="g2-onboarding-tool-row__description">{tool.description}</p>
              </div>
              {tool.connected ? (
                <Badge variant="success" dot>
                  <YunbaoIcon name="check_circle" role="metadata" />
                  {t('Connected')}
                </Badge>
              ) : (
                <Button
                  size="sm"
                  data-testid={`onboarding-connect-${tool.id}`}
                  loading={pendingId === tool.id}
                  onClick={() => void handleConnect(tool)}
                >
                  {t('Connect')}
                </Button>
              )}
            </Card>
          ))}
        </div>
      )}

      {provisionNote && (
        <G2Toast
          variant="success"
          title={provisionNote}
          dismissLabel={t('Dismiss')}
          onDismiss={() => setProvisionNote(null)}
        />
      )}

      {ollamaNoModel && (
        <Banner variant="warning">
          {t('Onboarding ollama no models')}
        </Banner>
      )}

      {error && (
        <Banner variant="danger">{error}</Banner>
      )}

      {modelReady && (
        <div className="g2-onboarding-centered-action">
          <Button variant="ghost" data-testid="onboarding-tools-skip" onClick={onSkip}>
            {t('Skip for now')}
          </Button>
        </div>
      )}
    </div>
  );
}

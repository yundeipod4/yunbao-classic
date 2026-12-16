import React, { useCallback, useEffect, useState } from 'react';
import {
  connectTool,
  disconnectTool,
  fetchToolsStatus,
  autoConfigureTool,
  type AiToolStatus,
} from '../services/toolsApi';
import { CLI_INSTALL_GUIDES } from '../services/cliInstallGuides';
import { SettingsPageHeader, SettingsPageShell } from './ui/SettingsPageHeader';
import { AiToolIcon } from './AiToolIcon';
import { Badge } from './ui/Badge';
import { Banner } from './ui/Banner';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { IconButton } from './ui/IconButton';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { useLanguage } from './LanguageContext';

interface AiToolsManagerProps {
  isModalStyle?: boolean;
}

const INSTALL_INSTRUCTIONS = CLI_INSTALL_GUIDES;

export default function AiToolsManager({ isModalStyle }: AiToolsManagerProps) {
  const { t } = useLanguage();
  const [tools, setTools] = useState<AiToolStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [expandedInstallId, setExpandedInstallId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await fetchToolsStatus();
      setTools(list);
    } catch {
      setTools([]);
      setError(t('Sidecar unavailable — start the orchestrator to scan local tools.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleConnect = async (id: string) => {
    setPendingId(id);
    setError(null);
    try {
      await connectTool(id);
      await refresh();
    } catch {
      setError('Failed to connect tool. Ensure the CLI is installed and Sidecar is running.');
    } finally {
      setPendingId(null);
    }
  };

  const handleDisconnect = async (id: string) => {
    setPendingId(id);
    setError(null);
    try {
      await disconnectTool(id);
      await refresh();
    } catch {
      setError('Failed to disconnect tool.');
    } finally {
      setPendingId(null);
    }
  };

  const handleAutoConfigure = async (id: string) => {
    setPendingId(id);
    setError(null);
    try {
      await autoConfigureTool(id);
      await refresh();
    } catch (err: any) {
      setError(err?.message || 'Failed to auto-configure tool.');
    } finally {
      setPendingId(null);
    }
  };

  const connectedTools = tools.filter((t) => t.installed && t.connected);
  const availableTools = tools.filter((t) => t.installed && !t.connected);
  const notInstalledTools = tools.filter((t) => !t.installed);
  const isNoCliInstalled = tools.every((t) => !t.installed);

  return (
    <SettingsPageShell>
      <SettingsPageHeader
        isModalStyle={isModalStyle}
        icon="handyman"
        title={t('AI Tools Integration')}
        description={t('Detected local AI CLIs on this machine. Connect only tools you want Yunbao Workstation to route to.')}
        descriptionSecondary={t('Install guides below list tested CLIs only; other whitelist tools appear here once installed.')}
        actions={
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void refresh()}
            disabled={loading}
          >
            {t('Rescan')}
          </Button>
        }
      />

        {error && (
          <Banner variant="warning">{error}</Banner>
        )}

        {isNoCliInstalled && !loading && (
          <Banner variant="info" className="g2-ai-tools-empty-banner">
            <span className="g2-ai-tools-empty-copy">
              <strong>{t('No AI command-line tools installed yet')}</strong>
              <span>
                {t('To start utilizing agent-based coding, please install at least one tool (e.g. Claude Code, Ollama, Codex, or Antigravity) using the installation guides below, and then click connect.')}
              </span>
            </span>
          </Banner>
        )}

        {loading ? (
          <p className="g2-ai-tools-empty-state">{t('Scanning local toolchains…')}</p>
        ) : tools.length === 0 ? (
          <div className="g2-ai-tools-empty-state">
            <p>{t('No supported AI tools detected on this machine.')}</p>
            <p>
              {t('Install an AI CLI (e.g. claude, codex, agy, ollama), then rescan.')}
            </p>
          </div>
        ) : (
          <>
            <section className="g2-ai-tools-section">
              <h3 className="g2-ai-tools-section-title">
                <span className="g2-ai-tools-section-dot is-connected" aria-hidden />
                {t('Connected')}
              </h3>
              {connectedTools.length === 0 ? (
                <p className="g2-ai-tools-empty-state">{t('No AI tools connected yet.')}</p>
              ) : (
                <div className="g2-ai-tools-grid">
                  {connectedTools.map((tool) => (
                    <Card key={tool.id} className="g2-ai-tool-card">
                      <AiToolIcon tool={tool} />
                      <div className="g2-ai-tool-copy">
                        <div className="g2-ai-tool-heading">
                          <h4>{tool.name}</h4>
                          {!tool.registered && (
                            <Badge variant="warning" size="sm">
                              {t('Unconfigured')}
                            </Badge>
                          )}
                        </div>
                        <p className="g2-ai-tool-description">{tool.description}</p>
                        <div className="g2-ai-tool-meta">
                          <Badge variant="neutral" size="sm">
                            {tool.kind === 'cli' ? t('CLI') : t('Client')}
                          </Badge>
                          <span title={tool.path}>
                            {tool.path}
                          </span>
                        </div>
                        <div className="g2-ai-tool-actions">
                          <Button
                            variant="danger-soft"
                            size="sm"
                            onClick={() => void handleDisconnect(tool.id)}
                            disabled={pendingId !== null}
                          >
                            {pendingId === tool.id ? t('Disconnecting…') : t('Disconnect')}
                          </Button>
                          {!tool.registered && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleAutoConfigure(tool.id)}
                              disabled={pendingId !== null}
                            >
                              <YunbaoIcon name={pendingId === tool.id ? 'progress_activity' : 'bolt'} role="control" />
                              {pendingId === tool.id ? t('Configuring…') : t('Auto Config')}
                            </Button>
                          )}
                        </div>
                      </div>
                    </Card>
                  ))}
                </div>
              )}
            </section>

            <section className="g2-ai-tools-section">
              <h3 className="g2-ai-tools-section-title">
                <span className="g2-ai-tools-section-dot" aria-hidden />
                {t('Detected (not connected)')}
              </h3>
              {availableTools.length === 0 ? (
                <p className="g2-ai-tools-empty-state">{t('All detected tools are connected.')}</p>
              ) : (
                <div className="g2-ai-tools-grid">
                  {availableTools.map((tool) => (
                    <Card key={tool.id} className="g2-ai-tool-card is-muted">
                      <AiToolIcon tool={tool} dimmed />
                      <div className="g2-ai-tool-copy">
                        <div className="g2-ai-tool-heading">
                          <h4>{tool.name}</h4>
                          {!tool.registered && (
                            <Badge variant="warning" size="sm">
                              {t('Unconfigured')}
                            </Badge>
                          )}
                        </div>
                        <p className="g2-ai-tool-description">{tool.description}</p>
                        <div className="g2-ai-tool-meta">
                          <Badge variant="neutral" size="sm">
                            {tool.kind === 'cli' ? t('CLI') : t('Client')}
                          </Badge>
                          <span title={tool.path}>
                            {tool.path}
                          </span>
                        </div>
                        <div className="g2-ai-tool-actions">
                          <Button
                            variant="primary"
                            size="sm"
                            onClick={() => void handleConnect(tool.id)}
                            disabled={pendingId !== null}
                          >
                            {pendingId === tool.id ? t('Connecting…') : t('Connect Tool')}
                          </Button>
                          {!tool.registered && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleAutoConfigure(tool.id)}
                              disabled={pendingId !== null}
                            >
                              <YunbaoIcon name={pendingId === tool.id ? 'progress_activity' : 'bolt'} role="control" />
                              {pendingId === tool.id ? t('Configuring…') : t('Auto Config')}
                            </Button>
                          )}
                        </div>
                      </div>
                    </Card>
                  ))}
                </div>
              )}
            </section>

            <section className="g2-ai-tools-section">
              <h3 className="g2-ai-tools-section-title">
                <span className="g2-ai-tools-section-dot" aria-hidden />
                {t('Recommended to Install')}
              </h3>
              {notInstalledTools.length === 0 ? (
                <p className="g2-ai-tools-empty-state">{t('All supported AI tools are installed.')}</p>
              ) : (
                <div className="g2-ai-tools-grid">
                  {notInstalledTools.map((tool) => {
                    const isExpanded = expandedInstallId === tool.id;
                    const instruction = INSTALL_INSTRUCTIONS[tool.id] || {
                      cmd: `npm install -g ${tool.id.replace('-cli', '')}`,
                      desc: `Install ${tool.name} tool globally.`,
                    };

                    return (
                      <Card key={tool.id} className="g2-ai-tool-card is-muted is-install">
                        <div className="g2-ai-tool-main">
                          <AiToolIcon tool={tool} dimmed />
                          <div className="g2-ai-tool-copy">
                            <h4 className="g2-ai-tool-name">{tool.name}</h4>
                            <p className="g2-ai-tool-description">{tool.description}</p>
                            <div className="g2-ai-tool-meta">
                              <Badge variant="neutral" size="sm">
                                {tool.kind === 'cli' ? t('CLI') : t('Client')}
                              </Badge>
                              <span>
                                {t('Not Installed')}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="g2-ai-tool-install">
                          <div className="g2-ai-tool-actions">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setExpandedInstallId(isExpanded ? null : tool.id)}
                            >
                              <YunbaoIcon name="settings" role="control" />
                              {isExpanded ? t('Hide Install Guide') : t('Install Guide')}
                            </Button>
                            {instruction.url && (
                              <a
                                href={instruction.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="g2-ai-tool-link"
                              >
                                {t('Visit Website')}
                                <span className="yunbao-product-meta">↗</span>
                              </a>
                            )}
                          </div>

                          {isExpanded && (
                            <div className="g2-ai-tool-command">
                              <div className="g2-ai-tool-command__description">
                                {instruction.desc}
                              </div>
                              <div className="g2-ai-tool-command__row">
                                <code>
                                  {instruction.cmd}
                                </code>
                                <IconButton
                                  size="sm"
                                  label={t('Copy command')}
                                  onClick={() => {
                                    void navigator.clipboard.writeText(instruction.cmd);
                                    setCopiedId(tool.id);
                                    setTimeout(() => setCopiedId(null), 2000);
                                  }}
                                  title={t('Copy command')}
                                >
                                  {copiedId === tool.id ? (
                                    <YunbaoIcon name="check" role="control" className="g2-ai-tool-copy-success" />
                                  ) : (
                                    <YunbaoIcon name="content_copy" role="control" />
                                  )}
                                </IconButton>
                              </div>
                            </div>
                          )}
                        </div>
                      </Card>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}
    </SettingsPageShell>
  );
}

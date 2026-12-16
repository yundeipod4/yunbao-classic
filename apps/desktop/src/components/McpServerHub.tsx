import React, { useCallback, useEffect, useState } from 'react';
import {
  fetchMcpStatus,
  registerMcpServer,
  removeMcpServer,
  toggleMcpServer,
  saveMcpConfig,
  importClaudeMcp,
  testMcpServer,
  listMcpResources,
  pinMcpResource,
  unpinMcpResource,
  fetchMcpResourcePins,
  type McpServer,
  type McpResourceItem,
  type McpResourcePin,
} from '../services/mcpApi';
import { SettingsPageHeader, SettingsPageShell } from './ui/SettingsPageHeader';
import { useLanguage } from './LanguageContext';
import { AgentCapabilityTabs } from './AgentCapabilityTabs';
import { AgentCliCapabilityPreview } from './AgentCliCapabilityPreview';
import { AdditionalCliAgents } from './AdditionalCliAgents';
import type { AgentCapabilityTabId } from '../services/agentCapabilityTiers';
import { consumeSettingsAgentTab } from '../services/cliConfigApi';
import { G2Select } from './ui/G2Select';
import { Textarea } from './ui/Textarea';
import { Input } from './ui/Input';
import { Banner } from './ui/Banner';
import { G2Toast } from './ui/G2Toast';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { EmptyState } from './ui/EmptyState';
import { G2Spinner } from './ui/G2Spinner';
import { G2StatusDot } from './ui/G2StatusDot';

export type { McpServer };

function serverStateModifier(status: McpServer['status']): string {
  if (status === 'connected') return 'is-success';
  if (status === 'reconnecting') return 'is-warning';
  return 'is-danger';
}

export const McpServerHub: React.FC = () => {
  const { t } = useLanguage();

  const statusLabel = (status: McpServer['status']): string => {
    if (status === 'connected') return t('Online');
    if (status === 'reconnecting') return t('Configured');
    return t('Offline');
  };

  const [servers, setServers] = useState<McpServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [transport, setTransport] = useState<'stdio' | 'http'>('stdio');
  const [endpoint, setEndpoint] = useState('');
  const [envText, setEnvText] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [isJsonEditMode, setIsJsonEditMode] = useState(false);
  const [rawJsonConfig, setRawJsonConfig] = useState('');
  const [capabilityTab, setCapabilityTab] = useState<AgentCapabilityTabId>('clutch');
  const [testingId, setTestingId] = useState<string | null>(null);
  const [probeById, setProbeById] = useState<
    Record<string, { ok: boolean; message: string; toolsCount?: number }>
  >({});
  const [resourcesById, setResourcesById] = useState<Record<string, McpResourceItem[]>>({});
  const [resourcesLoadingId, setResourcesLoadingId] = useState<string | null>(null);
  const [resourcePins, setResourcePins] = useState<McpResourcePin[]>([]);
  const [resourceError, setResourceError] = useState<string | null>(null);

  useEffect(() => {
    void fetchMcpResourcePins().then(setResourcePins).catch(() => setResourcePins([]));
  }, []);

  useEffect(() => {
    const stashed = consumeSettingsAgentTab();
    if (stashed) setCapabilityTab(stashed);
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const status = await fetchMcpStatus();
      setServers(status.servers);
    } catch {
      setServers([]);
      setError(t('Sidecar unavailable — cannot read MCP status.'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const connectedCount = servers.filter((s) => s.status === 'connected').length;
  const totalTools = servers.reduce(
    (acc, s) => acc + (s.status === 'connected' ? s.toolsCount : 0),
    0,
  );

  const parseEnvText = (raw: string): Record<string, string> | undefined => {
    const env: Record<string, string> = {};
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const separator = trimmed.indexOf('=');
      if (separator <= 0) continue;
      const key = trimmed.slice(0, separator).trim();
      if (key) env[key] = trimmed.slice(separator + 1).trim();
    }
    return Object.keys(env).length ? env : undefined;
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !endpoint.trim()) return;
    try {
      const status = await registerMcpServer({
        name: name.trim(),
        transport,
        endpoint: endpoint.trim(),
        env: parseEnvText(envText),
      });
      setServers(status.servers);
      setName('');
      setEndpoint('');
      setEnvText('');
      setSuccessMsg(t('MCP server registered.'));
      setTimeout(() => setSuccessMsg(''), 3000);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Register failed.');
    }
  };

  const handleRemove = async (id: string) => {
    if (id === 'local-fs') return;
    try {
      const status = await removeMcpServer(id);
      setServers(status.servers);
    } catch {
      setError('Failed to remove MCP server.');
    }
  };

  const handleToggle = async (server: McpServer) => {
    if (server.builtin || !server.id) return;
    const enabled = server.enabled === false;
    try {
      const status = await toggleMcpServer(server.id, enabled);
      setServers(status.servers);
    } catch {
      setError('Failed to update MCP server.');
    }
  };

  const handleSaveJsonConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const parsed = JSON.parse(rawJsonConfig);
      if (!Array.isArray(parsed)) {
        throw new Error('Config must be a JSON array of server configurations.');
      }
      const status = await saveMcpConfig(parsed);
      setServers(status.servers);
      setIsJsonEditMode(false);
      setSuccessMsg(t('MCP raw config saved.'));
      setTimeout(() => setSuccessMsg(''), 3000);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Save JSON failed. Please verify syntax.');
    }
  };

  const handleImportClaude = async () => {
    setError(null);
    try {
      const status = await importClaudeMcp();
      setServers(status.servers);
      setSuccessMsg(t('Imported configurations from local Claude setups.'));
      setTimeout(() => setSuccessMsg(''), 3000);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Import from Claude failed.');
    }
  };

  return (
    <SettingsPageShell wide>
      <SettingsPageHeader
        isModalStyle
        icon="terminal"
        title={t('MCP Server Hub')}
        description={t('Yunbao MCP Hub bindings apply to the built-in agent. CLI tabs show each tool native MCP configuration (read-only).')}
      />

        <AgentCapabilityTabs activeTab={capabilityTab} onTabChange={setCapabilityTab} />

        {capabilityTab === 'claude-cli' ? (
          <AgentCliCapabilityPreview agentType="claude-cli" kind="mcp" />
        ) : null}
        {capabilityTab === 'opencode-cli' ? (
          <AgentCliCapabilityPreview agentType="opencode-cli" kind="mcp" />
        ) : null}
        {capabilityTab === 'mimo-cli' ? (
          <AgentCliCapabilityPreview agentType="mimo-cli" kind="mcp" />
        ) : null}
        {capabilityTab === 'more' ? <AdditionalCliAgents /> : null}

        {capabilityTab === 'clutch' ? (
          <div className="g2-mcp-panel">
            <dl className="g2-mcp-summary g2-mcp-section">
              <div className="g2-mcp-summary__item">
                <dt className="g2-mcp-summary__label">{t('CONNECTED')}</dt>
                <dd className="g2-mcp-summary__value">
                  {connectedCount}
                  <span className="g2-mcp-summary__total"> / {servers.length}</span>
                </dd>
              </div>
              <div className="g2-mcp-summary__item">
                <dt className="g2-mcp-summary__label">{t('MCP TOOLS')}</dt>
                <dd className="g2-mcp-summary__value">{totalTools}</dd>
              </div>
            </dl>

            {error ? <Banner variant="warning">{error}</Banner> : null}
            {resourceError ? <Banner variant="warning">{resourceError}</Banner> : null}
            {successMsg ? (
              <G2Toast
                variant="success"
                title={successMsg}
                dismissLabel={t('Dismiss')}
                onDismiss={() => setSuccessMsg('')}
              />
            ) : null}

            {resourcePins.length > 0 ? (
              <section
                data-testid="mcp-resource-pins"
                className="g2-mcp-pins g2-mcp-section"
              >
                <h3 className="g2-mcp-section-title">
                  {t('Pinned for Chat')} ({resourcePins.length})
                </h3>
                <ul className="g2-mcp-pins-list">
                  {resourcePins.map((pin) => (
                    <li
                      key={`${pin.server_id}:${pin.uri}`}
                      className="g2-mcp-pins-row"
                    >
                      <span className="g2-mcp-pins-row__name" title={pin.uri}>
                        {pin.name}
                      </span>
                      <Button
                        variant="danger-soft"
                        size="sm"
                        onClick={() => {
                          void unpinMcpResource(pin.server_id, pin.uri)
                            .then(setResourcePins)
                            .catch((reason: unknown) =>
                              setResourceError(
                                reason instanceof Error ? reason.message : t('Unpin failed'),
                              ),
                            );
                        }}
                      >
                        {t('Unpin')}
                      </Button>
                    </li>
                  ))}
                </ul>
                <p className="g2-mcp-pins__hint">
                  {t('Pinned resources are injected into Yunbao Chat context.')}
                </p>
              </section>
            ) : null}

            {isJsonEditMode ? (
              <section className="g2-mcp-config g2-mcp-section">
              <form onSubmit={(e) => void handleSaveJsonConfig(e)} className="g2-mcp-config-form">
                <div className="g2-mcp-config-head">
                  <h3 className="g2-mcp-section-title">{t('Edit Raw Config JSON')}</h3>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setIsJsonEditMode(false)}
                  >
                    {t('Cancel')}
                  </Button>
                </div>
                <Textarea
                  required
                  rows={8}
                  value={rawJsonConfig}
                  onChange={(e) => setRawJsonConfig(e.target.value)}
                  placeholder='[ { "name": "Git Tools", "transport": "stdio", "endpoint": "..." } ]'
                  className="g2-mcp-json-editor"
                />
                <div className="g2-mcp-config-actions">
                  <Button type="submit">
                    {t('Save JSON Config')}
                  </Button>
                </div>
              </form>
              </section>
            ) : (
              <section className="g2-mcp-config g2-mcp-section">
              <form onSubmit={(e) => void handleRegister(e)} className="g2-mcp-config-form">
                <div className="g2-mcp-config-head">
                  <h3 className="g2-mcp-section-title">{t('Register MCP Server')}</h3>
                  <div className="g2-mcp-config-actions">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void handleImportClaude()}
                    >
                      {t('Import from Claude')}
                    </Button>
                    <span className="g2-mcp-config-divider" aria-hidden="true" />
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setRawJsonConfig(
                          JSON.stringify(
                            servers
                              .filter((s) => !s.builtin)
                              .map((s) => ({
                                id: s.id,
                                name: s.name,
                                transport: s.transport,
                                endpoint: s.endpoint,
                                enabled: s.enabled ?? true,
                                ...(s.env ? { env: s.env } : {}),
                              })),
                            null,
                            2,
                          ),
                        );
                        setIsJsonEditMode(true);
                      }}
                    >
                      {t('Edit raw JSON')}
                    </Button>
                  </div>
                </div>
                <div className="g2-mcp-register-grid">
                  <Input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={t('Display name')}
                  />
                  <G2Select
                    value={transport}
                    onChange={(value) => setTransport(String(value) as 'stdio' | 'http')}
                    options={[
                      { value: 'stdio', label: 'stdio' },
                      { value: 'http', label: 'Streamable HTTP' },
                    ]}
                    ariaLabel={t('Transport')}
                  />
                  <Input
                    type="text"
                    required
                    value={endpoint}
                    onChange={(e) => setEndpoint(e.target.value)}
                    placeholder={transport === 'http' ? 'https://host/mcp' : 'npx -y @org/mcp-server'}
                  />
                </div>
                  <Textarea
                    rows={3}
                    value={envText}
                    onChange={(event) => setEnvText(event.target.value)}
                    placeholder={transport === 'http'
                      ? 'HTTP headers (optional)\nAuthorization=Bearer ...\nHEADER_X_Custom=...'
                      : 'Environment variables (optional)\nAPI_KEY=...'}
                    className="g2-mcp-env-editor"
                  />
                <Button type="submit">
                  {t('+ Register Node')}
                </Button>
              </form>
              </section>
            )}

            {loading ? (
              <div className="g2-mcp-loading" role="status">
                <G2Spinner size="sm" label={t('Loading MCP status…')} />
                <span className="g2-mcp-loading__label">
                  {t('Loading MCP status…')}
                </span>
              </div>
            ) : servers.length === 0 ? (
              <EmptyState
                title={t('No MCP servers available.')}
                hint={t('Register a server or import a local Claude MCP configuration.')}
              />
            ) : (
              <div className="g2-mcp-server-list">
                {servers.map((server) => (
                  <div key={server.id} className="g2-mcp-server-row">
                    <div className="g2-mcp-server-copy">
                      <div className="g2-mcp-server-heading">
                        <G2StatusDot
                          status={server.status === 'connected' ? 'success' : server.status === 'reconnecting' ? 'suspended' : 'error'}
                        />
                        <span className="g2-mcp-server-name">{server.name}</span>
                        <Badge size="sm">
                          {server.transport}
                        </Badge>
                        {server.builtin ? (
                          <Badge variant="success" size="sm">{t('builtin')}</Badge>
                        ) : null}
                      </div>
                      <p className="g2-mcp-endpoint">
                        {server.endpoint}
                      </p>
                      {probeById[server.id] ? (
                        <p
                          data-testid={`mcp-probe-${server.id}`}
                          className={`g2-mcp-server-probe ${probeById[server.id].ok ? 'is-success' : 'is-danger'}`}
                        >
                          {probeById[server.id].message}
                        </p>
                      ) : null}
                      {server.tools && server.tools.length > 0 ? (
                        <div className="g2-mcp-tools">
                          <span className="g2-mcp-tools__label">{t('Exposed Tools:')}</span>
                          <div className="g2-mcp-tools-list">
                            {server.tools.map((tool, idx) => (
                              <div key={idx} className="g2-mcp-tool-row">
                                <Badge size="sm">{tool.name}</Badge>
                                <span className="g2-mcp-tool-description" title={tool.description}>
                                  {tool.description}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      ) : null}
                      {server.enabled !== false ? (
                        <div
                          className="g2-mcp-resources"
                          data-testid={`mcp-resources-${server.id}`}
                        >
                          <Button
                            variant="ghost"
                            size="sm"
                            loading={resourcesLoadingId === server.id}
                            onClick={() => {
                              void (async () => {
                                setResourcesLoadingId(server.id);
                                setResourceError(null);
                                try {
                                  const result = await listMcpResources(server.id);
                                  setResourcesById((current) => ({
                                    ...current,
                                    [server.id]: result.resources,
                                  }));
                                  if (result.count === 0) {
                                    setResourceError(t('This server exposes no resources.'));
                                  }
                                } catch (reason: unknown) {
                                  setResourceError(
                                    reason instanceof Error
                                      ? reason.message
                                      : t('Failed to list resources'),
                                  );
                                } finally {
                                  setResourcesLoadingId(null);
                                }
                              })();
                            }}
                          >
                            {t('Browse resources')}
                          </Button>
                          {(resourcesById[server.id] ?? []).length > 0 ? (
                            <ul className="g2-mcp-resource-list">
                              {(resourcesById[server.id] ?? []).map((resource) => {
                                const pinned = resourcePins.some(
                                  (pin) =>
                                    pin.server_id === server.id && pin.uri === resource.uri,
                                );
                                return (
                                  <li
                                    key={resource.uri}
                                    className="g2-mcp-resource-row"
                                  >
                                    <span className="g2-mcp-resource-name" title={resource.uri}>
                                      {resource.name}
                                    </span>
                                    <Button
                                      variant={pinned ? 'danger-soft' : 'secondary'}
                                      size="sm"
                                      data-testid={`mcp-pin-${server.id}`}
                                      onClick={() => {
                                        void (async () => {
                                          setResourceError(null);
                                          try {
                                            setResourcePins(
                                              pinned
                                                ? await unpinMcpResource(
                                                    server.id,
                                                    resource.uri,
                                                  )
                                                : await pinMcpResource({
                                                    server_id: server.id,
                                                    uri: resource.uri,
                                                    name: resource.name,
                                                    mimeType: resource.mimeType,
                                                  }),
                                            );
                                          } catch (reason: unknown) {
                                            setResourceError(
                                              reason instanceof Error
                                                ? reason.message
                                                : t('Failed to pin resource'),
                                            );
                                          }
                                        })();
                                      }}
                                    >
                                      {pinned ? t('Unpin') : t('Pin for Chat')}
                                    </Button>
                                  </li>
                                );
                              })}
                            </ul>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                    <div className="g2-mcp-server-meta">
                      <div className="g2-mcp-server-status">
                        <div className="g2-mcp-server-status__label">{t('STATUS')}</div>
                        <div className={`g2-mcp-server-state ${serverStateModifier(server.status)}`}>
                          {statusLabel(server.status)}
                        </div>
                        <div className="g2-mcp-server-status__label">{t('TOOLS')}</div>
                        <div className="g2-mcp-server-tools-count">
                          {server.status === 'connected' ? server.toolsCount : '—'}
                        </div>
                        <p className="g2-mcp-heartbeat">{server.lastHeartbeat}</p>
                      </div>
                      <div className="g2-mcp-server-actions">
                        <Button
                          variant="ghost"
                          size="sm"
                          data-testid={`mcp-test-${server.id}`}
                          loading={testingId === server.id}
                          onClick={() => {
                            void (async () => {
                              setTestingId(server.id);
                              try {
                                const result = await testMcpServer(server.id);
                                setProbeById((current) => ({
                                  ...current,
                                  [server.id]: result.ok
                                    ? {
                                        ok: true,
                                        toolsCount: result.toolsCount,
                                        message: t('Connected — {n} tools').replace(
                                          '{n}',
                                          String(result.toolsCount),
                                        ),
                                      }
                                    : {
                                        ok: false,
                                        message:
                                          result.error || t('Connection failed'),
                                      },
                                }));
                                if (result.ok) void refresh();
                              } catch (reason: unknown) {
                                setProbeById((current) => ({
                                  ...current,
                                  [server.id]: {
                                    ok: false,
                                    message:
                                      reason instanceof Error
                                        ? reason.message
                                        : t('Connection failed'),
                                  },
                                }));
                              } finally {
                                setTestingId(null);
                              }
                            })();
                          }}
                        >
                          {t('Test connection')}
                        </Button>
                        {!server.builtin ? (
                          <>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => void handleToggle(server)}
                          >
                            {server.enabled === false ? t('Enable') : t('Disable')}
                          </Button>
                          <Button
                            variant="danger-soft"
                            size="sm"
                            onClick={() => void handleRemove(server.id)}
                          >
                            Remove
                          </Button>
                          </>
                        ) : null}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <Button
              variant="ghost"
              size="sm"
              onClick={() => void refresh()}
              loading={loading}
            >
              Refresh status
            </Button>
          </div>
        ) : null}
    </SettingsPageShell>
  );
};

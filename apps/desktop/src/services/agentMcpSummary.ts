export interface McpStatusServerLike {
  id: string;
  name: string;
  toolsCount?: number;
  enabled?: boolean;
  status?: string;
}

export interface McpBindingSummary {
  serverCount: number;
  approxTools: number;
  names: string[];
  unbound: boolean;
  discoveryMode: boolean;
  offlineServerIds: string[];
}

export const MCP_DISCOVERY_THRESHOLD = 24;

export function buildMcpBindingSummary(
  mcpServerIds: string[] | undefined,
  servers: McpStatusServerLike[],
): McpBindingSummary {
  const wanted = new Set(
    (mcpServerIds ?? []).map((id) => id.trim()).filter(Boolean),
  );
  if (wanted.size === 0) {
    return {
      serverCount: 0,
      approxTools: 0,
      names: [],
      unbound: true,
      discoveryMode: false,
      offlineServerIds: [],
    };
  }
  const active = servers.filter(
    (server) => wanted.has(server.id) && server.enabled !== false,
  );
  const approxTools = active.reduce(
    (total, server) => total + (server.toolsCount ?? 0),
    0,
  );
  const knownById = new Map(servers.map((server) => [server.id, server]));
  const offlineServerIds = [...wanted].filter((id) => {
    const server = knownById.get(id);
    return !server || server.enabled === false || server.status === 'failed';
  });
  return {
    serverCount: wanted.size,
    approxTools,
    names: active.length > 0
      ? active.map((server) => server.name || server.id)
      : [...wanted],
    unbound: false,
    discoveryMode: approxTools > MCP_DISCOVERY_THRESHOLD,
    offlineServerIds,
  };
}

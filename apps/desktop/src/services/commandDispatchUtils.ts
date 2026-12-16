import type {
  DispatchLogEntry,
  DispatchPreviewPayload,
  PendingPtyInject,
  PtyLane,
} from '@yunbao/workstation-shared-types';

export const CLI_DISPLAY: Record<string, string> = {
  'claude-cli': 'Claude Code',
  'opencode-cli': 'OpenCode',
  'mimo-cli': 'Mimo',
  'antigravity-cli': 'Antigravity CLI',
  'codex-cli': 'Codex CLI',
  'aider-cli': 'Aider CLI',
  'codebuddy-cli': 'CodeBuddy CLI',
  'cursor-cli': 'Cursor',
  'rivet-cli': 'Rivet CLI',
  'ollama-cli': 'Ollama',
  'zcode-cli': 'ZCode',
  'qoder-cli': 'Qoder',
  'comate-cli': 'Baidu Comate',
  'devin-cli': 'Devin',
  'copilot-cli': 'GitHub Copilot',
  'trae-cli': 'Trae',
  'grok-cli': 'Grok',
};

export function formatInputMention(label: string): string {
  return `@${label} `;
}

/** Exit an unsent workflow without deleting manually written body or references. */
export function removeLeadingInputMention(text: string, label: string): string {
  const prefix = formatInputMention(label);
  return text.startsWith(prefix) ? text.slice(prefix.length) : text;
}

/** Selecting a route must not replace a draft, or move a slash command off line one. */
export function switchInputAgent(text: string, previous: string, next: string): string {
  if (!text) return formatInputMention(next);
  const body = previous ? removeLeadingInputMention(text, previous) : text;
  return body === text ? text : formatInputMention(next) + body;
}

const LAST_CLI_AGENT_STORAGE_KEY = 'clutch.last_cli_agent_id';

export function saveLastCliAgentId(agentId: string): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(LAST_CLI_AGENT_STORAGE_KEY, agentId);
}

export type MentionableAgent = {
  id: string;
  name: string;
  dispatchTarget?: string;
};

function mentionBoundary(rest: string, labelLength: number): boolean {
  const next = rest[labelLength];
  return next === undefined || next === ' ' || next === '\n';
}

/** Resolve configured agent when preview target is a canonical dispatch label (e.g. OpenCode). */
export function resolveAgentFromDispatchTarget(
  target: string,
  agents: MentionableAgent[],
): { agentId: string; name: string } | null {
  const needle = (target ?? '').trim().toLowerCase();
  if (!needle || agents.length === 0) return null;

  const byName = agents.filter((agent) => agent.name.trim().toLowerCase() === needle);
  if (byName.length === 1) {
    return { agentId: byName[0].id, name: byName[0].name.trim() };
  }

  const byTarget = agents.filter(
    (agent) => agent.dispatchTarget?.trim().toLowerCase() === needle,
  );
  if (byTarget.length === 1) {
    return { agentId: byTarget[0].id, name: byTarget[0].name.trim() };
  }

  return null;
}

/** Resolve dispatch target agent from @-mention, footer selection, or canonical target. */
export function resolveDispatchTargetAgent(
  text: string,
  previewTarget: string,
  agents: MentionableAgent[],
  selectedAgentId?: string | null,
): { agentId: string; name: string } | null {
  const trimmedText = text.trim();
  const previewLabel = (previewTarget ?? '').trim();
  const isGraphHandoff = /\bfrom\s+@/i.test(trimmedText);

  // Graph handoff: @Target from @Source — target is always previewTarget, not the last @ in text.
  if (isGraphHandoff && previewLabel) {
    const fromPreview = resolveAgentFromDispatchTarget(previewTarget, agents);
    if (fromPreview) return fromPreview;
    return { agentId: selectedAgentId?.trim() || '', name: previewLabel };
  }

  const selectedId = selectedAgentId?.trim();
  const previewNeedle = previewLabel.toLowerCase();
  if (selectedId && previewNeedle) {
    const selected = agents.find((agent) => agent.id === selectedId);
    const ambiguousTarget = agents.filter(
      (agent) => agent.dispatchTarget?.trim().toLowerCase() === previewNeedle,
    );
    if (
      selected?.name?.trim()
      && ambiguousTarget.length > 1
      && trimmedText.toLowerCase().includes(`@${previewNeedle}`)
    ) {
      return { agentId: selected.id, name: selected.name.trim() };
    }
  }

  const fromPreview = resolveAgentFromDispatchTarget(previewTarget, agents);
  if (fromPreview) return fromPreview;

  const fromInput = parseInputAgentMention(text, agents);
  if (fromInput) return fromInput;

  if (selectedId) {
    const selected = agents.find((agent) => agent.id === selectedId);
    if (selected?.name?.trim()) {
      return { agentId: selected.id, name: selected.name.trim() };
    }
  }

  return null;
}

/** Match a completed @agent mention in input text (longest label wins). */
export function parseInputAgentMention(
  text: string,
  agents: MentionableAgent[],
): { agentId: string; name: string } | null {
  if (!text.includes('@') || agents.length === 0) return null;

  const sortedByName = [...agents].sort((a, b) => b.name.length - a.name.length);
  const sortedTargets = [...new Set(
    agents
      .map((agent) => agent.dispatchTarget?.trim())
      .filter((target): target is string => Boolean(target)),
  )].sort((a, b) => b.length - a.length);
  let best: { agentId: string; name: string; index: number } | null = null;

  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== '@') continue;
    if (i > 0 && text[i - 1] !== ' ' && text[i - 1] !== '\n') continue;

    const rest = text.slice(i + 1);
    let matched: { agentId: string; name: string } | null = null;

    for (const agent of sortedByName) {
      const name = agent.name.trim();
      if (!name || !rest.toLowerCase().startsWith(name.toLowerCase())) continue;
      if (!mentionBoundary(rest, name.length)) continue;
      matched = { agentId: agent.id, name };
      break;
    }

    if (!matched) {
      for (const target of sortedTargets) {
        if (!rest.toLowerCase().startsWith(target.toLowerCase())) continue;
        if (!mentionBoundary(rest, target.length)) continue;
        const candidates = agents.filter(
          (agent) => agent.dispatchTarget?.trim().toLowerCase() === target.toLowerCase(),
        );
        if (candidates.length !== 1) continue;
        matched = { agentId: candidates[0].id, name: candidates[0].name.trim() };
        break;
      }
    }

    if (matched && (!best || i >= best.index)) {
      best = { ...matched, index: i };
    }
  }

  return best ? { agentId: best.agentId, name: best.name } : null;
}

export function findLaneForDispatchSource(
  lanes: readonly PtyLane[],
  sourceLabel: string,
): PtyLane | null {
  const needle = sourceLabel.trim();
  if (!needle || needle === '工作区') return null;

  const byConfiguredName = lanes.filter(
    (lane) =>
      lane.configured_agent_name?.trim().toLowerCase() === needle.toLowerCase()
      && lane.status !== 'queued',
  );
  if (byConfiguredName.length === 1) return byConfiguredName[0];
  if (byConfiguredName.length > 1) {
    return byConfiguredName.find((lane) => !lane.collapsed) ?? byConfiguredName[0];
  }

  const agentType = resolveAgentTypeFromDispatchTarget(needle);
  if (!agentType) return null;
  const candidates = lanes.filter((lane) => lane.agent_type === agentType && lane.status !== 'queued');
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];
  const byName = candidates.find(
    (lane) => lane.configured_agent_name?.trim().toLowerCase() === needle.toLowerCase(),
  );
  if (byName) return byName;
  return candidates.find((lane) => !lane.collapsed) ?? candidates[0];
}

/** Resolve the target lane for a dispatch log entry (Overview pending state, focus). */
export function findLaneForDispatchTarget(
  lanes: readonly PtyLane[],
  targetLabel: string,
  laneSessions?: DispatchLogEntry['lane_sessions'],
): PtyLane | null {
  if (laneSessions?.length) {
    const targetSession = laneSessions[laneSessions.length - 1];
    const byId = lanes.find((lane) => lane.lane_id === targetSession.lane_id);
    if (byId) return byId;
  }
  return findLaneForDispatchSource(lanes, targetLabel);
}

/** True while the dispatch target lane is spawning or awaiting PTY prompt inject. */
export function isDispatchEntryTargetPending(
  entry: DispatchLogEntry,
  lanes: readonly PtyLane[],
  pendingInject: { lane_id: string } | null | undefined,
  getLanePtyStatus: (laneId: string) => string,
): boolean {
  if (entry.step_status) return entry.step_status !== 'done' && entry.step_status !== 'cancelled';
  const lane = findLaneForDispatchTarget(lanes, entry.target, entry.lane_sessions);
  if (!lane) return true;
  if (lane.status === 'queued') return true;
  if (pendingInject?.lane_id === lane.lane_id) return true;
  const ptyStatus = getLanePtyStatus(lane.lane_id);
  // Lane `booting` is set on spawn and not always flipped to `running`; PTY status is authoritative.
  if (!ptyStatus || (ptyStatus !== 'ready' && ptyStatus !== 'detached')) return true;
  return false;
}

export function shouldWaitForHandoffSummary(
  pending: PendingPtyInject | null | undefined,
  entries: readonly DispatchLogEntry[],
): boolean {
  const handoffPath = pending?.handoff_path?.trim();
  if (!handoffPath) return false;
  const entry = entries.find((item) => item.handoff_path === handoffPath);
  return entry?.step_status === 'generating_handoff';
}

export function collectHandoffLaneTranscripts(
  sources: string[],
  lanes: readonly PtyLane[],
  getTranscript: (laneId: string) => string,
  targetAgent?: string,
): Array<{ lane_id: string; agent: string; transcript: string }> {
  const out: Array<{ lane_id: string; agent: string; transcript: string }> = [];
  const seen = new Set<string>();
  const targetType = targetAgent ? resolveAgentTypeFromDispatchTarget(targetAgent) : null;

  const pushLane = (lane: PtyLane, agentLabel: string) => {
    if (!lane || seen.has(lane.lane_id)) return;
    if (targetType && lane.agent_type === targetType) return;
    seen.add(lane.lane_id);
    const transcript = getTranscript(lane.lane_id).trim();
    if (transcript) {
      out.push({ lane_id: lane.lane_id, agent: agentLabel, transcript });
    }
  };

  for (const src of sources) {
    const lane = findLaneForDispatchSource(lanes, src);
    if (lane) pushLane(lane, src);
  }

  if (out.length === 0) {
    for (const lane of lanes) {
      if (lane.status === 'queued') continue;
      const label = lane.configured_agent_name?.trim()
        || CLI_DISPLAY[lane.agent_type]
        || lane.agent_type;
      pushLane(lane, label);
    }
  }

  return out;
}

/** Synthetic lane shown before the first dispatch when input already @-mentions an agent. */
export function buildPreviewPtyLane(agentType: string, sessionRunId: string): PtyLane {
  return {
    lane_id: 'lane_primary',
    agent_type: agentType,
    label: '',
    status: 'running',
    focused: true,
    collapsed: false,
    run_id: sessionRunId,
  };
}

/** True when orchestrator input is empty or only an @Agent prefix with no task text. */
export function orchestratorInputHasUserTask(
  text: string,
  agents: MentionableAgent[],
): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const mention = parseInputAgentMention(trimmed, agents);
  if (!mention) return true;
  const agent = agents.find((item) => item.id === mention.agentId);
  const labels = [mention.name, agent?.dispatchTarget?.trim()].filter(
    (label): label is string => Boolean(label?.trim()),
  );
  for (const label of labels) {
    const token = `@${label}`;
    const mentionStart = trimmed.toLowerCase().indexOf(token.toLowerCase());
    if (mentionStart < 0) continue;
    const afterMention = trimmed.slice(mentionStart + token.length).trim();
    return afterMention.length > 0;
  }
  return true;
}

export function isHandoffDispatchEntry(entry: {
  dispatch_mode?: string;
  handoff_file?: string;
  handoff_path?: string;
}): boolean {
  if (entry.dispatch_mode === 'switch') return false;
  if (entry.dispatch_mode === 'handoff') return true;
  return Boolean(entry.handoff_file?.trim() && entry.handoff_path?.trim());
}

export const OPTIMISTIC_DISPATCH_ID_PREFIX = 'dispatch_opt_';

export function buildOptimisticDispatchEntry(params: {
  prompt: string;
  preview: DispatchPreviewPayload;
  activeSources: string[];
  targetLabel: string;
}): DispatchLogEntry {
  const { prompt, preview, activeSources, targetLabel } = params;
  const isHandoff = preview.dispatch_mode === 'handoff';
  const sources = activeSources.length > 0 ? activeSources : preview.sources;
  const sourcesLabel = isHandoff
    ? (sources.join(' + ') || '工作区')
    : 'User';

  return {
    id: `${OPTIMISTIC_DISPATCH_ID_PREFIX}${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    time: new Date().toISOString(),
    sources_label: sourcesLabel,
    target: targetLabel,
    prompt,
    handoff_file: isHandoff ? (preview.handoff_file ?? '') : '',
    handoff_path: isHandoff ? (preview.handoff_path ?? '') : '',
    input_mode: preview.input_mode,
    dispatch_mode: preview.dispatch_mode ?? (isHandoff ? 'handoff' : 'switch'),
    step_status: isHandoff ? 'generating_handoff' : 'opening_terminal',
    file_refs: preview.file_refs,
  };
}

/** Reconcile server dispatch_log patches with client optimistic rows. */
export function mergeDispatchLogs(
  current: DispatchLogEntry[],
  incoming: DispatchLogEntry[],
): DispatchLogEntry[] {
  if (incoming.length === 0) return current;

  const optimistic = current.filter((entry) => entry.id.startsWith(OPTIMISTIC_DISPATCH_ID_PREFIX));
  if (optimistic.length === 0) return incoming;

  const stillOptimistic = optimistic.filter(
    (opt) => !incoming.some(
      (inc) => inc.prompt === opt.prompt
        && inc.target === opt.target
        && !inc.id.startsWith(OPTIMISTIC_DISPATCH_ID_PREFIX),
    ),
  );

  if (incoming.length >= current.length) {
    const tail = stillOptimistic.filter(
      (opt) => !incoming.some((inc) => inc.id === opt.id),
    );
    return tail.length > 0 ? [...incoming, ...tail] : incoming;
  }

  if (incoming.length < current.length) {
    return current;
  }

  return incoming;
}

/** Fill Orchestrator Bar with graph handoff syntax referencing the .md handoff file. */
export function buildHandoffSendToBarText(params: {
  target: string;
  sourcesLabel: string;
  handoffFile: string;
  inputMode?: 'natural' | 'graph';
  fallbackPrompt?: string;
}): string {
  const handoffFile = params.handoffFile.trim();
  if (!handoffFile) {
    return params.fallbackPrompt?.trim() ?? '';
  }

  const target = params.target.trim();
  const sources = params.sourcesLabel
    .split(' + ')
    .map((label) => label.trim())
    .filter((label) => label && label !== 'User' && label !== '工作区');

  if (sources.length > 0) {
    const sourceMentions = sources.map((label) => `@${label}`).join(' ');
    return `@${target} from ${sourceMentions} @${handoffFile}`;
  }

  return `@${target} @${handoffFile}`;
}

export function buildHandoffSendToBarTextFromEntry(entry: DispatchLogEntry): string {
  return buildHandoffSendToBarText({
    target: entry.target,
    sourcesLabel: entry.sources_label,
    handoffFile: entry.handoff_file,
    inputMode: entry.input_mode,
    fallbackPrompt: entry.prompt,
  });
}

/** One visible lane per lane_id (session may have multiple agents / lanes). */
export function uniqueLanesByLaneId(lanes: PtyLane[]): PtyLane[] {
  const seen = new Set<string>();
  return lanes.filter((lane) => {
    if (seen.has(lane.lane_id)) return false;
    seen.add(lane.lane_id);
    return true;
  });
}

/** @deprecated Prefer uniqueLanesByLaneId for multi-lane handoff sessions. */
export function dedupeLanesByAgentType(lanes: PtyLane[]): PtyLane[] {
  const score = (lane: PtyLane): number =>
    (lane.focused ? 8 : 0)
    + (lane.status === 'booting' || lane.status === 'running' ? 4 : 0)
    + (lane.status === 'completed' ? 1 : 0);

  const byAgent = new Map<string, PtyLane>();
  for (const lane of lanes) {
    const key = lane.agent_type;
    const prev = byAgent.get(key);
    if (!prev || score(lane) >= score(prev)) {
      byAgent.set(key, lane);
    }
  }
  return Array.from(byAgent.values());
}

export function laneStatusSummary(lanes: PtyLane[]): string {
  const running = lanes.filter((l) => l.status === 'running' || l.status === 'booting').length;
  const completed = lanes.filter((l) => l.status === 'completed').length;
  const queued = lanes.filter((l) => l.status === 'queued').length;
  const parts = [`${lanes.length} lane${lanes.length === 1 ? '' : 's'}`];
  if (running) parts.push(`${running} running`);
  if (completed) parts.push(`${completed} completed`);
  if (queued) parts.push(`${queued} queued`);
  return parts.join(' · ');
}

export function normalizeOrchestratorDispatchText(
  text: string,
  agents: Array<{ name: string; dispatchTarget: string }>,
): string {
  if (!text.includes('@') || agents.length === 0) return text;

  let normalized = text;
  const sorted = [...agents].sort((a, b) => b.name.length - a.name.length);
  for (const agent of sorted) {
    const name = agent.name.trim();
    const target = agent.dispatchTarget.trim();
    if (!name || !target || name.toLowerCase() === target.toLowerCase()) continue;
    const pattern = new RegExp(`@${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$|[，,：:])`, 'gi');
    normalized = normalized.replace(pattern, `@${target}`);
  }
  return normalized;
}

export function resolveAgentTypeFromDispatchTarget(target: string): string | null {
  const needle = target.trim().toLowerCase();
  if (!needle) return null;
  for (const [agentType, display] of Object.entries(CLI_DISPLAY)) {
    if (display.toLowerCase() === needle) return agentType;
  }
  return null;
}

export function findLaneIdForAgentType(lanes: PtyLane[], agentType: string): string | null {
  const match = lanes.find(
    (lane) => lane.agent_type === agentType && lane.status !== 'completed',
  );
  return match?.lane_id ?? null;
}

/** PTY inject warmup before typing into embedded CLI TUIs (ms). */
export function resolvePtyInjectWarmupMs(
  agentType: string,
  options?: { isHandoff?: boolean; attempt?: number },
): number {
  const attempt = options?.attempt ?? 0;
  const isHandoff = options?.isHandoff ?? false;
  const isOpenCode = agentType === 'opencode-cli';
  const isOllama = agentType === 'ollama-cli';
  const isAgy = agentType === 'antigravity-cli';

  if (isHandoff) {
    if (attempt === 0) {
      if (isOpenCode) return 3200;
      if (isOllama) return 4500;
      if (isAgy) return 3800;
      return 2800;
    }
    if (isOpenCode) return 1400;
    if (isOllama) return 2200;
    if (isAgy) return 1600;
    return 900;
  }

  if (attempt === 0) {
    if (isOpenCode) return 2800;
    if (isOllama) return 3500;
    if (isAgy) return 3200;
    return 1500;
  }
  if (isOpenCode) return 1200;
  if (isOllama) return 1800;
  if (isAgy) return 1200;
  return 600;
}

/** True when embedded CLI TUI has finished booting and accepts input. */
export function isPtyOutputReadyForInject(agentType: string, transcript: string): boolean {
  const text = transcript;
  switch (agentType) {
    case 'antigravity-cli':
      return /for shortcuts/i.test(text);
    case 'ollama-cli':
      return />>>|Send a message|Type your message/i.test(text) || text.trim().length >= 120;
    case 'opencode-cli':
    case 'mimo-cli':
      return />>>|Type a message|ctrl\+c|输入消息|ctrl\+p/i.test(text);
    case 'claude-cli':
    case 'codex-cli':
    case 'codebuddy-cli':
      return />\s*(write tests for|ask a question|for shortcuts)/i.test(text);
    default:
      return text.trim().length >= 24;
  }
}

export async function waitForPtyOutputReadyForInject(
  laneId: string,
  agentType: string,
  getTranscript: (laneId: string) => string,
  timeoutMs = 30_000,
): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (isPtyOutputReadyForInject(agentType, getTranscript(laneId))) return true;
    await new Promise((resolve) => window.setTimeout(resolve, 200));
  }
  return isPtyOutputReadyForInject(agentType, getTranscript(laneId));
}

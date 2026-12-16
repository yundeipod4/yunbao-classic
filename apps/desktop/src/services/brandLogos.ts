/** Identity marks for tools and agent engines — single resolver for Agent, Tool, Flow, Chat. */

import type { Agent } from '../types';
import { agentTypeFromAgent, isClutchAgentType, CLUTCH_AGENT_TYPE, type AgentTypeId } from './agentTypes';

import { yunbaoMarkUrl } from '../assets/brand';
export { yunbaoMarkUrl };
// Two letters keep the same meaning at 16px in chat, workflows and settings.
// Only these literal labels can enter the inline image. Custom avatars stay separate.
function monogram(letters: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
    <rect x=".5" y=".5" width="31" height="31" rx="8" fill="#f3f5fa" stroke="#d7dbe6"/>
    <text x="16" y="21.5" text-anchor="middle" fill="#292b33" font-family="Helvetica,Arial,sans-serif" font-weight="600" font-size="15" letter-spacing="-.5">${letters}</text>
  </svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const BRAND_LOGO_SRC = {
  'claude-cli': monogram('Cl'),
  'antigravity-cli': monogram('Ag'),
  'codex-cli': monogram('Cx'),
  'ollama-cli': monogram('Ol'),
  'aider-cli': monogram('Ai'),
  'code-cli': monogram('VS'),
  'opencode-cli': monogram('Oc'),
  'mimo-cli': monogram('Mi'),
  'codebuddy-cli': monogram('Cb'),
  'cursor-cli': monogram('Cu'),
  'rivet-cli': monogram('Ri'),
  'zcode-cli': monogram('Zc'),
  'qoder-cli': monogram('Qo'),
  'comate-cli': monogram('Cm'),
  'devin-cli': monogram('Dv'),
  'copilot-cli': monogram('Cp'),
  'trae-cli': monogram('Tr'),
};

export type BrandLogoKey = keyof typeof BRAND_LOGO_SRC;

const ALIAS_TO_KEY: Record<string, BrandLogoKey> = {
  'claude-cli': 'claude-cli',
  'claude cli': 'claude-cli',
  'claude code cli': 'claude-cli',
  'claude code (local cli)': 'claude-cli',
  'antigravity-cli': 'antigravity-cli',
  'antigravity cli': 'antigravity-cli',
  'agy-cli': 'antigravity-cli',
  agy: 'antigravity-cli',
  'codex-cli': 'codex-cli',
  codex: 'codex-cli',
  'codex cli': 'codex-cli',
  'openai codex cli': 'codex-cli',
  'ollama-cli': 'ollama-cli',
  ollama: 'ollama-cli',
  'aider-cli': 'aider-cli',
  aider: 'aider-cli',
  'code-cli': 'code-cli',
  code: 'code-cli',
  'vs code cli': 'code-cli',
  'opencode-cli': 'opencode-cli',
  opencode: 'opencode-cli',
  'open code cli': 'opencode-cli',
  'mimo-cli': 'mimo-cli',
  mimo: 'mimo-cli',
  'mimo code cli': 'mimo-cli',
  mimocode: 'mimo-cli',
  'codebuddy-cli': 'codebuddy-cli',
  codebuddy: 'codebuddy-cli',
  'codebuddy cli': 'codebuddy-cli',
  cbc: 'codebuddy-cli',
  'cursor-cli': 'cursor-cli',
  'cursor agent cli': 'cursor-cli',
  'cursor-agent': 'cursor-cli',
  'rivet-cli': 'rivet-cli',
  rivet: 'rivet-cli',
  'rivet cli': 'rivet-cli',
  tianshu: 'rivet-cli',
  't9-cli': 'rivet-cli',
  'zcode-cli': 'zcode-cli',
  zcode: 'zcode-cli',
  'zcode cli': 'zcode-cli',
  'z.ai zcode': 'zcode-cli',
  'z.ai zcode cli': 'zcode-cli',
  'qoder-cli': 'qoder-cli',
  qoder: 'qoder-cli',
  'qoder cli': 'qoder-cli',
  qodercli: 'qoder-cli',
  'comate-cli': 'comate-cli',
  comate: 'comate-cli',
  'comate cli': 'comate-cli',
  'baidu comate': 'comate-cli',
  'devin-cli': 'devin-cli',
  devin: 'devin-cli',
  'devin cli': 'devin-cli',
  'copilot-cli': 'copilot-cli',
  copilot: 'copilot-cli',
  'copilot cli': 'copilot-cli',
  'github copilot cli': 'copilot-cli',
  'trae-cli': 'trae-cli',
  trae: 'trae-cli',
  traecli: 'trae-cli',
  'trae cli': 'trae-cli',
  'trae-agent': 'trae-cli',
};

export function normalizeBrandLogoKey(
  raw: string | null | undefined,
): BrandLogoKey | null {
  const key = (raw ?? '').trim().toLowerCase();
  if (!key) return null;
  return Object.hasOwn(ALIAS_TO_KEY, key) ? ALIAS_TO_KEY[key] : null;
}

export function brandLogoSrcForKey(key: BrandLogoKey | null | undefined): string | undefined {
  return key && Object.hasOwn(BRAND_LOGO_SRC, key) ? BRAND_LOGO_SRC[key] : undefined;
}

export function resolveBrandLogoSrc(params: {
  toolId?: string | null;
  agentType?: AgentTypeId | string | null;
  aiTool?: string | null;
  runtimeEngine?: string | null;
  agent?: Pick<Agent, 'agentType' | 'aiEngine'> | null;
}): string | undefined {
  if (params.agent && isClutchAgentType(params.agent)) {
    return yunbaoMarkUrl;
  }
  if (params.agentType?.trim() === CLUTCH_AGENT_TYPE) {
    return yunbaoMarkUrl;
  }
  const candidates = [
    params.toolId,
    params.aiTool,
    params.agentType,
    params.agent ? agentTypeFromAgent(params.agent) : null,
    params.runtimeEngine,
  ];
  for (const candidate of candidates) {
    const key = normalizeBrandLogoKey(candidate);
    const src = brandLogoSrcForKey(key);
    if (src) return src;
  }
  return undefined;
}

export function resolveAgentBrandLogo(agent: Pick<Agent, 'agentType' | 'aiEngine'> | null | undefined): string | undefined {
  return resolveBrandLogoSrc({ agent });
}

/** Agent avatar for pickers and chat: custom avatar URL, then known CLI brand logo. */
export function resolveAgentPickerLogo(
  agent: Pick<Agent, 'avatar' | 'agentType' | 'aiEngine'> | null | undefined,
): string | undefined {
  const custom = agent?.avatar?.trim();
  if (custom) return custom;
  return resolveAgentBrandLogo(agent);
}

export function resolveToolBrandLogo(toolId: string | null | undefined): string | undefined {
  return resolveBrandLogoSrc({ toolId });
}

export function resolveWorkflowToolBrandLogo(aiTool: string | null | undefined): string | undefined {
  return resolveBrandLogoSrc({ aiTool });
}

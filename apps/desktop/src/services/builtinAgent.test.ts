import { describe, expect, it } from 'vitest';

import { getBuiltinAgent, mergeAgentsWithBuiltin, normalizeAgentDisplayName } from './builtinAgent';

it('keeps additional built-in experts independent without consuming the default overrides', () => {
  const expert = { ...getBuiltinAgent(), id: 'yunbao-builtin-ctyun-research', name: '云宝天翼云科研助手专家',
    profileKind: 'expert' as const, markdownDoc: 'Scientific judgement', skills: ['yunbao-builtin/ctyun-research'] };
  const configured = { ...getBuiltinAgent(), skills: ['my/method'], mcpServerIds: ['existing'] };
  expect(mergeAgentsWithBuiltin([expert, configured])).toEqual([configured, expert]);
  expect(mergeAgentsWithBuiltin([expert])).toEqual([getBuiltinAgent(), expert]);
});

describe('normalizeAgentDisplayName', () => {
  it('renders persisted legacy builtin labels as Yunbao', () => {
    expect(normalizeAgentDisplayName('Clutch Agent')).toBe('云宝助手');
    expect(normalizeAgentDisplayName('  Clutch Agent  ')).toBe('云宝助手');
  });

  it('does not rename user-created agents', () => {
    expect(normalizeAgentDisplayName('Clutch Agent Reviewer')).toBe('Clutch Agent Reviewer');
    expect(normalizeAgentDisplayName('Claude Code CLI')).toBe('Claude Code CLI');
  });
});

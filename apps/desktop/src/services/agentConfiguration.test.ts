import { describe, expect, it } from 'vitest';
import { resolvePersistedAgentBindings } from './agentConfiguration';

describe('Agent Manager bindings', () => {
  it('persists Skills and MCP bindings for full-capability agents', () => {
    expect(
      resolvePersistedAgentBindings(
        'full',
        ['skills/review'],
        ['local-fs', 'server-1'],
      ),
    ).toEqual({
      skills: ['skills/review'],
      mcpServerIds: ['local-fs', 'server-1'],
    });
  });

  it('does not attach workstation-owned bindings to native CLI agents', () => {
    expect(
      resolvePersistedAgentBindings('native', ['skills/review'], ['server-1']),
    ).toEqual({ skills: [], mcpServerIds: [] });
  });
});

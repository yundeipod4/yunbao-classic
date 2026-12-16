import { describe, expect, it } from 'vitest';
import { buildMcpBindingSummary } from './agentMcpSummary';

describe('buildMcpBindingSummary', () => {
  it('distinguishes an unbound agent from a bound server that is temporarily offline', () => {
    expect(buildMcpBindingSummary([], [])).toMatchObject({
      serverCount: 0,
      unbound: true,
      discoveryMode: false,
    });
    expect(buildMcpBindingSummary(['filesystem'], [])).toMatchObject({
      serverCount: 1,
      names: ['filesystem'],
      unbound: false,
    });
  });

  it('summarizes enabled bound servers and their tool counts', () => {
    expect(buildMcpBindingSummary(['a', 'b'], [
      { id: 'a', name: 'Files', enabled: true, toolsCount: 4 },
      { id: 'b', name: 'Disabled', enabled: false, toolsCount: 99 },
    ])).toEqual({
      serverCount: 2,
      approxTools: 4,
      names: ['Files'],
      unbound: false,
      discoveryMode: false,
      offlineServerIds: ['b'],
    });
  });

  it('surfaces runtime discovery mode for large bound catalogs', () => {
    expect(buildMcpBindingSummary(['large'], [
      { id: 'large', name: 'Large Hub', toolsCount: 25, enabled: true },
    ])).toMatchObject({
      approxTools: 25,
      discoveryMode: true,
      offlineServerIds: [],
    });
  });
});

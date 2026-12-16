import { describe, expect, it } from 'vitest';

import { createSessionRefreshGate, reconcileSessionSnapshot } from './sessionRefreshGate';
import type { SessionRecord } from './runApi';

const session: SessionRecord = {
  run_id: 'run_a', workflow_id: '', status: 'completed',
  started_at: '2026-10-20T10:00:00Z', title: 'A',
};

describe('reconcileSessionSnapshot', () => {
  it('retains identical poll references, including nested runtime identity', () => {
    const previous = [{ ...session, runtime_ref: {
      runtime: 'pragma' as const, missionId: 'mission_a', workspacePath: '/project',
    } }];
    expect(reconcileSessionSnapshot(previous, structuredClone(previous))).toBe(previous);
  });

  it.each([
    { ended_at: '2026-10-21T10:00:00Z' },
    { workspace_name: 'Renamed project' },
    { last_prompt: 'New query' },
    { branch_of: 'run_parent' },
    { conversation_scope: 'note_companion' as const },
    { chain_id: 'chain_a', segment: 2 },
    { runtime_ref: { runtime: 'pragma' as const, missionId: 'mission_a', workspacePath: '/project' } },
  ])('preserves updated metadata: %j', (change) => {
    const previous = [{ ...session }];
    const incoming = [{ ...session, ...change }];
    expect(reconcileSessionSnapshot(previous, incoming)).toBe(incoming);
  });

  it('preserves deletions and the server order', () => {
    const previous = [{ ...session, ended_at: 'old' }, { ...session, run_id: 'run_b' }];
    const removed = [{ ...session }, previous[1]];
    expect(reconcileSessionSnapshot(previous, removed)).toBe(removed);
    const reordered = [previous[1], previous[0]];
    expect(reconcileSessionSnapshot(previous, reordered)).toBe(reordered);
  });

  it('does not restore a stale response after a newer metadata change', () => {
    const gate = createSessionRefreshGate();
    const oldRequest = gate.start();
    const newRequest = gate.start();
    let current = [session];
    const updated = [{ ...session, branch_of: 'parent' }];
    if (gate.isCurrent(newRequest)) current = reconcileSessionSnapshot(current, updated);
    if (gate.isCurrent(oldRequest)) current = reconcileSessionSnapshot(current, [session]);
    expect(current).toBe(updated);
  });
});

describe('createSessionRefreshGate', () => {
  it('rejects a late response from an older refresh', () => {
    const gate = createSessionRefreshGate();
    const firstRequest = gate.start();
    const latestRequest = gate.start();

    expect(gate.isCurrent(firstRequest)).toBe(false);
    expect(gate.isCurrent(latestRequest)).toBe(true);
  });
});

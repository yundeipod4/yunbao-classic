import { describe, expect, it } from 'vitest';

import {
  computeNebula,
  type NebulaInputLink,
  type NebulaRow,
} from './graphLayout';

const NOW = Date.now() / 1000;

function row(id: string, keywords: string[] = []): NebulaRow {
  return {
    id,
    title: id,
    preview: id,
    mode: 'chat',
    updatedAt: NOW,
    messageCount: 2,
    openCount: 0,
    keywords,
    starred: false,
  };
}

describe('computeNebula canonical links', () => {
  it('preserves backend edge kinds and ignores dangling endpoints', () => {
    const rows = [row('a'), row('b'), row('c'), row('d')];
    const links: NebulaInputLink[] = [
      { from: 'a', to: 'b', kind: 'topic', weight: 4 },
      { from: 'b', to: 'c', kind: 'handoff', weight: 1 },
      { from: 'a', to: 'c', kind: 'branch', weight: 1 },
      { from: 'c', to: 'd', kind: 'reference', weight: 2 },
      { from: 'missing', to: 'a', kind: 'reference', weight: 1 },
    ];

    const layout = computeNebula(rows, 900, 640, undefined, links);

    expect(layout.links.map((link) => ({
      from: layout.dots[link.a].id,
      to: layout.dots[link.b].id,
      kind: link.kind,
      weight: link.w,
    }))).toEqual(links.slice(0, 4));
  });

  it('uses only topic edges for communities and never re-derives links from keywords', () => {
    const rows = [
      row('a', ['shared', 'topic']),
      row('b', ['shared', 'topic']),
      row('c', ['shared', 'topic']),
    ];
    const links: NebulaInputLink[] = [
      { from: 'a', to: 'b', kind: 'topic', weight: 3 },
      { from: 'b', to: 'c', kind: 'handoff', weight: 1 },
    ];

    const canonical = computeNebula(rows, 900, 640, undefined, links);
    expect(canonical.dots[0].clusterIdx).toBe(canonical.dots[1].clusterIdx);
    expect(canonical.dots[2].clusterIdx).not.toBe(canonical.dots[1].clusterIdx);

    const withoutEdges = computeNebula(rows, 900, 640);
    expect(withoutEdges.links).toEqual([]);
    expect(new Set(withoutEdges.dots.map((dot) => dot.clusterIdx)).size).toBe(3);
  });
});

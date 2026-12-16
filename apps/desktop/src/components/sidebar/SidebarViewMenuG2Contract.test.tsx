import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  DIRECT_DIST_ICON_REGISTRY,
  G2_ICON_BODIES,
} from '../ui/G2IconGlyph';
import { sortSidebarWorkspaces } from './SidebarViewMenu';

const menu = readFileSync(new URL('./SidebarViewMenu.tsx', import.meta.url), 'utf8');
const sidebar = readFileSync(new URL('../../sidebar.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../styles/chatTokens.css', import.meta.url), 'utf8');

describe('active direct-dist Sidebar view/sort owner', () => {
  it('uses the active run status and keeps waiting/failure distinct from a stale running row', () => {
    expect(sidebar).toContain('const status = isActiveSession ? runStatus : session.status');
    expect(sidebar).toContain('data-session-status={status}');
    expect(sidebar).toContain("status === 'awaiting_human'");
    expect(sidebar).toContain('className="yunbao-g2-sidebar-session-awaiting"');
    expect(sidebar).toContain('className="yunbao-g2-sidebar-session-failed"');
  });
  const workspaces = [
    { id: 'w1', name: 'One', workspace_path: '/one' },
    { id: 'w2', name: 'Two', workspace_path: '/two' },
    { id: 'w3', name: 'Three', workspace_path: '/three' },
  ];

  it('keeps manual order stable and recent order derived from session activity', () => {
    const activity = new Map([
      ['w1', '2026-08-28T00:00:00Z'],
      ['w2', '2026-08-30T00:00:00Z'],
      ['w3', '2026-08-29T00:00:00Z'],
    ]);
    expect(sortSidebarWorkspaces(workspaces, activity, 'manual').map((item) => item.id))
      .toEqual(['w1', 'w2', 'w3']);
    expect(sortSidebarWorkspaces(workspaces, activity, 'recent').map((item) => item.id))
      .toEqual(['w2', 'w3', 'w1']);
  });

  it('ports the exact G2 menu structure and one shared Menu owner', () => {
    expect(menu).toContain("from '../ui/G2Menu'");
    expect(menu).toContain('<G2Menu');
    expect(menu.match(/<G2MenuItem\b/gu)?.length ?? 0).toBeGreaterThanOrEqual(4);
    for (const icon of ['list', 'folder-tree', 'grip', 'clock', 'check', 'sliders']) {
      expect(menu).toContain(`name="${icon}"`);
    }
    expect(menu).toContain('name="view-switch" size={16}');
    expect(menu).not.toContain('name="setting" size={13}');
    expect(menu).toContain("onViewModeChange('flat')");
    expect(menu).toContain("onViewModeChange('grouped')");
    expect(menu).toContain("onSortModeChange('manual')");
    expect(menu).toContain("onSortModeChange('recent')");
  });

  it('uses one licensed library for shared and local grouping controls', () => {
    for (const name of ['list', 'sliders', 'view-switch', 'folder-tree'] as const) {
      expect(DIRECT_DIST_ICON_REGISTRY[name]).toMatchObject({
        componentName: `kimi-${name}`,
        viewBox: '0 0 24 24',
      });
      expect(G2_ICON_BODIES[name].length).toBeGreaterThan(0);
      expect(DIRECT_DIST_ICON_REGISTRY[name].sha256).toHaveLength(64);
    }
    expect(DIRECT_DIST_ICON_REGISTRY).not.toHaveProperty('node-tree');
    expect(G2_ICON_BODIES['node-tree']).toContain('<path');
  });

  it('makes flat/grouped and manual/recent real Sidebar projections, not display-only toggles', () => {
    expect(sidebar).toContain('<SidebarViewMenu');
    expect(sidebar).toContain("sessionViewMode === 'flat'");
    expect(sidebar).toContain("workspaceSortMode === 'recent'");
    expect(sidebar).toContain('sortSidebarWorkspaces(');
    expect(sidebar).toContain("localStorage.getItem(SIDEBAR_VIEW_MODE_KEY)");
    expect(sidebar).toContain("localStorage.setItem(SIDEBAR_VIEW_MODE_KEY");
    expect(sidebar).toContain("localStorage.setItem(SIDEBAR_SORT_MODE_KEY");
  });

  it('uses the fixed menu placement and label/check geometry', () => {
    expect(menu).not.toContain('const width = 200');
    expect(menu).toContain('menuRef.current?.offsetWidth ?? 0');
    expect(menu).toContain('menuRef.current?.offsetHeight ?? 0');
    expect(menu).toContain('const gap = 4');
    expect(menu).toContain('const inset = 8');
    expect(menu).toContain('window.innerHeight - inset');
    expect(menu).toContain('rect.top - menuHeight - gap');
    expect(menu).toContain('flipped,');
    expect(menu).toContain("menuPosition.flipped ? ' is-flipped' : ''");
    expect(menu).not.toContain('transformOrigin:');
    expect(menu).not.toContain("'--menu-pop-shift'");
    expect(css).toMatch(/\.g2-sidebar-view-menu\s*\{[^}]*position:\s*fixed;[^}]*top:\s*var\(--g2-sidebar-view-menu-top\);[^}]*left:\s*var\(--g2-sidebar-view-menu-left\);/su);
    expect(css).toMatch(/\.g2-sidebar-view-menu\.is-flipped\s*\{[^}]*--menu-pop-shift:\s*2px;[^}]*transform-origin:\s*bottom right;/su);
    expect(css).toMatch(/\.g2-sidebar-view-menu__label\s*\{[^}]*padding:\s*4px 8px 2px;[^}]*font-size:\s*var\(--yunbao-product-text-meta\);/su);
    expect(css).toMatch(/\.g2-sidebar-view-menu__check\s*\{[^}]*margin-left:\s*auto;[^}]*display:\s*inline-flex;/su);
  });
});

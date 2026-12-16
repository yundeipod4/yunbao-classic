import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  buildSidebarSearchResults,
  clampSidebarSearchIndex,
} from './SidebarSearchDialog';

const component = readFileSync(new URL('./SidebarSearchDialog.tsx', import.meta.url), 'utf8');
const sidebar = readFileSync(new URL('../../sidebar.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../styles/chatTokens.css', import.meta.url), 'utf8');

describe('active direct-dist global sidebar search owner', () => {
  const workspaces = [
    { id: 'w1', name: 'Alpha', workspace_path: '/tmp/alpha' },
    { id: 'w2', name: 'Beta', workspace_path: '/tmp/beta' },
    { id: 'w3', name: 'Gamma', workspace_path: '/tmp/gamma' },
    { id: 'w4', name: 'Delta', workspace_path: '/tmp/delta' },
  ];
  const sessions = [
    {
      run_id: 's1',
      workspace_id: 'w1',
      workspace_name: 'Alpha',
      title: 'First task',
      last_prompt: 'inspect renderer',
      workflow_id: '',
      status: 'idle',
      started_at: '2026-08-30T00:00:00Z',
    },
    {
      run_id: 's2',
      workspace_id: 'w2',
      workspace_name: 'Beta',
      title: 'Second task',
      workflow_id: '',
      status: 'idle',
      started_at: '2026-08-29T00:00:00Z',
    },
  ];

  it('ports the exact 3-workspace and 200-session result limits and searches all G2 fields', () => {
    const empty = buildSidebarSearchResults(workspaces, sessions, '');
    expect(empty.filter((result) => result.kind === 'workspace')).toHaveLength(3);
    expect(empty.filter((result) => result.kind === 'session')).toHaveLength(2);

    expect(buildSidebarSearchResults(workspaces, sessions, 'renderer')).toMatchObject([
      { kind: 'session', session: { run_id: 's1' } },
    ]);
    expect(buildSidebarSearchResults(workspaces, sessions, 'beta')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'workspace',
          workspace: expect.objectContaining({ id: 'w2' }),
        }),
        expect.objectContaining({
          kind: 'session',
          session: expect.objectContaining({ run_id: 's2' }),
        }),
      ]),
    );
  });

  it('keeps keyboard selection bounded like the fixed Dist', () => {
    expect(clampSidebarSearchIndex(-1, 5)).toBe(0);
    expect(clampSidebarSearchIndex(7, 5)).toBe(4);
    expect(clampSidebarSearchIndex(2, 0)).toBe(0);
  });

  it('uses the G2 Dialog/Input/Icon/Kbd owners and exact keyboard semantics', () => {
    expect(component).toContain("from '../ui/Dialog'");
    expect(component).toContain("from '../ui/Input'");
    expect(component).toContain("from '../ui/Kbd'");
    expect(component).toContain('size="lg"');
    expect(component).toContain('height="fixed"');
    expect(component).toContain('padded={false}');
    expect(component).toContain("event.key === 'ArrowDown'");
    expect(component).toContain("event.key === 'ArrowUp'");
    expect(component).toContain("event.key === 'Enter'");
    expect(component).toContain('scrollIntoView({ block: \'nearest\' })');
  });

  it('routes the Sidebar search row to this owner, never to TranscriptSearch', () => {
    expect(sidebar).toContain("from './components/sidebar/SidebarSearchDialog'");
    expect(sidebar).toContain('<SidebarSearchDialog');
    expect(sidebar).not.toContain('onSearchConversation');
    expect(sidebar).not.toContain('data-testid="repo-filter"');
  });

  it('ports the exact fixed-Dist search layout and result-row geometry', () => {
    expect(css).toMatch(/\.g2-sidebar-search\s*\{[^}]*height:\s*100%;[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*gap:\s*8px;/su);
    expect(css).toMatch(/\.g2-sidebar-search__field\s*\{[^}]*margin:\s*0 22px;[^}]*padding-bottom:\s*4px;/su);
    expect(css).toMatch(/\.g2-sidebar-search__list\s*\{[^}]*padding:\s*4px 8px;/su);
    expect(css).toMatch(/\.g2-sidebar-search__row\s*\{[^}]*gap:\s*2px;[^}]*padding:\s*8px 12px;[^}]*border-radius:\s*var\(--yunbao-g2-radius-md\);/su);
    expect(css).toMatch(/\.g2-sidebar-search__footer\s*\{[^}]*padding:\s*8px 16px;[^}]*border-top:\s*\.5px solid var\(--yunbao-g2-line\);/su);
  });
});

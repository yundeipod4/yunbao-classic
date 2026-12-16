import { describe, expect, it } from 'vitest';
import { EMPTY_ADMIN_FILTERS, sessionManagementQuery } from './useSessionManagement';
import { reorderPinnedSessions } from './SidebarViewMenu';

const now = Date.parse('2026-10-01T12:00:00Z');

describe('2.1.1 session management adapted to Yunbao owners', () => {
  it('sends archive, project, query and actual date constraints to the original API', () => {
    expect(sessionManagementQuery(EMPTY_ADMIN_FILTERS, 'find', now)).toEqual({
      query: 'find', workspaceIds: [], archived: undefined,
      activityAfter: undefined, activityBefore: undefined,
    });
    expect(sessionManagementQuery({...EMPTY_ADMIN_FILTERS, status: 'open', workspaceIds: ['a', 'b'], olderThanDays: 7}, '', now))
      .toMatchObject({archived: false, workspaceIds: ['a', 'b'], activityBefore: now - 7 * 86_400_000});
    const ranged = sessionManagementQuery({...EMPTY_ADMIN_FILTERS, from: '2026-09-01', to: '2026-09-30', status: 'done'}, '', now);
    expect(ranged.activityAfter).toBe(new Date(2026, 8, 1).getTime());
    expect(ranged.activityBefore).toBe(new Date(2026, 8, 30, 23, 59, 59, 999).getTime());
    expect(ranged.archived).toBe(true);
  });
  it('reorders the existing pinned list, never binding a session to a different project', () => {
    expect(reorderPinnedSessions(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
    expect(reorderPinnedSessions(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'a', 'c']);
    expect(reorderPinnedSessions(['a', 'b'], 'unknown', 'a')).toEqual(['a', 'b']);
  });
});

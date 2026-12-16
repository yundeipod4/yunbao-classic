import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

import {
  planNotesCompanionClose,
  planNotesCompanionReset,
  resolveNotesReturnRun,
} from './notesModeLifecycle';

describe('resolveNotesReturnRun', () => {
  it('keeps close/minimize and background-run affordances in the Notes owner', () => {
    const notes = readFileSync(new URL('../components/NotesMode.tsx', import.meta.url), 'utf8');
    const sidebar = readFileSync(new URL('../sidebar.tsx', import.meta.url), 'utf8');
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');

    expect(notes).toContain('onExit');
    expect(notes).toContain('chatPane');
    expect(notes).toContain('onReferenceToMain');
    expect(sidebar).toContain('useNotesBackgroundStatus');
    expect(sidebar).toContain('notesBackgroundStatus');
    expect(sidebar).toContain('yunbao-notes-status-dot');
    expect(app).toContain('notesRunIds={sidebarNotesRunIds}');
    expect(app).toContain('requestNotesWindowClose');
  });
  it('restores a frontend-only draft even when it is not persisted', () => {
    const createDraftRunId = vi.fn(() => 'run_new');

    expect(resolveNotesReturnRun({
      returnRunId: 'run_frontend_draft',
      notesRunIds: ['run_notes'],
      sessions: [{ run_id: 'run_notes', is_notes: true }],
      workspaceId: 'ws_1',
      createDraftRunId,
    })).toBe('run_frontend_draft');
    expect(createDraftRunId).not.toHaveBeenCalled();
  });

  it('never leaks a Notes companion run back into the main view', () => {
    expect(resolveNotesReturnRun({
      returnRunId: 'run_notes',
      notesRunIds: ['run_notes'],
      sessions: [
        { run_id: 'run_notes', workspace_id: 'ws_1', is_notes: true },
        { run_id: 'run_main', workspace_id: 'ws_1', title: '真实任务' },
      ],
      workspaceId: 'ws_1',
      createDraftRunId: () => 'run_new',
    })).toBe('run_main');
  });

  it('does not jump to a conversation from another workspace', () => {
    expect(resolveNotesReturnRun({
      returnRunId: null,
      notesRunIds: ['run_notes'],
      sessions: [
        { run_id: 'run_other', workspace_id: 'ws_2', title: '其他目录任务' },
      ],
      workspaceId: 'ws_1',
      createDraftRunId: () => 'run_new',
    })).toBe('run_new');
  });

  it('treats historical companion titles as internal Notes runs', () => {
    expect(resolveNotesReturnRun({
      returnRunId: 'run_legacy_notes',
      notesRunIds: [],
      sessions: [
        { run_id: 'run_legacy_notes', workspace_id: 'ws_1', title: '📝 笔记陪写 2' },
      ],
      workspaceId: 'ws_1',
      createDraftRunId: () => 'run_new',
    })).toBe('run_new');
  });

  it('deletes a closed companion and replaces the final tab with a fresh context', () => {
    expect(planNotesCompanionClose(
      ['note-1', 'note-2'],
      'note-1',
      'note-1',
    )).toEqual({
      remainingIds: ['note-2'],
      nextActiveId: 'note-2',
      needsReplacement: false,
    });
    expect(planNotesCompanionClose(
      ['note-1'],
      'note-1',
      'note-1',
    )).toEqual({
      remainingIds: [],
      nextActiveId: null,
      needsReplacement: true,
    });
  });

  it('replaces a cleared companion in place with a fresh private context', () => {
    expect(planNotesCompanionReset(
      ['note-1', 'note-2'],
      'note-1',
      'note-fresh',
    )).toEqual({
      nextIds: ['note-fresh', 'note-2'],
      nextActiveId: 'note-fresh',
    });
  });
});

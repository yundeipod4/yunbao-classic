import { describe, expect, it } from 'vitest';

import {
  deriveNotesBackgroundState,
  type NotesBackgroundInput,
} from './notesBackgroundStatus';

const base: NotesBackgroundInput = {
  noteSessions: [],
  artifact: {
    running: 0,
    latest_status: null,
    latest_updated_at: null,
    latest_message: null,
  },
  lastOpenedAt: '2026-07-29T10:00:00.000Z',
  previous: 'idle',
};

describe('Notes background status', () => {
  it('prioritizes running over unread terminal states', () => {
    expect(deriveNotesBackgroundState({
      ...base,
      noteSessions: [{
        status: 'awaiting_human',
        startedAt: '2026-07-29T10:01:00.000Z',
      }],
      artifact: {
        running: 0,
        latest_status: 'error',
        latest_updated_at: '2026-07-29T10:02:00.000Z',
        latest_message: '生成失败',
      },
    })).toBe('running');
  });

  it('reports completed work that ended after Notes was last opened', () => {
    expect(deriveNotesBackgroundState({
      ...base,
      noteSessions: [{
        status: 'idle',
        startedAt: '2026-07-29T09:59:00.000Z',
        endedAt: '2026-07-29T10:03:00.000Z',
      }],
    })).toBe('completed');
  });

  it('reports an unacknowledged artifact error', () => {
    expect(deriveNotesBackgroundState({
      ...base,
      artifact: {
        running: 0,
        latest_status: 'error',
        latest_updated_at: '2026-07-29T10:02:00.000Z',
        latest_message: '网页生成超过 300 秒，已停止',
      },
    })).toBe('error');
  });

  it('clears terminal state after Notes opens', () => {
    expect(deriveNotesBackgroundState({
      ...base,
      artifact: {
        running: 0,
        latest_status: 'done',
        latest_updated_at: '2026-07-29T10:02:00.000Z',
        latest_message: null,
      },
      lastOpenedAt: '2026-07-29T10:03:00.000Z',
      previous: 'completed',
    })).toBe('idle');
  });

  it('retains an unread terminal state across a transient empty poll', () => {
    expect(deriveNotesBackgroundState({
      ...base,
      previous: 'error',
    })).toBe('error');
  });
});

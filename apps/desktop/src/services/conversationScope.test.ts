import { describe, expect, it } from 'vitest';

import type { SessionRecord } from './runApi';
import {
  backgroundTaskConversations,
  canOpenConversationFromSurface,
  isNoteCompanionSession,
  taskConversationSessions,
} from './conversationScope';

const session = (
  run_id: string,
  patch: Partial<SessionRecord> = {},
): SessionRecord => ({
  run_id,
  workflow_id: '',
  status: 'idle',
  started_at: '2026-07-29T00:00:00Z',
  ...patch,
});

describe('conversation scope', () => {
  it('recognizes explicit and legacy Notes companion sessions', () => {
    expect(isNoteCompanionSession(session('scoped', {
      conversation_scope: 'note_companion',
    }))).toBe(true);
    expect(isNoteCompanionSession(session('flagged', { is_notes: true }))).toBe(true);
    expect(isNoteCompanionSession(session('legacy', { title: '📝 笔记陪写 2' }))).toBe(true);
  });

  it('does not classify an ordinary task merely because its title mentions notes', () => {
    expect(isNoteCompanionSession(session('task', {
      title: '修复笔记陪写上下文泄漏',
    }))).toBe(false);
  });

  it('removes every Notes companion from task selectors and task trees', () => {
    const sessions = [
      session('task', { title: '云宝工作台' }),
      session('note_scope', { conversation_scope: 'note_companion' }),
      session('note_flag', { is_notes: true }),
      session('note_legacy', { title: '笔记陪写' }),
    ];

    expect(taskConversationSessions(sessions).map((item) => item.run_id)).toEqual([
      'task',
    ]);
  });

  it('never reports a Notes companion as a background task', () => {
    const sessions = [
      session('current', { status: 'idle', conversation_scope: 'task' }),
      session('task-running', { status: 'running', conversation_scope: 'task' }),
      session('task-frozen', { status: 'running', frozen: true, conversation_scope: 'task' }),
      session('note-running', { status: 'running', conversation_scope: 'note_companion' }),
      session('legacy-note-running', { status: 'running', title: '笔记陪写 2' }),
    ];

    expect(backgroundTaskConversations(sessions, 'current').map(
      (item) => item.run_id,
    )).toEqual(['task-running']);
  });

  it('only lets the main surface open task conversations', () => {
    expect(canOpenConversationFromSurface(
      'main',
      session('task', { conversation_scope: 'task' }),
      [],
    )).toBe(true);
    expect(canOpenConversationFromSurface(
      'main',
      session('note_scope', { conversation_scope: 'note_companion' }),
      [],
    )).toBe(false);
    expect(canOpenConversationFromSurface(
      'main',
      session('note_flag', { is_notes: true }),
      [],
    )).toBe(false);
    expect(canOpenConversationFromSurface(
      'main',
      session('note_legacy', { title: '📝 笔记陪写 3' }),
      [],
    )).toBe(false);
  });

  it('only lets the Notes surface open a registered companion tab', () => {
    const note = session('note', { conversation_scope: 'note_companion' });
    expect(canOpenConversationFromSurface('notes', note, ['note'])).toBe(true);
    expect(canOpenConversationFromSurface('notes', note, ['another-note'])).toBe(false);
    expect(canOpenConversationFromSurface(
      'notes',
      session('task', { conversation_scope: 'task' }),
      ['task'],
    )).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';

import type { AnnotationRecord } from './annotationApi';
import { annotationMatchesScope, annotationScopeForSurface } from './annotationScope';

const annotation: AnnotationRecord = {
  id: 'ann-message',
  workspace: '/project',
  source_type: 'message',
  run_id: 'run-a',
  message_id: 'message-a',
  note_path: '',
  quote: '原始消息',
  range_start: 0,
  range_end: 4,
  comment: '评论',
  status: 'open',
  created_at: '2026-08-16T00:00:00Z',
  updated_at: '2026-08-16T00:00:00Z',
};

describe('annotation scope', () => {
  it('matches a trace source exactly without leaking into the message scope', () => {
    const key = { kind: 'tool' as const, run_id: 'run-a', turn_id: 'a', tool_id: 'same-tool' };
    const trace = { ...annotation, source_type: 'trace' as const, message_id: '', trace_source: key };
    expect(annotationMatchesScope(trace, { runId: 'run-a', traceSource: { tool_id: 'same-tool', turn_id: 'a', run_id: 'run-a', kind: 'tool' } })).toBe(true);
    expect(annotationMatchesScope(trace, { runId: 'run-a', traceSource: { ...key, turn_id: 'b' } })).toBe(false);
    expect(annotationMatchesScope(trace, { runId: 'run-b', traceSource: key })).toBe(false);
    expect(annotationMatchesScope(trace, { runId: 'run-a' })).toBe(false);
  });
  it('keeps record entries and collection content out of message scopes', () => {
    const record = { ...annotation, source_type: 'task_note' as const, document_id: 'doc', entry_id: 'entry' };
    const collection = { ...annotation, source_type: 'artifact' as const, artifact_id: 'saved', content_id: 'selected' };
    expect(annotationMatchesScope(record, { runId: 'run-a', documentId: 'doc', entryId: 'entry' })).toBe(true);
    expect(annotationMatchesScope(record, { runId: 'run-a', documentId: 'other', entryId: 'entry' })).toBe(false);
    expect(annotationMatchesScope(record, { runId: 'run-a' })).toBe(false);
    expect(annotationMatchesScope(collection, { artifactId: 'saved', contentId: 'selected' })).toBe(true);
    expect(annotationMatchesScope(collection, { artifactId: 'other', contentId: 'selected' })).toBe(false);
  });
  it('keeps a main conversation on its own run', () => {
    expect(annotationScopeForSurface({
      notesCompanion: false,
      runId: 'run-main',
      notePath: 'plan.md',
    })).toEqual({ runId: 'run-main' });
  });

  it('keeps a Notes companion on its current note only', () => {
    expect(annotationScopeForSurface({
      notesCompanion: true,
      runId: 'run-note-chat',
      notePath: 'plan.md',
    })).toEqual({ notePath: 'plan.md' });
    expect(annotationScopeForSurface({
      notesCompanion: true,
      runId: 'run-note-chat',
      notePath: '',
    })).toBeNull();
  });

  it('rejects records from another task or note before they can render or save', () => {
    const noteAnnotation: AnnotationRecord = {
      ...annotation,
      id: 'ann-note',
      source_type: 'note',
      run_id: '',
      message_id: '',
      note_path: 'notes/a.md',
    };

    expect(annotationMatchesScope(annotation, { runId: 'run-a' })).toBe(true);
    expect(annotationMatchesScope(annotation, { runId: 'run-b' })).toBe(false);
    expect(annotationMatchesScope(annotation, { notePath: 'notes/a.md' })).toBe(false);
    expect(annotationMatchesScope(noteAnnotation, { notePath: 'notes/a.md' })).toBe(true);
    expect(annotationMatchesScope(noteAnnotation, { notePath: 'notes/b.md' })).toBe(false);
    expect(annotationMatchesScope(noteAnnotation, { runId: 'run-a' })).toBe(false);
  });
});

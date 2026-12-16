import { describe, expect, it } from 'vitest';

import type { AnnotationRecord } from './annotationApi';
import { applyAnnotationCommentDrafts } from './annotationComposerState';

const messageAnnotation: AnnotationRecord = {
  id: 'ann-message',
  workspace: '/project',
  source_type: 'message',
  run_id: 'run-a',
  message_id: 'message-a',
  note_path: '',
  quote: '原始消息',
  range_start: 0,
  range_end: 4,
  comment: '旧评论',
  status: 'open',
  created_at: '2026-08-16T00:00:00Z',
  updated_at: '2026-08-16T00:00:00Z',
};

describe('annotation composer state', () => {
  it('uses the latest local draft when send races a deferred persistence request', () => {
    expect(applyAnnotationCommentDrafts(
      [messageAnnotation],
      { 'ann-message': '刚刚修改的新评论' },
    )).toEqual([
      expect.objectContaining({
        id: 'ann-message',
        comment: '刚刚修改的新评论',
        quote: '原始消息',
      }),
    ]);
  });

  it('does not replace a persisted comment with an empty in-progress draft', () => {
    expect(applyAnnotationCommentDrafts(
      [messageAnnotation],
      { 'ann-message': '   ' },
    )[0]?.comment).toBe('旧评论');
  });
});

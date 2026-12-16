import type { AnnotationRecord } from './annotationApi';

export type AnnotationCommentDrafts = Record<string, string>;

export function applyAnnotationCommentDrafts(
  annotations: AnnotationRecord[],
  drafts: AnnotationCommentDrafts,
): AnnotationRecord[] {
  return annotations.map((annotation) => {
    const draft = drafts[annotation.id];
    const comment = typeof draft === 'string' && draft.trim()
      ? draft.trim()
      : annotation.comment;
    return comment === annotation.comment ? annotation : { ...annotation, comment };
  });
}

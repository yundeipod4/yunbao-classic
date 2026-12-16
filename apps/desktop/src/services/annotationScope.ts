import type { AnnotationRecord, TraceAnnotationSource } from './annotationApi';

export type AnnotationScope =
  | { runId: string; traceSource: TraceAnnotationSource }
  | { runId: string; documentId: string; entryId?: string }
  | { artifactId: string; contentId?: string }
  | { runId: string }
  | { notePath: string }
  | null;

export function annotationScopeForSurface({
  notesCompanion,
  runId,
  notePath,
}: {
  notesCompanion: boolean;
  runId: string;
  notePath: string;
}): AnnotationScope {
  if (!notesCompanion) return runId ? { runId } : null;
  return notePath ? { notePath } : null;
}

export function annotationMatchesScope(
  annotation: AnnotationRecord,
  scope: AnnotationScope,
): boolean {
  if (!scope) return false;
  if ('traceSource' in scope) return annotation.source_type === 'trace'
    && annotation.run_id === scope.runId
    && annotation.trace_source !== undefined
    && Object.keys(annotation.trace_source).length === Object.keys(scope.traceSource).length
    && Object.entries(scope.traceSource).every(([key, value]) =>
      Reflect.get(annotation.trace_source!, key) === value);
  if ('artifactId' in scope) return annotation.source_type === 'artifact'
    && annotation.artifact_id === scope.artifactId
    && (!scope.contentId || annotation.content_id === scope.contentId);
  if ('documentId' in scope) return annotation.source_type === 'task_note'
    && annotation.run_id === scope.runId && annotation.document_id === scope.documentId
    && (!scope.entryId || annotation.entry_id === scope.entryId);
  if ('runId' in scope) {
    return annotation.source_type === 'message' && annotation.run_id === scope.runId;
  }
  return annotation.source_type === 'note' && annotation.note_path === scope.notePath;
}

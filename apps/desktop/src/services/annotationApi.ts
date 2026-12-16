import { SIDECAR_BASE, sidecarFetch } from './sidecarUrl';
import type { TaskNoteSourceKey } from '@yunbao/workstation-shared-types';

export type TraceAnnotationSource = Extract<TaskNoteSourceKey, { kind: 'message' | 'block' | 'tool' | 'interaction' }>;
export type AnnotationSourceType = 'message' | 'note' | 'task_note' | 'artifact' | 'trace';
export type AnnotationStatus = 'open' | 'resolved';
export type AnnotationAnchorKind = 'source' | 'dom-text-v1';

export type AnnotationRecord = {
  id: string;
  workspace: string;
  source_type: AnnotationSourceType;
  run_id: string;
  message_id: string;
  note_path: string;
  document_id?: string;
  entry_id?: string;
  artifact_id?: string;
  content_id?: string;
  trace_source?: TraceAnnotationSource;
  quote: string;
  range_start: number | null;
  range_end: number | null;
  anchor_kind?: AnnotationAnchorKind;
  comment: string;
  status: AnnotationStatus;
  created_at: string;
  updated_at: string;
};

export type AnnotationSettings = {
  /** 0 means keep until the user deletes or clears the conversation. */
  retention_days: number;
};

export type AnnotationDraft = {
  sourceType: AnnotationSourceType;
  runId?: string;
  messageId?: string;
  notePath?: string;
  documentId?: string;
  entryId?: string;
  artifactId?: string;
  contentId?: string;
  traceSource?: TraceAnnotationSource;
  quote: string;
  rangeStart?: number | null;
  rangeEnd?: number | null;
  anchorKind?: AnnotationAnchorKind;
  comment: string;
};

const COMPOSER_ANNOTATION_START = '【云宝评论上下文】';
const COMPOSER_ANNOTATION_END = '【/云宝评论上下文】';

async function readApiError(response: Response): Promise<string> {
  const body = (await response.json().catch(() => ({}))) as {
    detail?: string | { message?: string; message_zh?: string };
  };
  return typeof body.detail === 'string'
    ? body.detail
    : body.detail?.message_zh || body.detail?.message || `HTTP ${response.status}`;
}

export async function listAnnotations(params: {
  runId?: string;
  messageId?: string;
  notePath?: string;
  sourceType?: AnnotationSourceType;
  documentId?: string;
  entryId?: string;
  artifactId?: string;
  contentId?: string;
  traceSource?: TraceAnnotationSource;
} = {}): Promise<AnnotationRecord[]> {
  const search = new URLSearchParams();
  if (params.runId) search.set('run_id', params.runId);
  if (params.messageId) search.set('message_id', params.messageId);
  if (params.notePath) search.set('note_path', params.notePath);
  if (params.sourceType) search.set('source_type', params.sourceType);
  if (params.documentId) search.set('document_id', params.documentId);
  if (params.entryId) search.set('entry_id', params.entryId);
  if (params.artifactId) search.set('artifact_id', params.artifactId);
  if (params.contentId) search.set('content_id', params.contentId);
  if (params.traceSource) search.set('trace_source', JSON.stringify(params.traceSource));
  const suffix = search.size > 0 ? `?${search.toString()}` : '';
  const response = await sidecarFetch(`${SIDECAR_BASE}/api/yunbao/annotations${suffix}`);
  if (!response.ok) throw new Error(await readApiError(response));
  const body = (await response.json()) as { annotations?: AnnotationRecord[] };
  return Array.isArray(body.annotations) ? body.annotations : [];
}

export async function createAnnotation(draft: AnnotationDraft): Promise<AnnotationRecord> {
  const response = await sidecarFetch(`${SIDECAR_BASE}/api/yunbao/annotations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      source_type: draft.sourceType,
      run_id: draft.runId ?? '',
      message_id: draft.messageId ?? '',
      note_path: draft.notePath ?? '',
      ...(draft.documentId !== undefined ? { document_id: draft.documentId } : {}),
      ...(draft.entryId !== undefined ? { entry_id: draft.entryId } : {}),
      ...(draft.artifactId !== undefined ? { artifact_id: draft.artifactId } : {}),
      ...(draft.contentId !== undefined ? { content_id: draft.contentId } : {}),
      ...(draft.traceSource !== undefined ? { trace_source: draft.traceSource } : {}),
      quote: draft.quote,
      range_start: draft.rangeStart ?? null,
      range_end: draft.rangeEnd ?? null,
      anchor_kind: draft.anchorKind ?? 'source',
      comment: draft.comment,
    }),
  });
  if (!response.ok) throw new Error(await readApiError(response));
  const body = (await response.json()) as { annotation?: AnnotationRecord };
  if (!body.annotation) throw new Error('评论保存响应无效');
  return body.annotation;
}

export async function getAnnotationSettings(): Promise<AnnotationSettings> {
  const response = await sidecarFetch(`${SIDECAR_BASE}/api/yunbao/annotations/settings`);
  if (!response.ok) throw new Error(await readApiError(response));
  const body = (await response.json()) as Partial<AnnotationSettings>;
  return {
    retention_days: Number.isFinite(body.retention_days)
      ? Math.max(0, Number(body.retention_days))
      : 3,
  };
}

export async function updateAnnotationSettings(
  retentionDays: number,
): Promise<AnnotationSettings> {
  const response = await sidecarFetch(`${SIDECAR_BASE}/api/yunbao/annotations/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ retention_days: retentionDays }),
  });
  if (!response.ok) throw new Error(await readApiError(response));
  return response.json() as Promise<AnnotationSettings>;
}

export async function deleteAnnotation(annotationId: string): Promise<void> {
  const response = await sidecarFetch(
    `${SIDECAR_BASE}/api/yunbao/annotations/${encodeURIComponent(annotationId)}`,
    { method: 'DELETE' },
  );
  if (!response.ok) throw new Error(await readApiError(response));
}

export async function updateAnnotationComment(
  annotationId: string,
  comment: string,
): Promise<AnnotationRecord> {
  const response = await sidecarFetch(
    `${SIDECAR_BASE}/api/yunbao/annotations/${encodeURIComponent(annotationId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ comment }),
    },
  );
  if (!response.ok) throw new Error(await readApiError(response));
  const body = (await response.json()) as { annotation?: AnnotationRecord };
  if (!body.annotation) throw new Error('评论修改响应无效');
  return body.annotation;
}

export async function updateAnnotationStatus(
  annotationId: string,
  status: AnnotationStatus,
): Promise<AnnotationRecord> {
  const response = await sidecarFetch(
    `${SIDECAR_BASE}/api/yunbao/annotations/${encodeURIComponent(annotationId)}/status`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    },
  );
  if (!response.ok) throw new Error(await readApiError(response));
  const body = (await response.json()) as { annotation?: AnnotationRecord };
  if (!body.annotation) throw new Error('评论状态响应无效');
  return body.annotation;
}

export function findQuoteRange(
  sourceText: string,
  quote: string,
): { start: number; end: number } | null {
  const cleaned = quote.trim();
  if (!cleaned) return null;
  const start = sourceText.indexOf(cleaned);
  return start >= 0 ? { start, end: start + cleaned.length } : null;
}

export function annotationSourceLabel(annotation: AnnotationRecord): string {
  if (annotation.source_type === 'trace') return '轨迹来源';
  if (annotation.source_type === 'note') return `笔记「${annotation.note_path}」`;
  if (annotation.source_type === 'task_note') return `任务记录「${annotation.document_id}」事项「${annotation.entry_id}」`;
  if (annotation.source_type === 'artifact') return `藏品「${annotation.artifact_id}」内容「${annotation.content_id}」`;
  return '当前会话回复';
}

export function formatAnnotationForMain(annotation: AnnotationRecord): string {
  const source = annotationSourceLabel(annotation);
  const quote = annotation.quote.trim()
    ? `\n> ${annotation.quote.trim().slice(0, 2400).replace(/\n/g, '\n> ')}\n`
    : '';
  return `【带入评论】${source}${quote}\n评论：${annotation.comment.trim()}\n\n请结合这条评论继续当前主线。`;
}

export function formatComposerAnnotations(
  annotations: AnnotationRecord[],
  prompt: string,
): string {
  if (annotations.length === 0) return prompt;
  const context = annotations.map((annotation, index) => {
    const source = annotationSourceLabel(annotation);
    const quote = annotation.quote.trim().slice(0, 2400);
    const comment = annotation.comment.trim().slice(0, 1200);
    return [
      `${index + 1}. 来源：${source}`,
      `   原文：${quote || '（无引用原文）'}`,
      `   评论：${comment}`,
    ].join('\n');
  }).join('\n\n');
  const visiblePrompt = prompt.trim();
  return [
    `${COMPOSER_ANNOTATION_START} ${annotations.length} 条`,
    context,
    COMPOSER_ANNOTATION_END,
    visiblePrompt,
  ].filter(Boolean).join('\n\n');
}

export function splitComposerAnnotations(text: string): {
  visibleText: string;
  annotationCount: number;
} {
  if (!text.startsWith(COMPOSER_ANNOTATION_START)) {
    return { visibleText: text, annotationCount: 0 };
  }
  const endIndex = text.indexOf(COMPOSER_ANNOTATION_END);
  if (endIndex < 0) return { visibleText: text, annotationCount: 0 };
  const firstLineEnd = text.indexOf('\n');
  const countLine = text.slice(
    COMPOSER_ANNOTATION_START.length,
    firstLineEnd < 0 ? undefined : firstLineEnd,
  );
  const annotationCount = Number.parseInt(countLine, 10);
  return {
    visibleText: text.slice(endIndex + COMPOSER_ANNOTATION_END.length).trimStart(),
    annotationCount: Number.isFinite(annotationCount) ? annotationCount : 0,
  };
}

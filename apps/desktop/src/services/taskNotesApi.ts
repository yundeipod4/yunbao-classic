import type {
  ModelRequestMeasurements,
  TaskNoteCapturedSource, TaskNoteClearConfirmation, TaskNoteDiagnostics, TaskNoteObservationRequest, TaskNoteSourceKey, TaskNoteRangeOptions,
  TaskNotesDocument, TaskNoteUpdateRequest, TaskNoteUpdateMeasurement, TaskNoteCollectRequest, TaskNoteCollection, TaskNoteOperation,
  TaskNoteExperienceExtractRequest, TaskNoteExperienceSaveRequest, TaskNoteExperienceCandidates,
  TaskNoteExperienceCompareRequest, TaskNoteExperienceComparisons,
  TaskNoteExperienceUsesOrigin, TaskNoteExperienceUsePointer, TaskNoteExperienceUseDetail,
  TaskNoteWatch, TaskNoteWatchLimits, TaskNoteWatchRequest, TaskNoteAttention,
} from '@yunbao/workstation-shared-types';
import { sidecarFetch, sidecarHttpUrl } from './sidecarUrl';

export class TaskNotesApiError extends Error {
  constructor(message: string, readonly code: string, readonly status: number,
    readonly modelRequests?: ModelRequestMeasurements, readonly alternativeModelIds?: string[]) {
    super(message);
    this.name = 'TaskNotesApiError';
  }
}

async function responseBody<T>(response: Response): Promise<T> {
  if (!response.ok) {
    // A proxy/transport failure may not have the product API's JSON body.
    const body = await response.json().catch(() => null);
    throw new TaskNotesApiError(
      body?.detail?.message_zh ?? body?.detail?.message ?? `任务记录请求失败（HTTP ${response.status}）`,
      body?.detail?.code ?? 'HTTP_ERROR', response.status, body?.detail?.model_requests, body?.detail?.alternative_model_ids,
    );
  }
  return response.json() as Promise<T>;
}

async function operationBody<T>(response: Response): Promise<T> {
  if (!response.ok || !response.headers.get('Content-Type')?.startsWith('application/x-ndjson')) {
    return responseBody<T>(response);
  }
  const incomplete = () => new TaskNotesApiError('任务记录响应未完整返回', 'INCOMPLETE_RESPONSE', 502);
  let event;
  try {
    // This response contains only blank keepalives and one terminal JSON line.
    // The native reader handles split UTF-8; no partial model output enters UI.
    event = await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) throw incomplete();
    throw error; // Preserve network/AbortError; never retry generation here.
  }
  if (event?.type === 'error' && Number.isInteger(event.status) && event.status >= 400 && event.status <= 599
    && typeof event.detail?.code === 'string' && typeof event.detail?.message_zh === 'string') {
    throw new TaskNotesApiError(event.detail.message_zh, event.detail.code, event.status, event.detail.model_requests, event.detail.alternative_model_ids);
  }
  if (event?.type !== 'result' || !event.data || typeof event.data !== 'object' || Array.isArray(event.data)) {
    throw incomplete();
  }
  return event.data as T;
}

export function readTaskNotes(runId: string, signal?: AbortSignal) {
  return sidecarFetch(sidecarHttpUrl(`/api/yunbao/task-notes/${encodeURIComponent(runId)}`), { signal })
    .then(responseBody<{ document: TaskNotesDocument | null; operation: TaskNoteOperation | null; last_update_measurement?: TaskNoteUpdateMeasurement; watch?: TaskNoteWatch }>);
}

export function readTaskNoteWatchLimits(runId: string, modelId: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ model_id: modelId });
  return sidecarFetch(sidecarHttpUrl(`/api/yunbao/task-notes/${encodeURIComponent(runId)}/watch-options?${query}`), { signal })
    .then(responseBody<TaskNoteWatchLimits>);
}

export function readTaskNoteAttention(runId: string, signal?: AbortSignal) {
  return sidecarFetch(sidecarHttpUrl(`/api/yunbao/task-notes/${encodeURIComponent(runId)}/attention`), { signal })
    .then(responseBody<{ attention: TaskNoteAttention | null }>);
}

export function acknowledgeTaskNoteAttention(runId: string, requestId: string, signal?: AbortSignal) {
  return sidecarFetch(sidecarHttpUrl(`/api/yunbao/task-notes/${encodeURIComponent(runId)}/attention/read`), {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ request_id: requestId }),
  }).then(responseBody<{ attention: TaskNoteAttention | null }>);
}

export function configureTaskNoteWatch(runId: string, request: TaskNoteWatchRequest) {
  return sidecarFetch(sidecarHttpUrl(`/api/yunbao/task-notes/${encodeURIComponent(runId)}/watch`), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
  }).then(responseBody<{ watch: TaskNoteWatch | null }>);
}

export function readTaskNoteRangeOptions(runId: string, before: string | null, includeArchive: boolean, signal?: AbortSignal) {
  const query = new URLSearchParams({ include_archive: String(includeArchive) });
  if (before) query.set('before_message_id', before);
  return sidecarFetch(sidecarHttpUrl(`/api/yunbao/task-notes/${encodeURIComponent(runId)}/range-options?${query}`), { signal })
    .then(responseBody<TaskNoteRangeOptions>);
}

export function updateTaskNotes(runId: string, request: TaskNoteUpdateRequest, signal?: AbortSignal) {
  return sidecarFetch(sidecarHttpUrl(`/api/yunbao/task-notes/${encodeURIComponent(runId)}/update`), {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' }, body: JSON.stringify(request),
  }).then(operationBody<{ document: TaskNotesDocument; last_update_measurement?: TaskNoteUpdateMeasurement }>);
}

export function cancelTaskNotes(runId: string, requestId: string) {
  return sidecarFetch(sidecarHttpUrl(`/api/yunbao/task-notes/${encodeURIComponent(runId)}/cancel`), {
    method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ request_id: requestId }),
  }).then(responseBody<{ status: 'cancelled' | 'cancelling' } | { status: 'saved'; document: TaskNotesDocument; last_update_measurement?: TaskNoteUpdateMeasurement }>);
}

export function extractTaskExperiences(runId: string, request: TaskNoteExperienceExtractRequest, signal?: AbortSignal) {
  return sidecarFetch(sidecarHttpUrl(`/api/yunbao/task-notes/${encodeURIComponent(runId)}/experiences/extract`), {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' }, body: JSON.stringify(request),
  }).then(operationBody<TaskNoteExperienceCandidates>);
}

/** One user-selected page against an explicit current task; never called by opening Museum. */
export function compareTaskExperiences(runId: string, request: TaskNoteExperienceCompareRequest, signal?: AbortSignal) {
  return sidecarFetch(sidecarHttpUrl(`/api/yunbao/task-notes/${encodeURIComponent(runId)}/experiences/compare`), {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' }, body: JSON.stringify(request),
  }).then(operationBody<TaskNoteExperienceComparisons>);
}

export function saveTaskExperience(runId: string, request: TaskNoteExperienceSaveRequest, signal?: AbortSignal) {
  return sidecarFetch(sidecarHttpUrl(`/api/yunbao/task-notes/${encodeURIComponent(runId)}/experiences`), {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
  }).then(responseBody<{ document: TaskNotesDocument; experience_id: string }>);
}

export function collectTaskNotes(request: TaskNoteCollectRequest) {
  return sidecarFetch(sidecarHttpUrl('/api/yunbao/artifact/collect-task-notes'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
  }).then(responseBody<{ artifact: TaskNoteCollection }>);
}

export function readTaskNoteCollection(artifactId: string, signal?: AbortSignal) {
  return sidecarFetch(sidecarHttpUrl(`/api/yunbao/artifact/task-notes/${encodeURIComponent(artifactId)}`), { signal })
    .then(responseBody<{ artifact: TaskNoteCollection }>);
}

export function readTaskNoteExperienceHistory(origin: TaskNoteExperienceUsesOrigin, offset: number, signal?: AbortSignal) {
  return sidecarFetch(sidecarHttpUrl(`/api/yunbao/task-note-experience-uses?offset=${offset}`), {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(origin),
  }).then(responseBody<{ uses: TaskNoteExperienceUsePointer[]; total: number; target_titles: Record<string, string> }>);
}

export function readTaskNoteExperienceUse(pointer: TaskNoteExperienceUsePointer, signal?: AbortSignal) {
  const { run_id, message_id } = pointer.message;
  return sidecarFetch(sidecarHttpUrl(`/api/yunbao/task-notes/${encodeURIComponent(run_id)}/experience-uses/${encodeURIComponent(message_id)}/${encodeURIComponent(pointer.material_id)}`), { signal })
    .then(responseBody<TaskNoteExperienceUseDetail>);
}

export function retryTaskNoteExperienceLink(pointer: TaskNoteExperienceUsePointer, signal?: AbortSignal) {
  const { run_id, message_id } = pointer.message;
  return sidecarFetch(sidecarHttpUrl(`/api/yunbao/task-notes/${encodeURIComponent(run_id)}/experience-uses/${encodeURIComponent(message_id)}/${encodeURIComponent(pointer.material_id)}/link`), {
    method: 'POST', signal,
  }).then(responseBody<{ link_errors: string[] }>);
}

/** Explicit diagnostic reading; opening the document does not call this. */
export function readTaskNoteDiagnostics(
  runId: string, range: TaskNoteUpdateRequest['range'] = null, signal?: AbortSignal,
  recentMessages?: number,
) {
  const query = range ? `?${new URLSearchParams(range)}` : recentMessages === undefined ? '' : `?recent_messages=${recentMessages}`;
  return sidecarFetch(sidecarHttpUrl(`/api/yunbao/task-notes/${encodeURIComponent(runId)}/diagnostics${query}`), { signal })
    .then(responseBody<TaskNoteDiagnostics>);
}

/** Read-only exact lookup. POST transports the existing discriminated source key. */
export function readTaskNoteSource(runId: string, key: TaskNoteSourceKey, signal?: AbortSignal) {
  return sidecarFetch(sidecarHttpUrl(`/api/yunbao/task-notes/${encodeURIComponent(runId)}/source`), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(key), signal,
  }).then(responseBody<TaskNoteCapturedSource>);
}

/** Same scoped source reader, without granting Notes-private runs task-record access. */
export function readToolResult(runId: string, key: Extract<TaskNoteSourceKey, {kind: 'tool'}>, signal?: AbortSignal) {
  return sidecarFetch(sidecarHttpUrl(`/api/runs/${encodeURIComponent(runId)}/tool-result`), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(key), signal,
  }).then(responseBody<TaskNoteCapturedSource>);
}

export async function readToolResultText(runId: string, turnId: string, toolId: string, signal?: AbortSignal): Promise<string> {
  const source = await readToolResult(runId, {kind: 'tool', run_id: runId, turn_id: turnId, tool_id: toolId}, signal);
  const retained = source.data.result;
  if (!retained || typeof retained !== 'object' || !('text' in retained) || typeof retained.text !== 'string') {
    throw new Error('此调用的返回正文未保留');
  }
  return retained.text;
}

/** Same source representation, admitted through the collection's saved references. */
export function readTaskNoteCollectionSource(artifactId: string, key: TaskNoteSourceKey, signal?: AbortSignal) {
  return sidecarFetch(sidecarHttpUrl(`/api/yunbao/artifact/task-notes/${encodeURIComponent(artifactId)}/source`), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(key), signal,
  }).then(responseBody<TaskNoteCapturedSource>);
}

export function saveTaskObservation(runId: string, request: TaskNoteObservationRequest, signal?: AbortSignal) {
  return sidecarFetch(sidecarHttpUrl(`/api/yunbao/task-notes/${encodeURIComponent(runId)}/observations`), {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
  }).then(responseBody<{ document: TaskNotesDocument; entry_id: string }>);
}

export function taskNotesClearConfirmation(document: TaskNotesDocument | null): TaskNoteClearConfirmation | undefined {
  return document ? {
    document_id: document.id, revision: document.revision, entry_count: document.entries.length,
    observation_count: document.entries.filter((entry) => entry.origin === 'manual').length,
  } : undefined;
}

/** Explicit destructive-action preparation only; never runs on each render. */
export async function readTaskNotesClearConfirmations(runIds: string[]) {
  const pairs = await Promise.all([...new Set(runIds)].map(async (runId) => {
    const { document } = await readTaskNotes(runId);
    return [runId, taskNotesClearConfirmation(document)] as const;
  }));
  return Object.fromEntries(pairs.filter((pair): pair is readonly [string, TaskNoteClearConfirmation] => Boolean(pair[1])));
}

export function taskNotesClearDescription(confirmations: Record<string, TaskNoteClearConfirmation>): string {
  const counts = Object.values(confirmations);
  if (!counts.length) return '';
  return `同时清除任务记录 ${counts.reduce((n, item) => n + item.entry_count, 0)} 项（其中人工观察 ${counts.reduce((n, item) => n + item.observation_count, 0)} 项），以及已保存的总览、主线／支线、解释历史和经验素材。记录、消息和相关评论将联合备份；确认后若记录变化，需重新核对。博物馆收藏不受影响。`;
}

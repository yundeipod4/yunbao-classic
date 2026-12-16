import type {
  FlowEditorDiagnostic, FlowEditorDraft, FlowEditorProject,
  FlowEditorPublication, FlowPublicationAttempt,
} from '@yunbao/workstation-shared-types';
import { sidecarFetch, sidecarHttpUrl } from './sidecarUrl';

export class FlowEditorRequestError extends Error {
  constructor(message: string, readonly status: number | null, readonly code: string | null,
    readonly outcome: 'rejected' | 'unknown') { super(message); }
}

const path = '/api/expert-teams/flow-editor';
const definitiveRejections = new Set([400, 401, 403, 404, 409, 422]);

function detailMessage(value: unknown): { message?: string; code?: string } {
  const detail = (value as { detail?: unknown } | null)?.detail;
  if (typeof detail === 'string') return { message: detail };
  if (Array.isArray(detail)) return { message: detail.map(issue =>
    `${Array.isArray(issue.loc) ? issue.loc.slice(1).join('.') : ''}: ${issue.msg}`).join('; ') };
  if (typeof detail === 'object' && detail !== null) {
    const { message, code } = detail as Record<string, unknown>;
    return { ...(typeof message === 'string' ? { message } : {}), ...(typeof code === 'string' ? { code } : {}) };
  }
  return {};
}

async function readResponse(response: Response, publishing: boolean): Promise<unknown> {
  let value: unknown;
  try { value = await response.json(); }
  catch {
    // A truncated/non-JSON success can follow a committed write. It must not
    // clear the original request or encourage a new publication ID.
    const rejected = !response.ok && definitiveRejections.has(response.status);
    throw new FlowEditorRequestError(publishing && !rejected
      ? `发布回执无法读取（HTTP ${response.status}），请核对原发布请求。`
      : `流程响应无法读取（HTTP ${response.status}）。`, response.status, null, rejected ? 'rejected' : 'unknown');
  }
  if (!response.ok) {
    const detail = detailMessage(value);
    throw new FlowEditorRequestError(detail.message ?? `流程请求失败（HTTP ${response.status}）。`,
      response.status, detail.code ?? null, definitiveRejections.has(response.status) ? 'rejected' : 'unknown');
  }
  return value;
}

/** Check only the transport envelope and identity, not original graph semantics. */
function isProject(value: unknown): value is FlowEditorProject {
  if (!value || typeof value !== 'object') return false;
  const project = value as FlowEditorProject;
  return project.schemaVersion === 'pragma.project-snapshot/v3' && project.projectId === 'workmethods'
    && Number.isInteger(project.revision) && project.revision >= 0
    && Array.isArray(project.resources) && Array.isArray(project.diagnostics);
}

export async function fetchFlowEditorProject(revision?: number, signal?: AbortSignal): Promise<FlowEditorProject> {
  const response = await sidecarFetch(sidecarHttpUrl(`${path}${revision === undefined ? '' : `?revision=${revision}`}`), { signal });
  const value = await readResponse(response, false);
  if (!isProject(value) || (revision !== undefined && value.revision !== revision)) {
    throw new FlowEditorRequestError('流程项目或修订与请求不符，请重新读取。', response.status, null, 'unknown');
  }
  return value;
}

/** Follows upstream FlowEditor.publish: inspect candidate diagnostics first;
 * this call neither publishes nor starts a Mission. */
export async function validateFlowEditorDraft(draft: FlowEditorDraft, signal?: AbortSignal): Promise<{ diagnostics: FlowEditorDiagnostic[] }> {
  const response = await sidecarFetch(sidecarHttpUrl(`${path}/validate`), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft), signal,
  });
  const value = await readResponse(response, false) as { diagnostics?: FlowEditorDiagnostic[] } | null;
  if (!value || !Array.isArray(value.diagnostics) || value.diagnostics.some(item => !item
    || (item.severity !== 'error' && item.severity !== 'warning') || typeof item.message !== 'string'
    || typeof item.code !== 'string' || !Array.isArray(item.path))) {
    throw new FlowEditorRequestError('流程校验结果无法读取，未发布。', response.status, null, 'unknown');
  }
  return value as { diagnostics: FlowEditorDiagnostic[] };
}

export function createFlowPublication(draft: FlowEditorDraft): FlowPublicationAttempt {
  const publicationId = crypto.randomUUID();
  return { publicationId, resourceRef: `flow:${draft.resource.metadata.id}`, baseRevision: draft.base_revision,
    body: JSON.stringify({ ...draft, publication_id: publicationId }) };
}

/** No implicit retries or abort: aborting an HTTP wait cannot undo publication.
 * The editor retains this attempt while uncertain and explicitly reuses it. */
export async function publishFlowEditorDraft(attempt: FlowPublicationAttempt): Promise<FlowEditorPublication> {
  let response: Response;
  try {
    response = await sidecarFetch(sidecarHttpUrl(`${path}/publish`), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: attempt.body,
    });
  } catch (cause) {
    throw new FlowEditorRequestError(`发布结果未确认，请核对原发布请求。${cause instanceof Error ? ` ${cause.message}` : ''}`,
      null, null, 'unknown');
  }
  const value = await readResponse(response, true);
  if (!isProject(value) || value.revision <= attempt.baseRevision || value.savedRef !== attempt.resourceRef
    || !value.resources.some(resource => resource?.kind === 'Flow' && `flow:${resource.metadata?.id}` === attempt.resourceRef)) {
    throw new FlowEditorRequestError('发布回执与原流程不符，请核对原发布请求。', response.status, null, 'unknown');
  }
  return value as FlowEditorPublication;
}

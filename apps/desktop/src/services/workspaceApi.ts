export interface WorkspaceInfo {
  id: string;
  workspace_path: string;
  name: string;
}

export interface WorkspacesList {
  workspaces: WorkspaceInfo[];
  active_id: string | null;
}

export interface RepositoryGroup {
  id: string;
  name: string;
  collapsed: boolean;
  workspace_ids: string[];
}

export interface RepositoryGroupsList {
  groups: RepositoryGroup[];
}

export interface FileTreeNode {
  name: string;
  path: string;
  type: 'folder' | 'file';
  children?: FileTreeNode[];
}

export interface WorkspaceGitInfo {
  is_git_repo: boolean;
  branch: string | null;
  branches: string[];
  ahead: number;
  behind: number;
}

export type WorkspaceChangeStatus =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'untracked'
  | 'conflicted'
  | 'ignored'
  | 'clean'
  | 'unknown';

export interface WorkspaceChange {
  path: string;
  status: WorkspaceChangeStatus;
}

export interface WorkspaceChangesResponse {
  changes: WorkspaceChange[];
  git_info: WorkspaceGitInfo;
}

export interface WorkspaceDiffResponse {
  path: string;
  diff: string;
}

import { SIDECAR_BASE as BASE, SIDECAR_DEV_PORT, SIDECAR_PROD_PORT, sidecarFetch as authorizedSidecarFetch, workspaceMediaUrl } from './sidecarUrl';

function stableWorkspaceId(path: string): string {
  return `ws_${btoa(path).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12)}`;
}

function parseApiError(body: unknown, fallback: string): string {
  if (!body || typeof body !== 'object' || !('detail' in body)) return fallback;
  const detail = (body as { detail: unknown }).detail;
  if (typeof detail === 'string') {
    return detail === 'Not Found' ? fallback : detail;
  }
  if (detail && typeof detail === 'object' && 'message' in detail) {
    return String((detail as { message: unknown }).message);
  }
  return fallback;
}

function normalizeWorkspace(body: Record<string, unknown>): WorkspaceInfo {
  const workspace_path = String(body.workspace_path ?? '');
  const name = String(body.name ?? workspace_path.split('/').pop() ?? 'workspace');
  const id = typeof body.id === 'string' ? body.id : stableWorkspaceId(workspace_path);
  return { id, workspace_path, name };
}

async function sidecarFetch(input: string, init?: RequestInit): Promise<Response> {
  try {
    return await authorizedSidecarFetch(input, init);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Cannot reach Yunbao Workstation Sidecar (${detail}). Dev uses port ${SIDECAR_DEV_PORT}; packaged app uses ${SIDECAR_PROD_PORT}.`,
    );
  }
}

export async function fetchWorkspaces(signal?: AbortSignal): Promise<WorkspacesList & RepositoryGroupsList> {
  const response = await sidecarFetch(`${BASE}/api/workspaces`, { signal });
  if (response.status === 404) {
    const active = await fetchWorkspace(signal);
    return { workspaces: active ? [active] : [], active_id: active?.id ?? null, groups: [] };
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(parseApiError(body, `workspaces list failed (${response.status})`));
  }
  const layout: WorkspacesList & Partial<RepositoryGroupsList> = await response.json();
  // Older multi-project services return groups through the separate read endpoint.
  const groups = layout.groups ?? (await fetchRepositoryGroups(signal)).groups;
  return { ...layout, groups };
}

export async function fetchWorkspace(signal?: AbortSignal): Promise<WorkspaceInfo | null> {
  const response = await sidecarFetch(`${BASE}/api/workspace`, { signal });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`workspace fetch failed (${response.status})`);
  const body = (await response.json()) as Record<string, unknown>;
  return normalizeWorkspace(body);
}

export function addWorkspace(path: string): Promise<WorkspaceInfo> {
  return changeActiveWorkspaceInOrder(() => addWorkspaceRequest(path));
}

async function addWorkspaceRequest(path: string): Promise<WorkspaceInfo> {
  let response = await sidecarFetch(`${BASE}/api/workspaces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
  if (response.status === 404) {
    response = await sidecarFetch(`${BASE}/api/workspace`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    });
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(parseApiError(body, 'Workspace authorize failed'));
  }
  const body = (await response.json()) as Record<string, unknown>;
  return normalizeWorkspace(body);
}

/** @deprecated use addWorkspace */
export const authorizeWorkspace = addWorkspace;

// Activating a workspace is a server mutation, not an abortable read. Finish
// an in-flight write before the next one so late replies cannot reorder the
// active project. This is transient API ordering, not a Runtime job queue.
let workspaceActivationTail: Promise<void> = Promise.resolve();

export function activateWorkspace(workspaceId: string, signal?: AbortSignal): Promise<WorkspaceInfo> {
  return changeActiveWorkspaceInOrder(() => activateWorkspaceRequest(workspaceId), signal);
}

function changeActiveWorkspaceInOrder(request: () => Promise<WorkspaceInfo>, signal?: AbortSignal): Promise<WorkspaceInfo> {
  const activation = workspaceActivationTail.then(async () => {
    signal?.throwIfAborted();
    const workspace = await request();
    signal?.throwIfAborted();
    return workspace;
  });
  // Only the ordering tail recovers. The caller still receives the original
  // failure; a failed activation must not prevent the next valid selection.
  workspaceActivationTail = activation.then(() => undefined, () => undefined);
  return activation;
}

async function activateWorkspaceRequest(workspaceId: string): Promise<WorkspaceInfo> {
  const response = await sidecarFetch(`${BASE}/api/workspaces/${encodeURIComponent(workspaceId)}/activate`, {
    method: 'POST',
  });
  if (response.status === 404) {
    const active = await fetchWorkspace();
    if (active?.id === workspaceId) return active;
    throw new Error('Workspace switch is not supported by this Sidecar version');
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(parseApiError(body, 'Workspace switch failed'));
  }
  const body = (await response.json()) as Record<string, unknown>;
  return normalizeWorkspace(body);
}

export async function removeWorkspace(workspaceId: string): Promise<void> {
  const response = await sidecarFetch(`${BASE}/api/workspaces/${encodeURIComponent(workspaceId)}`, {
    method: 'DELETE',
  });
  if (!response.ok) throw new Error(`remove workspace failed (${response.status})`);
}

export type WorkspaceMove = { workspaceId: string; targetGroupId: string };

/** Display order and membership share one receipt and one persisted write. */
export async function reorderWorkspaces(orderedIds: string[], move?: WorkspaceMove): Promise<WorkspacesList & RepositoryGroupsList> {
  const response = await sidecarFetch(`${BASE}/api/workspaces/reorder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ordered_ids: orderedIds, ...(move ? { move: {
      workspace_id: move.workspaceId, target_group_id: move.targetGroupId,
    } } : {}) }),
  });
  if (!response.ok) throw new Error(`reorder workspaces failed (${response.status})`);
  return response.json() as Promise<WorkspacesList & RepositoryGroupsList>;
}

export async function fetchRepositoryGroups(signal?: AbortSignal): Promise<RepositoryGroupsList> {
  const response = await sidecarFetch(`${BASE}/api/repository-groups`, { signal });
  if (response.status === 404) return { groups: [] }; // Multi-project sidecars predating groups.
  if (!response.ok) throw new Error(`repository groups failed (${response.status})`);
  return response.json() as Promise<RepositoryGroupsList>;
}

export async function createRepositoryGroup(name: string): Promise<RepositoryGroup> {
  const response = await sidecarFetch(`${BASE}/api/repository-groups`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(parseApiError(body, 'Create repository group failed'));
  }
  return response.json() as Promise<RepositoryGroup>;
}

export async function updateRepositoryGroup(
  groupId: string,
  patch: Partial<Pick<RepositoryGroup, 'name' | 'collapsed' | 'workspace_ids'>>,
): Promise<RepositoryGroup> {
  const response = await sidecarFetch(`${BASE}/api/repository-groups/${encodeURIComponent(groupId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(parseApiError(body, 'Update repository group failed'));
  }
  return response.json() as Promise<RepositoryGroup>;
}

export async function deleteRepositoryGroup(groupId: string): Promise<void> {
  const response = await sidecarFetch(`${BASE}/api/repository-groups/${encodeURIComponent(groupId)}`, {
    method: 'DELETE',
  });
  if (!response.ok) throw new Error(`delete repository group failed (${response.status})`);
}

export async function fetchWorkspaceGit(runId = ''): Promise<WorkspaceGitInfo> {
  const runScope = runId.trim() ? `?run_id=${encodeURIComponent(runId.trim())}` : '';
  const response = await sidecarFetch(`${BASE}/api/workspace/git${runScope}`);
  if (response.status === 404) {
    return {
      is_git_repo: false,
      branch: null,
      branches: [],
      ahead: 0,
      behind: 0,
    };
  }
  if (!response.ok) throw new Error(`workspace git failed (${response.status})`);
  return response.json() as Promise<WorkspaceGitInfo>;
}

export async function fetchWorkspaceChanges(runId = ''): Promise<WorkspaceChangesResponse> {
  const runScope = runId.trim() ? `?run_id=${encodeURIComponent(runId.trim())}` : '';
  const response = await sidecarFetch(`${BASE}/api/workspace/changes${runScope}`);
  if (!response.ok) throw new Error(`workspace changes failed (${response.status})`);
  return response.json() as Promise<WorkspaceChangesResponse>;
}

export async function fetchWorkspaceDiff(
  path: string,
  runId = '',
): Promise<WorkspaceDiffResponse> {
  const runScope = runId.trim() ? `&run_id=${encodeURIComponent(runId.trim())}` : '';
  const response = await sidecarFetch(
    `${BASE}/api/workspace/diff?path=${encodeURIComponent(path)}${runScope}`,
  );
  if (!response.ok) throw new Error(`workspace diff failed (${response.status})`);
  return response.json() as Promise<WorkspaceDiffResponse>;
}

export async function fetchWorkspaceTree(runId = '', path = '.', signal?: AbortSignal): Promise<FileTreeNode[]> {
  const params = new URLSearchParams();
  if (runId.trim()) params.set('run_id', runId.trim());
  params.set('path', path);
  const response = await sidecarFetch(`${BASE}/api/workspace/tree?${params}`, { signal });
  if (!response.ok) {
    const body: unknown = await response.json();
    throw new Error(parseApiError(body, `文件目录读取失败（HTTP ${response.status}）`));
  }
  const body = (await response.json()) as { nodes: FileTreeNode[] };
  return body.nodes;
}

export async function searchWorkspaceFiles(query: string, runId: string, signal?: AbortSignal): Promise<{ files: FileTreeNode[]; truncated: boolean }> {
  const params = new URLSearchParams({ query, run_id: runId });
  const response = await sidecarFetch(`${BASE}/api/workspace/search?${params}`, { signal });
  if (!response.ok) {
    const body: unknown = await response.json();
    throw new Error(parseApiError(body, `文件读取失败（HTTP ${response.status}）`));
  }
  return response.json();
}

export async function fetchWorkspaceFile(path: string, runId = ''): Promise<string> {
  const runScope = runId.trim() ? `&run_id=${encodeURIComponent(runId.trim())}` : '';
  const response = await sidecarFetch(
    `${BASE}/api/workspace/file?path=${encodeURIComponent(path)}${runScope}`,
  );
  if (!response.ok) throw new Error(`read file failed (${response.status})`);
  const body = (await response.json()) as { content: string };
  return body.content;
}

export type WorkspaceFileResolveResult =
  | { ok: true; path: string; workspace_path: string; match?: string }
  | { ok: false; reason: 'not_found' | 'ambiguous' | string };

export async function resolveWorkspaceFile(
  path: string,
  runId = '',
  options: {exactOnly?: boolean} = {},
): Promise<WorkspaceFileResolveResult> {
  const runScope = runId.trim() ? `&run_id=${encodeURIComponent(runId.trim())}` : '';
  const response = await sidecarFetch(
    `${BASE}/api/workspace/file/resolve?path=${encodeURIComponent(path)}${runScope}${options.exactOnly ? '&exact_only=true' : ''}`,
  );
  if (!response.ok) throw new Error(`resolve file failed (${response.status})`);
  return (await response.json()) as WorkspaceFileResolveResult;
}

/** Normalize a message candidate through the original run-bound path service.
 * The media route intentionally requires relative paths in strict sandbox. */
export async function resolveWorkspaceMediaUrl(path: string, runId = ''): Promise<string> {
  const resolved = await resolveWorkspaceFile(path, runId, {exactOnly: true});
  if (!resolved.ok) throw new Error(`文件不存在：${path}`);
  return workspaceMediaUrl(resolved.path, runId);
}

export function readAttachmentDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`无法读取 ${file.name}。`));
    reader.onabort = () => reject(new Error(`已取消读取 ${file.name}。`));
    reader.readAsDataURL(file);
  });
}

export async function uploadRunDocumentAttachment(runId: string, file: File, draftWorkspacePath?: string): Promise<string> {
  if (file.size > 12 * 1024 * 1024 || file.size === 0) throw new Error('附件为空或超过 12 MB。');
  const encoded = (await readAttachmentDataUrl(file)).split(',', 2)[1] ?? '';
  const response = await sidecarFetch(`${BASE}/api/workspace/attachments/document`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ run_id: runId, name: file.name, content: encoded, draft_workspace_path: draftWorkspacePath }),
  });
  const result = await response.json() as {
    path?: string; detail?: string | { message?: string; message_zh?: string };
  };
  if (!response.ok || !result.path) {
    const detail = typeof result.detail === 'string' ? result.detail : result.detail?.message_zh ?? result.detail?.message;
    throw new Error(detail || '附件导入失败，请检查当前项目的授权后重试。');
  }
  return result.path;
}

export async function uploadWorkspaceAttachment(
  dataUrl: string,
  options?: { analyze?: boolean },
): Promise<{ path: string; analysis_text: string }> {
  const response = await sidecarFetch(`${BASE}/api/workspace/attachments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      data_url: dataUrl,
      analyze: options?.analyze ?? true,
    }),
  });
  if (!response.ok) {
    throw new Error(`upload attachment failed (${response.status})`);
  }
  return (await response.json()) as { path: string; analysis_text: string };
}

export async function reassignToBuilder(runId: string, instructions = 'reassign_to_builder'): Promise<void> {
  const response = await sidecarFetch(`${BASE}/api/runs/${runId}/reassign`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ instructions }),
  });
  if (!response.ok) throw new Error(`reassign failed (${response.status})`);
}

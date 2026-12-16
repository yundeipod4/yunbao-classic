import type { ClutchState } from '../types';
import { sidecarFetch, sidecarHttpUrl } from './sidecarUrl';

export interface WorktreeIsolationState {
  id: string;
  path: string;
  branch: string;
  enabled: boolean;
  dirty?: boolean;
  workspace_root?: string;
}

interface WorktreeMutationResponse {
  state: ClutchState;
  worktree?: WorktreeIsolationState;
  summary?: string;
  discarded?: boolean;
}

async function requireJson<T>(response: Response): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  const body = await response.json().catch(() => ({})) as {
    detail?: string | { message?: string; message_zh?: string };
  };
  const detail = body.detail;
  const message = typeof detail === 'string'
    ? detail
    : detail?.message_zh || detail?.message;
  throw new Error(message || `Worktree request failed (${response.status})`);
}

export async function enableSessionWorktree(
  runId: string,
): Promise<WorktreeMutationResponse> {
  const response = await sidecarFetch(sidecarHttpUrl('/api/worktree/enable'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ run_id: runId }),
  });
  return requireJson<WorktreeMutationResponse>(response);
}

export async function mergeSessionWorktree(
  runId: string,
  worktreeId: string,
): Promise<WorktreeMutationResponse> {
  const response = await sidecarFetch(
    sidecarHttpUrl(`/api/worktree/${encodeURIComponent(worktreeId)}/merge`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ run_id: runId, confirm: true }),
    },
  );
  return requireJson<WorktreeMutationResponse>(response);
}

export async function discardSessionWorktree(
  runId: string,
  worktreeId: string,
): Promise<WorktreeMutationResponse> {
  const response = await sidecarFetch(
    sidecarHttpUrl(`/api/worktree/${encodeURIComponent(worktreeId)}/discard`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ run_id: runId, confirm: true }),
    },
  );
  return requireJson<WorktreeMutationResponse>(response);
}

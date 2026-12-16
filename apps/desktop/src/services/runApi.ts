import { sidecarHttpUrl, sidecarFetch } from './sidecarUrl';
import { discardComposerDraft } from './composerDraft';
import type { YunbaoPragmaTaskRef } from '@yunbao/workstation-shared-types';
import type { TaskNoteMaterial } from '../types';

export interface SessionRecord {
  run_id: string;
  /** Absent for legacy Clutch; never inferred from actor/title/current project. */
  runtime_ref?: YunbaoPragmaTaskRef;
  workspace_id?: string;
  workspace_name?: string;
  title?: string;
  /** Optional G2 search projection; Clutch adapters may supply the latest user prompt. */
  last_prompt?: string;
  workflow_id: string;
  status: string;
  started_at: string;
  ended_at?: string;
  archived?: boolean; // 归档：打开=只读，普通侧栏隐藏，设置中恢复。
  archived_at?: string | null; // Legacy archives may have no recorded archive time.
  frozen?: boolean; // 任务树冻结：仍可查看，但禁止继续执行
  // #65 handoff 任务链：chain_id 链标识（首段=自身 run_id）/segment 段号/
  // handoff_from 交接来源段/handed_off_to 已交接去向（原段标记）。无字段=单段。
  chain_id?: string;
  segment?: number;
  handoff_from?: string;
  handed_off_to?: string;
  /** H2：本段的交接摘要（从上一段接手时的五节摘要，右栏谱系可回看） */
  handoff_summary?: string;
  /** #76：笔记陪写会话持久标记（主真源）——侧栏隐藏、笔记入口呼吸徽标判定 */
  is_notes?: boolean;
  /** 会话所属产品域。笔记陪写不是任务，不能进入任务分享、接续、分支或交接。 */
  conversation_scope?: 'task' | 'note_companion';
  /** note_companion 所属笔记；任务会话没有该字段。 */
  note_path?: string;
  /** #81 分支：源 run（任务带/任务树归组）与分叉点消息 id */
  branch_of?: string;
  forked_at?: string;
  /** 从原任务树拆分为独立任务时保留来源，供历史说明，不参与当前树连接。 */
  detached_from?: string;
  detached_from_chain?: string;
}

/** @deprecated use SessionRecord */
export type RunHistoryRecord = SessionRecord;

/** ISO timestamp used for recent-first session ordering. */
export function sessionActivityAt(session: SessionRecord): string {
  return session.ended_at || session.started_at || '';
}

export async function fetchSessions(workspaceId?: string): Promise<SessionRecord[]> {
  const query = workspaceId ? `?workspace_id=${encodeURIComponent(workspaceId)}` : '';
  const response = await sidecarFetch(sidecarHttpUrl(`/api/runs/history${query}`));
  if (!response.ok) {
    throw new Error(`Failed to load sessions (${response.status})`);
  }
  const body = (await response.json()) as { runs: SessionRecord[] };
  return body.runs;
}

/** @deprecated use fetchSessions */
export const fetchRunHistory = fetchSessions;

export interface SessionPageQuery {
  query: string;
  workspaceIds: string[];
  archived?: boolean;
  activityAfter?: number;
  activityBefore?: number;
}

export interface SessionPage<T> {
  runs: T[];
  total: number;
  has_more: boolean;
  next_cursor: string | null;
}

export type SessionSelection = Pick<SessionRecord, 'run_id' | 'archived'>;

/** Management only; the main sidebar continues to own its existing snapshot. */
export async function fetchSessionPage<T extends SessionSelection = SessionRecord>(
  filters: SessionPageQuery,
  options: { page?: number; pageSize: number; idsOnly?: boolean; cursor?: string; signal: AbortSignal },
): Promise<SessionPage<T>> {
  const query = new URLSearchParams({ page_size: String(options.pageSize), page: String(options.page ?? 1), q: filters.query });
  for (const id of filters.workspaceIds) query.append('workspace_ids', id);
  if (filters.archived !== undefined) query.set('archived', String(filters.archived));
  if (filters.activityAfter !== undefined) query.set('activity_after', String(filters.activityAfter));
  if (filters.activityBefore !== undefined) query.set('activity_before', String(filters.activityBefore));
  if (options.idsOnly) query.set('fields', 'ids');
  if (options.cursor) query.set('cursor', options.cursor);
  const response = await sidecarFetch(sidecarHttpUrl(`/api/runs/history?${query}`), { signal: options.signal });
  await requireSessionActionResponse(response, '读取会话列表');
  return response.json() as Promise<SessionPage<T>>;
}

export type SessionRuntimeIdentity =
  | { run_id: string; runtime: 'clutch'; runtime_ref: null }
  | { run_id: string; runtime: 'pragma'; runtime_ref: YunbaoPragmaTaskRef };

export async function fetchSessionRuntime(runId: string, signal?: AbortSignal): Promise<SessionRuntimeIdentity> {
  const response = await sidecarFetch(sidecarHttpUrl(`/api/runs/${encodeURIComponent(runId)}/runtime`), { signal });
  await requireSessionActionResponse(response, '读取任务来源');
  return response.json() as Promise<SessionRuntimeIdentity>;
}

async function requireSessionActionResponse(response: Response, action: string): Promise<void> {
  if (response.ok) return;
  const body = await response.json().catch(() => null);
  const detail = body?.detail;
  throw new Error(typeof detail === 'string' ? detail
    : detail?.message_zh ?? detail?.message ?? `${action}失败（HTTP ${response.status}），请重试。`);
}

/** 归档/取消归档（#51）：归档=只读+云图隐藏，数据永久保留可恢复。 */
export async function archiveSession(runId: string, archived: boolean): Promise<boolean> {
  const response = await sidecarFetch(sidecarHttpUrl('/api/sessions/archive'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ run_id: runId, archived }),
  });
  await requireSessionActionResponse(response, archived ? '归档会话' : '取消归档');
  return true;
}

export async function freezeSession(runId: string, frozen: boolean): Promise<boolean> {
  const response = await sidecarFetch(sidecarHttpUrl('/api/sessions/freeze'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ run_id: runId, frozen }),
  });
  return response.ok;
}

export async function detachSessionTree(
  runId: string,
): Promise<{ affected_run_ids: string[] } | null> {
  const response = await sidecarFetch(sidecarHttpUrl('/api/sessions/detach'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ run_id: runId }),
  }).catch(() => null);
  if (!response?.ok) return null;
  return response.json() as Promise<{ affected_run_ids: string[] }>;
}

export async function deleteSessionTree(
  runId: string,
  taskNotesConfirmations?: Record<string, import('@yunbao/workstation-shared-types').TaskNoteClearConfirmation>,
): Promise<{ deleted_run_ids: string[] } | null> {
  const response = await sidecarFetch(sidecarHttpUrl('/api/sessions/tree/delete'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ run_id: runId, ...(taskNotesConfirmations ? { task_notes_confirmations: taskNotesConfirmations } : {}) }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.detail?.message_zh ?? body?.detail?.message ?? `删除会话失败（HTTP ${response.status}），请重新核对后再确认。`);
  }
  const result = await response.json() as { deleted_run_ids: string[] };
  result.deleted_run_ids.forEach(discardComposerDraft);
  return result;
}

/** #81 分支（S2c 新想法怕污染）：全量或截到选定消息复制开新窗；原线不封棒。 */
export async function forkSession(
  sourceRunId: string,
  atMessageId?: string,
): Promise<{ run_id: string } | null> {
  const response = await sidecarFetch(sidecarHttpUrl('/api/sessions/fork'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source_run_id: sourceRunId, at_message_id: atMessageId ?? '' }),
  });
  await requireSessionActionResponse(response, '分叉会话');
  return (await response.json()) as { run_id: string };
}

export async function generateHandoffSummary(runId: string, options: {
  modelId: string;
  material?: TaskNoteMaterial;
  signal?: AbortSignal;
}): Promise<{ summary: string; package?: string }> {
  const response = await sidecarFetch(sidecarHttpUrl('/api/yunbao/handoff/summary'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: options.signal,
    body: JSON.stringify({ run_id: runId, model_id: options.modelId,
      ...(options.material ? { task_note_materials: [options.material] } : {}) }),
  });
  const body = (await response.json().catch(() => ({}))) as {
    summary?: string;
    package?: string;
    detail?: { message?: string; message_zh?: string } | string;
  };
  if (!response.ok || !body.summary?.trim()) {
    throw new Error(typeof body.detail === 'string' ? body.detail
      : body.detail?.message_zh ?? body.detail?.message ?? '交接摘要生成失败，请稍后重试');
  }
  if (options.material && !body.package) throw new Error('交接材料未随摘要返回，请重试；原选材已保留');
  return { summary: body.summary, ...(body.package ? { package: body.package } : {}) };
}

export async function rewindFileWrites(
  runId: string,
  count = 1,
): Promise<{
  run_id: string;
  restored: Array<{ path: string; restored: boolean }>;
  remaining_snapshots: number;
  detail: string;
}> {
  const response = await sidecarFetch(
    sidecarHttpUrl(`/api/runs/${encodeURIComponent(runId)}/rewind`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ count }),
    },
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      detail?: string | { message?: string };
    };
    const detail = typeof body.detail === 'string'
      ? body.detail
      : body.detail?.message;
    throw new Error(detail ?? `rewind failed (${response.status})`);
  }
  return response.json();
}

/** #72 会话重命名：手动定名后 autoTitle 门控不再覆盖。 */
export async function renameSession(runId: string, title: string): Promise<boolean> {
  const response = await sidecarFetch(sidecarHttpUrl('/api/sessions/rename'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ run_id: runId, title }),
  });
  await requireSessionActionResponse(response, '重命名会话');
  return true;
}

export async function createSession(input: {
  run_id: string;
  title?: string;
  workflow_id?: string;
  open?: boolean; // 工作集成员（当前打开的对话）→ 后端恒保留不 prune，立即可见于侧栏
  status?: string; // 新建空会话=idle（不谎报 running）
  chain_id?: string; // #65 handoff：新段落链（后端会反写原段 handed_off_to）
  segment?: number;
  handoff_from?: string;
  handoff_summary?: string;
  is_notes?: boolean; // #76：笔记陪写会话持久标记（record 主真源）
  conversation_scope?: 'task' | 'note_companion';
  note_path?: string;
}): Promise<SessionRecord> {
  const response = await sidecarFetch(sidecarHttpUrl('/api/sessions'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const message = (body as { detail?: { message?: string } }).detail?.message || 'Failed to create session';
    throw new Error(message);
  }
  return response.json() as Promise<SessionRecord>;
}

export async function startWorkflowRun(
  runId: string,
  workflowId: string,
  instruction: string,
  clientMessageId?: string | null,
  taskNoteMaterials?: readonly TaskNoteMaterial[],
  modelId?: string,
  skillInvocations?: readonly string[],
): Promise<{ run_id: string; status: string; state: import('../types').ClutchState }> {
  const response = await sidecarFetch(sidecarHttpUrl(`/api/runs/${runId}/start`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      workflow_id: workflowId,
      skill_invocations: skillInvocations?.length ? skillInvocations : undefined,
      instruction,
      model_id: modelId,
      client_message_id: clientMessageId || undefined,
      task_note_materials: taskNoteMaterials?.length ? taskNoteMaterials : undefined,
    }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const message = (body as { detail?: { message?: string } }).detail?.message || `Failed to start workflow (${response.status})`;
    throw new Error(message);
  }
  return response.json() as Promise<{ run_id: string; status: string; state: import('../types').ClutchState }>;
}

export async function fetchRunState(
  runId: string,
  signal?: AbortSignal,
  pageMessages = false,
): Promise<{ run_id: string; state: import('../types').ClutchState }> {
  const query = pageMessages ? '?message_page=1' : '';
  const response = await sidecarFetch(sidecarHttpUrl(`/api/runs/${encodeURIComponent(runId)}/state${query}`), { signal });
  if (!response.ok) {
    throw new Error(`Failed to load session state (${response.status})`);
  }
  return response.json() as Promise<{ run_id: string; state: import('../types').ClutchState }>;
}

export async function compactRun(runId: string): Promise<{
  run_id: string;
  compacted: boolean;
  message_count: number;
  session_tokens: number;
  conversation_scope: 'task' | 'note_companion';
  detail: string;
}> {
  const response = await sidecarFetch(
    sidecarHttpUrl(`/api/runs/${encodeURIComponent(runId)}/compact`),
    { method: 'POST' },
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      detail?: string | { message?: string };
    };
    const detail = typeof body.detail === 'string'
      ? body.detail
      : body.detail?.message;
    throw new Error(detail ?? `compact failed (${response.status})`);
  }
  return response.json();
}

export async function deleteSession(runId: string): Promise<void> {
  const response = await sidecarFetch(sidecarHttpUrl(`/api/runs/${encodeURIComponent(runId)}`), {
    method: 'DELETE',
  });
  if (!response.ok) {
    throw new Error(`Failed to delete session (${response.status})`);
  }
  discardComposerDraft(runId);
}

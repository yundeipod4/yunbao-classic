import { sidecarFetch, sidecarHttpUrl } from './sidecarUrl';

export interface ScheduledTask {
  id: string;
  title: string;
  prompt: string;
  interval_sec: number;
  enabled: boolean;
  in_flight?: boolean;
  run_agent_turn: boolean;
  agent_id?: string;
  workspace_path?: string;
  next_fire_at?: number | null;
  last_fired_at?: string | null;
  last_status?: 'off' | 'waiting' | 'running' | 'notifying' | 'notified' | 'completed' | 'failed' | 'awaiting_human' | 'interrupted';
  last_output?: string;
  last_run_id?: string;
  last_error?: string;
  last_error_code?: string;
}

export interface ScheduledTaskEvent {
  id: string;
  task_id: string;
  title: string;
  status: 'notified' | 'completed' | 'failed' | 'awaiting_human';
  output?: string;
  run_id?: string;
  error?: string;
  error_code?: string;
  timestamp: string;
}

async function jsonOrThrow<T>(response: Response): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  const body = await response.json().catch(() => ({})) as { detail?: string };
  throw new Error(body.detail || `Scheduled task request failed (${response.status})`);
}

export async function listScheduledTasks(): Promise<ScheduledTask[]> {
  const response = await sidecarFetch(sidecarHttpUrl('/api/scheduled-tasks'));
  const body = await jsonOrThrow<{ tasks?: ScheduledTask[] }>(response);
  return body.tasks ?? [];
}

export async function listScheduledTaskEvents(): Promise<ScheduledTaskEvent[]> {
  const response = await sidecarFetch(sidecarHttpUrl('/api/scheduled-tasks/events'));
  const body = await jsonOrThrow<{ events?: ScheduledTaskEvent[] }>(response);
  return body.events ?? [];
}

export async function createScheduledTask(body: {
  title?: string;
  prompt: string;
  interval_sec: number;
  enabled?: boolean;
  confirm?: boolean;
  run_agent_turn?: boolean;
  agent_id?: string;
  workspace_path?: string;
}): Promise<ScheduledTask> {
  const response = await sidecarFetch(sidecarHttpUrl('/api/scheduled-tasks'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await jsonOrThrow<{ task: ScheduledTask }>(response);
  return payload.task;
}

export async function setScheduledTaskEnabled(
  taskId: string,
  enabled: boolean,
): Promise<ScheduledTask> {
  const response = await sidecarFetch(
    sidecarHttpUrl(`/api/scheduled-tasks/${encodeURIComponent(taskId)}/${enabled ? 'enable' : 'disable'}`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: enabled ? JSON.stringify({ confirm: true }) : undefined,
    },
  );
  const payload = await jsonOrThrow<{ task: ScheduledTask }>(response);
  return payload.task;
}

export async function deleteScheduledTask(taskId: string): Promise<void> {
  const response = await sidecarFetch(
    sidecarHttpUrl(`/api/scheduled-tasks/${encodeURIComponent(taskId)}`),
    { method: 'DELETE' },
  );
  await jsonOrThrow(response);
}

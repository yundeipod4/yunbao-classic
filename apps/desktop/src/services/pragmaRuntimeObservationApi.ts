import type { PragmaObservationEvent } from './pragmaRuntimeObservation';
import type { YunbaoMemberTarget } from '@yunbao/workstation-shared-types';
import { sidecarFetch, sidecarHttpUrl } from './sidecarUrl';

export function isPragmaHostInactive(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'PRAGMA_HOST_NOT_ACTIVE'
    && 'status' in error && error.status === 409;
}

/** Authenticated, disposable observation of the existing Host; no reconnect,
 * task resubmission, stop command, cold reader or token persistence here. */
export async function observePragmaRuntime(runId: string, signal: AbortSignal,
  onEvent: (event: PragmaObservationEvent) => void, member?: YunbaoMemberTarget): Promise<void> {
  const query = member ? `?${new URLSearchParams({ execution_id: member.executionId, invocation_id: member.invocationId })}` : '';
  const response = await sidecarFetch(sidecarHttpUrl(`/api/runs/${encodeURIComponent(runId)}/runtime/watch${query}`), { signal });
  if (!response.ok) {
    const body = await response.json();
    throw Object.assign(new Error(body?.detail?.message ?? `任务观察失败（HTTP ${response.status}）`), {
      code: body?.detail?.code, status: response.status,
    });
  }
  if (!response.body) throw new Error('任务观察响应缺少事件流。');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let terminal = false;
  const consume = (line: string) => {
    if (!line.trim()) return;
    const event = JSON.parse(line) as PragmaObservationEvent;
    if (terminal || !['source', 'output', 'execution', 'mission', 'done', 'error'].includes(event.kind)
      || (event.kind === 'error' ? !event.error?.code || !event.error?.message : !event.value)) {
      throw new Error('任务观察帧无效，已停止观察但未停止任务。');
    }
    terminal = event.kind === 'done' || event.kind === 'error';
    onEvent(event);
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      lines.forEach(consume);
      if (buffer.length > 4 * 1024 * 1024) throw new Error('任务观察帧超过原传输限制。');
      if (done) break;
    }
    consume(buffer);
    if (!terminal) throw new Error('任务观察连接提前断开；已显示片段保留，任务状态待核对。');
  } finally {
    reader.releaseLock();
  }
}

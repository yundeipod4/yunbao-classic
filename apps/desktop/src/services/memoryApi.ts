/** 统一记忆底座 API（#30 记忆融合）：@接续对话选择器数据源。 */

import { SIDECAR_BASE as BASE, sidecarFetch } from './sidecarUrl';
import { setPendingConversationContinuation } from './yunbaoConversationContext';

export interface MemoryConversation {
  run_id: string;
  title: string;
  preview: string;
  updated_at: number;
  message_count: number;
}

/** 最近对话列表（读 memory.sqlite），给 @接续选择器用。 */
export async function listMemoryConversations(limit = 50): Promise<MemoryConversation[]> {
  try {
    const res = await sidecarFetch(`${BASE}/api/memory/conversations?limit=${limit}`);
    if (!res.ok) return [];
    const data = (await res.json()) as { conversations?: MemoryConversation[] };
    return data.conversations ?? [];
  } catch {
    return [];
  }
}

/** #44 全文搜索（服务端 body_lower 检索，port 云宝）：空串等价于最近列表。 */
export async function searchMemoryConversations(query: string, limit = 50): Promise<MemoryConversation[]> {
  const q = query.trim();
  if (!q) return listMemoryConversations(limit);
  try {
    const res = await sidecarFetch(`${BASE}/api/memory/search?q=${encodeURIComponent(q)}&limit=${limit}`);
    if (!res.ok) return [];
    const data = (await res.json()) as { conversations?: MemoryConversation[] };
    return data.conversations ?? [];
  } catch {
    return [];
  }
}

/** 选定一段历史对话接续：下一条消息会带上它作为上下文（消费一次）。 */
export function setContinueFrom(runId: string): void {
  setPendingConversationContinuation(runId);
}

/** 记一次对话打开（回访计数 +1）——云宝显著度公式的金标准信号，云图节点越回访越大越亮。 */
export function bumpConversationOpen(runId: string): void {
  if (!runId) return;
  try {
    void sidecarFetch(`${BASE}/api/memory/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ run_id: runId }),
    }).catch(() => {});
  } catch {
    /* 回访计数失败静默，不影响打开 */
  }
}

import type { ToolStep, YunbaoOrderedBlock } from '../../types';
import { toolArgumentsForStep, toolLeafName } from '../../services/toolSemantics';

export type WebSourceCall = {
  id: string;
  kind: 'search' | 'fetch';
  status: ToolStep['status'];
  url?: string;
  result?: ToolStep['result'];
};
export type WebSourceEntry = {
  id: string; url?: string; title: string;
  status: 'hit' | 'read' | 'truncated' | 'failed' | 'unavailable';
  note?: string;
};
function httpUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* Non-URLs from external receipts are not navigable sources. */ }
}
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}
/** Projection of existing calls only; no second transcript or result storage. */
export function projectWebSourceCalls(blocks: readonly YunbaoOrderedBlock[]): WebSourceCall[] {
  const calls = new Map<string, WebSourceCall>();
  for (const block of blocks) {
    if (block.kind !== 'tool' || !('id' in block.payload)) continue;
    const step = block.payload;
    const name = toolLeafName(step.tool).toLowerCase();
    if (name !== 'web_fetch' && name !== 'web_search') continue;
    calls.set(step.id, {
      id: step.id, kind: name === 'web_fetch' ? 'fetch' : 'search', status: step.status,
      url: step.result?.status === 'withheld' ? undefined : httpUrl(toolArgumentsForStep(step).url),
      result: step.result,
    });
  }
  return [...calls.values()];
}
/** Decode the original saved receipt, never the model's prose or cropped UI preview. */
export function webSourceReceipt(call: WebSourceCall, value: unknown): WebSourceEntry[] {
  const retained = record(value);
  const unavailable = (note: string, privateBody = false): WebSourceEntry[] => [{
    id:call.id, url:privateBody ? undefined : call.url,
    title:privateBody ? '网页工具回执' : call.url ?? '网页工具回执', status:'unavailable', note,
  }];
  if (call.result?.status === 'withheld' || retained?.status === 'withheld') {
    return unavailable('含敏感标记，未保留正文', true);
  }
  if (call.status === 'failed' || call.status === 'cancelled') return [{
    id:call.id, url:call.url, title:call.url ?? '网页工具调用', status:'failed',
    note:call.status === 'cancelled' ? '调用已取消' : '工具执行失败，可展开原工具检查原因',
  }];
  if (call.status !== 'completed') return unavailable('调用尚未完成');
  if (retained?.status !== 'complete' || typeof retained.text !== 'string') {
    return unavailable(retained?.status === 'truncated' ? '保存的回执已截断，不能推定完整来源' : '原回执未保留');
  }
  let payload: Record<string, unknown> | null;
  try { payload = record(JSON.parse(retained.text)); }
  catch { return unavailable('回执不是完整的网页结果 JSON'); }
  if (!payload) return unavailable('回执格式无法识别');
  if (call.kind === 'search' || payload.redirected_from_web_fetch === true) {
    if (!Array.isArray(payload.results)) return unavailable('回执缺少搜索结果列表');
    const seen = new Set<string>();
    const hits = payload.results.flatMap((item): WebSourceEntry[] => {
      const row = record(item), url = httpUrl(row?.url);
      if (!url || seen.has(url)) return [];
      seen.add(url);
      return [{ id: `${call.id}:${url}`, url, title:typeof row?.title === 'string' ? row.title : url,
        status:'hit', note:'仅搜索命中，不代表已抓取正文' }];
    });
    return hits.length ? hits : unavailable('搜索未返回可展示的 HTTP 来源');
  }
  const url = httpUrl(payload.url);
  if (!url || typeof payload.status !== 'number') return unavailable('回执缺少 URL 或 HTTP 状态');
  if (payload.status < 200 || payload.status >= 300) return [{
    id:call.id,url,title:url,status:'failed',note:`HTTP ${payload.status}`,
  }];
  if (typeof payload.text !== 'string' || typeof payload.truncated !== 'boolean') {
    return unavailable('回执缺少正文或截断标记');
  }
  return [{ id:call.id,url,title:url,status:payload.truncated ? 'truncated' : 'read',
    note:`HTTP ${payload.status} · ${payload.text.length} 字符 · 不代表内容已核验` }];
}

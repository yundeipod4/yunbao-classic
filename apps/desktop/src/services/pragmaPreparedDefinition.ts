import type { QuestionItem } from '../types';
import { sidecarFetch, sidecarHttpUrl } from './sidecarUrl';

export type PreparedDefinitionTarget = NonNullable<QuestionItem['preparedDefinitions']>;
export interface PreparedDefinitionChunk {
  changeSetId: string;
  ref: string;
  kind: 'created' | 'updated';
  source: { content: string; offset: number; sizeChars: number; totalChars: number; complete: boolean; nextOffset?: number };
}

export async function readPreparedDefinition(target: PreparedDefinitionTarget, ref: string,
  offset: number, signal: AbortSignal): Promise<PreparedDefinitionChunk> {
  const query = new URLSearchParams({ execution_id: target.executionId, interaction_id: target.interactionId,
    ref, offset: String(offset) });
  const response = await sidecarFetch(sidecarHttpUrl(`/api/runs/${encodeURIComponent(target.runId)}/runtime/prepared-definition?${query}`), { signal });
  const body = await response.json();
  if (!response.ok) throw new Error(body?.detail?.message ?? `配置读取失败（HTTP ${response.status}）`);
  return body as PreparedDefinitionChunk;
}

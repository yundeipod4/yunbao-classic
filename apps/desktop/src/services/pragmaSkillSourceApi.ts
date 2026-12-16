import type { SkillReadProvenance, YunbaoSkillSourceTarget } from '@yunbao/workstation-shared-types';
import { sidecarFetch, sidecarHttpUrl } from './sidecarUrl';

/** Read through the original Mission receipt, never an arbitrary filesystem path. */
export async function fetchPragmaSkillSource(runId: string, target: YunbaoSkillSourceTarget): Promise<{
  name: string; content: string; key: string; nativeRevision: NonNullable<SkillReadProvenance['nativeRevision']>;
}> {
  const params = new URLSearchParams({ execution_id: target.executionId,
    invocation_id: target.invocationId, sequence: String(target.sequence) });
  const response = await sidecarFetch(sidecarHttpUrl(`/api/runs/${encodeURIComponent(runId)}/runtime/skill-source?${params}`));
  const body = await response.json();
  if (!response.ok) throw new Error(body?.detail?.message ?? `原方法读取失败（HTTP ${response.status}）`);
  return body;
}

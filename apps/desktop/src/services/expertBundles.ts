import type { ExpertTeamDraft, ProjectExpert, WorkmethodBundleImport, WorkmethodBundleResult, WorkmethodBundleReview, WorkmethodRequirement } from '@yunbao/workstation-shared-types';
import { fetchExpertTeamLibrary, fetchExpertFlowSource, prepareProjectExpert, prepareSavedTeam } from './expertTeamLibrary';
import { prepareNativeFlow } from './expertFlowPreparation';
import { sidecarFetch, sidecarHttpUrl } from './sidecarUrl';

export class BundleImportError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
async function post<T>(path: '/api/expert-teams/bundles/import-review' | '/api/expert-teams/bundles/import', body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await sidecarFetch(sidecarHttpUrl(path), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  const value = await response.json();
  if (!response.ok) {
    const detail = value?.detail;
    const message = typeof detail === 'string' ? detail : Array.isArray(detail)
      ? detail.map(item => item.msg).join('；') : detail?.message;
    throw new BundleImportError(message ?? `导入请求失败（HTTP ${response.status}）`, response.status);
  }
  return value;
}
export async function reviewWorkmethodBundle(content: string, signal?: AbortSignal): Promise<WorkmethodBundleReview> {
  const library = await fetchExpertTeamLibrary(signal);
  return post('/api/expert-teams/bundles/import-review', { content_base64: content, base_revision: library.revision }, signal);
}
export async function importWorkmethodBundle(request: WorkmethodBundleImport): Promise<WorkmethodBundleResult> {
  const result = await post<WorkmethodBundleResult>('/api/expert-teams/bundles/import', request);
  // A successful transport without its publication result is still unknown.
  if (result?.snapshot?.projectId !== 'workmethods' || result.snapshot.revision !== request.base_revision + 1
    || !Array.isArray(result.snapshot.resources) || !Array.isArray(result.roots) || !result.roots.length
    || !Array.isArray(result.unresolvedRequirements) || !Array.isArray(result.unboundExperts)) {
    throw new Error('尚未收到完整导入回执，请核对原请求；不会另建一份导入。');
  }
  return result;
}
export function readWorkmethodFile(file: File): Promise<string> {
  if (file.size > 32 * 1024 * 1024) return Promise.reject(new Error('工作方式包不能超过 32 MiB。'));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('无法读取所选工作方式包，请重新选择。'));
    reader.onabort = () => reject(new Error('文件读取已取消。'));
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(file);
  });
}
export function bundleResource(review: Pick<WorkmethodBundleReview, 'resources'>, ref: string) {
  const kinds: Record<string, string> = { expert: 'Expert', team: 'ExpertTeam', flow: 'Flow', capability: 'Capability', 'context-store': 'ContextStore', 'runtime-profile': 'RuntimeProfile' };
  const [kind, id] = ref.split(':');
  return review.resources.find(item => item.kind === kinds[kind] && item.metadata.id === id);
}

/** Presentation only: authoring-catalog appends an SDK ID for unique dependency
 * names; native copies retain that suffix even after identity remapping. Keep
 * authored titles/copy markers and every requirement/ref/key unchanged. */
export function bundleRequirementName(review: WorkmethodBundleReview, requirement: WorkmethodRequirement) {
  const payload = review.skillPayloads.find(item => item.requirementId === requirement.id);
  if (payload) return payload.name;
  const owner = bundleResource(review, requirement.ownerRef);
  if (!owner) return requirement.name;
  const { name, tags } = owner.metadata;
  if ((owner.kind === 'Capability' || owner.kind === 'RuntimeProfile')
      && tags?.includes('yunbao-managed') && tags.includes('default-agent-option')) {
    return name.replace(/(.+) · [0-9a-hjkmnp-tv-z]{16}((?: \(copy(?: \d+)?\))*)$/u, '$1$2');
  }
  return name;
}

/** Reuse the original task preparers, pinned to the accepted import revision.
 * Unlike favorites, this action must not read today's library head. */
export async function prepareImportedWorkmethod(ref: string, revision: number, workspaceId: string, modelId: string): Promise<{ initial: ExpertTeamDraft; experts: ProjectExpert[] }> {
  const source = { projectId: 'workmethods' as const, ref, revision };
  if (ref.startsWith('flow:')) return { initial: prepareNativeFlow(await fetchExpertFlowSource(source), workspaceId), experts: [] };
  const library = await fetchExpertTeamLibrary(undefined, revision);
  if (ref.startsWith('expert:')) {
    const expert = library.experts.find(item => item.projectSource.ref === ref && item.projectSource.revision === revision);
    if (expert) return { initial: prepareProjectExpert(expert, workspaceId), experts: library.experts };
  } else if (ref.startsWith('team:')) {
    const team = library.teams.find(item => item.source.ref === ref && item.source.revision === revision);
    if (team) return { initial: prepareSavedTeam(team, workspaceId, modelId, library.experts), experts: library.experts };
  }
  throw new Error('导入对象的原修订不可用，请核对来源；未改为最新版本或启动任务。');
}
export function bundleResourceLabel(kind: string) {
  return ({ Expert: '专家', ExpertTeam: '专家团', Flow: '流程', Capability: '方法与工具', ContextStore: '资料', RuntimeProfile: '模型环境' } as Record<string, string>)[kind] ?? kind;
}

/** Only offer bindings this Host actually supports; never guess by display name. */
export function bundleBindingOptions(review: WorkmethodBundleReview, requirement: WorkmethodRequirement) {
  const owner = bundleResource(review, requirement.ownerRef);
  if (!owner || !review.environmentOptions) return [];
  if (requirement.kind === 'runtime' && owner.kind === 'RuntimeProfile' && owner.spec.adapter === 'pragma.runtime.profile@v1') {
    return review.environmentOptions.models.map(model => ({ value: model.key, label: `${model.name} · ${model.providerName}`, kind: 'runtime' as const, model }));
  }
  if (requirement.kind !== 'binding' || requirement.path.join('.') !== 'spec.binding') return [];
  if (owner.kind === 'ContextStore' && owner.spec.adapter === 'pragma.context.host@v1') return [{ value: 'task-file', label: '准备任务时选择资料文件', kind: 'task-file' as const }];
  if (owner.kind !== 'Capability' || owner.spec.adapter !== 'pragma.capability.host@v1') return [];
  const consumers = review.resources.filter(item => item.kind === 'Expert').flatMap(item =>
    (item.spec.capabilities as Array<{ ref: string; kind: string; tools?: string[] }>).filter(capability => capability.ref === requirement.ownerRef));
  if (!consumers.length) return [];
  if (consumers.every(item => item.kind === 'skill')) {
    const key = (owner.spec.config as { key: string }).key;
    return [
      ...review.environmentOptions.skills.filter(item => item.key === key).map(item => ({ value: 'skill', kind: 'skill' as const, key, label: `使用本机方法：${item.name}` })),
      ...(review.skillPayloads.some(item => item.requirementId === requirement.id) ? [{ value: 'skill-payload', label: '安装并绑定包内方法', kind: 'skill-payload' as const }] : []),
    ];
  }
  if (consumers.every(item => item.kind === 'tools' && (item.tools ?? []).every(name => review.environmentOptions!.toolNames.includes(name)))) {
    return [{ value: 'tools', label: '使用云宝工具（执行时按任务权限）', kind: 'tools' as const }];
  }
  return [];
}

import type { ExpertRoleTaskDraft, ExpertTeamLibrary, ExpertFlowSource, SavedTeamSource, ProjectExpert, SavedExpertTeam, SaveExpertTeamRequest } from '@yunbao/workstation-shared-types';
import type { CreateProjectExpertRequest, NewExpertOptions, ProjectExpertEditorOptions, SaveProjectExpertRequest } from '@yunbao/workstation-shared-types';
import { AUTHORING_EXPERT_ID } from '@yunbao/workstation-shared-types';
import { sidecarFetch, sidecarHttpUrl } from './sidecarUrl';

export class ExpertTeamSaveError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export function prepareExpertAuthoring(workspaceId: string, modelId: string, expert?: ProjectExpert): ExpertRoleTaskDraft {
  return { builtin: 'authoring', executorKind: 'expert', workspaceId,
    coordinator: { expertId: AUTHORING_EXPERT_ID, modelId }, members: [], instructions: '', permissionMode: 'auto_edit',
    ...(expert ? { authoringTarget: { source: expert.projectSource, name: expert.name, avatar: expert.avatar } } : {}) };
}

/** Same product API for both shells. The SDK owns definitions and revisions. */
export async function fetchExpertTeamLibrary(signal?: AbortSignal, revision?: number): Promise<ExpertTeamLibrary> {
  const query = revision === undefined ? '' : `?revision=${revision}`;
  const response = await sidecarFetch(sidecarHttpUrl(`/api/expert-teams/library${query}`), { signal });
  const value = await response.json();
  if (!response.ok) throw new Error(value?.detail?.message ?? `团队读取失败（HTTP ${response.status}）`);
  return value;
}

export async function saveExpertTeam(request: SaveExpertTeamRequest): Promise<ExpertTeamLibrary> {
  return postProject('/api/expert-teams/library', request);
}

export function readNewExpertOptions(signal: AbortSignal): Promise<NewExpertOptions> {
  return postProject('/api/expert-teams/expert-editor/new', {}, signal);
}

export function createProjectExpert(request: CreateProjectExpertRequest): Promise<ExpertTeamLibrary> {
  return postProject('/api/expert-teams/expert-editor/create', request);
}

export function readProjectExpertEditor(source: SavedTeamSource, signal: AbortSignal): Promise<ProjectExpertEditorOptions> {
  return postProject('/api/expert-teams/expert-editor', source, signal);
}

export function saveProjectExpert(request: SaveProjectExpertRequest): Promise<ExpertTeamLibrary> {
  return postProject('/api/expert-teams/expert-editor/publish', request);
}

async function postProject<T>(path: string, request: object, signal?: AbortSignal): Promise<T> {
  const response = await sidecarFetch(sidecarHttpUrl(path), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal,
  });
  const value = await response.json();
  if (!response.ok) {
    const detail = value?.detail;
    const message = Array.isArray(detail)
      ? detail.map(issue => `${issue.loc.slice(1).join('.')}: ${issue.msg}`).join('; ')
      : typeof detail === 'string' ? detail : detail?.message;
    throw new ExpertTeamSaveError(message ?? `保存失败（HTTP ${response.status}），请核对原保存请求。`, response.status);
  }
  return value;
}

/** Preserve the selected revision and original node definitions; never run it. */
export async function fetchExpertFlowSource(source: SavedTeamSource, signal?: AbortSignal): Promise<ExpertFlowSource> {
  const response = await sidecarFetch(sidecarHttpUrl('/api/expert-teams/flow-source'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(source), signal,
  });
  const value = await response.json();
  if (!response.ok) {
    const detail = value?.detail;
    const message = Array.isArray(detail) ? detail.map(issue => `${issue.loc.slice(1).join('.')}: ${issue.msg}`).join('; ')
      : typeof detail === 'string' ? detail : detail?.message;
    throw new Error(message ?? `流程来源读取失败（HTTP ${response.status}）`);
  }
  return value;
}

export function prepareSavedTeam(saved: SavedExpertTeam, workspaceId: string, modelId: string, experts: readonly ProjectExpert[] = []): ExpertRoleTaskDraft {
  if (saved.missingRefs.length) throw new Error('团队引用的专家已删除或不可用，请先核对成员。');
  const role = (expertId: string) => ({ expertId, modelId: experts.find(item => item.id === expertId)?.runtime?.providerId
    ?? (expertId.startsWith('pragma:') ? '' : modelId) });
  return { workspaceId, source: saved.source, instructions: saved.instructions,
    ...(saved.contextSources?.some(item => item.kind === 'task-file') ? { contextSources: saved.contextSources
      .filter(item => item.kind === 'task-file').map(item => ({ ref: item.ref!, name: item.name, required: item.required, path: '' })) } : {}),
    coordinator: role(saved.coordinatorId), members: saved.memberIds.map(role), permissionMode: 'read_only' };
}

/** Same preparation/acceptance owner; model and source belong to this Expert. */
export function prepareProjectExpert(expert: ProjectExpert, workspaceId: string): ExpertRoleTaskDraft {
  return { executorKind: 'expert', workspaceId, source: expert.projectSource, name: expert.name,
    coordinator: { expertId: expert.id, modelId: expert.runtime?.providerId ?? '' },
    members: [], instructions: '', permissionMode: 'read_only' };
}

/** Explicit per-slot decisions; untouched roles and their order remain original. */
export function createTeamRepairRequest(saved: SavedExpertTeam, replacements: Record<string, string | null>, publicationId: string): SaveExpertTeamRequest {
  if (!saved.missingRefs.length || Object.keys(replacements).some(ref => !saved.missingRefs.includes(ref))) throw new Error('失效引用已变化，请重新读取团队。');
  if (saved.missingRefs.some(ref => !Object.hasOwn(replacements, ref))) throw new Error('请为每个失效角色选择替换专家，或明确移除成员。');
  const resolve = (ref: string, id: string) => Object.hasOwn(replacements, ref) ? replacements[ref] : id;
  const coordinator = resolve(saved.roleRefs.coordinator, saved.coordinatorId);
  const members = saved.roleRefs.members.flatMap((ref, index) => {
    const value = resolve(ref, saved.memberIds[index]);
    return value === null ? [] : [value];
  });
  if (!coordinator) throw new Error('请明确选择替换的协调专家。');
  if (!members.length) throw new Error('至少保留一位成员，请选择替换专家。');
  if (members.some(id => !id) || new Set([coordinator, ...members]).size !== members.length + 1) throw new Error('协调专家与每位成员必须各不相同。');
  return { publication_id: publicationId, base_revision: saved.source.revision, ref: saved.source.ref,
    name: saved.name, description: saved.description, instructions: saved.instructions,
    coordinator_id: coordinator, member_ids: members, repair_refs: { ...replacements } };
}

import type { ExpertTeamDraft, ExpertTeamTaskRequest, ExpertTeamAccepted } from '@yunbao/workstation-shared-types';
import { AUTHORING_EXPERT_ID } from '@yunbao/workstation-shared-types';
export { expertTeamIssue, expertTeamModelIssue } from '@yunbao/workstation-shared-types';
import { readComposerDraft, updateComposerDraft } from './composerDraft';
import type { Attachment, ExpertTeamSubmission } from './composerTypes';
import { fetchPragmaRuntimeSource } from './pragmaYunbaoRuntimePort';
import { firstMessageSessionTitle } from './sessionDraftLifecycle';
import { sidecarFetch, sidecarHttpUrl } from './sidecarUrl';

/** The same public picker supplies first-turn and follow-up native references. */
export function createExpertTaskAttachments(attachments: readonly Attachment[]): ExpertTeamTaskRequest['attachments'] {
  if (attachments.length > 20) throw new Error('本次任务最多接收 20 个文件或目录。');
  if (attachments.some(item => !['file', 'folder'].includes(item.kind))) throw new Error('本次任务仅支持文件和目录；请移除其他材料或返回普通对话，草稿已保留。');
  if (attachments.some(item => !item.path)) throw new Error('材料缺少本机路径，请通过原文件入口重新选择；草稿已保留。');
  return attachments.map(item => ({ id: crypto.randomUUID(), kind: item.kind === 'folder' ? 'directory' : 'file', name: item.name, path: item.path! }));
}

export function createExpertTeamRequest(team: ExpertTeamDraft, text: string, attachments: readonly Attachment[], skillInvocations: readonly string[], responseMaxChars?: number): ExpertTeamTaskRequest {
  const prompt = text.trim();
  if (!prompt) throw new Error('请写明本次任务目标；草稿已保留。');
  const missing = team.contextSources?.find(item => item.required && !item.path.trim());
  if (team.source && missing) throw new Error(`请为「${missing.name}」选择本次资料文件，草稿已保留。`);
  const single = team.executorKind === 'expert';
  const flow = team.executorKind === 'flow';
  if (responseMaxChars !== undefined && (flow
    || !Number.isInteger(responseMaxChars) || responseMaxChars < 1 || responseMaxChars > 100_000)) throw new Error('回复篇幅仅适用于专家与专家团任务，须为 1–100000 个字符。');
  const authoring = Boolean(team.builtin === 'authoring');
  if (flow && !team.source.ref.startsWith('flow:')) throw new Error('请选择准确流程，草稿已保留。');
  if (!flow) {
    if (team.authoringMaterials && !authoring) throw new Error('制作材料只能用于专家制作任务，草稿已保留。');
    if (team.authoringTarget && (!authoring || !team.authoringTarget.source.ref.startsWith('expert:'))) throw new Error('定向修改需要原生专家及制作任务，草稿已保留。');
    if (authoring && (!single || team.coordinator.expertId !== AUTHORING_EXPERT_ID || team.source
      || team.members.length || team.instructions || team.contextSources?.length)) throw new Error('专家制作需要原内置身份，不能混入角色或团队配置。');
    if (authoring && skillInvocations.length) throw new Error('制作时请在需求中说明要绑定的技能；选择技能不等于执行授权，草稿已保留。');
    if (single && !authoring && (!team.source?.ref.startsWith('expert:') || team.members.length || team.instructions || team.contextSources?.length)) throw new Error('单专家任务需要原定义，不能混入团队配置。');
    if (!single && (!team.members.length || team.members.length > 16 || team.source?.ref.startsWith('expert:'))) throw new Error('请选择 1–16 位成员及准确团队。');
  }
  const roles = flow ? team.members : [team.coordinator, ...team.members];
  if (new Set(roles.map(role => role.expertId)).size !== roles.length) throw new Error('协调专家与成员不能重复。');
  const binding = (role: { expertId: string; modelId: string | null }) => ({ expert_id: role.expertId, model_id: role.modelId });
  const title = skillInvocations.length ? firstMessageSessionTitle(prompt, team.name || (single ? '专家任务' : '专家团任务'))
    : prompt.split('\n')[0].slice(0, 200);
  return { request_id: crypto.randomUUID(), workspace_id: team.workspaceId, prompt, title,
    ...(responseMaxChars === undefined ? {} : { response_max_chars: responseMaxChars }),
    ...(single ? { executor_kind: 'expert' as const } : {}),
    ...(flow ? { executor_kind: 'flow' as const, flow_input: team.flowInput }
      : { coordinator: { expert_id: team.coordinator.expertId, model_id: team.coordinator.modelId } }),
    members: team.members.map(binding), instructions: flow ? '' : team.instructions,
    ...(authoring ? { source: { builtin: 'authoring' as const,
      ...(team.authoringMaterials ? { materials: structuredClone(team.authoringMaterials) } : {}),
      ...(team.authoringTarget ? { editTarget: team.authoringTarget.source } : {}) } } : team.source ? { source: team.source } : {}),
    ...(team.source && team.contextSources?.length ? { context_sources: team.contextSources
      .filter(item => item.path.trim()).map(item => ({ ref: item.ref, path: item.path.trim() })) } : {}),
    permission_mode: team.permissionMode ?? 'read_only', skill_invocations: [...skillInvocations],
    command_execution: team.commandExecution ?? 'disabled',
    // Picker IDs are presentation IDs. The native Prompt attachment schema requires UUIDs;
    // allocate once in this stored request, never again during unknown-result recovery.
    attachments: createExpertTaskAttachments(attachments) };
}

class TeamTaskRejected extends Error {}
const runIdFor = (request: ExpertTeamTaskRequest) => `run_${request.request_id.replaceAll('-', '')}`;

function accept(runId: string, submission: ExpertTeamSubmission, accepted: ExpertTeamAccepted): ExpertTeamAccepted {
  const sealed = { ...submission, state: 'accepted' as const, accepted };
  updateComposerDraft(runId, current => ({ ...current, teamSubmission: sealed,
    inputValue: current.inputValue === submission.submitted.inputValue
      && current.textRevision === submission.submitted.textRevision ? '' : current.inputValue,
    attachments: current.attachments.filter(item => !submission.submitted.attachments.includes(item)),
    responseMaxChars: current.responseMaxChars === submission.request.response_max_chars ? undefined : current.responseMaxChars,
  }));
  const remaining = readComposerDraft(runId);
  // A new native task has no local draft. Carry unsent edits across the ID switch,
  // but never overwrite an already edited target. The source still retains its edits.
  updateComposerDraft(accepted.runId, target => target.inputValue || target.attachments.length || target.editSource ? target
    : { ...remaining, teamSubmission: sealed });
  return accepted;
}

/** Product create entry, not another Runtime Port. Acceptance is read from the
 * original Mission source; start does not use MissionControl operation receipts. */
export async function submitExpertTeamTask(runId: string, team: ExpertTeamDraft, text: string, attachments: Attachment[], skillInvocations: readonly string[], responseMaxChars?: number): Promise<ExpertTeamAccepted> {
  const existing = readComposerDraft(runId).teamSubmission;
  if (existing?.state === 'accepted') return existing.accepted!;
  if (existing?.state === 'submitting') throw new Error('正在提交本次任务，请勿重复发送。');
  if (existing?.state === 'unknown') {
    const source = await fetchPragmaRuntimeSource(runIdFor(existing.request));
    const initial = source.acceptedUser;
    if (source.runId !== runIdFor(existing.request) || source.scope?.kind !== 'root' || !source.missionId
      || initial?.messageId !== existing.request.request_id || initial.text !== existing.request.prompt) {
      throw new Error('原任务尚未确认接受本次请求；草稿已保留，未重新发起。');
    }
    return accept(runId, existing, { runId: source.runId, missionId: source.missionId });
  }
  const request = createExpertTeamRequest(team, text, attachments, skillInvocations, responseMaxChars);
  const submission: ExpertTeamSubmission = { state: 'submitting', request, submitted: readComposerDraft(runId) };
  updateComposerDraft(runId, draft => ({ ...draft, teamSubmission: submission }));
  try {
    const response = await sidecarFetch(sidecarHttpUrl('/api/expert-teams/tasks'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) });
    const body = await response.json();
    if (!response.ok) {
      // Only errors owned by the product's pre-acceptance validation prove rejection.
      // A Host conflict may arrive after acceptance; keep its original request for reconciliation.
      if ((response.status === 422 && Array.isArray(body?.detail))
        || (request.executor_kind === 'flow' && response.status === 422 && body?.detail?.code === 'FLOW_INPUT_INVALID')
        || (response.status === 409 && body?.detail?.code === 'TEAM_BINDING_REJECTED')
        || (response.status === 403 && body?.detail?.code === 'TEAM_SCOPE_REJECTED')) {
        const message = typeof body?.detail?.message === 'string' ? body.detail.message : `任务未被接受（HTTP ${response.status}）`;
        throw new TeamTaskRejected(message);
      }
      throw new Error(typeof body?.detail?.message === 'string' ? body.detail.message : `HTTP ${response.status}`);
    }
    if (body?.run_id !== runIdFor(request) || body.runtime !== 'pragma' || typeof body.receipt?.missionId !== 'string'
      || !body.receipt.missionId || typeof body.receipt.executionId !== 'string' || !body.receipt.executionId
      || !['reserved', 'existing'].includes(body.receipt.disposition)) throw new Error('任务接受回执不完整或身份不符');
    return accept(runId, submission, { runId: body.run_id, missionId: body.receipt.missionId });
  } catch (error) {
    updateComposerDraft(runId, draft => ({ ...draft, teamSubmission: error instanceof TeamTaskRejected ? undefined : { ...submission, state: 'unknown' } }));
    if (error instanceof TeamTaskRejected) throw error;
    throw new Error(`提交结果尚未确认：${error instanceof Error ? error.message : String(error)}。请使用“核对提交”读取原任务，草稿已保留，未自动重发。`);
  }
}

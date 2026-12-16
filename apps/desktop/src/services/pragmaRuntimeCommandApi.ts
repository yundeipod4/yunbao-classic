import { sidecarFetch, sidecarHttpUrl } from './sidecarUrl';
import type { PragmaHumanResponse } from './pragmaHumanInteraction';
import type { ExpertTeamTaskRequest } from '@yunbao/workstation-shared-types';

export interface PragmaInterruptRequest { requestId: string; executionId: string; invocationId?: string }
export interface PragmaRespondRequest extends PragmaInterruptRequest { interactionId: string; response: PragmaHumanResponse }
export interface PragmaSteerRequest extends PragmaInterruptRequest { turnId: string; prompt: string }
export interface PragmaContinuationRequest extends PragmaInterruptRequest {
  prompt: string; responseMaxChars?: number; attachments?: ExpertTeamTaskRequest['attachments'];
}
export class PragmaCommandRejected extends Error {}

async function commandBody(response: Response): Promise<any> {
  try {
    return await response.json();
  } catch (error) {
    // HTTP failures may be plain text (e.g. an unhandled Sidecar exception).
    // Preserve uncertainty and the status, rather than WebKit's JSON error.
    if (!response.ok) throw new Error(`HTTP ${response.status}：未收到有效命令回执`);
    throw error;
  }
}

/** Structural read subset of the adopted Mission operation. The Host owns its
 * schema and durable receipt; this boundary cannot turn acceptance into stop. */
function applied(value: any, request: PragmaInterruptRequest, kind: 'interrupt' | 'respond' | 'steer' | 'send'): boolean {
  if (value?.requestId !== request.requestId || value.kind !== kind
    || !['accepted', 'queued', 'applying', 'applied', 'rejected', 'expired', 'failed'].includes(value.state)) {
    throw new Error('原命令回执身份或状态不符');
  }
  if (['rejected', 'expired', 'failed'].includes(value.state)) {
    throw new PragmaCommandRejected(typeof value.error?.message === 'string' ? value.error.message : `原命令${value.state}`);
  }
  if (kind === 'interrupt' && request.invocationId && value.state === 'applied'
    && (value.result?.executionId !== request.executionId || value.result?.invocationId !== request.invocationId)) {
    throw new Error('原成员停止目标与回执不符');
  }
  if (kind === 'respond' && value.state === 'applied' && (value.result?.executionId !== request.executionId
    || value.result?.interactionId !== (request as PragmaRespondRequest).interactionId)) throw new Error('原回应目标与回执不符');
  // Core returns the delivered PromptRequest ID, not the preceding target turn.
  if (kind === 'steer' && value.state === 'applied' && (value.result?.executionId !== request.executionId
    || value.result?.turnId !== request.requestId || value.result?.mode !== 'steer')) throw new Error('原补充送达目标与回执不符');
  if (kind === 'send' && value.state === 'applied' && (typeof value.result?.executionId !== 'string'
    || !value.result.executionId || value.result.executionId === request.executionId
    || value.result.turnId !== request.requestId || value.result.mode !== 'enqueue')) throw new Error('原继续任务的新执行与回执不符');
  return value.state === 'applied';
}

/** One submit, then one explicit bounded original receipt read. Retrying an
 * unknown result only reads that request; no front-end poller or resubmission. */
async function submitCommand(runId: string, request: PragmaInterruptRequest | PragmaRespondRequest | PragmaSteerRequest | PragmaContinuationRequest,
  kind: 'interrupt' | 'respond' | 'steer' | 'send', checkOnly: boolean): Promise<{ executionId: string } | undefined> {
  const path = `/api/runs/${encodeURIComponent(runId)}/runtime/commands`;
  const label = kind === 'interrupt' ? '停止' : kind === 'steer' ? '补充' : kind === 'send' ? '继续任务' : '回应';
  try {
    if (!checkOnly) {
      const response = await sidecarFetch(sidecarHttpUrl(path), { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ request_id: request.requestId, execution_id: request.executionId, kind,
          ...(request.invocationId ? { invocation_id: request.invocationId } : {}),
          ...('interactionId' in request ? { interaction_id: request.interactionId, response: request.response } : {}),
          ...('turnId' in request ? { turn_id: request.turnId } : {}),
          ...('prompt' in request ? { prompt: request.prompt } : {}),
          ...('attachments' in request && request.attachments?.length ? { attachments: request.attachments } : {}),
          ...('responseMaxChars' in request && request.responseMaxChars !== undefined ? { response_max_chars: request.responseMaxChars } : {}) }) });
      const body = await commandBody(response);
      if (!response.ok) {
        const message = typeof body?.detail?.message === 'string' ? body.detail.message : `HTTP ${response.status}`;
        if (response.status === 422 && Array.isArray(body?.detail)) throw new PragmaCommandRejected(message);
        if (kind === 'interrupt' && request.invocationId && ['EXACT_MEMBER_INTERRUPT_REQUIRED', 'PRAGMA_HOST_NOT_ACTIVE',
          'RUN_RUNTIME_MISMATCH', 'TASK_NOT_FOUND', 'COMMAND_REJECTED'].includes(body?.detail?.code)) throw new PragmaCommandRejected(message);
        if (kind === 'steer' && ['STEER_TARGET_CHANGED', 'STEER_TARGET_NOT_ACTIVE', 'COMMAND_REJECTED',
          'EXACT_STEER_REQUIRED', 'PRAGMA_HOST_NOT_ACTIVE'].includes(body?.detail?.code)) throw new PragmaCommandRejected(message);
        if (kind === 'respond' && ['PRAGMA_RESPONSE_SCOPE_REJECTED', 'PRAGMA_RESPONSE_BINDING_REJECTED']
          .includes(body?.detail?.code)) throw new PragmaCommandRejected(message);
        if (kind === 'send' && ['EXACT_CONTINUATION_REQUIRED', 'PRAGMA_CONTINUE_TARGET_CHANGED',
          'PRAGMA_CONTINUE_REQUEST_CONFLICT', 'PRAGMA_CONTINUE_SCOPE_REJECTED', 'PRAGMA_CONTINUE_BINDING_REJECTED',
          'RUN_RUNTIME_MISMATCH', 'TASK_NOT_FOUND', 'COMMAND_REJECTED'].includes(body?.detail?.code)) throw new PragmaCommandRejected(message);
        throw new Error(message);
      }
      if (applied(body.operation, request, kind)) return kind === 'send' ? { executionId: body.operation.result.executionId } : undefined;
    }
    const response = await sidecarFetch(sidecarHttpUrl(`${path}/${encodeURIComponent(request.requestId)}?wait=true`));
    const body = await commandBody(response);
    if (!response.ok) throw new Error(typeof body?.detail?.message === 'string' ? body.detail.message : `HTTP ${response.status}`);
    if (!applied(body, request, kind)) throw new Error(`原${label}命令仍在等待处理`);
    return kind === 'send' ? { executionId: body.result.executionId } : undefined;
  } catch (error) {
    if (error instanceof PragmaCommandRejected) throw error;
    throw new Error(`${label}回执尚未确认：${error instanceof Error ? error.message : String(error)}。再次提交将核对原请求，未重新提交。`);
  }
}

export async function interruptPragmaExecution(runId: string, request: PragmaInterruptRequest, checkOnly = false): Promise<void> {
  await submitCommand(runId, request, 'interrupt', checkOnly);
}

export async function respondPragmaInteraction(runId: string, request: PragmaRespondRequest, checkOnly = false): Promise<void> {
  await submitCommand(runId, request, 'respond', checkOnly);
}

export async function steerPragmaExecution(runId: string, request: PragmaSteerRequest, checkOnly = false): Promise<void> {
  await submitCommand(runId, request, 'steer', checkOnly);
}

export async function sendPragmaContinuation(runId: string, request: PragmaContinuationRequest, checkOnly = false): Promise<{ executionId: string }> {
  return (await submitCommand(runId, request, 'send', checkOnly))!;
}

import type { QuestionAnswer, QuestionCard, QuestionResponse, YunbaoRunSnapshotInput } from '../types';
import { pragmaAuthoringReview } from './pragmaAuthoringReview';

type Pending = NonNullable<NonNullable<YunbaoRunSnapshotInput['runtimeSource']>['pendingInteraction']>;
interface NativeOption { label: string; description?: string; value?: string }
interface NativeRequest {
  kind: 'question' | 'approval' | 'review_gate' | 'manual_intervention';
  title?: string;
  prompt?: string;
  questions?: { header: string; question: string; kind: 'single_choice' | 'multiple_choice' | 'text'; options: NativeOption[] }[];
  options?: NativeOption[];
  approveOption?: string;
  data?: unknown;
}
export interface PragmaHumanResponse {
  answers?: Record<string, string | string[]>;
  selection?: string | string[];
  approved?: boolean;
  decision?: string;
  notes?: string;
}

function approvalOptions(request: NativeRequest): NativeOption[] {
  return request.options?.length && request.approveOption ? request.options : [
    { label: request.approveOption ?? '批准本次操作' }, { label: '拒绝本次操作' },
  ];
}

function fenced(text: string, language: string): string {
  const fence = '~'.repeat(Math.max(3, ...[...text.matchAll(/~+/g)].map(match => match[0].length + 1)));
  return `\n\n${fence}${language}\n${text}\n${fence}`;
}

// Pragma compileHumanRequest supplies this envelope for one Flow choice.
// The heading alone is also a valid question title from an ordinary model.
function flowChoice(pending: Pending) {
  const request = pending.interaction as unknown as NativeRequest;
  const question = request.questions?.[0];
  if (request.kind !== 'question' || !pending.origin
    || pending.interactionId !== `human:${pending.origin.invocationId}`
    || !question || request.questions?.length !== 1 || question.kind === 'text'
    || request.prompt !== question.question || question.header !== 'Selection') return;
  return question;
}

/** Present a label only when the returned value and original human answer agree.
 * The receipt itself is retained verbatim in the question history. */
export function confirmedFlowSelection(
  pending: Pending & { sensitive?: boolean }, response: PragmaHumanResponse, output: unknown,
): string | undefined {
  if (pending.sensitive !== false || !output || typeof output !== 'object'
    || Object.keys(output).length !== 1 || !('selection' in output)
    || typeof output.selection !== 'string') return;
  const question = flowChoice(pending);
  if (question?.kind !== 'single_choice') return;
  const answer = response.answers?.[question.question];
  const selected = question.options.find(option => option.value === output.selection);
  if (!selected || selected.label !== answer || !answer.trim() || /[\r\n]/u.test(answer)) return;
  // Unlike the question card, the final answer is consumed as Markdown.
  return '已选择「' + answer.replace(/[\\`*_[\]<>~|$]/gu, '\\$&') + '」';
}

/** Structural subset of the original SDK-validated envelope. No second schema
 * or prompt interpretation: the original Host owns request/response semantics. */
export function pragmaInteractionCard(pending: Pending, runId?: string): QuestionCard {
  const request = pending.interaction as unknown as NativeRequest;
  if (!['question', 'approval', 'review_gate', 'manual_intervention'].includes(request.kind)) {
    throw new Error('原人工请求类型无法呈现，未提交默认批准。');
  }
  const approval = request.kind === 'approval';
  const data = request.data as { toolName?: string; input?: Record<string, unknown> } | null | undefined;
  const patch = approval && data?.toolName === 'apply_patch' && typeof data.input?.patch === 'string' ? data.input.patch : undefined;
  const command = approval && data?.toolName === 'run_command' && typeof data.input?.command === 'string' ? data.input.command : undefined;
  const nativeToolApproval = approval && request.title === 'Tool approval' && request.approveOption === 'approve';
  const saving = nativeToolApproval && data?.toolName === 'commit_dsl_changes';
  const title = saving ? '确认保存专家配置' : nativeToolApproval
    ? command !== undefined ? '确认命令执行' : patch !== undefined ? '确认文件修改' : '确认工具操作' : request.title;
  const options = approval ? approvalOptions(request).map(option => nativeToolApproval && ['approve', 'reject'].includes(option.label)
    ? { label: `${option.label === 'approve' ? '批准' : '拒绝'}本次${saving ? '保存' : command !== undefined ? '执行' : patch !== undefined ? '修改' : '操作'}` }
    : option) : request.options ?? [];
  const questions = !approval && request.questions?.length ? request.questions : [{
    header: saving || command !== undefined ? '' : title ?? '',
    question: saving || command !== undefined ? title! : request.prompt ?? title ?? '请回应当前请求',
    kind: options.length ? 'single_choice' as const : 'text' as const, options,
  }];
  const shownInput = patch !== undefined ? 'patch' : command !== undefined ? 'command' : undefined;
  const extraInput = shownInput === undefined ? undefined : Object.fromEntries(Object.entries(data!.input!).filter(([key]) => key !== shownInput));
  const details = shownInput !== undefined ? fenced((patch ?? command)!, patch !== undefined ? 'diff' : 'bash')
    + (Object.keys(extraInput!).length ? fenced(JSON.stringify(extraInput, null, 2), 'json') : '')
    : request.data === undefined ? '' : fenced(JSON.stringify(request.data, null, 2), 'json');
  const choice = flowChoice(pending);
  return { questionId: `pragma-interaction:${JSON.stringify([pending.executionId, pending.interactionId])}`,
    ...(pending.origin ? { source: { id: pending.origin.invocationId, label: pending.origin.name ?? pending.origin.invocationId,
      ...(pending.origin.task ? { detail: pending.origin.task } : {}) } } : {}),
    question: questions[0].question, options: [], status: 'pending', answers: {}, allowSkip: false,
    questions: questions.map((question, index) => ({ id: `q_${index + 1}`, question: question.question,
      header: choice ? '' : question.header,
      options: question.options.map((option, i) => ({ id: `option_${i + 1}`, ...option })),
      multiSelect: question.kind === 'multiple_choice', allowOther: !approval,
      ...(question.kind === 'text' ? { otherLabel: '填写回应' } : {}),
      ...(index === 0 && (request.prompt !== question.question || details) ? {
        body: `${request.prompt !== question.question ? request.prompt ?? '' : ''}${details}`,
      } : {}),
      ...(index === 0 && saving ? pragmaAuthoringReview(pending) : {}),
      ...(index === 0 && saving && runId && pending.authoringReview?.status === 'ready' ? {
        preparedDefinitions: { runId, executionId: pending.executionId, interactionId: pending.interactionId,
          resources: pending.authoringReview.changes.map(({ ref, name }) => ({ ref, name })) },
      } : {}),
    })) };
}

function value(answer: QuestionAnswer | undefined, question: NonNullable<QuestionCard['questions']>[number]): string | string[] {
  const label = (id: string) => {
    const option = question.options.find(candidate => candidate.id === id);
    if (!option) throw new Error('原请求的选项已变化，请重新核对。');
    return option.label;
  };
  if (!answer || answer.kind === 'skipped') throw new Error('原人工请求需要明确回应，未将跳过视为已回答。');
  if (answer.kind === 'other' && question.allowOther !== false && answer.text.trim()) return answer.text;
  if (answer.kind === 'single' && !question.multiSelect && answer.optionId) return label(answer.optionId);
  if ((answer.kind === 'multi' || answer.kind === 'multiWithOther') && question.multiSelect) {
    const values = answer.optionIds.map(label);
    if (answer.kind === 'multiWithOther' && answer.otherText.trim()) values.push(answer.otherText);
    if (values.length) return values;
  }
  throw new Error('请按原请求填写有效回应，原答案已保留。');
}

/** Mirrors fixed MissionHumanComposer: native question text and labels, not UI
 * IDs or optional option.value. Approval is only the explicit current request. */
export function pragmaInteractionResponse(pending: Pending, response: QuestionResponse): PragmaHumanResponse {
  const request = pending.interaction as unknown as NativeRequest;
  const questions = pragmaInteractionCard(pending).questions!;
  const values = questions.map(question => value(response.answers[question.id], question));
  const notes = response.note === undefined ? {} : { notes: response.note };
  if (request.kind === 'approval') {
    // Display translation must not change the original decision wire value.
    const selected = questions[0].options.findIndex(option => option.label === values[0]);
    const decision = approvalOptions(request)[selected].label;
    const approved = decision === (request.approveOption ?? '批准本次操作');
    return { approved, decision, ...notes };
  }
  if (!request.questions?.length) {
    return questions[0].options.length > 0 ? { selection: values[0], ...notes } : { notes: values[0] as string };
  }
  return { answers: Object.fromEntries(request.questions.map((question, index) => [question.question, values[index]])), ...notes };
}

/** Only the original human.interaction.resolved event proves a recorded reply.
 * A command acknowledgement alone must never produce this receipt. */
export function pragmaInteractionReceipt(pending: Pending, response: PragmaHumanResponse, runId?: string): QuestionCard {
  const request = pending.interaction as unknown as NativeRequest;
  const card = pragmaInteractionCard(pending, runId);
  const answers: Record<string, QuestionAnswer> = {};
  for (const [index, question] of card.questions!.entries()) {
    if (request.kind === 'approval') {
      if (typeof response.approved === 'boolean') {
        const options = approvalOptions(request);
        const selected = options.findIndex(option => response.approved
          ? option.label === (request.approveOption ?? '批准本次操作')
          : option.label !== (request.approveOption ?? '批准本次操作'));
        if (selected >= 0) answers[question.id] = { kind: 'single', optionId: question.options[selected].id };
      }
      continue;
    }
    const recorded = request.questions?.length ? response.answers?.[request.questions[index].question]
        : question.options.length ? response.selection : response.notes;
    if (recorded === undefined) continue;
    if (question.multiSelect) {
      const labels = Array.isArray(recorded) ? recorded : [recorded];
      const optionIds: string[] = [], other: string[] = [];
      for (const label of labels) {
        const option = question.options.find(candidate => candidate.label === label);
        if (option) optionIds.push(option.id);
        else other.push(label);
      }
      answers[question.id] = other.length
        ? { kind: 'multiWithOther', optionIds, otherText: other.join('\n') } : { kind: 'multi', optionIds };
    } else {
      const text = Array.isArray(recorded) ? recorded.join('\n') : recorded;
      const option = question.options.find(candidate => candidate.label === text);
      answers[question.id] = option ? { kind: 'single', optionId: option.id } : { kind: 'other', text };
    }
  }
  return { ...card, status: 'answered', answers, ...(response.notes ? { note: response.notes } : {}) };
}

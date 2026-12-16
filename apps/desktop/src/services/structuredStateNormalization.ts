import type {
  AgentGoal,
  BackgroundJob,
  DiagnosticIssue,
  DiffFileEntry,
  DiffLine,
  DiffSummary,
  ForegroundShell,
  OutputEvent,
  PlanCard,
  QuestionAnswer,
  QuestionCard,
  QuestionItem,
  RunStats,
  SubtaskCard,
  TodoItem,
  ToolStep,
  ToolStepStatus,
  VerificationReport,
} from '../types';
import {
  toolKindForStep,
  toolLeafName,
} from './toolSemantics';

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as UnknownRecord
    : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function number(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map(text).filter(Boolean);
}

function normalizeDiffLines(value: unknown): DiffLine[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const lines = value.flatMap((candidate, index) => {
    const item = record(candidate);
    if (!item) return [];
    const lineText = typeof item.text === 'string' ? item.text : '';
    const rawType = text(item.type ?? item.kind).toLowerCase();
    const type: DiffLine['type'] = rawType === 'addition' || rawType === 'add'
      ? 'addition'
      : rawType === 'deletion' || rawType === 'del' || rawType === 'rem'
        ? 'deletion'
        : 'normal';
    return [{
      lineNum: Math.max(0, Math.trunc(number(item.lineNum ?? item.line_num, index + 1))),
      type,
      text: lineText,
    }];
  });
  return lines.length ? lines : undefined;
}

export function normalizeDiffFile(value: unknown): DiffFileEntry | undefined {
  const item = record(value);
  if (!item) return undefined;
  const path = text(item.path ?? item.file ?? item.filename);
  if (!path) return undefined;
  const rawStatus = text(item.status).toUpperCase();
  const status = ['A', 'M', 'D'].includes(rawStatus)
    ? rawStatus as DiffFileEntry['status']
    : 'M';
  const summary = text(item.summary);
  const patch = typeof item.patch === 'string' ? item.patch : undefined;
  const diffs = normalizeDiffLines(item.diffs);
  return {
    path,
    status,
    ...(summary ? { summary } : {}),
    ...(patch !== undefined ? { patch } : {}),
    ...(diffs ? { diffs } : {}),
  };
}

export function normalizeToolSteps(
  value: unknown,
  defaultStatus: ToolStepStatus = 'running',
): ToolStep[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const steps = value.flatMap((candidate, index) => {
    const item = record(candidate);
    if (!item) return [];
    const tool = text(item.tool ?? item.name ?? item.title) || 'tool';
    const rawKind = text(item.kind);
    const detail = typeof item.detail === 'string' ? item.detail : undefined;
    const argumentsValue = record(item.arguments);
    const kind = toolKindForStep({
      tool,
      kind: rawKind as ToolStep['kind'],
      arguments: argumentsValue ?? undefined,
      detail,
    });
    const rawStatus = text(item.status);
    const status = ['running', 'completed', 'failed', 'awaiting', 'cancelled'].includes(rawStatus)
      ? rawStatus as ToolStepStatus
      : defaultStatus;
    const stepIndexValue = item.stepIndex ?? item.step_index;
    const stepIndex = Number.isFinite(Number(stepIndexValue))
      ? Math.max(0, Math.trunc(Number(stepIndexValue)))
      : undefined;
    const defaultExpandedValue = item.defaultExpanded ?? item.default_expanded;
    const defaultExpanded = typeof defaultExpandedValue === 'boolean'
      ? defaultExpandedValue
      : undefined;
    const fileDiff = normalizeDiffFile(item.fileDiff ?? item.file_diff);
    const verificationReport = normalizeVerificationReport(
      item.verificationReport ?? item.verification_report,
    );
    const diffSummary = normalizeDiffSummary(item.diffSummary ?? item.diff_summary);
    // Transport contains receipt metadata only. Never copy a retained result body
    // into display state; withheld must survive both history and pending decoding.
    const rawResult = record(item.result);
    const resultStatus = text(rawResult?.status);
    const result: ToolStep['result'] = rawResult
      && ['complete', 'truncated', 'withheld'].includes(resultStatus)
      ? {
          status: resultStatus as NonNullable<ToolStep['result']>['status'],
          characters: Math.max(0, Math.trunc(number(rawResult.characters))),
          retainedCharacters: Math.max(0, Math.trunc(number(rawResult.retainedCharacters))),
          ...(text(rawResult.turnId) ? { turnId: text(rawResult.turnId) } : {}),
          ...(rawResult.storage === 'inline' ? { storage: 'inline' as const } : {}),
        }
      : undefined;
    const afterBlockId = text(item.afterBlockId ?? item.after_block_id);
    // Keep the receipt captured by the reader across HTTP/history normalization.
    // A later registry lookup cannot reconstruct the source actually used.
    const rawSkillRead = record(item.skillRead);
    const skillRead: ToolStep['skillRead'] = rawSkillRead?.source === 'registered_skill_file'
      && typeof rawSkillRead.key === 'string' && typeof rawSkillRead.path === 'string'
      && typeof rawSkillRead.readAt === 'string' && typeof rawSkillRead.bodyCharacters === 'number'
      && (rawSkillRead.declaredVersion === null || typeof rawSkillRead.declaredVersion === 'string')
      ? { ...rawSkillRead, key: rawSkillRead.key, path: rawSkillRead.path,
          readAt: rawSkillRead.readAt, bodyCharacters: rawSkillRead.bodyCharacters,
          declaredVersion: typeof rawSkillRead.declaredVersion === 'string' ? rawSkillRead.declaredVersion : null,
          source: 'registered_skill_file' }
      : undefined;
    const id = text(item.id)
      || `legacy_tool_${stepIndex ?? index}_${tool.replace(/[^a-zA-Z0-9_-]+/g, '_')}`;
    return [{
      id,
      kind,
      tool,
      status,
      title: text(item.title) || toolLeafName(tool).replace(/[-_]/gu, ' '),
      ...(afterBlockId ? { afterBlockId } : {}),
      ...(defaultExpanded !== undefined ? { defaultExpanded } : {}),
      ...(argumentsValue ? { arguments: { ...argumentsValue } } : {}),
      ...(stepIndex !== undefined ? { stepIndex } : {}),
      ...(detail !== undefined ? { detail } : {}),
      ...(fileDiff ? { fileDiff } : {}),
      ...(verificationReport ? { verificationReport } : {}),
      ...(diffSummary ? { diffSummary } : {}),
      ...(result ? { result } : {}),
      ...(skillRead ? { skillRead } : {}),
    }];
  });
  return steps;
}

export function normalizeStringList(value: unknown): string[] | undefined {
  return stringArray(value);
}

export function normalizeTodoItems(value: unknown): TodoItem[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const todos = value.flatMap((candidate, index) => {
    const item = record(candidate);
    if (!item) return [];
    const content = text(item.content ?? item.text ?? item.title);
    if (!content) return [];
    const rawStatus = text(item.status);
    const status = ['pending', 'in_progress', 'completed'].includes(rawStatus)
      ? rawStatus as TodoItem['status']
      : 'pending';
    return [{ id: text(item.id) || `todo_${index}`, content, status }];
  });
  return todos;
}

export function normalizeAgentGoal(value: unknown): AgentGoal | undefined {
  const item = record(value);
  if (!item) return undefined;
  const title = text(item.title ?? item.content ?? item.goal);
  if (!title) return undefined;
  const progress = Math.max(0, Math.min(100, number(item.progress)));
  return {
    title,
    progress,
    done: typeof item.done === 'boolean' ? item.done : progress >= 100,
    ...(text(item.startMessageId) ? { startMessageId: text(item.startMessageId) } : {}),
  };
}

export function normalizePlanCard(value: unknown): PlanCard | undefined {
  const item = record(value);
  if (!item) return undefined;
  const steps = stringArray(item.steps) ?? [];
  const rawKind = text(item.kind);
  const kind = [
    'diff',
    'shell',
    'file',
    'fileop',
    'url',
    'search',
    'invocation',
    'todo',
    'plan_review',
    'generic',
  ].includes(rawKind)
    ? rawKind as PlanCard['kind']
    : undefined;
  if (!steps.length && !kind) return undefined;
  const rawStatus = text(item.status);
  const status = ['pending', 'approved', 'cancelled', 'revised'].includes(rawStatus)
    ? rawStatus as PlanCard['status']
    : 'pending';
  const summary = text(item.summary);
  const note = text(item.note);
  const comments = stringArray(item.stepComments ?? item.step_comments);
  const toolCallId = text(item.toolCallId ?? item.tool_call_id);
  const toolName = text(item.toolName ?? item.tool_name);
  const command = text(item.command ?? item.cmd);
  const cwd = text(item.cwd);
  const danger = text(item.danger);
  const path = text(item.path);
  const content = typeof item.content === 'string' ? item.content : undefined;
  const language = text(item.language);
  const operation = text(item.operation ?? item.op);
  const detail = text(item.detail);
  const url = text(item.url);
  const method = text(item.method);
  const query = text(item.query);
  const scope = text(item.scope);
  const invocationKind = text(item.invocationKind ?? item.invocation_kind ?? item.kind2);
  const name = text(item.name);
  const description = text(item.description);
  const plan = text(item.plan);
  const rawItems = Array.isArray(item.items) ? item.items : [];
  const items = rawItems.flatMap((candidate) => {
    const approvalItem = record(candidate);
    if (!approvalItem) return [];
    const title = text(approvalItem.title ?? approvalItem.content);
    return title ? [{ title, status: text(approvalItem.status) || 'pending' }] : [];
  });
  const rawDiffFiles = item.diffFiles ?? item.diff_files ?? item.files;
  const diffFiles = Array.isArray(rawDiffFiles)
    ? rawDiffFiles
        .map(normalizeDiffFile)
        .filter((file): file is DiffFileEntry => Boolean(file))
    : [];
  if (kind === 'diff' && diffFiles.length === 0) {
    const inlineFile = normalizeDiffFile({
      path: item.path,
      status: item.fileStatus ?? item.file_status ?? 'M',
      patch: item.patch,
      diffs: item.diff,
    });
    if (inlineFile) diffFiles.push(inlineFile);
  }
  return {
    title: text(item.title) || 'Plan',
    steps,
    status,
    ...(kind ? { kind } : {}),
    ...(toolCallId ? { toolCallId } : {}),
    ...(toolName ? { toolName } : {}),
    ...(diffFiles.length ? { diffFiles } : {}),
    ...(command ? { command } : {}),
    ...(cwd ? { cwd } : {}),
    ...(danger ? { danger } : {}),
    ...(path ? { path } : {}),
    ...(content !== undefined ? { content } : {}),
    ...(language ? { language } : {}),
    ...(operation ? { operation } : {}),
    ...(detail ? { detail } : {}),
    ...(url ? { url } : {}),
    ...(method ? { method } : {}),
    ...(query ? { query } : {}),
    ...(scope ? { scope } : {}),
    ...(invocationKind ? { invocationKind } : {}),
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
    ...(items.length ? { items } : {}),
    ...(plan ? { plan } : {}),
    ...(summary ? { summary } : {}),
    ...(note ? { note } : {}),
    ...(comments ? { stepComments: comments } : {}),
  };
}

export function normalizeQuestionCard(value: unknown): QuestionCard | undefined {
  const item = record(value);
  if (!item) return undefined;

  const normalizeOptions = (value: unknown, questionIndex: number) => Array.isArray(value)
    ? value.flatMap((candidate, optionIndex) => {
        const option = record(candidate);
        if (!option) return [];
        const label = text(option.label ?? option.text ?? option.title);
        if (!label) return [];
        const description = text(option.description ?? option.detail);
        return [{
          id: text(option.id) || `q_${questionIndex + 1}_option_${optionIndex + 1}`,
          label,
          ...(description ? { description } : {}),
          ...(typeof option.recommended === 'boolean' ? { recommended: option.recommended } : {}),
        }];
      })
    : [];

  const questions: QuestionItem[] = Array.isArray(item.questions)
    ? item.questions.flatMap((candidate, questionIndex) => {
        const questionItem = record(candidate);
        if (!questionItem) return [];
        const question = text(questionItem.question ?? questionItem.prompt ?? questionItem.title);
        if (!question) return [];
        const options = normalizeOptions(questionItem.options, questionIndex);
        const header = text(questionItem.header);
        const body = text(questionItem.body ?? questionItem.description);
        const otherLabel = text(questionItem.otherLabel ?? questionItem.other_label);
        const multiSelect = questionItem.multiSelect ?? questionItem.multi_select;
        const allowOther = questionItem.allowOther ?? questionItem.allow_other;
        return [{
          id: text(questionItem.id) || `q_${questionIndex + 1}`,
          question,
          options,
          ...(header ? { header } : {}),
          ...(body ? { body } : {}),
          ...(typeof multiSelect === 'boolean' ? { multiSelect } : {}),
          ...(typeof allowOther === 'boolean' ? { allowOther } : {}),
          ...(otherLabel ? { otherLabel } : {}),
        }];
      })
    : [];
  const legacyQuestion = text(item.question ?? item.title);
  const legacyOptions = normalizeOptions(item.options, 0);
  if (questions.length === 0 && legacyQuestion) {
    questions.push({
      id: 'q_1',
      question: legacyQuestion,
      options: legacyOptions,
      allowOther: typeof (item.allowCustom ?? item.allow_custom) === 'boolean'
        ? Boolean(item.allowCustom ?? item.allow_custom)
        : true,
    });
  }
  if (questions.length === 0) return undefined;

  const normalizeAnswer = (value: unknown): QuestionAnswer | undefined => {
    const answer = record(value);
    if (!answer) return undefined;
    const kind = text(answer.kind);
    if (kind === 'single') {
      const optionId = text(answer.optionId ?? answer.option_id);
      return optionId ? { kind, optionId } : undefined;
    }
    if (kind === 'multi') {
      const optionIds = stringArray(answer.optionIds ?? answer.option_ids) ?? [];
      return { kind, optionIds };
    }
    if (kind === 'other') return { kind, text: text(answer.text) };
    if (kind === 'multiWithOther' || kind === 'multi_with_other') {
      return {
        kind: 'multiWithOther',
        optionIds: stringArray(answer.optionIds ?? answer.option_ids) ?? [],
        otherText: text(answer.otherText ?? answer.other_text),
      };
    }
    return kind === 'skipped' ? { kind } : undefined;
  };
  const answerRecord = record(item.answers);
  const answers = answerRecord
    ? Object.fromEntries(
        Object.entries(answerRecord).flatMap(([questionId, value]) => {
          const answer = normalizeAnswer(value);
          return answer ? [[questionId, answer]] : [];
        }),
      )
    : undefined;
  const rawStatus = text(item.status);
  const status = ['pending', 'answered', 'cancelled'].includes(rawStatus)
    ? rawStatus as QuestionCard['status']
    : 'pending';
  const selectedId = text(item.selectedId ?? item.selected_id);
  const selectedLabel = text(item.selectedLabel ?? item.selected_label);
  const note = text(item.note);
  const error = text(item.error ?? item.error_message);
  const first = questions[0];
  const questionId = text(item.questionId ?? item.question_id);
  const allowCustom = item.allowCustom ?? item.allow_custom;
  return {
    question: first.question,
    options: first.options,
    questions,
    status,
    ...(questionId ? { questionId } : {}),
    ...(typeof allowCustom === 'boolean'
      ? { allowCustom }
      : { allowCustom: first.allowOther !== false }),
    ...(answers && Object.keys(answers).length ? { answers } : {}),
    ...(selectedId ? { selectedId } : {}),
    ...(selectedLabel ? { selectedLabel } : {}),
    ...(note ? { note } : {}),
    ...(error ? { error } : {}),
  };
}

export function normalizeVerificationReport(value: unknown): VerificationReport | undefined {
  const item = record(value);
  if (!item) return undefined;
  const steps = Array.isArray(item.steps)
    ? item.steps.flatMap((candidate, index) => {
        const step = record(candidate);
        if (!step) return [];
        const name = text(step.name ?? step.title);
        if (!name) return [];
        const rawStatus = text(step.status);
        const status = ['passed', 'failed', 'skipped'].includes(rawStatus)
          ? rawStatus as VerificationReport['steps'][number]['status']
          : 'skipped';
        const detail = text(step.detail);
        return [{
          id: text(step.id) || `verification_${index}`,
          name,
          status,
          ...(detail ? { detail } : {}),
        }];
      })
    : [];
  const rawConclusion = text(item.conclusion);
  const conclusion = rawConclusion === 'passed' ? 'passed' : 'failed';
  const summary = text(item.summary);
  const nextActions = stringArray(item.nextActions ?? item.next_actions);
  const changedFiles = stringArray(item.changedFiles ?? item.changed_files);
  return {
    title: text(item.title) || 'Verification',
    ...(item.source === 'model_report' ? { source: 'model_report' as const } : {}),
    conclusion,
    steps,
    ...(summary ? { summary } : {}),
    ...(nextActions ? { nextActions } : {}),
    ...(changedFiles ? { changedFiles } : {}),
  };
}

export function normalizeDiffSummary(value: unknown): DiffSummary | undefined {
  const item = record(value);
  if (!item || !Array.isArray(item.files)) return undefined;
  const files = item.files
    .map(normalizeDiffFile)
    .filter((file): file is DiffFileEntry => Boolean(file));
  if (!files.length) return undefined;
  const summary = text(item.summary);
  return {
    title: text(item.title) || 'Changes',
    files,
    ...(summary ? { summary } : {}),
    ...(typeof item.inline === 'boolean' ? { inline: item.inline } : {}),
  };
}

export function normalizeSubtaskCards(value: unknown): SubtaskCard[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((candidate, index) => {
    const item = record(candidate);
    if (!item) return [];
    const title = text(item.title ?? item.task);
    if (!title) return [];
    const rawStatus = text(item.status);
    const status = rawStatus === 'completed'
      ? 'done'
      : ['queued', 'running', 'waiting', 'done', 'failed', 'stopped', 'cancelled'].includes(rawStatus)
        ? rawStatus as SubtaskCard['status']
        : 'running';
    const rawType = text(item.type);
    const type = rawType === 'implement' ? 'implement' : 'explore';
    const goal = text(item.goal ?? item.objective);
    const currentStep = text(item.currentStep ?? item.current_step);
    const summary = text(item.summary);
    const error = text(item.error);
    const parentToolCallId = text(item.parentToolCallId ?? item.parent_tool_call_id);
    const runInBackground = item.runInBackground === true || item.run_in_background === true;
    const model = text(item.model ?? item.model_id);
    const thinkingEffort = text(item.thinkingEffort ?? item.thinking_effort);
    const createdAt = text(item.createdAt ?? item.created_at);
    const completedAt = text(item.completedAt ?? item.completed_at);
    const durationMs = item.durationMs ?? item.duration_ms;
    const swarmIndex = item.swarmIndex ?? item.swarm_index;
    const rawToolSteps = item.toolSteps ?? item.tool_steps;
    const toolSteps = Array.isArray(rawToolSteps)
      ? rawToolSteps.flatMap((candidateStep) => {
          const step = record(candidateStep);
          if (!step) return [];
          const name = text(step.name ?? step.tool ?? step.title);
          if (!name) return [];
          return [{ name, status: text(step.status) || 'running' }];
        })
      : undefined;
    return [{
      id: text(item.id) || `subtask_${index}`,
      ...(parentToolCallId ? { parentToolCallId } : {}),
      ...(runInBackground ? { runInBackground: true } : {}),
      type,
      title,
      status,
      ...(goal ? { goal } : {}),
      ...(currentStep ? { currentStep } : {}),
      ...(summary ? { summary } : {}),
      ...(toolSteps ? { toolSteps } : {}),
      ...(error ? { error } : {}),
      ...(model ? { model } : {}),
      ...(thinkingEffort ? { thinkingEffort } : {}),
      ...(createdAt ? { createdAt } : {}),
      ...(completedAt ? { completedAt } : {}),
      ...(typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0 ? { durationMs } : {}),
      ...(typeof swarmIndex === 'number' && Number.isInteger(swarmIndex) && swarmIndex >= 0 ? { swarmIndex } : {}),
    }];
  });
}

function normalizeShellToolSource(value: unknown): ForegroundShell['toolSource'] {
  const source = record(value);
  const runId = text(source?.runId);
  const toolStepId = text(source?.toolStepId);
  return runId && toolStepId ? { runId, toolStepId } : undefined;
}

export function normalizeBackgroundJob(value: unknown): BackgroundJob | undefined {
  const item = record(value);
  if (!item) return undefined;
  const command = text(item.command ?? item.cmd);
  const id = text(item.id ?? item.job_id);
  if (!id || !command) return undefined;
  const rawStatus = text(item.status);
  const status = rawStatus === 'completed'
    ? 'done'
    : ['running', 'done', 'failed', 'killed', 'lost'].includes(rawStatus)
      ? rawStatus as BackgroundJob['status']
      : 'running';
  const output = typeof item.output === 'string' ? item.output : undefined;
  const outputOffset = typeof item.output_offset === 'number'
    && Number.isSafeInteger(item.output_offset) && item.output_offset >= 0
    ? item.output_offset
    : undefined;
  const failureDiagnostic = text(item.failure_diagnostic);
  const toolSource = normalizeShellToolSource(item.toolSource);
  const exitCode = item.exit_code === null || Number.isFinite(Number(item.exit_code))
    ? item.exit_code === null ? null : Number(item.exit_code)
    : undefined;
  const startedAt = Number.isFinite(Number(item.started_at))
    ? Number(item.started_at)
    : undefined;
  const finishedAt = item.finished_at === null || Number.isFinite(Number(item.finished_at))
    ? item.finished_at === null ? null : Number(item.finished_at)
    : undefined;
  return {
    id,
    command,
    title: text(item.title) || command,
    status,
    ...(output !== undefined ? { output } : {}),
    ...(outputOffset !== undefined ? { output_offset: outputOffset } : {}),
    ...(failureDiagnostic ? { failure_diagnostic: failureDiagnostic } : {}),
    ...(toolSource ? { toolSource } : {}),
    ...(exitCode !== undefined ? { exit_code: exitCode } : {}),
    ...(startedAt !== undefined ? { started_at: startedAt } : {}),
    ...(finishedAt !== undefined ? { finished_at: finishedAt } : {}),
  };
}

export function normalizeBackgroundJobs(value: unknown): BackgroundJob[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map(normalizeBackgroundJob).filter((job): job is BackgroundJob => Boolean(job));
}

export function normalizeForegroundShell(value: unknown): ForegroundShell | undefined {
  const item = record(value);
  if (!item) return undefined;
  const command = text(item.command ?? item.cmd);
  if (!command) return undefined;
  const rawStatus = text(item.status);
  const status = ['running', 'awaiting', 'completed', 'failed', 'killed'].includes(rawStatus)
    ? rawStatus as ForegroundShell['status']
    : 'running';
  const output = typeof item.output === 'string' ? item.output : undefined;
  const toolSource = normalizeShellToolSource(item.toolSource);
  return {
    ...(text(item.id) ? { id: text(item.id) } : {}),
    command,
    title: text(item.title) || command,
    status,
    ...(output !== undefined ? { output } : {}),
    ...(toolSource ? { toolSource } : {}),
  };
}

export function normalizeRunStats(value: unknown): RunStats | undefined {
  const item = record(value);
  if (!item) return undefined;
  const sessionTokens = Number.isFinite(Number(item.session_tokens))
    ? Math.max(0, Math.trunc(Number(item.session_tokens)))
    : undefined;
  return {
    tool_steps: Math.max(0, Math.trunc(number(item.tool_steps))),
    max_steps: Math.max(1, Math.trunc(number(item.max_steps, 24))),
    ...(sessionTokens !== undefined ? { session_tokens: sessionTokens } : {}),
    ...(typeof item.fuse_triggered === 'boolean' ? { fuse_triggered: item.fuse_triggered } : {}),
    ...(Number.isFinite(Number(item.consecutive_failures))
      ? { consecutive_failures: Math.max(0, Math.trunc(Number(item.consecutive_failures))) }
      : {}),
  };
}

export function normalizeDiagnosticIssues(value: unknown): DiagnosticIssue[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((candidate) => {
    const item = record(candidate);
    if (!item) return [];
    const message = text(item.message);
    if (!message) return [];
    return [{
      ...(item.source === 'mcp' ? { source: 'mcp' as const } : {}),
      tool: text(item.tool) || 'diagnostics',
      path: text(item.path),
      line: text(item.line),
      message,
    }];
  });
}

export function normalizeOutputEvents(value: unknown): OutputEvent[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const allowed = new Set([
    'assistant', 'tool', 'shell_echo', 'system_prompt', 'boundary_marker', 'ansi', 'debug', 'stderr',
  ]);
  return value.flatMap((candidate) => {
    const item = record(candidate);
    if (!item) return [];
    const type = text(item.type);
    const content = typeof item.content === 'string' ? item.content : '';
    if (!allowed.has(type)) return [];
    return [{ type: type as OutputEvent['type'], visible: Boolean(item.visible), content }];
  });
}

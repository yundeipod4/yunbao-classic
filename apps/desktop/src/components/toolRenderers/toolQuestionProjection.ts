import type {
  QuestionAnswer,
  QuestionCard,
  QuestionItem,
  QuestionOption,
  ToolStep,
} from '../../types';
import {
  parseToolStepDetail,
  toolArgumentsForStep,
} from '../../services/toolSemantics';

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as UnknownRecord
    : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function optionsFor(value: unknown, questionIndex: number): QuestionOption[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((candidate, optionIndex) => {
    const option = record(candidate);
    if (!option) return [];
    const label = text(option.label ?? option.text ?? option.title);
    if (!label) return [];
    const description = text(option.description ?? option.detail);
    return [{
      id: text(option.id) || `opt_${questionIndex}_${optionIndex}`,
      label,
      ...(description ? { description } : {}),
    }];
  });
}

function questionsFor(args: UnknownRecord): QuestionItem[] {
  const rawQuestions = Array.isArray(args.questions) ? args.questions : [args];
  return rawQuestions.flatMap((candidate, questionIndex) => {
    const question = record(candidate);
    if (!question) return [];
    const prompt = text(question.question ?? question.prompt ?? question.title);
    if (!prompt) return [];
    const header = text(question.header);
    const body = text(question.body ?? question.description);
    const multiSelect = question.multiSelect ?? question.multi_select;
    const allowOther = question.allowOther ?? question.allow_other;
    return [{
      id: text(question.id) || `q_${questionIndex}`,
      question: prompt,
      options: optionsFor(question.options, questionIndex),
      ...(header ? { header } : {}),
      ...(body ? { body } : {}),
      ...(typeof multiSelect === 'boolean' ? { multiSelect } : {}),
      ...(typeof allowOther === 'boolean' ? { allowOther } : {}),
    }];
  });
}

function outputPayload(step: ToolStep): UnknownRecord | null {
  const parsed = parseToolStepDetail(step.detail);
  const candidate = parsed.body ?? (typeof step.detail === 'string' ? step.detail.trim() : '');
  if (!candidate) return null;
  try {
    return record(JSON.parse(candidate));
  } catch {
    return null;
  }
}

function answerForQuestion(value: unknown, question: QuestionItem): QuestionAnswer | null {
  const structured = record(value);
  if (structured) {
    const kind = text(structured.kind);
    if (kind === 'single') {
      const optionId = text(structured.optionId ?? structured.option_id);
      return optionId ? { kind, optionId } : null;
    }
    if (kind === 'multi') {
      const rawIds = structured.optionIds ?? structured.option_ids;
      const optionIds = Array.isArray(rawIds) ? rawIds.map(text).filter(Boolean) : [];
      return { kind, optionIds };
    }
    if (kind === 'other') return { kind, text: text(structured.text) };
    if (kind === 'skipped') return { kind };
  }
  if (value === true) return { kind: 'other', text: 'Answered' };
  const raw = text(value);
  if (!raw) return null;
  const byLabel = new Map(question.options.map((option) => [option.label, option.id]));
  const exact = byLabel.get(raw);
  if (exact) return question.multiSelect
    ? { kind: 'multi', optionIds: [exact] }
    : { kind: 'single', optionId: exact };
  if (!question.multiSelect) return { kind: 'other', text: raw };
  const optionIds: string[] = [];
  const other: string[] = [];
  raw.split(',').map((part) => part.trim()).filter(Boolean).forEach((part) => {
    const optionId = byLabel.get(part);
    if (optionId) optionIds.push(optionId);
    else other.push(part);
  });
  return other.length
    ? { kind: 'multiWithOther', optionIds, otherText: other.join(', ') }
    : { kind: 'multi', optionIds };
}

/** Clutch tool output -> fixed-G2 completed AskUser receipt; pending input stays in ChatDock. */
export function questionReceiptForToolStep(step: ToolStep): QuestionCard | null {
  if (step.status !== 'completed') return null;
  const questions = questionsFor(toolArgumentsForStep(step));
  if (!questions.length) return null;
  const output = outputPayload(step);
  const rawAnswers = record(output?.answers);
  if (!rawAnswers) return null;
  const answers: Record<string, QuestionAnswer> = {};
  questions.forEach((question, index) => {
    const value = rawAnswers[question.question]
      ?? rawAnswers[question.id]
      ?? rawAnswers[`q_${index}`];
    const answer = answerForQuestion(value, question);
    if (answer) answers[question.id] = answer;
  });
  const note = text(output?.note);
  const first = questions[0];
  return {
    questionId: step.id,
    question: first.question,
    options: first.options,
    questions,
    status: Object.keys(answers).length ? 'answered' : 'cancelled',
    answers,
    ...(note ? { note } : {}),
  };
}

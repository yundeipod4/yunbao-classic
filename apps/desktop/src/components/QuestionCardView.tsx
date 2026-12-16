/**
 * In-chat structured questions adapted from Kimi QuestionCard.
 * One card owns navigation, single/multi selection, Other, submit, and skip.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  QuestionAnswer,
  QuestionCard as QuestionCardData,
  QuestionItem,
  QuestionOption,
  QuestionResponse,
} from '../types';
import { renderChatMarkdown } from './chatContentRender';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { PreparedDefinitionReview } from './PreparedDefinitionReview';
import { hasOpenDialog } from './ui/Dialog';
import { isBlockedByOpenMenu } from './ui/menuPresence';

function QuestionDisclosures({ items }: { items: NonNullable<QuestionItem['disclosures']> }) {
  return <div className="question-disclosures">{items.map((item, index) => (
    <details className="question-disclosure" key={`${index}:${item.title}`}>
      <summary>{item.title}</summary>
      <div className="qmdbody">{renderChatMarkdown(item.body)}</div>
    </details>
  ))}</div>;
}

export function questionItems(card: QuestionCardData): QuestionItem[] {
  if (card.questions?.length) return card.questions;
  return [{
    id: 'q_1',
    question: card.question,
    options: card.options,
    allowOther: card.allowCustom !== false,
  }];
}

function isRecommendedOption(option: QuestionOption): boolean {
  return option.recommended === true
    || /\b(?:recommended|recommend)\b|推荐/i.test(`${option.label} ${option.description ?? ''}`);
}

export function seedRecommendedQuestionAnswers(
  card: QuestionCardData,
): Record<string, QuestionAnswer> {
  const answers: Record<string, QuestionAnswer> = {};
  for (const question of questionItems(card)) {
    const recommended = question.options.filter(isRecommendedOption);
    if (!recommended.length) continue;
    answers[question.id] = question.multiSelect
      ? { kind: 'multi', optionIds: recommended.map((option) => option.id) }
      : { kind: 'single', optionId: recommended[0].id };
  }
  return answers;
}

export function questionIsAnswered(answer: QuestionAnswer | undefined): boolean {
  if (!answer) return false;
  if (answer.kind === 'single') return Boolean(answer.optionId);
  if (answer.kind === 'multi') return answer.optionIds.length > 0;
  if (answer.kind === 'other') return answer.text.trim().length > 0;
  if (answer.kind === 'multiWithOther') {
    return answer.optionIds.length > 0 || answer.otherText.trim().length > 0;
  }
  return answer.kind === 'skipped';
}

export function toggleQuestionOption(
  question: QuestionItem,
  current: QuestionAnswer | undefined,
  optionId: string,
): QuestionAnswer {
  if (!question.multiSelect) {
    return current?.kind === 'single' && current.optionId === optionId
      ? { kind: 'single', optionId: '' }
      : { kind: 'single', optionId };
  }
  const optionIds = current?.kind === 'multi' || current?.kind === 'multiWithOther'
    ? [...current.optionIds]
    : [];
  const index = optionIds.indexOf(optionId);
  if (index >= 0) optionIds.splice(index, 1);
  else optionIds.push(optionId);
  return current?.kind === 'multiWithOther'
    ? { kind: 'multiWithOther', optionIds, otherText: current.otherText }
    : { kind: 'multi', optionIds };
}

export function setQuestionOtherAnswer(
  question: QuestionItem,
  current: QuestionAnswer | undefined,
  text: string,
): QuestionAnswer {
  if (!question.multiSelect) return { kind: 'other', text };
  const optionIds = current?.kind === 'multi' || current?.kind === 'multiWithOther'
    ? [...current.optionIds]
    : [];
  return { kind: 'multiWithOther', optionIds, otherText: text };
}

export function buildQuestionResponse(
  answers: Record<string, QuestionAnswer>,
  note?: string,
  method: QuestionResponse['method'] = 'click',
): QuestionResponse {
  return {
    answers,
    method,
    ...(note ? { note } : {}),
  };
}

export function questionMinimizedSummary(
  card: QuestionCardData,
  step: number,
  answers: Record<string, QuestionAnswer>,
): string {
  const questions = questionItems(card);
  const current = questions[Math.min(Math.max(step, 0), questions.length - 1)];
  const selected = answerLabel(current, answers[current.id]);
  return selected ? `${current.question} · ${selected}` : current.question;
}

export type QuestionKeyboardAction =
  | { type: 'none' }
  | { type: 'option'; optionId: string }
  | { type: 'next' }
  | { type: 'submit' }
  | { type: 'dismiss' };

export function questionKeyboardAction({
  key,
  card,
  step,
  answers,
  minimized,
  busy,
  inField,
}: {
  key: string;
  card: QuestionCardData;
  step: number;
  answers: Record<string, QuestionAnswer>;
  minimized: boolean;
  busy: boolean;
  inField: boolean;
}): QuestionKeyboardAction {
  if (busy || card.status !== 'pending') return { type: 'none' };
  const questions = questionItems(card);
  const current = questions[Math.min(Math.max(step, 0), questions.length - 1)];
  if (key === 'Enter') {
    if (minimized) return { type: 'none' };
    if (step < questions.length - 1 && questionIsAnswered(answers[current.id])) {
      return { type: 'next' };
    }
    return questions.every((question) => questionIsAnswered(answers[question.id]))
      ? { type: 'submit' }
      : { type: 'none' };
  }
  if (inField) return { type: 'none' };
  if (key === 'Escape') return { type: card.allowSkip === false ? 'none' : 'dismiss' };
  if (minimized) return { type: 'none' };
  const optionIndex = Number.parseInt(key, 10) - 1;
  if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex > 8) {
    return { type: 'none' };
  }
  const option = current.options[optionIndex];
  return option ? { type: 'option', optionId: option.id } : { type: 'none' };
}

function selectedOption(answer: QuestionAnswer | undefined, optionId: string): boolean {
  if (!answer) return false;
  if (answer.kind === 'single') return answer.optionId === optionId;
  if (answer.kind === 'multi' || answer.kind === 'multiWithOther') {
    return answer.optionIds.includes(optionId);
  }
  return false;
}

function otherText(answer: QuestionAnswer | undefined): string {
  if (answer?.kind === 'other') return answer.text;
  if (answer?.kind === 'multiWithOther') return answer.otherText;
  return '';
}

function otherSelected(answer: QuestionAnswer | undefined): boolean {
  return answer?.kind === 'other' || answer?.kind === 'multiWithOther';
}

function answerLabel(question: QuestionItem, answer: QuestionAnswer | undefined): string {
  if (!answer) return '';
  const labels = new Map(question.options.map((option) => [option.id, option.label]));
  if (answer.kind === 'single') return labels.get(answer.optionId) ?? answer.optionId;
  if (answer.kind === 'multi') {
    return answer.optionIds.map((id) => labels.get(id) ?? id).join('、');
  }
  if (answer.kind === 'other') return answer.text;
  if (answer.kind === 'multiWithOther') {
    return [
      ...answer.optionIds.map((id) => labels.get(id) ?? id),
      answer.otherText,
    ].filter(Boolean).join('、');
  }
  return '—';
}

function resolvedQuestionRows(
  card: QuestionCardData,
  question: QuestionItem,
  index: number,
): { id: string; label: string; freeText?: boolean }[] {
  const answer = card.answers?.[question.id];
  if (!answer) {
    const label = index === 0 ? card.selectedLabel || card.selectedId : '';
    return label ? [{ id: 'legacy', label }] : [];
  }
  const optionIds = answer.kind === 'single' ? [answer.optionId]
    : answer.kind === 'multi' || answer.kind === 'multiWithOther' ? answer.optionIds : [];
  const rows: { id: string; label: string; freeText?: boolean }[] = question.options
    .filter((option) => optionIds.includes(option.id))
    .map((option) => ({ id: option.id, label: option.label }));
  // Restored receipts can outlive their option definitions. Keep their answer IDs visible.
  for (const id of optionIds) {
    if (id && !question.options.some((option) => option.id === id)) rows.push({ id, label: id });
  }
  const text = otherText(answer);
  if (text) rows.push({ id: 'free-text', label: text, freeText: true });
  return rows;
}

export function QuestionCardView({
  card,
  t,
  interactive,
  busy = false,
  onAnswer,
  onSelect,
}: {
  card: QuestionCardData;
  t: (key: string) => string;
  interactive?: boolean;
  busy?: boolean;
  onAnswer?: (response: QuestionResponse) => void;
  /** Legacy callback retained for restored one-question cards. */
  onSelect?: (option: QuestionOption) => void;
}) {
  const questions = useMemo(() => questionItems(card), [card]);
  const [step, setStep] = useState(0);
  const [expanded, setExpanded] = useState(true);
  const [answers, setAnswers] = useState<Record<string, QuestionAnswer>>(
    () => card.answers ?? seedRecommendedQuestionAnswers(card),
  );
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const bodyRef = useRef<HTMLDivElement>(null);
  const otherInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setStep(0);
    setExpanded(true);
    setHighlightedIndex(0);
    setAnswers(card.answers ?? seedRecommendedQuestionAnswers(card));
  }, [card.questionId, card.status]);

  const current = questions[Math.min(step, questions.length - 1)];
  const status = card.status;
  const canChoose = Boolean(interactive && status === 'pending' && (onAnswer || onSelect));
  const canSubmit = questions.every((question) => questionIsAnswered(answers[question.id]));
  const sourceLabel = card.source ? [card.source.label === card.source.id ? '' : card.source.label, card.source.detail]
    .filter(Boolean).join(' · ') : '';
  const source = card.source && sourceLabel ? <span className="qsource" data-testid="question-source"
    title={`${sourceLabel}\n${card.source.id}`}>{sourceLabel}</span> : null;
  const sourceId = sourceLabel ? undefined : card.source?.id;

  const updateAnswer = (answer: QuestionAnswer) => {
    setAnswers((currentAnswers) => ({ ...currentAnswers, [current.id]: answer }));
  };
  const chooseOption = (optionId: string, index: number) => {
    if (!canChoose || busy) return;
    setHighlightedIndex(index);
    updateAnswer(toggleQuestionOption(current, answers[current.id], optionId));
  };
  const chooseOther = (focus = false) => {
    if (!canChoose || busy) return;
    setHighlightedIndex(current.options.length);
    updateAnswer(setQuestionOtherAnswer(
      current,
      answers[current.id],
      otherText(answers[current.id]),
    ));
    if (focus) requestAnimationFrame(() => otherInputRef.current?.focus());
  };
  const submit = (method: QuestionResponse['method'] = 'click') => {
    if (!canChoose || busy || !canSubmit) return;
    if (onAnswer) {
      onAnswer(buildQuestionResponse(answers, undefined, method));
      return;
    }
    const first = questions[0];
    const answer = answers[first.id];
    if (answer?.kind === 'single') {
      const option = first.options.find((candidate) => candidate.id === answer.optionId);
      if (option) onSelect?.(option);
    }
  };
  const skip = () => {
    if (!canChoose || busy || !onAnswer || card.allowSkip === false) return;
    onAnswer(buildQuestionResponse(
      Object.fromEntries(questions.map((question) => [question.id, { kind: 'skipped' } as const])),
      t('User skipped the question'),
    ));
  };

  useEffect(() => {
    setHighlightedIndex(0);
    bodyRef.current?.scrollTo({ top: 0 });
  }, [step, card.questionId]);

  useEffect(() => {
    const option = bodyRef.current?.querySelectorAll<HTMLElement>('.qopt')[highlightedIndex];
    option?.scrollIntoView({ block: 'nearest' });
  }, [highlightedIndex]);

  useEffect(() => {
    if (!canChoose) return undefined;
    const handleKeydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey
        || event.repeat || event.isComposing || event.keyCode === 229 || hasOpenDialog() || isBlockedByOpenMenu(null) || busy) return;
      const activeTag = (document.activeElement?.tagName ?? '').toLowerCase();
      const inField = Boolean(document.activeElement?.closest('input, textarea, select, [contenteditable="true"]'));
      if (activeTag === 'button' || activeTag === 'summary'
        || document.activeElement?.closest('[role="menu"], .question-disclosure')) return;

      if (event.key === 'Enter') {
        if (!expanded || inField) return;
        event.preventDefault();
        if (step < questions.length - 1 && questionIsAnswered(answers[current.id])) {
          setStep((value) => Math.min(value + 1, questions.length - 1));
        } else if (canSubmit) {
          submit('enter');
        }
        return;
      }
      if (inField) return;
      if (event.key === 'Escape') {
        if (!onAnswer || card.allowSkip === false) return;
        event.preventDefault();
        skip();
        return;
      }
      if (!expanded) return;

      const optionCount = current.options.length + (current.allowOther !== false ? 1 : 0);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (optionCount === 0) return;
        event.preventDefault();
        const direction = event.key === 'ArrowDown' ? 1 : -1;
        const next = Math.min(optionCount - 1, Math.max(0, highlightedIndex + direction));
        setHighlightedIndex(next);
        const option = current.options[next];
        if (!current.multiSelect) {
          if (option) updateAnswer(toggleQuestionOption(current, answers[current.id], option.id));
          else chooseOther();
        }
        return;
      }
      if (event.key === ' ' && current.multiSelect) {
        event.preventDefault();
        const option = current.options[highlightedIndex];
        if (option) updateAnswer(toggleQuestionOption(current, answers[current.id], option.id));
        else if (current.allowOther !== false) chooseOther(true);
        return;
      }
      const number = Number.parseInt(event.key, 10);
      if (Number.isNaN(number) || number < 1 || number > 9) return;
      const index = number - 1;
      const option = current.options[index];
      if (!option) return;
      event.preventDefault();
      chooseOption(option.id, index);
    };
    document.addEventListener('keydown', handleKeydown);
    return () => document.removeEventListener('keydown', handleKeydown);
  }, [
    answers,
    busy,
    card.allowSkip,
    canChoose,
    canSubmit,
    current,
    expanded,
    highlightedIndex,
    onAnswer,
    questions.length,
    step,
  ]);

  if (status !== 'pending') {
    const cancelled = status === 'cancelled';
    return (
      <div
        className={`ask-receipt${cancelled ? ' flat' : ''}`}
        data-testid="question-receipt"
        data-status={status}
      >
        {cancelled ? (
          <span className="rc-flat">
            {card.note || `${questions[0]?.question} — ${t('Question cancelled')}`}
          </span>
        ) : (
          <>
            <div className="rc-head" title={sourceId}>
              <span>{t('Collected your answers')} · {t(questions.length === 1 ? '{n} question' : '{n} questions').replace('{n}', String(questions.length))}</span>
              <span className="rc-st" aria-hidden="true">
                <YunbaoIcon name="check" role="metadata" />
              </span>
            </div>
            {source}
            {questions.map((question, index) => {
              const rows = resolvedQuestionRows(card, question, index);
              return (
                <div key={question.id} className="rc-q">
                  <div className="rc-qtext">{question.question}</div>
                  {question.disclosures?.length ? <details className="question-disclosure">
                    <summary>查看确认内容</summary>
                    {question.body ? <div className="qmdbody">{renderChatMarkdown(question.body)}</div> : null}
                    <QuestionDisclosures items={question.disclosures} />
                    {question.preparedDefinitions ? <PreparedDefinitionReview
                      key={JSON.stringify([card.questionId, question.id, question.preparedDefinitions])}
                      target={question.preparedDefinitions} /> : null}
                  </details> : null}
                  {rows.length ? rows.map((row) => (
                    <div key={`${row.freeText ? 'text' : 'option'}:${row.id}`} className="rc-answer">
                      <span className="rc-lb">{row.label}</span>
                      {row.freeText ? <span className="rc-ds">{t('(free text)')}</span> : null}
                    </div>
                  )) : (
                    <div className="rc-qskip">{t('No answer')}</div>
                  )}
                </div>
              );
            })}
          </>
        )}
      </div>
    );
  }

  return (
    <div
      className={`qcard${expanded ? '' : ' minimized'}`}
      data-testid="question-card"
      data-status={status}
      data-question-count={questions.length}
      data-question-header={current.header || undefined}
      aria-busy={busy || undefined}
      aria-label={!expanded ? questionMinimizedSummary(card, step, answers) : undefined}
    >
      <div
        className={`qh${expanded ? '' : ' clickable'}`}
        onClick={() => {
          if (!expanded) setExpanded(true);
        }}
      >
        <span className="qh-ic" aria-hidden="true"><YunbaoIcon name="chat" role="navigation" /></span>
        {questions.length > 1 ? (
          <span className="qh-chip" data-testid={`question-step-${current.id}`}>{step + 1}</span>
        ) : null}
        <span className="qtitle" title={sourceId} data-testid={!expanded ? 'question-minimized-summary' : undefined}>
          {source}
          {current.header ? `${current.header} · ` : ''}{current.question}
        </span>
        <IconButton
          className="qmin"
          size="sm"
          label={expanded ? t('Minimize question') : t('Expand question')}
          title={expanded ? t('Minimize question') : t('Expand question')}
          onClick={(event) => {
            event.stopPropagation();
            setExpanded((value) => !value);
          }}
        >
          <YunbaoIcon name={expanded ? 'remove' : 'expand_less'} role="control" />
        </IconButton>
        {card.allowSkip !== false ? <IconButton
          className="qclose"
          size="sm"
          label={t('Dismiss')}
          title={t('Dismiss')}
          disabled={busy || !onAnswer}
          onClick={(event) => {
            event.stopPropagation();
            skip();
          }}
        >
          <YunbaoIcon name="close" role="control" />
        </IconButton> : null}
      </div>

      {expanded ? (
        <>
          <div className="qbody" ref={bodyRef}>
            {current.body ? <div className="qmdbody">{renderChatMarkdown(current.body)}</div> : null}
            {current.disclosures?.length ? <QuestionDisclosures key={`${card.questionId}:${current.id}`} items={current.disclosures} /> : null}
            {current.preparedDefinitions ? <PreparedDefinitionReview
              key={JSON.stringify([card.questionId, current.id, current.preparedDefinitions])}
              target={current.preparedDefinitions} /> : null}

            <div className="qopts" role={current.multiSelect ? 'group' : 'radiogroup'}>
              {current.options.map((option, index) => {
                const selected = selectedOption(answers[current.id], option.id);
                const highlighted = Boolean(current.multiSelect && highlightedIndex === index);
                return (
                  <label
                    key={option.id}
                    role={current.multiSelect ? 'checkbox' : 'radio'}
                    aria-checked={selected}
                    aria-disabled={!canChoose || busy}
                    data-testid={`question-option-${option.id}`}
                    className={`qopt${selected ? ' selected' : ''}${highlighted ? ' highlighted' : ''}`}
                    onClick={(event) => {
                      event.preventDefault();
                      chooseOption(option.id, index);
                    }}
                  >
                    {current.multiSelect ? (
                      <span className="qopt-glyph" aria-hidden="true">
                        <YunbaoIcon className="qopt-check" name={selected ? 'check_box' : 'check_box_outline_blank'} role="navigation" />
                      </span>
                    ) : null}
                    <span className="qopt-text">
                      <span className="qopt-label">{option.label}</span>
                      {option.description ? <span className="qopt-desc">{option.description}</span> : null}
                    </span>
                    <span className="qopt-key">{index + 1}</span>
                  </label>
                );
              })}

              {current.allowOther !== false ? (
                <label
                  className={`qopt${otherSelected(answers[current.id]) ? ' selected' : ''}${current.multiSelect && highlightedIndex === current.options.length ? ' highlighted' : ''}`}
                  role={current.multiSelect ? 'checkbox' : 'radio'}
                  aria-checked={otherSelected(answers[current.id])}
                  aria-disabled={!canChoose || busy}
                  onClick={(event) => {
                    event.preventDefault();
                    chooseOther(true);
                  }}
                >
                  {current.multiSelect ? (
                    <span className="qopt-glyph" aria-hidden="true">
                      <YunbaoIcon className="qopt-check" name={otherSelected(answers[current.id]) ? 'check_box' : 'check_box_outline_blank'} role="navigation" />
                    </span>
                  ) : null}
                  <span className="qopt-text qopt-text-other">
                    <span className="qopt-label">{current.otherLabel ?? t('Other')}</span>
                    {current.otherDescription ? (
                      <span className="qopt-desc">{current.otherDescription}</span>
                    ) : null}
                  </span>
                  <input
                    ref={otherInputRef}
                    data-input-owner="g2-question-other-answer"
                    type="text"
                    data-testid="question-other-input"
                    value={otherText(answers[current.id])}
                    disabled={!canChoose || busy}
                    onClick={(event) => event.stopPropagation()}
                    onFocus={() => chooseOther()}
                    onChange={(event) => updateAnswer(
                      setQuestionOtherAnswer(current, answers[current.id], event.target.value),
                    )}
                    className="other-input"
                  />
                </label>
              ) : null}
            </div>

            {card.note ? <p className="qnote">{card.note}</p> : null}
            {card.error ? <p role="alert" data-testid="question-error" className="qerror">{card.error}</p> : null}
          </div>
          <div className="qfoot">
            <div className="qbtns">
              {questions.length > 1 ? (
                <Button capsule className="qfoot-btn" size="md" variant="ghost"
                  disabled={!canChoose || busy || step === 0}
                  onClick={() => setStep((value) => Math.max(0, value - 1))}>
                  {t('‹ Previous question')}
                </Button>
              ) : null}
              {card.allowSkip !== false ? <Button capsule className="qfoot-btn" size="md" variant="ghost"
                disabled={!canChoose || busy || !onAnswer} onClick={skip}>
                {t('Dismiss')}
              </Button> : null}
              {step < questions.length - 1 ? (
                <Button
                  capsule shortcutIcons={['key-enter']}
                  className="qfoot-btn qfoot-main"
                  size="md"
                  variant="primary"
                  disabled={!canChoose || busy || !questionIsAnswered(answers[current.id])}
                  onClick={() => setStep((value) => Math.min(value + 1, questions.length - 1))}
                >
                  {t('Next question ›')}
                </Button>
              ) : (
                <Button
                  capsule shortcutIcons={['key-enter']}
                  className="qfoot-btn qfoot-main"
                  size="md"
                  variant="primary"
                  loading={busy}
                  disabled={!canChoose || !canSubmit}
                  onClick={() => submit()}
                >
                  {t('Submit')}
                </Button>
              )}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

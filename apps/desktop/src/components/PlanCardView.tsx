/**
 * Direct React port of the active dist-web ApprovalCard.
 * Yunbao keeps approval payloads and callbacks; this component owns the one
 * direct G2 approval hierarchy while keeping Yunbao approval facts and actions.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PlanCard as PlanCardData } from '../types';
import { parseUnifiedDiffLines } from './chat/toolDiffDetail';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { Input } from './ui/Input';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { PlainPathText } from './chatContentRender';
import { hasOpenDialog } from './ui/Dialog';
import { isBlockedByOpenMenu } from './ui/menuPresence';

/** Strip model-supplied "1." / "1)" (repeat) so UI does not show "1. 1. …". */
export function stripPlanStepIndex(step: string): string {
  let cleaned = step.trim();
  for (let i = 0; i < 4; i += 1) {
    const next = cleaned.replace(/^\s*(?:\d+[\.\)\:．、]\s*|\d+\s+)/, '').trim();
    if (next === cleaned) break;
    cleaned = next;
  }
  return cleaned || step.trim();
}

export type PlanStepComment = { step: number; text: string; comment: string };

/** Build JSON revise payload for plan approval with per-step notes (D31). */
export function formatPlanRevisePayload(
  note: string,
  steps: string[],
  stepComments: string[],
): string {
  const annotations: PlanStepComment[] = [];
  for (let i = 0; i < steps.length; i += 1) {
    const comment = (stepComments[i] ?? '').trim();
    if (!comment) continue;
    annotations.push({
      step: i + 1,
      text: stripPlanStepIndex(steps[i] ?? ''),
      comment,
    });
  }
  return JSON.stringify({ note: note.trim(), stepComments: annotations });
}

export function hasPlanStepComments(stepComments: string[]): boolean {
  return stepComments.some((value) => value.trim().length > 0);
}

type ApprovalKind = NonNullable<PlanCardData['kind']>;

const KIND_TITLE: Record<ApprovalKind, string> = {
  shell: 'Run command?',
  diff: 'Apply changes?',
  file: 'Write file?',
  fileop: 'File operation?',
  url: 'Fetch URL?',
  search: 'Search?',
  invocation: 'Invoke?',
  todo: 'Update todo?',
  plan_review: 'Ready to build with this plan?',
  generic: 'Approve action?',
};

function approvalHeadline(card: PlanCardData): string {
  const kind = card.kind ?? 'plan_review';
  if (kind === 'diff' || kind === 'file' || kind === 'fileop') {
    return card.path ?? card.diffFiles?.[0]?.path ?? '';
  }
  if (kind === 'shell') return card.command ?? '';
  if (kind === 'url') return card.url ?? '';
  if (kind === 'search') return card.query ?? '';
  if (kind === 'invocation') return card.name ?? card.toolName ?? '';
  if (kind === 'generic') return card.summary ?? '';
  return '';
}

export function PlanCardView({
  card,
  t,
  stepComments,
  onStepCommentChange,
  onOpenFile,
  interactive = false,
  busy = false,
  error,
  onApprove,
  onReject,
  onFeedback,
}: {
  card: PlanCardData;
  t: (key: string) => string;
  stepComments?: string[];
  onStepCommentChange?: (index: number, value: string) => void;
  onOpenFile?: (path: string) => void;
  interactive?: boolean;
  busy?: boolean;
  error?: string;
  onApprove?: (scope: 'once' | 'session') => void;
  onReject?: () => void;
  onFeedback?: (feedback: string) => void;
}) {
  const [minimized, setMinimized] = useState(false);
  const [cardScrolled, setCardScrolled] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedback, setFeedback] = useState('');
  const composing = useRef(false);
  const isMac = typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/i.test(navigator.platform);
  const kind = card.kind ?? 'plan_review';
  const isPlanReview = kind === 'plan_review';
  const pending = card.status === 'pending';
  const actionsEnabled = interactive && pending;
  const savedComments = card.stepComments ?? [];
  const activeStepComments = stepComments ?? [];
  const headline = approvalHeadline(card);
  const diffFiles = useMemo(() => (
    (card.diffFiles ?? []).map((file) => ({
      ...file,
      lines: parseUnifiedDiffLines(file.patch ?? ''),
    }))
  ), [card.diffFiles]);

  const submitFeedback = () => {
    if (busy || !onFeedback) return;
    const payload = feedback.trim();
    if (!payload && !hasPlanStepComments(activeStepComments)) return;
    onFeedback(payload);
  };

  useEffect(() => {
    setFeedbackOpen(false);
    setFeedback('');
  }, [card.toolCallId]);

  useEffect(() => {
    if (!actionsEnabled || minimized) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      const active = document.activeElement;
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229
        || composing.current || event.altKey || event.shiftKey || hasOpenDialog() || isBlockedByOpenMenu(null)
        || active?.closest('input, textarea, [contenteditable="true"], [role="menu"]') || busy) return;
      const plain = !event.metaKey && !event.ctrlKey;
      const enter = event.key === 'Enter' && plain
        && !active?.closest('button, a[href], select, summary, [role="button"]');
      const escape = event.key === 'Escape' && plain;
      const session = event.key === 'Enter'
        && (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
      const key = plain ? event.key : '';
      if (feedbackOpen) {
        if (escape) { event.preventDefault(); setFeedbackOpen(false); setFeedback(''); }
        return;
      }
      if (isPlanReview) {
        if (enter || key === '1') { event.preventDefault(); onApprove?.('once'); }
        else if (key === '2') { event.preventDefault(); setFeedbackOpen(true); }
        else if (escape || key === '3') { event.preventDefault(); onReject?.(); }
        return;
      }
      if (session || key === '2') { event.preventDefault(); onApprove?.('session'); }
      else if (enter || key === '1') { event.preventDefault(); onApprove?.('once'); }
      else if (escape || key === '3') { event.preventDefault(); onReject?.(); }
      else if (key === '4') { event.preventDefault(); setFeedbackOpen(true); }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [actionsEnabled, busy, feedbackOpen, isMac, isPlanReview, minimized, onApprove, onReject]);

  return (
    <div
      className={`appr${minimized ? ' minimized' : ''}${cardScrolled ? ' scrolled' : ''}`}
      data-testid="plan-card"
      data-reference-component="approval-card"
      data-status={card.status}
      data-plan-kind={kind}
      data-approval-kind={kind}
      aria-expanded={!minimized}
      onScroll={(event) => setCardScrolled(event.currentTarget.scrollTop > 0)}
    >
      <div
        className={`ah${minimized ? ' clickable' : ''}`}
        onClick={() => { if (minimized) setMinimized(false); }}
      >
        <span className="akind">{t(KIND_TITLE[kind])}</span>
        {minimized && headline ? <span className="apeek">{headline}</span> : null}
        <IconButton
          size="sm"
          className="amin"
          label={minimized ? t('Expand approval') : t('Minimize approval')}
          onClick={(event) => {
            event.stopPropagation();
            setMinimized((value) => !value);
          }}
        >
          <YunbaoIcon name={minimized ? 'expand_less' : 'remove'} role="control" />
        </IconButton>
      </div>

      {!minimized ? (
        <>
          <div className="ab">
            {isPlanReview && card.path ? (
              <button type="button" className="plan-path" title={card.path} onClick={() => onOpenFile?.(card.path!)}>
                {card.path}
              </button>
            ) : null}

            {kind === 'diff' ? (
              <div className="diff" data-testid="plan-diff-preview">
                {diffFiles.map((file) => (
                  <div className="approval-diff-file" key={file.path}>
                    <div className="code-path">{file.path}</div>
                    {file.lines.map((line, index) => (
                      <div
                        className={`dl${line.type === 'add' ? ' add' : line.type === 'del' ? ' del' : ''}`}
                        key={`${line.type}-${line.oldNo ?? ''}-${line.newNo ?? ''}-${index}`}
                      >
                        <span className="dg">{line.oldNo ?? line.newNo ?? ''}</span>
                        <span className="dc">
                          {line.type === 'add' ? '+' : line.type === 'del' ? '-' : line.type === 'context' ? ' ' : ''}
                          {line.text}
                        </span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            ) : null}

            {kind === 'shell' ? (
              <div className="body-shell" data-testid="plan-shell-preview">
                <div className="shell-cmd" data-testid="plan-shell-command">
                  <span className="shell-dollar">$</span>{card.command}
                </div>
                {card.cwd ? <div className="shell-cwd">cwd: {card.cwd}</div> : null}
                {card.danger ? (
                  <div className="shell-danger">
                    <YunbaoIcon name="alert-triangle" role="metadata" className="shell-danger-ic" />
                    <span>{t(card.danger)}</span>
                  </div>
                ) : null}
              </div>
            ) : null}

            {kind === 'file' ? (
              <div className="body-file" data-testid="approval-file">
                <div className="file-bar">
                  <span className="file-lang">{card.language ?? ''}</span>
                </div>
                <div className="file-content">
                  {(card.content ?? '').split('\n').map((line, index) => (
                    <div className="file-line" key={`${index}-${line.slice(0, 16)}`}>
                      <span className="file-ln">{index + 1}</span>
                      <span className="file-text">{line || ' '}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {kind === 'fileop' ? (
              <div className="body-chip" data-testid="approval-fileop">
                <span className="chip-label">{card.operation || t('File operation')}</span>
                <span className="chip-value">{card.detail || card.path}</span>
              </div>
            ) : null}

            {kind === 'url' ? (
              <div className="body-chip" data-testid="approval-url">
                <span className="chip-label">{card.method || 'GET'}</span>
                <span className="chip-value">{card.url}</span>
              </div>
            ) : null}

            {kind === 'search' ? (
              <div className="body-chip" data-testid="approval-search">
                <span className="chip-label">{t('Search')}</span>
                <span className="chip-value">{card.query}</span>
                {card.scope ? <span className="chip-detail">{t('Scope')}: {card.scope}</span> : null}
              </div>
            ) : null}

            {kind === 'invocation' ? (
              <div className="body-chip" data-testid="approval-invocation">
                <span className="chip-label">{card.invocationKind}</span>
                <span className="chip-value">{card.name || card.toolName}</span>
                {card.description ? <span className="chip-detail">{card.description}</span> : null}
              </div>
            ) : null}

            {kind === 'todo' ? (
              <div className="body-todo" data-testid="approval-todo">
                {(card.items ?? []).map((item, index) => {
                  const done = item.status === 'done' || item.status === 'completed';
                  return (
                    <div className="todo-item" key={`${index}-${item.title}`}>
                      <span className="todo-glyph">{done ? '✓' : '○'}</span>
                      <span className={`todo-title${done ? ' todo-done' : ''}`}>{item.title}</span>
                    </div>
                  );
                })}
              </div>
            ) : null}

            {isPlanReview ? (
              <div className="body-plan" data-testid="approval-plan-review">
                  {card.summary ? <p className="plan-summary"><PlainPathText text={card.summary} /></p> : null}
                  {card.steps.length > 0 ? (
                    <ol className="plan-steps">
                      {card.steps.map((step, index) => (
                        <li key={`${index}-${step.slice(0, 24)}`}>
                          <span className="plan-step-index">{index + 1}.</span>
                          <span className="plan-step-copy"><PlainPathText text={stripPlanStepIndex(step)} /></span>
                          {pending && onStepCommentChange ? (
                            <Input
                              size="sm"
                              className="plan-step-comment"
                              data-testid={`plan-step-comment-${index}`}
                              value={activeStepComments[index] ?? ''}
                              disabled={busy}
                              onChange={(event) => onStepCommentChange(index, event.target.value)}
                              placeholder={t('Comment on this step…')}
                            />
                          ) : null}
                          {!pending && savedComments[index]?.trim() ? (
                            <em className="plan-step-comment-saved">{savedComments[index]}</em>
                          ) : null}
                        </li>
                      ))}
                    </ol>
                  ) : <pre className="plan-raw"><PlainPathText text={card.plan || card.summary || ''} /></pre>}
              </div>
            ) : null}

            {kind === 'generic' ? (
              <div className="body-generic" data-testid="approval-generic">
                <span className="gen-text">{card.summary || card.description || card.toolName || card.title}</span>
              </div>
            ) : null}
            {card.note ? <p className="approval-note">{card.note}</p> : null}
            {error ? <p className="approval-note" role="alert">{error}</p> : null}

            {feedbackOpen ? (
              <div className="feedback-wrap">
                <textarea
                  data-textarea-owner="g2-approval-feedback"
                  className="feedback-ta"
                  autoFocus
                  rows={2}
                  value={feedback}
                  disabled={busy}
                  onChange={(event) => setFeedback(event.target.value)}
                  onKeyDown={(event) => {
                    if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.repeat) return;
                    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submitFeedback(); }
                    if (event.key === 'Escape') { event.preventDefault(); setFeedbackOpen(false); setFeedback(''); }
                  }}
                  onCompositionStart={() => { composing.current = true; }}
                  onCompositionEnd={() => { composing.current = false; }}
                  placeholder={isPlanReview ? t('Suggest plan changes…') : t('Add rejection feedback…')}
                />
                <div className="feedback-hint">{t('Enter to send · Shift+Enter for newline · Esc to cancel')}</div>
              </div>
            ) : null}
          </div>

          {actionsEnabled ? (
          <div className="af" data-testid="approval-actions">
              <div className="abtns">
                {feedbackOpen ? (
                  <>
                    <Button capsule shortcut="Esc" className="kbtn" size="md" data-testid="approval-feedback-cancel" variant="ghost" disabled={busy} onClick={() => { setFeedbackOpen(false); setFeedback(''); }}>
                      {t('Cancel')}
                    </Button>
                    <Button capsule shortcutIcons={["key-enter"]} className="kbtn" size="md" data-testid="approval-feedback-submit" variant="primary" disabled={busy} onClick={submitFeedback}>
                      {t('Reject with feedback')}
                    </Button>
                  </>
                ) : isPlanReview ? (
                  <>
                    <Button capsule className="kbtn" size="md" data-testid="approval-revise" variant="ghost" disabled={busy} onClick={() => setFeedbackOpen(true)}>
                      {t('Revise')}
                    </Button>
                    <Button capsule shortcut="Esc" className="kbtn" size="md" data-testid="approval-reject" variant="ghost" disabled={busy} onClick={onReject}>
                      {t('Reject and Exit')}
                    </Button>
                    <Button capsule shortcutIcons={["key-enter"]} className="kbtn amain" size="md" data-testid="approval-approve-plan" variant="primary" disabled={busy} onClick={() => onApprove?.('once')}>
                      {t('Approve plan')}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button capsule shortcut={isMac ? undefined : 'Ctrl'} shortcutIcons={isMac ? ["key-command", "key-plus", "key-enter"] : ["key-plus", "key-enter"]} className="kbtn approve-session" size="md" data-testid="approval-approve-session" variant="ghost" disabled={busy} onClick={() => onApprove?.('session')}>
                      {t('Approve for session')}
                    </Button>
                    <Button capsule className="kbtn" size="md" data-testid="approval-feedback" variant="ghost" disabled={busy} onClick={() => setFeedbackOpen(true)}>
                      {t('Feedback')}
                    </Button>
                    <Button capsule shortcut="Esc" className="kbtn" size="md" data-testid="approval-reject" variant="ghost" disabled={busy} onClick={onReject}>
                      {t('Reject')}
                    </Button>
                    <Button capsule shortcutIcons={["key-enter"]} className="kbtn amain" size="md" data-testid="approval-approve-once" variant="primary" disabled={busy} onClick={() => onApprove?.('once')}>
                      {t('Approve')}
                    </Button>
                  </>
                )}
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

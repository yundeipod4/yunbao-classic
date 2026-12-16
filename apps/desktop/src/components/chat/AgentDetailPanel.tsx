import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { YunbaoMemberTarget } from '@yunbao/workstation-shared-types';
import type { YunbaoRuntimePort } from '../../services/yunbaoRuntimePort';

import type { SubtaskCard } from '../../types';
import { Badge } from '../ui/Badge';
import { PanelHeader } from '../ui/PanelHeader';
import { Button } from '../ui/Button';
import { YunbaoIcon } from '../ui/YunbaoIcon';
import { agentStateLabel } from './SubagentGrid';
import { createChatFeedProjector } from '../chatFeedProjection';
import { captureVisibleMessageAnchor, scrollDeltaForAnchor, type ScrollAnchor } from '../chatScrollAnchor';
import { AgentProcessContent } from './AgentProcessContent';
import type { OpenMessageFile } from '../chatContentRender';
import { useMemberProcess } from './useMemberProcess';

function phaseLabel(status: SubtaskCard['status'], t: (key: string) => string): string {
  return status === 'running' ? t('Working') : agentStateLabel(status, t);
}

function stepLabel(status: string, t: (key: string) => string, historical: boolean): string {
  if (status === 'cancelled') return t('Cancelled');
  if (status === 'stopped') return t('Stopped');
  if (status === 'queued') return t('Queued');
  if (status === 'awaiting' || status === 'waiting') return t('Waiting');
  if (historical && !['running', 'done', 'completed', 'success', 'passed', 'failed', 'error'].includes(status)) return status;
  if (/fail|error/iu.test(status)) return t('Failed');
  if (/done|complete|success|pass/iu.test(status)) return t('Completed');
  return t('Working');
}

function readingAnchors(body: HTMLElement) {
  const blocks = Array.from(body.querySelectorAll<HTMLElement>('[data-ordered-block], [data-member-message]'))
    .filter(node => node.getBoundingClientRect().height > 0 && !node.closest('[inert]'));
  return blocks.length ? blocks : Array.from(body.querySelectorAll<HTMLElement>('[data-scroll-anchor]'));
}

function readingAnchorId(node: HTMLElement): string {
  return node.dataset.orderedBlock ? `block:${node.dataset.orderedBlock}`
    : node.dataset.memberMessage ? `message:${node.dataset.memberMessage}` : `turn:${node.dataset.scrollAnchor}`;
}

/** Fixed-G2 subagent detail panel. Its card is refreshed from projectChatFeedState. */
export function AgentDetailPanel({
  card,
  t,
  historical = false,
  active = true,
  onStopMember,
  onOpenMemberProcess,
  onOpenWorkspaceFile,
  onRevealWorkspaceFile,
  onResolveWorkspaceMedia,
}: {
  card: SubtaskCard;
  t: (key: string) => string;
  historical?: boolean;
  active?: boolean;
  onStopMember?: (target: YunbaoMemberTarget) => Promise<void>;
  onOpenMemberProcess?: YunbaoRuntimePort['openMemberProcess'];
  onOpenWorkspaceFile?: OpenMessageFile;
  onRevealWorkspaceFile?: (path: string, runId?: string) => void;
  onResolveWorkspaceMedia?: (path: string, runId: string) => Promise<string>;
}) {
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const stoppingRef = useRef(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const followBottomRef = useRef(true);
  const anchorRef = useRef<ScrollAnchor | null>(null);
  const scrollIntentRef = useRef(false);
  const lastScrollTopRef = useRef(0);
  const [showLatest, setShowLatest] = useState(false);
  const member = !historical && Boolean(card.memberTarget);
  const captureReading = useCallback(() => {
    const body = bodyRef.current;
    if (!body || followBottomRef.current) { anchorRef.current = null; return; }
    anchorRef.current = captureVisibleMessageAnchor(readingAnchors(body)
      .map(node => { const rect = node.getBoundingClientRect();
        return { messageId: readingAnchorId(node), top: rect.top, bottom: rect.bottom }; }), body.getBoundingClientRect().top);
  }, []);
  const process = useMemberProcess(member ? card.memberTarget : undefined, active, onOpenMemberProcess, captureReading);
  const projectChatFeed = useMemo(() => createChatFeedProjector(), []);
  const projection = useMemo(() => process.snapshot ? projectChatFeed(process.snapshot) : null, [process.snapshot, projectChatFeed]);
  // The scoped member read can reach a terminal state before the next team update.
  const observed = member ? process.snapshot?.runtimeSource?.memberStatus : undefined;
  const memberTerminal = observed === 'done' || observed === 'failed' || observed === 'stopped' || observed === 'cancelled';
  const status = memberTerminal ? observed : card.status;
  const restoreReading = useCallback(() => {
    const body = bodyRef.current;
    if (!body) return;
    if (followBottomRef.current) body.scrollTop = body.scrollHeight;
    else if (anchorRef.current) {
      const anchor = anchorRef.current;
      const target = readingAnchors(body).find(node => readingAnchorId(node) === anchor.messageId);
      if (target) body.scrollTop += scrollDeltaForAnchor(target.getBoundingClientRect().top, body.getBoundingClientRect().top, anchor);
    }
    lastScrollTopRef.current = body.scrollTop;
  }, []);
  const pauseReading = () => {
    if (!member) return;
    scrollIntentRef.current = true;
    followBottomRef.current = false;
    setShowLatest(true);
    captureReading();
  };
  const progressRevision = [
    card.currentStep ?? '',
    card.summary ?? '',
    card.error ?? '',
    ...(card.toolSteps ?? []).flatMap((step) => [step.name, step.status]),
  ].join('\u0000');

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!active || historical || !body) return;
    if (member) restoreReading();
    else if (followBottomRef.current) body.scrollTop = body.scrollHeight;
  }, [active, historical, member, member ? projection : progressRevision, restoreReading]);

  useLayoutEffect(() => {
    if (!active || !member || !contentRef.current) return;
    const observer = new ResizeObserver(restoreReading);
    observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, [active, member, restoreReading]);

  return (
    <div
      data-testid={`agent-detail-${card.id}`}
      data-agent-state={status}
      className="ap"
    >
      <PanelHeader
        title={t('Preview')}
        subtitle={card.title}
        closable={false}
      >
        <Badge variant="neutral" size="sm" className="ap-phase">
          {process.snapshot?.observationDisconnected ? '上次记录 · ' : ''}{phaseLabel(status, t)}
        </Badge>
      </PanelHeader>
      <div
        ref={bodyRef}
        className="ap-body"
        onWheelCapture={event => {
          let node = event.target instanceof HTMLElement ? event.target : null;
          while (node && node !== event.currentTarget) {
            const style = getComputedStyle(node);
            if (/auto|scroll/.test(style.overflowY) && node.scrollHeight > node.clientHeight) {
              const canScroll = event.deltaY < 0 ? node.scrollTop > 0 : node.scrollTop + node.clientHeight < node.scrollHeight;
              if (canScroll || style.overscrollBehaviorY === 'contain' || style.overscrollBehaviorY === 'none') return;
            }
            node = node.parentElement;
          }
          pauseReading();
        }}
        onTouchStart={pauseReading}
        onTouchMove={pauseReading}
        onPointerDown={event => { if (event.target === event.currentTarget) pauseReading(); }}
        onPointerMove={event => { if (event.buttons && event.target === event.currentTarget) pauseReading(); }}
        onClickCapture={event => {
          if (event.target instanceof Element && event.target.closest('button, .tl-head')) pauseReading();
        }}
        onKeyDown={event => { if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) pauseReading(); }}
        onScroll={(event) => {
          const body = event.currentTarget;
          const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 24;
          if (!member) followBottomRef.current = nearBottom;
          else if (scrollIntentRef.current) {
            followBottomRef.current = nearBottom && body.scrollTop >= lastScrollTopRef.current;
            setShowLatest(!followBottomRef.current);
            scrollIntentRef.current = false;
            captureReading();
          }
          lastScrollTopRef.current = body.scrollTop;
        }}
      >
        <div ref={contentRef}>
        {card.memberTarget ? (
          !historical && !memberTerminal && onStopMember && card.memberStopAvailable ? (
            <div className="ap-field">
              <Button size="sm" variant="secondary" loading={stopping}
                title={t('Stop only this member call; the coordinator and other members continue')}
                onClick={async () => {
                  if (stoppingRef.current) return;
                  stoppingRef.current = true;
                  setStopping(true); setStopError(null);
                  try { await onStopMember(card.memberTarget!); }
                  catch (error) { setStopError(error instanceof Error ? error.message : String(error)); }
                  finally { stoppingRef.current = false; setStopping(false); }
                }}>
                {t(card.memberStopPending ? 'Check stop result' : 'Stop this invocation')}
              </Button>
            </div>
          ) : null
        ) : <div className="ap-type">{card.type}</div>}
        {stopError ? <div className="ap-reason" role="alert">{stopError}</div> : null}
        {card.error ? <div className="ap-reason">{card.error}</div> : null}
        {member ? <>
          <div className="ap-process-scope">本次成员调用 · 只读过程</div>
          {process.loading ? <p role="status">正在读取本次调用的过程…</p> : null}
          {process.error ? <div className="ap-reason" role="alert">{process.error}
            <Button size="sm" variant="secondary" onClick={process.retry}>重试读取</Button>
          </div> : null}
          {process.snapshot?.notices.map(notice => <div key={notice.id} className="ap-reason" role="status">
            {notice.title} · {notice.message}
          </div>)}
          {projection?.runtimeSource?.history?.nextBeforeCursor ? <Button size="sm" variant="secondary"
            data-testid="member-read-earlier" disabled={process.loading || process.page.loading} loading={process.page.loading}
            onClick={() => { pauseReading(); captureReading(); void process.loadEarlier(); }}>
            读取更早记录
          </Button> : null}
          {process.page.error ? <div className="ap-reason" role="alert">{process.page.error} · 已读内容保留，可重试。</div> : null}
          {projection ? <AgentProcessContent projection={projection} t={t}
            preserveOpenOnSeal={showLatest}
            onResolveMedia={onResolveWorkspaceMedia}
            onOpenFile={onOpenWorkspaceFile} onRevealFile={onRevealWorkspaceFile} /> : null}
        </> : <>
        <div className="ap-field">
          <span className="ap-field-label">{t('Task')}</span>
          <div className="ap-field-body">{card.goal || card.title}</div>
        </div>
        {card.currentStep ? (
          <div className="ap-field">
            <span className="ap-field-label">{t('Output')}</span>
            <div className="ap-field-body ap-live">{card.currentStep}</div>
          </div>
        ) : null}
        {card.toolSteps?.length ? (
          <div className="ap-field">
            <span className="ap-field-label">{t('Progress')}</span>
            <div className="ap-field-body ap-progress">
              {card.toolSteps.map((step, index) => (
                <div key={`${step.name}-${index}`} className="ap-group">
                  <div className="ap-call">
                    <span className="ap-glyph" aria-hidden="true">▶</span>
                    <span>{step.name}</span>
                    <span className="ap-step-state">{stepLabel(step.status, t, historical)}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}
        {card.summary ? (
          <div className="ap-field">
            <span className="ap-field-label">{t('Result')}</span>
            <div className="ap-field-body">{card.summary}</div>
          </div>
        ) : null}
        </>}
        </div>
      </div>
      {showLatest && projection ? <div className="g2-downstream-cue-host ap-latest">
        <button type="button" className="g2-newmsg-pill" data-testid="member-jump-latest"
          onClick={() => { followBottomRef.current = true; scrollIntentRef.current = false; anchorRef.current = null;
            setShowLatest(false); restoreReading(); }}>
          <YunbaoIcon name="arrow_downward" role="navigation" className="g2-newmsg-pill__icon" />
          <span>回到最新</span>
        </button>
      </div> : null}
    </div>
  );
}

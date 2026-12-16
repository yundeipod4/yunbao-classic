import { useRef, useState, type DragEvent } from 'react';

import { YunbaoIcon } from '../ui/YunbaoIcon';
import { G2IconGlyph } from '../ui/G2IconGlyph';
import { RuntimeCapabilityUnavailable } from '../ui/RuntimeCapabilityUnavailable';
import { Banner } from '../ui/Banner';
import { TaskNoteMaterialButton } from '../TaskNotesPanel';
import { taskNoteMaterialId } from '../../services/taskNoteMaterial';
import { PromptText } from './PromptText';
import type { ChatFeedQueuedPrompt } from '../chatFeedProjection';
import { steerRejectionMessage, type YunbaoSteerReceipt } from '../../services/yunbaoRuntimePort';

export type QueuedPromptItem = ChatFeedQueuedPrompt;

export function QueuedPromptMedia({ item }: { item: QueuedPromptItem }) {
  return <>
    {item.taskNoteMaterials?.length ? <div className="g2-queue-media">{item.taskNoteMaterials.map(material =>
      <TaskNoteMaterialButton key={taskNoteMaterialId(material)} material={material} />)}</div> : null}
    {item.attachments.length ? <div className="g2-queue-media">{item.attachments.map(attachment =>
      attachment.kind === 'file' ? <span key={attachment.id} className="g2-queue-file" title={attachment.src}>
        <YunbaoIcon name="description" role="metadata" />{attachment.name}</span>
        : attachment.kind === 'video' ? <video key={attachment.id} src={attachment.src} className="g2-queue-media-thumb" aria-label={attachment.name} muted playsInline />
          : <img key={attachment.id} src={attachment.src} alt={attachment.name} className="g2-queue-media-thumb" />
    )}</div> : null}
  </>;
}

/**
 * Fixed G2 send-placement boundary. A prompt submitted while a plain chat turn
 * is still running belongs to the persisted inline queue, never to Timeline's
 * optimistic transcript. Other sends retain the normal immediate user turn.
 */
export function shouldOptimisticallyAppendComposerSend({
  isRunning,
  isPlainLlmChat,
}: {
  isRunning: boolean;
  isPlainLlmChat: boolean;
}): boolean {
  return !(isRunning && isPlainLlmChat);
}

export function moveQueuedPromptIds(
  ids: readonly string[],
  from: number,
  to: number,
): string[] {
  if (from < 0 || from >= ids.length || to < 0 || to >= ids.length || from === to) {
    return [...ids];
  }
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function QueuedPromptStack({
  items,
  onEdit,
  onRemove,
  onSteer,
  onReorder,
  runtimeAvailable = true,
  steerAvailable = false,
  deliveryPhase,
  status = 'running',
  awaitingContinue = false,
  onResume,
  t = (key) => key,
}: {
  items: readonly QueuedPromptItem[];
  onEdit: (item: QueuedPromptItem) => unknown | Promise<unknown>;
  onRemove: (id: string) => unknown | Promise<unknown>;
  onSteer: (item: QueuedPromptItem) => Promise<YunbaoSteerReceipt>;
  onReorder: (orderedIds: string[]) => unknown | Promise<unknown>;
  runtimeAvailable?: boolean;
  steerAvailable?: boolean;
  deliveryPhase?: 'executing' | 'model' | 'tools' | 'settling';
  status?: string;
  awaitingContinue?: boolean;
  onResume?: (item: QueuedPromptItem) => unknown | Promise<unknown>;
  t?: (key: string) => string;
}) {
  const [dragFrom, setDragFrom] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<{
    id: string;
    position: 'before' | 'after';
  } | null>(null);
  const [pendingAction, setPendingAction] = useState<{ label: string; id?: string } | null>(null);
  const actionInFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const disabled = !runtimeAvailable || Boolean(pendingAction);
  const stopping = status === 'running' && awaitingContinue;
  const awaitingHuman = status === 'awaiting_human';
  const inactive = status === 'idle' || status === 'failed';
  const paused = inactive && (awaitingContinue || status === 'failed');
  const canResume = inactive && Boolean(onResume);
  const canSteer = status === 'running' && !stopping && steerAvailable;
  const hint = awaitingHuman ? '等待你回答问题或确认操作，队列暂不发送'
    : stopping ? '正在停止当前回合；停止后可发送下一条，队列不会丢失'
    : paused ? '队列不会自动发送；点击箭头发送下一条'
    : status === 'idle' ? '消息已排队，等待下一轮发送'
    : deliveryPhase === 'settling' ? '正在同步结果；新输入保留在队列，收尾后按顺序发送'
    : canSteer ? '当前回合结束后自动逐条发送；点击箭头可补充当前回合'
        : '当前回合结束后自动逐条发送；当前执行尚不能接收补充';

  // A consumption/cancellation patch can remove the last row before its HTTP
  // result arrives. Keep the operation's diagnosis visible without a fake row.
  if (items.length === 0) return error ? <Banner variant="danger">{error}</Banner> : null;

  const resetDrag = () => {
    setDragFrom(null);
    setDragOver(null);
  };

  const perform = async (label: string, action: () => unknown | Promise<unknown>, id?: string) => {
    if (!runtimeAvailable || actionInFlight.current) return;
    actionInFlight.current = true;
    setPendingAction({ label, id });
    setError(null);
    resetDrag();
    try {
      if (await action() === false) setError(`${label}未完成，请确认当前队列状态后重试。`);
    } catch (cause) {
      setError(`${label}失败：${cause instanceof Error ? cause.message : String(cause)}`);
    } finally {
      actionInFlight.current = false;
      setPendingAction(null);
    }
  };

  const onDragOver = (id: string, event: DragEvent<HTMLDivElement>) => {
    if (disabled || dragFrom === null) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const rect = event.currentTarget.getBoundingClientRect();
    const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    if (dragOver?.id === id && dragOver.position === position) return;
    setDragOver(current => current?.id === id && current.position === position
      ? current
      : { id, position });
  };

  const onDrop = (targetId: string, event: DragEvent<HTMLDivElement>) => {
    if (disabled) return;
    event.preventDefault();
    const from = items.findIndex(item => item.id === dragFrom);
    const index = items.findIndex(item => item.id === targetId);
    // Continuous dragover state may not have rendered before the drop event.
    // The release coordinates, not the last painted hint, determine placement.
    const rect = event.currentTarget.getBoundingClientRect();
    const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    resetDrag();
    if (from < 0 || index < 0) return;
    let to = position === 'before' ? index : index + 1;
    if (from < to) to -= 1;
    to = Math.max(0, Math.min(items.length - 1, to));
    const orderedIds = moveQueuedPromptIds(items.map((item) => item.id), from, to);
    if (orderedIds.every((id, itemIndex) => id === items[itemIndex]?.id)) return;
    void perform('排序', () => onReorder(orderedIds));
  };

  return (
    <div className="g2-queue-stack" data-queue-owner="g2-inline-queue">
      {!runtimeAvailable ? (
        <RuntimeCapabilityUnavailable capability="queue" t={t} />
      ) : null}
      <div className="g2-queue-head">
        <span className="g2-queue-title">
          <YunbaoIcon name="mail" role="metadata" />
          队列 · <b>{items.length} 条消息等待发送</b>
        </span>
        <span className="g2-queue-hint" aria-live="polite">{hint}</span>
      </div>
      {items.map((item, index) => (
        <div
          key={item.id}
          className={`g2-queue-turn${dragFrom === item.id ? ' is-dragging' : ''}${
            dragOver?.id === item.id ? ` drop-${dragOver.position}` : ''
          }`}
          onDragOver={(event) => onDragOver(item.id, event)}
          onDrop={(event) => onDrop(item.id, event)}
        >
            {index === 0 ? (
              <button
                type="button"
                className="g2-queue-send"
                aria-label={canResume ? '发送下一条' : '立即发送到当前回合'}
                title={canResume ? '发送下一条：使用这条消息原有的模型和附件，随后按顺序处理队列'
                  : awaitingHuman || stopping ? hint : canSteer
                  ? '补充当前回合：下一次模型请求前接收，不中断当前工具'
                  : '当前执行尚不能接收补充；仍可编辑、取消或等待排队发送'}
                disabled={disabled || (!canResume && !canSteer)}
                onClick={() => { void perform(canResume ? '发送下一条' : '立即发送', async () => {
                  if (canResume) return onResume!(item);
                  const receipt = await onSteer(item);
                  if (receipt.status === 'not_accepted') throw new Error(steerRejectionMessage(receipt));
                }, item.id); }}
              >
                {pendingAction?.id === item.id ? <YunbaoIcon name="progress_activity" role="control" />
                  : <G2IconGlyph name="send" size={20} />}
              </button>
            ) : null}
          <div className="u-bub g2-queue-bubble">
            <span
              className="g2-queue-grip"
              title="拖拽排序"
              draggable={!disabled}
              onDragStart={(event) => {
                if (disabled) { event.preventDefault(); return; }
                setDragFrom(item.id);
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', item.id);
                const row = event.currentTarget.closest<HTMLElement>('.g2-queue-turn');
                if (row) event.dataTransfer.setDragImage(row, 24, 24);
              }}
              onDragEnd={resetDrag}
            >
              <YunbaoIcon name="drag_indicator" role="metadata" />
            </span>
            <div className="g2-queue-content">
            {item.text ? <PromptText text={item.text} disabled={disabled}
              onEdit={() => { void perform('编辑', () => onEdit(item)); }} /> : <button
              type="button"
              className="g2-queue-body"
              title="编辑待发送消息"
              disabled={disabled}
              onClick={() => {
                void perform('编辑', () => onEdit(item));
              }}
            >
                <span className="g2-queue-text g2-queue-text-placeholder">
                  <YunbaoIcon name="description" role="metadata" />
                  附件 ×{item.attachments.length}
                </span>
            </button>}
            <QueuedPromptMedia item={item} />
            </div>
            <button type="button" className="g2-queue-edit" aria-label="编辑待发送消息" title="编辑待发送消息"
              disabled={disabled} onClick={() => void perform('编辑', () => onEdit(item))}>
              <YunbaoIcon name="edit" role="metadata" />
            </button>
            <button
              type="button"
              className="g2-queue-remove"
              aria-label="移出队列"
              title="移出队列"
              disabled={disabled}
              onClick={() => {
                void perform('移出队列', () => onRemove(item.id));
              }}
            >
              <YunbaoIcon name="close" role="metadata" />
            </button>
          </div>
        </div>
      ))}
      {error ? <Banner variant="danger">{error}</Banner> : null}
    </div>
  );
}

import { useRef, useState } from 'react';
import type { ChatFeedQueuedPrompt } from '../chatFeedProjection';
import { Banner } from '../ui/Banner';
import { YunbaoIcon } from '../ui/YunbaoIcon';
import { PromptText } from './PromptText';
import { QueuedPromptMedia } from './QueuedPromptStack';

/** A view of the original FIFO receipt, never a fabricated transcript message. */
export function SubmittedPromptStack({ items, status, awaitingContinue, deliveryPhase, onEdit, onRemove, onResume }: {
  items: readonly ChatFeedQueuedPrompt[];
  status: string;
  awaitingContinue: boolean;
  deliveryPhase?: 'executing' | 'model' | 'tools' | 'settling';
  onEdit: (item: ChatFeedQueuedPrompt) => unknown | Promise<unknown>;
  onRemove: (id: string) => unknown | Promise<unknown>;
  onResume?: (item: ChatFeedQueuedPrompt) => unknown | Promise<unknown>;
}) {
  const flight = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const paused = awaitingContinue || status === 'failed';
  const canResume = (status === 'idle' || status === 'failed') && paused && onResume;
  const waiting = status === 'awaiting_human' ? '已提交 · 等待确认'
    : paused ? '已提交 · 已暂停'
    : deliveryPhase === 'model' ? '已提交 · 等待模型回复结束'
    : deliveryPhase === 'tools' ? '已提交 · 等待工具返回'
    : '已提交 · 等待接收';
  const perform = async (action: () => unknown | Promise<unknown>) => {
    if (flight.current) return;
    flight.current = true;
    setPending(true);
    setError(null);
    try {
      if (await action() === false) setError('输入状态已变化，请核对原消息；未重复提交。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { flight.current = false; setPending(false); }
  };
  return <>
    {items.map((item, index) => <div key={item.id} className="u-turn g2-submitted-turn" data-submitted-prompt={item.id}>
      <div className="u-bub">
        {item.text ? <PromptText text={item.text} /> : null}
        <QueuedPromptMedia item={item} />
      </div>
      <div className="u-meta g2-submitted-meta">
        <span className="msg-time" role="status" title="输入已保存；执行边界接收后参与后续模型请求，不代表模型已经遵从。">{waiting}</span>
        {index === 0 && canResume ? <button className="u-edit" disabled={pending}
          title="发送下一条" aria-label="发送下一条" onClick={() => void perform(() => onResume!(item))}>
          <YunbaoIcon name="arrow_upward" role="control" />
        </button> : null}
        <button className="u-edit" disabled={pending} title="编辑已提交输入" aria-label="编辑已提交输入"
          onClick={() => void perform(() => onEdit(item))}><YunbaoIcon name="edit" role="control" /></button>
        <button className="u-edit" disabled={pending} title="取消尚未接收的输入" aria-label="取消尚未接收的输入"
          onClick={() => void perform(() => onRemove(item.id))}><YunbaoIcon name="close" role="control" /></button>
      </div>
    </div>)}
    {error ? <Banner variant="danger">{error}</Banner> : null}
  </>;
}

import { useLayoutEffect, useRef, useState } from 'react';
import { YunbaoIcon } from '../ui/YunbaoIcon';

/** ChatPane 2.1.1 measures wrapped lines, discounting extra trailing newlines. */
export function isPromptTextOverflowing(text: string, height: number, lineHeight: number, lines: number): boolean {
  if (!Number.isFinite(lineHeight) || lineHeight <= 0) return false;
  const trailing = text.match(/\n+$/)?.[0].length ?? 0;
  return height - Math.max(0, trailing - 1) * lineHeight > lines * lineHeight + 1;
}

/** Local disclosure only. The caller's message/queue ID owns component identity. */
export function PromptText({ text, onEdit, disabled = false }: {
  text: string;
  onEdit?: () => void;
  disabled?: boolean;
}) {
  const content = useRef<HTMLElement | null>(null);
  const [overflowing, setOverflowing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const queued = Boolean(onEdit);
  useLayoutEffect(() => {
    const element = content.current;
    if (!element) return;
    const measure = () => setOverflowing(isPromptTextOverflowing(
      text, element.scrollHeight, Number.parseFloat(getComputedStyle(element).lineHeight), queued ? 3 : 10,
    ));
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [text, queued]);

  return <div className={`u-text-wrap${overflowing && !expanded ? ' is-clamped' : ''}`}>
    {onEdit ? <button type="button" ref={node => { content.current = node; }}
      className="q-body g2-queue-body" title="编辑待发送消息" disabled={disabled} onClick={onEdit}>
      <span className="g2-queue-text">{text}</span>
    </button> : <div ref={node => { content.current = node; }} className="u-text">{text}</div>}
    {overflowing ? <button type="button" className="u-text-toggle"
      aria-label={expanded ? '收起消息' : '展开消息'} title={expanded ? '收起消息' : '展开消息'}
      aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      <YunbaoIcon name="expand_more" role="control" className="u-text-toggle-car" />
    </button> : null}
  </div>;
}

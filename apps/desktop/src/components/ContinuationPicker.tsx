import { useEffect, useState } from 'react';
import {
  searchMemoryConversations,
  setContinueFrom,
  type MemoryConversation,
} from '../services/memoryApi';
import { Dialog } from './ui/Dialog';
import { Input } from './ui/Input';

/**
 * @接续选择器（#30③）：从全局对话池选一段历史对话 → 下一条消息在其上下文继续。
 * 选中后由 Yunbao Product -> Runtime 中立桥接层随下一条消息消费一次；
 * 当前 Runtime Port 从 memory.sqlite 读取 full_json，并自适应摘要后注入 system prompt。
 */
export function ContinuationPicker({
  open,
  onClose,
  onPicked,
}: {
  open: boolean;
  onClose: () => void;
  onPicked: (title: string) => void;
}) {
  const [items, setItems] = useState<MemoryConversation[]>([]);
  const [loading, setLoading] = useState(false);
  // #44：服务端全文搜索（body_lower，port 云宝）——标题记不清也能按内容找到那段对话
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    const t = window.setTimeout(() => {
      void searchMemoryConversations(query).then((list) => {
        setItems(list);
        setLoading(false);
      });
    }, query ? 250 : 0);
    return () => window.clearTimeout(t);
  }, [open, query]);

  if (!open) return null;
  return (
    <Dialog
      title="接续历史对话"
      description="选中后，下一条消息会在该对话的上下文中继续"
      onClose={onClose}
      panelClassName="g2-continuation-dialog"
      bodyClassName="g2-continuation-dialog__body"
      padded={false}
    >
      {/* #44：按标题/内容全文搜索（服务端 memory.sqlite body_lower） */}
      <div className="g2-continuation-dialog__search">
        <Input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜标题或内容…"
          autoFocus
          className="yunbao-dialog__input yunbao-dialog__input--flush"
        />
      </div>
      <div className="g2-continuation-dialog__list">
        {loading ? (
          <p className="g2-continuation-dialog__state">加载中…</p>
        ) : items.length === 0 ? (
          <p className="g2-continuation-dialog__state">
            还没有历史对话——聊几句就会进这里。
          </p>
        ) : (
          items.map((c) => (
            <button
              key={c.run_id}
              type="button"
              onClick={() => {
                setContinueFrom(c.run_id);
                onPicked(c.title || '历史对话');
                onClose();
              }}
              className="g2-continuation-dialog__item"
            >
              <div className="g2-continuation-dialog__item-title">
                {c.title || '未命名对话'}
              </div>
              <div className="g2-continuation-dialog__item-preview">
                {c.preview || '（空）'}
              </div>
            </button>
          ))
        )}
      </div>
      <div className="g2-continuation-dialog__hint">
        选中后，在输入框发下一条消息，即在这段对话的上下文里继续。
      </div>
    </Dialog>
  );
}

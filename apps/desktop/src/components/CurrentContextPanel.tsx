import type { CurrentConversationContextSnapshot } from '../services/currentConversationContext';
import { parseChatTextForDisplay } from '../services/chatMediaContent';
import { Button } from './ui/Button';
import { YunbaoIcon } from './ui/YunbaoIcon';

interface CurrentContextPanelProps {
  snapshot: CurrentConversationContextSnapshot;
  onOpenHandoff?: () => void;
}

function compactTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1000) return `${Math.round(value / 1000)}K`;
  return String(value);
}

export function CurrentContextPanel({
  snapshot,
  onOpenHandoff,
}: CurrentContextPanelProps) {
  const percentage = snapshot.contextWindow > 0
    ? Math.min(100, Math.round((snapshot.contextUsed / snapshot.contextWindow) * 100))
    : 0;

  return (
    <div data-surface-contract="context-panel" className="g2-current-context">
        <section className="g2-current-context-notice">
          <p className="g2-current-context-notice__title">仅当前会话，不含长期记忆</p>
          <p className="g2-current-context-notice__copy">
            展示当前会话已载入的消息和显式附件。下一次模型请求的实际内容取决于上下文整理和输出预算。
          </p>
        </section>

        <dl className="g2-current-context-summary">
          <div className="g2-current-context-summary__item">
            <dt>运行引擎</dt>
            <dd>{snapshot.engineLabel || '当前活动引擎'}</dd>
          </div>
          <div className="g2-current-context-summary__item">
            <dt>上下文占用</dt>
            <dd>
              {snapshot.contextWindow > 0
                ? `${compactTokens(snapshot.contextUsed)}/${compactTokens(snapshot.contextWindow)} · ${percentage}%`
                : '等待首轮用量'}
            </dd>
          </div>
        </dl>

        {snapshot.pendingContexts.length > 0 ? (
          <section className="g2-current-context-section">
            <h3 className="g2-current-context-section__title">待随下一条消息发送</h3>
            <div className="g2-current-context-pending">
              {snapshot.pendingContexts.map((item, index) => (
                <span key={`${item.kind}-${item.label}-${index}`} className="g2-current-context-chip">
                  <YunbaoIcon
                    name={item.kind === 'active_note' || item.kind === 'note_snapshot'
                      ? 'edit_note'
                      : item.kind === 'attachment'
                        ? 'description'
                        : 'chat'}
                  />
                  {item.label}
                </span>
              ))}
            </div>
          </section>
        ) : null}

        <section className="g2-current-context-section">
          <div className="g2-current-context-section__head">
            <h3 className="g2-current-context-section__title">
              已载入的消息 · {snapshot.messages.length}
              {snapshot.earlierMessageCount > 0 && ` · 更早 ${snapshot.earlierMessageCount} 条可在会话中载入`}
            </h3>
            {percentage >= 75 && onOpenHandoff ? (
              <Button size="sm" onClick={onOpenHandoff}>
                任务交接
                <YunbaoIcon name="arrow_forward" />
              </Button>
            ) : null}
          </div>

          {snapshot.messages.length === 0 ? (
            <div className="g2-current-context-empty">当前会话还没有消息</div>
          ) : (
            <div className="g2-current-context-messages">
              {snapshot.messages.map((message) => (
                <article key={message.id} className="g2-current-context-message">
                  <div className="g2-current-context-message__meta">
                    <span>{message.author}</span>
                    <span>{message.role === 'user' ? '用户' : '智能体'}</span>
                  </div>
                  {message.explicitContexts.length > 0 ? (
                    <div className="g2-current-context-message__contexts">
                      {message.explicitContexts.map((context, index) => (
                        <span key={`${context.kind}-${index}`}>{context.label}</span>
                      ))}
                    </div>
                  ) : null}
                  <p className="g2-current-context-message__copy">
                    {parseChatTextForDisplay(message.text || '（本条仅包含显式上下文附件）').text}
                  </p>
                </article>
              ))}
            </div>
          )}
        </section>
    </div>
  );
}

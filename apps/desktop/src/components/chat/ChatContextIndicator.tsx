import { ContextRing } from '../ui/ContextRing';
import { G2Tooltip } from '../ui/G2Tooltip';
import { useOptionalLanguage } from '../LanguageContext';

export function formatContextTokenCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}K`;
  return String(value);
}

function formatContextTooltipTokenCount(value: number): string {
  return formatContextTokenCount(value).toLowerCase();
}

export function ChatContextIndicator({
  used,
  windowSize,
  percentage,
  estimated,
  onOpenTaskNotes,
  taskNoteAttention = false,
  taskNoteAttentionError,
}: {
  used: number;
  windowSize: number;
  percentage: number;
  estimated: boolean;
  onOpenTaskNotes?: () => void;
  taskNoteAttention?: boolean;
  taskNoteAttentionError?: string | null;
}) {
  const language = useOptionalLanguage();
  const actionLabel = language?.t('Open task records') ?? '打开任务记录';
  const hasUsage = used > 0 && windowSize > 0;
  const attentionLabel = taskNoteAttention ? '检查有新依据，待你核对' : '';
  const label = hasUsage
    ? `context ${estimated ? '~' : ''}${formatContextTokenCount(used)}/${formatContextTokenCount(windowSize)} · ${percentage}%`
    : 'context —';
  const tooltip = hasUsage ? (
    <div className="g2-context-tooltip">
      <span className="g2-context-tooltip__muted">背景信息窗口：</span>
      <span className="g2-context-tooltip__muted">{percentage}% 已用</span>
      <span className="g2-context-tooltip__strong">
        {estimated ? '约 ' : ''}已用 {formatContextTooltipTokenCount(used)} 标记，共 {formatContextTooltipTokenCount(windowSize)}
      </span>
    </div>
  ) : (
    <span className="g2-context-tooltip__muted">背景信息窗口：暂无用量</span>
  );
  return (
    <G2Tooltip content={<>{tooltip}{onOpenTaskNotes ? <><div>{actionLabel}</div>{attentionLabel && <div>{attentionLabel}</div>}{taskNoteAttentionError && <div>{taskNoteAttentionError}</div>}</> : null}</>} placement="top">
      {onOpenTaskNotes ? (
        <button
          type="button"
          data-testid="chat-context-indicator"
          className="ctx-group ctx-group--action"
          aria-label={`${actionLabel} · ${label}${attentionLabel ? ` · ${attentionLabel}` : ''}${taskNoteAttentionError ? ` · ${taskNoteAttentionError}` : ''}`}
          data-task-note-attention={taskNoteAttention || undefined}
          onClick={onOpenTaskNotes}
        >
          <ContextRing percentage={percentage} />
          {taskNoteAttention ? <span className="ctx-record-attention" aria-hidden="true" /> : null}
        </button>
      ) : (
      <span
        data-testid="chat-context-indicator"
        className="ctx-group"
        role="img"
        tabIndex={0}
        aria-label={label}
      >
        <ContextRing percentage={percentage} />
      </span>
      )}
    </G2Tooltip>
  );
}

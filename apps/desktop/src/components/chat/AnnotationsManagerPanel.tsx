import type { AnnotationRecord } from '../../services/annotationApi';
import { Button } from '../ui/Button';
import { G2Select } from '../ui/G2Select';
import { IconButton } from '../ui/IconButton';
import { PanelHeader } from '../ui/PanelHeader';
import { YunbaoIcon } from '../ui/YunbaoIcon';

export function SavedAnnotationCard({ record, sourceLabel, busy, onToggleStatus, onDelete, onLocate, onAttach }: {
  record: AnnotationRecord; sourceLabel?: string; busy: boolean;
  onToggleStatus?: (record: AnnotationRecord) => void;
  onDelete?: (id: string) => void; onLocate: (record: AnnotationRecord) => void;
  onAttach?: (id: string) => void;
}) {
  return (<article
    data-surface-contract="annotation"
    data-annotation-surface="saved-comment"
    className="g2-saved-annotation"
                >
    <div className="g2-saved-annotation-meta" data-text-role="meta">
      <span className="g2-saved-annotation-source">
        {sourceLabel ?? (record.source_type === 'note' ? `笔记 · ${record.note_path}` : '当前会话回复')}
      </span>
      <time
        className="g2-saved-annotation-time"
        title={new Date(record.created_at).toLocaleString()}
      >
        {new Date(record.created_at).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        })}
      </time>
    </div>
    <blockquote className="g2-saved-annotation-quote" data-text-role="body">
      {record.quote}
    </blockquote>
    <p className="g2-saved-annotation-comment" data-text-role="body">
      {record.comment}
    </p>
    <div className="g2-saved-annotation-actions">
      {onToggleStatus ? <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={() => onToggleStatus(record)}
      >
        {record.status === 'resolved' ? '已解决 · 重新打开' : '标记为已解决'}
      </Button> : null}
      <div className="g2-saved-annotation-actions-trailing">
        {onDelete ? <IconButton
          size="sm"
          disabled={busy}
          onClick={() => onDelete(record.id)}
          className="g2-saved-annotation-delete"
          title="删除评论"
          label="删除评论"
        >
          <YunbaoIcon name="delete" role="control" />
        </IconButton> : null}
        <Button variant="ghost" size="sm" onClick={() => onLocate(record)}>
          <YunbaoIcon name="visibility" role="control" />
          定位
        </Button>
        {onAttach ? <Button variant="secondary" size="sm" onClick={() => onAttach(record.id)}>
          <YunbaoIcon name="reply" role="control" />
          附到输入
        </Button> : null}
      </div>
    </div>
                </article>
  );
}

export interface AnnotationsManagerPanelProps {
  records: AnnotationRecord[];
  retentionDays: number;
  busy: boolean;
  error: string | null;
  onRetentionChange: (days: number) => void;
  onToggleStatus: (record: AnnotationRecord) => void;
  onDelete: (recordId: string) => void;
  onLocate: (record: AnnotationRecord) => void;
  onAttach: (recordId: string) => void;
}

/** Product annotation manager using the fixed G2 panel/card/action primitives. */
export function AnnotationsManagerPanel({
  records,
  retentionDays,
  busy,
  error,
  onRetentionChange,
  onToggleStatus,
  onDelete,
  onLocate,
  onAttach,
}: AnnotationsManagerPanelProps) {
  return (
    <div
      data-surface-contract="annotation"
      data-annotation-surface="manager"
      className="g2-annotation-manager"
    >
      <PanelHeader
        title="评论"
        subtitle="独立保存 · 不自动进入对话或笔记"
        closable={false}
      >
        {records.length > 0 ? (
          <span className="g2-annotation-manager-count" data-text-role="meta">
            {records.length}
          </span>
        ) : null}
      </PanelHeader>
      <div className="g2-annotation-manager-body">
          <div className="g2-annotation-retention">
            <span className="g2-annotation-retention-label" data-text-role="meta">
              自动清理
            </span>
            <G2Select
              value={retentionDays}
              disabled={busy}
              size="sm"
              ariaLabel="评论自动清理时间"
              className="g2-annotation-retention-select"
              options={[
                { value: 1, label: '1 天' },
                { value: 3, label: '3 天' },
                { value: 7, label: '7 天' },
                { value: 30, label: '30 天' },
                { value: 0, label: '永久保留' },
              ]}
              onChange={(value) => onRetentionChange(Number(value))}
            />
          </div>

          {error ? <div className="g2-annotation-manager-error">{error}</div> : null}

          {records.length === 0 ? (
            <div className="g2-annotation-manager-empty">
              <YunbaoIcon name="rate_review" role="empty" />
              <p className="g2-annotation-manager-empty-title" data-text-role="control">
                还没有评论
              </p>
              <p className="g2-annotation-manager-empty-description" data-text-role="meta">
                选中回复或笔记片段后保存，之后可在这里显式带回主对话。
              </p>
            </div>
          ) : (
            <div className="g2-saved-annotation-list">
              {records.map((record) => (
                <SavedAnnotationCard key={record.id} record={record} busy={busy} onToggleStatus={onToggleStatus} onDelete={onDelete} onLocate={onLocate} onAttach={onAttach} />
              ))}
            </div>
          )}
      </div>
    </div>
  );
}

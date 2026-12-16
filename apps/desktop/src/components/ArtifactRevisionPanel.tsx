import {
  revisionProgressLabel,
  type ArtifactRevisionState,
} from '../services/artifactRevision';
import { Button } from './ui/Button';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { Textarea } from './ui/Textarea';

export interface ArtifactRevisionPanelProps {
  state: ArtifactRevisionState;
  onDraftChange: (value: string) => void;
  onCancel: () => void;
  onSubmit: () => void;
}

export function ArtifactRevisionPanel({
  state,
  onDraftChange,
  onCancel,
  onSubmit,
}: ArtifactRevisionPanelProps) {
  const running = state.phase === 'starting'
    || state.phase === 'generating'
    || state.phase === 'loading_result';

  if (running) {
    return (
      <div className="artifact-revision-status yunbao-g2-popover yunbao-product-meta" role="status" aria-live="polite">
        <span className="artifact-revision-status__dot" aria-hidden />
        <span>
          {state.phase === 'loading_result'
            ? '新网页已生成，正在载入预览…'
            : revisionProgressLabel(state.chars)}
        </span>
      </div>
    );
  }
  if (!state.panelOpen && state.phase !== 'done') return null;
  if (state.phase === 'done') {
    return (
      <div
        className="artifact-revision-status artifact-revision-status--done yunbao-g2-popover yunbao-product-meta"
        role="status"
        aria-live="polite"
      >
        <YunbaoIcon name="check" />
        <span>新网页已生成</span>
      </div>
    );
  }
  return (
    <section className="artifact-revision-panel yunbao-g2-popover" aria-label="修改网页">
      <label className="yunbao-product-control" htmlFor="artifact-revision-feedback">想怎样修改这个网页？</label>
      <Textarea
        id="artifact-revision-feedback"
        autoFocus
        value={state.draft}
        onChange={(event) => onDraftChange(event.target.value)}
        placeholder="例如：保留现有内容，把配色改为冷灰蓝，并将第三部分改成时间线。"
      />
      {state.error && <p className="artifact-revision-error yunbao-product-meta">{state.error}</p>}
      <div className="artifact-revision-actions">
        <Button type="button" size="sm" variant="secondary" onClick={onCancel}>取消</Button>
        <Button
          type="button"
          size="sm"
          variant="primary"
          disabled={!state.draft.trim()}
          onClick={onSubmit}
        >
          {state.phase === 'error' ? '重新生成' : '生成新网页'}
        </Button>
      </div>
    </section>
  );
}

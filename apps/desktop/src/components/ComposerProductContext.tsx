import {
  ComposerAnnotationsPopover,
  AnnotationCopy,
  type ComposerAnnotation,
} from './ComposerAnnotationsPopover';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { G2IconGlyph } from './ui/G2IconGlyph';
import { G2Tooltip } from './ui/G2Tooltip';

/** Published read-only quote preview; editing remains Yunbao Product/Data. */
function AnnotationPreview({annotation}: {annotation: ComposerAnnotation}) {
  return <div className="mention-tip-quote-card">
    {annotation.sourceLabel ? <div className="mention-tip-quote-source">{annotation.sourceLabel}</div> : null}
    <div className="mention-tip-quote-block">
      <div className="mention-tip-quote-block-head">
        <div className="mention-tip-quote-block-label">引用</div>
        <AnnotationCopy text={annotation.quote} label="复制引用" className="mention-tip-copy" />
      </div>
      <div className="mention-tip-quote-text">{annotation.quote}</div>
    </div>
    {annotation.comment ? <div className="mention-tip-quote-block">
      <div className="mention-tip-quote-block-head">
        <div className="mention-tip-quote-block-label">评论</div>
        <AnnotationCopy text={annotation.comment} label="复制评论" className="mention-tip-copy" />
      </div>
      <div className="mention-tip-quote-comment">{annotation.comment}</div>
    </div> : null}
  </div>;
}

export type { ComposerAnnotation } from './ComposerAnnotationsPopover';

export interface ComposerScratchContext {
  anchor: string;
  focus: string;
  conclusion: string;
}

export interface ComposerProductContextProps {
  annotations: ComposerAnnotation[];
  annotationsOpen: boolean;
  annotationsBusy: boolean;
  onChangeAnnotation?: (annotationId: string, comment: string) => void;
  onToggleAnnotations?: () => void;
  onRemoveAnnotation?: (annotationId: string) => void;
  onSaveAnnotation?: (annotationId: string, comment: string) => void | Promise<void>;
  onClearAnnotations?: () => void;
  scratchContext: ComposerScratchContext | null;
  scratchOpen: boolean;
  onToggleScratch?: () => void;
  onClearScratch?: () => void;
}

/**
 * Sole fixed-G2 presentation owner for Product/Data context attached to the
 * composer. ChatInputBar provides already-projected props and owns no
 * annotation or side-chat DOM.
 */
export function ComposerProductContext({
  annotations,
  annotationsOpen,
  annotationsBusy,
  onChangeAnnotation,
  onToggleAnnotations,
  onRemoveAnnotation,
  onSaveAnnotation,
  onClearAnnotations,
  scratchContext,
  scratchOpen,
  onToggleScratch,
  onClearScratch,
}: ComposerProductContextProps) {
  if (annotations.length === 0 && !scratchContext) return null;

  return (
    <div className="g2-composer-context-row">
      {annotationsOpen ? (
        <ComposerAnnotationsPopover
          annotations={annotations}
          busy={annotationsBusy}
          onChange={(annotationId, comment) => (
            onChangeAnnotation?.(annotationId, comment)
          )}
          onRemove={(annotationId) => onRemoveAnnotation?.(annotationId)}
          onSave={(annotationId, comment) => (
            onSaveAnnotation?.(annotationId, comment)
          )}
        />
      ) : null}

      {scratchOpen && scratchContext ? (
        <div
          className="yunbao-g2-popover g2-composer-scratch-popover g2-popover-in-up"
          data-tone="light"
          data-surface-contract="side-chat"
          data-side-chat-surface="composer-context"
          data-no-window-drag
        >
          <div className="g2-composer-scratch-popover__title">临时讨论整理</div>
          {scratchContext.anchor ? (
            <blockquote className="g2-composer-scratch-popover__quote">
              {scratchContext.anchor}
            </blockquote>
          ) : null}
          {scratchContext.focus ? (
            <p className="g2-composer-scratch-popover__focus">
              聚焦：{scratchContext.focus}
            </p>
          ) : null}
          {scratchContext.conclusion ? (
            <p className="g2-composer-scratch-popover__conclusion">
              {scratchContext.conclusion}
            </p>
          ) : null}
        </div>
      ) : null}

      <G2Tooltip variant="mention" maxWidth={320} triggerSelector=".quote-pill" content={target => {
        const annotation = annotations.find(item => item.id === target.dataset.annotationId);
        return annotation ? <AnnotationPreview key={annotation.id} annotation={annotation} /> : null;
      }}>
        {annotations.map((annotation, index) => (
          <button
            key={annotation.id}
            type="button"
            onClick={onToggleAnnotations}
            data-text-role="control"
            data-surface-contract="annotation"
            data-annotation-surface="context-pill"
            data-annotation-id={annotation.id}
            className="quote-pill"
            aria-label={`编辑第 ${index + 1} 条评论：${annotation.quote}`}
            aria-expanded={annotationsOpen}
          >
            <span className="quote-pill-icon"><G2IconGlyph name="quote" size={14} aria-hidden /></span>
            <span className="quote-pill-name">{annotation.quote.replace(/\s+/gu, ' ').trim()}</span>
            {annotation.comment ? <span className="quote-pill-comment">{annotation.comment.replace(/\s+/gu, ' ').trim()}</span> : null}
          </button>
        ))}
      </G2Tooltip>
      {annotations.length > 0 && onClearAnnotations ? (
          <button
            type="button"
            onClick={onClearAnnotations}
            className="g2-composer-context-chip__remove"
            aria-label="清空本次输入的评论"
          >
            <YunbaoIcon name="close" role="metadata" />
          </button>
      ) : null}

      {scratchContext ? (
        <div
          className="g2-composer-context-chip"
          data-surface-contract="side-chat"
          data-side-chat-surface="composer-context"
        >
          <button
            type="button"
            onClick={onToggleScratch}
            className="g2-composer-context-chip__main"
            aria-expanded={scratchOpen}
          >
            <YunbaoIcon name="side_panel" />
            1 条侧聊结论
          </button>
          <button
            type="button"
            onClick={onClearScratch}
            className="g2-composer-context-chip__remove"
            aria-label="移除本次输入的侧聊结论"
          >
            <YunbaoIcon name="close" role="metadata" />
          </button>
        </div>
      ) : null}
    </div>
  );
}

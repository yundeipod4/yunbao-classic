import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { IconButton } from './ui/IconButton';
import { PanelHeader } from './ui/PanelHeader';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { Textarea } from './ui/Textarea';
import { G2IconGlyph } from './ui/G2IconGlyph';

export interface ComposerAnnotation {
  id: string;
  sourceLabel: string;
  quote: string;
  comment: string;
  persistedComment: string;
}

export function annotationDraftForCommit(
  draft: string,
  persistedComment: string,
): string | null {
  const normalized = draft.trim();
  if (!normalized || normalized === persistedComment.trim()) return null;
  return normalized;
}

type ComposerAnnotationsPopoverProps = {
  annotations: ComposerAnnotation[];
  busy?: boolean;
  onChange: (annotationId: string, comment: string) => void;
  onRemove: (annotationId: string) => void;
  onSave: (annotationId: string, comment: string) => void | Promise<void>;
};

/** Published quote-copy interaction, inside the existing Yunbao editor. */
export function AnnotationCopy({ text, label, className = 'g2-annotation-copy' }: { text: string; label: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return <>
    <button type="button" className={className} aria-label={label}
      onClick={async (event) => {
        event.preventDefault();
        event.stopPropagation();
        setError(null);
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), 1000);
        } catch (failure) {
          setError(`复制失败：${failure instanceof Error ? failure.message : String(failure)}`);
        }
      }}>
      <G2IconGlyph name={copied ? 'check' : 'copy'} size={14} aria-hidden="true" />
    </button>
    {error ? <span role="alert" className="g2-annotation-copy-error">{error}</span> : null}
  </>;
}

function EditableAnnotation({
  annotation,
  index,
  busy,
  onChange,
  onRemove,
  onSave,
}: {
  annotation: ComposerAnnotation;
  index: number;
  busy: boolean;
  onChange: (annotationId: string, comment: string) => void;
  onRemove: (annotationId: string) => void;
  onSave: (annotationId: string, comment: string) => void | Promise<void>;
}) {
  const [draft, setDraft] = useState(annotation.comment);

  useEffect(() => {
    setDraft(annotation.comment);
  }, [annotation.comment]);

  const commit = () => {
    const comment = annotationDraftForCommit(draft, annotation.persistedComment);
    if (!draft.trim()) {
      setDraft(annotation.persistedComment);
      onChange(annotation.id, annotation.persistedComment);
      return;
    }
    if (comment) {
      void onSave(annotation.id, comment);
    }
  };

  return (
    <article
      data-annotation-editor={annotation.id}
      data-surface-contract="annotation"
      data-annotation-surface="composer-editor"
      className={`g2-annotation-editor${index > 0 ? ' is-following' : ''}`}
    >
      <span data-text-role="meta" className="g2-annotation-index">
        {index + 1}.
      </span>
      <div className="g2-annotation-content">
        <div data-text-role="meta" className="g2-annotation-source">
          {annotation.sourceLabel}
        </div>
        <div className="g2-annotation-block">
          <div className="g2-annotation-block-head"><span>引用</span><AnnotationCopy text={annotation.quote} label="复制引用" /></div>
          <blockquote data-text-role="body" className="g2-annotation-quote" tabIndex={0} aria-label={`第 ${index + 1} 条引用原文`}>
            {annotation.quote}
          </blockquote>
        </div>
        <div className="g2-annotation-block-head"><span>评论</span><AnnotationCopy text={draft} label="复制评论" /></div>
        <Textarea
          value={draft}
          disabled={busy}
          rows={2}
          aria-label={`修改第 ${index + 1} 条批注`}
          onChange={(event) => {
            setDraft(event.target.value);
            onChange(annotation.id, event.target.value);
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
          data-text-role="control"
          className="g2-annotation-input"
        />
      </div>
      <IconButton
          size="sm"
          onClick={() => onRemove(annotation.id)}
          className="g2-annotation-remove"
          title="从本次输入移除评论"
          label="从本次输入移除评论"
        >
        <YunbaoIcon name="close" role="control" />
      </IconButton>
    </article>
  );
}

export function ComposerAnnotationsPopover({
  annotations,
  busy = false,
  onChange,
  onRemove,
  onSave,
}: ComposerAnnotationsPopoverProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = panelRef.current!;
    const anchor = panel.offsetParent as HTMLElement;
    const measure = () => {
      panel.style.maxHeight = `${Math.max(0, anchor.getBoundingClientRect().top - 8 - 12)}px`;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(anchor);
    if (anchor.parentElement) observer.observe(anchor.parentElement);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, []);
  return (
    <div
      ref={panelRef}
      className="g2-composer-annotations g2-popover-in-up"
      data-tone="light"
      data-surface-contract="annotation"
      data-annotation-surface="composer-editor"
      data-no-window-drag
    >
      <PanelHeader
        title="评论"
        subtitle={`${annotations.length} 条 · 独立保存，不自动进入对话或笔记`}
        closable={false}
      />
      <div className="g2-annotation-list">
        {annotations.map((annotation, index) => (
          <EditableAnnotation
            key={annotation.id}
            annotation={annotation}
            index={index}
            busy={busy}
            onChange={onChange}
            onRemove={onRemove}
            onSave={onSave}
          />
        ))}
      </div>
    </div>
  );
}

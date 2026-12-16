import { useEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import type { TaskNoteMaterial, TaskNoteSourceRef } from '@yunbao/workstation-shared-types';
import { createAnnotation, deleteAnnotation, listAnnotations, type AnnotationDraft, type AnnotationRecord, type TraceAnnotationSource } from '../services/annotationApi';
import { annotationMatchesScope } from '../services/annotationScope';
import { domTextOffset, selectQuoteInElement } from '../services/annotationDom';
import { checkTaskNoteMaterialSize } from '../services/taskNoteMaterial';
import { SelectionActionBubble } from './chat/AnnotationAffordances';
import { SavedAnnotationCard } from './chat/AnnotationsManagerPanel';
import { Button } from './ui/Button';
import { releaseMarkdownSelection } from './chatContentRender';

export type TaskRecordCommentSource =
  | { sourceType: 'trace'; runId: string; traceSource: TraceAnnotationSource; capturedAt: string }
  | { sourceType: 'task_note'; runId: string; documentId: string; entryId: string; revision: number }
  | { sourceType: 'artifact'; artifactId: string; contentId: string };

/** Scoped view of the existing annotation owner. No eager reads, Runtime state or
 * second persistence. The reader keys this view by source identity, not revision. */
export function TaskRecordAnnotations({ source, active, readOnly, children, onDiscuss, onQuote }: {
  source: TaskRecordCommentSource; active: boolean; readOnly: boolean; children: ReactNode;
  onDiscuss?: (material: TaskNoteMaterial) => void;
  onQuote?: (material: TaskNoteMaterial) => void;
}) {
  const content = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDetailsElement>(null);
  const mounted = useRef(true);
  const flight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [records, setRecords] = useState<AnnotationRecord[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [draftText, setDraftText] = useState('');
  const draftTextRef = useRef(draftText);
  draftTextRef.current = draftText;
  const [editorNotice, setEditorNotice] = useState<string | null>(null);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [selection, setSelection] = useState<{
    draft: Omit<AnnotationDraft, 'comment'>; material: Extract<TaskNoteMaterial, { kind: 'experience' }>;
    x: number; y: number; bottom: number; focusOnOpen: boolean;
  } | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // A raw trace reader has a code toolbar: only the retained output is a source,
  // not the language label, line-number toggle or copy button.
  const commentContent = () => source.sourceType === 'trace' && source.traceSource.kind !== 'message'
    ? content.current?.querySelector<HTMLElement>('pre code') : content.current;

  const perform = async (action: () => Promise<void>): Promise<boolean> => {
    if (flight.current) return false;
    flight.current = true; setBusy(true); setError(null);
    try { await action(); return mounted.current; }
    catch (error) { if (mounted.current) setError(error instanceof Error ? error.message : String(error)); return false; }
    finally { flight.current = false; if (mounted.current) setBusy(false); }
  };
  const refresh = () => perform(async () => {
    const result = await listAnnotations(source);
    if (mounted.current) {
      setRecords(result.filter(record => annotationMatchesScope(record, source)));
      setLoaded(true);
    }
  });
  const materialFor = (text: string, annotation?: AnnotationRecord): Extract<TaskNoteMaterial, { kind: 'experience' }> => {
    const key: TaskNoteSourceRef['key'] = source.sourceType === 'task_note'
      ? { kind: 'entry', run_id: source.runId, document_id: source.documentId, entry_id: source.entryId }
      : source.sourceType === 'trace' ? source.traceSource
        : { kind: 'artifact', artifact_id: source.artifactId, content_id: source.contentId };
    const material: Extract<TaskNoteMaterial, { kind: 'experience' }> = { kind: 'experience', experience: {
      selection_id: crypto.randomUUID(), origin: 'user_selection', text,
      sources: [{ key, excerpt: annotation?.quote ?? text }, ...(annotation ? [{ key: { kind: 'annotation' as const, annotation_id: annotation.id }, excerpt: annotation.comment }] : [])],
      context: source.sourceType === 'task_note'
        ? { kind: 'live', run_id: source.runId, document_id: source.documentId, revision: source.revision }
        : source.sourceType === 'trace' ? { kind: 'trace', run_id: source.runId, captured_at: source.capturedAt }
          : { kind: 'collection', artifact_id: source.artifactId },
    } };
    checkTaskNoteMaterialSize([material]);
    return material;
  };
  const capture = (event: MouseEvent<HTMLDivElement> | PointerEvent<HTMLDivElement>) => {
    if (!active || readOnly || selection || busy || !content.current) return;
    const target = commentContent();
    const selected = window.getSelection();
    if (!target || !selected?.rangeCount || !target.contains(selected.anchorNode) || !target.contains(selected.focusNode)) return;
    const range = selected.getRangeAt(0);
    // Range text and offsets use the same DOM text stream. Selection.toString()
    // adds layout-dependent newlines between rendered Markdown paragraphs.
    const raw = range.toString(), quote = raw.trim();
    if (!quote) return;
    if (Array.from(quote).length > 8000) { setSelectionError('单条评论最多选择 8000 个字符，请缩小选区。'); return; }
    if (selected.toString().replace(/\s/gu, '') !== raw.replace(/\s/gu, '')) {
      setSelectionError('选段跨过折叠内容，请展开后再选择；不会把未显示内容附入评论。');
      return;
    }
    const start = domTextOffset(target, range.startContainer, range.startOffset);
    const end = domTextOffset(target, range.endContainer, range.endOffset);
    if (start === null || end === null) return;
    event.stopPropagation();
    if (event.type === 'contextmenu') event.preventDefault();
    const material = materialFor(quote);
    const rect = range.getBoundingClientRect();
    setError(null); setDraftText(''); setEditorNotice(null); setSelectionError(null);
    setSelection({ draft: { ...source, quote, anchorKind: 'dom-text-v1', rangeStart: start + raw.length - raw.trimStart().length, rangeEnd: end - (raw.length - raw.trimEnd().length) },
      material, x: rect.left + rect.width / 2, y: rect.top, bottom: rect.bottom, focusOnOpen: event.type === 'contextmenu' });
    if (!loaded) void refresh();
  };
  return <>
    <div ref={content} tabIndex={-1} data-task-record-comment-content onPointerUp={capture} onContextMenu={capture}>{children}</div>
    {selectionError ? <p role="alert" className="task-record-error">{selectionError}</p> : null}
    <details ref={list} data-task-record-comments onToggle={event => { if (event.currentTarget.open && active && !loaded && !busy) void refresh(); }}>
      <summary>文字评论{loaded ? ` · ${records.length}` : ''}</summary>
      <p className="task-record-meta">评论独立保存，不自动写为任务观察或发送。选中上方正文可评论。</p>
      <Button variant="ghost" size="sm" disabled={busy || !active} onClick={() => { void refresh(); }}>刷新评论</Button>
      {notice ? <p className="task-record-meta" role="status">{notice}</p> : null}
      {error ? <p className="task-record-error" role="alert">{error}</p> : null}
      {loaded && !records.length ? <p className="task-record-meta">还没有评论。</p> : null}
      <div className="g2-saved-annotation-list">{records.map(record => <SavedAnnotationCard key={record.id} record={record} busy={busy}
        sourceLabel={source.sourceType === 'task_note' ? '任务记录事项' : source.sourceType === 'trace' ? '轨迹保留来源' : '固定藏品内容'}
        onLocate={() => {
          // No search fallback: a matching phrase elsewhere is not this anchor.
          releaseMarkdownSelection();
          const target = commentContent();
          const found = target && selectQuoteInElement(target, record.quote, record.range_start, record.range_end, record.anchor_kind, true);
          setNotice(found ? '已选中原文。' : '原选段已变化或未展开，无法定位；原摘录与评论仍保留。');
          if (found) content.current?.scrollIntoView({ block: 'nearest' });
        }}
        onDelete={active && !readOnly ? id => { void perform(async () => { await deleteAnnotation(id); if (mounted.current) setRecords(current => current.filter(item => item.id !== id)); }); } : undefined}
        onAttach={active && onQuote ? () => {
          try { onQuote(materialFor(`引用（保存时摘录）：\n${record.quote}\n\n评论：\n${record.comment}`, record)); }
          catch (error) { setError(error instanceof Error ? error.message : String(error)); }
        } : undefined}
      />)}</div>
    </details>
    {selection ? <SelectionActionBubble portal active={active && !readOnly} key={selection.material.experience.selection_id}
      x={selection.x} y={selection.y} bottom={selection.bottom} quote={selection.draft.quote} focusOnOpen={selection.focusOnOpen}
      focusReturnEl={content.current} busy={busy} error={error}
      value={draftText} onChange={setDraftText} notice={editorNotice}
      onClose={() => setSelection(null)}
      onAddComment={async comment => {
        const saved = await perform(async () => {
        const saved = await createAnnotation({ ...selection.draft, comment });
        if (mounted.current) {
          setRecords(current => [saved, ...current.filter(item => item.id !== saved.id)]);
          // Opening the list still reads the remaining saved comments once.
          if (list.current) list.current.open = true;
        }
        });
        if (saved && draftTextRef.current.trim() !== comment) {
          setEditorNotice('此前提交已保存；后续输入仍保留，尚未保存。');
          return false;
        }
        return saved;
      }}
      onAskInSideChat={onDiscuss ? () => onDiscuss(selection.material) : undefined}
      onAddToConversation={onQuote ? () => onQuote(selection.material) : undefined}
    /> : null}
  </>;
}

import { useEffect, useRef, useState } from 'react';
import type { Attachment } from '../services/composerTypes';
import { listWorkspaceNotes, readWorkspaceNote } from '../services/notesApi';
import { noteMaterialRange, resolveNoteSource } from '../services/noteNavigation';
import { Dialog } from './ui/Dialog';
import { Button } from './ui/Button';

/** Preview the fixed draft; explicit source checks never replace that snapshot. */
export function NoteMaterialButton({ attachment }: { attachment: Attachment }) {
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [source, setSource] = useState<{ path: string; range: { from: number; to: number } | null } | null>(null);
  const [error, setError] = useState('');
  const request = useRef(0);
  useEffect(() => () => { request.current += 1; }, []);
  useEffect(() => {
    request.current += 1; setSource(null); setChecking(false); setError('');
  }, [attachment.path, attachment.content, attachment.noteSelection]);
  const close = () => { request.current += 1; setOpen(false); setChecking(false); };
  const checkSource = async () => {
    const visit = ++request.current;
    setChecking(true); setError(''); setSource(null);
    try {
      const { notes } = await listWorkspaceNotes();
      const note = resolveNoteSource(attachment.path ?? '', notes);
      if (!note) throw new Error('来源路径已不存在或已移动；材料快照仍保留，未按同名笔记替换。');
      const { content } = await readWorkspaceNote(note.path);
      if (visit !== request.current) return;
      setSource({ path: note.path, range: noteMaterialRange(content, attachment.content ?? '', attachment.noteSelection) });
    } catch (cause) {
      if (visit === request.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally { if (visit === request.current) setChecking(false); }
  };
  return <>
    <button type="button" className="g2-attachment-name g2-task-record-attachment"
      onClick={() => { setOpen(true); setSource(null); setError(''); }} title={`查看固定材料：${attachment.name}`}>
      {attachment.name}
    </button>
    {open && <Dialog title="本次笔记材料" description={attachment.path}
      purpose="note-material-preview" size="lg" onClose={close}
      footer={<>
        <Button variant="secondary" disabled={checking} onClick={() => void checkSource()}>{checking ? '正在核对来源…' : '核对当前来源'}</Button>
        {source && <Button onClick={() => {
          close();
          window.dispatchEvent(new CustomEvent('yunbao:open-note-annotation', { detail: {
            path: source.path,
          } }));
        }}>打开当前笔记</Button>}
      </>}>
      {error && <p role="alert">{error}</p>}
      {source && <p role="status">{source.range
        ? '核对时对应范围的文字与材料一致；打开的是当前笔记，不是历史版本，不自动套用旧选区。'
        : '当前内容与材料不同；可以打开当前笔记，但不按旧范围高亮。材料不会被替换。'}</p>}
      <div className="notes-inline-edit__comparison"><section>
        <h4>{attachment.noteSelection
          ? `选段 · L${attachment.noteSelection.lineStart}–L${attachment.noteSelection.lineEnd}` : '整篇笔记'}</h4>
        <p>这是加入时的固定快照，不会随原笔记修改或删除而改变。</p>
        <pre>{attachment.content}</pre>
      </section></div>
    </Dialog>}
  </>;
}

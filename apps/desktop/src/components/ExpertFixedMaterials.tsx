import { useState } from 'react';
import type { ExpertNoteSelection, TaskNoteMaterial } from '@yunbao/workstation-shared-types';
import { taskNoteMaterialId } from '../services/taskNoteMaterial';
import { TaskNoteMaterialButton } from './TaskNotesPanel';
import { renderChatMarkdown } from './chatContentRender';
import { Dialog } from './ui/Dialog';
import { IconButton } from './ui/IconButton';
import { YunbaoIcon } from './ui/YunbaoIcon';

/** The original captured selection, never a new read of the source document. */
export function ExpertFixedMaterials({ notes = [], records = [], onRemove, disabled = false }: {
  notes?: ExpertNoteSelection[]; records?: TaskNoteMaterial[];
  onRemove?: (kind: 'note' | 'record', id: string) => void; disabled?: boolean;
}) {
  const [preview, setPreview] = useState<ExpertNoteSelection | null>(null);
  if (!notes.length && !records.length) return null;
  return <section className="g2-expert-reference-input" aria-label="已选制作材料">
    <ul>{notes.map(note => <li key={note.id}>
      <button type="button" className="g2-attachment-chip" disabled={disabled}
        aria-label={`预览笔记选文 · ${note.name}`} onClick={event => { event.currentTarget.focus(); setPreview(note); }}>{note.name} · 选文</button>
      {onRemove ? <IconButton size="sm" label={`移除笔记选文 · ${note.name}`} disabled={disabled}
        onClick={() => { if (preview?.id === note.id) setPreview(null); onRemove('note', note.id); }}><YunbaoIcon name="close" role="metadata" /></IconButton> : null}
    </li>)}{records.map(record => <li key={taskNoteMaterialId(record)}>
      <span inert={disabled}><TaskNoteMaterialButton material={record} /></span>
      {onRemove ? <IconButton size="sm" label="移除任务记录选材" disabled={disabled}
        onClick={() => onRemove('record', taskNoteMaterialId(record))}><YunbaoIcon name="close" role="metadata" /></IconButton> : null}
    </li>)}</ul>
    <p className="g2-expert-muted">保留选取时的内容与来源，可预览；不会重读或改写原文。</p>
    {preview ? <Dialog title={`笔记选文 · ${preview.name}`} size="lg" onClose={() => setPreview(null)}>
      {renderChatMarkdown(preview.content)}
      <p className="g2-expert-muted">{preview.path} · 选区 {preview.from}–{preview.to} · {preview.captured_at}</p>
    </Dialog> : null}
  </section>;
}

import { useRef, useState } from 'react';
import type { TaskNoteExperience } from '@yunbao/workstation-shared-types';
import { reviseTaskNoteExperience } from '../services/taskNoteMaterial';
import { Button } from './ui/Button';
import { Textarea } from './ui/Textarea';
import { YunbaoIcon } from './ui/YunbaoIcon';

/** A host-supplied save action; no version storage, model call or automatic edit. */
export function TaskNoteExperienceRevision({ experience, active, disabled, readOnly = false, onSave, openLabel = '修订这条经验', saveLabel = '保存为新修订', savedLabel = '新修订已保存；旧版和已发送内容保持不变。' }: {
  experience: TaskNoteExperience; active: boolean; disabled?: boolean; readOnly?: boolean;
  onSave: (changed: TaskNoteExperience, original: TaskNoteExperience) => Promise<string | null>;
  openLabel?: string; saveLabel?: string; savedLabel?: string;
}) {
  const [base, setBase] = useState<TaskNoteExperience | null>(null);
  const [body, setBody] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const flight = useRef(false);
  // Keep uncertain-save retries on the original host's idempotent request.
  const draft = useRef<{ baseId: string; body: string; experience: TaskNoteExperience } | null>(null);
  const changedWhileEditing = Boolean(base && base.selection_id !== experience.selection_id);
  const blocked = disabled || readOnly;
  const save = async () => {
    if (!base || !active || blocked || changedWhileEditing || flight.current) return;
    flight.current = true; setPending(true); setError(null);
    try {
      if (!draft.current || draft.current.baseId !== base.selection_id || draft.current.body !== body) {
        draft.current = { baseId: base.selection_id, body, experience: reviseTaskNoteExperience(base, body) };
      }
      const result = await onSave(draft.current.experience, base);
      if (result) { draft.current = null; setBase(null); setBody(''); setSaved(true); }
      else setError('保存尚未确认，调整稿仍保留；请核对提示后重试。');
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { flight.current = false; setPending(false); }
  };
  if (readOnly && !base) return null;
  return <section aria-label="修订经验" inert={!active}>
    {!base ? <Button variant="ghost" size="sm" disabled={!active || blocked || pending} onClick={() => {
      draft.current = null; setBase(structuredClone(experience)); setBody(experience.content!.body); setError(null); setSaved(false);
    }}><YunbaoIcon name="edit" />{openLabel}</Button> : <div className="task-experience-edit">
      <p className="task-record-meta">预填原做法；仅保存新修订，不改旧版，也不继承旧版的已验证结果。</p>
      <label>调整具体做法<Textarea value={body} maxLength={16000} disabled={pending || blocked}
        onChange={event => setBody(event.target.value)} /></label>
      {readOnly ? <p className="task-record-meta" role="status">记录当前只读；调整稿已保留，暂不能保存。</p> : null}
      {changedWhileEditing ? <><p className="task-check-attention" role="status">已有新修订；调整稿已保留。请先对照上方最新内容。</p>
        <Button variant="ghost" size="sm" disabled={blocked || pending} onClick={() => { setBase(structuredClone(experience)); setError(null); }}>已对照新版，保留调整稿</Button></> : null}
      <div className="task-check-response-actions"><Button variant="secondary" size="sm" className="task-check-start"
        disabled={!active || blocked || pending || changedWhileEditing || !body.trim() || body === base.content!.body} loading={pending} onClick={() => { void save(); }}>{saveLabel}</Button>
        <Button variant="ghost" size="sm" disabled={pending} onClick={() => { draft.current = null; setBase(null); setBody(''); setError(null); }}>放弃调整</Button></div>
    </div>}
    {error ? <p role="alert" className="task-record-error">{error}</p> : null}
    {saved ? <p role="status" className="task-record-meta">{savedLabel}</p> : null}
  </section>;
}

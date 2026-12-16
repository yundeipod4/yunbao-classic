import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { TaskNoteExperienceUseDetail, TaskNoteExperienceUsePointer, TaskNoteExperienceUsesOrigin, TaskNoteSourceRef } from '@yunbao/workstation-shared-types';
import { readTaskNoteExperienceHistory, readTaskNoteExperienceUse } from '../services/taskNotesApi';
import { taskNoteExperienceUses } from '../services/taskNoteMaterial';
import { ExperienceUse } from './TaskNoteExperiencePanel';
import { Button } from './ui/Button';
import { YunbaoIcon } from './ui/YunbaoIcon';

type Actions = { active: boolean; renderText?: (text: string) => ReactNode; onSource?: (source: TaskNoteSourceRef, trigger: HTMLButtonElement) => void };

/** Known pointers only. Reading a source card does not discover other tasks. */
export function TaskNoteExperienceHistory({ origin, ...actions }: Actions & { origin: TaskNoteExperienceUsesOrigin }) {
  const key = JSON.stringify(origin);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const open = openKey === key;
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{ key: string; offset: number; uses: TaskNoteExperienceUsePointer[]; total: number; target_titles: Record<string, string> }>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const loaded = useRef('');
  const detailsId = useId();
  useEffect(() => { loaded.current = ''; setResult(undefined); setOffset(0); setOpenKey(null); setError(null); }, [key]);
  useEffect(() => {
    const requestKey = JSON.stringify([key, offset, refresh]);
    if (!open || !actions.active || loaded.current === requestKey) { setBusy(false); return; }
    const controller = new AbortController(); setBusy(true); setError(null);
    void readTaskNoteExperienceHistory(origin, offset, controller.signal).then(value => {
      if (!controller.signal.aborted) { setResult({ key, offset, ...value }); loaded.current = requestKey; }
    }).catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : String(error)); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [key, open, actions.active, offset, refresh]);
  const current = result?.key === key ? result : undefined;
  return <section className="task-experience-history">
    <Button variant="ghost" size="sm" aria-expanded={open} aria-controls={detailsId} disabled={!actions.active} onClick={() => setOpenKey(value => value === key ? null : key)}><YunbaoIcon name="history" />后来怎么用</Button>
    <div id={detailsId} className={`task-evolution-local${open ? ' is-open' : ''}`} aria-hidden={!open} inert={!open}>
      <div className="task-evolution-local-inner"><div className="task-evolution-local-content">
        {busy ? <p className="task-record-meta" role="status">正在读取已关联使用…</p> : null}
        {error ? <p className="task-record-error" role="alert">{error}；原经验内容仍保留。</p> : null}
        {current && !error ? <>
          <p className="task-record-meta">本卡已登记 {current.total} 次发送。点开看目标任务的后续行动与结果，不代表已采用或有效。</p>
          {!current.uses.length ? <p className="task-record-meta">此版本尚无已关联使用；草稿、待发队列不计入，旧使用不会补算。</p> : current.uses.map((pointer, index) => <HistoryUse key={JSON.stringify(pointer)} pointer={pointer} sequence={current.total - current.offset - index} targetTitle={current.target_titles[pointer.message.run_id]} {...actions} active={actions.active && open && !busy} />)}
        </> : null}
        {open ? <div className="task-record-actions">
          <Button variant="ghost" size="sm" disabled={busy || !actions.active} onClick={() => setRefresh(value => value + 1)}><YunbaoIcon name="refresh" />{error ? '重试读取使用' : '更新使用回查'}</Button>
          {offset ? <Button variant="ghost" size="sm" disabled={busy} onClick={() => setOffset(value => Math.max(0, value - 10))}>上一页</Button> : null}
          {current && offset + current.uses.length < current.total ? <Button variant="ghost" size="sm" disabled={busy} onClick={() => setOffset(value => value + 10)}>更早的使用</Button> : null}
        </div> : null}
      </div></div>
    </div>
  </section>;
}

function HistoryUse({ pointer, targetTitle, sequence, ...actions }: Actions & { pointer: TaskNoteExperienceUsePointer; targetTitle: string; sequence: number }) {
  const [open, setOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [detail, setDetail] = useState<TaskNoteExperienceUseDetail>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const detailsId = useId();
  const key = JSON.stringify(pointer);
  const loaded = useRef(-1);
  useEffect(() => {
    if (!open || !actions.active || loaded.current === refresh) { setBusy(false); return; }
    const controller = new AbortController(); setBusy(true); setError(null);
    void readTaskNoteExperienceUse(pointer, controller.signal).then(value => {
      if (!controller.signal.aborted) { setDetail(value); loaded.current = refresh; }
    }).catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : String(error)); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [key, open, actions.active, refresh]);
  const use = detail ? taskNoteExperienceUses(pointer.message.run_id, { run_id: pointer.message.run_id, entries: detail.entries }, []).find(value => value.material_id === pointer.material_id && value.message.message_id === pointer.message.message_id)
    ?? { ...detail.use, source: detail.source, state: 'proposed' as const, followups: [], currentFollowups: [] } : null;
  return <section className="task-record-source">
    <button type="button" className="task-check-title" aria-expanded={open} aria-controls={detailsId} disabled={!actions.active} onClick={() => setOpen(value => !value)}>
      <span><span className="task-record-meta">第 {sequence} 次关联发送{pointer.reference ? ` · 经验修订 ${pointer.reference.revision}` : ''}</span><strong>{targetTitle}</strong></span>
      <YunbaoIcon name="chevron_right" role="metadata" className="task-evolution-chevron" />
    </button>
    <div id={detailsId} className={`task-evolution-local${open ? ' is-open' : ''}`} aria-hidden={!open} inert={!open}><div className="task-evolution-local-inner"><div className="task-evolution-local-content">
      {busy ? <p className="task-record-meta" role="status">正在读取这次使用…</p> : null}
      {error ? <><p className="task-record-error" role="alert">{error}；不是“未发生”或“无效果”。</p><Button size="sm" variant="ghost" disabled={busy || !actions.active} onClick={() => setRefresh(value => value + 1)}>重试读取结果</Button></> : null}
      {use && !error ? <>{detail?.source_missing ? <p className="task-record-meta">原消息未保留；下方仅为目标任务已保存回查，不补造完整过程。</p> : null}<ul className="task-check-findings"><ExperienceUse use={use} {...actions} active={actions.active && open} detailsOnly linkErrors={detail!.link_errors} /></ul>
        <Button size="sm" variant="ghost" disabled={busy || !actions.active} onClick={() => setRefresh(value => value + 1)}>更新这次结果</Button></> : null}
    </div></div></div>
  </section>;
}

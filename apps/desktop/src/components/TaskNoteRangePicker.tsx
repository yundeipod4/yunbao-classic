import { useTaskRecordDisclosure } from './taskRecordReading';
import { useEffect, useRef, useState } from 'react';
import type { TaskNoteRangeOption, TaskNoteRangeOptions, TaskNoteUpdateRequest } from '@yunbao/workstation-shared-types';
import { Button } from './ui/Button';

export type ReadTaskNoteRange = (before: string | null, includeArchive: boolean, signal: AbortSignal) => Promise<TaskNoteRangeOptions>;
export type TaskNoteRangeSelection = { range: TaskNoteUpdateRequest['range']; ready: boolean };

/** The host supplies sources; the selector never reads a Store or submits a model request. */
export function TaskNoteRangePicker({ active, disabled, readOptions, onChange }: {
  active: boolean;
  disabled: boolean;
  readOptions?: ReadTaskNoteRange;
  onChange: (selection: TaskNoteRangeSelection) => void;
}) {
  const [open, setOpen] = useTaskRecordDisclosure('range');
  const [subset, setSubset] = useState(false);
  const [page, setPage] = useState<TaskNoteRangeOptions | null>(null);
  const [first, setFirst] = useState<TaskNoteRangeOption | null>(null);
  const [last, setLast] = useState<TaskNoteRangeOption | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  const requestNumber = useRef(0);
  const cancelRead = () => { ++requestNumber.current; pending.current?.abort(); pending.current = null; };
  useEffect(() => {
    if (!active) {
      cancelRead(); setLoading(false);
      if (subset) choose(first, last);
    }
    return cancelRead;
  }, [active, readOptions]);

  const choose = (start: TaskNoteRangeOption | null, end: TaskNoteRangeOption | null) => {
    setFirst(start); setLast(end);
    const valid = start !== null && end !== null && start.position <= end.position;
    onChange({ ready: valid, range: valid ? { first_message_id: start.message_id, last_message_id: end.message_id } : null });
  };
  const load = async (before: string | null, archive: boolean, reset = false) => {
    if (!readOptions || disabled || !active) return;
    cancelRead();
    const request = requestNumber.current;
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true); setError(null);
    onChange({ range: null, ready: false });
    try {
      const result = await readOptions(before, archive, controller.signal);
      if (controller.signal.aborted || request !== requestNumber.current) return;
      setPage(result);
      choose(reset ? null : first, reset ? null : last);
    } catch (failure) {
      if (controller.signal.aborted || request !== requestNumber.current) return;
      setError(failure instanceof Error ? failure.message : '读取对话范围失败，请重试');
      choose(first, last);
    } finally {
      if (request === requestNumber.current) { setLoading(false); pending.current = null; }
    }
  };
  const role = (item: TaskNoteRangeOption) => item.role === 'User' ? '用户' : item.role === 'System' ? '上下文变化' : item.role === 'Assistant' ? '助手' : item.role;
  return <details className="task-record-range" open={open}>
    <summary onClick={event => {
      event.preventDefault();
      setOpen(!open);
      if (open && loading) { cancelRead(); setLoading(false); choose(first, last); }
    }}>整理范围：{subset ? first && last ? '已选一段对话' : '选择一段对话' : '全部已保留来源'}</summary>
    <div className="task-record-actions">
      <Button size="sm" variant="ghost" aria-pressed={!subset} disabled={disabled} onClick={() => {
        cancelRead(); setLoading(false); setSubset(false); setError(null);
        onChange({ range: null, ready: true });
      }}>全部已保留来源</Button>
      <Button size="sm" variant="ghost" aria-pressed={subset} disabled={disabled || loading || !readOptions} onClick={() => {
        setSubset(true); choose(first, last);
        if (!page) void load(null, false);
      }}>选择一段对话</Button>
    </div>
    {!subset ? <p className="task-record-meta">整理当前任务实际保留的来源；缺失历史不会补造。范围选择和刷新不调用模型。</p> : <>
      <p className="task-record-meta">按内容选开始与结束（含两端），只整理这段对话；旧记录与人工观察保留。</p>
      <div className="task-record-range-selection" aria-live="polite">
        <p>开始：{first ? `${role(first)} · ${first.preview}` : '尚未选择'}</p>
        <p>结束：{last ? `${role(last)} · ${last.preview}` : '尚未选择'}</p>
      </div>
      {!first || !last ? <p role="status" className="task-record-meta">请选好开始和结束，再更新记录。</p> : first.position > last.position ? <p role="alert" className="task-record-error">结束在开始之前，请重新选择。</p> : null}
      <div className="task-record-actions">
        <Button size="sm" variant="ghost" disabled={disabled || loading} onClick={() => void load(null, page?.include_archive ?? false, true)}>重新读取并选择</Button>
        {page?.before_message_id ? <Button size="sm" variant="ghost" disabled={disabled || loading} onClick={() => void load(page.before_message_id, page.include_archive)}>更早的对话</Button> : null}
        {page && page.items.at(-1)?.position !== page.total - 1 ? <Button size="sm" variant="ghost" disabled={disabled || loading} onClick={() => void load(null, page.include_archive)}>最近的对话</Button> : null}
        {page?.has_archive && !page.include_archive ? <Button size="sm" variant="ghost" disabled={disabled || loading} onClick={() => void load(null, true, true)}>读取压缩前记录</Button> : null}
      </div>
      {loading ? <p role="status" className="task-record-meta">正在读取对话预览…</p> : null}
      {error ? <p role="alert" className="task-record-error">{error}。已有选择保留；重新读取成功后需重新选择。</p> : null}
      {page ? <>
        <p className="task-record-meta" role="status">{page.items.length ? `第 ${page.items[0].position + 1}–${page.items.at(-1)!.position + 1} 条，共 ${page.total} 条可定位来源` : '没有可选择的保留对话'} · 仅预览，不是任务走向</p>
        {page.limitations.map(text => <p key={text} className="task-record-meta">{text}</p>)}
        <ol className="task-record-range-list" aria-label="可选择的对话">
          {page.items.map(item => <li key={item.message_id}>
            <div className="task-record-meta">{role(item)}{item.time ? ` · ${item.time}` : ''}</div>
            <p>{item.preview}</p>
            <div className="task-record-actions">
              <Button size="sm" variant="ghost" disabled={disabled || loading} aria-pressed={first?.message_id === item.message_id} aria-label={`设为开始：${item.preview}`} onClick={() => choose(item, last)}>设为开始</Button>
              <Button size="sm" variant="ghost" disabled={disabled || loading} aria-pressed={last?.message_id === item.message_id} aria-label={`设为结束：${item.preview}`} onClick={() => choose(first, item)}>设为结束</Button>
            </div>
          </li>)}
        </ol>
      </> : null}
    </>}
    {!readOptions ? <p className="task-record-meta">当前宿主未提供对话范围预览，只能使用全部已保留来源。</p> : null}
  </details>;
}

import { useEffect, useRef, useState } from 'react';
import type { TaskNoteExperienceUsePointer } from '@yunbao/workstation-shared-types';
import { readTaskNoteExperienceUse, retryTaskNoteExperienceLink } from '../services/taskNotesApi';
import { Button } from './ui/Button';
import { YunbaoIcon } from './ui/YunbaoIcon';

/** Association status is read from the original source owners, not persisted here. */
export function TaskNoteExperienceLinkStatus({ pointer, active, linkable, initialErrors }: {
  pointer: TaskNoteExperienceUsePointer; active: boolean; linkable: boolean; initialErrors?: string[];
}) {
  const key = JSON.stringify(pointer);
  const identity = useRef({ key, active }); identity.current = { key, active };
  const request = useRef<AbortController | null>(null);
  const [errors, setErrors] = useState<string[] | null>(initialErrors ?? null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setErrors(initialErrors ?? null); setFailure(null); }, [key, JSON.stringify(initialErrors)]);
  useEffect(() => { if (!active) setBusy(false); return () => request.current?.abort(); }, [key, active]);
  const check = async (repair: boolean) => {
    if (!active || busy || request.current) return;
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setFailure(null);
    try {
      const result = repair ? await retryTaskNoteExperienceLink(pointer, controller.signal) : await readTaskNoteExperienceUse(pointer, controller.signal);
      if (!controller.signal.aborted && identity.current.key === key && identity.current.active) setErrors(result.link_errors);
    } catch (error) {
      if (!controller.signal.aborted && identity.current.key === key && identity.current.active) setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted && identity.current.key === key && identity.current.active) setBusy(false);
    }
  };
  if (!linkable) return <p className="task-record-meta">此材料尚无已保存的源经验；后续结果留在本次任务，不补造来源。</p>;
  return <div className="task-record-source">
    {errors?.length ? <p className="task-check-attention">{errors.join('；')}。补关联只登记原使用引用，不重发消息或运行模型。</p> : errors ? <p className="task-record-meta" role="status">源经验已关联；不表示本次已采用或有效。</p> : null}
    {failure ? <p className="task-record-error" role="alert">{failure}</p> : null}
    <Button size="sm" variant="ghost" disabled={!active || busy} onClick={() => { void check(Boolean(errors?.length)); }}>
      <YunbaoIcon name="link" />{busy ? '正在核对关联' : errors?.length ? '补源经验关联' : '核对源经验关联'}
    </Button>
  </div>;
}

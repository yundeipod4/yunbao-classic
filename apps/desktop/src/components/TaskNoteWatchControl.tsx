import { useEffect, useState } from 'react';
import type { TaskNoteWatch, TaskNoteWatchLimits, TaskNoteWatchRequest } from '@yunbao/workstation-shared-types';
import { readTaskNoteWatchLimits } from '../services/taskNotesApi';
import { Button } from './ui/Button';

/** Existing check-method disclosure, not another status panel or model timer. */
export function TaskNoteWatchControl({ runId, modelId, watch, canEnable, needsOrganization = false, onOrganize, scopeLabel, onConfigure }: {
  runId: string; modelId: string; watch: TaskNoteWatch | null; canEnable: boolean;
  needsOrganization?: boolean;
  onOrganize?: () => Promise<boolean>;
  scopeLabel?: string;
  onConfigure: (request: TaskNoteWatchRequest) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [limits, setLimits] = useState<TaskNoteWatchLimits | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setLimits(null); setError(null);
    if (!open || watch?.enabled || needsOrganization) return;
    const controller = new AbortController();
    readTaskNoteWatchLimits(runId, modelId, controller.signal).then(value => {
      if (!controller.signal.aborted) setLimits(value);
    }).catch(error => {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : String(error));
    });
    return () => controller.abort();
  }, [open, runId, modelId, watch?.enabled, needsOrganization]);

  async function configure() {
    if (saving || (!watch?.enabled && (!limits || !canEnable || needsOrganization))) return;
    setSaving(true); setError(null);
    try {
      await onConfigure(watch?.enabled ? { enabled: false } : { enabled: true, model_id: modelId, limits: limits! });
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  const currentLimits = watch?.enabled ? watch.limits : limits;
  return <details className="task-check-scope" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>检查方式 · {watch?.enabled ? `持续观察，剩余 ${watch.remaining} 次` : watch?.reason ? '已暂停' : '手动'}</summary>
    {open ? <>
      {needsOrganization && !watch?.enabled ? <>
        <p className="task-record-meta">整理 → 核对目标 → 开启观察</p>
        <dl className="task-watch-facts"><div><dt>整理范围</dt><dd>{scopeLabel}</dd></div><div><dt>模型</dt><dd>{modelId}</dd></div></dl>
        <p className="task-record-meta">整理完成后由你开启观察。</p>
        <div className="task-record-actions"><Button variant="secondary" size="sm" disabled={!canEnable || !onOrganize} onClick={() => { void onOrganize?.(); }}>先整理目标与脉络</Button></div>
      </> : <>
      <dl className="task-watch-facts">
        <div><dt>触发</dt><dd>新回合结束 · 至多一次整理或检查</dd></div>
        <div><dt>范围</dt><dd>当前保留来源 · 不改变任务执行</dd></div>
        <div><dt>模型</dt><dd>{watch?.enabled ? watch.model_id : modelId}</dd></div>
        {currentLimits ? <><div><dt>次数上限</dt><dd><strong>{currentLimits.max_checks}</strong> 次共用 · 发起即计次</dd></div>
          <div><dt>每次预算</dt><dd>输入 ≤ {currentLimits.input_tokens.toLocaleString()} · 输出 ≤ {currentLimits.output_tokens.toLocaleString()} tokens</dd></div></> : null}
      </dl>
      {currentLimits ? <p className="task-record-meta">输出受剩余窗口限制。关闭面板继续观察；失败暂停，停止或重启后需重新开启。</p> : !error ? <p className="task-record-meta">正在读取本模型的请求上限…</p> : null}
      {!watch?.enabled ? <p className="task-record-meta">核对目标与来源后开启；观察不限于本次整理范围。</p> : null}
      {watch?.reason ? <p className="task-record-meta" role="status">{watch.reason}</p> : null}
      {error ? <p role="alert" className="task-record-error">{error}</p> : null}
      <div className="task-record-actions"><Button variant="secondary" size="sm" disabled={saving || (!watch?.enabled && (!limits || !canEnable))} onClick={() => { void configure(); }}>
        {saving ? '正在保存设置…' : watch?.enabled ? '关闭持续观察' : '开启本次持续观察'}
      </Button></div>
      </>}
    </> : null}
  </details>;
}

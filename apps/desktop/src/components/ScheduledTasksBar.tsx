import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createScheduledTask,
  deleteScheduledTask,
  listScheduledTaskEvents,
  listScheduledTasks,
  setScheduledTaskEnabled,
  type ScheduledTask,
  type ScheduledTaskEvent,
} from '../services/scheduledTasksApi';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { ActionToast } from './ui/ActionToast';
import { Banner } from './ui/Banner';
import { Button } from './ui/Button';
import { Checkbox } from './ui/Checkbox';
import { Input } from './ui/Input';
import { G2Menu } from './ui/G2Menu';
import { PanelHeader } from './ui/PanelHeader';

const LAST_SEEN_KEY = 'yunbao.scheduledTasks.lastSeenEvent';

function statusLabel(task: ScheduledTask, zh: boolean): string {
  if (task.in_flight && !task.enabled) {
    return zh ? '已停用 · 本次运行仍在进行' : 'Disabled · current run still active';
  }
  const labels: Record<string, [string, string]> = {
    off: ['关闭', 'Off'],
    waiting: ['等待中', 'Waiting'],
    running: ['执行中', 'Running'],
    notifying: ['提醒中', 'Notifying'],
    notified: ['已提醒', 'Notified'],
    completed: ['已完成', 'Completed'],
    awaiting_human: ['等待确认', 'Awaiting approval'],
    failed: ['失败', 'Failed'],
    interrupted: ['运行中断', 'Interrupted'],
  };
  const status = task.in_flight
    ? task.run_agent_turn ? 'running' : 'notifying'
    : task.last_status || (task.enabled ? 'waiting' : 'off');
  const pair = labels[status];
  return pair ? pair[zh ? 0 : 1] : (task.last_status || '—');
}

export function unreadScheduledEvents(
  events: ScheduledTaskEvent[],
  lastSeenId: string,
): ScheduledTaskEvent[] {
  if (!lastSeenId) return events;
  const index = events.findIndex((event) => event.id === lastSeenId);
  return index < 0 ? events : events.slice(index + 1);
}

interface ScheduledTasksBarProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  language: 'zh' | 'en';
  workspacePath?: string;
  agentId?: string | null;
}

export function ScheduledTasksBar({
  open,
  onOpenChange,
  language,
  workspacePath = '',
  agentId,
}: ScheduledTasksBarProps) {
  const zh = language === 'zh';
  const [tasks, setTasks] = useState<ScheduledTask[]>([]);
  const [events, setEvents] = useState<ScheduledTaskEvent[]>([]);
  const [lastSeenId, setLastSeenId] = useState(
    () => localStorage.getItem(LAST_SEEN_KEY) || '',
  );
  const [prompt, setPrompt] = useState('');
  const [intervalSec, setIntervalSec] = useState(120);
  const [runAgentTurn, setRunAgentTurn] = useState(false);
  const [enableNow, setEnableNow] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const refreshVersion = useRef(0);

  const refresh = useCallback(async () => {
    const version = ++refreshVersion.current;
    try {
      const [nextTasks, nextEvents] = await Promise.all([
        listScheduledTasks(),
        listScheduledTaskEvents(),
      ]);
      if (version !== refreshVersion.current) return;
      setTasks(nextTasks);
      setEvents(nextEvents);
    } catch (reason) {
      if (version === refreshVersion.current) {
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15_000);
    return () => {
      ++refreshVersion.current;
      window.clearInterval(timer);
    };
  }, [refresh]);

  useEffect(() => {
    if (!open || events.length === 0) return;
    const latest = events[events.length - 1].id;
    localStorage.setItem(LAST_SEEN_KEY, latest);
    setLastSeenId(latest);
  }, [events, open]);

  const unread = useMemo(
    () => unreadScheduledEvents(events, lastSeenId),
    [events, lastSeenId],
  );

  const acknowledgeLatestEvent = () => {
    const latest = events.at(-1)?.id;
    if (!latest) return;
    localStorage.setItem(LAST_SEEN_KEY, latest);
    setLastSeenId(latest);
  };

  const handleCreate = async () => {
    if (!prompt.trim() || pending) return;
    if (enableNow && !window.confirm(
      zh
        ? '确认立即启用这个计划任务？它会按设定间隔在后台触发。'
        : 'Enable this scheduled task now? It will fire in the background.',
    )) return;
    setPending(true);
    setError('');
    try {
      await createScheduledTask({
        prompt: prompt.trim(),
        interval_sec: Math.max(30, intervalSec),
        enabled: enableNow,
        confirm: enableNow,
        run_agent_turn: runAgentTurn,
        agent_id: runAgentTurn ? agentId || '' : '',
        workspace_path: runAgentTurn ? workspacePath : '',
      });
      setPrompt('');
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setPending(false);
    }
  };

  const updateSchedule = async (update: () => Promise<unknown>) => {
    setPending(true);
    setError('');
    try {
      await update();
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setPending(false);
    }
  };

  if (!open) {
    if (unread.length === 0) return null;
    const failed = unread.some((event) => event.status === 'failed');
    return (
      <ActionToast
        data-testid="scheduled-task-unread"
        data-surface-contract="scheduled-work"
        dismissLabel={zh ? '忽略计划任务结果' : 'Dismiss scheduled result'}
        onDismiss={acknowledgeLatestEvent}
      >
        <YunbaoIcon
          name={failed ? 'error' : 'schedule'}
          className={failed ? 'g2-scheduled-unread__danger' : undefined}
        />
        <button
          type="button"
          className={failed ? 'g2-scheduled-unread__danger' : undefined}
          onClick={() => onOpenChange(true)}
        >
          {failed
            ? (zh ? '计划任务失败' : 'Scheduled task failed')
            : (zh ? `${unread.length} 个计划任务有新结果` : `${unread.length} scheduled result(s)`)}
        </button>
      </ActionToast>
    );
  }

  return (
    <div
      data-testid="scheduled-tasks-bar"
      data-surface-contract="scheduled-work"
      className="g2-scheduled-host"
    >
      <G2Menu role="dialog" className="g2-scheduled-panel">
        <PanelHeader
          title={zh ? '计划任务' : 'Scheduled tasks'}
          subtitle={String(tasks.length)}
          closeLabel={zh ? '关闭' : 'Close'}
          onClose={() => onOpenChange(false)}
        />
        <div className="g2-scheduled-body">
          <div className="g2-scheduled-form">
          <Input
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder={zh ? '提醒内容或 Agent 任务…' : 'Reminder or Agent task…'}
            size="sm"
          />
          <div className="g2-scheduled-options">
            <label className="g2-scheduled-interval-field">
              {zh ? '间隔' : 'Every'}
              <Input
                type="number"
                min={30}
                value={intervalSec}
                onChange={(event) => setIntervalSec(Number(event.target.value) || 120)}
                size="sm"
                className="g2-scheduled-interval"
              />
              {zh ? '秒' : 'sec'}
            </label>
            <Checkbox checked={runAgentTurn} onCheckedChange={setRunAgentTurn}>
              {zh ? '执行 Agent' : 'Run Agent'}
            </Checkbox>
            <Checkbox checked={enableNow} onCheckedChange={setEnableNow}>
              {zh ? '立即启用' : 'Enable now'}
            </Checkbox>
            <Button
              size="sm"
              loading={pending}
              disabled={pending || !prompt.trim()}
              className="g2-scheduled-add"
              onClick={() => void handleCreate()}
            >
              {zh ? '添加' : 'Add'}
            </Button>
          </div>
          </div>
          {error ? <Banner variant="danger">{error}</Banner> : null}
          <ul className="g2-scheduled-list">
          {tasks.length === 0 ? (
            <li className="g2-scheduled-empty">
              {zh ? '暂无计划任务' : 'No scheduled tasks'}
            </li>
          ) : tasks.map((task) => (
            <li key={task.id} className="g2-scheduled-row">
              <div className="g2-scheduled-row__copy">
                <div className="g2-scheduled-row__title">{task.title}</div>
                <div className="g2-scheduled-row__meta">
                  {task.interval_sec}s · {statusLabel(task, zh)}
                  {task.run_agent_turn ? ` · Agent` : ''}
                </div>
                {task.last_error ? <div className="g2-scheduled-row__error">{task.last_error}</div> : null}
                {task.last_output ? <div className="g2-scheduled-row__output">{task.last_output}</div> : null}
              </div>
              <Button
                variant="ghost"
                size="sm"
                disabled={pending}
                onClick={() => {
                  if (!task.enabled && !window.confirm(zh ? '确认启用这个计划任务？' : 'Enable this task?')) return;
                  void updateSchedule(() => setScheduledTaskEnabled(task.id, !task.enabled));
                }}
              >
                {task.enabled ? (zh ? '停用' : 'Disable') : (zh ? '启用' : 'Enable')}
              </Button>
              <Button
                variant="danger-soft"
                size="sm"
                disabled={pending}
                onClick={() => void updateSchedule(() => deleteScheduledTask(task.id))}
              >
                {zh ? '删除' : 'Delete'}
              </Button>
            </li>
          ))}
          </ul>
        </div>
      </G2Menu>
    </div>
  );
}

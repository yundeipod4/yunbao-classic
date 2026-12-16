import { useCallback, useEffect, useRef, useState } from 'react';
import type { TaskNoteAttention } from '@yunbao/workstation-shared-types';
import { acknowledgeTaskNoteAttention, readTaskNoteAttention } from '../services/taskNotesApi';
import { subscribeTaskNoteAttention } from '../services/taskNoteAttention';

/** One small initial read plus the existing socket; never polls or calls a model. */
export function useTaskNoteAttention(runId: string, active: boolean) {
  const [state, setState] = useState({ runId, attention: null as TaskNoteAttention | null, error: null as string | null });
  const lifetime = useRef<AbortController | null>(null);
  const eventRevision = useRef(0);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    setState({ runId, attention: null, error: null });
    if (!active) return () => controller.abort();
    const unsubscribe = subscribeTaskNoteAttention(value => {
      if (value.run_id !== runId) return;
      eventRevision.current++;
      setState({ runId, attention: value.attention, error: null });
    });
    const revision = eventRevision.current;
    void readTaskNoteAttention(runId, controller.signal).then(value => {
      if (!controller.signal.aborted && revision === eventRevision.current) setState({ runId, ...value, error: null });
    }).catch(error => {
      if (!controller.signal.aborted && revision === eventRevision.current) {
        setState(current => ({ ...current, error: `检查提示读取失败：${error instanceof Error ? error.message : String(error)}` }));
      }
    });
    return () => { controller.abort(); unsubscribe(); };
  }, [runId, active]);
  const markRead = useCallback(async (requestId: string) => {
    const controller = lifetime.current;
    if (!active || !controller || controller.signal.aborted) return;
    const revision = eventRevision.current;
    try {
      const value = await acknowledgeTaskNoteAttention(runId, requestId, controller.signal);
      if (!controller.signal.aborted && revision === eventRevision.current) setState({ runId, ...value, error: null });
    } catch (error) {
      if (!controller.signal.aborted && revision === eventRevision.current) setState(current => ({ ...current, error: `尚未确认已读：${error instanceof Error ? error.message : String(error)}` }));
    }
  }, [runId, active]);
  return { attention: active && state.runId === runId ? state.attention : null, error: active && state.runId === runId ? state.error : null, markRead };
}

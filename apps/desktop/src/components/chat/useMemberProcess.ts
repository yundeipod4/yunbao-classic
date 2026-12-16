import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { YunbaoMemberTarget } from '@yunbao/workstation-shared-types';
import type { YunbaoRunSnapshot } from '../../types';
import type { YunbaoMemberProcessReader, YunbaoRuntimePort } from '../../services/yunbaoRuntimePort';

/** Disposable panel reading state. The existing Port owns decoding and reduction. */
export function useMemberProcess(target: YunbaoMemberTarget | undefined, active: boolean,
  open: YunbaoRuntimePort['openMemberProcess'], beforeUpdate: () => void) {
  const key = target ? JSON.stringify([target.runId, target.executionId, target.invocationId]) : '';
  const exactTarget = useMemo(() => target, [key]);
  const [revision, setRevision] = useState(0);
  const [view, setView] = useState<{ key: string; snapshot?: YunbaoRunSnapshot; error?: string; loading: boolean }>(
    { key, loading: Boolean(target) });
  const [page, setPage] = useState<{ loading: boolean; error?: string }>({ loading: false });
  const session = useRef<{ controller: AbortController; reader?: YunbaoMemberProcessReader } | null>(null);
  const pageRequest = useRef<AbortController | null>(null);
  const retainedReader = useRef<{ key: string; reader: YunbaoMemberProcessReader } | null>(null);
  useEffect(() => {
    if (retainedReader.current?.key !== key) retainedReader.current = null;
    if (!exactTarget || !active) return;
    const reading = { controller: new AbortController(), reader: undefined as YunbaoMemberProcessReader | undefined };
    session.current = reading;
    setView(previous => ({ key, snapshot: previous.key === key ? previous.snapshot : undefined, loading: true }));
    setPage({ loading: false });
    const prepare = async () => {
      try {
        if (!open) throw new Error('当前任务未接通成员过程读取。');
        const receive = (snapshot: YunbaoRunSnapshot) => {
          if (session.current !== reading || reading.controller.signal.aborted) return;
          beforeUpdate();
          setView(previous => ({ ...previous, key, snapshot }));
        };
        const reader = retainedReader.current?.key === key
          ? await retainedReader.current.reader.resume(reading.controller.signal, receive)
          : await open(exactTarget, reading.controller.signal, receive);
        if (session.current !== reading || reading.controller.signal.aborted) return;
        reading.reader = reader;
        retainedReader.current = { key, reader };
        setView(previous => ({ ...previous, loading: false }));
      } catch (error) {
        if (session.current !== reading || reading.controller.signal.aborted) return;
        setView(previous => ({ ...previous, loading: false, error: error instanceof Error ? error.message : String(error) }));
      }
    };
    void prepare();
    return () => {
      reading.controller.abort();
      pageRequest.current?.abort();
      pageRequest.current = null;
      if (session.current === reading) session.current = null;
    };
  }, [active, exactTarget, key, open, revision, beforeUpdate]);
  const loadEarlier = useCallback(async () => {
    const reading = session.current;
    if (!reading?.reader || pageRequest.current) return;
    const controller = new AbortController();
    pageRequest.current = controller;
    setPage({ loading: true });
    try {
      await reading.reader.loadEarlierMessages(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted && session.current === reading) {
        setPage({ loading: false, error: error instanceof Error ? error.message : String(error) });
      }
    } finally {
      if (pageRequest.current === controller) {
        pageRequest.current = null;
        setPage(previous => ({ ...previous, loading: false }));
      }
    }
  }, []);
  return {
    ...(view.key === key ? view : { key, loading: true }),
    page, loadEarlier, retry: () => setRevision(value => value + 1),
  };
}

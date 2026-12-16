import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchSessionPage, type SessionPageQuery, type SessionRecord, type SessionSelection } from '../../services/runApi';

export const ADMIN_PAGE_SIZE = 20;
export type SessionAdminFilters = {
  status: 'all' | 'open' | 'done';
  workspaceIds: string[];
  olderThanDays: number;
  from: string;
  to: string;
};
export const EMPTY_ADMIN_FILTERS: SessionAdminFilters = {
  status: 'all', workspaceIds: [], olderThanDays: 0, from: '', to: '',
};

export function sessionManagementQuery(filters: SessionAdminFilters, query: string, now = Date.now()): SessionPageQuery {
  const after = filters.from ? new Date(`${filters.from}T00:00:00`).getTime() : undefined;
  const to = filters.to ? new Date(`${filters.to}T23:59:59.999`).getTime() : undefined;
  const older = filters.olderThanDays ? now - filters.olderThanDays * 86_400_000 : undefined;
  return {
    query, workspaceIds: filters.workspaceIds,
    archived: filters.status === 'all' ? undefined : filters.status === 'done',
    activityAfter: after,
    activityBefore: to === undefined ? older : older === undefined ? to : Math.min(to, older),
  };
}

/** Local dialog state only. Kimi's paging/selection lifecycle, on the original history API. */
export function useSessionManagement(
  enabled: boolean, query: string, filters: SessionAdminFilters,
  onArchive?: (runId: string, archived: boolean) => Promise<void>,
) {
  const criteria = useMemo(() => sessionManagementQuery(filters, query), [filters, query]);
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<{ criteria: SessionPageQuery; page: number; runs: SessionRecord[]; total: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selection, setSelection] = useState<Map<string, boolean>>(new Map());
  const [selectingAll, setSelectingAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState('');
  const selectionRequest = useRef<AbortController | null>(null);
  const batchStop = useRef(false);
  const mounted = useRef(true);
  const batchActive = useRef(false);

  const cancelSelectionRead = () => {
    selectionRequest.current?.abort();
    selectionRequest.current = null;
    setSelectingAll(false);
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      selectionRequest.current?.abort();
      batchStop.current = true;
    };
  }, []);
  useEffect(() => {
    setPage(1);
    cancelSelectionRead();
    setSelection(new Map());
  }, [criteria]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    const timer = setTimeout(() => {
      void fetchSessionPage(criteria, { page, pageSize: ADMIN_PAGE_SIZE, signal: controller.signal })
        .then(result => {
          if (controller.signal.aborted) return;
          const last = Math.max(1, Math.ceil(result.total / ADMIN_PAGE_SIZE));
          if (page > last) { setPage(last); return; }
          setSnapshot({ criteria, page, runs: result.runs, total: result.total });
          setSelection(previous => {
            const next = new Map(previous);
            for (const row of result.runs) if (next.has(row.run_id)) next.set(row.run_id, Boolean(row.archived));
            return next;
          });
        })
        .catch(cause => { if (!controller.signal.aborted) setError(String(cause instanceof Error ? cause.message : cause)); })
        .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [criteria, page, revision, enabled]);

  // Never offer row actions from a different filter/page while the next read is pending.
  const current = snapshot?.criteria === criteria && snapshot.page === page ? snapshot : null;
  const items = current?.runs ?? [];
  const toggle = (rows: SessionSelection[], checked: boolean) => {
    cancelSelectionRead();
    setSelection(previous => {
      const next = new Map(previous);
      for (const row of rows) {
        if (checked) next.set(row.run_id, Boolean(row.archived));
        else next.delete(row.run_id);
      }
      return next;
    });
  };

  const selectAll = async () => {
    if (selectionRequest.current || busy) return;
    const controller = new AbortController();
    selectionRequest.current = controller;
    setSelectingAll(true);
    setError('');
    const selected = new Map<string, boolean>();
    let cursor: string | undefined;
    try {
      do {
        const result = await fetchSessionPage<SessionSelection>(criteria, {
          pageSize: 500, idsOnly: true, cursor, signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        for (const row of result.runs) selected.set(row.run_id, Boolean(row.archived));
        cursor = result.next_cursor ?? undefined;
      } while (cursor);
      setSelection(selected);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (selectionRequest.current === controller) {
        selectionRequest.current = null;
        setSelectingAll(false);
      }
    }
  };

  const runBatch = async (archived: boolean, rows = selection) => {
    if (!onArchive || batchActive.current) return;
    cancelSelectionRead();
    const ids = [...rows].filter(([, value]) => value !== archived).map(([id]) => id);
    if (!ids.length) return;
    batchActive.current = true;
    batchStop.current = false;
    setBusy(true);
    setReport('');
    const succeeded: string[] = [];
    const failures: string[] = [];
    try {
      for (const id of ids) {
        if (batchStop.current) break;
        try { await onArchive(id, archived); succeeded.push(id); }
        catch (cause) { failures.push(`${id}：${cause instanceof Error ? cause.message : String(cause)}`); }
      }
    } finally {
      batchActive.current = false;
      if (mounted.current) {
        setBusy(false);
        setSelection(previous => {
          const next = new Map(previous);
          for (const id of succeeded) next.delete(id);
          return next;
        });
        setReport(`${archived ? '归档' : '恢复'}：成功 ${succeeded.length}，未确认成功 ${failures.length}，未处理 ${ids.length - succeeded.length - failures.length}${failures.length ? `。\n${failures.join('\n')}` : ''}`);
        setRevision(value => value + 1);
      }
    }
  };

  return {
    items, total: current?.total ?? 0, page, pageCount: Math.max(1, Math.ceil((current?.total ?? 0) / ADMIN_PAGE_SIZE)),
    loading, error, selection, selectingAll, busy, report, selectAll, toggle, runBatch,
    setPage: (value: number) => { cancelSelectionRead(); setPage(value); },
    clearSelection: () => { cancelSelectionRead(); setSelection(new Map()); },
    refresh: () => setRevision(value => value + 1),
    stopBatch: () => { batchStop.current = true; },
  };
}

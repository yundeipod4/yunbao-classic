import { useEffect, useState } from 'react';
import { readToolResult } from '../../services/taskNotesApi';
import { openExternal } from '../../services/openExternal';
import { Button } from '../ui/Button';
import { YunbaoIcon } from '../ui/YunbaoIcon';
import { AnnotationCopy } from '../ComposerAnnotationsPopover';
import { webSourceReceipt, type WebSourceCall, type WebSourceEntry } from './webSourceProjection';

const LABELS = { hit:'搜索命中',read:'已抓取',truncated:'正文截断',failed:'失败',unavailable:'回执不可用' };

function SourceDetails({ runId, calls }: {runId:string; calls:readonly WebSourceCall[]}) {
  const [entries, setEntries] = useState<WebSourceEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  // The outer key isolates exact run/call identity. Polling equal metadata must
  // not restart reads; original retained receipts remain the only source owner.
  const identity = JSON.stringify([runId, calls]);
  useEffect(() => {
    const controller = new AbortController();
    setEntries([]); setLoading(true); setError('');
    void (async () => {
      try {
        for (const call of calls) {
          if (controller.signal.aborted) return;
          try {
            const source = call.status === 'completed' && call.result?.turnId && call.result.status !== 'withheld'
              ? await readToolResult(runId, {
                kind:'tool',run_id:runId,turn_id:call.result.turnId,tool_id:call.id,
              }, controller.signal) : undefined;
            if (!controller.signal.aborted) setEntries(previous => [
              ...previous, ...webSourceReceipt(call, source?.data.result),
            ]);
          } catch (cause) {
            if (controller.signal.aborted) return;
            const message = cause instanceof Error ? cause.message : String(cause);
            setError('部分回执读取失败，可重试；其他来源仍继续读取。');
            setEntries(previous => [...previous, {
              id:call.id,url:call.url,title:call.url ?? '网页工具回执',
              status:'unavailable',note:`读取失败：${message}`,
            }]);
          }
        }
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [identity, retry]);
  return <div className="yb-web-sources-list" role="region" aria-label="网页来源记录">
    <p className="yb-web-source-note">这些是工具返回记录，不代表事实核验或最终引用。</p>
    {Object.entries(LABELS).map(([status,label]) => {
      const group = entries.filter(entry => entry.status === status);
      return group.length ? <section key={status} aria-label={label}>
        <h4>{label} · {group.length}</h4>
        <ul>{group.map(entry => <li key={entry.id} className="yb-web-source-row">
          <div className="yb-web-source-text">
            {entry.url ? <button type="button" className="yb-web-source-link"
              onClick={() => void openExternal(entry.url!).catch(cause => setError(String(cause)))}
              title={entry.url}>{entry.title}</button> : <span>{entry.title}</span>}
            {entry.url && entry.title !== entry.url ? <span className="yb-web-source-note">{entry.url}</span> : null}
            <span className="yb-web-source-note">{entry.note}</span>
          </div>
          {entry.url ? <AnnotationCopy text={entry.url} label="复制来源链接" className="g2-tool-output-action" /> : null}
        </li>)}</ul>
      </section> : null;
    })}
    {loading ? <p role="status">正在读取已保存的回执…</p> : null}
    {error ? <div role="alert">{error}<Button variant="ghost" size="sm" onClick={() => setRetry(value=>value+1)}>重试读取</Button></div> : null}
  </div>;
}
function WebSourcesDisclosure({runId,calls}: {runId:string;calls:readonly WebSourceCall[]}) {
  const [open,setOpen] = useState(false);
  return <div className="yb-web-sources">
    <Button variant="secondary" size="sm" aria-expanded={open} onClick={()=>setOpen(value=>!value)}>
      <YunbaoIcon name="public" role="metadata" /> 网页来源 · {calls.length} 次调用
      <YunbaoIcon name={open ? 'expand_more' : 'chevron_right'} role="metadata" />
    </Button>
    {open ? <SourceDetails runId={runId} calls={calls} /> : null}
  </div>;
}
/** Kimi 2.2 BrowserSources disclosure, adapted to classic's explicit receipt reader. */
export function WebSources(props: {runId:string;calls:readonly WebSourceCall[]}) {
  if (!props.calls.length) return null;
  return <WebSourcesDisclosure key={JSON.stringify([props.runId,props.calls])} {...props} />;
}

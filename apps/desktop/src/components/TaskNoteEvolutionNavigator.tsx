import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { TaskNoteEvolution } from '@yunbao/workstation-shared-types';
import { Button } from './ui/Button';
import { Input } from './ui/Input';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { searchTaskNoteStages } from './taskNoteEvolutionReading';

/** A local locator over saved explanations; never searches messages, fetches or changes records. */
export function TaskNoteEvolutionNavigator({ evolution, visible, hasReturn, onNavigate, onBack, onOpen, onClose, status }: {
  evolution: TaskNoteEvolution; visible: boolean; hasReturn: boolean;
  onNavigate: (id: string) => void; onBack: () => void; onOpen: () => void; onClose: () => void; status: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(8);
  const queryRef = useRef<HTMLInputElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const matches = useMemo(() => searchTaskNoteStages(evolution, query), [evolution, query]);
  useEffect(() => { if (open) queryRef.current?.focus({ preventScroll: true }); }, [open]);
  const close = () => { setOpen(false); onClose(); toggleRef.current?.focus({ preventScroll: true }); };
  const navigate = (nodeId: string) => { setOpen(false); onNavigate(nodeId); };
  if (!visible && !hasReturn && !status) return null;
  return <div className="task-evolution-navigation" aria-label="脉络定位">
    <div className="task-evolution-navigation-actions">
      <Button ref={toggleRef} variant="ghost" size="sm" aria-expanded={open} aria-controls={id}
        onClick={() => { if (open) close(); else { onOpen(); setOpen(true); setQuery(''); setLimit(8); } }}>
        <YunbaoIcon name="search" role="metadata" />定位阶段</Button>
      {hasReturn ? <Button variant="ghost" size="sm" onClick={() => { setOpen(false); onBack(); }}>返回刚才</Button> : null}
      <Button variant="ghost" size="sm" title="定位已保存主线的末段，不开启实时跟随" onClick={() => navigate(evolution.mainline.at(-1)!)}>最近阶段</Button>
    </div>
    {open ? <div id={id} className="task-evolution-locator" onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Escape') { event.preventDefault(); close(); }
      if (event.key === 'Enter' && event.target === queryRef.current && matches[0]) { event.preventDefault(); navigate(matches[0].node.id); }
    }}>
      <Input ref={queryRef} size="sm" type="search" aria-label="查找阶段或支线" placeholder="阶段、关键变化或问题" value={query}
        onChange={event => { setQuery(event.target.value); setLimit(8); }} />
      <p className="task-record-meta">{query.trim() ? `${matches.length} 个匹配位置` : '按主线阶段定位'} · 仅搜索已保存记录</p>
      <ul>{matches.slice(0, limit).map(({ node, excerpt }) => <li key={node.id}><Button variant="ghost" size="sm" data-stage-result={node.id}
        onClick={() => navigate(node.id)}><span><strong>{node.title}</strong>{query.trim() && excerpt !== node.title ? <span className="task-record-meta">{excerpt}</span> : null}</span>
        <span className="task-record-meta">{node.kind === 'branch' ? '工作支线' : node.kind === 'turn' ? '关键变化 · 与主线的关系待确认' : node.kind === 'compaction' ? '上下文压缩' : '主线'}</span></Button></li>)}</ul>
      {!matches.length ? <p role="status" className="task-record-meta">没有匹配的已保存内容。未整理的消息不在这里搜索。</p> : null}
      {matches.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 8)}>更多匹配位置 · {matches.length - limit}</Button> : null}
    </div> : null}
    {status ? <p role="status" className="task-record-meta">{status}</p> : null}
  </div>;
}

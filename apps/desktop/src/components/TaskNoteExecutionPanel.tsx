import { memo, useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import type { TaskNoteSourceRef } from '@yunbao/workstation-shared-types';
import { Button } from './ui/Button';
import { YunbaoIcon, type YunbaoIconName } from './ui/YunbaoIcon';
import type { TaskNoteExecutionRound, TaskNoteExecutionState } from './taskNoteExecution';
import './taskNoteEvolution.css';

type SourceAction = (source: TaskNoteSourceRef, trigger: HTMLButtonElement) => void;
const states = { running: '执行中', awaiting: '等待确认', recorded: '', failed: '有步骤失败', cancelled: '有步骤已取消' };
const roles = { user: '用户指示', assistant: '助手内容', tool: '工具调用', change: '上下文变化', error: '错误' };
const roleIcons = { user: 'chat', assistant: 'edit_note', tool: 'construction', change: 'layers', error: 'warning' } as const satisfies Record<keyof typeof roles, YunbaoIconName>;

/** Facts only. The host owns subscription, visibility, following preference and source navigation. */
export const TaskNoteExecutionPanel = memo(function TaskNoteExecutionPanel({ execution, following, onFollow, onSource, branchNodeIds, selectedNodeId, onSelectRoundNode }: {
  execution: TaskNoteExecutionState; following: boolean; onFollow?: () => void; onSource?: SourceAction;
  branchNodeIds?: ReadonlySet<string>; selectedNodeId?: string | null; onSelectRoundNode?: (nodeId: string) => void;
}) {
  const latest = execution.rounds.find(round => round.id === execution.currentId) ?? execution.rounds.at(-1);
  const [readingId, setReadingId] = useState(latest?.id ?? null);
  useLayoutEffect(() => {
    if (following || readingId === null) setReadingId(latest?.id ?? null);
  }, [following, latest?.id, readingId]);
  const reading = (following ? latest : execution.rounds.find(round => round.id === readingId)) ?? latest;
  const [historyOpen, setHistoryOpen] = useState<boolean | null>(null);
  const historyId = useId();
  const [limit, setLimit] = useState(10);
  if (!reading) return execution.unattributedMessages
    ? <p className="task-record-meta">有 {execution.unattributedMessages} 条消息暂未对应到具体轮次。</p> : null;
  // A newer round must not replace an expanded round being read. Keep only
  // its identity, not a stale snapshot: results and failure states still update.
  const history = execution.rounds.filter(round => round.position < reading.position);
  const hasNewRound = reading.id !== latest?.id;
  const branchRounds = branchNodeIds?.size
    ? execution.rounds.filter(round => round.nodeIds.some(id => branchNodeIds.has(id))).length : 0;
  return <section className="task-execution" aria-label="实时执行近况">
    <div className="task-execution-heading"><div className="task-execution-heading-copy"><YunbaoIcon name="monitoring" />
      <strong>执行近况</strong><span className="task-record-meta">{execution.earlierMessages ? '已载入' : '已记录'} {execution.rounds.length} 轮</span>
      {execution.rounds.length > 1 ? <span className="task-execution-cells" role="group" aria-label="轮次分布">
        {execution.rounds.map(round => {
          const branchId = round.nodeIds.find(id => branchNodeIds?.has(id));
          const targetNodeId = branchId ?? round.nodeIds[0];
          const isBranch = Boolean(branchId);
          const isLatest = round.id === latest?.id;
          const isSelected = Boolean(selectedNodeId && round.nodeIds.includes(selectedNodeId));
          const tone = isLatest ? 'latest' : isBranch ? 'branch' : 'main';
          return onSelectRoundNode && targetNodeId
            ? <button key={round.id} type="button" className="task-execution-cell" data-tone={tone}
              data-selected={isSelected || undefined} title={`第 ${round.position} 轮：${round.title}`}
              aria-label={`跳至第 ${round.position} 轮`}
              onClick={() => onSelectRoundNode(targetNodeId)} />
            : <span key={round.id} className="task-execution-cell" data-tone={tone} data-selected={isSelected || undefined} aria-hidden="true" />;
        })}
      </span> : null}
      {branchRounds > 0 ? <span className="task-execution-branch-stat">支线 {branchRounds} 轮</span> : null}</div>
      <div className="task-execution-controls">
        {history.length ? <Button variant="ghost" size="sm" aria-expanded={Boolean(historyOpen)} aria-controls={historyId}
          onClick={() => setHistoryOpen(value => !value)}>{historyOpen ? '收起' : `查看前 ${history.length} 轮`}
          <YunbaoIcon name="expand_more" role="metadata" /></Button> : null}
        {onFollow ? <div className="task-execution-follow">{!following && hasNewRound ? <span className="task-record-meta">有新一轮</span> : null}
          <Button variant="ghost" size="sm" data-execution-follow aria-pressed={following} onClick={onFollow}><YunbaoIcon name={following ? 'pause' : 'arrow_downward'} />{following ? '暂停跟随' : '回到最新'}</Button></div> : null}
      </div></div>
    <div data-execution-current><ExecutionRound key={reading.id} round={reading} following={following} activityKey={execution.activityKey} onSource={onSource} /></div>
    {execution.unattributedMessages ? <div className="task-execution-footer">
      <p className="task-record-meta">另有 {execution.unattributedMessages} 条消息暂未对应到具体轮次。</p>
    </div> : null}
    {history.length ? <div id={historyId} className={`task-evolution-local${historyOpen ? ' is-open' : ''}`} aria-hidden={!historyOpen} inert={!historyOpen}>
      <div className="task-evolution-local-inner">{historyOpen !== null ? <div className="task-execution-history">
        <TaskNoteExecutionRounds rounds={history.slice(-limit)} onSource={onSource} />
        {history.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 20)}>查看更早回合 · 另 {history.length - limit} 个</Button> : null}
      </div> : null}</div>
    </div> : null}
  </section>;
});

export function TaskNoteExecutionRounds({ rounds, onSource }: { rounds: readonly TaskNoteExecutionRound[]; onSource?: SourceAction }) {
  return <div className="task-execution-rounds">{rounds.map(round => <ExecutionRound key={round.id} round={round} onSource={onSource} />)}</div>;
}

function ExecutionRound({ round, onSource, following = false, activityKey }: {
  round: TaskNoteExecutionRound; onSource?: SourceAction; following?: boolean; activityKey?: string;
}) {
  const [open, setOpen] = useState<boolean | null>(null);
  const detailId = useId();
  const heading = useRef<HTMLButtonElement>(null);
  const lastItem = useRef<HTMLLIElement>(null);
  // Remember the reading window by item identity. New facts must not slide a
  // paused reader forward; only explicit following uses the latest bounded page.
  const [window, setWindow] = useState<{ firstId: string | null; size: number }>({ firstId: null, size: 20 });
  const start = following ? Math.max(0, round.items.length - 20)
    : Math.max(0, round.items.findIndex(item => item.id === window.firstId));
  const visibleItems = round.items.slice(start, following ? undefined : start + window.size);
  const remaining = round.items.length - start - visibleItems.length;
  const firstId = visibleItems[0]?.id ?? null;
  const visibleCount = visibleItems.length;
  const scrollToLatest = useCallback(() => {
    if (following) (open && lastItem.current ? lastItem.current : heading.current)?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [following, open]);
  useLayoutEffect(() => {
    if (!following) return;
    setWindow({ firstId, size: visibleCount || 20 });
    scrollToLatest();
    // Structural changes only: streamed characters do not take control of reading.
  }, [following, activityKey, firstId, visibleCount, scrollToLatest]);
  return <div className="task-execution-round" data-execution-round={round.id} data-state={round.state}>
    <button ref={heading} type="button" className="task-execution-toggle" aria-expanded={Boolean(open)} aria-controls={detailId} onClick={() => setOpen(value => !value)}>
      <span className="task-execution-number" aria-hidden="true">{round.position}</span>
      <span className="task-execution-copy"><strong>{round.title}</strong>
        <span className="task-execution-round-meta">第 {round.position} 轮{states[round.state] && <span className="task-execution-state"> · {states[round.state]}</span>}{!open && round.titleExcessCharacters ? <span className="task-record-error"> · 超出 {round.titleExcessCharacters} 字</span> : null}</span></span>
      <YunbaoIcon name="chevron_right" role="metadata" className="task-execution-chevron" />
    </button>
    <div id={detailId} className={`task-evolution-local${open ? ' is-open' : ''}`} aria-hidden={!open} inert={!open}
      onTransitionEnd={event => { if (event.target === event.currentTarget) scrollToLatest(); }}>
      <div className="task-evolution-local-inner">{open !== null ? <div className="task-execution-body">
      <div className="task-execution-metrics">
      {round.requests !== null ? <span>模型请求 {round.requests} 次{round.incompleteRequests ? ` · ${round.incompleteRequests} 次结果未归档` : ''}</span> : null}
      {round.toolCalls > 0 && <span>工具调用 {round.toolCalls} 次</span>}
      {round.failedTools ? <span className="task-record-error">{round.failedTools} 次工具失败</span> : null}
      {round.executionSteps !== null && <span>执行 {round.executionSteps} 步</span>}</div>
      {start > 0 ? <Button variant="ghost" size="sm" onClick={() => {
        const earlier = Math.max(0, start - 20);
        setWindow({ firstId: round.items[earlier].id, size: start - earlier + visibleItems.length });
      }}>查看本回合更早内容 · {start} 项</Button> : null}
      {round.items.length ? <ul className="task-execution-items">{visibleItems.map((item, index) => <li key={item.id} ref={index === visibleItems.length - 1 ? lastItem : undefined} data-execution-item={item.id} data-state={item.lifecycle} data-role={item.role}>
        <YunbaoIcon name={roleIcons[item.role]} className="task-execution-item-icon" />
        <div className="task-execution-item-copy"><p>{item.text}</p><span className="task-record-meta">{roles[item.role]}
          {item.excessCharacters ? <span className="task-record-error"> · 超出 {item.excessCharacters} 字</span> : null}
          {item.role === 'tool' ? <> · <span className="task-execution-tool-state" data-state={item.lifecycle}>{item.lifecycle === 'failed' ? '失败' : item.lifecycle === 'cancelled' ? '已取消' : item.lifecycle === 'sealed' ? '已返回' : '进行中'}</span></> : null}</span></div>
        {onSource ? <Button variant="ghost" size="sm" className="task-execution-locate" onClick={event => onSource(item.source, event.currentTarget)} aria-label={`定位${roles[item.role]}：${item.text.slice(0, 24)}`}>定位聊天<YunbaoIcon name="open_in_new" role="metadata" /></Button> : null}</li>)}</ul>
        : <p className="task-record-meta">本轮暂无可查看的消息。</p>}
      {remaining > 0 ? <Button variant="ghost" size="sm" onClick={() => setWindow(value => ({ ...value, size: value.size + 20 }))}>继续查看本回合 · 另 {remaining} 项</Button> : null}
    </div> : null}</div></div>
  </div>;
}

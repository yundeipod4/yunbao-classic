import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { TaskNoteCapturedSource, TaskNoteDiagnostics, TaskNoteSourceRef, TaskNotesDocument, TaskNoteUpdateRequest } from '@yunbao/workstation-shared-types';
import { readTaskNoteDiagnostics } from '../services/taskNotesApi';
import { buildTaskNoteTrace, taskNoteSourceIdentity, taskTraceOverview, taskTraceSourceLabel, taskTraceToolStatus, taskTraceToolDuration, taskTraceCallComparisons, type TaskTracePosition } from './taskNoteTrace';
import { Button } from './ui/Button';
import { Input } from './ui/Input';
import { G2Select } from './ui/G2Select';
import { SegmentedControl } from './ui/SegmentedControl';
import { TaskNoteRequestDetails } from './TaskNoteRequestDetails';
import { TaskNoteSkillReadDetails } from './TaskNoteSkillReadDetails';
import { G2IconGlyph } from './ui/G2IconGlyph';

const filters = [{ id: 'key', label: '关键位置' }, { id: 'all', label: '全部位置' }] as const;
const recentRanges = (nativeTask: boolean) => [1, 10, 20, 100].map(count => ({ value: count, label: `最近 ${count} 条${nativeTask ? '公开来源' : '消息'}` }));
const counts = { completed: '完成', failed: '失败', cancelled: '取消', awaiting: '等待', running: '运行', rejected: '拒绝', unknown: '未知' } as const;
type SourceAction = (source: TaskNoteSourceRef, trigger: HTMLButtonElement) => void;
const excerpt = (source: TaskNoteCapturedSource) => source.text.slice(0, 240);
const nodeKinds = { user: { label: '用户发言', icon: 'user' }, execution: { label: '助手执行', icon: 'robot' }, context: { label: '上下文变化', icon: 'archive' } } as const;
const overviewLabels = { accent: '消息位置', error: '含失败调用', attention: '含等待处理调用', success: '所示调用已完成，非任务验收', neutral: '存在未完成或未知信息' } as const;
const overviewLegend = { accent: '消息位置', error: '含失败', attention: '等待处理', success: '调用完成', neutral: '未完成／未知' } as const;

export function TraceRecordLinks({ links, document, onSource }: {
  links: TaskTracePosition['recordLinks']; document: TaskNotesDocument; onSource: SourceAction;
}) {
  const [visited, setVisited] = useState(false);
  const [limit, setLimit] = useState(20);
  const groups = useMemo(() => {
    const grouped = new Map<string, typeof links>();
    for (const link of links.slice(0, limit)) grouped.set(link.entry.id, [...(grouped.get(link.entry.id) ?? []), link]);
    return [...grouped.values()];
  }, [links, limit]);
  return <details onToggle={event => { if (event.currentTarget.open) setVisited(true); }}>
    <summary>记录关联 · {links.length}</summary>
    {visited ? <div className="task-record-entry__detail">
      <p className="task-record-meta">按原引用关联，不表示因果；以下是记录判断，不改写此处的执行结果。</p>
      {groups.map(group => <section key={group[0].entry.id}>
        <strong>{group[0].entry.title}</strong>
        {group.map(link => <div key={link.id} className="task-record-statement">
          <p className="task-record-meta">{link.label} · {{ source: '引用原来源', inference: '归纳推断，需核对', manual: '人工观察' }[link.statement.basis]}</p>
          <p>{link.statement.text.slice(0, 240)}{link.statement.text.length > 240 ? '…' : ''}</p>
        </div>)}
        <Button variant="ghost" size="sm" onClick={event => onSource({ key: { kind: 'entry', run_id: document.run_id, document_id: document.id, entry_id: group[0].entry.id }, excerpt: group[0].entry.title }, event.currentTarget)}>查看完整事项与依据</Button>
      </section>)}
      {links.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 20)}>再显示 20 条关联</Button> : null}
    </div> : null}
  </details>;
}

function SourceList({ sources, onSource, onObserveSource, observeDisabled, onReuseSource }: {
  sources: TaskNoteCapturedSource[]; onSource: SourceAction;
  onObserveSource?: (source: TaskNoteSourceRef) => void; observeDisabled?: boolean;
  onReuseSource?: (source: TaskNoteCapturedSource) => void;
}) {
  const [limit, setLimit] = useState(20);
  return <div className="task-trace-sources">
    {sources.slice(0, limit).map(source => <div key={taskNoteSourceIdentity(source.key)} className="task-trace-source">
      <div className="task-record-actions"><strong>{taskTraceSourceLabel(source)}</strong>
        <span className={taskTraceToolStatus(source) === '失败' ? 'task-record-error' : 'task-record-meta'}>{taskTraceToolStatus(source)}</span>
        {taskTraceToolDuration(source) ? <span className="task-record-meta">{taskTraceToolDuration(source)}</span> : null}
        <Button variant="ghost" size="sm" onClick={event => onSource({ key: source.key, excerpt: excerpt(source) }, event.currentTarget)}>查看来源</Button>
        {onObserveSource ? <Button variant="ghost" size="sm" disabled={observeDisabled} onClick={() => onObserveSource({ key: source.key, excerpt: excerpt(source) })}>记为观察</Button> : null}
        {onReuseSource ? <Button variant="ghost" size="sm" disabled={!source.text.trim()} title={!source.text.trim() ? '未保留正文，可先查看来源元数据' : undefined} onClick={() => onReuseSource(source)}>使用这份来源</Button> : null}
      </div>
      <p className="task-trace-excerpt">{excerpt(source) || '未保留正文；可核对来源元数据。'}</p>
      {source.data.modelRequests ? <TaskNoteRequestDetails measured={source.data.modelRequests} /> : null}
      <TaskNoteSkillReadDetails source={source} />
      {source.text.length > 240 ? <span className="task-record-meta">摘录，展开来源查看保留内容。</span> : null}
      {source.limitations.map(item => <p className="task-record-meta" key={item}>{item}</p>)}
    </div>)}
    {sources.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 20)}>再显示 20 个来源</Button> : null}
  </div>;
}

function CallComparison({ group, renderSources }: {
  group: ReturnType<typeof taskTraceCallComparisons>[number];
  renderSources: (sources: TaskNoteCapturedSource[]) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(20);
  return <details className="task-trace-comparison" data-task-call-comparison={group.tool}
    onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary><strong>{group.tool}</strong><span className="task-record-meta">{group.calls.length} 次调用 · {group.variants.length} 组已知参数{group.unknown.length ? ` · ${group.unknown.length} 次参数缺失` : ''}</span></summary>
    {expanded ? <>
      {group.variants.slice(0, limit).map(variant => <section key={variant.parameters}>
        <h4>参数组合 {group.variants.indexOf(variant) + 1} · {variant.sources.length} 次调用</h4>
        <pre>{variant.parameters}</pre>
        {renderSources(variant.sources)}
      </section>)}
      {group.variants.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 20)}>再显示 20 组参数</Button> : null}
      {group.unknown.length ? <section><h4>参数未保留，不能判断是否相同</h4>{renderSources(group.unknown)}</section> : null}
    </> : null}
  </details>;
}

function CallComparisons({ groups, renderSources }: {
  groups: ReturnType<typeof taskTraceCallComparisons>;
  renderSources: (sources: TaskNoteCapturedSource[]) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(20);
  return <details onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>调用参数核查 · {groups.length} 组</summary>
    {expanded ? <>
      <p className="task-record-meta">仅比较本次保留、带真实回合身份的同名工具调用；披露块不重复计入，未保留身份的旧来源不参与比较。分组不是耗时或全任务统计。</p>
      <p className="task-record-meta">相同参数不等于浪费：轮询、文件修改后重读可能合理；参数组合可核对翻页或换方法，但不证明外部条件相同。不把后续成功视为原失败已恢复。</p>
      {groups.length ? groups.slice(0, limit).map(group => <CallComparison key={group.id} group={group} renderSources={renderSources} />) : <p className="task-record-meta">本次范围没有可比较的多次调用，不代表不存在重复。</p>}
      {groups.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 20)}>再显示 20 组工具</Button> : null}
    </> : null}
  </details>;
}

/** Explicit bounded query in the original right panel; no live subscription. */
export const TaskNoteTracePanel = memo(function TaskNoteTracePanel({ runId, active, nativeTask = false, document, onSource, onObserveSource, observationPending, observeDisabled, onReuseSource }: {
  runId: string; active: boolean; document: TaskNotesDocument | null; onSource: SourceAction;
  onObserveSource?: (source: TaskNoteSourceRef) => void; observationPending?: boolean; observeDisabled?: boolean;
  onReuseSource?: (source: TaskNoteCapturedSource, capturedAt: string) => void;
  nativeTask?: boolean;
}) {
  const [diagnostic, setDiagnostic] = useState<TaskNoteDiagnostics | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [request, setRequest] = useState<{ revision: number; range: TaskNoteUpdateRequest['range']; recentMessages?: number }>({ revision: 0, range: null });
  const settled = useRef<{ runId: string; revision: number } | null>(null);
  const [firstId, setFirstId] = useState('');
  const [lastId, setLastId] = useState('');
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'key' | 'all'>('key');
  const [selected, setSelected] = useState<string | null>(null);
  const [limit, setLimit] = useState(20);
  const root = useRef<HTMLElement>(null);
  const focusPosition = useRef(false);
  const current = diagnostic?.run_id === runId ? diagnostic : null;
  const trace = useMemo(() => current ? buildTaskNoteTrace(current, document) : null, [current, document]);
  const comparisons = useMemo(() => current ? taskTraceCallComparisons(current.sources) : [], [current]);
  const overview = useMemo(() => taskTraceOverview(trace?.positions ?? []), [trace]);
  const visible = useMemo(() => trace?.positions.filter(position => filter === 'all' || position.notable) ?? [], [trace, filter]);
  const selectedIndex = trace?.positions.findIndex(position => position.id === selected) ?? -1;

  useEffect(() => {
    if (!active || (settled.current?.runId === runId && settled.current.revision === request.revision)) return;
    const controller = new AbortController();
    setLoading(true); setError(null);
    void readTaskNoteDiagnostics(runId, request.range, controller.signal, request.recentMessages).then(result => {
      if (controller.signal.aborted) return;
      settled.current = { runId, revision: request.revision };
      setDiagnostic(result); setLoading(false);
    }).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      settled.current = { runId, revision: request.revision };
      setError(failure instanceof Error ? failure.message : String(failure)); setLoading(false);
    });
    return () => controller.abort();
  }, [active, request, runId]);

  const select = (id: string) => {
    const index = trace?.positions.findIndex(position => position.id === id) ?? -1;
    setFilter('all'); setLimit(value => Math.max(value, Math.ceil((index + 1) / 20) * 20));
    setSelected(id); focusPosition.current = true;
  };
  useLayoutEffect(() => {
    if (!active || !focusPosition.current) return;
    focusPosition.current = false;
    const button = root.current?.querySelector<HTMLButtonElement>('[data-trace-selected="true"]');
    button?.focus({ preventScroll: true });
    const scroller = root.current?.closest('.task-record-view-body');
    if (!button || !scroller) return;
    const box = button.getBoundingClientRect(), viewport = scroller.getBoundingClientRect();
    if (box.top < viewport.top || box.bottom > viewport.bottom) scroller.scrollTop += box.top - viewport.top - 12;
  }, [selected, limit, filter, active]);

  const rangeControls = nativeTask ? null : <details className="task-trace-range"><summary>限定消息范围</summary>
      <form onSubmit={event => {
        event.preventDefault();
        if (Boolean(firstId.trim()) !== Boolean(lastId.trim())) { setRangeError('请同时填写起止消息 ID，或同时留空。'); return; }
        setRangeError(null);
        setRequest(value => ({ revision: value.revision + 1, range: firstId.trim() ? { first_message_id: firstId.trim(), last_message_id: lastId.trim() } : null }));
      }}>
        <label>起始消息 ID<Input size="sm" value={firstId} onChange={event => setFirstId(event.target.value)} /></label>
        <label>结束消息 ID<Input size="sm" value={lastId} onChange={event => setLastId(event.target.value)} /></label>
        <p className="task-record-meta">使用原来源中的消息 ID；留空恢复默认最近 100 条。也可使用上方快捷范围，不会裁去单条证据。</p>
        {rangeError ? <p role="alert" className="task-record-error">{rangeError}</p> : null}
        <Button variant="secondary" size="sm" type="submit" disabled={loading}>读取此范围</Button>
      </form>
    </details>;
  return <section ref={root} className="task-record-reader task-trace-reader" aria-label="任务轨迹">
    <div className="task-record-actions"><h3>轨迹图</h3>
      <Button variant="ghost" size="sm" disabled={loading} onClick={() => setRequest(value => ({ ...value, revision: value.revision + 1 }))}>刷新轨迹</Button></div>
    <p className={current && !loading ? 'sr-only' : 'task-record-meta'} role="status">{loading ? '正在读取有界来源…' : current ? '本次读取已完成' : '尚无读取结果。'}</p>
    {error ? <p role="alert" className="task-record-error">{error}{current ? ' 以下保留上次结果，未刷新成功。' : ''}</p> : null}
    <div className="task-record-actions" role="group" aria-label="最近消息范围">
      <G2Select ariaLabel={nativeTask ? '读取最近公开来源范围' : '读取最近消息范围'} size="sm" options={recentRanges(nativeTask)} value={request.range ? '' : request.recentMessages ?? 100}
        placeholder="选择最近消息范围" disabled={loading} onChange={count => {
        setRangeError(null);
        setRequest(value => ({ revision: value.revision + 1, range: null, recentMessages: Number(count) }));
      }} />
    </div>
    {!current ? rangeControls : null}
    {current && trace ? <>
      <p className="task-record-meta">{current.source_range.coverage === 'partial' ? '覆盖不完整' : '本次保留范围'} · {trace.positions.length} 个{nativeTask ? '公开来源' : '消息'}位置</p>
      {overview.length ? <svg className="task-trace-overview" role="group" aria-label="消息位置概览">
        <line x1="0" y1="16" x2="100%" y2="16" className="task-trace-overview-track" />
        {overview.map((bin, index) => <g key={bin.id} role="button" tabIndex={0} aria-label={`查看消息位置 ${bin.first + 1} 至 ${bin.last + 1} · ${overviewLabels[bin.tone]}`}
          onClick={() => select(bin.id)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(bin.id); } }}
          aria-pressed={selectedIndex >= bin.first && selectedIndex <= bin.last}
          data-trace-kind={bin.kind} data-tone={bin.tone} className={selectedIndex >= bin.first && selectedIndex <= bin.last ? 'is-selected' : ''}>
          <title>{overviewLabels[bin.tone]}</title>
          <rect x={`${index * 100 / overview.length}%`} y="0" width={`${100 / overview.length}%`} height="32" fill="transparent" />
          {selectedIndex >= bin.first && selectedIndex <= bin.last ? <circle cx={`${(index + .5) * 100 / overview.length}%`} cy="16" r="11" className="task-trace-selection-halo" /> : null}
          <rect x={`${(index + .5) * 100 / overview.length}%`} transform="translate(-4 0)" y={bin.notable ? 9 : 13} width="8" height={bin.notable ? 14 : 6} rx="2" className="task-trace-mark" />
          {selectedIndex >= bin.first && selectedIndex <= bin.last ? <rect x={`${(index + .5) * 100 / overview.length}%`} transform="translate(-5 0)" y="28" width="10" height="2" rx="1" className="task-trace-locator" /> : null}
        </g>)}
      </svg> : <p className="task-record-empty">本次范围没有可定位的消息；不补造轨迹。</p>}
      {overview.length ? <div className="task-trace-legend" role="group" aria-label="概览颜色含义">{(Object.keys(overviewLegend) as Array<keyof typeof overviewLegend>).filter(tone => overview.some(bin => bin.tone === tone)).map(tone => <span key={tone} data-tone={tone}><i aria-hidden="true" />{overviewLegend[tone]}</span>)}</div> : null}
      <SegmentedControl options={filters} value={filter} onChange={value => { setFilter(value); setLimit(20); }} ariaLabel="轨迹位置筛选" size="sm" />
      {visible.length === 0 && trace.positions.length > 0 ? <p className="task-record-meta">此范围无上述关键位置，可查看全部位置；这不代表任务没有问题。</p> : null}
      {selected && !trace.positions.some(position => position.id === selected) ? <p className="task-record-meta">原选中来源不在本次范围，未改选其他消息。</p> : null}
      <p className="task-record-meta">{nativeTask ? '按原执行分组读取，组内位置不表示事件先后' : filter === 'key' ? '虚线省略非关键位置' : '连线仅表示先后'} · 点击展开</p>
      <ol className={`task-trace-positions task-trace-path ${filter === 'key' ? 'is-filtered' : ''}`} aria-label="消息顺序轨迹图">
        {visible.slice(0, limit).map(position => <li key={position.id} data-task-trace-position={position.id} data-trace-kind={position.kind}>
          <button type="button" className="task-trace-position" aria-expanded={selected === position.id} data-trace-selected={selected === position.id}
            onClick={() => setSelected(value => value === position.id ? null : position.id)}>
            <span className="task-trace-node-marker" aria-hidden="true"><G2IconGlyph name={nodeKinds[position.kind].icon} size={16} /></span>
            <span className="task-trace-node-meta"><span>{taskTraceSourceLabel(position.source)}</span><span>#{trace.positions.indexOf(position) + 1}</span><G2IconGlyph name={selected === position.id ? 'chevron-down' : 'chevron-right'} size={14} /></span>
            <span className="sr-only">{position.source.key.kind === 'message' ? position.source.key.message_id : ''}</span>
            {position.source.data.source_location === 'compaction_archive' ? <span className="task-record-meta">压缩归档</span> : null}
            <strong className="task-trace-position-excerpt">{position.preview || '查看保留依据'}</strong>
            {position.signals.length ? <span className="task-trace-signals">{position.signals.map(signal => <span key={signal.label} data-tone={signal.tone}>{signal.tone !== 'neutral' ? <G2IconGlyph name={signal.tone === 'success' ? 'circle-check' : signal.tone === 'attention' ? 'hourglass' : 'warning'} size={12} /> : null}{signal.label}</span>)}</span> : null}
          </button>
          {selected === position.id ? <div className="task-trace-local" aria-label="局部来源">
            <p className="task-record-meta">观察到的原始内容；相邻不代表因果，助手声明不等于结果已核验。</p>
            {document && position.recordLinks.length ? <TraceRecordLinks key={position.id} links={position.recordLinks} document={document} onSource={onSource} /> : null}
            {observationPending ? <p className="task-record-meta">已有来源附入观察草稿，请返回任务记录保存或移除该来源后再选。</p> : null}
            <SourceList sources={[position.source, ...position.sources]} onSource={onSource} onObserveSource={onObserveSource} observeDisabled={observationPending || observeDisabled} onReuseSource={onReuseSource ? source => onReuseSource(source, current.source_range.captured_at) : undefined} />
            <div className="task-record-actions">{[-1, 1].map(offset => {
              const neighbor = trace.positions[trace.positions.indexOf(position) + offset];
              return neighbor ? <Button key={offset} variant="ghost" size="sm" onClick={() => select(neighbor.id)}>{offset < 0 ? '前一个位置' : '后一个位置'}</Button> : null;
            })}</div>
          </div> : null}
        </li>)}
      </ol>
      {visible.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 20)}>再显示 20 个位置</Button> : null}
      <details><summary>范围与口径{current.source_range.limitations.length ? ` · ${current.source_range.limitations.length} 项限制` : ''}</summary>
        <p className="task-record-meta">来源截至 {current.source_range.captured_at}<br />
          {nativeTask ? '范围：根调用公开消息、真实用户请求和人工回应' : <>消息范围：{current.source_range.first_message_id ?? '无'} → {current.source_range.last_message_id ?? '无'}</>}<br />
          仅覆盖本次读取，不自动追踪新消息，不是完整任务。</p>
        <ul className="task-record-source-limitations">{current.source_range.limitations.map(text => <li key={text}>{text}</li>)}</ul>
        <p className="task-record-meta">{nativeTask ? '概览按原执行的公开来源分组，不是时间轴。' : '概览按消息顺序，不是耗时轴。'}关键位置包含用户原话、压缩、失败／未知工具及已有事项关联，不自动判断纠偏或认可。工具状态不代表任务验收。</p>
      </details>
      {rangeControls}
      <details><summary>工具统计 · {trace.toolStatistics.total} 次调用</summary>
        <p className="task-record-meta">后端按真实调用身份计数，不按来源块数。只统计本次范围。</p>
        <dl className="task-trace-counts">{Object.entries(counts).map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{trace.toolStatistics[key as keyof typeof counts]}</dd></div>)}</dl>
        <p>失败率：{trace.toolStatistics.failure_rate === null ? '不可计算（无明确成功／失败终态）' : `${(trace.toolStatistics.failure_rate * 100).toFixed(1)}%`}</p>
        <p className="task-record-meta">分母 = 完成 + 失败。取消、拒绝、等待、未知另列；调用完成不代表验收通过，后续无关成功不核销原失败。</p>
      </details>
      <CallComparisons groups={comparisons} renderSources={sources => <SourceList sources={sources} onSource={onSource} onObserveSource={onObserveSource}
        observeDisabled={observationPending || observeDisabled} onReuseSource={onReuseSource ? source => onReuseSource(source, current.source_range.captured_at) : undefined} />} />
      <details><summary>Skill 使用 · 仅显式来源</summary>
        <p className="task-record-meta">选择、读取和正确遵循是三件事；Shell／外部 CLI 未提供记录时不可推断覆盖。</p>
        {trace.skills.length ? <SourceList sources={trace.skills} onSource={onSource} onReuseSource={onReuseSource ? source => onReuseSource(source, current.source_range.captured_at) : undefined} /> : <p className="task-record-meta">未捕获显式 Skill 来源，不等于没有使用。</p>}
      </details>
      <details><summary>上下文与耗时 · {current.availability.tool_duration === 'partial' || current.availability.request_usage === 'partial' ? '部分调用有实测' : '用量与耗时覆盖说明'}</summary>
        {current.sources.some(source => source.data.modelRequests?.cliTurns?.length) ? <p className="task-record-meta">部分来源保留 CLI 回合报告，可在对应位置展开；它不提供内部请求计量，也不表示当前上下文大小。</p> : null}
        <p className="task-record-meta">{current?.availability.tool_duration === 'partial' ? '有计量的工具来源显示实际调用耗时，不含审批等待；后台工具只计启动调用，不代表后台任务耗时。其余调用仍未知，不据此计算整段任务耗时。' : '本次来源未保留工具调用计量，不能还原耗时曲线。'}{current.availability.request_usage === 'partial' ? '部分模型请求有实测用量，可在对应消息局部来源展开；不是全任务统计。' : '本次范围未保留请求实测用量；已有传输记录仍可在局部来源核对。'}{current.availability.context_composition === 'partial' ? '部分请求保留发送前文字分类估算，可展开查看；尚未细分材料来源及多模态用量。' : '上下文组成尚缺采集。'}公开压缩前后数值是估算，不是请求实测。</p>
      </details>
      {trace.unplaced.length ? <details><summary>未定位到消息的来源（{trace.unplaced.length}）</summary>
        <p className="task-record-meta">保留真实调用／交互身份；未封存或关联不足时不猜测消息位置、顺序与耗时。</p>
        <SourceList sources={trace.unplaced} onSource={onSource} onObserveSource={onObserveSource} observeDisabled={observationPending || observeDisabled} onReuseSource={onReuseSource ? source => onReuseSource(source, current.source_range.captured_at) : undefined} />
      </details> : null}
      <p className="task-record-meta">记为观察只附入原草稿，确认保存后才写入；使用来源先预览固定内容，再选择侧聊、附到对话或收藏。不要求先整理记录，点图不发送或执行。</p>
    </> : null}
  </section>;
});

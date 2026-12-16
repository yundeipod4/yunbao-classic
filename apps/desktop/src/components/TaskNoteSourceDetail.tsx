import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TaskNoteCapturedSource, TaskNoteDocumentRead, TaskNoteEntry, TaskNoteExperience, TaskNoteMaterial, TaskNoteSourceRef } from '@yunbao/workstation-shared-types';
import { readTaskNoteCollectionSource, readTaskNoteSource } from '../services/taskNotesApi';
import { ChatCodeBlock, renderChatMarkdown } from './chatContentRender';
import { Button } from './ui/Button';
import { EntryDetails, Source } from './TaskNotesPanel';
import { TaskNoteRequestDetails } from './TaskNoteRequestDetails';
import { TaskNoteSkillReadDetails } from './TaskNoteSkillReadDetails';
import { TaskRecordAnnotations } from './TaskRecordAnnotations';
import { matchingRelationContext, type TaskNoteRelationContext } from './taskNoteRelations';
import { normalizeBackgroundJob, normalizeDiffSummary, normalizeSubtaskCards, normalizeTodoItems, normalizeVerificationReport } from '../services/structuredStateNormalization';
import { VerificationReportCardView } from './VerificationReportCardView';
import { translateText, useOptionalLanguage } from './LanguageContext';
import { TodoCard, todoCountLabel } from './chat/TodoCard';
import { DiffSummaryDetailPanel } from './chat/DiffSummaryDetailPanel';
import { diffSummaryTarget } from './chat/toolDiffDetail';
import { taskNoteSourceIdentity } from './taskNoteTrace';
import { parseToolStepDetail } from '../services/toolSemantics';
import { backgroundJobRow, TasksPane } from './chat/TasksPane';
import { SubagentGrid } from './chat/SubagentGrid';
import { AgentDetailPanel } from './chat/AgentDetailPanel';

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function retainedVerification(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const report = value as Record<string, unknown>;
  // Historical evidence must not inherit the live adapter's fallback statuses.
  if (typeof report.title !== 'string' || typeof report.conclusion !== 'string' || !['passed', 'failed'].includes(report.conclusion)
    || !Array.isArray(report.steps) || !report.steps.every(value => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      const step = value as Record<string, unknown>;
      return typeof step.name === 'string' && step.name.trim() !== ''
        && typeof step.status === 'string' && ['passed', 'failed', 'skipped'].includes(step.status);
    })) return undefined;
  return normalizeVerificationReport(value);
}

function retainedTodos(value: unknown) {
  if (!Array.isArray(value) || !value.every(value => {
    const item = object(value);
    return item && typeof item.content === 'string' && item.content.trim()
      && typeof item.status === 'string' && ['pending', 'in_progress', 'completed'].includes(item.status);
  })) return undefined;
  return normalizeTodoItems(value);
}

function retainedDiff(value: unknown) {
  const summary = object(value);
  if (!summary || typeof summary.title !== 'string' || !Array.isArray(summary.files) || !summary.files.every(value => {
    const file = object(value);
    return file && typeof file.path === 'string' && file.path.trim()
      && typeof file.status === 'string' && ['A', 'M', 'D'].includes(file.status)
      && (file.patch === undefined || typeof file.patch === 'string')
      && (file.diffs === undefined || (Array.isArray(file.diffs) && file.diffs.every(value => {
        const line = object(value);
        return line && typeof line.text === 'string' && typeof line.lineNum === 'number'
          && typeof line.type === 'string' && ['addition', 'deletion', 'normal'].includes(line.type);
      })));
  })) return undefined;
  return normalizeDiffSummary(value);
}

function retainedBackgroundJob(value: unknown) {
  const job = object(value);
  if (!job || typeof job.id !== 'string' || !job.id.trim() || typeof job.command !== 'string' || !job.command.trim()
    || typeof job.status !== 'string' || !['running', 'done', 'failed', 'killed', 'lost'].includes(job.status)
    || (job.started_at !== undefined && (typeof job.started_at !== 'number' || !Number.isFinite(job.started_at)))
    || (job.finished_at != null && (typeof job.finished_at !== 'number' || !Number.isFinite(job.finished_at)))) return undefined;
  return normalizeBackgroundJob(value);
}

function retainedSubtasks(value: unknown) {
  if (!Array.isArray(value) || !value.every(value => {
    const card = object(value);
    return card && typeof card.id === 'string' && card.id.trim() && typeof card.title === 'string' && card.title.trim()
      && ['explore', 'implement'].includes(card.type as string) && ['running', 'done', 'failed'].includes(card.status as string)
      && (card.toolSteps === undefined || (Array.isArray(card.toolSteps) && card.toolSteps.every(value => {
        const step = object(value);
        return step && typeof step.name === 'string' && step.name.trim() && typeof step.status === 'string' && step.status.trim();
      })));
  }) || new Set(value.map(card => card.id)).size !== value.length) return undefined;
  return normalizeSubtaskCards(value);
}

const scopeLabels: Record<string, string> = {
  run_id: '任务', message_id: '消息', block_id: '块', turn_id: '回合',
  tool_id: '工具', interaction_id: '交互',
  annotation_id: '评论', document_id: '记录', entry_id: '事项', artifact_id: '藏品', content_id: '内容',
};

/** On-demand public evidence in the original reader, never executable Runtime state. */
export function TaskNoteSourceDetail({ runId, artifactId, source, active, readOnly = false, onDiscuss, onQuote, onBack, onOpenPath, onReadSource, relationContext, backLabel = '返回任务记录' }: ({ runId: string; artifactId?: never } | { artifactId: string; runId?: never }) & {
  source: TaskNoteSourceRef; active: boolean;
  readOnly?: boolean; onDiscuss?: (material: TaskNoteMaterial) => void; onQuote?: (material: TaskNoteMaterial) => void;
  onBack: () => void; onOpenPath?: (path: string, line?: number) => void; backLabel?: string;
  relationContext?: TaskNoteRelationContext;
  onReadSource?: (source: TaskNoteSourceRef, trigger: HTMLButtonElement) => void;
}) {
  const [captured, setCaptured] = useState<TaskNoteCapturedSource | null>(null);
  const [capturedAt, setCapturedAt] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [rawVisited, setRawVisited] = useState(false);
  const [rawOpen, setRawOpen] = useState(false);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const language = useOptionalLanguage();
  const { report, todos, diff, job, agents } = useMemo(() => {
    const block = captured?.key.kind === 'block' ? captured.data : undefined;
    const tool = captured?.key.kind === 'tool' ? captured.data : block?.kind === 'tool' ? object(block.tool) : undefined;
    // Match the existing Edit detail boundary: failed writes expose raw failure
    // evidence, not a file-diff presentation that could imply an applied edit.
    const failed = tool?.status === 'failed' || parseToolStepDetail(tool?.detail).isError;
    const file = failed ? undefined : object(tool?.fileDiff);
    const summary = retainedDiff(block?.kind === 'diff' ? block.payload
      : tool?.diffSummary ?? (file ? { title: translateText('Changes', language?.language ?? 'zh'), files: [file] } : undefined));
    return {
      report: retainedVerification(block?.kind === 'verification' ? block.payload : tool?.verificationReport),
      // Tool arguments are a request, not proof that a Todo update was applied.
      todos: block?.kind === 'todo-receipt' ? retainedTodos(block.payload) : undefined,
      diff: summary && captured ? diffSummaryTarget(taskNoteSourceIdentity(captured.key), summary) : undefined,
      job: block?.kind === 'background-job' ? retainedBackgroundJob(block.payload) : undefined,
      agents: block?.kind === 'subtask' ? retainedSubtasks(block.payload) : undefined,
    };
  }, [captured, language?.language]);
  const hasCard = Boolean(report || todos || diff || job || agents);
  const selectedAgent = agents?.find(card => card.id === selectedAgentId);
  // Plain text has already been read. If a refresh gains a structured card,
  // keep that same raw subtree open instead of remounting its comment draft.
  useLayoutEffect(() => {
    if (captured && !hasCard) { setRawVisited(true); setRawOpen(true); }
  }, [captured, hasCard]);
  const t = (key: string) => translateText(key, language?.language ?? 'zh');
  const origin = captured?.data.origin as TaskNoteExperience['context'] | undefined;
  const documentRead = captured?.key.kind === 'file' ? captured.data.document_read as TaskNoteDocumentRead : undefined;
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { if (active) heading.current?.focus({ preventScroll: true }); }, [active]);
  useEffect(() => {
    if (!active) return;
    const request = new AbortController();
    setLoading(true); setError(null);
    const reading = artifactId !== undefined
      ? readTaskNoteCollectionSource(artifactId, source.key, request.signal)
      : readTaskNoteSource(runId, source.key, request.signal);
    void reading.then((result) => {
      if (!request.signal.aborted) { setCaptured(result); setCapturedAt(new Date().toISOString()); setLoading(false); }
    }).catch((failure: unknown) => {
      if (!request.signal.aborted) {
        setLoading(false); setError(failure instanceof Error ? failure.message : String(failure));
      }
    });
    return () => request.abort();
  }, [active, runId, artifactId, source.key, retry]);
  const renderRetainedText = () => {
    const text = captured?.text ? captured.key.kind === 'message'
      ? renderChatMarkdown(captured.text, { onOpenPath }) : <ChatCodeBlock lang="text" code={captured.text} />
      : <p className="task-record-meta">此来源未保留可阅读正文。</p>;
    return captured && runId !== undefined && (captured.key.kind === 'message'
      || captured.key.kind === 'block' || captured.key.kind === 'tool' || captured.key.kind === 'interaction') ? <TaskRecordAnnotations
      source={{ sourceType: 'trace', runId, traceSource: captured.key, capturedAt }}
      active={active && (!hasCard || rawOpen)} readOnly={readOnly || loading || Boolean(error) || !captured.text} onDiscuss={onDiscuss} onQuote={onQuote}>
      {text}
    </TaskRecordAnnotations> : text;
  };
  return <section className="task-record-source-detail" aria-labelledby="task-record-source-heading">
    <div className="task-record-source-toolbar">
      <Button variant="ghost" size="sm" onClick={onBack}>{backLabel}</Button>
      <h3 id="task-record-source-heading" ref={heading} tabIndex={-1}>来源证据</h3>
    </div>
    <div className="task-record-source-content">
      <p className="task-record-meta" role="status">{loading ? '正在读取保留来源…' : captured
        ? ({ compaction_archive: '压缩归档 · 只读证据', task_record: '关联事项 · 当前保留版本',
          artifact: '博物馆 · 固定选材', annotation: '评论 · 当前保留内容', document_read: '检查时的文档 · 固定选材' }[captured.data.source_location as string] ?? '当前保留来源 · 只读证据')
        : '来源读取未完成'}</p>
      <p className="task-record-meta">这里是读取时保留的证据，不是当前执行状态；不会重跑工具或恢复到主消息流。</p>
      {source.key.kind !== 'file' ? <dl className="task-record-source-scope">{Object.entries(source.key).filter(([key]) => key !== 'kind').map(([key, value]) =>
        <div key={key}><dt>{scopeLabels[key] ?? key}</dt><dd>{value}</dd></div>)}</dl>
        : <p className="task-record-meta">{source.key.path}</p>}
      {error ? <div><p className="task-record-error" role="alert">{error}</p>
        {captured ? <p className="task-record-meta">以下仍为上次读取结果，本次未刷新成功。</p> : null}
        <Button variant="secondary" size="sm" onClick={() => setRetry((value) => value + 1)}>重试读取</Button>
      </div> : null}
      {captured ? <>
        {captured.data.modelRequests ? <TaskNoteRequestDetails measured={captured.data.modelRequests} /> : null}
        <TaskNoteSkillReadDetails source={captured} />
        {captured.limitations.length ? <ul className="task-record-source-limitations">{captured.limitations.map((limitation) => <li key={limitation}>{limitation}</li>)}</ul> : null}
        {onOpenPath && (captured.key.kind === 'message' || captured.key.kind === 'entry') ? <p className="task-record-meta">文件链接仅打开当前文件，不是归档时的文件版本。</p> : null}
        {documentRead ? <div className="task-record-statement">
          <h4>{documentRead.title}</h4>
          <p className="task-record-meta">{documentRead.status === 'read' ? '读取于' : '尝试读取于'} {new Date(documentRead.captured_at).toLocaleString()} · {documentRead.total_lines === null ? '未读到原文' : `原文件 ${documentRead.total_lines} 行`}</p>
          {documentRead.segments.map(segment => <div key={segment.first_line}>
            <p className="task-record-meta">第 {segment.first_line}–{segment.last_line} 行</p>
            {renderChatMarkdown(segment.text)}
          </div>)}
          {!documentRead.segments.length ? <p className="task-record-meta">{documentRead.status === 'read' && documentRead.total_lines === 0 ? '读取时文档为空。' : '未选入可核对正文，不能判断约定是否一致。'}</p> : null}
        </div> : captured.key.kind === 'annotation' ? <div className="task-record-statement">
          <h4>原引用</h4><blockquote>{captured.data.quote as string}</blockquote>
          <h4>评论</h4><p className="task-record-source-comment">{captured.data.comment as string}</p>
          <p className="task-record-meta">{captured.data.status === 'resolved' ? '评论已标记处理，不等于结果已核验' : '评论待处理'}</p>
        </div> : captured.key.kind === 'entry' || captured.key.kind === 'artifact' ? <>
          {captured.key.kind === 'entry' ? <p className="task-record-meta">当前记录修订 {captured.data.revision as number}</p> : <>
            <h4>{captured.data.title as string}</h4>
            {origin ? <p className="task-record-meta">{origin.kind === 'live' ? `来源任务 ${origin.run_id} · 记录 ${origin.document_id} · 修订 ${origin.revision}` : origin.kind === 'trace' ? `来源任务 ${origin.run_id} · 轨迹捕获于 ${origin.captured_at}` : `来源藏品 ${origin.artifact_id}`}</p> : null}
          </>}
          {captured.data.entry ? <>
            <h4>{(captured.data.entry as TaskNoteEntry).title}</h4>
            <EntryDetails entry={captured.data.entry as TaskNoteEntry} onOpenPath={captured.key.kind === 'entry' ? onOpenPath : undefined}
              relationContext={matchingRelationContext(relationContext, captured)} onReadSource={active && !loading && !error ? onReadSource : undefined} />
          </> : <div className="task-record-statement">
            <p className="task-record-meta">用户选择的固定内容，不是自动归纳；结果与验收范围请按具体出处核对。</p>
            {renderChatMarkdown((captured.data.experience as TaskNoteExperience).text)}
            {(captured.data.experience as TaskNoteExperience).sources.map((ref, index) => <Source key={index} source={ref} />)}
          </div>}
        </> : <>
          {report ? <>
            <p className="task-record-meta">以下是原报告记录的结论，不代表本次重新验证或用户验收。</p>
            <VerificationReportCardView report={report} t={t} />
          </> : null}
          {todos ? <>
            <p className="task-record-meta">当时的 Todo 回执 · {todoCountLabel(todos)}；不是当前任务进度。</p>
            {todos.length ? <TodoCard todos={todos} t={t} /> : <p className="task-record-meta">当时清单为空。</p>}
          </> : null}
          {diff ? <>
            <p className="task-record-meta">仅显示当时保留的文件差异，不是当前文件或完整历史版本。</p>
            <DiffSummaryDetailPanel target={diff} t={t} />
          </> : null}
          {job ? <>
            <p className="task-record-meta">当时的后台任务 · {t({ running: 'Running', done: 'Completed', failed: 'Failed', killed: 'Killed', lost: 'Tracking lost · outcome unknown' }[job.status])}；不是当前运行状态。仅展示保留输出，未保留结束时间时不计算耗时。</p>
            <TasksPane rows={[backgroundJobRow(job, t)]} t={t} historical />
          </> : null}
          {agents ? <>
            <p className="task-record-meta">当时的子任务；只读保留结果，不查询当前 Agent 或重新执行。</p>
            {agents.length ? <SubagentGrid cards={agents} t={t} selectedId={selectedAgentId}
              onSelect={id => setSelectedAgentId(current => current === id ? null : id)} /> : <p className="task-record-meta">当时没有子任务。</p>}
            {selectedAgent ? <AgentDetailPanel key={selectedAgent.id} card={selectedAgent} t={t} historical /> : null}
          </> : null}
          <details open={!hasCard || rawOpen} onToggle={event => { setRawOpen(event.currentTarget.open); if (event.currentTarget.open) setRawVisited(true); }}>
            <summary hidden={!hasCard}>{runId !== undefined ? '保留原文与文字评论' : '保留原文'}</summary>
            {!hasCard || rawVisited ? renderRetainedText() : null}
          </details>
        </>}
      </> : <div className="task-record-source">
        <span className="task-record-meta">记录中的摘录 · 不是完整原始输出</span>
        <blockquote>{source.excerpt || '未保留摘录'}</blockquote>
      </div>}
    </div>
  </section>;
}

import { useTaskRecordDisclosure } from './taskRecordReading';
import type { ModelRequestMeasurements } from '@yunbao/workstation-shared-types';
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { TaskNoteExperienceCard } from './TaskNoteExperiencePanel';
import { TaskNoteExcerptCard } from './TaskNoteExcerptCard';
import { TaskNoteExperienceHistory } from './TaskNoteExperienceHistory';
import type { TaskNoteCollection, TaskNoteCollectRequest, TaskNoteEntry, TaskNoteEvolutionTarget, TaskNoteMaterial, TaskNoteOperation, TaskNoteReview, TaskNoteSourceRef, TaskNoteStatement, TaskNoteUpdateRequest, TaskNoteUpdateMeasurement, TaskNotesDocument } from '@yunbao/workstation-shared-types';
import { TaskNoteRequestDetails } from './TaskNoteRequestDetails';
import { captureCollectionSelection, captureTaskNoteExperienceUse, captureTaskNoteSelection, taskNoteCollectRequest, taskNoteMaterialId, taskNoteMaterialLabel, taskNoteMaterialSourceLabel, taskNoteMaterialSourceStatus, taskNoteObservationSources } from '../services/taskNoteMaterial';
import { collectTaskNotes, readTaskNoteCollection, readTaskNoteSource, readTaskNotes, TaskNotesApiError } from '../services/taskNotesApi';
import { useTaskNotes } from '../hooks/useTaskNotes';
import { Dialog } from './ui/Dialog';
import { renderChatMarkdown } from './chatContentRender';
import { Button } from './ui/Button';
import { Banner } from './ui/Banner';
import { Checkbox } from './ui/Checkbox';
import { Textarea } from './ui/Textarea';
import { TaskNoteRangePicker, type ReadTaskNoteRange, type TaskNoteRangeSelection } from './TaskNoteRangePicker';
import { SegmentedControl } from './ui/SegmentedControl';
import { G2IconGlyph } from './ui/G2IconGlyph';
import { G2Spinner } from './ui/G2Spinner';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { useOptionalLanguage } from './LanguageContext';
import { TaskRecordAnnotations, type TaskRecordCommentSource } from './TaskRecordAnnotations';
import { taskNoteEvidenceLabel, reviewStates, intents } from './taskNoteLabels';
import { taskNoteRelationContext, taskNoteRelationSource, type TaskNoteRelationContext } from './taskNoteRelations';

const filters = [{ id: 'latest', label: '本次整理' }, { id: 'attention', label: '待我处理' }, { id: 'all', label: '全部事项' }] as const;

/** Display time only: this clock never reads, generates, or retries a record. */
export function TaskNoteOperationStatus({ operation }: { operation: TaskNoteOperation }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!operation.started_at) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [operation.request_id, operation.started_at]);
  const elapsed = operation.started_at ? Math.max(0, Math.floor((now - Date.parse(operation.started_at)) / 1000)) : null;
  const label = operation.status === 'cancelling' ? '正在取消' : operation.status === 'reading' ? '读取任务来源' : operation.status === 'saving' ? '保存记录' :
    operation.purpose === 'check' ? '检查目标与投入' : operation.purpose === 'extract' ? '提炼经验' : operation.purpose === 'compare' ? '核对经验适用条件' : '整理目标与脉络';
  return <span className="task-record-operation">
    <G2Spinner size="sm" aria-hidden="true" />
    <span role="status">{label}</span>
    {elapsed !== null ? <span role="timer" aria-live="off" aria-label="已等待">{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}</span> : null}
  </span>;
}

export function taskNoteNeedsAttention(entry: TaskNoteEntry): boolean {
  const review = entry.reviews.at(-1);
  return Boolean(review && (review.state !== 'resolved' || review.remaining_questions.length || review.next_steps.some((step) => step.kind === 'human_decision')));
}

export function taskNoteSelectionChanged(selected: Record<string, number>, entries: TaskNoteEntry[]): boolean {
  const revisions = new Map(entries.map((entry) => [entry.id, entry.updated_revision]));
  return Object.entries(selected).some(([id, revision]) => revisions.get(id) !== revision);
}

type LocateSource = (source: TaskNoteSourceRef) => boolean | Promise<boolean>;
type RecordActions = {
  onLocate?: LocateSource; onOpenPath?: (path: string, line?: number) => void;
  onReadSource?: (source: TaskNoteSourceRef, trigger: HTMLButtonElement) => void;
  onReadLinkedSource?: (source: TaskNoteSourceRef, trigger: HTMLButtonElement) => void;
  relationContext?: TaskNoteRelationContext;
};
export function Source({ source, onLocate, onReadSource }: { source: TaskNoteSourceRef } & RecordActions) {
  const [missing, setMissing] = useState(false);
  const [locating, setLocating] = useState(false);
  const runtimeSource = source.key.kind === 'message' || source.key.kind === 'block' || source.key.kind === 'tool' || source.key.kind === 'interaction';
  const canLocate = onReadSource || (onLocate && runtimeSource);
  return <div className="task-record-source">
    <span className="task-record-meta">来源摘录 · {{ message: '消息', block: '消息块', tool: '工具', interaction: '交互回执', annotation: '评论', entry: '关联事项', artifact: '藏品', file: '检查时的文档原文' }[source.key.kind]}</span>
    <blockquote>{source.excerpt || '未保留摘录'}</blockquote>
    {canLocate ? <Button variant="ghost" size="sm" loading={locating} onClick={(event) => {
      const trigger = event.currentTarget;
      setMissing(false);
      setLocating(true);
      void Promise.resolve(runtimeSource && onLocate?.(source)).then(located => {
        if (located || !trigger.isConnected || trigger.closest('[hidden]')) return;
        if (onReadSource) onReadSource(source, trigger);
        else setMissing(true);
      }).finally(() => setLocating(false));
    }}>{source.key.kind === 'message' ? '定位消息' : '查看来源'}</Button> : null}
    {missing ? <p role="status">原消息已无法定位，仍可阅读摘录。</p> : null}
    {source.key.kind === 'tool' ? <p className="task-record-meta">保存的工具摘录，不等于完整工具输出或文件历史版本。</p> : null}
  </div>;
}

function Statement({ value, readingId, ...actions }: { value: TaskNoteStatement; readingId?: string } & RecordActions) {
  const [open, setOpen] = useTaskRecordDisclosure(readingId);
  return <div className="task-record-statement">
    {value.basis !== 'source' ? <span className="task-record-meta">{value.basis === 'manual' ? '人工观察' : '归纳推断，需核对依据'}</span> : null}
    {renderChatMarkdown(value.text, { onOpenPath: actions.onOpenPath })}
    {value.sources.length ? <details open={open}><summary onClick={event => { event.preventDefault(); setOpen(!open); }}>查看依据 · {value.sources.length}</summary>
      {value.sources.map((source, index) => <Source key={JSON.stringify([source.key, index])} source={source} {...actions} />)}
    </details> : null}
  </div>;
}

function ReadingDetails({ readingId, summary, children }: { readingId?: string; summary: string; children: () => ReactNode }) {
  const [open, setOpen] = useTaskRecordDisclosure(readingId);
  const [visited, setVisited] = useState(false);
  return <details open={open}>
    <summary onClick={event => {
      event.preventDefault();
      setOpen(!open);
      if (!open) setVisited(true);
    }}>{summary}</summary>
    {visited || open ? children() : null}
  </details>;
}

export function EvidenceLinks({ ids, evidence, readingId, ...actions }: { ids: string[]; evidence: TaskNoteEntry['evidence']; readingId?: string } & RecordActions) {
  const [limit, setLimit] = useState(20);
  const byId = useMemo(() => new Map(evidence.map(item => [item.id, item])), [evidence]);
  return <ReadingDetails readingId={readingId} summary={`关联证据 · ${ids.length}`}>
    {() => <div>{ids.slice(0, limit).map(id => {
      const item = byId.get(id);
      return <div key={id}>{item ? <><span className="task-record-meta">{taskNoteEvidenceLabel(item)} · {item.scope}</span><Statement readingId={readingId && JSON.stringify([readingId, id])} value={item} {...actions} /></> : <p className="task-record-meta">此证据未包含在当前记录中：{id}</p>}</div>;
    })}{ids.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 20)}>再显示 20 条证据</Button> : null}</div>}
  </ReadingDetails>;
}

function ReviewDetails({ review, evidence, readingId, ...actions }: { review: TaskNoteReview; evidence: TaskNoteEntry['evidence']; readingId: string } & RecordActions) {
  return <div className="task-record-review">
    <Statement readingId={readingId} value={review} {...actions} />
    {review.evidence_ids.length ? <EvidenceLinks readingId={JSON.stringify([readingId, 'evidence'])} ids={review.evidence_ids} evidence={evidence} {...actions} /> : null}
    {review.remaining_questions.map((item, index) => <Statement key={index} readingId={JSON.stringify([readingId, 'question', index])} value={item} {...actions} />)}
    {review.next_steps.map((item, index) => <div key={index}><span className="task-record-meta">{item.kind === 'execute' ? '下一步执行' : '需要人决定'}</span><Statement readingId={JSON.stringify([readingId, 'next', index])} value={item} {...actions} /></div>)}
  </div>;
}

function EntryRelations({ entry, relationContext, onReadSource }: { entry: TaskNoteEntry } & RecordActions) {
  const [limit, setLimit] = useState(20);
  const targets = useMemo(() => new Map(relationContext?.entries.map(item => [item.id, item])), [relationContext]);
  return <ReadingDetails readingId={JSON.stringify([entry.id, 'relations'])} summary={`事项关系 · ${entry.relations.length}`}>
    {() => <div className="task-record-entry__detail">
      <p className="task-record-meta">{entry.origin === 'machine' ? '归纳关系，需核对依据' : '人工关联'}；关系不代表已解决，也不会覆盖原事项。</p>
      {entry.relations.slice(0, limit).map((relation, index) => {
        const target = targets.get(relation.entry_id), source = taskNoteRelationSource(relationContext, relation.entry_id);
        const direction = { responds_to: '回应', supersedes: '替代', recurrence_of: '再次出现，关联' }[relation.kind];
        return <section key={JSON.stringify([relation.kind, relation.entry_id, index])}>
          <p className="task-record-meta">本事项 → {direction} →</p>
          {target ? <><strong>{target.title}</strong>{target.reviews.length ? <p className="task-record-meta">原事项记录判断 · {reviewStates[target.reviews.at(-1)!.state]}</p> : null}
            {source && onReadSource ? <Button variant="ghost" size="sm" onClick={event => onReadSource(source, event.currentTarget)}>查看关联事项</Button> : null}
          </> : <p className="task-record-meta">当前阅读范围未包含此事项 · {relation.entry_id}；未回读实时原件。</p>}
        </section>;
      })}
      {entry.relations.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 20)}>再显示 20 条关系</Button> : null}
    </div>}
  </ReadingDetails>;
}

export const EntryDetails = memo(function EntryDetails({ entry, relationContext, ...actions }: { entry: TaskNoteEntry } & RecordActions) {
  const review = entry.reviews.at(-1);
  const reviewReadingId = (index: number) => JSON.stringify([entry.id, 'review', entry.updated_revision, index]);
  return <div className="task-record-entry__detail" data-task-note-evidence>
    <section><h4>当时在做什么</h4><Statement readingId={JSON.stringify([entry.id, 'context'])} value={entry.task_context} {...actions} />
      {entry.requirements.map((item, index) => <div key={item.id ?? JSON.stringify([entry.updated_revision, index])}>
        <span className="task-record-meta">要求 · {{ proposed: '待确认', confirmed: '已确认', superseded: '已被替代' }[item.state]}</span>
        <Statement readingId={JSON.stringify([entry.id, 'requirement', item.id ?? [entry.updated_revision, index]])} value={item} {...actions} />
      </div>)}
    </section>
    {entry.feedback.length ? <section><h4>用户反馈与对象</h4>{entry.feedback.map((item, index) => <div key={JSON.stringify([entry.updated_revision, index])}>
      <span className="task-record-meta">{intents[item.intent]}</span><Statement readingId={JSON.stringify([entry.id, 'feedback', entry.updated_revision, index])} value={item} {...actions} />
    </div>)}</section> : null}
    {entry.attempts.length ? <section><h4>行动与尝试</h4>{entry.attempts.map((item) => <div key={item.id}>
      <Statement readingId={JSON.stringify([entry.id, 'attempt', item.id])} value={item} {...actions} /><p>结果：{item.result}</p>
      {item.failure_reason !== null ? <p>失败原因：{item.failure_reason || '未记录'}</p> : null}
      {item.evidence_ids.length ? <EvidenceLinks readingId={JSON.stringify([entry.id, 'attempt-evidence', item.id])} ids={item.evidence_ids} evidence={entry.evidence} {...actions} /> : null}
    </div>)}</section> : null}
    {entry.evidence.length ? <section><h4>结果与证据</h4>{entry.evidence.map((item) => <div key={item.id}>
      <span className="task-record-meta">{taskNoteEvidenceLabel(item)} · {item.scope}</span>
      <Statement readingId={JSON.stringify([entry.id, 'evidence', item.id])} value={item} {...actions} />
    </div>)}</section> : null}
    {review ? <section><h4>当前判断与剩余疑问 · {reviewStates[review.state]}</h4>
      <ReviewDetails key={reviewReadingId(entry.reviews.length - 1)} readingId={reviewReadingId(entry.reviews.length - 1)} review={review} evidence={entry.evidence} {...actions} />
      {entry.reviews.length > 1 ? <ReadingDetails readingId={JSON.stringify([entry.id, 'history'])} summary={`过往判断 · ${entry.reviews.length - 1}`}>
        {() => entry.reviews.slice(0, -1).map((item, index) => <div key={reviewReadingId(index)}>
          <span className="task-record-meta">历史判断 · {reviewStates[item.state]}</span>
          <ReviewDetails readingId={reviewReadingId(index)} review={item} evidence={entry.evidence} {...actions} />
        </div>)}
      </ReadingDetails> : null}
    </section> : null}
    {entry.relations.length ? <EntryRelations entry={entry} relationContext={relationContext} {...actions} /> : null}
  </div>;
});

const EntryRow = memo(function EntryRow({ entry, selected, onSelect, commentSource, active, commentsReadOnly, onDiscuss, onQuote, ...actions }: {
  entry: TaskNoteEntry; selected: boolean; onSelect: (checked: boolean) => void;
  commentSource?: Exclude<TaskRecordCommentSource, { sourceType: 'trace' }>; active: boolean; commentsReadOnly: boolean;
  onDiscuss?: (material: TaskNoteMaterial) => void; onQuote?: (material: TaskNoteMaterial) => void;
} & RecordActions) {
  const [visited, setVisited] = useState(false);
  const [expanded, setExpanded] = useTaskRecordDisclosure(JSON.stringify([entry.id, 'entry']));
  const review = entry.reviews.at(-1);
  return <article className="task-record-entry" data-task-note-entry={entry.id}>
    <Checkbox checked={selected} onCheckedChange={onSelect} aria-label={`选择 ${entry.title}`} />
    <details open={expanded}>
      <summary onClick={event => {
        event.preventDefault();
        setExpanded(!expanded);
        if (!expanded) setVisited(true);
      }}><G2IconGlyph name="chevron-right" size={16} /><span>
        <strong>{entry.title}</strong>
        <span className="task-record-meta">{entry.origin === 'manual' ? '人工观察' : '过程记录'}{review ? ` · ${reviewStates[review.state]}` : ''}</span>
        <span className="task-record-entry__summary">{review?.text || entry.task_context.text}</span>
      </span></summary>
      {visited || expanded ? commentSource ? <TaskRecordAnnotations key={JSON.stringify(commentSource.sourceType === 'task_note' ? [commentSource.runId, commentSource.documentId, commentSource.entryId] : [commentSource.artifactId, commentSource.contentId])} source={commentSource} active={active && expanded} readOnly={commentsReadOnly} onDiscuss={onDiscuss} onQuote={onQuote}><EntryDetails entry={entry} {...actions} /></TaskRecordAnnotations> : <EntryDetails entry={entry} {...actions} /> : null}
    </details>
  </article>;
});

function MaterialSourceCheck({ material }: { material: TaskNoteMaterial }) {
  const request = useRef<AbortController | null>(null);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const source = material.kind === 'task_note_selection' ? material.selection.source : material.experience.context;
  // The parent keys this local interaction by the original selection ID.
  // Equivalent runtime snapshots must not cancel reads or erase their result.
  useEffect(() => () => { request.current?.abort(); request.current = null; }, []);
  const check = async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setChecking(true); setError(null);
    try {
      if (source.kind === 'collection') {
        await readTaskNoteCollection(source.artifact_id, controller.signal);
        if (request.current === controller) setResult('来源藏品仍可读取，固定内容不随源任务更新；未核验原始证据。');
      } else if (source.kind === 'trace' && material.kind === 'experience') {
        for (const ref of material.experience.sources) {
          await readTaskNoteSource(source.run_id, ref.key, controller.signal);
          if (controller.signal.aborted) return;
        }
        if (request.current === controller) setResult(material.experience.sources.length ? '引用的原文还能打开。这里显示收藏时的摘录。' : '这份摘录没有留下原文位置。');
      } else {
        const response = await readTaskNotes(source.run_id, controller.signal);
        if (request.current === controller) setResult(taskNoteMaterialSourceStatus(material, response.document));
      }
    } catch (error) {
      if (request.current !== controller || controller.signal.aborted) return;
      if (error instanceof TaskNotesApiError && error.code === 'SOURCE_NOT_FOUND') {
        setResult(source.kind === 'collection' ? '来源藏品已不存在，固定摘录仍保留。' : source.kind === 'trace' ? '有引用的原文已找不到，收藏时的摘录仍可阅读。' : '来源任务不存在或无法读取，固定摘录仍保留。');
      } else {
        setError(`未能核对：${error instanceof Error ? error.message : String(error)}；未判定来源失效。`);
      }
    } finally {
      if (request.current === controller) { request.current = null; setChecking(false); }
    }
  };
  return <div className="task-record-source">
    <div className="task-record-actions"><Button variant="ghost" size="sm" loading={checking} disabled={checking} onClick={() => { void check(); }}>{source.kind === 'trace' ? '核对轨迹来源' : '核对来源记录'}</Button></div>
    <p className="task-record-meta" role="status">{checking ? '正在核对来源，固定摘录仍可阅读。' : result ? `上次核对：${result}` : '来源可用性未重新查询。'}</p>
    {error ? <p className="task-record-meta" role="alert">{error}</p> : null}
  </div>;
}

export function CollectAction({ material, snapshotRequest }: { material: TaskNoteMaterial; snapshotRequest?: never } | { material?: never; snapshotRequest: Extract<TaskNoteCollectRequest, { kind: 'snapshot' }> }) {
  const flight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return <div className="task-record-source">
    <Button variant="secondary" size="sm" loading={busy} disabled={busy || saved} onClick={() => {
      if (flight.current || saved) return;
      flight.current = true; setBusy(true); setError(null);
      void (async () => {
        try { await collectTaskNotes(snapshotRequest ?? taskNoteCollectRequest(material!)); setSaved(true); }
        catch (error) { setError(`收藏未确认：${error instanceof Error ? error.message : String(error)}。重试沿用同一选材，不重复创建。`); }
        finally { flight.current = false; setBusy(false); }
      })();
    }}>{!busy ? <YunbaoIcon name="bookmark_add" /> : null}{saved ? '已收藏到博物馆' : '收藏到博物馆'}</Button>
    <p className="task-record-meta">保存到主馆；可在博物馆改名或移入储藏间。不生成网页，不发送到对话。</p>
    {error ? <p role="alert" className="task-record-error">{error}</p> : null}
  </div>;
}

function ObserveAction({ experience, runId, title }: { experience: Extract<TaskNoteMaterial, { kind: 'experience' }>['experience']; runId: string; title?: string }) {
  const [opened, setOpened] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The existing versioned record client is active only after an explicit action.
  // This preview owns no persisted document, Runtime subscription or background job.
  const record = useTaskNotes(runId, opened);
  return <div className="task-record-source">
    <Button variant="secondary" size="sm" disabled={opened || saved} onClick={() => setOpened(true)}>保存为任务观察</Button>
    {opened ? <>
      <p className="task-record-meta">目标任务：{title || runId}{title ? `（${runId}）` : ''}。仅保存下方所选正文与出处，不发送、不收藏，不确认回答正确。{experience.context.kind === 'collection' ? '原始出处从这份固定藏品继续追溯，不重新读取其旧任务。' : ''}</p>
      {saved ? <p role="status" className="task-record-meta">已保存为任务观察；侧聊和所选内容仍保留。</p> : <div className="task-record-actions">
        <Button variant="inverted" size="sm" disabled={!record.loaded || record.loading || record.saving || Boolean(record.operation)} loading={record.saving} onClick={() => {
          setError(null);
          try {
            const sources = taskNoteObservationSources(experience);
            void record.observe(experience.text, [], sources).then(success => { if (success) setSaved(true); });
          } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
        }}>确认保存观察</Button>
        <Button variant="ghost" size="sm" disabled={record.loading || record.saving} onClick={() => { void record.refresh(); }}>重新读取目标记录</Button>
      </div>}
      {record.loading ? <p role="status" className="task-record-meta">正在读取目标记录，所选正文仍保留。</p> : null}
      {record.operation && !saved ? <p role="status" className="task-record-meta">目标正在整理，所选内容保留；整理结束后可确认保存。</p> : null}
      {record.error || error ? <p role="alert" className="task-record-error">{record.error || error}；保存未确认，内容仍保留。可核对目标后重试。</p> : null}
    </> : null}
  </div>;
}

/** The content stays frozen; explicit source checks only display metadata. */
export function TaskNoteMaterialPreview({ material, onClose, onConfirm, onChooseTarget, onDiscuss, error, footer, allowCollect = false, observationRunId, observationTitle }: { material: TaskNoteMaterial; onClose: () => void; onConfirm?: () => void; onChooseTarget?: () => void; onDiscuss?: () => void; error?: string | null; footer?: ReactNode; allowCollect?: boolean; observationRunId?: string; observationTitle?: string }) {
  const source = material.kind === 'task_note_selection' ? material.selection.source : material.experience.context;
  const hasUse = material.kind === 'experience' && Boolean(material.use);
  const provenance = <>
    <p className="task-record-meta">这里保留收藏时的摘录。附到草稿后，由你决定是否发送。{source.kind === 'trace' ? '可检查引用的原文是否还能打开。' : '可检查收藏时对应的记录版本。'}</p>
    {hasUse ? <p className="task-record-meta">同项目也不表示必然适用；{material.kind === 'experience' && material.use?.target_run_id ? '已带入所选任务的条件核对建议，换目标需重新核对；不是本次效果验证。' : '跨项目需另查环境、版本和规范，尚未核对目标差异。'}</p> : null}
    <p className="task-record-meta">{taskNoteMaterialSourceLabel(material)}</p>
    <MaterialSourceCheck key={`source:${taskNoteMaterialId(material)}`} material={material} />
    {material.kind === 'experience' && material.use?.sources?.length ? <details className="task-experience-basis"><summary>本次条件判断的固定摘录</summary>{material.use.sources.map((source, index) => <Source key={index} source={source} />)}</details> : null}
  </>;
  const actions = <>
    {allowCollect && (material.kind === 'experience' || source.kind === 'live') ? <CollectAction key={`collect:${taskNoteMaterialId(material)}`} material={material} /> : null}
    {observationRunId && material.kind === 'experience' ? <ObserveAction key={`observe:${observationRunId}:${taskNoteMaterialId(material)}`} experience={material.experience} runId={observationRunId} title={observationTitle} /> : null}
  </>;
  const content = material.kind === 'task_note_selection' ? material.selection.entries.map((entry) => <section key={entry.id} className="task-record-entry__detail"><h3>{entry.title}</h3><EntryDetails entry={entry} relationContext={{ entries: material.selection.entries }} /></section>) : <div className="task-record-statement">{material.experience.content ? <TaskNoteExperienceCard experience={material.experience} renderText={renderChatMarkdown} /> : <TaskNoteExcerptCard text={material.experience.text}>{renderChatMarkdown(material.experience.text)}{material.experience.sources.map((source, index) => <Source key={index} source={source} />)}</TaskNoteExcerptCard>}</div>;
  return <Dialog title={taskNoteMaterialLabel(material)} ariaLabel="任务记录选材预览" height="fixed" panelClassName="task-record-material-preview" onClose={onClose}
    footer={footer ?? (onChooseTarget || onConfirm || onDiscuss ? <>{onDiscuss ? <Button variant="secondary" size="sm" onClick={onDiscuss}><YunbaoIcon name="chat_bubble" />在侧聊中核查</Button> : null}{onChooseTarget ? <Button variant="secondary" size="sm" onClick={onChooseTarget}><YunbaoIcon name="forum" />选择其他对话</Button> : null}{onConfirm ? <Button variant={material.kind === 'experience' ? 'secondary' : 'inverted'} className={material.kind === 'experience' ? 'task-check-start' : undefined} size="sm" onClick={onConfirm}><YunbaoIcon name="reply" />附到当前输入框</Button> : null}</> : undefined)}>
    {error ? <p role="alert" className="task-record-error">{error}</p> : null}
    {material.kind === 'experience' && material.use ? <section className="task-experience-use" aria-label="这次怎么用">
      <div className="task-experience-heading"><strong>这次怎么用</strong><span className="task-experience-kind">{material.use.purpose === 'reference' ? '作为参考' : '进一步制作'}</span></div>
      <div className="task-experience-use__text">{renderChatMarkdown(material.use.text)}</div>
      <p className="task-record-meta">先核对适用条件；本次用法与原内容一起附入，仍需手动发送。</p>
    </section> : null}
    {material.kind === 'experience' ? <>{content}{actions}<details className="task-experience-basis"><summary>来源与使用边界</summary>{provenance}</details></> : <>{provenance}{actions}{content}</>}
  </Dialog>;
}

export function TaskNoteMaterialButton({ material, className = 'g2-attachment-chip' }: { material: TaskNoteMaterial; className?: string }) {
  const [open, setOpen] = useState(false);
  return <><button type="button" className={className} aria-label={`预览${taskNoteMaterialLabel(material)}`} onClick={event => {
    event.currentTarget.focus(); setOpen(true);
  }}>{taskNoteMaterialLabel(material)}</button>
    {open ? <TaskNoteMaterialPreview material={material} onClose={() => setOpen(false)} /> : null}</>;
}

/** The one reader for live records and immutable saved snapshots. No Runtime state. */
export interface TaskNoteCheckControls {
  onOrganize?: () => Promise<boolean>;
  onCheck?: (focus?: TaskNoteEvolutionTarget) => Promise<boolean>;
  disabled: boolean;
  scopeLabel: string;
}

export function TaskNotesPanel({ organizingModel, document, collection, lastUpdateMeasurement, failedModelRequests, active = true, commentsReadOnly = false, loading = false, saving = false, loaded = true, error, snapshotLabel, onRefresh, onObserve, observationSource, onClearObservationSource, onLocate, onOpenPath, onReadSource, onReadLinkedSource, onAttachMaterial, onChooseTarget, onDiscussMaterial, onCreateExpert, onUpdate, onCancel, operation, notice, generationUnavailableReason, readingContent, experienceActions, recoveryActions, readRangeOptions, nativeTask = false }: {
  document: TaskNotesDocument | null; loading?: boolean; saving?: boolean; loaded?: boolean; error?: string | null;
  collection?: TaskNoteCollection;
  lastUpdateMeasurement?: TaskNoteUpdateMeasurement | null;
  failedModelRequests?: ModelRequestMeasurements | null;
  active?: boolean; commentsReadOnly?: boolean;
  nativeTask?: boolean;
  snapshotLabel?: string; onRefresh?: () => void;
  onObserve?: (text: string, relatedEntryIds: string[], sources?: TaskNoteSourceRef[]) => Promise<boolean>;
  observationSource?: TaskNoteSourceRef | null;
  onClearObservationSource?: () => void;
  onAttachMaterial?: (material: TaskNoteMaterial) => boolean;
  onChooseTarget?: (material: TaskNoteMaterial) => void;
  onDiscussMaterial?: (material: TaskNoteMaterial) => void;
  onCreateExpert?: (material: TaskNoteMaterial) => void;
  onUpdate?: (range: TaskNoteUpdateRequest['range'], entryIds: string[] | null, purpose?: 'organize' | 'check', focus?: TaskNoteEvolutionTarget) => Promise<boolean>;
  readRangeOptions?: ReadTaskNoteRange;
  onCancel?: () => void;
  operation?: TaskNoteOperation | null;
  notice?: string | null;
  generationUnavailableReason?: string;
  organizingModel?: string | null;
  readingContent?: ReactNode | ((controls: TaskNoteCheckControls) => ReactNode);
  experienceActions?: ReactNode;
  recoveryActions?: ReactNode;
} & RecordActions) {
  const language = useOptionalLanguage();
  const time = (value: string) => new Date(value).toLocaleString(language?.language === 'en' ? 'en-US' : 'zh-CN');
  const [filter, setFilter] = useState<(typeof filters)[number]['id']>('all');
  const [limit, setLimit] = useState(20);
  const [measurementOpen, setMeasurementOpen] = useState(false);
  const [failedMeasurementOpen, setFailedMeasurementOpen] = useState(false);
  useEffect(() => { setFailedMeasurementOpen(false); }, [failedModelRequests]);
  const [selected, setSelected] = useState<Record<string, number>>({});
  const [selectedDocumentId, setSelectedDocumentId] = useState<string | null>(null);
  const [observationOpen, setObservationOpen] = useState(false);
  const [supportOpen, setSupportOpen] = useTaskRecordDisclosure('support');
  const [draft, setDraft] = useState('');
  const [saved, setSaved] = useState(false);
  const observationInput = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (observationSource) { setObservationOpen(true); setSupportOpen(true); setSaved(false); }
  }, [observationSource]);
  useEffect(() => {
    if (active && observationSource && observationOpen) observationInput.current?.focus({ preventScroll: true });
  }, [active, observationSource, observationOpen]);
  const [preview, setPreview] = useState<TaskNoteMaterial | null>(null);
  const [materialError, setMaterialError] = useState<string | null>(null);
  const [attached, setAttached] = useState(false);
  const [rangeSelection, setRangeSelection] = useState<TaskNoteRangeSelection>({ range: null, ready: true });
  const [selectedOnly, setSelectedOnly] = useState(false);
  const invalidRange = !rangeSelection.ready;
  const content = collection?.content;
  const experienceCollection = content?.kind === 'experience';
  const entries = content?.kind === 'task_note_snapshot' ? content.document.entries : content?.kind === 'task_note_selection' ? content.selection.entries : document?.entries ?? [];
  const relationContext = useMemo(() => {
    const context = taskNoteRelationContext(document, collection);
    return context && ((snapshotLabel && !collection) || loading || error) ? { entries: context.entries } : context;
  }, [document, collection, snapshotLabel, loading, error]);
  const identity = collection ? `collection:${collection.id}` : document?.id;
  const isSnapshot = Boolean(collection || snapshotLabel);
  const changed = taskNoteSelectionChanged(selected, entries) || (Object.keys(selected).length > 0 && selectedDocumentId !== identity);
  const capture = () => collection ? captureCollectionSelection(collection, selected) : captureTaskNoteSelection(document!, selected);
  const createExpert = () => {
    try { onCreateExpert?.(capture()); setMaterialError(null); }
    catch (error) { setMaterialError(error instanceof Error ? error.message : String(error)); }
  };
  const quoteMaterial = onAttachMaterial || onChooseTarget || !isSnapshot ? (material: TaskNoteMaterial) => {
    if (isSnapshot && onChooseTarget) onChooseTarget(material);
    else setPreview(material);
  } : undefined;
  const rows = useMemo(() => {
    const items = entries;
    const latestRevision = Math.max(0, ...items.filter((entry) => entry.origin === 'machine').map((entry) => entry.updated_revision));
    return items.filter((entry) => filter === 'all' || (filter === 'latest' ? entry.origin === 'machine' && entry.updated_revision === latestRevision : taskNoteNeedsAttention(entry)));
  }, [entries, filter]);
  const checking = operation?.purpose === 'check';
  const extracting = operation?.purpose === 'extract';
  const comparing = operation?.purpose === 'compare';
  const updateDisabled = !active || !onUpdate || !loaded || loading || saving || Boolean(operation) || invalidRange || (selectedOnly && (!Object.keys(selected).length || changed));
  const organize = onUpdate && !isSnapshot ? async () => {
    if (updateDisabled) return false;
    setSaved(false);
    return onUpdate(rangeSelection.range, selectedOnly ? Object.keys(selected) : null, 'organize');
  } : undefined;
  const checkControls: TaskNoteCheckControls = {
    onOrganize: organize,
    disabled: updateDisabled,
    scopeLabel: [rangeSelection.range ? '已选对话范围' : '当前保留的任务来源', ...(selectedOnly ? [`仅所选 ${Object.keys(selected).length} 项事项`] : [])].join(' · '),
    onCheck: onUpdate && !isSnapshot ? async focus => {
      if (updateDisabled) return false;
      setSaved(false);
      return onUpdate(rangeSelection.range, selectedOnly ? Object.keys(selected) : null, 'check', focus);
    } : undefined,
  };
  const status = loading ? '正在读取，原内容仍可阅读' : saving ? '正在保存…' : notice || (saved ? '观察已保存' : collection ? `收藏于 ${time(collection.created_at)} · 固定快照` : snapshotLabel || (document ? `记录保存于 ${time(document.updated_at)}` : '尚未整理'));
  // Reopening a retained reader must not insert a wrapping status row above the
  // saved reading position. Use the existing button's busy state while refreshing.
  const refreshingInPlace = Boolean(loading && document && readingContent && !isSnapshot && !operation);
  const prominentStatus = ((!readingContent || isSnapshot) && !experienceCollection) || operation || (loading && !refreshingInPlace) || saving || notice || saved;
  const refreshAtError = Boolean(error && !operation && onRefresh);
  const refreshAction = onRefresh ? <Button variant="ghost" size="sm" disabled={loading || saving || Boolean(operation)} onClick={onRefresh}>刷新已保存记录</Button> : null;
  const secondaryActions = <>
    {!refreshAtError ? refreshAction : null}
    {onObserve && !isSnapshot ? <Button variant="secondary" size="sm" disabled={!loaded} onClick={() => { setObservationOpen(true); setSupportOpen(true); setSaved(false); }}>添加观察</Button> : null}
  </>;
  return <div className="task-record-reader" data-surface-contract="task-records-panel">
    {!experienceCollection || prominentStatus ? <div className={`task-record-toolbar${readingContent && !prominentStatus && !error ? ' task-record-toolbar-quiet' : ''}`}>
      {operation ? <TaskNoteOperationStatus operation={operation} /> : prominentStatus || refreshingInPlace ? <span className={refreshingInPlace ? 'sr-only' : 'task-record-meta'} role="status">{status}</span> : null}
      <div className="task-record-actions">
        {!isSnapshot ? <Button variant="secondary" size="sm" loading={refreshingInPlace} disabled={updateDisabled} onClick={() => { void organize?.(); }}>{entries.length ? '更新记录' : '整理任务记录'}</Button> : null}
        {!isSnapshot && operation && onCancel ? <Button variant="ghost" size="sm" disabled={operation.status === 'cancelling' && !error} onClick={onCancel}>{error ? `重试取消${comparing ? '核对' : extracting ? '提炼' : checking ? '检查' : '整理'}` : comparing ? '取消经验核对' : extracting ? '取消本次提炼' : checking ? '停止本次检查' : '取消整理'}</Button> : null}
        {!readingContent && !experienceCollection ? secondaryActions : null}
      </div>
    </div> : null}
    {readingContent && (rangeSelection.range || selectedOnly) ? <p className="task-record-meta">本次更新仅限{rangeSelection.range ? '已选对话范围' : ''}{rangeSelection.range && selectedOnly ? '及' : ''}{selectedOnly ? '所选事项' : ''}；可在下方调整。</p> : null}
    {!isSnapshot && !onUpdate ? <p className="task-record-meta">{generationUnavailableReason || '当前任务没有可直接调用的整理模型；已有记录仍可阅读，也可添加观察。'}</p> : null}
    {error ? <Banner variant="danger" className="task-record-feedback" aria-live="assertive">
      <span className="task-record-feedback-copy">{error}</span>
      {refreshAtError ? refreshAction : null}
      {!operation ? recoveryActions : null}
    </Banner> : null}
    {error && failedModelRequests ? <details className="task-record-source" open={failedMeasurementOpen} onToggle={event => setFailedMeasurementOpen(event.currentTarget.open)}>
      <summary>查看本次未完成请求</summary>
      {failedMeasurementOpen ? <>
        <p className="task-record-meta">以下是本次失败的请求信息；未替换上次成功保存的记录和用量。</p>
        <TaskNoteRequestDetails measured={failedModelRequests} />
      </> : null}
    </details> : null}
    {typeof readingContent === 'function' ? readingContent(checkControls) : readingContent}
    <div className={readingContent ? 'task-record-footer-shell' : undefined}>
      {readingContent ? <div className="task-record-footer-bar">
        <div role="group" aria-label="记录管理">
          <div className="task-record-actions">{secondaryActions}</div>
        </div>
        <Button variant="ghost" size="sm" aria-expanded={supportOpen} onClick={() => setSupportOpen(!supportOpen)}>过程记录与回用</Button>
      </div> : null}
      {!isSnapshot && !nativeTask ? <TaskNoteRangePicker active={active} disabled={!onUpdate || Boolean(operation) || loading || saving} readOptions={readRangeOptions} onChange={setRangeSelection} /> : null}
      <div hidden={Boolean(readingContent) && !supportOpen} className={readingContent ? 'task-record-support-drawer' : undefined}>
    {readingContent && !prominentStatus ? <p className="task-record-meta">{status}</p> : null}
    {!isSnapshot && document?.last_update_request_id ? <details className="task-record-source" onToggle={event => setMeasurementOpen(event.currentTarget.open)}>
      <summary>最近一次已保存整理 · 请求计量</summary>
      {measurementOpen ? lastUpdateMeasurement?.document_id === document.id && lastUpdateMeasurement.request_id === document.last_update_request_id ? <>
        <p className="task-record-meta">整理请求 {lastUpdateMeasurement.request_id} · 保存修订 {lastUpdateMeasurement.revision}。只记录这次成功保存所用的请求，不含后来失败或取消的整理，不是主任务执行用量。人工观察不会重置此记录。</p>
        <TaskNoteRequestDetails key={lastUpdateMeasurement.request_id} measured={lastUpdateMeasurement.measured} />
      </> : <p className="task-record-meta">该次整理未保留请求计量；不是零消耗，不能从上下文圆环补算。</p> : null}
    </details> : null}
    {!isSnapshot && onUpdate ? <details className="task-record-source"><summary>整理选项</summary>
      {organizingModel ? <p className="task-record-meta">整理模型：{organizingModel}</p> : null}
      <div className="task-record-observation" role="group" aria-label="整理范围">
        <p className="task-record-meta">未选旧事项和人工观察始终保留。{nativeTask ? '读取任务保留的公开执行记录，覆盖限制随结果保存。' : '来源范围在上方按对话内容选择。'}</p>
        <Checkbox checked={selectedOnly} disabled={Boolean(operation)} onCheckedChange={setSelectedOnly}>仅更新所选事项</Checkbox>
        {selectedOnly && !Object.keys(selected).length ? <p className="task-record-meta">请先选择要更新的事项。</p> : null}
      </div>
    </details> : null}
    {experienceCollection ? null : content?.kind === 'task_note_snapshot' ? <p className="task-record-meta">完整记录快照 · 修订 {content.document.revision}。只代表收藏时已保存的历程，不代表完整原始会话或实时执行状态。</p> : content ? <><p className="task-record-meta">{taskNoteMaterialSourceLabel(content)}。仅收藏时选中范围，不代表整个任务。</p><MaterialSourceCheck key={collection!.id} material={content} /></> : document?.source_range ? <p className="task-record-meta">来源截至 {time(document.source_range.captured_at)} · {document.source_range.coverage === 'partial' ? '部分来源' : '当时保留的来源'}{document.source_range.limitations.length ? ` · ${document.source_range.limitations.join('；')}` : ''}</p> : <p className="task-record-meta">尚无整理来源范围；人工观察不代表已整理全部对话。</p>}
    {onOpenPath ? <p className="task-record-meta">文件链接打开当前文件；不代表当时的文件版本。</p> : null}
    {materialError ? <p className="task-record-error" role="alert">{materialError}</p> : null}
    {attached ? <p role="status" className="task-record-meta">已附到当前会话的输入器，尚未发送；如正在回答问题，恢复输入器后可查看。</p> : null}
    {preview ? <TaskNoteMaterialPreview material={preview} allowCollect={!isSnapshot} onClose={() => setPreview(null)} onChooseTarget={onChooseTarget ? () => { onChooseTarget(preview); setPreview(null); } : undefined} onConfirm={onAttachMaterial ? () => {
      if (onAttachMaterial(preview)) { setPreview(null); setAttached(true); setMaterialError(null); }
      else setMaterialError('未能附到当前输入框，选材仍保留，请重试。');
    } : undefined} /> : null}
    {observationOpen && onObserve ? <form className="task-record-observation" onSubmit={(event) => {
      event.preventDefault();
      if (saving || changed || !draft.trim()) return;
      void onObserve(draft, Object.keys(selected), observationSource ? [observationSource] : []).then((success) => {
        if (success) { setDraft(''); setSaved(true); setObservationOpen(false); onClearObservationSource?.(); }
      });
    }}>
      <label htmlFor="task-record-observation">人工观察{Object.keys(selected).length ? ` · 关联 ${Object.keys(selected).length} 个事项` : ''}</label>
      {observationSource ? <div role="group" aria-label="观察来源">
        <details><summary>关联 1 个轨迹来源 · 尚未保存</summary>
          <Source source={observationSource} onLocate={onLocate} onReadSource={onReadSource} />
        </details>
        <Button variant="ghost" size="sm" disabled={saving} onClick={onClearObservationSource}>移除来源</Button>
      </div> : null}
      <Textarea ref={observationInput} id="task-record-observation" autoFocus value={draft} disabled={saving} maxLength={40000} onChange={(event) => setDraft(event.target.value)} placeholder="记录反馈针对什么、观察到什么，以及仍待核对的内容…" />
      <div className="task-record-actions"><Button size="sm" variant="inverted" type="submit" disabled={!draft.trim() || changed || loading || Boolean(operation)} loading={saving}>保存观察</Button><Button size="sm" variant="ghost" disabled={saving} onClick={() => setObservationOpen(false)}>收起草稿</Button></div>
      {operation ? <p className="task-record-meta">草稿可继续编辑，整理结束后可保存观察。</p> : null}
    </form> : null}
    {entries.length ? <>
      <SegmentedControl value={filter} options={filters} onChange={(value) => { setFilter(value); setLimit(20); }} ariaLabel="记录筛选" size="sm" />
      <div className="task-record-selection" aria-live="polite">
        <span>已选 {Object.keys(selected).length} 项</span>
        {onDiscussMaterial ? <Button variant="secondary" size="sm" disabled={!Object.keys(selected).length || changed || loading} onClick={() => {
          try { onDiscussMaterial(capture()); setMaterialError(null); }
          catch (error) { setMaterialError(error instanceof Error ? error.message : String(error)); }
        }}><YunbaoIcon name="chat_bubble" />在侧聊中核查</Button> : null}
        {onAttachMaterial || onChooseTarget || !isSnapshot ? <Button variant="secondary" size="sm" disabled={(!document && !collection) || !Object.keys(selected).length || changed || loading} onClick={() => {
          try { const material = capture(); if (isSnapshot && onChooseTarget) onChooseTarget(material); else setPreview(material); setMaterialError(null); setAttached(false); }
          catch (error) { setMaterialError(error instanceof Error ? error.message : String(error)); }
        }}><YunbaoIcon name={onChooseTarget || onAttachMaterial ? 'reply' : 'bookmark_add'} />{onChooseTarget ? '添加到对话' : onAttachMaterial ? '添加到当前对话' : '预览并收藏'}</Button> : null}
        {onChooseTarget ? <Button variant="secondary" size="sm" disabled={!Object.keys(selected).length || changed || loading} onClick={() => {
          try { onChooseTarget(capture()); setMaterialError(null); }
          catch (error) { setMaterialError(error instanceof Error ? error.message : String(error)); }
        }}>准备交接</Button> : null}
        {!isSnapshot && (onChooseTarget || onAttachMaterial) ? <Button variant="secondary" size="sm" disabled={!document || !Object.keys(selected).length || changed || loading} onClick={() => {
          try { setPreview(capture()); setMaterialError(null); }
          catch (error) { setMaterialError(error instanceof Error ? error.message : String(error)); }
        }}><YunbaoIcon name="bookmark_add" />收藏选中事项</Button> : null}
        {Object.keys(selected).length ? <Button variant="ghost" size="sm" onClick={() => setSelected({})}>取消选择</Button> : null}
        {onCreateExpert ? <Button variant="secondary" size="sm" disabled={!Object.keys(selected).length || changed || loading} onClick={createExpert}><YunbaoIcon name="person" />用于创建专家</Button> : null}
        {changed ? <><span>选中内容已变化，请重新核对。</span><Button variant="secondary" size="sm" onClick={() => { setSelectedDocumentId(identity ?? null); setSelected(Object.fromEntries(entries.filter((entry) => entry.id in selected).map((entry) => [entry.id, entry.updated_revision]))); }}>已核对当前内容</Button></> : null}
      </div>
      <div className="task-record-list">{rows.slice(0, limit).map((entry) => <EntryRow key={entry.id} entry={entry} selected={entry.id in selected}
        relationContext={relationContext}
        active={active} commentsReadOnly={commentsReadOnly} onDiscuss={onDiscussMaterial} onQuote={quoteMaterial}
        commentSource={nativeTask ? undefined : collection ? { sourceType: 'artifact', artifactId: collection.id, contentId: entry.id } : document && !snapshotLabel ? { sourceType: 'task_note', runId: document.run_id, documentId: document.id, entryId: entry.id, revision: document.revision } : undefined}
        onLocate={onLocate} onOpenPath={onOpenPath} onReadSource={onReadSource} onSelect={(checked) => { if (!Object.keys(selected).length) setSelectedDocumentId(identity ?? null); setSelected((current) => {
        const next = { ...current }; if (checked) next[entry.id] = entry.updated_revision; else delete next[entry.id]; return next;
      }); }} />)}</div>
      {!rows.length ? <p className="task-record-meta">此筛选下没有事项。</p> : null}
      {rows.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit((value) => value + 20)}>再显示 20 项</Button> : null}
    </> : content?.kind === 'experience' ? <div className="task-record-statement">{content.experience.content ? <TaskRecordAnnotations key={`${collection!.id}:${content.experience.selection_id}`} source={{ sourceType: 'artifact', artifactId: collection!.id, contentId: content.experience.selection_id }} active={active} readOnly={commentsReadOnly} onDiscuss={onDiscussMaterial} onQuote={quoteMaterial}><TaskNoteExperienceCard experience={content.experience} saved="museum" renderText={renderChatMarkdown} onSource={onReadSource}
      onUse={onChooseTarget ? material => {
        try { onChooseTarget(captureTaskNoteExperienceUse(capture(), material.use.purpose)); setMaterialError(null); }
        catch (error) { setMaterialError(error instanceof Error ? error.message : String(error)); }
      } : undefined} /></TaskRecordAnnotations> : <TaskNoteExcerptCard text={content.experience.text} comments>
        {open => <TaskRecordAnnotations key={`${collection!.id}:${content.experience.selection_id}`} source={{ sourceType: 'artifact', artifactId: collection!.id, contentId: content.experience.selection_id }} active={active && open} readOnly={commentsReadOnly} onDiscuss={onDiscussMaterial} onQuote={quoteMaterial}>{renderChatMarkdown(content.experience.text)}</TaskRecordAnnotations>}
      </TaskNoteExcerptCard>}
      {content.experience.content ? experienceActions : null}
      {onCreateExpert ? <Button variant="secondary" size="sm" disabled={loading} onClick={createExpert}><YunbaoIcon name="person" />用于创建专家</Button> : null}
      {content.experience.content ? <TaskNoteExperienceHistory origin={{ artifact_id: collection!.id }} active={active && !loading && !error} renderText={renderChatMarkdown} onSource={onReadLinkedSource} /> : null}
      <div className="task-check-response-actions">{onChooseTarget && !content.experience.content ? <Button variant="secondary" size="sm" onClick={() => {
      try { onChooseTarget(capture()); } catch (error) { setMaterialError(error instanceof Error ? error.message : String(error)); }
    }}><YunbaoIcon name="reply" />添加到对话</Button> : null}{onDiscussMaterial ? <Button variant="secondary" size="sm" disabled={loading} onClick={() => {
      try { onDiscussMaterial(capture()); setMaterialError(null); } catch (error) { setMaterialError(error instanceof Error ? error.message : String(error)); }
    }}><YunbaoIcon name="chat_bubble" />在侧聊中核查</Button> : null}</div>
      <details className="task-record-collection-provenance"><summary>来源与记录信息</summary>
        <p className="task-record-meta">收藏于 {time(collection!.created_at)} · 固定快照</p>
        <p className="task-record-meta">{taskNoteMaterialSourceLabel(content)}。仅收藏时选中范围，不代表整个任务。</p>
        <MaterialSourceCheck key={collection!.id} material={content} />
        {!content.experience.content ? content.experience.sources.map((source, index) => <Source key={index} source={source} onReadSource={onReadSource} />) : null}
        <div className="task-record-actions">{secondaryActions}</div>
      </details>
    </div> : !loading && !error ? <p className="task-record-empty">尚未整理。这里保留关键反馈、尝试和证据，不是会话流水。</p> : null}
      </div>
    </div>
  </div>;
}

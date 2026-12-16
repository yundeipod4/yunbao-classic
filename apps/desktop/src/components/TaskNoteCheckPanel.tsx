import { taskNoteEvidenceLabel } from './taskNoteLabels';
import { useId, useState, type CSSProperties, type ReactNode } from 'react';
import type { TaskNoteCheckFinding, TaskNoteCheckReport, TaskNoteCheckRef, TaskNoteEvolutionTarget, TaskNoteMaterial, TaskNotesDocument, TaskNoteSourceRef, YunbaoMessageEnvelope } from '@yunbao/workstation-shared-types';
import { Button } from './ui/Button';
import { Textarea } from './ui/Textarea';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { Statement } from './TaskNoteEvolutionReader';
import type { TaskNoteCheckControls } from './TaskNotesPanel';
import { captureTaskNoteCorrection, checkTaskNoteMaterialSize, taskNoteCorrectionUses, type TaskNoteCorrectionUse } from '../services/taskNoteMaterial';
import { projectTaskNoteCheckWork, type TaskNoteExecutionState } from './taskNoteExecution';
import { taskNoteStatusLabels } from './taskNoteRelations';
import './taskNoteEvolution.css';

interface CheckReadingActions {
  onInspect?: (target: TaskNoteEvolutionTarget) => void;
  onInspectWork?: (target: TaskNoteEvolutionTarget) => void;
  execution?: TaskNoteExecutionState | null;
  onOpenTaskCheck?: () => void;
  onSource?: (source: TaskNoteSourceRef, trigger: HTMLButtonElement) => void;
  renderText?: (text: string) => ReactNode;
  messages?: readonly YunbaoMessageEnvelope[];
  onAttach?: (material: TaskNoteMaterial) => boolean;
  onRespond?: (text: string, relatedIds: string[], sources?: TaskNoteSourceRef[], target?: TaskNoteEvolutionTarget) => Promise<boolean>;
  actionsDisabled?: boolean;
}

type ResponseKind = 'correct' | 'reasonable' | 'evidence';
interface FindingDraft {
  material?: Extract<TaskNoteMaterial, { kind: 'experience' }>;
  text: string;
  editing?: boolean;
  queued?: boolean;
  submittedId?: string;
  saving?: boolean;
  saved?: boolean;
  error?: string;
}
interface CheckDrafts {
  drafts: Record<string, FindingDraft>;
  changeDraft: (key: string, draft: FindingDraft) => void;
}

/** Both views share unsent input; check results still belong to the original document. */
export function useTaskNoteCheckDrafts(): CheckDrafts {
  const [drafts, setDrafts] = useState<Record<string, FindingDraft>>({});
  return { drafts, changeDraft: (key, draft) => setDrafts(current => ({ ...current, [key]: draft })) };
}

/** Same document and request owner; reading a finding never starts a check. */
export function TaskNoteCheckPanel({ document, onCheck, disabled = false, scopeLabel = '当前保留的任务来源', focus, draftState, renderReview, watchControl, ...actions }: {
  document: TaskNotesDocument | null;
  focus?: TaskNoteEvolutionTarget;
  draftState?: CheckDrafts;
  renderReview?: (guide: ReactNode, correction: ReactNode) => ReactNode;
  watchControl?: ReactNode;
} & Partial<TaskNoteCheckControls> & CheckReadingActions) {
  const checks = document?.checks ?? [];
  const latest = checks.at(-1);
  const [historyVisited, setHistoryVisited] = useState(false);
  const [historyLimit, setHistoryLimit] = useState(20);
  const [findingLimit, setFindingLimit] = useState(3);
  const [basisVisited, setBasisVisited] = useState(false);
  const localDrafts = useTaskNoteCheckDrafts();
  const draftActions = draftState ?? localDrafts;
  if (focus) {
    // A check of another stage cannot replace this one; a newer whole-task check can.
    const report = [...checks].reverse().find(item => !item.focus || item.focus.node_id === focus.node_id);
    // A focused request already owns this scope; an unscoped check cannot supply it.
    const findings = report?.findings.filter(item => (item.target ?? report.focus)?.node_id === focus.node_id) ?? [];
    const changed = (report?.focus && report.focus.report_revision !== focus.report_revision)
      || findings.some(item => item.target && item.target.report_revision !== focus.report_revision);
    const nodeReport = document?.evolution?.nodes.find(node => node.id === focus.node_id)?.reports.at(-1);
    const evidence = nodeReport?.evidence_refs.map(ref => document!.entries.find(entry => entry.id === ref.entry_id)?.evidence.find(item => item.id === ref.evidence_id)).filter(item => item !== undefined) ?? [];
    const failedCount = evidence.filter(item => item.outcome === 'failed').length;
    const renderEvidence = (item: typeof evidence[number], index: number) => <li key={index}>
      <strong>{item.scope}</strong>
      <span className="task-review-signal-state" data-tone={item.outcome === 'failed' ? 'failed' : item.outcome === 'reported' || item.outcome === 'passed' ? 'recorded' : 'unknown'}>
        {taskNoteEvidenceLabel(item)}
      </span>
    </li>;
    const primary = findings[0];
    const scopedCheck = Boolean(primary || report?.focus?.node_id === focus.node_id);
    const noFinding = report?.focus?.node_id === focus.node_id && !report.findings.length
      ? '这段暂未发现问题，交付仍需单独验收' : null;
    const wholeTaskCheck = [...checks].reverse().find(item => !item.focus);
    const existingCheck = !findings.length && wholeTaskCheck?.findings.length && actions.onOpenTaskCheck
      ? <Button variant="ghost" size="sm" onClick={actions.onOpenTaskCheck}>查看已有任务检查<YunbaoIcon name="arrow_forward" /></Button> : null;
    const check = onCheck ? <Button variant="secondary" size="sm" className="task-check-start" disabled={disabled} onClick={() => { void onCheck(focus); }}>{report?.focus || findings.length ? '重新分析这一段' : '分析这一段，给出建议'}</Button> : null;
    const guide = <section className="task-review-brief" aria-label="本段判断">
      {scopedCheck ? <div className="task-review-brief-heading"><strong><YunbaoIcon name="help" role="metadata" />本段判断</strong><span className="task-record-meta">{primary ? '检查建议 · 待核对' : '检查结果 · 待核对'}</span></div> : null}
      {primary || noFinding ? <h4>{primary?.conclusion.text ?? noFinding}</h4> : null}
      {changed ? <p className="task-check-attention">这段已有新解释，以下保留上次检查的判断。</p> : null}
      {!changed && scopedCheck && report && document!.revision > report.created_revision ? <p className="task-record-meta">记录已有后续变化，建议仍基于上次检查。</p> : null}
      {nodeReport ? <>
        <div className="task-review-signals" aria-label="结果与待核对范围">
          {evidence.length || nodeReport.result ? <section className="task-review-signal" data-kind="result" aria-label="已记录结果">
            <h5><YunbaoIcon name="description" role="metadata" />已记录结果{evidence.length ? <span data-has-failure={failedCount > 0}>{evidence.length} 项{failedCount ? ` · ${failedCount} 项失败` : ''}</span> : null}</h5>
            <ul>{evidence.length ? evidence.slice(0, 2).map(renderEvidence) : <li><strong>{nodeReport.result!.text}</strong><span className="task-review-signal-state">已记录，核验范围见依据</span></li>}</ul>
            {evidence.length > 2 ? <details><summary>还有 {evidence.length - 2} 项结果</summary>
              <ul>{evidence.slice(2).map(renderEvidence)}</ul>
            </details> : null}
          </section> : null}
          {nodeReport.remaining_questions.length ? <section className="task-review-signal" data-kind="pending" aria-label="仍待核对">
            <h5><YunbaoIcon name="circle-empty" role="metadata" />仍待核对<span>{nodeReport.remaining_questions.length} 项</span></h5>
            <ul>{nodeReport.remaining_questions.slice(0, 2).map((question, index) => <li key={index}>{question.text}</li>)}</ul>
            {nodeReport.remaining_questions.length > 2 ? <details><summary>还有 {nodeReport.remaining_questions.length - 2} 项待核对</summary>
              <ul>{nodeReport.remaining_questions.slice(2).map((question, index) => <li key={index}>{question.text}</li>)}</ul>
            </details> : null}
          </section> : null}
        </div>
        {!evidence.length && !nodeReport.result ? <p className="task-record-meta">本段结果尚未记录。</p> : null}
        {!nodeReport.remaining_questions.length ? <p className="task-record-meta">尚无已记录疑问，不代表已验收。</p> : null}
      </> : null}
      {primary || existingCheck || check ? <div className="task-review-next">{primary ? <YunbaoIcon name="arrow_forward" role="metadata" /> : null}<div>{primary ? <strong>{primary.next_step.kind === 'human_decision' ? '建议你决定' : '建议下一步'}</strong> : null}
        {primary ? <p>{primary.next_step.text}</p> : <div className="task-check-response-actions">{existingCheck}{check}</div>}
      </div></div> : null}
      {findings.length > 1 ? <p className="task-record-meta">共 {findings.length} 条建议</p> : null}
      {scopedCheck && report ? <details className="task-review-check-basis" onToggle={event => { if (event.currentTarget.open) setBasisVisited(true); }}><summary>本次分析范围与依据</summary>
        <p className="task-record-meta">检查截至 {new Date(report.source_range.captured_at).toLocaleString()} · {report.source_range.coverage === 'partial' ? '部分来源' : '当时保留的来源'}</p>
        {basisVisited ? <>{findings.slice(0, findingLimit).map(finding => <section key={finding.id} data-check-comparison={finding.id}>
          {findings.length > 1 ? <h4>{finding.conclusion.text}</h4> : null}
          <CheckWorkSummary work={projectTaskNoteCheckWork(document!, report, finding, actions.execution)} onInspect={actions.onInspectWork} />
          <section><h4>对主交付的影响 · 检查解释，待核对</h4><Statement value={finding.impact} {...actions} /></section>
          <section><h4>原约定</h4><Statement value={finding.agreement} {...actions} /></section>
          <section><h4>实际变化</h4><Statement value={finding.change} {...actions} /></section>
          <details><summary>判断与建议的依据</summary><Statement value={finding.conclusion} {...actions} /><Statement value={finding.next_step} {...actions} /></details>
        </section>)}
          {findings.length > findingLimit ? <Button variant="ghost" size="sm" onClick={() => setFindingLimit(value => value + 3)}>查看更多本段建议</Button> : null}
        </> : null}
        {primary ? check : null}
        {report.focus?.node_id === focus.node_id && report.unknowns.length ? <section><h4>仍缺哪些信息</h4>{report.unknowns.map((value, index) => <Statement key={index} value={value} {...actions} />)}</section> : null}
      </details> : null}
    </section>;
    const correction = <section aria-label="本段检查与纠偏">
      {findings.length ? <>{findings.slice(0, findingLimit).map(finding => {
        const checkRef = { request_id: report!.request_id, finding_id: finding.id };
        const uses = taskNoteCorrectionUses(document!, actions.messages ?? [], checkRef);
        return <div className="task-review-correction" key={`${report!.request_id}:${finding.id}`}>
          {findings.length > 1 ? <strong>{finding.conclusion.text}</strong> : null}
          <FindingActions finding={finding} checkRef={checkRef} document={document!} uses={uses} prepared {...actions} {...draftActions} />
          {uses.length ? <CorrectionFollowups uses={uses} {...actions} /> : null}
        </div>;
      })}{findings.length > findingLimit ? <Button variant="ghost" size="sm" onClick={() => setFindingLimit(value => value + 3)}>查看更多本段建议</Button> : null}</>
        : <><p>{noFinding}</p><div className="task-check-response-actions">{existingCheck}{check}</div></>}
      {!onCheck && !actions.onAttach && !actions.onRespond ? <p className="task-record-meta">当前只能阅读已保存的判断，不能发起检查或发送。</p> : null}
    </section>;
    return <>{renderReview ? renderReview(guide, correction) : <>{guide}{correction}</>}</>;
  }
  return <section className="task-check" aria-label="任务体检" tabIndex={-1}>
    <div className="task-check-heading"><strong>任务体检</strong>
      {onCheck ? <Button variant="secondary" size="sm" className="task-check-start" disabled={disabled} onClick={() => { void onCheck(); }}>检查一次</Button> : null}</div>
    {onCheck ? <p className="task-record-meta">本次：{scopeLabel}</p> : null}
    {watchControl}
    {latest ? <>
      {document!.revision > latest.created_revision ? <p className="task-check-attention">记录已有后续变化，以下仍是上次检查的判断。</p> : null}
      <CheckReport key={latest.request_id} report={latest} document={document!} {...actions} {...draftActions} />
      {checks.length > 1 ? <details className="task-check-history" onToggle={event => { if (event.currentTarget.open) setHistoryVisited(true); }}><summary>过去检查 · {checks.length - 1} 次</summary>
        {historyVisited ? <>{checks.slice(0, -1).reverse().slice(0, historyLimit).map(report => <CheckReport key={report.request_id} report={report} document={document!} historical {...actions} {...draftActions} />)}
          {checks.length - 1 > historyLimit ? <Button variant="ghost" size="sm" onClick={() => setHistoryLimit(value => value + 20)}>继续查看过去检查</Button> : null}</> : null}
      </details> : null}
    </> : <p className="task-record-meta">尚未检查。默认仅手动分析，已有记录不会被清空。</p>}
  </section>;
}

function CheckReport({ report, document, historical, ...actions }: {
  report: TaskNoteCheckReport; document: TaskNotesDocument; historical?: boolean;
} & CheckReadingActions & CheckDrafts) {
  const [limit, setLimit] = useState(3);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [unknownsVisited, setUnknownsVisited] = useState(false);
  const [compactionsVisited, setCompactionsVisited] = useState(false);
  const [compactionLimit, setCompactionLimit] = useState(20);
  const compactions = report.source_range.compactions ?? [];
  const [documentsVisited, setDocumentsVisited] = useState(false);
  const documents = report.document_reads ?? [];
  const readCount = documents.filter(read => read.status === 'read').length;
  return <div className="task-check-report" data-check-request={report.request_id}>
    <p className="task-record-meta">{historical ? '历史检查' : '检查截至'} · {new Date(report.source_range.captured_at).toLocaleString()} · {report.source_range.coverage === 'partial' ? '部分来源' : '当时保留的来源'}</p>
    {compactions.length ? <details className="task-check-scope" onToggle={event => { if (event.currentTarget.open) setCompactionsVisited(true); }}><summary>{`本次可定位 ${compactions.length} 次压缩`}</summary>
      {compactionsVisited ? <>
        <p className="task-record-meta">仅指本次来源范围，不是历史总数；压缩位置不说明目标已遗忘或产生支线。</p>
        {compactions.slice().reverse().slice(0, compactionLimit).map((event, index) => <div className="task-record-actions" key={event.key.message_id}>
          <span className="task-record-meta">{event.time || '时间未记录'}</span>
          {actions.onSource ? <Button variant="ghost" size="sm" onClick={click => actions.onSource!({ key: event.key, excerpt: '上下文压缩' }, click.currentTarget)}>{`查看压缩位置 · ${compactions.length - index}`}</Button> : <span className="task-record-meta">此宿主未提供来源阅读</span>}
        </div>)}
        {compactions.length > compactionLimit ? <Button variant="ghost" size="sm" onClick={() => setCompactionLimit(value => value + 20)}>查看更早的压缩位置</Button> : null}
      </> : null}
    </details> : null}
    {documents.length ? <details className="task-check-scope" onToggle={event => { if (event.currentTarget.open) setDocumentsVisited(true); }}>
      <summary>{readCount ? `本次回读 ${readCount} 份文档${documents.length > readCount ? ` · ${documents.length - readCount} 份未读` : ''}` : `${documents.length} 份文档未读到`}</summary>
      {documentsVisited ? <>
        <p className="task-record-meta">保留本次实际选入的原文；文件的新内容不自动成为已确认目标。</p>
        {documents.map(read => <div className="task-record-statement" key={JSON.stringify(read.key)}>
          <p>{read.title} · {read.status === 'unavailable' ? '未读取' : read.segments.reduce((total, part) => total + part.last_line - part.first_line + 1, 0) === read.total_lines ? '原文已选入' : '部分原文'}</p>
          {actions.onSource ? <Button variant="ghost" size="sm" onClick={click => actions.onSource!({ key: read.key, excerpt: read.segments[0]?.text.slice(0, 160) ?? '' }, click.currentTarget)}>{read.status === 'unavailable' ? '查看读取缺口' : '查看本次原文'}</Button> : <p className="task-record-meta">此宿主未提供来源阅读。</p>}
        </div>)}
      </> : null}
    </details> : null}
    <details className="task-check-scope" onToggle={event => setScopeOpen(event.currentTarget.open)}><summary>覆盖范围与限制</summary>
      {scopeOpen ? <>
        <p className="task-record-meta">{report.range ? '明确选择的对话范围' : '当时可读取的任务范围'}{report.entry_ids ? ` · 仅 ${report.entry_ids.length} 项所选事项` : ''}{report.focus ? ' · 仅所选阶段' : ''}。不是全部历史或完整执行审计。</p>
        {report.source_range.input_selection ? <p className="task-record-meta">本次实际纳入 {report.source_range.input_selection.included_sources.length} 个来源；省略 {report.source_range.input_selection.omitted_source_count} 个普通过程来源和 {report.source_range.input_selection.omitted_report_count} 份历史解释。</p> : null}
        {report.source_range.limitations.map((text, index) => <p className="task-record-meta" key={index}>{text}</p>)}
      </> : null}
    </details>
    {report.findings.length ? <ul className="task-check-findings">{report.findings.slice(0, limit).map(finding => <Finding key={finding.id} finding={finding} report={report} checkRef={{ request_id: report.request_id, finding_id: finding.id }} document={document} {...actions} />)}</ul>
      : <p>这次检查的范围内暂未发现问题。交付是否通过，要看验收结果。</p>}
    {report.findings.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(report.findings.length)}>再看 {report.findings.length - limit} 条发现</Button> : null}
    {report.unknowns.length ? <details className="task-check-unknowns" onToggle={event => { if (event.currentTarget.open) setUnknownsVisited(true); }}><summary>仍缺哪些信息 · {report.unknowns.length}</summary>
      {unknownsVisited ? report.unknowns.map((value, index) => <Statement key={index} value={value} {...actions} />) : null}</details> : null}
  </div>;
}

function Finding({ finding, report, checkRef, document, ...actions }: { finding: TaskNoteCheckFinding; report: TaskNoteCheckReport; checkRef: TaskNoteCheckRef; document: TaskNotesDocument } & CheckReadingActions & CheckDrafts) {
  const [open, setOpen] = useState(false);
  const [visited, setVisited] = useState(false);
  const detailsId = useId();
  const node = finding.target ? document.evolution?.nodes.find(node => node.id === finding.target!.node_id) : null;
  const changed = node && node.reports.at(-1)?.created_revision !== finding.target?.report_revision;
  const uses = taskNoteCorrectionUses(document, actions.messages ?? [], checkRef);
  const work = visited ? projectTaskNoteCheckWork(document, report, finding, actions.execution) : [];
  return <li className="task-check-finding" data-check-finding={finding.id}>
    <button type="button" className="task-check-title" aria-expanded={open} aria-controls={detailsId} onClick={() => { setVisited(true); setOpen(value => !value); }}>
      <span><span className="task-check-attention">待核对判断</span><strong>{finding.conclusion.text}</strong></span>
      <YunbaoIcon name="chevron_right" role="metadata" className="task-evolution-chevron" /></button>
    {uses.length ? <p className="task-check-attention">纠偏回查 · {useLabels[uses.at(-1)!.state]}</p> : null}
    <div id={detailsId} className={`task-evolution-local${open ? ' is-open' : ''}`} aria-hidden={!open} inert={!open}>
      <div className="task-evolution-local-inner">{visited ? <div className="task-evolution-local-content">
        <CheckWorkSummary work={work} onInspect={actions.onInspectWork} />
        {work.length ? <h4>对主交付的影响 · 检查解释，待核对</h4> : null}
        <p>{finding.impact.text}</p>
        <p className="task-check-next"><span>{finding.next_step.kind === 'human_decision' ? '建议你决定' : '建议下一步'}</span>{finding.next_step.text}</p>
        <section><h4>原约定</h4><Statement value={finding.agreement} {...actions} /></section>
        <section><h4>实际变化</h4><Statement value={finding.change} {...actions} /></section>
        <details><summary>判断与建议的依据</summary><Statement value={finding.conclusion} {...actions} /><Statement value={finding.impact} {...actions} /><Statement value={finding.next_step} {...actions} /></details>
        {node && actions.onInspect ? <Button variant="ghost" size="sm" onClick={() => actions.onInspect!(finding.target!)}>查看对应阶段 · {node.title}</Button> : null}
        {changed ? <p className="task-record-meta">该段已有后续解释；阶段入口查看当前脉络，本发现保留检查时的原依据。</p> : null}
        <FindingActions finding={finding} checkRef={checkRef} document={document} uses={uses} {...actions} />
        {uses.length ? <CorrectionFollowups uses={uses} {...actions} /> : null}
      </div> : null}</div>
    </div>
  </li>;
}

function CheckWorkSummary({ work, onInspect }: { work: ReturnType<typeof projectTaskNoteCheckWork>; onInspect?: CheckReadingActions['onInspectWork'] }) {
  if (!work.length) return null;
  const mostRounds = Math.max(0, ...work.map(item => item.roundCount ?? 0));
  return <section aria-label="相关工作与投入">
    <h4>相关工作 · 已知投入</h4>
    <p className="task-record-meta">检查时记录。条长按已关联回合同尺度比较，不是工时、完成率或优先级。</p>
    <ul className="task-check-work-list">{work.slice(0, 4).map(item => <CheckWork key={item.target.node_id} work={item} mostRounds={mostRounds} onInspect={onInspect} />)}</ul>
    {work.length > 4 ? <details><summary>另 {work.length - 4} 项相关工作</summary>
      <ul className="task-check-work-list">{work.slice(4).map(item => <CheckWork key={item.target.node_id} work={item} mostRounds={mostRounds} onInspect={onInspect} />)}</ul>
    </details> : null}
  </section>;
}

function CheckWork({ work, mostRounds, onInspect }: { work: ReturnType<typeof projectTaskNoteCheckWork>[number]; mostRounds: number; onInspect?: CheckReadingActions['onInspectWork'] }) {
  return <li className="task-check-work" data-check-work={work.target.node_id}>
    <strong>{work.title}</strong>
    <span className="task-evolution-status" data-status={work.status}>{taskNoteStatusLabels[work.status]}
      {work.remainingQuestionCount ? ` · ${work.remainingQuestionCount} 项待核对` : null}</span>
    <div className="task-check-work-rounds">{work.roundCount === null ? <span>回合尚未关联</span>
      : <><strong>{work.roundCount}</strong><span>已知回合</span></>}</div>
    {work.roundCount !== null && mostRounds > 0 ? <span className="task-check-work-bar" aria-hidden="true"
      style={{ '--record-round-share': work.roundCount / mostRounds } as CSSProperties}><span /></span> : null}
    {onInspect ? <Button variant="ghost" size="sm" onClick={() => onInspect(work.target)}>查看当前脉络<YunbaoIcon name="arrow_forward" /></Button> : null}
  </li>;
}

const useLabels: Record<TaskNoteCorrectionUse['state'], string> = {
  proposed: '已提出，后续行动待核对', responded: '已有回应，行动仍待核对',
  acted: '已见行动，验证仍待核对', verified: '本次关联范围已核验',
};

/** One inline choice; the original input and observation owners perform the writes. */
function FindingActions({ finding, checkRef, document, uses, drafts, changeDraft, prepared = false, ...actions }: {
  finding: TaskNoteCheckFinding; checkRef: TaskNoteCheckRef; document: TaskNotesDocument; uses: TaskNoteCorrectionUse[]; prepared?: boolean;
} & CheckReadingActions & CheckDrafts) {
  const createDraft = (next: ResponseKind): FindingDraft => {
    try { return { text: '', ...(next === 'correct' ? { material: captureTaskNoteCorrection(document, checkRef, new Date().toISOString()) } : {}) }; }
    catch (error) { return { text: '', error: error instanceof Error ? error.message : String(error) }; }
  };
  const [kind, setKind] = useState<ResponseKind | null>(prepared ? 'correct' : null);
  const [preparedDraft] = useState(() => prepared ? createDraft('correct') : undefined);
  const [previewOpen, setPreviewOpen] = useState(false);
  const controlsId = useId();
  const keyFor = (value: ResponseKind) => JSON.stringify([document.id, checkRef, value]);
  const key = kind ? keyFor(kind) : '';
  const draft = kind ? drafts[key] ?? (kind === 'correct' ? preparedDraft : undefined) : undefined;
  const submitted = draft?.submittedId ? uses.find(use => use.material_id === draft.submittedId) : null;
  const choose = (next: ResponseKind) => {
    setKind(next); setPreviewOpen(false);
    if (drafts[keyFor(next)]) return;
    changeDraft(keyFor(next), createDraft(next));
  };
  const transfer = () => {
    if (!draft?.material || !actions.onAttach || actions.actionsDisabled || draft.queued) return;
    const material = structuredClone(draft.material);
    material.experience.selection_id = crypto.randomUUID();
    if (draft.text.trim()) material.experience.text += `\n\n### 用户补充指示\n${draft.text.trim()}`;
    try {
      checkTaskNoteMaterialSize([material]);
      if (!actions.onAttach(material)) throw new Error('未能交给输入器，草稿仍保留，请核对后重试。');
      changeDraft(key, { ...draft, queued: true, submittedId: material.experience.selection_id, error: undefined });
    } catch (error) { changeDraft(key, { ...draft, error: error instanceof Error ? error.message : String(error) }); }
  };
  const respond = async () => {
    if (!draft?.text.trim() || !actions.onRespond || actions.actionsDisabled || draft.saving || draft.saved || !kind) return;
    changeDraft(key, { ...draft, saving: true, error: undefined });
    let saved = false; let error: string | undefined;
    try {
      saved = await actions.onRespond(`${kind === 'reasonable' ? '人工判断：这次是合理调整' : '补充依据（不是已验证结论）'}\n针对：${finding.conclusion.text}\n${draft.text.trim()}`,
        [...new Set(finding.requirement_refs.map(ref => ref.entry_id))], finding.conclusion.sources, finding.target ?? undefined);
      if (!saved) error = '尚未保存，内容仍保留，请核对后重试。';
    } catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
    changeDraft(key, { ...draft, saving: false, saved, error });
  };
  if (!actions.onAttach && !actions.onRespond) return null;
  return <section className="task-check-response" aria-label="处理这条发现">
    <div className="task-check-response-actions">
      {actions.onAttach && (!prepared || kind !== 'correct') ? <Button variant="secondary" size="sm" disabled={actions.actionsDisabled} aria-expanded={kind === 'correct'} aria-controls={controlsId} onClick={() => choose('correct')}>准备纠偏</Button> : null}
      {actions.onRespond ? <><Button variant="ghost" size="sm" disabled={actions.actionsDisabled} aria-expanded={kind === 'reasonable'} aria-controls={controlsId} onClick={() => choose('reasonable')}>这是合理调整</Button>
        <Button variant="ghost" size="sm" disabled={actions.actionsDisabled} aria-expanded={kind === 'evidence'} aria-controls={controlsId} onClick={() => choose('evidence')}>补充依据</Button></> : null}
    </div>
    <div id={controlsId} className={`task-evolution-local${kind ? ' is-open' : ''}`} aria-hidden={!kind} inert={!kind}>
      <div className="task-evolution-local-inner">{kind && draft ? <div className="task-evolution-local-content">
        {kind === 'correct' ? <>
          <strong>只调整这一处，保留原目标与有效成果</strong><p>{finding.next_step.text}</p>
          <p className="task-record-meta">可把原约定、发现的问题和核对方法带回主对话，编辑后再发送。</p>
          {draft.material ? <details onToggle={event => setPreviewOpen(event.currentTarget.open)}><summary>查看带回内容与来源</summary>
            {previewOpen ? <>{actions.renderText ? actions.renderText(draft.material.experience.text) : <p>{draft.material.experience.text}</p>}
              <Statement value={{ text: '这份草稿使用的原依据', basis: 'source', sources: draft.material.experience.sources }} {...actions} /></> : null}</details> : null}
          {!draft.editing ? <Button variant="ghost" size="sm" onClick={() => changeDraft(key, { ...draft, editing: true })}>补充一句指示（可选）</Button> : null}
        </> : <p className="task-record-meta">{kind === 'reasonable' ? '说明为什么是合理调整，留作下次整理的依据；只更正记录判断，不改变任务执行。' : '补一句判断和可核对的出处，保存到原记录；不会直接核销问题。'}</p>}
        {kind !== 'correct' || draft.editing ? <label className="task-check-response-input">{kind === 'correct' ? '补充指示' : kind === 'reasonable' ? '理由' : '依据与出处'}
          <Textarea value={draft.text} maxLength={4000} disabled={draft.saving || actions.actionsDisabled} onChange={event => changeDraft(key, { ...draft, text: event.target.value, queued: false, saved: false, error: undefined })} /></label> : null}
        {draft.error ? <p role="alert" className="task-record-error">{draft.error}</p> : null}
        {draft.queued ? <p role="status" className="task-record-meta">{submitted ? '已带回并发送，后续核对见下方。' : '已交给主对话输入器，尚未发送；核对输入框后发送，才记为“已提出”。'}</p> : null}
        {draft.saved ? <p role="status" className="task-record-meta">已保存到原记录。下次更新会核对这条意见；不表示问题已解决。</p> : null}
        <div className="task-check-response-actions">
          {kind === 'correct' ? <Button variant="secondary" size="sm" className="task-check-start" disabled={actions.actionsDisabled || draft.queued || !draft.material} onClick={transfer}>带回主对话</Button>
            : <Button variant="secondary" size="sm" disabled={actions.actionsDisabled || draft.saving || draft.saved || !draft.text.trim()} onClick={() => { void respond(); }}>{draft.saving ? '保存中…' : '保存到记录'}</Button>}
          <Button variant="ghost" size="sm" onClick={() => setKind(null)}>收起</Button>
        </div>
      </div> : null}</div>
    </div>
  </section>;
}

function CorrectionFollowups({ uses, ...actions }: { uses: TaskNoteCorrectionUse[] } & CheckReadingActions) {
  const [limit, setLimit] = useState(20);
  return <section className="task-check-followups" aria-label="纠偏回查">
    <h4>纠偏后，实际发生了什么</h4>
    {uses.slice(-limit).map(use => {
      const entryCount = new Set(use.currentFollowups.map(followup => followup.entry.id)).size;
      return <div key={JSON.stringify([use.source.key, use.material_id])} className="task-check-followup">
        <strong>{useLabels[use.state]}</strong>
        {use.ambiguous ? <p className="task-record-meta">同一范围有多处回查，无法判定先后；保持待核对，不按事项排列猜已解决。</p> : null}
        {actions.onSource ? <Button variant="ghost" size="sm" onClick={event => actions.onSource!(use.source, event.currentTarget)}>查看纠偏原消息</Button> : null}
        {use.currentFollowups.length ? use.currentFollowups.map((latest, index) => <div key={JSON.stringify([latest.entry.id, latest.review.requirement_ref ?? null])}>
          {entryCount > 1 && use.currentFollowups[index - 1]?.entry.id !== latest.entry.id ? <h4>{latest.entry.title}</h4> : null}
          {latest.review.correction?.response ? <section><h4>助手回应</h4><Statement value={latest.review.correction.response} {...actions} /></section> : null}
          {latest.review.correction?.action ? <section><h4>后续行动</h4><Statement value={latest.review.correction.action} {...actions} /></section> : <p className="task-record-meta">尚无已关联的实际行动；回应不算行动。</p>}
          <Statement value={latest.review} {...actions} />
          {latest.review.evidence_ids.map(id => {
            const proof = latest.entry.evidence.find(item => item.id === id)!;
            return <p className="task-record-meta" key={id}>{proof.scope} · {proof.outcome === 'passed' ? '该范围证据通过' : '该范围仍未通过核验'}</p>;
          })}
          {latest.review.remaining_questions.map((value, index) => <Statement key={index} value={value} {...actions} />)}
        </div>) : <p className="task-record-meta">原 User 消息已接收。下次“更新记录”会回查后续回应、行动与验证；不会因时间相邻自动认定已采纳。</p>}
      </div>;
    })}
    {uses.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 20)}>查看更早的纠偏</Button> : null}
  </section>;
}

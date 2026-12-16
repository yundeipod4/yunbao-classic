import { useId, useRef, useState, type ReactNode } from 'react';
import type { TaskNoteEntry, TaskNoteExperience, TaskNoteExperienceCandidates, TaskNoteReview, TaskNoteSourceRef, TaskNoteStatement, TaskNotesDocument, YunbaoMessageEnvelope } from '@yunbao/workstation-shared-types';
import { Button } from './ui/Button';
import { Textarea } from './ui/Textarea';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { TaskNoteExperienceLinkStatus } from './TaskNoteExperienceLinkStatus';
import { captureTaskNoteExperienceUse, taskNoteExperienceCarriers, taskNoteExperienceKinds, taskNoteExperienceMakeLabel, taskNoteExperienceText, taskNoteExperienceUses, type TaskNoteExperienceUse } from '../services/taskNoteMaterial';

export interface TaskNoteExperienceDraft extends TaskNoteExperienceCandidates {
  instruction?: string;
  editedIds?: string[];
  saved?: Record<string, 'record' | 'museum'>;
  editors?: Record<string, string>;
}
interface CardProps {
  experience: TaskNoteExperience;
  showHeading?: boolean;
  showWhenToUse?: boolean;
  extractionReason?: string | null;
  disabled?: boolean;
  saved?: 'record' | 'museum';
  renderText?: (text: string) => ReactNode;
  onSource?: (ref: TaskNoteSourceRef, trigger: HTMLButtonElement) => void;
  onChange?: (experience: TaskNoteExperience) => void;
  editorBody?: string;
  onEditorChange?: (body: string | undefined) => void;
  onSave?: (experience: TaskNoteExperience) => Promise<string | null>;
  onCollect?: (experience: TaskNoteExperience) => Promise<string | null>;
  onUse?: (material: ReturnType<typeof captureTaskNoteExperienceUse>) => void;
}

/** Display concrete output first; conditions and evidence are the next layer. */
export function TaskNoteExperienceCard({ experience, showHeading = true, showWhenToUse = true, extractionReason, disabled, saved, renderText, onSource, onChange, editorBody, onEditorChange, onSave, onCollect, onUse }: CardProps) {
  const content = experience.content!;
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(content.body);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedHere, setSavedHere] = useState<'record' | 'museum' | null>(null);
  const flight = useRef(false);
  const destination = saved ?? savedHere;
  const isEditing = onEditorChange ? editorBody !== undefined : editing;
  const currentBody = onEditorChange ? editorBody ?? content.body : body;
  const text = (value: string) => renderText ? renderText(value) : <p>{value}</p>;
  const use = (purpose: 'reference' | 'make') => {
    try { onUse?.(captureTaskNoteExperienceUse({ kind: 'experience', experience }, purpose)); setError(null); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
  };
  const persist = async (where: 'record' | 'museum') => {
    if (flight.current || destination) return;
    flight.current = true; setPending(true); setError(null);
    try {
      const result = await (where === 'record' ? onSave?.(experience) : onCollect?.(experience));
      if (result) setSavedHere(where);
      else setError('尚未确认保存，内容仍保留，请核对上方提示后重试。');
    } catch (failure) { setError(`保存未确认：${failure instanceof Error ? failure.message : String(failure)}。内容仍保留。`); }
    finally { flight.current = false; setPending(false); }
  };
  return <article className="task-experience-card" data-experience-candidate={experience.selection_id}>
    {showHeading ? <><div className="task-experience-heading"><span className="task-experience-kind"><YunbaoIcon name="description" role="metadata" />{taskNoteExperienceKinds[content.kind]}</span><span className="task-record-meta task-experience-state">{destination || experience.reference ? '已保存素材，尚不表示生效' : '提炼建议 · 待你核对'}</span></div>
      <h4>{content.title}</h4></> : null}
    {showWhenToUse ? <p className="task-experience-scene"><span>适用时机</span>{content.when_to_use}</p> : null}
    <section className="task-experience-body" aria-label="具体内容">
      <div className="task-experience-body-heading">
        <span className="task-experience-output-mark"><YunbaoIcon name="description" /></span>
        <div><span className="task-record-meta">建议产物</span><strong>{taskNoteExperienceKinds[content.kind]}</strong></div>
        {onChange && !isEditing && !destination ? <Button size="sm" variant="ghost" disabled={disabled || pending} onClick={() => { setBody(content.body); setEditing(true); onEditorChange?.(content.body); }}><YunbaoIcon name="edit" />编辑具体内容</Button> : null}
      </div>
      {isEditing ? <div className="task-experience-edit"><label>调整具体内容<Textarea value={currentBody} maxLength={16000} onChange={event => { setBody(event.target.value); onEditorChange?.(event.target.value); }} /></label>
      <div className="task-check-response-actions"><Button size="sm" variant="secondary" disabled={disabled || !currentBody.trim()} onClick={() => {
        const changed = { ...content, body: currentBody }; const { reference: _reference, ...draft } = experience;
        onChange?.({ ...draft, selection_id: crypto.randomUUID(), content: changed, text: taskNoteExperienceText(changed) }); setEditing(false);
      }}>保留调整稿</Button><Button size="sm" variant="ghost" onClick={() => { setEditing(false); onEditorChange?.(undefined); }}>放弃调整</Button></div></div>
        : <div className="task-experience-output">{text(content.body)}</div>}
    </section>
    <div className="task-experience-recommendation">
      <span className="task-record-meta">推荐用法</span><strong>{taskNoteExperienceCarriers[content.recommendation.carrier]}</strong>
      {onUse ? <Button size="sm" variant="ghost" disabled={isEditing} onClick={() => use('make')}><YunbaoIcon name="description" />{taskNoteExperienceMakeLabel(content)}</Button> : null}
    </div>
    {content.result ? <p className="task-record-meta">已记录结果（不表示复用已有效）：{content.result.text}</p> : <p className="task-check-attention">结果尚未核验{content.unknowns[0] ? ` · ${content.unknowns[0]}` : ' · 先保留做法，使用后再核对。'}</p>}
    <div className="task-check-response-actions task-experience-actions">
      {onSave && !destination ? <Button size="sm" variant="secondary" className="task-check-start" disabled={disabled || pending || isEditing} onClick={() => { void persist('record'); }}>保存到本次记录</Button> : null}
      {onCollect && !destination ? <Button size="sm" variant="secondary" disabled={disabled || pending || isEditing} onClick={() => { void persist('museum'); }}><YunbaoIcon name="bookmark_add" />收藏到博物馆</Button> : null}
      {onUse ? <Button size="sm" variant="ghost" disabled={isEditing} onClick={() => use('reference')}><YunbaoIcon name="reply" />作为参考带回对话</Button> : null}
    </div>
    {onUse ? <p className="task-record-meta">先预览，再附到你选择的输入框；不会自动发送或启用。</p> : null}
    {destination ? <p className="task-record-meta" role="status">{destination === 'record' ? '已保存到本次任务记录 · 可在下方“已保存经验”找回。' : '已收藏到博物馆 · 收藏不表示已启用或有效。'}</p> : null}
    {error ? <p role="alert" className="task-record-error">{error}</p> : null}
    <details className="task-experience-basis"><summary>适用条件、前提与依据</summary>
      <p>{content.scenario}</p>
      <section><strong>推荐理由</strong><p>{content.recommendation.reason}</p></section>
      {[['适用条件', content.applicable_when], ['不适用', content.not_applicable_when], ['不要重复的路径', content.failed_paths], ['制作前提', content.recommendation.requirements], ['怎样核对', content.recommendation.verification], ['尚缺什么', content.unknowns]].map(([label, items]) =>
        (items as string[]).length ? <section key={label as string}><strong>{label}</strong><ul>{(items as string[]).map((item, index) => <li key={index}>{item}</li>)}</ul></section> : null)}
      {content.recommendation.location ? <p>补充位置：{content.recommendation.location}</p> : null}
      {content.recommendation.trigger ? <p>使用时机：{content.recommendation.trigger}</p> : null}
      <p><strong>已记录结果</strong> · {content.result?.text ?? '未记录同范围结果，不能当作已验证方法。'}</p>
      {experience.sources.map((ref, index) => <div className="task-record-source" key={index}><blockquote>{ref.excerpt}</blockquote>
        {onSource ? <Button variant="ghost" size="sm" onClick={event => onSource(ref, event.currentTarget)}>查看原来源</Button> : null}</div>)}
      {extractionReason ? <section><strong>提炼说明</strong><p>{extractionReason}</p></section> : null}
    </details>
  </article>;
}

export function TaskNoteExperiencePanel({ draft, disabled, generating, onExtract, onChange, ...actions }: Omit<CardProps, 'experience' | 'onChange' | 'saved' | 'editorBody' | 'onEditorChange'> & {
  draft: TaskNoteExperienceDraft;
  generating?: boolean;
  onExtract: (instruction?: string) => Promise<TaskNoteExperienceCandidates | null>;
  onChange: (draft: TaskNoteExperienceDraft) => void;
}) {
  const [adjusting, setAdjusting] = useState(false);
  const instructionId = useId();
  const flight = useRef(false);
  const latest = useRef(draft); latest.current = draft;
  const publish = (next: TaskNoteExperienceDraft) => { latest.current = next; onChange(next); };
  const extract = async () => {
    if (disabled || flight.current) return;
    flight.current = true;
    try {
      const result = await onExtract(latest.current.instruction);
      if (result) {
        const current = latest.current;
        publish({ ...current, ...result, candidates: [...result.candidates, ...current.candidates.filter(item => current.editedIds?.includes(item.selection_id) || current.editors?.[item.selection_id] !== undefined)] });
      }
    } finally { flight.current = false; }
  };
  return <section className="task-experience-panel" aria-label="从这段经历提炼经验">
    {!draft.candidates.length ? <div className="task-check-heading"><strong>留下可以再用的做法</strong>
      <Button variant="secondary" size="sm" className="task-check-start" disabled={disabled} loading={generating} onClick={() => { void extract(); }}>{draft.reason ? '重新提炼建议' : '整理为项目经验'}</Button></div> : null}
    {!draft.candidates.length ? <p className="task-record-meta">先帮你整理具体做法与用法，再由你决定保留。</p> : null}
    {!draft.candidates.length && draft.reason ? <p>{draft.reason}</p> : null}
    {draft.candidates.map((experience, index) => <TaskNoteExperienceCard key={experience.selection_id} experience={experience} disabled={disabled} saved={draft.saved?.[experience.selection_id]} {...actions}
      extractionReason={index === 0 ? draft.reason : null}
      editorBody={draft.editors?.[experience.selection_id]} onEditorChange={body => {
        const current = latest.current; const editors = { ...current.editors };
        if (body === undefined) delete editors[experience.selection_id]; else editors[experience.selection_id] = body;
        publish({ ...current, editors });
      }} onChange={changed => {
        const current = latest.current; const editors = { ...current.editors }; delete editors[experience.selection_id];
        publish({ ...current, editors, candidates: current.candidates.map(item => item.selection_id === experience.selection_id ? changed : item), editedIds: [...(current.editedIds ?? []).filter(id => id !== experience.selection_id), changed.selection_id] });
      }} />)}
    <div className="task-experience-refine">{draft.candidates.length ? <Button variant="ghost" size="sm" disabled={disabled} loading={generating} onClick={() => { void extract(); }}>重新提炼建议</Button> : null}
      <Button variant="ghost" size="sm" disabled={disabled} aria-expanded={adjusting} onClick={() => setAdjusting(value => !value)}>补充一句意见（可选）</Button></div>
    {adjusting ? <label className="task-check-response-input" htmlFor={instructionId}>提炼意见<Textarea id={instructionId} value={draft.instruction ?? ''} maxLength={2000} onChange={event => publish({ ...latest.current, instruction: event.target.value })} placeholder="例如：提炼验收清单，不把建议写成有效经验。" /></label> : null}
  </section>;
}

const useLabels: Record<TaskNoteExperienceUse['state'], string> = {
  proposed: '已提出，行动待核对', adopted: '已见行动，效果待核对', effective: '本次关联范围有效',
  not_applicable: '本次条件不适用', failed: '本次使用失败',
};
type UseActions = Pick<CardProps, 'renderText' | 'onSource'>;

/** The original target record's reviews, not another experience results owner. */
export function TaskNoteExperienceUses({ runId, document, messages, active = true, ...actions }: UseActions & {
  runId: string; document: TaskNotesDocument | null; messages: readonly YunbaoMessageEnvelope[];
  active?: boolean;
}) {
  const [limit, setLimit] = useState(3);
  const uses = taskNoteExperienceUses(runId, document, messages);
  if (!uses.length) return null;
  return <section className="task-experience-panel" aria-label="经验使用回查">
    <div className="task-check-heading"><strong>带入的经验，用得怎么样 · {uses.length}</strong></div>
    <p className="task-record-meta">点击看后续行动与依据；“更新记录”才核对效果，不自动运行检查。</p>
    <ul className="task-check-findings">{uses.slice(-limit).reverse().map(use => <ExperienceUse key={JSON.stringify([runId, use.message.message_id, use.material_id])} use={use} active={active} {...actions} />)}</ul>
    {uses.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 10)}><YunbaoIcon name="expand_more" />查看更早的使用 · {uses.length - limit}</Button> : null}
  </section>;
}

export function ExperienceUse({ use, active = true, detailsOnly = false, linkErrors, ...actions }: UseActions & { use: TaskNoteExperienceUse; active?: boolean; detailsOnly?: boolean; linkErrors?: string[] }) {
  const [open, setOpen] = useState(detailsOnly);
  const [visited, setVisited] = useState(detailsOnly);
  const detailsId = useId();
  const current = use.currentFollowups;
  const text = (value: string) => actions.renderText ? actions.renderText(value) : <p>{value}</p>;
  const statement = (value: TaskNoteStatement) => <>{text(value.text)}{actions.onSource ? value.sources.map((ref, index) => <Button key={index} size="sm" variant="ghost" onClick={event => actions.onSource!(ref, event.currentTarget)}><YunbaoIcon name="link" />查看依据</Button>) : null}</>;
  const products = (entry: TaskNoteEntry, review: TaskNoteReview) => {
    const items = review.experience_use!.products ?? [];
    if (!items.length) return review.experience_use!.purpose === 'make' ? <p className="task-record-meta">尚未关联具体产物；生成文件不代表测试通过或已经加载。</p> : null;
    return <section aria-label="具体产物"><h4>具体产物</h4>{items.map((item, index) => {
      const stages = [
        ['生成', item.generated_evidence_ids, '已确认'],
        ['测试', item.tested_evidence_ids, '该范围通过'],
        ['加载', item.loaded_evidence_ids, '该范围已核验'],
      ] as const;
      return <section key={index} className="task-record-source" data-experience-product={item.path}>
        <strong>{item.path}</strong>
        <div className="task-experience-heading">{stages.map(([label, ids, passed]) => {
          const outcomes = new Set(ids.map(id => entry.evidence.find(proof => proof.id === id)!.outcome));
          const status = !ids.length ? '未关联验证' : outcomes.size > 1 ? '结论不一致' : outcomes.has('passed') ? passed : outcomes.has('failed') ? '失败' : outcomes.has('cancelled') ? '已取消' : '待核对';
          return <span key={label} className={`task-record-meta${outcomes.has('failed') ? ' task-record-error' : outcomes.size > 1 || ids.length && !outcomes.has('passed') ? ' task-check-attention' : ''}`}>{`${label}：${status}`}</span>;
        })}</div>
        <details className="task-experience-basis"><summary>查看产物依据</summary>{stages.filter(([, ids]) => ids.length).map(([label, ids]) => <section key={label}><h4>{label}依据</h4>{ids.map(id => {
          const proof = entry.evidence.find(value => value.id === id)!;
          return <div key={id}><p className="task-record-meta">{proof.scope}</p>{statement(proof)}</div>;
        })}</section>)}</details>
      </section>;
    })}</section>;
  };
  return <li className="task-check-finding task-experience-followup" data-experience-use={use.material_id}>
    {!detailsOnly ? <button type="button" className="task-check-title" aria-expanded={open} aria-controls={detailsId} onClick={() => { setVisited(true); setOpen(value => !value); }}>
      <span><span className="task-record-meta">{use.purpose === 'reference' ? '参考经验' : '制作可复用产物'}{use.reference ? ` · 经验修订 ${use.reference.revision}` : ''}</span><strong>{use.title}</strong></span>
      <YunbaoIcon name="chevron_right" role="metadata" className="task-evolution-chevron" />
    </button> : null}
    <p className={use.state === 'failed' ? 'task-record-error' : use.state === 'effective' ? 'task-record-meta' : 'task-check-attention'}>{useLabels[use.state]}{use.ambiguous ? ' · 不同范围结论不一致' : ''}</p>
    <div id={detailsId} className={`task-evolution-local${open ? ' is-open' : ''}`} aria-hidden={!open} inert={!open}>
      <div className="task-evolution-local-inner">{visited ? <div className="task-evolution-local-content">
        {actions.onSource ? <Button variant="ghost" size="sm" onClick={event => actions.onSource!(use.source, event.currentTarget)}><YunbaoIcon name="reply" />查看使用原消息</Button> : null}
        <p className="task-record-meta">{use.reference ? `来源任务 ${use.reference.run_id} · 经验修订 ${use.reference.revision}` : use.context.kind === 'collection' ? `来源藏品 ${use.context.artifact_id}` : `来源任务 ${use.context.run_id}`}；原经验结果不代表本次有效。</p>
        {use.ambiguous ? <p className="task-check-attention">按下方范围分别核对，不把某处通过当成全部有效。</p> : null}
        {current.length ? current.map(({ entry, review }, index) => <section key={JSON.stringify([entry.id, review.requirement_ref ?? index])} className="task-check-followup">
          <h4>{entry.title} · {useLabels[review.experience_use!.outcome === 'unknown' ? review.experience_use!.action ? 'adopted' : 'proposed' : review.experience_use!.outcome]}</h4>
          {review.experience_use!.action ? <section><h4>实际行动</h4>{statement(review.experience_use!.action!)}</section> : <p className="task-record-meta">未关联实际行动，不能算已采用。</p>}
          {products(entry, review)}
          {review.experience_use!.conditions ? <section><h4>本次条件</h4>{statement(review.experience_use!.conditions!)}</section> : null}
          <section><h4>结果与未解事项</h4>{statement(review)}
            {review.evidence_ids.filter(id => !review.experience_use!.products?.some(item => [...item.generated_evidence_ids, ...item.tested_evidence_ids, ...item.loaded_evidence_ids].includes(id))).map(id => { const proof = entry.evidence.find(item => item.id === id)!; return <div key={id}><p className="task-record-meta">{proof.scope} · {proof.outcome === 'passed' ? '该范围通过' : proof.outcome === 'failed' ? '该范围失败' : '仍待核对'}</p>{statement(proof)}</div>; })}
            {review.remaining_questions.map((value, index) => <div key={index}>{statement(value)}</div>)}
            {review.next_steps.map((value, index) => <div key={index}>{value.kind === 'human_decision' ? '需要你决定' : '下一步'}{statement(value)}</div>)}
          </section>
        </section>) : <p className="task-record-meta">实际使用消息已接收。接下来“更新记录”会核对后续行动、本次条件与结果；当前仍只是提出用法。</p>}
        {use.followups.length > current.length ? <details><summary>更早的回查 · {use.followups.length - current.length}</summary>{use.followups.filter(item => !current.includes(item)).map(({ entry, review }, index) => <section key={index}><h4>{entry.title} · {useLabels[review.experience_use!.outcome === 'unknown' ? review.experience_use!.action ? 'adopted' : 'proposed' : review.experience_use!.outcome]}</h4>{statement(review)}{products(entry, review)}</section>)}</details> : null}
        <TaskNoteExperienceLinkStatus pointer={{ message: use.message, material_id: use.material_id, reference: use.reference }} active={active && open} linkable={Boolean(use.reference || use.context.kind === 'collection')} initialErrors={linkErrors} />
      </div> : null}</div>
    </div>
  </li>;
}

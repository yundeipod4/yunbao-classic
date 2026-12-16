import type { TaskNoteExperienceComparison as Comparison, TaskNoteExperienceContent, TaskNoteSourceRef } from '@yunbao/workstation-shared-types';
import { taskNoteExperienceConditionLabel, taskNoteExperienceConditionText, taskNoteExperienceFitLabels } from '../services/taskNoteMaterial';
import { Button } from './ui/Button';
import { YunbaoIcon } from './ui/YunbaoIcon';

/** Read the decision first; inspect original conditions and task facts in place. */
export function TaskNoteExperienceComparison({ candidate, content, targetTitle, onSource }: {
  candidate: Comparison; content: TaskNoteExperienceContent; targetTitle: string;
  onSource: (source: TaskNoteSourceRef, trigger: HTMLButtonElement) => void;
}) {
  const needs = candidate.conditions.filter(item => taskNoteExperienceConditionLabel(item) !== '条件相符').length;
  const sources = (refs: TaskNoteSourceRef[]) => refs.map((source, index) => <Button key={index} size="sm" variant="ghost" onClick={event => onSource(source, event.currentTarget)}><YunbaoIcon name="description" />查看任务依据{refs.length > 1 ? ` ${index + 1}` : ''}</Button>);
  return <section className="task-experience-use task-experience-comparison" aria-label="本次适用核对">
    <div className="task-experience-heading"><strong>{taskNoteExperienceFitLabels[candidate.fit]}</strong><span className="task-record-meta">对照「{targetTitle}」</span></div>
    <p>{candidate.reason?.text ?? '当前保留信息还不足以判断，先阅读原做法，不直接沿用。'}</p>
    {candidate.step ? <p><strong>建议下一步：</strong>{candidate.step}</p> : null}
    <details className="task-experience-basis"><summary>核对条件 · {needs ? `${needs} 项需核对` : '条件相符'}</summary>
      {candidate.reason ? sources(candidate.reason.sources) : null}
      <ul className="task-experience-comparison__conditions">{candidate.conditions.map(condition => <li key={`${condition.field}:${condition.index}`}>
        <div className="task-experience-heading"><span className="task-experience-kind">{condition.field === 'requirements' ? '制作前提' : condition.field === 'not_applicable_when' ? '排除条件' : '适用条件'}</span><strong>{taskNoteExperienceConditionLabel(condition)}</strong></div>
        <p>{taskNoteExperienceConditionText(content, condition)}</p>
        {condition.target ? <p className="task-record-meta">本次依据：{condition.target.text}</p> : null}
        {condition.suggestion ? <p>{condition.suggestion}</p> : null}
        {condition.target ? sources(condition.target.sources) : null}
      </li>)}</ul>
    </details>
    <p className="task-record-meta">只核对本次保留来源；旧结果不算本次验证，选择参考或制作后仍需手动发送。</p>
  </section>;
}

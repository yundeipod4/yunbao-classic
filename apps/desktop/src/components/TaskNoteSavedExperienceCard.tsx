import { useId, useState, type ReactNode } from 'react';
import type { TaskNoteSavedExperience, TaskNoteSourceRef } from '@yunbao/workstation-shared-types';
import { TaskNoteExperienceCard } from './TaskNoteExperiencePanel';
import { Button } from './ui/Button';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { taskNoteExperienceKinds, type captureTaskNoteExperienceUse } from '../services/taskNoteMaterial';

interface Actions {
  active: boolean;
  /** The host owns any associated-target reads; a snapshot provides no slot. */
  renderUseHistory?: (reference: NonNullable<Version['experience']['reference']>, active: boolean) => ReactNode;
  renderRevision?: (experience: Version['experience'], active: boolean) => ReactNode;
  renderText?: (text: string) => ReactNode;
  onSource?: (source: TaskNoteSourceRef, trigger: HTMLButtonElement) => void;
  onUse?: (material: ReturnType<typeof captureTaskNoteExperienceUse>) => void;
}

/** Read original stored revisions; opening history never replaces the current card. */
export function TaskNoteSavedExperienceCard({ saved, compact = false, onRead, ...actions }: Actions & {
  saved: TaskNoteSavedExperience; compact?: boolean; onRead?: () => void;
}) {
  const latest = saved.revisions.at(-1)!;
  const [expanded, setExpanded] = useState(!compact);
  const [contentVisited, setContentVisited] = useState(!compact);
  const contentId = useId();
  const [open, setOpen] = useState(false);
  const [visited, setVisited] = useState(false);
  const [oldestVisible, setOldestVisible] = useState<number | null>(null);
  const detailsId = useId();
  const older = saved.revisions.slice(0, -1).reverse();
  // Keep the read boundary on its original version when new saves arrive.
  const shown = oldestVisible === null ? older.slice(0, 20) : older.slice(0, older.findIndex(version => version.created_revision === oldestVisible) + 1);
  const contentActions = { ...actions, active: actions.active && (!compact || expanded) };
  const content = () => <>
    {!compact ? <p className="task-record-meta">最新保存 · 修订 {latest.created_revision}</p> : null}
    <VersionContent key={latest.created_revision} version={latest} showHeading={!compact} showWhenToUse={!compact} {...contentActions} />
    {actions.renderRevision?.(latest.experience, contentActions.active)}
    {older.length ? <>
      <Button variant="ghost" size="sm" disabled={!actions.active} aria-expanded={open} aria-controls={detailsId}
        onClick={() => { if (!visited) setOldestVisible(shown.at(-1)!.created_revision); setVisited(true); setOpen(value => !value); }}><YunbaoIcon name="history" />过往修订 · {older.length}</Button>
      <div id={detailsId} className={`task-evolution-local${open ? ' is-open' : ''}`} aria-hidden={!open} inert={!open}>
        <div className="task-evolution-local-inner">{visited ? <div className="task-evolution-local-content">
          <p className="task-record-meta">旧发送和收藏仍指向当时版本；阅读不会替换当前内容或确认效果。</p>
          {shown.map(version => <OlderVersion key={version.created_revision} version={version} {...contentActions} active={contentActions.active && open} />)}
          {older.length > shown.length ? <Button size="sm" variant="ghost" disabled={!actions.active || !open} onClick={() => setOldestVisible(older[Math.min(older.length, shown.length + 20) - 1].created_revision)}>查看更早修订 · {older.length - shown.length}</Button> : null}
        </div> : null}</div>
      </div>
    </> : null}
  </>;
  const summary = latest.experience.content!;
  return <section aria-label="经验修订" data-saved-experience={saved.id} className={compact ? 'task-experience-saved-card' : undefined} inert={!actions.active}>
    {compact ? <>
      <button type="button" className="task-check-title" disabled={!actions.active} aria-expanded={expanded} aria-controls={contentId}
        onClick={() => { onRead?.(); setContentVisited(true); setExpanded(value => !value); }}>
        <span>
          <span className="task-experience-heading"><span className="task-experience-kind">{taskNoteExperienceKinds[summary.kind]}</span><span className="task-record-meta">最新保存 · 修订 {latest.created_revision}</span></span>
          <strong>{summary.title}</strong>
          <span className="task-experience-saved-when">{summary.when_to_use}</span>
          <span className={summary.result ? 'task-record-meta' : 'task-check-attention'}>{summary.result ? '有结果记录，复用待核对' : '结果待核对'}</span>
        </span>
        <YunbaoIcon name="chevron_right" role="metadata" className="task-evolution-chevron" />
      </button>
      <div id={contentId} className={`task-evolution-local${expanded ? ' is-open' : ''}`} aria-hidden={!expanded} inert={!expanded}>
        <div className="task-evolution-local-inner">{contentVisited ? <div className="task-evolution-local-content">{content()}</div> : null}</div>
      </div>
    </> : content()}
  </section>;
}

type Version = TaskNoteSavedExperience['revisions'][number];
function VersionContent({ version, showHeading = true, showWhenToUse = true, ...actions }: Actions & { version: Version; showHeading?: boolean; showWhenToUse?: boolean }) {
  return <>
    <TaskNoteExperienceCard experience={version.experience} showHeading={showHeading} showWhenToUse={showWhenToUse} renderText={actions.renderText} onSource={actions.onSource} onUse={actions.active ? actions.onUse : undefined} />
    {actions.renderUseHistory?.(version.experience.reference!, actions.active)}
  </>;
}

function OlderVersion({ version, ...actions }: Actions & { version: Version }) {
  const [open, setOpen] = useState(false);
  const [visited, setVisited] = useState(false);
  const detailsId = useId();
  return <section className="task-record-source" data-experience-revision={version.created_revision}>
    <button type="button" className="task-check-title" disabled={!actions.active} aria-expanded={open} aria-controls={detailsId}
      onClick={() => { setVisited(true); setOpen(value => !value); }}>
      <span><span className="task-experience-heading"><span className="task-experience-kind">{taskNoteExperienceKinds[version.experience.content!.kind]}</span><span className="task-record-meta">历史修订 {version.created_revision}</span></span><strong>{version.experience.content!.title}</strong></span>
      <YunbaoIcon name="chevron_right" role="metadata" className="task-evolution-chevron" />
    </button>
    <div id={detailsId} className={`task-evolution-local${open ? ' is-open' : ''}`} aria-hidden={!open} inert={!open}>
      <div className="task-evolution-local-inner">{visited ? <div className="task-evolution-local-content">
        <VersionContent version={version} showHeading={false} {...actions} active={actions.active && open} />
      </div> : null}</div>
    </div>
  </section>;
}

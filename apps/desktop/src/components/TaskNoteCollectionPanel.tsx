import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TaskNoteCollection, TaskNoteExperienceComparison as Comparison, TaskNoteMaterial, TaskNoteSourceRef } from '@yunbao/workstation-shared-types';
import { collectTaskNotes, readTaskNoteCollection } from '../services/taskNotesApi';
import { TaskNotesPanel } from './TaskNotesPanel';
import { TaskNoteSourceDetail } from './TaskNoteSourceDetail';
import { taskNoteRelationContext } from './taskNoteRelations';
import { TaskNoteEvolutionReader, type TaskEvolutionView } from './TaskNoteEvolutionReader';
import { SegmentedControl } from './ui/SegmentedControl';
import { renderChatMarkdown } from './chatContentRender';
import { captureCollectionEvolutionMaterial, captureTaskNoteExperienceUse, taskNoteCollectionRevisionRequest } from '../services/taskNoteMaterial';
import { TaskNoteCheckPanel } from './TaskNoteCheckPanel';
import { TaskNoteSavedExperienceCard } from './TaskNoteSavedExperienceCard';
import { TaskNoteExperienceComparison } from './TaskNoteExperienceComparison';
import { TaskNoteExperienceRevision } from './TaskNoteExperienceRevision';
import { Button } from './ui/Button';
import { YunbaoIcon } from './ui/YunbaoIcon';

/** Collection loading/navigation; content and selection stay in the original reader. */
export function TaskNoteCollectionPanel({ artifactId, onChooseTarget, onDiscussMaterial, onCreateExpert, onCollected, onOpenCollection, comparison }: {
  artifactId: string; onChooseTarget?: (material: TaskNoteMaterial) => void; onDiscussMaterial?: (material: TaskNoteMaterial) => void;
  onCreateExpert?: (material: TaskNoteMaterial) => void;
  onCollected?: (collection: TaskNoteCollection) => void; onOpenCollection?: (collection: TaskNoteCollection) => void;
  comparison?: { runId: string; targetTitle: string; candidate: Comparison };
}) {
  const [collection, setCollection] = useState<TaskNoteCollection>();
  const relationContext = useMemo(() => taskNoteRelationContext(null, collection?.id === artifactId ? collection : undefined), [collection, artifactId]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [view, setView] = useState<TaskEvolutionView>('overview');
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [reuseError, setReuseError] = useState<string | null>(null);
  const [savedCollection, setSavedCollection] = useState<TaskNoteCollection | null>(null);
  const currentCollection = collection?.id === artifactId ? collection : undefined;
  const experience = currentCollection?.content.kind === 'experience' ? currentCollection.content.experience : null;
  const parentSource = currentCollection?.revises ? experience?.sources.find(source =>
    source.key.kind === 'artifact' && source.key.artifact_id === currentCollection.revises) : undefined;
  const snapshot = collection?.id === artifactId && collection.content.kind === 'task_note_snapshot' ? collection.content.document : null;
  const [evidence, setEvidence] = useState<{ artifactId: string; source: TaskNoteSourceRef; runId?: string } | null>(null);
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  const visibleEvidence = evidence?.artifactId === artifactId ? evidence : null;
  useEffect(() => {
    setEvidence(null);
    setView('overview'); setSelectedNode(null); setReuseError(null); setSavedCollection(null);
    returnFocus.current = null;
  }, [artifactId]);
  useLayoutEffect(() => {
    if (!visibleEvidence && returnFocus.current) {
      returnFocus.current.focus({ preventScroll: true });
      returnFocus.current = null;
    }
  }, [visibleEvidence]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(null);
    void readTaskNoteCollection(artifactId, controller.signal).then(({ artifact }) => {
      if (!controller.signal.aborted) setCollection(artifact);
    }).catch(error => {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : String(error));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [artifactId, refresh]);
  const readSource = (source: TaskNoteSourceRef, trigger: HTMLButtonElement) => {
    returnFocus.current = trigger;
    const key = source.key;
    setEvidence({ artifactId, source: key.kind === 'entry' && snapshot && key.run_id === snapshot.run_id && key.document_id === snapshot.id
      ? { ...source, key: { kind: 'artifact', artifact_id: artifactId, content_id: key.entry_id } } : source });
  };
  return <>
    <div hidden={Boolean(visibleEvidence)} className="task-record-view-body task-record-collection-body">
      {currentCollection?.revises ? <div className="task-check-response-actions"><p className="task-record-meta">另存的新修订；原收藏和旧引用保持不变。</p>
        {parentSource ? <Button variant="ghost" size="sm" disabled={loading || Boolean(error)} onClick={event => readSource(parentSource, event.currentTarget)}><YunbaoIcon name="link" />查看原收藏</Button> : null}</div> : null}
      {comparison && comparison.candidate.artifact_id === artifactId && collection?.content.kind === 'experience' && collection.content.experience.content ? <TaskNoteExperienceComparison
        content={collection.content.experience.content} candidate={comparison.candidate} targetTitle={comparison.targetTitle}
        onSource={(source, trigger) => { returnFocus.current = trigger; setEvidence({ artifactId, runId: comparison.runId, source }); }} /> : null}
      {reuseError && !snapshot ? <p role="alert" className="task-record-error">{reuseError}</p> : null}
      <TaskNotesPanel key={artifactId} document={null} collection={collection?.id === artifactId ? collection : undefined}
        experienceActions={experience?.content ? <>
          <TaskNoteExperienceRevision key={artifactId} experience={experience} active={!visibleEvidence} disabled={loading || Boolean(error)}
            openLabel="调整后另存新收藏" saveLabel="保存为新收藏" savedLabel="新收藏已保存；原收藏、评论和已发送内容保持不变。"
            onSave={async changed => {
              const { artifact } = await collectTaskNotes(taskNoteCollectionRevisionRequest(currentCollection!, changed));
              setSavedCollection(artifact); onCollected?.(artifact); return artifact.id;
            }} />
          {savedCollection && onOpenCollection ? <Button variant="ghost" size="sm" onClick={() => onOpenCollection(savedCollection)}><YunbaoIcon name="link" />查看新收藏</Button> : null}
        </> : undefined}
        readingContent={snapshot ? <>
          <p className="task-record-meta">完整记录快照 · 不随原任务更新；原始来源可能已经失效。</p>
          <SegmentedControl<TaskEvolutionView> options={[{ id: 'overview', label: '概况' }, { id: 'direction', label: '脉络' }, { id: 'diagnosis', label: '复盘' }]} value={view} onChange={setView} ariaLabel="收藏历程视图" size="sm" />
          {reuseError ? <p role="alert" className="task-record-error">{reuseError}</p> : null}
          <TaskNoteEvolutionReader document={snapshot} view={view} selectedNodeId={selectedNode} onSelect={setSelectedNode} onViewChange={setView}
            checkContent={snapshot.checks?.length ? <TaskNoteCheckPanel document={snapshot} renderText={renderChatMarkdown} onSource={readSource}
              onInspect={target => { setSelectedNode(target.node_id); setView('diagnosis'); }} /> : null}
            renderText={renderChatMarkdown} onSource={readSource} onReuseNode={onChooseTarget ? nodeId => {
              try { const material = captureCollectionEvolutionMaterial(collection!, nodeId); setReuseError(null); onChooseTarget(material); }
              catch (error) { setReuseError(error instanceof Error ? error.message : String(error)); }
            } : undefined} />
          {view === 'diagnosis' && snapshot.experiences?.length ? <section aria-label="已保存经验"><h3>已保存经验 · {snapshot.experiences.length}</h3>
            {snapshot.experiences.map(item => <TaskNoteSavedExperienceCard key={`${artifactId}:${item.id}`} saved={item} active={!visibleEvidence} renderText={renderChatMarkdown} onSource={readSource} />)}
          </section> : null}
        </> : undefined}
        active={!visibleEvidence} onReadSource={(source, trigger) => { returnFocus.current = trigger; setEvidence({ artifactId, source }); }}
        onReadLinkedSource={(source, trigger) => { returnFocus.current = trigger; setEvidence({ artifactId, source, runId: 'run_id' in source.key ? source.key.run_id : undefined }); }}
        snapshotLabel="固定收藏" loading={loading} error={error} onDiscussMaterial={onDiscussMaterial}
        onCreateExpert={onCreateExpert}
        onRefresh={() => { if (!loading) setRefresh(value => value + 1); }} onChooseTarget={onChooseTarget ? material => {
          try {
            const selected = comparison && material.kind === 'experience' && material.use
              ? captureTaskNoteExperienceUse(material, material.use.purpose, comparison) : material;
            setReuseError(null); onChooseTarget(selected);
          } catch (error) { setReuseError(error instanceof Error ? error.message : String(error)); }
        } : undefined} />
    </div>
    {visibleEvidence ? <TaskNoteSourceDetail key={JSON.stringify([artifactId, visibleEvidence.source.key])}
      relationContext={visibleEvidence.runId ? undefined : relationContext} onReadSource={source => setEvidence(current => current ? { ...current, source } : current)}
      {...(visibleEvidence.runId ? { runId: visibleEvidence.runId } : { artifactId })} source={visibleEvidence.source} active readOnly={Boolean(visibleEvidence.runId)} onBack={() => setEvidence(null)} backLabel="返回收藏" /> : null}
  </>;
}

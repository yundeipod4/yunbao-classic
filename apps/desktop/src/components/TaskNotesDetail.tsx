import { TaskRecordReadingRun } from './taskRecordReading';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TaskNoteCollectRequest, TaskNoteMaterial, TaskNoteSourceRef } from '@yunbao/workstation-shared-types';
import { createTaskNoteTransfer, queueComposerTransfer } from '../services/composerTransfer';
import type { CurrentConversationContextSnapshot } from '../services/currentConversationContext';
import { useTaskNotes } from '../hooks/useTaskNotes';
import { collectTaskNotes, readTaskNoteRangeOptions } from '../services/taskNotesApi';
import type { ReadTaskNoteRange } from './TaskNoteRangePicker';
import { CurrentContextPanel } from './CurrentContextPanel';
import { CollectAction, TaskNoteMaterialPreview, TaskNotesPanel } from './TaskNotesPanel';
import { TaskNoteRecoveryActions } from './TaskNoteRecoveryActions';
import { Dialog } from './ui/Dialog';
import { captureEvolutionMaterial, captureTraceMaterial, taskNoteCollectRequest } from '../services/taskNoteMaterial';
import { TaskNoteSourceDetail } from './TaskNoteSourceDetail';
import { taskNoteRelationContext } from './taskNoteRelations';
import { TaskNoteTracePanel } from './TaskNoteTracePanel';
import type { TaskNotesView } from './workspaceDetail';
import { SegmentedControl } from './ui/SegmentedControl';
import { Button } from './ui/Button';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { TaskNoteEvolutionReader, type TaskEvolutionView } from './TaskNoteEvolutionReader';
import { TaskNoteCheckPanel, useTaskNoteCheckDrafts } from './TaskNoteCheckPanel';
import { TaskNoteWatchControl } from './TaskNoteWatchControl';
import { TaskNoteExperiencePanel, TaskNoteExperienceUses, type TaskNoteExperienceDraft } from './TaskNoteExperiencePanel';
import { TaskNoteSavedExperienceCard } from './TaskNoteSavedExperienceCard';
import { TaskNoteExperienceRevision } from './TaskNoteExperienceRevision';
import { TaskNoteExperienceHistory } from './TaskNoteExperienceHistory';
import { renderChatMarkdown } from './chatContentRender';
import { projectTaskNoteExecution, type TaskNoteExecutionSnapshot } from './taskNoteExecution';

const views = [{ id: 'records', label: '概况' }, { id: 'direction', label: '脉络' }, { id: 'trace', label: '复盘' }] as const;
const readerViews = { records: 'overview', direction: 'direction', trace: 'diagnosis', materials: 'overview' } as const;
const hostViews = { overview: 'records', direction: 'direction', diagnosis: 'trace' } as const;

/** Only a product adapter in the original detail host; the reader also accepts snapshots. */
export const TaskNotesDetail = memo(function TaskNotesDetail({ runId, view, active, readOnly, nativeTask = false, modelId, executionSnapshot, onViewChange, readMaterials, onOpenHandoff, onLocate, onOpenPath, onShareMaterial, onDiscussMaterial, onCreateExpert, onReturnToConversation, attentionRequest, onAttentionRead }: {
  runId: string; view: TaskNotesView; active: boolean; readOnly?: boolean;
  modelId?: string;
  nativeTask?: boolean;
  attentionRequest?: import('@yunbao/workstation-shared-types').TaskNoteAttention | null;
  onAttentionRead?: (requestId: string) => void;
  executionSnapshot?: TaskNoteExecutionSnapshot;
  onViewChange: (view: TaskNotesView) => void;
  readMaterials?: (runId: string) => CurrentConversationContextSnapshot | null;
  onOpenHandoff?: () => void;
  onLocate?: (source: TaskNoteSourceRef) => boolean | Promise<boolean>;
  onOpenPath?: (path: string, line?: number) => void;
  onShareMaterial?: (runId: string, material: TaskNoteMaterial) => void;
  onDiscussMaterial?: (material: TaskNoteMaterial) => void;
  onCreateExpert?: (material: TaskNoteMaterial) => void;
  onReturnToConversation?: () => void;
}) {
  const records = useTaskNotes(runId, active);
  const watchControlModelId = modelId ?? (records.watch?.enabled ? records.watch.model_id : undefined);
  const execution = useMemo(() => !nativeTask && executionSnapshot?.runId === runId
    ? projectTaskNoteExecution(executionSnapshot, records.document) : null,
  [nativeTask, runId, executionSnapshot?.runId, executionSnapshot?.status, executionSnapshot?.turns, executionSnapshot?.activeTurn, executionSnapshot?.executionProgress, executionSnapshot?.messagePageStart, executionSnapshot?.messagePageExecutions, records.document]);
  const [following, setFollowing] = useState(false);
  const readRangeOptions = useCallback<ReadTaskNoteRange>((before, archive, signal) => readTaskNoteRangeOptions(runId, before, archive, signal), [runId]);
  const relationContext = useMemo(() => taskNoteRelationContext(records.document), [records.document]);
  const attachMaterial = useCallback((material: TaskNoteMaterial) => {
    const accepted = queueComposerTransfer(createTaskNoteTransfer({ sourceRunId: runId, targetRunId: runId, material }));
    if (accepted) onReturnToConversation?.();
    return accepted;
  }, [runId, onReturnToConversation]);
  const chooseTarget = useCallback((material: TaskNoteMaterial) => onShareMaterial?.(runId, material), [onShareMaterial, runId]);
  const [materials, setMaterials] = useState<CurrentConversationContextSnapshot | null>(null);
  const [observationSource, setObservationSource] = useState<TaskNoteSourceRef | null>(null);
  const [traceMaterial, setTraceMaterial] = useState<TaskNoteMaterial | null>(null);
  const [snapshotRequest, setSnapshotRequest] = useState<Extract<TaskNoteCollectRequest, { kind: 'snapshot' }> | null>(null);
  const [materialError, setMaterialError] = useState<string | null>(null);
  const [selectedNode, setSelectedNode] = useState<{ documentId: string; id: string } | null>(null);
  const [experienceDrafts, setExperienceDrafts] = useState<Record<string, TaskNoteExperienceDraft>>({});
  const checkDrafts = useTaskNoteCheckDrafts();
  const [experienceBoundary, setExperienceBoundary] = useState<{ runId: string; documentId: string; revision: number } | null>(null);
  const identity = useRef({ runId, active }); identity.current = { runId, active };
  const [showTrace, setShowTrace] = useState(false);
  const readingBody = useRef<HTMLDivElement | null>(null);
  const readingPositions = useRef<Partial<Record<TaskNotesView, number>>>({});
  const previousView = useRef(view);
  const wasActive = useRef(active);
  const changeView = useCallback((next: TaskNotesView) => {
    setFollowing(false);
    if (readingBody.current && !readingBody.current.hidden) readingPositions.current[view] = readingBody.current.scrollTop;
    onViewChange(next);
  }, [onViewChange, view]);
  const renderText = useCallback((text: string) => renderChatMarkdown(text, { onOpenPath }), [onOpenPath]);
  const changeReaderView = useCallback((next: TaskEvolutionView) => changeView(hostViews[next]), [changeView]);
  const [pendingTaskCheck, setPendingTaskCheck] = useState(false);
  const openTaskCheck = () => { setPendingTaskCheck(true); changeView('records'); };
  useEffect(() => {
    setTraceMaterial(null); setMaterialError(null);
    setSnapshotRequest(null);
  }, [active, view]);
  const [evidence, setEvidence] = useState<{ source: TaskNoteSourceRef; documentId: string | null; origin: TaskNotesView; sourceRunId?: string } | null>(null);
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  const documentId = records.document?.id ?? null;
  const savedExperiences = useMemo(() => [...(records.document?.experiences ?? [])]
    .sort((a, b) => b.revisions.at(-1)!.created_revision - a.revisions.at(-1)!.created_revision), [records.document?.experiences]);
  // Like revision history, keep the original read boundary when a new save arrives.
  const visibleExperiences = experienceBoundary?.runId === runId && experienceBoundary.documentId === documentId
    ? savedExperiences.filter(item => item.revisions.at(-1)!.created_revision >= experienceBoundary.revision) : savedExperiences.slice(0, 3);
  const keepExperienceBoundary = (count = visibleExperiences.length) => setExperienceBoundary({ runId, documentId: documentId!,
    revision: savedExperiences[Math.min(savedExperiences.length, count) - 1].revisions.at(-1)!.created_revision });
  const visibleEvidence = evidence?.documentId === documentId ? evidence : null;
  const showingEvidence = Boolean(visibleEvidence && visibleEvidence.origin === view);
  const readSource = useCallback((source: TaskNoteSourceRef, trigger: HTMLButtonElement) => {
    if (readingBody.current && !readingBody.current.hidden) readingPositions.current[view] = readingBody.current.scrollTop;
    returnFocus.current = trigger;
    setEvidence({ source, documentId, origin: view });
  }, [documentId, view]);
  const inspectTraceSource = useCallback((source: TaskNoteSourceRef, trigger: HTMLButtonElement) => {
    setFollowing(false);
    void Promise.resolve(onLocate?.(source)).then(located => {
      if (!located && trigger.isConnected && !trigger.closest('[hidden]')) readSource(source, trigger);
    });
  }, [onLocate, readSource]);
  const readLinkedSource = (source: TaskNoteSourceRef, trigger: HTMLButtonElement) => {
    if (readingBody.current && !readingBody.current.hidden) readingPositions.current[view] = readingBody.current.scrollTop;
    returnFocus.current = trigger;
    setFollowing(false);
    setEvidence({ source, documentId, origin: view, sourceRunId: 'run_id' in source.key ? source.key.run_id : undefined });
  };
  // Following is a reading preference, not proof of a running execution.
  // A settled round must remain reachable through the same "latest" action.
  const canFollow = active && !readOnly && view === 'direction' && !showingEvidence && Boolean(execution?.rounds.length);
  useEffect(() => { if (!canFollow) setFollowing(false); }, [canFollow]);
  useLayoutEffect(() => {
    // WebKit may re-anchor a hidden scroll container when showing it again.
    // The existing per-view position also owns a source-reader round trip.
    if (active && !showingEvidence && (previousView.current !== view || !wasActive.current || returnFocus.current) && readingBody.current) {
      readingBody.current.scrollTop = readingPositions.current[view] ?? 0;
    }
    previousView.current = view;
    wasActive.current = active;
  }, [view, showingEvidence, active]);
  useLayoutEffect(() => {
    if (!visibleEvidence && active && returnFocus.current) {
      returnFocus.current.focus({ preventScroll: true });
      returnFocus.current = null;
    }
  }, [visibleEvidence, active]);
  useEffect(() => {
    if (!pendingTaskCheck || !active || view !== 'records' || showingEvidence) return;
    setPendingTaskCheck(false);
    const body = readingBody.current!;
    const check = body.querySelector<HTMLElement>('.task-check')!;
    body.scrollTop += check.getBoundingClientRect().top - body.getBoundingClientRect().top - 12;
    check.focus({ preventScroll: true });
  }, [pendingTaskCheck, active, view, showingEvidence]);
  useEffect(() => {
    if (!attentionRequest || !active || view !== 'records' || !records.loaded || records.loading || records.error) return;
    if (records.document?.id !== attentionRequest.document_id
      || records.document.checks?.at(-1)?.request_id !== attentionRequest.request_id) return;
    if (showingEvidence) { setEvidence(null); return; }
    const body = readingBody.current;
    const check = body?.querySelector<HTMLElement>('.task-check');
    if (!body || !check) return;
    body.scrollTop += check.getBoundingClientRect().top - body.getBoundingClientRect().top - 12;
    check.focus({ preventScroll: true });
    onAttentionRead?.(attentionRequest.request_id);
  }, [attentionRequest, active, view, showingEvidence, records.loaded, records.loading, records.error, records.document, onAttentionRead]);
  useEffect(() => {
    if (active && view === 'materials') setMaterials(readMaterials?.(runId) ?? null);
  }, [active, readMaterials, runId, view, executionSnapshot?.messagePageStart, executionSnapshot?.turns]);
  return <TaskRecordReadingRun.Provider value={runId}><div className="task-record-detail" inert={!active}>
    <h2 className="sr-only" tabIndex={-1} data-task-record-focus>任务记录</h2>
    <div className="task-record-view"><SegmentedControl options={views} value={view} onChange={changeView} ariaLabel="任务记录视图" size="sm" />
      {!nativeTask ? <Button variant="ghost" size="sm" aria-pressed={view === 'materials'} onClick={() => changeView('materials')}>会话材料</Button> : null}</div>
    <div ref={readingBody} hidden={view === 'materials' || showingEvidence} className="task-record-view-body"
      onScroll={event => {
        if (active && !event.currentTarget.hidden && event.currentTarget.clientHeight) readingPositions.current[view] = event.currentTarget.scrollTop;
      }}
      onWheelCapture={() => setFollowing(false)} onTouchMoveCapture={() => setFollowing(false)}
      onPointerDownCapture={event => { if (!(event.target as Element).closest('[data-execution-follow]')) setFollowing(false); }}
      onKeyDownCapture={event => {
        const reading = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key);
        const activating = ['Enter', ' '].includes(event.key) && !(event.target as Element).closest('[data-execution-follow]');
        if (reading || activating) setFollowing(false);
      }}>
      <TaskNotesPanel {...records} organizingModel={active && !readOnly ? modelId : undefined} nativeTask={nativeTask} readRangeOptions={nativeTask ? undefined : readRangeOptions} active={active && view !== 'materials' && !showingEvidence} commentsReadOnly={Boolean(readOnly || nativeTask)} onUpdate={active && !readOnly && modelId ? (range, entryIds, purpose, focus) => records.update(modelId, range, entryIds, purpose, focus) : undefined}
        recoveryActions={active && !readOnly && records.retryUpdate && records.retryOptions ? <TaskNoteRecoveryActions options={records.retryOptions} purpose={records.retryPurpose ?? 'organize'} onRetry={records.retryUpdate} /> : undefined}
        readingContent={checkControls => <>
          {materialError && !traceMaterial ? <p role="alert" className="task-record-error">{materialError}</p> : null}
          <TaskNoteEvolutionReader document={records.document} view={readerViews[view]} selectedNodeId={selectedNode?.documentId === documentId ? selectedNode.id : null}
            onOpenTaskCheck={openTaskCheck}
            checkContent={showWork => <TaskNoteCheckPanel document={records.document} {...checkControls} draftState={checkDrafts} renderText={renderText} onSource={inspectTraceSource} execution={execution}
              watchControl={active && records.loaded && !readOnly && !nativeTask && watchControlModelId ? <TaskNoteWatchControl key={`${runId}:${watchControlModelId}`} runId={runId} modelId={watchControlModelId} watch={records.watch}
                needsOrganization={!records.document?.evolution} onOrganize={checkControls.onOrganize} scopeLabel={checkControls.scopeLabel}
                canEnable={Boolean(modelId) && !checkControls.disabled} onConfigure={records.configureWatch} /> : undefined}
              onInspectWork={target => { setFollowing(false); showWork(target.node_id); }}
              messages={executionSnapshot?.runId === runId ? executionSnapshot.messageEnvelopes : undefined}
              actionsDisabled={!records.loaded || records.loading || records.saving || Boolean(records.operation)}
              onAttach={active && !readOnly && !nativeTask ? attachMaterial : undefined} onRespond={active && !readOnly ? records.observe : undefined}
              onInspect={target => { setFollowing(false); if (documentId) setSelectedNode({ documentId, id: target.node_id }); changeView('trace'); }} />}
            reviewCheckContent={(focus, renderReview) => <TaskNoteCheckPanel document={records.document} {...checkControls} focus={focus} renderReview={renderReview} draftState={checkDrafts}
              onOpenTaskCheck={openTaskCheck}
              renderText={renderText} onSource={inspectTraceSource} execution={execution}
              onInspectWork={target => { setFollowing(false); if (documentId) setSelectedNode({ documentId, id: target.node_id }); changeView('direction'); }}
              messages={executionSnapshot?.runId === runId ? executionSnapshot.messageEnvelopes : undefined}
              actionsDisabled={!records.loaded || records.loading || records.saving || Boolean(records.operation)}
              onAttach={active && !readOnly && !nativeTask ? attachMaterial : undefined} onRespond={active && !readOnly ? records.observe : undefined} />}
            execution={execution} following={canFollow && following} onFollow={!readOnly && execution?.rounds.length ? () => setFollowing(current => canFollow && !current) : undefined}
            onReuseNode={active && records.document ? nodeId => {
              try { setTraceMaterial(captureEvolutionMaterial(records.document!, nodeId, new Date().toISOString())); setMaterialError(null); }
              catch (error) { setMaterialError(error instanceof Error ? error.message : String(error)); }
            } : undefined}
            correctionDisabled={!active || !records.loaded || records.loading || records.saving || Boolean(records.operation)}
            experienceContent={!readOnly && !nativeTask && modelId && records.document ? nodeId => {
              const document = records.document!;
              const key = `${runId}:${document.id}:${nodeId}`;
              const draft = experienceDrafts[key] ?? { candidates: [], reason: null };
              const markSaved = (selectionId: string, where: 'record' | 'museum') => setExperienceDrafts(current => {
                const value = current[key] ?? draft;
                return { ...current, [key]: { ...value, saved: { ...value.saved, [selectionId]: where } } };
              });
              return <TaskNoteExperiencePanel draft={draft}
                disabled={!active || !records.loaded || records.loading || records.saving || Boolean(records.operation)} generating={records.operation?.purpose === 'extract'}
                onChange={value => { if (identity.current.runId === runId) setExperienceDrafts(current => ({ ...current, [key]: value })); }}
                renderText={renderText} onSource={inspectTraceSource}
                onExtract={async instruction => {
                  try {
                    const material = captureEvolutionMaterial(document, nodeId, new Date().toISOString());
                    return await records.extract(modelId, material.experience, instruction);
                  } catch (error) { setMaterialError(error instanceof Error ? error.message : String(error)); return null; }
                }}
                onSave={async experience => { const id = await records.saveExperience(experience); if (id) markSaved(experience.selection_id, 'record'); return id; }}
                onCollect={async experience => {
                  const { artifact } = await collectTaskNotes(taskNoteCollectRequest({ kind: 'experience', experience }));
                  markSaved(experience.selection_id, 'museum'); return artifact.id;
                }}
                onUse={material => { setTraceMaterial(material); setMaterialError(null); }} />;
            } : undefined}
            onCorrect={!readOnly ? (target, text) => records.observe(text, [], [], target) : undefined}
            onSelect={id => { setFollowing(false); if (documentId) setSelectedNode(id ? { documentId, id } : null); }} onViewChange={changeReaderView} renderText={renderText} onSource={inspectTraceSource} />
          {records.document?.evolution ? <div className="task-evolution-snapshot-action"><Button variant="ghost" size="sm" disabled={!records.loaded || records.loading || records.saving || Boolean(records.operation)} onClick={() => {
            const document = records.document!;
            setSnapshotRequest({ kind: 'snapshot', request_id: crypto.randomUUID(), run_id: runId, document_id: document.id, revision: document.revision,
              title: document.evolution!.nodes.find(node => node.kind === 'goal')?.title || '任务历程', room: '' });
          }}>收藏完整历程</Button></div> : null}
          <div hidden={view !== 'trace'} className="task-evolution-aux">
            <TaskNoteExperienceUses runId={runId} document={records.document}
              active={active && !nativeTask && view === 'trace' && !showingEvidence}
              messages={executionSnapshot?.runId === runId ? executionSnapshot.messageEnvelopes ?? [] : []}
              renderText={renderText} onSource={inspectTraceSource} />
            {records.document?.experiences?.length ? <section aria-label="已保存经验" className="task-experience-saved"><h3>已保存经验 · {records.document.experiences.length}</h3>
              {visibleExperiences.map(item => <TaskNoteSavedExperienceCard key={`${runId}:${documentId}:${item.id}`} saved={item} compact
                onRead={() => keepExperienceBoundary()}
                active={active && view === 'trace' && !showingEvidence} renderText={renderText} onSource={inspectTraceSource}
                renderUseHistory={(reference, visible) => <TaskNoteExperienceHistory origin={{ reference }} active={visible} renderText={renderText} onSource={readLinkedSource} />}
                renderRevision={(experience, visible) => <TaskNoteExperienceRevision experience={experience} active={visible} readOnly={readOnly}
                  disabled={!records.loaded || records.loading || records.saving || Boolean(records.operation)}
                  onSave={(changed, base) => {
                    if (base.reference!.revision !== item.revisions.at(-1)!.created_revision) throw new Error('这条经验已有新修订；调整稿仍保留，请先对照最新内容。');
                    return records.saveExperience(changed, item.id);
                  }} />}
                onUse={material => { setTraceMaterial(material); setMaterialError(null); }} />)}
              {savedExperiences.length > visibleExperiences.length ? <Button variant="ghost" size="sm" disabled={!active}
                onClick={() => keepExperienceBoundary(visibleExperiences.length + 20)}><YunbaoIcon name="expand_more" />查看更早的经验 · {savedExperiences.length - visibleExperiences.length}</Button> : null}
            </section> : null}
            <Button variant="ghost" size="sm" aria-expanded={showTrace} onClick={() => setShowTrace(value => !value)}>执行索引与计量（独立读取范围）</Button>
            <div hidden={!showTrace}>
              <TaskNoteTracePanel runId={runId} nativeTask={nativeTask} active={active && view === 'trace' && showTrace && !showingEvidence}
                document={records.document} onSource={inspectTraceSource}
                onReuseSource={active ? (source, capturedAt) => {
                  try { setTraceMaterial(captureTraceMaterial(runId, source, capturedAt)); setMaterialError(null); }
                  catch (error) { setMaterialError(error instanceof Error ? error.message : String(error)); }
                } : undefined}
                observationPending={Boolean(observationSource)} observeDisabled={!records.loaded || records.loading || records.saving}
                onObserveSource={active && !readOnly ? source => {
                  if (observationSource || !records.loaded || records.loading || records.saving) return;
                  setObservationSource(source); changeView('records');
                } : undefined} />
            </div>
          </div>
        </>}
        onCancel={active ? () => { void records.cancel(); } : undefined} generationUnavailableReason={readOnly ? '任务已冻结，已有记录只读。' : nativeTask && !modelId ? '任务绑定的模型配置尚不可读取，未改用全局模型。已有记录仍可阅读。' : undefined}
        onCreateExpert={active ? onCreateExpert : undefined}
        observationSource={observationSource} onClearObservationSource={() => setObservationSource(null)}
        onDiscussMaterial={active && !nativeTask ? onDiscussMaterial : undefined} onRefresh={() => { void records.refresh(); }} onObserve={readOnly ? undefined : records.observe} onLocate={onLocate} onOpenPath={onOpenPath} onReadSource={readSource} onAttachMaterial={active && !readOnly && !nativeTask ? attachMaterial : undefined} onChooseTarget={active && onShareMaterial ? chooseTarget : undefined} />
    </div>
    {snapshotRequest && active ? <Dialog title="收藏完整历程" onClose={() => setSnapshotRequest(null)}>
      <p>{snapshotRequest.title} · 已保存修订 {snapshotRequest.revision}</p>
      <p className="task-record-meta">保存概况、主线／支线、历次解释、更正、事项与证据关联，可在博物馆按原脉络阅读。不是完整原始会话，不自动更新或发送给模型；原任务清空后收藏仍保留。</p>
      <CollectAction key={snapshotRequest.request_id} snapshotRequest={snapshotRequest} />
    </Dialog> : null}
    {traceMaterial && active ? <TaskNoteMaterialPreview material={traceMaterial} allowCollect error={materialError} onClose={() => setTraceMaterial(null)}
      onChooseTarget={onShareMaterial ? () => { chooseTarget(traceMaterial); setTraceMaterial(null); } : undefined}
      onDiscuss={!nativeTask && onDiscussMaterial ? () => { onDiscussMaterial(traceMaterial); setTraceMaterial(null); } : undefined}
      onConfirm={!readOnly && !nativeTask ? () => {
        if (attachMaterial(traceMaterial)) { setTraceMaterial(null); setMaterialError(null); }
        else setMaterialError('未能附入输入框，选材仍保留，请核对后重试。');
      } : undefined} /> : null}
    {visibleEvidence ? <div hidden={view !== visibleEvidence.origin} className="task-record-source-host">
      <TaskNoteSourceDetail key={JSON.stringify(visibleEvidence.source.key)} runId={visibleEvidence.sourceRunId ?? runId} source={visibleEvidence.source}
        relationContext={visibleEvidence.sourceRunId ? undefined : relationContext} onReadSource={source => setEvidence(current => current ? { ...current, source } : current)}
        active={active && view === visibleEvidence.origin} onBack={() => setEvidence(null)} onOpenPath={visibleEvidence.sourceRunId ? undefined : onOpenPath}
        readOnly={Boolean(readOnly || nativeTask || visibleEvidence.sourceRunId)} onDiscuss={nativeTask ? undefined : onDiscussMaterial}
        onQuote={material => { setTraceMaterial(material); setMaterialError(null); }}
        backLabel={visibleEvidence.origin === 'trace' ? '返回复盘' : visibleEvidence.origin === 'direction' ? '返回脉络' : '返回概况'} />
    </div> : null}
    {!nativeTask ? <div hidden={view !== 'materials'} className="task-record-view-body">
      <Button variant="ghost" size="sm" onClick={() => setMaterials(readMaterials?.(runId) ?? null)}>刷新会话材料</Button>
      {materials?.runId === runId ? <CurrentContextPanel snapshot={materials} onOpenHandoff={onOpenHandoff} /> : <p className="task-record-meta">当前任务的会话材料尚未载入。</p>}
    </div> : null}
  </div></TaskRecordReadingRun.Provider>;
});

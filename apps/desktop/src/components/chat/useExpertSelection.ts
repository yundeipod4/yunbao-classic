import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ExpertTeamLibrary } from '@yunbao/workstation-shared-types';
import { draftExperts, type ExpertControls } from '../../services/expertPresentation';
import { fetchExpertTeamLibrary } from '../../services/expertTeamLibrary';
import type { YunbaoRuntimeCommands } from '../../services/yunbaoRuntimePort';
import { isComposerDraftUnread, readComposerDraft, retryComposerDraftPersistence, subscribeComposerDraft, updateComposerDraft } from '../../services/composerDraft';

/** The role menu and explicit method buttons must read the same draft revision. */
export function useDraftExperts(controls?: ExpertControls) {
  const task = controls?.teamTask;
  const source = task?.executorKind !== 'flow' ? task?.source : undefined;
  const { projectId, revision, ref } = source ?? {};
  const [history, setHistory] = useState<ExpertTeamLibrary>();
  const [failure, setFailure] = useState<{ source: typeof source; message: string }>();
  const [retry, setRetry] = useState(0);
  const catalog = controls?.teamLibrary;
  const library = catalog?.projectId === projectId && catalog?.revision === revision ? catalog
    : history?.projectId === projectId && history?.revision === revision ? history : undefined;
  const missing = source && !library;
  useEffect(() => {
    if (!missing || !source) return;
    const request = new AbortController();
    void fetchExpertTeamLibrary(request.signal, source.revision).then(result => {
      if (request.signal.aborted) return;
      if (result.projectId !== source.projectId || result.revision !== source.revision) throw new Error('未读取到原任务修订。');
      setHistory(result);
      setFailure(undefined);
    }).catch(error => {
      if (!request.signal.aborted) setFailure({ source, message: error instanceof Error ? error.message : '原修订读取失败。' });
    });
    return () => request.abort();
  }, [source, missing, retry]);
  const roles = controls ? draftExperts(controls, library) : [];
  const error = missing && failure?.source === source ? failure?.message
    : source && library && ref?.startsWith('expert:') && !roles[0] ? '原修订中未找到该专家。' : undefined;
  return { roles, error, retry: () => { if (missing && error) setRetry(value => value + 1); } };
}

/** Coordinates the existing unsent draft owner and request feedback. Persisted roles come from the Runtime snapshot. */
export function useExpertSelection(input: {
  runId: string;
  registered: boolean;
  selectedExpertId: string | null | undefined;
  executionAgentId?: string;
  supportsExperts?: boolean;
  composerVisible?: boolean;
  disabledReason: string | null;
  commands: Pick<YunbaoRuntimeCommands, 'selectExpert'>;
}) {
  const scope = useRef({ runId: input.runId });
  if (scope.current.runId !== input.runId) scope.current = { runId: input.runId };
  const current = useRef(input);
  current.current = input;
  const subscribe = useCallback((listener: () => void) => subscribeComposerDraft(input.runId, listener), [input.runId]);
  const readRole = useCallback(() => readComposerDraft(input.runId).expertId, [input.runId]);
  // Subscribe only to the role primitive: typing does not rerender App or the transcript.
  const draftId = useSyncExternalStore(subscribe, readRole, readRole);
  const [feedback, setFeedback] = useState<{ runId: string; error: string | null; notice: string | null; unread?: boolean } | null>(null);
  const [busyRuns, setBusyRuns] = useState<string[]>([]);
  // Keep the synchronous guard across view switches, but never borrow another run's lock.
  const inFlight = useRef(new Set<string>());
  const pendingDraft = draftId !== undefined ? { runId: input.runId, id: draftId } : null;
  const selectedId = pendingDraft ? pendingDraft.id : input.selectedExpertId;

  async function select(id: string | null): Promise<boolean> {
    const target = current.current;
    const origin = scope.current;
    if (target.supportsExperts === false || target.disabledReason || inFlight.current.has(target.runId)) return false;
    if (isComposerDraftUnread(target.runId)) {
      retryComposerDraftPersistence(target.runId);
      const restored = readComposerDraft(target.runId);
      if (isComposerDraftUnread(target.runId) || restored.teamTask || restored.teamSubmission || restored.inputAttempt || restored.nativeContinuation) {
        const unread = isComposerDraftUnread(target.runId);
        setFeedback({ runId: target.runId, unread, error: unread
          ? '请回到输入框重试读取原草稿，再选择专家。' : '已恢复原任务草稿，请先核对后再切换专家。', notice: null });
        return false;
      }
    }
    if (!target.registered) {
      updateComposerDraft(target.runId, draft => ({ ...draft, expertId: id }));
      setFeedback({ runId: target.runId, error: null, notice: id === null ? '已回到普通对话。' : '已选择，下次发送时使用。草稿已保留。' });
      return true;
    }
    inFlight.current.add(target.runId);
    setBusyRuns(runs => [...runs, target.runId]);
    setFeedback({ runId: target.runId, error: null, notice: null });
    try {
      await target.commands.selectExpert(target.runId, id, target.executionAgentId);
      if (scope.current !== origin) return false;
      updateComposerDraft(target.runId, draft => ({ ...draft, expertId: undefined }));
      setFeedback({ runId: target.runId, error: null, notice: id === null ? '下次发送将使用普通对话。' : '选择已保存，下次发送时使用；当前执行不变。' });
      return true;
    } catch (error) {
      if (scope.current === origin) setFeedback({ runId: target.runId, error: error instanceof Error ? error.message : '专家选择失败', notice: null });
      return false;
    } finally {
      inFlight.current.delete(target.runId);
      setBusyRuns(runs => runs.filter(runId => runId !== target.runId));
    }
  }

  return {
    selectedId,
    // undefined preserves existing execution-profile behavior until explicitly selected.
    selectionForSend: input.supportsExperts === false ? undefined : draftId,
    draftSelection: input.supportsExperts === false ? null : pendingDraft,
    busy: busyRuns.includes(input.runId),
    // The Composer already shows this failure with the working recovery action.
    error: feedback?.runId === input.runId && !(feedback.unread && (input.composerVisible || !isComposerDraftUnread(input.runId))) ? feedback.error : null,
    notice: feedback?.runId === input.runId ? feedback.notice : null,
    select,
    clearSubmittedDraft(runId: string, id: string | null) {
      updateComposerDraft(runId, draft => draft.expertId === id ? { ...draft, expertId: undefined } : draft);
    },
  };
}

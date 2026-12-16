import type { ModelRequestMeasurements } from '@yunbao/workstation-shared-types';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { TaskNoteEvolutionTarget, TaskNoteObservationRequest, TaskNoteOperation, TaskNoteSourceRef, TaskNoteUpdateRequest, TaskNoteUpdateMeasurement, TaskNotesDocument, TaskNoteExperience, TaskNoteExperienceSaveRequest, TaskNoteExperienceExtractRequest } from '@yunbao/workstation-shared-types';
import { cancelTaskNotes, readTaskNotes, saveTaskObservation, TaskNotesApiError, updateTaskNotes, extractTaskExperiences, saveTaskExperience } from '../services/taskNotesApi';
import type { TaskNoteWatch, TaskNoteWatchRequest } from '@yunbao/workstation-shared-types';
import { configureTaskNoteWatch } from '../services/taskNotesApi';

export interface TaskNoteRecoveryOptions {
  failedModel: string;
  same: boolean;
  switchModel: boolean;
  alternatives?: string[];
}

function recoveryOptions(error: unknown, failedModel: string): TaskNoteRecoveryOptions | null {
  if (!(error instanceof TaskNotesApiError) || error.code === 'INCOMPLETE_RESPONSE' || (error.code === 'HTTP_ERROR' && error.status >= 500)) {
    // Delivery is uncertain. Reconcile with the same receipt before changing models.
    return { failedModel, same: true, switchModel: false };
  }
  if (error.code === 'MATERIAL_TOO_LARGE') {
    return error.alternativeModelIds?.length
      ? { failedModel, same: false, switchModel: true, alternatives: error.alternativeModelIds } : null;
  }
  if (['BUDGET_LIMITED', 'MODEL_AUTH', 'OUTPUT_LIMIT'].includes(error.code)) {
    return { failedModel, same: false, switchModel: true };
  }
  return error.code.startsWith('MODEL_') || error.code === 'INVALID_SUMMARY'
    ? { failedModel, same: true, switchModel: true } : null;
}

/** One product document and explicit request lifecycle; no Runtime subscription. */
export function useTaskNotes(runId: string, active: boolean) {
  const [failedUpdate, setFailedUpdate] = useState<{ runId: string; request: TaskNoteUpdateRequest; options: TaskNoteRecoveryOptions } | null>(null);
  const [state, setState] = useState({ runId, document: null as TaskNotesDocument | null, lastUpdateMeasurement: null as TaskNoteUpdateMeasurement | null, failedModelRequests: null as ModelRequestMeasurements | null, loaded: false, loading: false, saving: false, error: null as string | null, operation: null as TaskNoteOperation | null, notice: null as string | null, watch: null as TaskNoteWatch | null });
  const requestRef = useRef<AbortController | null>(null);
  const saveInFlightRef = useRef(false);
  const retryRef = useRef<{ fingerprint: string; request: TaskNoteObservationRequest } | null>(null);
  const updateRetryRef = useRef<{ fingerprint: string; request: TaskNoteUpdateRequest } | null>(null);
  const updateRef = useRef<{ runId: string; request: TaskNoteUpdateRequest | TaskNoteExperienceExtractRequest; controller: AbortController } | null>(null);
  const experienceRetryRef = useRef<{ fingerprint: string; request: TaskNoteExperienceSaveRequest } | null>(null);
  const cancelRef = useRef<string | null>(null);
  const operationEpoch = useRef(0);
  const identity = useRef({ runId, active });
  identity.current = { runId, active };

  const refresh = useCallback(async (quiet = false) => {
    if (!active || saveInFlightRef.current || updateRef.current) return;
    setFailedUpdate(null);
    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    setState((current) => ({
      ...current,
      runId, document: current.runId === runId ? current.document : null,
      lastUpdateMeasurement: current.runId === runId ? current.lastUpdateMeasurement : null,
      operation: current.runId === runId ? current.operation : null,
      watch: current.runId === runId ? current.watch : null,
      notice: current.runId === runId ? current.notice : null,
      loaded: current.runId === runId && current.loaded, loading: !quiet, saving: false, error: null, failedModelRequests: null,
    }));
    try {
      const { document, operation, last_update_measurement, watch } = await readTaskNotes(runId, request.signal);
      if (request.signal.aborted || identity.current.runId !== runId || !identity.current.active) return;
      setState((current) => ({ ...current, runId, document, lastUpdateMeasurement: last_update_measurement ?? null, operation, watch: watch ?? null, loaded: true, loading: false, saving: false, error: null, failedModelRequests: null }));
    } catch (error) {
      if (request.signal.aborted || identity.current.runId !== runId || !identity.current.active) return;
      setState((current) => ({ ...current, loading: false, error: error instanceof Error ? error.message : String(error) }));
    }
  }, [active, runId]);

  useEffect(() => {
    void refresh();
    return () => {
      operationEpoch.current++;
      requestRef.current?.abort(); saveInFlightRef.current = false;
      const pending = updateRef.current;
      if (pending) {
        updateRef.current = null;
        updateRetryRef.current = null;
        // Detach locally immediately, but explicitly notify the same backend
        // request as well as closing its HTTP connection. Never cancel another run.
        pending.controller.abort();
        void cancelTaskNotes(pending.runId, pending.request.request_id).catch(error => {
          console.warn({
            run_id: pending.runId, node_id: null, source: 'useTaskNotes', level: 'warn',
            timestamp: new Date().toISOString(), request_id: pending.request.request_id,
            message: '任务记录取消未确认；重新打开后请核对操作状态。', error,
          });
        });
      }
      cancelRef.current = null;
    };
  }, [refresh]);

  // Read-only confirmation while this reader is visible. Task-level opt-in is
  // owned by the backend, not this timer or the panel's cleanup.
  useEffect(() => {
    if (!active || (!state.operation && !state.watch?.enabled) || updateRef.current || state.loading || state.error || state.saving) return;
    const timer = window.setTimeout(() => { void refresh(true); }, state.operation ? 500 : 2000);
    return () => window.clearTimeout(timer);
  }, [active, state.operation, state.watch, state.loading, state.error, state.saving, refresh]);

  const configureWatch = useCallback(async (request: TaskNoteWatchRequest) => {
    const { watch } = await configureTaskNoteWatch(runId, request);
    if (identity.current.runId === runId && identity.current.active) {
      setState(current => ({ ...current, watch }));
      await refresh(true);
    }
  }, [runId, refresh]);

  const update = useCallback(async (modelId: string, range: TaskNoteUpdateRequest['range'], entryIds: string[] | null, purpose: 'organize' | 'check' = 'organize', focus?: TaskNoteEvolutionTarget) => {
    if (!active || !modelId || !state.loaded || state.runId !== runId || state.loading || saveInFlightRef.current || updateRef.current || state.operation) return false;
    const fingerprint = JSON.stringify([runId, modelId, range, entryIds, purpose, focus]);
    const body = updateRetryRef.current?.fingerprint === fingerprint ? updateRetryRef.current.request : {
      request_id: crypto.randomUUID(), model_id: modelId, document_id: state.document?.id ?? null,
      expected_revision: state.document?.revision ?? 0, range, entry_ids: entryIds,
      ...(purpose === 'check' ? { purpose, ...(focus ? { focus } : {}) } : {}),
    };
    updateRetryRef.current = { fingerprint, request: body };
    setFailedUpdate(null);
    operationEpoch.current++;
    requestRef.current?.abort();
    const pending = { runId, request: body, controller: new AbortController() };
    updateRef.current = pending;
    const current = () => updateRef.current === pending && identity.current.runId === runId && identity.current.active;
    setState(value => ({ ...value, operation: { request_id: body.request_id, started_at: new Date().toISOString(), status: 'generating', ...(purpose === 'check' ? { purpose } : {}) }, error: null, failedModelRequests: null, notice: null }));
    try {
      const { document, last_update_measurement } = await updateTaskNotes(runId, body, pending.controller.signal);
      if (!current()) return false;
      updateRetryRef.current = null;
      setState(value => ({ ...value, document, lastUpdateMeasurement: last_update_measurement ?? null, operation: null,
        notice: purpose === 'check' ? '本次检查已保存，请核对发现及覆盖范围。' : '任务记录已保存，请核对归纳与证据。' }));
      return true;
    } catch (error) {
      if (!current()) return false;
      const cancelled = error instanceof TaskNotesApiError && error.code === 'UPDATE_CANCELLED';
      const options = recoveryOptions(error, modelId);
      if (!options?.same && error instanceof TaskNotesApiError && error.status < 500) updateRetryRef.current = null;
      if (options) setFailedUpdate({ runId, request: body, options });
      setState(value => ({ ...value, operation: null,
        failedModelRequests: error instanceof TaskNotesApiError ? error.modelRequests ?? null : null,
        error: cancelled ? null : `${purpose === 'check' ? '检查' : '整理'}未确认：${(error instanceof Error ? error.message : String(error)).replace(/[。.]$/, '')}。`,
        notice: cancelled ? `本次${purpose === 'check' ? '检查' : '整理'}已取消，已有记录保留。` : null,
      }));
      return false;
    } finally {
      if (updateRef.current === pending) {
        updateRef.current = null;
        operationEpoch.current++;
        cancelRef.current = null;
      }
    }
  }, [active, runId, state]);

  const cancel = useCallback(async () => {
    const operation = state.operation;
    if (!active || !operation || cancelRef.current) return;
    const requestId = operation.request_id;
    const epoch = operationEpoch.current;
    cancelRef.current = requestId;
    const pending = updateRef.current;
    const current = () => identity.current.runId === runId && identity.current.active && cancelRef.current === requestId && operationEpoch.current === epoch;
    setState(value => ({ ...value, operation: { ...operation, status: 'cancelling' }, error: null, failedModelRequests: null }));
    try {
      const result = await cancelTaskNotes(runId, requestId);
      if (!current()) return;
      if (result.status !== 'cancelling') {
        if (pending && updateRef.current === pending) { updateRef.current = null; pending.controller.abort(); }
        updateRetryRef.current = null;
        setState(value => ({ ...value, operation: null,
          document: result.status === 'saved' ? result.document : value.document,
          lastUpdateMeasurement: result.status === 'saved' ? result.last_update_measurement ?? null : value.lastUpdateMeasurement,
          notice: result.status === 'saved' ? '记录已在取消前保存，未撤销保存。' : `本次${operation.purpose === 'compare' ? '经验核对' : operation.purpose === 'extract' ? '经验提炼' : operation.purpose === 'check' ? '检查' : '整理'}已取消，已有记录保留。`,
        }));
      }
    } catch (error) {
      if (current()) setState(value => ({ ...value, error: `取消未确认：${error instanceof Error ? error.message : String(error)}。请重试取消。` }));
    } finally {
      if (cancelRef.current === requestId && operationEpoch.current === epoch) cancelRef.current = null;
    }
  }, [active, runId, state.operation]);

  const extract = useCallback(async (modelId: string, experience: TaskNoteExperience, instruction?: string) => {
    if (!active || !modelId || !state.loaded || !state.document || state.runId !== runId || state.loading || saveInFlightRef.current || updateRef.current || state.operation) return null;
    setFailedUpdate(null);
    const body: TaskNoteExperienceExtractRequest = { request_id: crypto.randomUUID(), model_id: modelId,
      document_id: state.document.id, expected_revision: state.document.revision, experience, instruction, purpose: 'extract' };
    operationEpoch.current++;
    requestRef.current?.abort();
    const pending = { runId, request: body, controller: new AbortController() };
    updateRef.current = pending;
    const current = () => updateRef.current === pending && identity.current.runId === runId && identity.current.active;
    setState(value => ({ ...value, operation: { request_id: body.request_id, started_at: new Date().toISOString(), status: 'generating', purpose: 'extract' }, error: null, failedModelRequests: null, notice: null }));
    try {
      const result = await extractTaskExperiences(runId, body, pending.controller.signal);
      if (!current()) return null;
      setState(value => ({ ...value, operation: null, notice: '提炼建议已就绪，尚未保存。请核对具体内容与适用范围。' }));
      return result;
    } catch (error) {
      if (!current()) return null;
      const cancelled = error instanceof TaskNotesApiError && error.code === 'UPDATE_CANCELLED';
      setState(value => ({ ...value, operation: null, failedModelRequests: error instanceof TaskNotesApiError ? error.modelRequests ?? null : null, error: cancelled ? null : `经验提炼未确认：${error instanceof Error ? error.message : String(error)}。已有记录和草稿保留。`, notice: cancelled ? '本次提炼已取消，已有记录和草稿保留。' : null }));
      return null;
    } finally {
      if (updateRef.current === pending) { updateRef.current = null; operationEpoch.current++; cancelRef.current = null; }
    }
  }, [active, runId, state]);

  const saveExperience = useCallback(async (experience: TaskNoteExperience, experienceId?: string) => {
    if (!active || !state.loaded || !state.document || state.runId !== runId || state.loading || saveInFlightRef.current || updateRef.current || state.operation) return null;
    setFailedUpdate(null);
    saveInFlightRef.current = true;
    const fingerprint = JSON.stringify([runId, experience, experienceId]);
    const body = experienceRetryRef.current?.fingerprint === fingerprint ? experienceRetryRef.current.request : {
      request_id: crypto.randomUUID(), document_id: state.document.id, expected_revision: state.document.revision, experience, experience_id: experienceId,
    };
    experienceRetryRef.current = { fingerprint, request: body };
    requestRef.current?.abort();
    const request = new AbortController(); requestRef.current = request;
    const current = () => !request.signal.aborted && identity.current.runId === runId && identity.current.active;
    setState(value => ({ ...value, saving: true, error: null, failedModelRequests: null, notice: null }));
    try {
      const result = await saveTaskExperience(runId, body, request.signal);
      if (!current()) return null;
      experienceRetryRef.current = null;
      setState(value => ({ ...value, document: result.document, saving: false, notice: '经验素材已保存到本次任务记录；未收藏、发送或启用。' }));
      return result.experience_id;
    } catch (error) {
      if (!current()) return null;
      if (error instanceof TaskNotesApiError && error.status < 500) experienceRetryRef.current = null;
      setState(value => ({ ...value, saving: false, error: `经验保存未确认：${error instanceof Error ? error.message : String(error)}。草稿仍保留。` }));
      return null;
    } finally {
      if (requestRef.current === request) saveInFlightRef.current = false;
    }
  }, [active, runId, state]);

  const observe = useCallback(async (text: string, relatedEntryIds: string[], sources: TaskNoteSourceRef[] = [], evolutionTarget?: TaskNoteEvolutionTarget) => {
    if (!active || !state.loaded || state.runId !== runId || state.loading || state.saving || saveInFlightRef.current || updateRef.current || state.operation) return false;
    setFailedUpdate(null);
    saveInFlightRef.current = true;
    // Keep the request receipt for an explicit retry after an uncertain network result.
    // A subsequent GET may already include the uncertain save. Reuse its exact
    // request (including the original expected revision), rather than duplicating
    // the observation under a new id simply because the visible revision changed.
    const fingerprint = JSON.stringify([runId, text, relatedEntryIds, sources, evolutionTarget]);
    const body = retryRef.current?.fingerprint === fingerprint ? retryRef.current.request : {
      request_id: crypto.randomUUID(), document_id: state.document?.id ?? null,
      expected_revision: state.document?.revision ?? 0, text, related_entry_ids: relatedEntryIds, sources,
      ...(evolutionTarget ? { evolution_target: evolutionTarget } : {}),
    };
    retryRef.current = { fingerprint, request: body };
    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    setState((current) => ({ ...current, saving: true, error: null, failedModelRequests: null, notice: null }));
    try {
      const { document } = await saveTaskObservation(runId, body, request.signal);
      if (request.signal.aborted || identity.current.runId !== runId || !identity.current.active) return false;
      retryRef.current = null;
      setState(current => ({ ...current, runId, document, loaded: true, loading: false, saving: false, error: null, failedModelRequests: null }));
      return true;
    } catch (error) {
      if (request.signal.aborted || identity.current.runId !== runId || !identity.current.active) return false;
      if (error instanceof TaskNotesApiError && error.status < 500) retryRef.current = null;
      setState((current) => ({ ...current, saving: false, error: error instanceof Error ? error.message : String(error) }));
      return false;
    } finally {
      if (requestRef.current === request) saveInFlightRef.current = false;
    }
  }, [active, runId, state]);

  const retryUpdate = active && state.error && !state.operation && failedUpdate?.runId === runId
    ? (modelId?: string) => {
      const { request: previous, options } = failedUpdate;
      if (modelId && (!options.switchModel || modelId === previous.model_id
        || (options.alternatives && !options.alternatives.includes(modelId)))) return Promise.resolve(false);
      if (!modelId && !options.same) return Promise.resolve(false);
      return update(modelId ?? previous.model_id, previous.range, previous.entry_ids, previous.purpose ?? 'organize', previous.focus ?? undefined);
    } : undefined;
  return { ...(state.runId === runId ? state : { runId, document: null, lastUpdateMeasurement: null, loaded: false, loading: active, saving: false, error: null, failedModelRequests: null, operation: null, notice: null, watch: null }), refresh, observe, update, extract, saveExperience, cancel, configureWatch,
    retryUpdate, retryOptions: retryUpdate ? failedUpdate?.options : undefined,
    retryPurpose: retryUpdate ? failedUpdate?.request.purpose ?? 'organize' : undefined };
}

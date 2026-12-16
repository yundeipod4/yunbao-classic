import { useCallback, useEffect, useRef, useState } from 'react';
import type { TaskNoteMaterial } from '@yunbao/workstation-shared-types';
import { taskNoteMaterialId } from '../../services/taskNoteMaterial';

import {
  streamScratchDiscussion,
  summarizeScratchDiscussion,
  type ScratchDiscussionMessage,
  type ScratchDiscussionStreamEvent,
  type ScratchDiscussionSummary,
} from '../../services/scratchDiscussionApi';

export type ScratchDiscussionSessionState = {
  material?: TaskNoteMaterial;
  anchor: string;
  sourceMessageId?: string;
  sourceStatus?: ScratchDiscussionStreamEvent['sourceStatus'];
  sourceKey: string;
  earlierDrafts: Readonly<Record<string, string>>;
  anchorExpanded: boolean;
  messages: ScratchDiscussionMessage[];
  input: string;
  loading: boolean;
  error: string | null;
  failedUserId?: string;
};

type ScratchDiscussionSessions = Record<string, ScratchDiscussionSessionState>;

function emptySession(
  anchor: string, sourceKey: string, material?: TaskNoteMaterial, sourceMessageId?: string,
): ScratchDiscussionSessionState {
  return {
    material: material ? structuredClone(material) : undefined,
    anchor: anchor.trim(),
    sourceMessageId,
    sourceKey,
    earlierDrafts: {},
    anchorExpanded: false,
    messages: [],
    input: '',
    loading: false,
    error: null,
  };
}

function upsertAssistantDelta(
  messages: ScratchDiscussionMessage[],
  event: ScratchDiscussionStreamEvent,
): ScratchDiscussionMessage[] {
  const index = messages.findIndex((item) => item.id === event.messageId);
  const current = index >= 0
    ? messages[index]
    : {
      id: event.messageId,
      role: 'assistant' as const,
      content: '',
      thinking: '',
      lifecycle: 'streaming' as const,
    };
  const next: ScratchDiscussionMessage = {
    ...current,
    content: event.kind === 'text_delta'
      ? `${current.content}${event.delta ?? ''}`
      : current.content,
    thinking: event.kind === 'reasoning_delta'
      ? `${current.thinking ?? ''}${event.delta ?? ''}`
      : current.thinking,
    thinkingStreaming: event.kind === 'reasoning_delta',
    lifecycle: 'streaming',
  };
  if (index < 0) return [...messages, next];
  return messages.map((item, itemIndex) => (itemIndex === index ? next : item));
}

function sealAssistantMessage(
  messages: ScratchDiscussionMessage[],
  event: ScratchDiscussionStreamEvent,
): ScratchDiscussionMessage[] {
  const index = messages.findIndex((item) => item.id === event.messageId);
  const current = index >= 0 ? messages[index] : undefined;
  const next: ScratchDiscussionMessage = {
    id: event.messageId,
    role: 'assistant',
    content: event.reply ?? current?.content ?? '',
    thinking: current?.thinking,
    thinkingStreaming: false,
    lifecycle: 'sealed',
  };
  if (index < 0) return [...messages, next];
  return messages.map((item, itemIndex) => (itemIndex === index ? next : item));
}

function failAttempt(messages: ScratchDiscussionMessage[], userId: string): ScratchDiscussionMessage[] {
  return messages.map(item => (item.id === userId || item.lifecycle === 'streaming')
    ? { ...item, lifecycle: 'failed', thinkingStreaming: false } : item);
}

export function sealedScratchHistory(messages: ScratchDiscussionMessage[]): ScratchDiscussionMessage[] {
  const history: ScratchDiscussionMessage[] = [];
  let question: ScratchDiscussionMessage | undefined;
  for (const message of messages) {
    if (message.role === 'user') {
      question = message.lifecycle === 'failed' ? undefined : message;
    } else if (question && message.lifecycle === 'sealed' && message.content.trim()) {
      history.push(question, message);
      question = undefined;
    }
  }
  return history;
}

/**
 * App-level fixed-G2 side-chat state. The right detail host owns visibility;
 * this controller keeps each run's ephemeral transcript isolated and prevents
 * late responses from reviving a closed or replaced side chat.
 */
export function useScratchDiscussionController() {
  const [sessions, setSessions] = useState<ScratchDiscussionSessions>({});
  const sessionsRef = useRef<ScratchDiscussionSessions>({});
  const requestVersionsRef = useRef(new Map<string, number>());
  const requestAbortRef = useRef(new Map<string, AbortController>());
  useEffect(() => () => {
    requestAbortRef.current.forEach(controller => controller.abort());
    requestAbortRef.current.clear();
    requestVersionsRef.current.forEach((version, key) => requestVersionsRef.current.set(key, version + 1));
  }, []);

  const commit = useCallback((
    update: (current: ScratchDiscussionSessions) => ScratchDiscussionSessions,
  ) => {
    const next = update(sessionsRef.current);
    sessionsRef.current = next;
    setSessions(next);
  }, []);

  const updateSession = useCallback((
    runId: string,
    update: (current: ScratchDiscussionSessionState) => ScratchDiscussionSessionState,
  ) => {
    commit((current) => {
      const session = current[runId];
      if (!session) return current;
      return { ...current, [runId]: update(session) };
    });
  }, [commit]);

  const invalidateRequest = useCallback((runId: string) => {
    requestVersionsRef.current.set(
      runId,
      (requestVersionsRef.current.get(runId) ?? 0) + 1,
    );
    requestAbortRef.current.get(runId)?.abort();
    requestAbortRef.current.delete(runId);
  }, []);

  const open = useCallback((runId: string, anchor = '', material?: TaskNoteMaterial, sourceMessageId?: string) => {
    const normalizedAnchor = anchor.trim();
    const existing = sessionsRef.current[runId];
    const sourceKey = JSON.stringify(material
      ? [material.kind, taskNoteMaterialId(material)]
      : ['quote', sourceMessageId ?? null, normalizedAnchor]);
    if (existing && (existing.sourceKey === sourceKey || (!material && !normalizedAnchor && !sourceMessageId))) return;
    invalidateRequest(runId);
    commit((current) => {
      const next = emptySession(normalizedAnchor, sourceKey, material, sourceMessageId);
      if (existing) {
        const earlierDrafts = { ...existing.earlierDrafts };
        if (existing.input) earlierDrafts[existing.sourceKey] = existing.input;
        next.input = earlierDrafts[sourceKey] ?? '';
        delete earlierDrafts[sourceKey];
        next.earlierDrafts = earlierDrafts;
      }
      return { ...current, [runId]: next };
    });
  }, [commit, invalidateRequest]);

  const close = useCallback((runId: string) => {
    invalidateRequest(runId);
    commit((current) => {
      if (!current[runId]) return current;
      const { [runId]: _removed, ...rest } = current;
      void _removed;
      return rest;
    });
  }, [commit, invalidateRequest]);

  const setAnchorExpanded = useCallback((runId: string, expanded: boolean) => {
    updateSession(runId, (current) => ({ ...current, anchorExpanded: expanded }));
  }, [updateSession]);

  const setInput = useCallback((runId: string, input: string) => {
    updateSession(runId, (current) => ({ ...current, input }));
  }, [updateSession]);

  const submit = useCallback(async (runId: string, retry = false) => {
    const current = sessionsRef.current[runId];
    if (!current || current.loading) return;
    const retryIndex = retry && current.failedUserId
      ? current.messages.findIndex(message => message.id === current.failedUserId) : -1;
    const previousQuestion = retryIndex === -1 ? undefined : current.messages[retryIndex];
    const text = retry ? previousQuestion?.content : current.input.trim();
    if (!text) return;

    const requestVersion = (requestVersionsRef.current.get(runId) ?? 0) + 1;
    requestVersionsRef.current.set(runId, requestVersion);
    const requestId = globalThis.crypto?.randomUUID?.()
      ?? `scratch-${Date.now().toString(36)}-${requestVersion.toString(36)}`;
    const controller = new AbortController();
    requestAbortRef.current.get(runId)?.abort();
    requestAbortRef.current.set(runId, controller);
    const history = sealedScratchHistory(current.messages);
    const userId = previousQuestion?.id ?? `scratch-user:${requestId}`;
    updateSession(runId, (session) => ({
      ...session,
      messages: [
        ...(retry ? session.messages.slice(0, retryIndex) : session.messages),
        { id: userId, role: 'user', content: text },
      ],
      // Keep the draft until the server accepts the complete request.
      loading: true,
      error: null,
      failedUserId: undefined,
    }));

    let accepted = false;
    try {
      let lastSeq = -1;
      await streamScratchDiscussion(
        {
          requestId,
          runId,
          text,
          anchor: current.anchor,
          sourceMessageId: current.material ? undefined : current.sourceMessageId,
          taskNoteMaterials: current.material ? [current.material] : undefined,
          history,
          signal: controller.signal,
        },
        (event) => {
          if (
            requestVersionsRef.current.get(runId) !== requestVersion
            || event.seq <= lastSeq
          ) return;
          lastSeq = event.seq;
          if (event.lifecycle === 'started') {
            accepted = true;
            updateSession(runId, session => ({
              ...session,
              sourceStatus: event.sourceStatus,
              input: !retry && session.input === current.input ? '' : session.input,
            }));
          } else if (event.lifecycle === 'delta') {
            updateSession(runId, (session) => ({
              ...session,
              messages: upsertAssistantDelta(session.messages, event),
            }));
          } else if (event.lifecycle === 'sealed') {
            updateSession(runId, (session) => ({
              ...session,
              messages: sealAssistantMessage(session.messages, event),
              loading: false,
              error: null,
            }));
          } else if (event.lifecycle === 'failed') {
            updateSession(runId, (session) => ({
              ...session,
              messages: failAttempt(session.messages, userId),
              loading: false,
              error: event.message || '临时讨论请求失败',
              failedUserId: userId,
            }));
          }
        },
      );
    } catch (error) {
      if (
        controller.signal.aborted
        || requestVersionsRef.current.get(runId) !== requestVersion
      ) return;
      controller.abort();
      updateSession(runId, (session) => ({
        ...session,
        messages: accepted || retry
          ? failAttempt(session.messages, userId)
          : session.messages.filter(message => message.id !== userId),
        loading: false,
        error: error instanceof Error ? error.message : String(error),
        failedUserId: accepted || retry ? userId : undefined,
      }));
    } finally {
      if (requestAbortRef.current.get(runId) === controller) {
        requestAbortRef.current.delete(runId);
      }
    }
  }, [updateSession]);

  const summary = useCallback((runId: string): ScratchDiscussionSummary | null => {
    const current = sessionsRef.current[runId];
    const result = current && !current.material ? summarizeScratchDiscussion(current) : null;
    if (!result) return null;
    if (current.sourceStatus === 'missing') return { ...result, sourceUnavailable: true };
    if (current.sourceStatus === 'resolved') return { ...result, sourceMessageId: current.sourceMessageId };
    return result;
  }, []);

  return {
    sessions,
    open,
    close,
    setAnchorExpanded,
    setInput,
    submit,
    summary,
  };
}

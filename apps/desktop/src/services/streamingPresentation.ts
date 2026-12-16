/**
 * The live activity row belongs to the run, not to the last rendered message.
 * Tool narration is also an assistant message, so message ordering cannot be
 * used as a proxy for whether a plain-chat run is still working.
 */
export function shouldShowLiveWorking(input: {
  isRunning: boolean;
  isPlainLlmChat: boolean;
  showWorkflowThinking: boolean;
}): boolean {
  return (input.isRunning && input.isPlainLlmChat) || input.showWorkflowThinking;
}

export type StreamingTextState = {
  settledContent: string;
  streamedDelta: string;
};

export type StreamingTextTransition = StreamingTextState & {
  appended: boolean;
};

/**
 * Direct behavioral port of the reference Markstream text-node transition.
 * The already-settled prefix is never replayed. Only a cumulative suffix is
 * exposed as a transient delta; rewrites settle atomically.
 */
export function resolveStreamingTextState({
  nextContent,
  persistedContent,
  currentState,
  streamingEnabled,
  streamRenderVersionChanged = false,
}: {
  nextContent: string;
  persistedContent?: string;
  currentState: StreamingTextState;
  streamingEnabled: boolean;
  streamRenderVersionChanged?: boolean;
}): StreamingTextTransition {
  if (!streamingEnabled) {
    return {
      settledContent: nextContent,
      streamedDelta: '',
      appended: false,
    };
  }

  const visibleContent = `${currentState.settledContent}${currentState.streamedDelta}`;
  if (currentState.streamedDelta && visibleContent === nextContent) {
    return streamRenderVersionChanged
      ? { settledContent: visibleContent, streamedDelta: '', appended: false }
      : { ...currentState, appended: false };
  }

  const previousContent = persistedContent ?? visibleContent;
  if (
    previousContent
    && nextContent.startsWith(previousContent)
    && nextContent.length > previousContent.length
  ) {
    return {
      settledContent: previousContent,
      streamedDelta: nextContent.slice(previousContent.length),
      appended: true,
    };
  }

  return {
    settledContent: nextContent,
    streamedDelta: '',
    appended: false,
  };
}

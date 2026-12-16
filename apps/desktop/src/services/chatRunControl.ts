export type PlainChatControl = 'send' | 'stop' | 'stopping' | 'continue';

export function resolvePlainChatControl({
  isRunning,
  isPlainLlmChat,
  stopPending,
  awaitingContinue,
  canContinue,
}: {
  isRunning: boolean;
  isPlainLlmChat: boolean;
  stopPending: boolean;
  awaitingContinue: boolean;
  canContinue: boolean;
}): PlainChatControl {
  if (!isPlainLlmChat) return 'send';
  if (isRunning && stopPending) return 'stopping';
  // awaitingContinue is set before backend cleanup. Until idle, keep Stop
  // retryable after a failed request or reconnect; never offer Continue.
  if (isRunning) return 'stop';
  if (!isRunning && awaitingContinue && canContinue) return 'continue';
  return 'send';
}

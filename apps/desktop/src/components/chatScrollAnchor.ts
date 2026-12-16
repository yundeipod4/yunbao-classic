export type ScrollAnchor = {
  messageId: string;
  offsetFromTop: number;
};

export type MessageAnchorRect = {
  messageId: string;
  top: number;
  bottom: number;
};

export type ScrollMetrics = {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
};

/**
 * The first assistant row exists before its persisted message does. Its turn
 * identity survives sealing, while the transport message ID does not exist
 * until the final state barrier. Use that turn ID for the scroll anchor so a
 * live-to-sealed transition cannot invalidate an in-progress layout lock.
 */
export function chatMessageAnchorId(
  turnId: string,
  messageId: string | null,
  assistantTurnOwner: boolean,
): string {
  return assistantTurnOwner ? turnId : messageId ?? turnId;
}

/** Bottom proximity only; explicit user intent decides whether to follow. */
export function isScrollNearBottom(
  { scrollTop, scrollHeight, clientHeight }: ScrollMetrics,
  thresholdPx = 120,
): boolean {
  return scrollHeight - clientHeight - scrollTop <= thresholdPx;
}

/**
 * Pick the first message that is visible in the scroll viewport.  Keeping this
 * message at the same visual offset survives width-driven text reflow; a
 * scroll-height ratio does not.
 */
export function captureVisibleMessageAnchor(
  rects: readonly MessageAnchorRect[],
  containerTop: number,
): ScrollAnchor | null {
  const firstVisible = rects.find((rect) => rect.bottom > containerTop + 4);
  if (!firstVisible) return null;
  return {
    messageId: firstVisible.messageId,
    offsetFromTop: firstVisible.top - containerTop,
  };
}

/** Positive delta means the scroll container must scroll down. */
export function scrollDeltaForAnchor(
  targetTop: number,
  containerTop: number,
  anchor: ScrollAnchor,
): number {
  return targetTop - (containerTop + anchor.offsetFromTop);
}

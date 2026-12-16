export type ChatFrameGeometryInput = {
  canvasWidth: number;
  maxFrameWidth?: number;
};

export type ChatDockGeometryInput = {
  dockHeight: number;
  contentGap: number;
};

/** One geometry contract shared by Timeline, live activity, work panels and composer. */
export function resolveChatFrameGeometry({
  canvasWidth,
  maxFrameWidth = 760,
}: ChatFrameGeometryInput): {
  frameWidth: number;
  frameLeft: number;
  frameRight: number;
} {
  const safeCanvasWidth = Math.max(0, canvasWidth);
  const frameWidth = Math.min(Math.max(0, maxFrameWidth), safeCanvasWidth);
  const frameLeft = (safeCanvasWidth - frameWidth) / 2;
  return { frameWidth, frameLeft, frameRight: frameLeft + frameWidth };
}

/**
 * Fixed G2 positions the Dock over the bottom of the conversation pane. The
 * scroll content therefore reserves the measured Dock height plus the 48px
 * reading veil, while floating controls use the Dock height itself.
 */
export function resolveChatDockGeometry({
  dockHeight,
  contentGap,
}: ChatDockGeometryInput): {
  dockViewportClearance: number;
  transcriptBottomPad: number;
  downstreamCueBottom: number;
} {
  const dockViewportClearance = Math.max(0, dockHeight);
  return {
    dockViewportClearance,
    transcriptBottomPad: dockViewportClearance + Math.max(0, contentGap),
    downstreamCueBottom: resolveDownstreamCueBottom(dockViewportClearance),
  };
}

/** Keep the cue visually separate from the Dock without creating a backdrop. */
export function resolveDownstreamCueBottom(dockClearance: number): number {
  return Math.max(0, dockClearance) + 12;
}

export function shouldPinChatAfterDockResize(input: {
  previousClearance: number;
  nextClearance: number;
  following: boolean;
}): boolean {
  return input.following
    && Math.abs(input.nextClearance - input.previousClearance) >= 1;
}

export function shouldPinChatAfterContentResize(input: {
  following: boolean;
  hydrating: boolean;
  layoutAnimating: boolean;
  userIntentActive: boolean;
}): boolean {
  return input.following
    && !input.hydrating
    && !input.layoutAnimating
    && !input.userIntentActive;
}

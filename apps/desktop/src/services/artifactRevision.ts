import type {
  ArtifactActivitySummary,
  YunbaoArtifact,
} from './yunbaoApi';

export type ArtifactRevisionPhase =
  | 'idle'
  | 'editing'
  | 'starting'
  | 'generating'
  | 'loading_result'
  | 'done'
  | 'error';

export interface ArtifactRevisionState {
  phase: ArtifactRevisionPhase;
  panelOpen: boolean;
  draft: string;
  chars: number;
  error: string | null;
  result: YunbaoArtifact | null;
}

export const initialArtifactRevisionState: ArtifactRevisionState = {
  phase: 'idle',
  panelOpen: false,
  draft: '',
  chars: 0,
  error: null,
  result: null,
};

export type ArtifactRevisionEvent =
  | { type: 'open' }
  | { type: 'cancel' }
  | { type: 'draft_changed'; draft: string }
  | { type: 'started' }
  | { type: 'progress'; chars: number }
  | { type: 'generated'; artifact: YunbaoArtifact }
  | { type: 'preview_ready' }
  | { type: 'failed'; message: string }
  | { type: 'reset' };

export function revisionProgressLabel(chars: number): string {
  return chars > 0
    ? `正在生成新网页 · 已生成 ${chars} 字`
    : '正在理解修改意见…';
}

export function shouldPresentRevisionResult(
  sourcePath: string,
  currentOpenPath: string | null,
): boolean {
  return currentOpenPath === sourcePath;
}

export function shouldRefreshMuseumForArtifactActivity(
  lastCompletedAt: string | null,
  activity: ArtifactActivitySummary,
): boolean {
  return (
    activity.latest_status === 'done'
    && activity.latest_updated_at !== null
    && activity.latest_updated_at !== lastCompletedAt
  );
}

export function reduceArtifactRevision(
  state: ArtifactRevisionState,
  event: ArtifactRevisionEvent,
): ArtifactRevisionState {
  switch (event.type) {
    case 'open':
      return { ...state, phase: 'editing', panelOpen: true, error: null };
    case 'cancel':
      return { ...state, phase: 'idle', panelOpen: false, error: null };
    case 'draft_changed':
      return { ...state, draft: event.draft, error: null };
    case 'started':
      return {
        ...state,
        phase: 'starting',
        panelOpen: false,
        chars: 0,
        error: null,
        result: null,
      };
    case 'progress':
      return {
        ...state,
        phase: 'generating',
        chars: Math.max(state.chars, event.chars),
      };
    case 'generated':
      return { ...state, phase: 'loading_result', result: event.artifact };
    case 'preview_ready':
      return { ...state, phase: 'done', panelOpen: false };
    case 'failed':
      return {
        ...state,
        phase: 'error',
        panelOpen: true,
        error: event.message,
      };
    case 'reset':
      return initialArtifactRevisionState;
  }
}

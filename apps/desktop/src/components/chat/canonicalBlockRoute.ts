import type { ToolStep, YunbaoOrderedBlock } from '../../types';
import {
  toolRegistryEntryForStep,
  type ToolDirectOpenTarget,
  type ToolStepMetadata,
} from '../toolRenderers/toolRegistry';

export type CanonicalBlockG2Destination =
  | 'timeline-prose'
  | 'activity-run'
  | 'standalone-media'
  | 'activity-notice'
  | 'dock-interaction'
  | 'work-panel'
  | 'timeline-evidence'
  | 'timeline-standalone';

export type CanonicalBlockDirectOpenTarget = ToolDirectOpenTarget;

export type CanonicalBlockG2Route = {
  blockId: string;
  destination: CanonicalBlockG2Destination;
  /** Action target only; it never creates a second visible placement. */
  directOpen: CanonicalBlockDirectOpenTarget;
};

export type CanonicalBlockRouteContext = {
  /** Latest active Todo state belongs to ChatDock; sealed writes belong to Timeline. */
  activeWork?: boolean;
  /** Current-turn outputs live in ChatDock until the run seals. */
  activeArtifact?: boolean;
  /** An approved plan stays in the live WorkPanel until the run seals. */
  activePlan?: boolean;
};

export function isSemanticToolStep(
  value: ToolStep | { toolStepId: string },
): value is ToolStep {
  return 'id' in value;
}

function isStandaloneMedia(metadata: ToolStepMetadata): boolean {
  return metadata.family === 'media'
    && metadata.shell === 'standalone'
    && metadata.directOpen === 'media';
}

export function isCompletedMediaTool(step: ToolStep): boolean {
  return isStandaloneMedia(toolRegistryEntryForStep(step));
}

function route(
  block: YunbaoOrderedBlock,
  destination: CanonicalBlockG2Destination,
  directOpen: CanonicalBlockDirectOpenTarget = null,
): CanonicalBlockG2Route {
  return { blockId: block.blockId, destination, directOpen };
}

/**
 * The only semantic-block to fixed-G2 placement table. Runtime/provider names
 * are already gone at this boundary. Detail targets are actions on the one
 * placement, never another card owner.
 */
export function routeCanonicalBlockToG2(
  block: YunbaoOrderedBlock,
  context: CanonicalBlockRouteContext = {},
): CanonicalBlockG2Route {
  switch (block.kind) {
    case 'user-text':
    case 'narration':
    case 'answer':
    case 'compaction':
    case 'error':
      return route(block, 'timeline-prose');
    case 'system':
      return route(
        block,
        'text' in block.payload ? 'timeline-prose' : 'timeline-standalone',
      );
    case 'thinking':
      return route(block, 'activity-run');
    case 'tool': {
      if (!isSemanticToolStep(block.payload)) return route(block, 'activity-run');
      const metadata = toolRegistryEntryForStep(block.payload);
      if (metadata.questionReceipt) {
        return route(block, 'work-panel');
      }
      if (isStandaloneMedia(metadata)) {
        return route(block, 'standalone-media', 'media');
      }
      return route(
        block,
        'activity-run',
        metadata.directOpen,
      );
    }
    case 'skill-activation':
      return route(block, 'timeline-standalone');
    case 'notification':
      return route(block, 'activity-notice');
    case 'interaction-receipt':
      if (block.payload.status === 'pending') {
        return route(block, 'dock-interaction');
      }
      if ('question' in block.payload) return route(block, 'work-panel');
      if (
        context.activePlan
        && !('question' in block.payload)
        && (block.payload.kind ?? 'plan_review') === 'plan_review'
      ) {
        return route(block, 'work-panel');
      }
      return route(block, 'timeline-evidence');
    case 'todo-receipt':
      return route(block, context.activeWork ? 'work-panel' : 'timeline-evidence');
    case 'verification':
      return route(block, 'timeline-evidence');
    case 'diff':
      return route(block, 'timeline-evidence', 'diff');
    case 'subtask':
      return route(block, 'work-panel', 'agent');
    case 'background-job':
      return route(block, 'work-panel', 'output');
    case 'artifact-ref':
      return route(
        block,
        context.activeArtifact && block.payload.provenance !== 'workspace-observation' ? 'work-panel' : 'timeline-evidence',
        'file',
      );
    default: {
      const unreachable: never = block;
      return unreachable;
    }
  }
}

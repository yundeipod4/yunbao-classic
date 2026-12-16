import type {
  NotificationItem,
  SkillActivationFrame,
  ToolStep,
  YunbaoOrderedBlock,
} from '../../types';
import { normalizeToolStepsForDisplay } from '../../services/agentActivitySteps';
import { toolRegistryEntryForStep } from '../toolRenderers/toolRegistry';
import {
  isCompletedMediaTool,
  isSemanticToolStep,
  routeCanonicalBlockToG2,
} from './canonicalBlockRoute';

export type ThinkingActivityRunItem = {
  type: 'thinking';
  blockId: string;
  text: string;
  streaming: boolean;
};

export type ToolActivityRunItem = {
  type: 'tool';
  blockId: string;
  step: ToolStep;
};

export type ActivityRunItem = ThinkingActivityRunItem | ToolActivityRunItem;

export type MessageActivityUnit =
  | { type: 'activity'; unitId: string; items: ActivityRunItem[] }
  | { type: 'thinking'; unitId: string; blockId: string; text: string; streaming: boolean }
  | { type: 'tool'; unitId: string; blockId: string; step: ToolStep }
  | { type: 'notice'; unitId: string; items: NotificationItem[] }
  | { type: 'media'; unitId: string; blockId: string; step: ToolStep }
  | {
      type: 'text';
      unitId: string;
      blockId: string;
      text: string;
      streaming: boolean;
      sourceKind: 'user-text' | 'narration' | 'answer' | 'compaction' | 'error' | 'system';
      sourceBlockIds?: string[];
    }
  | { type: 'skill'; unitId: string; activation: SkillActivationFrame }
  | { type: 'unknown'; unitId: string; sourceKind: string };

export interface MessageActivityProjection {
  orderedUnits: MessageActivityUnit[];
  foldedUnits: MessageActivityUnit[];
  visibleUnits: MessageActivityUnit[];
}

/**
 * Project one live provider activity frame into the exact ActivityRun input.
 * Filtering and legacy-step normalization happen at the projection boundary;
 * live renderers never reinterpret ToolStep transport fields.
 */
export function projectLiveActivityItems(
  steps: readonly ToolStep[],
  frameId = 'live',
): ToolActivityRunItem[] {
  const displaySteps = normalizeToolStepsForDisplay([...steps]).filter(
    (step) => !toolRegistryEntryForStep(step).hidden,
  );
  return displaySteps.map((step) => ({
    type: 'tool' as const,
    blockId: `${frameId}:tool:${step.id}`,
    step,
  }));
}

type ActivitySourceBlock =
  | { kind: 'notification'; blockId: string; items: NotificationItem[] }
  | { kind: 'thinking'; blockId: string; text: string; streaming: boolean }
  | { kind: 'tool'; blockId: string; step: ToolStep | null }
  | {
      kind: 'text';
      blockId: string;
      text: string;
      streaming: boolean;
      sourceKind: 'user-text' | 'narration' | 'answer' | 'compaction' | 'error' | 'system';
      continues?: boolean;
    }
  | { kind: 'skill'; blockId: string; activation: SkillActivationFrame }
  | { kind: 'unknown'; blockId: string; sourceKind: string };

function canonicalActivitySourceBlocks(
  blocks: readonly YunbaoOrderedBlock[],
): ActivitySourceBlock[] {
  return blocks.flatMap((block): ActivitySourceBlock[] => {
    const destination = routeCanonicalBlockToG2(block).destination;
    if (
      destination !== 'timeline-prose'
      && destination !== 'activity-run'
      && destination !== 'standalone-media'
      && destination !== 'activity-notice'
      && destination !== 'timeline-standalone'
    ) return [];
    if (block.kind === 'notification') {
      return [{ kind: 'notification', blockId: block.blockId, items: [...block.payload] }];
    }
    if (block.kind === 'thinking') {
      return [{
        kind: 'thinking',
        blockId: block.blockId,
        text: block.payload.text,
        streaming: block.lifecycle === 'started' || block.lifecycle === 'delta',
      }];
    }
    if (block.kind === 'tool') {
      return [{
        kind: 'tool',
        blockId: block.blockId,
        step: isSemanticToolStep(block.payload) ? block.payload : null,
      }];
    }
    if (
      block.kind === 'user-text'
      || block.kind === 'narration'
      || block.kind === 'answer'
      || block.kind === 'compaction'
    ) {
      return [{
        kind: 'text',
        blockId: block.blockId,
        text: block.payload.text,
        streaming: block.lifecycle === 'started' || block.lifecycle === 'delta',
        sourceKind: block.kind,
        ...(block.kind === 'answer' && block.payload.continues ? { continues: true } : {}),
      }];
    }
    if (block.kind === 'skill-activation') {
      return [{ kind: 'skill', blockId: block.blockId, activation: block.payload }];
    }
    if (block.kind === 'system' && 'sourceKind' in block.payload) {
      return [{
        kind: 'unknown',
        blockId: block.blockId,
        sourceKind: block.payload.sourceKind,
      }];
    }
    if (block.kind === 'system' && 'text' in block.payload) {
      return [{
        kind: 'text',
        blockId: block.blockId,
        text: block.payload.text,
        streaming: block.lifecycle === 'started' || block.lifecycle === 'delta',
        sourceKind: 'system',
      }];
    }
    if (block.kind === 'error') {
      return [{
        kind: 'text',
        blockId: block.blockId,
        text: block.payload.message,
        streaming: false,
        sourceKind: 'error',
      }];
    }
    return [];
  });
}

function projectActivitySourceBlocks(
  sourceBlocks: readonly ActivitySourceBlock[],
  hiddenToolStepIds: ReadonlySet<string>,
): MessageActivityProjection {
  const orderedUnits: MessageActivityUnit[] = [];
  let continuation: Extract<MessageActivityUnit, { type: 'text' }> | null = null;
  let activity: ActivityRunItem[] = [];
  let notices: NotificationItem[] = [];
  let noticeBlockId = '';

  const flushActivity = () => {
    if (!activity.length) return;
    const [only] = activity;
    if (activity.length === 1 && only) {
      orderedUnits.push(only.type === 'thinking'
        ? {
            type: 'thinking',
            unitId: `thinking:${only.blockId}`,
            blockId: only.blockId,
            text: only.text,
            streaming: only.streaming,
          }
        : {
            type: 'tool',
            unitId: `tool:${only.blockId}`,
            blockId: only.blockId,
            step: only.step,
          });
    } else {
      orderedUnits.push({
        type: 'activity',
        unitId: `activity:${activity[0]?.blockId ?? 'unknown'}`,
        items: activity,
      });
    }
    activity = [];
  };
  const flushNotices = () => {
    if (!notices.length) return;
    orderedUnits.push({
      type: 'notice',
      unitId: `notice:${noticeBlockId || notices[0].id}`,
      items: notices,
    });
    notices = [];
    noticeBlockId = '';
  };

  for (const block of sourceBlocks) {
    if (block.kind === 'notification') {
      if (!block.items.length) continue;
      flushActivity();
      if (!noticeBlockId) noticeBlockId = block.blockId;
      notices.push(...block.items);
      continue;
    }
    if (!activity.length) flushNotices();
    if (block.kind === 'thinking') {
      if (block.text.trim()) {
        activity.push({
          type: 'thinking',
          blockId: block.blockId,
          text: block.text,
          streaming: block.streaming,
        });
      }
      continue;
    }
    if (block.kind === 'tool') {
      const step = block.step;
      if (!step || hiddenToolStepIds.has(step.id)) continue;
      if (isCompletedMediaTool(step)) {
        flushActivity();
        flushNotices();
        orderedUnits.push({
          type: 'media',
          unitId: `media:${block.blockId}`,
          blockId: block.blockId,
          step,
        });
      } else {
        activity.push({ type: 'tool', blockId: block.blockId, step });
      }
      continue;
    }
    flushActivity();
    flushNotices();
    if (block.kind === 'text') {
      if (block.text.trim()) {
        const joined = block.sourceKind === 'answer' && continuation;
        if (joined) orderedUnits.splice(orderedUnits.indexOf(joined), 1);
        const textUnit: Extract<MessageActivityUnit, { type: 'text' }> = {
          type: 'text',
          unitId: `text:${block.blockId}`,
          blockId: block.blockId,
          // Explicit output-limit fragments form one Markdown document.
          // Raw canonical blocks keep their own IDs/order for evidence.
          text: (joined ? joined.text : '') + block.text,
          ...(joined ? { sourceBlockIds: [...(joined.sourceBlockIds ?? [joined.blockId]), block.blockId] } : {}),
          streaming: block.streaming,
          sourceKind: block.sourceKind,
        };
        orderedUnits.push(textUnit);
        continuation = block.continues ? textUnit : null;
      }
      continue;
    }
    if (block.kind === 'skill') {
      orderedUnits.push({
        type: 'skill',
        unitId: `skill:${block.blockId}`,
        activation: block.activation,
      });
      continue;
    }
    orderedUnits.push({
      type: 'unknown',
      unitId: `unknown:${block.blockId}`,
      sourceKind: block.sourceKind,
    });
  }
  flushActivity();
  flushNotices();

  let visibleIndex = -1;
  for (let index = orderedUnits.length - 1; index >= 0; index -= 1) {
    if (orderedUnits[index]?.type === 'text') {
      visibleIndex = index;
      break;
    }
  }
  if (visibleIndex < 0) {
    visibleIndex = orderedUnits.findIndex(
      (unit) => unit.type === 'media' || unit.type === 'notice',
    );
  }
  if (visibleIndex < 0) {
    return { orderedUnits, foldedUnits: orderedUnits, visibleUnits: [] };
  }
  const folded = orderedUnits.slice(0, visibleIndex);
  const visible = orderedUnits.slice(visibleIndex);
  const visibleNotices = folded.filter((unit) => unit.type === 'notice');
  return {
    orderedUnits,
    foldedUnits: folded.filter((unit) => unit.type !== 'notice'),
    visibleUnits: [...visibleNotices, ...visible],
  };
}

/** Canonical fixed-G2 activity grouping. Presentation owners call only this entry. */
export function projectCanonicalActivity(
  blocks: readonly YunbaoOrderedBlock[],
  options: { hiddenToolStepIds?: ReadonlySet<string> } = {},
): MessageActivityProjection {
  return projectActivitySourceBlocks(
    canonicalActivitySourceBlocks(blocks),
    options.hiddenToolStepIds ?? new Set<string>(),
  );
}

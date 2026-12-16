import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import type {
  ClutchState,
  YunbaoCanonicalRunBlockKind,
} from '../types';
import {
  routeCanonicalBlockToG2,
  type CanonicalBlockG2Destination,
} from '../components/chat/canonicalBlockRoute';
import { normalizeChatMessage } from './clutchStateUtils';
import { adaptClutchStateToYunbaoRunSnapshot } from './yunbaoRuntimeAdapter';

type HandshakeCase = {
  sourceKind: string;
  block: Record<string, unknown>;
  canonicalKind: YunbaoCanonicalRunBlockKind;
  destination: CanonicalBlockG2Destination;
};

const handshakeCases: readonly HandshakeCase[] = [
  {
    sourceKind: 'text',
    block: { kind: 'text', text: '兼容正文' },
    canonicalKind: 'answer',
    destination: 'timeline-prose',
  },
  {
    sourceKind: 'narration',
    block: { kind: 'narration', text: '先检查配置' },
    canonicalKind: 'narration',
    destination: 'timeline-prose',
  },
  {
    sourceKind: 'answer',
    block: { kind: 'answer', text: '检查完成' },
    canonicalKind: 'answer',
    destination: 'timeline-prose',
  },
  {
    sourceKind: 'thinking',
    block: { kind: 'thinking', text: '分析中' },
    canonicalKind: 'thinking',
    destination: 'activity-run',
  },
  {
    sourceKind: 'tool',
    block: { kind: 'tool', toolStepId: 'read-1' },
    canonicalKind: 'tool',
    destination: 'activity-run',
  },
  {
    sourceKind: 'skill',
    block: {
      kind: 'skill',
      activation: {
        id: 'skill-1',
        name: 'contract-audit',
        args: '',
        source: 'user-slash',
      },
    },
    canonicalKind: 'skill-activation',
    destination: 'timeline-standalone',
  },
  {
    sourceKind: 'notification',
    block: {
      kind: 'notification',
      items: [{
        id: 'notice-1',
        type: 'task.completed',
        sourceKind: 'task',
        sourceId: 'task-1',
        title: '检查完成',
        raw: '{}',
      }],
    },
    canonicalKind: 'notification',
    destination: 'activity-notice',
  },
  {
    sourceKind: 'interaction-receipt',
    block: {
      kind: 'interaction-receipt',
      interaction: 'plan',
      payload: { title: '计划', steps: ['检查'], status: 'approved' },
    },
    canonicalKind: 'interaction-receipt',
    destination: 'timeline-evidence',
  },
  {
    sourceKind: 'todo-receipt',
    block: {
      kind: 'todo-receipt',
      payload: [{ id: 'todo-1', content: '检查', status: 'completed' }],
    },
    canonicalKind: 'todo-receipt',
    destination: 'timeline-evidence',
  },
  {
    sourceKind: 'verification',
    block: {
      kind: 'verification',
      payload: { title: '验证', conclusion: 'passed', steps: [] },
    },
    canonicalKind: 'verification',
    destination: 'timeline-evidence',
  },
  {
    sourceKind: 'diff',
    block: { kind: 'diff', payload: { title: '变更', files: [] } },
    canonicalKind: 'diff',
    destination: 'timeline-evidence',
  },
  {
    sourceKind: 'subtask',
    block: {
      kind: 'subtask',
      payload: [{ id: 'subtask-1', type: 'explore', title: '检查', status: 'done' }],
    },
    canonicalKind: 'subtask',
    destination: 'work-panel',
  },
  {
    sourceKind: 'background-job',
    block: {
      kind: 'background-job',
      payload: { id: 'job-1', command: 'pnpm test', title: '测试', status: 'done' },
    },
    canonicalKind: 'background-job',
    destination: 'work-panel',
  },
  {
    sourceKind: 'artifact-ref',
    block: { kind: 'artifact-ref', payload: { paths: ['src/contract.ts'] } },
    canonicalKind: 'artifact-ref',
    destination: 'timeline-evidence',
  },
  {
    sourceKind: 'compaction',
    block: { kind: 'compaction', text: '已压缩较早上下文' },
    canonicalKind: 'compaction',
    destination: 'timeline-prose',
  },
  {
    sourceKind: 'error',
    block: { kind: 'error', payload: { message: '执行失败', code: 'runtime.failed' } },
    canonicalKind: 'error',
    destination: 'timeline-prose',
  },
  {
    sourceKind: 'system',
    block: { kind: 'system', text: '运行时已恢复' },
    canonicalKind: 'system',
    destination: 'timeline-prose',
  },
];

function runtimeState(message: NonNullable<ReturnType<typeof normalizeChatMessage>>): ClutchState {
  return {
    run_id: `run-${message.id}`,
    workflow_id: '',
    current_instruction: '',
    active_node_id: '',
    active_agent: '云宝助手',
    status: 'idle',
    messages: [message],
    terminal_logs: [],
    changed_files: [],
  };
}

function backendSemanticKinds(): string[] {
  const source = readFileSync(
    new URL('../../../../services/orchestrator/src/chat_message_blocks.py', import.meta.url),
    'utf8',
  );
  const literal = source.match(/SemanticBlockKind\s*=\s*Literal\[(?<body>[\s\S]*?)\]\n\n/u);
  expect(literal?.groups?.body, 'backend SemanticBlockKind literal').toBeTruthy();
  return Array.from(
    literal?.groups?.body.matchAll(/"(?<kind>[a-z-]+)"/gu) ?? [],
    (match) => match.groups?.kind ?? '',
  ).filter(Boolean);
}

describe('backend to fixed-G2 semantic block handshake', () => {
  it('covers every backend semantic kind exactly once', () => {
    expect(handshakeCases.map((item) => item.sourceKind).sort()).toEqual(
      backendSemanticKinds().sort(),
    );
  });

  it.each(handshakeCases)(
    '$sourceKind keeps one canonical kind and one G2 destination',
    ({ sourceKind, block, canonicalKind, destination }) => {
      const message = normalizeChatMessage({
        id: `message-${sourceKind}`,
        role: 'assistant',
        text: '',
        contentBlocks: [{
          id: `block-${sourceKind}`,
          seq: 0,
          lifecycle: 'sealed',
          ...block,
        }],
      });
      expect(message, sourceKind).not.toBeNull();
      if (!message) return;

      const snapshot = adaptClutchStateToYunbaoRunSnapshot(runtimeState(message));
      const canonical = snapshot.turns[0]?.blocks[0];
      expect(canonical, sourceKind).toBeDefined();
      expect(canonical?.kind).toBe(canonicalKind);
      if (!canonical) return;
      expect(routeCanonicalBlockToG2(canonical).destination).toBe(destination);
    },
  );
});

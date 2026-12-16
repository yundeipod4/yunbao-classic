import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import type { ChatMessage } from '../../types';
import { canonicalBlocksForMessage } from '../../testSupport/canonicalProjectionFixtures';
import { projectCanonicalActivity } from './activityProjection';

function projectMessageActivity(message: ChatMessage) {
  return projectCanonicalActivity(canonicalBlocksForMessage(message));
}

it('renders a length continuation as one Markdown document without losing thinking facts', () => {
  const blocks = [
    { id: 'first', kind: 'answer' as const, text: '```json\n{"key":"left ', continues: true },
    { id: 'thinking', kind: 'thinking' as const, text: 'continue' },
    { id: 'last', kind: 'answer' as const, text: 'right"}\n```' },
  ];
  const projection = projectMessageActivity({ id: 'a', agent: 'Agent', text: '', contentBlocks: blocks });
  expect(projection.orderedUnits.filter(unit => unit.type === 'text').map(unit => unit.text))
    .toEqual(['```json\n{"key":"left right"}\n```']);
  expect(projection.orderedUnits.filter(unit => unit.type === 'thinking')).toHaveLength(1);
  expect(projection.orderedUnits.find(unit => unit.type === 'text')).toMatchObject({
    sourceBlockIds: ['first', 'last'],
  });
  expect(blocks.map(block => block.id)).toEqual(['first', 'thinking', 'last']);
});

function orderedMessage(status: ChatMessage['status'] = 'COMPLETED'): ChatMessage {
  return {
    id: 'assistant-ordered',
    agent: '云宝助手',
    status,
    text: '最终答案',
    toolSteps: [
      { id: 'read-1', kind: 'read', tool: 'Read', status: 'completed', title: 'Read' },
      {
        id: 'image-1',
        kind: 'other',
        tool: 'Image',
        status: 'completed',
        title: 'Preview image',
        arguments: { path: 'preview.png', mime_type: 'image/png' },
      },
      { id: 'grep-1', kind: 'search', tool: 'Grep', status: 'completed', title: 'Grep' },
    ],
    contentBlocks: [
      {
        id: 'notice-1',
        kind: 'notification',
        items: [{
          id: 'notice-item-1',
          type: 'task.started',
          sourceKind: 'task',
          sourceId: 'task-1',
          title: '开始处理',
          severity: 'info',
          raw: '{"task":"task-1"}',
          status: 'info',
        }],
      },
      {
        id: 'notice-2',
        kind: 'notification',
        items: [{
          id: 'notice-item-2',
          type: 'task.completed',
          sourceKind: 'task',
          sourceId: 'task-1',
          title: '已读取上下文',
          severity: 'info',
          raw: '{"task":"task-1"}',
          status: 'completed',
        }],
      },
      { id: 'thinking-1', kind: 'thinking', text: '先分析' },
      { id: 'tool-read', kind: 'tool', toolStepId: 'read-1' },
      { id: 'tool-media', kind: 'tool', toolStepId: 'image-1' },
      { id: 'thinking-2', kind: 'thinking', text: '继续核对' },
      { id: 'tool-grep', kind: 'tool', toolStepId: 'grep-1' },
      { id: 'final-text', kind: 'text', text: '最终答案' },
    ],
  };
}

describe('G2 activity projection', () => {
  it('consumes registry media metadata instead of guessing from raw arguments', () => {
    const source = readFileSync(new URL('./activityProjection.ts', import.meta.url), 'utf8');
    expect(source).not.toContain('step.arguments');
    expect(source).not.toContain('toolArgumentStrings');

    const ordinaryPath: ChatMessage = {
      id: 'ordinary-path',
      agent: '云宝助手',
      status: 'COMPLETED',
      text: '',
      toolSteps: [{
        id: 'inspect-path',
        kind: 'other',
        tool: 'inspect_file',
        status: 'completed',
        title: 'Inspect file',
        arguments: { path: 'docs/reference.png' },
      }],
      contentBlocks: [{ id: 'inspect-block', kind: 'tool', toolStepId: 'inspect-path' }],
    };
    expect(projectMessageActivity(ordinaryPath).orderedUnits[0]?.type).toBe('tool');
  });

  it('groups contiguous thinking and non-media tools into the fixed G2 ActivityRun', () => {
    const projection = projectMessageActivity(orderedMessage());

    expect(projection.orderedUnits.map((unit) => [unit.type, unit.unitId])).toEqual([
      ['notice', 'notice:notice-1'],
      ['activity', 'activity:thinking-1'],
      ['media', 'media:tool-media'],
      ['activity', 'activity:thinking-2'],
      ['text', 'text:final-text'],
    ]);
    expect(projection.orderedUnits[0]).toMatchObject({
      type: 'notice',
      items: [
        { id: 'notice-item-1', title: '开始处理', status: 'info' },
        { id: 'notice-item-2', title: '已读取上下文', status: 'completed' },
      ],
    });
    expect(projection.orderedUnits[1]).toMatchObject({
      type: 'activity',
      items: [
        { type: 'thinking', blockId: 'thinking-1', text: '先分析' },
        { type: 'tool', blockId: 'tool-read', step: { id: 'read-1' } },
      ],
    });
    expect(projection.orderedUnits[3]).toMatchObject({
      type: 'activity',
      items: [
        { type: 'thinking', blockId: 'thinking-2', text: '继续核对' },
        { type: 'tool', blockId: 'tool-grep', step: { id: 'grep-1' } },
      ],
    });
  });

  it('keeps a single thinking or ordinary tool as the fixed G2 direct row', () => {
    const thinkingOnly: ChatMessage = {
      id: 'thinking-only',
      agent: '云宝助手',
      status: 'RUNNING',
      text: '',
      contentBlocks: [{ id: 'thinking-direct', kind: 'thinking', text: '正在核对' }],
    };
    const toolOnly: ChatMessage = {
      id: 'tool-only',
      agent: '云宝助手',
      status: 'RUNNING',
      text: '',
      toolSteps: [{
        id: 'read-direct',
        kind: 'read',
        tool: 'Read',
        status: 'running',
        title: 'Read',
      }],
      contentBlocks: [{ id: 'tool-direct', kind: 'tool', toolStepId: 'read-direct' }],
    };

    expect(projectMessageActivity(thinkingOnly).orderedUnits).toMatchObject([{
      type: 'thinking',
      unitId: 'thinking:thinking-direct',
      blockId: 'thinking-direct',
    }]);
    expect(projectMessageActivity(toolOnly).orderedUnits).toMatchObject([{
      type: 'tool',
      unitId: 'tool:tool-direct',
      blockId: 'tool-direct',
      step: { id: 'read-direct' },
    }]);
  });

  it('keeps notifications visible while folding work before the final text', () => {
    const sealed = projectMessageActivity(orderedMessage('COMPLETED'));
    const streaming = projectMessageActivity(orderedMessage('RUNNING'));

    expect(sealed.foldedUnits.map((unit) => unit.unitId)).toEqual([
      'activity:thinking-1',
      'media:tool-media',
      'activity:thinking-2',
    ]);
    expect(sealed.visibleUnits.map((unit) => unit.unitId)).toEqual([
      'notice:notice-1',
      'text:final-text',
    ]);
    expect(streaming.foldedUnits.map((unit) => unit.unitId)).toEqual(
      sealed.foldedUnits.map((unit) => unit.unitId),
    );
    expect(streaming.visibleUnits.map((unit) => unit.unitId)).toEqual(
      sealed.visibleUnits.map((unit) => unit.unitId),
    );
  });

  it('keeps stable activity keys when streaming seals into a final answer', () => {
    const streamingMessage = orderedMessage('RUNNING');
    streamingMessage.contentBlocks = streamingMessage.contentBlocks?.slice(0, -1);
    const before = projectMessageActivity(streamingMessage);
    const after = projectMessageActivity(orderedMessage('COMPLETED'));

    expect(before.orderedUnits.filter((unit) => unit.type === 'activity').map((unit) => unit.unitId))
      .toEqual(['activity:thinking-1', 'activity:thinking-2']);
    expect(after.foldedUnits.filter((unit) => unit.type === 'activity').map((unit) => unit.unitId))
      .toEqual(['activity:thinking-1', 'activity:thinking-2']);
  });

  it('uses the first notification or completed media as the visible fallback when text is absent', () => {
    const message = orderedMessage('COMPLETED');
    message.contentBlocks = message.contentBlocks?.slice(0, -1);
    message.text = '';
    const projection = projectMessageActivity(message);

    expect(projection.visibleUnits.map((unit) => unit.unitId)).toEqual([
      'notice:notice-1',
      'activity:thinking-1',
      'media:tool-media',
      'activity:thinking-2',
    ]);
    expect(projection.foldedUnits).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import type { ChatMessage, ClutchState } from '../types';
import {
  buildConversationReferenceSnapshot,
  loadConversationReferenceSnapshot,
  projectCanonicalConversationEntries,
  projectCanonicalMessageText,
} from './conversationReference';
import { formatComposerMessageQuotes } from './composerTransfer';
import { createInMemoryYunbaoRuntimePort } from './inMemoryYunbaoRuntimePort';
import { adaptClutchStateToYunbaoRunSnapshot } from './yunbaoRuntimeAdapter';

function canonicalSnapshot(
  messages: readonly ChatMessage[],
  events: ClutchState['hybrid_executions'] = {},
) {
  return adaptClutchStateToYunbaoRunSnapshot({
    run_id: 'run_hybrid',
    workflow_id: '',
    current_instruction: '',
    active_node_id: '',
    active_agent: 'Claude CLI',
    status: 'idle',
    messages: [...messages],
    terminal_logs: [],
    changed_files: [],
    hybrid_executions: events,
  });
}

describe('buildConversationReferenceSnapshot', () => {
  it('preserves the exact length continuation seam in copies and references', () => {
    const snapshot = canonicalSnapshot([{ id: 'a1', agent: 'Agent', text: '',
      contentBlocks: [
        { id: 'a', kind: 'answer', text: '{"name":"first ', continues: true },
        { id: 't', kind: 'thinking', text: 'private reasoning' },
        { id: 'b', kind: 'answer', text: 'second"}' },
      ],
    }]);
    expect(projectCanonicalMessageText(snapshot.turns[0].blocks, 'assistant'))
      .toBe('{"name":"first second"}');
  });
  it('loads and projects an inactive run before the Composer sees it', async () => {
    const source = canonicalSnapshot([
      { id: 'u1', agent: 'User', text: '只引用可见消息' },
      { id: 'a1', agent: 'Clutch Agent', text: '已完成' },
    ]);
    const reference = await loadConversationReferenceSnapshot({
      runId: source.runId,
      title: '来源对话',
    }, createInMemoryYunbaoRuntimePort(source));

    expect(reference).toContain('来源会话：来源对话');
    expect(reference).toContain('你：只引用可见消息');
    expect(reference).toContain('云宝：已完成');
  });

  it('serializes real conversation turns with durable authorship', () => {
    const snapshot = buildConversationReferenceSnapshot({
      runId: 'run_source',
      title: '上游同步',
      turns: canonicalSnapshot([
        { id: 'u1', agent: 'User', text: '检查消息流' },
        { id: 'a1', agent: 'Clutch Agent', text: '已经定位状态投影问题' },
      ]).turns,
    });

    expect(snapshot).toContain('来源会话：上游同步');
    expect(snapshot).toContain('来源会话ID：run_source');
    expect(snapshot).toContain('你：检查消息流');
    expect(snapshot).toContain('云宝：已经定位状态投影问题');
  });

  it('uses adapter-normalized Hybrid assistant output when runtime text is empty', () => {
    const snapshot = buildConversationReferenceSnapshot({
      runId: 'run_hybrid',
      title: '终端任务',
      turns: canonicalSnapshot([{ id: 'a1', agent: 'Claude CLI', text: '' }], {
        a1: {
          outputEvents: [{
            type: 'assistant',
            visible: true,
            content: '真实终端答复',
          }],
        },
      }).turns,
    });

    expect(snapshot).toContain('云宝：真实终端答复');
  });

  it('keeps event interpretation out of the presentation text helper', () => {
    const snapshot = canonicalSnapshot([{ id: 'a1', agent: 'Claude CLI', text: '' }], {
      a1: {
        outputEvents: [
          { type: 'assistant', visible: true, content: '中间进度' },
          { type: 'assistant', visible: true, content: '最终正文' },
        ],
      },
    });
    const [entry] = projectCanonicalConversationEntries(snapshot.turns);

    expect(entry?.text).toBe('最终正文');
    expect(JSON.stringify(snapshot.turns)).not.toContain('outputEvents');
  });

  it('projects explicit slash skill activation without leaking internal markup', () => {
    const snapshot = canonicalSnapshot([{
      id: 'u-skill',
      agent: 'User',
      text: '<skill><name>frontend-design</name><args>优化消息流</args></skill>',
      skillActivation: {
        id: 'skill:u-skill',
        name: 'frontend-design',
        args: '优化消息流',
        source: 'user-slash' as const,
      },
    }]);
    const visible = projectCanonicalConversationEntries(snapshot.turns)[0]?.text ?? '';

    expect(visible).toBe('/frontend-design 优化消息流');
    expect(visible).not.toContain('<skill>');
  });

  it('does not leak hidden cross-conversation transport context into a new reference', () => {
    const snapshot = canonicalSnapshot([{
      id: 'user-quote-envelope',
      agent: 'User',
      text: formatComposerMessageQuotes([{
        sourceRunId: 'run-source',
        sourceTitle: '来源对话',
        text: '隐藏来源正文',
      }], '只引用这句可见请求'),
    }]);
    const visible = projectCanonicalConversationEntries(snapshot.turns)[0]?.text ?? '';

    expect(visible).toBe('只引用这句可见请求');
    expect(visible).not.toContain('隐藏来源正文');
  });

  it('uses ordered visible blocks for references without exporting tools or thinking', () => {
    const snapshot = canonicalSnapshot([{
      id: 'u-blocks',
      agent: 'User',
      text: '<internal>expanded prompt</internal>',
      contentBlocks: [
        { id: 'b1', kind: 'text', text: '先检查现状' },
        { id: 'b2', kind: 'thinking', text: '内部推理' },
        { id: 'b3', kind: 'tool', toolStepId: 'read-1' },
        {
          id: 'b4',
          kind: 'skill',
          activation: {
            id: 'skill:u-blocks',
            name: 'frontend-design',
            args: '统一消息流',
            source: 'user-slash',
          },
        },
      ],
    }]);
    const blocks = snapshot.turns.flatMap((turn) => turn.blocks);
    const visible = projectCanonicalMessageText(blocks, 'user');

    expect(visible).toBe('先检查现状\n/frontend-design 统一消息流');
    expect(visible).not.toContain('内部推理');
    expect(visible).not.toContain('<internal>');
  });

  it('keeps the newest complete turns within a bounded current-turn context', () => {
    const snapshot = buildConversationReferenceSnapshot({
      runId: 'run_long',
      title: '长任务',
      maxChars: 180,
      turns: canonicalSnapshot(Array.from({ length: 8 }, (_, index) => ({
        id: `m${index}`,
        agent: index % 2 === 0 ? 'User' : 'Clutch Agent',
        text: `第 ${index + 1} 条 ${'内容'.repeat(14)}`,
      }))).turns,
    });

    expect(snapshot.length).toBeLessThanOrEqual(180);
    expect(snapshot).toContain('第 8 条');
    expect(snapshot).not.toContain('第 1 条');
  });
});

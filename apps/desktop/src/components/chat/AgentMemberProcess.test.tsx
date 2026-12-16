import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AgentDetailPanel } from './AgentDetailPanel';
import { AgentProcessContent } from './AgentProcessContent';
import { projectChatFeedState } from '../chatFeedProjection';
import { decodePragmaRuntime, type PragmaMissionRead } from '../../services/pragmaRuntimeDecoder';
import { reduceYunbaoRunSnapshot } from '../../services/yunbaoRunSnapshotReducer';

const member = {
  id: 'member-a', type: 'implement' as const, status: 'running' as const,
  title: '核查成员', goal: '旧摘要任务', currentStep: '旧摘要输出', summary: '旧摘要结果',
  memberTarget: { runId: 'task-a', executionId: 'execution-a', invocationId: 'invocation-a' },
};

describe('original member process in the existing Agent detail', () => {
  it('opens a read-only source reader instead of presenting summary fields as the complete process', () => {
    const html = renderToStaticMarkup(<AgentDetailPanel card={member} t={key => key} />);
    expect(html).toContain('本次成员调用 · 只读过程');
    expect(html).not.toContain('旧摘要输出');
    expect(html).not.toContain('旧摘要结果');
    expect(html).not.toContain('textarea');
  });

  it('preserves the original non-member and historical summary presentation', () => {
    const ordinary = { ...member, memberTarget: undefined };
    expect(renderToStaticMarkup(<AgentDetailPanel card={ordinary} t={key => key} />)).toContain('旧摘要输出');
    expect(renderToStaticMarkup(<AgentDetailPanel card={member} historical t={key => key} />)).toContain('旧摘要结果');
  });

  it('uses the original projection for native context, thinking, narration and complete inline tool evidence', () => {
    const source: PragmaMissionRead = {
      runId: 'task-a', missionId: 'mission-a', workspacePath: '/workspace',
      scope: { kind: 'invocation', invocationId: 'invocation-a' },
      execution: { executionId: 'execution-a', rootInvocationId: 'root', status: 'running', lastAppliedSequence: 3 },
      invocations: [{ invocationId: 'invocation-a', contextId: 'context-a', status: 'running' }],
      histories: [{ invocationId: 'invocation-a', contextId: 'context-a', messages: [
        { sequence: 1, runId: 'model', message: { role: 'user', content: '原始上下文', timestamp: 1 } },
        { sequence: 2, runId: 'model', message: { role: 'assistant', timestamp: 2, stopReason: 'toolUse', content: [
          { type: 'thinking', thinking: '原始思考' }, { type: 'text', text: '**原始过程**' },
          { type: 'toolCall', id: 'read', name: 'Read', arguments: { file_path: '/workspace/evidence.md' } },
        ] } },
        { sequence: 3, runId: 'model', message: { role: 'toolResult', toolCallId: 'read', timestamp: 3,
          content: [{ type: 'text', text: 'FULL_RESULT_END' }] } },
      ] }], issues: [], pendingInteraction: null,
    };
    const projection = projectChatFeedState(reduceYunbaoRunSnapshot(decodePragmaRuntime(source)));
    const html = renderToStaticMarkup(<AgentProcessContent projection={projection} t={key => key} />);
    expect(html).toContain('成员输入／上下文');
    expect(html).toContain('原始上下文');
    expect(JSON.stringify(projection)).toContain('原始思考');
    expect(html).toContain('data-testid="turn-fold"');
    expect(html).toContain('<strong');
    expect(html).toContain('FULL_RESULT_END');
    expect(html).not.toContain('tool-read-retained-result');
    expect(html).not.toContain('chat-open-tool-output');
    expect(html).not.toContain('data-member-origin="user"');
  });
});

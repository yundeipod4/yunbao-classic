import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TaskNoteExecutionPanel } from './TaskNoteExecutionPanel';
import type { TaskNoteExecutionState } from './taskNoteExecution';

const execution: TaskNoteExecutionState = {
  runId: 'reading-example', currentId: 'current', activityKey: 'current:4', unattributedMessages: 0,
  roundIdsBySource: new Map(),
  rounds: [
    { id: 'previous', position: 1, title: '明确简报受众', active: false, state: 'recorded', executionSteps: 2,
      toolCalls: 1, failedTools: 0, requests: 2, incompleteRequests: 0, items: [], nodeIds: [] },
    { id: 'current', position: 2, title: '核对资料口径，保留未确认结论', active: true, state: 'running', executionSteps: 4,
      toolCalls: 3, failedTools: 0, requests: 4, incompleteRequests: 0, nodeIds: [], items: [
        { id: 'reply', role: 'assistant', text: '先保留初稿，再核对新材料。', lifecycle: 'sealed',
          source: { key: { kind: 'message', run_id: 'reading-example', message_id: 'reply' }, excerpt: '先保留初稿，再核对新材料。' } },
      ] },
  ],
};

describe('approved execution reading hierarchy', () => {
  it('leads with the actual round content, a retained ordinal and a separate step badge', () => {
    const html = renderToStaticMarkup(<TaskNoteExecutionPanel execution={execution} following={false} onFollow={() => {}} />);
    expect(html).toContain('<strong>核对资料口径，保留未确认结论</strong>');
    expect(html).toContain('class="task-execution-number"');
    expect(html).not.toContain('class="task-execution-step"');
    expect(html).toContain('第 2 轮');
    expect(html).toContain('已记录 2 轮');
    expect(html).toContain('data-icon-name="monitoring"');
    expect(html).not.toContain('跟随已暂停');
    expect(html).toContain('回到最新');
  });

  it('keeps current details and historical rounds lazy with an explicit in-place control', () => {
    const html = renderToStaticMarkup(<TaskNoteExecutionPanel execution={execution} following={false} onSource={() => {}} />);
    expect(html).toMatch(/class="task-execution-toggle"[^>]*aria-expanded="false"[^>]*aria-controls="[^"]+"/);
    expect(html).toContain('查看前 1 轮');
    expect(html).not.toContain('data-execution-item');
    expect(html).not.toContain('先保留初稿，再核对新材料。');
    expect(html).not.toContain('明确简报受众');
    expect(html).not.toContain('data-execution-follow');
    expect(html).not.toContain('跟随已暂停');
    expect(html).not.toContain('模拟');
  });

  it('shows excess length on the collapsed reply without exposing the work log', () => {
    const round = { ...execution.rounds[0], position: 14, titleExcessCharacters: 9 };
    const html = renderToStaticMarkup(<TaskNoteExecutionPanel execution={{ ...execution, currentId: null, rounds: [round] }} following={false} />);
    expect(html).toContain('第 14 轮');
    expect(html).toContain('超出 9 字');
    expect(html).not.toContain('已留痕');
    expect(html).not.toContain('data-execution-item');
  });

  it('reflects the host following state without implying task completion', () => {
    const html = renderToStaticMarkup(<TaskNoteExecutionPanel execution={execution} following onFollow={() => {}} />);
    expect(html).not.toContain('正在跟随');
    expect(html).toContain('暂停跟随');
    expect(html).not.toContain('任务已完成');
    expect(html).not.toContain('已完成</');
  });

  it('does not manufacture rounds when no retained execution identities exist', () => {
    const html = renderToStaticMarkup(<TaskNoteExecutionPanel execution={{ ...execution, currentId: null, rounds: [], unattributedMessages: 3 }} following={false} />);
    expect(html).toContain('3 条消息暂未对应到具体轮次');
    expect(html).not.toContain('task-execution-number');
    expect(html).not.toContain('已记录 0 轮');
  });
});

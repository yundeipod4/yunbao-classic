import { describe, expect, it } from 'vitest';

import {
  buildSessionMarkdown,
  buildSessionFinalSummaryMarkdown,
} from './sessionMarkdown';
import { canonicalSnapshotForMessages } from '../testSupport/canonicalProjectionFixtures';
import type { YunbaoRunTurn } from '../types';

const turns = canonicalSnapshotForMessages([
  { id: 'u1', agent: 'User', isUser: true, text: '请检查项目', status: 'COMPLETED' },
  { id: 'a1', agent: 'Assistant', text: '先检查。', status: 'COMPLETED' },
  { id: 'a2', agent: 'Assistant', text: '最终结论。', status: 'COMPLETED' },
]).turns;

describe('G2 session Markdown adapter', () => {
  it('exports visible canonical turns without re-reading rendered DOM', () => {
    expect(buildSessionMarkdown('检查任务', turns)).toBe(
      '# 检查任务\n\n## 你\n\n请检查项目\n\n## 云宝\n\n先检查。\n最终结论。',
    );
  });

  it('selects the last visible assistant answer as the final summary', () => {
    expect(buildSessionFinalSummaryMarkdown('检查任务', turns)).toBe(
      '# 检查任务\n\n最终结论。',
    );
  });

  it.each(['narration', 'error', 'cancelled', 'delta', 'user'])(
    'does not present a latest %s message as a complete answer or reuse an older answer', (kind) => {
      const last = turns.at(-1)!;
      const block = last.blocks.at(-1)!;
      const invalid = kind === 'user' ? {
        ...last, origin: 'user', blocks: [{ ...block, kind: 'user-text', payload: { text: '新问题' } }],
      } : {
        ...last, blocks: [{ ...block,
          kind: kind === 'error' || kind === 'narration' ? kind : 'answer',
          lifecycle: kind === 'cancelled' || kind === 'delta' ? kind : 'sealed',
          payload: kind === 'error' ? { message: '失败回执' } : { text: '未完成文字' },
        }],
      };
      expect(() => buildSessionFinalSummaryMarkdown('测试', [...turns, invalid as YunbaoRunTurn]))
        .toThrow('完整回复');
    },
  );

  it('reports an empty conversation instead of copying only a title', () => {
    expect(() => buildSessionMarkdown('空', [])).toThrow('对话');
    expect(() => buildSessionFinalSummaryMarkdown('空', [])).toThrow('完整回复');
  });

  it('does not confuse an earlier failed tool with an incomplete final reply', () => {
    const last = turns.at(-1)!;
    const tool = { ...last.blocks.at(-1)!, blockId: 'tool-failed', kind: 'tool' as const,
      lifecycle: 'failed' as const, payload: { toolStepId: 'tool-1' } };
    expect(buildSessionFinalSummaryMarkdown('测试', [{ ...last, blocks: [...last.blocks, tool] }]))
      .toBe('# 测试\n\n最终结论。');
  });
});

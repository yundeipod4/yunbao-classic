import { describe, expect, it, vi } from 'vitest';

import type { SessionRecord } from './runApi';
import { formatComposerAnnotations, type AnnotationRecord } from './annotationApi';
import { formatComposerMessageQuotes } from './composerTransfer';
import { formatComposerNoteContexts } from './noteComposerContext';
import { formatScratchDiscussionForMain } from './scratchDiscussionApi';
import {
  firstMessageSessionTitle,
  registerDraftSessionBeforeSend,
} from './sessionDraftLifecycle';

function session(runId: string): SessionRecord {
  return {
    run_id: runId,
    title: '真实任务',
    workflow_id: '',
    status: 'running',
    started_at: '2026-07-25T00:00:00Z',
  };
}

describe('registerDraftSessionBeforeSend', () => {
  it('commits a draft only after backend creation succeeds', async () => {
    const committed: SessionRecord[] = [];
    let resolveCreate: ((record: SessionRecord) => void) | undefined;
    const create = vi.fn(
      () => new Promise<SessionRecord>((resolve) => {
        resolveCreate = resolve;
      }),
    );

    const pending = registerDraftSessionBeforeSend({
      getSessions: () => committed,
      runId: 'run_draft',
      create,
      commit: (record) => committed.push(record),
    });

    expect(committed).toEqual([]);
    resolveCreate?.(session('run_draft'));
    await expect(pending).resolves.toMatchObject({ created: true });
    expect(committed.map((record) => record.run_id)).toEqual(['run_draft']);
  });

  it('does not commit a ghost row when backend creation fails', async () => {
    const commit = vi.fn();

    await expect(registerDraftSessionBeforeSend({
      getSessions: () => [],
      runId: 'run_draft',
      create: async () => {
        throw new Error('persistence unavailable');
      },
      commit,
    })).rejects.toThrow('persistence unavailable');

    expect(commit).not.toHaveBeenCalled();
  });

  it('reuses an already persisted session without creating it again', async () => {
    const existing = session('run_existing');
    const create = vi.fn(async () => existing);
    const commit = vi.fn();

    await expect(registerDraftSessionBeforeSend({
      getSessions: () => [existing],
      runId: existing.run_id,
      create,
      commit,
    })).resolves.toEqual({ created: false, record: existing });

    expect(create).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
  });
});

describe('firstMessageSessionTitle', () => {
  it('titles an expert conversation with the question after its explicit skill choices', () => {
    expect(firstMessageSessionTitle('/skill:yunbao-builtin/ctyun-research /skill:project/notes 先看规格和区域', '新建会话'))
      .toBe('先看规格和区域');
    expect(firstMessageSessionTitle('/skill:yunbao-builtin/ctyun-research', '新建会话')).toBe('新建会话');
    expect(firstMessageSessionTitle('解释 /skill:project/notes 的作用', '新建会话')).toBe('解释 /skill:project/notes 的作用');
  });

  it('uses the first meaningful line instead of an attachment marker', () => {
    expect(firstMessageSessionTitle(
      '[file: /Users/example/spec.pdf]\n请审查交付风险',
      '新建会话',
    )).toBe('请审查交付风险');
  });

  it('falls back to the attachment name for an attachment-only send', () => {
    expect(firstMessageSessionTitle(
      '[file: /Users/example/交付说明.pdf]',
      '新建会话',
    )).toBe('交付说明.pdf');
  });

  it('skips punctuation-only lines and uses the first semantic fragment', () => {
    expect(firstMessageSessionTitle(
      '。\n……\n病理云费用明细优化',
      '新建会话',
    )).toBe('病理云费用明细优化');
  });

  it('never promotes punctuation into a session title', () => {
    expect(firstMessageSessionTitle('。', '新建会话')).toBe('新建会话');
  });

  it('does not promote a built-in agent mention into a session title', () => {
    expect(firstMessageSessionTitle('@云宝助手', '新建会话')).toBe('新建会话');
    expect(firstMessageSessionTitle('云宝助手', '新建会话')).toBe('新建会话');
  });

  it('strips a built-in agent mention before deriving the real task title', () => {
    expect(firstMessageSessionTitle(
      '@云宝助手 请优化左侧笔记树',
      '新建会话',
    )).toBe('请优化左侧笔记树');
  });

  it('uses the visible task instead of whole-note hidden context', () => {
    expect(firstMessageSessionTitle(formatComposerNoteContexts([{
      id: 'note_1',
      name: '云宝工作台架构.md',
      path: '/notes/云宝工作台架构.md',
      content: '# 很长的内部正文\n不应成为会话标题',
    }], '请审查终端接入边界'), '新建会话')).toBe('请审查终端接入边界');
  });

  it('falls back to the note name for a note-only send', () => {
    expect(firstMessageSessionTitle(formatComposerNoteContexts([{
      id: 'note_1',
      name: '云宝工作台架构.md',
      path: '/notes/云宝工作台架构.md',
      content: '# 很长的内部正文\n不应成为会话标题',
    }]), '新建会话')).toBe('云宝工作台架构.md');
  });

  it('unwraps side-chat and comment context before deriving the title', () => {
    const annotation = {
      id: 'ann_1',
      workspace: '/tmp',
      source_type: 'message',
      run_id: 'run_1',
      message_id: 'message_1',
      note_path: '',
      quote: '隐藏引用',
      range_start: 0,
      range_end: 4,
      comment: '隐藏评论',
      status: 'open',
      created_at: '2026-07-27T00:00:00Z',
      updated_at: '2026-07-27T00:00:00Z',
    } satisfies AnnotationRecord;
    const withComment = formatComposerAnnotations([annotation], '继续优化应用范围');
    const withScratch = formatScratchDiscussionForMain({
      anchor: '隐藏侧聊引用',
      focus: '隐藏聚焦',
      conclusion: '隐藏结论',
    }, withComment);
    expect(firstMessageSessionTitle(withScratch, '新建会话')).toBe('继续优化应用范围');
  });

  it('unwraps a cross-conversation quote before deriving the title', () => {
    expect(firstMessageSessionTitle(formatComposerMessageQuotes([{
      sourceRunId: 'run-source',
      sourceTitle: '隐藏来源对话',
      text: '隐藏来源正文',
    }], '继续统一消息 UI'), '新建会话')).toBe('继续统一消息 UI');
  });
});

it('uses the visible first question for an image message and keeps encoded payloads out of the fallback', () => {
  const image = '[image: data:image/png;base64,YQ==]';
  expect(firstMessageSessionTitle(`${image}\n比较两张图`, '新建会话')).toBe('比较两张图');
  expect(firstMessageSessionTitle(image, '新建会话')).toBe('新建会话');
});

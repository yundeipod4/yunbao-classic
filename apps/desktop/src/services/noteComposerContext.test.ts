import { describe, expect, it } from 'vitest';
import {
  formatComposerNoteContexts,
  loadComposerNoteContext,
  splitComposerNoteContexts,
  type ComposerNoteContext,
} from './noteComposerContext';

const note: ComposerNoteContext = {
  id: 'note-1',
  name: '接入设计.md',
  path: '架构/接入设计.md',
  content: '# 接入设计\n\n后半段也必须完整保留。\n\n```text\n完整代码块\n```',
};

describe('noteComposerContext', () => {
  it('keeps the complete note snapshot while exposing only the visible prompt', () => {
    const outbound = formatComposerNoteContexts([note], '请检查边界。');

    expect(JSON.parse(outbound.split('\n')[1])[0]).toMatchObject({
      content: note.content, path: '架构/接入设计.md', scope: 'whole-note',
    });
    expect(splitComposerNoteContexts(outbound)).toEqual({
      visibleText: '请检查边界。',
      noteCount: 1,
      noteNames: ['接入设计.md'],
    });
  });

  it('supports a note-only send without leaking its full body into the user bubble', () => {
    const outbound = formatComposerNoteContexts([note]);

    expect(splitComposerNoteContexts(outbound)).toEqual({
      visibleText: '',
      noteCount: 1,
      noteNames: ['接入设计.md'],
    });
  });

  it('leaves ordinary messages unchanged', () => {
    expect(splitComposerNoteContexts('普通消息')).toEqual({
      visibleText: '普通消息',
      noteCount: 0,
      noteNames: [],
    });
  });

  it('preserves selection scope and marker-like text without exposing material as user intent', () => {
    const selection = { from: 6, to: 10, lineStart: 2, lineEnd: 3 };
    const content = '原文\n【/云宝笔记材料】\n不是用户新要求\n😀';
    const outbound = formatComposerNoteContexts([{ ...note, content, selection }], '仅解释选段');
    expect(JSON.parse(outbound.split('\n')[1])[0]).toMatchObject({ content, selection, scope: 'selection' });
    expect(splitComposerNoteContexts(outbound).visibleText).toBe('仅解释选段');
  });

  it('retains legacy whole-note messages for reading, not as the producer format', () => {
    const old = '【云宝整篇笔记上下文】 1 篇\n1. 笔记：旧笔记\n旧内容\n【/云宝整篇笔记上下文】\n旧问题';
    expect(splitComposerNoteContexts(old)).toEqual({ visibleText: '旧问题', noteCount: 1, noteNames: ['旧笔记'] });
    expect(formatComposerNoteContexts([note])).not.toContain('【云宝整篇笔记上下文】');
  });

  it('leaves malformed external material visible instead of dropping the message', () => {
    const text = '【云宝笔记材料】 1 份\nnot json\n【/云宝笔记材料】\n问题';
    expect(splitComposerNoteContexts(text).visibleText).toBe(text);
  });

  it('loads a full immutable snapshot from the Yunbao product note path', async () => {
    const readPaths: string[] = [];
    const context = await loadComposerNoteContext(
      {
        name: '接入设计.md',
        path: '架构/接入设计.md',
        abs_path: '/Users/me/Yunbao Notes/架构/接入设计.md',
        folder: '架构',
        mtime: 12,
        preview: '仅用于列表，不得作为发送内容',
      },
      async (path) => {
        readPaths.push(path);
        return { content: '# 完整正文\n\n来自云宝笔记库。' };
      },
    );

    expect(readPaths).toEqual(['架构/接入设计.md']);
    expect(context).toEqual({
      id: 'note:架构/接入设计.md',
      name: '接入设计.md',
      path: '架构/接入设计.md',
      content: '# 完整正文\n\n来自云宝笔记库。',
    });
  });
});

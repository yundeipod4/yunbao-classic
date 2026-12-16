import { describe, expect, it, vi } from 'vitest';

import {
  saveMessageAsWorkspaceNote,
  saveSelectedMessagesAsWorkspaceNote,
} from './chatNoteActions';

describe('conversation to Notes actions', () => {
  it('saves the latest visible Hybrid reply instead of the empty message field', async () => {
    const createNote = vi.fn().mockResolvedValue({
      path: '最终正文.md',
      name: '最终正文',
    });

    const result = await saveMessageAsWorkspaceNote(
      '# 最终正文\n\n实现完成',
      createNote,
    );

    expect(createNote).toHaveBeenCalledWith('最终正文', '# 最终正文\n\n实现完成');
    expect(result?.name).toBe('最终正文');
  });

  it('merges selected turns in conversation order into one note', async () => {
    const createNote = vi.fn().mockResolvedValue({
      path: '请继续检查.md',
      name: '请继续检查',
    });
    await saveSelectedMessagesAsWorkspaceNote(
      ['请继续检查', '# 最终正文\n\n实现完成'],
      createNote,
    );

    expect(createNote).toHaveBeenCalledWith(
      '请继续检查',
      '请继续检查\n\n---\n\n# 最终正文\n\n实现完成',
    );
  });

  it('does not create an empty note', async () => {
    const createNote = vi.fn();

    const result = await saveMessageAsWorkspaceNote(
      '   ',
      createNote,
    );

    expect(result).toBeNull();
    expect(createNote).not.toHaveBeenCalled();
  });

  it('stores only the visible user request rather than hidden transport context', async () => {
    const createNote = vi.fn().mockResolvedValue({
      path: '继续统一消息 UI.md',
      name: '继续统一消息 UI',
    });

    await saveMessageAsWorkspaceNote('继续统一消息 UI', createNote);

    expect(createNote).toHaveBeenCalledWith('继续统一消息 UI', '继续统一消息 UI');
  });
});

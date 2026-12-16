import { describe, expect, it } from 'vitest';
import { noteFallbackApplyContent } from './notesTarget';

describe('notes companion apply fallback', () => {
  it('removes trailing apply prose and keeps the proposed document', () => {
    const document = `# 方案

这是完整的新正文。${'内容'.repeat(70)}`;
    const text = `${document}

点「应用」确认后写入即可。`;
    expect(noteFallbackApplyContent(text)).toBe(document);
  });

  it('does not offer an apply action for ordinary discussion', () => {
    expect(
      noteFallbackApplyContent(`# 审视意见\n\n${'这里只是分析，不应该覆盖文件。'.repeat(20)}`),
    ).toBeNull();
  });
});

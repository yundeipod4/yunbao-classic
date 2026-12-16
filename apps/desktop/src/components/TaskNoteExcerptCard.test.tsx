import { describe, expect, it } from 'vitest';
import { taskNoteExcerptPreview } from './TaskNoteExcerptCard';

describe('fixed fragment reading projection', () => {
  it('keeps a plain selection as an original preview without inferring a result', () => {
    expect(taskNoteExcerptPreview('等待安装验证。\n\n已获得部分结果。')).toEqual({
      title: '收藏片段', preview: '等待安装验证。', status: undefined, result: undefined, pending: undefined,
    });
  });

  it('does not promote headings inside fenced examples to captured facts', () => {
    const text = '```markdown\n## 示例\n### 结果与验证范围\n已通过\n```\n\n后续仍待核对';
    const projection = taskNoteExcerptPreview(text);
    expect(projection.title).toBe('收藏片段');
    expect(projection.preview).toContain('## 示例');
    expect(projection.result).toBeUndefined();
  });

  it('does not infer captured results from an ordinary titled note', () => {
    const projection = taskNoteExcerptPreview('## 自己的笔记\n\n准备核对。\n\n### 结果与验证范围\n尚未检查。');
    expect(projection.title).toBe('自己的笔记');
    expect(projection.preview).toBe('准备核对。');
    expect(projection.result).toBeUndefined();
  });

  it('retains every saved uncertainty and result qualifier, including CRLF captures', () => {
    const text = '## 核对口径\n\n（来源记录）\n还需确认。\n\n整理时状态：待核验／决定（不是实时执行状态）\n\n### 当时的用户指示\n保留出处。\n\n### 助手选择与行动\n列出差异。\n\n### 结果与验证范围\n工具通过，用户仍未验收。\n\n### 仍待核对\n周期待核对。\n\n可比范围也待核对。\n\n### 选材范围与时点\n本段选材。';
    for (const value of [text, text.replaceAll('\n', '\r\n')]) {
      const projection = taskNoteExcerptPreview(value);
      expect(projection.result).toBe('工具通过，用户仍未验收。');
      expect(projection.pending).toContain('可比范围也待核对。');
      expect(projection.status).toBe('待核验／决定（不是实时执行状态）');
    }
  });
});

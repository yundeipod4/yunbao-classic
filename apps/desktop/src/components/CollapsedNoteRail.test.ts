import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import {
  buildNoteMapEntries,
  noteMapActiveIndex,
  noteMapPreviewAtOffset,
  noteMapSignalWidth,
  splitNoteMapPreview,
} from './CollapsedNoteRail';

describe('buildNoteMapEntries', () => {
  it('uses CodeMirror UTF-16 offsets for CRLF notes, including emoji', () => {
    const content = '开头😀\r\n\r\n第二节\r\n尾段';
    const canonical = content.replace(/\r\n/g, '\n');
    expect(buildNoteMapEntries(content)).toEqual(buildNoteMapEntries(canonical));
    expect(noteMapPreviewAtOffset(content, canonical.indexOf('第二节'))).toBe('第二节 尾段');
  });

  it('maps the current document rather than a note path', () => {
    expect(buildNoteMapEntries('# 标题\n\n第一段\n第二段')).toEqual([
      { offset: 0, preview: '标题', width: 6 },
      { offset: 6, preview: '第一段', width: 6 },
      { offset: 10, preview: '第二段', width: 6 },
    ]);
  });

  it('caps long documents and keeps source offsets ordered', () => {
    const content = Array.from({ length: 100 }, (_, index) => `第 ${index + 1} 行内容`).join('\n');
    const entries = buildNoteMapEntries(content, 20);
    expect(entries).toHaveLength(20);
    expect(entries.every((entry, index) => index === 0 || entry.offset > entries[index - 1].offset)).toBe(true);
    expect(entries.every((entry) => entry.width === 6)).toBe(true);
  });
});

describe('noteMapActiveIndex', () => {
  const entries = [
    { offset: 0, preview: '一', width: 5 },
    { offset: 100, preview: '二', width: 5 },
    { offset: 260, preview: '三', width: 5 },
  ];

  it('keeps a clicked source offset and the highlighted stroke identical', () => {
    expect(noteMapActiveIndex(entries, entries[1].offset)).toBe(1);
  });

  it('maps blank space to the nearest readable entry instead of the previous group', () => {
    expect(noteMapActiveIndex(entries, 190)).toBe(2);
  });
});

describe('noteMapPreviewAtOffset', () => {
  it('starts the active preview at the visible source line rather than the sampled group head', () => {
    const content = [
      '上一段落',
      '',
      '## 当前小节',
      '第一条规则',
      '第二条规则',
    ].join('\n');
    const offset = content.indexOf('第一条规则');

    expect(noteMapPreviewAtOffset(content, offset)).toBe(
      '第一条规则 第二条规则',
    );
  });

  it('uses the next readable line when the viewport starts in blank space', () => {
    const content = '开头\n\n\n下一节';
    expect(noteMapPreviewAtOffset(content, content.indexOf('\n\n') + 1)).toBe('下一节');
  });
});

describe('noteMapSignalWidth', () => {
  it('keeps every resting stroke equal, including the current position', () => {
    expect(noteMapSignalWidth(6, 1, 5, null)).toBe(6);
    expect(noteMapSignalWidth(6, 5, 5, null)).toBe(6);
  });

  it('forms a smooth local wave around the pointer without exceeding the rail', () => {
    const center = noteMapSignalWidth(6, 8, 2, 8);
    const near = noteMapSignalWidth(6, 7, 2, 8);
    const far = noteMapSignalWidth(6, 1, 2, 8);
    expect(center).toBeGreaterThan(near);
    expect(near).toBeGreaterThan(far);
    expect(center).toBe(17);
  });
});

describe('splitNoteMapPreview', () => {
  it('keeps short excerpts quiet and gives long excerpts a clear hierarchy', () => {
    expect(splitNoteMapPreview('短摘录')).toEqual({ lead: '短摘录', detail: '' });
    const excerpt = splitNoteMapPreview(
      '这是需要优先阅读的首行信息，后面继续提供两行较弱的正文解释，避免整张卡片同权重。',
    );
    expect(excerpt.lead.endsWith('…')).toBe(true);
    expect(excerpt.detail.length).toBeGreaterThan(0);
  });

  it('composes the shared fixed-G2 popover instead of a local glass card', () => {
    const source = readFileSync(new URL('./CollapsedNoteRail.tsx', import.meta.url), 'utf8');
    expect(source).toContain('notes-document-map__preview yunbao-g2-popover');
    expect(source).not.toContain('notes-document-map__preview yunbao-hover-card');
  });
});

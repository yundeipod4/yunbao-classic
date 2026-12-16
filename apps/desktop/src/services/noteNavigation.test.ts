import { describe, expect, it } from 'vitest';
import { noteHeadingRanges, noteMaterialRange, resolveNoteLink, resolveNoteSource } from './noteNavigation';
import type { WorkspaceNote } from './notesApi';

const notes: WorkspaceNote[] = ['A.md', 'B.md', 'Archive/B.md', 'Archive/空间 笔记.md'].map(path => ({
  path, name: path.split('/').at(-1)!.slice(0, -3), abs_path: `/notes/${path}`, mtime: 1, preview: '',
}));

describe('note navigation follows the existing note catalog', () => {
  it('resolves relative paths and headings without escaping the library', () => {
    expect(resolveNoteLink('../B.md#详情', 'Archive/A.md', notes)).toEqual({ kind: 'notes', paths: ['B.md'], heading: '详情' });
    expect(resolveNoteLink('./%E7%A9%BA%E9%97%B4%20%E7%AC%94%E8%AE%B0.md', 'Archive/A.md', notes))
      .toEqual({ kind: 'notes', paths: ['Archive/空间 笔记.md'], heading: '' });
    expect(resolveNoteLink('../../B.md', 'Archive/A.md', notes).kind).toBe('error');
    expect(resolveNoteLink('B', 'A.md', notes)).toEqual({ kind: 'notes', paths: ['B.md', 'Archive/B.md'], heading: '' });
  });
  it('keeps external URLs external and refuses guessed/malformed destinations', () => {
    for (const url of ['https://example.com/a.md', 'mailto:a@example.com', '//example.com', 'assets/report.pdf']) {
      expect(resolveNoteLink(url, 'A.md', notes)).toEqual({ kind: 'external' });
    }
    for (const url of ['%ZZ', '/private/B.md', 'missing.md', '#^block']) {
      expect(resolveNoteLink(url, 'A.md', notes).kind).toBe('error');
    }
    expect(resolveNoteLink('#详情', 'A.md', notes)).toEqual({ kind: 'notes', paths: ['A.md'], heading: '详情' });
  });
  it('does not resolve a moved/deleted snapshot to another same-name note', () => {
    expect(resolveNoteSource('/notes/Archive/B.md', notes)?.path).toBe('Archive/B.md');
    expect(resolveNoteSource('Moved/B.md', notes)).toBeUndefined();
    expect(resolveNoteSource('B.md', notes.filter(note => note.path !== 'B.md'))).toBeUndefined();
  });
  it('only highlights a current range whose text matches, in CM coordinates', () => {
    const selection = { from: 4, to: 7, lineStart: 2, lineEnd: 2 };
    expect(noteMaterialRange('前😀\r\n原段落\r\n尾', '原段落', selection)).toEqual({ from: 4, to: 7 });
    expect(noteMaterialRange('前😀\r\n新段落\r\n尾', '原段落', selection)).toBeNull();
    expect(noteMaterialRange('原段落', '原段落', selection)).toBeNull();
    expect(noteMaterialRange('整篇变化', '整篇', undefined)).toBeNull();
    expect(noteMaterialRange('整篇', '整篇', undefined)).toEqual({ from: 0, to: 2 });
  });
  it('finds real headings only, preserving duplicate choices and CRLF offsets', () => {
    const source = '---\r\ntitle: hi\r\n---\r\n前😀\r\n\r\n## 详情\r\n文字\r\n```md\r\n## 详情\r\n```\r\n\r\n详情\r\n----';
    const normalized = source.replace(/\r\n/g, '\n');
    expect(noteHeadingRanges(source, '详情')).toEqual([
      { from: normalized.indexOf('## 详情'), to: normalized.indexOf('## 详情') + 5 },
      { from: normalized.lastIndexOf('详情'), to: normalized.length },
    ]);
    expect(noteHeadingRanges(source, '不存在')).toEqual([]);
  });
});

import { markdownLanguage } from '@codemirror/lang-markdown';
import { extractPreviewFrontmatter } from './markdownBlocks';
import type { WorkspaceNote } from './notesApi';
import type { ComposerNoteContext } from './noteComposerContext';

type NoteLinkTarget = { kind: 'external' } | { kind: 'error'; message: string }
  | { kind: 'notes'; paths: string[]; heading: string };

/** Only an exact catalog path is a source; never substitute a same-name note. */
export function resolveNoteSource(path: string, notes: readonly WorkspaceNote[]): WorkspaceNote | undefined {
  return notes.find(note => note.path === path || note.abs_path === path);
}

export function resolveNoteLink(href: string, sourcePath: string, notes: readonly WorkspaceNote[]): NoteLinkTarget {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(href)) return { kind: 'external' };
  const split = href.indexOf('#');
  let path: string, heading: string;
  try {
    path = decodeURIComponent(split < 0 ? href : href.slice(0, split));
    heading = decodeURIComponent(split < 0 ? '' : href.slice(split + 1));
  } catch { return { kind: 'error', message: '笔记链接编码无效。' }; }
  // Non-note attachments retain the shared renderer's original link behavior.
  if (/\.[a-z\d]+$/iu.test(path) && !/\.md$/iu.test(path)) return { kind: 'external' };
  if (heading.startsWith('^')) return { kind: 'error', message: '暂不支持块引用；可使用笔记路径与标题。' };
  if (!path) return { kind: 'notes', paths: [sourcePath], heading };
  if (path.startsWith('/')) {
    const note = resolveNoteSource(path, notes);
    return note ? { kind: 'notes', paths: [note.path], heading }
      : { kind: 'error', message: '该路径不在当前笔记库；未打开其他文件。' };
  }
  // Bare titles may be ambiguous; explicit file paths keep relative semantics.
  if (!path.includes('/') && !path.endsWith('.md')) {
    const matches = notes.filter(note => note.name === path);
    return matches.length ? { kind: 'notes', paths: matches.map(note => note.path), heading }
      : { kind: 'error', message: `没有找到标题为「${path}」的笔记。` };
  }
  const parts = sourcePath.split('/').slice(0, -1);
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return { kind: 'error', message: '链接超出当前笔记库，未打开。' };
      parts.pop();
    } else parts.push(part);
  }
  const target = parts.join('/');
  return notes.some(note => note.path === target)
    ? { kind: 'notes', paths: [target], heading }
    : { kind: 'error', message: `笔记「${target}」不存在或已移动；未按同名替换。` };
}

export function noteMaterialRange(current: string, snapshot: string, selection?: ComposerNoteContext['selection']) {
  const text = current.replace(/\r\n?/g, '\n');
  const expected = snapshot.replace(/\r\n?/g, '\n');
  const from = selection?.from ?? 0, to = selection?.to ?? text.length;
  return from >= 0 && to >= from && to <= text.length && text.slice(from, to) === expected
    ? { from, to } : null;
}

/** Use the editor's Markdown parser, not a second heading/renderer grammar. */
export function noteHeadingRanges(content: string, heading: string): { from: number; to: number }[] {
  const text = content.replace(/\r\n?/g, '\n');
  const frontmatter = extractPreviewFrontmatter(text);
  const body = frontmatter?.body ?? text, offset = text.length - body.length;
  const ranges: { from: number; to: number }[] = [];
  markdownLanguage.parser.parse(body).iterate({ enter(node) {
    if (!/^(?:ATX|Setext)Heading[1-6]$/u.test(node.name)) return;
    const title = body.slice(node.from, node.to)
      .replace(/^#{1,6}\s+/u, '').replace(/\s+#+\s*$/u, '').replace(/\n[=-]+\s*$/u, '').trim();
    if (title === heading) ranges.push({ from: node.from + offset, to: node.to + offset });
  } });
  return ranges;
}

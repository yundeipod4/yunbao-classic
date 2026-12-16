import { describe, expect, it } from 'vitest';
import {
  appendPathAttachment,
  classifyNativeComposerDrop,
  describeAttachmentPath,
  parseWorkspacePathDrop,
} from './nativeComposerDrop';

it('uses the dragged workspace identity and node type instead of guessing from a dot', () => {
  const folder = JSON.stringify({ runId: 'A', path: 'release.v1', folder: true });
  expect(parseWorkspacePathDrop(folder, 'A')).toEqual({ path: 'release.v1', folder: true });
  expect(parseWorkspacePathDrop(folder, 'B')).toBeNull();
  expect(parseWorkspacePathDrop('release.v1', 'A')).toBeNull();
  expect(parseWorkspacePathDrop(JSON.stringify({ runId: 'A', path: 'Makefile', folder: false }), 'A'))
    .toEqual({ path: 'Makefile', folder: false });
});
const COMPOSER_RECT = {
  left: 100,
  top: 500,
  right: 700,
  bottom: 680,
};

const CONVERSATION_RECT = {
  left: 80,
  top: 80,
  right: 800,
  bottom: 720,
};

describe('classifyNativeComposerDrop', () => {
  it('attaches every full Finder path when the logical drop lands inside the composer', () => {
    expect(classifyNativeComposerDrop(
      {
        type: 'drop',
        paths: ['/Users/me/spec.md', '/Users/me/table.xlsx'],
        position: { x: 450, y: 590 },
      },
      COMPOSER_RECT,
    )).toEqual({
      kind: 'drop',
      paths: ['/Users/me/spec.md', '/Users/me/table.xlsx'],
    });
  });

  it('clears without attaching when the native drop lands outside the composer', () => {
    expect(classifyNativeComposerDrop(
      {
        type: 'drop',
        paths: ['/Users/me/spec.md'],
        position: { x: 40, y: 590 },
      },
      COMPOSER_RECT,
    )).toEqual({ kind: 'clear' });
  });

  it('attaches a Finder document dropped in the main conversation surface', () => {
    expect(classifyNativeComposerDrop(
      {
        type: 'drop',
        paths: ['/Users/me/主页方案.docx'],
        position: { x: 200, y: 300 },
      },
      CONVERSATION_RECT,
    )).toEqual({
      kind: 'drop',
      paths: ['/Users/me/主页方案.docx'],
    });
  });

  it('only highlights while the native pointer is over the composer', () => {
    expect(classifyNativeComposerDrop(
      { type: 'over', position: { x: 250, y: 600 } },
      COMPOSER_RECT,
    )).toEqual({ kind: 'hover' });
    expect(classifyNativeComposerDrop(
      { type: 'over', position: { x: 750, y: 600 } },
      COMPOSER_RECT,
    )).toEqual({ kind: 'clear' });
    expect(classifyNativeComposerDrop(
      { type: 'leave' },
      COMPOSER_RECT,
    )).toEqual({ kind: 'clear' });
  });

  it('rejects an inside drop with no usable path instead of failing silently', () => {
    expect(classifyNativeComposerDrop(
      {
        type: 'drop',
        paths: ['', '   '],
        position: { x: 250, y: 600 },
      },
      COMPOSER_RECT,
    )).toEqual({ kind: 'reject', reason: 'empty-paths' });
  });
});

describe('appendPathAttachment', () => {
  it('normalizes Finder paths and suppresses a duplicate attachment chip', () => {
    const first = appendPathAttachment([], ' /Users/me/spec.md ');
    const duplicate = appendPathAttachment(first, '/Users/me/spec.md');

    expect(duplicate).toHaveLength(1);
    expect(duplicate[0]).toMatchObject({
      kind: 'file',
      name: 'spec.md',
      path: '/Users/me/spec.md',
    });
  });

  it('ignores an empty native path instead of creating an unusable chip', () => {
    expect(appendPathAttachment([], '   ')).toEqual([]);
  });
});

describe('describeAttachmentPath', () => {
  it.each([
    '/Users/me/spec.md',
    '/Users/me/notes.markdown',
    '/Users/me/plain.txt',
    '/Users/me/training.LOG',
    '/Users/me/方案.docx',
    '/Users/me/数据.xlsx',
    '/Users/me/汇报.pptx',
  ])('marks %s for current-context body extraction', (path) => {
    expect(describeAttachmentPath(path)).toEqual({ kind: 'extractable' });
  });

  it.each([
    ['/Users/me/旧方案.doc', '.doc'],
    ['/Users/me/旧表格.xls', '.xls'],
    ['/Users/me/旧汇报.ppt', '.ppt'],
  ])('rejects legacy Office file %s with its exact extension', (path, extension) => {
    expect(describeAttachmentPath(path)).toEqual({
      kind: 'unsupported-legacy-office',
      extension,
    });
  });

  it('labels PDF text extraction consistently with the actual attachment reader', () => {
    expect(describeAttachmentPath('/Users/me/reference.pdf')).toEqual({ kind: 'extractable' });
  });

  it('keeps other files and folders as path-only context', () => {
    expect(describeAttachmentPath('/Users/me/reference.zip')).toEqual({ kind: 'path-only' });
    expect(describeAttachmentPath('/Users/me/assets', true)).toEqual({ kind: 'path-only' });
  });
});

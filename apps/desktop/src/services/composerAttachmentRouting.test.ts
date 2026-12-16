import { describe, expect, it, vi } from 'vitest';
import { readComposerDraft, updateComposerDraft } from './composerDraft';

import {
  appendPendingComposerPayload,
  appendCompanionInput,
  dispatchComposerWorkspaceDrop,
  takePendingComposerFilePaths,
  takePendingComposerPayloads,
  type PendingComposerPayload,
} from './composerAttachmentRouting';

describe('composer attachment routing', () => {
  it('keeps companion speech and separate same-name drops in the originating draft even without a mounted composer', () => {
    const origin = 'pet-origin';
    const other = 'pet-newly-selected';
    updateComposerDraft(origin, draft => ({ ...draft, inputValue: '未发送' }));
    updateComposerDraft(other, draft => ({ ...draft, inputValue: '不动' }));
    appendCompanionInput(origin, { text: '第一段', files: ['/one/a.log'] });
    appendCompanionInput(origin, { text: '第二段', files: ['/two/a.log', '/one/a.log', '/two/noext', '/two/a.b'], directories: ['/two/a.b'] });
    const saved = readComposerDraft(origin);
    expect(saved.inputValue).toBe('未发送\n第一段\n第二段');
    expect(saved.attachments.map(item => [item.path, item.kind, item.contextMode])).toEqual([
      ['/one/a.log', 'file', 'extractable'], ['/two/a.log', 'file', 'extractable'],
      ['/two/noext', 'file', 'path-only'], ['/two/a.b', 'folder', 'path-only'],
    ]);
    expect(readComposerDraft(other)).toMatchObject({ inputValue: '不动', attachments: [] });
  });

  it('delivers pending payloads only to their exact conversation', () => {
    let queue: PendingComposerPayload<string[]>[] = [];
    queue = appendPendingComposerPayload(queue, 'run-main', ['/tmp/main.md']);
    queue = appendPendingComposerPayload(queue, 'run-note', ['/tmp/note.md']);

    const main = takePendingComposerPayloads(queue, 'run-main');
    expect(main.payloads).toEqual([['/tmp/main.md']]);
    expect(main.remaining).toEqual([
      { targetRunId: 'run-note', payload: ['/tmp/note.md'] },
    ]);
  });

  it('does not broadcast an unscoped payload into any composer', () => {
    const queue = appendPendingComposerPayload([], '', ['/tmp/unknown.md']);
    expect(queue).toEqual([]);
  });
});


it('routes only explicitly scoped tree entries and preserves file/folder type', () => {
  vi.stubGlobal('window', new EventTarget());
  try {
    const source = JSON.stringify({runId: 'original', path: 'folder.v1', folder: true});
    expect(dispatchComposerWorkspaceDrop('other', source)).toBe(false);
    expect(dispatchComposerWorkspaceDrop('other', 'queued-message-id')).toBe(false);
    expect(takePendingComposerFilePaths('other')).toEqual([]);
    expect(dispatchComposerWorkspaceDrop('original', source)).toBe(true);
    expect(takePendingComposerFilePaths('original')).toEqual([[{path: 'folder.v1', folder: true}]]);
  } finally { vi.unstubAllGlobals(); }
});

import { invoke } from '@tauri-apps/api/core';
import { appendPathAttachment, describeAttachmentPath, parseWorkspacePathDrop } from '../components/nativeComposerDrop';
import type { Attachment } from './composerTypes';
import { finishComposerAttachmentImport, flushComposerDraft, hasComposerAttachmentSlot, updateComposerDraft } from './composerDraft';
import { readAttachmentDataUrl, uploadRunDocumentAttachment } from './workspaceApi';

export interface PendingComposerPayload<T> {
  targetRunId: string;
  payload: T;
}

export const COMPOSER_FILE_EVENT = 'yunbao:attach-files';

// A gesture may finish while another chat or a panel is visible. Commit to
// the original draft, including its expert, pending edits and attachments.
export function appendCompanionInput(runId: string, input: { text?: unknown; files?: unknown; directories?: unknown }) {
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  const files = Array.isArray(input.files) ? input.files.filter((p): p is string => typeof p === 'string' && !!p.trim()) : [];
  const directories = Array.isArray(input.directories) ? new Set(input.directories) : null;
  if (!runId || (!text && !files.length)) return;
  updateComposerDraft(runId, draft => ({
    ...draft,
    inputValue: text ? [draft.inputValue, text].filter(Boolean).join('\n') : draft.inputValue,
    attachments: files.reduce((previous, path) => appendPathAttachment(previous, path,
      directories?.has(path) ?? !path.split('/').at(-1)?.includes('.')), draft.attachments),
  }));
  flushComposerDraft();
}

type ComposerFileReference = string | { path: string; folder: boolean };
type ComposerAttachmentWindow = Window & {
  __yunbaoPendingFilePayloads?: PendingComposerPayload<ComposerFileReference[]>[];
};

export function appendPendingComposerPayload<T>(
  queue: readonly PendingComposerPayload<T>[],
  targetRunId: string,
  payload: T,
): PendingComposerPayload<T>[] {
  const target = targetRunId.trim();
  if (!target) return [...queue];
  return [...queue, { targetRunId: target, payload }];
}

export function takePendingComposerPayloads<T>(
  queue: readonly PendingComposerPayload<T>[],
  targetRunId: string,
): { payloads: T[]; remaining: PendingComposerPayload<T>[] } {
  const target = targetRunId.trim();
  if (!target) return { payloads: [], remaining: [...queue] };
  return {
    payloads: queue
      .filter((item) => item.targetRunId === target)
      .map((item) => item.payload),
    remaining: queue.filter((item) => item.targetRunId !== target),
  };
}

function composerWindow(): ComposerAttachmentWindow {
  return window as ComposerAttachmentWindow;
}

export function dispatchComposerFilePaths(
  targetRunId: string,
  paths: ComposerFileReference[],
): boolean {
  const target = targetRunId.trim();
  const usablePaths = paths.filter(item => (typeof item === 'string' ? item : item.path).trim());
  if (!target || usablePaths.length === 0) return false;
  const host = composerWindow();
  host.__yunbaoPendingFilePayloads = appendPendingComposerPayload(
    host.__yunbaoPendingFilePayloads ?? [],
    target,
    usablePaths,
  );
  window.dispatchEvent(new CustomEvent(COMPOSER_FILE_EVENT, {
    detail: { targetRunId: target },
  }));
  return true;
}

export function dispatchComposerWorkspaceDrop(targetRunId: string, raw: string): boolean {
  const item = parseWorkspacePathDrop(raw, targetRunId);
  return Boolean(item && dispatchComposerFilePaths(targetRunId, [item]));
}

export function takePendingComposerFilePaths(targetRunId: string): ComposerFileReference[][] {
  const host = composerWindow();
  const taken = takePendingComposerPayloads(
    host.__yunbaoPendingFilePayloads ?? [],
    targetRunId,
  );
  host.__yunbaoPendingFilePayloads = taken.remaining;
  return taken.payloads;
}

/** Browser selections supply File objects. Wry supplies only the OS drop paths.
 * Reserve every place in the originating draft before any asynchronous read. */
export async function importComposerFiles(runId: string, files: (File | string)[], language: 'zh' | 'en', draftWorkspacePath?: string): Promise<void> {
  if (!files.length) return;
  const slots: Attachment[] = files.map(file => ({
    id: globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2),
    name: typeof file === 'string' ? file.split(/[\\/]/).at(-1)! : file.name,
    kind: typeof file !== 'string' && file.type.startsWith('image/') ? 'image' : 'file',
    importState: 'reading',
  }));
  updateComposerDraft(runId, draft => ({ ...draft, attachments: [...draft.attachments, ...slots] }));
  await Promise.all(files.map(async (source, index) => {
    const slot = slots[index];
    const { id, kind, name } = slot;
    let result: Attachment;
    try {
      if (typeof source !== 'string' && kind === 'image') {
        if (!source.size) throw new Error(`${name} 是空文件。`);
        result = { id, kind, name, dataUrl: await readAttachmentDataUrl(source), mimeType: source.type };
      } else {
        if (!runId) throw new Error(language === 'zh' ? '请先打开要接收附件的会话。' : 'Open the conversation before attaching a file.');
        if (describeAttachmentPath(name).kind !== 'extractable') {
          throw new Error(language === 'zh' ? `${name} 无法直接导入，请从项目文件栏引用已有文件。`
            : `Cannot import ${name}. Reference it from the project files instead.`);
        }
        let file: File;
        if (typeof source === 'string') {
          const bytes = await invoke<ArrayBuffer | null>('clutch_take_dropped_document', { path: source });
          if (!hasComposerAttachmentSlot(runId, slot)) return;
          if (bytes === null) {
            finishComposerAttachmentImport(runId, slot, { id, kind: 'folder', name, path: source, contextMode: 'path-only' });
            return;
          }
          file = new File([bytes], name);
        } else {
          file = source;
        }
        result = { id, kind, name, path: await uploadRunDocumentAttachment(runId, file, draftWorkspacePath), contextMode: 'extractable' };
      }
    } catch (error) {
      result = { ...slot, importState: 'failed', importError: error instanceof Error ? error.message : String(error) };
    }
    finishComposerAttachmentImport(runId, slot, result);
  }));
}

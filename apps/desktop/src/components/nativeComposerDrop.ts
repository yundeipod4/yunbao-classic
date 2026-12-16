import { nativeDropZoneAtPoint, type NativeFileDropDetail } from '../services/nativeFileDrop';
import type { Attachment } from '../services/composerTypes';

export const WORKSPACE_PATH_DROP_MIME = 'application/x-yunbao-workspace-path';

export function parseWorkspacePathDrop(raw: string, runId: string): { path: string; folder: boolean } | null {
  if (!raw || !runId) return null;
  try {
    const item: unknown = JSON.parse(raw);
    if (!item || typeof item !== 'object' || !('runId' in item) || item.runId !== runId
      || !('path' in item) || typeof item.path !== 'string' || !item.path.trim()
      || !('folder' in item) || typeof item.folder !== 'boolean') return null;
    return { path: item.path, folder: item.folder };
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export type NativeComposerDropAction =
  | { kind: 'hover' }
  | { kind: 'drop'; paths: string[] }
  | { kind: 'reject'; reason: 'empty-paths' }
  | { kind: 'clear' };

interface ComposerRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export type AttachmentPathDescription =
  | { kind: 'extractable' }
  | { kind: 'path-only' }
  | { kind: 'unsupported-legacy-office'; extension: '.doc' | '.xls' | '.ppt' };

const EXTRACTABLE_DOCUMENT_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.log',
  '.docx',
  '.xlsx',
  '.pptx',
  '.pdf',
]);

const LEGACY_OFFICE_EXTENSIONS = new Set<'.doc' | '.xls' | '.ppt'>([
  '.doc',
  '.xls',
  '.ppt',
]);

export function describeAttachmentPath(
  rawPath: string,
  isFolder = false,
): AttachmentPathDescription {
  if (isFolder) return { kind: 'path-only' };
  const normalizedPath = rawPath.trim().replaceAll('\\', '/').toLowerCase();
  const name = normalizedPath.split('/').filter(Boolean).at(-1) ?? normalizedPath;
  const dotIndex = name.lastIndexOf('.');
  const extension = dotIndex >= 0 ? name.slice(dotIndex) : '';
  if (EXTRACTABLE_DOCUMENT_EXTENSIONS.has(extension)) return { kind: 'extractable' };
  if (LEGACY_OFFICE_EXTENSIONS.has(extension as '.doc' | '.xls' | '.ppt')) {
    return {
      kind: 'unsupported-legacy-office',
      extension: extension as '.doc' | '.xls' | '.ppt',
    };
  }
  return { kind: 'path-only' };
}

// nativeFileDrop already owns the platform conversion. Always test CSS points.
export function classifyNativeComposerDrop(
  event: NativeFileDropDetail,
  rect: ComposerRect,
): NativeComposerDropAction {
  if (!nativeDropZoneAtPoint(event, [{ id: 'composer', rect }])) return { kind: 'clear' };
  if (event.type === 'drop') {
    const paths = event.paths.filter(path => path.trim());
    return paths.length > 0
      ? { kind: 'drop', paths }
      : { kind: 'reject', reason: 'empty-paths' };
  }
  return { kind: 'hover' };
}

export function appendPathAttachment(
  previous: Attachment[],
  rawPath: string,
  isFolder = false,
  createId: () => string = () => Math.random().toString(36).slice(2, 9),
): Attachment[] {
  const path = rawPath.trim();
  if (!path) return previous;
  const normalizedPath = path.replaceAll('\\', '/');
  if (previous.some((attachment) => (
    attachment.path?.replaceAll('\\', '/') === normalizedPath
  ))) {
    return previous;
  }
  const name = normalizedPath.split('/').filter(Boolean).at(-1) ?? normalizedPath;
  const description = describeAttachmentPath(path, isFolder);
  return [
    ...previous,
    {
      id: createId(),
      kind: isFolder ? 'folder' : 'file',
      name,
      path,
      ...(description.kind === 'unsupported-legacy-office'
        ? { importState: 'failed' as const, importError: `请将 ${name} 另存为 ${description.extension}x 后再添加。` }
        : { contextMode: description.kind }),
    },
  ];
}

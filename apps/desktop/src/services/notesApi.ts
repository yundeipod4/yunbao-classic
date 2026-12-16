/** 云宝统一笔记库 API（产品级存储，切换工作区不切换笔记）。 */

import { SIDECAR_BASE as BASE, sidecarFetch } from './sidecarUrl';
import { publishNoteChange } from './noteChanges';

export class NotesApiError extends Error {
  constructor(message: string, readonly code?: string) { super(message); }
}

export interface WorkspaceNote {
  name: string;
  path: string;
  /** #74：引用到对话用（附件 chip 需绝对路径） */
  abs_path?: string;
  /** #74 分类：所在一层文件夹（''=根） */
  folder?: string;
  mtime: number;
  preview: string;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await sidecarFetch(`${BASE}${path}`, init);
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { detail?: { message?: string; code?: string } };
    throw new NotesApiError(body.detail?.message ?? `notes api failed (${response.status})`, body.detail?.code);
  }
  return response.json() as Promise<T>;
}

export type NoteEditProposal = { kind: 'replace' | 'insert'; text: string }
  | { kind: 'clarify'; question: string };

export const proposeNoteEdit = (input: {
  model_id: string; path: string; mode: 'replace' | 'insert';
  before: string; selection: string; after: string; instruction: string;
}, signal: AbortSignal) => request<NoteEditProposal>('/api/yunbao/notes/propose-edit', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(input), signal,
});

export const listWorkspaceNotes = () =>
  request<{ notes: WorkspaceNote[]; folders?: string[] }>('/api/workspace/notes');

/** #74 分类：新建一层文件夹 / 移动笔记（folder=''=根，版本历史随迁） / 导入外部 .md */
export const createNoteFolder = (name: string) =>
  request<{ folder: string }>('/api/workspace/notes/folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });

export const placeWorkspaceNote = (
  path: string,
  folder: string,
  targetPath = '',
  edge: 'before' | 'after' = 'after',
) =>
  request<{
    path: string;
    name: string;
    paths: string[];
    notes: WorkspaceNote[];
    folders: string[];
  }>('/api/workspace/notes/place', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      path,
      folder,
      target_path: targetPath,
      edge,
    }),
  });

export const importNoteMarkdown = (name: string, content: string, folder = '') =>
  request<{ path: string; name: string }>('/api/workspace/notes/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, content, folder }),
  });

export const importDroppedNotePaths = (paths: string[], folder = '') =>
  request<{ notes: Array<{ path: string; name: string }> }>(
    '/api/workspace/notes/import-paths',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths, folder }),
    },
  );

export interface DroppedTextDocument {
  source_path: string;
  name: string;
  content: string;
}

export const readDroppedNotePaths = (paths: string[]) =>
  request<{ documents: DroppedTextDocument[] }>('/api/workspace/notes/read-paths', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paths }),
  });

export const readWorkspaceNote = (path: string) =>
  request<{ content: string; sha256: string }>(`/api/workspace/note?path=${encodeURIComponent(path)}`);

export const writeWorkspaceNote = (path: string, content: string, baseSha256: string, allowEmpty = false) =>
  request<{ path: string; mtime: number; sha256: string }>('/api/workspace/note', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, content, base_sha256: baseSha256, ...(allowEmpty ? { allow_empty: true } : {}) }),
  }).then(result => {
    publishNoteChange({ path: result.path, previousPath: path });
    return result;
  });

export const createWorkspaceNote = (title: string, content = '') =>
  request<{ path: string; name: string }>('/api/workspace/notes/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, content }),
  });

export const deleteWorkspaceNote = (path: string) =>
  request<{ deleted: boolean; path: string }>('/api/workspace/note/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });

export const renameWorkspaceNote = (path: string, title: string) =>
  request<{ path: string; name: string }>('/api/workspace/note/rename', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, title }),
  });

export type ApplyWorkspaceNoteInput = {
  filename: string;
  content: string;
  saveAsNew: boolean;
  /** Exact path relative to the product-level notes root. */
  targetPath?: string;
  /** SHA-256 of the editor snapshot used by the model, or "new". */
  baseSha256?: string;
};

/** ````note 卡片「应用/另存为」→ 带版本保护的整篇原子写盘。 */
export const applyWorkspaceNote = ({
  filename,
  content,
  saveAsNew,
  targetPath = '',
  baseSha256 = '',
}: ApplyWorkspaceNoteInput) =>
  request<{ path: string; name: string; sha256?: string }>('/api/yunbao/notes/apply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filename,
      content,
      saveAsNew,
      target_path: targetPath,
      base_sha256: baseSha256,
    }),
  });

/** #56 批次B'：版本历史（ima 式，快照底层 notes/.versions/）。 */
export interface NoteVersion {
  id: string;
  mtime: number;
  chars: number;
}

export const listNoteVersions = (path: string) =>
  request<{ versions: NoteVersion[] }>(
    `/api/workspace/note/versions?path=${encodeURIComponent(path)}`,
  );

export const readNoteVersion = (path: string, versionId: string) =>
  request<{ path: string; content: string }>('/api/workspace/note/versions/read', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, version_id: versionId }),
  });

export const restoreNoteVersion = (path: string, versionId: string, baseSha256: string) =>
  request<{ path: string; mtime: number; content: string; sha256: string }>('/api/workspace/note/versions/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, version_id: versionId, base_sha256: baseSha256 }),
  }).then(result => { publishNoteChange({ path: result.path }); return result; });

/** 出口区：在访达中显示 / 导出 MD 到下载 / 单篇发送 Obsidian 知识库。 */
export const revealNoteInFinder = (path: string) =>
  request<{ revealed: boolean }>('/api/workspace/note/reveal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });

export const exportNoteMarkdown = (path: string) =>
  request<{ exported: string }>('/api/workspace/note/export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });

export const sendNoteToObsidian = (path: string) =>
  request<{ path: string }>('/api/yunbao/notes/obsidian', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });

export const searchObsidianNotes = (query: string, limit = 10) =>
  request<{ results: string[] }>('/api/yunbao/obsidian/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, limit }),
  });

export const readObsidianNote = (name: string) =>
  request<{ content: string }>('/api/yunbao/obsidian/read', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });

/** 笔记写作上下文 set/clear（进入笔记模式 set、编辑防抖刷新、退出 clear）。 */
export const setNotesContext = (
  owner: string,
  runId: string,
  filename: string,
  content: string,
  fileList: string[],
) =>
  request<{ active: boolean; filename: string; storagePath: string }>('/api/yunbao/notes/context', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'update',
      owner,
      run_id: runId,
      filename,
      content,
      fileList,
    }),
  });

export const clearNotesContext = (owner: string) =>
  request<{ active: boolean }>('/api/yunbao/notes/context', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'clear', owner }),
  });

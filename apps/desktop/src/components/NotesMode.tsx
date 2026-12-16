import { subscribeNoteChanges } from "../services/noteChanges";
import { Banner } from "./ui/Banner";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isImeEnter } from './chatInputKeyboard';
import { generateArtifact } from '../services/yunbaoApi';
import { setActiveNotesTarget } from '../services/notesTarget';
import { setActiveNotesPersistenceGate } from '../services/notesPersistenceGate';
import { persistLatestNote } from '../services/notePersistence';
import { queueComposerNoteContext, type ComposerNoteContext } from '../services/noteComposerContext';
import { NotesEditor, type NotesEditorHandle, type NoteSelectionSnapshot } from './NotesEditor';
import { NoteInlineEdit } from './NoteInlineEdit';
import type { ExpertNoteSelection } from '@yunbao/workstation-shared-types';
import { CollapsedNoteRail } from './CollapsedNoteRail';
import { mergeNotesPreservingOrder } from './noteListState';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { IconButton } from './ui/IconButton';
import { G2Spinner } from './ui/G2Spinner';
import { Pill } from './ui/Pill';
import { ResizeHandle } from './ui/ResizeHandle';
import { Input } from './ui/Input';
import { G2MenuItem, G2MenuSeparator } from './ui/G2Menu';
import { NotesActionMenu } from './NotesActionMenu';
import { Button } from './ui/Button';
import { PanelHeader } from './ui/PanelHeader';
import { SegmentedControl } from './ui/SegmentedControl';
import { Divider } from './ui/Divider';
import { Kbd } from './ui/Kbd';
import { Badge } from './ui/Badge';
import { EmptyState } from './ui/EmptyState';
import { WindowChrome } from './ui/WindowChrome';
import { PanelShell } from './ui/PanelShell';
import { renderChatMarkdown as renderMarkdown } from './chatContentRender';
import { noteHeadingRanges, resolveNoteLink } from '../services/noteNavigation';
import { Dialog } from './ui/Dialog';
import {
  clearNotesContext,
  createNoteFolder,
  createWorkspaceNote,
  deleteWorkspaceNote,
  exportNoteMarkdown,
  importDroppedNotePaths,
  importNoteMarkdown,
  listNoteVersions,
  listWorkspaceNotes,
  placeWorkspaceNote,
  readNoteVersion,
  readDroppedNotePaths,
  readWorkspaceNote,
  renameWorkspaceNote,
  restoreNoteVersion,
  revealNoteInFinder,
  sendNoteToObsidian,
  setNotesContext,
  writeWorkspaceNote,
  NotesApiError,
  type NoteVersion,
  type WorkspaceNote,
} from '../services/notesApi';
import {
  NATIVE_FILE_DROP_EVENT,
  nativeDropZoneAtPoint,
  type NativeFileDropDetail,
} from '../services/nativeFileDrop';
import {
  dispatchComposerFilePaths,
} from '../services/composerAttachmentRouting';

import { importNoteImages, isNoteImagePath, isNoteImageFile, noteImageUrl, NOTE_IMAGE_ACCEPT, type NoteImageInput } from '../services/noteImages';

const fmtVersionTime = (sec: number) => {
  const d = new Date(sec * 1000);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`;
};

// 悬停简介：前 8 个非空行，剥掉 markdown 前缀标记（port 云宝 NotesFileRow.loadPreview）
const stripMdPreview = (content: string) =>
  content
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 8)
    .map((l) => l.replace(/^[#>\-*`| ]+/, ''))
    .join('\n');

const NOTE_LIST_DEFAULT_WIDTH = 320;
const NOTE_LIST_COLLAPSE_THRESHOLD_PX = 180;
const NOTE_LIST_MAX_WIDTH = 520;
// Keep a small physical edge while the pointer is down, then let the panel
// finish its close after release.  Rendering all the way to 0 during drag was
// the reason the old close felt like a sudden disappearance instead of a
// deliberate macOS-style snap.
const NOTE_LIST_DRAG_FLOOR_PX = 72;
const NOTE_VIEW_OPTIONS = [
  { id: 'edit', label: '编辑' },
  { id: 'preview', label: '预览' },
] as const;

type NoteSaveReceipt = {
  ok: boolean;
  snapshot?: { path: string; content: string; note?: WorkspaceNote };
};

type NoteMenuTarget = {
  kind: 'library' | 'document' | 'companion';
  anchor: HTMLElement;
} | { kind: 'context'; anchor: HTMLElement; x: number; y: number; path: string };

/**
 * 云宝笔记模式（port 自桌宠 AI 笔记，融入工作台皮肤）：
 * 左=笔记列表（进入模式后替换会话列表的心智位），中=编辑器（编辑/预览、⌘S 或按钮保存），
 * 右=协同对话栏（#56 批次A：chatPane 挂工作台默认引擎对话，写作上下文实时注入，
 * AI 产出 ```note 卡→确认写回→本面板刷新——对齐云宝写作模式三栏）。
 * 批次B'：顶栏出口区（添加到知识库/···菜单）+ ima 式版本历史右滑面板 +
 * 列表右键菜单（重命名/访达/删除）+ 悬停 0.45s 预览卡。
 * 笔记落在云宝产品级统一存储中，切换项目不切换笔记库。
 */
export function NotesMode({
  initialPath,
  initialAnnotationRange,
  chatPane,
  onExit,
  onReferenceToMain,
  onCreateExpertFromSelection,
  onActiveNoteChange,
  chatTabs = [],
  activeTabId = '',
  onSwitchTab,
  onNewTab,
  onCloseTab,
  standalone = false,
}: {
  initialPath?: string | null;
  initialAnnotationRange?: { from: number; to: number } | null;
  chatPane?: ReactNode;
  onExit?: () => void;
  onReferenceToMain?: (context: ComposerNoteContext) => void | Promise<void>;
  onCreateExpertFromSelection?: (selection: ExpertNoteSelection) => void;
  onActiveNoteChange?: (path: string | null) => void;
  /** #56（Image#100）：claudian 式多会话 tab——仅存在于笔记模式 */
  chatTabs?: string[];
  activeTabId?: string;
  onSwitchTab?: (runId: string) => void;
  onNewTab?: () => void;
  /** 关闭会话会删除其私有上下文；最后一个关闭后由上层创建全新空会话。 */
  onCloseTab?: (runId: string) => void;
  /** #71：笔记独立窗口内=true——隐藏「在新窗口打开」入口（陪写等已由 chatPane 缺省隐藏） */
  standalone?: boolean;
}) {
  const [chatOpen, setChatOpen] = useState(true);
  const [mobilePane, setMobilePane] = useState<'list' | 'editor' | 'chat'>('editor');
  // #56 A'3（Image#74）：右栏宽度可拖调节（借鉴云宝 WMResizeHandle）；
  // #74（Image#141）：上限 560→760，陪写栏可拉更宽看更多内容
  const [chatWidth, setChatWidth] = useState(420);
  const chatDragRef = useRef<{ startX: number; startW: number } | null>(null);
  // 左侧笔记列表与陪写栏一样可调宽；收起时不保留占位轨道，编辑器拿回完整宽度。
  const [noteListWidth, setNoteListWidth] = useState(NOTE_LIST_DEFAULT_WIDTH);
  const noteListDragRef = useRef<{ startX: number; startW: number; currentW: number } | null>(null);
  const notesRootRef = useRef<HTMLDivElement>(null);
  const noteEditorDropRef = useRef<HTMLDivElement>(null);
  const [listCollapsed, setListCollapsed] = useState(false);
  const [listClosing, setListClosing] = useState(false);
  const listPanelRef = useRef<HTMLDivElement>(null);
  const [listDragging, setListDragging] = useState(false);
  // #74 分类：一层文件夹（折叠组 + 新建 + 右键移动）与 .md 导入
  const [folders, setFolders] = useState<string[]>([]);
  const [openFolders, setOpenFolders] = useState<Record<string, boolean>>({});
  const [newFolderInput, setNewFolderInput] = useState<string | null>(null);
  const [ctxMoveOpen, setCtxMoveOpen] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [notes, setNotes] = useState<WorkspaceNote[]>([]);
  const [libraryState, setLibraryState] = useState<'loading' | 'ready' | { error: string }>('loading');
  const [creating, setCreating] = useState(false);
  const [nativeDropZone, setNativeDropZone] = useState<'notes-list' | 'notes-editor' | null>(null);
  const [noteDrag, setNoteDrag] = useState<{
    sourcePath: string;
    x: number;
    y: number;
  } | null>(null);
  const [noteDropTarget, setNoteDropTarget] = useState<
    | { kind: 'note'; path: string; folder: string; edge: 'before' | 'after' }
    | { kind: 'folder'; folder: string }
    | { kind: 'root'; folder: '' }
    | null
  >(null);
  const [noteStructureBusy, setNoteStructureBusy] = useState(false);
  const [selected, setSelected] = useState<string | null>(initialPath ?? null);
  const [content, setContent] = useState('');
  const [noteLoading, setNoteLoading] = useState(false);
  const [editorDocumentVisit, setEditorDocumentVisit] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [preview, setPreview] = useState(false);
  const [conflictPath, setConflictPath] = useState<string | null>(null);
  const conflictPathRef = useRef(conflictPath);
  conflictPathRef.current = conflictPath;
  const [savingConflictCopy, setSavingConflictCopy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  // 批次B'：版本历史 / 出口菜单 / 右键菜单 / 悬停预览
  const [historyOpen, setHistoryOpen] = useState(false);
  const [versions, setVersions] = useState<NoteVersion[]>([]);
  const [versionPreview, setVersionPreview] = useState<{ path: string; id: string; content: string; index: number } | null>(null);
  const [restoringVersion, setRestoringVersion] = useState(false);
  const [menu, setMenu] = useState<NoteMenuTarget | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const toggleMenu = (kind: 'library' | 'document' | 'companion', anchor: HTMLElement) => {
    setMenu(current => current?.kind === kind ? null : { kind, anchor });
  };
  const ctxMenu = menu?.kind === 'context' ? menu : null;
  const [obsSending, setObsSending] = useState(false);
  const obsSendingRef = useRef(false);
  const [ctxConfirmDel, setCtxConfirmDel] = useState(false);
  const [listRenaming, setListRenaming] = useState<{ path: string; value: string } | null>(null);
  const [hoverCard, setHoverCard] = useState<{
    path: string;
    top: number;
    left: number;
    title: string;
    content: string;
  } | null>(null);
  const [noteViewport, setNoteViewport] = useState({
    path: initialPath ?? '',
    offset: 0,
  });
  const hoverTimerRef = useRef<number | null>(null);
  const hoverSequenceRef = useRef(0);
  const editorRef = useRef<NotesEditorHandle>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const [imagePreview, setImagePreview] = useState<{ url: string; alt: string; path: string } | null>(null);
  useEffect(() => { setImagePreview(null); }, [selected]);
  const resolveNoteImage = useCallback((src: string) => noteImageUrl(selected ?? '', src), [selected]);
  const openImage = (url: string, alt: string) => setImagePreview({ url, alt, path: selected ?? '' });
  const [inlineEdit, setInlineEdit] = useState<{ snapshot: NoteSelectionSnapshot; stale: boolean } | null>(null);
  // Explicitly accepting an empty proposal may clear this one loaded note.
  // Ordinary empty autosaves still retain the existing backend protection.
  const acceptedEmptyRef = useRef<{ path: string; load: number } | null>(null);
  const pendingAnnotationLocateRef = useRef<{
    path: string;
    from: number;
    to: number;
    heading?: string;
    expectedContent?: string;
  } | null>(
    initialPath && initialAnnotationRange
      ? {
          path: initialPath,
          from: initialAnnotationRange.from,
          to: initialAnnotationRange.to,
        }
      : null,
  );
  const hoverCacheRef = useRef(new Map<string, string>());
  const [linkChoices, setLinkChoices] = useState<Array<{
    path: string; heading?: string; from?: number; to?: number; label: string; expectedContent?: string;
  }> | null>(null);
  const contentRef = useRef(content);
  contentRef.current = content;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  useEffect(() => {
    onActiveNoteChange?.(selected);
  }, [onActiveNoteChange, selected]);
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const noteLoadSequenceRef = useRef(0);
  // Navigation/apply requests can wait for saves or list refreshes before a
  // load starts. Their ordering must not invalidate an in-flight valid save.
  const noteSelectionSequenceRef = useRef(0);
  const noteAppliedSequenceRef = useRef(0);
  const noteListSequenceRef = useRef(0);
  const loadedNotePathRef = useRef<string | null>(null);
  const loadedNoteRef = useRef<{ path: string; content: string; baseSha256: string } | null>(null);
  const notePersistQueueRef = useRef<Promise<boolean>>(Promise.resolve(true));
  const deletingNoteRef = useRef<string | null>(null);
  const restoringVersionRef = useRef(false);
  const versionReadSequenceRef = useRef(0);
  const noteStructureQueueRef = useRef<Promise<void>>(Promise.resolve());
  const noteRenameFlightRef = useRef(false);
  const notePointerDragRef = useRef<{
    pointerId: number;
    sourcePath: string;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);
  const noteListScrollRef = useRef<HTMLDivElement | null>(null);
  const notePointerFrameRef = useRef<number | null>(null);
  const pendingNotePointerRef = useRef<{ sourcePath: string; x: number; y: number } | null>(null);
  const noteDragClickGuardRef = useRef<string | null>(null);
  const noteFolderHoverTimerRef = useRef<number | null>(null);
  const noteFolderHoverTargetRef = useRef<string | null>(null);
  const notesContextOwnerRef = useRef(
    `${isTauri() ? getCurrentWindow().label : 'browser'}:${crypto.randomUUID()}`,
  );

  const flashStatus = useCallback((text: string, ms = 2500) => {
    setStatus(text);
    window.setTimeout(() => setStatus(null), ms);
  }, []);

  const adoptLoadedNote = useCallback((path: string, nextContent: string, baseSha256: string) => {
    conflictPathRef.current = null;
    setConflictPath(null);
    if (loadedNoteRef.current?.path !== path) setEditorDocumentVisit(visit => visit + 1);
    loadedNotePathRef.current = path;
    loadedNoteRef.current = { path, content: nextContent, baseSha256 };
    contentRef.current = nextContent;
    dirtyRef.current = false;
    setNoteLoading(false);
    setContent(nextContent);
    setDirty(false);
    // Loading is the authority transition: update the companion immediately
    // with the selected global note instead of waiting for a typing debounce.
    void setNotesContext(
      notesContextOwnerRef.current,
      activeTabId,
      path,
      nextContent,
      notesRef.current.map((note) => note.path),
    ).catch(() => {});
  }, [activeTabId]);

  const handleEditorChange = useCallback((nextContent: string) => {
    const loaded = loadedNoteRef.current;
    if (!loaded || loaded.path !== selectedRef.current || deletingNoteRef.current === loaded.path) return;
    acceptedEmptyRef.current = null;
    setInlineEdit(current => current ? { ...current, stale: true } : null);
    loadedNoteRef.current = { ...loaded, content: nextContent };
    contentRef.current = nextContent;
    dirtyRef.current = true;
    setContent(nextContent);
    setDirty(true);
  }, []);

  useEffect(() => {
    setInlineEdit(current => current && !current.stale
      && (current.snapshot.documentKey !== selected || preview
        || !editorRef.current?.isSnapshotCurrent(current.snapshot))
      ? { ...current, stale: true } : current);
  }, [selected, content, preview, editorDocumentVisit]);

  const refresh = useCallback(async (options?: { preserveOrder?: boolean }) => {
    const sequence = ++noteListSequenceRef.current;
    hoverCacheRef.current.clear();
    try {
      const r = await listWorkspaceNotes();
      if (sequence !== noteListSequenceRef.current) return notesRef.current;
      // 后端顺序已经持久化；本地合并继续保护拖拽后的乐观顺序，
      // 避免并发刷新短暂覆盖用户刚完成的排列。
      const next = options?.preserveOrder === false
        ? r.notes
        : mergeNotesPreservingOrder(notesRef.current, r.notes);
      notesRef.current = next;
      setNotes(next);
      setFolders(r.folders ?? []);
      setLibraryState('ready');
      return r.notes;
    } catch (err) {
      if (sequence === noteListSequenceRef.current) {
        setLibraryState({ error: err instanceof Error ? err.message : String(err) });
      }
      return [];
    }
  }, []);

  const openLibrary = useCallback(() => {
    setLibraryState('loading');
    void refresh().then((list) => {
      if (!selectedRef.current && list.length > 0) setSelected(list[0].path);
    });
  }, [refresh]);

  useEffect(openLibrary, [openLibrary]);

  useEffect(() => {
    versionReadSequenceRef.current += 1;
    setVersionPreview(null);
    setHistoryOpen(false);
    if (!selected) {
      loadedNotePathRef.current = null;
      loadedNoteRef.current = null;
      contentRef.current = '';
      setContent('');
      setNoteLoading(false);
      return;
    }
    // A server-confirmed rename keeps the loaded document and its edits. It is
    // not a new selection/load, including while autosave actions are queued.
    if (loadedNoteRef.current?.path === selected) return;
    const path = selected;
    const sequence = ++noteLoadSequenceRef.current;
    dirtyRef.current = false;
    setDirty(false);
    loadedNotePathRef.current = null;
    loadedNoteRef.current = null;
    // 首次读取期间保留上一帧正文作为稳定底图，并用遮罩明确“正在载入”。
    // 读取完成前 loadedNoteRef 为空，因此旧正文绝不会被写进新路径。
    setNoteLoading(true);
    readWorkspaceNote(path)
      .then((r) => {
        if (sequence !== noteLoadSequenceRef.current || selectedRef.current !== path) return;
        adoptLoadedNote(path, r.content, r.sha256);
      })
      .catch((err) => {
        if (sequence !== noteLoadSequenceRef.current || selectedRef.current !== path) return;
        loadedNotePathRef.current = null;
        loadedNoteRef.current = null;
        setNoteLoading(false);
        setStatus(`读取失败：${err instanceof Error ? err.message : err}`);
      });
  }, [selected, adoptLoadedNote]);

  const refreshVersions = useCallback(async () => {
    const path = selectedRef.current;
    const sequence = noteLoadSequenceRef.current;
    if (!path) {
      setVersions([]);
      return;
    }
    try {
      const result = await listNoteVersions(path);
      if (selectedRef.current === path && sequence === noteLoadSequenceRef.current) setVersions(result.versions);
    } catch (err) {
      if (selectedRef.current === path && sequence === noteLoadSequenceRef.current) {
        setStatus(`历史读取失败：${err instanceof Error ? err.message : err}`);
      }
    }
  }, []);

  useEffect(() => {
    if (historyOpen) void refreshVersions();
  }, [historyOpen, refreshVersions]);

  const migrateNotePathState = useCallback((
    oldPath: string,
    newPath: string,
    nextNotes: WorkspaceNote[],
  ) => {
    if (oldPath === newPath) return;
    const hoverCached = hoverCacheRef.current.get(oldPath);
    hoverCacheRef.current.delete(oldPath);
    if (hoverCached !== undefined) hoverCacheRef.current.set(newPath, hoverCached);
    if (loadedNotePathRef.current === oldPath) loadedNotePathRef.current = newPath;
    if (loadedNoteRef.current?.path === oldPath) {
      loadedNoteRef.current = { ...loadedNoteRef.current, path: newPath };
    }
    setListRenaming(current => current?.path === oldPath ? { ...current, path: newPath } : current);
    setNoteViewport((current) => (
      current.path === oldPath ? { ...current, path: newPath } : current
    ));
    if (pendingAnnotationLocateRef.current?.path === oldPath) {
      pendingAnnotationLocateRef.current = {
        ...pendingAnnotationLocateRef.current,
        path: newPath,
      };
    }
    if (selectedRef.current === oldPath) {
      selectedRef.current = newPath;
      setSelected(newPath);
      const latestContent = loadedNoteRef.current?.content ?? contentRef.current;
      void setNotesContext(
        notesContextOwnerRef.current,
        activeTabId,
        newPath,
        latestContent,
        nextNotes.map((note) => note.path),
      ).catch(() => {});
    }
  }, [activeTabId]);

  const persistLoadedNoteSnapshot = useCallback((quietSuccess = false): Promise<NoteSaveReceipt> => {
    if (editorRef.current?.hasPendingImages()) {
      flashStatus('图片正在插入，请完成后再保存、切换或关闭笔记', 5000);
      return Promise.resolve({ ok: false });
    }
    const requestedPath = selectedRef.current;
    const requestedLoad = noteLoadSequenceRef.current;
    const loaded = loadedNoteRef.current;
    const snapshot = requestedPath && loaded?.path === requestedPath
      ? { path: requestedPath, content: loaded.content, note: notesRef.current.find(note => note.path === requestedPath) }
      : undefined;
    // Clean-note navigation need not wait for a restore of another document.
    if (!dirtyRef.current) return Promise.resolve({ ok: true, snapshot });
    if (deletingNoteRef.current === requestedPath || conflictPathRef.current === requestedPath) return Promise.resolve({ ok: false });
    const run = notePersistQueueRef.current
      .catch(() => false)
      .then(async () => {
        if (noteLoadSequenceRef.current !== requestedLoad) return { ok: false };
        let persistedPath = '';
        let renamed = false;
        let savedNote = snapshot?.note;
        const result = await persistLatestNote({
          getSnapshot: () => {
            const loaded = loadedNoteRef.current;
            return {
              selectedPath: noteLoadSequenceRef.current === requestedLoad ? selectedRef.current : null,
              loadedPath: (
                loaded
                && loadedNotePathRef.current === loaded.path
              ) ? loaded.path : null,
              content: loaded?.content ?? '',
              dirty: dirtyRef.current && deletingNoteRef.current !== loaded?.path,
            };
          },
          write: async (path, nextContent) => {
            const allowEmpty = !nextContent.trim() && acceptedEmptyRef.current?.path === path
              && acceptedEmptyRef.current.load === requestedLoad;
            const base = loadedNoteRef.current!;
            const saved = await writeWorkspaceNote(path, nextContent, base.baseSha256, allowEmpty);
            if (loadedNoteRef.current?.path === path && noteLoadSequenceRef.current === requestedLoad) {
              loadedNoteRef.current = { ...loadedNoteRef.current, baseSha256: saved.sha256 };
            }
            persistedPath = saved.path;
            if (saved.path !== path) {
              renamed = true;
              migrateNotePathState(path, saved.path, notesRef.current.map(note => (
                note.path === path ? { ...note, path: saved.path } : note
              )));
            }
            return saved.path;
          },
          onWrite: (snapshot) => {
            if (!snapshot.loadedPath) return;
            hoverCacheRef.current.delete(snapshot.loadedPath);
          },
          onStable: () => {
            acceptedEmptyRef.current = null;
            dirtyRef.current = false;
            setDirty(false);
          },
        });

        if (noteLoadSequenceRef.current !== requestedLoad) return { ok: false };
        if (!('reason' in result)) {
          if (result.saved) {
            if (renamed) {
              const nextNotes = await refresh({ preserveOrder: false });
              savedNote = nextNotes.find(note => note.path === persistedPath);
              if (selectedRef.current === persistedPath) void setNotesContext(
                notesContextOwnerRef.current,
                activeTabId,
                persistedPath,
                result.saved.content,
                nextNotes.map((note) => note.path),
              ).catch(() => {});
              if (!quietSuccess) flashStatus('已保存并自动生成标题');
            } else {
              if (!quietSuccess) flashStatus('已保存');
              void refresh({ preserveOrder: true });
            }
          }
          const current = loadedNoteRef.current;
          return { ok: true, snapshot: result.saved ? {
            path: persistedPath || result.saved.loadedPath!,
            content: result.saved.content,
            note: savedNote,
          } : current && current.path === selectedRef.current ? {
            path: current.path, content: current.content,
            note: notesRef.current.find(note => note.path === current.path),
          } : snapshot };
        }
        if (result.reason === 'not-loaded') {
          flashStatus('当前笔记尚未完整载入，已停止离开或导出操作', 4000);
          return { ok: false };
        }
        if (result.reason === 'write-failed') {
          if (result.error instanceof NotesApiError && result.error.code === 'note_revision_conflict') {
            conflictPathRef.current = selectedRef.current;
            setConflictPath(selectedRef.current);
          }
          const message = result.error instanceof Error
            ? result.error.message
            : String(result.error);
          flashStatus(`保存失败：${message}`, 5000);
          return { ok: false };
        }
        flashStatus('正文仍在变化，请停止输入后重试', 4000);
        return { ok: false };
      });
    notePersistQueueRef.current = run.then(receipt => receipt.ok);
    return run;
  }, [activeTabId, flashStatus, refresh, migrateNotePathState]);

  const saveConflictCopy = useCallback(async () => {
    const document = loadedNoteRef.current;
    if (!document || savingConflictCopy) return;
    setSavingConflictCopy(true);
    try {
      const copy = await createWorkspaceNote(`${document.path.replace(/\.md$/iu, '')}（编辑副本）`, document.content);
      const saved = await readWorkspaceNote(copy.path);
      if (loadedNoteRef.current !== document) {
        flashStatus(`已另存 ${copy.path}；此后新增的编辑仍未保存`, 5000);
        return;
      }
      noteSelectionSequenceRef.current += 1;
      noteLoadSequenceRef.current += 1;
      selectedRef.current = copy.path;
      setSelected(copy.path);
      adoptLoadedNote(copy.path, saved.content, saved.sha256);
      await refresh();
      flashStatus('当前编辑已另存副本，原笔记的新版本保持不变', 5000);
    } catch (error) {
      flashStatus(`另存失败：${error instanceof Error ? error.message : String(error)}`, 5000);
    } finally {
      setSavingConflictCopy(false);
    }
  }, [savingConflictCopy, adoptLoadedNote, refresh, flashStatus]);

  // Navigation keeps its boolean gate; outward actions consume the receipt
  // returned by that same save, never the selection after an asynchronous wait.
  const persistLoadedNote = useCallback(async (): Promise<boolean> => (
    await persistLoadedNoteSnapshot()
  ).ok, [persistLoadedNoteSnapshot]);

  const importImagesIntoNote = useCallback(async (path: string, files: NoteImageInput[]) => {
    const visit = noteLoadSequenceRef.current;
    if (selectedRef.current !== path || loadedNoteRef.current?.path !== path) {
      throw new Error('笔记已切换，请在目标笔记重新插入图片');
    }
    // A write already in flight can automatically rename an untitled note.
    // The original save owner resolves that identity before media is stored.
    await notePersistQueueRef.current;
    const currentPath = selectedRef.current;
    if (visit !== noteLoadSequenceRef.current || !currentPath || loadedNoteRef.current?.path !== currentPath) {
      throw new Error('笔记已切换，请在目标笔记重新插入图片');
    }
    return importNoteImages(currentPath, files);
  }, []);

  // All navigation, including delayed creation/import receipts, uses the same
  // save boundary. A later selection or edit wins over an earlier navigation.
  const selectNote = useCallback(
    async (path: string): Promise<boolean> => {
      if (pendingAnnotationLocateRef.current?.path !== path) pendingAnnotationLocateRef.current = null;
      const selection = ++noteSelectionSequenceRef.current;
      if (path === selectedRef.current) {
        setMobilePane('editor');
        return true;
      }
      const visit = noteLoadSequenceRef.current;
      if (!await persistLoadedNote() || visit !== noteLoadSequenceRef.current
        || selection !== noteSelectionSequenceRef.current) return false;
      // Saving may also refresh an auto-generated title. Keep edits made while
      // that list request was pending instead of clearing their dirty state.
      if (dirtyRef.current) {
        flashStatus('正文仍在变化，请停止输入后重试', 4000);
        return false;
      }
      noteLoadSequenceRef.current += 1;
      closeMenu();
      loadedNotePathRef.current = null;
      loadedNoteRef.current = null;
      selectedRef.current = path;
      setNoteLoading(true);
      setConfirmDelete(false);
      setRenaming(false);
      setSelected(path);
      setMobilePane('editor');
      return true;
    },
    [persistLoadedNote, flashStatus, closeMenu],
  );

  const locatePendingNote = useCallback(() => {
    const pending = pendingAnnotationLocateRef.current;
    const loaded = loadedNoteRef.current;
    if (!pending || selectedRef.current !== pending.path || loaded?.path !== pending.path) return;
    if (preview || versionPreview) { setPreview(false); setVersionPreview(null); return; }
    if (!editorRef.current) return;
    pendingAnnotationLocateRef.current = null;
    if (pending.expectedContent !== undefined && pending.expectedContent !== loaded.content) {
      flashStatus('正文已变化，请重新点击标题链接后选择位置。', 5000);
      return;
    }
    if (pending.heading) {
      const ranges = noteHeadingRanges(loaded.content, pending.heading);
      if (!ranges.length) { flashStatus(`未找到标题「${pending.heading}」，已打开当前笔记。`, 5000); return; }
      if (ranges.length > 1) {
        const text = loaded.content.replace(/\r\n?/g, '\n');
        setLinkChoices(ranges.map(range => ({ path: pending.path, ...range, expectedContent: loaded.content,
          label: `${pending.heading} · 第 ${text.slice(0, range.from).split('\n').length} 行` })));
        return;
      }
      editorRef.current.selectRange(ranges[0].from, ranges[0].to);
    } else editorRef.current.selectRange(pending.from, pending.to);
  }, [preview, versionPreview, flashStatus]);

  const openNoteLocation = useCallback((target: { path: string; heading?: string; from?: number; to?: number; expectedContent?: string }) => {
    const pending = { ...target, from: target.from ?? 0, to: target.to ?? target.from ?? 0 };
    pendingAnnotationLocateRef.current = pending;
    void selectNote(target.path).then(ok => {
      if (pendingAnnotationLocateRef.current !== pending) return;
      if (ok) locatePendingNote();
      else pendingAnnotationLocateRef.current = null;
    });
  }, [selectNote, locatePendingNote]);

  const openNoteLink = (href: string) => {
    const target = resolveNoteLink(href, selectedRef.current ?? '', notesRef.current);
    if (target.kind === 'external') return false;
    if (target.kind === 'error') flashStatus(target.message, 5000);
    else if (target.paths.length > 1) setLinkChoices(target.paths.map(path => ({ path, heading: target.heading, label: path })));
    else openNoteLocation({ path: target.paths[0], heading: target.heading });
    return true;
  };

  const syncLoadedNotesContext = useCallback(async (): Promise<boolean> => {
    const path = selectedRef.current;
    const loaded = loadedNoteRef.current;
    if (path && (!loaded || loaded.path !== path)) {
      flashStatus('当前笔记尚未完整载入，已停止发送', 4000);
      return false;
    }
    try {
      await setNotesContext(
        notesContextOwnerRef.current,
        activeTabId,
        path ?? '',
        loaded?.content ?? '',
        notesRef.current.map((note) => note.path),
      );
      return true;
    } catch (error) {
      flashStatus(
        `活动笔记上下文同步失败：${error instanceof Error ? error.message : String(error)}`,
        5000,
      );
      return false;
    }
  }, [activeTabId, flashStatus]);

  useEffect(() => {
    if (!isTauri()) return undefined;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow()
      .onFocusChanged(({ payload: focused }) => {
        // A newly focused note window can receive focus before its initial
        // asynchronous read finishes. Do not replace the active owner or show
        // a false warning until the selected path and loaded snapshot agree.
        if (
          focused
          && (
            !selectedRef.current
            || loadedNoteRef.current?.path === selectedRef.current
          )
        ) {
          void syncLoadedNotesContext();
        }
      })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [syncLoadedNotesContext]);

  const persistAndSyncLoadedNote = useCallback(async (): Promise<boolean> => {
    if (!await persistLoadedNote()) return false;
    return syncLoadedNotesContext();
  }, [persistLoadedNote, syncLoadedNotesContext]);

  useEffect(
    () => setActiveNotesPersistenceGate(persistAndSyncLoadedNote),
    [persistAndSyncLoadedNote],
  );

  // ⌘S 保存
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void persistLoadedNote();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [persistLoadedNote]);

  const createNote = async () => {
    if (creating) return;
    const visit = noteLoadSequenceRef.current;
    const selection = ++noteSelectionSequenceRef.current;
    setCreating(true);
    try {
      if (!await persistLoadedNote()) return;
      setStatus(null);
      const created = await createWorkspaceNote('');
      await refresh();
      if (visit === noteLoadSequenceRef.current && selection === noteSelectionSequenceRef.current
        && await selectNote(created.path)) setPreview(false);
    } catch (err) {
      setStatus(`新建失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCreating(false);
    }
  };

  // 自动保存（1.2s 防抖）——不用手动 ⌘S 也不丢改动
  useEffect(() => {
    if (!dirty || !selected) return;
    const t = window.setTimeout(() => { void persistLoadedNote(); }, 1200);
    return () => window.clearTimeout(t);
  }, [content, dirty, selected, persistLoadedNote]);

  // Idle typing keeps the holder warm. The send path separately awaits the
  // persistence/context gate, so an immediate send can never race this debounce.
  useEffect(() => {
    if (selected && loadedNoteRef.current?.path !== selected) return;
    const t = window.setTimeout(() => {
      void setNotesContext(
        notesContextOwnerRef.current,
        activeTabId,
        selected ?? '',
        loadedNoteRef.current?.content ?? '',
        notes.map((note) => note.path),
      ).catch(() => {});
    }, 300);
    return () => window.clearTimeout(t);
  }, [activeTabId, content, selected, notes]);

  // 退出笔记模式（组件卸载）→ clear，普通对话不再注入文档上下文（对齐云宝 didSet clear）
  useEffect(
    () => () => {
      noteLoadSequenceRef.current += 1;
      noteListSequenceRef.current += 1;
      versionReadSequenceRef.current += 1;
      restoringVersionRef.current = false;
      void clearNotesContext(notesContextOwnerRef.current).catch(() => {});
    },
    [],
  );

  // Keep the active filename available to the companion chat. Providers are
  // instructed to return a ```note block, but the UI still needs a real apply
  // action when a provider occasionally replies with plain Markdown instead.
  useEffect(() => {
    setActiveNotesTarget(selected ?? '');
    return () => setActiveNotesTarget('');
  }, [selected]);

  // Local apply may reveal its target; remote writes only invalidate the
  // matching document. Notifications never overwrite a dirty editor.
  useEffect(() => subscribeNoteChanges(({ path, previousPath, reveal }) => {
    if (!path) return;
    const sameDocument = selectedRef.current === path || selectedRef.current === previousPath;
    const application = ++noteAppliedSequenceRef.current;
    const selection = noteSelectionSequenceRef.current;
    const visit = sameDocument && !dirtyRef.current
      ? ++noteLoadSequenceRef.current : noteLoadSequenceRef.current;
    void (async () => {
      // An acknowledged save updates this document's base revision. Settle it
      // before capturing the read identity; that acknowledgement is not an edit.
      await notePersistQueueRef.current;
      if (visit !== noteLoadSequenceRef.current || application !== noteAppliedSequenceRef.current
        || selection !== noteSelectionSequenceRef.current) return;
      const document = loadedNoteRef.current;
      await refresh();
      if (visit !== noteLoadSequenceRef.current || application !== noteAppliedSequenceRef.current
        || selection !== noteSelectionSequenceRef.current) return;
      if (sameDocument) {
        const result = await readWorkspaceNote(path);
        if (visit !== noteLoadSequenceRef.current || application !== noteAppliedSequenceRef.current
          || selection !== noteSelectionSequenceRef.current) return;
        if (loadedNoteRef.current !== document || dirtyRef.current) {
          if (loadedNoteRef.current?.baseSha256 !== result.sha256) {
            conflictPathRef.current = selectedRef.current;
            setConflictPath(selectedRef.current);
          }
          return;
        }
        if (selectedRef.current !== path) {
          selectedRef.current = path;
          setSelected(path);
        }
        adoptLoadedNote(path, result.content, result.sha256);
        if (historyOpen) void refreshVersions();
      } else if (reveal) {
        await selectNote(path);
      }
    })().catch(error => flashStatus(`笔记更新读取失败：${error instanceof Error ? error.message : String(error)}`, 5000));
  }), [refresh, refreshVersions, historyOpen, adoptLoadedNote, selectNote, flashStatus]);

  // A rename is still the same loaded document. Do not dismiss its menu when
  // autosave updates the path; real navigation closes it before loading.
  useEffect(() => {
    closeMenu();
    setCtxConfirmDel(false);
    setConfirmDelete(false);
  }, [editorDocumentVisit, mobilePane, listCollapsed, chatOpen, activeTabId, closeMenu]);

  useEffect(() => {
    if (!standalone) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void import('@tauri-apps/api/event')
      .then(({ listen }) => listen<{
        path?: string;
        rangeStart?: number;
        rangeEnd?: number;
      }>(
        'yunbao:activate-note',
        (event) => {
          const path = String(event.payload?.path ?? '').trim();
          if (!path) return;
          const rangeStart = event.payload?.rangeStart;
          const rangeEnd = event.payload?.rangeEnd;
          if (Number.isInteger(rangeStart) && Number.isInteger(rangeEnd)) {
            openNoteLocation({
              path,
              from: rangeStart as number,
              to: rangeEnd as number,
            });
          } else void selectNote(path);
        },
      ))
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [selectNote, openNoteLocation, standalone]);

  const commitNotePlacement = useCallback((
    sourcePath: string,
    target:
      | { kind: 'note'; path: string; folder: string; edge: 'before' | 'after' }
      | { kind: 'folder'; folder: string }
      | { kind: 'root'; folder: '' },
  ): Promise<void> => {
    const savedSource = selectedRef.current === sourcePath ? persistLoadedNoteSnapshot() : null;
    const run = Promise.all([
      noteStructureQueueRef.current.catch(() => {}),
      notePersistQueueRef.current.catch(() => false),
    ])
      .then(async () => {
        setNoteStructureBusy(true);
        try {
          const receipt = savedSource ? await savedSource : null;
          if (receipt && (!receipt.ok || !receipt.snapshot)) return;
          const actualPath = receipt?.snapshot?.path ?? sourcePath;
          const folder = target.kind === 'root' ? '' : target.folder;
          const result = await placeWorkspaceNote(
            actualPath,
            folder,
            target.kind === 'note' ? target.path : '',
            target.kind === 'note' ? target.edge : 'after',
          );
          migrateNotePathState(actualPath, result.path, result.notes);
          notesRef.current = result.notes;
          setNotes(result.notes);
          setFolders(result.folders);
          if (folder) setOpenFolders((current) => ({ ...current, [folder]: true }));
          flashStatus(
            result.path === sourcePath
              ? '笔记顺序已更新'
              : folder
                ? `已移动到「${folder}」✓`
                : '已移回根目录 ✓',
          );
        } catch (error) {
          flashStatus(
            `笔记放置失败：${error instanceof Error ? error.message : String(error)}`,
            5000,
          );
          await refresh({ preserveOrder: false });
        } finally {
          setNoteStructureBusy(false);
        }
      });
    noteStructureQueueRef.current = run;
    // A move changes the same path used by autosave. Reserve the existing save
    // queue until its receipt has migrated the loaded document identity.
    notePersistQueueRef.current = run.then(() => true, () => false);
    return run;
  }, [
    flashStatus,
    migrateNotePathState,
    persistLoadedNoteSnapshot,
    refresh,
  ]);

  useEffect(() => {
    const locateAnnotation = (event: Event) => {
      const detail = (event as CustomEvent).detail ?? {};
      const path = String(detail.path || detail.notePath || '').trim();
      if (!path) return;
      const from = Number.isInteger(detail.rangeStart) ? detail.rangeStart : 0;
      const to = Number.isInteger(detail.rangeEnd) ? detail.rangeEnd : from;
      openNoteLocation({ path, from, to });
    };
    window.addEventListener('yunbao:locate-note-annotation', locateAnnotation);
    return () => {
      window.removeEventListener('yunbao:locate-note-annotation', locateAnnotation);
    };
  }, [openNoteLocation]);

  useEffect(() => {
    if (!noteLoading) locatePendingNote();
  }, [content, noteLoading, selected, locatePendingNote]);

  const deleteNoteByPath = useCallback(
    async (path: string) => {
      if (deletingNoteRef.current || restoringVersionRef.current) {
        flashStatus('笔记操作尚未完成，请稍后再删除');
        return;
      }
      deletingNoteRef.current = path;
      noteListSequenceRef.current += 1;
      versionReadSequenceRef.current += 1;
      const deletion = notePersistQueueRef.current.then(async () => {
        await deleteWorkspaceNote(path);
        hoverCacheRef.current.delete(path);
        if (selectedRef.current === path) {
          // Invalidate the deleted draft before any awaited list refresh. Timers
          // and already queued saves can no longer recreate the deleted file.
          noteLoadSequenceRef.current += 1;
          loadedNotePathRef.current = null;
          loadedNoteRef.current = null;
          dirtyRef.current = false;
          setDirty(false);
          const next = notesRef.current.find(note => note.path !== path)?.path ?? null;
          selectedRef.current = next;
          setSelected(next);
        }
        return true;
      });
      notePersistQueueRef.current = deletion.catch(() => false);
      try {
        await deletion;
        await refresh();
        flashStatus('已删除');
      } catch (err) {
        flashStatus(err instanceof Error ? err.message : String(err));
      } finally {
        deletingNoteRef.current = null;
      }
    },
    [refresh, flashStatus],
  );

  const deleteNote = useCallback(async () => {
    const path = selectedRef.current;
    if (!path) return;
    setConfirmDelete(false);
    await deleteNoteByPath(path);
  }, [deleteNoteByPath]);

  const commitRename = useCallback(async () => {
    const path = selectedRef.current;
    const visit = noteLoadSequenceRef.current;
    const title = renameValue.trim();
    if (!path || !title || noteRenameFlightRef.current) return;
    noteRenameFlightRef.current = true;
    try {
      const rename = persistLoadedNoteSnapshot().then(async saved => {
        if (!saved.ok || !saved.snapshot) return false;
        const r = await renameWorkspaceNote(saved.snapshot.path, title);
        migrateNotePathState(saved.snapshot.path, r.path, notesRef.current.map(note => (
          note.path === saved.snapshot!.path ? { ...note, path: r.path } : note
        )));
        if (visit === noteLoadSequenceRef.current) setRenaming(false);
        return true;
      });
      // Autosaves started during rename wait for its path receipt. List refresh
      // must not delay migration of the writable document identity.
      notePersistQueueRef.current = rename.then(Boolean, () => false);
      if (!await rename) return;
      await refresh({ preserveOrder: false });
      flashStatus('已重命名');
    } catch (err) {
      flashStatus(err instanceof Error ? err.message : String(err));
    } finally {
      noteRenameFlightRef.current = false;
    }
  }, [
    renameValue,
    refresh,
    flashStatus,
    migrateNotePathState,
    persistLoadedNoteSnapshot,
  ]);

  // 列表右键「重命名」→ 列表项就地改名
  const commitListRename = useCallback(async () => {
    const info = listRenaming;
    if (!info || noteRenameFlightRef.current) return;
    const title = info.value.trim();
    if (!title || title === info.path.replace(/\.md$/, '')) { setListRenaming(null); return; }
    noteRenameFlightRef.current = true;
    try {
      const savedSource = selectedRef.current === info.path ? persistLoadedNoteSnapshot() : Promise.resolve(null);
      const rename = notePersistQueueRef.current.catch(() => false).then(async () => {
        const saved = await savedSource;
        if (saved && (!saved.ok || !saved.snapshot)) return null;
        const actualPath = saved?.snapshot?.path ?? info.path;
        const r = await renameWorkspaceNote(actualPath, title);
        migrateNotePathState(actualPath, r.path, notesRef.current.map(note => (
          note.path === actualPath ? { ...note, path: r.path } : note
        )));
        return r;
      });
      notePersistQueueRef.current = rename.then(Boolean, () => false);
      const r = await rename;
      if (!r) return;
      await refresh({ preserveOrder: false });
      setListRenaming(current => current?.path === r.path && current.value === info.value ? null : current);
      flashStatus('已重命名');
    } catch (err) {
      flashStatus(err instanceof Error ? err.message : String(err));
    } finally {
      noteRenameFlightRef.current = false;
    }
  }, [
    listRenaming,
    refresh,
    flashStatus,
    migrateNotePathState,
    persistLoadedNoteSnapshot,
  ]);

  // 顶栏「添加到知识库」：dirty 先落盘，再单篇发送 Obsidian 收集箱
  const sendToObsidian = useCallback(async () => {
    if (!selectedRef.current || obsSendingRef.current) return;
    obsSendingRef.current = true;
    setObsSending(true);
    let sourcePath = selectedRef.current;
    try {
      const saved = await persistLoadedNoteSnapshot();
      if (!saved.ok || !saved.snapshot) return;
      sourcePath = saved.snapshot.path;
      await sendNoteToObsidian(saved.snapshot.path);
      flashStatus(`${sourcePath}：已添加到知识库 ✓`, 4000);
    } catch (err) {
      flashStatus(`${sourcePath}：${err instanceof Error ? err.message : String(err)}`, 5000);
    } finally {
      obsSendingRef.current = false;
      setObsSending(false);
    }
  }, [flashStatus, persistLoadedNoteSnapshot]);

  const exportMd = useCallback(async () => {
    if (!selectedRef.current) return;
    setMenu(null);
    const saved = await persistLoadedNoteSnapshot();
    if (!saved.ok || !saved.snapshot) return;
    try {
      await exportNoteMarkdown(saved.snapshot.path);
      flashStatus('已导出到「下载」✓', 4000);
    } catch (err) {
      flashStatus(err instanceof Error ? err.message : String(err));
    }
  }, [flashStatus, persistLoadedNoteSnapshot]);

  // #74（Image#141）：笔记生成网页→博物馆（复用 #52 artifact 异步管线，后端自动回写博物馆）
  const [webGenBusy, setWebGenBusy] = useState(false);
  const webGenFlightRef = useRef(false);
  const generateWebpage = useCallback(async () => {
    if (!selectedRef.current || webGenFlightRef.current) return;
    webGenFlightRef.current = true;
    setWebGenBusy(true);
    setMenu(null);
    let sourcePath = selectedRef.current;
    try {
      const saved = await persistLoadedNoteSnapshot();
      if (!saved.ok || !saved.snapshot) return;
      sourcePath = saved.snapshot.path;
      flashStatus(`${sourcePath}：正在生成网页…`, 60000);
      await generateArtifact(saved.snapshot.content, saved.snapshot.path.replace(/\.md$/, ''), 'elegant-light', 'note');
      flashStatus(`${sourcePath}：已生成网页，博物馆可见 ✓`, 5000);
    } catch (err) {
      flashStatus(`${sourcePath}：${err instanceof Error ? err.message : String(err)}`, 5000);
    } finally {
      webGenFlightRef.current = false;
      setWebGenBusy(false);
    }
  }, [flashStatus, persistLoadedNoteSnapshot]);

  // #74（Image#141）：引用到对话——笔记作为附件 chip 注入主对话输入框（走桌宠拖文件同一通道）
  const referenceToChat = useCallback(async () => {
    if (!selectedRef.current) return;
    setMenu(null);
    const saved = await persistLoadedNoteSnapshot();
    if (!saved.ok || !saved.snapshot) return;
    const activeNote = saved.snapshot.note;
    if (!activeNote?.abs_path) {
      flashStatus('未取到笔记路径，请刷新后重试', 4000);
      return;
    }
    if (!onReferenceToMain) {
      flashStatus('独立笔记窗口不能投递到另一个窗口，请在主窗口引用', 4000);
      return;
    }
    await onReferenceToMain({
      id: `note-${Date.now()}`,
      name: activeNote.name || activeNote.path.split('/').pop() || '整篇笔记',
      path: activeNote.abs_path,
      content: saved.snapshot.content,
    });
    flashStatus('请选择要接收整篇笔记的任务对话', 3000);
  }, [flashStatus, onReferenceToMain, persistLoadedNoteSnapshot]);

  const createExpertFromSelection = async () => {
    const selection = editorRef.current?.getSelection();
    const activeNote = notes.find(note => note.path === selectedRef.current);
    closeMenu();
    if (preview || !selection?.text.trim() || !activeNote?.abs_path) {
      flashStatus('先在编辑正文中选中要提炼的段落', 3500);
      return;
    }
    if (selection.text.length > 12_000) {
      flashStatus('选文超过 12,000 字符，请缩小范围；尚未投递或生成。', 4000);
      return;
    }
    const material: ExpertNoteSelection = { kind: 'note_selection', id: crypto.randomUUID(),
      name: activeNote.name, path: activeNote.abs_path, content: selection.text,
      from: selection.from, to: selection.to, captured_at: new Date().toISOString() };
    if (!await persistLoadedNote()) return;
    onCreateExpertFromSelection?.(material);
  };

  const exitNotesMode = useCallback(async () => {
    onExit?.();
  }, [onExit]);

  // #74 分类+导入：新建文件夹 / 移动笔记 / 外部 .md 导入（读文本上传，重名后端加序号）
  const commitNewFolder = useCallback(async () => {
    const name = (newFolderInput ?? '').trim();
    setNewFolderInput(null);
    if (!name) return;
    try {
      await createNoteFolder(name);
      setOpenFolders((prev) => ({ ...prev, [name]: true }));
      await refresh();
      flashStatus('已创建文件夹 ✓');
    } catch (err) {
      flashStatus(err instanceof Error ? err.message : String(err), 4000);
    }
  }, [newFolderInput, refresh, flashStatus]);

  const moveNoteTo = useCallback(
    async (path: string, folder: string) => {
      setMenu(null);
      setCtxMoveOpen(false);
      await commitNotePlacement(
        path,
        folder ? { kind: 'folder', folder } : { kind: 'root', folder: '' },
      );
    },
    [commitNotePlacement],
  );

  const importTextDocuments = useCallback(
    async (files: File[]) => {
      const visit = noteLoadSequenceRef.current;
      const selection = ++noteSelectionSequenceRef.current;
      if (!await persistLoadedNote()) return;
      const documents = files.filter((file) => (
        /\.(?:md|markdown|txt)$/i.test(file.name)
        || file.type === 'text/markdown'
        || file.type === 'text/plain'
      ));
      if (!documents.length) {
        flashStatus('可拖入 Markdown 或纯文本；Word/PDF 暂不支持直接编辑', 4000);
        return;
      }
      let lastPath = '';
      let imported = 0;
      const failures: string[] = [];
      for (const file of documents) {
        try {
          const text = await file.text();
          const markdownName = file.name.replace(/\.(?:markdown|txt)$/i, '.md');
          const r = await importNoteMarkdown(markdownName, text);
          lastPath = r.path;
          imported += 1;
        } catch (err) {
          failures.push(`${file.name}：${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (lastPath) {
        await refresh();
        if (visit === noteLoadSequenceRef.current && selection === noteSelectionSequenceRef.current
          && !await selectNote(lastPath)) return;
      }
      flashStatus(failures.length
        ? `已导入 ${imported} 篇；${failures.length} 篇失败：${failures.join('；')}`
        : `已导入 ${imported} 篇 ✓`, failures.length ? 5000 : 4000);
    },
    [refresh, flashStatus, persistLoadedNote, selectNote],
  );

  const importNativeTextPaths = useCallback(
    async (paths: string[]) => {
      const visit = noteLoadSequenceRef.current;
      const selection = ++noteSelectionSequenceRef.current;
      if (!await persistLoadedNote()) return;
      try {
        const result = await importDroppedNotePaths(paths);
        const lastPath = result.notes.at(-1)?.path ?? '';
        if (lastPath) {
          await refresh();
          if (visit === noteLoadSequenceRef.current && selection === noteSelectionSequenceRef.current
            && !await selectNote(lastPath)) return;
        }
        flashStatus(`已导入 ${result.notes.length} 篇笔记`, 4000);
      } catch (error) {
        flashStatus(
          `导入失败：${error instanceof Error ? error.message : String(error)}`,
          5000,
        );
      }
    },
    [flashStatus, persistLoadedNote, refresh, selectNote],
  );

  const insertNativePathsIntoEditor = useCallback(
    async (paths: string[], point?: { x: number; y: number }) => {
      const path = selectedRef.current;
      const visit = noteLoadSequenceRef.current;
      if (!path || loadedNoteRef.current?.path !== path) return;
      const textPaths = paths.filter((path) => /\.(?:md|markdown|txt)$/i.test(path));
      const imagePaths = paths.filter(isNoteImagePath);
      if (imagePaths.length) void editorRef.current?.insertImages(imagePaths.map(path => ({ path })), point);
      const attachmentPaths = paths.filter(path => !textPaths.includes(path) && !imagePaths.includes(path));
      let insertedCount = 0;
      if (textPaths.length > 0) {
        try {
          const { documents } = await readDroppedNotePaths(textPaths);
          if (visit !== noteLoadSequenceRef.current || selectedRef.current !== path || loadedNoteRef.current?.path !== path) {
            flashStatus('笔记已切换，未插入拖入内容，请在目标笔记重新拖入。', 5000);
            return;
          }
          const appended = documents
            .map((document) => document.content.trim())
            .filter(Boolean)
            .join('\n\n');
          if (appended) {
            const current = contentRef.current;
            handleEditorChange(
              `${current.trimEnd()}${current.trim() ? '\n\n' : ''}${appended}`,
            );
            insertedCount = documents.length;
          }
        } catch (error) {
          flashStatus(
            `插入失败：${error instanceof Error ? error.message : String(error)}`,
            5000,
          );
          return;
        }
      }
      if (attachmentPaths.length > 0) {
        dispatchComposerFilePaths(activeTabId, attachmentPaths);
        setChatOpen(true);
        setMobilePane('chat');
      }
      if (insertedCount > 0 && attachmentPaths.length > 0) {
        flashStatus(
          `已插入 ${insertedCount} 篇文本，并附加 ${attachmentPaths.length} 个文件`,
          4000,
        );
      } else if (insertedCount > 0) {
        flashStatus(`已插入 ${insertedCount} 篇文本到笔记末尾`, 4000);
      } else if (attachmentPaths.length > 0) {
        flashStatus(`已把 ${attachmentPaths.length} 个文件放入陪写输入框`, 4000);
      }
    },
    [activeTabId, flashStatus, handleEditorChange],
  );

  const insertWebFilesIntoEditor = async (files: File[], point?: { x: number; y: number }) => {
    const path = selectedRef.current;
    const visit = noteLoadSequenceRef.current;
    const targetRunId = activeTabId;
    if (!path || loadedNoteRef.current?.path !== path) return;
    try {
      const images = files.filter(isNoteImageFile);
      if (images.length) void editorRef.current?.insertImages(images, point);
      files = files.filter(file => !images.includes(file));
      if (!files.length) return;
      // Read the batch before applying it, preserving drop order even when
      // FileReader callbacks complete out of order. Nothing writes on failure.
      const results = await Promise.all(files.map(file => {
        const kind = /\.(md|markdown|txt)$/i.test(file.name) || file.type.startsWith('text/') ? 'text' : 'file';
        if (kind === 'file') return Promise.resolve({ kind, name: file.name, content: '' });
        return new Promise<{ kind: string; name: string; content: string }>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve({ kind, name: file.name, content: String(reader.result ?? '') });
          reader.onerror = () => reject(reader.error ?? new Error(`无法读取 ${file.name}`));
          reader.onabort = () => reject(new Error(`已取消读取 ${file.name}`));
          reader.readAsText(file);
        });
      }));
      if (!notesRootRef.current?.isConnected) return;
      if (visit !== noteLoadSequenceRef.current || selectedRef.current !== path || loadedNoteRef.current?.path !== path) {
        flashStatus('笔记已切换，未插入拖入内容，请在目标笔记重新拖入。', 5000);
        return;
      }
      const text = results.filter(item => item.kind === 'text' && item.content.trim()).map(item => item.content).join('\n\n');
      if (text) {
        const current = contentRef.current;
        handleEditorChange(`${current.trimEnd()}${current.trim() ? '\n\n' : ''}${text}`);
      }
      const paths = results.filter(item => item.kind === 'file').map(item => item.name);
      const attachedFiles = paths.length > 0 && dispatchComposerFilePaths(targetRunId, paths);
      if (attachedFiles) {
        setChatOpen(true);
        setMobilePane('chat');
      }
      flashStatus(text
        ? attachedFiles ? '已插入文本到笔记末尾，并附到原陪写会话' : '已插入文本到笔记末尾'
        : attachedFiles ? '已作为附件放进陪写输入框' : '没有可插入的文本或可接收附件的陪写会话', 4000);
    } catch (error) {
      if (notesRootRef.current?.isConnected && visit === noteLoadSequenceRef.current) {
        flashStatus(`插入失败：${error instanceof Error ? error.message : String(error)}`, 5000);
      }
    }
  };

  useEffect(() => {
    const handleNativeFileDrop = (event: Event) => {
      const detail = (event as CustomEvent<NativeFileDropDetail>).detail;
      const zones = [
        noteListScrollRef.current
          ? {
              id: 'notes-list' as const,
              rect: noteListScrollRef.current.getBoundingClientRect(),
            }
          : null,
        noteEditorDropRef.current
          ? {
              id: 'notes-editor' as const,
              rect: noteEditorDropRef.current.getBoundingClientRect(),
            }
          : null,
      ].filter((zone): zone is NonNullable<typeof zone> => zone !== null);
      const zone = nativeDropZoneAtPoint(detail, zones);
      setNativeDropZone(zone);
      if (detail.type !== 'drop' || !zone) return;
      setNativeDropZone(null);
      if (zone === 'notes-list') {
        void importNativeTextPaths(detail.paths);
      } else {
        void insertNativePathsIntoEditor(detail.paths, detail.position);
      }
    };
    window.addEventListener(NATIVE_FILE_DROP_EVENT, handleNativeFileDrop);
    return () => {
      window.removeEventListener(NATIVE_FILE_DROP_EVENT, handleNativeFileDrop);
    };
  }, [importNativeTextPaths, insertNativePathsIntoEditor]);

  const revealInFinder = useCallback(
    async (path: string) => {
      setMenu(null);
      try {
        await revealNoteInFinder(path);
      } catch (err) {
        flashStatus(err instanceof Error ? err.message : String(err));
      }
    },
    [flashStatus],
  );

  // 版本历史：点版本 → 主区只读预览；恢复前当前内容后端会 force 保底
  const openVersion = useCallback(async (v: NoteVersion, index: number) => {
    const path = selectedRef.current;
    if (!path) return;
    const sequence = ++versionReadSequenceRef.current;
    try {
      const r = await readNoteVersion(path, v.id);
      if (sequence !== versionReadSequenceRef.current || selectedRef.current !== path) return;
      if (editorRef.current?.hasPendingImages()) {
        flashStatus('图片正在插入，请稍候再查看历史版本', 5000);
        return;
      }
      setVersionPreview({ path, id: v.id, content: r.content, index });
      setHistoryOpen(false);
    } catch (err) {
      if (sequence !== versionReadSequenceRef.current || selectedRef.current !== path) return;
      flashStatus(err instanceof Error ? err.message : String(err));
    }
  }, [flashStatus]);

  const restoreVersion = useCallback(async () => {
    const path = selectedRef.current;
    const vp = versionPreview;
    if (!path || !vp || vp.path !== path || restoringVersionRef.current || deletingNoteRef.current) return;
    restoringVersionRef.current = true;
    setRestoringVersion(true);
    try {
      if (!await persistLoadedNote()) return;
      if (selectedRef.current !== path) return;
      const loaded = loadedNoteRef.current;
      const restore = notePersistQueueRef.current.then(async () => {
        if (!loaded) return false;
        const restored = await restoreNoteVersion(path, vp.id, loaded.baseSha256);
        if (loadedNoteRef.current?.path === path && loadedNoteRef.current.baseSha256 === loaded.baseSha256) {
          loadedNoteRef.current = { ...loadedNoteRef.current, baseSha256: restored.sha256 };
        }
        hoverCacheRef.current.delete(path);
        const current = loadedNoteRef.current;
        if (restoringVersionRef.current && selectedRef.current === path && current?.path === path
          && (current === loaded || (!dirtyRef.current && current.content === loaded?.content))) {
          // The restore receipt owns both content and revision; a follow-up
          // read could fail or observe somebody else's later replacement.
          adoptLoadedNote(path, restored.content, restored.sha256);
          setVersionPreview(currentPreview => currentPreview === vp ? null : currentPreview);
          flashStatus('已恢复到该版本');
          await refreshVersions();
        }
        return true;
      });
      // New edits wait until restoration finishes, then save their latest content.
      notePersistQueueRef.current = restore.catch(() => false);
      await restore;
      void refresh();
    } catch (err) {
      if (err instanceof NotesApiError && err.code === 'note_revision_conflict') {
        conflictPathRef.current = path;
        setConflictPath(path);
      }
      flashStatus(`恢复 ${path} 失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      restoringVersionRef.current = false;
      setRestoringVersion(false);
    }
  }, [
    versionPreview,
    refreshVersions,
    refresh,
    flashStatus,
    adoptLoadedNote,
    persistLoadedNote,
  ]);

  // 悬停 0.45s 预览卡（内容懒加载 + 会话级缓存，refresh 时失效）
  const cancelHover = useCallback(() => {
    hoverSequenceRef.current += 1;
    if (hoverTimerRef.current) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverCard(null);
  }, []);

  const scheduleHover = useCallback(
    (path: string, el: HTMLElement, delayMs = 500) => {
      cancelHover();
      const sequence = hoverSequenceRef.current;
      const rect = el.getBoundingClientRect();
      // 停留 0.5s 再弹简介，避免划过时狂闪（对齐云宝 dwell 500ms）
      hoverTimerRef.current = window.setTimeout(async () => {
        let text = hoverCacheRef.current.get(path);
        if (text === undefined) {
          try {
            text = stripMdPreview((await readWorkspaceNote(path)).content);
          } catch {
            text = '';
          }
          hoverCacheRef.current.set(path, text);
        }
        // The note may have been left while the asynchronous read was in
        // flight. Never resurrect a stale preview over the editor or menus.
        if (sequence !== hoverSequenceRef.current) return;
        setHoverCard({
          path,
          top: Math.max(8, Math.min(rect.top, window.innerHeight - 280)),
          left: Math.max(54, Math.min(rect.right + 10, window.innerWidth - 292)),
          title: notesRef.current.find((note) => note.path === path)?.name ?? path.replace(/\.md$/, ''),
          content: text,
        });
      }, delayMs);
    },
    [cancelHover],
  );

  const resolveNoteDropTarget = useCallback((
    clientX: number,
    clientY: number,
    sourcePath: string,
  ):
    | { kind: 'note'; path: string; folder: string; edge: 'before' | 'after' }
    | { kind: 'folder'; folder: string }
    | { kind: 'root'; folder: '' }
    | null => {
    const hit = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
    const target = hit?.closest<HTMLElement>(
      '[data-note-drop-path],[data-note-drop-folder],[data-note-drop-root]',
    );
    if (!target) return null;
    const path = target.dataset.noteDropPath;
    if (path) {
      if (path === sourcePath) return null;
      const bounds = target.getBoundingClientRect();
      return {
        kind: 'note',
        path,
        folder: target.dataset.noteFolder ?? '',
        edge: clientY < bounds.top + bounds.height / 2 ? 'before' : 'after',
      };
    }
    const folder = target.dataset.noteDropFolder;
    if (folder !== undefined) return { kind: 'folder', folder };
    return { kind: 'root', folder: '' };
  }, []);

  const beginNotePointerDrag = useCallback((
    event: ReactPointerEvent<HTMLButtonElement>,
    sourcePath: string,
  ) => {
    if (event.button !== 0 || noteStructureBusy) return;
    notePointerDragRef.current = {
      pointerId: event.pointerId,
      sourcePath,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }, [noteStructureBusy]);

  useEffect(() => {
    const clearFolderHover = () => {
      noteFolderHoverTargetRef.current = null;
      if (noteFolderHoverTimerRef.current !== null) {
        window.clearTimeout(noteFolderHoverTimerRef.current);
        noteFolderHoverTimerRef.current = null;
      }
    };
    const finish = (
      pointerId: number,
      clientX: number,
      clientY: number,
      cancelled: boolean,
    ) => {
      const drag = notePointerDragRef.current;
      if (!drag || pointerId !== drag.pointerId) return;
      notePointerDragRef.current = null;
      clearFolderHover();
      pendingNotePointerRef.current = null;
      if (notePointerFrameRef.current !== null) {
        window.cancelAnimationFrame(notePointerFrameRef.current);
        notePointerFrameRef.current = null;
      }
      setNoteDrag(null);
      const target = cancelled
        ? null
        : resolveNoteDropTarget(clientX, clientY, drag.sourcePath);
      setNoteDropTarget(null);
      if (!drag.active) return;
      noteDragClickGuardRef.current = drag.sourcePath;
      window.setTimeout(() => {
        if (noteDragClickGuardRef.current === drag.sourcePath) {
          noteDragClickGuardRef.current = null;
        }
      }, 0);
      if (target) void commitNotePlacement(drag.sourcePath, target);
    };
    const move = (event: PointerEvent) => {
      const drag = notePointerDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (!drag.active) {
        const distance = Math.hypot(
          event.clientX - drag.startX,
          event.clientY - drag.startY,
        );
        if (distance < 7) return;
        drag.active = true;
        cancelHover();
      }
      event.preventDefault();
      pendingNotePointerRef.current = {
        sourcePath: drag.sourcePath,
        x: event.clientX,
        y: event.clientY,
      };
      if (notePointerFrameRef.current === null) {
        notePointerFrameRef.current = window.requestAnimationFrame(() => {
          setNoteDrag(pendingNotePointerRef.current);
          notePointerFrameRef.current = null;
        });
      }
      const scrollContainer = noteListScrollRef.current;
      const scrollBounds = scrollContainer?.getBoundingClientRect();
      if (scrollContainer && scrollBounds) {
        const edgeZone = 44;
        const topDistance = event.clientY - scrollBounds.top;
        const bottomDistance = scrollBounds.bottom - event.clientY;
        if (topDistance >= 0 && topDistance < edgeZone) {
          scrollContainer.scrollTop -= Math.ceil((edgeZone - topDistance) / 4);
        } else if (bottomDistance >= 0 && bottomDistance < edgeZone) {
          scrollContainer.scrollTop += Math.ceil((edgeZone - bottomDistance) / 4);
        }
      }
      const target = resolveNoteDropTarget(
        event.clientX,
        event.clientY,
        drag.sourcePath,
      );
      setNoteDropTarget(target);
      const hoverFolder = target?.kind === 'folder' ? target.folder : null;
      if (hoverFolder === noteFolderHoverTargetRef.current) return;
      clearFolderHover();
      if (hoverFolder) {
        noteFolderHoverTargetRef.current = hoverFolder;
        noteFolderHoverTimerRef.current = window.setTimeout(() => {
          setOpenFolders((current) => ({ ...current, [hoverFolder]: true }));
          noteFolderHoverTimerRef.current = null;
        }, 520);
      }
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !notePointerDragRef.current) return;
      const drag = notePointerDragRef.current;
      finish(drag.pointerId, drag.startX, drag.startY, true);
    };
    const pointerUp = (event: PointerEvent) => {
      finish(event.pointerId, event.clientX, event.clientY, false);
    };
    const pointerCancel = (event: PointerEvent) => {
      finish(event.pointerId, event.clientX, event.clientY, true);
    };
    const windowBlur = () => {
      const drag = notePointerDragRef.current;
      if (!drag) return;
      finish(drag.pointerId, drag.startX, drag.startY, true);
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', pointerUp);
    window.addEventListener('pointercancel', pointerCancel);
    window.addEventListener('blur', windowBlur);
    window.addEventListener('keydown', keydown);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', pointerUp);
      window.removeEventListener('pointercancel', pointerCancel);
      window.removeEventListener('blur', windowBlur);
      window.removeEventListener('keydown', keydown);
      clearFolderHover();
    };
  }, [
    cancelHover,
    commitNotePlacement,
    resolveNoteDropTarget,
  ]);

  useEffect(() => () => {
    if (noteFolderHoverTimerRef.current !== null) {
      window.clearTimeout(noteFolderHoverTimerRef.current);
    }
    if (notePointerFrameRef.current !== null) {
      window.cancelAnimationFrame(notePointerFrameRef.current);
    }
  }, []);

  const startWindowDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || event.defaultPrevented) return;
    const target = event.target as Element | null;
    if (target?.closest('button, a, input, textarea, select, [role="button"], [data-no-window-drag]')) return;
    // WebView otherwise begins a text selection before the native window drag
    // wins, which caused the blue "selected title" artefact in the note page.
    event.preventDefault();
    if (isTauri()) {
      void getCurrentWindow().startDragging().catch(() => {});
    }
  };

  const collapseNoteList = useCallback(() => {
    if (listClosing || listCollapsed || !selected) return;
    setListClosing(true);
  }, [listClosing, listCollapsed, selected]);

  // Follow the actual width transition. Reduced motion and hidden panes
  // finish immediately, without a second timer or a trailing rail.
  useLayoutEffect(() => {
    if (!listClosing) return;
    let active = true;
    const finish = () => {
      if (!active) return;
      setListCollapsed(true);
      setListClosing(false);
    };
    const resize = listPanelRef.current?.getAnimations().find(
      animation => 'transitionProperty' in animation && animation.transitionProperty === 'width',
    );
    if (resize) void resize.finished.then(finish, finish);
    else finish();
    return () => { active = false; };
  }, [listClosing]);

  const expandNoteList = useCallback(() => {
    setListClosing(false);
    setListCollapsed(false);
  }, []);

  // The compact list is reached through the selected document's header. If
  // that document disappears, restore the original list and its create entry.
  useEffect(() => {
    if (!selected && (listCollapsed || listClosing)) expandNoteList();
  }, [selected, listCollapsed, listClosing, expandNoteList]);

  const beginNoteListResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (listClosing || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    setListDragging(true);
    noteListDragRef.current = { startX: event.clientX, startW: noteListWidth, currentW: noteListWidth };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const resizeNoteList = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = noteListDragRef.current;
    if (!drag) return;
    const next = drag.startW + event.clientX - drag.startX;
    // 拖拽过程中始终保留连续反馈；松手后才判断是否收起，避免越过阈值时瞬间消失。
    const currentW = Math.min(NOTE_LIST_MAX_WIDTH, Math.max(0, next));
    drag.currentW = currentW;
    setNoteListWidth(Math.max(NOTE_LIST_DRAG_FLOOR_PX, currentW));
  };

  const endNoteListResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = noteListDragRef.current;
    if (!drag || !event.isPrimary) return;
    const finalWidth = drag.currentW;
    noteListDragRef.current = null;
    setListDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (event.type === 'pointercancel' || finalWidth <= NOTE_LIST_COLLAPSE_THRESHOLD_PX) {
      setNoteListWidth(drag.startW);
      if (event.type !== 'pointercancel') collapseNoteList();
      return;
    }
    setNoteListWidth(Math.min(NOTE_LIST_MAX_WIDTH, Math.max(NOTE_LIST_COLLAPSE_THRESHOLD_PX, finalWidth)));
  };

  const companionOpenButton = chatPane ? (
    <IconButton
      size="md"
      label="打开云宝陪写"
      title="打开云宝陪写"
      aria-expanded={chatOpen && mobilePane === 'chat'}
      className={`notes-editor-nav${chatOpen ? ' notes-mobile-only' : ''}`}
      onClick={() => {
        setChatOpen(true);
        setMobilePane('chat');
      }}
    >
      <YunbaoIcon name="chat" />
    </IconButton>
  ) : null;

  return (
    <div
      ref={notesRootRef}
      data-surface-contract="notes"
      data-notes-window-mode={standalone ? 'standalone' : 'embedded'}
      data-mobile-pane={chatOpen && mobilePane === 'chat' ? 'chat' : selected ? mobilePane : 'list'}
      className="notes-mode-shell"
    >
      {/* 左：完整列表；收起后不再保留一条结构侧栏。 */}
      {!listCollapsed && (
      <>
      <div
        ref={listPanelRef}
        style={{ '--g2-notes-list-width': `${noteListWidth}px` } as CSSProperties}
        className={`notes-sidebar-shell${listClosing ? ' is-closing' : ''}${listDragging ? ' is-dragging' : ''}`}
      >
        <WindowChrome
          data-notes-chrome-owner="list"
          onPointerDown={startWindowDrag}
          className="notes-sidebar-header"
        >
          <div className="notes-sidebar-header__main">
            {!selected && companionOpenButton}
            {onExit && !standalone && (
              <IconButton
                size="md"
                label="返回对话"
                onClick={() => { void exitNotesMode(); }}
                title="返回对话"
                className="notes-sidebar-header__back"
              >
                <YunbaoIcon name="arrow_back" />
              </IconButton>
            )}
            <div className="notes-sidebar-header__title">
              <YunbaoIcon name="edit_note" className="notes-sidebar-header__icon" />
              <span className="notes-sidebar-header__label">笔记</span>
            </div>
          </div>
          {/* 与参考顶栏一致：标题独立，目录操作收进明确的“更多”入口。 */}
          <div className="notes-sidebar-header__actions">
            <div className="g2-notes-menu-host">
            <IconButton
              size="md"
              label="笔记菜单"
              aria-haspopup="menu"
              aria-expanded={menu?.kind === 'library'}
              onClick={(event) => {
                cancelHover();
                toggleMenu('library', event.currentTarget);
              }}
              title="笔记菜单"
            >
              <YunbaoIcon name="more_horiz" />
            </IconButton>
              {menu?.kind === 'library' && (
                <NotesActionMenu anchor={menu.anchor} onClose={closeMenu}>
                  <G2MenuItem
                    onClick={() => {
                      closeMenu();
                      setNewFolderInput('');
                    }}
                  >
                    <YunbaoIcon name="create_new_folder" className="g2-notes-menu-icon" />
                    新建文件夹
                  </G2MenuItem>
                  <G2MenuItem
                    onClick={() => {
                      closeMenu();
                      importInputRef.current?.click();
                    }}
                  >
                    <YunbaoIcon name="upload" className="g2-notes-menu-icon" />
                    导入 Markdown…
                  </G2MenuItem>
                  <G2MenuSeparator />
                  <G2MenuItem
                    onClick={() => {
                      closeMenu();
                      void revealInFinder('');
                    }}
                  >
                    <YunbaoIcon name="folder_open" className="g2-notes-menu-icon" />
                    在访达中打开笔记库
                  </G2MenuItem>
                  <G2MenuItem
                    onClick={() => {
                      closeMenu();
                      void refresh();
                    }}
                  >
                    <YunbaoIcon name="refresh" className="g2-notes-menu-icon" />
                    刷新
                  </G2MenuItem>
                </NotesActionMenu>
              )}
            </div>
            <IconButton
              size="md"
              label="新建笔记"
              disabled={creating}
              onClick={() => void createNote()}
              className="notes-sidebar-header__new"
              title="新建笔记"
            >
              <YunbaoIcon name="file_plus" />
            </IconButton>
            <IconButton
              size="md"
              label="收起笔记列表"
              disabled={!selected}
              aria-expanded="true"
              onClick={collapseNoteList}
              title="收起笔记列表"
              className="notes-sidebar-header__collapse"
            >
              <YunbaoIcon name="panel_left_close" />
            </IconButton>
          </div>
        </WindowChrome>
        <div
          ref={noteListScrollRef}
          data-native-drop-zone="notes-list"
          data-note-drop-root=""
          className={`notes-tree${
            nativeDropZone === 'notes-list'
              ? ' is-native-drop-active'
              : ''
          }`}
          onScroll={cancelHover}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            void importTextDocuments(Array.from(e.dataTransfer.files));
          }}
        >
          {/* #74：隐藏导入入口 + 新建文件夹 inline 输入 */}
          <input
            data-input-owner="notes-import-file-picker"
            ref={importInputRef}
            type="file"
            accept=".md,.markdown,.txt,text/markdown,text/plain"
            multiple
            className="notes-import-input"
            onChange={(e) => {
              void importTextDocuments(Array.from(e.target.files ?? []));
              e.target.value = '';
            }}
          />
          {newFolderInput !== null && (
            <Input
              autoFocus
              value={newFolderInput}
              placeholder="文件夹名…"
              onChange={(e) => setNewFolderInput(e.target.value)}
              onBlur={() => void commitNewFolder()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  if (isImeEnter(e.nativeEvent)) return;
                  e.preventDefault();
                  void commitNewFolder();
                } else if (e.key === 'Escape') {
                  setNewFolderInput(null);
                }
              }}
              size="sm"
              className="g2-notes-new-folder-input"
            />
          )}
          {typeof libraryState === 'object' && selected && (
            <div className="notes-library-error" role="alert">
              {libraryState.error}
              <Button variant="ghost" size="sm" onClick={openLibrary}>重新读取笔记</Button>
            </div>
          )}
          {notes.length === 0 && folders.length === 0 ? libraryState === 'ready' && (
            <p className="notes-tree__empty">
              拖入 Markdown 或文本文件即可导入。
            </p>
          ) : (
            (() => {
              const renderNote = (n: WorkspaceNote, nested = false) =>
                listRenaming?.path === n.path ? (
                  <Input
                    key={n.path}
                    autoFocus
                    value={listRenaming.value}
                    onChange={(e) => setListRenaming({ path: n.path, value: e.target.value })}
                    onBlur={() => void commitListRename()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        if (isImeEnter(e.nativeEvent)) return; // IME 确认候选词的 Enter 不提交
                        e.preventDefault();
                        void commitListRename();
                      } else if (e.key === 'Escape') {
                        setListRenaming(null);
                      }
                    }}
                    size="sm"
                    className={`notes-tree__rename ${nested ? 'is-nested' : ''}`}
                  />
                ) : (
                  <button
                    key={n.path}
                    type="button"
                    data-note-drop-path={n.path}
                    data-note-folder={n.folder}
                    onPointerDown={(event) => beginNotePointerDrag(event, n.path)}
                    onClick={() => {
                      if (noteDragClickGuardRef.current === n.path) return;
                      void selectNote(n.path);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      cancelHover();
                      setCtxConfirmDel(false);
                      setCtxMoveOpen(false);
                      setMenu({ kind: 'context', anchor: e.currentTarget, x: e.clientX, y: e.clientY, path: n.path });
                    }}
                    onMouseEnter={(e) => scheduleHover(n.path, e.currentTarget)}
                    onMouseLeave={cancelHover}
                    title={n.name}
                    className={`notes-tree__item ${
                      nested ? 'is-nested' : ''
                    } ${
                      selected === n.path
                        ? 'is-selected'
                        : ''
                    } ${noteDrag?.sourcePath === n.path ? 'is-dragging' : ''} ${
                      noteDropTarget?.kind === 'note'
                        && noteDropTarget.path === n.path
                        && noteDropTarget.edge === 'before'
                        ? 'is-drop-before'
                        : ''
                    } ${
                      noteDropTarget?.kind === 'note'
                        && noteDropTarget.path === n.path
                        && noteDropTarget.edge === 'after'
                        ? 'is-drop-after'
                        : ''
                    }`}
                  >
                    <span className="notes-tree__note-title">{n.name}</span>
                  </button>
                );
              const rootNotes = notes.filter((n) => !n.folder);
              return (
                <>
                  {rootNotes.map((note) => renderNote(note))}
                  {folders.map((f) => {
                    const inFolder = notes.filter((n) => n.folder === f);
                    const open = openFolders[f] ?? false;
                    return (
                      <div key={`folder:${f}`} className="notes-tree__group">
                        <button
                          type="button"
                          data-note-drop-folder={f}
                          onClick={() => setOpenFolders((prev) => ({ ...prev, [f]: !open }))}
                          className={`notes-tree__folder ${
                            noteDropTarget?.kind === 'folder' && noteDropTarget.folder === f
                              ? 'is-drop-target'
                              : ''
                          }`}
                        >
                          <YunbaoIcon name={open ? 'expand_more' : 'chevron_right'} className="notes-tree__chevron" />
                          <YunbaoIcon name={open ? 'folder_open' : 'folder'} className="notes-tree__folder-icon" />
                          <span className="notes-tree__folder-title">{f}</span>
                          <span className="notes-tree__count">{inFolder.length}</span>
                        </button>
                        {open && (
                          <div className="notes-tree__children">
                            {inFolder.map((note) => renderNote(note, true))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </>
              );
            })()
          )}
        </div>
      </div>
      <ResizeHandle
        ariaLabel="拖动调节笔记列表宽度"
        onPointerDown={beginNoteListResize}
        onPointerMove={resizeNoteList}
        onPointerUp={endNoteListResize}
        onPointerCancel={endNoteListResize}
        title="拖动调节笔记列表宽度"
        collapsed={listClosing}
        dragging={listDragging}
        className="notes-list-resizer"
      />
      </>
      )}

      {/* 悬停简介卡（port 云宝 popover：标题+分隔线+剥标记纯文本前8行，宽260） */}
      {hoverCard && (
        <div
          style={{
            '--g2-notes-popover-top': `${hoverCard.top}px`,
            '--g2-notes-popover-left': `${hoverCard.left}px`,
          } as CSSProperties}
          className="notes-hover-card yunbao-g2-popover"
        >
          <div className="notes-hover-card__title">{hoverCard.title}</div>
          <div className="notes-hover-card__summary">
            {hoverCard.content || '（这篇还是空的）'}
          </div>
        </div>
      )}

      {noteDrag && createPortal(
        <div
          style={{
            '--g2-notes-popover-left': `${noteDrag.x + 14}px`,
            '--g2-notes-popover-top': `${noteDrag.y + 12}px`,
          } as CSSProperties}
          className="notes-drag-popover yunbao-g2-popover"
        >
          <div className="notes-drag-popover__title">
            {notes.find((note) => note.path === noteDrag.sourcePath)?.name ?? '笔记'}
          </div>
          <div className="notes-drag-popover__hint">
            拖到笔记间排序，拖到文件夹中归类
          </div>
        </div>,
        document.body,
      )}

      {/* 列表右键菜单（项与顺序照云宝 NotesPanes contextMenu）：重命名 / 删除 / ─ / 在访达中显示 */}
      {ctxMenu && (
        <NotesActionMenu anchor={ctxMenu.anchor} point={ctxMenu} focusKey={ctxMoveOpen} onClose={closeMenu}>
          {ctxMoveOpen ? (
            <>
              <G2MenuItem onClick={() => setCtxMoveOpen(false)}>
                <YunbaoIcon name="arrow_back" className="g2-notes-menu-icon" />返回
              </G2MenuItem>
              <G2MenuSeparator />
              {/* #74 分类：移动目标列表（根目录 + 各文件夹，排除当前所在） */}
              {(() => {
                const cur = notes.find((n) => n.path === ctxMenu.path)?.folder ?? '';
                return (
                  <>
                    {cur !== '' && (
                      <G2MenuItem
                        onClick={() => void moveNoteTo(ctxMenu.path, '')}
                      >
                        <YunbaoIcon name="folder" className="g2-notes-menu-icon" />
                        （根目录）
                      </G2MenuItem>
                    )}
                    {folders
                      .filter((f) => f !== cur)
                      .map((f) => (
                        <G2MenuItem
                          key={f}
                          onClick={() => void moveNoteTo(ctxMenu.path, f)}
                        >
                          <YunbaoIcon name="folder" className="g2-notes-menu-icon" />
                          <span className="g2-notes-menu-label">{f}</span>
                        </G2MenuItem>
                      ))}
                    {folders.filter((f) => f !== cur).length === 0 && cur === '' && (
                      <p className="yunbao-menu-empty">
                        还没有文件夹——「笔记」菜单里新建
                      </p>
                    )}
                  </>
                );
              })()}
            </>
          ) : (
            <>
          <G2MenuItem
            onClick={() => {
              setListRenaming({ path: ctxMenu.path, value: ctxMenu.path.replace(/\.md$/, '').split('/').pop() ?? '' });
              closeMenu();
            }}
          >
            <YunbaoIcon name="edit" className="g2-notes-menu-icon" />
            重命名
          </G2MenuItem>
          <G2MenuItem
            onClick={() => setCtxMoveOpen(true)}
          >
            <YunbaoIcon name="drive_file_move" className="g2-notes-menu-icon" />
            移动到…
          </G2MenuItem>
          <G2MenuItem
            danger
            onClick={() => {
              if (ctxConfirmDel) {
                const path = ctxMenu.path;
                closeMenu();
                setCtxConfirmDel(false);
                void deleteNoteByPath(path);
              } else {
                setCtxConfirmDel(true);
              }
            }}
          >
            <YunbaoIcon name="delete" />
            {ctxConfirmDel ? '确认删除?' : '删除'}
          </G2MenuItem>
          <G2MenuSeparator />
          <G2MenuItem
            onClick={() => { closeMenu(); void revealInFinder(ctxMenu.path); }}
          >
            <YunbaoIcon name="folder_open" className="g2-notes-menu-icon" />
            在访达中显示
          </G2MenuItem>
            </>
          )}
        </NotesActionMenu>
      )}

      {/* 中：编辑器 / 预览 / 版本预览（relative 容器承载历史面板） */}
      <div className="notes-editor-shell">
        {selected ? (
          <>
            <WindowChrome
              data-notes-chrome-owner="document"
              onPointerDown={startWindowDrag}
              className={`notes-editor-header${
              listCollapsed || listClosing
                ? ' is-sidebar-collapsed'
                : ''
              }`}
            >
              <div className="notes-editor-header__main">
              {companionOpenButton}
              {listCollapsed && (
                <>
                  <IconButton
                    size="md"
                    label="展开笔记列表"
                    aria-expanded="false"
                    onClick={() => {
                      expandNoteList();
                      setMobilePane('list');
                    }}
                    title="展开笔记列表"
                    className="notes-editor-nav"
                  >
                    <YunbaoIcon name="panel_left_open" />
                  </IconButton>
                  {onExit && !standalone && (
                    <IconButton
                      size="md"
                      label="返回对话"
                      onClick={() => { void exitNotesMode(); }}
                      title="返回对话"
                      className="notes-editor-nav"
                    >
                      <YunbaoIcon name="arrow_back" />
                    </IconButton>
                  )}
                </>
              )}
              {!listCollapsed && (
                <IconButton
                  size="md"
                  label="打开笔记列表"
                  aria-expanded="false"
                  onClick={() => setMobilePane('list')}
                  title="打开笔记列表"
                  className="notes-mobile-only notes-editor-nav"
                >
                  <YunbaoIcon name="panel_left_open" />
                </IconButton>
              )}
              {renaming ? (
                <Input
                  autoFocus
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onBlur={() => void commitRename()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      if (isImeEnter(e.nativeEvent)) return; // IME 确认候选词的 Enter 不提交
                      e.preventDefault();
                      void commitRename();
                    } else if (e.key === 'Escape') {
                      setRenaming(false);
                    }
                  }}
                  size="sm"
                  className="g2-notes-title-rename"
                />
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setRenameValue(selected.replace(/\.md$/, ''));
                    setRenaming(true);
                  }}
                  className="notes-editor-title-button"
                  title="点击重命名"
                >
                  {selected}
                  {dirty ? ' ·' : ''}
                </Button>
              )}
              </div>
              {/* 顶栏出口区（Image#108 定稿：出口能力在笔记上方栏目，不在对话框） */}
              <div className="notes-editor-actions">
                {status && (
                  <span className={`notes-editor-status ${
                    status.startsWith('保存失败')
                      ? 'is-danger'
                      : 'is-muted'
                  }`}>
                    {status}
                  </span>
                )}
                <SegmentedControl
                  value={preview ? 'preview' : 'edit'}
                  options={NOTE_VIEW_OPTIONS}
                  onChange={(value) => {
                    if (editorRef.current?.hasPendingImages()) {
                      flashStatus('图片正在插入，请稍候再切换预览', 5000);
                      return;
                    }
                    setPreview(value === 'preview');
                  }}
                  ariaLabel="笔记编辑视图"
                  size="sm"
                />
                {dirty && (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => void persistLoadedNote()}
                    disabled={conflictPath === selected}
                    className="notes-editor-save"
                  >
                    {status?.startsWith('保存失败') ? '重试保存' : (
                      <>保存 <Kbd keys={['⌘', 'S']} /></>
                    )}
                  </Button>
                )}
                <div className="g2-notes-menu-host">
                  <IconButton
                    size="md"
                    label="更多"
                    aria-haspopup="menu"
                    aria-expanded={menu?.kind === 'document'}
                    onClick={(event) => {
                      toggleMenu('document', event.currentTarget);
                      setConfirmDelete(false);
                    }}
                    title="更多"
                  >
                    <YunbaoIcon name="more_horiz" />
                  </IconButton>
                  {menu?.kind === 'document' && (
                    <NotesActionMenu anchor={menu.anchor} onClose={closeMenu}>
                      <G2MenuItem
                        disabled={obsSending}
                        onClick={() => {
                          closeMenu();
                          void sendToObsidian();
                        }}
                      >
                        <YunbaoIcon name="bookmark_add" className="g2-notes-menu-icon" />
                        {obsSending ? '发送中…' : '添加到知识库'}
                      </G2MenuItem>
                      <G2MenuSeparator />
                      <G2MenuItem
                        onClick={() => {
                          setHistoryOpen(true);
                          closeMenu();
                        }}
                      >
                        <YunbaoIcon name="history" className="g2-notes-menu-icon" />
                        历史记录
                      </G2MenuItem>
                      <G2MenuItem
                        onClick={() => void exportMd()}
                      >
                        <YunbaoIcon name="download" className="g2-notes-menu-icon" />
                        导出 Markdown
                      </G2MenuItem>
                      {/* #74：出口两项——生成网页进博物馆 / 引用到对话（笔记↔对话双向之一） */}
                      <G2MenuItem
                        onClick={() => void generateWebpage()}
                        disabled={webGenBusy}
                      >
                        <YunbaoIcon name="language" className="g2-notes-menu-icon" />
                        {webGenBusy ? '生成网页中…' : '生成网页 · 博物馆'}
                      </G2MenuItem>
                      <G2MenuItem
                        onClick={() => void referenceToChat()}
                      >
                        <YunbaoIcon name="reply" className="g2-notes-menu-icon" />
                        引用到对话
                      </G2MenuItem>
                      {onCreateExpertFromSelection ? <G2MenuItem onClick={() => { void createExpertFromSelection(); }}>
                        <YunbaoIcon name="person" className="g2-notes-menu-icon" />
                        选文创建专家
                      </G2MenuItem> : null}
                      <G2MenuItem
                        onClick={() => { closeMenu(); void revealInFinder(selected); }}
                      >
                        <YunbaoIcon name="folder_open" className="g2-notes-menu-icon" />
                        在访达中显示
                      </G2MenuItem>
                      <G2MenuSeparator />
                      <G2MenuItem
                        danger
                        onClick={() => {
                          if (confirmDelete) {
                            closeMenu();
                            void deleteNote();
                          } else {
                            setConfirmDelete(true);
                            setTimeout(() => setConfirmDelete(false), 3000);
                          }
                        }}
                      >
                        <YunbaoIcon name="delete" />
                        {confirmDelete ? '确认删除?' : '删除'}
                      </G2MenuItem>
                    </NotesActionMenu>
                  )}
                </div>
              </div>
            </WindowChrome>
            {conflictPath === selected && (
              <Banner variant="warning">
                笔记已在其他位置修改，当前编辑仍保留，尚未覆盖原文。
                <Button size="sm" variant="secondary" disabled={savingConflictCopy}
                  onClick={() => void saveConflictCopy()}>另存当前编辑</Button>
              </Banner>
            )}
            {versionPreview ? (
              <>
                {/* 版本预览态：琥珀条 + 只读渲染（ima 式「查看历史版本」） */}
                <div className="notes-version-preview-bar">
                  <span className="notes-version-preview-copy">
                    正在查看 第{versions.length - versionPreview.index}版
                    {versions[versionPreview.index] ? ` · ${fmtVersionTime(versions[versionPreview.index].mtime)}` : ''}
                    （只读）
                  </span>
                  <div className="notes-version-preview-actions">
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={restoringVersion}
                      onClick={() => void restoreVersion()}
                    >
                      恢复此版本
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => { versionReadSequenceRef.current += 1; setVersionPreview(null); }}
                    >
                      退出预览
                    </Button>
                  </div>
                </div>
                <div className="notes-markdown-preview">
                  {renderMarkdown(versionPreview.content, { onOpenLink: openNoteLink, resolveImageSrc: resolveNoteImage, imageScope: selected, onOpenImage: openImage })}
                </div>
              </>
            ) : preview ? (
              <div className="notes-markdown-preview">
                {renderMarkdown(content, { onOpenLink: openNoteLink, resolveImageSrc: resolveNoteImage, imageScope: selected, onOpenImage: openImage })}
              </div>
            ) : (
              <>
                {/* #56 批次B：格式工具栏（ima 式——B/I/删除线/标题/列表/引用/行内代码/高亮） */}
                <div className="notes-editor-toolbar">
                  {([
                    ['format_bold', '粗体', () => editorRef.current?.wrapSelection('**')],
                    ['format_italic', '斜体', () => editorRef.current?.wrapSelection('*')],
                    ['strikethrough_s', '删除线', () => editorRef.current?.wrapSelection('~~')],
                    ['code', '行内代码', () => editorRef.current?.wrapSelection('`')],
                    ['ink_highlighter', '高亮', () => editorRef.current?.wrapSelection('==')],
                  ] as const).map(([icon, title, fn]) => (
                    <IconButton
                      key={icon}
                      onClick={fn}
                      label={title}
                      title={title}
                      size="sm"
                    >
                      <YunbaoIcon name={icon} />
                    </IconButton>
                  ))}
                  <Divider vertical className="notes-editor-toolbar__divider" />
                  {([
                    ['H1', '一级标题', '# '],
                    ['H2', '二级标题', '## '],
                    ['H3', '三级标题', '### '],
                  ] as const).map(([label, title, prefix]) => (
                    <Button
                      key={label}
                      onClick={() => editorRef.current?.toggleLinePrefix(prefix)}
                      title={title}
                      variant="ghost"
                      size="sm"
                      className="notes-editor-toolbar__heading"
                    >
                      {label}
                    </Button>
                  ))}
                  <Divider vertical className="notes-editor-toolbar__divider" />
                  {([
                    ['format_list_bulleted', '无序列表', '- '],
                    ['format_list_numbered', '有序列表', '1. '],
                    ['format_quote', '引用', '> '],
                    ['check_box', '待办', '- [ ] '],
                  ] as const).map(([icon, title, prefix]) => (
                    <IconButton
                      key={icon}
                      onClick={() => editorRef.current?.toggleLinePrefix(prefix)}
                      label={title}
                      title={title}
                      size="sm"
                    >
                      <YunbaoIcon name={icon} />
                    </IconButton>
                  ))}
                  <Divider vertical className="notes-editor-toolbar__divider" />
                  <IconButton label="插入图片" title="插入图片（也可粘贴或拖入正文）" size="sm"
                    disabled={noteLoading} onClick={() => imageInputRef.current?.click()}>
                    <YunbaoIcon name="image" />
                  </IconButton>
                  <input ref={imageInputRef} type="file" accept={NOTE_IMAGE_ACCEPT} multiple data-input-owner="note-image-picker"
                    className="notes-import-input" aria-label="选择笔记图片"
                    onChange={event => {
                      const files = Array.from(event.currentTarget.files ?? []);
                      event.currentTarget.value = '';
                      void editorRef.current?.insertImages(files);
                    }} />
                  <IconButton label="查找与替换" title="查找与替换（⌘/Ctrl+F）" size="sm"
                    onClick={() => editorRef.current?.openSearch()}><YunbaoIcon name="search" /></IconButton>
                  <div className="notes-editor-toolbar__spacer" />
                  <Button variant="ghost" size="sm" className="notes-editor-toolbar__text-action"
                    disabled={noteLoading}
                    title="选择文字后修改选段；没有选区时在光标处续写。先预览，再确认应用。"
                    onClick={() => {
                      if (loadedNoteRef.current?.path !== selectedRef.current) return;
                      const snapshot = editorRef.current?.captureSelection();
                      if (snapshot) setInlineEdit({ snapshot, stale: false });
                    }}>
                    <YunbaoIcon name="edit_note" />原位编辑
                  </Button>
                  {/* Selection and whole-note material share the original run-owned draft. */}
                  {chatPane && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        if (loadedNoteRef.current?.path !== selectedRef.current) {
                          flashStatus('当前笔记尚未载入，不能引用旧正文', 4000);
                          return;
                        }
                        const snapshot = editorRef.current?.captureSelection();
                        if (!snapshot?.text || !activeTabId) {
                          flashStatus('先在正文里选中一段内容', 2500);
                          return;
                        }
                        setChatOpen(true);
                        setMobilePane('chat');
                        const lineStart = snapshot.before.split('\n').length;
                        const lineEnd = lineStart + snapshot.text.split('\n').length - 1;
                        queueComposerNoteContext({
                          id: `note-selection:${crypto.randomUUID()}`, path: snapshot.documentKey,
                          name: `${snapshot.documentKey} · 选段 L${lineStart}–L${lineEnd}`,
                          content: snapshot.text, targetRunId: activeTabId,
                          selection: { from: snapshot.from, to: snapshot.to, lineStart, lineEnd },
                        });
                      }}
                      className="notes-editor-toolbar__text-action"
                      title="将选段作为有来源的固定材料加入陪写；不会覆盖输入的要求"
                    >
                      <YunbaoIcon name="format_quote" />
                      问选段
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      if (loadedNoteRef.current?.path !== selectedRef.current) {
                        flashStatus('当前笔记尚未载入，不能批注旧正文', 4000);
                        return;
                      }
                      const selection = editorRef.current?.getSelection();
                      if (!selection?.text.trim() || !selectedRef.current) {
                        flashStatus('先在正文里选中一段内容', 2500);
                        return;
                      }
                      window.dispatchEvent(
                        new CustomEvent('yunbao:annotate-note-selection', {
                          detail: {
                            path: selectedRef.current,
                            quote: selection.text.trim(),
                            rangeStart: selection.from,
                            rangeEnd: selection.to,
                          },
                        }),
                      );
                    }}
                    className="notes-editor-toolbar__text-action"
                    title="选中一段后保存独立评论"
                  >
                    <YunbaoIcon name="rate_review" />
                    评论选段
                  </Button>
                  {/* AI 帮写：联动右栏陪写对话（收起时展开） */}
                  {chatPane && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        // Image#114：实质动作=展开右栏+弹出陪写指令菜单（纠错/续写/润色/总结+自定义）
                        setChatOpen(true);
                        setMobilePane('chat');
                        window.dispatchEvent(new CustomEvent('yunbao:open-note-actions'));
                      }}
                      className="notes-editor-toolbar__text-action"
                      title="让云宝陪你写：纠错 / 续写 / 润色 / 总结…"
                    >
                      <YunbaoIcon name="auto_awesome" />
                      AI 帮写
                    </Button>
                  )}
                </div>
                {/* Text drops append in order to the originating note visit;
                    images are inserted at the editor drop position; other files retain companion routing. */}
                <div
                  ref={noteEditorDropRef}
                  data-native-drop-zone="notes-editor"
                  data-native-drop-active={nativeDropZone === 'notes-editor'}
                  data-has-document-map={listCollapsed}
                  className="notes-editor-drop-zone"
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes('text/plain')) {
                      e.preventDefault();
                    }
                  }}
                  onDropCapture={(e) => {
                    const files = Array.from(e.dataTransfer.files ?? []);
                    if (files.length === 0) return;
                    e.preventDefault();
                    // Own file drops before CodeMirror's native handler reads
                    // every file as text. Plain text/editor drags remain CM's.
                    e.stopPropagation();
                    void insertWebFilesIntoEditor(files, { x: e.clientX, y: e.clientY });
                  }}
                >
                {listCollapsed && (
                  <CollapsedNoteRail
                    key={`note-map:${selected ?? 'empty'}`}
                    content={content}
                    activeOffset={
                      noteViewport.path === selected
                        ? noteViewport.offset
                        : 0
                    }
                    onNavigate={(offset) => editorRef.current?.scrollToOffset(offset)}
                  />
                )}
                <NotesEditor
                  ref={editorRef}
                  value={content}
                  onChange={handleEditorChange}
                  importImages={importImagesIntoNote}
                  resolveImage={resolveNoteImage}
                  onOpenImage={openImage}
                  onImageStatus={message => flashStatus(message, 5000)}
                  onImagesSettled={() => { void persistLoadedNoteSnapshot(true); }}
                  documentKey={selected ?? 'empty'}
                  historyKey={editorDocumentVisit}
                  readOnly={loadedNoteRef.current?.path !== selected}
                  onViewportOffsetChange={(offset, path) => {
                    if (!path || path !== selectedRef.current) return;
                    setNoteViewport((current) => (
                      current.path === path && current.offset === offset
                        ? current
                        : { path, offset }
                    ));
                  }}
                  placeholder="开始写…（Markdown，标题/粗斜体/代码实时高亮）"
                />
                {noteLoading && (
                  <div className="g2-content-loading-overlay notes-editor-loading">
                    <Pill clickable={false}>
                      <G2Spinner size="sm" label="正在载入笔记" />
                      正在载入笔记
                    </Pill>
                  </div>
                )}
                </div>
              </>
            )}
            {/* 版本历史右滑面板（ima 式：第N版+时间+字数+当前标记，90天/100版） */}
            {historyOpen && (
              <PanelShell edge="left" className="g2-notes-history-panel notes-history-sheet">
                <PanelHeader
                  title="历史记录"
                  subtitle="保留 90 天"
                  closeLabel="关闭历史记录"
                  onClose={() => {
                    versionReadSequenceRef.current += 1;
                    setHistoryOpen(false);
                    setVersionPreview(null);
                  }}
                />
                <div className="notes-history-list">
                  <button
                    type="button"
                    onClick={() => setVersionPreview(null)}
                    className={`notes-history-row${!versionPreview ? ' is-current' : ''}`}
                  >
                    <div className="notes-history-row__heading">
                      <span className="notes-history-row__title">当前版本</span>
                      <Badge variant="info" size="sm">当前</Badge>
                    </div>
                    <div className="notes-history-row__meta">
                      {content.length} 字{dirty ? ' · 未保存' : ''}
                    </div>
                  </button>
                  {versions.map((v, i) => (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => void openVersion(v, i)}
                      className={`notes-history-row${versionPreview?.id === v.id ? ' is-selected' : ''}`}
                    >
                      <div className="notes-history-row__title">第{versions.length - i}版</div>
                      <div className="notes-history-row__meta">
                        {fmtVersionTime(v.mtime)} · {v.chars} 字
                      </div>
                    </button>
                  ))}
                  {versions.length === 0 && (
                    <EmptyState
                      title="还没有历史版本"
                      hint="编辑保存后自动记录（5 分钟合并窗口）"
                      className="notes-history-empty"
                    />
                  )}
                </div>
              </PanelShell>
            )}
          </>
        ) : (
          <EmptyState icon={<YunbaoIcon name="edit_note" />} className="notes-editor-empty"
            title={libraryState === 'loading' ? '正在读取笔记…' : typeof libraryState === 'object'
              ? '未能读取笔记库' : notes.length ? '选择一篇笔记' : '还没有笔记'}
            hint={libraryState === 'ready' && !notes.length ? '也可以在对话中将回复存为笔记。' : undefined}>
            {typeof libraryState === 'object' ? <>
              <div role="alert" className="notes-library-error">{libraryState.error}</div>
              <Button variant="secondary" onClick={openLibrary}>重新读取笔记</Button>
            </> : libraryState === 'ready' && <>
              {status && <div role="alert" className="notes-library-error">{status}</div>}
              <Button variant="secondary" disabled={creating} onClick={() => void createNote()}>
                <YunbaoIcon name="file_plus" />写一篇笔记
              </Button>
            </>}
          </EmptyState>
        )}
      </div>

      {/* 收起只隐藏原陪写实例，保留输入、材料和阅读状态；不挂载第二个输入器。 */}
      {chatPane ? (
          <>
          {/* 可拖分隔把手（A'3）：拖动调节对话栏宽度 */}
          {chatOpen && <ResizeHandle
            ariaLabel="拖动调节对话栏宽度"
            onPointerDown={(e) => {
              chatDragRef.current = { startX: e.clientX, startW: chatWidth };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const d = chatDragRef.current;
              if (!d) return;
              setChatWidth(Math.min(760, Math.max(340, d.startW + (d.startX - e.clientX))));
            }}
            onPointerUp={(e) => {
              chatDragRef.current = null;
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            }}
            onPointerCancel={() => { chatDragRef.current = null; }}
            title="拖动调节对话栏宽度"
            className="notes-chat-resizer"
          />}
          <div
            hidden={!chatOpen}
            style={{ '--g2-notes-chat-width': `${chatWidth}px` } as CSSProperties}
            className="notes-chat-pane"
          >
            <PanelHeader
              title="云宝陪写"
              subtitle="AI 写作伙伴 · 随时吩咐"
              closeLabel="收起云宝陪写"
              onClose={() => {
                setChatOpen(false);
                setMobilePane('editor');
              }}
              className="notes-chat-panel-header"
              data-notes-chrome-owner="companion"
            >
              {chatTabs.length > 0 && (
                <span className="notes-chat-tabs">
                  <SegmentedControl
                    value={activeTabId && chatTabs.includes(activeTabId) ? activeTabId : chatTabs[0]}
                    options={chatTabs.map((id, index) => ({ id, label: String(index + 1) }))}
                    onChange={(id) => onSwitchTab?.(id)}
                    ariaLabel="陪写会话"
                    size="sm"
                  />
                </span>
              )}
              {(onNewTab || onCloseTab) ? (
                <span className="notes-chat-menu">
                  <IconButton
                    size="sm"
                    label="陪写会话菜单"
                    title="陪写会话菜单"
                    aria-haspopup="menu"
                    aria-expanded={menu?.kind === 'companion'}
                    onClick={(event) => toggleMenu('companion', event.currentTarget)}
                  >
                    <YunbaoIcon name="more_horiz" role="control" />
                  </IconButton>
                  {menu?.kind === 'companion' ? (
                    <NotesActionMenu anchor={menu.anchor} onClose={closeMenu}>
                      {onNewTab && chatTabs.length < 5 ? (
                        <G2MenuItem
                          onClick={() => {
                            closeMenu();
                            onNewTab();
                          }}
                        >
                          <YunbaoIcon name="add" role="control" />
                          新建陪写会话
                        </G2MenuItem>
                      ) : null}
                      {onCloseTab && chatTabs.length > 0 ? (
                        <G2MenuItem
                          danger
                          onClick={() => {
                            closeMenu();
                            onCloseTab(
                              activeTabId && chatTabs.includes(activeTabId)
                                ? activeTabId
                                : chatTabs[0],
                            );
                          }}
                        >
                          <YunbaoIcon name="close" role="control" />
                          关闭当前陪写会话
                        </G2MenuItem>
                      ) : null}
                    </NotesActionMenu>
                  ) : null}
                </span>
              ) : null}
            </PanelHeader>
            <div className="notes-chat-body">
              {chatPane}
            </div>
          </div>
          </>
      ) : null}
      {imagePreview && imagePreview.path === selected && <Dialog title={imagePreview.alt || '图片'}
        purpose="note-image-preview" size="xl" onClose={() => setImagePreview(null)}>
        <img className="notes-image-preview" src={imagePreview.url} alt={imagePreview.alt} />
      </Dialog>}
      {linkChoices && <Dialog title="选择笔记位置" description="存在同名项，请明确选择，不自动取第一项。"
        purpose="note-link-choice" onClose={() => setLinkChoices(null)}>
        <div className="notes-inline-edit">{linkChoices.map((choice, index) => <Button key={`${choice.path}:${index}`}
          variant="secondary" onClick={() => { setLinkChoices(null); openNoteLocation(choice); }}>{choice.label}</Button>)}</div>
      </Dialog>}
      {inlineEdit && <NoteInlineEdit snapshot={inlineEdit.snapshot} stale={inlineEdit.stale}
        onClose={() => setInlineEdit(null)}
        onAccept={text => {
          if (inlineEdit.stale || loadedNoteRef.current?.path !== inlineEdit.snapshot.documentKey
            || selectedRef.current !== inlineEdit.snapshot.documentKey
            || !editorRef.current?.applyProposal(inlineEdit.snapshot, text)) return false;
          if (!(inlineEdit.snapshot.before + text + inlineEdit.snapshot.after).trim()) {
            acceptedEmptyRef.current = { path: inlineEdit.snapshot.documentKey, load: noteLoadSequenceRef.current };
          }
          flashStatus('已应用到编辑器，等待自动保存；可撤销', 4000);
          return true;
        }} />}
    </div>
  );
}

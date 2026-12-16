import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { RepositoryFolder, MainView, type YunbaoRunStatus } from './types';
import { useLanguage } from './components/LanguageContext';
import { sessionActivityAt, type SessionRecord } from './services/runApi';
import type { RepositoryGroup, WorkspaceInfo, WorkspaceMove } from './services/workspaceApi';
import { YunbaoIcon } from './components/ui/YunbaoIcon';
import { IconButton } from './components/ui/IconButton';
import { G2IconGlyph } from './components/ui/G2IconGlyph';
import { G2Menu, G2MenuItem, positionG2AnchoredMenu } from './components/ui/G2Menu';
import { SidebarSearchDialog } from './components/sidebar/SidebarSearchDialog';
import {
  SidebarViewMenu,
  sortSidebarWorkspaces,
  reorderPinnedSessions,
  type SidebarSessionViewMode,
  type SidebarWorkspaceSortMode,
} from './components/sidebar/SidebarViewMenu';
import { yunbaoMarkUrl } from './assets/brand';
import { NAV_CONFIG } from './platform/chrome/navConfig';
import { isWindowsHost, useHostOs } from './platform/hostOs';
import {
  fetchArtifactActivity,
  type ArtifactActivitySummary,
} from './services/yunbaoApi';
import { isImeEnter } from './components/chatInputKeyboard';
import { taskSessionsForRun } from './services/taskSessionTree';
import { sessionDisplayTitle } from './services/sessionDisplayTitle';
import {
  deriveNotesBackgroundState,
  type NotesBackgroundState,
} from './services/notesBackgroundStatus';
import { NOTES_WINDOW_OPENED_EVENT } from './services/notesWindowController';

const NOTES_LAST_OPENED_AT_KEY = 'yunbao.notesWindow.lastOpenedAt.v1';
const SIDEBAR_VIEW_MODE_KEY = 'yunbao.sidebar.sessionView.g2.v1';
const SIDEBAR_SORT_MODE_KEY = 'yunbao.sidebar.workspaceSort.g2.v1';
const EMPTY_ARTIFACT_ACTIVITY: ArtifactActivitySummary = {
  running: 0,
  latest_status: null,
  latest_updated_at: null,
  latest_message: null,
};

/** Kimi 2.4 SessionRow: measure the real overflow, then travel at a fixed speed. */
function SidebarSessionTitle({ title }: { title: string }) {
  const frameRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const frame = frameRef.current!;
    const text = frame.firstElementChild as HTMLElement;
    const row = frame.closest('button')!;
    const measure = () => {
      const overflow = text.scrollWidth - frame.clientWidth;
      frame.classList.toggle('scrollable', overflow > 2);
      if (overflow <= 2) return;
      // Classic reserves its metadata column instead of covering the title
      // with an on-hover menu button, so the donor's extra menu fade is zero.
      const distance = overflow + 8;
      frame.style.setProperty('--sb-scroll-d', `${-distance}px`);
      frame.style.setProperty('--sb-scroll-dur', `${Math.round(distance * 25)}ms`);
    };
    const observer = new ResizeObserver(measure);
    const start = () => { measure(); observer.observe(frame); observer.observe(text); };
    const stop = () => observer.disconnect();
    row.addEventListener('mouseenter', start);
    row.addEventListener('mouseleave', stop);
    if (row.matches(':hover')) start();
    return () => {
      stop();
      row.removeEventListener('mouseenter', start);
      row.removeEventListener('mouseleave', stop);
    };
  }, [title]);
  return <span className="yunbao-g2-sidebar-session-title" ref={frameRef}>
    <span className="yunbao-g2-sidebar-session-title-inner">{title}</span>
  </span>;
}

/** 笔记后台状态：后端会话 + 网页 job 聚合，终态保持到窗口成功打开。 */
function useNotesBackgroundStatus(
  sessions: SessionRecord[],
  notesRunIds: string[],
): NotesBackgroundState {
  const [artifact, setArtifact] = useState<ArtifactActivitySummary>(
    EMPTY_ARTIFACT_ACTIVITY,
  );
  const [lastOpenedAt, setLastOpenedAt] = useState<string | null>(() => {
    try {
      const stored = localStorage.getItem(NOTES_LAST_OPENED_AT_KEY);
      if (stored) return stored;
      const initializedAt = new Date().toISOString();
      localStorage.setItem(NOTES_LAST_OPENED_AT_KEY, initializedAt);
      return initializedAt;
    } catch {
      return new Date().toISOString();
    }
  });
  const [status, setStatus] = useState<NotesBackgroundState>('idle');
  const notesRunIdsKey = notesRunIds.join('\u0000');

  useEffect(() => {
    let alive = true;
    const tick = () => {
      fetchArtifactActivity()
        .then((r) => {
          if (alive) setArtifact(r);
        })
        .catch(() => {});
    };
    tick();
    const iv = window.setInterval(tick, 5000);
    return () => {
      alive = false;
      window.clearInterval(iv);
    };
  }, []);

  useEffect(() => {
    const acknowledge = () => {
      const openedAt = new Date().toISOString();
      setLastOpenedAt(openedAt);
      try {
        localStorage.setItem(NOTES_LAST_OPENED_AT_KEY, openedAt);
      } catch {
        /* localStorage 不可用时本次运行仍可确认 */
      }
    };
    window.addEventListener(NOTES_WINDOW_OPENED_EVENT, acknowledge);
    return () => window.removeEventListener(NOTES_WINDOW_OPENED_EVENT, acknowledge);
  }, []);

  useEffect(() => {
    const noteSessions = sessions
      .filter((session) => isNotesSession(session, notesRunIds))
      .map((session) => ({
        status: session.status,
        startedAt: session.started_at,
        endedAt: session.ended_at,
      }));
    setStatus((previous) => deriveNotesBackgroundState({
      noteSessions,
      artifact,
      lastOpenedAt,
      previous,
    }));
  }, [artifact, lastOpenedAt, notesRunIdsKey, sessions]);

  return status;
}


interface SidebarProps {
  currentView: MainView;
  setView: (view: MainView) => void;
  folders: RepositoryFolder[];
  setFolders: React.Dispatch<React.SetStateAction<RepositoryFolder[]>>;
  activeFlow: string;
  setActiveFlow: (flow: string) => void;
  onNewChat: () => void;
  isOpenState: boolean;
  width: number;
  dragging?: boolean;
  setIsOpenState?: (open: boolean) => void;
  edgeToggleVisible?: boolean;
  sessions?: SessionRecord[];
  sessionIndexNotice?: React.ReactNode;
  pinnedSessionIds?: readonly string[];
  /** 笔记陪写会话 run_id 集合（#56，Image#100）：这些会话只存在于笔记模式，任务列表隐藏；running 时左导航笔记图标呼吸 */
  notesRunIds?: string[];
  shellSnapshotRunIds?: ReadonlySet<string>;
  activeSessionId?: string;
  loadingSessionId?: string | null;
  runStatus?: YunbaoRunStatus;
  observationDisconnected?: boolean;
  workspaces?: WorkspaceInfo[];
  repositoryGroups?: RepositoryGroup[];
  activeWorkspaceId?: string | null;
  onAddWorkspace?: () => void;
  onCreateRepositoryGroup?: () => void;
  onToggleRepositoryGroup?: (groupId: string, collapsed: boolean) => void;
  onSelectWorkspace?: (workspaceId: string) => void;
  onSelectSession?: (session: SessionRecord) => void;
  onNewChatInWorkspace?: (workspaceId: string) => void;
  onDeleteWorkspace?: (workspaceId: string) => void;
  onDeleteSession?: (runId: string) => void;
  onArchiveSession?: (runId: string, archived: boolean) => void;
  onManageSessionArchive?: (runId: string, archived: boolean) => Promise<void>;
  onReorderPinnedSessions?: (orderedIds: string[]) => void;
  onTogglePinSession?: (runId: string) => void;
  /** #72 会话重命名（Image#149）：手动定名后 autoTitle 不再覆盖 */
  onRenameSession?: (runId: string, title: string) => void;
  onDeleteRepositoryGroup?: (groupId: string) => void;
  onRenameRepositoryGroup?: (groupId: string) => void;
  onMoveWorkspaceToGroup?: (workspaceId: string, targetGroupId: string) => void;
  /** Image#217(new)：项目文件夹拖拽排序——给完整有序 id 列表，后端重排持久化 */
  onReorderWorkspaces?: (orderedIds: string[], move?: WorkspaceMove) => void;
}

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const minutes = Math.max(1, Math.floor(diffMs / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

/** 拖拽排序插入指示线：使用统一雾蓝方向色，避免被误读为错误。 */
function ReorderDropIndicator({ active }: { active: boolean }) {
  if (!active) return null;
  return (
    <div
      className="yunbao-g2-sidebar-drop-indicator"
      aria-hidden
    />
  );
}

/** #76：笔记陪写会话判定——is_notes 持久标记（主真源）为准；notesRunIds（LocalStorage
 * 打开中 tabs）与历史/现行笔记陪写标题前缀兜底旧记录（老会话无字段、
 * 关 tab 后曾泄漏进列表）。 */
function isNotesSession(session: SessionRecord, notesRunIds: string[]): boolean {
  return (
    session.is_notes === true ||
    session.conversation_scope === 'note_companion' ||
    notesRunIds.includes(session.run_id) ||
    String(session.title ?? '').startsWith('📝 笔记陪写')
    || String(session.title ?? '').startsWith('笔记陪写')
  );
}

function sessionLabel(session: SessionRecord): string {
  return sessionDisplayTitle(session);
}

function sidebarNavRowClass(active: boolean): string {
  return `yunbao-g2-sidebar-nav-row ${active ? 'is-active' : ''}`;
}

export const Sidebar: React.FC<SidebarProps> = ({
  currentView,
  setView,
  folders,
  setFolders,
  activeFlow,
  setActiveFlow,
  onNewChat,
  isOpenState,
  width,
  dragging = false,
  setIsOpenState,
  edgeToggleVisible = true,
  sessions = [],
  sessionIndexNotice,
  pinnedSessionIds = [],
  notesRunIds = [],
  shellSnapshotRunIds,
  activeSessionId = '',
  loadingSessionId = null,
  runStatus = 'idle',
  observationDisconnected = false,
  workspaces = [],
  repositoryGroups = [],
  activeWorkspaceId = null,
  onAddWorkspace,
  onCreateRepositoryGroup,
  onToggleRepositoryGroup,
  onSelectWorkspace,
  onSelectSession,
  onNewChatInWorkspace,
  onDeleteWorkspace,
  onDeleteSession,
  onArchiveSession,
  onManageSessionArchive,
  onReorderPinnedSessions,
  onTogglePinSession,
  onRenameSession,
  onDeleteRepositoryGroup,
  onRenameRepositoryGroup,
  onMoveWorkspaceToGroup,
  onReorderWorkspaces,
}) => {
  const { t } = useLanguage();
  const hostOs = useHostOs();
  const isWindows = isWindowsHost(hostOs);
  const notesBackgroundStatus = useNotesBackgroundStatus(sessions, notesRunIds);
  const notesStatusLabel = notesBackgroundStatus === 'running'
    ? '笔记后台任务进行中'
    : notesBackgroundStatus === 'completed'
      ? '笔记后台任务已完成'
      : notesBackgroundStatus === 'error'
        ? '笔记后台任务失败'
        : t('Notes');
  const [searchDialogOpen, setSearchDialogOpen] = useState(false);
  const [sessionAdminOpen, setSessionAdminOpen] = useState(false);
  const [draggingPinnedId, setDraggingPinnedId] = useState<string | null>(null);
  const [sessionViewMode, setSessionViewMode] = useState<SidebarSessionViewMode>(() => {
    try {
      return localStorage.getItem(SIDEBAR_VIEW_MODE_KEY) === 'flat' ? 'flat' : 'grouped';
    } catch {
      return 'grouped';
    }
  });
  const [workspaceSortMode, setWorkspaceSortMode] = useState<SidebarWorkspaceSortMode>(() => {
    try {
      return localStorage.getItem(SIDEBAR_SORT_MODE_KEY) === 'recent' ? 'recent' : 'manual';
    } catch {
      return 'manual';
    }
  });
  const pinnedSessionIdSet = useMemo(
    () => new Set(pinnedSessionIds),
    [pinnedSessionIds],
  );
  const updateSessionViewMode = (mode: SidebarSessionViewMode) => {
    setSessionViewMode(mode);
    try {
      localStorage.setItem(SIDEBAR_VIEW_MODE_KEY, mode);
    } catch {
      /* UI preference remains live for this window when storage is unavailable. */
    }
  };
  const updateWorkspaceSortMode = (mode: SidebarWorkspaceSortMode) => {
    setWorkspaceSortMode(mode);
    try {
      localStorage.setItem(SIDEBAR_SORT_MODE_KEY, mode);
    } catch {
      /* UI preference remains live for this window when storage is unavailable. */
    }
  };
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<Record<string, boolean>>({});
  const [dragOverGroupId, setDragOverGroupId] = useState<string | null>(null);
  const [draggingWorkspaceId, setDraggingWorkspaceId] = useState<string | null>(null);
  const [pointerDragActive, setPointerDragActive] = useState(false);
  const [defaultGroupCollapsed, setDefaultGroupCollapsed] = useState(false);
  // #72 会话重命名（Image#149）：右键→就地 inline input（照笔记 listRenaming 先例+IME 防护）
  const [sessionRenaming, setSessionRenaming] = useState<{ runId: string; value: string } | null>(null);
  const pointerDragRef = useRef<{
    workspaceId: string;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);
  const suppressWorkspaceClickRef = useRef(false);
  const pointerReorderRef = useRef<(scope: string, id: string, y: number) => void>(() => {});

  const DRAG_THRESHOLD_PX = 6;

  useEffect(() => {
    const resolveDropGroupId = (clientX: number, clientY: number): string | null => {
      const el = document.elementFromPoint(clientX, clientY);
      const groupEl = el?.closest('[data-drop-group-id]');
      return groupEl?.getAttribute('data-drop-group-id') ?? null;
    };

    const handlePointerMove = (e: MouseEvent) => {
      const drag = pointerDragRef.current;
      if (!drag) return;

      if (!drag.active) {
        const dist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
        if (dist < DRAG_THRESHOLD_PX) return;
        drag.active = true;
        suppressWorkspaceClickRef.current = true;
        setPointerDragActive(true);
      }

      setDragOverGroupId(resolveDropGroupId(e.clientX, e.clientY));
    };

    const handlePointerUp = (e: MouseEvent) => {
      const drag = pointerDragRef.current;
      if (!drag) return;

      if (drag.active) {
        const groupId = resolveDropGroupId(e.clientX, e.clientY);
        if (groupId) {
          pointerReorderRef.current(groupId, drag.workspaceId, e.clientY);
        }
      }

      pointerDragRef.current = null;
      setDraggingWorkspaceId(null);
      setDragOverGroupId(null);
      setPointerDragActive(false);
    };

    window.addEventListener('mousemove', handlePointerMove);
    window.addEventListener('mouseup', handlePointerUp);
    return () => {
      window.removeEventListener('mousemove', handlePointerMove);
      window.removeEventListener('mouseup', handlePointerUp);
    };
  }, []);

  useEffect(() => {
    if (!pointerDragActive) return;
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'grabbing';
    document.body.style.userSelect = 'none';
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
    };
  }, [pointerDragActive]);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    type: 'workspace' | 'session' | 'group';
    targetId: string;
    anchor: HTMLElement;
  } | null>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const submenuTriggerRef = useRef<HTMLButtonElement>(null);
  const [submenuOpen, setSubmenuOpen] = useState(false);
  const focusSubmenuRef = useRef(false);

  useLayoutEffect(() => {
    if (!contextMenu) return;
    const menu = contextMenuRef.current!;
    const measure = () => {
      const viewport = window.visualViewport;
      const x = viewport?.offsetLeft ?? 0, y = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? innerWidth, height = viewport?.height ?? innerHeight;
      menu.style.maxHeight = `${Math.max(0, height - 16)}px`;
      menu.style.maxWidth = `${Math.max(0, width - 16)}px`;
      const point = { left: contextMenu.x - x, right: contextMenu.x - x, top: contextMenu.y - y, bottom: contextMenu.y - y };
      const position = positionG2AnchoredMenu(point, { width: menu.offsetWidth, height: menu.offsetHeight }, { width, height });
      menu.style.setProperty('--yunbao-sidebar-context-top', `${position.top + y}px`);
      menu.style.setProperty('--yunbao-sidebar-context-left', `${position.left + x}px`);
      const submenu = submenuRef.current, trigger = submenuTriggerRef.current;
      if (submenu && trigger) {
        submenu.style.maxHeight = `${Math.max(0, height - 16)}px`;
        submenu.style.maxWidth = `${Math.max(0, width - 16)}px`;
        const anchor = trigger.getBoundingClientRect();
        // Keep hover hit regions touching: a visual gap here closes the parent
        // before the pointer can enter the scrollable child menu.
        const right = anchor.right, left = anchor.left - submenu.offsetWidth;
        // Root backdrop creates a containing block; offsets are relative to it.
        const root = menu.getBoundingClientRect();
        const targetLeft = right + submenu.offsetWidth <= x + width - 8 ? right : Math.max(x + 8, left);
        const targetTop = Math.max(y + 8, Math.min(anchor.top, y + height - submenu.offsetHeight - 8));
        submenu.style.left = `${targetLeft - root.left}px`;
        submenu.style.top = `${targetTop - root.top}px`;
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(menu);
    if (submenuRef.current) observer.observe(submenuRef.current);
    const outside = (event: Event) => {
      if (!menu.contains(event.target as Node)) setContextMenu(null);
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('contextmenu', outside, true);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    viewportListeners('addEventListener');
    function viewportListeners(method: 'addEventListener' | 'removeEventListener') {
      window.visualViewport?.[method]('resize', measure);
      window.visualViewport?.[method]('scroll', measure);
    }
    return () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('contextmenu', outside, true);
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
      viewportListeners('removeEventListener');
    };
  }, [contextMenu, submenuOpen]);

  useLayoutEffect(() => {
    if (!contextMenu) return;
    const menu = contextMenuRef.current!;
    menu.querySelector<HTMLButtonElement>('.ui-menu-item:not(:disabled)')?.focus({ preventScroll: true });
    return () => { if (menu.contains(document.activeElement)) contextMenu.anchor.focus({ preventScroll: true }); };
  }, [contextMenu]);
  useLayoutEffect(() => {
    if (submenuOpen && focusSubmenuRef.current) submenuRef.current?.querySelector<HTMLButtonElement>('.ui-menu-item')?.focus();
    focusSubmenuRef.current = false;
  }, [submenuOpen]);

  const handleContextMenuKey = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const nested = Boolean(submenuRef.current?.contains(event.target as Node));
    if (event.key === 'Escape' || (nested && event.key === 'ArrowLeft')) {
      event.preventDefault(); event.stopPropagation();
      if (submenuOpen) { setSubmenuOpen(false); submenuTriggerRef.current?.focus(); }
      else { setContextMenu(null); contextMenu?.anchor.focus({ preventScroll: true }); }
    } else if (event.key === 'ArrowRight' && event.target === submenuTriggerRef.current) {
      event.preventDefault(); focusSubmenuRef.current = true; setSubmenuOpen(true);
      if (submenuOpen) submenuRef.current?.querySelector<HTMLButtonElement>('.ui-menu-item')?.focus();
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const menu = nested ? submenuRef.current : contextMenuRef.current;
      const items = Array.from(menu!.querySelectorAll<HTMLButtonElement>('.ui-menu-item:not(:disabled)'))
        .filter(item => item.closest('[role="menu"]') === menu);
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (current + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
      items[next]?.focus();
    } else if (event.key === 'Tab') setContextMenu(null);
  };

  const handleContextMenu = (e: React.MouseEvent, type: 'workspace' | 'session' | 'group', targetId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setSubmenuOpen(false);
    const anchor = e.currentTarget as HTMLElement;
    const rect = anchor.getBoundingClientRect();
    setContextMenu({
      x: e.clientX || rect.left,
      y: e.clientY || rect.bottom,
      type,
      targetId,
      anchor,
    });
  };

  const startWorkspacePointerDrag = (workspaceId: string, e: React.MouseEvent) => {
    if (e.button !== 0) return;
    pointerDragRef.current = {
      workspaceId,
      startX: e.clientX,
      startY: e.clientY,
      active: false,
    };
    setDraggingWorkspaceId(workspaceId);
  };

  // Image#217(new)：HTML5 DnD 排序（与指针通道并存——DnD 更适合"插入到任意位置"语义）
  const REORDER_MIME = 'application/x-yunbao-workspace';
  const [reorderDropIndex, setReorderDropIndex] = useState<number | null>(null);
  const [reorderScope, setReorderScope] = useState<string | null>(null);

  const handleWorkspaceRowDragStart = (e: React.DragEvent, workspaceId: string) => {
    e.dataTransfer.setData(REORDER_MIME, workspaceId);
    e.dataTransfer.effectAllowed = 'move';
    // 阻止指针通道误启动（DnD 已接管）
    pointerDragRef.current = null;
    suppressWorkspaceClickRef.current = true;
    setDraggingWorkspaceId(workspaceId);
  };

  const handleWorkspaceRowDragOver = (e: React.DragEvent, _workspaceId: string) => {
    if (!e.dataTransfer.types.includes(REORDER_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  };

  const handleWorkspaceRowDrop = (e: React.DragEvent, _workspaceId: string) => {
    // 落在具体行上：交给 group 的 onDrop 处理（行 onDrop stopPropagation 后拿不到 scope），
    // 这里只 preventDefault，真正的排序计算在 group 容器 onDrop。但为稳妥，行上 drop 不拦 scope。
    e.preventDefault();
  };

  // Image#217(new)：按 clientY 计算插入 index（0..n），命中某行上半=插该行前，下半=后
  const computeReorderIndex = (clientY: number, scope: string): number => {
    const scopeAttr = scope === 'default' ? '__default__' : scope;
    const container = document.querySelector<HTMLElement>(
      `[data-drop-group-id="${CSS.escape(scopeAttr)}"]`,
    );
    if (!container) return 0;
    const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-testid^="workspace-row-"]'));
    let idx = rows.length;
    for (let i = 0; i < rows.length; i++) {
      const rect = rows[i].getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) {
        idx = i;
        break;
      }
    }
    return idx;
  };

  // Image#217(new)：拼出全局有序 id 列表回调——跨 group 移动也重建（源 group 删、目标 group 插）
  const commitReorderInGroup = (scope: string, draggedId: string, insertIdx: number) => {
    if (!draggedId || !onReorderWorkspaces) return;
    const scopeAttr = scope === 'default' ? '__default__' : scope;
    const container = document.querySelector<HTMLElement>(
      `[data-drop-group-id="${CSS.escape(scopeAttr)}"]`,
    );
    if (!container) return;
    const rowEls = Array.from(container.querySelectorAll<HTMLElement>('[data-testid^="workspace-row-"]'));
    const displayedIds = rowEls
      .map((el) => el.getAttribute('data-testid')?.replace('workspace-row-', '') || '')
      .filter(Boolean);
    const before = displayedIds.length ? displayedIds : scopeAttr === '__default__'
      ? ungroupedWorkspaces.map(item => item.id)
      : repositoryGroups.find(group => group.id === scopeAttr)?.workspace_ids ?? [];
    const sourceIndex = before.indexOf(draggedId);
    const scopeIds = before.filter(id => id !== draggedId);
    const desired = displayedIds.length ? insertIdx - (sourceIndex >= 0 && sourceIndex < insertIdx ? 1 : 0) : scopeIds.length;
    const clamped = Math.max(0, Math.min(desired, scopeIds.length));

    const globalOrdered: string[] = [];
    for (const g of repositoryGroups) {
      if (g.id === scopeAttr) {
        globalOrdered.push(...scopeIds.slice(0, clamped), draggedId, ...scopeIds.slice(clamped));
      } else {
        globalOrdered.push(...(g.workspace_ids.filter((id) => id !== draggedId) || []));
      }
    }
    if (scopeAttr === '__default__') {
      globalOrdered.push(...scopeIds.slice(0, clamped), draggedId, ...scopeIds.slice(clamped));
    } else {
      globalOrdered.push(...ungroupedWorkspaces.filter((w) => w.id !== draggedId).map((w) => w.id));
    }
    onReorderWorkspaces(globalOrdered, { workspaceId: draggedId, targetGroupId: scopeAttr });
  };
  pointerReorderRef.current = (scope, id, y) => commitReorderInGroup(scope, id, computeReorderIndex(y, scope));

  const handleWorkspaceRowClick = (workspaceId: string) => {
    if (suppressWorkspaceClickRef.current) {
      suppressWorkspaceClickRef.current = false;
      return;
    }
    toggleWorkspace(workspaceId);
  };

  const sessionsByWorkspace = useMemo(() => {
    const map = new Map<string, SessionRecord[]>();
    for (const session of sessions) {
      if (session.archived || isNotesSession(session, notesRunIds)) continue;
      const workspaceId = session.workspace_id;
      if (!workspaceId) continue;
      const bucket = map.get(workspaceId) ?? [];
      bucket.push(session);
      map.set(workspaceId, bucket);
    }
    // 稳定排序（started_at 新→旧，run_id 兜底）：侧栏显示顺序与 sessions 数组顺序解耦——
    // refetch 全量替换 / 乐观插入不再让行跳位闪烁（修 Image#36），React 按 run_id key 复用行。
    const pinnedRanks = new Map(pinnedSessionIds.map((id, index) => [id, index]));
    for (const bucket of map.values()) {
      bucket.sort((a, b) => {
        const rankA = pinnedRanks.get(a.run_id) ?? pinnedSessionIds.length;
        const rankB = pinnedRanks.get(b.run_id) ?? pinnedSessionIds.length;
        if (rankA !== rankB) return rankA - rankB;
        const byTime = (b.started_at || '').localeCompare(a.started_at || '');
        return byTime !== 0 ? byTime : a.run_id.localeCompare(b.run_id);
      });
    }
    return map;
  }, [sessions, pinnedSessionIds, notesRunIds]);

  const sidebarTaskSessions = useMemo(
    () => sessions.filter((session) => (
      !isNotesSession(session, notesRunIds)
    )),
    [notesRunIds, sessions],
  );

  const flatSessions = useMemo(
    () => sidebarTaskSessions
      .filter((session) => !session.archived)
      .sort((left, right) => {
        const byPin = Number(pinnedSessionIdSet.has(right.run_id))
          - Number(pinnedSessionIdSet.has(left.run_id));
        if (byPin !== 0) return byPin;
        if (pinnedSessionIdSet.has(left.run_id)) return pinnedSessionIds.indexOf(left.run_id) - pinnedSessionIds.indexOf(right.run_id);
        const byActivity = sessionActivityAt(right).localeCompare(sessionActivityAt(left));
        return byActivity !== 0 ? byActivity : left.run_id.localeCompare(right.run_id);
      }),
    [pinnedSessionIdSet, pinnedSessionIds, sidebarTaskSessions],
  );

  const workspaceActivityById = useMemo(() => {
    const activity = new Map<string, string>();
    for (const session of sidebarTaskSessions) {
      if (session.archived || !session.workspace_id) continue;
      const timestamp = sessionActivityAt(session);
      if (timestamp > (activity.get(session.workspace_id) ?? '')) {
        activity.set(session.workspace_id, timestamp);
      }
    }
    return activity;
  }, [sidebarTaskSessions]);

  const groupedWorkspaceIds = useMemo(() => {
    const ids = new Set<string>();
    for (const group of repositoryGroups) {
      for (const workspaceId of group.workspace_ids) {
        ids.add(workspaceId);
      }
    }
    return ids;
  }, [repositoryGroups]);

  const visibleWorkspaces = useMemo(
    () => sortSidebarWorkspaces(workspaces, workspaceActivityById, workspaceSortMode),
    [workspaceActivityById, workspaceSortMode, workspaces],
  );
  const visibleGroups = useMemo(() => {
    if (workspaceSortMode === 'recent') {
      const groupActivity = (group: RepositoryGroup) => group.workspace_ids.reduce(
        (latest, workspaceId) => {
          const activity = workspaceActivityById.get(workspaceId) ?? '';
          return activity > latest ? activity : latest;
        },
        '',
      );
      return [...repositoryGroups].sort((left, right) => (
        groupActivity(right).localeCompare(groupActivity(left))
      ));
    }
    return repositoryGroups;
  }, [repositoryGroups, workspaceActivityById, workspaceSortMode]);

  const ungroupedWorkspaces = useMemo(
    () => visibleWorkspaces.filter((workspace) => !groupedWorkspaceIds.has(workspace.id)),
    [visibleWorkspaces, groupedWorkspaceIds],
  );

  const showDefaultGroup = useMemo(() => {
    if (workspaces.length === 0) return false;
    if (ungroupedWorkspaces.length > 0) return true;
    if (repositoryGroups.length > 0) return true;
    return false;
  }, [workspaces.length, ungroupedWorkspaces.length, repositoryGroups.length]);

  const toggleWorkspace = (workspaceId: string) => {
    setCollapsedWorkspaces((prev) => ({ ...prev, [workspaceId]: !prev[workspaceId] }));
    onSelectWorkspace?.(workspaceId);
  };

  const handleFlowSelect = (flowName: string) => {
    setActiveFlow(flowName);
    setView('chat');
  };

  // #72：会话行渲染（主列表与「已归档」分组共用；含就地重命名 input）
  const renderSessionRow = (session: SessionRecord) => {
    const isActiveSession = session.run_id === activeSessionId;
    const status = isActiveSession ? runStatus : session.status;
    const disconnected = isActiveSession && observationDisconnected;
    const isRunning = status === 'running' && !disconnected;
    const isLoadingSession = session.run_id === loadingSessionId;
    const hasSnapshot = shellSnapshotRunIds?.has(session.run_id) ?? false;
    const associatedSessionCount = taskSessionsForRun(sessions, session.run_id).length;
    const sessionRelation = session.branch_of
      ? 'branch'
      : session.handoff_from
        ? 'handoff'
        : null;
    const isPinned = pinnedSessionIdSet.has(session.run_id);
    if (sessionRenaming?.runId === session.run_id) {
      const commit = () => {
        const title = sessionRenaming.value.trim();
        setSessionRenaming(null);
        if (title && title !== sessionLabel(session)) onRenameSession?.(session.run_id, title);
      };
      return (
        <input
          data-input-owner="g2-sidebar-session-rename"
          key={session.run_id}
          autoFocus
          value={sessionRenaming.value}
          onChange={(e) => setSessionRenaming({ runId: session.run_id, value: e.target.value })}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              if (isImeEnter(e.nativeEvent)) return; // IME 确认候选词的 Enter 不提交
              e.preventDefault();
              commit();
            } else if (e.key === 'Escape') {
              setSessionRenaming(null);
            }
          }}
          className="yunbao-g2-sidebar-rename"
        />
      );
    }
    return (
      <button
        key={session.run_id}
        type="button"
        data-testid={`sidebar-session-${session.run_id}`}
        draggable={Boolean(isPinned && onReorderPinnedSessions)}
        onDragStart={event => {
          if (!isPinned || !onReorderPinnedSessions) return;
          event.stopPropagation();
          event.dataTransfer.setData('application/x-yunbao-session-row', session.run_id);
          event.dataTransfer.effectAllowed = 'move';
          setDraggingPinnedId(session.run_id);
        }}
        onDragEnd={() => setDraggingPinnedId(null)}
        onDragOver={event => {
          if (!isPinned || !event.dataTransfer.types.includes('application/x-yunbao-session-row')) return;
          event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move';
        }}
        onDrop={event => {
          if (!isPinned || !event.dataTransfer.types.includes('application/x-yunbao-session-row')) return;
          event.preventDefault(); event.stopPropagation();
          onReorderPinnedSessions?.(reorderPinnedSessions(pinnedSessionIds,
            event.dataTransfer.getData('application/x-yunbao-session-row'), session.run_id));
          setDraggingPinnedId(null);
        }}
        onClick={() => onSelectSession?.(session)}
        onContextMenu={(e) => handleContextMenu(e, 'session', session.run_id)}
        aria-label={sessionLabel(session)}
        title={sessionLabel(session)}
        data-session-relation={sessionRelation || undefined}
        data-session-status={status}
        className={`yunbao-g2-sidebar-row yunbao-g2-sidebar-session-row ${isPinned ? 'is-pinned ' : ''}${draggingPinnedId === session.run_id ? 'is-dragging ' : ''}${isActiveSession ? 'is-active' : ''}`}
      >
        <span className="yunbao-g2-sidebar-session-main">
          <span className="yunbao-g2-sidebar-session-lead" aria-hidden>
            {disconnected ? (
              <span title="连接已断开"><G2IconGlyph name="warning" size={14} /></span>
            ) : isRunning ? (
              <YunbaoIcon
                name="progress_activity"
                role="metadata"
                className="yunbao-g2-sidebar-session-running"
              />
            ) : status === 'awaiting_human' ? (
              <span title="等待你的处理"><G2IconGlyph name="question" size={14} className="yunbao-g2-sidebar-session-awaiting" /></span>
            ) : status === 'failed' ? (
              <span title="执行失败"><G2IconGlyph name="warning" size={14} className="yunbao-g2-sidebar-session-failed" /></span>
            ) : isPinned ? (
              <YunbaoIcon
                name="push_pin"
                role="metadata"
                className="yunbao-g2-sidebar-session-pinned"
              />
            ) : sessionRelation ? (
              <YunbaoIcon
                name={sessionRelation === 'branch' ? 'fork_right' : 'account_tree'}
                role="metadata"
                className="yunbao-g2-sidebar-session-pinned"
              />
            ) : null}
          </span>
          <SidebarSessionTitle title={sessionLabel(session)} />
          {sessionRelation ? (
            <span
              className="yunbao-g2-sidebar-session-count"
              title={sessionRelation === 'branch' ? '任务分支' : '交接会话'}
            >
              {sessionRelation === 'branch' ? '分支' : '交接'}
            </span>
          ) : associatedSessionCount > 1 ? (
            <span
              className="yunbao-g2-sidebar-session-count"
              title={`包含 ${associatedSessionCount} 个关联会话`}
            >
              <YunbaoIcon name="fork_right" role="metadata" />
              {associatedSessionCount}
            </span>
          ) : null}
        </span>
        <span className="yunbao-g2-sidebar-session-time">
          {formatRelativeTime(session.started_at)}
          {!isLoadingSession && isRunning && !isActiveSession ? (
            /* 后台会话运行提示：呼吸小点，与时间同组（"18m ●"垂直对齐，Image#66 位置歪已修） */
            <span
              className="yunbao-breathe-dot yunbao-g2-sidebar-session-dot"
              aria-hidden
            />
          ) : null}
        </span>
        {isLoadingSession ? (
          <span className="yunbao-g2-sidebar-session-loading" aria-hidden>
            <span className="session-row-loading-bar" />
          </span>
        ) : null}
      </button>
    );
  };

  const renderWorkspaceRow = (repo: WorkspaceInfo) => {
    const isActiveWorkspace = repo.id === activeWorkspaceId;
    const isDragging = draggingWorkspaceId === repo.id;
    const collapsed = collapsedWorkspaces[repo.id] ?? false;
    const projectSessions = sessionsByWorkspace.get(repo.id) ?? [];
    // 2.1.1: archived sessions belong to Settings, not an inline project group.
    // Branches and handoffs remain ordinary rows; the original archive data is retained.
    const manualOrdering = sessionViewMode === 'grouped' && workspaceSortMode === 'manual';

    return (
      <div key={repo.id} className="yunbao-g2-sidebar-workspace">
        <div
          tabIndex={0}
          onContextMenu={(e) => handleContextMenu(e, 'workspace', repo.id)}
          onDragOver={manualOrdering ? (e) => handleWorkspaceRowDragOver(e, repo.id) : undefined}
          onDrop={manualOrdering ? (e) => handleWorkspaceRowDrop(e, repo.id) : undefined}
          onDragEnter={(e) => { e.preventDefault(); e.stopPropagation(); }}
          className={`yunbao-g2-sidebar-row yunbao-g2-sidebar-workspace-row ${
            isActiveWorkspace ? 'is-active' : ''
          } ${isDragging && pointerDragActive ? 'is-dragging' : ''}`}
        >
          <div
            onMouseDown={manualOrdering ? (e) => startWorkspacePointerDrag(repo.id, e) : undefined}
            onDragStart={manualOrdering ? (e) => handleWorkspaceRowDragStart(e, repo.id) : undefined}
            onClick={() => handleWorkspaceRowClick(repo.id)}
            data-testid={`workspace-row-${repo.id}`}
            draggable={manualOrdering}
            className="yunbao-g2-sidebar-workspace-main"
          >
            <span className="yunbao-g2-sidebar-icon-slot" aria-hidden>
              <YunbaoIcon
                name={collapsed ? 'folder' : 'folder_open'}
                role="navigation"
                className="yunbao-g2-sidebar-workspace-icon"
              />
            </span>
            <span className="yunbao-g2-sidebar-workspace-title">
              {repo.name}
            </span>
          </div>
          <IconButton
            size="sm"
            label={t('New Chat')}
            onClick={(e) => {
              e.stopPropagation();
              onNewChatInWorkspace?.(repo.id);
            }}
          >
            <YunbaoIcon name="add" role="control" />
          </IconButton>
        </div>

        {!collapsed && (
          <div className="yunbao-g2-sidebar-session-list">
            {projectSessions.length === 0 ? !sessionIndexNotice && (
              <p className="yunbao-g2-sidebar-empty is-inline">
                {t('No sessions in this project yet')}
              </p>
            ) : (
              projectSessions.map(renderSessionRow)
            )}
          </div>
        )}
      </div>
    );
  };

  const startWindowDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest('button, a, input, [data-no-window-drag]')) return;
    void getCurrentWindow().startDragging().catch(() => {});
  };

  return (
    <>
    <aside
      className={`yunbao-g2-sidebar-shell ${isOpenState ? 'is-open' : 'is-collapsed'}${dragging ? ' no-anim' : ''} ${
        isWindows ? 'is-windows' : 'is-macos'
      }`}
      style={{
        '--yunbao-sidebar-shell-width': `${isOpenState ? width : 0}px`,
        '--yunbao-sidebar-content-width': `${width}px`,
      } as CSSProperties}
    >
      <div className="yunbao-g2-sidebar-content">
        <div
          data-tauri-drag-region={!isWindows || undefined}
          onPointerDown={!isWindows ? startWindowDrag : undefined}
          className="yunbao-g2-sidebar-chrome"
        >
          <div className="yunbao-g2-sidebar-brand">
            <img className="yunbao-g2-sidebar-brand-mark" src={yunbaoMarkUrl} alt="" />
            <span className="yunbao-g2-sidebar-brand-name">云宝工作台</span>
          </div>
          <div className="yunbao-g2-sidebar-chrome-tail">
            {isWindows && isOpenState && edgeToggleVisible && setIsOpenState ? (
              <IconButton
                size="sm"
                label={t('Collapse Sidebar')}
                title={t('Collapse Sidebar')}
                onClick={() => setIsOpenState(false)}
                className="yunbao-g2-sidebar-collapse"
                data-testid="workspace-sidebar-collapse"
              >
                <YunbaoIcon name='panel_left_close' role="control" />
              </IconButton>
            ) : null}
          </div>
        </div>

        <div className="yunbao-g2-sidebar-primary-nav">
          <button
            data-testid="nav-new-chat"
            onClick={onNewChat}
            aria-label={t('New Chat')}
            className={sidebarNavRowClass(false)}
          >
            <YunbaoIcon name={NAV_CONFIG.chat.icon} role="navigation" />
            <span className="yunbao-g2-sidebar-nav-label">{t("New Chat")}</span>
          </button>

          <button
            type="button"
            data-testid="nav-search-conversation"
            onClick={() => setSearchDialogOpen(true)}
            aria-label={t('Search conversations')}
            className={sidebarNavRowClass(false)}
          >
            <YunbaoIcon name="search" role="navigation" />
            <span className="yunbao-g2-sidebar-nav-label">{t('Search conversations')}</span>
          </button>

          <button
            data-testid="nav-agents"
            onClick={() => setView('agents')}
            aria-label={t('AI Agents')}
            className={sidebarNavRowClass(currentView === 'agents')}
          >
            <YunbaoIcon name={NAV_CONFIG.agents.icon} role="navigation" />
            <span className="yunbao-g2-sidebar-nav-label">{t("AI Agents")}</span>
          </button>

          <button
            data-testid="nav-workflows"
            onClick={() => setView('workflows')}
            aria-label={t('Workflows SOP')}
            className={sidebarNavRowClass(currentView === 'workflows')}
          >
            <YunbaoIcon name={NAV_CONFIG.workflows.icon} role="navigation" />
            <span className="yunbao-g2-sidebar-nav-label">{t("Workflows SOP")}</span>
          </button>

          {/* 云宝功能入口：信息架构保留，视觉统一消费固定 G2 行原语。 */}
          <button
            data-testid="nav-museum"
            onClick={() => setView('museum')}
            aria-label={t('Museum')}
            className={sidebarNavRowClass(currentView === 'museum')}
          >
            <YunbaoIcon name="museum" role="navigation" />
            <span className="yunbao-g2-sidebar-nav-label">{t("Museum")}</span>
          </button>

          <button
            data-testid="nav-cloudmap"
            onClick={() => setView('cloudmap')}
            aria-label={t('Knowledge Graph')}
            className={sidebarNavRowClass(currentView === 'cloudmap')}
          >
            <YunbaoIcon name="history" role="navigation" />
            <span className="yunbao-g2-sidebar-nav-label">{t("Knowledge Graph")}</span>
          </button>

          <button
            data-testid="nav-notes"
            onClick={() => setView('notes')}
            aria-label={notesStatusLabel}
            title={notesStatusLabel}
            className={sidebarNavRowClass(currentView === 'notes')}
          >
            <span className="yunbao-g2-sidebar-nav-icon-slot">
              <YunbaoIcon
                name="edit_note"
                role="navigation"
                className={`${
                  notesBackgroundStatus === 'running'
                    ? 'yunbao-icon-breathe is-running'
                    : ''
                }`}
              />
              {notesBackgroundStatus !== 'idle' ? (
                <span
                  className="yunbao-notes-status-dot"
                  data-state={notesBackgroundStatus}
                  aria-hidden
                />
              ) : null}
            </span>
            <span className="yunbao-g2-sidebar-nav-label">{t("Notes")}</span>
          </button>
          <button data-testid="nav-experts" onClick={() => setView('experts')}
            aria-label="专家" className={sidebarNavRowClass(currentView === 'experts')}>
            <YunbaoIcon name="person" role="navigation" />
            <span className="yunbao-g2-sidebar-nav-label">专家</span>
          </button>
        </div>

        <div className="yunbao-g2-sidebar-section">
          <span className="yunbao-g2-sidebar-section-title">
            {t('Projects')}
          </span>
          <div className="yunbao-g2-sidebar-section-actions">
            <SidebarViewMenu
              viewMode={sessionViewMode}
              sortMode={workspaceSortMode}
              onViewModeChange={updateSessionViewMode}
              onSortModeChange={updateWorkspaceSortMode}
              onOpenSessionAdmin={() => setSessionAdminOpen(true)}
            />
            <IconButton
              size="sm"
              label={t('New project group')}
              data-testid="nav-new-repo-group"
              title={t('New project group')}
              onClick={() => onCreateRepositoryGroup?.()}
            >
              <YunbaoIcon name="list_tree" role="control" />
            </IconButton>
            <IconButton
              size="sm"
              label={t('Add project folder')}
              data-testid="nav-add-workspace"
              title={t('Add project folder')}
              onClick={() => onAddWorkspace?.()}
            >
              <YunbaoIcon name="create_new_folder" role="control" />
            </IconButton>
          </div>
        </div>

        <nav className="yunbao-g2-sidebar-scroll">
          {sessionIndexNotice && <div className="yunbao-g2-sidebar-empty">{sessionIndexNotice}</div>}
          {sessionViewMode === 'flat' ? (
            flatSessions.length === 0 ? !sessionIndexNotice && (
              <p className="yunbao-g2-sidebar-empty">
                {t('No sessions')}
              </p>
            ) : (
              <div className="yunbao-g2-sidebar-flat-list">
                {flatSessions.map(renderSessionRow)}
              </div>
            )
          ) : (
            <>
              {workspaces.length === 0 && repositoryGroups.length === 0 && (
                <p className="yunbao-g2-sidebar-empty">
                  {t('No repositories yet. Use Add project folder or Authorize workspace to begin.')}
                </p>
              )}
              {visibleGroups.map((group) => {
            const groupCollapsed = group.collapsed;
            const groupWorkspaces = sortSidebarWorkspaces(
              group.workspace_ids
                .map((workspaceId) => workspaces.find((item) => item.id === workspaceId))
                .filter((item): item is WorkspaceInfo => Boolean(item)),
              workspaceActivityById,
              workspaceSortMode,
            );
            const isDragOver = dragOverGroupId === group.id;

            return (
              <div
                key={group.id}
                className={`yunbao-g2-sidebar-group ${isDragOver ? 'is-drag-over' : ''}`}
                data-testid={`repo-group-${group.id}`}
                data-drop-group-id={group.id}
              >
                <button
                  type="button"
                  data-testid={`repo-group-toggle-${group.id}`}
                  data-drop-group-id={group.id}
                  onClick={() => onToggleRepositoryGroup?.(group.id, !groupCollapsed)}
                  onContextMenu={(e) => handleContextMenu(e, 'group', group.id)}
                  aria-label={group.name}
                  className="yunbao-g2-sidebar-group-row"
                >
                  <span className="yunbao-g2-sidebar-icon-slot" aria-hidden>
                    <YunbaoIcon name="list_tree" />
                  </span>
                  <span className="yunbao-g2-sidebar-group-title">
                    {group.name}
                  </span>
                  <YunbaoIcon
                    name="chevron_right"
                    className={`yunbao-g2-sidebar-group-chevron ${groupCollapsed ? '' : 'is-open'}`}
                  />
                </button>
                {!groupCollapsed && (
                  <div
                    className="yunbao-g2-sidebar-group-children"
                    data-drop-group-id={group.id}
                    onDragOver={(e) => {
                      if (!e.dataTransfer.types.includes(REORDER_MIME)) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      // 命中 group 内某行 → 算插入 index；命中空白 → 末尾
                      const idx = computeReorderIndex(e.clientY, group.id);
                      if (idx !== reorderDropIndex || group.id !== reorderScope) {
                        setReorderDropIndex(idx);
                        setReorderScope(group.id);
                      }
                    }}
                    onDragLeave={(e) => {
                      const related = e.relatedTarget as Node | null;
                      if (related && e.currentTarget.contains(related)) return;
                      if (reorderScope === group.id) {
                        setReorderDropIndex(null);
                        setReorderScope(null);
                      }
                    }}
                    onDrop={(e) => {
                      if (!e.dataTransfer.types.includes(REORDER_MIME)) return;
                      e.preventDefault();
                      const draggedId = e.dataTransfer.getData(REORDER_MIME);
                      const idx = computeReorderIndex(e.clientY, group.id);
                      commitReorderInGroup(group.id, draggedId, idx);
                      setReorderDropIndex(null);
                      setReorderScope(null);
                    }}
                  >
                    {groupWorkspaces.length === 0 ? (
                      <p className="yunbao-g2-sidebar-empty is-inline">
                        {t('No projects in this group yet')}
                      </p>
                    ) : (
                      groupWorkspaces.map((repo, idx) => (
                        <div key={repo.id} className="yunbao-g2-sidebar-reorder-slot">
                          <ReorderDropIndicator
                            active={reorderDropIndex === idx && reorderScope === group.id}
                          />
                          {renderWorkspaceRow(repo)}
                        </div>
                      ))
                    )}
                    <ReorderDropIndicator
                      active={reorderDropIndex === groupWorkspaces.length && reorderScope === group.id}
                    />
                  </div>
                )}
              </div>
            );
          })}
          {showDefaultGroup && (() => {
            const isDragOver = dragOverGroupId === '__default__';
            return (
              <div
                className={`yunbao-g2-sidebar-group ${isDragOver ? 'is-drag-over' : ''}`}
                data-testid="repo-group-default"
                data-drop-group-id="__default__"
              >
                <button
                  type="button"
                  data-testid="repo-group-default-toggle"
                  data-drop-group-id="__default__"
                  onClick={() => setDefaultGroupCollapsed(!defaultGroupCollapsed)}
                  aria-label={t('Default Group')}
                  className="yunbao-g2-sidebar-group-row"
                >
                  <span className="yunbao-g2-sidebar-icon-slot" aria-hidden>
                    <YunbaoIcon name="list_tree" />
                  </span>
                  <span className="yunbao-g2-sidebar-group-title">
                    {t('Default Group')}
                  </span>
                  <YunbaoIcon
                    name="chevron_right"
                    className={`yunbao-g2-sidebar-group-chevron ${defaultGroupCollapsed ? '' : 'is-open'}`}
                  />
                </button>
                {!defaultGroupCollapsed && (
                  <div
                    className="yunbao-g2-sidebar-group-children"
                    data-drop-group-id="__default__"
                    onDragOver={(e) => {
                      if (!e.dataTransfer.types.includes(REORDER_MIME)) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      const idx = computeReorderIndex(e.clientY, '__default__');
                      if (idx !== reorderDropIndex || '__default__' !== reorderScope) {
                        setReorderDropIndex(idx);
                        setReorderScope('__default__');
                      }
                    }}
                    onDragLeave={(e) => {
                      const related = e.relatedTarget as Node | null;
                      if (related && e.currentTarget.contains(related)) return;
                      if (reorderScope === '__default__') {
                        setReorderDropIndex(null);
                        setReorderScope(null);
                      }
                    }}
                    onDrop={(e) => {
                      if (!e.dataTransfer.types.includes(REORDER_MIME)) return;
                      e.preventDefault();
                      const draggedId = e.dataTransfer.getData(REORDER_MIME);
                      const idx = computeReorderIndex(e.clientY, '__default__');
                      commitReorderInGroup('__default__', draggedId, idx);
                      setReorderDropIndex(null);
                      setReorderScope(null);
                    }}
                  >
                    {ungroupedWorkspaces.length === 0 ? (
                      <p className="yunbao-g2-sidebar-empty is-inline">
                        {t('No projects in this group yet')}
                      </p>
                    ) : (
                      ungroupedWorkspaces.map((repo, idx) => (
                        <div key={repo.id} className="yunbao-g2-sidebar-reorder-slot">
                          <ReorderDropIndicator
                            active={reorderDropIndex === idx && reorderScope === '__default__'}
                          />
                          {renderWorkspaceRow(repo)}
                        </div>
                      ))
                    )}
                    <ReorderDropIndicator
                      active={reorderDropIndex === ungroupedWorkspaces.length && reorderScope === '__default__'}
                    />
                  </div>
                )}
              </div>
            );
              })()}
            </>
          )}
        </nav>

        {isWindows ? (
        <div className="yunbao-g2-sidebar-footer is-windows">
          <div className="yunbao-g2-sidebar-footer-row">
            <button
              data-testid="nav-settings"
              onClick={() => setView('settings')}
              aria-label={t('Settings')}
              className={`${sidebarNavRowClass(currentView === 'settings')} is-centered`}
            >
              <YunbaoIcon name={NAV_CONFIG.settings.icon} role="navigation" />
              <span className="yunbao-g2-sidebar-settings-label">{t('Settings')}</span>
            </button>
          </div>
        </div>
        ) : (
        <div className="yunbao-g2-sidebar-footer">
          <button
            data-testid="nav-settings"
            onClick={() => setView('settings')}
            aria-label={t('Settings')}
            className={sidebarNavRowClass(currentView === 'settings')}
          >
            <span className="yunbao-g2-sidebar-icon-slot" aria-hidden>
              <YunbaoIcon name={NAV_CONFIG.settings.icon} role="navigation" />
            </span>
            <span className="yunbao-g2-sidebar-settings-label">{t('Settings')}</span>
          </button>
        </div>
        )}
      </div>
      {contextMenu ? createPortal(
        <G2Menu
          ref={contextMenuRef}
          className="yunbao-g2-sidebar-context-menu"
          style={{
            '--yunbao-sidebar-context-top': `${contextMenu.y}px`,
            '--yunbao-sidebar-context-left': `${contextMenu.x}px`,
          } as CSSProperties}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={handleContextMenuKey}
        >
          {contextMenu.type === 'group' && (
            <>
              <G2MenuItem
                onClick={() => {
                  const { targetId } = contextMenu;
                  setContextMenu(null);
                  onRenameRepositoryGroup?.(targetId);
                }}
              >
                <YunbaoIcon name="edit" className="" />
                {t('Rename')}
              </G2MenuItem>
              <G2MenuItem
                danger
                onClick={() => {
                  const { targetId } = contextMenu;
                  setContextMenu(null);
                  onDeleteRepositoryGroup?.(targetId);
                }}
              >
                <YunbaoIcon name="delete" className="" />
                {t('Delete Group')}
              </G2MenuItem>
            </>
          )}

          {contextMenu.type === 'workspace' && (
            <>
              <div className="yunbao-g2-sidebar-submenu-host"
                onMouseEnter={() => setSubmenuOpen(true)}
                onMouseLeave={() => { if (!submenuRef.current?.contains(document.activeElement)) setSubmenuOpen(false); }}>
                <G2MenuItem className="yunbao-g2-sidebar-submenu-trigger"
                  aria-haspopup="menu" aria-expanded={submenuOpen}
                  ref={(element: HTMLButtonElement | null) => { submenuTriggerRef.current = element; }}
                  onClick={() => { focusSubmenuRef.current = true; setSubmenuOpen(open => !open); }}>
                  <span className="yunbao-g2-sidebar-submenu-label">
                    <YunbaoIcon name="folder_shared" />
                    {t('Move to Group')}
                  </span>
                  <YunbaoIcon name="chevron_right" />
                </G2MenuItem>
                {submenuOpen ? <G2Menu ref={submenuRef} className="yunbao-g2-sidebar-submenu">
                  <G2MenuItem
                    onClick={() => {
                      onMoveWorkspaceToGroup?.(contextMenu.targetId, '__default__');
                      setContextMenu(null);
                    }}
                  >
                    <YunbaoIcon name="folder_special" />
                    {t('Default Group')}
                  </G2MenuItem>
                  {repositoryGroups.map((g) => (
                    <G2MenuItem
                      key={g.id}
                      onClick={() => {
                        onMoveWorkspaceToGroup?.(contextMenu.targetId, g.id);
                        setContextMenu(null);
                      }}
                    >
                      <YunbaoIcon name="folder_special" />
                      {g.name}
                    </G2MenuItem>
                  ))}
                </G2Menu> : null}
              </div>

              <G2MenuItem
                danger
                onClick={() => {
                  const { targetId } = contextMenu;
                  setContextMenu(null);
                  onDeleteWorkspace?.(targetId);
                }}
              >
                <YunbaoIcon name="delete" className="" />
                {t('Delete')}
              </G2MenuItem>
            </>
          )}

          {contextMenu.type === 'session' && (() => {
            const target = sessions.find((s) => s.run_id === contextMenu.targetId);
            const archived = Boolean(target?.archived);
            return (
              <>
                <G2MenuItem
                  onClick={() => {
                    const { targetId } = contextMenu;
                    setContextMenu(null);
                    onTogglePinSession?.(targetId);
                  }}
                >
                  <YunbaoIcon name="push_pin" className="" />
                  {pinnedSessionIdSet.has(contextMenu.targetId) ? '取消置顶' : '置顶'}
                </G2MenuItem>
                {/* #72 重命名（Image#149）：就地 inline 改名，手动定名后 autoTitle 不再覆盖 */}
                <G2MenuItem
                  onClick={() => {
                    const { targetId } = contextMenu;
                    setContextMenu(null);
                    setSessionRenaming({ runId: targetId, value: target ? sessionLabel(target) : '' });
                  }}
                >
                  <YunbaoIcon name="edit" className="" />
                  {t('Rename')}
                </G2MenuItem>
                {/* #51 归档（云宝语义）：只读+云图隐藏，数据永久保留可恢复 */}
                <G2MenuItem
                  onClick={() => {
                    const { targetId } = contextMenu;
                    setContextMenu(null);
                    onArchiveSession?.(targetId, !archived);
                  }}
                >
                  <YunbaoIcon name="archive" className="" />
                  {archived ? '取消归档' : '归档'}
                </G2MenuItem>
                <G2MenuItem
                  danger
                  onClick={() => {
                    const { targetId } = contextMenu;
                    setContextMenu(null);
                    onDeleteSession?.(targetId);
                  }}
                >
                  <YunbaoIcon name="delete" className="" />
                  {t('Delete')}
                </G2MenuItem>
              </>
            );
          })()}
        </G2Menu>,
        document.body,
      ) : null}
    </aside>
    {searchDialogOpen || sessionAdminOpen ? (
      <SidebarSearchDialog
        key={sessionAdminOpen ? 'manage' : 'search'}
        mode={sessionAdminOpen ? 'manage' : 'search'}
        sessionIndexNotice={sessionIndexNotice}
        sessions={sessions.filter((session) => (
          !isNotesSession(session, notesRunIds)
        ))}
        workspaces={workspaces}
        activeId={activeSessionId}
        onSelect={(session) => onSelectSession?.(session)}
        onSelectWorkspace={(workspaceId) => onSelectWorkspace?.(workspaceId)}
        onClose={() => { setSearchDialogOpen(false); setSessionAdminOpen(false); }}
        onArchive={onManageSessionArchive}
      />
    ) : null}
    </>
  );
};

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useLanguage } from './LanguageContext';
import { IconButton } from './ui/IconButton';
import { G2Menu, G2MenuItem, G2MenuSeparator } from './ui/G2Menu';
import { G2IconGlyph } from './ui/G2IconGlyph';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { WindowChrome } from './ui/WindowChrome';
import { Banner } from './ui/Banner';
import { copySessionText } from '../services/sessionMarkdown';
import type { SessionRecord } from '../services/runApi';
import {
  cleanSessionDisplayTitle,
  sessionDisplayTitle,
} from '../services/sessionDisplayTitle';

interface HeaderTaskContext {
  sessions: SessionRecord[];
  currentRunId: string;
}

export interface HeaderSessionActions {
  sessionId: string;
  archived: boolean;
  pinned: boolean;
  archiveDisabled?: boolean;
  onCopyAll: () => void | Promise<void>;
  onCopyFinalSummary: () => void | Promise<void>;
  onTogglePin: () => void | Promise<void>;
  onRename: () => void | Promise<void>;
  onFork: () => void | Promise<void>;
  onExport: () => void | Promise<void | string>;
  onArchive: () => void | Promise<void>;
  onRestore: () => void | Promise<void>;
}

interface HeaderProps {
  currentFlow: string;
  workspaceName?: string;
  onPickWorkspace?: () => void;
  folders?: any[];
  taskContext?: HeaderTaskContext;
  sessionActions?: HeaderSessionActions;
  panelOpen: boolean;
  onOpenPanel: () => void;
}

/**
 * Session actions belong to the breadcrumb menu. Product destinations are
 * selected inside the existing workspace panel, opened by the trailing button.
 */
export const Header: React.FC<HeaderProps> = ({
  currentFlow,
  workspaceName,
  onPickWorkspace,
  folders,
  taskContext,
  sessionActions,
  panelOpen,
  onOpenPanel,
}) => {
  const { t } = useLanguage();
  const parentFolder = folders?.find((folder) =>
    folder.items.some((item: { name: string }) => item.name === currentFlow),
  );
  const parentLabel = workspaceName
    || (parentFolder
      ? parentFolder.name.charAt(0).toUpperCase() + parentFolder.name.slice(1)
      : 'Workspace');

  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [copiedAction, setCopiedAction] = useState<'all' | 'final' | 'id' | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState('');
  const [actionNotice, setActionNotice] = useState('');
  const actionScope = useRef({ sessionId: sessionActions?.sessionId });
  if (actionScope.current.sessionId !== sessionActions?.sessionId) {
    actionScope.current = { sessionId: sessionActions?.sessionId };
  }
  const pendingAction = useRef<object | null>(null);
  const headerMenuRef = useRef<HTMLDivElement>(null);
  const headerMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const headerMenuSurfaceRef = useRef<HTMLDivElement>(null);
  const [headerMenuPosition, setHeaderMenuPosition] = useState({
    top: 0,
    left: 0,
    transformOrigin: 'top left',
    shift: '-2px',
  });
  const copiedResetRef = useRef<number | null>(null);

  useEffect(() => {
    pendingAction.current = null;
    setActionPending(false);
    setActionError('');
    setActionNotice('');
    setCopiedAction(null);
    setHeaderMenuOpen(false);
    if (copiedResetRef.current !== null) window.clearTimeout(copiedResetRef.current);
  }, [sessionActions?.sessionId]);

  const taskSessions = taskContext?.sessions ?? [];
  const rootSession = taskSessions.find((session) => (session.segment ?? 1) === 1) ?? taskSessions[0];
  const activeSession = taskSessions.find((session) => session.run_id === taskContext?.currentRunId)
    ?? rootSession;
  const taskTitle = activeSession
    ? sessionDisplayTitle(activeSession)
    : (cleanSessionDisplayTitle(currentFlow) || '新建会话');

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const insideMenu = Boolean(headerMenuRef.current?.contains(event.target as Node));
      if (!insideMenu) setHeaderMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !headerMenuOpen) return;
      event.preventDefault();
      event.stopPropagation();
      setHeaderMenuOpen(false);
      headerMenuTriggerRef.current?.focus();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [headerMenuOpen]);

  useLayoutEffect(() => {
    if (!headerMenuOpen) return undefined;

    const positionMenu = () => {
      const trigger = headerMenuTriggerRef.current;
      const menu = headerMenuSurfaceRef.current;
      if (!trigger || !menu) return;

      const rect = trigger.getBoundingClientRect();
      const gap = 4;
      const inset = 8;
      const menuWidth = headerMenuSurfaceRef.current?.offsetWidth ?? 0;
      const menuHeight = headerMenuSurfaceRef.current?.offsetHeight ?? 0;
      let top = rect.bottom + gap;
      let vertical = 'top';
      if (top + menuHeight > window.innerHeight - inset) {
        top = Math.max(inset, rect.top - menuHeight - gap);
        vertical = 'bottom';
      }
      let left = rect.left;
      let horizontal = 'left';
      if (left + menuWidth > window.innerWidth - inset) {
        left = Math.max(inset, rect.right - menuWidth);
        horizontal = 'right';
      }
      setHeaderMenuPosition({
        top: Math.round(top),
        left: Math.round(left),
        transformOrigin: `${vertical} ${horizontal}`,
        shift: vertical === 'bottom' ? '2px' : '-2px',
      });
    };

    positionMenu();
    window.addEventListener('resize', positionMenu);
    return () => window.removeEventListener('resize', positionMenu);
  }, [headerMenuOpen, actionPending, actionError, actionNotice, copiedAction]);

  useEffect(() => () => {
    if (copiedResetRef.current !== null) window.clearTimeout(copiedResetRef.current);
  }, []);

  const invokeSessionAction = async (
    callback: () => void | Promise<void | string>,
    copied?: 'all' | 'final' | 'id',
  ) => {
    if (pendingAction.current) return;
    const scope = actionScope.current;
    const request = {};
    pendingAction.current = request;
    setActionPending(true);
    setActionError('');
    setActionNotice('');
    setCopiedAction(null);
    if (copiedResetRef.current !== null) window.clearTimeout(copiedResetRef.current);
    try {
      const result = await callback();
      if (scope !== actionScope.current) return;
      if (typeof result === 'string') {
        setActionNotice(result);
        return;
      }
      if (!copied) {
        setHeaderMenuOpen(false);
        return;
      }
      setCopiedAction(copied);
      if (copiedResetRef.current !== null) window.clearTimeout(copiedResetRef.current);
      copiedResetRef.current = window.setTimeout(() => setCopiedAction(null), 1000);
    } catch (error) {
      if (scope === actionScope.current) {
        setActionError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (pendingAction.current === request) {
        pendingAction.current = null;
        setActionPending(false);
      }
    }
  };

  const copySessionId = () => {
    if (!sessionActions) return;
    void invokeSessionAction(() => copySessionText(sessionActions.sessionId), 'id');
  };

  const startWindowDrag = (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || event.defaultPrevented) return;
    const target = event.target as Element | null;
    const nativePath = typeof event.nativeEvent.composedPath === 'function'
      ? event.nativeEvent.composedPath()
      : [];
    const cameFromNoDragSurface = nativePath.some((entry) => (
      entry instanceof Element
      && (
        entry.matches('[data-no-window-drag], [data-header-menu]')
        || Boolean(entry.closest('[data-no-window-drag], [data-header-menu]'))
      )
    ));
    if (
      cameFromNoDragSurface
      || target?.closest(
        'button, a, input, textarea, select, [role="button"], [role="menuitem"], '
        + '[data-no-window-drag], [data-header-menu]',
      )
    ) return;
    void getCurrentWindow().startDragging().catch(() => {});
  };

  return (
    <WindowChrome
      data-header-layout="g2-breadcrumb-overflow"
      onPointerDown={startWindowDrag}
      className="yunbao-chat-header"
    >
      <div
        className="yunbao-chat-breadcrumb"
        title={`${t(parentLabel)} / ${t(taskTitle)}`}
      >
        {onPickWorkspace ? (
          <button
            type="button"
            className="yunbao-chat-breadcrumb-workspace"
            onClick={onPickWorkspace}
            data-no-window-drag
          >
            {t(parentLabel)}
          </button>
        ) : (
          <span className="yunbao-chat-breadcrumb-workspace">{t(parentLabel)}</span>
        )}
        <span className="yunbao-chat-breadcrumb-separator" aria-hidden>/</span>
        <span className="yunbao-chat-breadcrumb-session">{t(taskTitle)}</span>
      </div>

      <div ref={headerMenuRef} className="yunbao-chat-header__menu-host" data-no-window-drag>
        <IconButton
          ref={headerMenuTriggerRef}
          size="sm"
          label="会话选项"
          data-testid="header-overflow-trigger"
          aria-haspopup="menu"
          aria-expanded={headerMenuOpen}
          className={headerMenuOpen ? 'is-open' : ''}
          onClick={() => setHeaderMenuOpen((open) => !open)}
        >
          <YunbaoIcon name="more_horiz" role="control" />
        </IconButton>

        {headerMenuOpen ? (
          <G2Menu
            ref={headerMenuSurfaceRef}
            aria-label="会话选项"
            data-header-menu
            data-surface-contract="popover"
            className="yunbao-header-menu"
            style={{
              '--g2-header-menu-top': `${headerMenuPosition.top}px`,
              '--g2-header-menu-left': `${headerMenuPosition.left}px`,
              '--g2-header-menu-origin': headerMenuPosition.transformOrigin,
              '--menu-pop-shift': headerMenuPosition.shift,
            } as React.CSSProperties}
          >
            {sessionActions ? (
              <>
                <G2MenuItem
                  disabled={actionPending}
                  title="保留的对话正文，不含工具原始输出与附件文件"
                  onClick={() => invokeSessionAction(sessionActions.onCopyAll, 'all')}
                >
                  <YunbaoIcon name={copiedAction === 'all' ? 'check' : 'content_copy'} role="control" />
                  <span className="yunbao-header-menu-label">复制对话为 Markdown</span>
                </G2MenuItem>
                <G2MenuItem
                  disabled={actionPending}
                  onClick={() => invokeSessionAction(sessionActions.onCopyFinalSummary, 'final')}
                >
                  <YunbaoIcon name={copiedAction === 'final' ? 'check' : 'description'} role="control" />
                  <span className="yunbao-header-menu-label">复制最后完整回复</span>
                </G2MenuItem>
                <G2MenuSeparator />
                <G2MenuItem disabled={actionPending} onClick={copySessionId}>
                  <YunbaoIcon name={copiedAction === 'id' ? 'check' : 'content_copy'} role="control" />
                  <span className="yunbao-header-menu-label">复制 Session ID</span>
                </G2MenuItem>
                <G2MenuItem disabled={actionPending} onClick={() => invokeSessionAction(sessionActions.onTogglePin)}>
                  <YunbaoIcon name="push_pin" role="control" />
                  <span className="yunbao-header-menu-label">
                    {sessionActions.pinned ? '取消置顶' : '置顶'}
                  </span>
                </G2MenuItem>
                <G2MenuItem disabled={actionPending} onClick={() => invokeSessionAction(sessionActions.onRename)}>
                  <YunbaoIcon name="edit" role="control" />
                  <span className="yunbao-header-menu-label">重命名</span>
                </G2MenuItem>
                <G2MenuItem disabled={actionPending} onClick={() => invokeSessionAction(sessionActions.onFork)}>
                  <YunbaoIcon name="fork_right" role="control" />
                  <span className="yunbao-header-menu-label">分叉会话</span>
                </G2MenuItem>
                <G2MenuItem disabled={actionPending} title="导出保留的对话正文；不是完整任务备份" onClick={() => invokeSessionAction(sessionActions.onExport)}>
                  <YunbaoIcon name="download" role="control" />
                  <span className="yunbao-header-menu-label">导出对话为 Markdown</span>
                </G2MenuItem>
                {sessionActions.archived ? (
                  <G2MenuItem disabled={actionPending} onClick={() => invokeSessionAction(sessionActions.onRestore)}>
                    <YunbaoIcon name="undo" role="control" />
                    <span className="yunbao-header-menu-label">取消归档</span>
                  </G2MenuItem>
                ) : (
                  <G2MenuItem disabled={actionPending || sessionActions.archiveDisabled}
                    title={sessionActions.archiveDisabled ? '请先停止并核对任务，再归档会话' : '收起会话，不代表任务完成'}
                    onClick={() => invokeSessionAction(sessionActions.onArchive)}>
                    <YunbaoIcon name="archive" role="control" />
                    <span className="yunbao-header-menu-label">归档会话</span>
                  </G2MenuItem>
                )}
                {actionPending ? <Banner>正在处理…</Banner> : null}
                {copiedAction ? <Banner>已复制</Banner> : null}
                {actionError ? <Banner variant="danger">{actionError}</Banner> : null}
                {actionNotice ? <Banner>{actionNotice}</Banner> : null}
              </>
            ) : null}
          </G2Menu>
        ) : null}

      </div>

      <span className="yunbao-chat-header__spacer" aria-hidden />

      {!panelOpen ? (
        <IconButton
          size="sm"
          label="打开侧栏"
          data-testid="header-panel-trigger"
          className="yunbao-chat-header__panel-trigger"
          onClick={() => {
            onOpenPanel();
            requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-panel-hide]')?.focus());
          }}
          data-no-window-drag
        >
          <G2IconGlyph name="right-panel-expand" size={14} aria-hidden />
        </IconButton>
      ) : null}
    </WindowChrome>
  );
};

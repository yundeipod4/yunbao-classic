import { useMemo, useState, type ReactNode } from 'react';

import type { SessionRecord } from '../../services/runApi';
import { sessionActivityAt } from '../../services/runApi';
import type { WorkspaceInfo } from '../../services/workspaceApi';
import { sessionDisplayTitle } from '../../services/sessionDisplayTitle';
import { G2Menu, G2MenuItem, G2MenuSeparator } from '../ui/G2Menu';
import { IconButton } from '../ui/IconButton';
import { YunbaoIcon } from '../ui/YunbaoIcon';
import { G2BottomSheet } from './G2BottomSheet';

type G2MobileSwitcherSheetProps = {
  open: boolean;
  workspaces: WorkspaceInfo[];
  sessions: SessionRecord[];
  activeWorkspaceId: string | null;
  activeSessionId: string;
  sessionIndexNotice?: ReactNode;
  loadingSessionId?: string | null;
  onClose: () => void;
  onCreate: () => void;
  onAddWorkspace: () => void;
  onCreateInWorkspace: (workspaceId: string) => void;
  onSelectWorkspace: (workspaceId: string) => void;
  onSelectSession: (session: SessionRecord) => void;
  onRenameSession: (runId: string, title: string) => void;
  onArchiveSession: (runId: string) => void;
  onDeleteSession: (runId: string) => void;
  onDeleteWorkspace: (workspaceId: string) => void;
};

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const minutes = Math.max(1, Math.floor(diffMs / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** React port of fixed G2 MobileSwitcherSheet; callbacks retain Yunbao behavior. */
export function G2MobileSwitcherSheet({
  open,
  workspaces,
  sessions,
  activeWorkspaceId,
  activeSessionId,
  loadingSessionId = null,
  sessionIndexNotice,
  onClose,
  onCreate,
  onAddWorkspace,
  onCreateInWorkspace,
  onSelectWorkspace,
  onSelectSession,
  onRenameSession,
  onArchiveSession,
  onDeleteSession,
  onDeleteWorkspace,
}: G2MobileSwitcherSheetProps) {
  const [collapsedWorkspaceIds, setCollapsedWorkspaceIds] = useState<Set<string>>(() => new Set());
  const [sessionMenuId, setSessionMenuId] = useState<string | null>(null);
  const [workspaceMenuId, setWorkspaceMenuId] = useState<string | null>(null);

  const sessionsByWorkspace = useMemo(() => {
    const grouped = new Map<string, SessionRecord[]>();
    for (const workspace of workspaces) grouped.set(workspace.id, []);
    for (const session of sessions) {
      const workspaceId = session.workspace_id
        || workspaces.find((candidate) => candidate.name === session.workspace_name)?.id
        || activeWorkspaceId;
      if (!workspaceId || !grouped.has(workspaceId)) continue;
      grouped.get(workspaceId)?.push(session);
    }
    for (const rows of grouped.values()) {
      rows.sort((left, right) => sessionActivityAt(right).localeCompare(sessionActivityAt(left)));
    }
    return grouped;
  }, [activeWorkspaceId, sessions, workspaces]);

  const closeMenus = () => {
    setSessionMenuId(null);
    setWorkspaceMenuId(null);
  };

  const toggleWorkspace = (workspaceId: string) => {
    setCollapsedWorkspaceIds((current) => {
      const next = new Set(current);
      if (next.has(workspaceId)) next.delete(workspaceId);
      else next.add(workspaceId);
      return next;
    });
    closeMenus();
  };

  const selectSession = (session: SessionRecord) => {
    onSelectSession(session);
    onClose();
  };

  const create = () => {
    onCreate();
    onClose();
  };

  const createInWorkspace = (workspaceId: string) => {
    onCreateInWorkspace(workspaceId);
    onClose();
  };

  return (
    <G2BottomSheet open={open} label="项目与会话" onClose={onClose}>
      <button type="button" className="g2-mobile-switcher-action" onClick={create}>
        <YunbaoIcon name="new_task" role="control" />
        新任务
      </button>
      <button
        type="button"
        className="g2-mobile-switcher-action is-secondary"
        onClick={() => {
          onAddWorkspace();
          onClose();
        }}
      >
        <YunbaoIcon name="folder" role="control" />
        添加项目
      </button>

      <div className="g2-mobile-switcher-list">
        {sessionIndexNotice}
        {workspaces.length === 0 ? (
          <p className="g2-mobile-switcher-empty">尚未添加项目</p>
        ) : workspaces.map((workspace) => {
          const collapsed = collapsedWorkspaceIds.has(workspace.id);
          const workspaceSessions = sessionsByWorkspace.get(workspace.id) ?? [];
          return (
            <section className="g2-mobile-switcher-group" key={workspace.id}>
              <div
                className={`g2-mobile-switcher-workspace${workspace.id === activeWorkspaceId ? ' is-active' : ''}`}
                onClick={() => {
                  onSelectWorkspace(workspace.id);
                  toggleWorkspace(workspace.id);
                }}
              >
                <YunbaoIcon name={collapsed ? 'folder_special' : 'folder_open'} role="control" />
                <span className="g2-mobile-switcher-workspace-copy">
                  <strong>{workspace.name}</strong>
                  <span>{workspace.workspace_path}</span>
                </span>
                <IconButton
                  size="lg"
                  label="项目选项"
                  className="g2-mobile-switcher-menu-trigger"
                  onClick={(event) => {
                    event.stopPropagation();
                    setWorkspaceMenuId((current) => current === workspace.id ? null : workspace.id);
                    setSessionMenuId(null);
                  }}
                >
                  <YunbaoIcon name="more_horiz" role="empty" />
                </IconButton>
                <IconButton
                  size="lg"
                  label="在项目中新建任务"
                  className="g2-mobile-switcher-add"
                  onClick={(event) => {
                    event.stopPropagation();
                    createInWorkspace(workspace.id);
                  }}
                >
                  <YunbaoIcon name="add" role="empty" />
                </IconButton>
                {workspaceMenuId === workspace.id ? (
                  <G2Menu className="g2-mobile-switcher-menu is-workspace" onClick={(event) => event.stopPropagation()}>
                    <G2MenuItem
                      size="lg"
                      onClick={() => {
                        void navigator.clipboard?.writeText(workspace.workspace_path);
                        closeMenus();
                      }}
                    >
                      复制路径
                    </G2MenuItem>
                    <G2MenuSeparator />
                    <G2MenuItem
                      size="lg"
                      danger
                      onClick={() => {
                        closeMenus();
                        onDeleteWorkspace(workspace.id);
                      }}
                    >
                      删除项目
                    </G2MenuItem>
                  </G2Menu>
                ) : null}
              </div>

              {!collapsed ? (
                <div>
                  {workspaceSessions.length === 0 ? !sessionIndexNotice && (
                    <p className="g2-mobile-switcher-empty is-small">暂无任务</p>
                  ) : workspaceSessions.map((session) => {
                    const running = session.run_id === activeSessionId && session.status === 'running';
                    const failed = !running && (session.status === 'failed' || session.status === 'cancelled');
                    return (
                      <div
                        key={session.run_id}
                        className={`g2-mobile-switcher-session${session.run_id === activeSessionId ? ' is-current' : ''}`}
                        onClick={() => selectSession(session)}
                      >
                        <span className="g2-mobile-switcher-session-copy">
                          <strong className={`${running ? ' is-running' : ''}${failed ? ' is-failed' : ''}`}>
                            {sessionDisplayTitle(session)}
                          </strong>
                          <span>{formatRelativeTime(sessionActivityAt(session))}</span>
                        </span>
                        {loadingSessionId === session.run_id ? (
                          <YunbaoIcon name="progress_activity" role="metadata" />
                        ) : null}
                        <IconButton
                          size="lg"
                          label="任务选项"
                          className="g2-mobile-switcher-menu-trigger"
                          onClick={(event) => {
                            event.stopPropagation();
                            setSessionMenuId((current) => current === session.run_id ? null : session.run_id);
                            setWorkspaceMenuId(null);
                          }}
                        >
                          <YunbaoIcon name="more_horiz" role="empty" />
                        </IconButton>
                        {sessionMenuId === session.run_id ? (
                          <G2Menu className="g2-mobile-switcher-menu" onClick={(event) => event.stopPropagation()}>
                            <G2MenuItem
                              size="lg"
                              onClick={() => {
                                closeMenus();
                                const next = window.prompt('重命名任务', sessionDisplayTitle(session))?.trim();
                                if (next) onRenameSession(session.run_id, next);
                              }}
                            >
                              重命名
                            </G2MenuItem>
                            <G2MenuItem
                              size="lg"
                              onClick={() => {
                                closeMenus();
                                onArchiveSession(session.run_id);
                              }}
                            >
                              归档
                            </G2MenuItem>
                            <G2MenuSeparator />
                            <G2MenuItem
                              size="lg"
                              danger
                              onClick={() => {
                                closeMenus();
                                onDeleteSession(session.run_id);
                              }}
                            >
                              删除
                            </G2MenuItem>
                          </G2Menu>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </section>
          );
        })}
      </div>
    </G2BottomSheet>
  );
}

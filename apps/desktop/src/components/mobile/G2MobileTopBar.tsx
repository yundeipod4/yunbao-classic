import { IconButton } from '../ui/IconButton';
import { YunbaoIcon } from '../ui/YunbaoIcon';

type G2MobileTopBarProps = {
  workspaceName?: string;
  workspacePath?: string;
  sessionTitle?: string;
  running?: boolean;
  observationDisconnected?: boolean;
  branch?: string;
  sessionCount?: number;
  onOpenSwitcher: () => void;
  onOpenSettings: () => void;
};

function workspaceChip(name: string | undefined, path: string | undefined): string {
  const source = (name || path || '').trim();
  return source.charAt(0).toUpperCase() || 'K';
}

/** G2 controls and title truncation, with Yunbao workspace/session hierarchy. */
export function G2MobileTopBar({
  workspaceName,
  workspacePath,
  sessionTitle = '',
  running = false,
  observationDisconnected = false,
  branch = '',
  sessionCount = 0,
  onOpenSwitcher,
  onOpenSettings,
}: G2MobileTopBarProps) {
  const visibleWorkspaceName = workspaceName || '未选择项目';
  return (
    <header className="g2-mobile-topbar" data-mobile-shell-owner="g2-mobile-topbar">
      <span className="g2-mobile-workspace-chip" aria-hidden>
        {workspaceChip(workspaceName, workspacePath)}
      </span>
      <button
        type="button"
        className="g2-mobile-topbar-middle"
        aria-label="打开项目与会话切换器"
        onClick={onOpenSwitcher}
      >
        <span className="g2-mobile-topbar-path">
          <span className={`g2-mobile-topbar-workspace${sessionTitle ? '' : ' is-solo'}`}>
            {visibleWorkspaceName}
          </span>
          {sessionTitle ? (
            <>
              <span className="g2-mobile-topbar-slash">/</span>
              <strong>{sessionTitle}</strong>
            </>
          ) : null}
          <YunbaoIcon name="expand_more" role="metadata" className="g2-mobile-topbar-caret" />
        </span>
        <span className="g2-mobile-topbar-status">
          <i className={running && !observationDisconnected ? 'is-running' : ''} aria-hidden />
          <span>{observationDisconnected ? '连接已断开' : running ? '运行中' : '空闲'}</span>
          {branch ? <span> · {branch}</span> : null}
          {sessionCount > 0 ? <span> · {sessionCount} 个会话</span> : null}
        </span>
      </button>
      <IconButton size="lg" label="打开移动端设置" onClick={onOpenSettings}>
        <YunbaoIcon name="tune" role="empty" />
      </IconButton>
    </header>
  );
}

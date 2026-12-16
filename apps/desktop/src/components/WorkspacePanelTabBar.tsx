import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
} from 'react';

import { workspaceTools, type WorkspaceDetailTarget } from './workspaceDetail';
import { WorkspacePanelToolItems } from './WorkspacePanelLauncher';
import { useLanguage } from './LanguageContext';
import { G2IconGlyph, type G2IconName } from './ui/G2IconGlyph';
import { IconButton } from './ui/IconButton';
import { G2Menu } from './ui/G2Menu';

type PanelTabPresentation = {
  icon: G2IconName;
  title: string;
};

function basename(path: string): string {
  return path.replaceAll('\\', '/').split('/').filter(Boolean).at(-1) || path;
}

function detailPresentation(
  detail: WorkspaceDetailTarget,
  t: (key: string) => string,
): PanelTabPresentation {
  switch (detail.kind) {
    case 'file':
      return { icon: 'file-text', title: basename(detail.file.name) };
    case 'overview':
    case 'files':
    case 'output':
    case 'diff':
    case 'sideChat':
    case 'handoff':
    case 'annotations':
    case 'currentContext':
    case 'taskNotes': {
      const tool = workspaceTools[detail.kind === 'currentContext' ? 'taskNotes' : detail.kind];
      return { icon: tool.icon, title: t(tool.title) };
    }
    case 'toolDiff':
      return { icon: 'edit', title: t(detail.target.title) };
    case 'agent':
      return { icon: 'robot', title: detail.target.card.title || t('Agent') };
    case 'expert':
      return { icon: 'robot', title: detail.agent.name };
    case 'compaction':
      return { icon: 'list', title: t('Summary') };
    default:
      return { icon: 'file-text', title: t('Preview') };
  }
}

/** Payload refreshes do not select a different tab. No new persisted identity. */
function detailIdentity(detail: WorkspaceDetailTarget | null): string | null {
  if (!detail) return null;
  switch (detail.kind) {
    case 'file': return JSON.stringify([detail.kind, detail.runId, detail.file.name]);
    case 'sideChat': return JSON.stringify([detail.kind, detail.runId]);
    case 'currentContext': return JSON.stringify(['taskNotes', detail.snapshot.runId]);
    case 'taskNotes': return JSON.stringify([detail.kind, detail.runId]);
    case 'handoff': return JSON.stringify([detail.kind, detail.inspectedRunId]);
    case 'agent': return JSON.stringify([detail.kind, detail.target.subtaskId]);
    case 'expert': return JSON.stringify([detail.kind, detail.agent.id]);
    case 'compaction': return JSON.stringify([detail.kind, detail.target.turnId]);
    case 'toolDiff': return JSON.stringify([detail.kind, detail.runId, detail.target.id]);
    default: return detail.kind;
  }
}

/**
 * Active direct-dist PanelTabBar projection. Yunbao keeps the current detail
 * target and Clutch actions; this component alone owns tab geometry, closing,
 * launcher, expansion and panel hiding.
 */
export function WorkspacePanelTabBar({
  sessionRunId,
  detail,
  expanded,
  canExpand,
  onCloseTab,
  onToggleExpanded,
  onHide,
  onOpenSideChat,
  onOpenDiff,
  onOpenAnnotations,
  onOpenTaskNotes,
  onOpenHandoff,
  onOpenOverview,
  onOpenFiles,
  onOpenOutput,
  onSideChatSync,
  sideChatSyncAvailable = false,
}: {
  sessionRunId?: string;
  detail: WorkspaceDetailTarget | null;
  expanded: boolean;
  canExpand: boolean;
  onCloseTab: () => void;
  onToggleExpanded: () => void;
  onHide: () => void;
  onOpenSideChat?: () => void;
  onOpenDiff?: () => void;
  onOpenAnnotations?: () => void;
  onOpenTaskNotes?: () => void;
  onOpenHandoff?: () => void;
  onOpenOverview?: () => void;
  onOpenFiles?: () => void;
  onOpenOutput?: () => void;
  onSideChatSync?: () => void;
  sideChatSyncAvailable?: boolean;
}) {
  const { t } = useLanguage();
  const tab = useMemo(() => detail ? detailPresentation(detail, t) : null, [detail, t]);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const activeDetailId = detailIdentity(detail);

  useEffect(() => {
    setMenuOpen(false);
  }, [activeDetailId, sessionRunId]);

  useLayoutEffect(() => {
    if (!menuOpen) return;
    const menu = addMenuRef.current!;
    const shell = menu.closest('.g2-panel-shell');
    const measure = () => {
      const bottom = Math.min(window.innerHeight, shell?.getBoundingClientRect().bottom ?? window.innerHeight);
      menu.style.maxHeight = `${Math.max(0, bottom - menu.getBoundingClientRect().top - 8)}px`;
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (shell) observer.observe(shell);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return undefined;
    addMenuRef.current?.querySelector<HTMLButtonElement>('.ui-menu-item:not(:disabled)')?.focus();
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (addButtonRef.current?.contains(target) || addMenuRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      setMenuOpen(false);
      addButtonRef.current?.focus();
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menuOpen]);

  const launch = (
    action: (() => void) | undefined,
  ) => {
    setMenuOpen(false);
    addButtonRef.current?.focus();
    action?.();
  };

  const closeOnFocusOutside = (event: FocusEvent<HTMLElement>) => {
    const target = event.relatedTarget as Node | null;
    if (target && (addMenuRef.current?.contains(target) || addButtonRef.current?.contains(target))) return;
    setMenuOpen(false);
  };

  return (
    <div className="g2-workspace-panel-tab-bar" data-surface-owner="g2-panel-tab-bar">
      <div className="g2-workspace-panel-tab-list" role="tablist">
        {tab ? <div className="g2-workspace-panel-tab is-active">
          <button
            type="button"
            className="g2-workspace-panel-tab__main"
            role="tab"
            aria-selected="true"
            title={tab.title}
          >
            <G2IconGlyph name={tab.icon} size={14} />
            <span className="g2-workspace-panel-tab__title">{tab.title}</span>
          </button>
          <button
            type="button"
            className="g2-workspace-panel-tab__close"
            aria-label={t('Close tab')}
            onClick={onCloseTab}
          >
            <G2IconGlyph name="close" size={14} />
          </button>
        </div> : null}
      </div>

      <div className="g2-workspace-panel-tab-tail">
        {detail?.kind === 'sideChat' && sideChatSyncAvailable ? (
          <IconButton
            size="sm"
            label="整理后带回主对话"
            onClick={onSideChatSync}
          >
            <G2IconGlyph name="reply" size={16} />
          </IconButton>
        ) : null}
        <IconButton
          ref={addButtonRef}
          size="sm"
          label={t('New tab')}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((current) => !current)}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            event.preventDefault();
            setMenuOpen(true);
          }}
          onBlur={closeOnFocusOutside}
        >
          <G2IconGlyph name="add" size={16} />
        </IconButton>
        {detail && canExpand ? (
          <IconButton
            size="sm"
            label={expanded ? t('Collapse') : t('Expand')}
            onClick={onToggleExpanded}
          >
            <G2IconGlyph name={expanded ? 'collapse' : 'expand'} size={16} />
          </IconButton>
        ) : null}
        <IconButton size="sm" label={t('Hide panel')} data-panel-hide onClick={() => {
          onHide();
          requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-testid="header-panel-trigger"]')?.focus());
        }}>
          <G2IconGlyph name="right-panel" size={16} />
        </IconButton>
      </div>

      {menuOpen ? (
        <G2Menu
          ref={addMenuRef}
          className="g2-workspace-panel-add-menu"
          onBlur={closeOnFocusOutside}
          onMouseDown={(event) => {
            // WebKit blurs the focused menu item without focusing the clicked
            // button. Keep focus inside until click dispatches the action;
            // otherwise onBlur unmounts the menu before the click can arrive.
            if (event.button === 0) event.preventDefault();
          }}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            event.preventDefault();
            const items = Array.from(addMenuRef.current?.querySelectorAll<HTMLButtonElement>('.ui-menu-item:not(:disabled)') ?? []);
            if (!items.length) return;
            const index = items.indexOf(document.activeElement as HTMLButtonElement);
            const next = event.key === 'ArrowDown' ? index + 1 : index - 1 + items.length;
            items[next % items.length]?.focus();
          }}
        >
          <WorkspacePanelToolItems
            onOpenDiff={onOpenDiff}
            onOpenSideChat={onOpenSideChat}
            onOpenAnnotations={onOpenAnnotations}
            onOpenTaskNotes={onOpenTaskNotes}
            onOpenHandoff={onOpenHandoff}
            menu={{ launch, onOpenOverview, onOpenFiles, onOpenOutput }}
          />
        </G2Menu>
      ) : null}
    </div>
  );
}

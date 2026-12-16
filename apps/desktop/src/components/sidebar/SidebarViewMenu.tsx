import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { createPortal } from 'react-dom';

import type { WorkspaceInfo } from '../../services/workspaceApi';
import { useLanguage } from '../LanguageContext';
import { G2IconGlyph } from '../ui/G2IconGlyph';
import { G2Menu, G2MenuItem, G2MenuSeparator } from '../ui/G2Menu';
import { IconButton } from '../ui/IconButton';

export type SidebarSessionViewMode = 'flat' | 'grouped';
export type SidebarWorkspaceSortMode = 'manual' | 'recent';

export function reorderPinnedSessions(ids: readonly string[], source: string, target: string): string[] {
  if (source === target || !ids.includes(source) || !ids.includes(target)) return [...ids];
  const next = ids.filter(id => id !== source);
  next.splice(next.indexOf(target), 0, source);
  return next;
}

export function sortSidebarWorkspaces<T extends WorkspaceInfo>(
  workspaces: T[],
  activityByWorkspace: ReadonlyMap<string, string>,
  mode: SidebarWorkspaceSortMode,
): T[] {
  if (mode === 'manual') return [...workspaces];
  const manualIndex = new Map(workspaces.map((workspace, index) => [workspace.id, index]));
  return [...workspaces].sort((left, right) => {
    const byActivity = (activityByWorkspace.get(right.id) ?? '')
      .localeCompare(activityByWorkspace.get(left.id) ?? '');
    if (byActivity !== 0) return byActivity;
    return (manualIndex.get(left.id) ?? 0) - (manualIndex.get(right.id) ?? 0);
  });
}

export type SidebarViewMenuProps = {
  viewMode: SidebarSessionViewMode;
  sortMode: SidebarWorkspaceSortMode;
  onViewModeChange: (mode: SidebarSessionViewMode) => void;
  onSortModeChange: (mode: SidebarWorkspaceSortMode) => void;
  onOpenSessionAdmin?: () => void;
};

export function SidebarViewMenu({
  viewMode,
  sortMode,
  onViewModeChange,
  onSortModeChange,
  onOpenSessionAdmin,
}: SidebarViewMenuProps) {
  const { t } = useLanguage();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState({
    top: 0,
    left: 0,
    flipped: false,
  });

  const measure = useCallback(() => {
    const button = buttonRef.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const gap = 4;
    const inset = 8;
    const menuWidth = menuRef.current?.offsetWidth ?? 0;
    const menuHeight = menuRef.current?.offsetHeight ?? 0;
    let top = rect.bottom + gap;
    let flipped = false;
    if (top + menuHeight > window.innerHeight - inset) {
      top = Math.max(inset, rect.top - menuHeight - gap);
      flipped = true;
    }
    let left = rect.right - menuWidth;
    if (left < inset) left = inset;
    left = Math.max(inset, Math.min(left, window.innerWidth - menuWidth - inset));
    setMenuPosition({
      top: Math.round(top),
      left: Math.round(left),
      flipped,
    });
  }, []);

  const close = () => setOpen(false);

  useLayoutEffect(() => {
    if (!open) return undefined;
    measure();
    menuRef.current?.querySelector<HTMLElement>('.ui-menu-item:not(:disabled)')?.focus();
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (buttonRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        buttonRef.current?.focus();
      }
    };
    const onLayout = () => measure();
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onLayout);
    window.addEventListener('scroll', onLayout, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onLayout);
      window.removeEventListener('scroll', onLayout, true);
    };
  }, [measure, open]);

  const menu = open ? (
    <G2Menu
      ref={menuRef}
      className={`g2-sidebar-view-menu${menuPosition.flipped ? ' is-flipped' : ''}`}
      style={{
        '--g2-sidebar-view-menu-top': `${menuPosition.top}px`,
        '--g2-sidebar-view-menu-left': `${menuPosition.left}px`,
      } as CSSProperties}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('.ui-menu-item:not(:disabled)'));
        const index = items.indexOf(document.activeElement as HTMLElement);
        items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      }}
    >
      <div className="g2-sidebar-view-menu__label">{t('View')}</div>
      <G2MenuItem onClick={() => {
        onViewModeChange('flat');
        close();
      }}>
        <G2IconGlyph name="list" size={16} />
        {t('Flat list')}
        <span className="g2-sidebar-view-menu__check">
          {viewMode === 'flat' ? <G2IconGlyph name="check" size={16} /> : null}
        </span>
      </G2MenuItem>
      <G2MenuItem onClick={() => {
        onViewModeChange('grouped');
        close();
      }}>
        <G2IconGlyph name="folder-tree" size={16} />
        {t('Group by workspace')}
        <span className="g2-sidebar-view-menu__check">
          {viewMode === 'grouped' ? <G2IconGlyph name="check" size={16} /> : null}
        </span>
      </G2MenuItem>
      {viewMode === 'grouped' ? (
        <>
          <div className="g2-sidebar-view-menu__label">{t('Sort')}</div>
          <G2MenuItem onClick={() => {
            onSortModeChange('manual');
            close();
          }}>
            <G2IconGlyph name="grip" size={16} />
            {t('Manual order')}
            <span className="g2-sidebar-view-menu__check">
              {sortMode === 'manual' ? <G2IconGlyph name="check" size={16} /> : null}
            </span>
          </G2MenuItem>
          <G2MenuItem onClick={() => {
            onSortModeChange('recent');
            close();
          }}>
            <G2IconGlyph name="clock" size={16} />
            {t('Recent activity')}
            <span className="g2-sidebar-view-menu__check">
              {sortMode === 'recent' ? <G2IconGlyph name="check" size={16} /> : null}
            </span>
          </G2MenuItem>
        </>
      ) : null}
      {onOpenSessionAdmin ? (
        <>
          <G2MenuSeparator />
          <G2MenuItem
            onClick={() => {
              close();
              onOpenSessionAdmin();
            }}
          >
            <G2IconGlyph name="sliders" size={16} />
            {t('Session management')}
          </G2MenuItem>
        </>
      ) : null}
    </G2Menu>
  ) : null;

  return (
    <>
      <IconButton
        ref={buttonRef}
        className="g2-sidebar-view-menu__trigger"
        size="sm"
        label={t('Session view options')}
        title={t('Session view options')}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={(event) => {
          event.stopPropagation();
          setOpen((current) => !current);
        }}
      >
        <G2IconGlyph name="view-switch" size={16} />
      </IconButton>
      {typeof document === 'undefined' ? menu : (menu ? createPortal(menu, document.body) : null)}
    </>
  );
}

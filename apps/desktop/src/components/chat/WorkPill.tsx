import { Children, cloneElement, forwardRef, isValidElement, useLayoutEffect, useRef, useState,
  type ButtonHTMLAttributes, type ReactNode } from 'react';
import { YunbaoIcon, type YunbaoIconName } from '../ui/YunbaoIcon';
import { Pill } from '../ui/Pill';

export type WorkPillProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  icon: YunbaoIconName;
  label: string;
  meta?: ReactNode;
  failed?: number;
  selected?: boolean;
};

export const WorkPill = forwardRef<HTMLButtonElement, WorkPillProps>(function WorkPill({
  icon,
  label,
  meta,
  failed = 0,
  selected = false,
  className = '',
  ...buttonProps
}: WorkPillProps, ref) {
  return (
    <Pill
      ref={ref}
      active={selected}
      data-dock-tab-variant="pill"
      data-selected={selected ? 'true' : 'false'}
      aria-expanded={selected}
      aria-label={label}
      className={`ui-pill ${className}`.trim()}
      {...buttonProps}
    >
      <YunbaoIcon name={icon} role="metadata" />
      <span className="dw-label">{label}</span>
      {meta}
      {failed > 0 ? (
        <span className="dw-failed">
          · {failed}
        </span>
      ) : null}
    </Pill>
  );
});

export type WorkPillRailProps = {
  children: ReactNode;
  hasWork?: boolean;
  layoutKey?: string;
};

type PillMeasure = { key: string; priority: number; expandedWidth: number; collapsedWidth: number };
type PillCollapseState = { collapsed: string[]; collapsedAt: Record<string, number> };

/** Published 2.1.1 qOe: one contraction per layout pass, 48px expansion hysteresis. */
export function resolveWorkPillCollapse(input: PillCollapseState & {
  pills: PillMeasure[]; availableWidth: number; gap: number; dockWidth: number;
}): PillCollapseState {
  const collapsed = new Set(input.collapsed.filter(key =>
    input.dockWidth <= (input.collapsedAt[key] ?? 0) + 48));
  const collapsedAt = { ...input.collapsedAt };
  const width = input.pills.reduce((sum, pill) =>
    sum + (collapsed.has(pill.key) ? pill.collapsedWidth : pill.expandedWidth),
  Math.max(0, input.pills.length - 1) * input.gap);
  if (width > input.availableWidth) {
    const candidate = input.pills.map((pill, index) => ({ pill, index }))
      .sort((a, b) => a.pill.priority - b.pill.priority || b.index - a.index)
      .find(({ pill }) => !collapsed.has(pill.key));
    if (candidate) {
      collapsed.add(candidate.pill.key);
      collapsedAt[candidate.pill.key] = input.dockWidth;
    }
  }
  return { collapsed: input.pills.filter(pill => collapsed.has(pill.key)).map(pill => pill.key), collapsedAt };
}

export function WorkPillRail({ children, hasWork, layoutKey = '' }: WorkPillRailProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const widths = useRef<Record<string, { expanded: number; collapsed: number }>>({});
  const collapsedAt = useRef<Record<string, number>>({});
  const measuredFont = useRef('');
  useLayoutEffect(() => {
    widths.current = {};
    collapsedAt.current = {};
    setCollapsed(current => current.length ? [] : current);
  }, [layoutKey]);
  useLayoutEffect(() => {
    const root = rootRef.current!;
    let active = true;
    const measure = () => {
      const buttons = Array.from(root.querySelectorAll<HTMLElement>('[data-pill]'));
      const style = getComputedStyle(root);
      const font = buttons.length ? getComputedStyle(buttons[0]).font : '';
      if (font !== measuredFont.current) {
        measuredFont.current = font;
        widths.current = {};
        collapsedAt.current = {};
        if (collapsed.length) { setCollapsed([]); return; }
      }
      const pills = buttons.map(button => {
        const key = button.dataset.pill!;
        const width = widths.current[key] ??= { expanded: 0, collapsed: 0 };
        if (collapsed.includes(key)) width.collapsed = button.offsetWidth;
        else width.expanded = button.offsetWidth;
        return { key, priority: Number(button.dataset.pillPriority ?? 0),
          expandedWidth: Math.max(width.expanded, width.collapsed),
          collapsedWidth: width.collapsed || width.expanded };
      });
      const next = resolveWorkPillCollapse({ pills, collapsed, collapsedAt: collapsedAt.current,
        availableWidth: root.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        gap: parseFloat(style.columnGap) || 0, dockWidth: root.clientWidth });
      collapsedAt.current = next.collapsedAt;
      if (next.collapsed.join('|') !== collapsed.join('|')) setCollapsed(next.collapsed);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    document.fonts?.ready.then(() => { if (active) measure(); });
    return () => { active = false; observer.disconnect(); };
  }, [collapsed, layoutKey]);
  return (
    <div
      ref={rootRef}
      data-testid="chat-dock-accessory-rail"
      data-dock-accessory-layout="single-row"
      data-dock-rail-surface="transparent"
      data-has-work={hasWork === undefined ? undefined : hasWork ? 'true' : 'false'}
      className="dock-workbar"
    >
      {Children.map(children, child => {
        if (!isValidElement<{ className?: string; 'data-pill'?: string }>(child)) return child;
        const key = child.props['data-pill'];
        return key ? cloneElement(child, { className: `${child.props.className ?? ''}${collapsed.includes(key) ? ' pill-collapsed' : ''}`.trim() }) : child;
      })}
    </div>
  );
}

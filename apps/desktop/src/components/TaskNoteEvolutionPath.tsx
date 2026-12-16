import { type CSSProperties, forwardRef, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { TaskNoteEvolution } from '@yunbao/workstation-shared-types';
import { taskNoteOverviewBranchPaths, taskNoteOverviewReturnPath, taskNoteReturnTarget, taskNoteScrollContainer, type TaskNotePoint } from './taskNoteEvolutionReading';

import type { TaskNoteBranchFollowup } from './taskNoteExecution';

interface Link { id: string; origin: string; split: string; selected: boolean; returned?: { target: string; path: string; end: TaskNotePoint } }
interface MainLink { from: string; to: string; path: string }

/** Measure the reader's own card geometry, not a second canvas/layout or execution projection. */
export const TaskNoteEvolutionPath = forwardRef<HTMLDivElement, {
  evolution: TaskNoteEvolution; selectedId: string | null; visibleLimit: number; children: ReactNode;
  followups?: ReadonlyMap<string, TaskNoteBranchFollowup> | null; pendingConnectors?: boolean; onOverflow?: (overflows: boolean) => void;
}>(function TaskNoteEvolutionPath({ evolution, selectedId, visibleLimit, children, onOverflow, followups, pendingConnectors = true }, ref) {
  const path = useRef<HTMLDivElement>(null);
  const arrowId = useId();
  useImperativeHandle(ref, () => path.current!, []);
  const [links, setLinks] = useState<Link[]>([]);
  const [mainLinks, setMainLinks] = useState<MainLink[]>([]);
  const [pendingLinks, setPendingLinks] = useState<Array<{ id: string; path: string }>>([]);
  useLayoutEffect(() => {
    const root = path.current!;
    const viewport = root.parentElement!;
    const measure = () => {
      if (!root.getClientRects().length) return;
      const rect = root.getBoundingClientRect();
      const labels = Array.from(root.querySelectorAll('.task-map-tag, .task-dir-node-label, .task-dir-branch-pill'), label => {
        const box = label.getBoundingClientRect();
        return { left: box.left - rect.left, right: box.right - rect.left, top: box.top - rect.top, bottom: box.bottom - rect.top };
      }).sort((a, b) => a.left - b.left);
      const positions = new Map([...root.querySelectorAll<HTMLButtonElement>('[data-evolution-node]')].map(button => {
        const mark = button.querySelector('.task-evolution-mark')!.getBoundingClientRect();
        const card = button.closest('.task-evolution-card')!.getBoundingClientRect();
        return [button.dataset.evolutionNode!, { point: { x: mark.left + mark.width / 2 - rect.left, y: mark.top + mark.height / 2 - rect.top }, left: card.left - rect.left }];
      }));
      const next: Link[] = [];
      // Old "turn" entries have no saved split relation. Keep them readable beside
      // the axis without upgrading chronology into goal progress or a guessed parent.
      const turns = new Set(evolution.nodes.filter(node => node.kind === 'turn').map(node => node.id));
      const main = evolution.mainline.filter(id => !turns.has(id) && positions.has(id));
      const nextMain = main.slice(1).map((id, index) => {
        const a = positions.get(main[index])!.point, b = positions.get(id)!.point;
        return { from: main[index], to: id, path: `M${a.x} ${a.y} L${b.x} ${b.y}` };
      });
      // Preserve the visible place of a legacy change on the overview axis.
      // A dashed reading connector is not a new parent, branch or progress edge.
      const nextPending = pendingConnectors && main.length ? evolution.mainline.flatMap(id => {
        if (!turns.has(id)) return [];
        const position = positions.get(id);
        if (!position) return [];
        const { point } = position;
        const first = positions.get(main[0])!.point, last = positions.get(main.at(-1)!)!.point;
        const x = Math.max(first.x, Math.min(last.x, position.left - 80));
        return [{ id, path: taskNoteOverviewReturnPath({ x, y: first.y }, point, labels) }];
      }) : [];
      for (const node of evolution.nodes) {
        if (node.kind !== 'branch' || !node.origin_node_id) continue;
        const origin = positions.get(node.origin_node_id), branch = positions.get(node.id);
        if (!origin || !branch) continue;
        const targetId = taskNoteReturnTarget(node, evolution, followups?.get(node.id));
        const target = targetId ? positions.get(targetId) : undefined;
        const { split, returned } = taskNoteOverviewBranchPaths(origin.point, branch.point, target?.point, labels);
        next.push({ id: node.id, split, origin: node.origin_node_id, selected: node.id === selectedId,
          returned: returned && target && targetId ? { target: targetId, path: returned, end: target.point } : undefined });
      }
      setLinks(current => JSON.stringify(current) === JSON.stringify(next) ? current : next);
      setMainLinks(current => JSON.stringify(current) === JSON.stringify(nextMain) ? current : nextMain);
      setPendingLinks(current => JSON.stringify(current) === JSON.stringify(nextPending) ? current : nextPending);
      const container = taskNoteScrollContainer(root);
      onOverflow?.(viewport.scrollWidth > viewport.clientWidth + 1 || container.scrollHeight > container.clientHeight + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    observer.observe(taskNoteScrollContainer(root));
    root.querySelectorAll('.task-evolution-card, .task-map-tag, .task-dir-node-label, .task-dir-branch-pill')
      .forEach(element => observer.observe(element));
    return () => observer.disconnect();
  }, [followups, evolution, selectedId, visibleLimit, onOverflow, pendingConnectors]);
  return <div className="task-evolution-map" ref={path} style={{ '--overview-columns': visibleLimit, maxWidth: `${visibleLimit * 208}px` } as CSSProperties}>
    <svg className="task-evolution-wires" aria-hidden="true">
      <defs><marker id={arrowId} viewBox="0 0 8 8" refX="12" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path className="task-evolution-wire-arrow" d="M1 1 L7 4 L1 7 Z" /></marker></defs>
      {mainLinks.map(link => <path key={link.to} className="task-evolution-main-wire" data-mainline-from={link.from} data-mainline-to={link.to} d={link.path} />)}
      {pendingLinks.map(link => <path key={link.id} className="task-evolution-pending-wire" data-evolution-pending={link.id} d={link.path} markerEnd={`url(#${arrowId})`} />)}
      {links.map(link => <g key={link.id} data-related={link.selected}>
        <path data-evolution-split={link.id} data-origin-node={link.origin} d={link.split} />
        {link.returned ? <><path className="task-evolution-return-wire" data-evolution-return={link.id} data-return-target={link.returned.target} d={link.returned.path} />
          <circle className="task-evolution-return-end" cx={link.returned.end.x} cy={link.returned.end.y} r="3" /></> : null}
      </g>)}
    </svg>
    {children}
  </div>;
});

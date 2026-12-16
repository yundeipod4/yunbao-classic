import type { TaskNoteEvolution, TaskNoteEvolutionNode } from '@yunbao/workstation-shared-types';

import type { TaskNoteBranchFollowup } from './taskNoteExecution';

/** A linked return request stays open until a mainline reply supplies the result. */
export function taskNoteReturnTarget(node: TaskNoteEvolutionNode, evolution: TaskNoteEvolution, followup?: TaskNoteBranchFollowup): string | null {
  const target = followup ? followup.output?.nodeId : node.reports.at(-1)?.return_to_node_id;
  if (node.kind !== 'branch' || !target || !node.origin_node_id) return null;
  const originIndex = evolution.mainline.indexOf(node.origin_node_id);
  const targetIndex = evolution.mainline.indexOf(target);
  return originIndex >= 0 && targetIndex >= originIndex ? target : null;
}

/** Search readable current explanations, not technical IDs, live messages or older superseded reports. */
export function searchTaskNoteStages(evolution: TaskNoteEvolution, query: string) {
  const term = query.trim().toLocaleLowerCase();
  const byId = new Map(evolution.nodes.map(node => [node.id, node]));
  const branches = new Map<string, TaskNoteEvolutionNode[]>();
  for (const node of evolution.nodes) if (node.kind === 'branch' && node.origin_node_id) branches.set(node.origin_node_id, [...(branches.get(node.origin_node_id) ?? []), node]);
  const ordered = evolution.mainline.flatMap(id => [byId.get(id)!, ...(branches.get(id) ?? [])]);
  return ordered.filter(node => term || node.kind !== 'branch').flatMap(node => {
    const report = node.reports.at(-1);
    const statements = [report?.summary, report?.instruction, report?.choice, report?.result, ...(report?.remaining_questions ?? [])];
    const text = [node.title, ...statements.flatMap(value => value ? [value.text, ...value.sources.map(source => source.excerpt)] : [])]
      .find(value => value.toLocaleLowerCase().includes(term));
    if (text === undefined) return [];
    const start = Math.max(0, text.toLocaleLowerCase().indexOf(term) - 20);
    const excerpt = text.slice(start, start + 100);
    return [{ node, excerpt: `${start ? '…' : ''}${excerpt}${start + excerpt.length < text.length ? '…' : ''}` }];
  });
}

export interface TaskNotePoint { x: number; y: number }
export interface TaskNoteLabelBox { left: number; top: number; right: number; bottom: number }

/** Bend inside the open part of the row. Long and stacked branches can
 * otherwise draw through a sibling's label (or disappear behind its card).
 * All coordinates are relative to the same measured map, in CSS pixels. */
export function taskNoteOverviewReturnPath(
  from: TaskNotePoint, to: TaskNotePoint, labels: readonly TaskNoteLabelBox[] = [], start = from.x, returning = false,
): string {
  const high = Math.min(from.y, to.y), low = Math.max(from.y, to.y);
  const mid = (start + to.x) / 2;
  let left = Math.min(start, to.x), right = Math.max(start, to.x);
  // Labels arrive in x order. Keep a single continuous lane, biased
  // towards the centre of the curve rather than the edge of the viewport.
  const barriers = labels.filter(box => box.top < low && box.bottom > high);
  for (const box of barriers) {
    if (box.left >= right || box.right <= left) continue;
    if (returning && start < to.x && box.right + 6 < to.x || (box.left + box.right) / 2 < mid) left = box.right + 6;
    else right = box.left - 6;
  }
  if (left >= right && barriers.length) {
    // When both endpoints sit over the same pill, turn beside it. Keep
    // rounded corners outside its bounds, even for an upward return.
    let before = mid, after = mid;
    for (let i = barriers.length - 1; i >= 0; i--) {
      const box = barriers[i];
      if (before >= box.left - 8 && before <= box.right + 8) before = box.left - 8;
    }
    for (const box of barriers) {
      if (after >= box.left - 8 && after <= box.right + 8) after = box.right + 8;
    }
    const lane = mid - before < after - mid ? before : after;
    const r = Math.min(7, Math.abs(from.x - lane), Math.abs(to.x - lane), (low - high) / 2);
    const dy = Math.sign(to.y - from.y) * r;
    return `M${from.x} ${from.y} H${lane + Math.sign(from.x - lane) * r} Q${lane} ${from.y} ${lane} ${from.y + dy} V${to.y - dy} Q${lane} ${to.y} ${lane + Math.sign(to.x - lane) * r} ${to.y} H${to.x}`;
  }
  const [a, b] = start < to.x ? [left, right] : [right, left];
  const middle = (a + b) / 2;
  return `M${from.x} ${from.y} H${a} C${middle} ${from.y} ${middle} ${to.y} ${b} ${to.y} L${to.x} ${to.y}`;
}

export function taskNoteOverviewBranchPaths(
  origin: TaskNotePoint, branch: TaskNotePoint, target?: TaskNotePoint, labels?: readonly TaskNoteLabelBox[],
) {
  const split = taskNoteOverviewReturnPath(origin, branch, labels);
  if (!target) return { split };
  const returned = taskNoteOverviewReturnPath(branch, target, labels,
    target.x < branch.x ? target.x + Math.min(120, (branch.x - target.x) / 2) : branch.x, true);
  return { split, returned };
}

/** The original host's scrolling element, including a standalone snapshot/Dialog host. */
export function taskNoteScrollContainer(element: HTMLElement): HTMLElement {
  let firstScrollOwner: HTMLElement | null = null;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/^(auto|scroll)$/.test(getComputedStyle(parent).overflowY)) {
      if (parent.scrollHeight > parent.clientHeight) return parent;
      // An unbounded body's overflow can propagate to the viewport; it is not a scroll owner.
      if (parent !== element.ownerDocument.body) firstScrollOwner ??= parent;
    }
  }
  return firstScrollOwner ?? element.ownerDocument.scrollingElement as HTMLElement;
}

export function taskNoteViewportTop(container: HTMLElement): number {
  return container === container.ownerDocument.scrollingElement ? 0 : container.getBoundingClientRect().top;
}

export interface TaskNoteReadingAnchor {
  documentId: string;
  nodeId: string;
  offset: number;
  selectedId: string | null;
  focus: HTMLElement | null;
}

export function captureTaskNoteReading(path: HTMLElement, documentId: string, selectedId: string | null): TaskNoteReadingAnchor | null {
  const container = taskNoteScrollContainer(path);
  const top = taskNoteViewportTop(container);
  const bar = path.parentElement!.querySelector('.task-evolution-navigation-actions');
  const visibleTop = Math.max(top, bar?.getBoundingClientRect().bottom ?? top);
  const buttons = [...path.querySelectorAll<HTMLButtonElement>('[data-evolution-node]')];
  const button = buttons.find(item => item.closest('.task-evolution-card')!.getBoundingClientRect().bottom > visibleTop) ?? buttons.at(-1);
  if (!button) return null;
  const focus = path.ownerDocument.activeElement as HTMLElement | null;
  return { documentId, nodeId: button.dataset.evolutionNode!, offset: button.getBoundingClientRect().top - top,
    selectedId, focus: focus && path.contains(focus) ? focus : button };
}

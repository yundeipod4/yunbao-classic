import { useCallback, useRef } from 'react';

// Kimi 2.2.0 Ug/$Q: observe mounted menu roots, not another menu-open store.
// The owning menu still controls visibility, selection and dismissal.
const roots = new Set<HTMLElement>();
const subscribers = new Set<() => void>();

export function isBlockedByOpenMenu(target: HTMLElement | null): boolean {
  return roots.size > 0 && ![...roots].some(root => target && root.contains(target));
}

export function subscribeOpenMenus(listener: () => void): () => void {
  subscribers.add(listener);
  return () => { subscribers.delete(listener); };
}

/** React 19 ref cleanup covers conditional/portal roots, replacement and unmount. */
export function useOpenMenuRef<T extends HTMLElement>(open = true) {
  const ref = useRef<T | null>(null);
  const attach = useCallback((element: T | null) => {
    ref.current = element;
    if (!element || !open) return;
    roots.add(element);
    subscribers.forEach(listener => listener());
    return () => {
      ref.current = null;
      roots.delete(element);
      subscribers.forEach(listener => listener());
    };
  }, [open]);
  return [ref, attach] as const;
}

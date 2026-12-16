const GRAPH_INVALIDATED_EVENT = 'yunbao:graph-invalidated';
const graphInvalidationTarget = new EventTarget();

let pendingNotification: ReturnType<typeof setTimeout> | null = null;

/**
 * Coalesce message/session mutations so an open cloud map refreshes once after
 * the underlying memory and lineage stores have settled.
 */
export function invalidateYunbaoGraph(delayMs = 120): void {
  if (pendingNotification !== null) clearTimeout(pendingNotification);
  pendingNotification = setTimeout(() => {
    pendingNotification = null;
    graphInvalidationTarget.dispatchEvent(new Event(GRAPH_INVALIDATED_EVENT));
  }, Math.max(0, delayMs));
}

export function subscribeYunbaoGraphInvalidation(listener: () => void): () => void {
  const handle = () => listener();
  graphInvalidationTarget.addEventListener(GRAPH_INVALIDATED_EVENT, handle);
  return () => graphInvalidationTarget.removeEventListener(GRAPH_INVALIDATED_EVENT, handle);
}

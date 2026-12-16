import type { WorkspaceNote } from '../services/notesApi';

/**
 * Keep the currently presented order while an optimistic reorder and a refresh
 * overlap. The backend remains the persisted source; new entries are appended
 * and deleted entries disappear without a transient visual jump.
 */
export function mergeNotesPreservingOrder(
  current: WorkspaceNote[],
  incoming: WorkspaceNote[],
): WorkspaceNote[] {
  if (current.length === 0) return incoming;

  const incomingByPath = new Map(incoming.map((note) => [note.path, note]));
  const currentPaths = new Set(current.map((note) => note.path));
  const retained = current.flatMap((note) => {
    const fresh = incomingByPath.get(note.path);
    return fresh ? [fresh] : [];
  });
  const added = incoming.filter((note) => !currentPaths.has(note.path));
  return [...retained, ...added];
}

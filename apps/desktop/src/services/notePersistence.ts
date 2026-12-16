export interface NotePersistenceSnapshot {
  selectedPath: string | null;
  loadedPath: string | null;
  content: string;
  dirty: boolean;
}

export type NotePersistenceFailure =
  | { ok: false; reason: 'not-loaded' }
  | { ok: false; reason: 'write-failed'; error: unknown }
  | { ok: false; reason: 'unstable' };

export type NotePersistenceResult =
  | { ok: true; saved: NotePersistenceSnapshot | null }
  | NotePersistenceFailure;

export async function persistLatestNote(input: {
  getSnapshot: () => NotePersistenceSnapshot;
  write: (path: string, content: string) => Promise<string | void>;
  onWrite?: (snapshot: NotePersistenceSnapshot) => void;
  onStable?: (snapshot: NotePersistenceSnapshot) => void;
  maxAttempts?: number;
}): Promise<NotePersistenceResult> {
  let lastSaved: NotePersistenceSnapshot | null = null;
  const maxAttempts = input.maxAttempts ?? 4;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const snapshot = input.getSnapshot();
    if (!snapshot.dirty) return { ok: true, saved: lastSaved };
    if (
      !snapshot.selectedPath
      || !snapshot.loadedPath
      || snapshot.selectedPath !== snapshot.loadedPath
    ) {
      return { ok: false, reason: 'not-loaded' };
    }

    let saved = snapshot;
    try {
      const path = await input.write(snapshot.loadedPath, snapshot.content);
      if (path) saved = { ...snapshot, selectedPath: path, loadedPath: path };
    } catch (error) {
      return { ok: false, reason: 'write-failed', error };
    }

    lastSaved = saved;
    input.onWrite?.(saved);
    const current = input.getSnapshot();
    if (
      current.selectedPath === saved.selectedPath
      && current.loadedPath === saved.loadedPath
      && current.content === saved.content
    ) {
      input.onStable?.(saved);
      return { ok: true, saved };
    }
  }

  return { ok: false, reason: 'unstable' };
}

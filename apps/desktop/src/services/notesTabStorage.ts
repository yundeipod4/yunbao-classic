export interface NotesTabStorage {
  readonly length: number;
  getItem(key: string): string | null;
  key(index: number): string | null;
  setItem(key: string, value: string): void;
}

export const GLOBAL_NOTES_TABS_KEY = 'yunbao.notesRuns.global';
export const NOTES_WINDOW_STATE_KEY = 'yunbao.notesWindow.state.v1';
const LEGACY_LIST_PREFIX = 'yunbao.notesRuns.';
const LEGACY_SINGLE_PREFIX = 'yunbao.notesRunId.';

export interface NotesWindowState {
  runIds: string[];
  activeRunId: string | null;
  activeNotePath: string | null;
}

const EMPTY_NOTES_WINDOW_STATE: NotesWindowState = {
  runIds: [],
  activeRunId: null,
  activeNotePath: null,
};

function parseRunIds(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    if (Array.isArray(value)) {
      return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
    }
  } catch {
    // Historical single-run keys contain a plain string rather than JSON.
  }
  return raw.trim() ? [raw.trim()] : [];
}

function uniqueRunIds(values: string[]): string[] {
  return [...new Set(values)];
}

/**
 * Notes is a product-level surface. Its hidden companion tabs must therefore
 * use one product-level key rather than changing when the active workspace does.
 * The first read imports historical per-workspace keys once without deleting
 * them, then writes the terminal global key.
 */
export function readGlobalNotesTabs(storage: NotesTabStorage): string[] {
  const current = storage.getItem(GLOBAL_NOTES_TABS_KEY);
  if (current !== null) return uniqueRunIds(parseRunIds(current));

  const legacyKeys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (
      key
      && key !== GLOBAL_NOTES_TABS_KEY
      && (key.startsWith(LEGACY_LIST_PREFIX) || key.startsWith(LEGACY_SINGLE_PREFIX))
    ) {
      legacyKeys.push(key);
    }
  }
  const migrated = uniqueRunIds(
    legacyKeys.sort().flatMap((key) => parseRunIds(storage.getItem(key))),
  );
  storage.setItem(GLOBAL_NOTES_TABS_KEY, JSON.stringify(migrated));
  return migrated;
}

export function writeGlobalNotesTabs(
  storage: Pick<NotesTabStorage, 'setItem'>,
  runIds: string[],
): void {
  storage.setItem(GLOBAL_NOTES_TABS_KEY, JSON.stringify(uniqueRunIds(runIds)));
}

export function readNotesWindowState(
  storage: Pick<NotesTabStorage, 'getItem'>,
): NotesWindowState {
  try {
    const parsed = JSON.parse(storage.getItem(NOTES_WINDOW_STATE_KEY) ?? '');
    if (!parsed || typeof parsed !== 'object') return { ...EMPTY_NOTES_WINDOW_STATE };
    const runIds = uniqueRunIds(
      Array.isArray(parsed.runIds)
        ? parsed.runIds.filter(
            (value: unknown): value is string => (
              typeof value === 'string' && value.length > 0
            ),
          )
        : [],
    );
    const activeRunId = typeof parsed.activeRunId === 'string'
      && runIds.includes(parsed.activeRunId)
      ? parsed.activeRunId
      : null;
    const activeNotePath = typeof parsed.activeNotePath === 'string'
      && parsed.activeNotePath.length > 0
      ? parsed.activeNotePath
      : null;
    return { runIds, activeRunId, activeNotePath };
  } catch {
    return { ...EMPTY_NOTES_WINDOW_STATE };
  }
}

export function writeNotesWindowState(
  storage: Pick<NotesTabStorage, 'setItem'>,
  state: NotesWindowState,
): void {
  const runIds = uniqueRunIds(
    state.runIds.filter((runId) => typeof runId === 'string' && runId.length > 0),
  );
  storage.setItem(NOTES_WINDOW_STATE_KEY, JSON.stringify({
    runIds,
    activeRunId: state.activeRunId && runIds.includes(state.activeRunId)
      ? state.activeRunId
      : null,
    activeNotePath: state.activeNotePath?.trim() || null,
  }));
}

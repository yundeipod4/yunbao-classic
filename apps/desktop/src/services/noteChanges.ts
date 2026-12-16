import { isTauri } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';

// Only invalidations cross windows. Content and saving stay with Notes/API.
export const NOTE_CHANGED_EVENT = 'yunbao:note-changed';
export interface NoteChange { path: string; previousPath?: string; reveal?: boolean }
const source = crypto.randomUUID();

export function publishNoteChange(change: NoteChange, local = false): void {
  if (local) window.dispatchEvent(new CustomEvent(NOTE_CHANGED_EVENT, { detail: change }));
  const payload = { ...change, reveal: false, source };
  if (isTauri()) {
    void emit(NOTE_CHANGED_EVENT, payload).catch(error => console.warn('Note change notification failed', error));
  } else {
    const channel = new BroadcastChannel(NOTE_CHANGED_EVENT);
    channel.postMessage(payload);
    channel.close();
  }
}

export function subscribeNoteChanges(onChange: (change: NoteChange) => void): () => void {
  const handler = (event: Event) => onChange((event as CustomEvent<NoteChange>).detail);
  window.addEventListener(NOTE_CHANGED_EVENT, handler);
  let disposed = false;
  let detach: (() => void) | undefined;
  const receive = (change: NoteChange & { source?: string }) => {
    if (!disposed && change.source !== source) onChange(change);
  };
  if (isTauri()) {
    void listen<NoteChange & { source: string }>(NOTE_CHANGED_EVENT, event => receive(event.payload))
      .then(unlisten => { if (disposed) unlisten(); else detach = unlisten; })
      .catch(error => console.warn('Note change subscription failed', error));
  } else {
    const channel = new BroadcastChannel(NOTE_CHANGED_EVENT);
    channel.onmessage = event => receive(event.data);
    detach = () => channel.close();
  }
  return () => { disposed = true; detach?.(); window.removeEventListener(NOTE_CHANGED_EVENT, handler); };
}

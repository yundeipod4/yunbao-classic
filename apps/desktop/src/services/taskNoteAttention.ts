import type { TaskNoteAttention } from '@yunbao/workstation-shared-types';

const changes = new EventTarget();
export interface TaskNoteAttentionEvent { run_id: string; attention: TaskNoteAttention | null }

/** Original socket delivers a reading hint; no transcript or second state store. */
export function publishTaskNoteAttention(value: TaskNoteAttentionEvent): void {
  changes.dispatchEvent(new CustomEvent('change', { detail: value }));
}

export function subscribeTaskNoteAttention(listener: (value: TaskNoteAttentionEvent) => void): () => void {
  const handle = (event: Event) => listener((event as CustomEvent<TaskNoteAttentionEvent>).detail);
  changes.addEventListener('change', handle);
  return () => changes.removeEventListener('change', handle);
}

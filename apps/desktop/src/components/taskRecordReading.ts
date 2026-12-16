import { createContext, useContext, useState } from 'react';
import type { TaskNotesView } from './workspaceDetail';

type Panel = { view: TaskNotesView; expanded: boolean };
type Reading = { panel?: Panel; disclosures?: string[] };
const views: TaskNotesView[] = ['records', 'direction', 'trace', 'materials'];
const storageKey = (runId: string) => `yunbao.task-record-reading.${runId}`;

function read(runId: string): Reading {
  try {
    const value = JSON.parse(globalThis.localStorage?.getItem(storageKey(runId)) ?? '{}');
    return {
      panel: views.includes(value?.panel?.view) ? { view: value.panel.view, expanded: value.panel.expanded === true } : undefined,
      disclosures: Array.isArray(value?.disclosures) ? value.disclosures.filter((id: unknown) => typeof id === 'string') : [],
    };
  } catch (error) {
    console.warn('[Task records] Cannot read panel preferences', error);
    return {};
  }
}

function write(runId: string, value: Reading) {
  try {
    if (value.panel || value.disclosures?.length) globalThis.localStorage?.setItem(storageKey(runId), JSON.stringify(value));
    else globalThis.localStorage?.removeItem(storageKey(runId));
  } catch (error) {
    console.warn('[Task records] Cannot save panel preferences', error);
  }
}

export function clearTaskRecordReading(runId: string) {
  write(runId, {});
}

export function readTaskRecordPanel(runId: string) {
  return read(runId).panel;
}

export function saveTaskRecordPanel(runId: string, panel?: Panel) {
  write(runId, { ...read(runId), panel });
}

// Immutable museum snapshots don't receive a live session scope.
export const TaskRecordReadingRun = createContext<string | null>(null);

export function useTaskRecordDisclosure(id?: string) {
  const runId = useContext(TaskRecordReadingRun);
  const [open, setOpen] = useState(() => Boolean(runId && id && read(runId).disclosures?.includes(id)));
  const change = (next: boolean) => {
    setOpen(next);
    if (!runId || !id) return;
    const value = read(runId);
    const ids = new Set(value.disclosures);
    if (next === ids.has(id)) return;
    if (next) ids.add(id);
    else ids.delete(id);
    write(runId, { ...value, disclosures: [...ids] });
  };
  return [open, change] as const;
}

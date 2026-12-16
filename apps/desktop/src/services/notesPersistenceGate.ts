export type NotesPersistenceGate = () => Promise<boolean>;

let activeGate: NotesPersistenceGate | null = null;

export function setActiveNotesPersistenceGate(
  gate: NotesPersistenceGate | null,
): () => void {
  activeGate = gate;
  return () => {
    if (activeGate === gate) activeGate = null;
  };
}

export async function persistActiveNoteBeforeTransition(): Promise<boolean> {
  return activeGate ? activeGate() : true;
}

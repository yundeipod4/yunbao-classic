export type NotesExitScheduler = (
  complete: () => void,
  delayMs: number,
) => void;

const NOTES_EXIT_DURATION_MS = 150;

export async function waitForNotesExitAnimation(
  reducedMotion: boolean,
  schedule: NotesExitScheduler = (complete, delayMs) => {
    window.setTimeout(complete, delayMs);
  },
): Promise<void> {
  if (reducedMotion) return;
  await new Promise<void>((resolve) => {
    schedule(resolve, NOTES_EXIT_DURATION_MS);
  });
}

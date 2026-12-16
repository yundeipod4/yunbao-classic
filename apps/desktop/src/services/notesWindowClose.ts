export interface NotesWindowCloseDeps {
  persist: () => Promise<boolean>;
  beginExitAnimation: () => void;
  waitForExitAnimation: () => Promise<void>;
  destroyNativeWindow: () => Promise<void>;
}

export type NotesWindowCloseResult =
  | 'closed'
  | 'save_failed'
  | 'already_closing';

export interface NotesWindowCloseCoordinator {
  requestClose(): Promise<NotesWindowCloseResult>;
  nativeCloseAllowed(): boolean;
}

export function createNotesWindowCloseCoordinator(
  deps: NotesWindowCloseDeps,
): NotesWindowCloseCoordinator {
  let closing = false;
  let allowNativeClose = false;

  return {
    nativeCloseAllowed: () => allowNativeClose,
    requestClose: async () => {
      if (closing) return 'already_closing';
      closing = true;
      try {
        if (!await deps.persist()) {
          closing = false;
          return 'save_failed';
        }
        deps.beginExitAnimation();
        await deps.waitForExitAnimation();
        allowNativeClose = true;
        await deps.destroyNativeWindow();
        return 'closed';
      } catch (error) {
        allowNativeClose = false;
        closing = false;
        throw error;
      }
    },
  };
}

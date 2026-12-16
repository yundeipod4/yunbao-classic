import { emitTo } from '@tauri-apps/api/event';
import { LogicalPosition } from '@tauri-apps/api/dpi';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';

export const NOTES_WINDOW_LABEL = 'yunbao-notes';
export const NOTES_WINDOW_OPENED_EVENT = 'yunbao:notes-window-opened';

export type NotesWindowOpenSource = 'main_nav' | 'pet' | 'annotation';
export type NotesWindowOpenResult = 'created' | 'restored' | 'focused';

export interface NotesWindowOpenRequest {
  notePath?: string;
  rangeStart?: number;
  rangeEnd?: number;
  source: NotesWindowOpenSource;
}

export interface NotesWindowCreateOptions {
  url: string;
  title: string;
  width: number;
  height: number;
  decorations: boolean;
  titleBarStyle: 'overlay';
  hiddenTitle: boolean;
  trafficLightPosition: LogicalPosition;
}

export interface NotesWindowHandle {
  isMinimized(): Promise<boolean>;
  unminimize(): Promise<void>;
  show(): Promise<void>;
  setFocus(): Promise<void>;
}

export interface NotesWindowPlatform {
  getByLabel(label: string): Promise<NotesWindowHandle | null>;
  create(
    label: string,
    options: NotesWindowCreateOptions,
  ): Promise<NotesWindowHandle>;
  activateNote(request: NotesWindowOpenRequest): Promise<void>;
}

let pendingNotesWindowCreation: Promise<NotesWindowHandle> | null = null;

function notesWindowUrl(request: NotesWindowOpenRequest): string {
  const query = new URLSearchParams({ notesWindow: '1' });
  if (request.notePath) query.set('note', request.notePath);
  if (Number.isInteger(request.rangeStart)) {
    query.set('rangeStart', String(request.rangeStart));
  }
  if (Number.isInteger(request.rangeEnd)) {
    query.set('rangeEnd', String(request.rangeEnd));
  }
  return `index.html?${query.toString()}`;
}

function createTauriNotesWindowPlatform(): NotesWindowPlatform {
  return {
    getByLabel: (label) => WebviewWindow.getByLabel(label),
    create: async (label, options) => {
      const notesWindow = new WebviewWindow(label, options);
      await new Promise<void>((resolve, reject) => {
        void notesWindow.once('tauri://created', () => resolve());
        void notesWindow.once<unknown>('tauri://error', (event) => {
          reject(new Error(`创建笔记窗口失败：${String(event.payload)}`));
        });
      });
      return notesWindow;
    },
    activateNote: async (request) => {
      await emitTo(NOTES_WINDOW_LABEL, 'yunbao:activate-note', {
        path: request.notePath,
        rangeStart: request.rangeStart,
        rangeEnd: request.rangeEnd,
      });
    },
  };
}

function createBrowserNotesWindowPlatform(): NotesWindowPlatform {
  return {
    getByLabel: async () => null,
    create: async (_label, options) => {
      const child = window.open(options.url, '_blank');
      if (!child) throw new Error('浏览器阻止了笔记窗口打开');
      return {
        isMinimized: async () => false,
        unminimize: async () => undefined,
        show: async () => undefined,
        setFocus: async () => child.focus(),
      };
    },
    activateNote: async () => undefined,
  };
}

function createDefaultNotesWindowPlatform(): NotesWindowPlatform {
  if (typeof window !== 'undefined' && !('__TAURI_INTERNALS__' in window)) {
    return createBrowserNotesWindowPlatform();
  }
  return createTauriNotesWindowPlatform();
}

export async function openOrFocusNotesWindow(
  request: NotesWindowOpenRequest,
  platform: NotesWindowPlatform = createDefaultNotesWindowPlatform(),
): Promise<NotesWindowOpenResult> {
  const existing = await platform.getByLabel(NOTES_WINDOW_LABEL);
  if (!existing) {
    const joiningCreation = pendingNotesWindowCreation !== null;
    if (!pendingNotesWindowCreation) {
      pendingNotesWindowCreation = platform.create(NOTES_WINDOW_LABEL, {
        url: notesWindowUrl(request),
        title: '云宝笔记',
        width: 1080,
        height: 720,
        decorations: true,
        titleBarStyle: 'overlay',
        hiddenTitle: true,
        trafficLightPosition: new LogicalPosition(14, 22),
      });
    }
    try {
      const created = await pendingNotesWindowCreation;
      if (!joiningCreation) {
        await created.show();
        await created.setFocus();
      }
      if (joiningCreation && request.notePath) {
        await platform.activateNote(request);
      }
      return joiningCreation ? 'focused' : 'created';
    } finally {
      pendingNotesWindowCreation = null;
    }
  }

  const minimized = await existing.isMinimized();
  if (minimized) await existing.unminimize();
  await existing.show();
  await existing.setFocus();
  if (request.notePath) await platform.activateNote(request);
  return minimized ? 'restored' : 'focused';
}

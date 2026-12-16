import { describe, expect, it, vi } from 'vitest';

import {
  NOTES_WINDOW_LABEL,
  openOrFocusNotesWindow,
  type NotesWindowCreateOptions,
  type NotesWindowHandle,
  type NotesWindowPlatform,
} from './notesWindowController';

class FakeNotesWindowHandle implements NotesWindowHandle {
  constructor(
    private readonly minimized: boolean,
    private readonly calls: string[],
  ) {}

  async isMinimized(): Promise<boolean> {
    this.calls.push('isMinimized');
    return this.minimized;
  }

  async unminimize(): Promise<void> {
    this.calls.push('unminimize');
  }

  async show(): Promise<void> {
    this.calls.push('show');
  }

  async setFocus(): Promise<void> {
    this.calls.push('setFocus');
  }
}

class FakeNotesWindowPlatform implements NotesWindowPlatform {
  readonly calls: string[] = [];
  readonly created: Array<{ label: string; options: NotesWindowCreateOptions }> = [];
  readonly activatedRequests: Array<{
    notePath?: string;
    rangeStart?: number;
    rangeEnd?: number;
  }> = [];

  private readonly existing: NotesWindowHandle | null;
  private readonly createdHandle: NotesWindowHandle;

  constructor(options: { existing?: boolean; minimized?: boolean } = {}) {
    this.existing = options.existing
      ? new FakeNotesWindowHandle(Boolean(options.minimized), this.calls)
      : null;
    this.createdHandle = new FakeNotesWindowHandle(false, this.calls);
  }

  async getByLabel(label: string): Promise<NotesWindowHandle | null> {
    expect(label).toBe(NOTES_WINDOW_LABEL);
    return this.existing;
  }

  async create(
    label: string,
    options: NotesWindowCreateOptions,
  ): Promise<NotesWindowHandle> {
    this.created.push({ label, options });
    return this.createdHandle;
  }

  async activateNote(request: {
    notePath?: string;
    rangeStart?: number;
    rangeEnd?: number;
  }): Promise<void> {
    this.activatedRequests.push(request);
  }
}

describe('Notes child-window controller', () => {
  it('creates the fixed Notes window when it does not exist', async () => {
    const platform = new FakeNotesWindowPlatform();

    await expect(openOrFocusNotesWindow({ source: 'main_nav' }, platform))
      .resolves.toBe('created');
    expect(platform.created).toHaveLength(1);
    expect(platform.created[0]).toMatchObject({
      label: 'yunbao-notes',
      options: {
        url: 'index.html?notesWindow=1',
        title: '云宝笔记',
        width: 1080,
        height: 720,
        decorations: true,
        titleBarStyle: 'overlay',
        hiddenTitle: true,
        trafficLightPosition: { x: 14, y: 22 },
      },
    });
    expect(platform.created[0]?.options).not.toHaveProperty('theme');
    expect(platform.calls).toEqual(['show', 'setFocus']);
  });

  it('restores a minimized Notes window without creating another one', async () => {
    const platform = new FakeNotesWindowPlatform({
      existing: true,
      minimized: true,
    });

    await expect(openOrFocusNotesWindow({ source: 'main_nav' }, platform))
      .resolves.toBe('restored');
    expect(platform.calls).toEqual([
      'isMinimized',
      'unminimize',
      'show',
      'setFocus',
    ]);
    expect(platform.created).toEqual([]);
  });

  it('focuses an existing Notes window and activates the requested note', async () => {
    const platform = new FakeNotesWindowPlatform({
      existing: true,
      minimized: false,
    });

    await expect(openOrFocusNotesWindow({
      source: 'pet',
      notePath: '云宝工作台/设计.md',
    }, platform)).resolves.toBe('focused');
    expect(platform.calls).toEqual(['isMinimized', 'show', 'setFocus']);
    expect(platform.activatedRequests).toEqual([{
      source: 'pet',
      notePath: '云宝工作台/设计.md',
    }]);
  });

  it('encodes a requested note path into a newly created window URL', async () => {
    const platform = new FakeNotesWindowPlatform();

    await openOrFocusNotesWindow({
      source: 'annotation',
      notePath: '目录/有 空格.md',
      rangeStart: 4,
      rangeEnd: 9,
    }, platform);

    expect(platform.created[0]?.options.url).toBe(
      'index.html?notesWindow=1&note=%E7%9B%AE%E5%BD%95%2F%E6%9C%89+%E7%A9%BA%E6%A0%BC.md&rangeStart=4&rangeEnd=9',
    );
  });

  it('coalesces concurrent create requests for the singleton label', async () => {
    let finishCreation: (() => void) | undefined;
    const creationBarrier = new Promise<void>((resolve) => {
      finishCreation = resolve;
    });
    const platform: NotesWindowPlatform = {
      getByLabel: vi.fn(async () => null),
      create: vi.fn(async () => {
        await creationBarrier;
        return new FakeNotesWindowHandle(false, []);
      }),
      activateNote: vi.fn(async () => undefined),
    };

    const first = openOrFocusNotesWindow({ source: 'main_nav' }, platform);
    const second = openOrFocusNotesWindow({ source: 'pet' }, platform);
    await Promise.resolve();
    await Promise.resolve();

    expect(platform.create).toHaveBeenCalledTimes(1);
    finishCreation?.();
    await expect(Promise.all([first, second])).resolves.toEqual([
      'created',
      'focused',
    ]);
  });
});

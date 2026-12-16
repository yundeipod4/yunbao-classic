import { describe, expect, it, vi } from 'vitest';

import {
  NATIVE_FILE_DROP_EVENT,
  installNativeFileDropBridge,
  nativeDropZoneAtPoint,
  type NativeFileDropDetail,
  type NativeFileDropSource,
} from './nativeFileDrop';

describe('installNativeFileDropBridge', () => {
  it('keeps macOS WKWebView drag positions in CSS-logical points on Retina displays', async () => {
    let sourceHandler: ((event: {
      payload: {
        type: 'drop';
        paths: string[];
        position: { x: number; y: number };
      };
    }) => void) | undefined;
    const source: NativeFileDropSource = {
      scaleFactor: async () => 2,
      onDragDropEvent: async (handler) => {
        sourceHandler = handler;
        return vi.fn();
      },
    };
    const received: NativeFileDropDetail[] = [];
    const target = new EventTarget();
    target.addEventListener(NATIVE_FILE_DROP_EVENT, (event) => {
      received.push((event as CustomEvent<NativeFileDropDetail>).detail);
    });

    await installNativeFileDropBridge({
      source,
      target,
      tauriHost: true,
      hostOs: 'macos',
    });
    sourceHandler?.({
      payload: {
        type: 'drop',
        paths: ['/Users/example/方案.md'],
        position: { x: 640, y: 480 },
      },
    });

    expect(received).toEqual([{
      type: 'drop',
      paths: ['/Users/example/方案.md'],
      position: { x: 640, y: 480 },
    }]);
  });

  it('forwards current-window drop events in logical CSS coordinates', async () => {
    let sourceHandler: ((event: {
      payload:
        | { type: 'over'; position: { x: number; y: number } }
        | { type: 'drop'; paths: string[]; position: { x: number; y: number } };
    }) => void) | undefined;
    const unlisten = vi.fn();
    const source: NativeFileDropSource = {
      scaleFactor: async () => 2,
      onDragDropEvent: async (handler) => {
        sourceHandler = handler;
        return unlisten;
      },
    };
    const received: NativeFileDropDetail[] = [];
    const target = new EventTarget();
    target.addEventListener(NATIVE_FILE_DROP_EVENT, (event) => {
      received.push((event as CustomEvent<NativeFileDropDetail>).detail);
    });

    const stop = await installNativeFileDropBridge({
      source,
      target,
      tauriHost: true,
      hostOs: 'windows',
    });
    sourceHandler?.({
      payload: {
        type: 'drop',
        paths: ['/Users/example/方案.md'],
        position: { x: 640, y: 480 },
      },
    });
    expect(received).toEqual([{
      type: 'drop',
      paths: ['/Users/example/方案.md'],
      position: { x: 320, y: 240 },
    }]);
    stop();
    expect(unlisten).toHaveBeenCalledOnce();
  });

  it('does not register a native listener in the browser', async () => {
    const source: NativeFileDropSource = {
      scaleFactor: vi.fn(async () => 2),
      onDragDropEvent: vi.fn(async () => vi.fn()),
    };

    const stop = await installNativeFileDropBridge({
      source,
      target: new EventTarget(),
      tauriHost: false,
    });

    expect(source.onDragDropEvent).not.toHaveBeenCalled();
    stop();
  });

  it('uses the current monitor scale for each Finder event', async () => {
    let sourceHandler: ((event: {
      payload: {
        type: 'drop';
        paths: string[];
        position: { x: number; y: number };
      };
    }) => void) | undefined;
    let scaleHandler: ((scaleFactor: number) => void) | undefined;
    const source: NativeFileDropSource = {
      scaleFactor: async () => 2,
      onScaleChanged: async (handler) => {
        scaleHandler = handler;
        return vi.fn();
      },
      onDragDropEvent: async (handler) => {
        sourceHandler = handler;
        return vi.fn();
      },
    };
    const received: NativeFileDropDetail[] = [];
    const target = new EventTarget();
    target.addEventListener(NATIVE_FILE_DROP_EVENT, (event) => {
      received.push((event as CustomEvent<NativeFileDropDetail>).detail);
    });

    await installNativeFileDropBridge({
      source,
      target,
      tauriHost: true,
      hostOs: 'windows',
    });
    scaleHandler?.(1);
    sourceHandler?.({
      payload: {
        type: 'drop',
        paths: ['/Users/example/跨屏方案.docx'],
        position: { x: 320, y: 240 },
      },
    });

    expect(received.at(-1)).toEqual({
      type: 'drop',
      paths: ['/Users/example/跨屏方案.docx'],
      position: { x: 320, y: 240 },
    });
  });
});

describe('nativeDropZoneAtPoint', () => {
  const zones = [
    { id: 'notes-list', rect: { left: 0, top: 0, right: 240, bottom: 700 } },
    { id: 'notes-editor', rect: { left: 250, top: 80, right: 900, bottom: 700 } },
  ];

  it('routes a native event to the exact Notes surface under the pointer', () => {
    expect(nativeDropZoneAtPoint(
      { type: 'drop', paths: ['/tmp/a.md'], position: { x: 120, y: 300 } },
      zones,
    )).toBe('notes-list');
    expect(nativeDropZoneAtPoint(
      { type: 'drop', paths: ['/tmp/a.md'], position: { x: 500, y: 300 } },
      zones,
    )).toBe('notes-editor');
  });

  it('clears when the pointer leaves every registered surface', () => {
    expect(nativeDropZoneAtPoint(
      { type: 'over', position: { x: 980, y: 300 } },
      zones,
    )).toBeNull();
    expect(nativeDropZoneAtPoint({ type: 'leave' }, zones)).toBeNull();
  });
});

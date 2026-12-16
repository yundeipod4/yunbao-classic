import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { HostOs } from '../platform/hostOs';

export const NATIVE_FILE_DROP_EVENT = 'yunbao:native-file-drop';

type PhysicalPoint = { x: number; y: number };

export type NativeFileDropPayload =
  | { type: 'enter'; paths: string[]; position: PhysicalPoint }
  | { type: 'over'; position: PhysicalPoint }
  | { type: 'drop'; paths: string[]; position: PhysicalPoint }
  | { type: 'leave' };

export type NativeFileDropDetail =
  | { type: 'enter'; paths: string[]; position: PhysicalPoint }
  | { type: 'over'; position: PhysicalPoint }
  | { type: 'drop'; paths: string[]; position: PhysicalPoint }
  | { type: 'leave' };

export interface NativeFileDropSource {
  scaleFactor(): Promise<number>;
  onScaleChanged?(
    handler: (scaleFactor: number) => void,
  ): Promise<() => void>;
  onDragDropEvent(
    handler: (event: { payload: NativeFileDropPayload }) => void,
  ): Promise<() => void>;
}

interface NativeFileDropBridgeOptions {
  source?: NativeFileDropSource;
  target?: EventTarget;
  tauriHost?: boolean;
  hostOs?: HostOs;
}

interface NativeDropZoneRect<ZoneId extends string> {
  id: ZoneId;
  rect: { left: number; top: number; right: number; bottom: number };
}

function safeScaleFactor(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 1;
}

function logicalDetail(
  payload: NativeFileDropPayload,
  scaleFactor: number,
  hostOs: HostOs,
): NativeFileDropDetail {
  if (payload.type === 'leave') return payload;
  // Wry 0.55's macOS backend reads NSDraggingInfo.draggingLocation() as an
  // NSPoint, which is already expressed in logical window points. Tauri wraps
  // that value in PhysicalPosition without scaling it. Dividing it again on a
  // Retina display moves the hit-test into the upper-left quadrant: the DOM
  // can still highlight, but the native drop never reaches the intended zone.
  if (hostOs === 'macos') return payload;
  const scale = safeScaleFactor(scaleFactor);
  return {
    ...payload,
    position: {
      x: payload.position.x / scale,
      y: payload.position.y / scale,
    },
  };
}

export function nativeDropZoneAtPoint<ZoneId extends string>(
  detail: NativeFileDropDetail,
  zones: Array<NativeDropZoneRect<ZoneId>>,
): ZoneId | null {
  if (detail.type === 'leave') return null;
  const { x, y } = detail.position;
  return zones.find(({ rect }) => (
    x >= rect.left
    && x <= rect.right
    && y >= rect.top
    && y <= rect.bottom
  ))?.id ?? null;
}

function currentWebviewSource(): NativeFileDropSource {
  const currentWindow = getCurrentWindow();
  const currentWebview = getCurrentWebview();
  return {
    scaleFactor: () => currentWindow.scaleFactor(),
    onScaleChanged: (handler) => currentWindow.onScaleChanged((event) => {
      handler(event.payload.scaleFactor);
    }),
    onDragDropEvent: (handler) => currentWebview.onDragDropEvent((event) => {
      handler({ payload: event.payload });
    }),
  };
}

/**
 * Tauri macOS reports Finder drag/drop on the application window. Bridge that
 * single native source into logical CSS coordinates so individual product
 * surfaces can route the same event without registering Webview listeners.
 */
export async function installNativeFileDropBridge(
  options: NativeFileDropBridgeOptions = {},
): Promise<() => void> {
  const tauriHost = options.tauriHost ?? isTauri();
  if (!tauriHost) return () => {};

  const source = options.source ?? currentWebviewSource();
  const target = options.target ?? window;
  const hostOs = options.hostOs ?? 'macos';
  let scaleFactor = safeScaleFactor(await source.scaleFactor());
  const stopScaleListener = source.onScaleChanged
    ? await source.onScaleChanged((nextScaleFactor) => {
        scaleFactor = safeScaleFactor(nextScaleFactor);
      })
    : () => {};
  const unlisten = await source.onDragDropEvent(({ payload }) => {
    target.dispatchEvent(new CustomEvent<NativeFileDropDetail>(
      NATIVE_FILE_DROP_EVENT,
      { detail: logicalDetail(payload, scaleFactor, hostOs) },
    ));
  });
  return () => {
    stopScaleListener();
    unlisten();
  };
}

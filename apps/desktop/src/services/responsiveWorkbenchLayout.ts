import { useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

export const WORKBENCH_SIDEBAR_DEFAULT_PX = 270;
export const WORKBENCH_SIDEBAR_MIN_PX = 220;
export const WORKBENCH_SIDEBAR_MAX_PX = 480;
export const WORKBENCH_DETAIL_MIN_PX = 320;
export const WORKBENCH_CONVERSATION_MIN_PX = 320;
export const WORKBENCH_MOBILE_QUERY = '(max-width: 640px)';
export const WORKBENCH_SIDEBAR_COLLAPSED_STORAGE_KEY = 'kimi-web.sidebar-collapsed';
export const WORKBENCH_SIDEBAR_WIDTH_STORAGE_KEY = 'kimi-web.sidebar-width';
export const WORKBENCH_DETAIL_WIDTH_STORAGE_KEY = 'kimi-web.file-preview-width';

type SidebarPreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>;

function browserPreferenceStorage(): SidebarPreferenceStorage | undefined {
  try {
    return typeof globalThis.localStorage === 'undefined'
      ? undefined
      : globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** Mirrors fixed G2: only the literal persisted value `true` means collapsed. */
export function readWorkbenchSidebarOpen(
  storage: SidebarPreferenceStorage | undefined = browserPreferenceStorage(),
): boolean {
  try {
    return storage?.getItem(WORKBENCH_SIDEBAR_COLLAPSED_STORAGE_KEY) !== 'true';
  } catch {
    return true;
  }
}

export function persistWorkbenchSidebarOpen(
  open: boolean,
  storage: SidebarPreferenceStorage | undefined = browserPreferenceStorage(),
): void {
  try {
    storage?.setItem(WORKBENCH_SIDEBAR_COLLAPSED_STORAGE_KEY, String(!open));
  } catch {
    // Storage can be unavailable in a private or restricted WebView.
  }
}

type WorkbenchViewportMeasurements = {
  documentClientWidth?: number;
  visualViewportWidth?: number;
  windowInnerWidth?: number;
};

function validViewportWidth(value: number | undefined): number | null {
  return value !== undefined && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : null;
}

/**
 * Resolves one logical CSS viewport width. The document viewport is the owner;
 * visualViewport and window.innerWidth are compatibility fallbacks only.
 */
export function resolveWorkbenchViewportWidth({
  documentClientWidth,
  visualViewportWidth,
  windowInnerWidth,
}: WorkbenchViewportMeasurements): number {
  return validViewportWidth(documentClientWidth)
    ?? validViewportWidth(visualViewportWidth)
    ?? validViewportWidth(windowInnerWidth)
    ?? WORKBENCH_CONVERSATION_MIN_PX;
}

function readWorkbenchViewportWidth(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return WORKBENCH_CONVERSATION_MIN_PX;
  }
  return resolveWorkbenchViewportWidth({
    documentClientWidth: document.documentElement.clientWidth,
    visualViewportWidth: window.visualViewport?.width,
    windowInnerWidth: window.innerWidth,
  });
}

export type WorkbenchViewportState = {
  viewportWidth: number;
  mobile: boolean;
};

export function applyWorkbenchMobile(
  currentState: WorkbenchViewportState,
  mobile: boolean,
): WorkbenchViewportState {
  return currentState.mobile === mobile
    ? currentState
    : { ...currentState, mobile };
}

function readWorkbenchViewportState(
  mobileQuery?: Pick<MediaQueryList, 'matches'>,
): WorkbenchViewportState {
  if (typeof window === 'undefined') {
    return {
      viewportWidth: WORKBENCH_CONVERSATION_MIN_PX,
      mobile: true,
    };
  }
  return {
    viewportWidth: readWorkbenchViewportWidth(),
    mobile: (
      mobileQuery ?? window.matchMedia(WORKBENCH_MOBILE_QUERY)
    ).matches,
  };
}

type WorkbenchChromeLayoutInput = {
  viewportWidth: number;
  mobile: boolean;
  preferredSidebarOpen: boolean;
  preferredRightPanelOpen: boolean;
  preferredSidebarWidth?: number;
  preferredRightPanelWidth?: number;
};

export type WorkbenchChromeLayout = {
  sidebarOpen: boolean;
  rightPanelOpen: boolean;
  sidebarWidth: number;
  rightPanelWidth: number;
  sidebarMaxWidth: number;
  rightPanelMaxWidth: number;
  sidebarToggleAvailable: boolean;
};

function clampPanelWidth(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(Math.round(value), minimum), maximum);
}

function panelMaxWidth(available: number, minimum: number, ceiling: number): number {
  return Math.min(ceiling, Math.max(minimum, Math.round(available)));
}

/** Projects persistent panel state through the exact fixed-G2 desktop bounds. */
export function deriveWorkbenchChromeLayout({
  viewportWidth,
  mobile,
  preferredSidebarOpen,
  preferredRightPanelOpen,
  preferredSidebarWidth,
  preferredRightPanelWidth,
}: WorkbenchChromeLayoutInput): WorkbenchChromeLayout {
  const safeViewportWidth = Math.max(0, viewportWidth);
  if (mobile) {
    return {
      sidebarOpen: false,
      rightPanelOpen: false,
      sidebarWidth: 0,
      rightPanelWidth: 0,
      sidebarMaxWidth: WORKBENCH_SIDEBAR_MIN_PX,
      rightPanelMaxWidth: WORKBENCH_DETAIL_MIN_PX,
      sidebarToggleAvailable: false,
    };
  }

  const sidebarOpen = preferredSidebarOpen;
  const rightPanelOpen = preferredRightPanelOpen;
  const sidebarReserve = WORKBENCH_CONVERSATION_MIN_PX
    + (rightPanelOpen ? WORKBENCH_DETAIL_MIN_PX : 0);
  const sidebarMaxWidth = panelMaxWidth(
    safeViewportWidth - sidebarReserve,
    WORKBENCH_SIDEBAR_MIN_PX,
    WORKBENCH_SIDEBAR_MAX_PX,
  );
  const sidebarWidth = sidebarOpen
    ? clampPanelWidth(
        preferredSidebarWidth ?? WORKBENCH_SIDEBAR_DEFAULT_PX,
        WORKBENCH_SIDEBAR_MIN_PX,
        sidebarMaxWidth,
      )
    : 0;
  const detailAreaWidth = Math.max(0, safeViewportWidth - sidebarWidth);
  const rightPanelMaxWidth = panelMaxWidth(
    detailAreaWidth - WORKBENCH_CONVERSATION_MIN_PX,
    WORKBENCH_DETAIL_MIN_PX,
    detailAreaWidth,
  );
  const rightPanelWidth = rightPanelOpen
    ? clampPanelWidth(
        preferredRightPanelWidth ?? detailAreaWidth / 2,
        WORKBENCH_DETAIL_MIN_PX,
        rightPanelMaxWidth,
      )
    : 0;
  return {
    sidebarOpen,
    rightPanelOpen,
    sidebarWidth,
    rightPanelWidth,
    sidebarMaxWidth,
    rightPanelMaxWidth,
    sidebarToggleAvailable: sidebarMaxWidth >= WORKBENCH_SIDEBAR_MIN_PX,
  };
}

/** Every resize signal commits one complete logical viewport snapshot. */
export function useWorkbenchViewportState(): WorkbenchViewportState {
  const [viewportState, setViewportState] = useState(readWorkbenchViewportState);

  useEffect(() => {
    const mobileQuery = window.matchMedia(WORKBENCH_MOBILE_QUERY);
    const handleResize = () => {
      const measuredState = readWorkbenchViewportState(mobileQuery);
      setViewportState((currentState) => (
        currentState.viewportWidth === measuredState.viewportWidth
        && currentState.mobile === measuredState.mobile
          ? currentState
          : measuredState
      ));
    };
    const visualViewport = window.visualViewport;
    let observer: ResizeObserver | null = null;
    let nativeUnlisten: (() => void) | undefined;
    let disposed = false;

    const subscribeToNativeResize = async () => {
      if (!isTauri()) return;
      try {
        const unlisten = await getCurrentWindow().onResized(handleResize);
        if (disposed) {
          unlisten();
          return;
        }
        nativeUnlisten = unlisten;
        handleResize();
      } catch (error) {
        console.warn('[Yunbao] native resize observer unavailable:', error);
      }
    };

    window.addEventListener('resize', handleResize);
    visualViewport?.addEventListener('resize', handleResize);
    mobileQuery.addEventListener('change', handleResize);
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(handleResize);
      observer.observe(document.documentElement);
    }
    handleResize();
    void subscribeToNativeResize();
    return () => {
      disposed = true;
      window.removeEventListener('resize', handleResize);
      visualViewport?.removeEventListener('resize', handleResize);
      mobileQuery.removeEventListener('change', handleResize);
      observer?.disconnect();
      nativeUnlisten?.();
    };
  }, []);

  return viewportState;
}

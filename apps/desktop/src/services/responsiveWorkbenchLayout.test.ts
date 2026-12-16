import { describe, expect, it } from 'vitest';
import { G2_LIVE_DIST_JS } from '../testSupport/g2LiveDistTestReference';

import {
  applyWorkbenchMobile,
  deriveWorkbenchChromeLayout,
  persistWorkbenchSidebarOpen,
  readWorkbenchSidebarOpen,
  resolveWorkbenchViewportWidth,
  WORKBENCH_CONVERSATION_MIN_PX,
  WORKBENCH_SIDEBAR_DEFAULT_PX,
  WORKBENCH_SIDEBAR_MIN_PX,
  WORKBENCH_SIDEBAR_MAX_PX,
  WORKBENCH_SIDEBAR_COLLAPSED_STORAGE_KEY,
} from './responsiveWorkbenchLayout';

describe('deriveWorkbenchChromeLayout', () => {
  it('reads the desktop sidebar bounds from the actual 2.4.0 bundle, not the old donor values', () => {
    const bounds = G2_LIVE_DIST_JS.match(
      /const [\w$]+=[\w$]+\.sidebarWidth,[\w$]+=[\w$]+\.sidebarCollapsed,[\w$]+=(\d+),[\w$]+=(\d+),[\w$]+=(\d+),[\w$]+=(\d+);function/u,
    );
    expect(bounds, 'fixed 2.4.0 sidebar bounds').not.toBeNull();
    expect([
      WORKBENCH_SIDEBAR_DEFAULT_PX,
      WORKBENCH_SIDEBAR_MIN_PX,
      WORKBENCH_SIDEBAR_MAX_PX,
      WORKBENCH_CONVERSATION_MIN_PX,
    ]).toEqual(bounds!.slice(1).map(Number));
  });

  it.each([641, 745, 860])('uses the 2.1.1 sidebar minimum with both desktop panels at %dpx', (viewportWidth) => {
    const layout = deriveWorkbenchChromeLayout({
      viewportWidth,
      mobile: false,
      preferredSidebarOpen: true,
      preferredRightPanelOpen: true,
      preferredSidebarWidth: 170,
    });

    expect(layout).toMatchObject({
      sidebarOpen: true,
      rightPanelOpen: true,
      sidebarWidth: 220,
      sidebarMaxWidth: 220,
      rightPanelWidth: 320,
      rightPanelMaxWidth: 320,
      sidebarToggleAvailable: true,
    });
  });

  it('reads and writes the exact fixed-G2 collapsed-sidebar preference', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    };

    expect(readWorkbenchSidebarOpen(storage)).toBe(true);
    values.set(WORKBENCH_SIDEBAR_COLLAPSED_STORAGE_KEY, 'true');
    expect(readWorkbenchSidebarOpen(storage)).toBe(false);
    persistWorkbenchSidebarOpen(true, storage);
    expect(values.get(WORKBENCH_SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe('false');
    persistWorkbenchSidebarOpen(false, storage);
    expect(values.get(WORKBENCH_SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe('true');
  });

  it('commits the live mobile breakpoint without waiting for numeric geometry', () => {
    const current = { viewportWidth: 1_280, mobile: false };

    expect(applyWorkbenchMobile(current, true)).toEqual({
      viewportWidth: 1_280,
      mobile: true,
    });
    expect(applyWorkbenchMobile(current, false)).toBe(current);
  });

  it('ports the fixed-G2 default sidebar and half-area detail geometry', () => {
    expect(deriveWorkbenchChromeLayout({
      viewportWidth: 1_204,
      mobile: false,
      preferredSidebarOpen: true,
      preferredRightPanelOpen: true,
    })).toEqual({
      sidebarOpen: true,
      rightPanelOpen: true,
      sidebarWidth: 270,
      rightPanelWidth: 467,
      sidebarMaxWidth: 480,
      rightPanelMaxWidth: 614,
      sidebarToggleAvailable: true,
    });
  });

  it('keeps both desktop columns at 980px and clamps them with the G2 320px reserve', () => {
    expect(deriveWorkbenchChromeLayout({
      viewportWidth: 980,
      mobile: false,
      preferredSidebarOpen: true,
      preferredRightPanelOpen: true,
    })).toEqual({
      sidebarOpen: true,
      rightPanelOpen: true,
      sidebarWidth: 270,
      rightPanelWidth: 355,
      sidebarMaxWidth: 340,
      rightPanelMaxWidth: 390,
      sidebarToggleAvailable: true,
    });
  });

  it('uses the fixed G2 640px breakpoint as the single-column shell boundary', () => {
    expect(deriveWorkbenchChromeLayout({
      viewportWidth: 640,
      mobile: true,
      preferredSidebarOpen: true,
      preferredRightPanelOpen: true,
    })).toMatchObject({
      sidebarOpen: false,
      rightPanelOpen: false,
      sidebarWidth: 0,
      rightPanelWidth: 0,
      sidebarMaxWidth: 220,
      rightPanelMaxWidth: 320,
    });
  });

  it('temporarily hides both panels in a narrow mobile window without changing preferences', () => {
    const layout = deriveWorkbenchChromeLayout({
      viewportWidth: 438,
      mobile: true,
      preferredSidebarOpen: true,
      preferredRightPanelOpen: false,
    });

    expect(layout).toEqual({
      sidebarOpen: false,
      rightPanelOpen: false,
      sidebarWidth: 0,
      rightPanelWidth: 0,
      sidebarMaxWidth: 220,
      rightPanelMaxWidth: 320,
      sidebarToggleAvailable: false,
    });
    expect(438 - layout.sidebarWidth - layout.rightPanelWidth).toBeLessThan(
      WORKBENCH_CONVERSATION_MIN_PX * 2,
    );
  });

  it('keeps a collapsed sidebar at zero width instead of retaining a platform rail', () => {
    expect(deriveWorkbenchChromeLayout({
      viewportWidth: 438,
      mobile: true,
      preferredSidebarOpen: false,
      preferredRightPanelOpen: false,
    })).toEqual({
      sidebarOpen: false,
      rightPanelOpen: false,
      sidebarWidth: 0,
      rightPanelWidth: 0,
      sidebarMaxWidth: 220,
      rightPanelMaxWidth: 320,
      sidebarToggleAvailable: false,
    });
  });

  it('honours the live CSS mobile breakpoint when a numeric viewport measurement is stale', () => {
    expect(deriveWorkbenchChromeLayout({
      viewportWidth: 1_280,
      mobile: true,
      preferredSidebarOpen: true,
      preferredRightPanelOpen: true,
    })).toEqual({
      sidebarOpen: false,
      rightPanelOpen: false,
      sidebarWidth: 0,
      rightPanelWidth: 0,
      sidebarMaxWidth: 220,
      rightPanelMaxWidth: 320,
      sidebarToggleAvailable: false,
    });
  });

  it('restores stored desktop widths but clamps them through the same G2 bounds', () => {
    expect(deriveWorkbenchChromeLayout({
      viewportWidth: 1_440,
      mobile: false,
      preferredSidebarOpen: true,
      preferredRightPanelOpen: true,
      preferredSidebarWidth: 430,
      preferredRightPanelWidth: 520,
    })).toEqual({
      sidebarOpen: true,
      rightPanelOpen: true,
      sidebarWidth: 430,
      rightPanelWidth: 520,
      sidebarMaxWidth: 480,
      rightPanelMaxWidth: 690,
      sidebarToggleAvailable: true,
    });
  });

  it('uses the document viewport as the single logical-width owner when window.innerWidth is stale', () => {
    expect(resolveWorkbenchViewportWidth({
      documentClientWidth: 438,
      visualViewportWidth: 438,
      windowInnerWidth: 1_280,
    })).toBe(438);
    expect(resolveWorkbenchViewportWidth({
      documentClientWidth: 640,
      visualViewportWidth: 640,
      windowInnerWidth: 1_280,
    })).toBe(640);
  });

  it('falls back through visual viewport and window width without accepting invalid measurements', () => {
    expect(resolveWorkbenchViewportWidth({
      documentClientWidth: 0,
      visualViewportWidth: 980,
      windowInnerWidth: 1_280,
    })).toBe(980);
    expect(resolveWorkbenchViewportWidth({
      documentClientWidth: Number.NaN,
      visualViewportWidth: 0,
      windowInnerWidth: 1_440,
    })).toBe(1_440);
    expect(resolveWorkbenchViewportWidth({
      documentClientWidth: 0,
      visualViewportWidth: 0,
      windowInnerWidth: 0,
    })).toBe(WORKBENCH_CONVERSATION_MIN_PX);
  });
});

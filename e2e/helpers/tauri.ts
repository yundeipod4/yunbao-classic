import { sidecarFetch } from './sidecar.js';

/** tauri-playwright uses (expression, timeoutMs) — not Playwright's options object. */
export const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

type TauriEvalPage = {
  evaluate: (script: string) => Promise<unknown>;
};

/** Keep native window geometry under one E2E owner so tests cannot leak a narrow viewport. */
export async function resizeNativeWindow(
  page: TauriEvalPage,
  width: number,
  height = 800,
): Promise<void> {
  await page.evaluate(`
    (async function() {
      const tauri = window.__TAURI__;
      if (!tauri?.window?.getCurrentWindow || !tauri?.dpi?.LogicalSize) {
        throw new Error('Tauri global resize API unavailable');
      }
      const current = tauri.window.getCurrentWindow();
      await current.show();
      await current.unminimize();
      await current.setFocus();
      await current.setSize(new tauri.dpi.LogicalSize(${width}, ${height}));
      await current.center();
    })()
  `);
  await delay(450);
}

/** tauri-playwright fill/type only supports HTMLInputElement; chat uses textarea. */
export async function setTextareaValue(
  page: TauriEvalPage,
  selector: string,
  value: string,
): Promise<void> {
  await page.evaluate(`
    (function() {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('element not found: ${selector}');
      el.focus();
      const tracker = el._valueTracker;
      if (tracker) tracker.setValue('');
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (!setter) throw new Error('no value setter');
      setter.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    })()
  `);
}

export async function authorizeSandboxWorkspace(page: {
  locator: (selector: string) => {
    count: () => Promise<number>;
    click: () => Promise<void>;
    isVisible: () => Promise<boolean>;
  };
  click: (selector: string) => Promise<void>;
  evaluate: (script: string) => Promise<unknown>;
  waitForSelector: (selector: string, timeout?: number) => Promise<void>;
}, options: { browserMode?: boolean } = {}): Promise<void> {
  if (options.browserMode) {
    const sandboxPath = process.env.CLUTCH_E2E_SANDBOX;
    if (!sandboxPath) throw new Error('CLUTCH_E2E_SANDBOX is required for browser authorization');

    let response = await sidecarFetch('/api/workspaces', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: sandboxPath }),
    });
    if (response.status === 404) {
      response = await sidecarFetch('/api/workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: sandboxPath }),
      });
    }
    if (!response.ok) {
      throw new Error(`browser workspace authorize failed: ${response.status}`);
    }

    // Browser visual gates cannot invoke the native folder picker. Reload once
    // so the production workspace bootstrap consumes the state written above.
    await page.evaluate('setTimeout(() => window.location.reload(), 0)');
    await page.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
    await page.waitForSelector('[data-testid="chat-input"]', 30_000);
    return;
  }

  const chatAuthorize = page.locator('[data-testid="chat-authorize-workspace"]');
  if ((await chatAuthorize.count()) > 0 && await chatAuthorize.isVisible()) {
    await chatAuthorize.click();
    await page.waitForSelector('[data-testid="chat-input"]', 30_000);
    return;
  }

  const chatInput = page.locator('[data-testid="chat-input"]');
  if ((await chatInput.count()) > 0 && await chatInput.isVisible()) return;

  await page.click('[data-testid="nav-add-workspace"]');
  await page.waitForSelector('[data-testid="chat-input"]', 30_000);
}

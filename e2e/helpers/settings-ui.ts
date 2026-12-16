import { delay } from './tauri.js';

type SettingsPage = {
  click: (selector: string) => Promise<void>;
  waitForSelector: (selector: string, timeout?: number) => Promise<void>;
  evaluate: (script: string) => Promise<unknown>;
};

export async function openSettings(page: SettingsPage): Promise<void> {
  await page.click('[data-testid="nav-settings"]');
  await page.waitForSelector('[data-testid="settings-nav-general"]', 10_000);
}

export async function closeSettings(page: SettingsPage): Promise<void> {
  await page.click('.g2-settings-region__header button');
  await page.waitForSelector('[data-testid="chat-input"]', 10_000);
}

/** Select the fixed G2 SegmentedControl option by its visible contract label. */
export async function selectSettingsLanguage(
  page: SettingsPage,
  label: 'English' | '中文',
): Promise<void> {
  await page.click('[data-testid="settings-nav-general"]');
  const clicked = (await page.evaluate(`
    (function() {
      const controls = Array.from(document.querySelectorAll('[data-ui-owner="ui-seg"]'));
      const languageControl = controls.find((control) =>
        Array.from(control.querySelectorAll('button')).some((button) =>
          (button.textContent || '').trim() === 'English'
        ) && Array.from(control.querySelectorAll('button')).some((button) =>
          (button.textContent || '').trim() === '中文'
        )
      );
      const button = Array.from(languageControl?.querySelectorAll('button') || [])
        .find((candidate) => (candidate.textContent || '').trim() === ${JSON.stringify(label)});
      if (!(button instanceof HTMLButtonElement)) return false;
      button.click();
      return true;
    })()
  `)) as boolean;
  if (!clicked) throw new Error(`G2 language option unavailable: ${label}`);

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const selected = (await page.evaluate(`
      (function() {
        return Array.from(document.querySelectorAll('[data-ui-owner="ui-seg"] button'))
          .some((button) =>
            (button.textContent || '').trim() === ${JSON.stringify(label)}
            && button.getAttribute('aria-selected') === 'true'
          );
      })()
    `)) as boolean;
    if (selected) return;
    await delay(100);
  }
  throw new Error(`G2 language option did not become selected: ${label}`);
}

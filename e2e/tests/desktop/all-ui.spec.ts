import { test, expect, sandboxRoot } from '../../fixtures/desktop.js';
import { authorizeSandboxWorkspace, delay } from '../../helpers/tauri.js';
import { ensureE2eUserWorkflow } from '../../helpers/workflow.js';
import { sidecarBaseUrl } from '../../helpers/sidecar.js';
import {
  closeSettings,
  openSettings,
  selectSettingsLanguage,
} from '../../helpers/settings-ui.js';

test.describe.configure({ mode: 'serial' });

const sidecarEndpoint = sidecarBaseUrl();

test('desktop: current G2 shell surfaces with sandbox isolation', async ({ tauriPage: page }) => {
  await page.waitForSelector('[data-testid="nav-new-chat"]');

  await test.step('G2 sidebar toggle', async () => {
    await page.click('[data-testid="workspace-sidebar-toggle"]');
    await page.click('[data-testid="workspace-sidebar-toggle"]');
  });

  await test.step('authorize sandbox workspace', async () => {
    await authorizeSandboxWorkspace(page);
  });

  await test.step('G2 settings navigation', async () => {
    await openSettings(page);
    for (const id of [
      'settings-nav-general',
      'settings-nav-tools',
      'settings-nav-agents',
      'settings-nav-models',
      'settings-nav-skills',
      'settings-nav-mcp',
      'settings-nav-appearance',
      'settings-nav-ctyun',
    ]) {
      await page.click(`[data-testid="${id}"]`);
      await delay(100);
    }
    await closeSettings(page);
  });

  await test.step('Yunbao agent and workflow semantics use the G2 shell', async () => {
    await page.click('[data-testid="nav-agents"]');
    await expect(page.locator('[data-testid="settings-nav-agents"]')).toBeVisible();
    await closeSettings(page);

    const workflowId = await ensureE2eUserWorkflow();
    await page.click('[data-testid="nav-workflows"]');
    await expect(page.locator('[data-testid="workflow-workspace"]')).toBeVisible();
    await page.click(`[data-testid="workflow-item-${workflowId}"]`);
    await page.click('[data-testid="workflow-use-in-chat"]');
    await page.waitForSelector('[data-testid="chat-input"]', 10_000);
  });

  await test.step('G2 model menu owner', async () => {
    await page.click('[data-testid="composer-model-trigger"]');
    await page.waitForSelector('.g2-model-dropdown', 10_000);
    await page.click('[data-testid="composer-model-trigger"]');
  });

  await test.step('G2 segmented language control', async () => {
    await openSettings(page);
    await selectSettingsLanguage(page, 'English');
    await selectSettingsLanguage(page, '中文');
    await closeSettings(page);
  });

  await test.step('sandbox path guard', async () => {
    const workspacePath = (await page.evaluate(`
      (async function() {
        const res = await fetch(${JSON.stringify(`${sidecarEndpoint}/api/workspace`)});
        if (!res.ok) return '';
        const body = await res.json();
        return body.workspace_path ?? '';
      })()
    `)) as string;
    expect(workspacePath.includes(sandboxRoot) || workspacePath.includes('clutch-e2e')).toBeTruthy();
    expect(workspacePath).toContain('sandbox-project');
  });
});

test('desktop: reject placeholder stub strings in UI', async ({ tauriPage: page }) => {
  await page.waitForSelector('[data-testid="nav-new-chat"]');
  const leaked = (await page.evaluate(`
    (function() {
      const forbidden = ['Simulated action', 'Terminal clears and restarts', 'mockData', 'Vibe coding workspace'];
      return forbidden.filter((snippet) => document.body.innerText.includes(snippet));
    })()
  `)) as string[];
  expect(leaked).toEqual([]);
});

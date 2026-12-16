/** Same isolated product-server harness as single-expert-browser. No UI API mock
 * except the deliberate failed preference write. */
import { chromium, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';

const [sidecar, workspace, evidence] = process.argv.slice(2);
const repo = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { createServer } = await import(pathToFileURL(join(dirname(require.resolve('vite/package.json')), 'dist/node/index.js')));
const vite = await createServer({ root: join(repo, 'apps/desktop'), configFile: join(repo, 'apps/desktop/vite.config.ts'),
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null,
    proxy: { '/api': { target: sidecar }, '/health': { target: sidecar }, '/ws': { target: sidecar, ws: true } } } });
await vite.listen();
const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
const browser = await chromium.launch({ executablePath: chromium.executablePath(), headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
await page.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
const errors = [], executions = [];
page.on('pageerror', error => errors.push(error.message));
page.on('request', request => {
  if (request.method() !== 'GET' && /\/api\/(expert-teams\/tasks|runs\/.*\/runtime\/commands)(?:\?|$)/u.test(request.url())) executions.push(request.url());
});
const get = async path => {
  const response = await page.request.get(`${base}${path}`);
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
};
const updateProject = changes => {
  const result = spawnSync(process.execPath, [join(repo, 'scripts/tests/fixtures/pragma/native-expert-project.mjs')], {
    input: JSON.stringify({ bundle: process.env.YUNBAO_PRAGMA_BUNDLE, pragmaHome: process.env.YUNBAO_PRAGMA_HOME, models: [], ...changes }), encoding: 'utf8',
  });
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
};
try {
  await page.addInitScript(() => localStorage.setItem('workspace_lang', 'zh'));
  await page.goto(base);
  await expect(page.getByTestId('g2-empty-workspace-picker')).toHaveAttribute('title', workspace);
  const original = await get('/api/expert-teams/library');
  const expert = original.experts.find(item => item.name === '云宝交付专家');
  const target = { kind: 'project-expert', projectId: expert.projectSource.projectId, ref: expert.projectSource.ref };
  const input = page.getByTestId('chat-input');
  const goal = '保留这份草稿，先选专家，不自动发送。';
  await input.fill(goal);
  await page.getByTestId('nav-experts').click();
  const library = page.getByRole('region', { name: '专家集合' });
  const card = library.locator(`[data-expert-id="${expert.id}"]`);
  await card.getByRole('button', { name: '设为常用', exact: true }).click();
  await expect(card.getByRole('button', { name: '移出常用', exact: true })).toBeEnabled();
  expect((await get('/api/preferences')).expert_shortcuts).toEqual([target]);
  await library.getByRole('button', { name: '我的常用', exact: true }).click();
  await expect(library.locator('[data-expert-id]')).toHaveCount(1);
  await card.getByRole('button', { name: expert.name, exact: true }).click();
  const reader = page.locator('.g2-expert-definition');
  await expect(reader.locator('details[open]')).toHaveCount(0);
  await expect(reader.getByRole('button', { name: '移出常用', exact: true })).toBeEnabled();
  // Failed persistence is visible; the original favorite remains selected.
  await page.route('**/api/preferences/expert-shortcuts', route => route.fulfill({ status: 500, json: { detail: { message: '测试：偏好暂不可写' } } }));
  await reader.getByRole('button', { name: '移出常用', exact: true }).click();
  await expect(reader.getByRole('alert')).toContainText('测试：偏好暂不可写');
  expect((await get('/api/preferences')).expert_shortcuts).toEqual([target]);
  await page.unroute('**/api/preferences/expert-shortcuts');
  await reader.getByRole('button', { name: '移出常用', exact: true }).click();
  await expect(reader.getByRole('button', { name: '设为常用', exact: true })).toBeEnabled();
  await reader.getByRole('button', { name: '设为常用', exact: true }).click();
  await expect(card.getByRole('button', { name: '移出常用', exact: true })).toBeEnabled();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(evidence, 'catalog-detail-light.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 480, height: 620 });
  await expect(reader.getByRole('button', { name: '移出常用', exact: true })).toBeInViewport();
  expect(await reader.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: join(evidence, 'detail-narrow-light.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 1280, height: 850 });
  expect(updateProject({ revise: true }).revision).toBe(original.revision + 1);
  const refreshed = page.waitForResponse(async response => response.url().endsWith('/api/expert-teams/library') && response.ok() && (await response.json()).revision === original.revision + 1);
  await library.getByRole('button', { name: '集合更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '刷新', exact: true }).click();
  expect((await (await refreshed).json()).revision).toBe(original.revision + 1);
  await library.getByRole('button', { name: '集合更多操作', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: '刷新', exact: true })).toBeEnabled();
  await page.keyboard.press('Escape');
  await reader.getByText('完整角色正文', { exact: true }).click();
  await expect(reader).toContainText('ROLE_member');
  await expect(reader).not.toContainText('LATER_NATIVE_DEFINITION_MUST_NOT_REPLACE_ACCEPTED_TASK');
  const selectedRevision = page.waitForResponse(response => response.url().endsWith(`/api/expert-teams/library?revision=${original.revision}`));
  await reader.getByRole('button', { name: '召唤', exact: true }).click();
  expect((await selectedRevision).ok()).toBe(true);
  await page.getByRole('dialog', { name: '召唤专家', exact: true }).getByRole('button', { name: '取消', exact: true }).click();
  await page.locator('.g2-workspace-panel.is-open .g2-workspace-panel-tab__close').click();
  await library.getByRole('button', { name: '返回对话', exact: true }).click();
  await expect(input).toHaveValue(goal);
  await page.reload();
  const home = page.locator('.g2-home-shortcuts');
  const tile = home.locator(`[data-home-project-expert-ref="${target.ref}"]`);
  await expect(tile).toBeEnabled();
  // Reload tests persisted favorites, not the intentionally in-memory Composer.
  await input.fill(goal);
  const preferences = await get('/api/preferences');
  expect(preferences.expert_shortcuts).toEqual([target]);
  expect(preferences.expert_shortcut_ids).toEqual([]);
  // Update the real Project behind a mounted Home; favorites must read current.
  expect(updateProject({ revise: true, revisionInstructions: 'THIRD_NATIVE_DEFINITION' }).revision).toBe(original.revision + 2);
  await tile.click();
  const dialog = page.getByRole('dialog', { name: '召唤专家', exact: true });
  await expect(dialog).toContainText(expert.name);
  await expect(dialog).toContainText('kimi-k3');
  await expect(dialog.getByRole('combobox', { name: '本次权限' })).toHaveText('只读核查');
  await dialog.getByRole('button', { name: '使用专家', exact: true }).click();
  await expect(page.getByRole('button', { name: `专家：${expert.name}`, exact: true })).toBeVisible();
  await expect(tile).toHaveAttribute('aria-pressed', 'true');
  await expect(input).toHaveValue(goal);
  await page.getByRole('button', { name: `专家：${expert.name}`, exact: true }).click();
  await page.getByRole('menuitem', { name: '查看所选专家', exact: true }).click();
  await reader.getByText('模型与来源', { exact: true }).click();
  await expect(reader.locator('dd')).toContainText(['kimi-k3', '低', `修订 ${original.revision + 2}`]);
  await page.locator('.g2-workspace-panel.is-open .g2-workspace-panel-tab__close').click();
  await page.getByRole('button', { name: `专家：${expert.name}`, exact: true }).click();
  const menu = page.getByRole('menu', { name: '选择专家', exact: true });
  const item = menu.getByRole('menuitem', { name: new RegExp(`${expert.name}\\s*专家 · 准备任务`) });
  await expect(item).toBeEnabled();
  await item.focus();
  await item.press('Enter');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(input).toHaveValue(goal);
  expect(executions).toEqual([]);
  for (const theme of ['light', 'dark']) {
    await page.getByTestId('nav-settings').click();
    await page.getByTestId('settings-nav-appearance').click();
    await page.getByRole('tablist', { name: /Light\/Dark|明暗/ }).getByRole('tab', { name: theme === 'dark' ? /Dark|深色/ : /Light|浅色/ }).click();
    await page.locator('.g2-settings-region__header button').click();
    await expect(page.locator('html')).toHaveAttribute('data-color-scheme', theme);
    await expect(tile).toBeEnabled();
    await page.screenshot({ path: join(evidence, `home-${theme}.png`), animations: 'disabled' });
    await page.setViewportSize({ width: 480, height: 620 });
    await tile.scrollIntoViewIfNeeded();
    expect(await home.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: join(evidence, `home-narrow-${theme}.png`), animations: 'disabled' });
    await page.setViewportSize({ width: 1280, height: 850 });
  }
  expect((await get('/api/preferences')).expert_shortcuts).toEqual([target]);
  // Remove the actual Project definition and its referring Team, not a mocked list.
  expect(updateProject({ removeExpert: target.ref }).revision).toBe(original.revision + 3);
  await page.getByTestId('nav-experts').click();
  await expect(card).toHaveCount(0);
  await library.getByRole('button', { name: '返回对话', exact: true }).click();
  await expect(tile).toBeDisabled();
  await expect(tile).toHaveAttribute('title', '专家已删除或不在当前库中');
  await page.locator('.g2-composer-configuration .g2-expert-trigger').click();
  await menu.getByRole('menuitem', { name: '移除此专家快捷项', exact: true }).click();
  await expect(tile).toHaveCount(0);
  expect((await get('/api/preferences')).expert_shortcuts).toEqual([]);
  await expect(input).toHaveValue(goal);
  expect(errors).toEqual([]);
  expect(executions).toEqual([]);
  await writeFile(join(evidence, 'result.json'), JSON.stringify({ target, previewRevision: original.revision,
    selectedRevision: original.revision + 2, removedRevision: original.revision + 3,
    errors, executions, draftPreservedDuringUse: true, favoritePersistence: true }, null, 2));
} catch (error) {
  await page.screenshot({ path: join(evidence, 'failure.png'), animations: 'disabled' });
  throw error;
} finally {
  await page.context().tracing.stop({ path: join(evidence, 'trace.zip') });
  await browser.close();
  await vite.close();
}

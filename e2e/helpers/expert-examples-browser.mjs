/** Real App/API/Project: examples prepare the selected Expert without sending. */
import { chromium, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeFile } from 'node:fs/promises';

const [sidecar, workspace, evidence] = process.argv.slice(2);
const repo = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { createServer } = await import(pathToFileURL(join(dirname(require.resolve('vite/package.json')), 'dist/node/index.js')));
const vite = await createServer({ root: join(repo, 'apps/desktop'), configFile: join(repo, 'apps/desktop/vite.config.ts'),
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null,
    proxy: { '/api': { target: sidecar }, '/health': { target: sidecar }, '/ws': { target: sidecar, ws: true } } } });
await vite.listen();
const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
await page.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
const errors = [], executions = [];
page.on('pageerror', error => errors.push(error.message));
page.on('request', request => {
  if (request.method() !== 'GET' && /\/api\/(expert-teams\/tasks|runs\/.*\/runtime\/commands)(?:\?|$)/u.test(request.url())) executions.push(request.url());
});
try {
  await page.addInitScript(() => localStorage.setItem('workspace_lang', 'zh'));
  await page.goto(base);
  await expect(page.getByTestId('g2-empty-workspace-picker')).toHaveAttribute('title', workspace);
  const response = await page.request.get(`${base}/api/expert-teams/library`);
  expect(response.ok()).toBe(true);
  const library = await response.json();
  const expert = library.experts.find(item => item.name === '云宝交付专家');
  const prompt = expert.examplePrompts[0];
  const input = page.getByTestId('chat-input');
  const goal = '保留原文字和附件，先准备专家，不发送。';
  await input.fill(goal);
  await page.locator('[data-input-owner="g2-composer-file-picker"]').setInputFiles({ name: 'evidence.txt', mimeType: 'text/plain', buffer: Buffer.from('original evidence') });
  await expect(page.getByText('evidence.txt', { exact: true }).first()).toBeVisible();
  await page.getByTestId('nav-experts').click();
  const catalog = page.getByRole('region', { name: '专家集合' });
  const card = catalog.locator(`[data-expert-id="${expert.id}"]`);
  await card.getByRole('button', { name: expert.name, exact: true }).click();
  const reader = page.locator('.g2-expert-definition');
  const example = reader.getByRole('button', { name: `使用示例：${prompt}`, exact: true });
  await expect(example).toBeEnabled();
  await expect(reader.locator('details[open]')).toHaveCount(0);
  await page.screenshot({ path: join(evidence, 'example-detail-light.png'), animations: 'disabled' });
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { document.documentElement.dataset.colorScheme = value; }, theme);
    await page.setViewportSize({ width: 480, height: 620 });
    await example.scrollIntoViewIfNeeded();
    expect(await reader.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await expect(example).toBeInViewport();
    await page.screenshot({ path: join(evidence, `example-narrow-${theme}.png`), animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.evaluate(() => { document.documentElement.dataset.colorScheme = 'light'; });
  await example.focus();
  const selected = page.waitForResponse(response => response.url().endsWith(`/api/expert-teams/library?revision=${expert.projectSource.revision}`));
  await example.press('Enter');
  expect((await selected).ok()).toBe(true);
  const dialog = page.getByRole('dialog', { name: '召唤专家', exact: true });
  await expect(dialog).toContainText(expert.name);
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(reader).toBeVisible();
  await page.locator('.g2-workspace-panel.is-open .g2-workspace-panel-tab__close').click();
  await catalog.getByRole('button', { name: '返回对话', exact: true }).click();
  await expect(input).toHaveValue(goal);
  await expect(page.getByText('evidence.txt', { exact: true }).first()).toBeVisible();
  // A slow read cannot reopen preparation after the user leaves the catalog.
  await page.getByTestId('nav-experts').click();
  await card.getByRole('button', { name: expert.name, exact: true }).click();
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let started;
  const reading = new Promise(resolve => { started = resolve; });
  await page.route('**/api/expert-teams/library?revision=*', async route => {
    const actual = await route.fetch(); started(); await held; await route.fulfill({ response: actual });
  });
  await example.click(); await reading;
  await page.locator('.g2-workspace-panel.is-open .g2-workspace-panel-tab__close').click();
  await catalog.getByRole('button', { name: '返回对话', exact: true }).click();
  const late = page.waitForResponse(response => response.url().includes('/api/expert-teams/library?revision='));
  release(); await late;
  await page.unroute('**/api/expert-teams/library?revision=*');
  await expect(input).toHaveValue(goal);
  await expect(dialog).toHaveCount(0);
  await page.getByTestId('nav-experts').click();
  await card.getByRole('button', { name: expert.name, exact: true }).click();
  await example.click();
  await dialog.getByRole('button', { name: '使用专家', exact: true }).click();
  await expect(input).toHaveValue(goal + '\n\n' + prompt);
  await expect(input).toBeFocused();
  await expect(page.getByText('evidence.txt', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: `专家：${expert.name}`, exact: true })).toBeVisible();
  expect(executions).toEqual([]); expect(errors).toEqual([]);
  await expect(page.getByText('正在读取常用专家…', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: join(evidence, 'example-prepared.png'), animations: 'disabled' });
  await writeFile(join(evidence, 'result.json'), JSON.stringify({ selectedSource: expert.projectSource, prompt,
    canceledDraftPreserved: true, attachmentPreserved: true, latePreparationIgnored: true, executions, errors }, null, 2));
} catch (error) {
  await page.screenshot({ path: join(evidence, 'failure.png'), animations: 'disabled' });
  throw error;
} finally {
  await page.context().tracing.stop({ path: join(evidence, 'trace.zip') });
  await browser.close(); await vite.close();
}

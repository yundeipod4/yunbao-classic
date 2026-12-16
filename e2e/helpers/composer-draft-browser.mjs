/** Public Composer + real isolated Sidecar. No model or business execution. */
import { chromium, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeFile } from 'node:fs/promises';

const [sidecar, runId, evidence] = process.argv.slice(2);
const repo = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { createServer } = await import(pathToFileURL(join(dirname(require.resolve('vite/package.json')), 'dist/node/index.js')));
const vite = await createServer({ root: join(repo, 'apps/desktop'), configFile: join(repo, 'apps/desktop/vite.config.ts'),
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null,
    proxy: { '/api': { target: sidecar }, '/health': { target: sidecar }, '/ws': { target: sidecar, ws: true } } } });
await vite.listen();
const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 850 },
  extraHTTPHeaders: { Authorization: `Bearer ${process.env.YUNBAO_SIDECAR_TOKEN}` } });
const errors = [], submissions = [];
page.on('pageerror', error => errors.push(error.message));
page.on('request', request => {
  if (request.method() === 'POST' && /\/api\/(?:expert-teams\/tasks|runs\/.*\/runtime\/commands)(?:\/|$)/u.test(new URL(request.url()).pathname)) submissions.push(request.url());
});
try {
  await page.addInitScript(() => localStorage.setItem('workspace_lang', 'zh'));
  await page.goto(base);
  await page.getByTestId(`sidebar-session-${runId}`).click();
  const input = page.getByTestId('chat-input');
  await expect(page.getByTestId('chat-send')).toHaveAccessibleName('继续任务', { timeout: 30_000 });
  await input.fill('请继续核对科研原任务，保留依据范围。');
  await page.reload();
  await expect(input).toHaveValue('请继续核对科研原任务，保留依据范围。', { timeout: 30_000 });
  await expect(page.getByTestId('chat-send')).toHaveAccessibleName('继续任务');
  await page.getByTestId('nav-new-chat').click();
  await input.fill('核对虚构科研材料，先不要执行。');
  await page.locator('[data-input-owner="g2-composer-file-picker"]').setInputFiles({
    name: '科研依据.txt', mimeType: 'text/plain', buffer: Buffer.from('虚构材料：仅记录本地进程 exit_code=0，不代表云训练成功。'),
  });
  await page.getByTestId('nav-experts').click();
  const card = page.locator('[data-expert-id="yunbao-builtin-ctyun-research"]');
  await card.getByRole('button', { name: '本次使用', exact: true }).click();
  const role = page.getByRole('button', { name: '专家：云宝天翼云科研助手专家', exact: true });
  await expect(role).toBeVisible();
  const originalDraft = await page.evaluate(() => {
    const { runId } = JSON.parse(localStorage.getItem('yunbao.startup-selection'));
    return JSON.parse(localStorage.getItem(`yunbao.composer-draft.${encodeURIComponent(runId)}`));
  });
  await page.reload();
  await expect(input).toHaveValue('核对虚构科研材料，先不要执行。', { timeout: 30_000 });
  await expect(role).toBeVisible();
  await expect(page.getByText('科研依据.txt', { exact: true })).toBeVisible();
  const saved = await page.evaluate(() => {
    const selection = JSON.parse(localStorage.getItem('yunbao.startup-selection'));
    return { selection, draft: JSON.parse(localStorage.getItem(`yunbao.composer-draft.${encodeURIComponent(selection.runId)}`)) };
  });
  expect(saved.selection.kind).toBe('new');
  expect(saved.draft.expertId).toBe('yunbao-builtin-ctyun-research');
  expect(saved.draft).toEqual(originalDraft);
  expect(saved.draft.attachments[0]).toMatchObject({ name: '科研依据.txt', path: '科研依据.txt' });
  await page.getByTestId(`sidebar-session-${runId}`).click();
  await expect(input).toHaveValue('请继续核对科研原任务，保留依据范围。');
  await page.reload();
  await expect(input).toHaveValue('请继续核对科研原任务，保留依据范围。', { timeout: 30_000 });
  // Real browser storage failure: preserve input and use the existing Banner.
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    window.restoreDraftStorage = () => { Storage.prototype.setItem = write; };
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('yunbao.composer-draft.')) throw new DOMException('full', 'QuotaExceededError');
      return write.call(this, key, value);
    };
  });
  await input.fill('存储失败也要保留这段科研补充。');
  await expect(page.getByText(/草稿未保存到本机/u)).toBeVisible();
  await page.evaluate(() => window.restoreDraftStorage());
  await page.locator('.g2-banner').filter({ hasText: '草稿未保存到本机' }).getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.getByText(/草稿未保存到本机/u)).toHaveCount(0);
  await page.reload();
  await expect(input).toHaveValue('存储失败也要保留这段科研补充。', { timeout: 30_000 });
  expect(submissions).toEqual([]);
  expect(errors).toEqual([]);
  await writeFile(join(evidence, 'composer-draft-result.json'), JSON.stringify({
    originalResearchTask: runId, sameTaskReady: true, reloadRestored: true,
    newTaskRoleAndMaterialRestored: true, failedStorageRetainedAndRetried: true, submissions, errors,
  }, null, 2));
} finally { await browser.close(); await vite.close(); }

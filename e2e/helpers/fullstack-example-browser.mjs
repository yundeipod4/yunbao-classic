/** Original App + real Sidecar: bundled sample → save → detail → draft → summon.
 * Run only against an isolated Sidecar; no model calls are sent by this helper. */
import { chromium, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { realpath, writeFile } from 'node:fs/promises';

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
const page = await browser.newPage({ viewport: { width: 1280, height: 850 },
  extraHTTPHeaders: process.env.YUNBAO_SIDECAR_TOKEN ? { Authorization: `Bearer ${process.env.YUNBAO_SIDECAR_TOKEN}` } : {} });
const errors = [], executions = [];
page.on('pageerror', error => errors.push(error.message));
page.on('request', request => {
  if (request.method() === 'POST' && /\/api\/(expert-teams\/tasks|runs)(?:\/|$)/u.test(new URL(request.url()).pathname)) executions.push(request.url());
});
const agents = async () => (await (await page.request.get(`${base}/api/agents`)).json()).agents;
try {
  await page.addInitScript(() => localStorage.setItem('workspace_lang', 'zh'));
  await page.goto(base);
  await expect(page.getByTestId('g2-empty-workspace-picker')).toHaveAttribute('title', await realpath(workspace));
  const before = await agents();
  const examples = await (await page.request.get(`${base}/api/agents/examples`)).json();
  await page.getByTestId('nav-experts').click();
  const catalog = page.getByRole('region', { name: '专家集合' });
  await catalog.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByText('原有编辑器', { exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog', { name: '创建专家', exact: true });
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('combobox', { name: '创建来源' }).click();
  await page.getByRole('option', { name: '从云宝样本开始', exact: true }).click();
  const source = editor.locator('details').filter({ has: page.locator('summary', { hasText: /^云宝全栈交付专家 · agents\/fullstack.md$/u }) }).last();
  await source.locator(':scope > summary').click();
  await expect(source.getByRole('button', { name: '使用此角色草稿', exact: true })).toBeEnabled();
  expect(await agents()).toEqual(before);
  await source.getByRole('button', { name: '使用此角色草稿', exact: true }).click();
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.locator('summary', { hasText: '示例问题（可选）' }).click();
  await expect(editor.getByRole('textbox', { name: '示例问题 1', exact: true })).not.toHaveValue('');
  await editor.getByRole('tab', { name: '预览', exact: true }).click();
  await page.screenshot({ path: join(evidence, 'fullstack-authoring.png') });
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const saved = (await agents()).find(agent => agent.expertSource?.rolePath === 'agents/fullstack.md');
  expect(saved.examplePrompts).toHaveLength(3);
  expect(saved.skills).toEqual([]);
  expect(saved.expertSource.version).toBe(examples.version);
  expect(saved.markdownDoc).toBe(examples.roles.find(role => role.path === 'agents/fullstack.md').markdownDoc);
  expect((await agents()).length).toBe(before.length + 1);
  await page.getByRole('button', { name: '在新任务试用', exact: true }).click();
  await expect(page.getByRole('button', { name: /^专家：云宝全栈交付专家/u })).toBeVisible();
  await page.getByTestId('nav-experts').click();
  await page.getByRole('button', { name: '关闭保存提示', exact: true }).click();
  await expect(catalog.getByRole('button', { name: '创建专家', exact: true })).toBeVisible();
  await expect(catalog.getByRole('status', { name: '正在读取专家与团队', exact: true })).toHaveCount(0, { timeout: 90_000 });
  const toastClose = page.locator('.g2-toast__close, .g2-action-toast__close');
  if (await toastClose.count()) await toastClose.click();
  await expect(toastClose).toHaveCount(0);
  await catalog.getByRole('tab', { name: '专家团', exact: true }).click();
  await expect(catalog.getByRole('button', { name: '组队完成任务', exact: true })).toBeEnabled();
  await page.screenshot({ path: join(evidence, 'fullstack-teams.png') });
  await catalog.getByRole('tab', { name: '专家', exact: true }).click();
  await page.screenshot({ path: join(evidence, 'fullstack-directory.png') });
  const lightBackground = await catalog.evaluate(element => getComputedStyle(element).backgroundColor);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => catalog.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe(lightBackground);
  await page.waitForFunction(() => document.getAnimations().every(animation => !(animation instanceof CSSTransition) || animation.playState !== 'running'));
  await page.screenshot({ path: join(evidence, 'fullstack-directory-dark.png') });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => document.getAnimations().every(animation => !(animation instanceof CSSTransition) || animation.playState !== 'running'));
  await page.setViewportSize({ width: 480, height: 620 });
  expect(await catalog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: join(evidence, 'fullstack-directory-narrow.png') });
  await page.setViewportSize({ width: 1280, height: 850 });
  const card = catalog.locator(`[data-expert-id="${saved.id}"]`);
  await card.getByRole('button', { name: saved.name, exact: true }).click();
  const reader = page.locator('.g2-expert-definition');
  const example = reader.getByRole('button', { name: `使用示例：${saved.examplePrompts[1]}`, exact: true });
  await expect(example).toBeInViewport();
  // Wait for the original panel's real width transition before visual evidence.
  await page.waitForFunction(() => document.getAnimations().every(animation =>
    animation.playState !== 'running' || !(animation.effect?.target instanceof Element)
      || !animation.effect.target.contains(document.querySelector('.g2-expert-definition'))));
  await reader.locator('.g2-expert-definition__identity').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(evidence, 'fullstack-detail.png') });
  await page.setViewportSize({ width: 480, height: 620 });
  await example.scrollIntoViewIfNeeded();
  expect(await reader.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: join(evidence, 'fullstack-narrow.png') });
  await page.setViewportSize({ width: 1280, height: 850 });
  await example.click();
  await expect(page.getByTestId('chat-input')).toHaveValue(saved.examplePrompts[1]);
  // Exercise a populated catalog using real bundled roles in this isolated state.
  // This is test setup, never startup seeding or an installation into the user's library.
  const sourcePack = await (await page.request.get(`${base}/api/agents/examples`)).json();
  for (const role of sourcePack.roles.filter(role => role.path !== 'agents/fullstack.md')) {
    const id = `visual-${role.path.split('/').at(-1).replace('.md', '')}`;
    const agent = { id, name: role.name, profileKind: 'expert', agentType: 'clutch', description: role.description,
      markdownDoc: role.markdownDoc, avatar: role.defaults.avatar, tags: role.defaults.tags,
      skills: [], skillUsage: {}, deliverables: [], examplePrompts: role.defaults.examplePrompts ?? [],
      expertSource: { packageId: sourcePack.package_id, rolePath: role.path, version: sourcePack.version,
        license: sourcePack.license, adaptationNotes: role.defaults.adaptationNotes } };
    const response = await page.request.put(`${base}/api/agents/${id}`, { data: { agent, previous: null } });
    expect(response.ok()).toBe(true);
  }
  await page.getByTestId('nav-experts').click();
  await catalog.getByRole('button', { name: '集合更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '刷新', exact: true }).click();
  await expect(catalog.locator('[data-expert-id]')).toHaveCount(7);
  await expect(catalog.getByRole('status', { name: '正在读取专家与团队', exact: true })).toHaveCount(0, { timeout: 90_000 });
  if (await toastClose.count()) await toastClose.click();
  await page.screenshot({ path: join(evidence, 'expert-library-populated.png') });
  expect(executions).toEqual([]);
  expect(errors).toEqual([]);
  await writeFile(join(evidence, 'fullstack-browser.json'), JSON.stringify({ saved, noAutoSend: true,
    originalCreator: true, narrowNoOverflow: true, errors }, null, 2));
} catch (error) {
  await page.screenshot({ path: join(evidence, 'fullstack-browser-failure.png') });
  await writeFile(join(evidence, 'fullstack-browser-failure.txt'), `${error.stack}\n${await page.locator('body').innerText()}`);
  throw error;
} finally {
  await browser.close(); await vite.close();
}

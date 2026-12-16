/** Main-window multi-resource creation, feedback revision and original-task reuse.
 * Only the owning Python harness's model HTTP responses are scripted. */
import { chromium, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { access, readFile, writeFile } from 'node:fs/promises';

const [sidecar, workspace, evidence] = process.argv.slice(2);
const repo = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { createServer } = await import(pathToFileURL(join(dirname(require.resolve('vite/package.json')), 'dist/node/index.js')));
const vite = await createServer({ root: join(repo, 'apps/desktop'), configFile: join(repo, 'apps/desktop/vite.config.ts'),
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null,
    proxy: { '/api': { target: sidecar }, '/health': { target: sidecar }, '/ws': { target: sidecar, ws: true } } } });
let browser;
try {
await vite.listen();
const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
await page.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
const errors = [], submissions = [], decisions = [], runIds = [], reviews = [];
page.on('pageerror', error => errors.push(error.message));
page.on('request', request => {
  if (request.url().endsWith('/api/expert-teams/tasks') && request.method() === 'POST') submissions.push(request.postDataJSON());
  if (/\/runtime\/commands$/.test(request.url()) && request.method() === 'POST') decisions.push(request.postDataJSON());
});
const catalog = async () => (await page.request.get(`${base}/api/expert-teams/library`)).json();
const source = async run => (await page.request.get(`${base}/api/runs/${run}/runtime/source`)).json();
const library = page.getByRole('region', { name: '专家集合' });
const question = page.getByTestId('question-card');
const names = ['云宝核查协调专家', '云宝材料核验专家', '云宝协作核查团队'];
async function submit(prompt) {
  await page.getByTestId('chat-input').fill(prompt);
  const response = page.waitForResponse(reply => reply.url().endsWith('/api/expert-teams/tasks') && reply.request().method() === 'POST');
  await page.getByTestId('chat-send').click();
  const reply = await response;
  expect(reply.ok(), await reply.text()).toBe(true);
  const accepted = await reply.json();
  runIds.push(accepted.run_id);
  return accepted.run_id;
}
async function respond(approved) {
  await question.getByTestId(`question-option-option_${approved ? 1 : 2}`).click();
  await question.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
}
async function openLibrary(tab) {
  await page.getByTestId('nav-experts').click();
  await library.getByRole('button', { name: '集合更多操作', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: '刷新', exact: true })).toBeEnabled();
  await page.keyboard.press('Escape');
  await library.getByRole('tab', { name: tab, exact: true }).click();
}
async function author(edit, approve) {
  const before = await catalog();
  await openLibrary('专家');
  if (edit) {
    await library.getByRole('button', { name: `更多操作：${names[1]}`, exact: true }).click();
    await page.getByRole('menuitem', { name: `对话修改 ${names[1]}`, exact: true }).click();
  }
  else {
    await library.getByRole('button', { name: '创建专家', exact: true }).click();
    await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '对话制作' }).click();
  }
  const dialog = page.getByRole('dialog', { name: edit ? '对话修改专家' : '对话制作专家', exact: true });
  if (edit) await expect(dialog).toContainText('修改对象 · 修订 1');
  await dialog.getByRole('combobox', { name: '专家的模型' }).click();
  await page.getByRole('option', { name: 'connection-a', exact: true }).click();
  const count = submissions.length;
  await dialog.getByRole('button', { name: '准备制作' }).click();
  expect(submissions).toHaveLength(count);
  const run = await submit(edit ? '按试用反馈修订已有团队及两位专家的工作规则，保留模型、能力与协作关系。'
    : '制作核查团队及协调、核验两位专家，一起审阅保存。');
  if (edit) expect(submissions.at(-1).source.editTarget).toEqual(before.experts.find(item => item.name === names[1]).projectSource);
  await expect(question).toContainText('*** Add File:', { timeout: 60_000 });
  await respond(true);
  await expect(question).toContainText('确认保存专家配置', { timeout: 60_000 });
  for (const name of names) await expect(question).toContainText(name);
  await expect(question.locator('details[open]')).toHaveCount(0);
  const pending = (await source(run)).pendingInteraction;
  const changes = pending.authoringReview.changes.filter(item => ['Expert', 'ExpertTeam'].includes(item.resourceKind));
  expect(changes).toHaveLength(3);
  expect(new Set(changes.map(item => item.action))).toEqual(new Set([edit ? 'updated' : 'created']));
  expect(pending.authoringReview.review.summary.errorCount).toBe(0);
  expect(await catalog()).toEqual(before);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(evidence, `review-${edit ? approve ? 'edit' : 'reject' : 'create'}.png`), animations: 'disabled' });
  if (!edit) {
    await page.setViewportSize({ width: 480, height: 620 });
    await expect(question.getByRole('button', { name: /^提交(?:\s|$)/u })).toBeInViewport();
    expect(await question.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: join(evidence, 'review-narrow.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 1280, height: 850 });
  }
  await respond(approve);
  await expect(page.getByText('AUTHORING_TEAM_FINISHED', { exact: true })).toBeVisible({ timeout: 60_000 });
  const after = await catalog();
  expect(after.revision).toBe(before.revision + Number(approve));
  if (!approve) expect(after).toEqual(before);
  const final = await source(run);
  const receipt = final.interactionReceipts.find(item => item.request.interactionId === pending.interactionId);
  expect(receipt.request.executionId).toBe(pending.executionId);
  expect(receipt.response.approved).toBe(approve);
  expect(receipt.request.authoringReview).toEqual(pending.authoringReview);
  reviews.push({ run, approved: approve, revision: after.revision, receipt });
  return after;
}
async function trial(version) {
  await openLibrary('专家团');
  const card = library.locator('.g2-expert-card').filter({ has: page.getByRole('button', { name: names[2], exact: true }) });
  await card.getByRole('button', { name: '准备新任务', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '组队完成任务', exact: true });
  await expect(dialog).toContainText('将在新任务中准备，来源对话和草稿保留。');
  await dialog.getByRole('combobox', { name: '本次权限' }).click();
  await page.getByRole('option', { name: '文件修改 · 逐次确认' }).click();
  await dialog.getByRole('button', { name: '准备任务', exact: true }).click();
  const run = await submit('核查 evidence.txt 并生成报告');
  expect(submissions.at(-1).source.revision).toBe(version);
  await expect(question).toContainText(`report-v${version}.txt`, { timeout: 60_000 });
  await expect(access(join(workspace, `report-v${version}.txt`))).rejects.toMatchObject({ code: 'ENOENT' });
  await respond(true);
  await expect(page.getByText(`TEAM_VERIFIED_V${version}`, { exact: true })).toBeVisible({ timeout: 60_000 });
  return run;
}
try {
  await page.addInitScript(() => localStorage.setItem('workspace_lang', 'zh'));
  await page.goto(base);
  await expect(page.getByTestId('g2-empty-workspace-picker')).toHaveAttribute('title', workspace);
  const first = await author(false, true);
  expect(first.experts).toHaveLength(2);
  expect(first.teams).toHaveLength(1);
  const oldRun = await trial(1);
  const original = await source(oldRun);
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('settings-nav-appearance').click();
  await page.getByRole('tablist', { name: /Light\/Dark|明暗/ }).getByRole('tab', { name: /Dark|深色/ }).click();
  await page.locator('.g2-settings-region__header button').click();
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme', 'dark');
  await author(true, false);
  const second = await author(true, true);
  expect(second.experts.map(item => item.id).sort()).toEqual(first.experts.map(item => item.id).sort());
  expect(second.teams[0].source.ref).toBe(first.teams[0].source.ref);
  await trial(2);
  await page.reload();
  await page.getByTestId(`sidebar-session-${oldRun}`).click();
  await expect(page.getByText('TEAM_VERIFIED_V1', { exact: true })).toBeVisible();
  const count = submissions.length;
  await page.getByTestId('chat-input').fill('CHECK_ORIGINAL_BINDING');
  await page.getByTestId('chat-send').click();
  await expect(question).toContainText('report-reused-v1.txt', { timeout: 60_000 });
  await expect(access(join(workspace, 'report-reused-v1.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(submissions).toHaveLength(count);
  await respond(true);
  await expect(page.getByText('ORIGINAL_BINDING_V1', { exact: true })).toBeVisible({ timeout: 60_000 });
  await page.screenshot({ path: join(evidence, 'original-task-reused.png'), animations: 'disabled' });
  expect(errors).toEqual([]);
  const reports = await Promise.all(['report-v1.txt', 'report-v2.txt', 'report-reused-v1.txt'].map(async name => ({
    path: join(workspace, name), content: await readFile(join(workspace, name), 'utf8'),
  })));
  await writeFile(join(evidence, 'result.json'), JSON.stringify({ runIds, reviews, oldRun,
    oldMission: original.missionId, oldExecution: original.execution.executionId, reports, submissions, decisions, errors }, null, 2));
} finally {
  await page.context().tracing.stop({ path: join(evidence, 'trace.zip') });
}
} finally {
  try {
    await browser?.close();
  } finally {
    await vite.close();
  }
}

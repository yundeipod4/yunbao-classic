/** Product Flow preparation → Composer → native tools, approval and result.
 * Only the model HTTP responses are scripted by the isolated Python harness. */
import { chromium, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFile, rename, stat, writeFile } from 'node:fs/promises';

const [sidecar, workspace, evidence, flowRef, rework, checkpoints] = process.argv.slice(2);
const repo = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { createServer } = await import(pathToFileURL(join(dirname(require.resolve('vite/package.json')), 'dist/node/index.js')));
const vite = await createServer({ root: join(repo, 'apps/desktop'), configFile: join(repo, 'apps/desktop/vite.config.ts'),
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null,
    proxy: { '/api': { target: sidecar }, '/health': { target: sidecar }, '/ws': { target: sidecar, ws: true } } } });
let browser, page;
try {
await vite.listen();
const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
browser = await chromium.launch({ headless: true });
page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
await page.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
const errors = [], submissions = [], decisions = [];
page.on('pageerror', error => errors.push(error.message));
page.on('request', request => {
  if (request.url().endsWith('/api/expert-teams/tasks') && request.method() === 'POST') submissions.push(request.postDataJSON());
  if (/\/runtime\/commands$/.test(request.url()) && request.method() === 'POST') decisions.push(request.postDataJSON());
});
  const library = await (await page.request.get(`${base}/api/expert-teams/library`)).json();
  const flow = library.flows.find(item => item.source.ref === flowRef);
  expect(flow).toBeTruthy();
  await page.addInitScript(() => localStorage.setItem('workspace_lang', 'zh'));
  await page.goto(base);
  const goal = '核查原材料并生成报告';
  await page.getByTestId('chat-input').fill(goal);
  await page.getByTestId('nav-workflows').click();
  const entry = page.getByRole('button', { name: `准备流程：${flow.name}`, exact: true });
  await entry.click();
  const dialog = page.getByRole('dialog', { name: '准备流程任务', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: '协调专家' })).toHaveCount(0);
  const input = dialog.getByRole('textbox', { name: '输入.goal', exact: true });
  const fillFields = async () => {
    await input.fill('USER_FLOW_GOAL');
    const count = dialog.getByRole('spinbutton', { name: '输入.count', exact: true });
    await expect(count).toHaveValue('');
    await dialog.getByRole('button', { name: '使用流程', exact: true }).click();
    await expect(dialog).toBeVisible();
    expect(await count.evaluate(element => element.validity.valueMissing)).toBe(true);
    await count.fill('0.5');
    expect(await count.evaluate(element => element.validity.stepMismatch)).toBe(true);
    await count.fill('0');
    const enabled = dialog.getByRole('checkbox', { name: '输入.enabled', exact: true });
    await enabled.focus();
    await enabled.press('Space');
    await expect(enabled).toBeChecked();
    await enabled.press('Space');
    await expect(enabled).not.toBeChecked();
    const optional = dialog.getByRole('checkbox', { name: '填写 ratio（可选）', exact: true });
    await optional.locator('..').click();
    await dialog.getByRole('spinbutton', { name: '输入.ratio', exact: true }).fill('0.25');
    await optional.locator('..').click();
    await expect(dialog.getByRole('spinbutton', { name: '输入.ratio', exact: true })).toHaveCount(0);
    await optional.locator('..').click();
    await expect(dialog.getByRole('spinbutton', { name: '输入.ratio', exact: true })).toHaveValue('');
    await dialog.getByRole('spinbutton', { name: '输入.ratio', exact: true }).fill('0.25');
    await dialog.getByRole('button', { name: '添加 输入.rows 项', exact: true }).click();
    await dialog.getByRole('textbox', { name: '输入.rows[1].note', exact: true }).fill('保留原材料');
    await dialog.getByRole('button', { name: '添加 输入.rows 项', exact: true }).click();
    await dialog.getByRole('button', { name: '移除 输入.rows 第 2 项', exact: true }).click();
  };
  await fillFields();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(evidence, 'preparation-light.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 480, height: 620 });
  await expect(dialog.getByRole('button', { name: '使用流程', exact: true })).toBeInViewport();
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: join(evidence, 'preparation-narrow.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 850 });
  expect(submissions).toHaveLength(0);
  // An exact source read completing after leaving the page must not open a stale form.
  let releaseRead, readStarted, readFinished;
  const holdRead = new Promise(resolve => { releaseRead = resolve; });
  const started = new Promise(resolve => { readStarted = resolve; });
  const finished = new Promise(resolve => { readFinished = resolve; });
  await page.route('**/api/expert-teams/flow-source', async route => {
    const response = await route.fetch();
    readStarted();
    await holdRead;
    await route.fulfill({ response });
    readFinished();
  });
  await entry.click();
  await started;
  await page.locator('.g2-workflow-orchestration').getByRole('button', { name: '关闭', exact: true }).click();
  releaseRead();
  await finished;
  await page.unroute('**/api/expert-teams/flow-source');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('chat-input')).toHaveValue(goal);
  // Theme through the existing settings owner, not screenshot-only CSS.
  for (const theme of ['dark', 'light']) {
    await page.getByTestId('nav-settings').click();
    await page.getByTestId('settings-nav-appearance').click();
    await page.getByRole('tablist', { name: /Light\/Dark|明暗/ }).getByRole('tab', { name: theme === 'dark' ? /Dark|深色/ : /Light|浅色/ }).click();
    await page.locator('.g2-settings-region__header button').click();
    await expect(page.locator('html')).toHaveAttribute('data-color-scheme', theme);
    if (theme === 'light') break;
    await page.getByTestId('nav-workflows').click();
    await entry.click();
    await expect(input).toBeVisible();
    await page.screenshot({ path: join(evidence, 'preparation-dark.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 480, height: 620 });
    await expect(dialog.getByRole('button', { name: '使用流程', exact: true })).toBeInViewport();
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: join(evidence, 'preparation-narrow-dark.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.locator('.g2-workflow-orchestration').getByRole('button', { name: '关闭', exact: true }).click();
  }
  await page.getByTestId('nav-workflows').click();
  await entry.click();
  await fillFields();
  await dialog.getByRole('combobox', { name: '本次权限' }).click();
  await page.getByRole('option', { name: '文件修改 · 逐次确认', exact: true }).click();
  await dialog.getByRole('button', { name: '使用流程', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('chat-input')).toHaveValue(goal);
  await page.getByRole('button', { name: `流程：${flow.name}`, exact: true }).click();
  await expect(page.getByRole('menuitem', { name: '查看所选专家', exact: true })).toHaveCount(0);
  await page.getByRole('menuitem', { name: '本次流程输入', exact: true }).click();
  await expect(input).toHaveValue('USER_FLOW_GOAL');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  const response = page.waitForResponse(reply => reply.url().endsWith('/api/expert-teams/tasks') && reply.request().method() === 'POST');
  await page.getByTestId('chat-send').click();
  const reply = await response;
  expect(reply.ok(), await reply.text()).toBe(true);
  const accepted = await reply.json();
  expect(submissions).toHaveLength(1);
  expect(submissions[0]).toMatchObject({ executor_kind: 'flow', prompt: goal,
    flow_input: { goal: 'USER_FLOW_GOAL', count: 0, enabled: false, ratio: 0.25, rows: [{ note: '保留原材料' }] },
    permission_mode: 'auto_edit', source: flow.source });
  expect(submissions[0].coordinator).toBeUndefined();
  const question = page.getByTestId('question-card');
  await expect(question).toContainText('flow-report.md', { timeout: 60_000 });
  await expect(question.locator('.qtitle')).not.toHaveText(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i);
  await expect(readFile(join(workspace, '.clutch/artifacts/flow-report.md'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  await question.getByTestId('question-option-option_1').click();
  await question.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
  await expect(question).toContainText('是否接受？', { timeout: 60_000 });
  await expect(question.locator('.qtitle')).not.toContainText('Selection');
  let finalWriteTime;
  if (rework) {
    const checkpoint = async (round, prompt = '是否接受？') => {
      const source = await (await page.request.get(`${base}/api/runs/${accepted.run_id}/runtime/source`)).json();
      await writeFile(join(checkpoints, `checkpoint-${round}.request.tmp`), JSON.stringify({ runId: accepted.run_id,
        executionId: source.execution.executionId, interactionId: source.pendingInteraction.interactionId }));
      await rename(join(checkpoints, `checkpoint-${round}.request.tmp`), join(checkpoints, `checkpoint-${round}.request`));
      await expect.poll(async () => {
        try { return await readFile(join(checkpoints, `checkpoint-${round}.ready`), 'utf8'); }
        catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
      }, { timeout: 45_000 }).toBe('ready');
      // Checkpoint/Project revision changes must not discard the pending card.
      await expect(question).toContainText(prompt);
      await expect(page.getByText('专家连接已断开', { exact: false })).toHaveCount(0);
    };
    if (rework !== 'checkpoint') {
      await checkpoint(1);
      await page.screenshot({ path: join(evidence, 'first-cold-review.png'), animations: 'disabled' });
    }
    const firstWriteTime = (await stat(join(workspace, '.clutch/artifacts/flow-report.md'))).mtimeMs;
    await question.getByTestId('question-option-option_2').click();
    await question.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
    await expect(question).toContainText('flow-report.md', { timeout: 60_000 });
    expect(await readFile(join(workspace, '.clutch/artifacts/flow-report.md'), 'utf8')).toBe('FLOW_ACTUAL_EVIDENCE\n');
    expect((await stat(join(workspace, '.clutch/artifacts/flow-report.md'))).mtimeMs).toBe(firstWriteTime);
    const watch = `**/api/runs/${accepted.run_id}/runtime/watch`;
    const gate = Promise.withResolvers();
    if (rework === 'checkpoint') {
      await checkpoint(1, 'flow-report.md');
      await page.reload();
      await expect(question).toContainText('flow-report.md', { timeout: 30_000 });
      await expect(page.getByText('专家连接已断开', { exact: false })).toHaveCount(0);
      // Reproduce a fast Host release between GET and watch, without a timer
      // or a fabricated response. Only the original second approval may run.
      await page.route(watch, async route => { await gate.promise; await route.continue(); }, { times: 1 });
    }
    await page.screenshot({ path: join(evidence, 'rework-approval.png'), animations: 'disabled' });
    await question.getByTestId('question-option-option_1').click();
    await question.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
    await expect(question).toContainText('是否接受？', { timeout: 60_000 });
    await expect(question.locator('.qtitle')).not.toContainText('Selection');
    expect(await readFile(join(workspace, '.clutch/artifacts/flow-report.md'), 'utf8')).toBe('FLOW_REWORKED_EVIDENCE\n');
    finalWriteTime = (await stat(join(workspace, '.clutch/artifacts/flow-report.md'))).mtimeMs;
    await checkpoint(2);
    if (rework === 'checkpoint') {
      const idle = page.waitForResponse(watch);
      gate.resolve();
      expect((await idle).status()).toBe(409);
    }
    await expect(page.getByTestId('native-question-stop')).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByText('专家连接已断开', { exact: false })).toHaveCount(0);
    await page.screenshot({ path: join(evidence, 'second-review.png'), animations: 'disabled' });
  }
  await question.getByTestId(rework === 'limit' ? 'question-option-option_2' : 'question-option-option_1').click();
  await question.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
  await expect(question).toHaveCount(0, { timeout: 60_000 });
  await expect(page.locator('.g2-chat-feed-host')).toContainText(rework === 'limit' ? 'Rework limit reached' : '已选择「接受」', { timeout: 60_000 });
  const artifactText = rework ? 'FLOW_REWORKED_EVIDENCE' : 'FLOW_ACTUAL_EVIDENCE';
  expect(await readFile(join(workspace, '.clutch/artifacts/flow-report.md'), 'utf8')).toBe(`${artifactText}\n`);
  if (rework) expect((await stat(join(workspace, '.clutch/artifacts/flow-report.md'))).mtimeMs).toBe(finalWriteTime);
  expect(decisions).toHaveLength(rework ? 4 : 2);
  await page.screenshot({ path: join(evidence, 'completed.png'), animations: 'disabled' });
  await page.locator('[data-workspace-path=".clutch/artifacts/flow-report.md"] [data-testid="workspace-output-open"]').last().click();
  await expect(page.getByText(artifactText, { exact: true })).toBeVisible();
  await page.screenshot({ path: join(evidence, 'artifact-preview.png'), animations: 'disabled' });
  expect(errors).toEqual([]);
  await writeFile(join(evidence, 'result.json'), JSON.stringify({ runId: accepted.run_id, submissions, decisions, errors }, null, 2));
} catch (error) {
  if (page) await page.screenshot({ path: join(evidence, 'failure.png'), animations: 'disabled' });
  throw error;
} finally {
  try { if (page) await page.context().tracing.stop({ path: join(evidence, 'trace.zip') }); }
  finally {
    try { if (browser) await browser.close(); }
    finally { await vite.close(); }
  }
}

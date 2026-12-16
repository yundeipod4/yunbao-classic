/** Actual App/API/native bundle story. Only the first publication response is lost. */
import { chromium, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFile, stat, writeFile } from 'node:fs/promises';

const [sidecar, bundleFile, evidence, workspace] = process.argv.slice(2);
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
const errors = [], consoleErrors = [], httpErrors = [], httpErrorBodies = [], taskWrites = [], requests = [];
let receipt;
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
page.on('response', response => {
  if (response.status() >= 400 && response.url().includes('/api/')) {
    httpErrors.push([response.url(), response.status()]);
    httpErrorBodies.push(response.json());
  }
});
page.on('request', request => {
  if (request.method() === 'POST' && /expert-teams\/tasks|runtime\/commands|\/chat/u.test(request.url())) taskWrites.push(request.url());
});
const dialog = page.getByRole('dialog', { name: '导入专家与工作方式' });
try {
  await page.addInitScript(() => localStorage.setItem('workspace_lang', 'zh'));
  await page.goto(base);
  const input = page.getByTestId('chat-input');
  await input.fill('保留科研草稿与当前模型，尚未发送。');
  await page.getByTestId('nav-experts').click();
  const catalog = page.getByRole('region', { name: '专家集合' });
  await catalog.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: /^导入/u }).click();
  // Old WorkBuddy/reference import is still the original authoring editor.
  await dialog.getByRole('button', { name: '从参考目录／ZIP 制作专家' }).click();
  await expect(dialog).toHaveCount(0);
  const editor = page.getByRole('dialog');
  await expect(editor.getByLabel('参考包路径', { exact: true })).toBeVisible();
  await editor.getByRole('button', { name: '关闭', exact: true }).click();
  await catalog.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: /^导入/u }).click();
  const inspected = page.waitForResponse(response => response.url().endsWith('/bundles/import-review'));
  await dialog.getByLabel('选择工作方式包').setInputFiles(bundleFile);
  const review = await (await inspected).json();
  expect(review.skillPayloads.length).toBe(1);
  await expect(dialog.getByText('科研复用团队', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '下一步' })).toBeEnabled();
  expect(requests).toEqual([]);
  await page.screenshot({ path: join(evidence, 'package-review.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: '下一步' }).click();
  await expect(dialog.getByRole('button', { name: '下一步' })).toBeDisabled();
  for (const conflict of review.conflicts) {
    await dialog.getByRole('combobox', { name: `${conflict.importedName}的冲突处理`, exact: true }).click();
    await page.getByRole('option', { name: '另存副本', exact: true }).click();
  }
  await dialog.getByRole('button', { name: '下一步' }).click();
  const workspaceTools = review.resources.find(resource => resource.kind === 'Capability'
    && resource.spec.config.key === 'workspace-tools');
  expect(workspaceTools).toBeTruthy();
  const toolsRef = `capability:${workspaceTools.metadata.id}`;
  const toolsRequirement = review.manifest.requirements.find(item => item.ownerRef === toolsRef);
  const toolsField = dialog.locator('.g2-workmethod-import__binding').filter({
    has: page.getByRole('combobox', { name: '工作区文件与方法的本机能力', exact: true }),
  });
  await expect(toolsField).toHaveCount(1);
  // Readable titles are not identity. Exact source stays available, initially
  // collapsed, and must remain unchanged in the eventual import request.
  const sourceReference = toolsField.getByText(toolsRef, { exact: true });
  await expect(sourceReference).toBeHidden();
  const sourceSummary = toolsField.locator('summary');
  await sourceSummary.focus();
  await page.keyboard.press('Enter');
  await expect(sourceReference).toBeVisible();
  await expect(toolsField.getByText(`原始名称：${workspaceTools.metadata.name}`, { exact: true })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(sourceReference).toBeHidden();
  // Each selection is explicit; choose from the real Host catalog.
  // Binding a model inserts its thinking control. Snapshot names, not live
  // positional locators whose indices would then refer to different fields.
  const bindingLabels = await dialog.getByRole('combobox').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')));
  for (const label of bindingLabels) {
    const combo = dialog.getByRole('combobox', { name: label, exact: true });
    await combo.click();
    if (label.endsWith('的模型')) await page.getByRole('option', { name: /connection-b/u }).click();
    else if (await page.getByRole('option', { name: '安装并绑定包内方法', exact: true }).count()) {
      await page.getByRole('option', { name: '安装并绑定包内方法', exact: true }).click();
    } else await page.getByRole('option', { name: '使用云宝工具（执行时按任务权限）', exact: true }).click();
  }
  await page.setViewportSize({ width: 480, height: 640 });
  await expect(dialog).toBeVisible();
  // Wait for the original Dialog animation before measuring its fixed actions.
  await expect.poll(async () => {
    const rect = await dialog.getByRole('button', { name: '下一步' }).boundingBox();
    return Boolean(rect && rect.y >= 0 && rect.y + rect.height <= 640 && rect.x + rect.width <= 480);
  }).toBe(true);
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.screenshot({ path: join(evidence, 'environment-narrow.png'), animations: 'disabled' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: join(evidence, 'environment-narrow-dark.png'), animations: 'disabled' });
  await page.emulateMedia({ colorScheme: 'light' });
  await dialog.getByRole('button', { name: '下一步' }).click();
  await expect(dialog.getByText(/必需环境尚未配置/u)).toHaveCount(0);
  await dialog.getByText('查看本次选择', { exact: true }).click();
  await expect(dialog.getByText('工作区文件与方法 · 云宝工具', { exact: true })).toBeVisible();
  await page.route('**/api/expert-teams/bundles/import', async route => {
    requests.push(route.request().postDataJSON());
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    receipt = await response.json();
    // Real server has committed; the caller receives no usable receipt.
    if (requests.length === 1) await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    else await route.fulfill({ response });
  });
  await dialog.getByRole('button', { name: '确认导入', exact: true }).click();
  await expect(dialog.getByRole('button', { name: '核对原导入请求' })).toBeVisible({ timeout: 30_000 });
  await dialog.getByRole('button', { name: '暂时关闭' }).click();
  await page.setViewportSize({ width: 1280, height: 850 });
  await catalog.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: /^导入/u }).click();
  await expect(dialog.getByRole('button', { name: '核对原导入请求' })).toBeVisible();
  await dialog.getByRole('button', { name: '核对原导入请求' }).click();
  await expect(dialog.getByText('工作方式已保存', { exact: true })).toBeVisible({ timeout: 30_000 });
  expect(requests[0]).toEqual(requests[1]);
  expect(requests[0].environment).toContainEqual({ kind: 'tools', requirementId: toolsRequirement.id });
  expect(receipt.snapshot.revision).toBe(review.baseRevision + 1);
  expect(receipt.unresolvedRequirements).toEqual([]);
  expect(receipt.unboundExperts).toEqual([]);
  await page.screenshot({ path: join(evidence, 'imported.png'), animations: 'disabled' });
  const preparationRead = page.waitForResponse(response => response.url().endsWith(`/api/expert-teams/library?revision=${receipt.snapshot.revision}`));
  await dialog.getByRole('button', { name: '准备任务', exact: true }).click();
  await preparationRead;
  const prepare = page.getByRole('dialog', { name: '组队完成任务', exact: true });
  await expect(prepare).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(prepare.getByText(/云宝天翼云科研助手专家/u).first()).toBeVisible();
  await expect(prepare.getByRole('combobox', { name: '本次权限' })).toContainText('只读核查');
  await expect(prepare.getByRole('checkbox', { name: '命令执行 · 逐次确认' })).not.toBeChecked();
  await prepare.getByRole('combobox', { name: '本次权限' }).click();
  await page.getByRole('option', { name: '文件修改 · 逐次确认', exact: true }).click();
  await prepare.getByRole('button', { name: '准备任务', exact: true }).click();
  await expect(prepare).toHaveCount(0);
  await expect(input).toHaveValue('保留科研草稿与当前模型，尚未发送。');
  await expect(page.getByText('正在读取常用专家…', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: join(evidence, 'prepared.png'), animations: 'disabled' });
  expect(taskWrites).toEqual([]);
  const writesBeforeSend = [...taskWrites];
  const importedExpert = receipt.snapshot.resources.find(resource => resource.kind === 'Expert'
    && Object.values(receipt.mappings).includes(`expert:${resource.metadata.id}`)
    && resource.metadata.name.includes('云宝天翼云科研助手专家'));
  expect(importedExpert).toBeTruthy();
  const methodRef = importedExpert.spec.capabilities.find(binding => binding.kind === 'skill').ref;
  const method = receipt.snapshot.resources.find(resource => resource.kind === 'Capability'
    && `capability:${resource.metadata.id}` === methodRef);
  expect(method).toBeTruthy();
  const key = method.spec.config.key;
  expect(key).not.toBe('yunbao-builtin/ctyun-research');
  const report = join(workspace, '.clutch/artifacts/research-review.md');
  await input.fill(`核对课题 A 的科研资料，先按方法检查再写报告。 /skill:${key}`);
  const accepting = page.waitForResponse(response => response.url().endsWith('/api/expert-teams/tasks')
    && response.request().method() === 'POST');
  await page.getByTestId('chat-send').click();
  const response = await accepting;
  expect(response.ok(), await response.text()).toBe(true);
  const accepted = await response.json();
  const submission = response.request().postDataJSON();
  expect(submission.skill_invocations).toEqual([key]);
  expect(submission.source.revision).toBe(receipt.snapshot.revision);
  expect(Object.values(receipt.mappings)).toContain(submission.source.ref);
  expect(submission.coordinator.model_id).toBe('connection-b');
  expect(submission.members).toEqual([{
    expert_id: `pragma:workmethods:expert:${importedExpert.metadata.id}`, model_id: 'connection-b',
  }]);
  expect(accepted.runtime).toBe('pragma');
  const question = page.getByTestId('question-card');
  await expect(question).toContainText('*** Add File: .clutch/artifacts/research-review.md', { timeout: 60_000 });
  await expect(question.getByTestId('question-source')).toContainText('云宝天翼云科研助手专家');
  await expect(question.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(readFile(report)).rejects.toMatchObject({ code: 'ENOENT' });
  await page.screenshot({ path: join(evidence, 'imported-approval.png'), animations: 'disabled' });
  await question.getByTestId('question-option-option_1').click();
  await question.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
  await expect(page.getByText('导入科研团队已交付核查报告。', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(question).toHaveCount(0);
  await expect(page.getByTestId('chat-send')).toHaveAccessibleName('继续任务');
  expect(await readFile(report, 'utf8')).toContain('课题 A：样本数据必须持久化。');
  await expect.poll(async () => {
    const response = await page.request.get(`${base}/api/runs/${accepted.run_id}/runtime/source`);
    return (await response.json()).execution.status;
  }, { timeout: 30_000 }).toBe('succeeded');
  const source = await (await page.request.get(`${base}/api/runs/${accepted.run_id}/runtime/source`)).json();
  expect(source.permissionMode).toBe('auto_edit');
  expect(source.commandExecution).toBe('disabled');
  expect(source.interactionReceipts).toHaveLength(1);
  const originalMtime = (await stat(report)).mtimeMs;
  const beforeReload = taskWrites.length;
  await page.reload();
  await page.getByTestId(`sidebar-session-${accepted.run_id}`).click();
  await expect(page.getByTestId('chat-send')).toHaveAccessibleName('继续任务');
  expect(taskWrites.slice(beforeReload)).toEqual([]);
  expect((await stat(report)).mtimeMs).toBe(originalMtime);
  await input.fill('IMPORT_RECHECK：复核原科研报告，补充训练结果未验证的结论。');
  await page.getByTestId('chat-send').click();
  await expect(question).toContainText('*** Update File: .clutch/artifacts/research-review.md', { timeout: 60_000 });
  await expect(question.getByTestId('question-source')).toContainText('云宝天翼云科研助手专家');
  expect((await stat(report)).mtimeMs).toBe(originalMtime);
  await expect(question.getByRole('radio', { checked: true })).toHaveCount(0);
  await question.getByTestId('question-option-option_1').click();
  await question.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
  await expect(page.getByText('导入科研团队已完成复核。', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(question).toHaveCount(0);
  await expect(page.getByTestId('chat-send')).toHaveAccessibleName('继续任务');
  // Streamed final text can precede durable SDK execution settlement.
  await expect.poll(async () => {
    const response = await page.request.get(`${base}/api/runs/${accepted.run_id}/runtime/source`);
    return (await response.json()).execution.status;
  }, { timeout: 30_000 }).toBe('succeeded');
  expect(await readFile(report, 'utf8')).toContain('复核：训练结果仍未验证');
  await page.locator('[data-workspace-path=".clutch/artifacts/research-review.md"] [data-testid="workspace-output-open"]').last().click();
  await expect(page.getByRole('paragraph').filter({
    hasText: '复核：训练结果仍未验证，不把方案当作训练成功。',
  }).last()).toBeVisible();
  await page.screenshot({ path: join(evidence, 'imported-reused-report.png'), animations: 'disabled' });
  const reused = await (await page.request.get(`${base}/api/runs/${accepted.run_id}/runtime/source`)).json();
  expect(reused.missionId).toBe(source.missionId);
  expect(reused.execution.executionId).not.toBe(source.execution.executionId);
  expect(reused.execution.status).toBe('succeeded');
  expect(taskWrites.filter(url => url.endsWith('/api/expert-teams/tasks'))).toHaveLength(1);
  expect(errors).toEqual([]);
  expect(httpErrors.filter(([url, status]) => new URL(url).pathname !== '/api/yunbao/briefing' || status !== 422)).toEqual([]);
  for (const body of await Promise.all(httpErrorBodies)) {
    expect(body.detail.message).toBe('昨天还没有可回顾的活动数据（桌宠活动采集刚启用时需要积累一天）');
  }
  expect(consoleErrors).toEqual(httpErrors.map(() => 'Failed to load resource: the server responded with a status of 422 (Unprocessable Entity)'));
  await writeFile(join(evidence, 'result.json'), JSON.stringify({
    review, receipt, requests, writesBeforeSend, accepted, submission, source, reused,
    errors, httpErrors, consoleErrors, taskWrites,
  }, null, 2));
} catch (error) {
  await page.screenshot({ path: join(evidence, 'failed.png') });
  await writeFile(join(evidence, 'failed.json'), JSON.stringify({ message: error.message, errors, consoleErrors, httpErrors, requests }, null, 2));
  throw error;
} finally {
  await page.context().tracing.stop({ path: join(evidence, 'trace.zip') });
  await browser.close();
  await vite.close();
}

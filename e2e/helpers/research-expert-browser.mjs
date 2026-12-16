/** Real App/API/Pragma/CLI story. The Python fixture controls only external HTTP. */
import { chromium, expect, webkit } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFile, stat, writeFile } from 'node:fs/promises';

const [sidecar, workspace, evidence, nativeExpertJson] = process.argv.slice(2);
const nativeExpert = nativeExpertJson ? JSON.parse(nativeExpertJson) : null;
let nativeExpertId = nativeExpert?.id;
let createdSource;
const repo = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { createServer } = await import(pathToFileURL(join(dirname(require.resolve('vite/package.json')), 'dist/node/index.js')));
const vite = await createServer({ root: join(repo, 'apps/desktop'), configFile: join(repo, 'apps/desktop/vite.config.ts'),
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null,
    proxy: { '/api': { target: sidecar }, '/health': { target: sidecar }, '/ws': { target: sidecar, ws: true } } } });
await vite.listen();
const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
const engine = process.env.YUNBAO_TEST_PRAGMA_WEBKIT === '1' ? webkit : chromium;
const browser = await engine.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 850 } });
const page = await context.newPage();
await page.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
const errors = [], consoleErrors = [], httpErrors = [], httpErrorBodies = [], writes = [];
// WebKit reports same-origin requests cancelled by document teardown as page
// errors. Count only these known shell requests during an explicit reload and
// require a successful response for each from the next document.
const reloadRecoveries = [];
let departing = null;
const shellRequests = ['/api/workstation/focus', '/api/runs/history', '/api/shell-snapshots',
  '/api/scheduled-tasks', '/api/scheduled-tasks/events'];
page.on('pageerror', error => {
  const path = departing && shellRequests.find(path => error.stack?.startsWith(
    'Fetch API cannot load ' + base + path + ' due to access control checks.'));
  if (path) departing.add(path);
  else errors.push(error.message);
});
const reloadPage = async () => {
  if (engine !== webkit) return page.reload();
  const cancelled = new Set(), recovered = new Set();
  let nextDocument = false;
  const newRequests = new WeakSet();
  const onNavigation = frame => { if (frame === page.mainFrame()) nextDocument = true; };
  const onRequest = request => { if (nextDocument) newRequests.add(request); };
  const observe = response => {
    if (!newRequests.has(response.request())) return;
    const url = new URL(response.url());
    if (response.ok() && url.origin === base && cancelled.has(url.pathname)) recovered.add(url.pathname);
  };
  page.on('framenavigated', onNavigation); page.on('request', onRequest); page.on('response', observe);
  try {
    departing = cancelled;
    await page.reload();
    departing = null;
    await expect.poll(() => [...cancelled].filter(path => !recovered.has(path))).toEqual([]);
    reloadRecoveries.push([...recovered]);
  } finally {
    departing = null;
    page.off('framenavigated', onNavigation); page.off('request', onRequest); page.off('response', observe);
  }
};
page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
page.on('response', response => {
  if (response.status() >= 400 && response.url().includes('/api/')) {
    httpErrors.push([response.url(), response.status()]);
    httpErrorBodies.push(response.json());
  }
});
page.on('request', request => {
  if (request.method() !== 'GET' && request.url().includes('/api/')) writes.push(request.url());
});
const id = 'yunbao-builtin-ctyun-research', name = nativeExpert ? '云宝天翼云科研助手专家 · 核验' : '云宝天翼云科研助手专家';
const key = 'yunbao-builtin/ctyun-research';
const file = join(workspace, 'research-status.json');
try {
  await context.addInitScript(() => localStorage.setItem('workspace_lang', 'zh'));
  await page.goto(base);
  const input = page.getByTestId('chat-input');
  await input.fill('保留科研任务草稿，暂不执行。');
  await page.getByTestId('nav-experts').click();
  const catalog = page.getByRole('region', { name: '专家集合' });
  const builtinCard = catalog.locator(`[data-expert-id="${id}"]`);
  const artwork = await builtinCard.locator('.g2-expert-avatar img').getAttribute('src');
  if (nativeExpertId) {
    const template = (await (await page.request.get(base + '/api/expert-teams/library')).json()).experts.find(item => item.id === nativeExpertId);
    await catalog.getByRole('button', { name: '创建专家', exact: true }).click();
    const chooser = page.getByRole('dialog', { name: '创建专家', exact: true });
    await expect(chooser.getByRole('button', { name: /^对话制作/u })).toBeVisible();
    await expect(chooser.getByRole('button', { name: /^导入/u })).toBeVisible();
    const reading = page.waitForResponse(r => r.url().endsWith('/expert-editor/new'));
    await chooser.getByRole('button', { name: /^手工配置/u }).click();
    const options = await (await reading).json();
    const editor = page.getByRole('dialog', { name: '手工配置专家' });
    const missing = editor.getByRole('group', { name: '待填写的必填项' });
    await expect(missing.getByRole('button')).toHaveCount(5);
    for (const field of ['职责范围', '角色指令', '项目模型配置', '简介', '名称']) {
      await missing.getByRole('button', { name: field, exact: true }).click();
      await expect(editor.getByLabel(field, { exact: true })).toBeFocused();
    }
    await editor.getByLabel('名称', { exact: true }).fill(name);
    await editor.getByLabel('简介', { exact: true }).fill(template.description);
    await editor.getByRole('combobox', { name: '云宝形象' }).click();
    await page.getByRole('option', { name: '宇航员云宝' }).click();
    await editor.getByText('示例问题', { exact: true }).click();
    for (const [i, prompt] of template.examplePrompts.entries()) await editor.getByLabel('问题 ' + (i + 1)).fill(prompt);
    await editor.getByRole('tab', { name: '工作方式' }).click();
    await editor.getByLabel('职责范围').fill(template.scope);
    await editor.getByLabel('角色指令').fill(template.markdownDoc);
    await editor.getByRole('tab', { name: '模型与技能' }).click();
    await editor.getByRole('combobox', { name: '项目模型配置' }).click();
    await page.getByRole('option', { name: /connection-b/u }).click();
    const method = Object.values(options.skills).find(item => item.key === key);
    expect(method.name).toBe('科研计算');
    await expect(editor.getByText(method.description, { exact: true })).toBeVisible();
    await expect(missing).toHaveCount(0);
    const skillSearch = editor.getByRole('searchbox', { name: '搜索项目技能' });
    await skillSearch.fill('资源池');
    await expect(editor.getByRole('checkbox', { name: method.name, exact: true })).toBeVisible();
    await editor.getByText(method.name, { exact: true }).click();
    await expect(editor.getByRole('checkbox', { name: method.name, exact: true })).toBeChecked();
    await skillSearch.fill('exact/allowed');
    await expect(editor.getByRole('checkbox', { name: 'duplicate-label', exact: true })).toHaveCount(1);
    await expect(editor.getByText('项目技能 · 已选 1 项')).toBeVisible();
    await skillSearch.fill('无匹配的测试名称');
    await expect(editor.getByText('未找到匹配的技能。')).toBeVisible();
    await skillSearch.fill('');
    await expect(editor.getByRole('checkbox', { name: method.name, exact: true })).toBeChecked();
    await editor.getByText('工作区工具', { exact: true }).click();
    for (const label of ['读取文件', '执行命令']) await editor.getByText(label, { exact: true }).click();
    const beforeReview = writes.length;
    await page.setViewportSize({ width: 480, height: 620 });
    // Compare layout height without sampling intermediate animation transforms.
    const editorHeight = await editor.evaluate(node => getComputedStyle(node).height);
    await editor.getByRole('tab', { name: '保存预览' }).click();
    const preview = editor.getByRole('region', { name: '待保存配置' });
    await expect(preview.getByRole('heading', { name, exact: true })).toBeVisible();
    await expect(preview.getByText(template.scope, { exact: true })).toHaveCount(1);
    await expect(preview).toContainText('connection-b');
    await expect(preview).toContainText('科研计算 · 必要方法');
    await expect(preview).toContainText('读取文件、执行命令');
    await expect(editor.getByRole('button', { name: '创建专家', exact: true })).toBeInViewport();
    expect(await editor.evaluate(node => getComputedStyle(node).height)).toBe(editorHeight);
    expect(await editor.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(writes).toHaveLength(beforeReview);
    await editor.screenshot({ path: join(evidence, 'expert-create-review-narrow.png') });
    await page.setViewportSize({ width: 1280, height: 850 });
    await editor.screenshot({ path: join(evidence, 'expert-create-review.png') });
    const saving = page.waitForResponse(r => r.url().endsWith('/expert-editor/create'));
    await editor.getByRole('button', { name: '创建专家', exact: true }).click();
    const response = await saving, library = await response.json();
    expect(response.ok(), JSON.stringify(library)).toBe(true);
    const saved = library.experts.find(item => item.projectSource.ref === library.savedRef);
    expect(saved.id).not.toBe(nativeExpertId);
    nativeExpertId = saved.id;
    createdSource = saved.projectSource;
    await expect(editor).toHaveCount(0);
  }
  const expert = catalog.locator(`[data-expert-id="${nativeExpertId || id}"]`);
  await expect(expert.getByRole('button', { name, exact: true })).toBeVisible();
  await expect(expert.getByRole('button', { name: nativeExpertId ? '召唤' : '本次使用', exact: true })).toBeEnabled();
  await expect(expert.locator('.g2-expert-avatar img')).toHaveAttribute('src', artwork);
  await expert.getByRole('button', { name, exact: true }).click();
  const reader = page.locator('.g2-expert-definition');
  await expect(reader.getByRole('heading', { name, exact: true })).toBeVisible();
  await expect(reader.locator('.g2-expert-avatar img')).toHaveAttribute('src', artwork);
  await expect(reader.getByRole('button', { name: /^使用示例：/u })).toHaveCount(3);
  await expect(reader.getByRole('heading', { name: /^使用的方法/u })).toBeVisible();
  await expect(reader).toContainText(nativeExpertId ? '可单独召唤，也可加入专家团' : '内置专家 · 原稿只读');
  await expect(reader).not.toContainText('云宝专家角色；执行环境在使用时明确绑定。');
  const editResearch = async (editorPage, marker, first) => {
    const editor = editorPage.getByRole('dialog', { name: '配置专家' });
    await expect(editor.getByRole('textbox', { name: '名称', exact: true })).toHaveValue(name);
    await editor.getByRole('tab', { name: '模型与技能' }).click();
    await expect(editor.getByRole('combobox', { name: '项目模型配置' })).toContainText('kimi-k3');
    await expect(editor.getByRole('checkbox', { checked: true, name: '科研计算' })).toHaveCount(1);
    await expect(editor.getByText(/科研计算方法：开发机/)).toBeVisible();
    await editor.getByRole('tab', { name: '工作方式' }).click();
    const role = editor.getByRole('textbox', { name: '角色指令' });
    const original = await role.inputValue();
    await role.fill(' ');
    await editor.getByRole('tab', { name: '专家介绍' }).click();
    await editor.getByRole('button', { name: '角色指令', exact: true }).click();
    await expect(role).toBeFocused();
    await expect(editor.getByRole('button', { name: '保存修订' })).toBeDisabled();
    await role.fill(first ? original + '\n' + marker : original.replace('核验口径甲', marker));
    await editor.getByRole('textbox', { name: '交付内容' }).fill('科研环境核验记录');
    await editor.getByRole('tab', { name: '保存预览' }).click();
    const preview = editor.getByRole('region', { name: '待保存配置' });
    await expect(preview).toContainText('科研计算');
    await preview.getByText('角色指令', { exact: true }).click();
    await expect(preview.getByText(new RegExp(marker, 'u'))).toBeVisible();
    if (first) {
      await editorPage.setViewportSize({ width: 480, height: 620 });
      await expect(editor.getByRole('button', { name: '保存修订' })).toBeInViewport();
      expect(await editor.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await editor.screenshot({ path: join(evidence, 'expert-manual-revision.png') });
      await editorPage.setViewportSize({ width: 1280, height: 850 });
    }
    const response = editorPage.waitForResponse(r => r.url().endsWith('/expert-editor/publish'));
    await editor.getByRole('button', { name: '保存修订' }).click();
    const published = await response;
    expect(published.ok(), await published.text()).toBe(true);
    const library = await published.json();
    expect(library.savedRef).toBe(createdSource.ref);
    await expect(editor).toHaveCount(0);
    return library.experts.find(item => item.id === nativeExpertId).projectSource;
  };
  let acceptedSource = createdSource;
  let subsequentSource;
  if (nativeExpertId) {
    await reader.getByRole('button', { name: '更多专家操作' }).click();
    await expect(page.getByRole('menuitem', { name: '对话修改', exact: true })).toBeVisible();
    await page.getByRole('menuitem', { name: '手工配置', exact: true }).click();
    acceptedSource = await editResearch(page, '核验口径甲', true);
    expect(acceptedSource.revision).toBeGreaterThan(createdSource.revision);
    await expect(reader).toContainText('科研环境核验记录');
  }
  const theme = async value => {
    await page.getByTestId('nav-settings').click();
    await page.getByTestId('settings-nav-appearance').click();
    await page.getByRole('tablist', { name: /Light\/Dark|明暗/u }).getByRole('tab', { name: value === 'dark' ? /Dark|深色/u : /Light|浅色/u }).click();
    await page.locator('.g2-settings-region__header button').click();
    await expect(page.locator('html')).toHaveAttribute('data-color-scheme', value);
    await page.getByTestId('nav-experts').click();
    await expect(catalog.getByRole('status').filter({ hasText: '正在读取' })).toHaveCount(0);
    await expect(expert.getByRole('button', { name: nativeExpertId ? '召唤' : '本次使用', exact: true })).toBeEnabled();
    await expect(reader.getByRole('button', { name: nativeExpertId ? '召唤' : '本次使用', exact: true })).toBeEnabled();
  };
  for (const value of ['light', 'dark']) {
    await theme(value);
    await expect.poll(() => page.locator('.g2-workspace-panel.is-open').evaluate(
      node => node.getAnimations().filter(animation => animation.playState === 'running').length,
    )).toBe(0);
    await page.screenshot({ path: join(evidence, `research-card-detail-${value}.png`), animations: 'disabled' });
  }
  await theme('light');
  await page.locator('.g2-workspace-panel.is-open .g2-workspace-panel-tab__close').click();
  await expert.getByRole('button', { name: '设为常用', exact: true }).click();
  await expect(expert.getByRole('button', { name: '移出常用', exact: true })).toBeVisible();
  await expert.getByRole('button', { name: nativeExpertId ? '召唤' : '本次使用', exact: true }).click();
  if (!nativeExpertId) {
    await expect(input).toHaveValue('保留科研任务草稿，暂不执行。');
    await page.getByRole('button', { name: `专家：${name}`, exact: true }).click();
    await page.getByRole('menuitem', { name: '组队完成任务' }).click();
  }
  const dialog = page.getByRole('dialog', { name: nativeExpertId ? '召唤专家' : '组队完成任务', exact: true });
  if (nativeExpertId) {
    await expect(dialog).toContainText(name);
    await expect(dialog).toContainText('kimi-k3');
    await expect(dialog.getByRole('combobox', { name: /模型|协调专家/u })).toHaveCount(0);
    await page.setViewportSize({ width: 480, height: 620 });
    await expect(dialog.getByRole('button', { name: '使用专家', exact: true })).toBeInViewport();
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: join(evidence, 'research-single-preparation-narrow.png') });
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(input).toHaveValue('保留科研任务草稿，暂不执行。');
    await page.setViewportSize({ width: 1280, height: 850 });
    await expert.getByRole('button', { name: nativeExpertId ? '召唤' : '本次使用', exact: true }).click();
  } else {
    await dialog.getByRole('combobox', { name: '协调专家', exact: true }).click();
    await page.getByRole('option', { name: '云宝研发专家', exact: true }).click();
    await dialog.getByRole('combobox', { name: '协调专家的模型' }).click();
    await page.getByRole('option', { name: 'connection-a', exact: true }).click();
    await dialog.getByText(name, { exact: true }).click();
    await expect(dialog.getByRole('checkbox', { name })).toBeChecked();
    await dialog.getByRole('combobox', { name: `${name}的模型` }).click();
    await page.getByRole('option', { name: 'connection-b', exact: true }).click();
  }
  await expect(dialog.getByRole('checkbox', { name: '命令执行 · 逐次确认' })).not.toBeChecked();
  await dialog.getByText('命令执行 · 逐次确认', { exact: true }).click();
  await expect(dialog.getByRole('combobox', { name: '本次权限' })).toContainText('文件工具 · 只读');
  await dialog.screenshot({ path: join(evidence, 'research-preparation.png') });
  await dialog.getByRole('button', { name: nativeExpertId ? '使用专家' : '准备任务', exact: true }).click();
  await expect(input).toHaveValue('保留科研任务草稿，暂不执行。');
  expect(writes.filter(url => url.endsWith('/api/expert-teams/tasks'))).toEqual([]);
  const goal = '创建指定科研开发机，查询确认状态并保存报告。';
  await input.fill(goal);
  const methods = page.getByRole('group', { name: '专家方法' });
  if (!nativeExpertId) {
    await expect(methods.getByRole('button', { name: /duplicate-label.*exact\/manual/u })).toHaveCount(1);
    await expect(methods.getByRole('button', { name: /duplicate-label.*exact\/allowed/u })).toHaveCount(1);
    await expect(page.getByText('已选择，下次发送时使用。草稿已保留。', { exact: true })).toHaveCount(0);
  }
  await methods.getByRole('button', { name: '使用科研计算', exact: true }).click({ timeout: 8000 });
  await expect(methods.getByRole('button', { name: '已选用科研计算', exact: true })).toBeDisabled();
  await expect(input).toHaveValue(`/skill:${key}\n${goal}`);
  expect(writes.filter(url => url.endsWith('/api/expert-teams/tasks'))).toEqual([]);
  await page.screenshot({ path: join(evidence, 'research-method-selected.png') });
  const accepting = page.waitForResponse(response => response.url().endsWith('/api/expert-teams/tasks') && response.request().method() === 'POST');
  await page.getByTestId('chat-send').click();
  const response = await accepting;
  expect(response.ok(), await response.text()).toBe(true);
  const accepted = await response.json();
  expect(response.request().postDataJSON().skill_invocations).toEqual([key]);
  expect(response.request().postDataJSON().title).toContain('创建指定科研开发机');
  if (nativeExpertId) {
    expect(response.request().postDataJSON()).toMatchObject({ executor_kind: 'expert', members: [],
      coordinator: { expert_id: nativeExpertId } });
    expect(response.request().postDataJSON().source).toEqual(acceptedSource);
  }
  expect(accepted.runtime).toBe('pragma');
  const acceptedRole = page.getByRole('button', { name: nativeExpertId ? `专家：${name}` : '专家团：云宝研发专家 · 专家团', exact: true });
  const checkAcceptedRole = async () => {
    await expect(acceptedRole).toBeVisible();
    await expect(methods).toHaveCount(0);
    await expect(acceptedRole).not.toContainText('下轮：');
    await expect(acceptedRole.locator('.g2-expert-avatar')).toHaveCount(0);
    await acceptedRole.click();
    const menu = page.getByRole('menu', { name: '选择专家' });
    await expect(menu).toHaveCount(0);
    await expect(page.locator('.g2-accepted-expert__facts')).toBeVisible();
    await page.keyboard.press('Escape');
  };
  // An awaiting-human turn replaces the composer with the original question
  // card. Check the accepted source here, then the visible composer after the
  // questions resolve; do not race the first frame before the card arrives.
  await expect.poll(async () => {
    const source = await (await page.request.get(`${base}/api/runs/${accepted.run_id}/runtime/source`)).json();
    return { executorKind: source.executorKind, coordinatorName: source.coordinatorName };
  }).toEqual({ executorKind: nativeExpertId ? 'expert' : 'team', coordinatorName: nativeExpertId ? name : '云宝研发专家' });
  const question = page.getByTestId('question-card');
  const approve = async command => {
    await expect(question).toContainText(command, { timeout: 60_000 });
    await expect(question.getByTestId('question-source')).toContainText(name);
    await expect(question.getByRole('radio', { checked: true })).toHaveCount(0);
    await question.getByTestId('question-option-option_1').click();
    await question.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
  };
  await expect(question).toContainText('ide create', { timeout: 60_000 });
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
  await page.setViewportSize({ width: 480, height: 620 });
  await expect(question.getByRole('button', { name: /^提交(?:\s|$)/u })).toBeVisible();
  expect(await question.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: join(evidence, 'research-approval-narrow.png') });
  await page.setViewportSize({ width: 1280, height: 850 });
  await approve('ide create');
  await expect(question).toContainText('ide detail', { timeout: 60_000 });
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
  await approve('ide detail');
  await expect(page.getByText('科研状态已核对，查询结果已保存。', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(question).toHaveCount(0);
  await expect(page.getByTestId('working-indicator')).toHaveCount(0);
  await expect(page.getByTestId('chat-send')).toHaveAccessibleName('继续任务');
  await checkAcceptedRole();
  expect(JSON.parse(await readFile(file, 'utf8')).ide.state).toBe('RUNNING');
  const work = page.getByTestId('turn-fold').first().getByRole('button', { name: '工作过程', exact: true });
  if (await work.getAttribute('aria-expanded') === 'false') await work.click();
  await expect(page.getByText('工作区变化 · 来源未确认', { exact: true })).toBeVisible();
  await page.locator('[data-workspace-path="research-status.json"] [data-testid="workspace-output-open"]').click();
  await expect(page.getByText(/"state": "RUNNING"/u)).toBeVisible();
  await page.screenshot({ path: join(evidence, 'research-opened-result.png') });
  await page.getByRole('button', { name: '关闭标签页', exact: true }).click();
  const source = await (await page.request.get(`${base}/api/runs/${accepted.run_id}/runtime/source`)).json();
  expect(source.permissionMode).toBe('read_only');
  expect(source.commandExecution).toBe('confirm_each_call');
  if (nativeExpertId) {
    expect(source.invocations).toHaveLength(1);
    await expect(page.getByTestId('subagent-grid')).toHaveCount(0);
  }
  expect(source.interactionReceipts).toHaveLength(2);
  expect(source.interactionReceipts.every(r => r.response.approved && r.request.origin.name === name)).toBe(true);
  expect(source.fileChanges.every(change => change.provenance === 'workspace-observation')).toBe(true);
  // Carry this same scientific task through the existing record owner. Reading,
  // organizing and checking evidence must not run the expert or its CLI again.
  const runtimeWrites = () => writes.filter(url => /runtime\/commands|expert-teams\/tasks/u.test(url)).length;
  const writesBeforeNotes = runtimeWrites();
  const artifactBeforeNotes = await stat(file);
  const notePath = `${base}/api/yunbao/task-notes/${accepted.run_id}`;
  await page.getByTestId('chat-context-indicator').click();
  const records = page.locator('.task-record-detail').filter({ visible: true });
  await records.getByRole('button', { name: '整理任务记录', exact: true }).click();
  await expect(records.getByText('任务记录已保存，请核对归纳与证据。', { exact: true })).toBeVisible({ timeout: 30_000 });
  await records.getByRole('button', { name: '检查一次', exact: true }).click();
  await expect(records.getByText('本次检查已保存，请核对发现及覆盖范围。', { exact: true })).toBeVisible({ timeout: 30_000 });
  const savedNotes = await (await page.request.get(notePath)).json();
  const report = savedNotes.document.entries[0].evidence[0];
  expect(report.kind).toBe('agent_claim');
  expect(report.outcome).toBe('reported');
  const reportRef = report.sources[0];
  expect(reportRef.key.kind).toBe('native_message');
  expect(reportRef.key.execution_id).toBe(source.execution.executionId);
  expect(savedNotes.document.checks).toHaveLength(1);
  expect(savedNotes.document.checks[0].unknowns[0].text).toBe('开发机状态不等于框架或训练已通过验证。');
  const openReportSource = async ({ restored = false } = {}) => {
    await records.getByRole('tab', { name: '复盘', exact: true }).click();
    const supportingRecords = records.getByRole('button', { name: '过程记录与回用', exact: true });
    if (await supportingRecords.getAttribute('aria-expanded') === 'false') await supportingRecords.click();
    const entry = records.locator('[data-task-note-entry]').filter({ hasText: '核验科研开发机' });
    const entryDisclosure = entry.locator(':scope > details');
    const evidenceDisclosure = entry.locator('section').filter({ has: page.getByRole('heading', { name: '结果与证据', exact: true }) })
      .locator('details');
    for (const disclosure of [entryDisclosure, evidenceDisclosure]) {
      if (restored) await expect(disclosure).toHaveJSProperty('open', true);
      else if (!await disclosure.evaluate(node => node.open)) await disclosure.locator(':scope > summary').click();
    }
    await entry.locator('.task-record-source').filter({ hasText: '科研状态已核对，查询结果已保存。' })
      .getByRole('button', { name: '查看来源', exact: true }).click();
    await expect(records.locator('.task-record-source-detail').getByText('当前保留来源 · 只读证据', { exact: true }))
      .toBeVisible({ timeout: 30_000 });
    await expect(records.locator('.task-record-source-detail')).toContainText('科研状态已核对，查询结果已保存。');
    await expect(records.locator('.task-record-source-detail')).not.toContainText('科研复核已完成，仅查询原开发机。');
    await expect(records.locator('.task-record-source-detail')).toContainText(source.execution.executionId);
  };
  await openReportSource();
  await page.screenshot({ path: join(evidence, 'research-record-source.png') });
  expect(runtimeWrites()).toBe(writesBeforeNotes);
  expect((await stat(file)).mtimeMs).toBe(artifactBeforeNotes.mtimeMs);
  await page.getByRole('button', { name: '关闭标签页', exact: true }).click();
  // The new-task input is already visible while the sidebar loads the saved
  // task. Check the actual browser read before inspecting its composer.
  const reopenTask = async () => {
    const [read] = await Promise.all([
      page.waitForResponse(`${base}/api/runs/${accepted.run_id}/runtime/source`),
      reloadPage().then(() => page.getByTestId(`sidebar-session-${accepted.run_id}`).click()),
    ]);
    expect(read.ok()).toBe(true);
    expect((await read.json()).missionId).toBe(source.missionId);
    await expect(page.getByTestId('chat-send')).toHaveAccessibleName('继续任务');
  };
  await reopenTask();
  await checkAcceptedRole();
  expect((await (await page.request.get(notePath)).json()).document).toEqual(savedNotes.document);
  expect(runtimeWrites()).toBe(writesBeforeNotes);
  // Existing tasks keep their accepted method binding. Attempting to replace
  // it on continuation must remain explicit, keep the draft, and send nothing.
  if (nativeExpertId) {
    // A separate window edits the same definition while the accepted task stays open.
    const editingPage = await page.context().newPage();
    await editingPage.goto(base);
    await editingPage.getByTestId('nav-experts').click();
    const research = editingPage.locator('[data-expert-id="' + nativeExpertId + '"]');
    await research.getByRole('button', { name: '更多操作：' + name }).click();
    await editingPage.getByRole('menuitem', { name: '手工配置 ' + name }).click();
    subsequentSource = await editResearch(editingPage, '核验口径乙', false);
    expect(subsequentSource.revision).toBeGreaterThan(acceptedSource.revision);
    await editingPage.close();
  }
  const beforeUnsupported = writes.length;
  await input.fill(`RESEARCH_RECHECK：再次核对同一开发机，不重复创建。 /skill:${key}`);
  await page.getByTestId('chat-send').click();
  await expect(page.getByRole('alert')).toContainText('继续沿用原 Skill 和任务配置');
  await expect(input).toHaveValue(`RESEARCH_RECHECK：再次核对同一开发机，不重复创建。 /skill:${key}`);
  expect(writes.slice(beforeUnsupported).filter(url => url.includes('/runtime/commands'))).toEqual([]);
  await input.fill('RESEARCH_RECHECK：再次核对同一开发机，不重复创建。');
  const logName = 'research-followup.log';
  const logText = 'RESEARCH_LOG_READ: only local process exit_code=0; cloud training status remains unverified.';
  const filePicker = page.locator('[data-input-owner="g2-composer-file-picker"]');
  await filePicker.setInputFiles({ name: logName, mimeType: 'application/octet-stream', buffer: Buffer.from([0, 1, 2]) });
  await expect(page.getByRole('alert')).toContainText('日志含有二进制控制字符');
  await expect(page.getByTestId('chat-send')).toBeDisabled();
  await page.getByRole('button', { name: 'Remove ' + logName }).click();
  const imported = page.waitForResponse(response => response.url().endsWith('/api/workspace/attachments/document'));
  if (nativeExpertId) {
    const dataTransfer = await page.evaluateHandle(({ logName, logText }) => {
      const data = new DataTransfer();
      data.items.add(new File([logText], logName));
      return data;
    }, { logName, logText });
    await input.dispatchEvent('drop', { dataTransfer });
  } else {
    await filePicker.setInputFiles({
      name: logName, mimeType: 'application/octet-stream', buffer: Buffer.from(logText),
    });
  }
  const uploadedLog = await imported;
  expect(uploadedLog.ok(), await uploadedLog.text()).toBe(true);
  const savedPath = (await uploadedLog.json()).path;
  expect(await readFile(join(workspace, savedPath), 'utf8')).toBe(logText);
  await expect(page.getByText('research-followup.log', { exact: true })).toBeVisible();
  const savedDraft = await page.evaluate(id =>
    JSON.parse(localStorage.getItem('yunbao.composer-draft.' + encodeURIComponent(id))), accepted.run_id);
  expect(savedDraft.inputValue).toBe('RESEARCH_RECHECK：再次核对同一开发机，不重复创建。');
  expect(savedDraft.attachments.map(item => item.path)).toEqual([savedPath]);
  await reopenTask();
  await expect(input).toHaveValue('RESEARCH_RECHECK：再次核对同一开发机，不重复创建。');
  await expect(page.getByText('research-followup.log', { exact: true })).toBeVisible();
  await page.getByTestId('chat-send').click();
  await approve('ide detail');
  await expect(question).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByText('科研复核已完成，仅查询原开发机。', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('working-indicator')).toHaveCount(0);
  await expect(page.getByTestId('chat-send')).toHaveAccessibleName('继续任务');
  const reused = await (await page.request.get(`${base}/api/runs/${accepted.run_id}/runtime/source`)).json();
  expect(reused.execution.status).toBe('succeeded');
  expect(reused.missionId).toBe(source.missionId);
  expect(reused.acceptedUsers.at(-1).text).toBe('RESEARCH_RECHECK：再次核对同一开发机，不重复创建。');
  expect(reused.acceptedUsers.at(-1).attachments).toEqual([
    expect.objectContaining({ kind: 'file', name: logName, path: savedPath }),
  ]);
  if (nativeExpertId) expect(JSON.stringify(reused.histories)).toContain('RESEARCH_LOG_READ');
  expect(reused.historyPage.turns.length).toBeGreaterThan(source.historyPage.turns.length);
  expect(reused.execution.executionId).not.toBe(source.execution.executionId);
  expect(reused.invocations[0].contextId).toBe(source.invocations[0].contextId);
  await checkAcceptedRole();
  const before = writes.length;
  await reopenTask();
  await expect(page.getByText('research-followup.log', { exact: true }).first()).toBeVisible();
  const restored = await (await page.request.get(`${base}/api/runs/${accepted.run_id}/runtime/source`)).json();
  expect(restored.acceptedUsers.at(-1).attachments).toEqual(reused.acceptedUsers.at(-1).attachments);
  expect(writes.slice(before).filter(url => /runtime\/commands|expert-teams\/tasks/u.test(url))).toEqual([]);
  await page.screenshot({ path: join(evidence, 'research-reused.png') });
  await page.getByTestId('chat-context-indicator').click();
  expect((await (await page.request.get(notePath)).json()).document).toEqual(savedNotes.document);
  await openReportSource({ restored: true });
  const originalReport = await page.request.post(`${notePath}/source`, { data: reportRef.key });
  expect(originalReport.ok(), await originalReport.text()).toBe(true);
  const originalEvidence = await originalReport.json();
  expect(originalEvidence.key).toEqual(reportRef.key);
  expect(originalEvidence.text).toContain('科研状态已核对，查询结果已保存。');
  expect(originalEvidence.text).not.toContain('科研复核已完成，仅查询原开发机。');
  await page.screenshot({ path: join(evidence, 'research-record-after-continuation.png') });
  expect(writes.slice(before).filter(url => /runtime\/commands|expert-teams\/tasks/u.test(url))).toEqual([]);
  expect(errors).toEqual([]);
  // The isolated Home has no previous-day activity. Verify that precise
  // existing empty-state response; do not suppress other API/console errors.
  const errorBodies = await Promise.all(httpErrorBodies);
  const consoleResponses = [];
  let rejectedUploads = 0;
  for (const [index, [url, status]] of httpErrors.entries()) {
    if (new URL(url).pathname === '/api/workspace/attachments/document') {
      expect(status).toBe(403);
      expect(errorBodies[index].detail.message).toContain('日志含有二进制控制字符');
      rejectedUploads++;
      consoleResponses.push('Failed to load resource: the server responded with a status of 403 (Forbidden)');
    } else {
      expect([new URL(url).pathname, status]).toEqual(['/api/yunbao/briefing', 422]);
      expect(errorBodies[index].detail.message).toBe('昨天还没有可回顾的活动数据（桌宠活动采集刚启用时需要积累一天）');
      consoleResponses.push('Failed to load resource: the server responded with a status of 422 (Unprocessable Entity)');
    }
  }
  expect(rejectedUploads).toBe(1);
  expect([...consoleErrors].sort()).toEqual(consoleResponses.sort());
  await writeFile(join(evidence, 'result.json'), JSON.stringify({ accepted, source, reused, savedNotes, reportRef, acceptedSource, subsequentSource, reloadRecoveries, errors, consoleErrors, httpErrors, writes }, null, 2));
} catch (error) {
  await page.screenshot({ path: join(evidence, 'failed.png') });
  await writeFile(join(evidence, 'failed.json'), JSON.stringify({ message: error.message, errors, consoleErrors, httpErrors, writes }, null, 2));
  throw error;
} finally {
  await page.context().tracing.stop({ path: join(evidence, 'trace.zip') });
  await browser.close();
  await vite.close();
}

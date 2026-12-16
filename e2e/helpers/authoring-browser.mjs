/** Real main window → original authoring/compiler/Project → native Expert trial.
 * Only the HTTP model is scripted by the owning Python harness. */
import { chromium, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeFile } from 'node:fs/promises';

const [sidecar, workspace, evidence, scenario] = process.argv.slice(2);
const recordMode = scenario === 'browser-records';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { createServer } = await import(pathToFileURL(join(dirname(require.resolve('vite/package.json')), 'dist/node/index.js')));
const vite = await createServer({ root: join(repo, 'apps/desktop'), configFile: join(repo, 'apps/desktop/vite.config.ts'),
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null,
    proxy: { '/api': { target: sidecar }, '/health': { target: sidecar }, '/ws': { target: sidecar, ws: true } } } });
await vite.listen();
const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 850 } });
const page = await context.newPage();
await page.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
const errors = [], submissions = [], decisions = [];
page.on('pageerror', error => errors.push(error.message));
page.on('request', request => {
  if (request.url().endsWith('/api/expert-teams/tasks') && request.method() === 'POST') submissions.push(request.postDataJSON());
  if (/\/runtime\/commands$/.test(request.url()) && request.method() === 'POST') decisions.push(request.postDataJSON());
});
const catalog = async () => (await page.request.get(`${base}/api/expert-teams/library`)).json();
const waitForLibrary = async library => {
  await library.getByRole('button', { name: '集合更多操作', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: '刷新', exact: true })).toBeEnabled();
  await page.keyboard.press('Escape');
};
const submit = async () => {
  const reply = page.waitForResponse(response => response.url().endsWith('/api/expert-teams/tasks') && response.request().method() === 'POST');
  await page.getByTestId('chat-send').click();
  const result = await reply;
  expect(result.ok(), await result.text()).toBe(true);
  return result.json();
};
try {
  await page.addInitScript(() => localStorage.setItem('workspace_lang', 'zh'));
  await page.goto(base);
  await page.getByTestId('nav-experts').click();
  const library = page.getByRole('region', { name: '专家集合' });
  await waitForLibrary(library);
  await library.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '对话制作' }).click();
  const creator = page.getByRole('dialog', { name: '创建专家', exact: true });
  await expect(creator.getByText('请先选择本机项目，再制作专家。', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: '对话制作专家', exact: true })).toHaveCount(0);
  expect(submissions).toHaveLength(0);
  await creator.getByRole('button', { name: '关闭', exact: true }).click();
  await library.getByRole('button', { name: '返回对话', exact: true }).click();
  await page.getByRole('button', { name: '选专家', exact: true }).click();
  const expertMenu = page.getByRole('menu', { name: '选择专家', exact: true });
  await expect(expertMenu.getByText('正在刷新…', { exact: true })).toHaveCount(0);
  await expect(expertMenu.getByRole('menuitem', { name: '对话制作专家', exact: true })).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: '对话制作专家', exact: true })).toHaveCount(0);
  expect(submissions).toHaveLength(0);
  await page.keyboard.press('Escape');
  const selected = await page.request.post(`${base}/api/workspaces`, { data: { path: workspace } });
  expect(selected.ok(), await selected.text()).toBe(true);
  await page.reload();
  await expect(page.getByTestId('g2-empty-workspace-picker')).toHaveAttribute('title', workspace);
  const goal = '创建一位云宝材料核查专家，绑定实际文件读取能力；审阅后由我确认保存。';
  await page.getByTestId('chat-input').fill(goal);
  await page.getByTestId('nav-experts').click();
  await waitForLibrary(library);
  await library.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '对话制作' }).click();
  const dialog = page.getByRole('dialog', { name: '对话制作专家', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: '协调专家' })).toHaveCount(0);
  await expect(dialog.getByText('保存为可复用团队')).toHaveCount(0);
  await dialog.getByRole('combobox', { name: '专家的模型' }).click();
  await page.getByRole('option', { name: 'connection-a', exact: true }).click();
  await expect(dialog.getByRole('combobox', { name: '本次权限' })).toContainText('制作与保存');
  const registry = await (await page.request.get(`${base}/api/skills`)).json();
  const method = registry.skills.find(item => item.relativePath === 'allowed');
  expect(method).toBeTruthy();
  const methods = dialog.getByLabel('制作参考方法', { exact: true });
  const selectMaterials = async () => {
    await methods.locator(':scope > summary').click();
    await methods.getByRole('combobox', { name: '添加参考方法' }).click();
    await page.getByRole('option', { name: `${method.label} · ${method.key}`, exact: true }).click();
    const references = methods.getByLabel('方法参考选取', { exact: true });
    if (await references.getAttribute('open') === null) await references.locator(':scope > summary').click();
    await references.getByLabel('Skill 相对参考路径').fill('business.md');
    await references.getByRole('button', { name: '预览参考', exact: true }).click();
    const preview = page.getByRole('dialog', { name: '参考文件', exact: true });
    await expect(preview.getByLabel('参考正文（只读）')).toHaveValue(/SELECTED_AUTHORING_REFERENCE/);
    await preview.getByRole('button', { name: '用于本次生成' }).click();
    await expect(references.getByLabel('已选择的方法参考')).toContainText('business.md');
  };
  await selectMaterials();
  await expect(dialog.getByRole('button', { name: '准备制作' })).toBeEnabled();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(evidence, 'preparation-light.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 480, height: 620 });
  await expect(dialog.getByRole('button', { name: '准备制作' })).toBeInViewport();
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: join(evidence, 'preparation-narrow.png'), animations: 'disabled' });
  await methods.getByLabel('Skill 相对参考路径').scrollIntoViewIfNeeded();
  await expect(methods.getByRole('button', { name: '预览参考', exact: true })).toBeInViewport();
  await expect(dialog.getByRole('button', { name: '准备制作' })).toBeInViewport();
  await page.screenshot({ path: join(evidence, 'preparation-narrow-materials.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  expect(submissions).toHaveLength(0);
  await page.setViewportSize({ width: 1280, height: 850 });
  // Use the product preference rather than screenshot-only CSS injection.
  for (const theme of ['dark', 'light']) {
    await page.getByTestId('nav-settings').click();
    await page.getByTestId('settings-nav-appearance').click();
    await page.getByRole('tablist', { name: /Light\/Dark|明暗/ }).getByRole('tab', { name: theme === 'dark' ? /Dark|深色/ : /Light|浅色/ }).click();
    await page.locator('.g2-settings-region__header button').click();
    await page.getByTestId('nav-experts').click();
    await expect(page.locator('html')).toHaveAttribute('data-color-scheme', theme);
    await waitForLibrary(library);
    if (theme === 'light') break;
    await library.getByRole('button', { name: '创建专家', exact: true }).click();
    await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '对话制作' }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('combobox', { name: '专家的模型' }).click();
    await page.getByRole('option', { name: 'connection-a', exact: true }).click();
    await expect(dialog.getByRole('button', { name: '准备制作' })).toBeEnabled();
    await selectMaterials();
    await page.screenshot({ path: join(evidence, 'preparation-dark.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 480, height: 620 });
    await expect(dialog.getByRole('button', { name: '准备制作' })).toBeInViewport();
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: join(evidence, 'preparation-narrow-dark.png'), animations: 'disabled' });
    await methods.getByLabel('已选择的方法参考').scrollIntoViewIfNeeded();
    await expect(methods.getByLabel('已选择的方法参考')).toBeInViewport();
    await expect(dialog.getByRole('button', { name: '准备制作' })).toBeInViewport();
    await page.screenshot({ path: join(evidence, 'preparation-narrow-materials-dark.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await page.setViewportSize({ width: 1280, height: 850 });
  }
  // Original captured source → unified creator → the same native preparation.
  const selectedText = 'NOTE_SELECTED_RULE：只依据当前证据判断完成。';
  const materialPreviewLabel = recordMode ? '预览任务记录 · 1 项' : '预览笔记选文 · 制作参考选文';
  if (recordMode) {
    const post = async (path, data) => {
      const response = await page.request.post(base + path, { data });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    const sourceRun = 'authoring-material-source';
    await post('/api/sessions', { run_id: sourceRun, title: '选材来源', status: 'idle', open: true });
    let document;
    const observe = async text => {
      document = (await post('/api/yunbao/task-notes/' + sourceRun + '/observations', {
        request_id: crypto.randomUUID(), document_id: document?.id ?? null,
        expected_revision: document?.revision ?? 0, text, sources: [], related_entry_ids: [],
      })).document;
    };
    await observe(selectedText);
    await observe('UNSELECTED_PRIVATE_NOTE：本条未选中。');
    const original = structuredClone(document);
    const { artifact } = await post('/api/yunbao/artifact/collect-task-notes', {
      request_id: crypto.randomUUID(), title: '制作参考任务记录', room: '', kind: 'snapshot',
      run_id: sourceRun, document_id: document.id, revision: document.revision,
    });
    await page.getByTestId('nav-museum').click();
    await page.locator('[data-museum-artifact-id="' + artifact.id + '"] .g2-museum-card').click();
    const reader = page.getByRole('dialog');
    await reader.getByRole('tab', { name: '概况', exact: true }).click();
    await reader.getByRole('button', { name: '过程记录与回用', exact: true }).click();
    await reader.locator('[data-task-note-entry="' + original.entries[0].id + '"]').getByRole('checkbox').locator('..').click();
    await reader.getByRole('button', { name: '用于创建专家', exact: true }).click();
    await expect(creator.getByRole('button', { name: materialPreviewLabel, exact: true })).toBeVisible();
    await page.screenshot({ path: join(evidence, 'creation-from-record.png'), animations: 'disabled' });
    await creator.getByRole('button', { name: '对话制作' }).click();
    await observe('LATER_NOTE_RULE：选取后的新增内容。');
    await dialog.getByRole('button', { name: materialPreviewLabel, exact: true }).click();
    const preview = page.getByRole('dialog', { name: '任务记录 · 1 项', exact: true });
    await expect(preview).toContainText(selectedText);
    await expect(preview).toContainText('来源藏品 ' + artifact.id);
    await expect(preview).not.toContainText('UNSELECTED_PRIVATE_NOTE');
    await expect(preview).not.toContainText('LATER_NOTE_RULE');
    await preview.getByRole('button', { name: '关闭', exact: true }).click();
  } else {
  const body = selectedText + '\n\nUNSELECTED_PRIVATE_NOTE：不进入制作。';
  const noteResponse = await page.request.post(base + '/api/workspace/notes/create', { data: { title: '制作参考选文', content: body } });
  expect(noteResponse.ok(), await noteResponse.text()).toBe(true);
  const note = await noteResponse.json();
  const notePage = await page.context().newPage();
  await notePage.goto(base + '/?notesWindow=1&note=' + encodeURIComponent(note.path));
  const noteContent = notePage.locator('.cm-content');
  await expect(noteContent).toContainText(selectedText);
  await noteContent.click();
  await notePage.keyboard.press('ControlOrMeta+A');
  await notePage.keyboard.press('ArrowLeft');
  await notePage.keyboard.down('Shift');
  for (let index = 0; index < selectedText.length; index++) await notePage.keyboard.press('ArrowRight');
  await notePage.keyboard.up('Shift');
  await notePage.getByRole('button', { name: '更多', exact: true }).click();
  await notePage.getByRole('menuitem', { name: '选文创建专家', exact: true }).click();
  const notePreview = notePage.getByRole('dialog', { name: '用选文创建专家', exact: true });
  await expect(notePreview).not.toContainText('UNSELECTED_PRIVATE_NOTE');
  await notePreview.getByRole('button', { name: '带入主窗口创建器', exact: true }).click();
  await expect(creator.getByRole('button', { name: '预览笔记选文 · 制作参考选文', exact: true })).toBeVisible();
  await expect(notePreview).toHaveCount(0);
  await page.setViewportSize({ width: 480, height: 620 });
  await expect(creator.getByRole('button', { name: '手工编辑' })).toBeInViewport();
  expect(await creator.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.screenshot({ path: join(evidence, 'creation-choice-narrow.png'), animations: 'disabled' });
  await creator.getByRole('button', { name: '对话制作' }).click();
  await page.setViewportSize({ width: 1280, height: 850 });
  const noteSnapshot = await page.request.get(base + '/api/workspace/note', { params: { path: note.path } });
  expect(noteSnapshot.ok(), await noteSnapshot.text()).toBe(true);
  const { sha256 } = await noteSnapshot.json();
  const updateNote = await page.request.post(base + '/api/workspace/note', { data: { path: note.path, base_sha256: sha256, content: body + '\nLATER_NOTE_RULE' } });
  expect(updateNote.ok(), await updateNote.text()).toBe(true);
  await dialog.getByRole('button', { name: '预览笔记选文 · 制作参考选文', exact: true }).click();
  const capturedPreview = page.getByRole('dialog', { name: '笔记选文 · 制作参考选文', exact: true });
  await expect(capturedPreview).toContainText(selectedText);
  await expect(capturedPreview).not.toContainText('LATER_NOTE_RULE');
  await expect(capturedPreview).not.toContainText('UNSELECTED_PRIVATE_NOTE');
  await capturedPreview.getByRole('button', { name: '关闭', exact: true }).click();
  await notePage.close();
  }
  await dialog.getByRole('combobox', { name: '专家的模型' }).click();
  await page.getByRole('option', { name: 'connection-a', exact: true }).click();
  await selectMaterials();
  await methods.getByRole('button', { name: `移除参考方法 ${method.key}`, exact: true }).click();
  await expect(methods.getByLabel('已选择的方法参考')).toHaveCount(0);
  await methods.locator(':scope > summary').click();
  await selectMaterials();
  await dialog.getByRole('button', { name: '准备制作' }).click();
  await expect(page.getByTestId('chat-input')).toHaveValue(goal);
  await page.getByRole('button', { name: '专家：云宝专家助手', exact: true }).click();
  await page.getByRole('menuitem', { name: '本次专家配置' }).click();
  await expect(dialog.getByRole('button', { name: materialPreviewLabel, exact: true })).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: '专家的模型' })).toContainText('connection-a');
  await methods.locator(':scope > summary').click();
  await expect(methods.getByLabel('已选参考方法')).toContainText(method.label);
  await methods.getByLabel('方法参考选取', { exact: true }).locator(':scope > summary').click();
  await expect(methods.getByLabel('已选择的方法参考')).toContainText('business.md');
  await dialog.getByRole('button', { name: recordMode ? '移除任务记录选材' : '移除笔记选文 · 制作参考选文', exact: true }).click();
  await expect(dialog.getByRole('button', { name: materialPreviewLabel, exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: '专家：云宝专家助手', exact: true }).click();
  await page.getByRole('menuitem', { name: '本次专家配置' }).click();
  await expect(dialog.getByRole('button', { name: materialPreviewLabel, exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  expect(submissions).toHaveLength(0);
  const accepted = await submit();
  if (recordMode) {
    expect(submissions[0].source.materials.task_note_materials[0].selection.entries).toHaveLength(1);
    expect(submissions[0].source.materials.task_note_materials[0].selection.entries[0].task_context.text).toBe(selectedText);
    expect(submissions[0].source.materials.task_note_materials[0].selection.source.kind).toBe('collection');
  } else {
    expect(submissions[0].source.materials.note_selections).toHaveLength(1);
    expect(submissions[0].source.materials.note_selections[0]).toMatchObject({ content: selectedText, from: 0, to: selectedText.length });
  }
  expect(submissions[0]).toMatchObject({ executor_kind: 'expert', source: { builtin: 'authoring', materials: {
    skill_keys: [method.key], skill_references: [{ key: method.key, path: 'business.md' }],
  } }, skill_invocations: [],
    members: [], prompt: goal, permission_mode: 'auto_edit', coordinator: { expert_id: '0000000000pragma', model_id: 'connection-a' } });
  const question = page.getByTestId('question-card');
  await expect(question).toContainText('*** Add File:', { timeout: 60_000 });
  await expect(question.getByRole('radio', { checked: true })).toHaveCount(0);
  expect((await catalog()).experts).toEqual([]);
  await question.getByTestId('question-option-option_1').click();
  await question.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
  await expect(question).toContainText('确认保存专家配置', { timeout: 60_000 });
  await expect(question).toContainText('新建 · 专家 · 云宝材料核查专家');
  await expect(question).not.toContainText('Commit this validated');
  await expect(question.locator('details[open]')).toHaveCount(0);
  const definitionReads = [];
  let interruptNextPage = true;
  // Keep the actual source reader; reduce its native page size and interrupt
  // one transport response to exercise retained content and exact-offset retry.
  await page.route('**/runtime/prepared-definition?*', async route => {
    const url = new URL(route.request().url());
    definitionReads.push(Object.fromEntries(url.searchParams));
    if (Number(url.searchParams.get('offset')) > 0 && interruptNextPage) {
      interruptNextPage = false;
      await route.fulfill({ status: 503, contentType: 'application/json',
        body: JSON.stringify({ detail: { message: '读取暂时中断，请重试。' } }) });
      return;
    }
    url.searchParams.set('limit_chars', '300');
    await route.continue({ url: url.toString() });
  });
  const complete = question.locator('details').filter({ has: page.locator(':scope > summary').filter({ hasText: /^完整配置/u }) }).first();
  await complete.locator(':scope > summary').click();
  expect(definitionReads).toHaveLength(0);
  const resource = complete.locator('details').filter({ has: page.locator(':scope > summary', { hasText: '云宝材料核查专家' }) });
  await resource.locator(':scope > summary').click();
  await expect(resource.getByRole('button', { name: '读取下一段', exact: true })).toBeVisible();
  const firstChunk = await resource.locator('pre').innerText();
  await resource.getByRole('button', { name: '读取下一段', exact: true }).click();
  await expect(resource.getByRole('alert')).toContainText('读取暂时中断');
  expect(await resource.locator('pre').innerText()).toBe(firstChunk);
  await resource.getByRole('button', { name: '重试读取', exact: true }).click();
  await expect(resource.getByRole('alert')).toHaveCount(0);
  await expect(resource.getByRole('status')).toHaveCount(0);
  expect(definitionReads[2]).toEqual(definitionReads[1]);
  for (let pageNumber = 0; pageNumber < 20 && await resource.getByRole('button', { name: '读取下一段', exact: true }).count(); pageNumber++) {
    await resource.getByRole('button', { name: '读取下一段', exact: true }).click();
    await expect(resource.getByRole('status')).toHaveCount(0);
  }
  await expect(resource).toContainText('instructions:');
  await expect(resource).toContainText('已完整读取');
  const originalDefinition = await resource.locator('pre').innerText();
  await question.getByTestId('question-option-option_1').click();
  const countBeforeCodeReading = decisions.length;
  await resource.locator('code[tabindex="0"]').focus();
  await page.keyboard.press('ArrowDown');
  await expect(question.getByTestId('question-option-option_1')).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Enter');
  await expect(question).toContainText('确认保存专家配置');
  expect(decisions).toHaveLength(countBeforeCodeReading);
  await question.getByTestId('question-option-option_1').click();
  await page.setViewportSize({ width: 480, height: 620 });
  await expect(question.getByRole('button', { name: /^提交(?:\s|$)/u })).toBeInViewport();
  expect(await question.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: join(evidence, 'prepared-definition-narrow.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 1280, height: 850 });
  await complete.locator(':scope > summary').click();
  await page.unroute('**/runtime/prepared-definition?*');
  let releaseOldRead;
  let finishOldRead;
  const oldReadFinished = new Promise(resolve => { finishOldRead = resolve; });
  let holdOldRead = true;
  await page.route('**/runtime/prepared-definition?*', async route => {
    if (!holdOldRead) { await route.continue(); return; }
    holdOldRead = false;
    await new Promise(resolve => { releaseOldRead = resolve; });
    await route.fulfill({ status: 503, contentType: 'application/json',
      body: JSON.stringify({ detail: { message: '旧读取失败' } }) });
    finishOldRead();
  });
  await complete.locator(':scope > summary').click();
  await resource.locator(':scope > summary').click();
  await expect(resource.getByRole('status')).toBeVisible();
  await expect.poll(() => typeof releaseOldRead).toBe('function');
  await complete.locator(':scope > summary').click();
  await complete.locator(':scope > summary').click();
  await resource.locator(':scope > summary').click();
  await expect(resource).toContainText('已完整读取');
  releaseOldRead();
  await oldReadFinished;
  await expect(resource.getByRole('alert')).toHaveCount(0);
  expect(await resource.locator('pre').innerText()).toBe(originalDefinition);
  await complete.locator(':scope > summary').click();
  await page.unroute('**/runtime/prepared-definition?*');
  expect((await catalog()).experts).toEqual([]);
  await expect(question.getByRole('radio', { checked: true })).toHaveCount(0);
  await page.screenshot({ path: join(evidence, 'save-approval.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 480, height: 620 });
  await expect(question.getByRole('button', { name: /^提交(?:\s|$)/u })).toBeInViewport();
  expect(await question.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: join(evidence, 'save-approval-narrow.png'), animations: 'disabled' });
  await question.getByTestId('question-option-option_1').click();
  const countBeforeReview = decisions.length;
  const summary = question.locator('summary').filter({ hasText: '关联能力与模型' });
  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(summary.locator('..')).toHaveAttribute('open', '');
  await expect(summary.locator('..')).toContainText('模型配置');
  await expect(summary.locator('..')).toContainText('connection-a');
  await expect(summary.locator('..')).not.toContainText('connection\\-a');
  expect(decisions).toHaveLength(countBeforeReview);
  expect((await catalog()).experts).toEqual([]);
  await page.screenshot({ path: join(evidence, 'save-review-expanded-narrow.png'), animations: 'disabled' });
  await page.keyboard.press('Enter');
  await expect(summary.locator('..')).not.toHaveAttribute('open', '');
  expect(decisions).toHaveLength(countBeforeReview);
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('settings-nav-appearance').click();
  await page.getByRole('tablist', { name: /Light\/Dark|明暗/ }).getByRole('tab', { name: /Dark|深色/ }).click();
  await page.locator('.g2-settings-region__header button').click();
  await page.getByTestId(`sidebar-session-${accepted.run_id}`).click();
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme', 'dark');
  await expect(question).toContainText('确认保存专家配置');
  await page.setViewportSize({ width: 480, height: 620 });
  await expect(question.getByRole('button', { name: /^提交(?:\s|$)/u })).toBeInViewport();
  expect(await question.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: join(evidence, 'save-approval-narrow-dark.png'), animations: 'disabled' });
  expect(decisions).toHaveLength(countBeforeReview);
  await page.setViewportSize({ width: 1280, height: 850 });
  await expect(question.getByTestId('question-option-option_1')).toHaveAttribute('aria-checked', 'true');
  await question.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
  await expect(page.getByText('AUTHORING_FINISHED', { exact: true })).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('dock-work-tab-questions').click();
  const receipt = page.locator('[data-question-receipt]').filter({ hasText: '确认保存专家配置' });
  await receipt.getByText('查看确认内容', { exact: true }).click();
  await expect(receipt).toContainText('新建 · 专家 · 云宝材料核查专家');
  await receipt.locator('summary').filter({ hasText: '关联能力与模型' }).click();
  await expect(receipt).toContainText('connection-a');
  await receipt.locator('summary').filter({ hasText: /^完整配置/u }).click();
  await receipt.locator('summary').filter({ hasText: /^云宝材料核查专家$/u }).click();
  await expect(receipt).toContainText('已完整读取');
  expect(await receipt.locator('summary').filter({ hasText: /^云宝材料核查专家$/u }).locator('..').locator('pre').innerText()).toBe(originalDefinition);
  expect(decisions).toHaveLength(countBeforeReview + 1);
  await page.screenshot({ path: join(evidence, 'save-receipt-dark.png'), animations: 'disabled' });
  await page.getByTestId('dock-work-tab-questions').click();
  let saved = await catalog();
  expect(saved.revision).toBe(1);
  expect(saved.experts).toHaveLength(1);
  await page.getByTestId('chat-input').fill('保留制作反馈草稿');
  await page.getByTestId('nav-experts').click();
  const card = library.locator('.g2-expert-card').filter({ has: page.getByRole('button', { name: '云宝材料核查专家', exact: true }) });
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: '云宝材料核查专家', exact: true }).click();
  const definitionPanel = page.locator('.g2-expert-definition');
  await definitionPanel.getByRole('button', { name: '更多专家操作', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: '对话修改', exact: true })).toBeEnabled();
  await page.route('**/api/expert-teams/library', route => route.fulfill({ status: 503, contentType: 'application/json',
    body: JSON.stringify({ detail: { message: '修改准备读取失败，请重试。' } }) }));
  await page.getByRole('menuitem', { name: '对话修改', exact: true }).click();
  await expect(definitionPanel.getByRole('alert')).toContainText('修改准备读取失败');
  await definitionPanel.getByRole('button', { name: '更多专家操作', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: '对话修改', exact: true })).toBeEnabled();
  await page.unroute('**/api/expert-teams/library');
  await page.getByRole('menuitem', { name: '对话修改', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '对话修改专家', exact: true })).toBeVisible();
  await page.getByRole('dialog', { name: '对话修改专家', exact: true }).getByRole('button', { name: '取消', exact: true }).click();
  await card.getByRole('button', { name: '更多操作：云宝材料核查专家', exact: true }).click();
  await page.getByRole('menuitem', { name: '对话修改 云宝材料核查专家', exact: true }).click();
  const editDialog = page.getByRole('dialog', { name: '对话修改专家', exact: true });
  await expect(editDialog).toContainText('云宝材料核查专家');
  await expect(editDialog).toContainText('修改对象 · 修订 1');
  await expect(editDialog).toContainText('将在新任务中准备');
  await page.setViewportSize({ width: 480, height: 620 });
  await expect(editDialog.getByRole('button', { name: '准备制作' })).toBeInViewport();
  expect(await editDialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: join(evidence, 'targeted-edit-narrow-dark.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 1280, height: 850 });
  await editDialog.getByRole('combobox', { name: '专家的模型' }).click();
  await page.getByRole('option', { name: 'connection-a', exact: true }).click();
  await editDialog.getByRole('button', { name: '准备制作' }).click();
  await expect(page.getByTestId('chat-input')).toHaveValue('');
  await expect(page.getByRole('button', { name: '专家：修改：云宝材料核查专家', exact: true })).toBeVisible();
  expect(submissions).toHaveLength(1);
  const editSource = saved.experts[0].projectSource;
  await page.getByTestId('chat-input').fill('补充核查方法，保留原模型、能力和身份。');
  const edited = await submit();
  expect(submissions[1].source).toEqual({ builtin: 'authoring', editTarget: editSource });
  await expect(question).toContainText('*** Add File:', { timeout: 60_000 });
  await question.getByTestId('question-option-option_1').click();
  await question.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
  await expect(question).toContainText('确认保存专家配置', { timeout: 60_000 });
  await expect(question).toContainText('更新 · 专家 · 云宝材料核查专家');
  expect((await catalog()).revision).toBe(1);
  await page.screenshot({ path: join(evidence, 'targeted-edit-review.png'), animations: 'disabled' });
  await question.getByTestId('question-option-option_1').click();
  await question.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
  await expect(page.getByText('TARGETED_EDIT_SAVED', { exact: true })).toBeVisible({ timeout: 60_000 });
  saved = await catalog();
  expect(saved.revision).toBe(2);
  expect(saved.experts).toHaveLength(1);
  expect(saved.experts[0].projectSource.ref).toBe(editSource.ref);
  await page.getByTestId(`sidebar-session-${accepted.run_id}`).click();
  await expect(page.getByTestId('chat-input')).toHaveValue('保留制作反馈草稿');
  await page.getByTestId('nav-experts').click();
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: '准备新任务', exact: true }).click();
  const trialDialog = page.getByRole('dialog', { name: '召唤专家', exact: true });
  await expect(trialDialog).toContainText('将在新任务中准备');
  await trialDialog.getByRole('button', { name: '使用专家' }).click();
  await expect(page.getByTestId('chat-input')).toHaveValue('');
  expect(submissions).toHaveLength(2);
  await page.getByTestId('chat-input').fill('读取 evidence.txt，核对真实材料。');
  const trial = await submit();
  await expect(page.getByText('SAVED_EXPERT_VERIFIED', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('chat-input')).toHaveAttribute('placeholder', '填写本次继续或修改的要求，沿用原任务配置');
  expect(submissions[2].source).toEqual(saved.experts[0].projectSource);
  await page.screenshot({ path: join(evidence, 'trial-result.png') });
  await page.getByTestId(`sidebar-session-${accepted.run_id}`).click();
  await expect(page.getByTestId('chat-input')).toHaveValue('保留制作反馈草稿');
  await expect(page.getByText('AUTHORING_FINISHED', { exact: true })).toBeVisible();
  await page.getByTestId('nav-experts').click();
  await waitForLibrary(library);
  await library.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '对话制作' }).click();
  await expect(dialog).toContainText('将在新任务中准备');
  await dialog.getByRole('combobox', { name: '专家的模型' }).click();
  await page.getByRole('option', { name: 'connection-a', exact: true }).click();
  await dialog.getByRole('button', { name: '准备制作' }).click();
  await expect(page.getByTestId('chat-input')).toHaveValue('');
  await expect(page.getByRole('button', { name: '专家：云宝专家助手', exact: true })).toBeVisible();
  await page.getByTestId(`sidebar-session-${accepted.run_id}`).click();
  await expect(page.getByTestId('chat-input')).toHaveValue('保留制作反馈草稿');
  expect(submissions).toHaveLength(3);
  // A delayed definition read cannot replace an uncertain accepted request.
  await page.getByTestId('nav-experts').click();
  await card.getByRole('button', { name: '准备新任务', exact: true }).click();
  await expect(trialDialog).toContainText('将在新任务中准备，来源对话和草稿保留。');
  await trialDialog.getByRole('button', { name: '使用专家' }).click();
  await page.getByRole('button', { name: '专家：云宝材料核查专家', exact: true }).click();
  await page.getByRole('menuitem', { name: '查看所选专家', exact: true }).click();
  await definitionPanel.getByRole('button', { name: '更多专家操作', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: '对话修改', exact: true })).toBeEnabled();
  let releaseEditRead;
  let finishEditRead;
  const editReadFinished = new Promise(resolve => { finishEditRead = resolve; });
  await page.route('**/api/expert-teams/library', async route => {
    await new Promise(resolve => { releaseEditRead = resolve; });
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(saved) });
    finishEditRead();
  });
  await page.getByRole('menuitem', { name: '对话修改', exact: true }).click();
  await expect.poll(() => typeof releaseEditRead).toBe('function');
  await page.route('**/api/expert-teams/tasks', route => route.fulfill({ status: 502, contentType: 'application/json',
    body: JSON.stringify({ detail: { message: '接受结果暂时未知' } }) }));
  await page.getByTestId('chat-input').fill('保留原请求，不重复发起');
  await page.getByTestId('chat-send').click();
  await expect(page.getByRole('button', { name: '核对提交', exact: true })).toBeVisible();
  releaseEditRead();
  await editReadFinished;
  await expect(definitionPanel.getByRole('alert')).toContainText('当前任务提交尚未确认');
  await expect(editDialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: '核对提交', exact: true })).toBeVisible();
  await expect(page.getByTestId('chat-input')).toHaveValue('保留原请求，不重复发起');
  expect(submissions).toHaveLength(4);
  await page.unroute('**/api/expert-teams/library');
  await page.unroute('**/api/expert-teams/tasks');
  expect(errors).toEqual([]);
  await writeFile(join(evidence, 'result.json'), JSON.stringify({ accepted, edited, trial, saved, submissions, errors,
    missingWorkspaceFeedback: ['catalog', 'dock'], originDraftPreserved: true, dockPreparationPreservesOrigin: true,
    targetedEdit: { exactRevisionVisible: true, narrowDark: true, originDraftPreserved: true, selectionDidNotSubmit: true,
      definitionFailureVisible: true, definitionRetryAvailable: true, lateReadPreservesUnknownRequest: true },
    review: { readableScope: true, keyboardDisclosureDidNotApprove: true, savedReceiptReadable: true, narrowDark: true,
      originalDefinitionPaged: true, failedPagePreserved: true, exactOffsetRetry: true, historicalDefinitionUnchanged: true,
      closedReadCannotReplaceReopenedContent: true, codeKeyboardDidNotChangeDecision: true,
      definitionReads }, decisions }, null, 2));
} catch (error) {
  await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await page.context().tracing.stop({ path: join(evidence, 'trace.zip') });
  await browser.close();
  await vite.close();
}

import { test, expect, type Page } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { sidecarBaseUrl } from '../../helpers/sidecar.js';

// Start fixtures/expert-trial-service.py with a fresh isolated root first.
// No page routes, synthetic tool events or alternate React App are used here.
test.skip(process.env.YUNBAO_EXPERT_TRIAL_SERVICE !== '1', 'Requires the localhost-only expert trial service');
const base = process.env.YUNBAO_EXPERTS_TEST_URL ?? 'http://127.0.0.1:5194';

async function api(page: Page, path: string, data?: unknown) {
  const host = path.startsWith('/__expert_fixture/') ? sidecarBaseUrl() : base;
  const result = data === undefined
    ? await page.request.get(`${host}${path}`)
    : await page.request.post(`${host}${path}`, { data });
  expect(result.ok(), await result.text()).toBe(true);
  return result.json();
}

async function activeRun(page: Page) {
  const host = page.locator('.g2-chat-feed-host[data-active-run-id]');
  await expect(host).toHaveCount(1);
  return (await host.getAttribute('data-active-run-id'))!;
}

async function send(page: Page, prompt: string, expected: string) {
  await page.getByTestId('chat-input').fill(prompt);
  await page.getByTestId('chat-send').click();
  const run = await activeRun(page);
  await expect.poll(async () => {
    const { state } = await api(page, `/api/runs/${run}/state`);
    return state.status === 'idle' && state.messages.some((message: any) => message.text.includes(expected));
  }, { timeout: 60000 }).toBe(true);
  await expect(page.getByText(expected, { exact: true })).toBeVisible();
  return { run, ...(await api(page, `/api/runs/${run}/state`)) };
}

test('selected Skill references create an expert that reads the exact method and evidence in a separate task', async ({ page }, info) => {
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const fixture = await api(page, '/__expert_fixture/evidence');
  await api(page, '/api/workspaces', { path: fixture.workspace });
  const catalog = await api(page, '/api/skills/mount', { path: join(fixture.workspace, 'methods') });
  const method = catalog.skills.find((item: any) => item.label === 'trial-evidence-method');
  expect(method?.key).toBeTruthy();
  const model = (await api(page, '/api/models/config')).active_model_id;
  await page.goto(base);
  await page.getByTestId('nav-new-chat').click();
  const source = await send(page, 'TRIAL_SOURCE：建立方法参考来源任务。', '来源任务已建立。');
  const sourceDraft = '方法参考试用不得覆盖来源任务草稿。';
  await page.getByTestId('chat-input').fill(sourceDraft);
  await page.getByTestId('nav-experts').click();
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog', { name: '创建专家', exact: true });
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '用途与需求', exact: true }).fill('按所选方法参考提炼证据判断，不沿用旧完成声明。');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('combobox', { name: '创建来源', exact: true }).click();
  await page.getByRole('option', { name: '从技能组合专家', exact: true }).click();
  await editor.getByText('trial-evidence-method', { exact: true }).click();
  await editor.getByText('方法参考（可选）', { exact: true }).click();
  const section = editor.getByLabel('方法参考选取', { exact: true });
  await section.getByRole('textbox', { name: 'Skill 相对参考路径', exact: true }).fill('references/rules.md');
  const before = (await api(page, '/__expert_fixture/evidence')).calls.length;
  await section.getByRole('button', { name: '预览参考', exact: true }).click();
  const preview = page.getByRole('dialog', { name: '参考文件', exact: true });
  await expect(preview.getByRole('textbox', { name: '参考正文（只读）' })).toHaveValue(/REFERENCE_ONLY_RULE/);
  await expect(preview.getByRole('textbox', { name: '参考正文（只读）' })).not.toHaveValue(/UNSELECTED_REFERENCE_RULE/);
  await page.setViewportSize({ width: 380, height: 600 });
  expect(await preview.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await expect(preview.getByRole('button', { name: '关闭', exact: true })).toBeInViewport({ ratio: 1 });
  await expect(preview.getByRole('button', { name: '用于本次生成', exact: true })).toBeInViewport({ ratio: 1 });
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { document.documentElement.dataset.colorScheme = value; }, theme);
    await page.screenshot({ path: info.outputPath(`skill-reference-preview-${theme}.png`), animations: 'disabled' });
  }
  await page.evaluate(() => { document.documentElement.dataset.colorScheme = 'light'; });
  await page.setViewportSize({ width: 1440, height: 960 });
  await preview.getByRole('button', { name: '用于本次生成', exact: true }).click();
  expect((await api(page, '/__expert_fixture/evidence')).calls).toHaveLength(before);
  const generating = page.waitForResponse(response => response.url().endsWith('/api/agents/generate-prompt'));
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  const response = await generating;
  expect(response.ok(), await response.text()).toBe(true);
  expect(response.request().postDataJSON().skill_references).toEqual([{ key: method.key, path: 'references/rules.md' }]);
  const review = editor.locator('.g2-expert-draft-review');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await review.getByText('应用方法绑定', { exact: true }).click();
  await review.getByRole('button', { name: '应用所选建议', exact: true }).click();
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '专家名称', exact: true })).toHaveValue('云宝方法参考专家');
  await page.screenshot({ path: info.outputPath('skill-reference-authoring-review.png') });
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const saved = (await api(page, '/api/agents')).agents.find((agent: any) => agent.name === '云宝方法参考专家');
  expect(saved.skills).toEqual([method.key]);
  expect(saved.skillUsage[method.key].required).toBe(true);
  expect(saved.markdownDoc).toContain('CORE_REFERENCE_RULE');
  expect(saved.markdownDoc).not.toContain('UNSELECTED_REFERENCE_RULE');
  expect(saved).not.toHaveProperty('skill_references');
  expect(saved).not.toHaveProperty('modelId');
  await page.getByRole('button', { name: '在新任务试用', exact: true }).click();
  const trial = await send(page, 'TRIAL_REFERENCE：读取准确绑定方法、references/rules.md 和 acceptance.txt，只核对，不修改文件。',
    '已按方法参考核对原始依据；用户验收仍待确认。');
  expect(trial.run).not.toBe(source.run);
  expect(trial.state.selected_expert_id).toBe(saved.id);
  const tools = trial.state.messages.flatMap((message: any) => message.toolSteps ?? []);
  expect(tools.map((step: any) => [step.tool, step.status])).toEqual([
    ['read_skill', 'completed'], ['read_skill', 'completed'], ['read_file', 'completed'],
  ]);
  expect(tools[0].skillRead?.key).toBe(method.key);
  expect(tools[1].arguments).toMatchObject({ key: method.key, path: 'references/rules.md' });
  const requests = trial.state.messages.flatMap((message: any) => message.modelRequests?.requests ?? [])
    .filter((request: any) => request.purpose === 'chat');
  expect(requests.length).toBeGreaterThan(0);
  for (const request of requests) {
    const protocols = request.inputComposition.sources.items.filter((item: any) => item.kind === 'prompt_layer' && item.id === 'protocol');
    expect(protocols).toHaveLength(1);
    expect(protocols[0].role.expertId).toBe(saved.id);
  }
  expect(trial.state.changed_files).toEqual([]);
  expect(existsSync(join(fixture.workspace, 'reference-side-effect.txt'))).toBe(false);
  expect(existsSync(join(fixture.workspace, 'methods/evidence/references/reference-side-effect.txt'))).toBe(false);
  await page.getByTestId(`sidebar-session-${source.run}`).click();
  await expect(page.getByTestId('chat-input')).toHaveValue(sourceDraft);
  expect((await api(page, `/api/runs/${source.run}/state`)).state.messages).toEqual(source.state.messages);
  expect((await api(page, '/api/models/config')).active_model_id).toBe(model);
  expect(errors).toEqual([]);
  const path = info.outputPath('skill-reference-expert-chain.json');
  writeFileSync(path, JSON.stringify({ saved, method, trial, modelBoundary: await api(page, '/__expert_fixture/evidence') }, null, 2));
  await info.attach('skill-reference-expert-chain', { contentType: 'application/json', path });
});

test('original notes window delivers fixed selections to the main creator without replacing another draft', async ({ page }, info) => {
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const fixture = await api(page, '/__expert_fixture/evidence');
  await api(page, '/api/workspaces', { path: fixture.workspace });
  await page.goto(base);
  await page.getByTestId('nav-new-chat').click();
  const source = await send(page, 'TRIAL_SOURCE：建立笔记选文来源任务。', '来源任务已建立。');
  const sourceDraft = '笔记选文不能覆盖主任务草稿。';
  await page.getByTestId('chat-input').fill(sourceDraft);
  const selectedText = 'NOTE_SELECTED_RULE：只依据当前证据判断完成。[file: /private/not-selected.md]';
  const body = selectedText + '\n\nUNSELECTED_PRIVATE_NOTE：此段没有投递给专家。';
  const note = await api(page, '/api/workspace/notes/create', { title: '专家创建选文', content: body });
  const notePage = await page.context().newPage();
  notePage.on('pageerror', error => errors.push(error.message));
  await notePage.goto(`${base}/?notesWindow=1&note=${encodeURIComponent(note.path)}`);
  await notePage.evaluate(() => {
    const channel = new BroadcastChannel('yunbao-composer-transfer');
    (window as any).observedTransfers = [];
    channel.onmessage = event => (window as any).observedTransfers.push(event.data);
    (window as any).transferObserver = channel;
  });
  const content = notePage.locator('.cm-content');
  await expect(content).toContainText(selectedText);
  await content.click();
  await notePage.keyboard.press('ControlOrMeta+A');
  await notePage.keyboard.press('ArrowLeft');
  await notePage.keyboard.down('Shift');
  for (let index = 0; index < selectedText.length; index++) await notePage.keyboard.press('ArrowRight');
  await notePage.keyboard.up('Shift');
  await notePage.getByRole('button', { name: '更多', exact: true }).click();
  await notePage.getByRole('menuitem', { name: '选文创建专家', exact: true }).click();
  const notePreview = notePage.getByRole('dialog', { name: '用选文创建专家', exact: true });
  await expect(notePreview).toContainText(selectedText);
  await expect(notePreview).not.toContainText('UNSELECTED_PRIVATE_NOTE');
  await notePage.setViewportSize({ width: 380, height: 600 });
  for (const theme of ['light', 'dark']) {
    await notePage.evaluate(theme => { document.documentElement.dataset.colorScheme = theme; }, theme);
    const explanation = notePreview.getByText('仅此选文；不会读取整篇或后来修订。带入后仍需生成、审阅和保存。', { exact: true });
    await expect(explanation).toHaveCSS('white-space', 'normal');
    expect(await explanation.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await expect(notePreview.getByRole('button', { name: '带入主窗口创建器', exact: true })).toBeInViewport();
    await notePage.screenshot({ path: info.outputPath(`note-selection-preview-${theme}.png`) });
  }
  await notePage.evaluate(() => { document.documentElement.dataset.colorScheme = 'light'; });
  await notePage.setViewportSize({ width: 1280, height: 720 });
  const before = (await api(page, '/__expert_fixture/evidence')).calls.length;
  await page.getByTestId('nav-experts').click();
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog', { name: '创建专家', exact: true });
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByRole('textbox', { name: '专家名称', exact: true }).fill('主窗口未保存的人工稿');
  await notePreview.getByRole('button', { name: '带入主窗口创建器', exact: true }).click();
  await expect(notePreview.getByRole('alert')).toContainText('编辑器正在使用');
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '专家名称', exact: true })).toHaveValue('主窗口未保存的人工稿');
  expect((await api(page, '/__expert_fixture/evidence')).calls).toHaveLength(before);
  // A receipt for the retained original must not close a newer preview.
  await notePreview.getByRole('button', { name: '关闭', exact: true }).click();
  await content.click();
  await notePage.keyboard.press('ControlOrMeta+A');
  await notePage.getByRole('button', { name: '更多', exact: true }).click();
  await notePage.getByRole('menuitem', { name: '选文创建专家', exact: true }).click();
  await expect(notePreview).toContainText('UNSELECTED_PRIVATE_NOTE');
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await notePreview.getByRole('button', { name: '核对并重试', exact: true }).click();
  await expect(editor.getByRole('button', { name: '预览笔记选文 · 专家创建选文', exact: true })).toBeVisible();
  await editor.getByRole('button', { name: '手工编辑' }).click();
  await expect(notePreview.locator('[data-pending-transfer]')).toHaveCount(0);
  await expect(notePreview).toContainText('UNSELECTED_PRIVATE_NOTE');
  const transfer = await notePage.evaluate(() => (window as any).observedTransfers.find((event: any) => event.target === 'main').payload);
  expect(transfer.targetScope).toBe('expert_authoring');
  expect(transfer.targetRunId).toBeNull();
  expect(transfer.payload.content.trim()).toBe(selectedText);
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByRole('textbox', { name: '专家名称', exact: true }).fill('正在审阅选文，重复投递不得重置');
  const priorReceipts = await notePage.evaluate(() => (window as any).observedTransfers.filter((event: any) => event.target === 'notes' && event.payload.stage === 'attached').length);
  await notePage.evaluate(async transfer => {
    const { dispatchComposerTransferToMain } = await import('/src/services/composerTransfer.ts');
    await dispatchComposerTransferToMain(transfer);
  }, transfer);
  await expect.poll(() => notePage.evaluate(() => (window as any).observedTransfers.filter((event: any) => event.target === 'notes' && event.payload.stage === 'attached').length)).toBeGreaterThan(priorReceipts);
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '专家名称', exact: true })).toHaveValue('正在审阅选文，重复投递不得重置');
  const latestNote = await api(page, `/api/workspace/note?path=${encodeURIComponent(note.path)}`);
  await api(page, '/api/workspace/note', { path: note.path, base_sha256: latestNote.sha256, content: body + '\nLATER_NOTE_RULE：捕获后新增，不进入生成。' });
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await editor.getByRole('button', { name: '预览笔记选文 · 专家创建选文', exact: true }).click();
  const mountedPreview = page.getByRole('dialog', { name: '笔记选文 · 专家创建选文', exact: true });
  await expect(mountedPreview).toContainText(selectedText);
  await expect(mountedPreview).not.toContainText('LATER_NOTE_RULE');
  await expect(mountedPreview).not.toContainText('UNSELECTED_PRIVATE_NOTE');
  await mountedPreview.getByRole('button', { name: '关闭', exact: true }).click();
  const generating = page.waitForResponse(response => response.url().endsWith('/api/agents/generate-prompt'));
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  const response = await generating;
  expect(response.ok(), await response.text()).toBe(true);
  expect(response.request().postDataJSON().note_selections).toEqual([transfer.payload]);
  await editor.getByRole('button', { name: '应用所选建议', exact: true }).click();
  await page.screenshot({ path: info.outputPath('expert-note-selection-review.png') });
  await notePage.screenshot({ path: info.outputPath('expert-note-new-preview-retained.png') });
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  const savedName = await editor.getByRole('textbox', { name: '专家名称', exact: true }).inputValue();
  expect(savedName).toBe('正在审阅选文，重复投递不得重置');
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(page.getByRole('button', { name: '在新任务试用', exact: true })).toBeEnabled();
  const saved = (await api(page, '/api/agents')).agents.find((agent: any) => agent.name === savedName);
  expect(saved.markdownDoc).toContain('NOTE_SELECTED_RULE');
  expect(saved).not.toHaveProperty('note_selections');
  await page.getByRole('button', { name: '在新任务试用', exact: true }).click();
  const trial = await send(page, 'TRIAL_NOTE：按专家判断读取 acceptance.txt，不改动文件。',
    '已按笔记选文形成的判断核对原始证据；用户验收仍待确认。');
  expect(trial.state.selected_expert_id).toBe(saved.id);
  expect(trial.state.messages.flatMap((message: any) => message.toolSteps ?? []).map((step: any) => [step.tool, step.status])).toEqual([['read_file', 'completed']]);
  expect(trial.state.changed_files).toEqual([]);
  await page.getByTestId(`sidebar-session-${source.run}`).click();
  await expect(page.getByTestId('chat-input')).toHaveValue(sourceDraft);
  expect((await api(page, `/api/runs/${source.run}/state`)).state.messages).toEqual(source.state.messages);
  expect((await api(page, `/api/workspace/note?path=${encodeURIComponent(note.path)}`)).content).toContain('LATER_NOTE_RULE');
  expect(errors).toEqual([]);
  const path = info.outputPath('note-selection-expert-chain.json');
  writeFileSync(path, JSON.stringify({ transfer, saved, trial, modelBoundary: await api(page, '/__expert_fixture/evidence') }, null, 2));
  await info.attach('note-selection-expert-chain', { contentType: 'application/json', path });
  await notePage.close();
});

test('original App creates and trials experts from explicitly selected records and museum snapshots', async ({ page }, info) => {
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const fixture = await api(page, '/__expert_fixture/evidence');
  await api(page, '/api/workspaces', { path: fixture.workspace });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(base);
  await page.getByTestId('nav-new-chat').click();
  const source = await send(page, 'TRIAL_SOURCE：建立固定选材的来源任务。', '来源任务已建立。');
  const sourceDraft = '固定选材来源草稿，不自动发送。';
  await page.getByTestId('chat-input').fill(sourceDraft);
  let document: any = null;
  const observe = async (text: string) => {
    document = (await api(page, `/api/yunbao/task-notes/${source.run}/observations`, {
      request_id: randomUUID(), document_id: document?.id ?? null,
      expected_revision: document?.revision ?? 0, text, sources: [], related_entry_ids: [],
    })).document;
  };
  await observe('FIXED_EXPERT_RULE：只用本次原始证据判断验收，不采用旧完成声明。[file: /private/not-selected.md]');
  const entryId = document.entries[0].id;
  await observe('UNSELECTED_PRIVATE_RULE：本项没有选择，不得进入专家生成。');
  const original = structuredClone(document);
  const { artifact } = await api(page, '/api/yunbao/artifact/collect-task-notes', {
    request_id: randomUUID(), title: '专家创建固定选材', room: '', kind: 'snapshot',
    run_id: source.run, document_id: original.id, revision: original.revision,
  });
  const evidence: unknown[] = [];
  for (const kind of ['live', 'collection'] as const) {
    await page.getByTestId(`sidebar-session-${source.run}`).click();
    await expect(page.getByTestId('chat-input')).toHaveValue(sourceDraft);
    if (kind === 'live') await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
    else {
      await page.getByTestId('nav-museum').click();
      await page.locator(`[data-museum-artifact-id="${artifact.id}"] .g2-museum-card`).click();
    }
    const reader = kind === 'live' ? page.locator('.task-record-detail') : page.getByRole('dialog');
    await reader.getByRole('tab', { name: '概况', exact: true }).click();
    await reader.getByRole('button', { name: '过程记录与回用', exact: true }).click();
    const row = reader.locator(`[data-task-note-entry="${entryId}"]`);
    await row.getByRole('checkbox').locator('..').click();
    const beforeCreate = (await api(page, '/__expert_fixture/evidence')).calls.length;
    await reader.getByRole('button', { name: '用于创建专家', exact: true }).click();
    const editor = page.getByRole('dialog', { name: '创建专家', exact: true });
    await expect(editor).toBeVisible();
    expect((await api(page, '/__expert_fixture/evidence')).calls).toHaveLength(beforeCreate);
    await editor.getByRole('button', { name: '预览任务记录 · 1 项', exact: true }).click();
    const preview = page.getByRole('dialog', { name: '任务记录 · 1 项', exact: true });
    await expect(preview).toContainText('FIXED_EXPERT_RULE');
    await expect(preview).not.toContainText('UNSELECTED_PRIVATE_RULE');
    await expect(preview).toContainText(kind === 'live' ? `修订 ${original.revision}` : `来源藏品 ${artifact.id}`);
    await preview.getByRole('button', { name: '关闭', exact: true }).click();
    if (kind === 'live') await observe('LATER_UNSELECTED_RULE：选材后新增，不可替换已选修订。');
    await editor.getByRole('button', { name: '手工编辑' }).click();
    const generated = page.waitForResponse(response => response.url().endsWith('/api/agents/generate-prompt'));
    await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
    await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
    const response = await generated;
    expect(response.ok(), await response.text()).toBe(true);
    const selected = response.request().postDataJSON().task_note_materials[0];
    expect(selected.selection.entries).toEqual([original.entries[0]]);
    expect(selected.selection.source).toEqual(kind === 'live'
      ? { kind: 'live', run_id: source.run, document_id: original.id, revision: original.revision }
      : { kind: 'collection', artifact_id: artifact.id });
    await editor.locator('.g2-expert-generation-materials summary').click();
    await expect(editor.locator('.g2-expert-generation-materials')).toContainText('固定选材 · 正文已读');
    await page.screenshot({ path: info.outputPath(`expert-${kind}-material-review.png`) });
    await editor.getByRole('button', { name: '应用所选建议', exact: true }).click();
    await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
    const name = await editor.getByRole('textbox', { name: '专家名称', exact: true }).inputValue();
    await editor.getByRole('button', { name: '保存专家', exact: true }).click();
    const saved = (await api(page, '/api/agents')).agents.find((item: any) => item.name === name);
    expect(saved.markdownDoc).toContain('FIXED_EXPERT_RULE');
    expect(saved).not.toHaveProperty('task_note_materials');
    const beforeTrial = (await api(page, '/__expert_fixture/evidence')).calls.length;
    await page.getByRole('button', { name: '在新任务试用', exact: true }).click();
    expect((await api(page, '/__expert_fixture/evidence')).calls).toHaveLength(beforeTrial);
    const trial = await send(page, 'TRIAL_FIXED：按专家判断，只读取 acceptance.txt 核对原始证据，不修改文件。',
      '已按固定选材形成的判断核对原始证据；用户验收仍待确认。');
    expect(trial.state.selected_expert_id).toBe(saved.id);
    const steps = trial.state.messages.flatMap((message: any) => message.toolSteps ?? []);
    expect(steps.map((step: any) => [step.tool, step.status])).toEqual([['read_file', 'completed']]);
    expect(trial.state.changed_files).toEqual([]);
    evidence.push({ kind, selected, saved, trial });
  }
  await page.getByTestId(`sidebar-session-${source.run}`).click();
  await expect(page.getByTestId('chat-input')).toHaveValue(sourceDraft);
  expect((await api(page, `/api/runs/${source.run}/state`)).state.messages).toEqual(source.state.messages);
  expect((await api(page, `/api/yunbao/artifact/task-notes/${artifact.id}`)).artifact).toEqual(artifact);
  expect(errors).toEqual([]);
  const path = info.outputPath('fixed-material-expert-chain.json');
  writeFileSync(path, JSON.stringify({ evidence, modelBoundary: await api(page, '/__expert_fixture/evidence') }, null, 2));
  await info.attach('fixed-material-expert-chain', { contentType: 'application/json', path });
});

test('original App creates, reviews, saves and trials an expert through real tools and source receipts', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const fixture = await api(page, '/__expert_fixture/evidence');
  expect(fixture.workspace).toMatch(/\/yunbao-expert-trial\.[^/]+\/workspace$/);
  await api(page, '/api/workspaces', { path: fixture.workspace });
  const catalog = await api(page, '/api/skills/mount', { path: join(fixture.workspace, 'methods') });
  const method = catalog.skills.find((item: any) => item.label === 'trial-evidence-method');
  expect(method?.key).toBeTruthy();
  const modelsBefore = await api(page, '/api/models/config');
  expect(modelsBefore.active_model_id).toBe('expert-local');

  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(base);
  await expect(page.getByTestId('composer-model-trigger')).toContainText('本机受控试用模型');
  const source = await send(page, '只回答准备完成，不使用工具。TRIAL_SOURCE', '来源任务已建立。');
  const sourceDraft = '保留来源任务的人工草稿，不随试用移动。';
  await page.getByTestId('chat-input').fill(sourceDraft);
  await page.getByTestId('nav-experts').click();
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '用途与需求', exact: true }).fill('依据已选方法核对交付，不能把测试通过当成部署或验收。');
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await editor.getByText('参考材料（可选）', { exact: true }).click();
  const missingReference = join(fixture.workspace, '不存在的规则.md');
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await editor.getByRole('textbox', { name: '参考文件路径', exact: true }).fill(missingReference);
  await editor.getByRole('button', { name: '添加文件', exact: true }).click();
  const beforeGeneration = (await api(page, '/__expert_fixture/evidence')).calls.length;
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  await expect(editor.getByText(/参考材料未能完整读取：附件不存在/)).toBeVisible();
  expect((await api(page, '/__expert_fixture/evidence')).calls).toHaveLength(beforeGeneration);
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await editor.getByRole('button', { name: `移除参考材料 ${missingReference}`, exact: true }).click();
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await editor.getByRole('textbox', { name: '参考文件路径', exact: true }).fill(join(fixture.workspace, '业务规则 [参考].md'));
  await editor.getByRole('button', { name: '添加文件', exact: true }).click();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('combobox', { name: '创建来源', exact: true }).click();
  await page.getByRole('option', { name: '从技能组合专家', exact: true }).click();
  await editor.getByText('trial-evidence-method', { exact: true }).click();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  const review = editor.locator('.g2-expert-draft-review');
  await expect(review).toBeVisible();
  const materialRead = editor.locator('.g2-expert-generation-materials');
  await materialRead.locator('summary').click();
  await expect(materialRead).toContainText('参考文件 · 业务规则 [参考].md · 正文已读');
  await page.screenshot({ path: info.outputPath('expert-material-source-review.png') });
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '专家名称', exact: true })).toHaveValue('');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await review.getByText('应用方法绑定', { exact: true }).click();
  await review.getByRole('button', { name: '应用所选建议', exact: true }).click();
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '专家名称', exact: true })).toHaveValue('云宝交付核对专家');
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const saved = (await api(page, '/api/agents')).agents.find((item: any) => item.name === '云宝交付核对专家');
  expect(saved.skills).toEqual([method.key]);
  expect(saved.skillUsage[method.key].required).toBe(true);
  expect(saved.modelId).toBeUndefined();
  expect(saved.markdownDoc).toContain('CORE_EVIDENCE_RULE');
  expect(saved.markdownDoc).toContain('来源：业务规则 [参考].md');
  expect(saved).not.toHaveProperty('reference_paths');
  const beforeTrial = await api(page, '/__expert_fixture/evidence');
  await page.getByRole('button', { name: '在新任务试用', exact: true }).click();
  await expect(page.getByRole('button', { name: '专家：云宝交付核对专家', exact: true })).toBeVisible();
  await expect(page.getByTestId('chat-input')).toHaveValue('');
  await expect(page.getByTestId('composer-model-trigger')).toContainText('本机受控试用模型');
  await expect(page.getByTestId('g2-empty-workspace-picker')).toContainText('workspace');
  const trialId = await activeRun(page);
  expect(trialId).not.toBe(source.run);
  expect((await api(page, '/__expert_fixture/evidence')).calls).toHaveLength(beforeTrial.calls.length);
  const sourceBeforeTrial = await api(page, `/api/runs/${source.run}/state`);
  expect(sourceBeforeTrial.state.selected_expert_id ?? null).toBeNull();
  await page.screenshot({ path: info.outputPath('saved-expert-new-task.png') });

  const delivered = await send(page, 'TRIAL_DELIVER：读取绑定方法和 acceptance.txt，用 apply_patch 写 trial-report.md 并读回核对。只修改这份报告。',
    '已核对报告：测试通过，部署未执行，用户验收待确认。');
  expect(delivered.run).toBe(trialId);
  const state = delivered.state;
  const tools = state.messages.flatMap((message: any) => message.toolSteps ?? []);
  const requests = state.messages.flatMap((message: any) => message.modelRequests?.requests ?? [])
    .filter((request: any) => request.purpose === 'chat');
  const deliveredPath = info.outputPath('delivered-expert-trial.json');
  writeFileSync(deliveredPath, JSON.stringify({
    run: trialId, expert: saved, method, state, modelBoundary: await api(page, '/__expert_fixture/evidence'),
  }, null, 2));
  await info.attach('delivered-expert-trial', { contentType: 'application/json', path: deliveredPath });
  expect(state.workspace_path).toBe(fixture.workspace);
  expect(state.selected_expert_id).toBe(saved.id);
  expect(tools.filter((step: any) => step.status === 'completed').map((step: any) => step.tool))
    .toEqual(['read_skill', 'read_file', 'apply_patch', 'read_file']);
  expect(tools[0].skillRead?.key).toBe(method.key);
  expect(state.changed_files).toEqual(['.clutch/artifacts/trial-report.md']);
  expect(readFileSync(join(fixture.workspace, state.changed_files[0]), 'utf8')).toContain('用户验收：待确认');
  expect(readFileSync(join(fixture.workspace, 'acceptance.txt'), 'utf8')).toContain('SOURCE_FILE_ONLY_MARKER');
  expect(requests.length).toBeGreaterThan(0);
  for (const request of requests) {
    const protocols = request.inputComposition.sources.items.filter((item: any) => item.kind === 'prompt_layer' && item.id === 'protocol');
    expect(protocols).toHaveLength(1);
    expect(protocols[0].role.expertId).toBe(saved.id);
  }
  await page.getByTestId(`sidebar-session-${source.run}`).click();
  await expect(page.getByTestId('chat-input')).toHaveValue(sourceDraft);
  await page.getByTestId(`sidebar-session-${trialId}`).click();
  await expect(page.getByRole('button', { name: '专家：云宝交付核对专家', exact: true })).toBeVisible();

  const missing = await send(page, 'TRIAL_MISSING：只用 read_file 核对 missing-acceptance.txt。找不到就说明证据缺失，不新建或替换文件。',
    '证据文件缺失，不能判断交付通过；未创建替代文件。');
  const missingPath = info.outputPath('missing-evidence.json');
  writeFileSync(missingPath, JSON.stringify(missing.state, null, 2));
  await info.attach('missing-evidence', { contentType: 'application/json', path: missingPath });
  const missingSteps = missing.state.messages.flatMap((message: any) => message.toolSteps ?? [])
    .filter((step: any) => step.arguments?.path === 'missing-acceptance.txt');
  expect(missingSteps).toHaveLength(1);
  expect(missingSteps[0].status).toBe('failed');
  const beforeConcept = missing.state.messages.flatMap((message: any) => message.toolSteps ?? []).length;
  const concept = await send(page, 'TRIAL_CONCEPT：概念问答。用一句话区分测试和部署，不执行方法或工具。',
    '测试核对行为，部署交付环境；本轮只解释，不执行核对方法。');
  expect(concept.state.messages.flatMap((message: any) => message.toolSteps ?? [])).toHaveLength(beforeConcept);
  expect((await api(page, '/api/models/config')).active_model_id).toBe(modelsBefore.active_model_id);
  expect((await api(page, '/api/agents')).agents.find((item: any) => item.id === saved.id)).toEqual(saved);
  const trialDraft = '保留第一次试用的后续草稿，不作为专家反馈自动读取。';
  await page.getByTestId('chat-input').fill(trialDraft);
  await page.getByTestId('nav-experts').click();
  await page.getByRole('button', { name: '更多操作：云宝交付核对专家', exact: true }).click();
  await page.getByRole('menuitem', { name: '编辑 云宝交付核对专家', exact: true }).click();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '本次修改与试用反馈', exact: true }).fill(
    'TRIAL_REVISION_FEEDBACK：报告没有单列待确认事项和确认主体。只补当前项目的这一核对要求，保留原角色、方法与三种状态。');
  await editor.getByRole('button', { name: '生成修改建议', exact: true }).click();
  await expect(review).toBeVisible();
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue(saved.markdownDoc);
  for (const label of ['应用名称', '应用简介', '应用角色正文', '应用方法绑定', '应用标签']) {
    await expect(review.getByRole('checkbox', { name: label, exact: true })).not.toBeChecked();
  }
  await review.getByText('查看建议正文', { exact: true }).click();
  await expect(review.getByRole('textbox', { name: '建议角色正文（只读）', exact: true })).toHaveValue(/REVISION_PENDING_RULE/);
  await page.screenshot({ path: info.outputPath('expert-revision-review.png') });
  await review.getByText('应用角色正文', { exact: true }).click();
  await review.getByRole('button', { name: '应用所选建议', exact: true }).click();
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const revised = (await api(page, '/api/agents')).agents.find((item: any) => item.id === saved.id);
  expect(revised).toMatchObject({ id: saved.id, name: saved.name, description: saved.description,
    skills: saved.skills, skillUsage: saved.skillUsage, tags: saved.tags, avatar: saved.avatar });
  expect(revised.markdownDoc).toContain(saved.markdownDoc);
  expect(revised.markdownDoc).toContain('REVISION_PENDING_RULE');
  expect(revised).not.toHaveProperty('purpose');
  expect(revised).not.toHaveProperty('current_draft');
  const beforeRetry = (await api(page, '/__expert_fixture/evidence')).calls.length;
  await page.getByRole('button', { name: '在新任务试用', exact: true }).click();
  const revisedTrialId = await activeRun(page);
  expect(revisedTrialId).not.toBe(trialId);
  expect((await api(page, '/__expert_fixture/evidence')).calls).toHaveLength(beforeRetry);
  const retrial = await send(page, 'TRIAL_REVISED：按修改后的专家判断，读取原方法与 acceptance.txt，写 revised-trial-report.md 并读回核对。不要修改原报告。',
    '已按修改后的判断核对待确认项；原验收状态未改变。');
  const revisedTools = retrial.state.messages.flatMap((message: any) => message.toolSteps ?? []);
  expect(revisedTools.filter((step: any) => step.status === 'completed').map((step: any) => step.tool))
    .toEqual(['read_skill', 'read_file', 'apply_patch', 'read_file']);
  expect(retrial.state.selected_expert_id).toBe(saved.id);
  expect(retrial.state.changed_files).toEqual(['.clutch/artifacts/revised-trial-report.md']);
  const revisedArtifact = readFileSync(join(fixture.workspace, retrial.state.changed_files[0]), 'utf8');
  expect(revisedArtifact).toContain('待确认项：用户验收；确认主体：用户');
  expect(readFileSync(join(fixture.workspace, state.changed_files[0]), 'utf8')).not.toContain('确认主体');
  expect((await api(page, `/api/runs/${trialId}/state`)).state.messages).toEqual(concept.state.messages);
  await page.getByTestId(`sidebar-session-${trialId}`).click();
  await expect(page.getByTestId('chat-input')).toHaveValue(trialDraft);
  await page.getByTestId(`sidebar-session-${source.run}`).click();
  await expect(page.getByTestId('chat-input')).toHaveValue(sourceDraft);
  await page.getByTestId(`sidebar-session-${revisedTrialId}`).click();
  expect((await api(page, '/api/models/config')).active_model_id).toBe(modelsBefore.active_model_id);
  expect(errors).toEqual([]);
  const finalPath = info.outputPath('expert-trial-final.json');
  writeFileSync(finalPath, JSON.stringify({
    sourceRun: source.run, sourceDraft, trialId, finalState: concept.state,
    artifact: { path: state.changed_files[0], content: readFileSync(join(fixture.workspace, state.changed_files[0]), 'utf8') },
    revision: { expert: revised, run: revisedTrialId, state: retrial.state,
      artifact: { path: retrial.state.changed_files[0], content: revisedArtifact } },
    modelBoundary: await api(page, '/__expert_fixture/evidence'),
  }, null, 2));
  await info.attach('expert-trial-final', { contentType: 'application/json', path: finalPath });
  await page.screenshot({ path: info.outputPath('expert-trial-result.png') });
});

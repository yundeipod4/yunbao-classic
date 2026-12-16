/** Invoked by test_pragma_task_host with its isolated real FastAPI app and
 * packaged native runtime. No product API, tool result or permission is mocked. */
import { chromium, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { repairDeletedTeamMember } from './team-reference-repair-browser.mjs';
import { readSavedTeamDetail } from './team-detail-browser.mjs';
import { useSavedTeamFavorites } from './team-favorites-browser.mjs';
import { prepareNativeTeam } from './team-native-directory-browser.mjs';

const [sidecar, workspace, evidence, mode] = process.argv.slice(2);
const cold = mode?.startsWith('resume-');
const rejectInitial = mode === 'resume-file-reject-browser';
const savedTeamMode = mode === 'file-rework-saved-browser';
const nativeTeamMode = mode === 'file-native-browser';
const stoppedCommand = mode === 'command-stop-browser';
const commandMode = mode === 'command-browser' || stoppedCommand;
const outputPath = commandMode ? 'command-evidence.txt' : '.clutch/artifacts/report.md';
const outputText = commandMode ? 'written' : 'NATIVE_DELIVERY_FROM_EVIDENCE';
const taskPermissionLabel = commandMode ? '命令需确认' : '修改需确认';
const memberLabel = nativeTeamMode ? '云宝交付专家' : '云宝全栈交付专家';
async function openOnlyMember(page, source) {
  const members = source.invocations.filter(item => item.agentId && item.invocationId !== source.execution.rootInvocationId);
  expect(members).toHaveLength(1);
  await page.getByTestId('dock-work-tab-subtasks').click();
  const detail = page.locator('[data-testid^="agent-detail-"]');
  await expect(detail).toBeVisible();
  expect(await detail.getAttribute('data-testid')).toContain(members[0].invocationId);
  await expect(page.getByTestId('subagent-grid')).toHaveCount(0);
  return detail;
}

const repo = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { createServer } = await import(pathToFileURL(join(dirname(require.resolve('vite/package.json')), 'dist/node/index.js')));
const vite = await createServer({ root: join(repo, 'apps/desktop'),
  configFile: join(repo, 'apps/desktop/vite.config.ts'), server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null,
    proxy: { '/api': { target: sidecar }, '/health': { target: sidecar }, '/ws': { target: sidecar, ws: true } } } });
await vite.listen();
const address = vite.httpServer.address();
const base = `http://127.0.0.1:${address.port}`;
await mkdir(evidence, { recursive: true });
// Use Playwright's already-installed test browser. System Chrome's macOS
// updater can inherit its pipes and stall browser.close after Chrome exits.
const browser = await chromium.launch({ executablePath: chromium.executablePath(), headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
await page.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
const errors = [], consoleErrors = [], httpErrors = [], mutations = [];
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
page.on('response', response => {
  if (response.status() >= 400 && response.url().includes('/api/')) {
    httpErrors.push({ path: new URL(response.url()).pathname, status: response.status() });
  }
});
page.on('request', request => { if (request.method() !== 'GET' && request.url().includes('/api/')) mutations.push(request.url()); });
try {
  await page.addInitScript(() => localStorage.setItem('workspace_lang', 'zh'));
  await page.goto(base);
  await expect(page.getByTestId('g2-empty-workspace-picker')).toHaveAttribute('title', workspace);
  const agentIcon = page.getByTestId('nav-agents').locator('svg');
  const expertIcon = page.getByTestId('nav-experts').locator('svg');
  await expect(agentIcon).toHaveAttribute('data-g2-icon-name', 'robot');
  await expect(expertIcon).toHaveAttribute('data-g2-icon-name', 'user');
  expect(await expertIcon.getAttribute('width')).toBe(await agentIcon.getAttribute('width'));
  expect(await expertIcon.getAttribute('height')).toBe(await agentIcon.getAttribute('height'));
  await page.evaluate(() => document.fonts.ready);
  await page.locator('.yunbao-g2-sidebar-primary-nav').screenshot({ path: join(evidence, 'sidebar-icons.png') });
  if (nativeTeamMode) await prepareNativeTeam({ page, evidence });
  else {
  await page.getByRole('button', { name: '选专家' }).click();
  await page.getByRole('menuitem', { name: '组队完成任务' }).click();
  const dialog = page.getByRole('dialog', { name: '组队完成任务' });
  await dialog.getByRole('combobox', { name: '协调专家', exact: true }).click();
  await page.getByRole('option', { name: '云宝研发专家', exact: true }).click();
  await dialog.getByRole('combobox', { name: '协调专家的模型' }).click();
  await page.getByRole('option', { name: 'connection-a', exact: true }).click();
  await dialog.getByText('云宝全栈交付专家', { exact: true }).click();
  await expect(dialog.getByRole('checkbox', { name: '云宝全栈交付专家' })).toBeChecked();
  await dialog.getByRole('combobox', { name: '云宝全栈交付专家的模型' }).click();
  await page.getByRole('option', { name: 'connection-b', exact: true }).click();
  }
  const dialog = page.getByRole('dialog', { name: '组队完成任务' });
  if (commandMode) {
    await expect(dialog.getByRole('checkbox', { name: '命令执行 · 逐次确认' })).not.toBeChecked();
    await dialog.getByText('命令执行 · 逐次确认', { exact: true }).click();
    await expect(dialog.getByRole('checkbox', { name: '命令执行 · 逐次确认' })).toBeChecked();
    await expect(dialog.getByRole('combobox', { name: '本次权限' })).toContainText('文件工具 · 只读');
  } else {
    await dialog.getByRole('combobox', { name: '本次权限' }).click();
    await page.getByRole('option', { name: '文件修改 · 逐次确认' }).click();
  }
  let savedLibrary, editedLibrary, copiedLibrary, selectedSavedRef;
  if (savedTeamMode) {
    await dialog.getByRole('button', { name: '保存为可复用团队', exact: true }).click();
    await dialog.getByRole('textbox', { name: '团队名称', exact: true }).fill('证据核查团队');
    await expect(dialog.getByRole('button', { name: '保存团队', exact: true })).toBeDisabled();
    await dialog.getByText('团队工作方式（可选）', { exact: true }).click();
    await dialog.getByRole('textbox', { name: '团队工作方式', exact: true }).fill('核查真实材料，交给成员验证；修改文件前等待本次确认。');
    await dialog.getByRole('textbox', { name: '团队适用场景', exact: true }).fill('调研、复核与报告交付');
    // Commit through the real API/SDK, then lose only its first response.
    // Retrying must query the original publication, not publish another team.
    const publications = [];
    let writtenBeforeDisconnect;
    await page.route('**/api/expert-teams/library', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      publications.push(route.request().postDataJSON());
      if (publications.length !== 1) return route.continue();
      const written = await route.fetch();
      expect(written.ok(), await written.text()).toBe(true);
      writtenBeforeDisconnect = await written.json();
      await route.abort('failed');
    });
    await dialog.getByRole('button', { name: '保存团队', exact: true }).click();
    await expect(dialog.getByRole('button', { name: '核对原保存请求', exact: true })).toBeEnabled();
    await expect(dialog.getByRole('textbox', { name: '团队名称', exact: true })).toBeDisabled();
    await expect(dialog.getByRole('button', { name: '准备任务', exact: true })).toBeDisabled();
    const publication = page.waitForResponse(response => response.url().endsWith('/api/expert-teams/library') && response.request().method() === 'POST');
    await dialog.getByRole('button', { name: '核对原保存请求', exact: true }).click();
    const response = await publication;
    expect(response.ok(), await response.text()).toBe(true);
    savedLibrary = await response.json();
    expect(publications).toHaveLength(2);
    expect(publications[1]).toEqual(publications[0]);
    expect(savedLibrary).toEqual(writtenBeforeDisconnect);
    expect(savedLibrary.teams).toHaveLength(1);
    await page.unroute('**/api/expert-teams/library');
    await expect(dialog.getByText('已保存「证据核查团队」，可在专家团中再次打开。尚未发起任务。', { exact: true })).toBeVisible();
    expect(mutations.filter(url => url.endsWith('/api/expert-teams/tasks'))).toEqual([]);
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await page.getByTestId('nav-experts').click();
    await page.getByRole('tab', { name: '专家团', exact: true }).click();
    const library = page.getByRole('region', { name: '专家集合', exact: true });
    await expect(library.getByText('证据核查团队', { exact: true })).toBeVisible();
    const catalogBottomGap = () => library.evaluate(element => Math.abs(element.getBoundingClientRect().bottom
      - element.closest('.g2-app-expert-host').getBoundingClientRect().bottom));
    await expect.poll(catalogBottomGap).toBeLessThan(1);
    expect(await library.locator('.g2-expert-card').evaluate(element => element.clientWidth < element.parentElement.clientWidth / 2)).toBe(true);
    await page.screenshot({ path: join(evidence, 'saved-team-catalog.png') });
    const originalRef = savedLibrary.savedRef;
    selectedSavedRef = originalRef;
    const originalCard = library.locator('.g2-expert-card').filter({ has: page.getByText('证据核查团队', { exact: true }) });
    const editor = page.getByRole('dialog', { name: '编辑专家团', exact: true });
    const saveCount = () => mutations.filter(url => url.endsWith('/api/expert-teams/library')).length;
    const beforeCancel = saveCount();
    await originalCard.getByRole('button', { name: '编辑团队 证据核查团队', exact: true }).click();
    await expect(editor.getByRole('combobox', { name: '协调专家的模型' })).toHaveCount(0);
    await expect(editor.getByRole('combobox', { name: '本次权限' })).toHaveCount(0);
    await editor.getByRole('textbox', { name: '团队名称', exact: true }).fill('未保存的修改');
    await expect(editor.getByRole('tab', { name: '基本信息与成员' })).toHaveAttribute('aria-selected', 'true');
    await expect(editor.getByRole('checkbox', { name: '云宝全栈交付专家', exact: true })).toBeChecked();
    await editor.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
    const initialEditorBox = await editor.boundingBox();
    await editor.getByRole('tab', { name: '协作规则', exact: true }).click();
    expect(await editor.boundingBox()).toEqual(initialEditorBox);
    await expect(editor.getByRole('textbox', { name: '团队名称', exact: true })).toBeHidden();
    await editor.getByRole('textbox', { name: '团队工作方式', exact: true }).fill('尚未保存的工作方式');
    await editor.getByRole('tab', { name: '基本信息与成员', exact: true }).click();
    await expect(editor.getByRole('textbox', { name: '团队名称', exact: true })).toHaveValue('未保存的修改');
    await editor.getByRole('tab', { name: '协作规则', exact: true }).click();
    await expect(editor.getByRole('textbox', { name: '团队工作方式', exact: true })).toHaveValue('尚未保存的工作方式');
    await editor.getByRole('button', { name: '取消', exact: true }).click();
    expect(saveCount()).toBe(beforeCancel);
    await expect(originalCard).toBeVisible();
    await originalCard.getByRole('button', { name: '编辑团队 证据核查团队', exact: true }).click();
    await expect(editor.getByRole('textbox', { name: '团队名称', exact: true })).toHaveValue('证据核查团队');
    await editor.getByRole('textbox', { name: '团队适用场景', exact: true }).fill('核对业务材料中的关键结论，复核差异并交付可追溯报告。');
    await editor.getByRole('tab', { name: '协作规则', exact: true }).click();
    await editor.getByText('协作权限', { exact: true }).click();
    const delegation = editor.getByRole('group', { name: '可委派给', exact: true });
    await delegation.getByText('云宝研发专家', { exact: true }).click();
    await expect(delegation.getByRole('checkbox', { name: '云宝研发专家', exact: true })).toBeChecked();
    await expect(delegation.getByRole('checkbox', { name: '云宝全栈交付专家' })).toHaveCount(0);
    const interaction = editor.getByRole('group', { name: '可交互对象', exact: true }).getByRole('checkbox', { name: '云宝全栈交付专家 · 其他调用' });
    await interaction.focus();
    await interaction.press('Space');
    await expect(interaction).toBeChecked();
    await editor.getByRole('spinbutton', { name: '团队最大并发' }).fill('3');
    await editor.getByRole('spinbutton', { name: '团队委派深度' }).fill('4');
    await editor.getByText('共享资料 · 0', { exact: true }).click();
    await editor.getByRole('button', { name: '添加资料位', exact: true }).click();
    await editor.getByRole('textbox', { name: '资料 1 名称', exact: true }).fill('业务依据');
    await editor.getByRole('textbox', { name: '资料 1 引用名', exact: true }).fill('evidence');
    const contextScope = editor.getByRole('region', { name: '共享资料 业务依据', exact: true });
    await contextScope.getByText('云宝研发专家', { exact: true }).click();
    await contextScope.getByText('云宝全栈交付专家', { exact: true }).click();
    await editor.getByRole('tab', { name: '基本信息与成员', exact: true }).click();
    await expect(editor.getByRole('textbox', { name: '团队适用场景', exact: true })).toHaveValue('核对业务材料中的关键结论，复核差异并交付可追溯报告。');
    await editor.screenshot({ path: join(evidence, 'team-editor-identity.png') });
    await editor.getByRole('tab', { name: '协作规则', exact: true }).click();
    await expect(editor.getByRole('spinbutton', { name: '团队最大并发' })).toHaveValue('3');
    await expect(contextScope.getByRole('checkbox', { name: '云宝全栈交付专家', exact: true })).toBeChecked();
    await editor.screenshot({ path: join(evidence, 'team-editor.png') });
    const editedResponse = page.waitForResponse(response => response.url().endsWith('/api/expert-teams/library') && response.request().method() === 'POST');
    await editor.getByRole('button', { name: '保存修改', exact: true }).click();
    const edited = await editedResponse;
    expect(edited.ok(), await edited.text()).toBe(true);
    editedLibrary = await edited.json();
    expect(editedLibrary.savedRef).toBe(originalRef);
    expect(editedLibrary.revision).toBe(2);
    const expectedCollaboration = { spawn: { member: ['lead'] }, interact: { member: ['member'] }, maxConcurrency: 3, maxDepth: 4 };
    expect(editedLibrary.teams[0].collaboration).toEqual(expectedCollaboration);
    expect(editedLibrary.teams[0].contextSources[0]).toMatchObject({ name: '业务依据', namespace: 'evidence', expertIds: ['member'], mode: 'whitelist', kind: 'task-file' });
    expect(JSON.stringify(editedLibrary)).not.toContain(workspace);
    await expect(editor).toHaveCount(0);
    await expect(library.locator('p[role="status"]')).toHaveText('已保存团队修改，已接受的任务保持原配置。');
    await originalCard.getByRole('button', { name: '另存团队 证据核查团队', exact: true }).click();
    const copier = page.getByRole('dialog', { name: '另存专家团', exact: true });
    await expect(copier.getByRole('textbox', { name: '团队名称', exact: true })).toHaveValue('证据核查团队 副本');
    const copiedResponse = page.waitForResponse(response => response.url().endsWith('/api/expert-teams/library') && response.request().method() === 'POST');
    await copier.getByRole('button', { name: '保存副本', exact: true }).click();
    const copied = await copiedResponse;
    expect(copied.ok(), await copied.text()).toBe(true);
    copiedLibrary = await copied.json();
    expect(copiedLibrary.savedRef).not.toBe(originalRef);
    expect(copiedLibrary.revision).toBe(3);
    expect(copiedLibrary.teams).toHaveLength(2);
    expect(copiedLibrary.teams.every(team => JSON.stringify(team.collaboration) === JSON.stringify(expectedCollaboration))).toBe(true);
    await expect(copier).toHaveCount(0);
    await expect(library.locator('p[role="status"]')).toHaveText('已另存团队，原团队未修改。');
    await expect(library.getByText('证据核查团队 副本', { exact: true })).toBeVisible();
    // Refresh through the real reader; later task preparation still selects the
    // original identity, never whichever card happened to be returned last.
    const refreshed = await page.request.get(`${base}/api/expert-teams/library`);
    expect(refreshed.ok()).toBe(true);
    savedLibrary = await refreshed.json();
    expect(mutations.filter(url => url.endsWith('/api/expert-teams/tasks'))).toEqual([]);
    const selectAppearance = async (theme, label) => {
      await page.getByTestId('nav-settings').click();
      await page.getByTestId('settings-nav-appearance').click();
      await page.getByRole('tablist', { name: /Light\/Dark|明暗/ }).getByRole('tab', { name: label }).click();
      await page.locator('.g2-settings-region__header button').click();
      await page.getByTestId('nav-experts').click();
      await page.getByRole('tab', { name: '专家团', exact: true }).click();
      await expect(library.getByText('证据核查团队', { exact: true })).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('data-color-scheme', theme);
    };
    savedLibrary = await repairDeletedTeamMember({ page, base, evidence, library, card: originalCard, savedRef: originalRef, selectAppearance });
    savedLibrary = await readSavedTeamDetail({ page, evidence, library, selectAppearance, mutations });
    await useSavedTeamFavorites({ page, base, evidence, library, savedLibrary, selectAppearance, mutations });
    await selectAppearance('dark', /Dark|深色/);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('dark');
    await expect.poll(catalogBottomGap).toBeLessThan(1);
    await page.screenshot({ path: join(evidence, 'saved-team-catalog-dark.png'), animations: 'disabled' });
    await writeFile(join(evidence, 'theme-diagnostic.json'), JSON.stringify(await library.evaluate(element => {
      const root = getComputedStyle(document.documentElement);
      const button = getComputedStyle(element.querySelector('.g2-expert-card button'));
      return { theme: document.documentElement.dataset.colorScheme,
        tokens: Object.fromEntries(['--color-bg', '--color-text', '--color-surface-raised', '--yunbao-g2-bg', '--yunbao-g2-text', '--yunbao-g2-surface-raised'].map(key => [key, root.getPropertyValue(key)])),
        button: { color: button.color, background: button.backgroundColor } };
    }), null, 2));
    await selectAppearance('light', /Light|浅色/);
    await page.setViewportSize({ width: 480, height: 620 });
    expect(await library.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect.poll(catalogBottomGap).toBeLessThan(1);
    await page.screenshot({ path: join(evidence, 'narrow-team-catalog.png') });
    await page.setViewportSize({ width: 1280, height: 850 });
    for (const theme of ['light', 'dark']) {
      if (theme === 'dark') await selectAppearance('dark', /Dark|深色/);
      await originalCard.getByRole('button', { name: '编辑团队 证据核查团队', exact: true }).click();
      await editor.getByRole('tab', { name: '协作规则', exact: true }).click();
      await editor.getByText('协作权限', { exact: true }).click();
      await page.setViewportSize({ width: 480, height: 620 });
      await expect(editor.getByRole('button', { name: '保存修改', exact: true })).toBeInViewport();
      await editor.getByRole('spinbutton', { name: '团队委派深度' }).scrollIntoViewIfNeeded();
      await expect(editor.getByRole('spinbutton', { name: '团队委派深度' })).toBeInViewport();
      await expect(editor.getByRole('button', { name: '保存修改', exact: true })).toBeInViewport();
      expect(await editor.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await page.screenshot({ path: join(evidence, `narrow-team-editor-${theme}.png`), animations: 'disabled' });
      await editor.getByText('共享资料 · 1', { exact: true }).click();
      await editor.getByRole('button', { name: '添加资料位', exact: true }).scrollIntoViewIfNeeded();
      await expect(editor.getByRole('button', { name: '添加资料位', exact: true })).toBeInViewport();
      await expect(editor.getByRole('button', { name: '保存修改', exact: true })).toBeInViewport();
      expect(await editor.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await page.screenshot({ path: join(evidence, `narrow-team-materials-${theme}.png`), animations: 'disabled' });
      await editor.getByRole('button', { name: '取消', exact: true }).click();
      await page.setViewportSize({ width: 1280, height: 850 });
      await originalCard.getByRole('button', { name: '准备任务', exact: true }).click();
      await expect(dialog.getByRole('combobox', { name: '协调专家', exact: true })).toBeDisabled();
      await dialog.getByText('团队工作方式（可选）', { exact: true }).click();
      await expect(dialog.getByRole('textbox', { name: '团队工作方式', exact: true })).toBeDisabled();
      await expect(dialog.getByRole('combobox', { name: '本次权限' })).toHaveText('只读核查');
      await dialog.getByRole('combobox', { name: '协调专家的模型' }).click();
      await page.getByRole('option', { name: 'connection-a', exact: true }).click();
      await dialog.getByRole('combobox', { name: '云宝全栈交付专家的模型' }).click();
      await page.getByRole('option', { name: 'connection-b', exact: true }).click();
      await dialog.getByRole('combobox', { name: '本次权限' }).click();
      await page.getByRole('option', { name: '文件修改 · 逐次确认' }).click();
      await expect(dialog.getByRole('button', { name: '准备任务', exact: true })).toBeDisabled();
      await dialog.getByRole('textbox', { name: '业务依据 文件路径', exact: true }).fill('business.md');
      await page.setViewportSize({ width: 480, height: 620 });
      await dialog.evaluate(async element => {
        await Promise.all(element.getAnimations({ subtree: true }).filter(animation => animation.effect.getTiming().iterations !== Infinity)
          .map(animation => animation.finished));
      });
      await expect(dialog.getByRole('button', { name: '准备任务', exact: true })).toBeInViewport();
      await dialog.getByRole('textbox', { name: '业务依据 文件路径', exact: true }).scrollIntoViewIfNeeded();
      await expect(dialog.getByRole('textbox', { name: '业务依据 文件路径', exact: true })).toBeInViewport();
      expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await page.screenshot({ path: join(evidence, `narrow-saved-team${theme === 'dark' ? '-dark' : ''}.png`), animations: 'disabled' });
      await page.setViewportSize({ width: 1280, height: 850 });
      if (theme === 'light') await dialog.getByRole('button', { name: '取消', exact: true }).click();
    }
  }
  await dialog.screenshot({ path: join(evidence, 'composition.png') });
  if (savedTeamMode) await writeFile(join(workspace, 'business.md'), 'TASK_SCOPED_BUSINESS_REFERENCE', 'utf8');
  await dialog.getByRole('button', { name: '准备任务' }).click();
  await expect(page.getByRole('button', { name: `权限：${taskPermissionLabel}` })).toBeDisabled();
  expect(mutations.filter(url => url.endsWith('/api/expert-teams/tasks'))).toEqual([]);
  await page.getByTestId('chat-input').fill(commandMode ? '执行命令生成核查文件；先让我核对本次命令，再执行。' : '读取方法和 evidence.txt，生成一份报告；修改文件前由我确认。');
  const acceptedResponse = page.waitForResponse(response => response.url().endsWith('/api/expert-teams/tasks') && response.request().method() === 'POST');
  await page.getByTestId('chat-send').click();
  const accepted = await (await acceptedResponse).json();
  expect(accepted.runtime, JSON.stringify(accepted)).toBe('pragma');
  const card = page.getByTestId('question-card');
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(card).toContainText(commandMode ? '确认命令执行' : '确认文件修改');
  await expect(card).toContainText(commandMode ? "printf 'written\\n' >> command-evidence.txt" : '*** Add File: .clutch/artifacts/report.md');
  await expect(card.getByTestId('question-source')).toContainText(memberLabel);
  await expect(card.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(readFile(join(workspace, outputPath))).rejects.toMatchObject({ code: 'ENOENT' });
  await card.screenshot({ path: join(evidence, 'pending-approval.png') });
  await page.setViewportSize({ width: 480, height: 620 });
  await expect(card.getByTestId('question-source')).toBeVisible();
  await expect(card.getByRole('button', { name: /^提交(?:\s|$)/u })).toBeVisible();
  expect(await card.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: join(evidence, 'narrow-approval.png') });
  await page.setViewportSize({ width: 1280, height: 850 });
  let checkpoint;
  if (cold) {
    checkpoint = await (await page.request.get(`${base}/api/runs/${accepted.run_id}/runtime/source`)).json();
    const mutationsBeforeRead = mutations.length;
    // The parent fixture closes the original Host; neither this signal nor
    // reopening the UI invokes a product command or changes its response.
    await writeFile(join(evidence, 'checkpoint-request.tmp'), JSON.stringify({ runId: accepted.run_id,
      interactionId: checkpoint.pendingInteraction.interactionId }));
    await rename(join(evidence, 'checkpoint-request.tmp'), join(evidence, 'checkpoint-request.json'));
    await expect.poll(async () => {
      try { return JSON.parse(await readFile(join(evidence, 'checkpoint-ready.json'), 'utf8')).runId; }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    }, { timeout: 30_000 }).toBe(accepted.run_id);
    await page.reload();
    await page.getByTestId(`sidebar-session-${accepted.run_id}`).click();
    await expect(card).toBeVisible();
    await expect(card).toContainText('*** Add File: .clutch/artifacts/report.md');
    await expect(card.getByRole('radio', { checked: true })).toHaveCount(0);
    await expect(page.getByTestId('working-indicator')).toHaveCount(0);
    await expect(page.getByTestId('native-question-stop')).toHaveCount(0);
    await expect(page.getByText('实时观察已断开', { exact: true })).toHaveCount(0);
    const reopened = await (await page.request.get(`${base}/api/runs/${accepted.run_id}/runtime/source`)).json();
    expect(reopened.execution.status).toBe('waiting');
    expect(reopened.execution.executionId).toBe(checkpoint.execution.executionId);
    expect(reopened.pendingInteraction).toEqual(checkpoint.pendingInteraction);
    await expect(card.getByTestId('question-source')).toContainText(memberLabel);
    expect(mutations.slice(mutationsBeforeRead).filter(url => url.includes('/runtime/commands') || url.endsWith('/api/expert-teams/tasks'))).toEqual([]);
    await page.screenshot({ path: join(evidence, 'cold-question.png') });
    const memberSource = page.waitForResponse(response => response.url().includes('/runtime/source?')
      && new URL(response.url()).searchParams.has('invocation_id'));
    const memberWatch = page.waitForResponse(response => response.url().includes('/runtime/watch?')
      && new URL(response.url()).searchParams.has('invocation_id'));
    const detail = await openOnlyMember(page, reopened);
    const scoped = await (await memberSource).json();
    expect(scoped.scope.kind).toBe('invocation');
    expect(await detail.getAttribute('data-testid')).toContain(scoped.scope.invocationId);
    expect(scoped.execution.executionId).toBe(checkpoint.execution.executionId);
    expect(scoped.pendingInteraction).toBeNull();
    expect((await memberWatch).status()).toBe(409);
    await expect(detail.getByText('本次成员调用 · 只读过程', { exact: true })).toBeVisible();
    await expect(detail.getByText('正在读取本次调用的过程…', { exact: true })).toHaveCount(0);
    await expect(detail.getByText(/成员实时观察已断开/u)).toHaveCount(0);
    await expect(detail.getByRole('button', { name: '停止本次调用', exact: true })).toHaveCount(0);
    await expect(detail.getByTestId('working-indicator')).toHaveCount(0);
    await page.screenshot({ path: join(evidence, 'cold-member.png') });
    await page.getByRole('button', { name: '关闭标签页', exact: true }).click();
    await expect(card).toBeVisible();
  }
  await card.getByTestId(`question-option-option_${rejectInitial ? 2 : 1}`).click();
  await card.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
  if (stoppedCommand) {
    await expect.poll(async () => {
      try { return await readFile(join(workspace, outputPath), 'utf8'); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    }).toBe(`${outputText}\n`);
    page.once('dialog', dialog => dialog.accept());
    await page.getByTestId('chat-stop').click();
  } else {
    await expect(page.getByText(commandMode ? 'TEAM_COMMAND_SETTLED' : 'TEAM_VERIFIED_FROM_ACTUAL_READS', { exact: true })).toBeVisible({ timeout: 60_000 });
  }
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId('chat-send')).toHaveAccessibleName('继续任务');
  await expect(page.getByTestId('working-indicator')).toHaveCount(0);
  await expect(page.getByRole('button', { name: `权限：${taskPermissionLabel}` })).toBeDisabled();
  const file = page.locator(`[data-workspace-path="${outputPath}"] [data-testid="workspace-output-open"]`);
  if (commandMode) {
    const workDetails = page.getByTestId('turn-fold').first().getByRole('button', { name: '工作过程', exact: true });
    if (await workDetails.getAttribute('aria-expanded') === 'false') await workDetails.click();
    await expect(page.getByText('工作区变化 · 来源未确认', { exact: true })).toBeVisible();
    await expect(page.locator('[data-workspace-path="parallel-operation.txt"]')).toHaveCount(1);
    await expect(page.getByTestId('dock-work-tab-outputs')).toHaveCount(0);
    await page.screenshot({ path: join(evidence, 'workspace-observations.png'), animations: 'disabled' });
  }
  if (rejectInitial) {
    await expect(readFile(join(workspace, '.clutch/artifacts/report.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(file).toHaveCount(0);
  } else {
    expect(await readFile(join(workspace, outputPath), 'utf8')).toBe(`${outputText}\n`);
    await expect(file).toHaveCount(1);
    await expect(file).toBeEnabled();
    await file.click();
    await expect(page.getByText(outputText, { exact: true })).toBeVisible();
  }
  await page.screenshot({ path: join(evidence, 'opened-original-file.png') });
  // Execution completion and the Mission approval journal settle separately.
  // Wait for the exact retained receipt, never resend the approved command.
  let source;
  await expect.poll(async () => {
    source = await (await page.request.get(`${base}/api/runs/${accepted.run_id}/runtime/source`)).json();
    return source.interactionReceipts?.length;
  }, { timeout: 15_000 }).toBe(1);
  expect(source.permissionMode).toBe(commandMode ? 'read_only' : 'auto_edit');
  if (commandMode) expect(source.commandExecution).toBe('confirm_each_call');
  expect(source.fileChanges.flatMap(change => change.paths)).toEqual(rejectInitial ? []
    : commandMode ? [outputPath, 'parallel-operation.txt'] : [outputPath]);
  if (commandMode) expect(source.fileChanges.every(change => change.provenance === 'workspace-observation')).toBe(true);
  expect(source.interactionReceipts).toHaveLength(1);
  expect(source.interactionReceipts[0].response.approved).toBe(!rejectInitial);
  expect(source.interactionReceipts[0].request.origin.name).toBe(memberLabel);
  await page.getByTestId('dock-work-tab-questions').click();
  await expect(page.getByTestId('question-receipt').getByTestId('question-source')).toContainText(memberLabel);
  const detail = savedTeamMode ? null : await openOnlyMember(page, source);
  if (stoppedCommand) {
    await detail.getByTestId('turn-fold').getByRole('button', { name: '工作过程', exact: true }).click();
    const command = detail.getByTestId('agent-tool-step').filter({ hasText: 'command-evidence.txt' });
    await expect(command).toHaveAttribute('data-status', 'failed');
    const disclosure = command.locator('button[aria-expanded]');
    if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
    await expect(command.getByTestId('agent-tool-step-detail')).toContainText('COMMAND_OUTPUT');
    await expect(command.getByTestId('agent-tool-step-detail')).not.toContainText('before execution');
    await expect(command.getByTestId('agent-tool-step-detail')).toBeVisible();
    await expect(detail.getByText('工作区变化 · 来源未确认', { exact: true })).toBeVisible();
    await page.screenshot({ path: join(evidence, 'stopped-command-output.png'), animations: 'disabled' });
  } else if (savedTeamMode) {
    await page.getByTestId('dock-work-tab-subtasks').click();
    const summaries = page.getByTestId('subagent-grid').locator('.g2-subagent-summary');
    await expect(summaries).toHaveCount(2);
    await expect(summaries.filter({ hasText: /^MEMBER_ACTUAL_SELECTED_WORKSPACE_EVIDENCE$/ })).toBeVisible();
    await expect(summaries.filter({ hasText: /^COLLABORATION_PROBE_OK$/ })).toBeVisible();
  } else {
    await expect(detail.getByText(commandMode ? 'MEMBER_COMMAND_SETTLED' : 'MEMBER_ACTUAL_SELECTED_WORKSPACE_EVIDENCE', { exact: true })).toBeVisible();
  }
  await page.screenshot({ path: join(evidence, 'member-result-summary.png') });
  if (savedTeamMode) await page.getByTestId('dock-work-tab-subtasks').click();
  else await page.getByRole('button', { name: '关闭标签页', exact: true }).last().click();
  if (commandMode) {
    const before = await stat(join(workspace, outputPath));
    const count = mutations.length;
    await page.reload();
    await page.getByTestId(`sidebar-session-${accepted.run_id}`).click();
    const workDetails = page.getByTestId('turn-fold').first().getByRole('button', { name: '工作过程', exact: true });
    if (await workDetails.getAttribute('aria-expanded') === 'false') await workDetails.click();
    await expect(page.getByText('工作区变化 · 来源未确认', { exact: true })).toBeVisible();
    if (stoppedCommand) {
      await expect(file).toHaveCount(1);
      await file.click();
      await expect(page.getByText(outputText, { exact: true })).toBeVisible();
    } else {
      await expect(page.getByText('TEAM_COMMAND_SETTLED', { exact: true })).toBeVisible();
    }
    await expect(page.getByRole('button', { name: '权限：命令需确认' })).toBeDisabled();
    expect((await stat(join(workspace, outputPath))).mtimeMs).toBe(before.mtimeMs);
    expect(mutations.slice(count).filter(url => url.includes('/runtime/commands') || url.endsWith('/api/expert-teams/tasks'))).toEqual([]);
    await page.screenshot({ path: join(evidence, 'cold-command-result.png') });
  }
  if (cold) {
    expect(source.execution.executionId).toBe(checkpoint.execution.executionId);
    expect(source.interactionReceipts[0].request.interactionId).toBe(checkpoint.pendingInteraction.interactionId);
    expect(source.historyPage.turns).toHaveLength(1);
    const commands = mutations.filter(url => url.includes('/runtime/commands'));
    expect(commands).toHaveLength(1);
  }
  let rework;
  if (mode?.startsWith('file-rework')) {
    if (savedTeamMode) {
      await writeFile(join(workspace, 'business.md'), 'LATER_FILE_MUST_NOT_REPLACE_ACCEPTED_CONTEXT', 'utf8');
      const saved = savedLibrary.teams.find(team => team.source.ref === selectedSavedRef);
      const edited = await page.request.post(`${base}/api/expert-teams/library`, { data: {
        publication_id: crypto.randomUUID(), base_revision: saved.source.revision, ref: saved.source.ref,
        name: saved.name, description: saved.description, coordinator_id: saved.coordinatorId,
        member_ids: saved.memberIds, instructions: 'NEW_TEAM_RULE_MUST_NOT_REPLACE_ACCEPTED_TASK',
      } });
      expect(edited.ok(), await edited.text()).toBe(true);
      expect((await edited.json()).revision).toBe(saved.source.revision + 1);
    }
    const before = await stat(join(workspace, '.clutch/artifacts/report.md'));
    const mutationsBeforeRead = mutations.length;
    await page.reload();
    await page.getByTestId(`sidebar-session-${accepted.run_id}`).click();
    await expect(page.getByText('TEAM_VERIFIED_FROM_ACTUAL_READS', { exact: true })).toBeVisible();
    await expect(page.getByTestId('question-card')).toHaveCount(0);
    expect(mutations.slice(mutationsBeforeRead).filter(url => url.includes('/runtime/commands') || url.endsWith('/api/expert-teams/tasks'))).toEqual([]);
    expect((await stat(join(workspace, '.clutch/artifacts/report.md'))).mtimeMs).toBe(before.mtimeMs);
    await page.screenshot({ path: join(evidence, 'cold-reopen.png') });

    await page.getByTestId('chat-input').fill('NATIVE_REWORK_REQUEST：读取原报告并修改；保留原任务和成员，修改前再次确认。');
    await expect(page.getByTestId('chat-send')).toHaveAccessibleName('继续任务');
    const sent = page.waitForRequest(request => request.url().endsWith(`/api/runs/${accepted.run_id}/runtime/commands`)
      && request.method() === 'POST' && request.postDataJSON().kind === 'send');
    await page.getByTestId('chat-send').click();
    const continuation = (await sent).postDataJSON();
    expect(continuation.execution_id).toBe(source.execution.executionId);
    await expect(card).toBeVisible({ timeout: 60_000 });
    await expect(card).toContainText('*** Update File: .clutch/artifacts/report.md');
    await expect(card.getByRole('radio', { checked: true })).toHaveCount(0);
    expect(await readFile(join(workspace, '.clutch/artifacts/report.md'), 'utf8')).toBe('NATIVE_DELIVERY_FROM_EVIDENCE\n');
    const pending = await (await page.request.get(`${base}/api/runs/${accepted.run_id}/runtime/source`)).json();
    expect(pending.pendingInteraction.interactionId).not.toBe(source.interactionReceipts[0].request.interactionId);
    expect(pending.execution.executionId).not.toBe(source.execution.executionId);
    expect(pending.invocations[0].contextId).toBe(source.invocations[0].contextId);
    await card.screenshot({ path: join(evidence, 'rework-approval.png') });
    const rejected = mode === 'file-rework-reject-browser';
    await card.getByTestId(`question-option-option_${rejected ? 2 : 1}`).click();
    await card.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
    await expect(page.getByText(rejected ? 'TEAM_REWORK_REJECTED' : 'TEAM_REWORK_VERIFIED', { exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(card).toHaveCount(0);
    await expect(page.getByTestId('chat-send')).toHaveAccessibleName('继续任务');
    await expect(page.getByTestId('working-indicator')).toHaveCount(0);
    await expect(page.getByTestId('chat-input')).toHaveValue('');
    const currentText = rejected ? 'NATIVE_DELIVERY_FROM_EVIDENCE' : 'NATIVE_REWORKED_FROM_EVIDENCE';
    expect(await readFile(join(workspace, '.clutch/artifacts/report.md'), 'utf8')).toBe(`${currentText}\n`);
    // Two real modifications can reference one path in separate turns; no
    // extra synthetic file result is manufactured from the final model text.
    await expect(file).toHaveCount(rejected ? 1 : 2);
    await file.last().click();
    await expect(page.getByText(currentText, { exact: true })).toBeVisible();
    const reply = await page.request.get(`${base}/api/runs/${accepted.run_id}/runtime/source`);
    rework = await reply.json();
    expect(reply.ok(), JSON.stringify(rework)).toBe(true);
    expect(rework.execution.executionId).toBe(pending.execution.executionId);
    expect(rework.interactionReceipts).toHaveLength(1);
    expect(rework.interactionReceipts[0].response.approved).toBe(!rejected);
    expect(rework.historyPage.turns).toHaveLength(2);
    expect(rework.historyPage.turns[0].execution.executionId).toBe(source.execution.executionId);
    await page.screenshot({ path: join(evidence, 'rework-result.png') });
  }
  expect(errors).toEqual([]);
  await expect(page.getByText('实时观察已断开', { exact: true })).toHaveCount(0);
  await expect(page.getByText('wait_experts 未保留工具结果，不能确认已经执行。', { exact: true })).toHaveCount(0);
  expect(consoleErrors.filter(message => !message.startsWith('Failed to load resource:'))).toEqual([]);
  // This isolated Home has no prior-day activity; other API failures are not noise.
  if (savedTeamMode) expect(httpErrors.filter(error => error.path === '/api/preferences/expert-shortcuts' && error.status === 500)).toHaveLength(1); // explicit write-failure branch
  expect(httpErrors.filter(error => !(error.path === '/api/yunbao/briefing' && error.status === 422)
    && !(savedTeamMode && error.path === '/api/preferences/expert-shortcuts' && error.status === 500)
    && !(cold && error.path.endsWith('/runtime/watch') && error.status === 409))).toEqual([]);
  expect(mutations.filter(url => url.endsWith('/api/expert-teams/tasks'))).toHaveLength(1);
  expect(mutations.filter(url => url.includes('/preferences/permission-mode'))).toEqual([]);
  await writeFile(join(evidence, 'result.json'), JSON.stringify({ browserVersion: browser.version(),
    accepted, source, checkpoint, rework, savedLibrary, editedLibrary, copiedLibrary, selectedSavedRef, mutations, errors, consoleErrors, httpErrors }, null, 2));
} catch (error) {
  await page.screenshot({ path: join(evidence, 'failure.png') });
  await writeFile(join(evidence, 'failure.txt'), `${error.stack}\n${errors.join('\n')}\n${consoleErrors.join('\n')}\n${await page.locator('body').innerText()}`);
  throw error;
} finally {
  process.stderr.write('Closing browser trace\n');
  await page.context().tracing.stop({ path: join(evidence, 'trace.zip') });
  process.stderr.write('Closing browser context\n');
  await page.context().close();
  process.stderr.write('Closing browser process\n');
  await browser.close();
  // All consumers are closed. Retire this test-owned proxy's keep-alive
  // sockets instead of waiting for Node's unrelated idle connection timeout.
  vite.httpServer.closeAllConnections();
  process.stderr.write('Closing temporary Vite server\n');
  await vite.close();
  process.stderr.write('Browser fixture closed\n');
}

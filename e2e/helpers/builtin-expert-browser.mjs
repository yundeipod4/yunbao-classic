/** Original App + isolated real API: packaged role, original editor, Dock and drafts. */
import { chromium, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeFile } from 'node:fs/promises';

const [sidecar, evidence, acceptanceWorkspace, continuityControl] = process.argv.slice(2);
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
const errors = [], writes = [], submissions = [];
page.on('pageerror', error => errors.push(error.message));
page.on('websocket', socket => {
  const path = new URL(socket.url()).pathname;
  if (!path.startsWith('/ws/runs/')) return;
  socket.on('framesent', ({ payload }) => {
    const message = JSON.parse(payload.toString());
    if (typeof message.text === 'string') submissions.push({ runId: path.split('/').at(-1), ...message });
  });
});
page.on('request', request => {
  if (request.method() !== 'GET' && request.url().includes('/api/')) writes.push({ url: request.url(), method: request.method() });
});
const id = 'yunbao-builtin-ctyun-research';
const name = '云宝天翼云科研助手专家';
async function revealEditorField(editor, field) {
  const delta = await field.evaluate(element => {
    const body = element.closest('.ui-dialog__body').getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    return rect.top + rect.height / 2 - body.top - body.height / 2;
  });
  await editor.locator('.ui-dialog__body').hover({ position: { x: 4, y: 4 } });
  await page.mouse.wheel(0, delta);
  await expect(field).toBeInViewport({ ratio: 1 });
}
try {
  const before = await (await page.request.get(`${base}/api/agents`)).json();
  const original = before.agents.find(agent => agent.id === id);
  expect(original.builtin).toBe(true);
  await page.addInitScript(() => {
    if (location.protocol === 'http:') localStorage.setItem('workspace_lang', 'zh');
  });
  await page.goto(base);
  if (continuityControl) {
    const { verifyClassicResearchContinuity } = await import('./classic-research-continuity.mjs');
    await verifyClassicResearchContinuity({ page, base, evidence, workspace: acceptanceWorkspace,
      control: continuityControl, submissions });
    expect(errors).toEqual([]);
  } else if (acceptanceWorkspace) {
    const input = page.getByTestId('chat-input');
    const attachment = page.locator('.g2-composer-attachment-list').getByText('research-input.txt', { exact: true });
    await page.getByTestId('nav-experts').click();
    const card = page.getByRole('region', { name: '专家集合' }).locator(`[data-expert-id="${id}"]`);
    await card.getByRole('button', { name: '本次使用', exact: true }).click();
    await expect(page.getByRole('button', { name: `专家：${name}`, exact: true })).toBeVisible();
    const text = '请先核查科研环境 /skill:yunbao-builtin/missing';
    await input.fill(text);
    const path = join(acceptanceWorkspace, 'research-input.txt');
    const transfer = await page.evaluateHandle(path => {
      const data = new DataTransfer();
      data.setData('text/plain', path);
      return data;
    }, path);
    await input.dispatchEvent('drop', { dataTransfer: transfer });
    await expect(attachment).toHaveCount(0);
    // RightPanel binds workspace drags to the source composer. Plain text is never a file grant.
    const runId = await page.locator('.yunbao-composer-input-wrap').getAttribute('data-composer-run-id');
    await transfer.evaluate((data, item) => data.setData('application/x-yunbao-workspace-path', JSON.stringify(item)),
      { runId, path, folder: false });
    await input.dispatchEvent('drop', { dataTransfer: transfer });
    await expect(attachment).toBeVisible();
    await page.getByTestId('chat-send').click();
    await expect.poll(() => submissions.length).toBe(1);
    expect(submissions[0].client_message_id).toEqual(expect.any(String));
    expect(submissions[0].client_message_id).not.toBe('');
    await expect(page.getByText(/显式调用的 Skill 不可用|Skill.*不可用|Skill.*unavailable/u).first()).toBeVisible();
    await expect(input).toHaveValue(text);
    await expect(attachment).toBeVisible();
    await expect(page.getByTestId('chat-send')).toBeEnabled();
    await page.screenshot({ path: join(evidence, 'rejected-research-draft.png') });
    const sessions = await (await page.request.get(`${base}/api/runs/history`)).json();
    const session = sessions.runs.find(item => item.title.includes('科研环境'));
    expect(session).toBeTruthy();
    const stateUrl = `${base}/api/runs/${session.run_id}/state`;
    const rejected = await (await page.request.get(stateUrl)).json();
    expect(rejected.state.messages.filter(item => item.agent === 'User')).toHaveLength(0);
    expect(rejected.state.status).not.toBe('running');
    await page.getByTestId('nav-new-chat').click();
    await expect(input).toHaveValue('');
    await expect(attachment).toHaveCount(0);
    await page.getByTestId(`sidebar-session-${session.run_id}`).click();
    await expect(page.locator('.yunbao-composer-input-wrap')).toHaveAttribute('data-composer-run-id', session.run_id);
    await expect(input).toHaveValue(text);
    await expect(attachment).toBeVisible();
    await page.getByTestId('chat-send').click();
    await expect.poll(() => submissions.length).toBe(2);
    expect(submissions[1]).toEqual(submissions[0]);
    await expect(page.getByText(/显式调用的 Skill 不可用|Skill.*不可用|Skill.*unavailable/u).first()).toBeVisible();
    await expect(page.getByTestId('chat-send')).toBeEnabled();
    await expect(input).toHaveValue(text);
    await expect(attachment).toBeVisible();
    const retried = await (await page.request.get(stateUrl)).json();
    expect(retried.state.messages.filter(item => item.agent === 'User')).toHaveLength(0);
    await page.screenshot({ path: join(evidence, 'rejected-research-returned.png') });
    const correctedText = '请先核查科研环境 /skill:ctyun-research';
    await input.fill(correctedText);
    await page.getByTestId('chat-send').click();
    await expect.poll(() => submissions.length).toBe(3);
    expect(submissions[2].client_message_id).not.toBe(submissions[0].client_message_id);
    await expect(input).toHaveValue('');
    await expect(page.getByText('CLASSIC_RESEARCH_ACCEPTED', { exact: true })).toBeVisible();
    const accepted = await (await page.request.get(stateUrl)).json();
    const acceptedUsers = accepted.state.messages.filter(item => item.agent === 'User');
    expect(acceptedUsers).toHaveLength(1);
    expect(acceptedUsers[0].id).toBe(submissions[2].client_message_id);
    expect(acceptedUsers[0].text).toContain(correctedText);
    expect(acceptedUsers[0].text).toContain(join(acceptanceWorkspace, 'research-input.txt'));
    expect(acceptedUsers[0].text).not.toContain('/skill:yunbao-builtin/missing');
    expect(acceptedUsers[0].skill_invocations).toEqual(['yunbao-builtin/ctyun-research']);
    expect(accepted.state.selected_expert_id).toBe(id);
    const reply = accepted.state.messages.find(item => item.text === 'CLASSIC_RESEARCH_ACCEPTED');
    expect(reply.modelRequests.requests).toHaveLength(1);
    const request = reply.modelRequests.requests[0];
    expect(request).toMatchObject({ purpose: 'chat', status: 'completed', provider: 'custom', model: 'fixture' });
    const protocol = request.inputComposition.sources.items.filter(item => item.kind === 'prompt_layer' && item.id === 'protocol');
    expect(protocol).toHaveLength(1);
    expect(protocol[0].role).toMatchObject({ executionAgentId: 'clutch-agent', expertId: id });
    await page.getByTestId('nav-new-chat').click();
    await expect(input).toHaveValue('');
    await page.getByTestId(`sidebar-session-${session.run_id}`).click();
    await expect(page.locator('.yunbao-composer-input-wrap')).toHaveAttribute('data-composer-run-id', session.run_id);
    await expect(page.getByText('CLASSIC_RESEARCH_ACCEPTED', { exact: true })).toBeVisible();
    await expect(input).toHaveValue('');
    await expect(attachment).toHaveCount(0);
    expect(submissions).toHaveLength(3);
    await page.screenshot({ path: join(evidence, 'accepted-research-returned.png') });
    expect(errors).toEqual([]);
    await writeFile(join(evidence, 'result.json'), JSON.stringify({ original, errors, draftPreserved: true,
      submissions, rejected: rejected.state, retried: retried.state, accepted: accepted.state,
      successfulDraftClearedAfterReturn: true }, null, 2));
  } else {
  await page.getByTestId('chat-input').fill('保留此科研咨询草稿，不发送。');
  await page.getByTestId('nav-experts').click();
  const catalog = page.getByRole('region', { name: '专家集合' });
  const card = catalog.locator(`[data-expert-id="${id}"]`);
  await card.getByRole('button', { name: `更多操作：${name}`, exact: true }).click();
  await expect(page.getByRole('menuitem', { name: `另存副本 ${name}`, exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: `删除 ${name}`, exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await card.getByRole('button', { name, exact: true }).click();
  const reader = page.locator('.g2-expert-definition');
  await expect(reader).toContainText('内置专家 · 原稿只读');
  await expect(reader.locator('details[open]')).toHaveCount(0);
  await expect(reader.getByRole('button', { name: `使用示例：${original.examplePrompts[0]}`, exact: true })).toBeVisible();
  await reader.getByRole('button', { name: '更多专家操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '另存副本', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '创建专家', exact: true });
  await expect(editor.getByRole('textbox', { name: '专家名称', exact: true })).toHaveValue(`${name} · 副本`);
  await expect(editor).toContainText('不修改原稿或自动召唤');
  await editor.getByRole('textbox', { name: '专家名称', exact: true }).fill('我的科研计算专家');
  await editor.getByText('示例问题（可选）', { exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '示例问题 1', exact: true })).toHaveValue(original.examplePrompts[0]);
  const customQuestion = '先核对数据盘和镜像，帮我列出还需要确认的条件。';
  await editor.getByRole('textbox', { name: '示例问题 1', exact: true }).fill(customQuestion);
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { document.documentElement.dataset.colorScheme = value; }, theme);
    await page.setViewportSize({ width: 480, height: 620 });
    await expect(editor.getByRole('button', { name: '保存专家', exact: true })).toBeInViewport();
    expect(await editor.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: join(evidence, `copy-${theme}-narrow.png`), animations: 'disabled' });
    const frame = await editor.evaluate(element => {
      const rect = element.getBoundingClientRect();
      const header = element.querySelector('.ui-dialog__head').getBoundingClientRect();
      const footer = element.querySelector('.ui-dialog__foot').getBoundingClientRect();
      const body = element.querySelector('.ui-dialog__body');
      return { top: rect.top, bottom: rect.bottom, height: rect.height, headerTop: header.top,
        footerBottom: footer.bottom, panelScroll: element.scrollTop, bodyScroll: body.scrollTop };
    });
    await writeFile(join(evidence, `copy-${theme}-layout.json`), JSON.stringify(frame, null, 2));
    await expect(editor.getByRole('heading', { name: '创建专家', exact: true })).toBeInViewport();
    expect(frame.panelScroll).toBe(0);
    expect(frame.bottom).toBeLessThanOrEqual(621);
    expect(frame.footerBottom).toBeGreaterThanOrEqual(frame.bottom - 1);
    // Resize while editing, then reach every question through the original focus order.
    const firstQuestion = editor.getByRole('textbox', { name: '示例问题 1', exact: true });
    const secondQuestion = editor.getByRole('textbox', { name: '示例问题 2', exact: true });
    const thirdQuestion = editor.getByRole('textbox', { name: '示例问题 3', exact: true });
    await firstQuestion.focus();
    await firstQuestion.press('Tab');
    await expect(secondQuestion).toBeFocused();
    await expect(secondQuestion).toBeInViewport();
    await secondQuestion.press('Tab');
    await expect(thirdQuestion).toBeFocused();
    await page.screenshot({ path: join(evidence, `copy-${theme}-third-focus.png`), animations: 'disabled' });
    await writeFile(join(evidence, `copy-${theme}-third-layout.json`), JSON.stringify(await thirdQuestion.evaluate(element => {
      const body = element.closest('.ui-dialog__body');
      const rect = element.getBoundingClientRect();
      const clip = body.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, height: rect.height, bodyTop: clip.top,
        bodyBottom: clip.bottom, bodyScroll: body.scrollTop, panelScroll: body.parentElement.scrollTop };
    }), null, 2));
    await expect(thirdQuestion).toBeInViewport();
    // Native Tab scrolling reveals the caret, not necessarily the textarea's
    // resize edge. The original body must let users reveal the whole field.
    await revealEditorField(editor, thirdQuestion);
    await thirdQuestion.press('Shift+Tab');
    await secondQuestion.press('Shift+Tab');
    await expect(firstQuestion).toBeFocused();
    await expect(firstQuestion).toBeInViewport();
    await revealEditorField(editor, firstQuestion);
    await expect(editor.getByRole('heading', { name: '创建专家', exact: true })).toBeInViewport();
    await expect(editor.getByRole('button', { name: '保存专家', exact: true })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: join(evidence, `copy-${theme}-editing.png`), animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.evaluate(() => { document.documentElement.dataset.colorScheme = 'light'; });
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(catalog.getByRole('button', { name: '我的科研计算专家', exact: true })).toBeVisible();
  const after = await (await page.request.get(`${base}/api/agents`)).json();
  const copy = after.agents.find(agent => agent.name === '我的科研计算专家');
  expect(copy.id).not.toBe(id);
  expect(copy).not.toHaveProperty('builtin');
  expect(copy).not.toHaveProperty('pragmaResourceId');
  expect(copy).not.toHaveProperty('expertSource');
  expect(copy.markdownDoc).toBe(original.markdownDoc.trim());
  expect(copy.skills).toEqual(original.skills);
  expect(copy.examplePrompts).toEqual([customQuestion, ...original.examplePrompts.slice(1)]);
  expect(after.agents.find(agent => agent.id === id)).toEqual(original);
  expect(after.agents.find(agent => agent.id === 'clutch-agent')).toEqual(before.agents.find(agent => agent.id === 'clutch-agent'));
  await card.getByRole('button', { name: '设为常用', exact: true }).click();
  await expect(card.getByRole('button', { name: '移出常用', exact: true })).toBeVisible();
  await card.getByRole('button', { name: '本次使用', exact: true }).click();
  await expect(page.getByTestId('chat-input')).toHaveValue('保留此科研咨询草稿，不发送。');
  await expect(page.getByRole('button', { name: `专家：${name}`, exact: true })).toBeVisible();
  await expect(page.getByText('正在读取常用专家…', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: join(evidence, 'research-selected.png') });
  await page.getByTestId('nav-experts').click();
  await catalog.getByRole('button', { name: copy.name, exact: true }).click();
  const example = reader.getByRole('button', { name: `使用示例：${customQuestion}`, exact: true });
  await example.focus();
  await example.press('Enter');
  await expect(page.getByTestId('chat-input')).toHaveValue('保留此科研咨询草稿，不发送。\n\n' + customQuestion);
  await expect(page.getByRole('button', { name: `专家：${copy.name}`, exact: true })).toBeVisible();
  await expect(page.getByTestId('chat-input')).toBeFocused();
  expect(errors).toEqual([]);
  expect(writes.filter(item => /generate-prompt|expert-teams\/tasks/u.test(item.url))).toEqual([]);
  await writeFile(join(evidence, 'result.json'), JSON.stringify({ original, copy, writes, errors, draftPreserved: true }, null, 2));
  }
} finally {
  await page.context().tracing.stop({ path: join(evidence, 'trace.zip') });
  await browser.close();
  await vite.close();
}

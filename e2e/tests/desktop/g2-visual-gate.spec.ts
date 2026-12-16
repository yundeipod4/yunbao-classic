import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect as browserExpect, type Locator, type Page, type WebSocketRoute } from '@playwright/test';
import { G2_LIVE_DIST_CSS } from '../../../apps/desktop/src/testSupport/g2LiveDistTestReference';
import { taskNoteExperienceText } from '../../../apps/desktop/src/services/taskNoteMaterial';
import { researchWritingDocument } from '../../../apps/desktop/src/testSupport/taskNoteResearchFixture';
import { adaptClutchStateToYunbaoRunSnapshot } from '../../../apps/desktop/src/services/yunbaoRuntimeAdapter';
import { projectTaskNoteExecution } from '../../../apps/desktop/src/components/taskNoteExecution';
import { taskNoteSourceIdentity } from '../../../apps/desktop/src/components/taskNoteTrace';

import { test, expect } from '../../fixtures/desktop.js';
import {
  getCurrentSessionRunId,
  sendChatMessage,
  startNewChat,
  waitForAssistantReply,
  waitForCurrentSessionRunId,
} from '../../helpers/chat-ui.js';
import { sidecarBaseUrl, sidecarFetch, waitForSidecarHealth } from '../../helpers/sidecar.js';
import {
  closeSettings,
  openSettings,
  selectSettingsLanguage,
} from '../../helpers/settings-ui.js';
import {
  authorizeSandboxWorkspace,
  delay,
  resizeNativeWindow,
  setTextareaValue,
} from '../../helpers/tauri.js';

test.describe.configure({ mode: 'serial' });

// State and websocket URLs can carry the message-page and reconnect cursor.
const runStateEndpoint = /\/api\/runs\/[^/?]+\/state(?:\?message_page=1)?$/;
async function mockLocalRuntime(page: Page) {
  await page.route('**/api/runs/*/runtime', route => route.fulfill({
    json: { run_id: new URL(route.request().url()).pathname.split('/')[3], runtime: 'clutch', runtime_ref: null },
  }));
}

test('task records replay retained real output through original views without writes', async ({ tauriPage: host, page }, info) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(15_000);
  const documentPath = process.env.CLUTCH_E2E_RECORD_RESULT;
  const sourcesPath = process.env.CLUTCH_E2E_RECORD_SOURCES;
  test.skip(info.project.name !== 'visual-browser' || !documentPath || !sourcesPath,
    'Opt-in replay of an unchanged real result; never calls a model');
  const expect = browserExpect;
  const document = JSON.parse(readFileSync(documentPath!, 'utf8')) as typeof researchWritingDocument;
  const retainedSources = JSON.parse(readFileSync(sourcesPath!, 'utf8'));
  // A continuation reuses the captured session, including retained tool results.
  const messages = Array.isArray(retainedSources) ? retainedSources : retainedSources.messages;
  const original = JSON.stringify(document);
  const run = document.run_id;
  const latest = document.checks!.at(-1)!;
  const currentId = document.evolution!.mainline.at(-1)!;
  const writes: string[] = [], sent: unknown[] = [], errors: string[] = [];
  await waitForSidecarHealth();
  await host.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(host, { browserMode: true });
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  const sourceReads: string[] = [];
  const seed = await sidecarFetch('/__record_fixture/seed', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      run_ids: [run], workspace_id: workspace.id, retained_document: document, retained_messages: messages,
    }) });
  expect(seed.ok, await seed.text()).toBe(true);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/preferences/language', route => route.fulfill({ json: { language: 'zh' } }));
  await page.route('**/api/runs/history*', route => route.fulfill({ json: { runs: [
    { run_id: run, workspace_id: workspace.id, title: '长任务原结果 · 只读核验', status: 'idle', started_at: '2026-10-14' },
  ] } }));
  await page.route(`**/api/runs/${run}/runtime`, route => route.fulfill({ json: { run_id: run, runtime: 'clutch', runtime_ref: null } }));
  await page.route(`**/api/runs/${run}/state`, route => route.fulfill({ json: { run_id: run, state: {
    run_id: run, status: 'idle', terminal_logs: [], messages,
  } } }));
  await page.route('**/api/yunbao/task-notes/**', route => {
    if (route.request().method() === 'POST' && route.request().url().endsWith('/source')) {
      sourceReads.push(route.request().postData()!);
      return route.continue(); // Scoped, read-only POST; original service and retained source.
    }
    if (route.request().method() !== 'GET') {
      writes.push(route.request().url()); return route.fulfill({ status: 405, json: { detail: 'Read-only retained result' } });
    }
    return route.fulfill({ json: { document, operation: null } });
  });
  await page.routeWebSocket('**/ws/runs/**', socket => socket.onMessage(data => sent.push(JSON.parse(String(data)))));
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.reload();
  await page.getByTestId(`sidebar-session-${run}`).click();
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id', run);
  await page.getByTestId('chat-input').fill('保留主对话原草稿');
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  const reader = page.locator('[data-surface-contract="task-records-panel"]');
  const tabs = page.getByRole('tablist', { name: '任务记录视图' });
  await page.locator('.g2-workspace-panel').getByRole('button', { name: /^(Expand|展开)$/ }).click();
  await expect(reader.locator('.task-evolution-overview-scroll')).toBeVisible();
  const hero = reader.locator('.task-overview-hero');
  const overview = reader.getByRole('region', { name: '主线概览', exact: true });
  const current = overview.locator(`[data-evolution-node="${currentId}"]`);
  // Both retained originals have no branch relation. Preserve that unknown;
  // the overview shows their goal, recorded changes and latest saved position.
  const overviewIds = document.evolution!.nodes.filter(node =>
    node.kind === 'goal' || node.kind === 'turn' || node.id === currentId).map(node => node.id);
  expect(await overview.locator('[data-evolution-node]').evaluateAll(elements =>
    elements.map(element => element.getAttribute('data-evolution-node')))).toEqual(overviewIds);
  await expect(current).toContainText(/最近进展|最近记录/);
  await expect(current).toBeInViewport();
  const omittedCount = document.evolution!.nodes.length - overviewIds.length;
  const fullPath = reader.getByRole('button', { name: `另 ${omittedCount} 处记录 · 查看完整脉络`, exact: true });
  await expect(fullPath).toBeVisible();
  if (document.evolution!.nodes.some(node => node.id === 'evolution-80797d160a3f4173a1c8a83d9aa4df02')) {
    await expect(hero).toHaveAttribute('aria-label', '已记录目标');
    await expect(hero.getByRole('heading')).toHaveText('给人看的任务记录');
    await expect(hero).toContainText('当前适用范围待核对');
  }
  await page.setViewportSize({ width: 438, height: 960 });
  await current.focus();
  await expect(current).toBeInViewport();
  expect(await reader.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath('real-overview-latest-438.png') });
  await page.setViewportSize({ width: 1440, height: 960 });
  // The retained real result has two long, confirmed goals. Keep every exact
  // goal, but do not let their full text displace the state and paired cards.
  const goalText = await hero.locator('h2').allTextContents();
  if (goalText.some(text => text.length > 100)) {
    const toggle = hero.getByRole('button', { name: /^展开完整目标/ });
    await expect(toggle).toBeVisible();
    await expect(reader.getByRole('heading', { name: /^交付进展/ })).toBeInViewport();
    await expect(reader.getByRole('heading', { name: /^方向变化/ })).toBeInViewport();
    for (const heading of await hero.locator('h2').all()) {
      expect(await heading.evaluate(element => element.clientHeight <= parseFloat(getComputedStyle(element).lineHeight) * 2 + 1)).toBe(true);
    }
    await toggle.focus();
    await page.keyboard.press('Enter');
    const collapse = hero.getByRole('button', { name: '收起目标全文', exact: true });
    await expect(collapse).toHaveAttribute('aria-expanded', 'true');
    for (const heading of await hero.locator('h2').all()) {
      expect(await heading.evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
    }
    await tabs.getByRole('tab', { name: '脉络', exact: true }).click();
    await tabs.getByRole('tab', { name: '概况', exact: true }).click();
    await expect(collapse).toHaveAttribute('aria-expanded', 'true');
    expect(await hero.locator('h2').allTextContents()).toEqual(goalText);
    await collapse.focus();
    await page.keyboard.press('Space');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await page.locator('.task-record-view-body:visible').evaluate(element => { element.scrollTop = 0; });
  }
  await page.screenshot({ path: info.outputPath('real-overview-1440.png') });
  const delivery = reader.getByRole('region', { name: '交付进展', exact: true });
  await expect(delivery.getByRole('list', { name: '已保存阶段和状态' })).toHaveCount(0);
  const results = delivery.getByRole('button', { name: /^查看结果与缺口/ });
  await delivery.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('real-delivery-card-1440.png') });
  await page.setViewportSize({ width: 438, height: 960 });
  await delivery.scrollIntoViewIfNeeded();
  expect(await reader.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath('real-delivery-card-438.png') });
  await page.setViewportSize({ width: 1440, height: 960 });
  await results.focus();
  await page.keyboard.press('Enter');
  await expect(delivery.locator('.task-delivery-details')).toBeVisible();
  const recordedQuestions = document.evolution!.nodes.filter(node => node.reports.at(-1)!.remaining_questions.length);
  for (const node of recordedQuestions) {
    await expect(delivery.getByRole('button', { name: node.title, exact: true })).toBeVisible();
    for (const question of node.reports.at(-1)!.remaining_questions) await expect(delivery.locator('.task-delivery-details')).toContainText(question.text);
  }
  if (recordedQuestions.length) {
    await delivery.getByRole('button', { name: recordedQuestions[0].title, exact: true }).click();
    await expect(tabs.getByRole('tab', { name: '复盘', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(reader.locator(`[data-evolution-node="${recordedQuestions[0].id}"]`)).toHaveAttribute('aria-expanded', 'true');
    await tabs.getByRole('tab', { name: '概况', exact: true }).click();
  } else await delivery.getByRole('button', { name: '收起结果与缺口', exact: true }).click();
  const reminder = document.entries.flatMap(entry => entry.feedback).find(item => item.text === '检查偏离，聚焦完成');
  if (reminder) {
    const card = reader.locator('[aria-label="方向变化"]');
    await expect(card).toContainText('已记录用户提醒');
    await expect(card).toContainText(reminder.text);
    await expect(card).not.toContainText('尚未记录方向变化');
    const reminderKeys = new Set(reminder.sources.map(source => taskNoteSourceIdentity(source.key)));
    const related = document.evolution!.nodes.filter(node => node.reports.at(-1)!.instruction?.sources
      .some(source => reminderKeys.has(taskNoteSourceIdentity(source.key))));
    expect(related).toHaveLength(1);
    expect(related[0].kind).toBe('stage'); // The original model output is not repaired by the replay.
    await page.setViewportSize({ width: 438, height: 960 });
    const openWork = card.getByRole('button', { name: '回看提醒所在工作' });
    await openWork.scrollIntoViewIfNeeded();
    expect(await reader.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath('real-reminder-438.png') });
    await openWork.focus();
    await page.keyboard.press('Enter');
    await expect(tabs.getByRole('tab', { name: '脉络', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(reader.locator(`[data-evolution-node="${related[0].id}"]`)).toHaveAttribute('aria-expanded', 'true');
    await reader.locator(`[data-evolution-node="${related[0].id}"]`).click();
    await tabs.getByRole('tab', { name: '概况', exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 960 });
  }
  // Opening a retained gap keeps that stage selected in the overview. Its
  // anchor is now visible, so the omitted count/first omitted stage can change.
  const visibleAnchors = await overview.locator('[data-evolution-node]').evaluateAll(elements => elements.map(element => element.getAttribute('data-evolution-node')));
  const remainingOmitted = document.evolution!.mainline.filter(id => !visibleAnchors.includes(id));
  await reader.getByRole('button', { name: `另 ${remainingOmitted.length} 处记录 · 查看完整脉络`, exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(tabs.getByRole('tab', { name: '脉络', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(reader.locator(`[data-evolution-node="${remainingOmitted[0]}"]`)).toHaveAttribute('aria-expanded', 'true');
  await expect(reader.locator('.task-evolution-overview-scroll')).toHaveCount(0);
  if (!document.evolution!.nodes.some(node => node.kind === 'branch' || node.kind === 'turn')) {
    const path = reader.locator('.task-evolution-path');
    await expect(path).toHaveAttribute('data-has-relations', 'false');
    const layout = await path.evaluate(element => ({ width: element.getBoundingClientRect().width,
      cards: [...element.querySelectorAll(':scope > li > .task-evolution-card')].map(card => card.getBoundingClientRect().width) }));
    expect(layout.cards.every(width => width > layout.width * .8)).toBe(true);
    await path.locator(':scope > li').first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('real-path-full-width-1440.png') });
  }
  await tabs.getByRole('tab', { name: '概况', exact: true }).click();
  if (latest.findings.length) {
    const next = reader.getByRole('region', { name: '建议下一步', exact: true });
    await expect(next).toContainText(latest.findings[0].next_step.text);
    await next.scrollIntoViewIfNeeded();
    const adviceText = next.locator('.task-overview-next-text');
    const expandAdvice = next.getByRole('button', { name: '展开完整建议', exact: true });
    for (const width of [1440, 438]) {
      await page.setViewportSize({ width, height: 960 });
      expect(await adviceText.evaluate(element => element.clientHeight <= parseFloat(getComputedStyle(element).lineHeight) * 2 + 1)).toBe(true);
      if (await adviceText.evaluate(element => element.scrollHeight > element.clientHeight + 1)) {
        await expect(expandAdvice).toBeVisible();
        await expandAdvice.focus();
        await page.keyboard.press('Enter');
        expect(await adviceText.evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
        await expect(adviceText).toHaveText(latest.findings[0].next_step.text);
        await tabs.getByRole('tab', { name: '脉络', exact: true }).click();
        await tabs.getByRole('tab', { name: '概况', exact: true }).click();
        const collapseAdvice = next.getByRole('button', { name: '收起建议全文', exact: true });
        await expect(collapseAdvice).toHaveAttribute('aria-expanded', 'true');
        await collapseAdvice.focus();
        await page.keyboard.press('Space');
        await expect(expandAdvice).toHaveAttribute('aria-expanded', 'false');
      }
      await next.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`real-advice-preview-${width}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.screenshot({ path: info.outputPath('real-overview-advice-1440.png') });
  }
  if (!latest.focus && latest.findings[0]?.target === null) {
    const next = reader.getByRole('region', { name: '建议下一步', exact: true });
    await next.getByRole('button', { name: '查看任务检查', exact: true }).focus();
    await page.keyboard.press('Enter');
    const check = reader.getByRole('region', { name: '任务体检', exact: true });
    await expect(check).toBeFocused();
    await expect(check.locator('.task-check-title').first()).toContainText(latest.findings[0].conclusion.text);
    const position = await check.evaluate(element => {
      const owner = element.closest('.task-record-view-body')!;
      return { offset: element.getBoundingClientRect().top - owner.getBoundingClientRect().top,
        scroll: owner.scrollTop, height: owner.clientHeight, content: owner.scrollHeight };
    });
    expect(position.offset, JSON.stringify(position)).toBeGreaterThanOrEqual(0);
    // Collapsed checks near the page end can reach the scroll limit before 12px.
    const expectedScroll = Math.max(0, Math.min(position.content - position.height,
      position.scroll + position.offset - 12));
    expect(Math.abs(position.scroll - expectedScroll), JSON.stringify(position)).toBeLessThanOrEqual(1);
    await expect(check.getByText('任务体检', { exact: true })).toBeInViewport();
    // Repeating the action within the same tab still navigates; it never starts a check.
    await next.getByRole('button', { name: '查看任务检查', exact: true }).click();
    await expect(check).toBeFocused();
    await expect(check.getByText('任务体检', { exact: true })).toBeInViewport();
    await page.screenshot({ path: info.outputPath('real-global-advice-location.png') });
  }
  const findings = reader.locator('.task-check-finding');
  await expect(findings).toHaveCount(latest.findings.length);
  for (const finding of latest.findings) {
    await expect(reader.locator(`[data-check-finding="${finding.id}"] .task-check-title`)).toContainText(finding.conclusion.text);
  }
  for (const width of [1440, 438]) {
    await page.setViewportSize({ width, height: 960 });
    for (const title of await findings.locator('.task-check-title strong').all()) {
      expect(await title.evaluate(element => element.clientHeight <= parseFloat(getComputedStyle(element).lineHeight) * 2 + 1)).toBe(true);
    }
    const firstTitle = findings.first().locator('.task-check-title');
    await firstTitle.focus();
    await page.keyboard.press('Enter');
    expect(await firstTitle.locator('strong').evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
    await expect(firstTitle).toContainText(latest.findings[0].conclusion.text);
    for (const card of await findings.first().locator('[data-check-work]').all()) {
      const id = await card.getAttribute('data-check-work');
      const node = document.evolution!.nodes.find(item => item.id === id)!;
      const atCheck = node.reports.filter(report => report.created_revision <= latest.created_revision).at(-1)!;
      await expect(card.locator('.task-evolution-status')).toHaveAttribute('data-status', atCheck.status);
      if (atCheck.remaining_questions.length) {
        await expect(card.locator('.task-evolution-status')).toContainText(`${atCheck.remaining_questions.length} 项待核对`);
      } else {
        await expect(card.locator('.task-evolution-status')).not.toContainText('项待核对');
      }
    }
    await page.keyboard.press('Space');
    await expect(firstTitle).toHaveAttribute('aria-expanded', 'false');
    await firstTitle.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`real-check-preview-${width}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  // Original A: a useful observation must place retained work/effort beside
  // the unresolved delivery, even when the model's verdict is overconfident.
  // These counts were independently checked from the retained 89 messages.
  if (!latest.focus && document.evolution!.nodes.some(node => node.id === 'evolution-b9276297c69643689743146660adc6fb')) {
    const first = findings.first();
    await first.locator('.task-check-title').click();
    const work = first.getByRole('region', { name: '相关工作与投入', exact: true });
    await expect(work.locator('[data-check-work]')).toHaveCount(4);
    await expect(first).toContainText(latest.findings[0].impact.text);
    await expect(first).toContainText('T2b 未启动');
    const counts = [4, 2, 2, 3];
    const nodes = document.evolution!.nodes.filter(node => node.kind !== 'goal');
    for (const [index, node] of nodes.entries()) {
      const row = work.locator(`[data-check-work="${node.id}"]`);
      await expect(row).toContainText(node.title);
      await expect(row.locator('.task-evolution-status')).toHaveAttribute('data-status', 'awaiting');
      await expect(row.locator('.task-evolution-status')).toHaveText(`待核验／决定 · ${[1, 1, 1, 2][index]} 项待核对`);
      await expect(row.locator('.task-check-work-rounds strong')).toHaveText(String(counts[index]));
      await expect(row.locator('.task-check-work-bar')).toHaveAttribute('aria-hidden', 'true');
      const ratio = await row.locator('.task-check-work-bar').evaluate(element =>
        element.firstElementChild!.getBoundingClientRect().width / element.getBoundingClientRect().width);
      expect(ratio).toBeCloseTo(counts[index] / 4, 2);
      await row.getByRole('button', { name: '查看当前脉络', exact: true }).focus();
      await page.keyboard.press('Enter');
      await expect(tabs.getByRole('tab', { name: '脉络', exact: true })).toHaveAttribute('aria-selected', 'true');
      const target = reader.locator(`[data-evolution-node="${node.id}"]`);
      await expect(target).toContainText(`涉及 ${counts[index]} 轮`);
      await expect(target).toHaveAttribute('aria-expanded', 'true');
      await expect(target).toBeInViewport();
      await tabs.getByRole('tab', { name: '概况', exact: true }).click();
      await expect(first.locator('.task-check-title')).toHaveAttribute('aria-expanded', 'true');
    }
    const cards = await work.locator('[data-check-work]').evaluateAll(elements => elements.map(element => {
      const { x, y } = element.getBoundingClientRect(); return { x, y };
    }));
    expect(cards[0].y).toBe(cards[1].y);
    expect(cards[0].x).toBe(cards[2].x);
    await work.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('real-work-delivery-comparison-1440.png') });
    await page.setViewportSize({ width: 438, height: 900 });
    await work.scrollIntoViewIfNeeded();
    expect(await work.locator('[data-check-work]').evaluateAll(elements =>
      elements.every(element => element.getBoundingClientRect().x === elements[0].getBoundingClientRect().x))).toBe(true);
    await page.screenshot({ path: info.outputPath('real-work-delivery-comparison-438.png') });
    // CJK closing punctuation can hang outside a text line but must remain
    // inside the actual clipping owner; do not equate ink overhang with loss.
    const geometry = await work.evaluate(element => {
      const clip = element.closest('.task-evolution-local-inner')!.getBoundingClientRect();
      return [...element.querySelectorAll('[data-check-work] strong')].flatMap(title => {
        const range = document.createRange(); range.selectNodeContents(title);
        return [...range.getClientRects()].map(rect => ({ left: rect.left, right: rect.right,
          visible: rect.left >= clip.left - 1 && rect.right <= clip.right + 1 }));
      });
    });
    expect(geometry.every(line => line.visible), JSON.stringify(geometry)).toBe(true);
    expect(await reader.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 960 });
    await first.locator('.task-check-title').click();
  }
  const finding = findings.last();
  await finding.locator('.task-check-title').click();
  await finding.getByRole('button', { name: '准备纠偏', exact: true }).click();
  await expect(finding.getByRole('button', { name: '带回主对话', exact: true })).toBeEnabled();
  await finding.getByRole('button', { name: '补充一句指示（可选）', exact: true }).click();
  await finding.getByRole('textbox', { name: '补充指示', exact: true }).fill('保留检查草稿，只补当前缺口');
  await finding.getByText('只调整这一处，保留原目标与有效成果', { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('real-check-action-1440.png') });
  const check = reader.getByRole('region', { name: '任务体检', exact: true });
  const documentReads = (latest.document_reads ?? []).filter(read => read.status === 'read');
  if (documentReads.length) {
    const documents = check.locator('details').filter({ has: page.locator(':scope > summary', { hasText: /^本次回读/ }) });
    await documents.locator(':scope > summary').click();
    for (const [index, read] of documentReads.entries()) {
      const openSource = documents.getByRole('button', { name: '查看本次原文', exact: true }).nth(index);
      const loaded = page.waitForResponse(response => response.url().endsWith('/source') && response.request().method() === 'POST');
      await openSource.click();
      const response = await loaded;
      expect(response.ok(), await response.text()).toBe(true);
      const captured = await response.json();
      expect(captured.key).toEqual(read.key);
      expect(captured.data.document_read).toEqual(read);
      const source = page.locator('.task-record-source-detail');
      await expect(source.getByRole('heading', { name: '来源证据', exact: true })).toBeFocused();
      await expect(source.getByRole('status')).toHaveText('检查时的文档 · 固定选材');
      await expect(source).toContainText(read.title);
      for (const segment of read.segments) {
        await expect(source).toContainText(`第 ${segment.first_line}–${segment.last_line} 行`);
      }
      expect(JSON.parse(sourceReads.at(-1)!)).toEqual(read.key);
      await page.screenshot({ path: info.outputPath(`real-document-source-${index}.png`) });
      await source.getByRole('button', { name: '返回概况', exact: true }).click();
      await expect(openSource).toBeFocused();
      await expect(finding.getByRole('textbox', { name: '补充指示', exact: true })).toHaveValue('保留检查草稿，只补当前缺口');
    }
  }
  await tabs.getByRole('tab', { name: '脉络', exact: true }).click();
  // Observe retained work before asking for a drift verdict. This is the real
  // saved interpretation, including stages without an inferred branch relation.
  const execution = projectTaskNoteExecution(adaptClutchStateToYunbaoRunSnapshot({
    run_id: run, status: 'idle', terminal_logs: [], messages,
  }), document);
  const observedWork: unknown[] = [];
  for (const node of document.evolution!.nodes.filter(item => item.kind !== 'goal')) {
    const rounds = execution.rounds.filter(round => round.nodeIds.includes(node.id));
    if (!rounds.length) continue;
    const heading = reader.locator(`[data-evolution-node="${node.id}"]`);
    if (await heading.getAttribute('aria-expanded') !== 'true') await heading.click();
    const detailsId = await heading.getAttribute('aria-controls');
    const details = page.locator(`[id="${detailsId}"]`);
    const associated = details.locator('.task-execution-associated');
    await expect(associated.locator('summary')).toHaveText(`查看这 ${rounds.length} 轮`);
    await associated.locator('summary').click();
    await expect(associated.locator('[data-execution-round]')).toHaveCount(rounds.length);
    expect(await associated.locator('[data-execution-round]').evaluateAll(elements =>
      elements.map(element => element.getAttribute('data-execution-round')))).toEqual(rounds.map(round => round.id));
    for (const round of [rounds[0], rounds.at(-1)!].filter((item, index, items) => items.indexOf(item) === index)) {
      const retained = associated.locator(`[data-execution-round="${round.id}"]`);
      await retained.locator('.task-execution-toggle').click();
      await expect(retained).toContainText(`第 ${round.position} 轮`);
      await expect(retained.locator('.task-execution-locate')).toHaveCount(Math.min(round.items.length, 20));
      const item = round.items.find(item => item.role === 'assistant');
      if (item?.source.key.kind === 'block') {
        const locate = retained.locator(`[data-execution-item="${item.id}"] .task-execution-locate`);
        await locate.click();
        const source = page.locator('.g2-chat-feed-host').locator(`[data-ordered-block="${item.source.key.block_id}"]`);
        await expect(source).toBeInViewport();
        expect((await source.innerText()).trim().length).toBeGreaterThan(0);
        await expect(page.getByTestId('chat-input')).toHaveValue('保留主对话原草稿');
        await page.locator('.g2-workspace-panel').getByRole('button', { name: /^(Expand|展开)$/ }).click();
        await expect(heading).toHaveAttribute('aria-expanded', 'true');
        await expect(associated).toHaveAttribute('open', '');
        await expect(retained.locator('.task-execution-toggle')).toHaveAttribute('aria-expanded', 'true');
      }
      await retained.locator('.task-execution-toggle').click();
    }
    await associated.locator('summary').scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`real-work-${observedWork.length + 1}.png`) });
    observedWork.push({ title: node.title, kind: node.kind, knownRounds: rounds.length,
      positions: rounds.map(round => round.position), status: node.reports.at(-1)!.status });
    await associated.locator('summary').click();
  }
  await info.attach('retained-work-observation', {
    body: JSON.stringify(observedWork, null, 2), contentType: 'application/json',
  });
  const pathNode = reader.locator(`[data-evolution-node="${currentId}"]`);
  if (await pathNode.getAttribute('aria-expanded') !== 'true') await pathNode.click();
  await expect(pathNode).toHaveAttribute('aria-expanded', 'true');
  await page.screenshot({ path: info.outputPath('real-path-1440.png') });
  await tabs.getByRole('tab', { name: '复盘', exact: true }).click();
  const review = page.getByRole('region', { name: '任务复盘', exact: true });
  const stage = review.locator(`[data-evolution-node="${currentId}"]`);
  if (await stage.getAttribute('aria-expanded') !== 'true') await stage.click();
  const retainedEvidence = document.evolution!.nodes.find(node => node.id === currentId)!.reports.at(-1)!.evidence_refs
    .map(ref => document.entries.find(entry => entry.id === ref.entry_id)!.evidence.find(item => item.id === ref.evidence_id)!);
  if (retainedEvidence.length > 2) {
    const result = review.getByRole('region', { name: '已记录结果', exact: true });
    const pending = review.getByRole('region', { name: '仍待核对', exact: true });
    const more = result.locator('details');
    await expect(result.locator(':scope > ul > li')).toHaveCount(2);
    await expect(more.locator('summary')).toHaveText(`还有 ${retainedEvidence.length - 2} 项结果`);
    await expect(more).not.toHaveAttribute('open', '');
    const pendingHeight = (await pending.boundingBox())?.height;
    const originalMore = await more.elementHandle();
    await more.locator('summary').press('Enter');
    for (const item of retainedEvidence.slice(2)) await expect(more.getByText(item.scope, { exact: true })).toBeVisible();
    if (pendingHeight !== undefined) expect((await pending.boundingBox())!.height).toBeCloseTo(pendingHeight, 0);
    await page.screenshot({ path: info.outputPath('real-review-results-expanded.png') });
    await more.locator('summary').press('Space');
    await expect(more).not.toHaveAttribute('open', '');
    await more.locator('summary').press('Enter');
    expect(await more.evaluate((element, original) => element === original, originalMore)).toBe(true);
    await more.locator('summary').click();
  }
  for (const title of ['准备纠偏', '更正这段记录', '整理为项目经验']) {
    await expect(review.getByRole('button', { name: new RegExp(`^${title}`) })).toBeVisible();
  }
  const correctPurpose = review.locator('.task-review-purpose[data-purpose="edit"]');
  const experiencePurpose = review.locator('.task-review-purpose[data-purpose="bookmark_add"]');
  const checkPurpose = review.locator('.task-review-purpose[data-purpose="account_tree"]');
  const reviewFinding = latest.findings.find(item => (item.target ?? latest.focus)?.node_id === currentId);
  if (reviewFinding && latest.focus) {
    const brief = review.getByRole('region', { name: '本段判断', exact: true });
    const basis = brief.locator('.task-review-check-basis');
    const comparison = basis.locator(`[data-check-comparison="${reviewFinding.id}"]`);
    await expect(comparison).toHaveCount(0);
    await basis.locator(':scope > summary').focus();
    await page.keyboard.press('Enter');
    for (const field of ['agreement', 'change', 'impact'] as const) {
      await expect(comparison).toContainText(reviewFinding[field].text);
    }
    await expect(comparison).toContainText('检查解释，待核对');
    const impactSource = reviewFinding.impact.sources[0];
    if (impactSource?.key.kind === 'message') {
      const impact = comparison.locator(':scope > section').filter({ has: page.getByRole('heading', { name: '对主交付的影响 · 检查解释，待核对', exact: true }) });
      await impact.locator('summary').click();
      const openSource = impact.getByRole('button', { name: '打开原来源', exact: true }).first();
      const readsBefore = sourceReads.length;
      await openSource.click();
      // The retained message is already loaded: the original ChatFeed locates
      // it directly instead of opening a second source reader or making a POST.
      await expect(page.locator(`[data-message-anchor="${impactSource.key.message_id}"]`)).toBeInViewport();
      expect(sourceReads).toHaveLength(readsBefore);
      await page.locator('.g2-workspace-panel').getByRole('button', { name: /^(Expand|展开)$/ }).click();
      await expect(basis).toHaveAttribute('open', '');
      await impact.locator('summary').click();
    }
    const focusedWork = comparison.locator(`[data-check-work="${latest.focus.node_id}"]`);
    // Original A retained exactly three turns for this work; not a priority score.
    if (latest.focus.node_id === 'evolution-0972c48193ed4c36b7d450bd48bdbccf') {
      await expect(focusedWork.locator('.task-check-work-rounds strong')).toHaveText('3');
    }
    await focusedWork.getByRole('button', { name: '查看当前脉络', exact: true }).click();
    await expect(tabs.getByRole('tab', { name: '脉络', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(reader.locator(`[data-evolution-node="${latest.focus.node_id}"]`)).toHaveAttribute('aria-expanded', 'true');
    await tabs.getByRole('tab', { name: '复盘', exact: true }).click();
    await expect(stage).toHaveAttribute('aria-expanded', 'true');
    // Switching views remounts the existing node details. The selected stage
    // survives; its optional evidence is opened again, not stored as task data.
    await expect(comparison).toHaveCount(0);
    await basis.locator(':scope > summary').click();
    await expect(basis).toHaveAttribute('open', '');
    for (const width of [1440, 438]) {
      await page.setViewportSize({ width, height: 960 });
      await comparison.scrollIntoViewIfNeeded();
      expect(await brief.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      await page.screenshot({ path: info.outputPath(`real-focused-comparison-${width}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 960 });
    await basis.locator(':scope > summary').focus();
    await page.keyboard.press('Space');
    await expect(comparison).not.toBeVisible();
    await expect(comparison).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(comparison).toBeVisible();
    await basis.locator(':scope > summary').click();
  }
  await correctPurpose.locator(':scope > button').click();
  await correctPurpose.getByRole('textbox', { name: '这段理解哪里不对？', exact: true }).fill('保留合法并行安排，不把仍待验证写成已经失败。');
  await experiencePurpose.locator(':scope > button').click();
  await expect(correctPurpose.locator(':scope > button')).toHaveAttribute('aria-expanded', 'false');
  await experiencePurpose.getByRole('button', { name: '补充一句意见（可选）', exact: true }).click();
  await experiencePurpose.getByRole('textbox', { name: '提炼意见', exact: true }).fill('只保留可复用的方法，不把这次判断当作验证结果。');
  await checkPurpose.locator(':scope > button').click();
  await expect(experiencePurpose.locator(':scope > button')).toHaveAttribute('aria-expanded', 'false');
  if (reviewFinding) await expect(checkPurpose.getByRole('button', { name: '带回主对话', exact: true })).toBeEnabled();
  await correctPurpose.locator(':scope > button').click();
  await expect(correctPurpose.getByRole('textbox', { name: '这段理解哪里不对？', exact: true })).toHaveValue('保留合法并行安排，不把仍待验证写成已经失败。');
  await experiencePurpose.locator(':scope > button').click();
  await expect(experiencePurpose.getByRole('textbox', { name: '提炼意见', exact: true })).toHaveValue('只保留可复用的方法，不把这次判断当作验证结果。');
  await experiencePurpose.locator(':scope > button').click();
  // Whole-task advice remains in its original owner, never silently assigned to a stage.
  if (!latest.focus && latest.findings.length && latest.findings.every(item => item.target?.node_id !== currentId)) {
    await expect(review.getByRole('heading', { name: '本段尚未分析', exact: true })).toHaveCount(0);
    const brief = review.getByRole('region', { name: '本段判断', exact: true });
    const summary = document.evolution!.nodes.find(node => node.id === currentId)!.reports.at(-1)!.summary.text;
    await expect(brief.locator(':scope > h4')).toHaveCount(0);
    await expect(brief).toContainText('尚未分析本段');
    await expect(brief).not.toContainText(summary);
    await expect(brief).not.toContainText('建议仍基于上次检查');
    await expect(brief.getByText('本次分析范围与依据', { exact: true })).toHaveCount(0);
    const basis = review.locator('.task-review-basis');
    await basis.locator(':scope > summary').click();
    await expect(basis.locator(':scope > .task-evolution-statement').getByText(summary, { exact: true })).toBeVisible();
    await basis.locator(':scope > summary').click();
    const openCheck = review.getByRole('button', { name: '查看已有任务检查', exact: true });
    await openCheck.focus();
    const body = page.locator('.task-record-view-body:visible');
    const reviewPosition = await body.evaluate(element => element.scrollTop);
    await page.keyboard.press('Enter');
    await expect(tabs.getByRole('tab', { name: '概况', exact: true })).toHaveAttribute('aria-selected', 'true');
    const taskCheck = reader.getByRole('region', { name: '任务体检', exact: true });
    await expect(taskCheck).toBeFocused();
    expect(await taskCheck.evaluate(element => {
      const owner = element.closest('.task-record-view-body')!;
      const offset = element.getBoundingClientRect().top - owner.getBoundingClientRect().top;
      return offset >= 0 && offset < 32;
    })).toBe(true);
    await expect(finding.getByRole('button', { name: '带回主对话', exact: true })).toBeEnabled();
    await expect(finding.getByRole('textbox', { name: '补充指示', exact: true })).toHaveValue('保留检查草稿，只补当前缺口');
    await tabs.getByRole('tab', { name: '复盘', exact: true }).click();
    await expect(stage).toHaveAttribute('aria-expanded', 'true');
    await expect(openCheck).toBeInViewport();
    await expect.poll(async () => Math.abs(await body.evaluate(element => element.scrollTop) - reviewPosition)).toBeLessThanOrEqual(1);
  }
  for (const width of [1440, 438]) {
    await page.setViewportSize({ width, height: 960 });
    await stage.scrollIntoViewIfNeeded();
    expect(await reader.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath(`real-review-${width}.png`) });
    const existingCheck = review.locator('.task-review-next').getByRole('button', { name: '查看已有任务检查', exact: true });
    if (await existingCheck.count()) {
      await existingCheck.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`real-existing-check-${width}.png`) });
    }
  }
  if (goalText.some(text => text.length > 100)) {
    const measurements: unknown[] = [];
    await tabs.getByRole('tab', { name: '概况', exact: true }).click();
    for (const setting of [{ font: 'S', theme: 'light' }, { font: 'XL', theme: 'dark' }]) {
      await page.setViewportSize({ width: 1440, height: 960 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await openSettings(host);
      await page.getByRole('tablist', { name: /Font Size|字体大小/ }).getByRole('tab', { name: setting.font, exact: true }).click();
      await page.getByTestId('settings-nav-appearance').click();
      await page.getByRole('tablist', { name: /Light\/Dark|明暗/ }).getByRole('tab', { name: setting.theme === 'light' ? /Light|浅色/ : /Dark|深色/ }).click();
      await closeSettings(host);
      for (const width of [1440, 438]) {
        await page.setViewportSize({ width, height: 960 });
        await hero.scrollIntoViewIfNeeded();
        const toggle = hero.getByRole('button', { name: /^展开完整目标/ });
        await expect(toggle).toBeVisible();
        expect(await hero.locator('h2').allTextContents()).toEqual(goalText);
        const collapsed = await hero.locator('h2').evaluateAll(elements => elements.map(element => {
          const style = getComputedStyle(element);
          return { height: element.clientHeight, size: style.fontSize, weight: style.fontWeight,
            lineHeight: parseFloat(style.lineHeight), family: style.fontFamily };
        }));
        for (const heading of collapsed) expect(heading.height).toBeLessThanOrEqual(heading.lineHeight * 2 + 1);
        expect(await reader.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
        await page.screenshot({ path: info.outputPath(`real-goals-${setting.theme}-${setting.font}-${width}.png`) });
        await toggle.click();
        for (const [index, heading] of (await hero.locator('h2').all()).entries()) {
          expect(await heading.evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
          await expect(heading).toHaveCSS('font-size', collapsed[index].size);
          await expect(heading).toHaveCSS('font-weight', collapsed[index].weight);
          await expect(heading).toHaveCSS('font-family', collapsed[index].family);
        }
        await hero.getByRole('button', { name: '收起目标全文', exact: true }).click();
        measurements.push({ ...setting, width, collapsed });
      }
    }
    await info.attach('goal-reading-geometry', { body: JSON.stringify(measurements, null, 2), contentType: 'application/json' });
    await page.setViewportSize({ width: 1440, height: 960 });
    await openSettings(host);
    await page.getByRole('tablist', { name: /Font Size|字体大小/ }).getByRole('tab', { name: 'M', exact: true }).click();
    await page.getByTestId('settings-nav-appearance').click();
    await page.getByRole('tablist', { name: /Light\/Dark|明暗/ }).getByRole('tab', { name: /Light|浅色/ }).click();
    await closeSettings(host);
  }
  if (reviewFinding) {
    await page.setViewportSize({ width: 1440, height: 960 });
    await tabs.getByRole('tab', { name: '复盘', exact: true }).click();
    if (await checkPurpose.locator(':scope > button').getAttribute('aria-expanded') !== 'true') await checkPurpose.locator(':scope > button').click();
    if (reviewFinding.id === latest.findings.at(-1)!.id) {
      await expect(checkPurpose.getByRole('textbox', { name: '补充指示', exact: true })).toHaveValue('保留检查草稿，只补当前缺口');
    } else {
      await checkPurpose.getByRole('button', { name: '补充一句指示（可选）', exact: true }).click();
    }
    await checkPurpose.getByRole('textbox', { name: '补充指示', exact: true }).fill('先看主干最新证据，保留合理并行工作。');
    await checkPurpose.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('real-correction-ready.png') });
    await checkPurpose.getByRole('button', { name: '带回主对话', exact: true }).click();
    const chip = page.locator('.g2-composer-attachment-list').getByRole('button', { name: '预览任务记录 · 纠偏依据', exact: true });
    await expect(chip).toHaveCount(1);
    await chip.click();
    const preview = page.getByRole('dialog');
    await expect(preview).toHaveCSS('opacity', '1');
    await expect(page.getByTestId('fullscreen-modal-overlay')).toHaveCSS('opacity', '1');
    await expect(preview).toContainText(reviewFinding.agreement.text);
    await expect(preview).toContainText(reviewFinding.conclusion.text);
    await expect(preview).toContainText(reviewFinding.next_step.text);
    await expect(preview).toContainText('先看主干最新证据，保留合理并行工作。');
    if ([reviewFinding.agreement, reviewFinding.conclusion, reviewFinding.change, reviewFinding.impact, reviewFinding.next_step]
      .some(statement => statement.sources.some(ref => Array.from(ref.excerpt).length > 240))) {
      await expect(preview).toContainText('来源仅附定位摘录，不是完整依据');
    }
    await page.screenshot({ path: info.outputPath('real-correction-attached.png') });
    await page.keyboard.press('Escape');
    await expect(preview).toHaveCount(0);
  }
  await expect(page.getByTestId('chat-input')).toHaveValue('保留主对话原草稿');
  expect(writes).toEqual([]); expect(sent).toEqual([]); expect(errors).toEqual([]);
  expect(JSON.stringify(document)).toBe(original);
  const persisted = (await (await sidecarFetch(`/api/yunbao/task-notes/${run}`)).json()).document;
  // Typed storage may add defaults, but may not change any retained field.
  expect(persisted).toMatchObject(document);
});

test('task records follow the latest mounted item and preserve paused reading', async ({ tauriPage: host, page }, info) => {
  test.setTimeout(90_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser', 'Actual App with isolated execution facts; no real model');
  await waitForSidecarHealth();
  await host.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(host, { browserMode: true });
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  const document = structuredClone(researchWritingDocument);
  const run = document.run_id;
  const writes: string[] = [], sent: unknown[] = [], errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const message = (index: number) => ({ id: `progress-${index}`, agent: '云宝', turnId: 'current-round',
    text: `核对事项 ${index}：保留已确认的结果，只补未完成的验证。` });
  let messages = [{ id: 'current-round', agent: 'User', text: '保留初稿并核对资料口径。' },
    ...Array.from({ length: 20 }, (_, index) => message(index + 1))];
  let state: Record<string, unknown> = { run_id: run, status: 'running', messages, terminal_logs: [],
    assistant_stream: { turn_id: 'current-round', execution_steps: 1, last_seq: 1, blocks: [] } };
  await page.route('**/api/preferences/language', route => route.fulfill({ json: { language: 'zh' } }));
  await page.route('**/api/runs/history*', route => route.fulfill({ json: { runs: [
    { run_id: run, workspace_id: workspace.id, title: '长期任务执行阅读', status: 'running', started_at: '2026-10-14' },
  ] } }));
  await page.route(`**/api/runs/${run}/runtime`, route => route.fulfill({ json: { run_id: run, runtime: 'clutch', runtime_ref: null } }));
  await page.route(`**/api/runs/${run}/state`, route => route.fulfill({ json: { run_id: run, state } }));
  await page.route('**/api/yunbao/task-notes/**', route => {
    if (route.request().method() !== 'GET') {
      writes.push(route.request().url()); return route.fulfill({ status: 405, json: { detail: 'Unexpected generation or save' } });
    }
    return route.fulfill({ json: { document, operation: null } });
  });
  let send!: (patch: Record<string, unknown>) => void;
  await page.routeWebSocket(`**/ws/runs/${run}*`, socket => {
    socket.onMessage(data => sent.push(JSON.parse(String(data))));
    send = patch => { state = { ...state, ...patch }; socket.send(JSON.stringify({ event: 'state_patch', data: { run_id: run, patch } })); };
    send(state);
  });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.reload();
  await page.getByTestId(`sidebar-session-${run}`).click();
  await expect.poll(() => Boolean(send)).toBe(true);
  await page.getByTestId('chat-input').fill('不要覆盖原草稿');
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  const reader = page.locator('[data-surface-contract="task-records-panel"]');
  await page.getByRole('tablist', { name: '任务记录视图' }).getByRole('tab', { name: '脉络', exact: true }).click();
  const execution = reader.getByRole('region', { name: '实时执行近况' });
  const current = execution.locator('[data-execution-current]');
  const follow = execution.locator('[data-execution-follow]');
  const body = reader.locator('..');
  const chat = page.locator('.g2-chat-feed-scroll');
  await expect(body).toHaveClass('task-record-view-body');
  await expect(current.locator('[data-execution-item]')).toHaveCount(0);
  await follow.click();
  await expect(current.locator('.task-execution-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(current.locator('[data-execution-item]')).toHaveCount(0);
  await current.locator('.task-execution-toggle').click();
  await expect(follow).toHaveAttribute('aria-pressed', 'false');
  await expect(current.locator('[data-execution-item]')).toHaveCount(20);
  await follow.click();
  const item = (index: number) => current.locator('[data-execution-item]').filter({ hasText: `核对事项 ${index}：` });
  const visibleInReader = async (target: number | Locator) => {
    const rowLocator = typeof target === 'number' ? item(target) : target;
    await expect(rowLocator).toHaveCount(1);
    await expect.poll(async () => {
      const row = await rowLocator.boundingBox(), viewport = await body.boundingBox();
      return Boolean(row && viewport && row.y >= viewport.y - 1 && row.y + row.height <= viewport.y + viewport.height + 1);
    }).toBe(true).catch(async error => {
      await page.screenshot({ path: info.outputPath('execution-follow-failed.png') });
      await info.attach('execution-scroll-geometry', { contentType: 'application/json', body: JSON.stringify(await rowLocator.evaluate(element => {
        const nodes = []; let current: Element | null = element;
        while (current) { const rect = current.getBoundingClientRect(); nodes.push({ className: current.className, top: rect.top, bottom: rect.bottom,
          height: current.clientHeight, scrollHeight: current.scrollHeight, scrollTop: current.scrollTop, overflow: getComputedStyle(current).overflow }); current = current.parentElement; }
        return nodes;
      })) });
      throw error;
    });
  };
  await visibleInReader(20);
  const chatTop = await chat.evaluate(element => element.scrollTop);
  messages = [...messages, message(21)]; send({ messages });
  await visibleInReader(21);
  await expect(current.locator('[data-execution-item]')).toHaveCount(20);
  expect(await chat.evaluate(element => element.scrollTop)).toBe(chatTop);
  await page.screenshot({ path: info.outputPath('execution-follow-current-1440.png') });
  await body.hover(); await page.mouse.wheel(0, -300);
  await expect(follow).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => body.evaluate(element => Math.round(element.scrollTop))).toBeLessThan(await body.evaluate(element => element.scrollHeight - element.clientHeight));
  // Finish the browser's wheel update before capturing the reading position.
  await page.waitForTimeout(200);
  const paused = await body.evaluate(element => element.scrollTop);
  const retained = await current.locator('[data-execution-item]').allTextContents();
  messages = [...messages, message(22)]; send({ messages });
  await expect(current.locator('.task-execution-copy')).toContainText('核对事项 22');
  expect(await current.locator('[data-execution-item]').allTextContents()).toEqual(retained);
  expect(await body.evaluate(element => element.scrollTop)).toBe(paused);
  await follow.click(); await visibleInReader(22);
  await page.setViewportSize({ width: 438, height: 900 });
  await follow.click(); // pause, then explicitly return at the new width
  await follow.click(); await visibleInReader(22);
  await page.screenshot({ path: info.outputPath('execution-follow-current-438.png') });
  await current.getByRole('button', { name: /查看本回合更早内容/ }).click();
  await expect(follow).toHaveAttribute('aria-pressed', 'false');
  await expect(item(1)).toHaveCount(1);
  await expect(item(22)).toHaveCount(1);
  await follow.click(); await visibleInReader(22);
  await expect(current.locator('[data-execution-item]')).toHaveCount(20);
  const tool = { id: 'source-check', tool: 'Read', kind: 'read', title: '核对材料引用', status: 'running' };
  send({ pending_tool_steps: [tool] });
  const toolRow = current.locator('[data-execution-item][data-role="tool"]').filter({ hasText: '核对材料引用' });
  await visibleInReader(toolRow);
  const toolElement = await toolRow.elementHandle();
  send({ pending_tool_steps: [{ ...tool, status: 'completed' }] });
  await expect(toolRow).toHaveAttribute('data-state', 'sealed');
  expect(await toolElement!.evaluate(element => element.isConnected)).toBe(true);
  await visibleInReader(toolRow);
  await expect(current.locator('[data-execution-item]')).toHaveCount(20);
  // A reading key pauses, too. Enriching the same tool must keep its DOM and reading position.
  await toolRow.locator('button').focus(); await page.keyboard.press('ArrowUp');
  await expect(follow).toHaveAttribute('aria-pressed', 'false');
  await page.waitForTimeout(200);
  const keyboardPaused = await body.evaluate(element => element.scrollTop);
  send({ pending_tool_steps: [{ ...tool, title: '核对材料引用 · 已保留出处', status: 'completed' }] });
  await expect(toolRow).toContainText('已保留出处');
  expect(await toolElement!.evaluate(element => element.isConnected)).toBe(true);
  expect(await body.evaluate(element => element.scrollTop)).toBe(keyboardPaused);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await follow.click(); await visibleInReader(toolRow);
  await follow.click();
  await item(20).scrollIntoViewIfNeeded();
  await expect(follow).toHaveAttribute('aria-pressed', 'false');
  const readingElement = await item(20).elementHandle();
  const readingTop = await item(20).evaluate(element => element.getBoundingClientRect().top);
  send({ messages: [...messages, { id: 'next-round', agent: 'User', text: '下一轮只补资料出处。' }],
    pending_tool_steps: [], assistant_stream: { turn_id: 'next-round', execution_steps: 1, last_seq: 1, blocks: [] } });
  await expect(execution).toContainText('已记录 2 轮');
  await expect(current.locator('[data-execution-round]')).toHaveAttribute('data-execution-round', 'current-round');
  await expect(current.locator('.task-execution-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(current.locator('.task-execution-round-meta')).toContainText('第 1 轮');
  await expect(execution.locator('.task-execution-follow')).toContainText('有新一轮');
  expect(await readingElement!.evaluate(element => element.isConnected)).toBe(true);
  expect(Math.abs(await item(20).evaluate(element => element.getBoundingClientRect().top) - readingTop)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath('execution-paused-new-round-438.png') });
  messages = [...messages, { id: 'next-round', agent: 'User', text: '下一轮只补资料出处。' },
    { id: 'next-answer', agent: '云宝', turnId: 'next-round', text: '出处已整理，仍需确认。' }];
  send({ messages, status: 'idle', assistant_stream: null });
  await expect(current.locator('[data-execution-round]')).toHaveAttribute('data-execution-round', 'current-round');
  await follow.click();
  await expect(follow).toHaveAttribute('aria-pressed', 'true');
  await expect(current.locator('[data-execution-round]')).toHaveAttribute('data-execution-round', 'next-round');
  await expect(current.locator('.task-execution-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(current.locator('[data-execution-item]')).toHaveCount(0);
  await expect(current.locator('.task-execution-toggle')).toBeInViewport();
  await current.locator('.task-execution-toggle').click();
  const readingPosition = await body.evaluate(element => element.scrollTop);
  await page.getByRole('button', { name: /^(Close tab|关闭标签页)$/ }).click();
  await expect(reader).not.toBeVisible();
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  await expect(page.getByRole('tablist', { name: '任务记录视图' }).getByRole('tab', { name: '脉络', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(current.locator('.task-execution-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(follow).toHaveAttribute('aria-pressed', 'false');
  expect(Math.abs(await body.evaluate(element => element.scrollTop) - readingPosition)).toBeLessThanOrEqual(1);
  await expect(page.getByTestId('chat-input')).toHaveValue('不要覆盖原草稿');
  expect(writes).toEqual([]);
  expect(sent.filter((value: any) => typeof value.text === 'string')).toEqual([]);
  expect(errors).toEqual([]);
});

test('task records overview follows a sourced branch into the same path and review', async ({ tauriPage: host, page }, info) => {
  test.setTimeout(90_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser', 'Actual App with isolated anonymous record; no real model');
  await waitForSidecarHealth();
  await host.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(host, { browserMode: true });
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  const document = structuredClone(researchWritingDocument);
  const branch = document.evolution!.nodes.find(node => node.id === 'data')!;
  for (const [id, title] of [['interview', '补访负责人，核对决策重点'], ['source', '回查新增材料的出处']]) {
    document.evolution!.nodes.push({ ...structuredClone(branch), id, title,
      reports: branch.reports.map(report => ({ ...structuredClone(report), created_revision: 1, return_to_node_id: null })) });
  }
  const run = document.run_id;
  const fact = (text: string) => ({ text, basis: 'source' as const, sources: [{
    key: { kind: 'message' as const, run_id: run, message_id: 'source-request' }, excerpt: '新增材料仅作补充，未经核实的数字不要合并。',
  }] });
  document.checks = [{ request_id: 'branch-check', created_revision: 2, source_range: document.source_range!,
    range: null, entry_ids: null, focus: null, unknowns: [], findings: [{ id: 'scope-gap',
      conclusion: fact('数据口径仍待确认'), agreement: fact('保留出处'), change: fact('已保留差异说明'),
      impact: fact('未核实数字不能排名'), next_step: { ...fact('只核对追加材料的统计周期'), kind: 'execute' },
      target: { node_id: 'data', report_revision: 2 }, requirement_refs: [] }] }];
  const original = structuredClone(document);
  const writes: string[] = [], sent: unknown[] = [], errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/preferences/language', route => route.fulfill({ json: { language: 'zh' } }));
  await page.route('**/api/runs/history*', route => route.fulfill({ json: { runs: [
    { run_id: run, workspace_id: workspace.id, title: '方案比较与简报', status: 'idle', started_at: '2026-10-08' },
  ] } }));
  await page.route(`**/api/runs/${run}/runtime`, route => route.fulfill({ json: { run_id: run, runtime: 'clutch', runtime_ref: null } }));
  await page.route(`**/api/runs/${run}/state*`, route => route.fulfill({ json: { run_id: run, state: {
    run_id: run, status: 'idle', terminal_logs: [], messages: [
      { id: 'brief', agent: 'User', text: '比较方案，保留出处。' },
      { id: 'source-request', agent: 'User', text: '新增材料仅作补充，未经核实的数字不要合并。' },
    ],
  } } }));
  await page.route('**/api/yunbao/task-notes/**', route => {
    if (route.request().method() !== 'GET') {
      writes.push(route.request().url()); return route.fulfill({ status: 405, json: { detail: 'Unexpected generation or save' } });
    }
    return route.fulfill({ json: { document, operation: null } });
  });
  await page.routeWebSocket('**/ws/runs/**', socket => socket.onMessage(data => sent.push(JSON.parse(String(data)))));
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.reload();
  await page.getByTestId(`sidebar-session-${run}`).click();
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id', run);
  await page.getByTestId('chat-input').fill('保留原对话草稿');
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  const reader = page.locator('[data-surface-contract="task-records-panel"]');
  const tabs = page.getByRole('tablist', { name: '任务记录视图' });
  const direction = page.getByRole('region', { name: '方向变化', exact: true });
  const next = page.getByRole('region', { name: '建议下一步', exact: true });
  await expect(direction).toContainText('核对追加材料的数据口径');
  await expect(direction).toContainText('分出自改为面向负责人的两页简报');
  await expect(direction).toContainText('回到「简报初稿已整理，等待确认」');
  await expect(direction).not.toContainText('回归不代表支线已验收');
  await expect(direction).toContainText('待核验／决定');
  await page.locator('.g2-workspace-panel').getByRole('button', { name: /^(Expand|展开)$/ }).click();
  const hero = reader.locator('.task-overview-hero');
  await expect(hero.getByRole('button', { name: /^展开完整目标/ })).toHaveCount(0);
  const shortGoal = hero.locator('h2');
  expect(await shortGoal.evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
  const overviewMap = reader.locator('.task-evolution-overview-scroll');
  await overviewMap.scrollIntoViewIfNeeded();
  const fullPath = reader.getByRole('button', { name: '另 1 处记录 · 查看完整脉络', exact: true });
  await expect(fullPath).toBeVisible();
  await expect(overviewMap.locator('[data-evolution-node="data"]')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('overview-topology-default-1440.png') });
  await fullPath.click();
  await expect(tabs.getByRole('tab', { name: '脉络', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(reader.locator('[data-evolution-node="data"]')).toHaveAttribute('aria-expanded', 'true');
  await tabs.getByRole('tab', { name: '概况', exact: true }).click();
  // Clicking a node on the concise overview progress strip jumps straight into direction without duplicating a preview card.
  await expect(reader.locator('.task-map-focus, .task-map-tracks')).toHaveCount(0);
  await overviewMap.locator('[data-evolution-node="source"]').click();
  await expect(tabs.getByRole('tab', { name: '脉络', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(reader.locator('[data-evolution-node="source"]')).toHaveAttribute('aria-expanded', 'true');
  await tabs.getByRole('tab', { name: '概况', exact: true }).click();
  await reader.getByRole('button', { name: '另 1 处记录 · 查看完整脉络', exact: true }).click();
  await expect(tabs.getByRole('tab', { name: '脉络', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(reader.locator('[data-evolution-node="data"]')).toHaveAttribute('aria-expanded', 'true');
  await tabs.getByRole('tab', { name: '概况', exact: true }).click();
  const verifyTopology = async () => {
    const map = reader.locator('.task-evolution-map');
    await expect(map.locator('path[data-mainline-from="goal"][data-mainline-to="draft"]')).toHaveCount(1);
    await expect(map.locator('path[data-mainline-to="audience"], path[data-evolution-split="audience"]')).toHaveCount(0);
    if (await tabs.getByRole('tab', { name: '概况', exact: true }).getAttribute('aria-selected') === 'true') {
      await expect(map.locator('.task-evolution-local')).toHaveCount(0);
      const connector = map.locator('path[data-evolution-pending="audience"]');
      await expect(connector).toHaveCount(1);
      const geometry = await map.evaluate(root => {
        const pending = root.querySelector<SVGPathElement>('path[data-evolution-pending="audience"]')!;
        const main = root.querySelector<SVGPathElement>('path[data-mainline-to="draft"]')!;
        const start = pending.getPointAtLength(0), end = pending.getPointAtLength(pending.getTotalLength());
        const box = root.getBoundingClientRect();
        const point = root.querySelector('[data-evolution-node="audience"] .task-evolution-mark')!.getBoundingClientRect();
        return { startX: start.x, startY: start.y, endX: end.x, endY: end.y,
          mainY: main.getPointAtLength(0).y, nodeX: point.left + point.width / 2 - box.left,
          nodeY: point.top + point.height / 2 - box.top, dash: getComputedStyle(pending).strokeDasharray };
      });
      expect(geometry.dash).not.toBe('none');
      expect(geometry.startY).toBeCloseTo(geometry.mainY, 1);
      expect(geometry.startX).toBeLessThan(geometry.endX);
      expect(geometry.endX).toBeCloseTo(geometry.nodeX, 1);
      expect(geometry.endY).toBeCloseTo(geometry.nodeY, 1);
      for (const id of ['data', 'source']) {
        await expect(map.locator(`path[data-evolution-split="${id}"]`)).toHaveAttribute('data-origin-node', 'audience');
      }
      await expect(map.locator('path[data-evolution-split]')).toHaveCount(2);
      return;
    } else {
      await expect(map.locator('path[data-evolution-pending]')).toHaveCount(0);
      await expect(reader.locator('.task-evolution-overview-scroll, .task-overview-hero, .task-overview-blockers')).toHaveCount(0);
      await expect(reader.locator('.task-evolution-local.is-open')).toHaveCount(1);
    }
    for (const id of ['data', 'interview', 'source']) {
      await expect(map.locator(`path[data-evolution-split="${id}"]`)).toHaveAttribute('data-origin-node', 'audience');
      await expect(map.locator(`[data-evolution-node="${id}"]`)).toBeVisible();
    }
    const branchBoxes = await map.locator('[data-evolution-node="data"], [data-evolution-node="interview"], [data-evolution-node="source"]').evaluateAll(nodes =>
      nodes.map(node => {
        const rect = node.getBoundingClientRect();
        return { top: Math.round(rect.top), bottom: Math.round(rect.bottom) };
      }).sort((a, b) => a.top - b.top),
    );
    expect(new Set(branchBoxes.map(box => box.top)).size).toBe(3);
    for (let i = 1; i < branchBoxes.length; i += 1) {
      expect(branchBoxes[i].top).toBeGreaterThanOrEqual(branchBoxes[i - 1].bottom - 1);
    }
  };
  for (const width of [1440, 640, 438]) {
    await page.setViewportSize({ width, height: 960 });
    await overviewMap.scrollIntoViewIfNeeded();
    await verifyTopology();
    if (width === 438) {
      const last = overviewMap.locator('[data-evolution-node="draft"]');
      await last.focus();
      await expect(last).toBeFocused();
      await expect(overviewMap.locator('[data-evolution-node="draft"]')).toBeInViewport();
    }
    await page.screenshot({ path: info.outputPath(`overview-topology-${width}.png`) });
    await direction.scrollIntoViewIfNeeded();
    const geometry = await reader.evaluate(element => ({ client: element.clientWidth, scroll: element.scrollWidth }));
    expect(geometry.scroll).toBeLessThanOrEqual(geometry.client + 1);
    await page.screenshot({ path: info.outputPath(`overview-branch-${width}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await direction.getByRole('button', { name: '去处理', exact: true }).first().click();
  await expect(tabs.getByRole('tab', { name: '复盘', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(reader.locator('[data-evolution-node="data"]')).toHaveAttribute('aria-expanded', 'true');
  await reader.getByRole('button', { name: '查看脉络位置', exact: true }).click();
  await expect(tabs.getByRole('tab', { name: '脉络', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(reader.locator('[data-evolution-node="data"]')).toHaveAttribute('aria-expanded', 'true');
  for (const width of [1440, 640, 438]) {
    await page.setViewportSize({ width, height: 960 });
    await verifyTopology();
    await expect(reader.locator('path[data-evolution-return="data"]')).toHaveAttribute('data-return-target', 'draft');
    await reader.locator('[data-evolution-node="audience"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`direction-topology-${width}.png`) });
  }
  // The locator must use the same relationship semantics as the graph. A legacy
  // change is readable, but its unknown relationship is not mainline progress.
  await reader.getByRole('button', { name: '定位阶段', exact: true }).click();
  const locator = reader.locator('.task-evolution-locator');
  const search = locator.getByRole('searchbox', { name: '查找阶段或支线' });
  await expect(search).toBeFocused();
  await expect(locator.locator('[data-stage-result="audience"] .task-record-meta').last())
    .toHaveText('关键变化 · 与主线的关系待确认');
  await search.fill('补访负责人');
  await expect(locator.locator('[data-stage-result="interview"] .task-record-meta').last()).toHaveText('工作支线');
  await search.press('Enter');
  await expect(reader.locator('[data-evolution-node="interview"]')).toHaveAttribute('aria-expanded', 'true');
  await expect(reader.locator('[data-evolution-node="interview"]')).toBeFocused();
  await reader.getByRole('button', { name: '返回刚才', exact: true }).click();
  await expect(reader.locator('[data-evolution-node="data"]')).toHaveAttribute('aria-expanded', 'true');
  await page.setViewportSize({ width: 1440, height: 960 });
  await tabs.getByRole('tab', { name: '概况', exact: true }).click();
  await expect(next).toContainText('只核对追加材料的统计周期');
  await next.getByRole('button', { name: '查看建议与依据', exact: true }).click();
  await expect(tabs.getByRole('tab', { name: '复盘', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(reader.locator('[data-evolution-node="data"]')).toHaveAttribute('aria-expanded', 'true');
  for (const title of ['准备纠偏', '更正这段记录', '整理为项目经验']) {
    await expect(reader.getByRole('button', { name: new RegExp(`^${title}`) })).toBeVisible();
  }
  await page.screenshot({ path: info.outputPath('branch-review-1440.png') });
  // A whole-task check may supply a local comparison only through its explicit
  // finding target. It is not limited to reports created by a focused request.
  const basis = reader.locator('.task-review-check-basis');
  await basis.locator(':scope > summary').click();
  const comparison = basis.locator('[data-check-comparison="scope-gap"]');
  await expect(comparison).toContainText('保留出处');
  await expect(comparison).toContainText('已保留差异说明');
  await expect(comparison).toContainText('未核实数字不能排名');
  await expect(comparison).toContainText('检查解释，待核对');
  await basis.locator(':scope > summary').click();
  await expect(page.getByTestId('chat-input')).toHaveValue('保留原对话草稿');
  expect(document).toEqual(original);
  expect(writes).toEqual([]);
  expect(sent.filter((message: any) => typeof message.text === 'string')).toEqual([]);
  expect(errors).toEqual([]);
  await info.attach('overview-branch-actions', { body: JSON.stringify({ writes, sent, errors }), contentType: 'application/json' });
});

test('task records review starts directly from a recent stage without a pending branch', async ({ tauriPage: host, page }, info) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(15_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser', 'Actual App with isolated anonymous record; no real model');
  await waitForSidecarHealth();
  await host.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(host, { browserMode: true });
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  const document = structuredClone(researchWritingDocument);
  document.evolution!.nodes = document.evolution!.nodes.filter(node => node.kind !== 'branch');
  const run = document.run_id;
  const writes: string[] = [], sent: unknown[] = [], errors: string[] = [];
  let holdRead = false;
  let releaseRead: (() => void) | undefined;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/preferences/language', route => route.fulfill({ json: { language: 'zh' } }));
  await page.route('**/api/runs/history*', route => route.fulfill({ json: { runs: [
    { run_id: run, workspace_id: workspace.id, title: '方案比较与简报', status: 'idle', started_at: '2026-10-08' },
    { run_id: 'reading-other-task', workspace_id: workspace.id, title: '另一项写作任务', status: 'idle', started_at: '2026-10-08' },
  ] } }));
  await page.route('**/api/runs/reading-other-task/runtime', route => route.fulfill({ json: { run_id: 'reading-other-task', runtime: 'clutch', runtime_ref: null } }));
  await page.route('**/api/runs/reading-other-task/state*', route => route.fulfill({ json: { run_id: 'reading-other-task', state: {
    run_id: 'reading-other-task', status: 'idle', messages: [{ id: 'other', agent: 'User', text: '这是一项独立的写作任务。' }], terminal_logs: [],
  } } }));
  await page.route(`**/api/runs/${run}/runtime`, route => route.fulfill({ json: { run_id: run, runtime: 'clutch', runtime_ref: null } }));
  await page.route(`**/api/runs/${run}/state*`, route => route.fulfill({ json: { run_id: run, state: {
    run_id: run, status: 'idle', terminal_logs: [], messages: [{ id: 'brief', agent: 'User', text: '比较方案，保留出处。' },
      { id: 'draft', agent: '云宝', text: '[阅读简报](outputs/decision-brief.md)' }],
  } } }));
  await page.route('**/api/workspace/file/resolve?*', route => route.fulfill({ json: {
    ok: true, path: 'outputs/decision-brief.md', workspace_path: workspace.workspace_path,
  } }));
  await page.route('**/api/workspace/file?*', route => route.fulfill({ json: { content: '# 决策简报\n\n初稿仍待确认。' } }));
  await page.route('**/api/yunbao/task-notes/**', route => {
    if (route.request().method() !== 'GET') {
      writes.push(route.request().url()); return route.fulfill({ status: 405, json: { detail: 'Unexpected generation or save' } });
    }
    if (holdRead && new URL(route.request().url()).pathname.endsWith(`/${run}`)) {
      return new Promise<void>(resolve => { releaseRead = resolve; })
        .then(() => route.fulfill({ json: { document, operation: null } }));
    }
    return route.fulfill({ json: { document, operation: null } });
  });
  await page.routeWebSocket('**/ws/runs/**', socket => socket.onMessage(data => sent.push(JSON.parse(String(data)))));
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.reload();
  await page.getByTestId(`sidebar-session-${run}`).click();
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id', run);
  await page.getByTestId('chat-input').fill('保留原对话草稿');
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  const reader = page.locator('[data-surface-contract="task-records-panel"]');
  const tabs = page.getByRole('tablist', { name: '任务记录视图' });
  await tabs.getByRole('tab', { name: '复盘', exact: true }).click();
  const review = page.getByRole('region', { name: '任务复盘', exact: true });
  const stage = review.locator('[data-evolution-node="draft"]');
  await expect(review.getByRole('heading', { name: '想回看哪一段？' })).toBeVisible();
  await expect(review.locator('[data-evolution-node]')).toHaveCount(2);
  await expect(stage).toHaveAttribute('aria-expanded', 'false');
  await expect(review.locator('textarea')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('review-start-1440.png') });
  await stage.focus(); await page.keyboard.press('Enter');
  await expect(stage).toHaveAttribute('aria-expanded', 'true');
  for (const title of ['准备纠偏', '更正这段记录', '整理为项目经验']) {
    await expect(review.getByRole('button', { name: new RegExp(`^${title}`) })).toBeVisible();
  }
  await review.getByRole('button', { name: /^更正这段记录/ }).click();
  const correction = review.getByLabel('这段理解哪里不对？');
  await correction.fill('已形成初稿，但数据口径仍待确认。');
  const originalInput = await correction.elementHandle();
  await stage.click(); await expect(stage).toHaveAttribute('aria-expanded', 'false');
  await stage.click(); await expect(correction).toHaveValue('已形成初稿，但数据口径仍待确认。');
  await review.locator('[data-evolution-node="audience"]').click();
  await stage.click(); await expect(correction).toHaveValue('已形成初稿，但数据口径仍待确认。');
  expect(await originalInput!.evaluate(element => element.isConnected)).toBe(true);
  await tabs.getByRole('tab', { name: '概况', exact: true }).click();
  await tabs.getByRole('tab', { name: '复盘', exact: true }).click();
  // View changes currently restore the chosen stage but collapse its purpose.
  // Reopen the existing form to check that the unsaved input, not just selection, survives.
  await review.getByRole('button', { name: /^更正这段记录/ }).click();
  await expect(correction).toHaveValue('已形成初稿，但数据口径仍待确认。');
  const readingBody = reader.locator('..');
  for (const leave of ['close', 'hide', 'sidechat', 'file']) {
    await correction.scrollIntoViewIfNeeded();
    const top = await readingBody.evaluate(element => element.scrollTop);
    if (leave === 'close') await page.getByRole('button', { name: /^(Close tab|关闭标签页)$/ }).click();
    else if (leave === 'hide') await page.locator('[data-panel-hide]').click();
    else if (leave === 'sidechat') {
      await page.locator('.g2-workspace-panel-tab-tail button[aria-haspopup="menu"]').click();
      await page.getByRole('menuitem', { name: /^(Side chat|侧聊)$/ }).click();
      await expect(page.locator('[data-surface-contract="side-chat"]')).toBeVisible();
    } else {
      await page.getByRole('button', { name: '阅读简报', exact: true }).click();
      await expect(page.locator('.g2-workspace-panel')).toContainText('初稿仍待确认。');
    }
    await expect(reader).not.toBeVisible();
    await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
    await expect(tabs.getByRole('tab', { name: '复盘', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(stage).toHaveAttribute('aria-expanded', 'true');
    await expect(correction).toBeVisible();
    await expect(correction).toHaveValue('已形成初稿，但数据口径仍待确认。');
    expect(Math.abs(await readingBody.evaluate(element => element.scrollTop) - top)).toBeLessThanOrEqual(1);
  }
  // Browsing another conversation does not evict the one retained record reader.
  await page.getByTestId('sidebar-session-reading-other-task').click();
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id', 'reading-other-task');
  await expect(reader).not.toBeVisible();
  await expect(page.getByTestId('chat-input')).toHaveValue('');
  await page.getByTestId(`sidebar-session-${run}`).click();
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id', run);
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  await expect(tabs.getByRole('tab', { name: '复盘', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(correction).toHaveValue('已形成初稿，但数据口径仍待确认。');
  await expect(page.getByTestId('chat-input')).toHaveValue('保留原对话草稿');
  await page.screenshot({ path: info.outputPath('review-return-1440.png') });
  await review.getByRole('button', { name: /^更正这段记录/ }).click();
  for (const width of [980, 640, 438]) {
    await page.setViewportSize({ width, height: 960 });
    await expect(stage).toBeVisible();
    const geometry = await reader.evaluate(element => ({ client: element.clientWidth, scroll: element.scrollWidth }));
    expect(geometry.scroll).toBeLessThanOrEqual(geometry.client + 1);
  }
  await review.getByRole('button', { name: /^更正这段记录/ }).click();
  await expect.poll(() => review.evaluate(element => element.getAnimations({ subtree: true })
    .filter(animation => animation.playState === 'running' && animation.effect?.getComputedTiming().iterations !== Infinity).length)).toBe(0);
  await expect(reader.getByRole('button', { name: '更新记录', exact: true })).toBeEnabled();
  await correction.scrollIntoViewIfNeeded();
  const narrowPosition = await readingBody.evaluate(element => element.scrollTop);
  const narrowInputTop = (await correction.boundingBox())!.y;
  await page.getByRole('button', { name: /^(Close tab|关闭标签页)$/ }).click();
  holdRead = true;
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  await expect.poll(() => Boolean(releaseRead)).toBe(true);
  const loadingInputTop = (await correction.boundingBox())!.y;
  holdRead = false;
  releaseRead!();
  await expect(reader.getByRole('button', { name: '更新记录', exact: true })).toBeEnabled();
  await expect(correction).toBeVisible();
  await expect(correction).toHaveValue('已形成初稿，但数据口径仍待确认。');
  expect(Math.abs(loadingInputTop - narrowInputTop)).toBeLessThanOrEqual(1);
  expect(Math.abs(await readingBody.evaluate(element => element.scrollTop) - narrowPosition)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath('review-return-438.png') });
  await review.getByRole('button', { name: /^更正这段记录/ }).click();
  await page.screenshot({ path: info.outputPath('review-selected-438.png') });
  await stage.click();
  await expect(stage).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(() => review.evaluate(element => element.getAnimations({ subtree: true })
    .filter(animation => animation.playState === 'running' && animation.effect?.getComputedTiming().iterations !== Infinity).length)).toBe(0);
  await stage.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('review-start-438.png') });
  // An explicit refresh adds concerns without auto-selecting them or expanding a report wall.
  for (let index = 0; index < 24; index++) document.evolution!.nodes.push({
    ...structuredClone(researchWritingDocument.evolution!.nodes.find(node => node.id === 'data')!),
    id: `pending-${index}`, title: `待核对资料 ${index + 1}`,
  });
  document.revision++;
  await reader.getByRole('button', { name: '刷新已保存记录', exact: true }).click();
  await expect(review.locator('[data-evolution-node]')).toHaveCount(3);
  await expect(review.locator('[data-evolution-node][aria-expanded="true"]')).toHaveCount(0);
  const more = review.getByRole('button', { name: '展开后续阶段／支线', exact: true });
  await more.click(); await expect(review.locator('[data-evolution-node]')).toHaveCount(23);
  await more.click(); await expect(review.locator('[data-evolution-node]')).toHaveCount(26);
  await expect(more).toHaveCount(0);
  await stage.click();
  await review.getByRole('button', { name: /^更正这段记录/ }).click();
  await expect(correction).toHaveValue('已形成初稿，但数据口径仍待确认。');
  await page.getByRole('button', { name: '会话材料', exact: true }).click();
  await expect(page.getByRole('button', { name: '会话材料', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: /^(Close tab|关闭标签页)$/ }).click();
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  await expect(tabs.getByRole('tab', { name: '概况', exact: true })).toHaveAttribute('aria-selected', 'true');
  await tabs.getByRole('tab', { name: '复盘', exact: true }).click();
  await expect(stage).toHaveAttribute('aria-expanded', 'true');
  await review.getByRole('button', { name: /^更正这段记录/ }).click();
  await expect(correction).toHaveValue('已形成初稿，但数据口径仍待确认。');
  expect(writes).toEqual([]);
  expect(sent.filter((message: any) => typeof message.text === 'string')).toEqual([]);
  expect(errors).toEqual([]);
  await expect(page.getByTestId('chat-input')).toHaveValue('保留原对话草稿');
  await info.attach('review-entry-actions', { body: JSON.stringify({ writes, sent, errors }), contentType: 'application/json' });
});

test('task records review separates results from unresolved questions without losing their states', async ({ tauriPage: host, page }, info) => {
  test.setTimeout(120_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser', 'Actual App with authored reading cases, no model or formal data');
  await waitForSidecarHealth();
  await host.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(host, { browserMode: true });
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  const document = structuredClone(researchWritingDocument);
  const run = document.run_id;
  const node = document.evolution!.nodes.find(item => item.id === 'draft')!;
  node.reports[0].summary.text = '第三个方案的数据口径与建议顺序仍未得到确认，用户追问表明这些点仍需核对，不能据此判定初稿已做错，也不能把初稿报告当作满足验收。';
  node.reports[0].remaining_questions.push({ ...node.reports[0].remaining_questions[0], text: '新增资料尚未说明统计周期，不能默认为同一口径。' });
  document.entries[0].evidence[1].kind = 'human_check';
  document.entries[0].evidence[1].outcome = 'failed';
  const writes: string[] = [], errors: string[] = [], sent: unknown[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/preferences/language', route => route.fulfill({ json: { language: 'zh' } }));
  await page.route('**/api/runs/history*', route => route.fulfill({ json: { runs: [
    { run_id: run, workspace_id: workspace.id, title: '方案比较与简报', status: 'idle', started_at: '2026-10-08' },
  ] } }));
  await page.route(`**/api/runs/${run}/runtime`, route => route.fulfill({ json: { run_id: run, runtime: 'clutch', runtime_ref: null } }));
  await page.route(`**/api/runs/${run}/state`, route => route.fulfill({ json: { run_id: run, state: {
    run_id: run, status: 'idle', terminal_logs: [], messages: [{ id: 'brief', agent: 'User', text: '比较方案，保留出处。' }],
  } } }));
  await page.route('**/api/yunbao/task-notes/**', route => {
    if (route.request().method() !== 'GET') {
      writes.push(route.request().url()); return route.fulfill({ status: 405, json: { detail: 'Unexpected write' } });
    }
    return route.fulfill({ json: { document, operation: null } });
  });
  await page.routeWebSocket('**/ws/runs/**', socket => socket.onMessage(data => sent.push(JSON.parse(String(data)))));
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.reload();
  await page.getByTestId(`sidebar-session-${run}`).click();
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id', run);
  await page.getByTestId('chat-input').fill('保留原对话草稿');
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  await page.locator('.g2-workspace-panel').getByRole('button', { name: /^(Expand|展开)$/ }).click();
  const reader = page.locator('[data-surface-contract="task-records-panel"]');
  await page.getByRole('tablist', { name: '任务记录视图' }).getByRole('tab', { name: '复盘', exact: true }).click();
  const review = page.getByRole('region', { name: '任务复盘', exact: true });
  await review.locator('[data-evolution-node="draft"]').click();
  const brief = review.getByRole('region', { name: '本段判断', exact: true });
  const result = brief.getByRole('region', { name: '已记录结果', exact: true });
  const pending = brief.getByRole('region', { name: '仍待核对', exact: true });
  await expect(result).toContainText('据助手回复，尚待核实');
  await expect(result).toContainText('人工核验 · 失败');
  await expect(pending).toContainText('3 项');
  await expect(pending.getByText('建议顺序是否符合负责人的决策重点？', { exact: true })).toBeVisible();
  await expect(pending.getByText('追加材料的数据口径尚未核实。', { exact: true })).toBeVisible();
  const more = pending.locator('summary');
  await more.focus(); await page.keyboard.press('Enter');
  await expect(pending.getByText('新增资料尚未说明统计周期，不能默认为同一口径。', { exact: true })).toBeVisible();
  await page.keyboard.press('Enter');
  const observations: unknown[] = [];
  for (const font of ['S', 'XL']) for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openSettings(host);
    await page.getByRole('tablist', { name: /Font Size|字体大小/ }).getByRole('tab', { name: font, exact: true }).click();
    await page.getByTestId('settings-nav-appearance').click();
    await page.getByRole('tablist', { name: /Light\/Dark|明暗/ }).getByRole('tab', { name: theme === 'light' ? /Light|浅色/ : /Dark|深色/ }).click();
    await closeSettings(host);
    for (const available of [360, 520, 760, 1120]) {
      // Change the real host, not the component's CSS. Account for the sidebar and reader gutters.
      let width = available + (available > 520 ? 340 : 60);
      for (let pass = 0; pass < 4; pass++) {
        await page.setViewportSize({ width, height: 960 });
        const actual = (await reader.boundingBox())!.width;
        if (Math.abs(actual - available) <= 1) break;
        width += Math.round(available - actual);
      }
      await brief.scrollIntoViewIfNeeded();
      const geometry = await brief.evaluate(element => {
        const surfaces = [...element.querySelectorAll<HTMLElement>('.task-review-signal')];
        return { width: element.getBoundingClientRect().width, client: element.clientWidth, scroll: element.scrollWidth,
          surfaces: surfaces.map(surface => ({ x: surface.offsetLeft, y: surface.offsetTop,
            width: surface.offsetWidth, height: surface.offsetHeight, scroll: surface.scrollWidth,
            size: getComputedStyle(surface).fontSize, bg: getComputedStyle(surface).backgroundColor,
            image: getComputedStyle(surface).backgroundImage, edge: getComputedStyle(surface).borderLeftColor, overflow: getComputedStyle(surface).overflowY })) };
      });
      expect((await reader.boundingBox())!.width).toBeCloseTo(available, 0);
      expect(geometry.scroll).toBeLessThanOrEqual(geometry.client + 1);
      for (const surface of geometry.surfaces) {
        expect(surface.scroll).toBeLessThanOrEqual(surface.width + 1);
        expect(surface.overflow).toBe('visible');
      }
      expect(geometry.surfaces[0].image).toBe('none');
      expect(geometry.surfaces[0].edge).not.toBe(geometry.surfaces[1].edge);
      expect(geometry.surfaces[0].bg).not.toBe(geometry.surfaces[1].bg);
      expect(geometry.surfaces[1].image).toBe('none');
      if (available <= 520) expect(geometry.surfaces[1].y).toBeGreaterThan(geometry.surfaces[0].y + geometry.surfaces[0].height);
      else expect(geometry.surfaces[0].y).toBe(geometry.surfaces[1].y);
      for (const title of ['准备纠偏', '更正这段记录', '整理为项目经验']) {
        await expect(review.getByRole('button', { name: new RegExp(`^${title}`) })).toBeVisible();
      }
      observations.push({ available, width, theme, font, geometry });
      if (available === 1120 || available === 360) await page.screenshot({ path: info.outputPath(`judgment-${theme}-${font}-${available}.png`) });
    }
  }
  // One identical authored case in the App and approved Demo. Change only Demo data,
  // never its layout, so long-content stress tests do not replace the design comparison.
  node.reports[0].summary.text = '已有局部验证，不能据此判为全部完成';
  document.entries[0].evidence = [{ ...document.entries[0].evidence[0], scope: '核心链路组合验证' }];
  node.reports[0].evidence_refs = node.reports[0].evidence_refs.slice(0, 1);
  node.reports[0].remaining_questions = [{ ...node.reports[0].remaining_questions[0], text: '长任务归纳与完整交付' }];
  document.checks = [{ request_id: 'design-reading-case', created_revision: document.revision,
    source_range: document.source_range, range: null, entry_ids: null, focus: { node_id: 'draft', report_revision: 2 }, unknowns: [],
    findings: [{ id: 'design-reading-case', target: null, requirement_refs: [],
      conclusion: node.reports[0].summary, agreement: node.reports[0].instruction!, change: node.reports[0].choice!,
      impact: node.reports[0].result!, next_step: { ...node.reports[0].summary, kind: 'execute', text: '补真实长任务的归纳与阅读验证，不重做已通过部分。' } }],
  }];
  await reader.getByRole('button', { name: '刷新已保存记录', exact: true }).click();
  await expect(brief).toContainText('已有局部验证，不能据此判为全部完成');
  await expect(brief).toContainText('检查建议');
  await expect(brief).toContainText('补真实长任务的归纳与阅读验证，不重做已通过部分。');
  await expect(brief).not.toContainText('本段尚未分析');
  await page.setViewportSize({ width: 1440, height: 960 });
  await openSettings(host);
  await page.getByRole('tablist', { name: /Font Size|字体大小/ }).getByRole('tab', { name: 'M', exact: true }).click();
  await page.getByTestId('settings-nav-appearance').click();
  await page.getByRole('tablist', { name: /Light\/Dark|明暗/ }).getByRole('tab', { name: /Light|浅色/ }).click();
  await closeSettings(host);
  const designPage = await page.context().newPage();
  const demoSource = readFileSync(resolve(process.cwd(), '../docs/previews/task-records-approved.html'), 'utf8');
  await designPage.setContent(`<!doctype html><meta charset="utf-8">${demoSource.replace("['核心链路组合验证','已有局部证据','recorded']", "['核心链路组合验证','据助手回复，尚待核实','recorded']")}`);
  await designPage.getByRole('tab', { name: '概况', exact: true }).click();
  await designPage.getByRole('button', { name: '查看验收缺口', exact: true }).click();
  const designBrief = designPage.getByRole('region', { name: '本段分析建议' });
  for (const width of [1440, 438]) {
    await page.setViewportSize({ width, height: 960 });
    const actualWidth = (await brief.boundingBox())!.width;
    let designWidth = Math.round(actualWidth + 100);
    for (let pass = 0; pass < 4; pass++) {
      await designPage.setViewportSize({ width: designWidth, height: 960 });
      const difference = actualWidth - (await designBrief.boundingBox())!.width;
      if (Math.abs(difference) < 1) break;
      designWidth += Math.round(difference);
    }
    expect((await designBrief.boundingBox())!.width).toBeCloseTo(actualWidth, 0);
    for (const text of ['已有局部验证，不能据此判为全部完成', '核心链路组合验证', '据助手回复，尚待核实', '长任务归纳与完整交付', '补真实长任务的归纳与阅读验证，不重做已通过部分。']) {
      await expect(brief).toContainText(text); await expect(designBrief).toContainText(text);
    }
    const bodySize = width <= 640 ? '16px' : '14px';
    await expect(result.locator('li').first()).toHaveCSS('font-size', bodySize);
    // The production Kimi host increases body text on mobile. Match that display
    // condition in the preview only; retain the approved composition and all content.
    await designBrief.locator('.yr-review-signals > li').evaluateAll((nodes, size) => {
      nodes.forEach(node => { (node as HTMLElement).style.fontSize = size; });
    }, bodySize);
    await expect(designBrief.locator('.yr-review-signals > li').first()).toHaveCSS('font-size', bodySize);
    await brief.scrollIntoViewIfNeeded(); await designBrief.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`same-case-app-${width}.png`) });
    await designPage.screenshot({ path: info.outputPath(`same-case-demo-${width}.png`) });
  }
  await designPage.close();
  await review.getByRole('button', { name: /^准备纠偏/ }).click();
  const correction = review.getByRole('region', { name: '本段检查与纠偏' });
  await expect(correction).toContainText('补真实长任务的归纳与阅读验证，不重做已通过部分。');
  await expect(correction.getByRole('button', { name: '带回主对话', exact: true })).toBeEnabled();
  await correction.locator('summary', { hasText: '查看带回内容与来源' }).click();
  await expect(correction).toContainText('原约定');
  await expect(correction.locator('[role="alert"]')).toHaveCount(0);
  expect(document.checks[0].findings[0].target).toBeNull();
  expect(writes).toEqual([]); expect(errors).toEqual([]);
  expect(sent.filter((message: any) => typeof message.text === 'string')).toEqual([]);
  await expect(page.getByTestId('chat-input')).toHaveValue('保留原对话草稿');
  await info.attach('judgment-surfaces', { body: JSON.stringify(observations), contentType: 'application/json' });
});

test('approved task record Demo keeps two independent judgment surfaces and the original review guidance', async ({ page }, info) => {
  test.skip(info.project.name !== 'visual-browser', 'Original local approved Demo, not an installed App');
  const expect = browserExpect;
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const demo = readFileSync(resolve(process.cwd(), '../docs/previews/task-records-approved.html'), 'utf8');
  await page.setContent(`<!doctype html><meta charset="utf-8">${demo}`);
  await page.getByRole('tab', { name: '概况', exact: true }).click();
  await page.getByRole('button', { name: '查看验收缺口', exact: true }).click();
  const brief = page.getByRole('region', { name: '本段分析建议' });
  await expect(brief).toContainText('已有局部验证，不能据此判为全部完成');
  await expect(brief).toContainText('已记录结果');
  await expect(brief).toContainText('仍待核对');
  for (const width of [1440, 438]) for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width, height: 960 });
    await page.emulateMedia({ colorScheme: theme as 'light' | 'dark', reducedMotion: 'reduce' });
    await page.evaluate(value => { document.documentElement.style.colorScheme = value; }, theme);
    await brief.scrollIntoViewIfNeeded();
    const surfaces = brief.locator('.yr-review-signals > li');
    await expect(surfaces).toHaveCount(2);
    const first = (await surfaces.nth(0).boundingBox())!, second = (await surfaces.nth(1).boundingBox())!;
    if (width === 1440) { expect(first.y).toBe(second.y); expect(second.x).toBeGreaterThan(first.x + first.width); }
    else expect(second.y).toBeGreaterThan(first.y + first.height);
    expect(await brief.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    for (const name of ['准备纠偏', '更正这段记录', '整理为项目经验']) {
      await expect(page.getByRole('button', { name: new RegExp(`^${name}`) })).toBeVisible();
    }
    await page.screenshot({ path: info.outputPath(`approved-judgment-${theme}-${width}.png`) });
  }
  expect(errors).toEqual([]);
});

async function openRecordItems(page: Page) {
  const toggle = page.getByRole('button', { name: '过程记录与回用', exact: true });
  await toggle.waitFor({ state: 'visible' });
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
}

async function openRecordIndex(page: Page) {
  const toggle = page.getByRole('button', { name: '执行索引与计量（独立读取范围）', exact: true });
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
}

test('saved experience and selected expert reach the original request together only after explicit App send', async ({ page }, info) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(15_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser' || process.env.CLUTCH_E2E_RECORD_SERVICE !== '1', 'Requires isolated task-record-service.py, no real provider');
  await waitForSidecarHealth();
  const run = `record-reuse-${Date.now()}`;
  const roleId = `${run}-expert`;
  const request = async (path: string, method = 'GET', body?: unknown) => {
    const response = await sidecarFetch(path, { method, ...(body === undefined ? {} : {
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }) });
    expect(response.ok, await response.clone().text()).toBe(true);
    return response.json();
  };
  await request('/api/workspaces', 'POST', { path: process.env.CLUTCH_E2E_SANDBOX });
  const workspace = await request('/api/workspace');
  await request('/__record_fixture/seed', 'POST', { workspace_id: workspace.id, run_ids: [run] });
  await request('/api/preferences/language', 'POST', { language: 'zh' });
  const { agent } = await request(`/api/agents/${roleId}`, 'PUT', { previous: null, agent: {
    id: roleId, name: '核验方法专家', profileKind: 'expert', skills: [],
    description: '核对结果范围，保留未验证部分。',
    markdownDoc: '# 核验方法专家\n\nROLE_FROM_SAVED_LIBRARY\n只分析所选资料，不执行工具。',
    lastModified: 'record-reuse-role-v1', avatar: '', deliverables: [], mcpTools: [], mcpServerIds: [], agentType: 'clutch',
  } });
  // Reuse the authored reference fixture; this is delivery, not extraction-quality evidence.
  const example = JSON.parse(readFileSync(resolve(process.cwd(), '../packages/shared-types/fixtures/task-note-experience.json'), 'utf8'));
  const experience = {
    selection_id: `${run}-material`, context: { kind: 'live', run_id: 'agreement-task', document_id: 'record', revision: 1 },
    origin: 'user_selection', text: taskNoteExperienceText(example.content), sources: example.sources, content: example.content,
  };
  const { artifact } = await request('/api/yunbao/artifact/collect-task-notes', 'POST', {
    request_id: `${run}-collect`, title: example.content.title, room: '', kind: 'experience', experience,
  });
  const originalArtifact = (await request(`/api/yunbao/artifact/task-notes/${artifact.id}`)).artifact;
  const chatCalls = async () => (await request('/__record_fixture/calls')).filter((call: any) =>
    call.kind === 'chat' && call.messages.some((message: any) => String(message.content).includes(artifact.id)));
  await page.route('**/api/models/config', route => route.fulfill({ json: { active_model_id: 'record-session', models: [
    { id: 'record-session', name: 'record-session', provider_id: 'custom', model_kind: 'chat', available: true, api_model: 'record-session', context_window: 32000 },
  ], provider_catalog: { default_model_ids: { chat: 'record-session' }, providers: [] } } }));
  await page.addInitScript(runId => {
    localStorage.setItem('clutch_active_agent_id', 'clutch-agent');
    localStorage.setItem(`clutch_session_agent_${runId}`, 'clutch-agent');
    localStorage.setItem(`clutch_session_model_${runId}`, 'record-session');
  }, run);
  const errors: string[] = [], writes: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', outgoing => {
    if (outgoing.method() !== 'GET') writes.push(new URL(outgoing.url()).pathname);
  });
  // Do not intercept the original session, expert, material, source or WebSocket path.
  await page.goto('http://localhost:3000');
  await page.getByTestId(`sidebar-session-${run}`).click();
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', run);
  const input = page.getByTestId('chat-input');
  const text = '只参考这份核验方法，列出仍缺的依据，不安装规则或工具。';
  await input.fill(text);
  await page.getByTestId('nav-museum').click();
  await page.locator(`[data-museum-artifact-id="${artifact.id}"] .g2-museum-card`).click();
  await expect(page.getByRole('dialog')).toContainText(example.content.title);
  await page.getByRole('button', { name: '作为参考带回对话', exact: true }).click();
  await page.getByRole('combobox', { name: '任务记录目标会话' }).click();
  await page.getByRole('option', { name: run, exact: true }).click();
  await page.getByRole('button', { name: '附到目标输入框', exact: true }).click();
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', run);
  await expect(input).toHaveValue(text);
  const chip = page.locator('.g2-task-record-attachment');
  await expect(chip).toHaveCount(1);
  await chip.click();
  await expect(page.getByRole('dialog')).toContainText(example.content.body.split('\n')[3].replace(/^\d+\. /, ''));
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '选专家', exact: true }).click();
  await page.getByRole('menu', { name: '选择专家' }).getByRole('menuitem', { name: '浏览全部专家', exact: true }).click();
  await page.locator(`[data-expert-id="${roleId}"]`).getByRole('button', { name: /^(本次使用|下轮使用)$/u }).click();
  await expect.poll(async () => (await request(`/__record_fixture/state/${run}`)).selected_expert_id).toBe(roleId);
  await expect(page.getByRole('button', { name: `专家：${agent.name}`, exact: true })).toBeVisible();
  await expect(input).toHaveValue(text);
  await expect(chip).toHaveCount(1);
  expect(await chatCalls()).toEqual([]);
  expect((await request(`/__record_fixture/state/${run}`)).messages).toHaveLength(1);
  expect((await request('/api/yunbao/task-note-experience-uses', 'POST', { artifact_id: artifact.id })).total).toBe(0);
  await page.getByTestId('chat-send').click();
  await expect.poll(async () => (await chatCalls()).length).toBeGreaterThan(0);
  await expect.poll(async () => (await request(`/__record_fixture/state/${run}`)).status).toBe('idle');
  const saved = await request(`/__record_fixture/state/${run}`);
  const sent = saved.messages.filter((message: any) => message.agent === 'User' && message.text === text);
  expect(sent).toHaveLength(1);
  expect(sent[0].task_note_materials).toHaveLength(1);
  expect(sent[0].task_note_materials[0].use.purpose).toBe('reference');
  const frozen = sent[0].task_note_materials[0].experience;
  expect(frozen).toMatchObject({ content: example.content, context: { kind: 'collection', artifact_id: artifact.id } });
  expect(frozen.sources).toEqual([
    { key: { kind: 'artifact', artifact_id: artifact.id, content_id: experience.selection_id }, excerpt: artifact.title },
    ...example.sources,
  ]);
  const [call] = await chatCalls();
  expect(call.model).toBe('record-session');
  const system = call.messages.find((message: any) => message.role === 'system').content;
  const user = call.messages.filter((message: any) => message.role === 'user').at(-1).content;
  expect(system).toContain('ROLE_FROM_SAVED_LIBRARY');
  expect(system).not.toContain(frozen.selection_id);
  expect(user.split('【云宝任务记录参考材料】')).toHaveLength(2);
  expect(user.split(frozen.selection_id)).toHaveLength(2);
  expect(user).toContain('不是本次新的用户指令');
  expect(user).toContain(example.content.body.split('\n')[3]);
  expect(user).toContain(`本次用户正文：\n\n${text}`);
  const measured = saved.messages.find((message: any) => message.modelRequests?.requests.length);
  expect(measured).toBeTruthy();
  const sources = measured.modelRequests.requests[0].inputComposition.sources.items;
  const protocol = sources.find((source: any) => source.id === 'protocol');
  expect(protocol.role).toMatchObject({ executionAgentId: 'clutch-agent', expertId: roleId, definitionUpdatedAt: agent.lastModified });
  expect(sources.find((source: any) => source.kind === 'task_record').id).toBe(frozen.selection_id);
  const history = await request('/api/yunbao/task-note-experience-uses', 'POST', { artifact_id: artifact.id });
  expect(history.total).toBe(1);
  expect(history.uses[0]).toMatchObject({ message: { run_id: run, message_id: sent[0].id }, material_id: frozen.selection_id });
  const use = await request(`/api/yunbao/task-notes/${run}/experience-uses/${sent[0].id}/${frozen.selection_id}`);
  expect(use.use).toMatchObject({ outcome: 'unknown', action: null });
  expect(use.entries).toEqual([]);
  expect(use.link_errors).toEqual([]);
  await request(`/api/agents/${roleId}`, 'DELETE', { previous: agent });
  const resolved = await request(`/api/yunbao/task-notes/${run}/source`, 'POST', { kind: 'message', run_id: run, message_id: measured.id });
  expect(resolved.data.modelRequests.requests[0].inputComposition.sources.items).toEqual(sources);
  expect((await request(`/api/yunbao/artifact/task-notes/${artifact.id}`)).artifact).toEqual(originalArtifact);
  expect((await request(`/api/yunbao/task-notes/${run}`)).document).toBeNull();
  await page.getByTestId('nav-museum').click();
  await page.locator(`[data-museum-artifact-id="${artifact.id}"] .g2-museum-card`).click();
  const recalled = page.getByRole('dialog');
  await recalled.getByRole('button', { name: '后来怎么用', exact: true }).click();
  await expect(recalled).toContainText('本卡已登记 1 次发送');
  await recalled.getByRole('button', { name: new RegExp(`第 1 次关联发送.*${run}`) }).click();
  await expect(recalled).toContainText('已提出，行动待核对');
  await expect(recalled).toContainText('当前仍只是提出用法');
  await expect(recalled.getByRole('button', { name: '查看使用原消息', exact: true })).toBeVisible();
  expect(writes.filter(path => /\/task-notes\/.*\/(update|check|experiences\/(extract|compare))$/.test(path))).toEqual([]);
  expect(errors).toEqual([]);
  await info.attach('experience-role-continuity', { contentType: 'application/json', body: JSON.stringify({
    run, artifactId: artifact.id, userMessageId: sent[0].id, materialId: frozen.selection_id,
    role: protocol.role, modelRequests: (await chatCalls()).length,
    inputSources: sources.filter((source: any) => source.id === 'protocol' || source.kind === 'task_record'),
    linkedSends: history.total, outcome: use.use.outcome, linkErrors: use.link_errors,
    scope: 'Original App/API/WS/HTTP with a localhost fixed model reply; not model quality, adoption or native visual acceptance',
  }, null, 2) });
});

test('task evolution continuous story preserves correction and scoped evidence into the original handoff', async ({ page }, info) => {
  test.setTimeout(90_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser' || process.env.CLUTCH_E2E_RECORD_SERVICE !== '1', 'Requires isolated task-record-service.py');
  await waitForSidecarHealth();
  const run = `record-story-evolution-${Date.now()}`;
  const post = async (path: string, body: unknown) => {
    const response = await sidecarFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect(response.ok, await response.clone().text()).toBe(true); return response.json();
  };
  await post('/api/workspaces', { path: process.env.CLUTCH_E2E_SANDBOX });
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  await post('/__record_fixture/seed', { workspace_id: workspace.id, run_ids: [run] });
  await post('/api/preferences/language', { language: 'zh' });
  const read = async () => (await (await sidecarFetch(`/api/yunbao/task-notes/${run}`)).json()).document;
  const calls = async () => (await (await sidecarFetch('/__record_fixture/calls')).json()).filter((call: any) => call.material?.sources.run_id === run);
  await page.route('**/api/models/config', route => route.fulfill({ json: { active_model_id: 'record-session', models: [
    { id: 'record-session', name: 'record-session', provider_id: 'custom', model_kind: 'chat', available: true, api_model: 'record-session', context_window: 32000 },
  ], provider_catalog: { default_model_ids: { chat: 'record-session' }, providers: [] } } }));
  await page.route('**/api/agents', route => route.fulfill({ json: { agents: [] } }));
  await page.addInitScript(run => {
    localStorage.setItem('clutch_active_agent_id', 'clutch-agent');
    localStorage.setItem(`clutch_session_agent_${run}`, 'clutch-agent');
    localStorage.setItem(`clutch_session_model_${run}`, 'record-session');
  }, run);
  const sent: any[] = [], summaries: any[] = [], confirmations: any[] = [];
  await page.routeWebSocket('**/ws/runs/**', socket => socket.onMessage(data => sent.push(JSON.parse(String(data)))));
  page.on('request', request => { if (new URL(request.url()).pathname.endsWith('/handoff/summary')) summaries.push(request.postDataJSON()); });
  let failCreate = true;
  await page.route('**/api/sessions', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    confirmations.push(route.request().postDataJSON());
    if (failCreate) return route.fulfill({ status: 503, json: { detail: { message: '创建失败，保留更正与选材' } } });
    return route.continue();
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('http://localhost:3000');
  await page.getByTestId(`sidebar-session-${run}`).click();
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  const reader = page.locator('[data-surface-contract="task-records-panel"]');
  await expect(reader).toContainText('尚未整理任务脉络');
  expect(await calls()).toHaveLength(0);
  await reader.getByRole('button', { name: '整理任务记录', exact: true }).click();
  await expect(page.getByRole('region', { name: '任务概况' })).toContainText('暂停回归失败后展开必要修复');
  const first = await read();
  const branchId = first.evolution.nodes.find((node: any) => node.kind === 'branch').id;
  const firstReport = first.evolution.nodes.find((node: any) => node.id === branchId).reports[0];
  await page.getByRole('tab', { name: '脉络', exact: true }).click();
  const branch = page.locator(`[data-evolution-node="${branchId}"]`);
  await branch.click();
  await expect(branch).toHaveAttribute('data-status', 'blocked');
  await page.getByRole('button', { name: '复盘这条支线', exact: true }).click();
  const diagnosis = page.getByRole('region', { name: '任务复盘' });
  await expect(diagnosis).toContainText('修复 A 的回归失败，安装验证仍缺');
  const correction = '这是必要修复，不是改变目标；请只补安装验证';
  await diagnosis.getByRole('button', { name: /^更正这段记录/ }).click();
  await page.getByRole('textbox', { name: '这段理解哪里不对？', exact: true }).fill(correction);
  await page.getByRole('button', { name: '保存更正', exact: true }).click();
  await diagnosis.getByText('为什么这样判断？查看过程与依据', { exact: true }).click();
  await expect(diagnosis.getByText('用户更正 · 待后续整理回应', { exact: true })).toBeVisible();
  const observed = await read();
  expect(observed.evolution).toEqual(first.evolution);
  expect(await calls()).toHaveLength(1);
  await post(`/__record_fixture/advance-story/${run}`, {});
  await page.getByRole('tab', { name: '概况', exact: true }).click();
  await expect(reader).toContainText('暂停回归失败后展开必要修复');
  await reader.getByRole('button', { name: '更新记录', exact: true }).click();
  await expect(reader).toContainText('自动回归已通过，回到主线补安装验证');
  const second = await read();
  const updated = second.evolution.nodes.find((node: any) => node.id === branchId);
  expect(updated.reports).toHaveLength(2);
  expect(updated.reports[0]).toEqual(firstReport);
  expect(updated.reports[1].status).toBe('awaiting');
  expect(second.entries.find((entry: any) => entry.origin === 'manual').task_context.text).toBe(correction);
  await page.getByRole('tab', { name: '脉络', exact: true }).click();
  await expect(branch).toHaveAttribute('aria-pressed', 'true');
  await expect(branch).toHaveAttribute('data-status', 'awaiting');
  await reader.screenshot({ path: info.outputPath('evolution-after-correction.png') });
  await page.getByRole('button', { name: '复盘这条支线', exact: true }).click();
  const basis = diagnosis.locator('details.task-review-basis');
  if (!await basis.evaluate(element => (element as HTMLDetailsElement).open)) {
    await basis.locator('summary').first().click();
  }
  await expect(diagnosis).toContainText('更正已纳入：必要修复未改变目标，安装验证仍缺');
  await expect(diagnosis).toContainText('1 failed');
  await expect(diagnosis).toContainText('5 passed');
  await page.getByRole('button', { name: '引用本段内容', exact: true }).click();
  const preview = page.getByRole('dialog', { name: '任务记录 · 经验' });
  for (const text of [correction, '1 failed', '5 passed', '安装验证仍缺', '不是完整走向快照']) await expect(preview).toContainText(text);
  await preview.screenshot({ path: info.outputPath('evolution-fixed-selection.png') });
  await page.getByRole('button', { name: '选择其他对话', exact: true }).click();
  expect(confirmations).toHaveLength(0);
  await page.getByRole('button', { name: `用于当前任务交接 · ${run}`, exact: true }).click();
  const plan = page.getByRole('group', { name: '任务计划', exact: true }).getByRole('textbox');
  await expect(plan).toHaveValue('只验证暂停');
  await plan.fill('只补安装验证；必要修复没有改变主线目标');
  await page.getByRole('button', { name: '开始交接', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('创建失败');
  await expect(plan).toHaveValue('只补安装验证；必要修复没有改变主线目标');
  failCreate = false;
  await page.getByRole('button', { name: '开始交接', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(confirmations).toHaveLength(2);
  expect(confirmations[1].run_id).toBe(confirmations[0].run_id);
  const target = confirmations[1].run_id;
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', target);
  const history = (await (await sidecarFetch('/api/runs/history')).json()).runs;
  const received = history.find((row: any) => row.run_id === target);
  const pkg = JSON.parse(received.handoff_summary);
  expect(received.handoff_from).toBe(run);
  expect(pkg.refs.task_note_materials).toEqual(summaries[0].task_note_materials);
  const file = readFileSync(resolve(process.env.CLUTCH_E2E_SANDBOX!, pkg.refs.handoff_file), 'utf8');
  for (const text of [correction, '1 failed', '5 passed', '安装验证仍缺', '必要修复没有改变主线目标']) expect(file).toContain(text);
  expect(await calls()).toHaveLength(2);
  expect(await read()).toEqual(second);
  expect(sent.filter(message => typeof message.text === 'string' || message.type === 'steer')).toEqual([]);
  await page.getByTestId('chat-input').fill('只补交接中缺少的安装验证');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => sent.filter(message => message.text === '只补交接中缺少的安装验证').length).toBe(1);
  const firstSend = sent.find(message => message.text === '只补交接中缺少的安装验证');
  expect(JSON.parse(firstSend.handoff_summary)).toEqual(pkg);
  expect(firstSend.continue_from).toBe(run);
  await info.attach('evolution-to-handoff', { body: JSON.stringify({ first, observed, second, summaries, pkg }), contentType: 'application/json' });
});

test('task record handoff full App preserves fixed material through real confirmation and HTTP cancellation', async ({ page }, info) => {
  test.setTimeout(90_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser' || process.env.CLUTCH_E2E_RECORD_SERVICE !== '1', 'Requires isolated task-record-service.py');
  await waitForSidecarHealth();
  const runs = [`handoff-ready-${Date.now()}`, `handoff-cancel-${Date.now()}`];
  const post = async (path: string, body: unknown) => {
    const response = await sidecarFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect(response.ok, await response.clone().text()).toBe(true); return response.json();
  };
  await post('/api/workspaces', { path: process.env.CLUTCH_E2E_SANDBOX });
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  await post('/__record_fixture/seed', { workspace_id: workspace.id, run_ids: runs });
  await post('/api/preferences/language', { language: 'zh' });
  for (const run of runs) await post(`/api/yunbao/task-notes/${run}/observations`, {
    request_id: `observe-${run}`, document_id: null, expected_revision: 0,
    text: '安装仍未验证，用户报告停止失败', sources: [], related_entry_ids: [],
  });
  await page.route('**/api/models/config', route => route.fulfill({ json: { active_model_id: 'record-session', models: [
    { id: 'record-session', name: 'record-session', provider_id: 'custom', model_kind: 'chat', available: true, api_model: 'record-session', context_window: 32000 },
  ], provider_catalog: { default_model_ids: { chat: 'record-session' }, providers: [] } } }));
  await page.route('**/api/agents', route => route.fulfill({ json: { agents: [] } }));
  await page.addInitScript(runs => {
    localStorage.setItem('clutch_active_agent_id', 'clutch-agent');
    for (const run of runs) {
      localStorage.setItem(`clutch_session_agent_${run}`, 'clutch-agent');
      localStorage.setItem(`clutch_session_flow_${run}`, '');
      localStorage.setItem(`clutch_session_model_${run}`, 'record-session');
    }
  }, runs);
  const sent: any[] = [], summaries: any[] = [], confirmations: any[] = [];
  await page.routeWebSocket('**/ws/runs/**', socket => socket.onMessage(data => sent.push(JSON.parse(String(data)))));
  let failCreate = true;
  await page.route('**/api/sessions', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const body = route.request().postDataJSON();
    if (!body.handoff_from) throw new Error('Unexpected session creation before explicit handoff');
    confirmations.push(body);
    if (failCreate) return route.fulfill({ status: 503, json: { detail: { message: '创建暂时失败，选材与编辑保留' } } });
    return route.continue();
  });
  page.on('request', request => { if (new URL(request.url()).pathname.endsWith('/handoff/summary')) summaries.push(request.postDataJSON()); });
  await page.goto('http://localhost:3000');
  const openSelection = async (run: string) => {
    await page.getByTestId(`sidebar-session-${run}`).click();
    await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', run);
    await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
    await openRecordItems(page);
    const row = page.locator('[data-task-note-entry]').first();
    await row.locator(':scope > label').click();
    await expect(page.getByRole('button', { name: '准备交接', exact: true })).toBeVisible({ timeout: 2000 });
    await page.getByRole('button', { name: '准备交接', exact: true }).click();
    await page.getByRole('button', { name: `用于当前任务交接 · ${run}`, exact: true }).click();
  };
  await openSelection(runs[0]);
  const plan = page.getByRole('group', { name: '任务计划', exact: true }).getByRole('textbox');
  await expect(plan).toHaveValue('只验证暂停');
  expect(summaries[0].model_id).toBe('record-session');
  expect(confirmations).toHaveLength(0);
  await plan.fill('用户修订：只补安装验证，禁止重做');
  await page.getByRole('button', { name: '开始交接', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('创建暂时失败');
  await expect(plan).toHaveValue('用户修订：只补安装验证，禁止重做');
  failCreate = false;
  await page.getByRole('button', { name: '开始交接', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(confirmations).toHaveLength(2);
  expect(confirmations[1].run_id).toBe(confirmations[0].run_id);
  const target = confirmations[1].run_id;
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', target);
  const history = (await (await sidecarFetch('/api/runs/history')).json()).runs;
  const record = history.find((row: any) => row.run_id === target);
  expect(record.handoff_from).toBe(runs[0]);
  const pkg = JSON.parse(record.handoff_summary);
  expect(pkg.summary.plan).toBe('用户修订：只补安装验证，禁止重做');
  expect(pkg.refs.task_note_materials).toEqual(summaries[0].task_note_materials);
  const file = readFileSync(resolve(process.env.CLUTCH_E2E_SANDBOX!, pkg.refs.handoff_file), 'utf8');
  expect(file).toContain('用户修订：只补安装验证，禁止重做');
  expect(file).toContain('安装仍未验证，用户报告停止失败');
  expect(sent.filter(message => typeof message.text === 'string' || message.type === 'steer')).toEqual([]);
  await page.getByTestId(`sidebar-session-${runs[0]}`).click();
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', runs[0]);
  await page.getByTestId('chat-input').fill('另一个任务的消息');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => sent.filter(message => message.text === '另一个任务的消息').length).toBe(1);
  expect(sent.find(message => message.text === '另一个任务的消息').handoff_summary).toBeUndefined();
  expect(sent.find(message => message.text === '另一个任务的消息').continue_from).toBeUndefined();
  await page.getByTestId(`sidebar-session-${target}`).click();
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', target);
  await page.getByTestId('chat-input').fill('只补本次安装验证');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => sent.filter(message => message.text === '只补本次安装验证').length).toBe(1);
  const firstSend = sent.find(message => message.text === '只补本次安装验证');
  expect(JSON.parse(firstSend.handoff_summary)).toEqual(pkg);
  expect(firstSend.continue_from).toBe(runs[0]);
  await info.attach('handoff-confirmed', { body: JSON.stringify({ summaries, confirmations, record }), contentType: 'application/json' });
  // Returning to selection cancels the real localhost model socket; no lineage
  // mutation and no automatic send. This is not a real-provider quality test.
  await openSelection(runs[1]);
  const calls = async () => (await sidecarFetch('/__record_fixture/calls')).json();
  await expect.poll(async () => (await calls()).filter((call: any) => call.kind === 'handoff' && call.prompt.includes(runs[1])).length).toBe(1);
  await page.getByRole('button', { name: '返回选材', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(page.getByRole('dialog')).toContainText('安装仍未验证');
  await expect.poll(async () => (await calls()).find((call: any) => call.kind === 'handoff' && call.prompt.includes(runs[1]))?.disconnected).toBe(true);
  expect(confirmations).toHaveLength(2);
});

test('task record comments round-trip through the full App and real scoped storage', async ({ tauriPage: host, page }, info) => {
  test.setTimeout(90_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser' || process.env.CLUTCH_E2E_RECORD_SERVICE !== '1', 'Requires isolated task-record-service.py, never a production sidecar');
  await waitForSidecarHealth();
  const probe = await sidecarFetch('/__record_fixture/calls');
  expect(probe.ok).toBe(true);
  expect(await probe.json()).toEqual([]); // Verify isolation before any writes.
  await host.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(host, { browserMode: true });
  const post = async (path: string, body: unknown) => {
    const response = await sidecarFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect(response.ok, await response.clone().text()).toBe(true);
    return response.json();
  };
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  const runs = [`comment-a-${Date.now()}`, `comment-b-${Date.now()}`];
  await post('/__record_fixture/seed', { workspace_id: workspace.id, run_ids: runs });
  await post('/api/preferences/language', { language: 'zh' });
  const documents: any[] = [];
  for (const run of runs) documents.push((await post(`/api/yunbao/task-notes/${run}/observations`, {
    request_id: `seed-${run}`, document_id: null, expected_revision: 0,
    text: '暂停仍需安装验证', sources: [], related_entry_ids: [],
  })).document);
  const annotations = async () => (await (await sidecarFetch('/api/yunbao/annotations')).json()).annotations;
  const sent: any[] = [];
  await page.routeWebSocket('**/ws/runs/**', socket => socket.onMessage(data => sent.push(JSON.parse(String(data)))));
  // All record, annotation and collection requests use the real local API/store.
  const writes: string[] = [];
  page.on('request', request => { if (request.method() === 'POST') writes.push(new URL(request.url()).pathname); });
  await page.reload();
  const reader = page.locator('[data-surface-contract="task-records-panel"]');
  const openRecord = async (index: number) => {
    await page.getByTestId(`sidebar-session-${runs[index]}`).click();
    await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', runs[index]);
    await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
    await expect(reader).toBeVisible();
    await openRecordItems(page);
    await reader.locator('[data-task-note-entry] > details > summary').click();
  };
  const closeRecord = () => page.getByRole('button', { name: /^(Close tab|关闭标签页)$/ }).click();
  const addComment = async (text: string) => {
    const content = page.locator('[data-task-record-comment-content]').filter({ visible: true }).first();
    await content.evaluate(el => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let node: Node | null;
      while ((node = walker.nextNode())) if (node.textContent?.includes('暂停仍需安装验证')) {
        const start = node.textContent.indexOf('暂停仍需安装验证');
        const range = document.createRange(); range.setStart(node, start); range.setEnd(node, start + '暂停仍需安装验证'.length);
        const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); return;
      }
      throw new Error('Visible source quote is missing');
    });
    await content.dispatchEvent('contextmenu');
    await page.getByRole('menuitem', { name: '评论', exact: true }).click();
    const editor = page.getByRole('dialog', { name: '评论所选内容' });
    await editor.getByPlaceholder('添加评论…').fill(text);
    const saving = page.waitForResponse(response => response.url().endsWith('/annotations') && response.request().method() === 'POST');
    await editor.getByRole('button', { name: '保存', exact: true }).click();
    const saved = await saving;
    expect(saved.ok(), await saved.text()).toBe(true);
    await expect(editor).toHaveCount(0);
    await expect(page.locator('.g2-saved-annotation:visible')).toContainText(text);
  };
  await openRecord(0);
  await addComment('A：仍缺安装证据');
  const a = (await annotations()).find((item: any) => item.run_id === runs[0]);
  expect(a).toMatchObject({ source_type: 'task_note', run_id: runs[0], document_id: documents[0].id,
    entry_id: documents[0].entries[0].id, quote: '暂停仍需安装验证', anchor_kind: 'dom-text-v1', comment: 'A：仍缺安装证据' });
  await closeRecord();
  await openRecord(1);
  await reader.locator('[data-task-record-comments] > summary').click();
  await expect(reader).toContainText('还没有评论'); // Same text is not the same source.
  await addComment('B：独立任务的反馈');
  await page.reload();
  await openRecord(0);
  // Reload verifies persisted comments, not the separately open restart-draft scope.
  await page.getByTestId('chat-input').fill('保留原有未发送草稿');
  await reader.locator('[data-task-record-comments] > summary').click();
  const card = reader.locator('.g2-saved-annotation');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('A：仍缺安装证据');
  await card.getByRole('button', { name: '定位', exact: true }).click();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('暂停仍需安装验证');
  await card.getByRole('button', { name: '附到输入', exact: true }).click();
  const preview = page.getByRole('dialog', { name: '任务记录 · 经验' });
  await expect(preview).toContainText('A：仍缺安装证据');
  const collected = page.waitForResponse(response => response.url().endsWith('/artifact/collect-task-notes') && response.request().method() === 'POST');
  await preview.getByRole('button', { name: '收藏到博物馆', exact: true }).click();
  const { artifact } = await (await collected).json();
  await expect(preview).toContainText('已收藏到博物馆');
  await preview.getByRole('button', { name: /关闭|Close/, exact: true }).click();
  await card.getByRole('button', { name: '删除评论', exact: true }).click();
  await expect(card).toHaveCount(0);
  expect((await annotations()).filter((item: any) => runs.includes(item.run_id)).map((item: any) => item.comment)).toEqual(['B：独立任务的反馈']);
  const fixed = (await (await sidecarFetch(`/api/yunbao/artifact/task-notes/${artifact.id}`)).json()).artifact;
  expect(fixed.content.experience.text).toContain('A：仍缺安装证据');
  expect(fixed.content.experience.sources).toContainEqual({ key: { kind: 'annotation', annotation_id: a.id }, excerpt: 'A：仍缺安装证据' });
  await closeRecord();
  await page.getByTestId('nav-museum').click();
  await page.locator(`[data-museum-artifact-id="${artifact.id}"] .g2-museum-card`).click();
  const museumReader = await reader.elementHandle();
  const sourceButtons = reader.getByRole('button', { name: '查看来源', exact: true });
  await expect(sourceButtons).toHaveCount(2);
  await sourceButtons.nth(0).click();
  const sourceDetail = page.locator('.task-record-source-detail');
  await expect(sourceDetail).toContainText('暂停仍需安装验证');
  await expect(sourceDetail).toContainText('当前保留版本');
  await sourceDetail.getByRole('button', { name: '返回收藏' }).click();
  await expect(sourceButtons.nth(0)).toBeFocused();
  await sourceButtons.nth(1).click();
  await expect(sourceDetail.getByRole('alert')).toContainText('原评论已删除或过期');
  await expect(sourceDetail).toContainText('A：仍缺安装证据');
  await sourceDetail.getByRole('button', { name: '返回收藏' }).click();
  expect(await museumReader!.evaluate(el => el === document.querySelector('[data-surface-contract="task-records-panel"]'))).toBe(true);
  expect((await (await sidecarFetch(`/api/yunbao/artifact/task-notes/${artifact.id}`)).json()).artifact).toEqual(fixed);
  await addComment('藏品：原评论删除后摘录仍可复用');
  const artifactComment = (await annotations()).find((item: any) => item.artifact_id === artifact.id);
  expect(artifactComment).toMatchObject({ artifact_id: artifact.id, content_id: fixed.content.experience.selection_id });
  await page.screenshot({ path: info.outputPath('record-comments-museum.png') });
  await page.getByRole('button', { name: '添加到对话', exact: true }).click();
  await page.getByRole('combobox', { name: '任务记录目标会话' }).click();
  await page.getByRole('option', { name: new RegExp(runs[0]) }).click();
  await page.getByRole('button', { name: '附到目标输入框', exact: true }).click();
  await expect(page.getByTestId('chat-input')).toHaveValue('保留原有未发送草稿');
  await expect(page.locator('.g2-task-record-attachment')).toHaveCount(1);
  expect(writes.filter(path => path.endsWith('/annotations'))).toHaveLength(3);
  expect(writes.filter(path => path.endsWith('/artifact/collect-task-notes'))).toHaveLength(1);
  expect(writes.filter(path => /\/(observations|update)$/.test(path))).toEqual([]);
  expect(sent.filter(message => message.type === 'chat_message' || message.text)).toEqual([]);
  expect(await (await sidecarFetch('/__record_fixture/calls')).json()).toEqual([]);
  for (let index = 0; index < runs.length; index++) {
    const saved = (await (await sidecarFetch(`/api/yunbao/task-notes/${runs[index]}`)).json()).document;
    expect(saved).toEqual(documents[index]);
    const state = await (await sidecarFetch(`/__record_fixture/state/${runs[index]}`)).json();
    expect(state.messages).toEqual([{ id: 'm-feedback', agent: 'User', text: '暂停仍需安装验证' }]);
  }
  await info.attach('scoped-comments', { body: JSON.stringify({ runs, annotations: await annotations(), collection: fixed, writes }), contentType: 'application/json' });
  await page.screenshot({ path: info.outputPath('record-comments-app-return.png') });
});

test('task records full App routes session and bound models through the real local organization service', async ({ tauriPage: host, page }, info) => {
  test.setTimeout(90_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser' || process.env.CLUTCH_E2E_RECORD_SERVICE !== '1', 'Requires isolated task-record-service.py; never a production sidecar');
  await waitForSidecarHealth();
  const fixtureProbe = await sidecarFetch('/__record_fixture/calls');
  expect(fixtureProbe.ok).toBe(true);
  expect(await fixtureProbe.json()).toEqual([]);
  await host.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(host, { browserMode: true });
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  const cases = [
    { run: 'record-session-run', agent: 'clutch-agent', model: 'record-session' },
    { run: 'record-bound-run', agent: 'record-bound-agent', model: 'record-bound' },
    { run: 'record-global-run', agent: 'clutch-agent', model: 'record-global' },
    { run: 'record-cli-run', agent: 'record-cli-agent', model: 'record-session' },
    { run: 'record-user-cancel', agent: 'clutch-agent', model: 'record-session' },
    { run: 'record-switch-cancel', agent: 'clutch-agent', model: 'record-session' },
  ];
  expect((await sidecarFetch('/__record_fixture/seed', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspace_id: workspace.id, run_ids: cases.map(item => item.run) }) })).ok).toBe(true);
  const modelIds = ['record-global', 'record-session', 'record-bound'];
  await page.route('**/api/models/config', route => route.fulfill({ json: {
    active_model_id: 'record-global', models: modelIds.map(id => ({ id, name: id, provider_id: 'custom', model_kind: 'chat', available: true, api_model: id, context_window: 32000 })),
    provider_catalog: { default_model_ids: { chat: 'record-global' }, providers: [] },
  } }));
  const agent = { description: '', markdownDoc: '', lastModified: '', avatar: '', deliverables: [], skills: [] };
  await page.route('**/api/agents', route => route.fulfill({ json: { agents: [
    { ...agent, id: 'record-bound-agent', name: '绑定模型验证', agentType: 'clutch', modelId: 'record-bound' },
    { ...agent, id: 'record-cli-agent', name: 'CLI 验证', agentType: 'claude-cli' },
  ] } }));
  const sent: unknown[] = [];
  await page.routeWebSocket('**/ws/runs/**', socket => socket.onMessage(data => sent.push(JSON.parse(String(data)))));
  const requests: any[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && /\/task-notes\/.*\/(update|cancel)$/.test(new URL(request.url()).pathname)) requests.push({ path: new URL(request.url()).pathname, body: request.postDataJSON() });
  });
  await page.evaluate(cases => {
    localStorage.setItem('clutch_active_agent_id', 'clutch-agent');
    for (const item of cases) {
      localStorage.setItem(`clutch_session_agent_${item.run}`, item.agent);
      localStorage.setItem(`clutch_session_flow_${item.run}`, '');
      if (item.run !== 'record-global-run') localStorage.setItem(`clutch_session_model_${item.run}`, 'record-session');
    }
  }, cases);
  await page.reload();
  const reader = page.locator('[data-surface-contract="task-records-panel"]');
  const calls = async () => (await sidecarFetch('/__record_fixture/calls')).json();
  for (const item of cases.slice(0, 4)) {
    await page.getByTestId(`sidebar-session-${item.run}`).click();
    await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', item.run);
    await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
    await expect(reader).toBeVisible();
    const organize = reader.getByRole('button', { name: '整理任务记录', exact: true });
    // Recording has its own callable model even when task execution uses CLI.
    await expect(organize).toBeEnabled();
    await organize.click();
    await expect(reader).toContainText(`${item.run} 待核验`);
    const saved = await (await sidecarFetch(`/api/yunbao/task-notes/${item.run}`)).json();
    expect(saved.document.entries[0].title).toBe(`${item.run} 待核验`);
    expect(requests.at(-1).body.model_id).toBe(item.model);
    const provider = (await calls()).at(-1);
    expect(provider.model).toBe(item.model);
    expect(provider.has_tools).toBe(false);
    expect(provider.material.sources.current_reference.agent_goal.title).toBe('补安装验证');
    const count = (await calls()).length;
    await reader.getByRole('button', { name: '刷新已保存记录', exact: true }).click();
    await expect(reader).toContainText(`${item.run} 待核验`);
    expect((await calls()).length).toBe(count);
    await page.getByRole('button', { name: /Close tab|关闭标签页/, exact: true }).click();
  }
  expect((await calls()).map((call: any) => call.model)).toEqual(['record-session', 'record-bound', 'record-global', 'record-session']);
  for (const [index, item] of cases.slice(4).entries()) {
    await page.getByTestId(`sidebar-session-${item.run}`).click();
    await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', item.run);
    await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
    await expect(reader.getByRole('button', { name: '整理任务记录', exact: true })).toBeEnabled();
    await reader.getByRole('button', { name: '整理任务记录', exact: true }).click();
    await expect.poll(async () => (await calls()).length).toBe(5 + index);
    if (index === 0) await reader.getByRole('button', { name: '取消整理', exact: true }).click();
    else await page.getByTestId('sidebar-session-record-session-run').click();
    await expect.poll(async () => (await calls()).at(-1).disconnected).toBe(true);
    await expect.poll(async () => (await (await sidecarFetch(`/api/yunbao/task-notes/${item.run}`)).json()).operation).toBeNull();
    const saved = await (await sidecarFetch(`/api/yunbao/task-notes/${item.run}`)).json();
    expect(saved.document).toBeNull();
    const original = await (await sidecarFetch(`/__record_fixture/state/${item.run}`)).json();
    expect(original.messages).toEqual([{ id: 'm-feedback', agent: 'User', text: '暂停仍需安装验证' }]);
    if (index === 0) await page.getByRole('button', { name: /Close tab|关闭标签页/, exact: true }).click();
  }
  expect(sent.filter((event: any) => event.type === 'chat_message')).toHaveLength(0);
  expect(requests.filter(item => item.path.endsWith('/update'))).toHaveLength(6);
  for (const item of cases.slice(4)) {
    const update = requests.find(request => request.path === `/api/yunbao/task-notes/${item.run}/update`);
    const cancel = requests.find(request => request.path === `/api/yunbao/task-notes/${item.run}/cancel`);
    expect(cancel.body.request_id).toBe(update.body.request_id);
  }
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', 'record-session-run');
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  await expect(reader).toContainText('record-session-run 待核验');
  expect((await calls()).length).toBe(6);
  await info.attach('record-service-chain', { body: JSON.stringify({ requests, providerCalls: await calls() }), contentType: 'application/json' });
  await page.screenshot({ path: info.outputPath('record-app-saved.png') });
});

test('task records full App reuses unorganized trace through real collection and original side chat and composer', async ({ page }, info) => {
  test.setTimeout(90_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser' || process.env.CLUTCH_E2E_RECORD_SERVICE !== '1', 'Requires isolated task-record-service.py');
  await waitForSidecarHealth();
  const run = `trace-reuse-${Date.now()}`;
  const post = async (path: string, body: unknown) => {
    const response = await sidecarFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect(response.ok, await response.clone().text()).toBe(true); return response.json();
  };
  await post('/api/workspaces', { path: process.env.CLUTCH_E2E_SANDBOX });
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  await post('/__record_fixture/seed', { workspace_id: workspace.id, run_ids: [run] });
  await post('/api/preferences/language', { language: 'zh' });
  await page.route('**/api/models/config', route => route.fulfill({ json: { active_model_id: 'record-session', models: [
    { id: 'record-session', name: 'record-session', provider_id: 'custom', model_kind: 'chat', available: true, api_model: 'record-session', context_window: 32000 },
  ], provider_catalog: { default_model_ids: { chat: 'record-session' }, providers: [] } } }));
  await page.route('**/api/agents', route => route.fulfill({ json: { agents: [] } }));
  await page.addInitScript(run => {
    localStorage.setItem('clutch_active_agent_id', 'clutch-agent');
    localStorage.setItem(`clutch_session_agent_${run}`, 'clutch-agent');
    localStorage.setItem(`clutch_session_flow_${run}`, '');
    localStorage.setItem(`clutch_session_model_${run}`, 'record-session');
  }, run);
  const sent: any[] = [], scratchRequests: any[] = [];
  await page.routeWebSocket('**/ws/runs/**', socket => socket.onMessage(data => sent.push(JSON.parse(String(data)))));
  await page.route('**/api/yunbao/chat/scratch/stream', async route => {
    const body = route.request().postDataJSON(); scratchRequests.push(body);
    await route.fulfill({ contentType: 'application/x-ndjson', body: JSON.stringify({ request_id: body.request_id, turn_id: 'trace-side-turn', message_id: 'trace-side-answer', seq: 1, lifecycle: 'sealed', kind: 'completed', reply: '还需安装验证，不代表已经修好。' }) + '\n' });
  });
  await page.goto('http://localhost:3000');
  await page.getByTestId(`sidebar-session-${run}`).click();
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', run);
  await page.getByTestId('chat-input').fill('原有未发送草稿');
  const openTrace = async () => {
    await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
    await page.getByRole('tablist', { name: '任务记录视图' }).getByRole('tab', { name: '复盘', exact: true }).click();
    await openRecordIndex(page);
    const trace = page.getByRole('region', { name: '任务轨迹' });
    const position = trace.locator('.task-trace-position').first();
    if (await position.getAttribute('aria-expanded') !== 'true') await position.click();
    await trace.getByRole('button', { name: '使用这份来源', exact: true }).click();
  };
  await openTrace();
  const preview = page.getByRole('dialog');
  await expect(preview).toContainText('暂停仍需安装验证');
  const collected = page.waitForResponse(response => response.url().endsWith('/api/yunbao/artifact/collect-task-notes'));
  await preview.getByRole('button', { name: '收藏到博物馆', exact: true }).click();
  await expect(preview).toContainText('已收藏到博物馆');
  const { artifact } = await (await collected).json();
  await preview.getByRole('button', { name: '在侧聊中核查', exact: true }).click();
  await expect(page.locator('[data-side-chat-surface="panel"]')).toBeVisible();
  await expect(page.locator('.sc-input')).toBeFocused();
  await page.locator('.sc-input').fill('针对这条反馈，缺什么证据？');
  await page.locator('.sc-input').press('Enter');
  await expect(page.locator('.g2-side-chat-transcript')).toContainText('还需安装验证');
  expect(scratchRequests).toHaveLength(1);
  const material = scratchRequests[0].task_note_materials[0];
  expect(material.experience.context).toMatchObject({ kind: 'trace', run_id: run });
  expect(material.experience.sources[0].key).toEqual({ kind: 'message', run_id: run, message_id: 'm-feedback' });
  await openTrace();
  await preview.getByRole('button', { name: '附到当前输入框', exact: true }).click();
  await expect(page.getByTestId('chat-input')).toHaveValue('原有未发送草稿');
  await expect(page.locator('.g2-task-record-attachment')).toHaveCount(1);
  expect(sent.filter(item => item.type === 'chat_message')).toHaveLength(0);
  expect((await (await sidecarFetch(`/api/yunbao/task-notes/${run}`)).json()).document).toBeNull();
  expect(await (await sidecarFetch('/__record_fixture/calls')).json()).toEqual([]);
  await page.screenshot({ path: info.outputPath('trace-app-original-composer.png') });
  await page.reload();
  await page.getByTestId('nav-museum').click();
  await page.locator(`[data-museum-artifact-id="${artifact.id}"] .g2-museum-card`).click();
  await expect(preview).toContainText('轨迹捕获于');
  await expect(preview).toContainText('暂停仍需安装验证');
  await expect(page.locator('iframe')).toHaveCount(0);
  expect((await (await sidecarFetch(`/api/yunbao/task-notes/${run}`)).json()).document).toBeNull();
});

test('task records local update adds a normal stage while preserving the goal and unresolved branch', async ({ page }, info) => {
  test.setTimeout(90_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser' || process.env.CLUTCH_E2E_RECORD_SERVICE !== '1', 'Requires isolated task-record-service.py');
  await waitForSidecarHealth();
  const run = `record-story-evolution-local-${Date.now()}`;
  const post = async (path: string, body: unknown) => {
    const response = await sidecarFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect(response.ok, await response.clone().text()).toBe(true); return response.json();
  };
  await post('/api/workspaces', { path: process.env.CLUTCH_E2E_SANDBOX });
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  await post('/__record_fixture/seed', { workspace_id: workspace.id, run_ids: [run] });
  await post('/api/preferences/language', { language: 'zh' });
  const read = async () => (await (await sidecarFetch(`/api/yunbao/task-notes/${run}`)).json()).document;
  const calls = async () => (await (await sidecarFetch('/__record_fixture/calls')).json()).filter((call: any) => call.material?.sources.run_id === run);
  await page.route('**/api/models/config', route => route.fulfill({ json: { active_model_id: 'record-session', models: [
    { id: 'record-session', name: 'record-session', provider_id: 'custom', model_kind: 'chat', available: true, api_model: 'record-session', context_window: 32000 },
  ], provider_catalog: { default_model_ids: { chat: 'record-session' }, providers: [] } } }));
  await page.route('**/api/agents', route => route.fulfill({ json: { agents: [] } }));
  await page.addInitScript(run => {
    localStorage.setItem('clutch_active_agent_id', 'clutch-agent');
    localStorage.setItem(`clutch_session_agent_${run}`, 'clutch-agent');
    localStorage.setItem(`clutch_session_flow_${run}`, '');
    localStorage.setItem(`clutch_session_model_${run}`, 'record-session');
  }, run);
  const sent: unknown[] = [], errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/ws/runs/**', socket => socket.onMessage(data => sent.push(JSON.parse(String(data)))));
  await page.goto('http://localhost:3000');
  await page.getByTestId(`sidebar-session-${run}`).click();
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  const reader = page.locator('[data-surface-contract="task-records-panel"]');
  await reader.getByRole('button', { name: '整理任务记录', exact: true }).click();
  await expect(reader.locator('.task-evolution-overview-scroll')).toBeVisible();
  const first = await read();
  expect(first.revision).toBe(1);
  await post(`/__record_fixture/advance-story/${run}`, {});
  await page.reload();
  await page.getByTestId(`sidebar-session-${run}`).click();
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  await page.getByTestId('chat-input').fill('保留原草稿，不发送');
  await reader.locator('.task-record-range > summary').click();
  await reader.getByRole('button', { name: '选择一段对话', exact: true }).click();
  const ranges = reader.getByRole('list', { name: '可选择的对话' });
  await expect(ranges.locator('li')).toHaveCount(5);
  const last = ranges.locator('li').last();
  await last.getByRole('button', { name: /^设为开始/ }).click();
  await last.getByRole('button', { name: /^设为结束/ }).click();
  expect(await calls()).toHaveLength(1); // Selection itself does not generate.
  await reader.getByRole('button', { name: '更新记录', exact: true }).click();
  await expect(reader.locator('.task-evolution-overview-scroll')).toContainText('本段回归结果');
  const second = await read();
  expect(second.revision).toBe(2);
  expect(second.entries).toEqual(first.entries);
  expect(second.evolution.nodes.slice(0, -1)).toEqual(first.evolution.nodes);
  expect(second.evolution.summaries).toEqual(first.evolution.summaries);
  const node = second.evolution.nodes.at(-1);
  expect(node.kind).toBe('stage'); expect(node.origin_node_id).toBeNull();
  expect(second.evolution.mainline).toEqual([...first.evolution.mainline, node.id]);
  const callsAfter = await calls();
  expect(callsAfter).toHaveLength(2);
  expect(callsAfter[1].material.partial_update).toBe(true);
  expect(callsAfter[1].material.sources.source_range.first_message_id).toBe('m-tool-b');
  expect(callsAfter[1].material.sources.source_range.last_message_id).toBe('m-tool-b');
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.locator('.g2-workspace-panel').getByRole('button', { name: /^(Expand|展开)$/ }).click();
  await reader.locator('.task-evolution-overview-scroll').scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('local-overview-1440.png') });
  await page.getByRole('tab', { name: '脉络', exact: true }).click();
  const stage = reader.locator(`[data-evolution-node="${node.id}"]`);
  await stage.click();
  await expect(stage).toHaveAttribute('data-kind', 'stage');
  await expect(stage).toHaveAttribute('aria-expanded', 'true');
  const linked = reader.locator('.task-execution-associated');
  await linked.locator('summary').click();
  await expect(linked).toContainText('查看这 1 轮');
  await expect(linked.locator('[data-execution-round="turn-b"]')).toBeVisible();
  await linked.locator('[data-execution-round="turn-b"] .task-execution-toggle').click();
  await expect(linked.locator('[data-execution-round="turn-b"] [data-execution-item]')).toContainText(['Bash · 自动回归']);
  await stage.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('local-path-1440.png') });
  await reader.locator(`[data-evolution-source-of="${node.id}"]`).click();
  const tool = page.locator('[data-turn-id="turn:assistant:turn-b"] [data-tool-id="tool-b"]');
  await expect(tool.locator('.tl-car')).toHaveAttribute('aria-expanded', 'true');
  await expect(tool.getByTestId('bash-tool-body')).toBeVisible();
  await expect(page.getByTestId('chat-input')).toHaveValue('保留原草稿，不发送');
  if (!await reader.isVisible()) await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  await page.getByRole('tab', { name: '复盘', exact: true }).click();
  for (const title of ['准备纠偏', '更正这段记录', '整理为项目经验']) {
    await expect(reader.getByRole('button', { name: new RegExp(`^${title}`) })).toBeVisible();
  }
  await page.setViewportSize({ width: 438, height: 960 });
  expect(await reader.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath('local-review-438.png') });
  expect(await read()).toEqual(second); expect(await calls()).toHaveLength(2);
  expect(sent).toEqual([]); expect(errors).toEqual([]);
  await info.attach('local-update-story', { body: JSON.stringify({ first, second, providerCalls: callsAfter }), contentType: 'application/json' });
});

test('task records full App continuous story preserves failures, observations and fixed material across two updates', async ({ page }, info) => {
  test.setTimeout(90_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser' || process.env.CLUTCH_E2E_RECORD_SERVICE !== '1', 'Requires isolated task-record-service.py');
  await waitForSidecarHealth();
  const run = `record-story-${Date.now()}`;
  const post = async (path: string, body: unknown) => {
    const response = await sidecarFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect(response.ok, await response.clone().text()).toBe(true); return response.json();
  };
  await post('/api/workspaces', { path: process.env.CLUTCH_E2E_SANDBOX });
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  await post('/__record_fixture/seed', { workspace_id: workspace.id, run_ids: [run] });
  await post('/api/preferences/language', { language: 'zh' });
  const read = async () => (await (await sidecarFetch(`/api/yunbao/task-notes/${run}`)).json()).document;
  const calls = async () => (await (await sidecarFetch('/__record_fixture/calls')).json()).filter((call: any) => call.material?.sources.run_id === run);
  await page.route('**/api/models/config', route => route.fulfill({ json: { active_model_id: 'record-session', models: [
    { id: 'record-session', name: 'record-session', provider_id: 'custom', model_kind: 'chat', available: true, api_model: 'record-session', context_window: 32000 },
  ], provider_catalog: { default_model_ids: { chat: 'record-session' }, providers: [] } } }));
  await page.route('**/api/agents', route => route.fulfill({ json: { agents: [] } }));
  await page.addInitScript(run => {
    localStorage.setItem('clutch_active_agent_id', 'clutch-agent');
    localStorage.setItem(`clutch_session_agent_${run}`, 'clutch-agent');
    localStorage.setItem(`clutch_session_flow_${run}`, '');
    localStorage.setItem(`clutch_session_model_${run}`, 'record-session');
  }, run);
  const sent: any[] = [];
  await page.routeWebSocket('**/ws/runs/**', socket => socket.onMessage(data => sent.push(JSON.parse(String(data)))));
  await page.goto('http://localhost:3000');
  await page.getByTestId(`sidebar-session-${run}`).click();
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', run);
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  const reader = page.locator('[data-surface-contract="task-records-panel"]');
  await expect(reader).toBeVisible();
  expect(await calls()).toHaveLength(0);
  await reader.getByRole('button', { name: '整理任务记录', exact: true }).click();
  await expect(reader).toContainText('自动回归失败，暂停问题尚未核验');
  const first = await read();
  expect(first.revision).toBe(1);
  expect(first.entries).toHaveLength(1);
  // Recover beside the failure without repeating generation or replacing the
  // saved story. The transport failure is deliberate, not Provider evidence.
  const updateUrl = `**/api/yunbao/task-notes/${run}/update`;
  await page.route(updateUrl, route => route.abort('failed'));
  await reader.getByRole('button', { name: '更新记录', exact: true }).click();
  const feedback = reader.locator('.task-record-feedback');
  await expect(feedback).toContainText('整理未确认');
  await expect(feedback).toHaveAttribute('aria-live', 'assertive');
  await expect(feedback.getByRole('button', { name: '刷新已保存记录', exact: true })).toBeEnabled();
  await expect(reader.getByRole('button', { name: '刷新已保存记录', exact: true })).toHaveCount(1);
  await expect(reader).toContainText('自动回归失败，暂停问题尚未核验');
  expect(await calls()).toHaveLength(1);
  await page.screenshot({ path: info.outputPath('record-update-failure-wide.png') });
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 438, height: 760 });
  await expect(feedback.getByRole('button', { name: '刷新已保存记录', exact: true })).toBeInViewport();
  expect(await feedback.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('record-update-failure-438.png') });

  let reads = 0;
  const readUrl = `**/api/yunbao/task-notes/${run}`;
  await page.route(readUrl, route => {
    expect(route.request().method()).toBe('GET');
    reads++;
    return reads === 1
      ? route.fulfill({ status: 503, json: { detail: { code: 'HTTP_ERROR', message_zh: '读取暂时失败，已有记录仍保留' } } })
      : route.continue();
  });
  await feedback.getByRole('button', { name: '刷新已保存记录', exact: true }).click();
  await expect(feedback).toContainText('读取暂时失败');
  await expect(reader).toContainText('自动回归失败，暂停问题尚未核验');
  expect(reads).toBe(1);
  await feedback.getByRole('button', { name: '刷新已保存记录', exact: true }).click();
  await expect(feedback).toHaveCount(0);
  expect(reads).toBe(2);
  await expect(reader.getByRole('group', { name: '记录管理' }).getByRole('button', { name: '刷新已保存记录', exact: true })).toBeEnabled();
  expect(await calls()).toHaveLength(1);
  expect(await read()).toEqual(first);
  expect(sent.filter(event => event.type === 'chat_message')).toHaveLength(0);
  await page.unroute(readUrl);
  await page.unroute(updateUrl);
  await page.setViewportSize(viewport);
  await openRecordItems(page);
  const measurementToggle = reader.getByText('最近一次已保存整理 · 请求计量', { exact: true });
  await expect(reader.getByRole('group', { name: '已保存模型请求' })).toHaveCount(0);
  await measurementToggle.click();
  const measurement = reader.getByRole('group', { name: '已保存模型请求' });
  await expect(measurement).toContainText('已保留 1 项');
  await measurement.locator('summary').click();
  await expect(measurement).toContainText('task_record_update');
  await expect(measurement).toContainText('用量未返回，不能按 0 计算');
  expect(await calls()).toHaveLength(1);
  await measurementToggle.click();
  const issue = reader.locator(`[data-task-note-entry="${first.entries[0].id}"]`);
  await issue.locator('summary').first().click();
  await expect(issue).toContainText('据助手回复，尚待核实');
  await expect(issue).toContainText('修复 A 的测试失败');
  await issue.locator('.g2-checkbox').click();
  await expect(issue.getByRole('checkbox')).toBeChecked();
  // Capture before the second update: the existing composer must keep this
  // fixed version while the live reader changes, not silently replace it.
  await reader.getByRole('button', { name: '添加到对话', exact: true }).click();
  const preview = page.getByRole('dialog', { name: '任务记录 · 1 项', exact: true });
  await expect(preview).toBeVisible();
  await preview.getByRole('button', { name: '附到当前输入框', exact: true }).click();
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  await reader.getByRole('button', { name: '添加观察', exact: true }).click();
  await reader.getByLabel(/^人工观察/).fill('观察：不要把授权继续当作安装验收');
  await reader.getByRole('button', { name: '保存观察', exact: true }).click();
  await expect(reader).toContainText('观察已保存');
  const withObservation = await read();
  expect(withObservation.revision).toBe(2);
  const manual = withObservation.entries.find((entry: any) => entry.origin === 'manual');
  expect(manual).toBeTruthy();
  const rowHandle = await issue.elementHandle();
  await post(`/__record_fixture/advance-story/${run}`, {});
  await reader.getByRole('button', { name: '刷新已保存记录', exact: true }).click();
  await expect(reader.getByRole('button', { name: '更新记录', exact: true })).toBeEnabled();
  expect(await calls()).toHaveLength(1);
  await reader.getByRole('button', { name: '更新记录', exact: true }).click();
  // The interrupted request still targets revision 1. A later observation
  // must invalidate it before a new explicit update can use revision 2.
  await expect(feedback).toContainText('任务记录已有变化，请重新核对');
  expect(await read()).toEqual(withObservation);
  expect(await calls()).toHaveLength(1);
  await reader.getByRole('button', { name: '更新记录', exact: true }).click();
  await expect(issue).toContainText('已有自动回归，安装验证仍缺');
  expect(await rowHandle!.evaluate(el => el.isConnected)).toBe(true);
  await expect(issue.locator('details').first()).toHaveAttribute('open', '');
  await expect(issue).toContainText('修复 A 的测试失败');
  await expect(issue).toContainText('修复 B 的定向回归通过');
  await expect(issue).toContainText('当前判断与剩余疑问 · 待核验');
  await expect(reader).toContainText('选中内容已变化，请重新核对');
  const second = await read();
  expect(second.id).toBe(first.id);
  expect(second.revision).toBe(3);
  expect(second.entries).toHaveLength(2);
  expect(second.entries[1]).toEqual(manual);
  expect(second.entries[0].requirements).toEqual(first.entries[0].requirements);
  expect(second.entries[0].attempts[0]).toEqual(first.entries[0].attempts[0]);
  expect(second.entries[0].reviews[0]).toEqual(first.entries[0].reviews[0]);
  expect(second.entries[0].reviews.at(-1).state).toBe('needs_check');
  const provider = (await calls())[1];
  expect(JSON.stringify(provider.material)).not.toContain('last_update_measurement');
  expect(JSON.stringify(provider.material)).not.toContain('task_record_update');
  // The generation input replaces exact source objects with reference IDs.
  // Resolve those IDs before comparing every saved field and source excerpt.
  const references = new Map(provider.material.sources.sources
    .filter((source: any) => source.reference_id)
    .map((source: any) => [source.reference_id, { key: source.key, excerpt: source.text }]));
  const existingEntries = JSON.parse(JSON.stringify(provider.material.existing_entries), (key, value) => (
    key === 'sources' && Array.isArray(value) ? value.map(source => {
      if (typeof source !== 'string') return source;
      expect(references.has(source)).toBe(true);
      return references.get(source);
    }) : value
  ));
  expect(existingEntries).toEqual(withObservation.entries);
  expect(JSON.stringify(provider.material.sources)).toContain('失败断言：stop 未收尾');
  expect(JSON.stringify(provider.material.sources)).toContain('5 passed');
  expect(provider.has_tools).toBe(false);
  await page.getByRole('button', { name: /^预览任务记录/ }).click();
  await expect(preview).toBeVisible();
  await expect(preview).toContainText('自动回归失败，暂停问题尚未核验');
  await expect(preview).not.toContainText('修复 B 的定向回归通过');
  await preview.getByRole('button', { name: '关闭', exact: true }).click();
  await reader.getByRole('button', { name: '已核对当前内容', exact: true }).click();
  await reader.getByRole('button', { name: '收藏选中事项', exact: true }).click();
  const collectedResponse = page.waitForResponse(response => response.url().endsWith('/api/yunbao/artifact/collect-task-notes') && response.request().method() === 'POST');
  await preview.getByRole('button', { name: '收藏到博物馆', exact: true }).click();
  await expect(preview.getByRole('button', { name: '已收藏到博物馆', exact: true })).toBeDisabled();
  const { artifact } = await (await collectedResponse).json();
  await preview.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByTestId('chat-input').fill('只补安装验证，保留此前失败证据');
  await page.getByTestId('nav-museum').click();
  const museumSearch = page.getByRole('textbox', { name: '搜索藏品标题', exact: true });
  await museumSearch.fill(artifact.title);
  await page.locator(`[data-museum-artifact-id="${artifact.id}"] .g2-museum-card`).click();
  const collection = page.getByRole('dialog');
  await expect(collection).toContainText('已有自动回归，安装验证仍缺');
  await collection.locator('[data-task-note-entry] summary').first().click();
  await expect(collection).toContainText('修复 A 的测试失败');
  await expect(collection).toContainText('修复 B 的定向回归通过');
  await expect(collection.getByText('最近一次已保存整理 · 请求计量', { exact: true })).toHaveCount(0);
  await expect(page.locator('iframe')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('record-story-collection.png') });
  // One continuous story, not a newly seeded comment fixture: annotate the
  // collected second revision, then return it beside the first fixed material.
  const quote = '已有自动回归，安装验证仍缺';
  const commentContent = collection.locator('[data-task-record-comment-content]').filter({ visible: true }).first();
  await commentContent.evaluate((el, quote) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const start = node.textContent?.indexOf(quote) ?? -1;
      if (start < 0) continue;
      const range = document.createRange(); range.setStart(node, start); range.setEnd(node, start + quote.length);
      const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); return;
    }
    throw new Error('Second-revision evidence is missing from the collected record');
  }, quote);
  await commentContent.dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: '评论', exact: true }).click();
  const commentEditor = page.getByRole('dialog', { name: '评论所选内容' });
  await commentEditor.getByPlaceholder('添加评论…').fill('复核：只补安装证据，不重做已通过回归');
  const commentSaved = page.waitForResponse(response => response.url().endsWith('/annotations') && response.request().method() === 'POST');
  await commentEditor.getByRole('button', { name: '保存', exact: true }).click();
  expect((await commentSaved).ok()).toBe(true);
  await expect(commentEditor).toHaveCount(0);
  const annotations = (await (await sidecarFetch('/api/yunbao/annotations')).json()).annotations;
  const annotation = annotations.find((item: any) => item.artifact_id === artifact.id);
  expect(annotation).toMatchObject({ source_type: 'artifact', artifact_id: artifact.id,
    content_id: second.entries[0].id, quote, comment: '复核：只补安装证据，不重做已通过回归' });
  expect(await read()).toEqual(second); // A collection comment cannot edit the live record.
  await page.keyboard.press('Escape');
  await expect(collection).toHaveCount(0);
  await expect(museumSearch).toHaveValue(artifact.title);
  await page.locator(`[data-museum-artifact-id="${artifact.id}"] .g2-museum-card`).click();
  await collection.locator('[data-task-note-entry] summary').first().click();
  await collection.locator('[data-task-record-comments] > summary').click();
  const savedComment = collection.locator('.g2-saved-annotation');
  await expect(savedComment).toHaveCount(1);
  await savedComment.getByRole('button', { name: '附到输入', exact: true }).click();
  const commentPreview = page.getByRole('dialog', { name: '任务记录 · 经验', exact: true });
  await expect(commentPreview).toContainText(quote);
  await expect(commentPreview).toContainText(annotation.comment);
  await commentPreview.getByRole('combobox', { name: '任务记录目标会话' }).click();
  await page.getByRole('option', { name: new RegExp(run) }).click();
  await commentPreview.getByRole('button', { name: '附到目标输入框', exact: true }).click();
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', run);
  await expect(page.getByTestId('chat-input')).toHaveValue('只补安装验证，保留此前失败证据');
  await expect(page.locator('.g2-task-record-attachment')).toHaveCount(2);
  const attachments = page.locator('.g2-task-record-attachment');
  await attachments.nth(0).click();
  await expect(preview).toContainText('自动回归失败，暂停问题尚未核验');
  await expect(preview).not.toContainText('修复 B 的定向回归通过');
  await preview.getByRole('button', { name: '关闭', exact: true }).click();
  await attachments.nth(1).click();
  await expect(commentPreview).toContainText(quote);
  await expect(commentPreview).toContainText(annotation.comment);
  await commentPreview.getByRole('button', { name: '关闭', exact: true }).click();
  expect(await calls()).toHaveLength(2);
  expect(sent.filter(event => event.type === 'chat_message')).toHaveLength(0);
  const fixedCollection = (await (await sidecarFetch(`/api/yunbao/artifact/task-notes/${artifact.id}`)).json()).artifact;
  expect(fixedCollection).toEqual(artifact); // Comments are separate; the collected snapshot stays fixed.
  await page.reload();
  await page.getByTestId(`sidebar-session-${run}`).click();
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', run);
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  await expect(reader).toContainText('已有自动回归，安装验证仍缺');
  await openRecordItems(page);
  await measurementToggle.click();
  await expect(reader).toContainText('保存修订 3');
  await expect(measurement).toContainText('已保留 1 项');
  await measurement.locator('summary').click();
  await expect(measurement).toContainText('task_record_update');
  await page.screenshot({ path: info.outputPath('record-update-measurement.png') });
  expect(await read()).toEqual(second);
  expect(sent.filter(event => event.type === 'chat_message')).toHaveLength(0);
  expect(await calls()).toHaveLength(2);
  await info.attach('continuous-record-story', { body: JSON.stringify({ first, second, providerCalls: await calls() }), contentType: 'application/json' });
  await page.screenshot({ path: info.outputPath('record-story-reloaded.png') });
  // Continue the same persisted record through the real scratch API/localhost
  // model and original handoff. No browser mock for either model response.
  const mainBeforeDiscussion = (await (await sidecarFetch(`/__record_fixture/state/${run}`)).json()).messages;
  await issue.locator(':scope > label').click();
  await reader.getByRole('button', { name: '在侧聊中核查', exact: true }).click();
  const sidechat = page.locator('[data-side-chat-surface="panel"]');
  await expect(sidechat).toBeVisible();
  await sidechat.locator('.sc-input').fill('下一步应该补哪一项验证？');
  await sidechat.locator('.sc-input').press('Enter');
  await expect(sidechat.locator('.g2-side-chat-transcript')).toContainText('保留修复 A 的失败证据');
  const allCalls = async () => (await (await sidecarFetch('/__record_fixture/calls')).json());
  const sideCalls = (await allCalls()).filter((call: any) => call.kind === 'sidechat' && call.prompt.includes(run));
  expect(sideCalls).toHaveLength(1);
  expect(sideCalls[0].prompt).toContain('修复 B 的定向回归通过');
  expect(sideCalls[0].has_tools).toBe(false);
  expect(await read()).toEqual(second); // Discussion alone does not write records.
  await sidechat.getByRole('checkbox', { name: '选择第 2 段侧聊' }).locator('..').click();
  await sidechat.getByRole('button', { name: '预览选中 1 段' }).click();
  await page.getByRole('button', { name: '保存为任务观察', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText(`目标任务：${run}`);
  await page.getByRole('button', { name: '确认保存观察', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('已保存为任务观察');
  const observed = await read();
  expect(observed.revision).toBe(4);
  expect(observed.entries.slice(0, 2)).toEqual(second.entries);
  const observation = observed.entries[2];
  expect(JSON.stringify(observation)).toContain('侧聊回答（未经核验）');
  expect(JSON.stringify(observation)).toContain(first.entries[0].id);
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  await expect(reader).toContainText('侧聊核查：自动回归不能代替安装验证');
  for (const id of [second.entries[0].id, observation.id]) {
    const row = reader.locator(`[data-task-note-entry="${id}"]`);
    if (!await row.getByRole('checkbox').isChecked()) await row.locator(':scope > label').click();
  }
  const confirmations: any[] = [], summaries: any[] = [];
  let rejectConfirmation = true;
  await page.route('**/api/sessions', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const body = route.request().postDataJSON();
    expect(body.handoff_from).toBe(run);
    confirmations.push(body);
    if (rejectConfirmation) return route.fulfill({ status: 503, json: { detail: { message: '连续故事：创建暂时失败' } } });
    return route.continue();
  });
  page.on('request', request => { if (new URL(request.url()).pathname.endsWith('/handoff/summary')) summaries.push(request.postDataJSON()); });
  await reader.getByRole('button', { name: '准备交接', exact: true }).click();
  await page.getByRole('button', { name: `用于当前任务交接 · ${run}`, exact: true }).click();
  const handoffPlan = page.getByRole('group', { name: '任务计划', exact: true }).getByRole('textbox');
  await expect(handoffPlan).toHaveValue('只验证暂停');
  await handoffPlan.fill('只补安装验证；保留失败尝试与未经核验的侧聊观察');
  await page.getByRole('button', { name: '开始交接', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('连续故事：创建暂时失败');
  await expect(handoffPlan).toHaveValue('只补安装验证；保留失败尝试与未经核验的侧聊观察');
  rejectConfirmation = false;
  await page.getByRole('button', { name: '开始交接', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(confirmations).toHaveLength(2);
  expect(confirmations[1].run_id).toBe(confirmations[0].run_id);
  const target = confirmations[1].run_id;
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', target);
  const history = (await (await sidecarFetch('/api/runs/history')).json()).runs;
  expect(history.filter((row: any) => row.run_id === target)).toHaveLength(1);
  const targetRecord = history.find((row: any) => row.run_id === target);
  const handoff = JSON.parse(targetRecord.handoff_summary);
  expect(targetRecord.handoff_from).toBe(run);
  expect(summaries).toHaveLength(1);
  expect(handoff.refs.task_note_materials).toEqual(summaries[0].task_note_materials);
  const handoffFile = readFileSync(resolve(process.env.CLUTCH_E2E_SANDBOX!, handoff.refs.handoff_file), 'utf8');
  for (const text of ['修复 A 的测试失败', '修复 B 的定向回归通过', '侧聊回答（未经核验）', '只补安装验证']) expect(handoffFile).toContain(text);
  expect(await read()).toEqual(observed);
  expect(await calls()).toHaveLength(2); // Retry confirmation is not another organization request.
  expect((await allCalls()).filter((call: any) => call.kind === 'handoff' && call.prompt.includes(run))).toHaveLength(1);
  expect((await (await sidecarFetch(`/__record_fixture/state/${run}`)).json()).messages).toEqual(mainBeforeDiscussion);
  expect(sent.filter(event => event.type === 'chat_message')).toHaveLength(0);
  await info.attach('continuous-record-handoff', { body: JSON.stringify({ observed, sideCalls, summaries, confirmations, handoff }), contentType: 'application/json' });
  await page.screenshot({ path: info.outputPath('record-story-handoff-target.png') });
});

for (const [discuss, newSession] of [[false, false], [true, false], [false, true]]) test(`museum fixed experience returns to the ${newSession ? 'new' : 'existing'} App session ${discuss ? 'via record side chat' : 'directly'} without sending or making a new owner`, async ({tauriPage:host,page},info) => {
  test.setTimeout(60_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser', 'Isolated App and real collection store, no provider calls');
  await waitForSidecarHealth();
  await host.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(host, {browserMode:true});
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  const runId = 'collection-target';
  const session = { run_id: runId, workspace_id: workspace.id, title: '收藏回用目标', workflow_id: '', status: 'idle', started_at: '2026-09-12' };
  const messages = [{ id: 'm-1', agent: 'User', text: '保留原任务' }];
  const sent: unknown[] = [];
  const scratchRequests: any[] = [];
  const observations: any[] = [];
  await page.route(`**/api/yunbao/task-notes/${runId}`, route => route.fulfill({ json: { document: null } }));
  await page.route(`**/api/yunbao/task-notes/${runId}/observations`, route => {
    observations.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: { document: null } });
  });
  await page.route('**/api/yunbao/chat/scratch/stream', route => {
    const body = route.request().postDataJSON(); scratchRequests.push(body);
    return route.fulfill({ contentType: 'application/x-ndjson', body: JSON.stringify({ request_id: body.request_id, turn_id: 'side-turn', message_id: 'side-answer', seq: 1, lifecycle: 'sealed', kind: 'completed', reply: '测试通过不等于安装验收；需要补充原始证据。' }) + '\n' });
  });
  await page.route('**/api/runs/history*', route => route.fulfill({ json: { runs: [session] } }));
  await page.route(`**/api/runs/${runId}/runtime`, route => route.fulfill({ json: {
    run_id: runId, runtime: 'clutch', runtime_ref: null,
  } }));
  await page.route(`**/api/runs/${runId}/state`, route => route.fulfill({ json: { run_id: runId, state: { ...session, terminal_logs: [], messages } } }));
  await page.routeWebSocket('**/ws/runs/**', socket => { socket.onMessage(data => sent.push(JSON.parse(String(data)))); });
  const response = await sidecarFetch('/api/yunbao/artifact/collect-task-notes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    request_id: `browser-collection-${Date.now()}`, title: '可追溯的核验经验', room: '', kind: 'experience', experience: {
      selection_id: 'manual-experience', context: { kind: 'live', run_id: runId, document_id: 'old-record', revision: 1 },
      origin: 'user_selection', text: '测试通过不等于安装验收；保留失败尝试。', sources: [],
    },
  }) });
  expect(response.ok).toBe(true);
  const { artifact } = await response.json();
  await page.reload();
  await page.getByTestId(`sidebar-session-${runId}`).click();
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', runId);
  await page.getByTestId('chat-input').fill('原有未发送草稿');
  await page.getByTestId('nav-museum').click();
  await page.locator(`[data-museum-artifact-id="${artifact.id}"] .g2-museum-card`).click();
  await expect(page.getByRole('dialog')).toContainText('测试通过不等于安装验收');
  await expect(page.locator('iframe')).toHaveCount(0);
  if (discuss) {
    await page.getByRole('button', { name: '在侧聊中核查', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('[data-side-chat-surface="panel"]')).toBeVisible();
    await expect(page.locator('.sc-input')).toBeFocused();
    await page.locator('.sc-input').fill('这条经验是否有完整证据？');
    await page.locator('.sc-input').press('Enter');
    await expect(page.locator('.g2-side-chat-transcript')).toContainText('需要补充原始证据');
    expect(scratchRequests).toHaveLength(1);
    expect(scratchRequests[0].task_note_materials[0].experience.context).toEqual({ kind: 'collection', artifact_id: artifact.id });
    await page.getByRole('checkbox', { name: '选择第 2 段侧聊' }).locator('..').click();
    await page.getByRole('button', { name: '预览选中 1 段' }).click();
    await page.getByRole('button', { name: '保存为任务观察', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('目标任务：收藏回用目标');
    expect(observations).toHaveLength(0);
    await page.getByRole('button', { name: '确认保存观察', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('已保存为任务观察');
    expect(observations).toHaveLength(1);
    expect(observations[0].text).toContain('侧聊回答（未经核验）');
    expect(observations[0].sources).toEqual([{ key: { kind: 'artifact', artifact_id: artifact.id, content_id: 'manual-experience' }, excerpt: '' }]);
    expect(observations[0].document_id).toBeNull();
    expect(sent.filter((message: any) => message.type === 'chat_message')).toHaveLength(0);
    await page.getByRole('button', { name: '选择其他对话' }).click();
  } else await page.getByRole('button', { name: '添加到对话', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await page.getByRole('combobox', { name: '任务记录目标会话' }).click();
  await page.getByRole('option', { name: newSession ? '新会话 · 当前项目' : '收藏回用目标', exact: true }).click();
  await page.getByRole('button', { name: '附到目标输入框', exact: true }).click();
  if (newSession) await expect(page.locator('[data-composer-run-id]')).not.toHaveAttribute('data-composer-run-id', runId);
  else await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', runId);
  await expect(page.getByTestId('chat-input')).toHaveValue(newSession ? '' : '原有未发送草稿');
  const chip = page.locator('.g2-task-record-attachment');
  await expect(chip).toHaveCount(1);
  await chip.click();
  await expect(page.getByRole('dialog')).toContainText(`来源藏品 ${artifact.id}`);
  await page.getByRole('dialog').locator('summary').filter({hasText:'来源与使用边界'}).click();
  await page.getByRole('button', { name: '核对来源记录', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('来源藏品仍可读取');
  expect(sent.filter((item:any) => item.text)).toEqual([]);
  await page.screenshot({path:info.outputPath('museum-experience-app-return.png')});
  if (newSession) {
    await page.getByRole('button', { name: '关闭', exact: true }).click();
    await page.getByTestId(`sidebar-session-${runId}`).click();
    await expect(page.getByTestId('chat-input')).toHaveValue('原有未发送草稿');
    await expect(page.locator('.g2-task-record-attachment')).toHaveCount(0);
    expect(sent.filter((item:any) => item.text)).toEqual([]);
  }
});

for (const switchDuringSend of [false, true]) test(`task record App refinement keeps exact step and ${switchDuringSend ? 'late session draft' : 'confirmed material receipt'}`, async ({tauriPage:host,page},info) => {
  test.setTimeout(60_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser', 'Isolated App HTTP / WS facts, no provider calls');
  await waitForSidecarHealth();
  await host.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(host, {browserMode:true});
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../packages/shared-types/fixtures/task-notes.json'), 'utf8'));
  const sessions = ['run-a','refine-target','other'].map(run_id => ({run_id,workspace_id:workspace.id,title:run_id,workflow_id:run_id === 'refine-target' ? 'refine-sop' : '',status:run_id === 'refine-target' ? 'passed' : 'idle',started_at:'2026-09-11'}));
  const states: Record<string,any> = Object.fromEntries(sessions.map(session => [session.run_id,{...session,terminal_logs:[],workflow_start_message_id:session.workflow_id ? 'start-user' : undefined,messages:session.run_id === 'run-a' ? fixture.input.messages : session.workflow_id ? [{id:'start-user',agent:'User',text:'原始任务'}] : []}]));
  const requests:any[] = [];
  let sendFact!: (fact:unknown) => void;
  await page.route('**/api/runs/history*', route => route.fulfill({json:{runs:sessions}}));
  for (const session of sessions) await page.route(`**/api/runs/${session.run_id}/runtime`, route => route.fulfill({json:{
    run_id:session.run_id,runtime:'clutch',runtime_ref:null,
  }}));
  await page.route(runStateEndpoint, route => {
    const runId = new URL(route.request().url()).pathname.split('/')[3];
    return route.fulfill({json:{run_id:runId,state:states[runId]}});
  });
  await page.route('**/api/workflows/templates/refine-sop', route => route.fulfill({json:{workflow:{id:'refine-sop',name:'精修测试',version:1,nodes:[
    {id:'n1',type:'agent_task',data:{label:'First step',agent:'clutch-agent'}},
    {id:'n2',type:'agent_task',data:{label:'Second step',agent:'clutch-agent'}},
  ],edges:[{id:'e1',source:'start',target:'n1'},{id:'e2',source:'n1',target:'n2'}]}}}));
  await page.routeWebSocket('**/ws/runs/**', socket => {
    if (new URL(socket.url()).pathname.endsWith('/refine-target')) sendFact = fact => socket.send(JSON.stringify(fact));
    socket.onMessage(data => requests.push(JSON.parse(String(data))));
  });
  await page.route('**/api/yunbao/task-notes/**', route => route.fulfill({json:{document:fixture.document,operation:null}}));
  await page.reload();
  await page.getByTestId('sidebar-session-run-a').click();
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id','run-a');
  await page.getByRole('button',{name:/打开任务记录|Open task records/}).click();
  await openRecordItems(page);
  await page.locator('[data-task-note-entry]').first().locator(':scope > label').click();
  await page.getByRole('button',{name:'添加到对话',exact:true}).click();
  await page.getByRole('button',{name:'选择其他对话',exact:true}).click();
  await page.getByRole('combobox',{name:'任务记录目标会话'}).click();
  await expect(page.getByRole('option',{name:/refine-target/})).toBeEnabled();
  await page.getByRole('option',{name:/refine-target/}).click();
  await page.getByRole('button',{name:'附到目标输入框',exact:true}).click();
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id','refine-target');
  const input = page.getByTestId('chat-input');
  const chip = page.locator('.g2-task-record-attachment');
  const error = page.locator('.g2-composer-drop-error-host[role="alert"]');
  await expect(chip).toHaveCount(1);
  for (const text of ['普通反馈', '/continue']) {
    await input.fill(text);
    await page.getByTestId('chat-send').click();
    await expect(error).toContainText('精修');
    await expect(input).toHaveValue(text);
    await expect(chip).toHaveCount(1);
    expect(requests.filter(item => item.text)).toEqual([]);
  }
  await input.fill('@Second');
  await expect(page.locator('.mention-menu').getByRole('option').filter({hasText:'Second step'})).toBeVisible();
  if (switchDuringSend) await input.press('Enter');
  else await page.locator('.mention-menu').getByRole('option').filter({hasText:'Second step'}).click();
  await expect(input).toHaveValue('@Second step ');
  await input.fill('@Second step 只核验所选问题');
  await page.getByTestId('chat-send').click();
  await expect.poll(() => requests.filter(item => item.text).length).toBe(1);
  const first = requests.find(item => item.text);
  expect(first.text).toBe('@Second step 只核验所选问题');
  expect(first.task_note_materials[0].selection.entries).toEqual([fixture.document.entries[0]]);
  await expect(chip).toHaveCount(1);
  await expect(page.getByTestId('chat-send')).toBeDisabled();
  await expect(page.locator(`[data-message-anchor="${first.client_message_id}"]`)).toHaveCount(0);
  sendFact({event:'error',data:{run_id:'refine-target',request_id:first.client_message_id,code:'WORKFLOW_BUSY',message:'原工作流仍在收尾，请稍后核对重试'}});
  await expect(error).toContainText('仍在收尾');
  await expect(input).toHaveValue(first.text);
  await expect(chip).toHaveCount(1);
  await page.getByTestId('chat-send').click();
  await expect.poll(() => requests.filter(item => item.text).length).toBe(2);
  expect(requests.filter(item => item.text)[1]).toEqual(first);
  if (switchDuringSend) {
    await page.getByTestId('sidebar-session-other').click();
    await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id','other');
    await input.fill('另一任务草稿');
  } else {
    await input.fill('等待期间新写的用途');
  }
  const user = {id:first.client_message_id,agent:'User',text:first.text,task_note_materials:first.task_note_materials,metadata:{workflowRefine:{startMessageId:'start-user',nodeId:'n2',agentId:'clutch-agent'}}};
  states['refine-target'].messages.push(user);
  states['refine-target'].status = 'refining';
  sendFact({event:'state_patch',data:{run_id:'refine-target',patch:{messages:states['refine-target'].messages,status:'refining'}}});
  if (switchDuringSend) {
    await expect(input).toHaveValue('另一任务草稿');
    await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id','other');
    await page.getByTestId('sidebar-session-refine-target').click();
    await expect(input).toHaveValue(first.text);
    // The old result cannot clear a restored draft; don't claim cross-mount exactly-once delivery.
    await expect(chip).toHaveCount(1);
  } else {
    await expect(input).toHaveValue('等待期间新写的用途');
    await expect(chip).toHaveCount(0);
  }
  await expect(page.locator(`[data-message-anchor="${first.client_message_id}"]`)).toHaveCount(1);
  expect(requests.filter(item => item.text)).toHaveLength(2);
  if (!switchDuringSend) {
    for (const text of ['继续精修说明', '/continue']) {
      const before = requests.filter(item => item.text).length;
      await input.fill(text);
      await page.getByTestId('chat-send').click();
      await expect.poll(() => requests.filter(item => item.text).length).toBe(before + 1);
      expect(requests.filter(item => item.text).at(-1)).toMatchObject({text});
      expect(requests.filter(item => item.text).at(-1).task_note_materials).toBeUndefined();
      await expect(input).toHaveValue('');
    }
  }
  await page.screenshot({path:info.outputPath('refine-material.png')});
  await info.attach('refine-requests',{body:JSON.stringify(requests,null,2),contentType:'application/json'});
});

for (const switchDuringStart of [false, true]) test(`task record App workflow start retains materials on rejection and ${switchDuringStart ? 'late session switch' : 'confirmed submission'}`, async ({tauriPage:host,page},info) => {
  test.setTimeout(60_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser', 'Isolated App API / WS fixtures, no real engine or formal data');
  await waitForSidecarHealth();
  await host.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(host, {browserMode:true});
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../packages/shared-types/fixtures/task-notes.json'), 'utf8'));
  const sessions = ['run-a','flow-draft','other'].map(run_id => ({run_id,workspace_id:workspace.id,title:run_id,workflow_id:'',status:'idle',started_at:'2026-09-10'}));
  const states: Record<string,any> = Object.fromEntries(sessions.map(s => [s.run_id,{run_id:s.run_id,status:'idle',workflow_id:'',messages:s.run_id==='run-a'?fixture.input.messages:[],terminal_logs:[]}]));
  const starts:any[] = [], socketMessages:any[] = [];
  let release!: (ok:boolean) => void;
  await page.route('**/api/runs/history*', route => route.fulfill({json:{runs:sessions}}));
  for (const session of sessions) await page.route(`**/api/runs/${session.run_id}/runtime`, route => route.fulfill({json:{
    run_id:session.run_id,runtime:'clutch',runtime_ref:null,
  }}));
  await page.route(runStateEndpoint, route => {
    const runId = new URL(route.request().url()).pathname.split('/')[3];
    return route.fulfill({json:{run_id:runId,state:states[runId]}});
  });
  await page.routeWebSocket('**/ws/runs/**', socket => socket.onMessage(data => socketMessages.push(JSON.parse(String(data)))));
  await page.route('**/api/yunbao/task-notes/**', route => route.fulfill({json:{document:fixture.document,operation:null}}));
  await page.route('**/api/runs/flow-draft/start', async route => {
    const payload = route.request().postDataJSON();
    starts.push(payload);
    const ok = await new Promise<boolean>(resolve => { release = resolve; });
    if (!ok) return route.fulfill({status:422,json:{detail:{code:'INVALID_MATERIAL',message:'材料校验失败，未启动'}}});
    states['flow-draft'] = {...states['flow-draft'],workflow_id:'sop',status:'passed',messages:[{id:payload.client_message_id,agent:'User',text:payload.instruction,task_note_materials:payload.task_note_materials}]};
    await route.fulfill({json:{run_id:'flow-draft',status:'passed',state:states['flow-draft']}});
  });
  await page.reload();
  await page.evaluate(() => localStorage.setItem('clutch_session_flow_flow-draft','sop'));
  await page.getByTestId('sidebar-session-run-a').click();
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id','run-a');
  await page.getByRole('button',{name:/打开任务记录|Open task records/}).click();
  await openRecordItems(page);
  await page.locator('[data-task-note-entry]').first().locator(':scope > label').click();
  await page.getByRole('button',{name:'添加到对话',exact:true}).click();
  await page.getByRole('button',{name:'选择其他对话',exact:true}).click();
  await page.getByRole('combobox',{name:'任务记录目标会话'}).click();
  await page.getByRole('option',{name:/flow-draft/}).click();
  await page.getByRole('button',{name:'附到目标输入框',exact:true}).click();
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id','flow-draft');
  await expect(page.locator('.g2-composer-workflow-chip')).toContainText('sop');
  const input = page.getByTestId('chat-input');
  const materialChip = page.locator('.g2-task-record-attachment');
  await expect(materialChip).toHaveCount(1);
  await input.fill('按已有问题核验，不重新批准');
  await page.getByTestId('chat-send').click();
  await expect.poll(() => starts.length).toBe(1);
  await expect(materialChip).toHaveCount(1);
  await expect(page.getByTestId('chat-send')).toBeDisabled();
  release(false);
  await expect(page.locator('.g2-composer-drop-error-host[role="alert"]')).toContainText('材料校验失败');
  await expect(input).toHaveValue('按已有问题核验，不重新批准');
  await expect(materialChip).toHaveCount(1);
  await page.getByTestId('chat-send').click();
  await expect.poll(() => starts.length).toBe(2);
  expect(starts[1]).toEqual(starts[0]);
  expect(starts[0].instruction).toBe('按已有问题核验，不重新批准');
  expect(starts[0].task_note_materials[0].selection.entries).toEqual([fixture.document.entries[0]]);
  expect(socketMessages.filter(item => item.text || item.action === 'human_decision')).toEqual([]);
  if (switchDuringStart) {
    await page.getByTestId('sidebar-session-other').click();
    await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id','other');
    await input.fill('另一任务草稿，不能被启动回执清空');
  }
  const receipt = page.waitForResponse('**/api/runs/flow-draft/start');
  release(true); await receipt;
  if (switchDuringStart) {
    await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','other');
    await expect(input).toHaveValue('另一任务草稿，不能被启动回执清空');
    await expect(materialChip).toHaveCount(0);
  } else {
    await expect(input).toHaveValue('');
    await expect(materialChip).toHaveCount(0);
    await expect(page.locator(`[data-message-anchor="${starts[0].client_message_id}"]`)).toHaveCount(1);
    await expect(page.locator('.g2-composer-workflow-chip')).toHaveCount(0);
    // Submission was already confirmed above; don't let toast auto-expiry hide a stale claim.
    expect(await page.getByText(/已交给「flow-draft」.*尚未发送/).count()).toBe(0);
  }
  await page.screenshot({path:info.outputPath('workflow-material-result.png')});
  await info.attach('workflow-material-requests', {body:JSON.stringify(starts,null,2),contentType:'application/json'});
});

test('task record App queue and history edits preserve fixed materials and run-bound drafts through late receipts', async ({tauriPage:host,page},info) => {
  test.setTimeout(60_000);
  const expect=browserExpect;
  test.skip(info.project.name !== 'visual-browser','Isolated App API and WS; no production or model writes');
  await waitForSidecarHealth();
  await host.waitForSelector('[data-testid="nav-new-chat"]',30_000);
  await authorizeSandboxWorkspace(host,{browserMode:true});
  const workspace=await (await sidecarFetch('/api/workspace')).json();
  const material={kind:'experience',experience:{selection_id:'app-edit-fixed',context:{kind:'collection',artifact_id:'kept'},origin:'user_selection',text:'固定证据：源码通过不等于安装验证',sources:[]}};
  const sessions=['queue-origin','history-origin','other'].map(run_id=>({run_id,title:run_id,workspace_id:workspace.id,status:'idle',workflow_id:'',started_at:'2026-09-10'}));
  const queued={client_message_id:'queue-original-id',text:'[file: /tmp/evidence.md]\n继续核验队列材料',task_note_materials:[material]};
  const history={id:'history-original-id',agent:'User',text:'【云宝侧聊上下文】 1 条\n临时结论：历史引用\n【/云宝侧聊上下文】\n继续核验历史材料',task_note_materials:[material]};
  const states:Record<string,any>=Object.fromEntries(sessions.map(session=>[session.run_id,{run_id:session.run_id,status:'idle',messages:session.run_id==='history-origin'?[history]:[],pending_chat_queue:session.run_id==='queue-origin'?[queued]:[],terminal_logs:[]} ]));
  const writes:any[]=[],sent:any[]=[];
  let release!:()=>void;
  await page.route('**/api/runs/history*',route=>route.fulfill({json:{runs:sessions}}));
  await page.route(/\/api\/runs\/(queue-origin|history-origin|other)\/runtime$/,route=>route.fulfill({json:{
    run_id:new URL(route.request().url()).pathname.split('/')[3],runtime:'clutch',runtime_ref:null,
  }}));
  await page.route(runStateEndpoint,route=>{const runId=new URL(route.request().url()).pathname.split('/')[3];return route.fulfill({json:{run_id:runId,state:states[runId]}});});
  await page.routeWebSocket('**/ws/runs/**',socket=>socket.onMessage(data=>{
    const payload=JSON.parse(String(data));
    sent.push({url:socket.url(),payload});
    if (!payload.task_note_materials) return;
    // The current input owner clears only after the backend retains the same
    // request and materials. A captured outbound frame is not that receipt.
    const runId=new URL(socket.url()).pathname.split('/').pop()!;
    states[runId]={...states[runId],messages:[...states[runId].messages,{
      id:payload.client_message_id,agent:'User',text:payload.text,task_note_materials:payload.task_note_materials,
    }]};
    socket.send(JSON.stringify({event:'state_patch',data:{run_id:runId,patch:{messages:states[runId].messages}}}));
  }));
  await page.route('**/api/yunbao/chat/queue/cancel',async route=>{writes.push(route.request().postDataJSON());await new Promise<void>(resolve=>release=resolve);states['queue-origin']={...states['queue-origin'],pending_chat_queue:[]};await route.fulfill({json:{cancelled:true}});});
  await page.route('**/api/yunbao/chat/undo',async route=>{writes.push(route.request().postDataJSON());await new Promise<void>(resolve=>release=resolve);states['history-origin']={...states['history-origin'],messages:[]};await route.fulfill({json:{undone:true,state:states['history-origin'],removed_message_ids:['history-original-id'],undone_turns:1}});});
  await page.reload();
  const input=page.getByTestId('chat-input');
  const select=async(runId:string)=>{
    await page.getByTestId(`sidebar-session-${runId}`).click();
    await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id',runId);
  };
  await select('queue-origin');await input.fill('已有队列任务草稿');
  const queue=page.locator('.g2-queue-stack');
  await queue.getByRole('button', { name: '继续核验队列材料', exact: true }).click();
  await expect.poll(()=>writes.length).toBe(1);
  await expect(input).toHaveValue('已有队列任务草稿');
  await select('other');await input.fill('另一任务不可覆盖');
  const cancelled=page.waitForResponse('**/api/yunbao/chat/queue/cancel');release();await cancelled;
  await expect(input).toHaveValue('另一任务不可覆盖');
  await select('queue-origin');
  await expect(input).toHaveValue('已有队列任务草稿\n\n继续核验队列材料');
  await expect(queue).toHaveCount(0);
  const chip=page.locator('.g2-composer-attachment-list').getByRole('button',{name:'预览任务记录 · 经验',exact:true});
  await chip.click();await expect(page.getByRole('dialog')).toContainText(material.experience.text);await page.keyboard.press('Escape');
  await input.press('Enter');await expect(input).toHaveValue('');
  await expect.poll(()=>sent.filter(item=>item.payload.task_note_materials).length).toBe(1);
  const queueSend=sent.find(item=>item.payload.task_note_materials);
  expect(queueSend.url).toContain('queue-origin');
  expect(queueSend.payload.task_note_materials).toEqual([material]);
  expect(queueSend.payload.text.match(/\[file: \/tmp\/evidence.md\]/g)).toHaveLength(1);
  await select('history-origin');await input.fill('已有历史任务草稿');
  await page.locator('.u-bub').hover();
  await page.getByRole('button',{name:'撤销对话不会回滚代码',exact:true}).click();
  await page.getByRole('dialog').getByRole('button',{name:'撤销',exact:true}).click();
  await expect.poll(()=>writes.length).toBe(2);
  // Navigate via the existing App owner while the modal correctly blocks user
  // dismissal; this models an external task/window selection, not force-click.
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('yunbao:open-conversation',{detail:{runId:'other'}})));
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id','other');
  await expect(input).toHaveValue('另一任务不可覆盖');
  const undone=page.waitForResponse('**/api/yunbao/chat/undo');release();await undone;
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id','other');
  await expect(input).toHaveValue('另一任务不可覆盖');
  await select('history-origin');
  await expect(input).toHaveValue('已有历史任务草稿\n\n继续核验历史材料');
  await chip.click();await expect(page.getByRole('dialog')).toContainText(material.experience.text);await page.keyboard.press('Escape');
  await page.setViewportSize({width:438,height:760});
  await page.screenshot({path:info.outputPath('app-restored-history-438.png')});
  await input.press('Enter');await expect(input).toHaveValue('');
  await expect.poll(()=>sent.filter(item=>item.payload.task_note_materials).length).toBe(2);
  const historySend=sent.filter(item=>item.payload.task_note_materials)[1];
  expect(historySend.url).toContain('history-origin');
  expect(historySend.payload.text).toContain('临时结论：历史引用');
  expect(historySend.payload.task_note_materials).toEqual([material]);
  await info.attach('original-owner-edits',{body:JSON.stringify({writes,sent},null,2),contentType:'application/json'});
});

test('task record source checks share the App queue and history preview without rewriting their material', async ({tauriPage:host,page},info) => {
  test.setTimeout(45_000);
  const expect=browserExpect;
  test.skip(info.project.name !== 'visual-browser','Isolated App API and WS; no production or model writes');
  await waitForSidecarHealth();
  await host.waitForSelector('[data-testid="nav-new-chat"]',30_000);
  await authorizeSandboxWorkspace(host,{browserMode:true});
  const workspace=await (await sidecarFetch('/api/workspace')).json();
  const fixture=JSON.parse(readFileSync(resolve(process.cwd(),'../packages/shared-types/fixtures/task-notes.json'),'utf8'));
  const material={kind:'task_note_selection',selection:{selection_id:'saved-material',source:{kind:'live',run_id:fixture.document.run_id,document_id:fixture.document.id,revision:fixture.document.revision},selected_at:'2026-09-10T00:00:00Z',entries:[fixture.document.entries[0]]}};
  const sessions=['material-target','other'].map(run_id=>({run_id,title:run_id,workspace_id:workspace.id,status:'idle',workflow_id:'',started_at:'2026-09-10'}));
  const pending={client_message_id:'pending-material',text:'队列中固定材料',task_note_materials:[material]};
  const history={id:'history-material',agent:'User',text:'历史中固定材料',task_note_materials:[material]};
  let sourceReads=0;
  const sent:string[]=[];
  const writes:string[]=[];
  await page.route('**/api/runs/history*',route=>route.fulfill({json:{runs:sessions}}));
  await page.route(/\/api\/runs\/(material-target|other)\/runtime$/,route=>route.fulfill({json:{
    run_id:new URL(route.request().url()).pathname.split('/')[3],runtime:'clutch',runtime_ref:null,
  }}));
  await page.route(runStateEndpoint,route=>{
    const runId=new URL(route.request().url()).pathname.split('/')[3];
    return route.fulfill({json:{run_id:runId,state:{run_id:runId,status:'idle',messages:runId==='material-target'?[history]:[],pending_chat_queue:runId==='material-target'?[pending]:[],terminal_logs:[]}}});
  });
  await page.routeWebSocket('**/ws/runs/**',socket=>socket.onMessage(data=>sent.push(String(data))));
  await page.route(`**/api/yunbao/task-notes/${fixture.document.run_id}`,route=>{sourceReads++;return route.fulfill({json:{document:null,operation:null}});});
  page.on('request',request=>{if(request.method()==='POST')writes.push(new URL(request.url()).pathname);});
  await page.reload();
  await page.getByTestId('sidebar-session-material-target').click();
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','material-target');
  const queue=page.locator('.g2-queue-stack');
  const historyChip=page.locator('[data-message-content]').getByRole('button',{name:'预览任务记录 · 1 项',exact:true});
  const queueChip=queue.getByRole('button',{name:'预览任务记录 · 1 项',exact:true});
  await expect(queueChip).toBeVisible();
  await expect(historyChip).toBeVisible();
  const row=await queue.locator('.g2-queue-turn').elementHandle();
  for (const chip of [queueChip,historyChip]) {
    await chip.click();
    const dialog=page.getByRole('dialog');
    await expect(dialog).toHaveCount(1);
    await dialog.getByRole('button',{name:'核对来源记录',exact:true}).click();
    await expect(dialog.getByRole('status')).toContainText('来源记录已不存在');
    await expect(dialog).toContainText(fixture.document.entries[0].title);
    const retainedBody = await dialog.locator('[data-task-note-evidence]').elementHandle();
    await page.evaluate(async()=>{
      const {clutchStore}=await import('/src/services/clutchState.ts');
      clutchStore.replaceState(structuredClone(clutchStore.getSnapshot()));
    });
    await expect(dialog.getByRole('status')).toContainText('来源记录已不存在');
    expect(await retainedBody!.evaluate(el=>el.isConnected)).toBe(true);
    await page.keyboard.press('Escape');
  }
  expect(sourceReads).toBe(2);
  expect(await row!.evaluate(el=>el.isConnected)).toBe(true);
  await page.getByTestId('sidebar-session-other').click();
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','other');
  await page.getByTestId('sidebar-session-material-target').click();
  await expect(queueChip).toBeVisible();
  await expect(historyChip).toBeVisible();
  expect(sourceReads).toBe(2);
  expect(writes.filter(path=>path.includes('task-notes')||path.includes('/queue/'))).toEqual([]);
  expect(sent.filter(message=>/chat_message|steer/.test(message))).toEqual([]);
  await info.attach('source-check-requests',{body:JSON.stringify({sourceReads,writes,sent}),contentType:'application/json'});
});

test('notes window retains pending snapshots and explicit retries without late ACK replacing a newer preview', async ({tauriPage:host,page},info) => {
  test.setTimeout(60_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser','Existing notes role in browser; isolated transport acknowledgements');
  await waitForSidecarHealth();
  await host.waitForSelector('[data-testid="nav-new-chat"]',30_000);
  await authorizeSandboxWorkspace(host,{browserMode:true});
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  const sessions = [{run_id:'target',title:'ACK target',workspace_id:workspace.id,workflow_id:'',status:'idle',started_at:'2026-09-10'}];
  await page.route('**/api/runs/history*',route=>route.fulfill({json:{runs:sessions}}));
  await page.routeWebSocket('**/ws/runs/**',socket=>socket.onMessage(()=>{}));
  await page.route('**/api/workspace/notes',route=>route.fulfill({json:{folders:[],notes:['A.md','B.md'].map(name=>({name,path:name,abs_path:`/fixture/${name}`,mtime:1,preview:`固定正文 ${name}`}))}}));
  await page.route('**/api/workspace/note?*',route=>route.fulfill({json:{content:`固定正文 ${new URL(route.request().url()).searchParams.get('path')}`}}));
  await page.route('**/api/yunbao/notes/context',route=>route.fulfill({json:{active:true,filename:'A.md',storagePath:'/fixture/A.md'}}));
  await page.goto('http://localhost:3000/index.html?notesWindow=1');
  await expect(page.locator('.notes-editor-title-button')).toContainText('A.md');
  await expect(page.locator('.cm-content').first()).toContainText('固定正文');
  await page.evaluate(async()=>{
    const transfer=await import('/src/services/composerTransfer.ts');
    (window as any).noteSends=[];
    await transfer.listenForComposerTransferEvent('main',transfer.COMPOSER_TRANSFER_WINDOW_EVENT,envelope=>(window as any).noteSends.push(envelope));
  });
  const openReference = async()=>{
    await page.locator('.notes-editor-actions').getByRole('button',{name:'更多',exact:true}).click();
    await page.getByRole('menuitem',{name:'引用到对话'}).click();
    await expect(page.getByRole('dialog')).toBeVisible();
  };
  await openReference();
  await page.getByRole('dialog').getByRole('button',{name:/ACK target/}).click();
  await expect(page.locator('[data-pending-transfer]')).toHaveCount(1);
  await expect.poll(()=>page.evaluate(()=>(window as any).noteSends.length)).toBe(1);
  await page.getByRole('button',{name:'核对并重试',exact:true}).evaluate((button:HTMLButtonElement)=>{button.click();button.click();});
  await expect.poll(()=>page.evaluate(()=>(window as any).noteSends.length)).toBe(2);
  const sends = await page.evaluate(()=>(window as any).noteSends);
  expect(sends[1]).toEqual({...sends[0],retry:true});
  const acknowledge = async(ok:boolean,targetRunId='target',stage:'queued'|'attached'='queued')=>page.evaluate(async({ok,targetRunId,stage})=>{
    const transfer=await import('/src/services/composerTransfer.ts');
    await transfer.dispatchComposerTransferAck({transferId:(window as any).noteSends[0].transferId,targetRunId,ok,stage,...(!ok?{error:'目标读取失败，快照保留'}:{})});
  },{ok,targetRunId,stage});
  await acknowledge(false);
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('目标读取失败');
  await page.keyboard.press('Escape');
  await page.getByText('B.md',{exact:true}).first().click();
  await expect(page.locator('.notes-editor-title-button')).toContainText('B.md');
  await openReference();
  await acknowledge(false);
  await expect(page.getByRole('dialog')).toContainText('B.md');
  await acknowledge(true,'wrong-target','attached');
  await expect(page.locator('[data-pending-transfer]')).toHaveCount(1);
  await page.setViewportSize({width:438,height:760});
  await page.getByRole('dialog').evaluate(async el=>{await Promise.all(el.parentElement!.getAnimations({subtree:true}).map(a=>a.finished));});
  const retry=page.getByRole('button',{name:'核对并重试',exact:true});
  expect(await retry.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBe(true);
  await page.screenshot({path:info.outputPath('pending-note-recovery-438.png')});
  await acknowledge(true,'target','attached');
  await expect(page.locator('[data-pending-transfer]')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toContainText('B.md');
  expect(await page.evaluate(()=>(window as any).noteSends.length)).toBe(2);
  await info.attach('same-snapshot-retry',{body:JSON.stringify(sends,null,2),contentType:'application/json'});
});

test('composer cross-window ACK in App distinguishes waiting, committed attachment and duplicate delivery', async ({tauriPage:host,page},info) => {
  test.setTimeout(60_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser', 'Isolated browser transport; no native window or model');
  await waitForSidecarHealth();
  await host.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(host,{browserMode:true});
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  const sessions = ['source','target','frozen','failure'].map(run_id=>({run_id,workspace_id:workspace.id,title:`ACK ${run_id}`,status:'idle',started_at:'2026-09-10',workflow_id:'',frozen:run_id==='frozen'}));
  let failOpen = true;
  let failureReads = 0;
  let hold = true;
  const releases: (()=>void)[] = [];
  let targetReads = 0;
  const sends: string[] = [];
  await page.route('**/api/runs/history*', route=>route.fulfill({json:{runs:sessions}}));
  await mockLocalRuntime(page);
  await page.routeWebSocket('**/ws/runs/**',socket=>socket.onMessage(data=>sends.push(String(data))));
  await page.route(runStateEndpoint,async route=>{
    const runId = new URL(route.request().url()).pathname.split('/')[3];
    if(runId==='failure') { failureReads += 1; if(failOpen) return route.fulfill({status:503,json:{detail:'目标读取失败'}}); }
    if(runId==='target') { targetReads += 1; if(hold) await new Promise<void>(resolve=>releases.push(resolve)); }
    await route.fulfill({json:{run_id:runId,state:{run_id:runId,status:'idle',terminal_logs:[],messages:[]}}});
  });
  await page.reload();
  await page.getByTestId('sidebar-session-source').click();
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','source');
  await page.getByTestId('chat-input').fill('保留源草稿');
  await page.evaluate(async()=>{
    const transfer = await import('/src/services/composerTransfer.ts');
    (window as any).crossAcks=[];
    await transfer.listenForComposerTransferEvent('notes',transfer.COMPOSER_TRANSFER_ACK_EVENT,ack=>(window as any).crossAcks.push(ack));
    (window as any).crossEnvelope = transfer.createNoteSnapshotTransfer({sourceRunId:'note-source',targetRunId:'target',note:{id:'note-ack',name:'确认快照.md',path:'/fixture/确认快照.md',content:'只引用，不自动发送'}});
    await transfer.dispatchComposerTransferToMain((window as any).crossEnvelope);
  });
  const acks = ()=>page.evaluate(()=>(window as any).crossAcks);
  await expect.poll(async()=>(await acks()).map((a:any)=>a.stage)).toEqual(['queued']);
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','source');
  await page.evaluate(async()=>{const transfer=await import('/src/services/composerTransfer.ts');await transfer.dispatchComposerTransferToMain((window as any).crossEnvelope);});
  await expect.poll(async()=>(await acks()).map((a:any)=>a.stage)).toEqual(['queued','queued']);
  hold=false;releases.splice(0).forEach(release=>release());
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','target');
  await expect.poll(async()=>(await acks()).map((a:any)=>a.stage)).toEqual(['queued','queued','attached']);
  await expect(page.locator('.g2-attachment-chip').filter({hasText:'确认快照.md'})).toHaveCount(1);
  const reads = targetReads;
  await page.evaluate(async()=>{const transfer=await import('/src/services/composerTransfer.ts');await transfer.dispatchComposerTransferToMain((window as any).crossEnvelope);});
  await expect.poll(async()=>(await acks()).map((a:any)=>a.stage)).toEqual(['queued','queued','attached','attached']);
  expect(targetReads).toBe(reads);
  await page.evaluate(async()=>{const transfer=await import('/src/services/composerTransfer.ts');await transfer.dispatchComposerTransferToMain({...((window as any).crossEnvelope),transferId:'unavailable',targetRunId:'frozen'});});
  await expect.poll(async()=>(await acks()).at(-1)?.ok).toBe(false);
  expect((await acks()).at(-1).error).toContain('冻结');
  sessions.find(session=>session.run_id==='frozen')!.frozen=false;
  await page.evaluate(async()=>{const transfer=await import('/src/services/composerTransfer.ts');await transfer.dispatchComposerTransferToMain({...((window as any).crossEnvelope),transferId:'unavailable',targetRunId:'frozen'});});
  await expect.poll(async()=>(await acks()).filter((ack:any)=>ack.transferId==='unavailable').length).toBe(2);
  expect((await acks()).at(-1).ok).toBe(false);
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','target');
  await page.evaluate(async()=>{const transfer=await import('/src/services/composerTransfer.ts');await transfer.dispatchComposerTransferToMain({...((window as any).crossEnvelope),transferId:'unavailable',targetRunId:'frozen',retry:true});});
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','frozen');
  await expect.poll(async()=>(await acks()).at(-1)?.stage).toBe('attached');
  await page.evaluate(async()=>{const transfer=await import('/src/services/composerTransfer.ts');await transfer.dispatchComposerTransferToMain({...((window as any).crossEnvelope),transferId:'open-retry',targetRunId:'failure'});});
  await expect.poll(async()=>(await acks()).at(-1)?.error).toContain('打开失败');
  const failedReads = failureReads;
  await page.evaluate(async()=>{const transfer=await import('/src/services/composerTransfer.ts');await transfer.dispatchComposerTransferToMain({...((window as any).crossEnvelope),transferId:'open-retry',targetRunId:'failure'});});
  await expect.poll(async()=>(await acks()).filter((ack:any)=>ack.transferId==='open-retry'&&!ack.ok).length).toBe(2);
  expect(failureReads).toBe(failedReads);
  failOpen=false;
  await page.evaluate(async()=>{const transfer=await import('/src/services/composerTransfer.ts');const envelope={...((window as any).crossEnvelope),transferId:'open-retry',targetRunId:'failure',retry:true};await Promise.all([transfer.dispatchComposerTransferToMain(envelope),transfer.dispatchComposerTransferToMain(envelope)]);});
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','failure');
  await expect.poll(async()=>(await acks()).at(-1)?.stage).toBe('attached');
  expect(failureReads).toBe(failedReads+1);
  await expect(page.locator('.g2-attachment-chip').filter({hasText:'确认快照.md'})).toHaveCount(1);
  await page.getByTestId('sidebar-session-source').click();
  await expect(page.getByTestId('chat-input')).toHaveValue('保留源草稿');
  expect(sends.some(text=>/"type":"(?:chat_message|steer)"/.test(text))).toBe(false);
  await info.attach('cross-window-acks',{body:JSON.stringify(await acks(),null,2),contentType:'application/json'});
});

test('task records App transfers fixed selection to an existing or new draft without sending', async ({tauriPage:host,page},info) => {
  test.setTimeout(60_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser', 'Isolated App routing; no model or production writes');
  await waitForSidecarHealth();
  await host.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(host, {browserMode:true});
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../packages/shared-types/fixtures/task-notes.json'), 'utf8'));
  const sessions = ['run-a','run-b','frozen','workflow'].map(run_id => ({run_id,workspace_id:workspace.id,title:`Target ${run_id}`,status:'idle',started_at:'2026-09-10',workflow_id:run_id === 'workflow' ? 'sop' : '',frozen:run_id === 'frozen'}));
  let missingTarget = false;
  let failOpen = false;
  let holdOpen = false;
  let deliveredOpen = 0;
  const pendingOpens: (() => void)[] = [];
  const socketMessages: string[] = [];
  const writes: string[] = [];
  page.on('request', request => { if (request.method() === 'POST') writes.push(new URL(request.url()).pathname); });
  await page.route('**/api/runs/history*', route => route.fulfill({json:{runs:sessions.filter(s => !missingTarget || s.run_id !== 'run-b')}}));
  await mockLocalRuntime(page);
  await page.routeWebSocket('**/ws/runs/**', socket => socket.onMessage(data => { socketMessages.push(String(data)); }));
  await page.route(runStateEndpoint, async route => {
    const runId = new URL(route.request().url()).pathname.split('/')[3];
    if (failOpen && runId === 'run-b') return route.fulfill({status:503,json:{detail:'目标读取失败'}});
    const held = holdOpen && runId === 'run-b';
    if (held) await new Promise<void>(resolve=>pendingOpens.push(resolve));
    await route.fulfill({json:{run_id:runId,state:{run_id:runId,status:'idle',terminal_logs:[],messages:runId === 'run-a' ? fixture.input.messages : []}}});
    if (held) deliveredOpen += 1;
  });
  await page.route('**/api/yunbao/task-notes/**', route => route.fulfill({json:{document:fixture.document,operation:null}}));
  await page.reload();
  await page.getByTestId('sidebar-session-run-b').click();
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','run-b');
  await page.getByTestId('chat-input').fill('目标原有草稿');
  const openTransfer = async () => {
    await page.getByTestId('sidebar-session-run-a').click();
    await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','run-a');
    if (!await page.locator('[data-surface-contract="task-records-panel"]').isVisible()) {
      await page.getByRole('button',{name:/打开任务记录|Open task records/}).click();
    }
    const expand = page.getByRole('button',{name:'展开',exact:true});
    if (await expand.isVisible()) await expand.click();
    await openRecordItems(page);
    const row = page.locator('[data-task-note-entry]').first();
    if (!await row.getByRole('checkbox').isChecked()) await row.locator(':scope > label').click();
    await page.getByRole('button',{name:'添加到对话',exact:true}).click();
    await page.getByRole('button',{name:'选择其他对话',exact:true}).click();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(page.getByRole('dialog')).toContainText(fixture.document.entries[0].title);
  };
  await openTransfer();
  await page.getByRole('combobox',{name:'任务记录目标会话'}).click();
  await expect(page.getByRole('option',{name:/Target frozen/})).toBeDisabled();
  await expect(page.getByRole('option',{name:/Target workflow/})).toBeDisabled();
  await page.getByRole('option',{name:/Target run-b/}).click();
  await page.setViewportSize({width:438,height:760});
  await page.getByRole('dialog').evaluate(async el=>{await Promise.all(el.parentElement!.getAnimations({subtree:true}).map(a=>a.finished));});
  const previewBounds = await page.getByRole('dialog').boundingBox();
  expect(previewBounds!.x).toBeGreaterThanOrEqual(0);
  expect(previewBounds!.x + previewBounds!.width).toBeLessThanOrEqual(438);
  const targetButton = page.getByRole('button',{name:'附到目标输入框',exact:true});
  expect(await targetButton.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBe(true);
  await page.screenshot({path:info.outputPath('task-record-target-preview-438.png')});
  await page.setViewportSize({width:1280,height:800});
  missingTarget = true;
  await page.getByRole('button',{name:'附到目标输入框',exact:true}).click();
  await expect(page.getByRole('dialog')).toContainText('删除');
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','run-a');
  missingTarget = false; failOpen = true;
  await page.getByRole('button',{name:'附到目标输入框',exact:true}).click();
  await expect(page.getByRole('dialog')).toContainText('打开失败');
  failOpen = false;
  holdOpen = true;
  await targetButton.click();
  await expect.poll(()=>pendingOpens.length).toBe(1);
  await expect(targetButton).toBeDisabled();
  await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click();
  holdOpen = false; pendingOpens[0]();
  await expect.poll(()=>deliveredOpen).toBe(1);
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','run-a');
  await expect(page.getByRole('button',{name:'预览任务记录 · 1 项',exact:true})).toHaveCount(0);
  await openTransfer();
  await page.getByRole('combobox',{name:'任务记录目标会话'}).click();
  await page.getByRole('option',{name:/Target run-b/}).click();
  await page.getByRole('button',{name:'附到目标输入框',exact:true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','run-b');
  await expect(page.getByTestId('chat-input')).toHaveValue('目标原有草稿');
  await expect(page.getByRole('button',{name:'预览任务记录 · 1 项',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'预览任务记录 · 1 项',exact:true}).click();
  await expect(page.getByRole('dialog')).toContainText(fixture.document.entries[0].title);
  await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click();
  await openTransfer();
  // The new target follows the existing local draft flow; it is not a handoff or persisted ghost session.
  const writesBefore = writes.length;
  await page.getByRole('button',{name:'附到目标输入框',exact:true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.g2-chat-feed-host')).not.toHaveAttribute('data-active-run-id','run-a');
  await expect(page.locator('.g2-chat-feed-host')).not.toHaveAttribute('data-active-run-id','run-b');
  await expect(page.getByRole('button',{name:'预览任务记录 · 1 项',exact:true})).toBeVisible();
  await expect(page.getByTestId('chat-input')).toHaveValue('');
  expect(writes.slice(writesBefore).filter(path=>path === '/api/sessions' || path.includes('handoff'))).toEqual([]);
  expect(socketMessages.filter(message=>/chat_message|steer/.test(message))).toEqual([]);
  await info.attach('task-record-target-requests',{body:JSON.stringify({writes,socketMessages}),contentType:'application/json'});
  await page.screenshot({path:info.outputPath('task-record-new-draft.png')});
});

test('task records App keyboard focus sources and session roundtrip use one reader', async ({tauriPage:page,page:browserPage},info) => {
  test.setTimeout(45_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser', 'Real App with isolated records, no model or production writes');
  await waitForSidecarHealth();
  await page.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(page, {browserMode:true});
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../packages/shared-types/fixtures/task-notes.json'), 'utf8'));
  const runs = ['run-a', 'run-b'];
  const requests: {url:string;method:string}[] = [];
  const attentionRequests: {url:string;method:string}[] = [];
  await browserPage.route('**/api/runs/history*', route => route.fulfill({json:{runs:runs.map(run_id => ({
    run_id,workspace_id:workspace.id,title:`Record fixture ${run_id}`,status:'idle',started_at:'2026-09-09',
  }))}}));
  await browserPage.routeWebSocket('**/ws/runs/**', socket => socket.onMessage(() => {}));
  for (const runId of runs) {
    await browserPage.route(`**/api/runs/${runId}/runtime`, route => route.fulfill({json:{
      run_id:runId,runtime:'clutch',runtime_ref:null,
    }}));
    await browserPage.route(`**/api/runs/${runId}/state`, route => route.fulfill({json:{run_id:runId,state:{
      run_id:runId,status:'idle',terminal_logs:[],messages:runId === 'run-a' ? fixture.input.messages : [{id:'other',agent:'Assistant',text:'另一个任务的独立消息'}],
    }}}));
  }
  fixture.document.entries[0].task_context.text += '\n\n[打开当前测试文件](record-source.txt)';
  // One statement can cite a current invocation, an archived invocation with
  // the same tool ID, and a missing invocation. Never substitute the current one.
  const archivedKey = {kind:'tool',run_id:'run-a',turn_id:'archived-turn',tool_id:'tool-a'};
  const missingKey = {...archivedKey,turn_id:'missing-turn'};
  fixture.document.entries[0].evidence.find((item:any) => item.id === 'e-fail').sources.push(
    {key:archivedKey,excerpt:'归档调用：保留的失败依据'},
    {key:missingKey,excerpt:'无法核对的调用摘录'},
  );
  const sourceReads: object[] = [];
  await browserPage.route('**/api/yunbao/task-notes/**', route => {
    const request = route.request();
    if (new URL(request.url()).pathname.endsWith('/attention')) {
      expect(request.method()).toBe('GET');
      attentionRequests.push({url:request.url(),method:request.method()});
      return route.fulfill({json:{attention:null}});
    }
    requests.push({url:request.url(),method:request.method()});
    if (new URL(request.url()).pathname.endsWith('/source') && request.method() === 'POST') {
      const key = request.postDataJSON(); sourceReads.push(key);
      if (JSON.stringify(key) === JSON.stringify(archivedKey)) return route.fulfill({json:{key,
        text:'原归档调用失败，不能用当前回合的输出替代。',
        data:{status:'failed',source_location:'compaction_archive'},limitations:[]}});
      return route.fulfill({status:404,json:{detail:{code:'SOURCE_NOT_FOUND',message_zh:'原来源未保留，无法核对该次调用。'}}});
    }
    if (request.method() !== 'GET') return route.fulfill({status:405,json:{detail:'Unexpected write'}});
    if (new URL(request.url()).pathname.endsWith('/diagnostics')) return route.fulfill({json:{
      run_id:'run-a',source_range:{captured_at:'2026-09-09T00:00:00Z',first_message_id:'m-feedback',last_message_id:'m-feedback',coverage:'partial',limitations:['本例仅核对原反馈消息的导航']},
      sources:[{key:{kind:'message',run_id:'run-a',message_id:'m-feedback'},text:fixture.input.messages[0].text,data:{agent:'User'},limitations:[]}],
      tool_statistics:{total:0,completed:0,failed:0,cancelled:0,awaiting:0,running:0,rejected:0,unknown:0,failure_rate:null},
      availability:{tool_duration:'unavailable',request_usage:'unavailable',context_composition:'unavailable',skill_usage:'explicit_only'},
    }});
    return route.fulfill({json:{document:request.url().endsWith('/run-a') ? fixture.document : null,operation:null}});
  });
  const fileReads: string[] = [];
  await browserPage.route('**/api/workspace/file/resolve?*', route => {
    fileReads.push(route.request().url());
    return route.fulfill({json:{ok:true,path:'record-source.txt',workspace_path:workspace.workspace_path}});
  });
  await browserPage.route('**/api/workspace/file?*', route => {
    fileReads.push(route.request().url());
    return route.fulfill({json:{content:'当前文件内容，不是历史证据'}});
  });
  await browserPage.reload();
  await browserPage.getByTestId('sidebar-session-run-a').click();
  await expect(browserPage.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','run-a');
  // Opening a session reads the existing attention hint, not the record body
  // or a model check. The full reader still waits for its explicit entry.
  await expect.poll(() => attentionRequests.length).toBe(1);
  expect(requests).toEqual([]);
  const circle = browserPage.getByRole('button', {name:/打开任务记录|Open task records/});
  const reader = browserPage.locator('[data-surface-contract="task-records-panel"]');
  await circle.focus(); await circle.press('Enter');
  await expect(reader).toBeVisible();
  await expect(browserPage.locator('[data-task-record-focus]')).toBeFocused();
  expect(requests).toHaveLength(1);
  await browserPage.getByRole('button', {name:/Close tab|关闭标签页/,exact:true}).click();
  await expect(circle).toBeFocused();
  await expect(reader).toBeHidden();
  await circle.press('Space');
  await expect(reader).toBeVisible();
  await openRecordItems(browserPage);
  const row = browserPage.locator('[data-task-note-entry]').first();
  await row.locator(':scope > details > summary').click();
  await row.locator(':scope > label').click();
  await browserPage.getByRole('button', {name:'添加观察',exact:true}).click();
  await browserPage.getByLabel(/^人工观察/).fill('返回后继续核对的草稿');
  const originalRow = await row.elementHandle();
  const evidence = row.locator('.task-record-statement').filter({has:browserPage.locator('p').filter({hasText:/^1 failed$/})}).first();
  await evidence.locator('details > summary').click();
  const sources = evidence.getByRole('button',{name:'查看来源',exact:true});
  await expect(sources).toHaveCount(3);
  await sources.nth(0).click();
  const sourceTool = browserPage.locator('[data-turn-id="turn:assistant:turn-a"] [data-tool-id="tool-a"]');
  await expect(sourceTool.locator('.tl-car')).toHaveAttribute('aria-expanded','true');
  await expect(sourceTool.getByTestId('bash-tool-body')).toBeVisible();
  expect(sourceReads).toEqual([]);
  const detail = browserPage.getByRole('region',{name:'来源证据',exact:true});
  for (const index of [1,2]) {
    await sources.nth(index).focus();
    const scrollTop = await reader.locator('..').evaluate(el=>el.scrollTop);
    await sources.nth(index).press('Enter');
    await expect(detail).toBeVisible();
    if (index === 1) {
      await expect(detail).toContainText('压缩归档 · 只读证据');
      await expect(detail.locator('pre code')).toContainText('原归档调用失败');
      await expect(detail.getByRole('alert')).toHaveCount(0);
    } else {
      await expect(detail.getByRole('alert')).toContainText('原来源未保留');
      await expect(detail).toContainText('无法核对的调用摘录');
      await expect(detail.locator('pre code')).toHaveCount(0);
      await expect(detail).not.toContainText('原归档调用失败');
    }
    await detail.getByRole('button',{name:'返回概况',exact:true}).click();
    await expect(sources.nth(index)).toBeFocused();
    await expect.poll(()=>reader.locator('..').evaluate(el=>el.scrollTop)).toBe(scrollTop);
    await expect(row.getByRole('checkbox')).toBeChecked();
  }
  expect(sourceReads).toEqual([archivedKey,missingKey]);
  await expect(browserPage.getByLabel(/^人工观察/)).toHaveValue('返回后继续核对的草稿');
  await reader.getByRole('button', {name:'打开当前测试文件',exact:true}).click();
  await expect(browserPage.getByText('当前文件内容，不是历史证据',{exact:true})).toBeVisible();
  expect(fileReads).toHaveLength(2);
  expect(fileReads.every(url => new URL(url).searchParams.get('run_id') === 'run-a')).toBe(true);
  await circle.click();
  await expect(browserPage.getByLabel(/^人工观察/)).toHaveValue('返回后继续核对的草稿');
  expect(await originalRow!.evaluate(element => element === document.querySelector('[data-task-note-entry]'))).toBe(true);
  await expect(row.getByRole('checkbox')).toBeChecked();
  const readsBeforeMenu = requests.length;
  await browserPage.getByRole('button', {name:/New tab|新建标签页/,exact:true}).click();
  await browserPage.getByRole('menuitem', {name:/Task records|任务记录/,exact:true}).click();
  await expect(reader).toHaveCount(1);
  await expect(browserPage.locator('[data-surface-owner="g2-panel-tab-bar"]').getByRole('tab', {name:/Task records|任务记录/,exact:true})).toHaveCount(1);
  await expect(browserPage.getByLabel(/^人工观察/)).toHaveValue('返回后继续核对的草稿');
  expect(requests).toHaveLength(readsBeforeMenu);
  const originalMessage = await browserPage.locator('[data-message-anchor="m-feedback"]').first().elementHandle();
  await browserPage.getByRole('tablist',{name:'任务记录视图'}).getByRole('tab',{name:'复盘',exact:true}).click();
  await openRecordIndex(browserPage);
  const trace = browserPage.getByRole('region',{name:'任务轨迹',exact:true});
  await expect(trace).toContainText('1 个消息位置');
  await trace.locator('.task-trace-position').click();
  await trace.getByRole('button',{name:'查看来源',exact:true}).click();
  await expect(browserPage.locator('.g2-chat-feed-scroll')).toBeFocused();
  await expect(browserPage.locator('[data-message-anchor="m-feedback"]').first()).toBeInViewport();
  expect(sourceReads).toEqual([archivedKey,missingKey]); // existing ChatFeed navigation wins
  expect(await originalMessage!.evaluate(el=>el===document.querySelector('[data-message-anchor="m-feedback"]'))).toBe(true);
  await browserPage.getByRole('tablist',{name:'任务记录视图'}).getByRole('tab',{name:'概况',exact:true}).click();
  await expect(browserPage.getByLabel(/^人工观察/)).toHaveValue('返回后继续核对的草稿');
  expect(await originalRow!.evaluate(el=>el===document.querySelector('[data-task-note-entry]'))).toBe(true);
  await browserPage.getByTestId('sidebar-session-run-b').click();
  await expect(browserPage.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','run-b');
  await expect(reader).toBeHidden();
  await circle.focus(); await circle.press('Space');
  await expect(reader).toBeVisible();
  await expect(browserPage.getByLabel(/^人工观察/)).toHaveCount(0);
  await expect(browserPage.getByText('尚未整理',{exact:true})).toBeVisible();
  await expect(browserPage.locator('[data-task-record-focus]')).toBeFocused();
  // A late read must not populate B, or resurrect A's old unsaved UI on return.
  let releaseOldRead!: () => void;
  let markRequested!: () => void;
  let markDelivered!: () => void;
  const oldReadHeld = new Promise<void>(resolve => { releaseOldRead = resolve; });
  const oldReadRequested = new Promise<void>(resolve => { markRequested = resolve; });
  const oldReadDelivered = new Promise<void>(resolve => { markDelivered = resolve; });
  await browserPage.route('**/api/yunbao/task-notes/run-a', async route => {
    requests.push({url:route.request().url(),method:route.request().method()});
    markRequested();
    await oldReadHeld;
    const stale = structuredClone(fixture.document);
    stale.entries[0].task_context.text = '迟到旧任务记录不得显示';
    await route.fulfill({json:{document:stale,operation:null}});
    markDelivered();
  }, {times:1});
  await browserPage.getByTestId('sidebar-session-run-a').click();
  await expect(browserPage.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','run-a');
  await circle.click();
  await oldReadRequested;
  await browserPage.getByTestId('sidebar-session-run-b').click();
  await expect(browserPage.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','run-b');
  await circle.click();
  await expect(browserPage.getByText('尚未整理',{exact:true})).toBeVisible();
  releaseOldRead();
  await oldReadDelivered;
  await expect(browserPage.getByText('迟到旧任务记录不得显示',{exact:true})).toHaveCount(0);
  await browserPage.getByTestId('sidebar-session-run-a').click();
  await expect(browserPage.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','run-a');
  await circle.click();
  await openRecordItems(browserPage);
  await expect(row).toBeVisible();
  await expect(row.getByRole('checkbox')).not.toBeChecked();
  await expect(browserPage.getByLabel(/^人工观察/)).toHaveCount(0);
  expect(await originalRow!.evaluate(element => element.isConnected)).toBe(false);
  expect(requests.every(request => request.method === 'GET' || request.url.endsWith('/source'))).toBe(true);
  await info.attach('record-app-requests',{body:JSON.stringify({requests,attentionRequests,fileReads,sourceReads}),contentType:'application/json'});
  await browserPage.screenshot({path:info.outputPath('task-records-app.png')});
});

test('task records stay unavailable for an unpersisted draft and notes companion', async ({ tauriPage: host, page }, info) => {
  test.setTimeout(45_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser', 'App scope boundary with isolated storage and no model calls');
  await waitForSidecarHealth();
  await host.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(host, { browserMode: true });
  const recordRequests: string[] = [];
  const companions: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/yunbao/task-notes/')) recordRequests.push(request.url());
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/sessions') {
      const body = request.postDataJSON();
      if (body.is_notes && body.conversation_scope === 'note_companion') companions.push(body.run_id);
    }
  });
  await page.route('**/api/runs/history*', route => route.fulfill({ json: { runs: [] } }));
  await page.routeWebSocket('**/ws/runs/**', socket => socket.onMessage(() => {}));
  await page.reload();
  await expect(page.getByTestId('chat-input')).toBeVisible();
  await expect(page.getByRole('button', { name: /打开任务记录|Open task records/ })).toHaveCount(0);
  await expect(page.locator('[data-surface-contract="task-records-panel"]')).toHaveCount(0);
  expect(recordRequests).toEqual([]);
  await page.route('**/api/workspace/notes', route => route.fulfill({ json: { folders: [], notes: [
    { name: 'Scope.md', path: 'Scope.md', abs_path: '/fixture/Scope.md', mtime: 1, preview: '全局笔记保留独立语义' },
  ] } }));
  await page.route('**/api/workspace/note?*', route => route.fulfill({ json: { content: '全局笔记保留独立语义' } }));
  await page.route('**/api/yunbao/notes/context', route => route.fulfill({ json: { active: true, filename: 'Scope.md', storagePath: '/fixture/Scope.md' } }));
  await page.goto('http://localhost:3000/index.html?notesWindow=1');
  await expect(page.locator('[data-surface-contract="notes"][data-notes-window-mode="standalone"]')).toBeVisible();
  await expect(page.locator('.cm-content').first()).toContainText('全局笔记保留独立语义');
  await expect.poll(() => companions.length).toBe(1);
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id', companions[0]);
  await expect(page.getByRole('button', { name: /打开任务记录|Open task records/ })).toHaveCount(0);
  await expect(page.locator('[data-surface-contract="task-records-panel"]')).toHaveCount(0);
  expect(recordRequests).toEqual([]);
});

test('task records expanded panel preserves reading and exposes chat sources and attached drafts through compact restore', async ({ tauriPage: host, page }, info) => {
  test.setTimeout(60_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser', 'Full App layout, isolated data, no model calls');
  await waitForSidecarHealth();
  await host.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(host, { browserMode: true });
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  const sample = JSON.parse(readFileSync(resolve(process.cwd(), '../packages/shared-types/fixtures/task-notes.json'), 'utf8'));
  await page.route('**/api/runs/history*', route => route.fulfill({ json: { runs: [
    { run_id: 'run-a', workspace_id: workspace.id, title: '右栏展开回归', status: 'idle', started_at: '2026-09-20' },
  ] } }));
  await page.route('**/api/runs/run-a/runtime', route => route.fulfill({ json: {
    run_id: 'run-a', runtime: 'clutch', runtime_ref: null,
  } }));
  await page.route('**/api/runs/run-a/state', route => route.fulfill({ json: { run_id: 'run-a', state: {
    run_id: 'run-a', status: 'idle', terminal_logs: [], messages: sample.input.messages,
  } } }));
  await page.routeWebSocket('**/ws/runs/**', socket => socket.onMessage(() => {}));
  const writes: string[] = [];
  await page.route('**/api/yunbao/task-notes/**', route => {
    if (route.request().method() !== 'GET') writes.push(route.request().url());
    return route.fulfill({ json: { document: sample.document, operation: null } });
  });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.reload();
  await page.getByTestId('sidebar-session-run-a').click();
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', 'run-a');
  await page.getByTestId('chat-input').fill('保留原稿，附入后由我决定是否发送');
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  const panel = page.locator('.g2-workspace-panel');
  const reader = page.locator('[data-surface-contract="task-records-panel"]');
  await expect(reader).toBeVisible();
  await reader.getByRole('button', { name: '添加观察', exact: true }).click();
  await reader.getByLabel(/^人工观察/).fill('展开、缩窗和返回均保留草稿');
  const original = await reader.elementHandle();
  const assertGeometry = async (expanded: boolean) => {
    const grid = await page.locator('.g2-workbench-grid').boundingBox();
    const main = await page.locator('.g2-workbench-conversation').boundingBox();
    const bounds = await panel.boundingBox();
    expect(Math.abs(bounds!.y - grid!.y)).toBeLessThan(1);
    expect(Math.abs(bounds!.height - grid!.height)).toBeLessThan(1);
    expect(Math.abs(main!.height - grid!.height)).toBeLessThan(1);
    if (expanded) expect(Math.abs(bounds!.x - main!.x)).toBeLessThan(1);
    else expect(bounds!.x).toBeGreaterThanOrEqual(main!.x + main!.width - 1);
    expect(await original!.evaluate(node => node.isConnected)).toBe(true);
    await expect(reader.getByLabel(/^人工观察/)).toHaveValue('展开、缩窗和返回均保留草稿');
  };
  await assertGeometry(false);
  await panel.getByRole('button', { name: /^(Expand|展开)$/ }).click();
  await expect(panel).toHaveClass(/is-expanded-detail/);
  await assertGeometry(true);
  await page.screenshot({ path: info.outputPath('expanded-panel.png') });
  await page.setViewportSize({ width: 438, height: 760 });
  await expect(panel).toHaveClass(/is-compact-detail/);
  await expect(reader).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 960 });
  await expect(panel).toHaveClass(/is-expanded-detail/);
  await assertGeometry(true);
  await panel.getByRole('button', { name: /^(Collapse|收起)$/ }).click();
  await assertGeometry(false);
  await openRecordItems(page);
  const row = reader.locator('[data-task-note-entry]').first();
  await row.locator(':scope > details > summary').click();
  const evidence = row.locator('.task-record-statement').filter({ has: page.locator('p').filter({ hasText: /^1 failed$/ }) }).first();
  await evidence.locator('details > summary').click();
  const sourceTool = page.locator('[data-turn-id="turn:assistant:turn-a"] [data-tool-id="tool-a"]');
  const assertSourceExposed = async () => {
    await expect(sourceTool.getByTestId('bash-tool-body')).toBeVisible();
    await expect(page.locator('.g2-chat-feed-scroll')).toBeFocused();
    await expect.poll(() => sourceTool.evaluate(node => {
      const box = node.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return hit !== null && node.contains(hit);
    })).toBe(true);
  };
  await panel.getByRole('button', { name: /^(Expand|展开)$/ }).click();
  await evidence.getByRole('button', { name: '查看来源', exact: true }).click();
  await expect(panel).not.toHaveClass(/is-expanded-detail/);
  await assertSourceExposed();
  await assertGeometry(false);
  await page.screenshot({ path: info.outputPath('source-visible-wide.png') });
  await page.setViewportSize({ width: 438, height: 760 });
  await expect(panel).toHaveClass(/is-compact-detail/);
  await evidence.getByRole('button', { name: '查看来源', exact: true }).click();
  await expect(reader).toBeHidden();
  await assertSourceExposed();
  await expect(panel).toHaveAttribute('inert', '');
  await page.screenshot({ path: info.outputPath('source-visible-compact.png') });
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  await expect(reader).toBeVisible();
  expect(await original!.evaluate(node => node.isConnected)).toBe(true);
  await expect(reader.getByLabel(/^人工观察/)).toHaveValue('展开、缩窗和返回均保留草稿');
  await row.locator('.g2-checkbox').click();
  for (const width of [438, 1440]) {
    const reviewTab = page.getByRole('tablist', { name: '任务记录视图' }).getByRole('tab', { name: '复盘', exact: true });
    await reviewTab.click();
    await page.setViewportSize({ width, height: 960 });
    if (width > 640) await panel.getByRole('button', { name: /^(Expand|展开)$/ }).click();
    await reader.getByRole('button', { name: '添加到对话', exact: true }).click();
    const preview = page.getByRole('dialog', { name: '任务记录 · 1 项', exact: true });
    await preview.getByRole('button', { name: '附到当前输入框', exact: true }).click();
    const composer = page.getByTestId('chat-input');
    await expect(composer).toBeVisible();
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue('保留原稿，附入后由我决定是否发送');
    await expect(page.locator('.g2-task-record-attachment').first()).toBeVisible();
    await expect.poll(() => composer.evaluate(node => {
      const box = node.getBoundingClientRect();
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === node;
    })).toBe(true);
    await page.screenshot({ path: info.outputPath(`record-return-composer-${width}.png`) });
    await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
    await expect(reviewTab).toHaveAttribute('aria-selected', 'true');
    expect(await original!.evaluate(node => node.isConnected)).toBe(true);
    await expect(reader.getByLabel(/^人工观察/)).toHaveValue('展开、缩窗和返回均保留草稿');
    await expect(row.getByRole('checkbox')).toBeChecked();
  }
  expect(writes).toEqual([]);
});

test('task records App appearance changes preserve reading selection and IME drafts', async ({ tauriPage: host, page }, info) => {
  test.setTimeout(90_000);
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser', 'Full App with isolated preferences and anonymous evidence, no real model');
  await waitForSidecarHealth();
  await host.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(host, { browserMode: true });
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../packages/shared-types/fixtures/task-notes.json'), 'utf8'));
  fixture.document.entries = Array.from({ length: 2 }, (_, index) => ({
    ...structuredClone(fixture.document.entries[0]), id: `appearance-${index}`, title: `待核查事项 ${index + 1}`,
    task_context: { ...fixture.document.entries[0].task_context, text: '安装仍未验证，必须保留原始反馈。\n\n'.repeat(50) },
  }));
  const recordReads: string[] = [], recordWrites: string[] = [], sent: unknown[] = [];
  await page.route('**/api/runs/history*', route => route.fulfill({ json: { runs: [
    { run_id: 'run-a', workspace_id: workspace.id, title: '外观与输入组合', status: 'idle', started_at: '2026-09-20' },
  ] } }));
  await page.route('**/api/runs/run-a/runtime', route => route.fulfill({ json: {
    run_id: 'run-a', runtime: 'clutch', runtime_ref: null,
  } }));
  await page.route('**/api/runs/run-a/state', route => route.fulfill({ json: { run_id: 'run-a', state: {
    run_id: 'run-a', status: 'idle', terminal_logs: [], messages: fixture.input.messages,
  } } }));
  await page.routeWebSocket('**/ws/runs/**', socket => socket.onMessage(data => sent.push(JSON.parse(String(data)))));
  await page.route('**/api/yunbao/task-notes/**', route => {
    if (route.request().method() !== 'GET') {
      recordWrites.push(route.request().url()); return route.fulfill({ status: 405, json: { detail: 'Unexpected write' } });
    }
    recordReads.push(route.request().url());
    return route.fulfill({ json: { document: fixture.document, operation: null } });
  });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.reload();
  await page.getByTestId('sidebar-session-run-a').click();
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id', 'run-a');
  const composer = page.getByTestId('chat-input');
  await composer.fill('中文输入确认不应发送');
  await composer.dispatchEvent('compositionstart', { data: '确认' });
  // Synthetic composition does not activate the OS IME. Dispatch its key
  // contract rather than a physical Enter that would insert a browser newline.
  await composer.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
  await composer.dispatchEvent('compositionend', { data: '确认' });
  await expect(composer).toHaveValue('中文输入确认不应发送');
  expect(sent.filter((message: any) => typeof message.text === 'string')).toEqual([]);
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  const reader = page.locator('[data-surface-contract="task-records-panel"]');
  await openRecordItems(page);
  const rows = reader.locator('[data-task-note-entry]');
  await expect(rows).toHaveCount(2);
  await rows.nth(0).locator(':scope > label').click();
  await rows.nth(1).locator(':scope > label').click();
  await rows.first().locator(':scope > details > summary').click();
  await reader.getByRole('button', { name: '添加观察', exact: true }).click();
  const observation = reader.getByLabel(/^人工观察/);
  await observation.fill('保留中文观察草稿');
  await observation.dispatchEvent('compositionstart', { data: '草稿' });
  await observation.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
  await observation.dispatchEvent('compositionend', { data: '草稿' });
  await expect(observation).toHaveValue('保留中文观察草稿');
  const rowNode = await rows.first().elementHandle();
  const observations: unknown[] = [];
  for (const setting of [
    { theme: 'dark', label: /Dark|深色/, font: 'XL', scale: 'xlarge', motion: 'reduce' as const },
    { theme: 'light', label: /Light|浅色/, font: 'S', scale: 'small', motion: 'no-preference' as const },
  ]) {
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.emulateMedia({ reducedMotion: setting.motion });
    await openSettings(host);
    await page.getByRole('tablist', { name: /Font Size|字体大小/ }).getByRole('tab', { name: setting.font, exact: true }).click();
    await page.getByTestId('settings-nav-appearance').click();
    await page.getByRole('tablist', { name: /Light\/Dark|明暗/ }).getByRole('tab', { name: setting.label }).click();
    await closeSettings(host);
    await expect(page.locator('html')).toHaveAttribute('data-color-scheme', setting.theme);
    await expect(page.locator('html')).toHaveAttribute('data-font-scale', setting.scale);
    for (const width of [1440, 980, 640, 438]) {
      await page.setViewportSize({ width, height: 960 });
      if (!await reader.isVisible()) await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
      await expect(reader).toBeVisible();
      await expect(observation).toHaveValue('保留中文观察草稿');
      await expect(rows.nth(0).getByRole('checkbox')).toBeChecked();
      await expect(rows.nth(1).getByRole('checkbox')).toBeChecked();
      expect(await rowNode!.evaluate(node => node.isConnected)).toBe(true);
      const size = await reader.evaluate(node => ({ client: node.clientWidth, scroll: node.scrollWidth }));
      expect(size.scroll).toBeLessThanOrEqual(size.client + 1);
      await reader.getByRole('button', { name: '添加到对话', exact: true }).click();
      const preview = page.getByRole('dialog', { name: '任务记录 · 2 项', exact: true });
      await expect(preview).toBeVisible();
      // Preserve real entry motion; inspect the settled surface, not a fade frame.
      await preview.evaluate(async node => {
        const animations = node.parentElement!.getAnimations({ subtree: true });
        await Promise.all(animations.filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity)
          .map(animation => animation.finished));
      });
      await expect(preview).toHaveCSS('opacity', '1');
      await expect(preview).toContainText('待核查事项 1');
      await expect(preview).toContainText('待核查事项 2');
      const attach = preview.getByRole('button', { name: '附到当前输入框', exact: true });
      await expect(attach).toBeInViewport();
      const bounds = await preview.boundingBox();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
      // Long task-record material uses the established reading width,
      // not the compact confirmation-dialog width; narrow hosts still fit.
      const availableWidth = await preview.evaluate(node => {
        const overlay = node.parentElement!;
        const style = getComputedStyle(overlay);
        return overlay.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      });
      expect(bounds!.width).toBeCloseTo(Math.min(760, availableWidth), 0);
      const appearance = await preview.evaluate(node => ({
        font: getComputedStyle(node).fontFamily, size: getComputedStyle(node).fontSize,
        bg: getComputedStyle(node).backgroundColor, scheme: document.documentElement.dataset.colorScheme,
        scale: document.documentElement.dataset.fontScale, motion: matchMedia('(prefers-reduced-motion: reduce)').matches,
      }));
      expect(appearance.font).toContain('Schibsted');
      expect(appearance.scheme).toBe(setting.theme);
      expect(appearance.motion).toBe(setting.motion === 'reduce');
      expect(appearance.size).toBe(setting.scale === 'xlarge' ? '18px' : '12px');
      // Official 2.1.1 --color-surface-raised: #292929 / #ffffff.
      expect(appearance.bg).toBe(setting.theme === 'dark' ? 'rgb(41, 41, 41)' : 'rgb(255, 255, 255)');
      observations.push({ theme: setting.theme, width, ...appearance, bounds, size });
      if (width === 438 || width === 1440) await page.screenshot({ path: info.outputPath(`record-appearance-${setting.theme}-${width}.png`) });
      const previewBody = preview.locator('.ui-dialog__body');
      await previewBody.evaluate(node => { node.scrollTop = node.scrollHeight; });
      expect(await previewBody.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
      await expect(attach).toBeInViewport();
      await page.keyboard.press('Escape');
      await expect(preview).toHaveCount(0);
      await expect(reader.getByRole('button', { name: '添加到对话', exact: true })).toBeFocused();
    }
  }
  expect(recordWrites).toEqual([]);
  expect(sent.filter((message: any) => typeof message.text === 'string')).toEqual([]);
  await info.attach('record-appearance', { body: JSON.stringify({ observations, recordReads, recordWrites }), contentType: 'application/json' });
});

test('task records App bounded trace stays independent during stream replay and responsive reading', async ({ tauriPage: host, page }, info) => {
  test.setTimeout(90_000);
  const expect = browserExpect;
  const productionUi = process.env.YUNBAO_TEST_PRODUCTION_UI === '1';
  test.skip(info.project.name !== 'visual-browser', 'Full App transport/DOM fixture; no real model or production writes');
  await waitForSidecarHealth();
  await host.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(host, { browserMode: true });
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  const runId = 'record-performance';
  const sample = JSON.parse(readFileSync(resolve(process.cwd(), '../packages/shared-types/fixtures/task-notes.json'), 'utf8'));
  const messages = Array.from({ length: 100 }, (_, index) => ({
    id: `record-history-${index}`, turnId: `turn-${index}`, agent: index % 2 ? 'Assistant' : 'User',
    text: (`过程 ${index}：保留反馈、失败和待核验结果。\n`).repeat(12),
  }));
  const document = { ...sample.document, run_id: runId, entries: Array.from({ length: 40 }, (_, index) => ({
    ...sample.document.entries[0], id: `record-entry-${index}`, title: `核查事项 ${index + 1}`,
  })) };
  const diagnostics = {
    run_id: runId, source_range: { captured_at: '2026-09-20T00:00:00Z', first_message_id: messages[0].id,
      last_message_id: messages.at(-1)!.id, coverage: 'partial', limitations: ['有界匿名性能样本，非真实任务证据'] },
    sources: messages.map(message => ({ key: { kind: 'message', run_id: runId, message_id: message.id },
      text: message.text, data: { agent: message.agent, turnId: message.turnId }, limitations: [] })),
    tool_statistics: { total: 0, completed: 0, failed: 0, cancelled: 0, awaiting: 0, running: 0, rejected: 0, unknown: 0, failure_rate: null },
    availability: { tool_duration: 'unavailable', request_usage: 'unavailable', context_composition: 'unavailable', skill_usage: 'explicit_only' },
  };
  const reads: string[] = [], writes: string[] = [];
  await page.route('**/api/runs/history*', route => route.fulfill({ json: { runs: [
    { run_id: runId, workspace_id: workspace.id, title: '记录与流式组合验证', status: 'idle', started_at: '2026-09-20' },
  ] } }));
  let state: Record<string, unknown> = { run_id: runId, status: 'idle', messages, terminal_logs: [] };
  await page.route(`**/api/runs/${runId}/runtime`, route => route.fulfill({ json: {
    run_id: runId, runtime: 'clutch', runtime_ref: null,
  } }));
  await page.route(`**/api/runs/${runId}/state`, route => route.fulfill({ json: { run_id: runId, state } }));
  await page.route('**/api/yunbao/task-notes/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') { writes.push(path); return route.fulfill({ status: 405, json: { detail: 'No implicit writes' } }); }
    reads.push(path);
    return route.fulfill({ json: path.endsWith('/diagnostics') ? diagnostics : path.endsWith('/attention') ? { attention: null } : { document, operation: null } });
  });
  let send!: (patch: Record<string, unknown>) => void;
  await page.routeWebSocket(`**/ws/runs/${runId}*`, socket => {
    socket.onMessage(() => {});
    send = patch => { state = { ...state, ...patch }; socket.send(JSON.stringify({ event: 'state_patch', data: { run_id: runId, patch } })); };
    send(state);
  });
  // Count actual React root commits without a production profiling owner.
  await page.addInitScript(() => {
    (window as any).recordCommits = 0;
    (window as any).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true, renderers: new Map(), inject() { return 1; },
      onCommitFiberRoot() { (window as any).recordCommits += 1; }, onCommitFiberUnmount() {},
    };
  });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.reload();
  if (productionUi) await expect(page.locator('script[type="module"]')).toHaveAttribute('src', /\.\/assets\/index-.+\.js/);
  await page.getByTestId(`sidebar-session-${runId}`).click();
  const feed = page.locator('.g2-chat-feed-host');
  await expect(feed).toHaveAttribute('data-active-run-id', runId);
  await expect.poll(() => Boolean(send)).toBe(true);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  if (!productionUi) await cdp.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  const reader = page.locator('[data-surface-contract="task-records-panel"]');
  await expect(reader.locator('[data-task-note-entry]')).toHaveCount(20);
  await openRecordItems(page);
  const row = reader.locator('[data-task-note-entry]').first();
  await row.locator(':scope > details > summary').click();
  await row.locator(':scope > label').click();
  await reader.getByRole('button', { name: '添加观察', exact: true }).click();
  await reader.getByLabel(/^人工观察/).fill('核查中的观察草稿');
  const rowHandle = await row.elementHandle();
  const tabs = page.getByRole('tablist', { name: '任务记录视图' });
  await tabs.getByRole('tab', { name: '复盘', exact: true }).click();
  await openRecordIndex(page);
  const trace = page.getByRole('region', { name: '任务轨迹', exact: true });
  await expect(trace).toContainText('100 个消息位置');
  await expect(trace.locator('.task-trace-position')).toHaveCount(20);
  await expect(trace.locator('.task-trace-overview [role="button"]')).toHaveCount(24);
  await trace.locator('.task-trace-overview [role="button"]').last().focus();
  await page.keyboard.press('Enter');
  await expect(trace.locator('.task-trace-local')).toHaveCount(1);
  const selected = trace.locator('[data-trace-selected="true"]');
  const selectedHandle = await selected.elementHandle();
  const projectionFunctions = (coverage: any) => coverage.result.flatMap((script: any) => script.functions)
    .filter((fn: any) => fn.functionName === 'projectChatFeedState');
  const projectionCalls = (coverage: any) => projectionFunctions(coverage)
    .reduce((sum: number, fn: any) => sum + fn.ranges[0].count, 0);
  const localCoverage = productionUi ? null : await cdp.send('Profiler.takePreciseCoverage');
  if (localCoverage) expect(projectionCalls(localCoverage), 'Local record navigation must not reproject the main transcript').toBe(0);
  // V8 omits scripts with no execution. Prove the same measurement observes
  // this function when a real snapshot change requires a projection.
  send({ status: 'running', assistant_stream: { turn_id: 'record-stream', last_seq: 1, blocks: [
    { block_id: 'answer', kind: 'answer', text: '投影采集正向校验', sealed: false },
  ] } });
  await expect(feed).toContainText('投影采集正向校验');
  const streamCoverage = productionUi ? null : await cdp.send('Profiler.takePreciseCoverage');
  if (streamCoverage) {
    expect(projectionFunctions(streamCoverage).length).toBeGreaterThan(0);
    expect(projectionCalls(streamCoverage), 'The profiler must observe actual snapshot reprojection').toBeGreaterThan(0);
    await cdp.send('Profiler.stopPreciseCoverage');
  }
  // Cache nodes before sampling, and avoid auto-retrying DOM matchers inside
  // the burst: their failure diagnostics build a full accessibility snapshot.
  const traceHandle = await trace.elementHandle();
  const scrollHandle = await trace.locator('..').elementHandle();
  const feedHandle = await feed.elementHandle();
  const readerTop = await scrollHandle!.evaluate(el => el.scrollTop);
  const sampleCpu = process.env.YUNBAO_TEST_CPU_PROFILE === '1';
  const timelineEvents: unknown[] = [];
  if (sampleCpu) {
    await cdp.send('Profiler.start');
    cdp.on('Tracing.dataCollected', ({ value }) => timelineEvents.push(...value));
    await cdp.send('Tracing.start', { categories: 'devtools.timeline', transferMode: 'ReportEvents' });
  }
  // Timing is measured without V8 precise coverage instrumentation.
  await page.evaluate(() => {
    const metrics = { longTasks: [] as number[], frameGaps: [] as number[], supported: PerformanceObserver.supportedEntryTypes.includes('longtask'), running: true, commitsBefore: (window as any).recordCommits };
    (window as any).recordPerformance = metrics;
    if (metrics.supported) {
      const observer = new PerformanceObserver(list => metrics.longTasks.push(...list.getEntries().map(entry => entry.duration)));
      observer.observe({ type: 'longtask', buffered: false }); (window as any).recordLongTasks = observer;
    }
    let previous: number | null = null;
    const tick = (now: number) => {
      if (previous !== null) metrics.frameGaps.push(now - previous);
      previous = now;
      if (metrics.running) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const nodeCounts: number[] = [];
  for (let batch = 1; batch <= 20; batch++) {
    for (let delta = 0; delta < 10; delta++) {
      const seq = batch * 10 + delta;
      send({ status: 'running', assistant_stream: { turn_id: 'record-stream', last_seq: seq, blocks: [
        { block_id: 'answer', kind: 'answer', text: `流式 ${seq}。${'增量内容。'.repeat(seq)}`, sealed: false },
      ] } });
    }
    await page.waitForFunction(({ element, text }) => element!.textContent?.includes(text),
      { element: feedHandle, text: `流式 ${batch * 10 + 9}。` });
    expect(await selectedHandle!.evaluate(el => el.isConnected && el.getAttribute('data-trace-selected') === 'true')).toBe(true);
    expect(await scrollHandle!.evaluate(el => el.scrollTop)).toBe(readerTop);
    nodeCounts.push(await traceHandle!.evaluate(el => el.querySelectorAll('*').length));
  }
  const metrics = await page.evaluate(() => {
    const result = (window as any).recordPerformance;
    result.running = false; (window as any).recordLongTasks?.disconnect();
    return { ...result, commitsAfter: (window as any).recordCommits };
  });
  if (sampleCpu) {
    const { profile } = await cdp.send('Profiler.stop');
    await info.attach('record-stream-cpu', { body: JSON.stringify(profile), contentType: 'application/json' });
    const complete = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
    await cdp.send('Tracing.end');
    await complete;
    await info.attach('record-stream-timeline', { body: JSON.stringify(timelineEvents), contentType: 'application/json' });
  }
  expect(metrics.commitsAfter).toBeGreaterThan(metrics.commitsBefore);
  expect(new Set(nodeCounts).size).toBe(1);
  expect(reads.slice().sort()).toEqual([
    `/api/yunbao/task-notes/${runId}`,
    `/api/yunbao/task-notes/${runId}/attention`,
    `/api/yunbao/task-notes/${runId}/diagnostics`,
  ]);
  expect(writes).toEqual([]);
  await tabs.getByRole('tab', { name: '概况', exact: true }).click();
  await expect(reader.getByLabel(/^人工观察/)).toHaveValue('核查中的观察草稿');
  await expect(row.getByRole('checkbox')).toBeChecked();
  expect(await rowHandle!.evaluate(el => el.isConnected)).toBe(true);
  await page.getByRole('button', { name: /Hide panel|隐藏面板/, exact: true }).click();
  await expect(page.locator('.task-record-detail')).toHaveAttribute('inert', '');
  for (let seq = 210; seq < 230; seq++) send({ context_tokens: seq });
  await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
  await expect(reader.getByLabel(/^人工观察/)).toHaveValue('核查中的观察草稿');
  expect(reads).toHaveLength(4); // Initial attention + document + diagnostics, then one document refresh.
  expect(reads.at(-1)).toBe(`/api/yunbao/task-notes/${runId}`);
  for (const width of [1440, 980, 640, 438]) {
    await page.setViewportSize({ width, height: 960 });
    // A compact reader covers the Composer; do not click through its overlay.
    if (!await reader.isVisible()) await page.getByRole('button', { name: /打开任务记录|Open task records/ }).click();
    await expect(reader).toBeVisible();
    const geometry = await reader.evaluate(el => ({ width: el.getBoundingClientRect().width, client: el.clientWidth, scroll: el.scrollWidth }));
    expect(geometry.width).toBeGreaterThan(250);
    expect(geometry.scroll).toBeLessThanOrEqual(geometry.client + 1);
    await expect(row.getByRole('checkbox')).toBeChecked();
    expect(await rowHandle!.evaluate(el => el.isConnected)).toBe(true);
    await page.screenshot({ path: info.outputPath(`record-stream-reader-${width}.png`) });
  }
  expect(writes).toEqual([]);
  await info.attach('record-stream-performance', { body: JSON.stringify({ metrics, nodeCounts, reads, writes,
    // Minification removes the stable function name; unknown is not zero.
    projectionCallsForLocalActions: localCoverage ? projectionCalls(localCoverage) : null,
    projectionPositiveControl: streamCoverage ? projectionCalls(streamCoverage) : null, sampleCpu, productionUi,
    scope: `Chrome ${productionUi ? 'release' : 'dev'} App, 100 messages, 40 record entries, 200 cumulative stream patches; timing excludes precise coverage`,
  }, null, 2), contentType: 'application/json' });
  await cdp.detach();
});

test.beforeEach(async ({page},info) => {
  if(process.env.YUNBAO_TEST_PRODUCTION_UI!=='1'||info.project.name!=='visual-browser')return;
  // Exercise the unchanged release JS while keeping all HTTP/WS activity in
  // the existing test sandbox. Never send test actions to installed port 8125.
  await page.route('http://localhost:8125/**',async route=>{
    const url=new URL(route.request().url());url.hostname='127.0.0.1';url.port='8124';
    await route.fulfill({response:await route.fetch({url:url.href})});
  });
  await page.addInitScript(()=>{
    const BrowserWebSocket=window.WebSocket;
    window.WebSocket=class extends BrowserWebSocket {
      constructor(input:string|URL,protocols?:string|string[]){
        const url=new URL(input);
        if(url.hostname==='localhost'&&url.port==='8125'){url.hostname='127.0.0.1';url.port='8124';}
        super(url,protocols);
      }
    };
  });
});

for (const outputSize of ['short', 'long'] as const) {
test(`main stream replay keeps one projection and stable reading under cumulative bursts (${outputSize})`, async ({page:browserPage},info) => {
  test.setTimeout(90_000);
  const expect=browserExpect;
  test.skip(info.project.name!=='visual-browser','Real App transport-to-DOM fixture; no model or production writes');
  const pageErrors:string[]=[];
  browserPage.on('pageerror',error=>pageErrors.push(error.message));
  expect(['8125','8300','8400']).not.toContain(new URL(sidecarBaseUrl()).port);
  expect(process.env.CLUTCH_E2E_SANDBOX).toBeTruthy();
  // The release bundle targets 8125. Route its existing HTTP boundary to this
  // isolated test sidecar before navigation, never to the installed App.
  await browserPage.route('**/*', async route=>{
    const url=new URL(route.request().url());
    if(['localhost','127.0.0.1'].includes(url.hostname)){
      if(url.pathname.startsWith('/api/')||url.pathname==='/health'){
        const response=await route.fetch({url:sidecarBaseUrl()+url.pathname+url.search});
        return route.fulfill({response});
      }
      if(url.port==='3000')return route.continue();
    }
    return route.abort();
  });
  const socketPaths:string[]=[];
  await browserPage.routeWebSocket('**/ws/**',socket=>{
    socketPaths.push(new URL(socket.url()).pathname);
    socket.onMessage(()=>{});
  });
  await waitForSidecarHealth();
  const authorization=await sidecarFetch('/api/workspaces',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({path:process.env.CLUTCH_E2E_SANDBOX})});
  expect(authorization.ok).toBe(true);
  const workspace=await (await sidecarFetch('/api/workspace')).json();
  const runId='render-stability-run';
  const messages=Array.from({length:80},(_,i)=>({id:'history-'+i,role:i%2?'assistant':'user',agent:i%2?'云宝':'User',avatar:'',time:'13:00',text:('历史 '+i+'，稳定消息内容。').repeat(25),
    ...(i%2?{toolSteps:Array.from({length:5},(_,tool)=>({id:`read-${i}-${tool}`,tool:'Read',kind:'read',title:'Read',status:'completed',
      arguments:{path:`docs/report-${tool}.md`},detail:'{}\n\n── result ──\n读取结果\n'}))}:{})}));
  let state:Record<string,unknown>={run_id:runId,status:'idle',messages,terminal_logs:[]};
  let holdNextStateRead=false;
  let releaseStateRead:(()=>void)|undefined;
  let staleResponseDelivered=false;
  const otherRun='render-other-run';
  const otherState={run_id:otherRun,status:'idle',messages:[{id:'other-history',role:'assistant',agent:'云宝',text:'另一会话的独立内容'}],terminal_logs:[]};
  await browserPage.route('**/api/runs/history*',route=>route.fulfill({json:{runs:[
    {run_id:runId,workspace_id:workspace.id,title:'Rendering fixture',status:'idle',started_at:'2026-09-06'},
    {run_id:otherRun,workspace_id:workspace.id,title:'Other fixture',status:'idle',started_at:'2026-09-06'},
  ]}}));
  await browserPage.route('**/api/runs/'+runId+'/state',async route=>{
    if(holdNextStateRead){
      holdNextStateRead=false;
      // A background read began before a new stream update. Deliver its older
      // terminal response only after switching away, returning and reconnecting.
      const stale={...state,status:'idle',assistant_stream:{turn_id:'reconnect-turn',last_seq:1,blocks:[]},
        messages:[...(state.messages as unknown[]),{id:'stale-http-answer',role:'assistant',agent:'云宝',text:'STALE_HTTP_RESULT'}]};
      await new Promise<void>(resolve=>{releaseStateRead=resolve;});
      await route.fulfill({json:{run_id:runId,state:stale}});
      staleResponseDelivered=true;
      return;
    }
    await route.fulfill({json:{run_id:runId,state}});
  });
  await browserPage.route('**/api/runs/'+otherRun+'/state',route=>route.fulfill({json:{run_id:otherRun,state:otherState}}));
  for(const id of [runId,otherRun])await browserPage.route('**/api/runs/'+id+'/runtime',route=>route.fulfill({
    json:{run_id:id,runtime:'clutch',runtime_ref:null},
  }));
  await browserPage.routeWebSocket('**/ws/runs/'+otherRun+'*',socket=>{
    socket.onMessage(()=>{});
    socket.send(JSON.stringify({event:'state_patch',data:{run_id:otherRun,patch:otherState}}));
  });
  let send:((patch:Record<string,unknown>)=>void)|undefined;
  let liveSocket:WebSocketRoute|undefined;
  let connections=0;
  let reconnectSnapshot:Record<string,unknown>|undefined;
  await browserPage.routeWebSocket('**/ws/runs/'+runId+'*',socket=>{
    liveSocket=socket;
    connections++;
    socket.onMessage(()=>{});
    send=patch=>{state={...state,...patch};socket.send(JSON.stringify({event:'state_patch',data:{run_id:runId,patch}}));};
    socket.send(JSON.stringify({event:'state_patch',data:{run_id:runId,patch:reconnectSnapshot??state}}));
    reconnectSnapshot=undefined;
  });
  await browserPage.goto('http://localhost:3000'); await browserPage.getByTestId('sidebar-session-'+runId).click();
  await expect.poll(()=>({connected:Boolean(send),paths:socketPaths}),{message:'Fixture socket routing must reach the selected run'})
    .toMatchObject({connected:true});
  const feed=browserPage.locator('.g2-chat-feed-host');
  await expect(feed).toHaveAttribute('data-active-run-id',runId);
  // Exercise an output far longer than the former ~1k-character sample through
  // the same production App, socket, projection and Markdown consumers.
  const outputChunk=outputSize==='long'?'增量内容。'.repeat(128):'增量内容。';
  const stream=(seq:number)=>({turn_id:'render-turn',last_seq:seq,blocks:[{block_id:'answer',kind:'answer',text:'累计回答 '+seq+'。'+ outputChunk.repeat(seq),sealed:false}]});
  send!({status:'running',assistant_stream:stream(1)});
  await browserPage.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  await expect(feed).toContainText('累计回答 1。');
  await expect(browserPage.getByTestId('working-indicator')).toHaveCount(1);
  const workingIndicator=await browserPage.getByTestId('working-indicator').elementHandle();
  const scroll=browserPage.locator('.g2-chat-feed-scroll');
  await scroll.hover({position:{x:350,y:40}});
  await browserPage.mouse.wheel(0,700);
  await expect.poll(()=>scroll.evaluate(element=>element.scrollTop)).toBe(700);
  await browserPage.mouse.wheel(0,-250);
  await expect.poll(()=>scroll.evaluate(element=>element.scrollTop)).toBe(450);
  const readingTop=await scroll.evaluate(element=>element.scrollTop);
  const historyRows=await feed.locator('[data-message-anchor^="history-"]').elementHandles();
  expect(historyRows).toHaveLength(80);
  await browserPage.evaluate(()=>{
    const metrics={longTasks:[] as number[],longTasksSupported:PerformanceObserver.supportedEntryTypes.includes('longtask'),mutations:0,nodes:[] as number[]};
    (window as any).renderMetrics=metrics;
    const observer=new MutationObserver(records=>{metrics.mutations+=records.length;});
    observer.observe(document.querySelector('.g2-chat-feed-host')!,{subtree:true,childList:true,characterData:true});
    (window as any).renderObserver=observer;
    if(metrics.longTasksSupported){
      const longTasks=new PerformanceObserver(list=>metrics.longTasks.push(...list.getEntries().map(entry=>entry.duration)));
      longTasks.observe({type:'longtask',buffered:false});(window as any).longTaskObserver=longTasks;
    }
  });
  const profiler=process.env.CLUTCH_E2E_STREAM_PROFILE==='1'
    ? await browserPage.context().newCDPSession(browserPage):null;
  if(profiler){await profiler.send('Profiler.enable');await profiler.send('Profiler.start');}
  const started=Date.now();
  for(let batch=0;batch<20;batch++){
    const latest=(batch+1)*10;
    for(let seq=latest-9;seq<=latest;seq++)send!({assistant_stream:stream(seq)});
    send!({assistant_stream:stream(latest-1)}); // late cumulative replay must never replace the latest text
    await expect(feed).toContainText('累计回答 '+latest+'。');
    expect(await workingIndicator!.evaluate(element=>element===document.querySelector('[data-testid="working-indicator"]'))).toBe(true);
    expect(await scroll.evaluate(element=>element.scrollTop)).toBe(readingTop);
    await browserPage.evaluate(()=>{(window as any).renderMetrics.nodes.push(document.querySelectorAll('.g2-chat-feed-host *').length)});
  }
  for(const row of historyRows)expect(await row.evaluate(element=>element.isConnected
    &&document.querySelector(`[data-message-anchor="${element.getAttribute('data-message-anchor')}"]`)===element)).toBe(true);
  send!({assistant_stream:stream(201)});
  await expect(feed).toContainText('累计回答 201。');
  expect(await scroll.evaluate(element=>element.scrollTop)).toBe(readingTop);
  // Deliver a burst while the actual sidebar changes session. The new run
  // must own its content; returning restores A from its latest snapshot.
  send!({assistant_stream:stream(202)});
  await browserPage.getByTestId('sidebar-session-'+otherRun).click();
  await expect(feed).toHaveAttribute('data-active-run-id',otherRun);
  await expect(feed).toContainText('另一会话的独立内容');
  await expect(feed.locator('[data-message-anchor^="history-"]')).toHaveCount(0);
  await expect(browserPage.getByTestId('working-indicator')).toHaveCount(0);
  await browserPage.getByTestId('sidebar-session-'+runId).click();
  await expect(feed).toHaveAttribute('data-active-run-id',runId);
  await expect(feed).toContainText('累计回答 202。');
  await expect(feed).not.toContainText('另一会话的独立内容');
  await expect.poll(()=>scroll.evaluate(element=>element.scrollTop)).toBe(readingTop);
  await expect(browserPage.getByTestId('working-indicator')).toHaveCount(1);
  send!({assistant_stream:stream(203)});
  await expect(feed).toContainText('累计回答 203。');
  expect(await scroll.evaluate(element=>element.scrollTop)).toBe(readingTop);
  const finalText=stream(203).blocks[0].text;
  send!({status:'idle',assistant_stream:{turn_id:'render-turn',last_seq:204,blocks:[]},messages:[...messages,{id:'render-answer',turn_id:'render-turn',role:'assistant',agent:'云宝',avatar:'',time:'13:01',text:finalText}]});
  await expect(browserPage.getByTestId('working-indicator')).toHaveCount(0);
  await expect(feed.getByText(finalText,{exact:true})).toHaveCount(1);
  expect(await scroll.evaluate(element=>element.scrollTop)).toBe(readingTop);
  await scroll.hover({position:{x:350,y:40}});
  await browserPage.mouse.wheel(0,250);
  await expect.poll(()=>scroll.evaluate(element=>element.scrollTop)).toBe(700);
  const metrics=await browserPage.evaluate(()=>{
    (window as any).renderObserver.disconnect();(window as any).longTaskObserver?.disconnect();
    return (window as any).renderMetrics;
  });
  if(profiler){
    const {profile}=await profiler.send('Profiler.stop');
    await info.attach('stream-cpu-profile',{body:JSON.stringify(profile),contentType:'application/json'});
    await profiler.detach();
  }
  const evidence={...metrics,elapsedMs:Date.now()-started,historyMessages:80,historyTools:200,
    outputSize,finalCharacters:finalText.length,scope:'Anonymous full-App network replay; not a real provider or native-window measurement'};
  await info.attach('transport-dom-performance',{body:JSON.stringify(evidence,null,2),contentType:'application/json'});
  console.log('transport-dom-performance',JSON.stringify(evidence));
  expect(Math.max(...metrics.nodes)-Math.min(...metrics.nodes)).toBeLessThan(100);

  // The performance sample above remains separate from controlled latency.
  const recoveryStream=(seq:number)=>({turn_id:'reconnect-turn',last_seq:seq,
    blocks:[{block_id:'recovery-answer',kind:'answer',text:'重连回答 '+seq+'。',sealed:false}]});
  holdNextStateRead=true;
  send!({status:'running',assistant_stream:recoveryStream(1)});
  await expect.poll(()=>Boolean(releaseStateRead),{message:'Hold a real App background HTTP read'}).toBe(true);
  send!({assistant_stream:recoveryStream(2)});
  await expect(feed).toContainText('重连回答 2。');
  await browserPage.getByTestId('sidebar-session-'+otherRun).click();
  await expect(feed).toHaveAttribute('data-active-run-id',otherRun);
  await expect(feed).not.toContainText('重连回答');
  await browserPage.getByTestId('sidebar-session-'+runId).click();
  await expect(feed).toContainText('重连回答 2。');
  const beforeReconnect=connections;
  reconnectSnapshot={...state,assistant_stream:recoveryStream(1)};
  await liveSocket!.close({code:1012,reason:'Isolated replay reconnect'});
  await expect.poll(()=>connections).toBe(beforeReconnect+1);
  // Reading the stale first frame must not regress the retained sequence.
  await browserPage.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  await expect(feed).toContainText('重连回答 2。');
  send!({assistant_stream:recoveryStream(3)});
  await expect(feed).toContainText('重连回答 3。');
  const lateResponse=browserPage.waitForResponse(response=>new URL(response.url()).pathname==='/api/runs/'+runId+'/state');
  releaseStateRead!();
  await expect.poll(()=>staleResponseDelivered).toBe(true);
  await (await lateResponse).finished();
  await browserPage.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  await expect(feed).not.toContainText('STALE_HTTP_RESULT');
  await expect(feed).toContainText('重连回答 3。');
  await expect(browserPage.getByTestId('working-indicator')).toHaveCount(1);
  send!({status:'idle',assistant_stream:{turn_id:'reconnect-turn',last_seq:4,blocks:[]},
    messages:[...(state.messages as unknown[]),{id:'recovery-sealed',turn_id:'reconnect-turn',role:'assistant',agent:'云宝',text:'重连回答 3。'}]});
  await expect(feed.getByText('重连回答 3。',{exact:true})).toHaveCount(1);
  await expect(browserPage.getByTestId('working-indicator')).toHaveCount(0);
  await expect(feed).not.toContainText('STALE_HTTP_RESULT');
  expect(pageErrors).toEqual([]);
});
}

test('artifact card and directory result open the same run-bound Markdown preview', async ({tauriPage:page,page:browserPage},info) => {
  test.setTimeout(45_000);
  test.skip(info.project.name !== 'visual-browser', 'Real App, isolated file boundary, no model request');
  await waitForSidecarHealth();
  await page.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(page, {browserMode:true});
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  const runId = 'artifact-preview-run';
  const name = '任务卡片工程链-沉淀指令-优化版.md';
  const path = '.clutch/artifacts/' + name;
  await browserPage.route('**/api/runs/history*', route => route.fulfill({json:{runs:[{
    run_id:runId,workspace_id:workspace.id,title:'Artifact preview fixture',status:'idle',started_at:'2026-09-06',
  }]}}));
  await browserPage.routeWebSocket('**/ws/runs/**', socket => socket.onMessage(() => {}));
  await browserPage.route('**/api/runs/'+runId+'/state', route => route.fulfill({json:{run_id:runId,state:{
    run_id:runId,status:'idle',terminal_logs:[],messages:[{
      id:'artifact-message',turnId:'artifact-turn',agent:'云宝',avatar:'',time:'17:19',text:'这次是真的保存好了',
      filesChanged:[path],toolSteps:[{id:'ls',tool:'clutch-tools__list_dir',kind:'list',status:'completed',title:'List',
        arguments:{path:'.clutch/artifacts'},detail:'.clutch/artifacts\n\n── result ──\n'+name}],
    }],
  }}}));
  const reads: {path:string|null,runId:string|null}[] = [];
  await browserPage.route('**/api/workspace/file/resolve?*', route => {
    const params = new URL(route.request().url()).searchParams;
    reads.push({path:params.get('path'),runId:params.get('run_id')});
    return route.fulfill({json:{ok:true,path:params.get('path'),workspace_path:workspace.workspace_path}});
  });
  await browserPage.route('**/api/workspace/file?*', route => {
    const params = new URL(route.request().url()).searchParams;
    reads.push({path:params.get('path'),runId:params.get('run_id')});
    return route.fulfill({json:{content:params.get('path') === path ? '# 正确产物\n\n这是 **Markdown 预览**。' : '错误的根目录同名文件'}});
  });
  await browserPage.reload();
  await browserPage.getByTestId('sidebar-session-'+runId).click();
  const preview = browserPage.locator('[data-file-preview-owner="g2-file-preview"]');
  await browserPage.locator('.turn-files [data-testid="workspace-output-open"]').click();
  await browserExpect(preview.getByRole('heading', {name:'正确产物'})).toBeVisible();
  await browserExpect(preview.locator('strong')).toHaveText('Markdown 预览');
  await browserPage.locator('.tf-head').click();
  await browserPage.locator('.tl-car').click();
  await browserPage.getByTestId('tool-glob-result-open').click();
  await browserExpect.poll(() => reads.length).toBe(4);
  await browserExpect(preview.getByRole('heading', {name:'正确产物'})).toBeVisible();
  browserExpect(reads).toHaveLength(4);
  browserExpect(reads).toEqual(Array(4).fill({path,runId}));
  await info.attach('artifact-file-routing', {body:JSON.stringify(reads),contentType:'application/json'});
});

test('file preview keeps one panel across delayed reads refresh failures and replacement',async({tauriPage:page,page:browserPage},info)=>{
  test.setTimeout(45_000);
  const expect=browserExpect;
  test.skip(info.project.name!=='visual-browser','Real App with isolated file responses');
  await waitForSidecarHealth();await page.waitForSelector('[data-testid="nav-new-chat"]',30_000);
  await authorizeSandboxWorkspace(page,{browserMode:true});
  const workspace=await (await sidecarFetch('/api/workspace')).json();
  await browserPage.route('**/api/runs/history*',route=>route.fulfill({json:{runs:[{run_id:'file-preview-run',workspace_id:workspace.id,title:'Preview fixture',workflow_id:'',status:'idle',started_at:'2026-09-06'}]}}));
  await browserPage.routeWebSocket('**/ws/runs/**',socket=>socket.onMessage(()=>{}));
  await browserPage.route('**/api/runs/file-preview-run/state',route=>route.fulfill({json:{run_id:'file-preview-run',state:{run_id:'file-preview-run',status:'idle',messages:[{id:'file-links',agent:'云宝',avatar:'',time:'13:00',text:'[File A](a.txt)\n\n[File B](b.txt)'}],terminal_logs:[]}}}));
  await browserPage.route('**/api/workspace/file/resolve?*',route=>route.fulfill({json:{ok:true,path:new URL(route.request().url()).searchParams.get('path'),workspace_path:workspace.workspace_path}}));
  let releaseA!:()=>void,releaseB!:()=>void,failB=false,bodyB='file B original';
  const pendingA=new Promise<void>(resolve=>{releaseA=resolve});let pendingB=Promise.resolve();
  const scopes:string[]=[];
  await browserPage.route('**/api/workspace/file?*',async route=>{
    const url=new URL(route.request().url());scopes.push(url.searchParams.get('run_id')!);
    if(url.searchParams.get('path')==='a.txt'){await pendingA;await route.fulfill({json:{content:'late A'}});return}
    await pendingB;
    await route.fulfill(failB?{status:503,json:{detail:'File unavailable'}}:{json:{content:bodyB}});
  });
  await browserPage.reload();await browserPage.getByTestId('sidebar-session-file-preview-run').click();
  await browserPage.getByText('File A',{exact:true}).click();
  await expect(browserPage.locator('.g2-file-preview-loading')).toBeVisible();
  await browserPage.getByText('File B',{exact:true}).click();
  const preview=browserPage.locator('[data-file-preview-owner="g2-file-preview"]');
  await expect(preview).toContainText('file B original');
  releaseA();await expect(preview).not.toContainText('late A');
  const identity=await preview.elementHandle();
  await browserPage.getByRole('button',{name:/^(Expand|展开)$/}).click();
  pendingB=new Promise<void>(resolve=>{releaseB=resolve});failB=true;
  await preview.getByRole('button',{name:/^(刷新|Refresh)$/}).click();
  await expect(preview).toHaveClass(/is-refreshing/);await expect(preview).toContainText('file B original');
  releaseB();await expect(preview.getByRole('alert')).toContainText('503');
  await expect(preview).toContainText('file B original');
  await expect(browserPage.getByRole('button',{name:/^(Collapse|收起)$/})).toBeVisible();
  failB=false;bodyB='file B refreshed';
  await preview.getByRole('button',{name:/^(刷新|Refresh)$/}).click();await expect(preview).toContainText('file B refreshed');
  await expect(preview.getByRole('alert')).toHaveCount(0);
  expect(await identity!.evaluate(element=>element===document.querySelector('[data-file-preview-owner="g2-file-preview"]'))).toBe(true);
  expect(scopes.every(scope=>scope==='file-preview-run')).toBe(true);
});

test('latest session selection wins delayed history reads and failures preserve the current conversation', async ({ tauriPage: page, page: browserPage }, info) => {
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser', 'Real App selection through isolated history/transport fixtures');
  await waitForSidecarHealth();
  await page.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(page, { browserMode:true });
  const workspace = await (await sidecarFetch('/api/workspace')).json();
  const records = ['race-a','race-b','race-error'].map(run_id=>({run_id,workspace_id:workspace.id,title:run_id,workflow_id:'',status:'idle',started_at:'2026-09-06T05:00:00Z'}));
  await browserPage.route('**/api/runs/history*', route=>route.fulfill({json:{runs:records}}));
  await browserPage.routeWebSocket('**/ws/runs/**', socket=>socket.onMessage(()=>{}));
  let releaseA!:()=>void;
  let heldA=new Promise<void>(resolve=>{releaseA=resolve});
  let startedA=false;
  await browserPage.route('**/api/runs/race-*/state', async route=>{
    const runId=new URL(route.request().url()).pathname.split('/').at(-2)!;
    if(runId==='race-a'){startedA=true;await heldA;}
    if(runId==='race-error'){await route.fulfill({status:503,json:{detail:'History unavailable'}});return;}
    await route.fulfill({json:{run_id:runId,state:{run_id:runId,status:'idle',messages:[{id:runId+'-answer',agent:'云宝',avatar:'',time:'13:00',text:runId+' content'}],terminal_logs:[]}}});
  });
  await browserPage.reload();
  const errors:string[]=[];browserPage.on('pageerror',error=>errors.push(error.stack || error.message));
  await browserPage.getByTestId('sidebar-session-race-a').click();
  await expect.poll(()=>startedA).toBe(true);
  await browserPage.getByTestId('sidebar-session-race-b').click();
  const feed=browserPage.locator('.g2-chat-feed-host');
  await expect(feed).toHaveAttribute('data-active-run-id','race-b');
  await expect(feed).toContainText('race-b content');
  releaseA();
  await browserPage.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  await expect(feed).toHaveAttribute('data-active-run-id','race-b');
  await expect(feed).not.toContainText('race-a content');
  await browserPage.getByTestId('sidebar-session-race-error').click();
  await expect(browserPage.locator('.g2-app-toast')).toContainText('Failed to load session state (503)');
  await expect(feed).toHaveAttribute('data-active-run-id','race-b');
  await expect(feed).toContainText('race-b content');
  for (const cancelWith of ['current', 'new']) {
    heldA=new Promise<void>(resolve=>{releaseA=resolve});startedA=false;
    await browserPage.getByTestId('sidebar-session-race-a').click();
    await expect.poll(()=>startedA).toBe(true);
    await browserPage.getByTestId(cancelWith==='current'?'sidebar-session-race-b':'nav-new-chat').click();
    if (cancelWith==='new') await expect(feed).not.toHaveAttribute('data-active-run-id','race-b');
    const selected=await feed.getAttribute('data-active-run-id');
    releaseA();
    await browserPage.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    await expect(feed).toHaveAttribute('data-active-run-id',selected!);
    await expect(feed).not.toContainText('race-a content');
  }
  expect(errors).toEqual([]);
});

test('workspace activation cannot leave the selected conversation in a stale project', async ({ tauriPage: page, page: browserPage }, info) => {
  const expect = browserExpect;
  test.skip(info.project.name !== 'visual-browser', 'Run-bound App selection with delayed workspace mutation');
  await waitForSidecarHealth();
  await page.waitForSelector('[data-testid="nav-new-chat"]',30_000);
  await authorizeSandboxWorkspace(page,{browserMode:true});
  const original=await (await sidecarFetch('/api/workspace')).json();
  const other={...original,id:'workspace-delayed',name:'Delayed project'};
  await browserPage.route('**/api/workspaces',route=>route.fulfill({json:{workspaces:[original,other],active_id:original.id}}));
  await browserPage.route('**/api/runs/history*',route=>route.fulfill({json:{runs:[
    {run_id:'project-a',workspace_id:other.id,title:'Project A',workflow_id:'',status:'idle',started_at:'2026-09-06'},
    {run_id:'project-b',workspace_id:original.id,title:'Project B',workflow_id:'',status:'idle',started_at:'2026-09-06'},
  ]}}));
  await browserPage.routeWebSocket('**/ws/runs/**',socket=>socket.onMessage(()=>{}));
  await browserPage.route('**/api/runs/project-*/state',route=>{
    const id=new URL(route.request().url()).pathname.split('/').at(-2)!;
    return route.fulfill({json:{run_id:id,state:{run_id:id,status:'idle',messages:[],terminal_logs:[]}}});
  });
  let release!:()=>void, started=false, activeId=original.id;
  const held=new Promise<void>(resolve=>{release=resolve});
  const activations:string[]=[];
  await browserPage.route('**/api/workspaces/*/activate',async route=>{
    const id=new URL(route.request().url()).pathname.split('/').at(-2)!;
    activations.push(id);
    if(id===other.id){started=true;await held;}
    activeId=id;
    await route.fulfill({json:id===other.id?other:original});
  });
  await browserPage.reload();
  await browserPage.getByTestId('sidebar-session-project-a').click();
  await expect.poll(()=>started).toBe(true);
  await browserPage.getByTestId('sidebar-session-project-b').click();
  release();
  await expect(browserPage.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','project-b');
  await browserPage.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  expect(activeId).toBe(original.id);
  expect(activations.at(-1)).toBe(original.id);
});

test('the empty conversation has one continuous canvas through theme and window changes', async ({
  tauriPage: page,
  page: browserPage,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'visual-browser', 'Main-page canvas and resize regression');
  await waitForSidecarHealth();
  await page.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(page, { browserMode: true });
  await startNewChat(page);
  const pageErrors: string[] = [];
  browserPage.on('pageerror', (error) => pageErrors.push(error.message));

  // The official reading canvas is distinct from secondary-container surface.
  expect(G2_LIVE_DIST_CSS).toContain('--color-bg: #ffffff;');
  expect(G2_LIVE_DIST_CSS).toContain('--color-bg: #121212;');
  for (const [theme, expectedColor] of [
    ['Light', 'rgb(255, 255, 255)'],
    ['Dark', 'rgb(18, 18, 18)'],
  ]) {
    await browserPage.setViewportSize({ width: 1280, height: 800 });
    await openSettings(page);
    await selectSettingsLanguage(page, 'English');
    await browserPage.getByTestId('settings-nav-appearance').click();
    await browserPage.locator('.g2-theme-appearance').getByRole('tab', { name: theme, exact: true }).click();
    await closeSettings(page);
    const feed = browserPage.locator('.g2-chat-feed-host.is-empty');
    const originalHost = await feed.elementHandle();
    expect(originalHost).not.toBeNull();

    for (const viewport of [
      { width: 1280, height: 800 },
      { width: 980, height: 600 },
      { width: 640, height: 560 },
      { width: 438, height: 740 },
      { width: 1280, height: 800 },
    ]) {
      await browserPage.setViewportSize(viewport);
      await expect(feed).toBeVisible();
      const canvas = await feed.evaluate((host) => {
        function paintedBackground(element: Element): string {
          const color = getComputedStyle(element).backgroundColor;
          if (color !== 'rgba(0, 0, 0, 0)') return color;
          return element.parentElement ? paintedBackground(element.parentElement) : color;
        }
        const scroll = host.querySelector('.g2-chat-feed-scroll')!;
        const dock = host.querySelector('.g2-chat-dock')!;
        const card = host.querySelector('.yunbao-composer-card')!;
        const hostRect = host.getBoundingClientRect();
        const cardRect = card.getBoundingClientRect();
        return {
          freeRows: paintedBackground(host),
          welcome: paintedBackground(scroll),
          dockSurround: paintedBackground(dock),
          dockFade: getComputedStyle(dock, '::before').backgroundImage,
          leftInset: cardRect.left - hostRect.left,
          rightInset: hostRect.right - cardRect.right,
        };
      });
      await browserPage.screenshot({ path: testInfo.outputPath(`empty-${theme}-${viewport.width}.png`) });
      expect(canvas.freeRows, 'Empty grid spacer rows must not expose the workbench surface').toBe(expectedColor);
      expect(canvas.welcome).toBe(expectedColor);
      expect(canvas.dockSurround).toBe(expectedColor);
      expect(canvas.dockFade).toContain('linear-gradient');
      expect(canvas.rightInset, 'The composer must fit inside the canvas, not be clipped by overflow:hidden')
        .toBeGreaterThanOrEqual(12);
      expect(Math.abs(canvas.leftInset - canvas.rightInset)).toBeLessThanOrEqual(1);
      expect(await originalHost!.evaluate((element) => element.isConnected)).toBe(true);
      await expect(browserPage.getByTestId('chat-input')).toBeInViewport();
      await expect.poll(() => browserPage.evaluate(() => document.documentElement.scrollWidth))
        .toBeLessThanOrEqual(viewport.width);
    }
    // The widths above exercise automatic sidebar collapse/restoration. The
    // browser does not render the macOS toggle; test that in the installed app.
    await browserPage.getByTestId('header-panel-trigger').click();
    const panel = browserPage.locator('.g2-workspace-panel.is-open');
    await expect(panel).toBeVisible();
    await panel.getByRole('button', {name: /^(Hide panel|隐藏面板)$/}).click();
    expect(await originalHost!.evaluate((element) => element.isConnected)).toBe(true);
    await expect(browserPage.locator('.g2-chat-feed-host')).toHaveCount(1);
    expect(pageErrors).toEqual([]);
  }
});

test('Yunbao settings destinations retain their content inside G2 controls', async ({
  tauriPage: page,
  page: browserPage,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'visual-browser', 'Browser settings navigation regression');
  await waitForSidecarHealth(60_000);
  await page.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await openSettings(page);
  const dialog = browserPage.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'English', exact: true }).click();
  const destinations = [
    ['general', 'settings', 'Profile Avatar'],
    ['tools', 'tools', 'AI Tools Integration'],
    ['agents', 'agents', 'AI Agent Controller'],
    ['models', 'models', 'Models by Agent'],
    ['skills', 'skills', 'Global Skills Registry'],
    ['mcp', 'mcp', 'MCP Server Hub'],
    ['appearance', 'appearance', 'Appearance'],
    ['ctyun', 'ctyun', 'Companion Pet Settings'],
    ['archived', 'archived', 'Archived sessions'],
  ];
  await expect(dialog.locator('.g2-settings-tab')).toHaveCount(destinations.length);
  for (const [id, view, content] of destinations) {
    const tab = dialog.getByTestId(`settings-nav-${id}`);
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.locator('[data-settings-tab]')).toHaveAttribute('data-settings-tab', view);
    await expect(dialog.locator('.g2-settings-content')).toContainText(content);
  }
  await dialog.getByTestId('settings-nav-general').click();
  await expect(dialog.getByTestId('strict-sandbox-toggle')).toHaveCount(1);
  await expect(dialog.getByTestId('allow-network-toggle')).toHaveCount(1);
  await expect(dialog.getByTestId('cross-session-memory-toggle')).toHaveCount(1);
  await expect(dialog.locator('.g2-settings-content')).toContainText('Profile Name');
  await dialog.getByRole('tab', { name: '中文', exact: true }).click();
  await expect(dialog.locator('.g2-settings-content')).toContainText('严格沙盒');
  await expect(dialog.locator('.g2-settings-content')).toContainText('显式跨会话偏好');
  const form = dialog.locator('.g2-settings-avatar-grid').getByTitle('宇航员云宝');
  await form.click();
  await expect(form).toHaveAttribute('aria-pressed', 'true');
  await expect(form.locator('svg')).toBeVisible();
  await dialog.locator('.g2-settings-content').evaluate(el => { el.scrollTop = 0; });
  await testInfo.attach('yunbao-settings-general.png', {
    body: await browserPage.screenshot({ path: testInfo.outputPath('yunbao-settings-general.png') }),
    contentType: 'image/png',
  });
  await dialog.getByTestId('settings-nav-appearance').click();
  await expect(dialog.getByTestId('strict-sandbox-toggle')).toHaveCount(0);
  await expect(dialog.locator('.g2-settings-content')).not.toContainText('个人头像');
  await closeSettings(page);
});

const outputRoot = process.env.G2_VISUAL_OUTPUT_DIR
  ? resolve(process.env.G2_VISUAL_OUTPUT_DIR)
  : resolve(process.cwd(), '..', 'runs', 'verification', 'task11-g2-development');

async function capture(
  page: {
    evaluate: (script: string) => Promise<unknown>;
    screenshot: (options: { path: string }) => Promise<Buffer>;
  },
  name: string,
): Promise<void> {
  const geometry = (await page.evaluate(`
    (function() {
      const root = document.documentElement;
      return {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        scrollWidth: root.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
      };
    })()
  `)) as {
    innerWidth: number;
    innerHeight: number;
    scrollWidth: number;
    bodyScrollWidth: number;
  };
  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.innerWidth);
  expect(geometry.bodyScrollWidth).toBeLessThanOrEqual(geometry.innerWidth);
  await page.screenshot({ path: `${name}.png` });
}

async function openProductPanel(
  page: {
    click: (selector: string) => Promise<void>;
    waitForSelector: (selector: string, timeout?: number) => Promise<void>;
    locator: (selector: string) => { count: () => Promise<number> };
  },
  label: '评论' | '侧聊' | '交接',
): Promise<void> {
  if (await page.locator('.g2-workspace-panel.is-open .g2-workspace-panel-tab__close').count()) {
    await page.click('.g2-workspace-panel.is-open .g2-workspace-panel-tab__close');
  }
  if (await page.locator('[data-testid="header-panel-trigger"]').count()) {
    await page.click('[data-testid="header-panel-trigger"]');
  }
  const id = { 评论: 'comments', 侧聊: 'side-chat', 交接: 'handoff' }[label];
  const selector = `.g2-workspace-panel.is-open [data-panel-launcher-item="${id}"]`;
  await page.waitForSelector(selector, 10_000);
  await page.click(selector);
}

test('composer entry menus are visible and hit-testable in the actual main page', async ({
  tauriPage: page,
  page: browserPage,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'visual-browser', 'Main browser interaction regression');
  test.setTimeout(60_000);
  await waitForSidecarHealth();
  await page.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(page, { browserMode: true });
  await startNewChat(page);
  await browserPage.setViewportSize({ width: 1008, height: 900 });
  await browserPage.locator('.g2-composer-attach button.ui-icon-button').first().click();
  const menu = browserPage.locator('.yunbao-composer-input-wrap > .g2-composer-add-menu');
  await expect(menu).toBeVisible();
  const menuRect = await menu.boundingBox();
  const inputWrapRect = await browserPage.locator('.yunbao-composer-input-wrap').boundingBox();
  expect(menuRect).not.toBeNull();
  expect(inputWrapRect).not.toBeNull();
  expect(Math.abs((menuRect?.width ?? 0) - (inputWrapRect?.width ?? 0))).toBeLessThanOrEqual(1);
  await expect(menu.getByText(/^(上传文件|Upload a file)$/u)).toBeVisible();
  const item = menu.getByRole('menuitem').first();
  await expect.poll(async () => item.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(
      rect.x + rect.width / 2, rect.y + rect.height / 2,
    ));
  })).toBe(true);
  await browserPage.locator('.g2-permission-pill').click();
  const permission = browserPage.locator('.g2-permission-dropdown');
  await expect(permission).toBeVisible();
  await permission.getByRole('menuitemradio').first().click({ trial: true, timeout: 3000 });
  await browserPage.screenshot({ path: testInfo.outputPath('composer-menus.png') });
  await permission.locator('[aria-checked="true"]').click();
  await expect(permission).not.toBeVisible();
});

test('main header opens the product launcher on desktop and narrow screens', async ({
  tauriPage: page,
  page: browserPage,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'visual-browser', 'Main browser interaction regression');
  test.setTimeout(60_000);
  const pageErrors: string[] = [];
  await waitForSidecarHealth();
  await page.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(page, { browserMode: true });
  await startNewChat(page);
  browserPage.on('pageerror', (error) => pageErrors.push(error.stack || error.message));
  for (const width of [1008, 780]) {
    await browserPage.setViewportSize({ width, height: 900 });
    const panel = browserPage.locator('.g2-workspace-panel');
    if (await browserPage.locator('.g2-workspace-panel.is-open').count()) {
      await panel.getByRole('button', {name: /^(Hide panel|隐藏面板)$/}).click();
    }
    await browserPage.getByTestId('header-panel-trigger').click();
    const launcher = panel.locator('[data-surface-owner="g2-panel-launcher"]');
    await expect(launcher).toBeVisible();
    // An unsent draft has no saved materials. They are reached through
    // Task records on a registered run (see g2-app-startup.spec.ts).
    await expect(launcher.locator('[data-panel-launcher-item="task-notes"]')).toBeDisabled();
    await expect(launcher.locator('[data-panel-launcher-item="current-context"]')).toHaveCount(0);
    for (const [id, selector] of [
      ['comments', '[data-annotation-surface="manager"]'],
      ['side-chat', '[data-side-chat-surface="panel"]'],
      ['changes', '.changes-pane'],
      ['handoff', '[data-workspace-detail="handoff"]'],
    ]) {
      await launcher.locator(`[data-panel-launcher-item="${id}"]`).click();
      expect(pageErrors).toEqual([]);
      await expect(panel.locator(selector)).toBeVisible();
      await panel.getByRole('button', {name: /^(Close tab|关闭标签页)$/}).click();
      await expect(launcher).toBeVisible();
    }
    await browserPage.screenshot({ path: testInfo.outputPath(`product-launcher-${width}.png`) });
    await panel.getByRole('button', {name: /^(Hide panel|隐藏面板)$/}).click();
  }
  await browserPage.getByTestId('header-overflow-trigger').click();
  await expect(browserPage.locator('[data-header-menu] [data-menu-section="yunbao-extensions"]')).toHaveCount(0);
});

test('an opened product detail remains interactive after a compact resize', async ({
  tauriPage: page,
  page: browserPage,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'visual-browser', 'Main browser interaction regression');
  test.setTimeout(60_000);
  await waitForSidecarHealth();
  await page.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(page, { browserMode: true });
  await startNewChat(page);
  await browserPage.setViewportSize({ width: 1008, height: 900 });
  await openProductPanel(page, '评论');
  await browserPage.setViewportSize({ width: 438, height: 900 });
  const panel = browserPage.locator('.g2-workspace-panel.is-compact-detail');
  await expect(panel).toBeVisible();
  await expect.poll(async () => panel.evaluate((element) => {
    const shell = element.querySelector('.g2-workspace-panel__shell')!;
    return Math.abs(element.getBoundingClientRect().width - shell.getBoundingClientRect().width);
  })).toBeLessThan(1);
  await panel.getByRole('button', {name: /^(Hide panel|隐藏面板)$/}).click({ timeout: 3000 });
  await expect(panel).not.toBeVisible();
  await browserPage.setViewportSize({ width: 1008, height: 900 });
  await browserPage.getByTestId('header-panel-trigger').click();
  await expect(browserPage.locator('[data-annotation-surface="manager"]')).toBeVisible();
});

test('right detail occupant spans the full fixed-G2 panel width', async ({
  tauriPage: page,
  page: browserPage,
}, testInfo) => {
  test.setTimeout(60_000);
  const browserVisualGate = testInfo.project.name === 'visual-browser';
  await waitForSidecarHealth(60_000);
  await page.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(page, { browserMode: browserVisualGate });
  await startNewChat(page);
  if (browserVisualGate) {
    await browserPage.setViewportSize({ width: 980, height: 800 });
    await delay(450);
  } else {
    await resizeNativeWindow(page, 980);
  }

  await openProductPanel(page, '侧聊');
  await page.waitForSelector('[data-side-chat-surface="panel"]', 10_000);
  const geometry = (await page.evaluate(`
    (function() {
      const panel = document.querySelector('.g2-workspace-panel.is-open');
      const grid = document.querySelector('.g2-workbench-grid');
      const conversation = document.querySelector('.g2-workbench-conversation');
      const shell = panel?.querySelector('.g2-workspace-panel__shell');
      const body = panel?.querySelector('.g2-workspace-panel__detail-body');
      const occupant = panel?.querySelector('[data-side-chat-surface="panel"]');
      if (!(panel instanceof HTMLElement)
        || !(shell instanceof HTMLElement)
        || !(body instanceof HTMLElement)
        || !(occupant instanceof HTMLElement)
        || !(conversation instanceof HTMLElement)
        || !(grid instanceof HTMLElement)) {
        throw new Error('side-chat detail width chain unavailable');
      }
      const rect = (element) => {
        const bounds = element.getBoundingClientRect();
        return { left: bounds.left, right: bounds.right, width: bounds.width };
      };
      const matchingWidthRules = [];
      for (const sheet of Array.from(document.styleSheets)) {
        for (const rule of Array.from(sheet.cssRules)) {
          if (!(rule instanceof CSSStyleRule)) continue;
          if (!rule.selectorText.includes('g2-workspace-panel')) continue;
          if (!rule.style.width) continue;
          if (!panel.matches(rule.selectorText)) continue;
          matchingWidthRules.push({
            selector: rule.selectorText,
            width: rule.style.width,
          });
        }
      }
      return {
        viewportWidth: window.innerWidth,
        documentClientWidth: document.documentElement.clientWidth,
        visualViewportWidth: window.visualViewport?.width ?? null,
        mobileShell: grid.getAttribute('data-mobile-shell'),
        gridTemplateColumns: getComputedStyle(grid).gridTemplateColumns,
        panelClassName: panel.className,
        panelInlineStyle: panel.getAttribute('style'),
        panelComputedWidth: getComputedStyle(panel).width,
        panelMinWidth: getComputedStyle(panel).minWidth,
        panelMaxWidth: getComputedStyle(panel).maxWidth,
        panelJustifySelf: getComputedStyle(panel).justifySelf,
        panelContain: getComputedStyle(panel).contain,
        panelBoxSizing: getComputedStyle(panel).boxSizing,
        panelVariable: getComputedStyle(panel).getPropertyValue('--yunbao-detail-width'),
        matchingWidthRules,
        conversation: rect(conversation),
        panel: rect(panel),
        shell: rect(shell),
        body: rect(body),
        occupant: rect(occupant),
      };
    })()
  `)) as {
    viewportWidth: number;
    documentClientWidth: number;
    visualViewportWidth: number | null;
    mobileShell: string | null;
    gridTemplateColumns: string;
    panelClassName: string;
    panelInlineStyle: string | null;
    panelComputedWidth: string;
    panelMinWidth: string;
    panelMaxWidth: string;
    panelJustifySelf: string;
    panelContain: string;
    panelBoxSizing: string;
    panelVariable: string;
    matchingWidthRules: Array<{ selector: string; width: string }>;
    conversation: { left: number; right: number; width: number };
    panel: { left: number; right: number; width: number };
    shell: { left: number; right: number; width: number };
    body: { left: number; right: number; width: number };
    occupant: { left: number; right: number; width: number };
  };

  await testInfo.attach('right-panel-geometry.json', {
    body: JSON.stringify(geometry, null, 2),
    contentType: 'application/json',
  });

  expect(geometry.viewportWidth).toBe(980);
  expect(geometry.conversation.width, JSON.stringify(geometry)).toBeCloseTo(355, 1);
  expect(geometry.panel.width, JSON.stringify(geometry)).toBeCloseTo(355, 1);
  expect(geometry.shell.left).toBeCloseTo(geometry.panel.left, 1);
  expect(geometry.shell.right).toBeCloseTo(geometry.panel.right, 1);
  expect(geometry.shell.width).toBeCloseTo(geometry.panel.width, 1);
  for (const key of ['body', 'occupant'] as const) {
    const leftHairline = geometry[key].left - geometry.panel.left;
    expect(leftHairline).toBeGreaterThanOrEqual(0);
    expect(leftHairline).toBeLessThanOrEqual(1);
    expect(geometry[key].right).toBeCloseTo(geometry.panel.right, 1);
    expect(geometry[key].width).toBeCloseTo(geometry.panel.width - leftHairline, 1);
  }
});

test('Task 11 Step 4: four-width G2 development visual gate', async ({
  tauriPage: page,
  page: browserPage,
}, testInfo) => {
  test.setTimeout(180_000);
  const browserVisualGate = testInfo.project.name === 'visual-browser';
  const outputDir = resolve(outputRoot, testInfo.project.name);
  mkdirSync(outputDir, { recursive: true });
  await waitForSidecarHealth(60_000);
  await page.waitForSelector('[data-testid="nav-new-chat"]', 30_000);
  await authorizeSandboxWorkspace(page, { browserMode: browserVisualGate });
  await openSettings(page);
  await selectSettingsLanguage(page, '中文');
  await closeSettings(page);
  await startNewChat(page);
  let runId = await waitForCurrentSessionRunId(page, 15_000);

  if (browserVisualGate) {
    await browserPage.setViewportSize({ width: 980, height: 800 });
    await delay(450);
  } else {
    await resizeNativeWindow(page, 980);
  }
  await sendChatMessage(page, '[E2E_WORKING_DELAY] 保持真实工作态用于 CSS Working 契约取样');
  await page.waitForSelector('[data-testid="working-indicator"]', 10_000);
  const workingGeometry = (await page.evaluate(`
    (() => {
      const indicator = document.querySelector('[data-testid="working-indicator"]');
      const face = indicator?.querySelector('.wi-face');
      if (!(indicator instanceof HTMLElement) || !(face instanceof HTMLElement)) {
        throw new Error('CSS Working geometry unavailable');
      }
      const rect = face.getBoundingClientRect();
      const style = getComputedStyle(indicator);
      return {
        width: rect.width, height: rect.height, gap: style.gap,
        display: style.display, eyes: face.querySelectorAll('.wi-eye').length,
        canvasCount: indicator.querySelectorAll('canvas').length,
      };
    })()
  `)) as { width: number; height: number; gap: string; display: string; eyes: number; canvasCount: number };
  expect(workingGeometry).toEqual({
    width: 24, height: 16.125, gap: '12px', display: 'inline-flex', eyes: 2, canvasCount: 0,
  });
  await capture(page, resolve(outputDir, 'working-css-980'));
  await waitForAssistantReply(page, 30_000, /E2E_WORKING_DELAY/u, { runId });
  const workingRunId = runId;
  await page.waitForFunction(
    '!document.querySelector(\'[data-testid="working-indicator"]\')',
    10_000,
  );
  expect(await page.locator('.wi-face').count()).toBe(0);
  await capture(page, resolve(outputDir, 'working-css-sealed-980'));

  await startNewChat(page);
  runId = await waitForCurrentSessionRunId(page, 15_000);

  await sendChatMessage(page, '你好');
  await waitForAssistantReply(page, 30_000, /你好/u, { runId });
  const shortUserBubbleGeometry = (await page.evaluate(`
    (function() {
      const bubbles = Array.from(document.querySelectorAll('[data-message-role="user"] .u-bub'));
      const bubble = bubbles.at(-1);
      const text = bubble?.querySelector('.u-text');
      if (!(bubble instanceof HTMLElement) || !(text instanceof HTMLElement)) {
        throw new Error('short user bubble unavailable');
      }
      const bubbleRect = bubble.getBoundingClientRect();
      const textRect = text.getBoundingClientRect();
      const style = getComputedStyle(bubble);
      return {
        width: bubbleRect.width,
        height: bubbleRect.height,
        textWidth: textRect.width,
        textHeight: textRect.height,
        paddingInline: parseFloat(style.paddingLeft) + parseFloat(style.paddingRight),
        paddingBlock: parseFloat(style.paddingTop) + parseFloat(style.paddingBottom),
        borderInline: parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth),
        borderBlock: parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth),
        radius: style.borderTopLeftRadius,
        background: style.backgroundColor,
        boxShadow: style.boxShadow,
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        lineHeight: style.lineHeight,
        maxWidth: style.maxWidth,
      };
    })()
  `)) as {
    width: number;
    height: number;
    textWidth: number;
    textHeight: number;
    paddingInline: number;
    paddingBlock: number;
    borderInline: number;
    borderBlock: number;
    radius: string;
    background: string;
    boxShadow: string;
    fontFamily: string;
    fontSize: string;
    fontWeight: string;
    lineHeight: string;
    maxWidth: string;
  };
  expect(shortUserBubbleGeometry.width).toBeCloseTo(
    shortUserBubbleGeometry.textWidth + shortUserBubbleGeometry.paddingInline,
    1,
  );
  expect(shortUserBubbleGeometry.height).toBeCloseTo(
    shortUserBubbleGeometry.textHeight + shortUserBubbleGeometry.paddingBlock,
    1,
  );
  expect(shortUserBubbleGeometry.borderInline).toBe(0);
  expect(shortUserBubbleGeometry.borderBlock).toBe(0);
  expect(shortUserBubbleGeometry.radius).toBe('12px');
  expect(['rgb(245, 245, 245)', 'rgb(41, 41, 41)'])
    .toContain(shortUserBubbleGeometry.background);
  expect(shortUserBubbleGeometry.boxShadow).toBe('none');
  expect(shortUserBubbleGeometry.fontFamily).toContain('system-ui');
  expect(shortUserBubbleGeometry.fontFamily).toContain('Noto Sans SC Variable');
  expect(shortUserBubbleGeometry.fontSize).toBe('14px');
  expect(shortUserBubbleGeometry.fontWeight).toBe('400');
  expect(shortUserBubbleGeometry.lineHeight).toBe('21px');
  expect(shortUserBubbleGeometry.maxWidth).toBe('min(640px, 78%)');
  expect(shortUserBubbleGeometry.width).toBeLessThan(72);
  expect(shortUserBubbleGeometry.height).toBeLessThan(44);

  await sendChatMessage(
    page,
    '请保留这个检查结构：\n\n## 消息契约\n\n- narration 先出现\n- tool 保持原位\n- final 稳定收口\n\n批注、侧聊与交接都应共享同一份对话状态。',
  );
  await waitForAssistantReply(page, 30_000, /消息契约/u, { runId });
  await page.waitForSelector('[data-testid="chat-context-indicator"]', 15_000);

  for (const width of [438, 640, 980, 1440]) {
    if (browserVisualGate) {
      await browserPage.setViewportSize({ width, height: 800 });
      await delay(450);
    } else {
      await resizeNativeWindow(page, width);
    }
    const actualWidth = (await page.evaluate('window.innerWidth')) as number;
    expect(Math.abs(actualWidth - width)).toBeLessThanOrEqual(2);
    const responsiveBubbleGeometry = (await page.evaluate(`
      (function() {
        const turn = document.querySelector('[data-message-role="user"] .u-turn');
        const bubble = turn?.querySelector('.u-bub');
        const text = bubble?.querySelector('.u-text');
        const meta = turn?.querySelector('.u-meta');
        if (!(turn instanceof HTMLElement)
          || !(bubble instanceof HTMLElement)
          || !(text instanceof HTMLElement)
          || !(meta instanceof HTMLElement)) {
          throw new Error('responsive user bubble unavailable');
        }
        const turnRect = turn.getBoundingClientRect();
        const bubbleRect = bubble.getBoundingClientRect();
        const textRect = text.getBoundingClientRect();
        const metaRect = meta.getBoundingClientRect();
        const style = getComputedStyle(bubble);
        const textStyle = getComputedStyle(text);
        return {
          turnWidth: turnRect.width,
          rightGap: turnRect.right - bubbleRect.right,
          metaRightGap: turnRect.right - metaRect.right,
          metaWrap: getComputedStyle(meta).flexWrap,
          metaTopGap: metaRect.top - bubbleRect.bottom,
          width: bubbleRect.width,
          height: bubbleRect.height,
          textWidth: textRect.width,
          textHeight: textRect.height,
          paddingInline: parseFloat(style.paddingLeft) + parseFloat(style.paddingRight),
          paddingBlock: parseFloat(style.paddingTop) + parseFloat(style.paddingBottom),
          fontSize: textStyle.fontSize,
          lineHeight: textStyle.lineHeight,
        };
      })()
    `)) as {
      turnWidth: number;
      rightGap: number;
      metaRightGap: number;
      metaWrap: string;
      metaTopGap: number;
      width: number;
      height: number;
      textWidth: number;
      textHeight: number;
      paddingInline: number;
      paddingBlock: number;
      fontSize: string;
      lineHeight: string;
    };
    expect(responsiveBubbleGeometry.width).toBeCloseTo(
      responsiveBubbleGeometry.textWidth + responsiveBubbleGeometry.paddingInline,
      1,
    );
    expect(responsiveBubbleGeometry.height).toBeCloseTo(
      responsiveBubbleGeometry.textHeight + responsiveBubbleGeometry.paddingBlock,
      1,
    );
    expect(responsiveBubbleGeometry.rightGap).toBeCloseTo(0, 1);
    expect(responsiveBubbleGeometry.metaRightGap).toBeCloseTo(0, 1);
    expect(responsiveBubbleGeometry.metaTopGap).toBeCloseTo(6, 1);
    expect(responsiveBubbleGeometry.metaWrap).toBe('wrap');
    expect(responsiveBubbleGeometry.width).toBeLessThanOrEqual(
      responsiveBubbleGeometry.turnWidth * (width <= 640 ? 0.88 : 0.78) + 1,
    );
    expect(responsiveBubbleGeometry.fontSize).toBe(width <= 640 ? '16px' : '14px');
    expect(responsiveBubbleGeometry.lineHeight).toBe(width <= 640 ? '24px' : '21px');
    await capture(page, resolve(outputDir, `timeline-${width}`));
  }

  if (browserVisualGate) {
    await browserPage.setViewportSize({ width: 980, height: 800 });
    await delay(450);
  } else {
    await resizeNativeWindow(page, 980);
  }
  await page.evaluate(`
    new Promise((resolve) => {
      const scroller = document.querySelector('.g2-chat-feed-scroll');
      if (!(scroller instanceof HTMLElement)) throw new Error('chat scroller unavailable');
      let previous = scroller.scrollTop;
      let stableFrames = 0;
      const sample = () => {
        const current = scroller.scrollTop;
        stableFrames = Math.abs(current - previous) <= 0.5 ? stableFrames + 1 : 0;
        previous = current;
        if (stableFrames >= 8) resolve(undefined);
        else requestAnimationFrame(sample);
      };
      sample();
    })
  `);
  const messageGeometryBeforeSelection = (await page.evaluate(`
    (function() {
      const assistantRows = Array.from(document.querySelectorAll('[data-message-role="assistant"]'));
      const userRows = Array.from(document.querySelectorAll('[data-message-role="user"]'));
      const assistant = assistantRows.at(-1)?.querySelector('[data-message-content]');
      const user = userRows.at(-1)?.querySelector('.u-bub');
      const scroller = document.querySelector('.g2-chat-feed-scroll');
      if (!(assistant instanceof HTMLElement)
        || !(user instanceof HTMLElement)
        || !(scroller instanceof HTMLElement)) {
        throw new Error('multi-select geometry targets unavailable');
      }
      const rect = (element) => {
        const bounds = element.getBoundingClientRect();
        return { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height };
      };
      return {
        assistant: rect(assistant),
        user: rect(user),
        scrollTop: scroller.scrollTop,
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
      };
    })()
  `)) as {
    assistant: { left: number; top: number; width: number; height: number };
    user: { left: number; top: number; width: number; height: number };
    scrollTop: number;
    scrollHeight: number;
    clientHeight: number;
  };
  await page.evaluate(`
    (function() {
      const rows = Array.from(document.querySelectorAll('[data-message-role="assistant"]'));
      const row = rows.at(-1);
      if (!(row instanceof HTMLElement)) throw new Error('multi-select source row unavailable');
      const bounds = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: bounds.left + 24,
        clientY: bounds.bottom - 12,
      }));
    })()
  `);
  await page.getByText('多选（网页 / 笔记）', { exact: true }).click();
  await page.waitForSelector('[data-message-selection-toolbar]', 10_000);
  await page.evaluate(`
    (function() {
      const rows = Array.from(document.querySelectorAll('[data-message-role="user"]'));
      const row = rows.at(-1);
      if (!(row instanceof HTMLElement)) throw new Error('multi-select user row unavailable');
      row.click();
    })()
  `);
  await page.waitForFunction(
    'document.querySelectorAll("[data-message-content].is-message-selected").length >= 2',
    10_000,
  );
  // Measure the settled popover geometry after the direct G2 entry motion.
  await delay(300);
  const messageSelectionGeometry = (await page.evaluate(`
    (function() {
      const assistantRows = Array.from(document.querySelectorAll('[data-message-role="assistant"]'));
      const userRows = Array.from(document.querySelectorAll('[data-message-role="user"]'));
      const assistant = assistantRows.at(-1)?.querySelector('[data-message-content].is-message-selected');
      const user = userRows.at(-1)?.querySelector('.u-bub.is-message-selected');
      const toolbar = document.querySelector('[data-message-selection-toolbar]');
      const dock = document.querySelector('[data-chat-dock-layout="absolute-overlay"]');
      const scroller = document.querySelector('.g2-chat-feed-scroll');
      if (!(assistant instanceof HTMLElement)
        || !(user instanceof HTMLElement)
        || !(toolbar instanceof HTMLElement)
        || !(dock instanceof HTMLElement)
        || !(scroller instanceof HTMLElement)) {
        throw new Error('multi-select presentation unavailable');
      }
      const rect = (element) => {
        const bounds = element.getBoundingClientRect();
        return {
          left: bounds.left,
          top: bounds.top,
          right: bounds.right,
          bottom: bounds.bottom,
          width: bounds.width,
          height: bounds.height,
        };
      };
      const assistantRail = getComputedStyle(assistant, '::after');
      const userRail = getComputedStyle(user, '::after');
      return {
        assistant: rect(assistant),
        user: rect(user),
        toolbar: rect(toolbar),
        dock: rect(dock),
        scrollTop: scroller.scrollTop,
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
        selectedCount: document.querySelectorAll('[data-message-content].is-message-selected').length,
        assistantRail: {
          width: assistantRail.width,
          height: assistantRail.height,
          animationName: assistantRail.animationName,
          borderTopWidth: assistantRail.borderTopWidth,
        },
        userRail: {
          width: userRail.width,
          height: userRail.height,
          animationName: userRail.animationName,
          borderTopWidth: userRail.borderTopWidth,
        },
      };
    })()
  `)) as {
    assistant: { left: number; top: number; right: number; bottom: number; width: number; height: number };
    user: { left: number; top: number; right: number; bottom: number; width: number; height: number };
    toolbar: { left: number; top: number; right: number; bottom: number; width: number; height: number };
    dock: { left: number; top: number; right: number; bottom: number; width: number; height: number };
    scrollTop: number;
    scrollHeight: number;
    clientHeight: number;
    selectedCount: number;
    assistantRail: { width: string; height: string; animationName: string; borderTopWidth: string };
    userRail: { width: string; height: string; animationName: string; borderTopWidth: string };
  };
  await testInfo.attach('multi-select-geometry.json', {
    body: JSON.stringify({ before: messageGeometryBeforeSelection, after: messageSelectionGeometry }, null, 2),
    contentType: 'application/json',
  });
  expect(
    messageSelectionGeometry.scrollTop,
    JSON.stringify({ before: messageGeometryBeforeSelection, after: messageSelectionGeometry }),
  ).toBeCloseTo(messageGeometryBeforeSelection.scrollTop, 1);
  expect(messageSelectionGeometry.scrollHeight).toBeCloseTo(messageGeometryBeforeSelection.scrollHeight, 1);
  expect(messageSelectionGeometry.clientHeight).toBeCloseTo(messageGeometryBeforeSelection.clientHeight, 1);
  for (const key of ['assistant', 'user'] as const) {
    expect(messageSelectionGeometry[key].left).toBeCloseTo(messageGeometryBeforeSelection[key].left, 1);
    expect(messageSelectionGeometry[key].top).toBeCloseTo(messageGeometryBeforeSelection[key].top, 1);
    expect(messageSelectionGeometry[key].width).toBeCloseTo(messageGeometryBeforeSelection[key].width, 1);
    expect(messageSelectionGeometry[key].height).toBeCloseTo(messageGeometryBeforeSelection[key].height, 1);
  }
  expect(messageSelectionGeometry.selectedCount).toBeGreaterThanOrEqual(2);
  expect(messageSelectionGeometry.toolbar.width).toBeLessThan(420);
  expect(messageSelectionGeometry.dock.top - messageSelectionGeometry.toolbar.bottom).toBeCloseTo(8, 1);
  for (const rail of [messageSelectionGeometry.assistantRail, messageSelectionGeometry.userRail]) {
    expect(rail.width).toBe('4px');
    expect(rail.height).toBe('24px');
    expect(rail.animationName).toContain('yunbao-message-selection-breathe');
    expect(rail.borderTopWidth).toBe('0px');
  }
  await capture(page, resolve(outputDir, 'multi-select-980'));
  await page.click('button[aria-label="取消多选"]');
  await page.waitForFunction(
    '!document.querySelector("[data-message-selection-toolbar]")',
    10_000,
  );

  if (browserVisualGate) {
    await browserPage.setViewportSize({ width: 980, height: 800 });
    await delay(450);
  } else {
    await resizeNativeWindow(page, 980);
  }
  const continuityTargetSelector = `[data-testid="sidebar-session-${workingRunId}"]`;
  await page.evaluate(`
    (function() {
      const samples = [];
      window.__g2SessionContinuitySamples = samples;
      const deadline = performance.now() + 900;
      const sample = () => {
        const frame = document.querySelector('[data-chat-frame-owner="timeline"]');
        const style = frame instanceof HTMLElement ? getComputedStyle(frame) : null;
        samples.push({
          connected: frame instanceof HTMLElement && frame.isConnected,
          opacity: style?.opacity ?? 'missing',
          messageRows: frame?.querySelectorAll('[data-message-anchor]').length ?? 0,
          textLength: frame instanceof HTMLElement ? frame.innerText.trim().length : 0,
        });
        if (performance.now() < deadline) requestAnimationFrame(sample);
      };
      sample();
      const target = document.querySelector(${JSON.stringify(continuityTargetSelector)});
      if (!(target instanceof HTMLButtonElement)) {
        throw new Error('continuity target session unavailable');
      }
      target.click();
    })()
  `);
  await page.waitForFunction(
    `document.querySelector(${JSON.stringify(continuityTargetSelector)})?.classList.contains('is-active') === true`,
    15_000,
  );
  await delay(950);
  const continuitySamples = (await page.evaluate(
    'window.__g2SessionContinuitySamples || []',
  )) as Array<{
    connected: boolean;
    opacity: string;
    messageRows: number;
    textLength: number;
  }>;
  if (browserVisualGate || !hiddenNativeWebView) {
    expect(continuitySamples.length).toBeGreaterThan(10);
  } else {
    // The native test bridge reports the offscreen WKWebView as hidden and
    // WebKit suspends rAF. Visible-frame cadence is exercised by the paired
    // visual-browser project below; native still proves stable endpoints.
    expect(continuitySamples.length).toBeGreaterThan(0);
  }
  expect(continuitySamples.every((sample) => sample.connected)).toBe(true);
  expect(continuitySamples.every((sample) => sample.opacity === '1')).toBe(true);
  expect(Math.min(...continuitySamples.map((sample) => sample.messageRows))).toBeGreaterThan(0);
  expect(Math.min(...continuitySamples.map((sample) => sample.textLength))).toBeGreaterThan(0);
  const continuityEndpoint = (await page.evaluate(`
    (function() {
      const frame = document.querySelector('[data-chat-frame-owner="timeline"]');
      const style = frame instanceof HTMLElement ? getComputedStyle(frame) : null;
      return {
        connected: frame instanceof HTMLElement && frame.isConnected,
        opacity: style?.opacity ?? 'missing',
        messageRows: frame?.querySelectorAll('[data-message-anchor]').length ?? 0,
        textLength: frame instanceof HTMLElement ? frame.innerText.trim().length : 0,
      };
    })()
  `)) as {
    connected: boolean;
    opacity: string;
    messageRows: number;
    textLength: number;
  };
  expect(continuityEndpoint.connected).toBe(true);
  expect(continuityEndpoint.opacity).toBe('1');
  expect(continuityEndpoint.messageRows).toBeGreaterThan(0);
  expect(continuityEndpoint.textLength).toBeGreaterThan(0);

  await page.evaluate(`
    (function() {
      const buttons = Array.from(
        document.querySelectorAll('button[title="批注：对这条回复提修改建议"]')
      );
      const button = buttons[buttons.length - 1];
      if (!(button instanceof HTMLButtonElement)) throw new Error('assistant annotation action missing');
      button.click();
    })()
  `);
  await page.waitForSelector('textarea[data-textarea-owner="g2-selection-comment"]', 10_000);
  await capture(page, resolve(outputDir, 'annotation-editor-980'));
  await setTextareaValue(page, 'textarea[data-textarea-owner="g2-selection-comment"]', '核对当前标记的来源');
  await page.click('.sab-comment .ui-button--inverted');
  await page.waitForFunction(
    '!document.querySelector(\'textarea[data-textarea-owner="g2-selection-comment"]\')',
    15_000,
  );
  await page.click('button[data-annotation-surface="context-pill"]');
  await page.waitForSelector('[data-annotation-surface="composer-editor"]', 10_000);
  await page.evaluate(`
    (function() {
      const rows = Array.from(document.querySelectorAll('[data-message-role="assistant"]'));
      const row = rows.at(-1);
      if (!(row instanceof HTMLElement)) throw new Error('annotation overlap source row unavailable');
      const bounds = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: bounds.left + 24,
        clientY: bounds.bottom - 12,
      }));
    })()
  `);
  await page.getByText('多选（网页 / 笔记）', { exact: true }).click();
  await page.waitForSelector('[data-message-selection-toolbar]', 10_000);
  expect(await page.locator('[data-annotation-surface="composer-editor"]').count()).toBe(0);
  await delay(300);
  await capture(page, resolve(outputDir, 'multi-select-closes-composer-annotation-980'));
  await page.click('button[aria-label="取消多选"]');
  await page.waitForFunction(
    '!document.querySelector("[data-message-selection-toolbar]")',
    10_000,
  );
  await openProductPanel(page, '评论');
  await page.waitForFunction(
    'Boolean(document.querySelector(\'[data-annotation-surface="manager"]\'))',
    10_000,
  );
  await delay(350);
  await capture(page, resolve(outputDir, 'annotation-manager-980'));
  await page.click('.g2-workspace-panel-tab__close');
  await page.waitForFunction(
    '!document.querySelector(\'[data-annotation-surface="manager"]\')',
    10_000,
  );

  await openProductPanel(page, '侧聊');
  await page.waitForSelector('[data-side-chat-surface="panel"]', 10_000);
  await delay(350);
  await capture(page, resolve(outputDir, 'side-chat-980'));
  await page.click('.g2-workspace-panel-tab__close');

  await openProductPanel(page, '交接');
  await page.waitForSelector('[aria-label="任务交接关系"]', 10_000);
  await delay(350);
  await capture(page, resolve(outputDir, 'handoff-tree-980'));
  const handoffStart = page.locator('button[title^="从第"][title$="棒发起交接"]');
  if ((await handoffStart.count()) > 0) {
    await handoffStart.click();
    await page.waitForSelector('[data-handoff-surface="dialog"]', 30_000);
    await delay(350);
    await capture(page, resolve(outputDir, 'handoff-dialog-980'));
    await page.click('[data-dialog-purpose="handoff"] button[aria-label="关闭任务交接"]');
    await page.waitForFunction(
      '!document.querySelector(\'[data-dialog-purpose="handoff"]\') && !document.querySelector(\'[data-testid="fullscreen-modal-overlay"]\')',
      10_000,
    );
  }

  await page.click('[data-testid="nav-museum"]');
  await page.waitForFunction('document.body.innerText.includes("云宝博物馆")', 15_000);
  if (browserVisualGate) {
    await browserPage.setViewportSize({ width: 1440, height: 800 });
    await delay(450);
  } else {
    await resizeNativeWindow(page, 1440);
  }
  await capture(page, resolve(outputDir, 'museum-1440'));
  if (browserVisualGate) {
    await browserPage.setViewportSize({ width: 438, height: 800 });
    await delay(450);
  } else {
    await resizeNativeWindow(page, 438);
  }
  await capture(page, resolve(outputDir, 'museum-438'));

  // The native driver is attached to the main WebView; replacing its location
  // with the dedicated Notes-window route detaches that driver. Browser mode
  // covers both Notes widths here, while installed Notes remains a User Gate.
  if (!browserVisualGate) {
    await resizeNativeWindow(page, 980);
    await page.click('[data-testid="nav-new-chat"]');
    await page.waitForSelector('[data-testid="chat-input"]', 30_000);
    expect(await getCurrentSessionRunId(page)).not.toBeNull();
    return;
  }

  await page.evaluate(`
    (function() {
      window.location.href = '/index.html?notesWindow=1';
    })()
  `);
  await page.waitForFunction('window.location.search.includes("notesWindow=1")', 15_000);
  await page.waitForSelector(
    '[data-surface-contract="notes"][data-notes-window-mode="standalone"]',
    30_000,
  );
  if (browserVisualGate) {
    await browserPage.setViewportSize({ width: 980, height: 800 });
    await delay(450);
  } else {
    await resizeNativeWindow(page, 980);
  }
  await capture(page, resolve(outputDir, 'notes-980'));
  if (browserVisualGate) {
    await browserPage.setViewportSize({ width: 438, height: 800 });
    await delay(450);
  } else {
    await resizeNativeWindow(page, 438);
  }
  await capture(page, resolve(outputDir, 'notes-438'));

  expect(await page.evaluate(`
    Boolean(document.querySelector(
      '[data-surface-contract="notes"][data-notes-window-mode="standalone"]'
    ))
  `)).toBe(true);
});

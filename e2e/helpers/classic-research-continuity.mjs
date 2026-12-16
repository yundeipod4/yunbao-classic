/** Business story on the original Classic UI; outer harness owns browser/server. */
import { expect } from '@playwright/test';
import { join } from 'node:path';
import { readFile, stat, writeFile } from 'node:fs/promises';

export async function verifyClassicResearchContinuity({ page, base, evidence, workspace, control, submissions }) {
  const name = '云宝天翼云科研助手专家', id = 'yunbao-builtin-ctyun-research';
  const input = page.getByTestId('chat-input');
  const file = join(workspace, 'research-status.json');
  const observations = async () => (await (await page.request.post(`${control}/observations`)).json());
  const state = async () => (await (await page.request.get(`${base}/api/runs/${submissions[0].runId}/state`)).json()).state;
  const send = async text => {
    await input.fill(text);
    await page.getByTestId('chat-send').click();
  };
  await input.fill('保留科研任务草稿，暂不执行。');
  await page.getByTestId('nav-experts').click();
  const card = page.getByRole('region', { name: '专家集合' }).locator(`[data-expert-id="${id}"]`);
  await card.getByRole('button', { name: '本次使用', exact: true }).click();
  await expect(input).toHaveValue('保留科研任务草稿，暂不执行。');
  await expect(page.getByRole('button', { name: `专家：${name}`, exact: true })).toBeVisible();
  expect(submissions).toHaveLength(0);
  await input.fill('创建指定科研开发机，核对状态并保存查询文件。');
  await page.getByRole('button', { name: '使用科研计算', exact: true }).click();
  await expect(input).toHaveValue('/skill:yunbao-builtin/ctyun-research\n创建指定科研开发机，核对状态并保存查询文件。');
  expect(submissions).toHaveLength(0);
  await page.getByTestId('chat-send').click();
  const approval = page.getByTestId('chat-dock-interaction-approval');
  await expect(approval).toContainText('ide create', { timeout: 30_000 });
  expect((await observations()).cloudCalls).toHaveLength(0);
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
  const beforeApproval = await state();
  expect(beforeApproval.selected_expert_id).toBe(id);
  expect(beforeApproval.approval_required).toBeTruthy();
  await page.screenshot({ path: join(evidence, 'classic-research-approval.png') });
  await approval.getByTestId('approval-approve-once').click();
  await expect(approval).toContainText('ide detail', { timeout: 30_000 });
  expect((await observations()).cloudCalls).toHaveLength(1);
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
  await approval.getByTestId('approval-approve-once').click();
  await expect(page.getByText('科研状态已核对，查询结果已保存。', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(approval).toHaveCount(0);
  const completed = await state();
  expect(completed.workspace_path).toBe(workspace);
  const steps = completed.messages.flatMap(message => message.toolSteps ?? []);
  const skillReads = steps.filter(step => step.tool === 'read_skill' && step.status === 'completed');
  const publicReads = skillReads.filter(step => step.result?.status !== 'withheld');
  expect(publicReads).not.toHaveLength(0);
  expect(publicReads.every(step => step.arguments?.key === 'yunbao-builtin/ctyun-research')).toBe(true);
  expect(publicReads.some(step => step.skillRead?.key === 'yunbao-builtin/ctyun-research')).toBe(true);
  expect(publicReads.some(step => step.arguments?.path === 'references/workflows.md')).toBe(true);
  for (const step of skillReads.filter(step => step.result?.status === 'withheld')) {
    expect(step.arguments).toBeUndefined();
    expect(step.result.text).toBeUndefined();
  }
  expect(steps.filter(step => step.tool === 'run_command' && step.status === 'completed')).toHaveLength(2);
  expect(JSON.parse(await readFile(file, 'utf8')).ide.state).toBe('RUNNING');
  const chatRequests = completed.messages.flatMap(message => message.modelRequests?.requests ?? [])
    .filter(request => request.purpose === 'chat');
  expect(chatRequests.length).toBeGreaterThan(0);
  for (const request of chatRequests) {
    const protocol = request.inputComposition.sources.items.filter(item => item.kind === 'prompt_layer' && item.id === 'protocol');
    expect(protocol).toHaveLength(1);
    expect(protocol[0].role).toMatchObject({ executionAgentId: 'clutch-agent', expertId: id });
  }
  const notePath = `${base}/api/yunbao/task-notes/${submissions[0].runId}`;
  const resultBeforeNotes = await stat(file);
  await page.getByTestId('chat-context-indicator').click();
  const records = page.locator('.task-record-detail').filter({ visible: true });
  await records.getByRole('button', { name: '整理任务记录', exact: true }).click();
  await expect(records.getByText('任务记录已保存，请核对归纳与证据。', { exact: true })).toBeVisible({ timeout: 30_000 });
  await records.getByRole('button', { name: '检查一次', exact: true }).click();
  await expect(records.getByText('本次检查已保存，请核对发现及覆盖范围。', { exact: true })).toBeVisible({ timeout: 30_000 });
  const savedNotes = await (await page.request.get(notePath)).json();
  const report = savedNotes.document.entries[0].evidence[0];
  expect(report.kind).toBe('agent_claim');
  expect(report.sources[0].key.kind).toBe('message');
  expect(savedNotes.document.checks).toHaveLength(1);
  const source = await (await page.request.post(`${notePath}/source`, { data: report.sources[0].key })).json();
  expect(source.text).toContain('科研状态已核对，查询结果已保存。');
  const openSource = async () => {
    await records.getByRole('tab', { name: '复盘', exact: true }).click();
    const supporting = records.getByRole('button', { name: '过程记录与回用', exact: true });
    if (await supporting.getAttribute('aria-expanded') === 'false') await supporting.click();
    const entry = records.locator('[data-task-note-entry]').filter({ hasText: '核验科研开发机' });
    const entryDetails = entry.locator(':scope > details');
    if (await entryDetails.getAttribute('open') === null) await entryDetails.locator(':scope > summary').click();
    const evidenceDetails = entry.locator('section')
      .filter({ has: page.getByRole('heading', { name: '结果与证据', exact: true }) }).locator('details');
    if (await evidenceDetails.getAttribute('open') === null) await evidenceDetails.locator(':scope > summary').click();
    await entry.locator('.task-record-source').filter({ hasText: '科研状态已核对，查询结果已保存。' })
      .getByRole('button', { name: '定位消息', exact: true }).click();
    // The original projection groups approval/tool messages into one Turn.
    // Its root anchor need not equal the retained answer's source message ID.
    const originalReply = page.locator('[data-turn-id]')
      .getByText('科研状态已核对，查询结果已保存。', { exact: true });
    await expect(originalReply).toBeInViewport();
  };
  await openSource();
  expect((await observations()).cloudCalls).toHaveLength(2);
  expect((await stat(file)).mtimeMs).toBe(resultBeforeNotes.mtimeMs);
  await page.screenshot({ path: join(evidence, 'classic-research-record.png') });
  await page.getByRole('button', { name: '关闭标签页', exact: true }).click();
  // Accumulate actual user/assistant turns, not fabricated history, before
  // exercising the original context-compaction API.
  for (let index = 1; index <= 2; index++) {
    await send(`解释状态边界 ${index}：只解释 RUNNING 与训练成功的区别，不再执行命令。`);
    await expect.poll(async () => (await state()).messages.filter(message => message.text ===
      'RUNNING 仅表示开发机状态，不代表框架或训练验证通过。').length).toBe(index);
  }
  const runId = submissions[0].runId;
  const compact = await page.request.post(`${base}/api/runs/${runId}/compact`);
  expect(compact.ok()).toBe(true);
  expect((await compact.json()).compacted).toBe(true);
  const compacted = await state();
  expect(compacted.selected_expert_id).toBe(id);
  const archive = await readFile(join(workspace, 'runs/archive', `${runId}.jsonl`), 'utf8');
  expect(archive).toContain('科研状态已核对，查询结果已保存。');
  // Close the socket, terminate the whole isolated Sidecar and start a new
  // process on the same saved store. Browser reload alone is not cold recovery.
  await page.goto('about:blank');
  const restart = await page.request.post(`${control}/restart`);
  expect(restart.ok()).toBe(true);
  const restarted = await restart.json();
  expect(new Set(restarted.pids).size).toBe(2);
  await page.goto(base);
  await page.getByTestId(`sidebar-session-${runId}`).click();
  await expect(page.getByRole('button', { name: `专家：${name}`, exact: true })).toBeVisible();
  const recovered = await state();
  expect(recovered.selected_expert_id).toBe(id);
  expect(recovered.messages.map(message => message.id)).toEqual(compacted.messages.map(message => message.id));
  expect((await (await page.request.get(notePath)).json()).document).toEqual(savedNotes.document);
  const recoveredSource = await (await page.request.post(`${notePath}/source`, { data: report.sources[0].key })).json();
  expect(recoveredSource.text).toBe(source.text);
  expect((await observations()).cloudCalls).toHaveLength(2);
  await page.getByTestId('chat-context-indicator').click();
  await openSource();
  await page.screenshot({ path: join(evidence, 'classic-research-recovered-source.png') });
  await page.getByRole('button', { name: '关闭标签页', exact: true }).click();
  await send('RESEARCH_RECHECK：再次核对同一开发机，不重复创建。 /skill:yunbao-builtin/ctyun-research');
  await expect(approval).toContainText('ide detail', { timeout: 30_000 });
  expect((await observations()).cloudCalls).toHaveLength(2);
  await approval.getByTestId('approval-approve-once').click();
  const rechecked = page.getByText('科研复核已完成，仅查询原开发机。', { exact: true });
  await expect(rechecked).toBeVisible({ timeout: 30_000 });
  await rechecked.scrollIntoViewIfNeeded();
  await expect(rechecked).toBeInViewport();
  expect((await observations()).cloudCalls.map(call => call.path.split('/').at(-1)))
    .toEqual(['createIde', 'getIdeDetail', 'getIdeDetail']);
  await page.screenshot({ path: join(evidence, 'classic-research-cold-recheck.png') });
  await writeFile(join(evidence, 'result.json'), JSON.stringify({ beforeApproval, completed,
    savedNotes, source, compacted, recovered, final: await state(), observations: await observations() }, null, 2));
}

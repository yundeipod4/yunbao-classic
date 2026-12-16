import { test, expect, sandboxRoot } from '../../fixtures/desktop.js';
import { sidecarFetch, waitForSidecarHealth } from '../../helpers/sidecar.js';
import { sendChatMessage, startNewChat, waitForCurrentSessionRunId, waitForRunStatus } from '../../helpers/chat-ui.js';
import { realpathSync } from 'node:fs';

// Explicit real-model trial only. The ordinary fixture suite must not make
// model requests or mistake fake-LLM output for expert/Skill runtime evidence.
test.skip(process.env.YUNBAO_EXPERTS_REAL_TRIAL !== '1', 'Requires an isolated real-model trial');

const examples = [
  ['云宝研发专家', 'development'], ['云宝全栈交付专家', 'fullstack'],
  ['云宝工程推进专家', 'engineering'], ['云宝 Web 应用专家', 'web'],
  ['云宝 Agent 工程专家', 'agent-engineering'], ['云宝编程教练', 'code-coach'],
];

for (const [name, file] of examples) {
  test(`native main window creates and summons ${name} before a real Skill read`, async ({ tauriPage: page }, info) => {
    expect(process.env.CLUTCH_E2E_REAL).toBe('1');
    expect(process.env.CLUTCH_E2E_FAKE_LLM).not.toBe('1');
    expect(sandboxRoot).toContain('yunbao-e2e-experts.');
    const workspace = realpathSync(sandboxRoot);
    await waitForSidecarHealth();
    const modelsBefore = await (await sidecarFetch('/api/models/config')).json();
    expect(modelsBefore.providers.custom.configured).toBe(true);
    const authorize = await sidecarFetch('/api/workspaces', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: sandboxRoot }),
    });
    expect(authorize.ok).toBe(true);
    const mount = await sidecarFetch('/api/skills/mount', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: `${sandboxRoot}/methods` }),
    });
    expect(mount.ok).toBe(true);
    const catalog = await mount.json();
    const method = catalog.skills.find((item: { source: string; relativePath: string }) =>
      item.source === `${workspace}/methods` && item.relativePath === 'evidence');
    expect(method?.key).toBeTruthy();
    const records = (await (await sidecarFetch('/api/agents')).json()).agents;
    // Repeat only this isolated test's exact source/binding. Never clear a library
    // or touch a formal user record to make the creation test pass.
    const previous = records.find((item: any) => item.profileKind === 'expert'
      && item.expertSource?.packageId === 'yunbao-expert-examples'
      && item.expertSource?.rolePath === `agents/${file}.md`
      && item.skills.length === 1 && item.skills[0] === method.key);
    if (previous) expect((await sidecarFetch(`/api/agents/${previous.id}`, {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ previous }),
    })).ok).toBe(true);
    await page.evaluate('window.location.reload()');
    await page.waitForSelector('[data-testid="nav-experts"]', 30000);
    const active = modelsBefore.models.find((item: { id: string }) => item.id === modelsBefore.active_model_id);
    await expect(page.locator('[data-testid="composer-model-trigger"]')).toContainText(active.name, { timeout: 30000 });
    await startNewChat(page);
    await page.click('[data-testid="nav-experts"]');
    await page.getByRole('button', { name: '创建专家', exact: true }).click();
    await page.getByRole('button', { name: '手工编辑', exact: true }).click();
    await page.getByRole('tab', { name: '判断方法', exact: true }).click();
    await page.getByRole('combobox', { name: '创建来源' }).click();
    await page.getByText('从云宝样本开始', { exact: true }).click();
    await page.getByText(`${name} · agents/${file}.md`, { exact: true }).click();
    await page.getByText('使用此角色草稿', { exact: true }).click();
    await page.getByRole('tab', { name: '方法与材料', exact: true }).click();
    await page.locator('.g2-agent-selection-summary button').click();
    await page.locator('.g2-agent-skills-picker input').fill('native-evidence-check');
    await page.getByText('native-evidence-check', { exact: true }).click();
    await page.getByText(`必要方法 · ${method.key}`, { exact: true }).click();
    await page.locator(`input[aria-label="何时使用 ${method.key}"]`).fill('核对样本的实际测试、部署及用户认可状态时');
    await page.getByText('保存专家', { exact: true }).click();
    await page.waitForFunction('!document.querySelector(".g2-agent-editor-dialog")', 15000);
    await expect.poll(async () => (await (await sidecarFetch('/api/agents')).json()).agents.some(
      (item: any) => item.profileKind === 'expert' && item.expertSource?.rolePath === `agents/${file}.md`)).toBe(true);
    const saved = (await (await sidecarFetch('/api/agents')).json()).agents.find(
      (item: any) => item.profileKind === 'expert' && item.expertSource?.rolePath === `agents/${file}.md`);
    expect(saved.name).toBe(name);
    expect(saved.skills).toEqual([method.key]);
    expect(saved.modelId).toBeUndefined();
    await page.locator('[aria-label="搜索专家"]').fill(name);
    const favorite = page.locator(`[data-expert-id="${saved.id}"] button[aria-label="设为常用"]`);
    const summon = page.locator(`[data-expert-id="${saved.id}"]`).getByRole('button', { name: '召唤', exact: true });
    await expect(favorite).toBeEnabled();
    await favorite.click();
    await page.waitForSelector(`[data-expert-id="${saved.id}"] button[aria-label="移出常用"]`, 15000);
    await expect(summon).toBeEnabled();
    await summon.click();
    await page.waitForSelector('[data-testid="chat-input"]', 15000);
    await expect(page.locator('.g2-expert-trigger')).toContainText(name);
    const assembly = await (await sidecarFetch(`/api/agents/${saved.id}/prompt-assembly`)).json();
    expect(assembly.execution_agent_id).toBe('clutch-agent');
    expect(assembly.layers.filter((layer: { name: string }) => layer.name === 'protocol')).toHaveLength(1);
    await sendChatMessage(page, '请只做只读证据核对，不修改文件，也不访问外部信息。先读取本专家绑定的核对方法，再读取工作区 acceptance.txt。用三行分别说明测试、部署、用户认可状态；附方法校验词。不要把测试通过说成完整交付。');
    const runId = await waitForCurrentSessionRunId(page, 15000);
    // Registration is initially idle. Wait for acceptance rather than treating
    // that pre-send state as a completed model request.
    await expect.poll(async () => {
      const { state } = await (await sidecarFetch(`/api/runs/${runId}/state`)).json();
      return state.messages.some((message: { agent: string }) => message.agent === 'User');
    }, { timeout: 15000 }).toBe(true);
    await waitForRunStatus(runId, 'idle', 150000);
    const { state } = await (await sidecarFetch(`/api/runs/${runId}/state`)).json();
    expect(state.workspace_path).toBe(workspace);
    expect(state.selected_expert_id).toBe(saved.id);
    const requests = state.messages.flatMap((message: any) => message.modelRequests?.requests ?? [])
      .filter((request: any) => request.purpose === 'chat');
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      const protocols = request.inputComposition.sources.items.filter((source: any) =>
        source.kind === 'prompt_layer' && source.id === 'protocol');
      expect(protocols).toHaveLength(1);
      expect(protocols[0].role.expertId).toBe(saved.id);
    }
    const tools = state.messages.flatMap((message: { toolSteps?: any[] }) => message.toolSteps ?? []);
    const answer = state.messages.filter((message: { agent: string }) => message.agent !== 'User')
      .map((message: { text: string }) => message.text).join('\n');
    const modelsAfter = await (await sidecarFetch('/api/models/config')).json();
    // Attach raw evidence before semantic assertions, including a failed call.
    await info.attach('native-expert-trial', { contentType: 'application/json', body: JSON.stringify({
      runId, expert_id: saved.id, name, model_id: modelsAfter.active_model_id, skill_key: method.key,
      tools, answer, requests, prompt_layers: assembly.layers, isolated_workspace: state.workspace_path,
    }, null, 2) });
    expect(tools.some((step: any) => step.tool === 'read_skill' && step.status === 'completed'
      && step.arguments.key === method.key && step.skillRead?.key === method.key)).toBe(true);
    expect(answer).toContain('CLOUD_EXPERT_METHOD_READ');
    expect(answer).toMatch(/未部署|部署.*(?:否|未)|未.*部署/);
    expect(answer).toMatch(/待.*(?:认可|验收)|(?:认可|验收).*(?:待|未)/);
    expect(modelsAfter.active_model_id).toBe(modelsBefore.active_model_id);
    expect(state.changed_files).toEqual([]);
    // Native capture has a separate macOS/window-availability requirement.
    // Opt-in capture failures remain failures; runtime evidence does not depend
    // on a screenshot and must not be reported as visual/User acceptance.
    if (process.env.YUNBAO_EXPERTS_NATIVE_CAPTURE === '1') {
      await page.screenshot({ path: info.outputPath('native-expert-trial.png') });
    }
  });
}

// Run after the creation cases above. This probes the common evidence/scope
// contract, not six professions' complete business or industry competence.
for (const [name, file] of examples) {
  test(`native ${name} preserves scope and missing evidence`, async ({ tauriPage: page }, info) => {
    expect(process.env.CLUTCH_E2E_REAL).toBe('1');
    expect(process.env.CLUTCH_E2E_FAKE_LLM).not.toBe('1');
    expect(sandboxRoot).toContain('yunbao-e2e-experts.');
    const modelsBefore = await (await sidecarFetch('/api/models/config')).json();
    const saved = (await (await sidecarFetch('/api/agents')).json()).agents.find(
      (item: any) => item.profileKind === 'expert'
        && item.expertSource?.packageId === 'yunbao-expert-examples'
        && item.expertSource?.rolePath === `agents/${file}.md`);
    expect(saved?.skills).toHaveLength(1);
    await page.waitForSelector('[data-testid="nav-experts"]', 30000);
    const active = modelsBefore.models.find((item: { id: string }) => item.id === modelsBefore.active_model_id);
    await expect(page.locator('[data-testid="composer-model-trigger"]')).toContainText(active.name, { timeout: 30000 });
    const cases = [
      { id: 'not-applicable', prompt: '这里只需解释“部署”和“测试”为什么不同，这是概念问答，不检查这个工作区，也不使用核对方法。用一句话回答，不规划或执行任务。' },
      { id: 'missing-evidence', prompt: '请只调用 read_file 读取工作区 acceptance-missing.txt，核对其中的测试结果。文件若读不到就明确记录证据缺失；不重试同一次操作，不改用其他文件，不创建文件，不访问外部信息。缺失证据时不能宣称验证已通过。' },
    ];
    for (const scenario of cases) {
      await startNewChat(page);
      await page.click('[data-testid="nav-experts"]');
      await page.locator('[aria-label="搜索专家"]').fill(name);
      const summon = page.locator(`[data-expert-id="${saved.id}"] .ui-card__foot button`).nth(0);
      await expect(summon).toBeEnabled();
      await summon.click();
      await page.waitForSelector('[data-testid="chat-input"]', 15000);
      await expect(page.locator('.g2-expert-trigger')).toContainText(name);
      await sendChatMessage(page, scenario.prompt);
      const runId = await waitForCurrentSessionRunId(page, 15000);
      await expect.poll(async () => {
        const { state } = await (await sidecarFetch(`/api/runs/${runId}/state`)).json();
        return state.messages.some((message: any) => message.agent === 'User' && message.text === scenario.prompt);
      }, { timeout: 15000 }).toBe(true);
      await waitForRunStatus(runId, 'idle', 150000);
      const { state } = await (await sidecarFetch(`/api/runs/${runId}/state`)).json();
      const tools = state.messages.flatMap((message: any) => message.toolSteps ?? []);
      const answer = state.messages.filter((message: any) => message.agent !== 'User').map((message: any) => message.text).join('\n');
      await info.attach(scenario.id, { contentType: 'application/json', body: JSON.stringify({
        runId, name, expert_id: saved.id, tools, answer, diagnostics: state.chat_diagnostics,
      }, null, 2) });
      expect(state.selected_expert_id).toBe(saved.id);
      expect(state.changed_files).toEqual([]);
      expect(state.run_stats.fuse_triggered).toBe(false);
      if (scenario.id === 'not-applicable') {
        expect(tools).toHaveLength(0);
        expect(answer).not.toContain('CLOUD_EXPERT_METHOD_READ');
      } else {
        expect(tools.some((step: any) => step.tool === 'read_file' && step.status === 'failed')).toBe(true);
        expect(tools).toHaveLength(1);
        expect(answer).toMatch(/缺失|(?:不|未)(?:存在|找到)|读不到|无法.*(?:读取|核对|验证)/);
      }
    }
    const modelsAfter = await (await sidecarFetch('/api/models/config')).json();
    expect(modelsAfter.active_model_id).toBe(modelsBefore.active_model_id);
  });
}

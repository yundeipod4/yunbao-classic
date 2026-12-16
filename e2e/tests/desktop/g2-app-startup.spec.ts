import { expect, test, type Page, type Route } from '@playwright/test';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';

const base = process.env.YUNBAO_STARTUP_TEST_URL ?? 'http://127.0.0.1:3000';

async function mountApp(page: Page, theme = 'light') {
  await page.route('**/startup-fixture', async route => {
    // A lazy worker can change Vite's optimizer generation between visits.
    // Use App's current React and renderer together on every navigation.
    const entry = await (await page.request.get(`${base}/src/main.tsx`)).text();
    const reactUrl = entry.match(/from "([^"]*\/react\.js[^\"]*)"/)?.[1];
    const reactDomUrl = entry.match(/from "([^"]*\/react-dom_client\.js[^\"]*)"/)?.[1];
    expect(reactUrl).toBeTruthy();
    expect(reactDomUrl).toBeTruthy();
    return route.fulfill({ contentType: 'text/html', body: `
    <!doctype html><html data-color-scheme="${theme}"><meta charset="utf-8"><body><main id="sample"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    localStorage.setItem('workspace_lang','zh');await import('/src/index.css');
    const {default:React}=await import(${JSON.stringify(reactUrl)});
    const {createRoot}=(await import(${JSON.stringify(reactDomUrl)})).default;
    const {default:App}=await import('/src/App.tsx');
    window.fixtureRoot=createRoot(document.getElementById('sample'));
    window.fixtureRoot.render(React.createElement(React.StrictMode,null,React.createElement(App)));
    </script></body></html>` });
  });
  await page.goto(`${base}/startup-fixture`);
}

async function originalBackend(page: Page, lastIteration = false, network?: {
  loseText: string; hold: boolean; inputs: any[];
}) {
  if (page.context().browser()?.browserType().name() === 'chromium') {
    // Chrome requires explicit loopback access for the routed fixture origin.
    // Scope it to this test context; production App permissions are unchanged.
    await page.context().grantPermissions(['local-network-access'], { origin: base });
  }
  const root = resolve(process.cwd(), '..');
  const child = spawn(resolve(root, 'services/orchestrator/.venv/bin/python'),
    [resolve(root, 'e2e/fixtures/runner-lifecycle.py'), '--serve', ...(lastIteration ? ['--last-iteration'] : [])], { cwd: root });
  let diagnostics = '';
  child.stderr.on('data', chunk => { diagnostics += chunk.toString(); });
  page.on('console', message => { if (message.type() === 'error') diagnostics += `\nBrowser: ${message.text()}`; });
  page.on('requestfailed', request => { diagnostics += `\nRequest: ${request.url()} ${request.failure()?.errorText}`; });
  const port = await new Promise<number>((resolvePort, reject) => {
    const timer = setTimeout(() => reject(new Error(`Fixture startup timed out: ${diagnostics}`)), 15_000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Fixture exited ${code}: ${diagnostics}`)); });
    child.stdout.on('data', chunk => {
      const match = chunk.toString().match(/EXECUTION_FIXTURE_PORT=(\d+)/u);
      if (match) { clearTimeout(timer); resolvePort(Number(match[1])); }
    });
  }).catch(error => { child.kill('SIGTERM'); throw error; });
  const origin = `http://127.0.0.1:${port}`;
  await expect.poll(async () => (await page.request.get(`${origin}/health`)).status()).toBe(200);
  await page.route('**/api/**', async route => {
    const source = new URL(route.request().url());
    if (network?.hold && source.pathname.endsWith('/state')) return route.abort();
    // Keep the browser's original request and cancellation lifetime. A second
    // fetch/fulfill proxy can outlive reload and race teardown's route removal.
    return route.continue({ url: `${origin}${source.pathname}${source.search}` });
  });
  await page.route('**/health', route => route.continue({ url: `${origin}/health` }));
  // Startup's unrelated daily briefing must not launch another model request
  // when replayed synthetic conversations become available after reload.
  await page.route('**/api/yunbao/briefing?*', route => route.fulfill({
    json: { briefing: { summary: '', cached: true } },
  }));
  await page.routeWebSocket('**/ws/runs/**', route => {
    // Playwright connectToServer cannot change the URL. Forward real frames
    // to the ephemeral sidecar, never the Vite proxy's development port.
    const target = new URL(route.url());
    const socket = new WebSocket(`${origin.replace('http:', 'ws:')}${target.pathname}${target.search}`);
    const pending: string[] = [];
    route.onMessage(message => {
      if (network) {
        const payload = JSON.parse(message.toString());
        if (payload.text) network.inputs.push(payload);
        if (payload.text === network.loseText) network.hold = true;
      }
      if (socket.readyState === WebSocket.OPEN) socket.send(message.toString());
      else pending.push(message.toString());
    });
    socket.addEventListener('open', () => { for (const message of pending.splice(0)) socket.send(message); });
    socket.addEventListener('message', event => { if (!network?.hold) route.send(String(event.data)); });
    socket.addEventListener('close', () => route.close());
    socket.addEventListener('error', () => route.close({ code: 1011, reason: 'Isolated backend unavailable' }));
    route.onClose(() => socket.close());
  });
  const input = page.locator('textarea.yunbao-composer-input');
  try {
    await mountApp(page);
    await expect(input).toBeVisible();
    // The editor mounts before the asynchronous project selection is hydrated.
    // Sending before the original App has a workspace is correctly rejected.
    await expect(page.getByTestId('g2-empty-workspace-picker')).toHaveAttribute('title', /yunbao-runner-replay-/);
  } catch (error) {
    await test.info().attach('original-backend-startup', { contentType: 'text/plain', body: diagnostics });
    await page.close();
    if (child.exitCode === null) {
      const exited = new Promise<void>(resolveExit => child.once('exit', () => resolveExit()));
      child.kill('SIGTERM');
      await exited;
    }
    throw error;
  }
  return {
    origin, input,
    diagnostics: () => diagnostics,
    control: async () => (await page.request.get(`${origin}/__execution_fixture/control`)).json(),
    release: async (marker: string) => page.request.post(`${origin}/__execution_fixture/release?marker=${encodeURIComponent(marker)}`),
    state: async () => (await page.request.get(`${origin}/api/runs/${await visibleRun(page)}/state`)).json().then(data => data.state),
    close: async () => {
      try {
        await test.info().attach('original-backend-observation', {
          contentType: 'application/json',
          body: JSON.stringify({
            control: await (await page.request.get(`${origin}/__execution_fixture/control`)).json(),
            state: await (await page.request.get(`${origin}/api/runs/${await visibleRun(page)}/state`)).json(),
            log: diagnostics,
            visible: await page.locator('body').innerText(),
            input: await input.inputValue(),
          }),
        });
        // Stop App polling before terminating its isolated server. Otherwise a
        // pending shell-snapshot fetch can fail in teardown, masking the assertion.
        await page.evaluate(() => (window as any).fixtureRoot.unmount());
        await page.unrouteAll({ behavior: 'wait' });
      } finally {
        try { await page.close(); }
        finally {
          if (child.exitCode === null) {
            const exited = new Promise<void>(resolveExit => child.once('exit', () => resolveExit()));
            child.kill('SIGTERM');
            await exited;
          }
        }
      }
    },
  };
}

test('explicit tool paths do not borrow another same-turn file suffix', async ({page}) => {
  const fixture = await originalBackend(page);
  try {
    const response = await page.request.post(`${fixture.origin}/__execution_fixture/files?explicit=true`);
    expect(response.ok()).toBe(true);
    const seeded = await response.json();
    await page.reload();
    await page.getByText('File provenance', {exact:true}).click();
    const turn = page.locator('.g2-timeline-turn').filter({has:page.getByRole('button',{name:'Exact report',exact:true})});
    await turn.locator('.tf-head').click();
    await turn.locator('.ar-head').click();
    const requests: URL[] = [];
    page.on('request', request => {
      const url = new URL(request.url());
      if(url.pathname === '/api/workspace/file/resolve') requests.push(url);
    });
    await turn.locator('[data-testid="tool-read-header-open"][data-path="report.md"]').click();
    await expect(page.locator('.g2-file-preview-body')).toContainText('ROOT EXPLICIT FILE');
    expect(requests.at(-1)!.searchParams.get('path')).toBe(`${seeded.cwd}/report.md`);
    expect(requests.at(-1)!.searchParams.get('exact_only')).toBe('true');
    await page.getByRole('button',{name:'Exact report',exact:true}).click();
    await expect(page.locator('.g2-file-preview-body')).toContainText('a ORIGINAL FILE');
    // Explicit output chips and tool targets share exact semantics, prose keeps inference.
    await turn.getByTestId('workspace-output-open').click();
    await expect(page.locator('.g2-file-preview-body')).toContainText('ROOT EXPLICIT FILE');
  } finally { await fixture.close(); }
});

test('message file provenance reaches original API without same-name substitution', async ({page}) => {
  const fixture = await originalBackend(page);
  try {
    const response = await page.request.post(`${fixture.origin}/__execution_fixture/files`);
    expect(response.ok()).toBe(true);
    const seeded = await response.json();
    await page.reload();
    await page.getByText('File provenance', {exact:true}).click();
    const image = page.getByRole('img', {name:'Strict image',exact:true});
    await expect(image).toBeVisible();
    await expect.poll(()=>image.evaluate(node=>(node as HTMLImageElement).naturalWidth)).toBe(20);
    await expect.poll(()=>page.getByRole('img',{name:'Encoded image',exact:true}).evaluate(node=>(node as HTMLImageElement).naturalWidth)).toBe(20);
    const exact = page.getByRole('button', {name:'Exact report', exact:true});
    await expect(exact).toHaveAttribute('data-path-source', 'tool-evidence');
    const requests: URL[] = [];
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.pathname === '/api/workspace/file/resolve') requests.push(url);
    });
    await exact.click();
    await expect(page.locator('.g2-file-preview-body')).toContainText('a ORIGINAL FILE');
    expect(requests.at(-1)!.searchParams.get('path')).toBe(`${seeded.workspace}/a/report.md`);
    expect(requests.at(-1)!.searchParams.get('exact_only')).toBe('true');
    expect(requests.at(-1)!.searchParams.get('run_id')).toBe('path-proof');
    const count = requests.length;
    await page.getByRole('button', {name:'Ambiguous report', exact:true}).click();
    await expect(page.getByText(/找到多个候选「report.md」/)).toBeVisible();
    expect(requests).toHaveLength(count);
    await page.getByRole('button', {name:'No evidence report', exact:true}).click();
    await expect(page.getByText(`文件不存在：${seeded.cwd}/report.md`, {exact:true})).toBeVisible();
    await page.request.post(`${fixture.origin}/__execution_fixture/files?remove=true`);
    await exact.click();
    await expect(page.getByText(`文件不存在：${seeded.workspace}/a/report.md`, {exact:true})).toBeVisible();
    await expect(page.locator('.g2-file-preview-body')).not.toContainText('b ORIGINAL FILE');
    await page.getByTestId('diff-summary-card').getByRole('button').click();
    await page.locator('.changes-pane .ch-row').click();
    await page.locator('.changes-pane').getByRole('button', {name:/打开文件|Open file/}).click();
    await expect(page.getByText('文件不存在：a/report.md', {exact:true})).toBeVisible();
    expect(requests.at(-1)!.searchParams.get('exact_only')).toBe('true');
    expect(requests.at(-1)!.searchParams.get('run_id')).toBe('path-proof');
  } finally { await fixture.close(); }
});

for (const ending of ['completed', 'failed', 'stopped']) test(`integrated original input delivery preserves identity materials chronology and cold history: ${ending}`, async ({ page }) => {
  test.setTimeout(90_000);
  const network = { loseText: 'B original unchanged', hold: false, inputs: [] as any[] };
  const fixture = await originalBackend(page, false, network);
  const marker = `E2E_FLOW integrated-${ending}`;
  try {
    await fixture.input.fill(marker);
    await page.getByTestId('chat-send').click();
    await expect.poll(async () => (await fixture.control())[marker]?.waiting_step).toBe(1);
    await fixture.input.fill(network.loseText);
    await page.getByTestId('chat-send').click();
    await expect(page.getByRole('alert')).toContainText('尚未确认后端接收', { timeout: 20_000 });
    await expect(fixture.input).toHaveValue(network.loseText);
    const original = network.inputs.find(item => item.text === network.loseText);
    expect(original?.client_message_id).toBeTruthy();
    expect((await fixture.state()).pending_chat_queue).toHaveLength(1);
    let confirm!: () => void;
    const held = new Promise<void>(resolve => { confirm = resolve; });
    let steer: any;
    await page.route('**/api/yunbao/chat/steer', async route => {
      steer = route.request().postDataJSON();
      const response = await route.fetch({ url: fixture.origin + '/api/yunbao/chat/steer' });
      await held;
      await route.fulfill({ response });
    });
    await page.getByTestId('chat-steer').click();
    await expect.poll(() => steer?.client_message_id).toBe(original.client_message_id);
    await fixture.input.fill('C newer draft');
    network.hold = false;
    confirm();
    await expect(page.locator('[data-submitted-prompt]')).toHaveCount(1);
    await expect(fixture.input).toHaveValue('C newer draft');
    await page.unroute('**/api/yunbao/chat/steer');
    await fixture.release(marker);
    await expect.poll(async () => (await fixture.control())[marker]?.waiting_step).toBe(2);
    await expect(fixture.input).toHaveValue('C newer draft');
    let state = await fixture.state();
    expect(state.messages.filter((m: any) => m.id === original.client_message_id)).toHaveLength(1);
    expect(state.messages.find((m: any) => m.id === original.client_message_id).text).toBe(network.loseText);
    const runId = await visibleRun(page);
    for (const name of ['First', 'Second']) {
      await page.evaluate(async ({ runId, name }) => {
        const { queueComposerNoteContext } = await import('/src/services/noteComposerContext.ts');
        queueComposerNoteContext({ targetRunId: runId, id: name, name: 'same.md', path: '/synthetic/same.md',
          content: name + ' FIXED [file: absent-example.txt] [image: data:image/png;base64,RklYRUQ=]' });
      }, { runId, name });
      await fixture.input.fill(name + ' material question');
      if (name === 'First') {
        await page.getByTestId('chat-send').click();
        await expect(fixture.input).toHaveValue('');
      } else {
        await page.getByTestId('chat-steer').click();
        await expect(fixture.input).toHaveValue('');
      }
    }
    state = await fixture.state();
    const merged = state.pending_chat_queue[0];
    expect(merged.source_prompts).toHaveLength(2);
    const submitted = page.locator('[data-submitted-prompt]');
    await expect(submitted).toHaveCount(1);
    await expect(submitted).toContainText('First material question');
    await expect(submitted).toContainText('Second material question');
    await expect(submitted).not.toContainText('FIXED');
    await fixture.input.fill('C newer draft');
    await fixture.release(marker);
    await expect.poll(async () => (await fixture.control())[marker]?.waiting_step).toBe(3);
    await expect(page.getByText('G3 retained answer.', { exact: true })).toHaveCount(1);
    const liveTurn = page.locator(`[data-turn-id="turn:assistant:${merged.client_message_id}"]`);
    await expect(liveTurn).toContainText('G3 retained answer.');
    const requests = (await fixture.control())[marker].requests;
    const acceptedMaterial = requests[2].filter((m: any) => m.role === 'user').at(-1).content;
    expect(typeof acceptedMaterial).toBe('string');
    for (const name of ['First', 'Second']) expect(acceptedMaterial.split(name + ' FIXED')).toHaveLength(2);
    expect(acceptedMaterial).toContain('absent-example.txt'); // frozen, never read as an attachment
    if (ending !== 'completed') {
      await fixture.input.fill('Unconsumed next input');
      await page.getByTestId('chat-send').click();
      await expect(fixture.input).toHaveValue('');
    }
    await fixture.input.fill('C newer draft');
    if (ending === 'stopped') {
      page.once('dialog', async dialog => {
        expect(dialog.message()).toMatch(/停止|stopping/u);
        await dialog.accept();
      });
      await page.getByTestId('chat-stop').click();
    }
    else await fixture.release(marker);
    await expect.poll(async () => (await fixture.state()).status).toBe(ending === 'failed' ? 'failed' : 'idle');
    await expect(fixture.input).toHaveValue('C newer draft');
    state = await fixture.state();
    const users = state.messages.filter((m: any) => m.agent === 'User');
    expect(users.map((m: any) => m.id)).toEqual([network.inputs[0].client_message_id, original.client_message_id, merged.client_message_id]);
    expect(users[2].source_prompts).toEqual(merged.source_prompts);
    const firstAnswer = state.messages.findIndex((m: any) => m.agent !== 'User' && m.text.includes('F retained paragraph.'));
    const supplement = state.messages.findIndex((m: any) => m.id === original.client_message_id);
    expect(firstAnswer).toBeGreaterThan(0);
    expect(firstAnswer).toBeLessThan(supplement);
    expect(state.messages[firstAnswer].text.match(/F retained paragraph\./g)).toHaveLength(80);
    // A response accompanying a tool call is narration, not final answer text.
    // Assert its canonical block, preserving the production content semantics.
    const secondAnswer = state.messages.findIndex((m: any) => m.contentBlocks?.some((b: any) => b.text === 'G2 retained answer.'));
    const materials = state.messages.findIndex((m: any) => m.id === merged.client_message_id);
    const thirdAnswer = state.messages.findIndex((m: any) => m.contentBlocks?.some((b: any) => b.text === 'G3 retained answer.'));
    expect(secondAnswer).toBeGreaterThan(supplement);
    expect(materials).toBeGreaterThan(secondAnswer);
    expect(thirdAnswer).toBeGreaterThan(materials);
    let segmentId = users[0].id;
    for (const message of state.messages) {
      if (message.agent === 'User') segmentId = message.id;
      else {
        expect(message.turnId).toBe(segmentId);
        expect(message.executionTurnId).toBe(users[0].id);
      }
    }
    const tools = state.messages.flatMap((m: any) => m.toolSteps ?? []);
    expect(tools).toHaveLength(2);
    expect(new Set(tools.map((t: any) => t.id)).size).toBe(2);
    expect(tools[0].status).toBe('completed');
    expect(tools[1].status).toBe(ending === 'stopped' ? 'cancelled' : 'completed');
    expect(state.messages[secondAnswer].toolSteps.map((t: any) => t.id)).toEqual([tools[0].id]);
    expect(state.messages[thirdAnswer].toolSteps.map((t: any) => t.id)).toEqual([tools[1].id]);
    expect(state.pending_tool_steps).toEqual([]);
    expect(state.pending_chat_queue).toHaveLength(ending === 'completed' ? 0 : 1);
    if (ending !== 'completed') {
      expect(state.pending_chat_queue[0].text).toBe('Unconsumed next input');
      expect(state.pending_chat_queue[0].client_message_id).toBe(network.inputs.at(-1).client_message_id);
      expect(users.some((m: any) => m.id === state.pending_chat_queue[0].client_message_id)).toBe(false);
      if (ending === 'stopped') expect(state.awaiting_continue).toBe(true);
      await expect(page.locator('.g2-queue-hint')).toHaveText('队列不会自动发送；点击箭头发送下一条');
      await expect(page.locator('.g2-queue-send[aria-label="发送下一条"]')).toBeEnabled();
    }
    const measuredOwners = state.messages.filter((m: any) => m.modelRequests);
    expect(measuredOwners).toHaveLength(1);
    const measuredRequests = measuredOwners[0].modelRequests.requests;
    expect(measuredRequests).toHaveLength(ending === 'stopped' ? 3 : 4);
    expect(new Set(measuredRequests.map((r: any) => r.id)).size).toBe(measuredRequests.length);
    expect(measuredRequests.reduce((sum: number, r: any) =>
      sum + (r.attempts[0].usage?.inputTokens ?? 0), 0)).toBe(ending === 'completed' ? 28 : 21);
    expect(state.pending_model_requests).toBeNull();
    const cold = await (await page.request.get(fixture.origin + '/__execution_fixture/cold?run_id=' + runId)).json();
    expect(cold.state.messages).toEqual(state.messages);
    expect(cold.state.pending_chat_queue).toEqual(state.pending_chat_queue);
    expect(cold.retained_results[0].text).toContain('controlled tool finished');
    const history = cold.history.map((m: any) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n');
    expect(history.match(/F retained paragraph\./g)).toHaveLength(80);
    expect(history.split('B original unchanged')).toHaveLength(2);
    for (const name of ['First', 'Second']) expect(history.split(name + ' FIXED')).toHaveLength(2);
    if (ending === 'completed') {
      const reloaded = await page.request.post(fixture.origin + '/__execution_fixture/reload?run_id=' + runId);
      expect(reloaded.ok()).toBe(true);
      expect(await reloaded.json()).toEqual({ ok: true });
      await fixture.input.fill('E2E_FLOW replay');
      await page.getByTestId('chat-send').click();
      await expect.poll(async () => (await fixture.control())['E2E_FLOW replay']?.calls).toBe(1);
      await expect.poll(async () => (await fixture.state()).status).toBe('idle');
      const request = (await fixture.control())['E2E_FLOW replay'].requests[0];
      const replay = request.map((m: any) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n');
      expect(replay.match(/F retained paragraph\./g)).toHaveLength(80);
      expect(replay.split('B original unchanged')).toHaveLength(2);
      for (const name of ['First', 'Second']) expect(replay.split(name + ' FIXED')).toHaveLength(2);
    }
    await page.screenshot({ path: test.info().outputPath(`integrated-${ending}.png`), fullPage: true });
  } finally { await fixture.close(); }
});

test('original backend consumes a steered message once after a long tool and reconnect', async ({ page }) => {
  const fixture = await originalBackend(page);
  const marker = 'E2E_FLOW long-tool';
  try {
    await fixture.input.fill(marker);
    await page.getByTestId('chat-send').click();
    await expect.poll(async () => (await fixture.control())[marker]?.started).toBe(true);
    await fixture.input.fill('在工具返回后接收这条补充');
    const offered = page.waitForResponse(response => response.url().endsWith('/api/yunbao/chat/steer'));
    await page.getByTestId('chat-steer').click();
    const receipt = await (await offered).json();
    expect(receipt.status).toBe('accepted');
    const id = receipt.client_message_id;
    await expect.poll(async () => (await fixture.state()).pending_chat_queue?.[0]?.steer).toBe(true);
    expect((await fixture.control())[marker].cancelled).toBe(false);
    await expect(page.getByTestId('chat-steer')).toBeDisabled();
    await page.reload();
    await expect(page.locator(`[data-submitted-prompt="${id}"]`)).toHaveCount(1);
    await expect(page.locator('.g2-submitted-meta [role="status"]')).toHaveText('已提交 · 等待工具返回');
    await expect(page.locator('.g2-queue-turn')).toHaveCount(0);
    await expect(page.locator('[data-steer-receipt]')).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('steer-tool-wait.png'), fullPage: true });
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: 760, height: viewport.height });
    await expect(page.locator('.g2-submitted-meta [role="status"]')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('steer-tool-wait-narrow.png'), fullPage: true });
    await page.setViewportSize(viewport);
    await fixture.release(marker);
    await expect.poll(async () => (await fixture.state()).status).toBe('idle');
    const state = await fixture.state();
    expect(state.messages.filter((message: any) => message.id === id)).toHaveLength(1);
    expect(state.pending_chat_queue).toEqual([]);
    expect((await fixture.control())[marker].users.join('\n')).toContain('在工具返回后接收这条补充');
    await expect(page.locator('.g2-queue-turn')).toHaveCount(0);
    await expect(page.locator('[data-submitted-prompt]')).toHaveCount(0);
    await expect(page.getByTestId('ordered-message-text')).toContainText('隔离任务已收到补充。');
    await expect(page.locator('[data-steer-receipt]')).toContainText('已接收');
    await page.reload();
    await expect(page.locator(`[data-message-anchor="${id}"]`)).toHaveCount(1);
    await expect(page.locator('[data-steer-receipt]')).toContainText('已接收');
    await page.screenshot({ path: test.info().outputPath('steer-received.png'), fullPage: true });
    await expect(page.getByTestId('chat-feed-working-identity')).toHaveCount(0);
  } catch (error) {
    const diagnostic = JSON.stringify({
      control: await fixture.control(), state: await fixture.state(), log: fixture.diagnostics(),
      visible: await page.locator('body').innerText(),
    });
    console.error(diagnostic);
    await test.info().attach('isolated-original-backend', { contentType: 'application/json', body: diagnostic });
    throw error;
  } finally { await fixture.close(); }
});

test('original backend accepts input at the last model boundary without starting another turn', async ({ page }) => {
  const fixture = await originalBackend(page);
  const marker = 'E2E_FLOW last-step';
  try {
    await fixture.input.fill(marker);
    await page.getByTestId('chat-send').click();
    await expect.poll(async () => (await fixture.control())[marker]?.started).toBe(true);
    await fixture.input.fill('最后一步补充');
    const response = page.waitForResponse(r => r.url().endsWith('/api/yunbao/chat/steer'));
    await page.getByTestId('chat-steer').click();
    const receipt = await (await response).json();
    expect(receipt.status).toBe('accepted');
    await expect(page.locator(`[data-submitted-prompt="${receipt.client_message_id}"]`)).toHaveCount(1);
    await expect(page.locator('.g2-submitted-meta [role="status"]')).toHaveText('已提交 · 等待模型回复结束');
    await fixture.release(marker);
    await expect.poll(async () => (await fixture.state()).status).toBe('idle');
    const state = await fixture.state();
    expect(state.messages.filter((m: any) => m.id === receipt.client_message_id)).toHaveLength(1);
    expect(state.pending_chat_queue).toEqual([]);
    expect((await fixture.control())[marker].calls).toBe(2);
    expect((await fixture.control())[marker].users.join('\n')).toContain('最后一步补充');
  } finally { await fixture.close(); }
});

for (const ending of ['last-step', 'limit-tools']) test(`original backend closes active lease before the last ${ending} request but keeps submission available`, async ({ page }) => {
  const fixture = await originalBackend(page, true);
  const marker = `E2E_FLOW ${ending}`;
  try {
    await fixture.input.fill(marker);
    await page.getByTestId('chat-send').click();
    await expect.poll(async () => (await fixture.control())[marker]?.started).toBe(true);
    await expect.poll(async () => (await fixture.state()).chat_delivery_phase).toBe('model');
    expect((await fixture.state()).chat_steer_available).toBe(false);
    await fixture.input.fill('下轮处理，不冒充本轮接收');
    // Submission remains available even when this turn cannot consume more;
    // the one original queue owns the next turn, not a disabled frontend lease.
    await expect(page.getByTestId('chat-steer')).toBeEnabled();
    await page.getByTestId('chat-send').click();
    await expect(page.locator('.g2-queue-turn')).toHaveCount(1);
    await expect(page.locator('.g2-queue-turn')).toContainText('下轮处理，不冒充本轮接收');
    await expect(page.locator('[data-submitted-prompt]')).toHaveCount(0);
    await expect(page.locator('[data-steer-receipt]')).toHaveCount(0);
    await fixture.release(marker);
    await expect.poll(async () => (await fixture.state()).chat_delivery_phase).toBeNull();
    await expect(page.locator('[data-steer-receipt]')).toHaveCount(0);
  } finally { await fixture.close(); }
});

test('original backend Stop preserves draft and allows a fresh same-session turn', async ({ page }) => {
  const fixture = await originalBackend(page);
  try {
    await fixture.input.fill('E2E_FLOW stopping');
    await page.getByTestId('chat-send').click();
    await expect.poll(async () => (await fixture.control())['E2E_FLOW stopping']?.started).toBe(true);
    await fixture.input.fill('未发送草稿');
    page.once('dialog', async dialog => {
      expect(dialog.message()).toMatch(/停止|stopping/u);
      await dialog.accept();
    });
    await page.getByTestId('chat-stop').click();
    await expect.poll(async () => (await fixture.state()).status).toBe('idle');
    await expect.poll(async () => (await fixture.control())['E2E_FLOW stopping'].cancelled).toBe(true);
    await expect(fixture.input).toHaveValue('未发送草稿');
    const run = (await fixture.state()).run_id;
    expect((await fixture.state()).messages.filter((m: any) => m.text === '未发送草稿')).toHaveLength(0);
    await fixture.input.fill('E2E_FLOW next-turn');
    await page.getByTestId('chat-send').click();
    await expect.poll(async () => (await fixture.control())['E2E_FLOW next-turn']?.started).toBe(true);
    await fixture.release('E2E_FLOW next-turn');
    await expect.poll(async () => (await fixture.state()).status).toBe('idle');
    expect((await fixture.state()).run_id).toBe(run);
    expect((await fixture.state()).messages.filter((m: any) => m.agent === 'User')).toHaveLength(2);
    expect((await fixture.control())['E2E_FLOW stopping'].calls).toBe(1);
  } catch (error) {
    console.error(JSON.stringify({ control: await fixture.control(), state: await fixture.state(),
      log: fixture.diagnostics(), visible: await page.locator('body').innerText() }));
    throw error;
  } finally { await fixture.close(); }
});

test('original backend missing lookup before a delayed POST keeps exactly one input', async ({ page }) => {
  const fixture = await originalBackend(page);
  let original: any;
  const receipts: any[] = [];
  try {
    await fixture.input.fill('E2E_FLOW late-post');
    await page.getByTestId('chat-send').click();
    await expect.poll(async () => (await fixture.control())['E2E_FLOW late-post']?.started).toBe(true);
    await page.route('**/api/yunbao/chat/steer', async route => {
      const data = route.request().postDataJSON();
      if (!original) { original = data; return route.abort(); }
      const response = await page.request.post(`${fixture.origin}/api/yunbao/chat/steer`, { data });
      receipts.push(await response.json());
      if (data.check_only) {
        // The failed client connection does not prove the original request
        // cannot later reach the server. Deliver it after the real lookup.
        const late = await page.request.post(`${fixture.origin}/api/yunbao/chat/steer`, { data: original });
        expect((await late.json()).status).toBe('accepted');
      }
      await route.fulfill({ response });
    });
    await fixture.input.fill('只接收一次的补充');
    await page.getByTestId('chat-steer').click();
    await expect(page.getByTestId('chat-steer')).toHaveText('核对补充');
    await page.getByTestId('chat-steer').click();
    await expect(page.getByText(/未找到原补充回执/u)).toBeVisible();
    await page.getByTestId('chat-steer').click();
    await expect(fixture.input).toHaveValue('');
    expect(receipts.map(r => r.status)).toEqual(['not_accepted', 'already_requested']);
    expect(receipts.every(r => r.client_message_id === original.client_message_id)).toBe(true);
    expect((await fixture.state()).pending_chat_queue).toHaveLength(1);
    await fixture.release('E2E_FLOW late-post');
    await expect.poll(async () => (await fixture.state()).status).toBe('idle');
    expect((await fixture.state()).messages.filter((m: any) => m.id === original.client_message_id)).toHaveLength(1);
  } finally { await fixture.close(); }
});

test('original backend does not consume a steered input whose file cannot be prepared', async ({ page }) => {
  const fixture = await originalBackend(page);
  try {
    await fixture.input.fill('E2E_FLOW missing-file');
    await page.getByTestId('chat-send').click();
    await expect.poll(async () => (await fixture.control())['E2E_FLOW missing-file']?.started).toBe(true);
    await fixture.input.fill('[file: __fixture_missing__.pdf]\n补充材料');
    const response = page.waitForResponse(r => r.url().endsWith('/api/yunbao/chat/steer'));
    await page.getByTestId('chat-steer').click();
    const receipt = await (await response).json();
    expect(receipt.status).toBe('accepted');
    await fixture.release('E2E_FLOW missing-file');
    await expect.poll(async () => (await fixture.state()).status).toBe('failed');
    const state = await fixture.state();
    expect(state.pending_chat_queue.map((item: any) => item.client_message_id)).toEqual([receipt.client_message_id]);
    expect(state.messages.filter((m: any) => m.id === receipt.client_message_id)).toHaveLength(0);
    expect((await fixture.control())['E2E_FLOW missing-file'].calls).toBe(1);
    await expect(page.locator(`[data-submitted-prompt="${receipt.client_message_id}"]`)).toHaveCount(1);
    await expect(page.locator('.g2-submitted-meta [role="status"]')).toHaveText('已提交 · 已暂停');
  } finally { await fixture.close(); }
});

async function workspaceFixture(page: Page, runs: any[] = [], options: { failHistory?: boolean; holdHistory?: boolean; holdRun?: string; shellReads?: Route[]; workspacePath?: string } = {}) {
  const workspaces = ['a', 'b'].map(id => ({ id, name: `Fixture ${id}`, workspace_path: options.workspacePath ?? `/fixture/${id}` }));
  const state = { active: 'a', failActivation: false, holdTree: true, trees: [] as Route[],
    reorder: null as Route | null, groupWrites: [] as unknown[], removed: [] as string[],
    groups: [{ id: 'g', name: 'Fixture group', collapsed: false, workspace_ids: ['a', 'b'] }],
    ...options, histories: [] as Route[], hydrations: [] as Route[] };
  await page.routeWebSocket('**', () => {});
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/preferences/language') return route.fulfill({json:{active_language:'zh'}});
    if (path === '/api/preferences') return route.fulfill({json:{onboarding_completed:true,active_language:'zh',active_theme_id:'light',expert_shortcut_ids:[]}});
    if (path === '/api/workspaces') return route.fulfill({json:{workspaces,active_id:state.active}});
    if (path === '/api/runs/history') {
      if (state.holdHistory) { state.histories.push(route); return; }
      if (state.failHistory) return route.fulfill({ status: 503, json: { detail: 'History unavailable' } });
      return route.fulfill({ json: { runs } });
    }
    if (runs.length && /^\/api\/runs\/[^/]+\/runtime$/u.test(path)) {
      return route.fulfill({ json: { run_id: path.split('/')[3], runtime: 'clutch', runtime_ref: null } });
    }
    if (runs.length && /^\/api\/runs\/[^/]+\/state$/u.test(path)) {
      const run_id = path.split('/')[3];
      if (state.holdRun === run_id) { state.hydrations.push(route); return; }
      return route.fulfill({ json: { run_id, state: { run_id, workflow_id: '', status: 'running',
        active_node_id: '', current_instruction: '', active_agent: '云宝助手', terminal_logs: [], changed_files: [],
        messages: [], chat_steer_available: true, assistant_stream: { turn_id: 'test-turn', blocks: [] },
        pending_chat_queue: [] } } });
    }
    if (path === '/api/shell-snapshots' && state.shellReads) { state.shellReads.push(route); return; }
    if (path === '/api/repository-groups') return route.fulfill({json:{groups:state.groups}});
    if (path === '/api/repository-groups/g') {
      const patch = route.request().postDataJSON(); state.groupWrites.push(patch);
      state.groups = [{...state.groups[0], ...patch}]; return route.fulfill({json:state.groups[0]});
    }
    if (path === '/api/workspaces/reorder') { state.reorder = route; return; }
    if (path === '/api/workspaces/b' && route.request().method() === 'DELETE') {
      state.removed.push('b'); workspaces.splice(workspaces.findIndex(item=>item.id==='b'),1);
      state.groups[0].workspace_ids = state.groups[0].workspace_ids.filter(id=>id!=='b');
      return route.fulfill({json:{ok:true}});
    }
    if (/^\/api\/workspaces\/[^/]+\/activate$/u.test(path)) {
      if (state.failActivation) return route.fulfill({status:503,json:{detail:'Activation unavailable'}});
      state.active = path.split('/')[3]; return route.fulfill({json:workspaces.find(item=>item.id===state.active)});
    }
    if (path === '/api/workspace/tree') {
      if (state.holdTree) { state.trees.push(route); return; }
      return route.fulfill({json:{nodes:[{name:`${state.active}-current.md`,path:`${state.active}-current.md`,type:'file'}]}});
    }
    if (path === '/api/workspace/git') return route.fulfill({json:{branch:null,branches:[],is_git_repo:false}});
    return route.abort();
  });
  await mountApp(page);
  await expect(page.getByTestId('workspace-row-a')).toBeVisible();
  // Workspace rows can precede the separate group read; drag tests need the
  // final drop owner, not a row being reparented during initial hydration.
  await expect(page.locator('[data-drop-group-id="g"]').getByTestId('workspace-row-b')).toBeVisible();
  return {state, workspaces};
}

const startupKey = 'yunbao.startup-selection';

test('choosing an agent and removing a workflow keep the same draft and all navigation in one window', async ({page}) => {
  const writes: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path.startsWith('/api/runs/')) writes.push(path);
  });
  await workspaceFixture(page);
  await page.route('**/api/agents', route => route.fulfill({ json: { agents: [
    { id: 'clutch-agent', name: '云宝助手', agentType: 'clutch', builtin: true },
    { id: 'editor', name: '编辑助手', agentType: 'clutch', builtin: false },
  ] } }));
  const workflow = {
    id: 'review', name: '校对材料', version: 3,
    nodes: [
      { id: 'read', type: 'agent_task', data: { label: '校对', agent: 'clutch-agent', instruction: '校对原稿' } },
      { id: 'end', type: 'end', data: { label: '确认' } },
    ],
    edges: [{ id: 's', source: 'start', target: 'read' }, { id: 'e', source: 'read', target: 'end' }],
  };
  await page.route('**/api/workflows/templates', route => route.fulfill({ json: { workflow_ids: [] } }));
  await page.route('**/api/workflows/validate', route => route.fulfill({ json: { valid: true } }));
  await page.route('**/api/workflows/user/review', route => route.fulfill({ json: { workflow } }));
  await page.route('**/api/workflows/user', route => route.fulfill({ json: route.request().method() === 'POST'
    ? { status: 'saved' } : { workflow_ids: [workflow.id] } }));
  const input = page.getByTestId('chat-input');
  const workflowNav = page.getByTestId('nav-workflows');
  const nav = page.locator('.yunbao-g2-sidebar-primary-nav [data-testid^="nav-"]');
  const destinations = await nav.evaluateAll(elements => elements.map(el => el.getAttribute('data-testid')));
  expect(destinations).toHaveLength(8);
  const draft = '/check  保留正文\n#材料';
  const prompt = await input.getAttribute('placeholder');
  expect(prompt).toBeTruthy();
  await input.fill(draft);
  await expect(workflowNav).toBeVisible();
  await page.getByTestId('nav-agents').click();
  await page.locator('.g2-agent-row__main').filter({ hasText: '云宝助手' }).press('Enter');
  await page.keyboard.press('Escape');
  await expect(input).toHaveValue(draft);
  await expect(workflowNav).toBeVisible();
  await expect(input).toHaveAttribute('placeholder', prompt!);
  await workflowNav.click();
  await page.getByTestId('workflow-use-in-chat').click();
  const chip = page.locator('.g2-composer-workflow-chip');
  await expect(chip).toContainText(workflow.name);
  await expect(input).toHaveValue(draft);
  await chip.getByRole('button').click();
  await expect(chip).toHaveCount(0);
  await expect(input).toHaveValue(draft);
  await expect(input).toHaveAttribute('placeholder', prompt!);
  await expect(workflowNav).toBeVisible();
  expect(await nav.evaluateAll(elements => elements.map(el => el.getAttribute('data-testid')))).toEqual(destinations);
  await workflowNav.click();
  await page.getByTestId('workflow-use-in-chat').click();
  await expect(chip).toContainText(workflow.name);
  await page.getByTestId('nav-agents').click();
  const editor = page.locator('.g2-agent-row__main').filter({ hasText: '编辑助手' });
  await editor.click();
  await expect(editor).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(chip).toHaveCount(0);
  await expect(input).toHaveValue(draft);
  await page.getByTestId('nav-agents').click();
  await expect(editor).toHaveAttribute('aria-pressed', 'true');
  expect(writes).toEqual([]);
});

test('ordinary conversation overview follows the actual task without empty workflow fields', async ({page}) => {
  await page.setViewportSize({width:1400,height:900});
  await workspaceFixture(page);
  await page.getByTestId('header-panel-trigger').click();
  await page.getByRole('button', { name: '新建标签页', exact: true }).click();
  await page.getByRole('menuitem', { name: '概览', exact: true }).click();
  const overview = page.locator('.g2-workspace-panel__overview');
  await expect(overview).toBeVisible();
  await expect(overview).not.toContainText('暂无运行中的工作流');
  await expect(overview).toContainText('会话状态');
});

test('ordinary search contains long titles paths and metadata and opens the original session', async ({page}) => {
  const title='长标题布局验收：'+ '检查完整消息与工具回执'.repeat(24);
  await workspaceFixture(page,[{run_id:'long-search',title,workspace_id:'a',workspace_name:'合成工作区'.repeat(30),
    last_prompt:'保留完整查询摘要'.repeat(30),status:'idle',started_at:'2026-10-26T01:00:00Z'}],
    {workspacePath:'/synthetic/'+ 'long-directory/'.repeat(35)});
  await page.getByRole('button',{name:'搜索对话',exact:true}).click();
  const list=page.locator('.g2-sidebar-search__list');
  await expect(list.locator('.g2-sidebar-search__title')).toHaveText(title);
  await page.evaluate(()=>document.fonts.ready);
  // Below the desktop breakpoint App replaces Sidebar with its mobile shell.
  for(const font of [14,18])for(const width of [1280,1000,800]){
    await page.evaluate(size=>document.documentElement.style.setProperty('--ui-font-size',`${size}px`),font);
    await page.setViewportSize({width,height:800});
    await expect(list).toBeVisible();
    await page.evaluate(async () => {
      await Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {})));
    });
    const geometry=await list.evaluate(el=>({scroll:el.scrollWidth,width:el.clientWidth,
      rows:[...el.querySelectorAll<HTMLElement>('.g2-sidebar-search__row')].map(row=>{
        const box=row.getBoundingClientRect();
        return [...row.querySelectorAll<HTMLElement>('.g2-sidebar-search__line-primary,.g2-sidebar-search__line-secondary,.g2-sidebar-search__title,.g2-sidebar-search__time,.g2-sidebar-search__workspace-path,.g2-sidebar-search__folder')]
          .map(item=>({left:item.getBoundingClientRect().left-box.left,right:item.getBoundingClientRect().right-box.right,width:item.getBoundingClientRect().width}));
      })}));
    expect(geometry.scroll,`search ${font}px at ${width}`).toBeLessThanOrEqual(geometry.width);
    for(const row of geometry.rows)for(const item of row){expect(item.left).toBeGreaterThanOrEqual(0);expect(item.right).toBeLessThanOrEqual(1);expect(item.width).toBeGreaterThan(0);}
  }
  await page.screenshot({path:test.info().outputPath('ordinary-search-long-title.png'),fullPage:true});
  const query=page.locator('.g2-sidebar-search input');
  await query.fill('长标题布局验收');
  await expect(list.getByRole('option')).toHaveCount(1);
  await query.press('Enter');
  await expect(list).toHaveCount(0);
  await expect.poll(()=>visibleRun(page)).toBe('long-search');
});

test('message cwd uses enabled execution worktree, not its parent project', async ({page}) => {
  await workspaceFixture(page, [{run_id:'isolated',title:'Isolated files',workspace_id:'a',status:'idle'}]);
  await page.route(url => url.pathname === '/api/runs/isolated/state', route => route.fulfill({json:{state:{
    run_id:'isolated',status:'idle',workflow_id:'',terminal_logs:[],changed_files:[],
    worktree_isolation:{id:'isolated-tree',path:'/fixture/a/.worktrees/task',enabled:true,branch:'fixture'},
    messages:[{id:'question',agent:'User',text:'Read file'}, {id:'answer',agent:'Assistant',text:'[Source](src/main.ts)'}],
  }}}));
  let requested: URL | undefined;
  await page.route('**/api/workspace/file/resolve?*', route => {
    requested = new URL(route.request().url());
    return route.fulfill({json:{ok:false,reason:'not_found'}});
  });
  await page.getByText('Isolated files', {exact:true}).click();
  const source = page.getByRole('button', {name:'Source',exact:true});
  await expect(source).toHaveAttribute('title', /\/fixture\/a\/\.worktrees\/task\/src\/main.ts/);
  await source.click();
  await expect.poll(()=>requested?.searchParams.get('path')).toBe('/fixture/a/.worktrees/task/src/main.ts');
  expect(requested!.searchParams.get('run_id')).toBe('isolated');
  expect(requested!.searchParams.get('exact_only')).toBe('true');
});

for (const motion of ['reduce','no-preference'] as const) test(`outline navigation during stream hydration keeps the selected user question visible (${motion})`, async ({page}) => {
  await page.setViewportSize({width:1760,height:800});
  await page.emulateMedia({reducedMotion:motion});
  const run_id = 'rail-live';
  await workspaceFixture(page, [{run_id,title:'Live outline',workspace_id:'a',status:'running'}]);
  const messages = Array.from({length:16}, (_,i) => ({id:`rail-${i}`,agent:i%2?'Assistant':'User',
    text:i%2 ? Array.from({length:20},(_,n)=>`Details ${i}.${n}`).join('\n\n') : `Question ${i}`}));
  const streamText=(last_seq:number)=>({turn_id:'latest',last_seq,blocks:[
    {block_id:'a',kind:'answer',text:'Updates '+last_seq+'\n\nMore data'.repeat(last_seq),sealed:false}]});
  const state={run_id,status:'running',messages,terminal_logs:[],changed_files:[],assistant_stream:streamText(1)};
  let stream:any;
  await page.route(url=>url.pathname==='/api/runs/rail-live/state', route=>route.fulfill({json:{run_id,state}}));
  await page.routeWebSocket('**/ws/runs/rail-live*', socket=>{stream=socket;socket.onMessage(()=>{});});
  await page.getByText('Live outline',{exact:true}).click();
  await expect(page.locator('[data-streaming-markdown]')).toContainText('Updates 1');
  await expect.poll(()=>Boolean(stream)).toBe(true);
  const target=page.locator('[data-message-anchor="rail-12"]');
  await expect(target).not.toBeInViewport();
  await page.getByRole('button',{name:'跳到用户消息：Question 12',exact:true}).click();
  for(let i=2;i<=5;i++){
    stream.send(JSON.stringify({event:'state_patch',data:{run_id,patch:{assistant_stream:streamText(i)}}}));
    await expect(page.locator('[data-streaming-markdown]')).toContainText('Updates '+i);
  }
  await expect(target).toBeInViewport({timeout:2000});
  const pane = page.locator('.g2-chat-feed-scroll');
  await pane.evaluate(element=>{
    const scroll=element.scrollTo.bind(element);
    element.scrollTo=((options:ScrollToOptions)=>{
      if (options.behavior==='smooth') (window as any).unexpectedScrollAnimation=true;
      scroll(options);
    }) as typeof element.scrollTo;
  });
  await page.getByTestId('chat-downstream-cue').click();
  stream.send(JSON.stringify({event:'state_patch',data:{run_id,patch:{assistant_stream:streamText(6)}}}));
  await expect(page.locator('[data-streaming-markdown]')).toContainText('Updates 6');
  await expect(page.locator('[data-streaming-markdown]')).toBeInViewport();
  await page.keyboard.press('ControlOrMeta+f');
  await page.locator('.tsearch-input').fill('Question 2');
  await expect(page.locator('[data-message-anchor="rail-2"]')).toBeInViewport();
  await page.getByRole('button',{name:'跳到用户消息：Question 12',exact:true}).click();
  await expect(target).toBeInViewport();
  // A queued search correction used to undo the user's next navigation at 480 ms.
  await page.waitForTimeout(540);
  expect(await target.evaluate(node=>node.getBoundingClientRect().top)).toBeGreaterThan(0);
  await expect(target).toBeInViewport({timeout:300});
  if(motion==='reduce') expect(await page.evaluate(()=>Boolean((window as any).unexpectedScrollAnimation))).toBe(false);
});

for (const historyCount of [20, 100, 500, 1000]) test(`App streaming preserves historical Markdown and responsive draft with ${historyCount} messages`, async ({page}, info) => {
  await workspaceFixture(page, [{run_id:'stream-fixture',title:'Stream fixture',workspace_id:'a',status:'running'}]);
  const messages = Array.from({length:historyCount}, (_, i) => ({id:`history-${i}`,agent:i%2?'Assistant':'User',
    text:i%2?Array.from({length:30},(_,j)=>`Paragraph ${i}-${j} **original** [file](src/example.md)`).join('\n\n'):`Question ${i}`}));
  let state: any = {run_id:'stream-fixture',workflow_id:'',status:'running',messages,terminal_logs:[],changed_files:[],
    active_agent:'云宝助手',chat_steer_available:true,pending_chat_queue:[],
    assistant_stream:{turn_id:'live-fixture',last_seq:1,blocks:[{block_id:'live-answer',kind:'answer',text:'Live 0',sealed:false}]}};
  let stream: any;
  await page.route(url => url.pathname === '/api/runs/stream-fixture/state', route => route.fulfill({json:{run_id:state.run_id,state}}));
  await page.routeWebSocket('**/ws/runs/stream-fixture*', socket => { stream=socket; socket.onMessage(()=>{}); });
  await page.getByText('Stream fixture',{exact:true}).click();
  const feed=page.locator('.g2-chat-feed-host');
  await expect(feed.locator('[data-streaming-markdown]')).toContainText('Live 0');
  await expect.poll(()=>Boolean(stream)).toBe(true);
  await page.evaluate(()=>document.fonts.ready);
  const historyBody = await feed.locator('[data-message-anchor="history-1"] [data-message-content]').elementHandle();
  await feed.locator('[data-message-anchor="history-1"] .a-cpbtn svg').evaluate(node=>{
    (window as any).historicalIconPath = node.firstElementChild;
  });
  expect(historyBody).not.toBeNull();
  await historyBody!.evaluate(node => {
    (window as any).historicalMutations = [];
    (window as any).historyObserver = new MutationObserver(records => (window as any).historicalMutations.push(...records.map(record => record.type)));
    (window as any).historyObserver.observe(node, {childList:true,subtree:true,characterData:true});
  });
  const sendFrame=(i:number, growBody=true) => {
    const tools=i>=21?[{id:'live-tool',tool:'Bash',kind:'bash',title:'Bash',status:'running',
      arguments:{command:'printf synthetic'},detail:`{}\n── result ──\nSynthetic output ${i}`}]:[];
    state={...state,pending_tool_steps:tools,assistant_stream:{...state.assistant_stream,last_seq:i+1,blocks:[
      {block_id:'live-answer',kind:'answer',text:!growBody?state.assistant_stream.blocks[0].text:i<21?`Live ${i}`:'Live stream\n\n'+Array.from({length:i-20},(_,n)=>`Stream segment ${n}: continued **synthetic** text.`).join('\n\n'),sealed:false},
      ...(tools.length?[{block_id:'live-tool-block',kind:'tool',tool_step_id:'live-tool',sealed:false}]:[]),
    ]}};
    stream.send(JSON.stringify({event:'state_patch',data:{run_id:state.run_id,patch:{assistant_stream:state.assistant_stream,pending_tool_steps:tools}}}));
  };
  const append=async (i:number) => {
    sendFrame(i);
    await expect(feed.locator('[data-streaming-markdown]')).toContainText(i<21?`Live ${i}`:`Stream segment ${i-21}`);
  };
  const cdp=info.project.name==='visual-browser'?await page.context().newCDPSession(page):null;
  // Precise call coverage disables V8 optimization. Keep that structural check
  // at 20/100; the larger interaction samples must run without instrumentation.
  const countRenderCalls = cdp && historyCount <= 100;
  if(countRenderCalls){await cdp.send('Profiler.enable');await cdp.send('Profiler.startPreciseCoverage',{callCount:true,detailed:true});}
  const profileStream = cdp && process.env.YUNBAO_PROFILE_STREAM === '1';
  for(let i=1;i<=20;i++)await append(i);
  expect(await page.evaluate(()=>(window as any).historicalIconPath.isConnected), 'streaming must retain the unchanged historical icon geometry').toBe(true);
  if(countRenderCalls){
    const coverage=(await cdp.send('Profiler.takePreciseCoverage')).result.flatMap(s=>s.functions);
    const calls=coverage
      .filter(f=>f.functionName==='renderChatMarkdown').reduce((sum,f)=>sum+f.ranges[0].count,0);
    expect(calls, 'StrictMode evaluates the changed body twice; history must not reparse').toBe(40);
    const previews=coverage.filter(f=>f.functionName==='cleanChatRailPreview').reduce((sum,f)=>sum+f.ranges[0].count,0);
    expect(previews, 'unchanged user outline must not reparse for new assistant tokens').toBe(0);
    const scopes=coverage.filter(f=>f.functionName==='MessagePathScope').reduce((sum,f)=>sum+f.ranges[0].count,0);
    expect(scopes, 'only the active turn and the sealing boundary can update on each delta').toBeLessThanOrEqual(80);
    await cdp.send('Profiler.stopPreciseCoverage');
  }
  // Measure handler-to-next-rAF, not OS input latency or INP, without coverage.
  if(cdp) await cdp.send('Performance.enable');
  const beforeMetrics = cdp ? (await cdp.send('Performance.getMetrics')).metrics : [];
  await page.evaluate(async()=>{
    const {clutchStore}=await import('/src/services/clutchState.ts');
    const currentSequence=()=>clutchStore.getSnapshot().assistant_stream?.last_seq??0;
    (window as any).inputFrames=[];
    (window as any).inputSequences=[];
    (window as any).toolClickFrames=[];
    (window as any).inputLongTasks=[];
    (window as any).longTaskSupported=PerformanceObserver.supportedEntryTypes.includes('longtask');
    if((window as any).longTaskSupported) {
      (window as any).inputObserver=new PerformanceObserver(list=>{
        (window as any).inputLongTasks.push(...list.getEntries().map(e=>({start:e.startTime,duration:e.duration})));
      });
      (window as any).inputObserver.observe({type:'longtask'});
    }
    document.querySelector('textarea.yunbao-composer-input')!.addEventListener('input',()=>{
      (window as any).inputSequences.push(currentSequence());
      const start=performance.now();requestAnimationFrame(()=>(window as any).inputFrames.push(performance.now()-start));
    });
    document.addEventListener('click',event=>{
      const button=(event.target as Element).closest('.tl-car');
      if(!button)return;
      (window as any).toolClickSequence=currentSequence();
      const start=performance.now();
      const expanded=()=>{
        const body=button.closest('.tool-line')?.querySelector('.tl-body');
        if(button.getAttribute('aria-expanded')==='true' && body && body.getBoundingClientRect().height>0){
          (window as any).toolClickFrames.push(performance.now()-start);
        } else if(performance.now()-start<1000) requestAnimationFrame(expanded);
      };
      requestAnimationFrame(expanded);
    },{capture:true});
  });
  const input=page.locator('textarea.yunbao-composer-input');
  await append(21);
  // Focus before producing frames: locator actionability must not postpone typing
  // until a growing document stops moving. The actual keyboard still runs live.
  await input.focus();
  if(profileStream){await cdp.send('Profiler.enable');await cdp.send('Profiler.start');}
  const interactions=input.pressSequentially('a'.repeat(10),{delay:25});
  const streaming=(async()=>{
    for(let i=22;i<=50;i++){
      await new Promise(resolve=>setTimeout(resolve,25));
      sendFrame(i);
    }
  })();
  const concurrent=await Promise.allSettled([streaming,interactions]);
  for(const result of concurrent)if(result.status==='rejected')throw result.reason;
  if(profileStream) await info.attach('stream-cpu-profile',{contentType:'application/json',body:JSON.stringify((await cdp.send('Profiler.stop')).profile)});
  await expect(feed.locator('[data-streaming-markdown]')).toContainText('Stream segment 29');
  await expect(input).toHaveValue('a'.repeat(10));
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
  const samples=await page.evaluate(()=>(window as any).inputFrames as number[]);
  await info.attach('input-frame-samples',{contentType:'application/json',body:JSON.stringify({historyCount,samples})});
  expect(samples.length).toBe(10);
  expect(Math.max(...samples)).toBeLessThan(250);
  const overlap=await page.evaluate(()=>({inputs:(window as any).inputSequences as number[],click:(window as any).toolClickSequence as number}));
  expect(Math.max(...overlap.inputs)).toBeGreaterThan(Math.min(...overlap.inputs));
  // Separately exercise the tool while its original WS output continues. Keeping
  // the answer fixed avoids measuring Playwright's moving-target wait as UI lag.
  // Jump as a reader would. A synthetic scrollIntoView lacks a wheel/key
  // gesture, so an active reading-position restore can legitimately undo it.
  await feed.locator('.g2-chat-feed-scroll').press('End');
  await expect(feed.locator('.tl-car')).toBeInViewport();
  sendFrame(51,false);
  await expect.poll(()=>page.evaluate(async()=>{
    const {clutchStore}=await import('/src/services/clutchState.ts');
    return clutchStore.getSnapshot().assistant_stream?.last_seq;
  })).toBe(52);
  await feed.locator('.tl-car').click({trial:true});
  const point = await feed.locator('.tl-car').evaluate(button => {
    const rect = button.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    const hit = document.elementFromPoint(x, y);
    if (!button.contains(hit)) throw new Error(`Tool target is covered at ${x},${y} by ${hit?.tagName}.${hit?.className}`);
    return {x, y};
  });
  // The target was checked above. Use a real pointer event without a second
  // locator stability/ARIA scan while measuring the live input path.
  const click=page.mouse.click(point.x, point.y);
  const toolStreaming=(async()=>{
    for(let i=52;i<=70;i++){
      await new Promise(resolve=>setTimeout(resolve,25));
      sendFrame(i,false);
    }
  })();
  const toolConcurrent=await Promise.allSettled([toolStreaming,click]);
  for(const result of toolConcurrent)if(result.status==='rejected')throw result.reason;
  await expect(feed.locator('.tl-car')).toHaveAttribute('aria-expanded','true');
  overlap.click=await page.evaluate(()=>(window as any).toolClickSequence as number);
  expect(overlap.click).toBeGreaterThanOrEqual(52);
  expect(overlap.click).toBeLessThan(71);
  const toolClickFrames=await page.evaluate(()=>(window as any).toolClickFrames as number[]);
  expect(toolClickFrames).toHaveLength(1);
  expect(toolClickFrames[0]).toBeLessThan(250);
  await expect(feed.locator('.tl-body')).toContainText('Synthetic output 70');
  const {longTasks,longTaskSupported}=await page.evaluate(()=>{
    (window as any).inputLongTasks.push(...((window as any).inputObserver?.takeRecords()??[]).map((e:PerformanceEntry)=>({start:e.startTime,duration:e.duration})));
    (window as any).inputObserver?.disconnect();
    return {longTasks:(window as any).inputLongTasks,longTaskSupported:(window as any).longTaskSupported};
  });
  const afterMetrics = cdp ? (await cdp.send('Performance.getMetrics')).metrics : [];
  const rendering = Object.fromEntries(afterMetrics.filter(m=>['LayoutCount','LayoutDuration','RecalcStyleCount','RecalcStyleDuration','TaskDuration'].includes(m.name))
    .map(m=>[m.name,m.value-(beforeMetrics.find(b=>b.name===m.name)?.value??0)]));
  const resources = Object.fromEntries(afterMetrics.filter(m=>['JSHeapUsedSize','Nodes','Documents','JSEventListeners'].includes(m.name))
    .map(m=>[m.name,{before:beforeMetrics.find(b=>b.name===m.name)?.value,after:m.value}]));
  if(cdp) await cdp.send('Performance.disable');
  await info.attach('stream-input-frames',{contentType:'application/json',body:JSON.stringify({historyCount,
    measurement:'input handler to next rAF; click handler to first expanded body frame; neither includes OS event queue or completed paint',
    samples,toolClickFrames,overlap,coverage:false,longTaskSupported,longTasks,rendering,resources})});
  let acknowledge!:()=>void;
  const held=new Promise<void>(resolve=>{acknowledge=resolve;});
  const inputs:any[]=[];
  await page.route('**/api/yunbao/chat/steer',async route=>{
    const request=route.request().postDataJSON();inputs.push(request);await held;
    return route.fulfill({json:{status:'accepted',run_id:state.run_id,client_message_id:request.client_message_id}});
  });
  await page.getByTestId('chat-steer').click();
  await expect.poll(()=>inputs.length).toBe(1);
  await input.fill('newer unsent draft');
  acknowledge();
  await append(71);
  await expect(input).toHaveValue('newer unsent draft');
  expect(await historyBody!.evaluate(node => node === document.querySelector('[data-message-anchor="history-1"] [data-message-content]'))).toBe(true);
  expect(await page.evaluate(() => {
    (window as any).historicalMutations.push(...(window as any).historyObserver.takeRecords().map((record:MutationRecord) => record.type));
    (window as any).historyObserver.disconnect();
    return (window as any).historicalMutations;
  })).toEqual([]);
  expect(inputs[0].text).toBe('a'.repeat(10));
  expect(inputs[0].client_message_id).toBeTruthy();
  expect(inputs).toHaveLength(1);
  if (historyCount === 20) {
    const updated = messages.map((message, index) => index > 1 ? message : {
      ...message, text: message.text.replace('Question', 'Revision').replace('original', 'amended!'),
    });
    stream.send(JSON.stringify({event:'state_patch', data:{run_id:state.run_id, patch:{messages:updated}}}));
    await expect(feed.locator('[data-message-anchor="history-1"]')).toContainText('amended!');
    await expect(feed.locator('[data-message-anchor="history-0"]')).toContainText('Revision 0');
    await expect(feed.locator('.chat-message-rail__label').first()).toHaveText('Revision 0');
    await expect(input).toHaveValue('newer unsent draft');
  }
});

const startupRuns = ['a', 'b'].map(id => ({ run_id: `saved-${id}`, title: `Saved ${id}`, workspace_id: 'a', status: 'idle', workflow_id: '' }));
async function visibleRun(page: Page) {
  return page.evaluate(async () => (await import('/src/services/clutchState.ts')).clutchStore.getSnapshot().run_id);
}

test('task materials and original execution ordinals share the opened history window', async ({ page }) => {
  await workspaceFixture(page, startupRuns);
  const messages = Array.from({ length: 30 }, (_, i) => ({
    id: `m${i}`, agent: i % 2 ? 'Assistant' : 'User', text: `History message ${i}`,
    ...(i % 2 ? { turnId: `m${i - 1}` } : {}),
  }));
  await page.route(/\/api\/runs\/saved-a\/state(?:\?.*)?$/u, route => route.fulfill({ json: {
    run_id: 'saved-a', state: { run_id: 'saved-a', workflow_id: '', status: 'idle', messages: messages.slice(22),
      message_page: { start: 22, executions: { count: 15, ordinals: { m22: 12, m24: 13, m26: 14, m28: 15 } } } },
  } }));
  await page.route('**/api/runs/saved-a/messages?*', route => route.fulfill({
    json: { run_id: 'saved-a', before: 'm22', message_page: null, messages: messages.slice(0, 22) },
  }));
  await page.getByText('Saved a', { exact: true }).click();
  await page.getByRole('button', { name: /^打开任务记录/ }).click();
  await page.getByRole('tab', { name: '脉络', exact: true }).click();
  await expect(page.locator('.task-execution-round-meta').filter({ hasText: '第 15 轮' }).first()).toBeVisible();
  await page.getByRole('button', { name: '会话材料', exact: true }).click();
  const materials = page.locator('[data-surface-contract="context-panel"]');
  await expect(materials).toContainText('已载入的消息 · 8');
  await expect(materials).toContainText('更早 22 条');
  await page.getByTestId('classic-read-earlier').click();
  await expect(materials).toContainText('已载入的消息 · 30');
  await expect(materials).not.toContainText('更早 22 条');
  await page.getByRole('tab', { name: '脉络', exact: true }).click();
  await expect(page.locator('.task-execution-round-meta').filter({ hasText: '第 15 轮' }).first()).toBeVisible();
});

test('search labels the loaded window and finds the original earlier message after paging', async ({ page }) => {
  await workspaceFixture(page, startupRuns);
  await page.route(/\/api\/runs\/saved-a\/state(?:\?.*)?$/u, route => {
    expect(new URL(route.request().url()).searchParams.get('message_page')).toBe('1');
    return route.fulfill({ json: { run_id: 'saved-a', state: {
      run_id: 'saved-a', workflow_id: '', status: 'idle', terminal_logs: [], changed_files: [],
      message_page: { start: 1 }, messages: [{ id: 'latest', agent: 'User', text: 'Latest loaded exchange' }],
    } } });
  });
  await page.route('**/api/runs/saved-a/messages?*', route => {
    expect(new URL(route.request().url()).searchParams.get('before')).toBe('latest');
    return route.fulfill({ json: {
      run_id: 'saved-a', before: 'latest', message_page: null,
      messages: [{ id: 'earlier', agent: 'User', text: 'Original earlier content' }],
    } });
  });
  await page.getByText('Saved a', { exact: true }).click();
  await expect(page.getByTestId('classic-read-earlier')).toBeVisible();
  const composer = page.locator('textarea.yunbao-composer-input');
  await composer.fill('Preserved draft');
  await page.keyboard.press('ControlOrMeta+f');
  await page.locator('.tsearch-input').fill('Original earlier content');
  await expect(page.getByText('已加载的消息中无结果', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '搜索更早消息' }).click();
  await expect(page.locator('[data-message-anchor="earlier"]')).toContainText('Original earlier content');
  await expect(page.locator('.tsearch-count')).toHaveText('1/1');
  await expect(page.getByTestId('classic-read-earlier')).toHaveCount(0);
  await expect(composer).toHaveValue('Preserved draft');
});

test('App reading state survives actual session switches without changing drafts or sending', async ({page}) => {
  await workspaceFixture(page, startupRuns);
  const writes: string[] = [];
  await page.route('**/api/yunbao/chat/**', route => { writes.push(route.request().url()); return route.abort(); });
  await page.route(url => /^\/api\/runs\/saved-[^/]+\/state$/u.test(url.pathname), route => {
    const run_id = new URL(route.request().url()).pathname.split('/')[3];
    return route.fulfill({json:{run_id,state:{run_id,workflow_id:'',status:'idle',terminal_logs:[],changed_files:[],
      messages:[{id:'question',agent:'User',text:'Reading fixture'}, {id:'answer',agent:'云宝助手',text:'Final',
        contentBlocks:[{id:'body',kind:'text',text:'```js\nconst reading = true;\n```'},
          {id:'thinking',kind:'thinking',text:'Synthetic thinking'}, {id:'final',kind:'text',text:'Final'}]}],
    }}});
  });
  const input=page.locator('textarea.yunbao-composer-input');
  await page.getByText('Saved a',{exact:true}).click();
  await expect(page.getByText('Final',{exact:true})).toBeVisible();
  await page.locator('.tf-head').click();
  await page.getByRole('button',{name:'开启自动换行',exact:true}).click();
  await input.fill('reading draft A');
  await page.getByText('Saved b',{exact:true}).click();
  await expect.poll(()=>visibleRun(page)).toBe('saved-b');
  await expect(input).toHaveValue('');
  await expect(page.locator('.tf-head')).toHaveAttribute('aria-expanded','false');
  await page.locator('.tf-head').click();
  await expect(page.getByRole('button',{name:'开启自动换行',exact:true})).toHaveAttribute('aria-pressed','false');
  await page.getByText('Saved a',{exact:true}).click();
  await expect.poll(()=>visibleRun(page)).toBe('saved-a');
  await expect(input).toHaveValue('reading draft A');
  await expect(page.locator('.tf-head')).toHaveAttribute('aria-expanded','true');
  await expect(page.getByRole('button',{name:'关闭自动换行',exact:true})).toHaveAttribute('aria-pressed','true');
  expect(writes).toEqual([]);
});

test('cold startup restores the same session draft without copying it to another session', async ({ page, context }) => {
  await workspaceFixture(page, startupRuns);
  await page.getByText('Saved a', { exact: true }).click();
  await expect.poll(() => visibleRun(page)).toBe('saved-a');
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null'), startupKey)).toEqual({ kind: 'session', runId: 'saved-a' });
  await page.locator('textarea.yunbao-composer-input').fill('unsent local draft');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yunbao.composer-draft.saved-a') || 'null')?.inputValue)).toBe('unsent local draft');
  const savedPreferences = (target: Page) => target.evaluate(() => Object.keys(localStorage)
    .filter(key => key.startsWith('clutch_session_')).sort());
  const before = await savedPreferences(page);
  const cold = await context.newPage();
  await workspaceFixture(cold, startupRuns);
  await expect.poll(() => visibleRun(cold), { timeout: 5000 }).toBe('saved-a');
  await expect(cold.locator('textarea.yunbao-composer-input')).toHaveValue('unsent local draft');
  expect(await savedPreferences(cold)).toEqual(before);
  await cold.getByText('Saved b', { exact: true }).click();
  await expect.poll(() => visibleRun(cold)).toBe('saved-b');
  await expect(cold.locator('textarea.yunbao-composer-input')).toHaveValue('');
  await cold.getByText('Saved a', { exact: true }).click();
  await expect.poll(() => visibleRun(cold)).toBe('saved-a');
  await expect(cold.locator('textarea.yunbao-composer-input')).toHaveValue('unsent local draft');
  await expect(page.locator('textarea.yunbao-composer-input')).toHaveValue('unsent local draft');
  await cold.close();
});

test('cold startup keeps explicit new, deleted and archived choices out of old conversations', async ({ page, context }) => {
  await workspaceFixture(page, startupRuns);
  await page.getByText('Saved a', { exact: true }).click();
  await expect.poll(() => visibleRun(page)).toBe('saved-a');
  await page.getByTestId('nav-new-chat').click();
  const newRunId = await visibleRun(page);
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null'), startupKey)).toEqual({ kind: 'new', runId: newRunId });
  await page.locator('textarea.yunbao-composer-input').fill('new task draft');
  await expect.poll(() => page.evaluate(id => JSON.parse(localStorage.getItem('yunbao.composer-draft.' + encodeURIComponent(id)) || 'null')?.inputValue, newRunId)).toBe('new task draft');
  for (const mode of ['new', 'deleted', 'archived']) {
    await page.evaluate(({ key, mode, newRunId }) => localStorage.setItem(key, JSON.stringify(mode === 'new' ? { kind: 'new', runId: newRunId } : { kind: 'session', runId: 'saved-a' })), { key: startupKey, mode, newRunId });
    const cold = await context.newPage();
    await workspaceFixture(cold, mode === 'deleted' ? [] : startupRuns.map(run => ({ ...run, archived: mode === 'archived' })));
    await expect.poll(() => cold.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null'), startupKey)).toEqual(mode === 'new' ? { kind: 'new', runId: newRunId } : { kind: 'new' });
    expect(await visibleRun(cold)).not.toBe('saved-a');
    await expect(cold.locator('textarea.yunbao-composer-input')).toHaveValue(mode === 'new' ? 'new task draft' : '');
    await cold.close();
  }
});

test('startup history failure preserves the saved choice and exposes retry', async ({ page }) => {
  await page.addInitScript(key => localStorage.setItem(key, JSON.stringify({ kind: 'session', runId: 'saved-a' })), startupKey);
  const fixture = await workspaceFixture(page, startupRuns, { failHistory: true });
  await expect(page.getByTestId('startup-selection-error')).toBeVisible({ timeout: 5000 });
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), startupKey)).toEqual({ kind: 'session', runId: 'saved-a' });
  fixture.state.failHistory = false;
  await page.getByRole('button', { name: '重试恢复会话' }).click();
  await expect.poll(() => visibleRun(page)).toBe('saved-a');
});

for (const action of ['type', 'new', 'navigate'] as const) {
  test(`late startup history cannot override newer ${action}`, async ({ page }) => {
    await page.addInitScript(key => localStorage.setItem(key, JSON.stringify({ kind: 'session', runId: 'saved-a' })), startupKey);
    const fixture = await workspaceFixture(page, startupRuns, { holdHistory: true });
    await expect(page.getByText('正在恢复上次会话…')).toBeVisible();
    await expect(page.getByText('此项目下暂无会话')).toHaveCount(0);
    await expect(page.locator('textarea.yunbao-composer-input')).toHaveCount(0);
    if (action === 'type') {
      await page.getByTestId('nav-new-chat').click();
      await page.locator('textarea.yunbao-composer-input').fill('keep this draft');
    }
    const before = await visibleRun(page);
    if (action === 'new') await page.getByTestId('nav-new-chat').click();
    if (action === 'navigate') await page.getByRole('button', { name: 'AI 智能体', exact: true }).click();
    fixture.state.holdHistory = false;
    for (const route of fixture.state.histories) await route.fulfill({ json: { runs: startupRuns } }).catch(() => {});
    await expect(page.getByText('Saved a', { exact: true }).first()).toBeVisible();
    expect(await visibleRun(page)).not.toBe('saved-a');
    if (action === 'type') {
      expect(await visibleRun(page)).toBe(before);
      await expect(page.locator('textarea.yunbao-composer-input')).toHaveValue('keep this draft');
    }
  });
}

test('selecting the same session during startup retains its pending restore and task records entry', async ({ page }) => {
  await page.addInitScript(key => localStorage.setItem(key, JSON.stringify({ kind: 'session', runId: 'saved-a' })), startupKey);
  const fixture = await workspaceFixture(page, startupRuns, { holdRun: 'saved-a' });
  await expect.poll(() => fixture.state.hydrations.length).toBe(1);
  await page.getByText('Saved a', { exact: true }).click();
  fixture.state.holdRun = undefined;
  await fixture.state.hydrations[0].fulfill({ json: { run_id: 'saved-a', state: {
    run_id: 'saved-a', workflow_id: '', status: 'idle', terminal_logs: [], changed_files: [],
    messages: [{ id: 'restored-message', agent: 'Assistant', text: '原任务的历史仍可阅读。' }],
  } } });
  await expect.poll(() => visibleRun(page)).toBe('saved-a');
  await expect(page.getByText('原任务的历史仍可阅读。', { exact: true })).toBeVisible();
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id', 'saved-a');
  await expect(page.getByRole('button', { name: /打开任务记录|Open task records/ })).toBeEnabled();
  await expect(page.getByTestId('startup-selection-error')).toHaveCount(0);
  expect(fixture.state.hydrations).toHaveLength(1);
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), startupKey)).toEqual({ kind: 'session', runId: 'saved-a' });
});

test('late startup hydration cannot take back a newer selected session', async ({ page }) => {
  await page.addInitScript(key => localStorage.setItem(key, JSON.stringify({ kind: 'session', runId: 'saved-a' })), startupKey);
  const fixture = await workspaceFixture(page, startupRuns, { holdRun: 'saved-a' });
  await expect.poll(() => fixture.state.hydrations.length).toBeGreaterThan(0);
  await page.getByText('Saved b', { exact: true }).click();
  await expect.poll(() => visibleRun(page)).toBe('saved-b');
  await page.locator('textarea.yunbao-composer-input').fill('newer selected draft');
  fixture.state.holdRun = undefined;
  for (const route of fixture.state.hydrations) {
    await route.fulfill({ json: { run_id: 'saved-a', state: { run_id: 'saved-a', status: 'idle', messages: [] } } }).catch(() => {});
  }
  await expect(page.locator('textarea.yunbao-composer-input')).toHaveValue('newer selected draft');
  expect(await visibleRun(page)).toBe('saved-b');
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), startupKey)).toEqual({ kind: 'session', runId: 'saved-b' });
});

test('selecting a session after typing cancels startup restores explicit navigation', async ({ page }) => {
  await page.addInitScript(key => localStorage.setItem(key, JSON.stringify({ kind: 'session', runId: 'saved-a' })), startupKey);
  const fixture = await workspaceFixture(page, startupRuns, { holdRun: 'saved-a' });
  await expect.poll(() => fixture.state.hydrations.length).toBeGreaterThan(0);
  // Starting a new draft cancels restoration. Its draft and a later explicit selection still work.
  await page.getByTestId('nav-new-chat').click();
  await page.locator('textarea.yunbao-composer-input').fill('先保留这个新问题');
  fixture.state.holdRun = undefined;
  await page.getByTestId('sidebar-session-saved-a').click();
  await expect.poll(() => visibleRun(page)).toBe('saved-a');
  for (const route of fixture.state.hydrations) {
    await route.fulfill({ json: { run_id: 'saved-a', state: { run_id: 'saved-a', status: 'idle', messages: [] } } }).catch(() => {});
  }
  await expect.poll(() => visibleRun(page)).toBe('saved-a');
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), startupKey)).toEqual({ kind: 'session', runId: 'saved-a' });
});

test('startup hydration failure can retry without clearing the saved choice', async ({ page }) => {
  await page.addInitScript(key => localStorage.setItem(key, JSON.stringify({ kind: 'session', runId: 'saved-a' })), startupKey);
  const fixture = await workspaceFixture(page, startupRuns, { holdRun: 'saved-a' });
  await expect.poll(() => fixture.state.hydrations.length).toBeGreaterThan(0);
  for (const route of fixture.state.hydrations) await route.fulfill({ status: 503, json: { detail: 'State unavailable' } }).catch(() => {});
  await expect(page.getByTestId('startup-selection-error')).toBeVisible();
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), startupKey)).toEqual({ kind: 'session', runId: 'saved-a' });
  fixture.state.holdRun = undefined;
  await page.getByRole('button', { name: '重试恢复会话' }).click();
  await expect.poll(() => visibleRun(page)).toBe('saved-a');
});

for (const invalidation of ['deleted', 'archived']) test(`startup ignores a target ${invalidation} during hydration`, async ({ page }) => {
  await page.addInitScript(key => localStorage.setItem(key, JSON.stringify({ kind: 'session', runId: 'saved-a' })), startupKey);
  const runs = startupRuns.map(run => ({ ...run, status: 'running', archived: false }));
  const fixture = await workspaceFixture(page, runs, { holdRun: 'saved-a' });
  await expect.poll(() => fixture.state.hydrations.length).toBeGreaterThan(0);
  if (invalidation === 'deleted') runs.splice(0, 1);
  else runs[0].archived = true;
  // The original background-session index refresh, not a user navigation.
  await page.waitForResponse(response => response.url().endsWith('/api/runs/history'));
  await expect(page.getByText('Saved a', { exact: true })).toHaveCount(0);
  fixture.state.holdRun = undefined;
  for (const route of fixture.state.hydrations) await route.fulfill({ json: { run_id: 'saved-a', state: {
    run_id: 'saved-a', workflow_id: '', status: 'idle', messages: [], terminal_logs: [], changed_files: [],
  } } });
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key)!), startupKey)).toEqual({ kind: 'new' });
  expect(await visibleRun(page)).not.toBe('saved-a');
  await expect(page.getByTestId('startup-selection-error')).toHaveCount(0);
});

async function setClassicQueue(page: Page, offered: boolean, running = true) {
  await page.evaluate(async ({ offered, running }) => {
    const { clutchStore } = await import('/src/services/clutchState.ts');
    const state = clutchStore.getSnapshot();
    clutchStore.replaceState({ ...state, workflow_id: '', status: running ? 'running' : 'idle',
      active_agent: '云宝助手', chat_steer_available: running, awaiting_continue: !running,
      assistant_stream: running ? { turn_id: 'test-turn', agent: '云宝助手', blocks: [], text: '', reasoning: '' } : null,
      pending_chat_queue: [{ client_message_id: 'queue-a', text: 'A', ...(offered ? { steer: true } : {}) }],
    });
  }, { offered, running });
}

test('Classic App distinguishes settling from execution and leaves new input queued', async ({ page }) => {
  await workspaceFixture(page);
  const requests: any[] = [];
  await page.route('**/api/yunbao/chat/steer', route => {
    const request = route.request().postDataJSON(); requests.push(request);
    return route.fulfill({ json: { status: 'queued', run_id: request.run_id,
      client_message_id: request.client_message_id,
      pending_chat_queue: [{ client_message_id: request.client_message_id, text: 'A\n\n' + request.text,
        steer: false, submitted_at: Date.now(), source_client_message_ids: ['queue-a'],
        source_prompts: [{ client_message_id: 'queue-a', text: 'A' }, { client_message_id: request.client_message_id, text: request.text }],
      }],
    } });
  });
  await setClassicQueue(page, false);
  await page.evaluate(async () => {
    const { clutchStore } = await import('/src/services/clutchState.ts');
    clutchStore.replaceState({ ...clutchStore.getSnapshot(), chat_delivery_phase: 'settling', chat_steer_available: false });
  });
  await expect(page.getByTestId('chat-feed-working-identity')).toContainText('正在同步结果');
  await expect(page.locator('.g2-queue-hint')).toContainText('正在同步结果');
  const input = page.locator('textarea.yunbao-composer-input');
  await expect(input).toHaveAttribute('placeholder', /正在同步结果/u);
  await input.fill('keep new draft');
  await expect(page.getByTestId('chat-steer')).toBeEnabled();
  await input.press('Control+Enter');
  await expect(input).toHaveValue('');
  expect(requests).toHaveLength(1);
  await expect(page.locator(`[data-submitted-prompt="${requests[0].client_message_id}"]`)).toContainText('keep new draft');
  await expect(page.locator('[data-steer-receipt]')).toHaveCount(0);
  await input.fill('newer unsent draft');
  await page.evaluate(async () => {
    const { clutchStore } = await import('/src/services/clutchState.ts');
    clutchStore.replaceState({ ...clutchStore.getSnapshot(), chat_delivery_phase: null, status: 'idle', awaiting_continue: true });
  });
  await expect(page.getByTestId('chat-feed-working-identity')).toHaveCount(0);
  await expect(page.locator('.g2-submitted-meta [role="status"]')).toHaveText('已提交 · 已暂停');
  await expect(input).toHaveValue('newer unsent draft');
});

test('Classic App excludes offered A from empty steer and accepts new B once', async ({ page }) => {
  await workspaceFixture(page);
  const requests: any[] = [];
  await page.route('**/api/yunbao/chat/steer', async route => {
    const request = route.request().postDataJSON(); requests.push(request);
    await setClassicQueue(page, true);
    await route.fulfill({ json: { status: 'accepted', run_id: request.run_id, client_message_id: request.client_message_id } });
  });
  await setClassicQueue(page, false);
  const steer = page.getByTestId('chat-steer');
  await expect(steer).toBeEnabled();
  await steer.click();
  await expect(steer).toBeDisabled();
  await expect(page.locator('[data-submitted-prompt="queue-a"]')).toHaveCount(1);
  await expect(page.locator('.g2-queue-turn')).toHaveCount(0);
  await page.locator('textarea.yunbao-composer-input').press('Control+Enter');
  expect(requests).toHaveLength(1);
  await page.locator('textarea.yunbao-composer-input').fill('B');
  await steer.click();
  await expect(page.locator('textarea.yunbao-composer-input')).toHaveValue('');
  expect(requests).toHaveLength(2);
  expect(requests[1].text).toBe('B');
  expect(requests[1].client_message_id).not.toBe(requests[0].client_message_id);
});

test('Classic App checks unknown original receipt after Stop without resending edited draft', async ({ page }) => {
  await workspaceFixture(page);
  const requests: any[] = [];
  await page.route('**/api/yunbao/chat/steer', async route => {
    const request = route.request().postDataJSON(); requests.push(request);
    if (requests.length === 1) return route.abort();
    return route.fulfill({ json: { status: 'already_requested', run_id: request.run_id, client_message_id: request.client_message_id } });
  });
  await setClassicQueue(page, false);
  const input = page.locator('textarea.yunbao-composer-input');
  await input.fill('original');
  await page.getByTestId('chat-steer').click();
  await expect(page.getByTestId('chat-steer')).toHaveText('核对补充');
  await setClassicQueue(page, false, false);
  await input.fill('edited');
  await page.getByTestId('chat-steer').click();
  await expect(page.getByText(/上一条补充已确认提交/u)).toBeVisible();
  await expect(input).toHaveValue('edited');
  expect(requests).toHaveLength(2);
  expect(requests[1]).toMatchObject({ check_only: true, text: '', client_message_id: requests[0].client_message_id });
});

test('checking a lost steer receipt preserves a freshly selected identical image', async ({ page }) => {
  await workspaceFixture(page);
  const requests: any[] = [];
  await page.route('**/api/yunbao/chat/steer', route => {
    const body = route.request().postDataJSON(); requests.push(body);
    if (requests.length === 1) return route.abort();
    return route.fulfill({ json: { status: 'already_requested', run_id: body.run_id, client_message_id: body.client_message_id } });
  });
  await setClassicQueue(page, false);
  const pick = () => page.locator('input[type=file]').first().setInputFiles({
    name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from('fixture'),
  });
  const steer = page.getByTestId('chat-steer');
  await pick();
  await expect(steer).toBeEnabled();
  await steer.click();
  await expect(steer).toHaveText('核对补充');
  await page.locator('.g2-attachment-remove').click();
  await pick();
  await expect(page.locator('.g2-attachment-name')).toHaveText('sample.png');
  await steer.click();
  await expect(page.getByText(/上一条补充已确认提交/u)).toBeVisible({ timeout: 3000 });
  await expect(page.locator('.g2-attachment-name')).toHaveText('sample.png');
  expect(requests).toHaveLength(2);
  expect(requests[1]).toMatchObject({ check_only: true, text: '', client_message_id: requests[0].client_message_id });
});

test('receipt lookup can finish while a newer attachment is still importing', async ({ page }) => {
  await workspaceFixture(page);
  await setClassicQueue(page, false);
  let documentRead: Route | undefined;
  await page.route('**/api/workspace/attachments/document', route => { documentRead = route; });
  const requests: any[] = [];
  await page.route('**/api/yunbao/chat/steer', route => {
    const body = route.request().postDataJSON(); requests.push(body);
    if (requests.length === 1) return route.abort();
    return route.fulfill({ json: { status: 'already_requested', run_id: body.run_id, client_message_id: body.client_message_id } });
  });
  const input = page.locator('textarea.yunbao-composer-input');
  const steer = page.getByTestId('chat-steer');
  await input.fill('original');
  await steer.click();
  await expect(steer).toHaveText('核对补充');
  await input.fill('new draft');
  await page.locator('input[type=file]').first().setInputFiles({ name:'next.md', mimeType:'text/markdown', buffer: Buffer.from('next') });
  await expect.poll(() => Boolean(documentRead)).toBe(true);
  await expect(steer).toBeEnabled();
  await steer.click();
  expect(requests[1]).toMatchObject({ check_only:true, text:'', client_message_id:requests[0].client_message_id });
  await expect(steer).toBeDisabled();
  await documentRead!.fulfill({ json: { path: '.clutch/attachments/documents/example/next.md' } });
  await expect(steer).toBeEnabled();
  await expect(input).toHaveValue('new draft');
  await expect(page.locator('.g2-attachment-name')).toHaveText('next.md');
});

test('Classic App reuses original ID after a missing lookup and delayed acceptance', async ({ page }) => {
  await workspaceFixture(page);
  const requests: any[] = [];
  await page.route('**/api/yunbao/chat/steer', route => {
    const request = route.request().postDataJSON(); requests.push(request);
    if (requests.length === 1) return route.abort();
    return route.fulfill({ json: { status: requests.length === 2 ? 'not_accepted' : 'already_requested',
      reason: 'no_new_input', run_id: request.run_id, client_message_id: request.client_message_id } });
  });
  await setClassicQueue(page, false);
  const input = page.locator('textarea.yunbao-composer-input');
  await input.fill('same original input');
  await page.getByTestId('chat-steer').click();
  await expect(page.getByTestId('chat-steer')).toHaveText('核对补充');
  await page.getByTestId('chat-steer').click();
  await expect(page.getByText(/未找到原补充回执/u)).toBeVisible();
  await expect(input).toHaveValue('same original input');
  await page.getByTestId('chat-steer').click();
  await expect(input).toHaveValue('');
  expect(requests).toHaveLength(3);
  expect(requests[1].check_only).toBe(true);
  expect(requests[2].check_only).not.toBe(true);
  expect(requests[2].client_message_id).toBe(requests[0].client_message_id);
});

test('Classic App late receipt keeps a newer draft and reports the actual rejection reason', async ({ page }) => {
  await workspaceFixture(page);
  let pending: Route | undefined;
  await page.route('**/api/yunbao/chat/steer', route => { pending = route; });
  await setClassicQueue(page, true);
  const input = page.locator('textarea.yunbao-composer-input');
  await input.fill('original');
  await page.getByTestId('chat-steer').click();
  await expect.poll(() => Boolean(pending)).toBe(true);
  await input.fill('new draft');
  const request = pending!.request().postDataJSON();
  await pending!.fulfill({ json: { status: 'not_accepted', reason: 'no_new_input', run_id: request.run_id, client_message_id: request.client_message_id } });
  await expect(page.getByText(/没有新的可插队内容/u)).toBeVisible();
  await expect(input).toHaveValue('new draft');
  await expect(page.getByText(/可能已结束/u)).toHaveCount(0);
});

test('Classic App preserves submission if the turn ends during note preparation without claiming consumption', async ({ page }) => {
  await workspaceFixture(page);
  const requests: any[] = [];
  await page.route('**/api/yunbao/chat/steer', route => {
    const request = route.request().postDataJSON(); requests.push(request);
    return route.fulfill({ json: { status: 'queued', run_id: request.run_id,
      client_message_id: request.client_message_id,
      pending_chat_queue: [{ client_message_id: request.client_message_id, text: 'A\n\n' + request.text,
        steer: false, submitted_at: Date.now(), source_client_message_ids: ['queue-a'],
        source_prompts: [{ client_message_id: 'queue-a', text: 'A' }, { client_message_id: request.client_message_id, text: request.text }],
      }],
    } });
  });
  await setClassicQueue(page, false);
  await page.evaluate(async () => {
    const { setActiveNotesPersistenceGate } = await import('/src/services/notesPersistenceGate.ts');
    setActiveNotesPersistenceGate(() => new Promise(resolve => { (window as any).releaseNoteGate = resolve; }));
  });
  await page.locator('textarea.yunbao-composer-input').fill('prepared input');
  await page.getByTestId('chat-steer').click();
  await expect.poll(() => page.evaluate(() => Boolean((window as any).releaseNoteGate))).toBe(true);
  await setClassicQueue(page, false, false);
  await page.evaluate(() => (window as any).releaseNoteGate(true));
  await expect(page.locator('textarea.yunbao-composer-input')).toHaveValue('');
  expect(requests).toHaveLength(1);
  expect(requests[0].text).toBe('prepared input');
  await expect(page.locator(`[data-submitted-prompt="${requests[0].client_message_id}"]`)).toContainText('prepared input');
  await expect(page.locator('.g2-submitted-meta [role="status"]')).toHaveText('已提交 · 已暂停');
  await expect(page.locator('[data-steer-receipt]')).toHaveCount(0);
});

test('Classic App preserves an unknown original request across actual session switches', async ({ page }) => {
  const runs = ['original', 'other'].map(id => ({ run_id: `steer-${id}`, title: `Steer ${id}`,
    workspace_id: 'a', workflow_id: '', status: 'running', started_at: '2026-10-13T08:00:00Z' }));
  await workspaceFixture(page, runs);
  await page.getByText('Steer original', { exact: true }).first().click();
  await expect.poll(() => page.evaluate(async () => (await import('/src/services/clutchState.ts')).clutchStore.getSnapshot().run_id)).toBe('steer-original');
  await setClassicQueue(page, false);
  const requests: any[] = [];
  let held: Route | undefined;
  await page.route('**/api/yunbao/chat/steer', route => {
    const request = route.request().postDataJSON(); requests.push(request);
    if (requests.length === 1) { held = route; return; }
    return route.fulfill({ json: { status: 'already_requested', run_id: request.run_id, client_message_id: request.client_message_id } });
  });
  const input = page.locator('textarea.yunbao-composer-input');
  await input.fill('original draft');
  await page.getByTestId('chat-steer').click();
  await expect.poll(() => Boolean(held)).toBe(true);
  await page.getByText('Steer other', { exact: true }).first().click();
  await expect.poll(() => page.evaluate(async () => (await import('/src/services/clutchState.ts')).clutchStore.getSnapshot().run_id)).toBe('steer-other');
  await input.fill('other draft');
  await held!.abort();
  await expect(input).toHaveValue('other draft');
  await page.getByText('Steer original', { exact: true }).first().click();
  await expect(input).toHaveValue('original draft');
  await expect(page.getByTestId('chat-steer')).toHaveText('核对补充');
  await page.getByTestId('chat-steer').click();
  await expect(input).toHaveValue('');
  expect(requests[1]).toMatchObject({ run_id: 'steer-original', client_message_id: requests[0].client_message_id, check_only: true });
  await page.getByText('Steer other', { exact: true }).first().click();
  await expect(input).toHaveValue('other draft');
});

for (const destination of ['museum', 'cloudmap']) test(`a feature close cannot send newer ${destination} navigation back to the homepage`, async ({page}) => {
  test.setTimeout(30_000);
  await workspaceFixture(page);
  await page.getByRole('button', {name: '博物馆', exact: true}).click();
  await expect(page.locator('.g2-feature-surface')).toBeVisible();
  await page.clock.install();
  await page.clock.pauseAt(new Date());
  await page.locator('.yunbao-feature-overlay-close').click({force: true});
  // Native/menu and keyboard navigation can arrive while the closing surface
  // still intercepts pointer events; exercise the actual sidebar handler.
  await page.getByTestId(`nav-${destination}`).focus();
  await page.keyboard.press('Enter');
  await page.clock.runFor(500);
  await expect(page.locator('.g2-app-overlay.is-feature')).toBeVisible();
  await expect(page.locator(`[data-surface-contract="${destination}"]`)).toBeVisible();
  await expect(page.locator('.g2-app-overlay.is-feature')).not.toHaveClass(/yunbao-overlay-exit/u);
});

test('cold feature loading preserves the selected destination and unsent draft', async ({page}) => {
  test.setTimeout(30_000);
  let moduleRead: Route | undefined;
  await page.route('**/src/components/YunbaoFeaturePanel.tsx*', route => { moduleRead = route; });
  await workspaceFixture(page);
  const composer = page.locator('textarea.yunbao-composer-input');
  await composer.fill('未发送的启动验收草稿');
  await page.getByRole('button', {name: '博物馆', exact: true}).click();
  await expect.poll(() => Boolean(moduleRead)).toBe(true);
  await expect(page.locator('.g2-workbench-grid')).toBeVisible();
  await expect(page.locator('.g2-app-startup__brand')).toHaveCount(0);
  await moduleRead!.continue();
  await expect(page.locator('.g2-feature-surface')).toBeVisible();
  await expect(page.locator('.g2-feature-surface')).toContainText('博物馆');
  await page.locator('.yunbao-feature-overlay-close').click();
  await expect(composer).toHaveValue('未发送的启动验收草稿');
});

test('avatar gallery shows complete figures and follows confirmed uploads and retries', async ({page}) => {
  await workspaceFixture(page);
  let saved = '', fail = false, writes = 0;
  await page.route('**/api/preferences/avatar', route => {
    writes++;
    if (fail) return route.fulfill({ status: 503, json: {detail:{message:'未写入头像'}} });
    saved = route.request().postDataJSON().avatar;
    return route.fulfill({json:{user_avatar:saved}});
  });
  const open = () => page.getByRole('button', {name:'设置',exact:true}).click();
  await open();
  const gallery = page.locator('.g2-settings-avatar-gallery');
  const worker = gallery.getByRole('button', {name:'工人云宝',exact:true});
  const picture = page.locator('.g2-settings-profile-avatar__image');
  await worker.click();
  await expect.poll(() => saved.startsWith('data:image/')).toBe(true);
  const original = saved;
  await expect(picture).toHaveAttribute('src', original);
  const images = gallery.locator('img');
  await expect(images.first()).toBeVisible();
  expect.soft(await images.evaluateAll(nodes => nodes.filter(image => getComputedStyle(image).objectFit !== 'contain').length)).toBe(0);
  await page.keyboard.press('Escape');
  await open();
  await expect(worker).toHaveClass(/is-selected/u);
  const upload = page.locator('[data-input-owner="settings-avatar-file-picker"]');
  const photo = resolve(process.cwd(), '../apps/desktop/src/assets/default_avatar.jpg');
  fail = true;
  await upload.setInputFiles(photo);
  await expect.poll(() => writes).toBe(2);
  await expect.soft(page.getByText(/未写入头像/)).toBeVisible();
  await expect(picture).toHaveAttribute('src', original);
  await expect(worker).toHaveClass(/is-selected/u);
  fail = false;
  await upload.setInputFiles(photo);
  await expect.poll(() => saved.startsWith('data:image/jpeg')).toBe(true);
  await expect(picture).toHaveAttribute('src', saved);
  await expect(gallery.locator('.is-selected')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await open();
  await expect(picture).toHaveAttribute('src', saved);
  await expect(gallery.getByRole('button',{pressed:true})).toHaveCount(0);
  expect(writes).toBe(3);
});

test('a narrow large-type notes composer fits the empty hint without clipping or changing the draft', async ({page}) => {
  await workspaceFixture(page);
  await page.setViewportSize({width:1008,height:744});
  await page.goto(base + '/?notesWindow=1');
  await expect(page.getByTestId('chat-input')).toBeVisible();
  await page.evaluate(async () => {
    const {applyDocumentAppearance} = await import('/src/services/documentAppearance.ts');
    applyDocumentAppearance(document.documentElement,'xlarge','macos','dark');
    await document.fonts.ready;
  });
  const input = page.getByTestId('chat-input');
  await expect(input).toHaveValue('');
  await expect(input).toHaveCSS('font-size','18px');
  const fits = () => input.evaluate((area:HTMLTextAreaElement) => area.scrollHeight <= area.clientHeight + 1);
  await expect.poll(fits).toBe(true);
  const value = '研究用的材料和条件已保留。'.repeat(3);
  await input.fill(value);
  await expect(input).toHaveValue(value);
  await input.clear();
  await expect.poll(fits).toBe(true);
});

test('closed settings do not load heavy content or replace the ready workbench', async ({page}) => {
  test.setTimeout(30_000);
  const modules: Route[] = [];
  await page.route(/\/src\/components\/(?:ModelsManager|SkillsRegistry)\.tsx/u,
    route => { modules.push(route); });
  await workspaceFixture(page);
  expect(modules).toHaveLength(0);
  await expect(page.locator('.g2-app-startup__brand')).toHaveCount(0);
  const composer = page.locator('textarea.yunbao-composer-input');
  await composer.fill('模块加载不得覆盖的草稿');
  expect(modules).toHaveLength(0);
  await expect(page.locator('.g2-workbench-grid')).toBeVisible();
  await expect(composer).toHaveValue('模块加载不得覆盖的草稿');
});

for (const closeWhileLoading of [false, true]) test(`cold settings retains its focus owner: closeWhileLoading=${closeWhileLoading}`, async ({page}) => {
  test.setTimeout(30_000);
  let moduleRead: Route | undefined;
  await page.route('**/src/components/ModelsManager.tsx*', route => {
    if (moduleRead) return route.continue();
    moduleRead = route;
  });
  await workspaceFixture(page);
  const trigger = page.getByRole('button', {name: '设置', exact: true});
  await trigger.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('tab', {name: '模型配置', exact: true}).click();
  await expect.poll(() => Boolean(moduleRead)).toBe(true);
  await expect(page.getByRole('dialog')).toHaveCount(1);
  if (closeWhileLoading) {
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
  }
  await moduleRead!.continue();
  await page.evaluate(async url => { await import(url); }, moduleRead!.request().url());
  if (!closeWhileLoading) {
    await expect(page.locator('.g2-model-current-card')).toBeVisible();
    await expect(page.locator('[data-dialog-purpose="system-preferences"]')).toBeVisible();
    await expect(page.getByRole('tab', {name: '模型配置', exact: true})).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Escape');
  }
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page.locator('.g2-workbench-grid')).toBeVisible();
});

test('real App delegates Escape to the select, editor and settings in order', async ({page}) => {
  test.setTimeout(30_000);
  await workspaceFixture(page);
  await page.route('**/api/models/config', route => route.fulfill({json:{
    active_model_id:'custom-A', models:[{id:'custom-A',name:'A',api_model:'A',provider_id:'custom',
      available:true,is_custom:true,model_kind:'chat',endpoint:'https://fixture.invalid'}],
    provider_catalog:{providers:[{id:'custom',model_kinds:['chat'],credential_mode:'required',
      default_model_ids:{},custom_model_allowed:true,remote_catalog:null}],default_model_ids:{chat:'custom-A'}},
  }}));
  await page.getByRole('button',{name:'设置',exact:true}).click();
  await page.getByRole('tab',{name:'模型配置',exact:true}).click();
  const edit = page.locator('.g2-model-row').first().getByRole('button',{name:'编辑模型'});
  await edit.click();
  const editor = page.locator('[data-dialog-purpose="model-editor"]');
  const select = editor.locator('[role="combobox"]:not(:disabled)').first();
  await select.click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(2);
  await expect(select).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  const settings = page.locator('[data-dialog-purpose="system-preferences"]');
  await expect(settings).toBeVisible();
  // WebKit does not focus pointer-clicked buttons; restore the prior settings
  // control rather than assuming Chromium's pointer-focus behavior.
  expect(await settings.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

for (const failed of [false, true]) test(`file tree recovers when an in-flight read meets same-workspace activation: failed=${failed}`, async ({page}) => {
  await page.setViewportSize({width:1400,height:900});
  const {state} = await workspaceFixture(page);
  const panelTrigger = page.getByTestId('header-panel-trigger');
  await panelTrigger.click();
  await page.getByRole('button',{name:'新建标签页',exact:true}).click();
  await page.getByRole('menuitem',{name:'文件',exact:true}).click();
  await expect(page.getByTestId('workspace-files-status')).toHaveText('正在读取文件…');
  await expect.poll(()=>state.trees.length).toBeGreaterThan(0);
  state.holdTree = false; state.failActivation = failed;
  await page.getByTestId('workspace-row-a').click();
  await expect(page.locator('.g2-workspace-panel__tree')).toContainText('a-current.md');
  for (const route of state.trees) await route.fulfill({json:{nodes:[{name:'stale.md',path:'stale.md',type:'file'}]}});
  await expect(page.getByTestId('workspace-files-status')).toHaveCount(0);
  await expect(page.locator('.g2-workspace-panel__tree')).not.toContainText('stale.md');
});

async function openWorkspaceFiles(page: Page) {
  await page.getByTestId('header-panel-trigger').click();
  await page.getByRole('button', { name: '新建标签页', exact: true }).click();
  await page.getByRole('menuitem', { name: '文件', exact: true }).click();
}

test('lazy file tree loads deep directories, retries failures and preserves visible rows during refresh', async ({page}) => {
  await page.setViewportSize({width:1400,height:900});
  const {state} = await workspaceFixture(page);
  const paths = ['one', 'one/two', 'one/two/three', 'one/two/three/four', 'one/two/three/four/five'];
  const leaf = `${paths[4]}/result.md`;
  const reads: string[] = [];
  let failing = true;
  let hold = false;
  const held: Route[] = [];
  const nodesAt = (path: string) => {
    const next = path === '.' ? paths[0] : paths[paths.indexOf(path) + 1];
    return [{name: next?.split('/').pop() ?? 'result.md', path: next ?? leaf, type: next ? 'folder' : 'file'}];
  };
  await page.route('**/api/workspace/tree?*', route => {
    const path = new URL(route.request().url()).searchParams.get('path')!;
    reads.push(path);
    if (hold) { held.push(route); return; }
    if (path === paths[1] && failing) return route.fulfill({ status: 403, json: { detail: 'fixture directory denied' } });
    return route.fulfill({json:{nodes:nodesAt(path)}});
  });
  for (const route of state.trees) await route.fulfill({json:{nodes:nodesAt('.')}});
  await openWorkspaceFiles(page);
  const tree = page.locator('.g2-workspace-panel__tree');
  await expect(tree.locator('[data-workspace-path="one"]')).toBeVisible();
  expect(reads.filter(path => path !== '.')).toEqual([]);
  await tree.locator('[data-workspace-path="one"]').click();
  await tree.locator('[data-workspace-path="one/two"]').click();
  await expect(tree.getByRole('alert')).toContainText('fixture directory denied');
  expect(await tree.innerText()).not.toContain('工作区为空');
  failing = false;
  await tree.getByRole('button', {name:'重试读取'}).click();
  for (const path of paths.slice(2)) await tree.locator(`[data-workspace-path="${path}"]`).click();
  await expect(tree.locator(`[data-workspace-path="${leaf}"]`)).toBeVisible();
  expect(reads.filter(path => path === paths[1])).toHaveLength(2);
  hold = true;
  await page.getByRole('button', {name:'刷新文件',exact:true}).click();
  await expect.poll(() => held.length).toBe(6);
  await expect(tree.locator(`[data-workspace-path="${leaf}"]`)).toBeVisible();
  for (const route of held) {
    const path = new URL(route.request().url()).searchParams.get('path')!;
    await route.fulfill({json:{nodes:nodesAt(path)}});
  }
  await expect(page.getByTestId('workspace-files-status')).toHaveCount(0);
  await expect(tree.locator(`[data-workspace-path="${leaf}"]`)).toBeVisible();
  for (const path of paths) await expect(tree.locator(`[data-workspace-path="${path}"]`)).toHaveAttribute('aria-expanded','true');
  await page.setViewportSize({width:760,height:900});
  await expect(tree.locator(`[data-workspace-path="${leaf}"]`)).toBeVisible();
  await page.screenshot({path:test.info().outputPath('lazy-files-narrow.png'),fullPage:true});
});

test('file search ignores stale queries, retries, clears with Escape and opens the owning run', async ({page}) => {
  const {state} = await workspaceFixture(page, startupRuns);
  state.holdTree = false;
  await page.getByText('Saved a', {exact:true}).click();
  await openWorkspaceFiles(page);
  const pending: Route[] = [];
  await page.route('**/api/workspace/search?*', route => { pending.push(route); });
  const input = page.getByRole('searchbox', {name:'搜索工作区文件'});
  await input.fill('first');
  await expect.poll(() => pending.length).toBe(1);
  await input.fill('result');
  await expect.poll(() => pending.length).toBe(2);
  expect(new URL(pending[1].request().url()).searchParams.get('run_id')).toBe('saved-a');
  await pending[1].fulfill({json:{files:[{name:'result.md',path:'deep/result.md',type:'file'}],truncated:true}});
  await expect(page.locator('[data-workspace-path="deep/result.md"]')).toBeVisible();
  await expect(page.getByText('结果过多，请缩小搜索范围。')).toBeVisible();
  await pending[0].fulfill({json:{files:[{name:'stale.md',path:'stale.md',type:'file'}],truncated:false}});
  await expect(page.locator('[data-workspace-path="stale.md"]')).toHaveCount(0);
  await input.press('Escape');
  await expect(input).toHaveValue('');
  await expect(page.locator('[data-workspace-path="a-current.md"]')).toBeVisible();
  await input.fill('result');
  await expect.poll(() => pending.length).toBe(3);
  await pending[2].fulfill({status:503,json:{detail:'fixture search unavailable'}});
  await expect(page.locator('.g2-workspace-panel__tree').getByRole('alert')).toContainText('fixture search unavailable');
  await page.getByRole('button',{name:'重试搜索',exact:true}).click();
  await expect.poll(() => pending.length).toBe(4);
  await pending[3].fulfill({json:{files:[{name:'result.md',path:'deep/result.md',type:'file'}],truncated:false}});
  const fileRead = page.waitForRequest(request => new URL(request.url()).pathname === '/api/workspace/file', {timeout:15_000});
  await page.route('**/api/workspace/file/resolve?*', route => route.fulfill({
    json:{ok:true,path:'deep/result.md',workspace_path:'/fixture/a'},
  }));
  await page.route('**/api/workspace/file?*', route => route.fulfill({json:{name:'result.md',path:'deep/result.md',content:'fixture',type:'text'}}));
  await page.locator('[data-workspace-path="deep/result.md"]').click();
  expect(new URL((await fileRead).url()).searchParams.get('run_id')).toBe('saved-a');
});

test('lazy directory replies cannot repopulate a new A to B to A workspace scope', async ({page}) => {
  const {state} = await workspaceFixture(page);
  const oldReads: Route[] = [];
  await page.route('**/api/workspace/tree?*', route => {
    const path = new URL(route.request().url()).searchParams.get('path');
    if (path === 'deep') { oldReads.push(route); return; }
    return route.fulfill({json:{nodes:[{name:'deep',path:'deep',type:'folder'}]}});
  });
  for (const route of state.trees) await route.fulfill({json:{nodes:[{name:'deep',path:'deep',type:'folder'}]}});
  await openWorkspaceFiles(page);
  await page.locator('[data-workspace-path="deep"]').click();
  await expect.poll(() => oldReads.length).toBe(1);
  await page.getByTestId('workspace-row-b').click();
  await page.getByTestId('workspace-row-a').click();
  await expect(page.locator('[data-workspace-path="deep"]')).toHaveAttribute('aria-expanded','false');
  await page.locator('[data-workspace-path="deep"]').click();
  await expect.poll(() => oldReads.length).toBe(2);
  await oldReads[1].fulfill({json:{nodes:[{name:'current.md',path:'deep/current.md',type:'file'}]}});
  await oldReads[0].fulfill({json:{nodes:[{name:'stale.md',path:'deep/stale.md',type:'file'}]}});
  await expect(page.locator('[data-workspace-path="deep/current.md"]')).toBeVisible();
  await expect(page.locator('[data-workspace-path="deep/stale.md"]')).toHaveCount(0);
});

test('a project added during a newer project selection stays in the sidebar', async ({ page }) => {
  await page.route('**/src/services/pickWorkspaceFolder.ts*', route => route.fulfill({
    contentType: 'application/javascript', body: "export async function pickWorkspaceFolder(){return '/fixture/c'};export class WorkspacePickerError extends Error{}",
  }));
  const fixture = await workspaceFixture(page);
  const added = { id:'c', name:'Fixture c', workspace_path:'/fixture/c' };
  let reading: Route | undefined;
  await page.route('**/api/workspaces', route => {
    if (route.request().method() === 'POST') return route.fulfill({ json: added });
    reading = route;
  });
  await page.getByRole('button', { name:'添加项目文件夹' }).click();
  await expect.poll(() => Boolean(reading)).toBe(true);
  await page.getByTestId('workspace-row-b').click();
  await expect.poll(() => fixture.state.active).toBe('b');
  await reading!.fulfill({ json: { workspaces: ['a','b'].map(id => ({id, name:'Fixture '+id, workspace_path:'/fixture/'+id})).concat(added),
    active_id:'c', groups:fixture.state.groups } });
  await expect(page.getByTestId('workspace-row-c')).toBeVisible({timeout:3000});
  await expect(page.getByTestId('workspace-row-b')).toBeVisible();
  await expect(page.getByRole('button', {name:'Fixture b',exact:true}).first()).toBeVisible();
  expect(fixture.state.active).toBe('b');
});

test('workspace reorder and group edits share one mutation owner in the real App', async ({page}) => {
  const {state,workspaces} = await workspaceFixture(page);
  const group = page.getByTestId('repo-group-toggle-g');
  await page.getByTestId('workspace-row-b').evaluate(element => {
    const transfer = new DataTransfer();transfer.setData('application/x-yunbao-workspace','a');
    const rect = element.getBoundingClientRect();
    element.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,clientX:rect.x+20,clientY:rect.bottom-1,dataTransfer:transfer}));
  });
  await expect.poll(()=>Boolean(state.reorder)).toBe(true);
  await group.click();
  await expect(page.getByText('项目变更正在保存，请稍后重试。',{exact:true})).toBeVisible();
  expect(state.groupWrites).toEqual([]);
  state.groups[0].workspace_ids = ['b', 'a'];
  await state.reorder!.fulfill({json:{workspaces:[...workspaces].reverse(),active_id:'a',groups:state.groups}});
  await expect(page.locator('[data-testid^="workspace-row-"]').first()).toHaveAttribute('data-testid','workspace-row-b');
  await group.click();
  await expect.poll(()=>state.groupWrites).toEqual([{collapsed:true}]);
  await expect(page.getByTestId('workspace-row-a')).toHaveCount(0);
});

test('removing a project cannot overlap an older reorder receipt', async ({page}) => {
  const {state,workspaces} = await workspaceFixture(page);
  await page.getByTestId('workspace-row-b').evaluate(element => {
    const transfer = new DataTransfer(); transfer.setData('application/x-yunbao-workspace','a');
    const rect = element.getBoundingClientRect();
    element.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,clientX:rect.x+20,clientY:rect.bottom-1,dataTransfer:transfer}));
  });
  await expect.poll(()=>Boolean(state.reorder)).toBe(true);
  await page.getByTestId('workspace-row-b').click({button:'right'});
  await page.getByRole('menuitem',{name:'删除',exact:true}).click();
  await page.locator('[data-prompt-confirm]').click();
  await expect(page.getByText('项目变更正在保存，请稍后重试。',{exact:true})).toBeVisible();
  expect(state.removed).toEqual([]);
  state.groups[0].workspace_ids = ['b','a'];
  await state.reorder!.fulfill({json:{workspaces:[...workspaces].reverse(),active_id:'a',groups:state.groups}});
  await expect(page.locator('[data-testid^="workspace-row-"]').first()).toHaveAttribute('data-testid','workspace-row-b');
  await page.locator('[data-prompt-confirm]').click();
  await expect.poll(()=>state.removed).toEqual(['b']);
  await expect(page.getByTestId('workspace-row-b')).toHaveCount(0);
  await expect(page.getByTestId('workspace-row-a')).toBeVisible();
});

test('startup read failure stays out of first-use and only explicit retry rereads', async ({ page }) => {
  let reads = 0;
  let failing = true;
  const mutations: string[] = [];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') mutations.push(path);
    if (path === '/api/preferences/language') return route.fulfill({ json: { active_language: 'zh' } });
    if (path === '/api/preferences') {
      reads += 1;
      return failing ? route.fulfill({ status: 503, json: { detail: 'fixture unavailable' } })
        : route.fulfill({ json: { active_language: 'zh', onboarding_completed: false } });
    }
    return route.abort();
  });
  await page.route('**/health', route => route.fulfill({ json: { status: 'ok' } }));
  await mountApp(page);
  await expect(page.getByRole('heading', { name: '工作台状态读取失败' })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('preferences failed (503)');
  await expect(page.getByTestId('onboarding-welcome-continue')).toHaveCount(0);
  const failedReads = reads;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(reads).toBe(failedReads);
  failing = false;
  await page.getByRole('button', { name: '重试读取' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('onboarding-welcome-continue')).toBeVisible();
  expect(reads).toBe(failedReads + 1);
  await expect(page.locator('.g2-onboarding-mascot .yunbao-brand-mark')).toBeVisible();
  await expect(page.locator('.g2-onboarding-mascot svg')).toBeVisible();
  await expect(page.locator('.g2-onboarding-mascot canvas')).toHaveCount(0);
  expect(mutations).toEqual([]);
  await page.getByRole('dialog').screenshot({ path: test.info().outputPath('welcome.png'), animations: 'disabled' });
});

test('welcome can continue while storage is pending without probing external hosts', async ({ page }) => {
  const externalHosts: string[] = [];
  page.on('request', request => {
    if (request.url().startsWith('https://')) externalHosts.push(new URL(request.url()).host);
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'storage', {
      configurable: true, value: { estimate: () => new Promise(() => {}) },
    });
  });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/preferences/language') return route.fulfill({ json: { active_language: 'zh' } });
    if (path === '/api/preferences') return route.fulfill({ json: { active_language: 'zh', onboarding_completed: false } });
    return route.abort();
  });
  await page.route('**/health', route => route.fulfill({ json: { status: 'ok' } }));
  await mountApp(page);
  const next = page.getByTestId('onboarding-welcome-continue');
  await expect(next).toBeEnabled({ timeout: 3500 });
  await next.click();
  await expect(page.getByTestId('onboarding-continue')).toBeDisabled();
  expect(externalHosts).toEqual([]);
});

test('welcome reports a failed health connection and manual retry can become ready', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.install();
  let ready = false;
  let probes = 0;
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/preferences/language') return route.fulfill({ json: { active_language: 'zh' } });
    if (path === '/api/preferences') return route.fulfill({ json: { active_language: 'zh', onboarding_completed: false } });
    return route.abort();
  });
  await page.route('**/health', route => {
    probes += 1;
    return ready ? route.fulfill({ json: { status: 'ok' } }) : route.abort();
  });
  await mountApp(page);
  await expect.poll(() => probes).toBeGreaterThan(0);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await page.clock.runFor(510);
    if (await page.getByRole('button', { name: '重试', exact: true }).count()) break;
    await expect.poll(() => probes).toBeGreaterThan(attempt);
  }
  await expect(page.locator('.g2-onboarding-failure')).toBeVisible();
  await expect(page.getByTestId('onboarding-welcome-continue')).toBeDisabled();
  await expect(page.locator('.g2-onboarding-failure').getByRole('status')).not.toHaveText('');
  ready = true;
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.getByTestId('onboarding-welcome-continue')).toBeEnabled();
  await expect(page.locator('.g2-onboarding-failure')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('cold project layout waits for the registry and retries failure without opening an empty draft', async ({ page }) => {
  const pending: Route[] = [];
  await page.addInitScript(key => localStorage.setItem(key, JSON.stringify({ kind: 'new', runId: 'saved-draft' })), startupKey);
  await page.routeWebSocket('**', () => {});
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/workspaces') { pending.push(route); return; }
    if (path === '/api/preferences') return route.fulfill({ json: { onboarding_completed: true, active_language: 'zh' } });
    if (path === '/api/runs/history') return route.fulfill({ json: { runs: [] } });
    if (path === '/api/repository-groups') return route.fulfill({ json: { groups: [] } });
    return route.abort();
  });
  await mountApp(page);
  await expect.poll(() => pending.length).toBeGreaterThan(0);
  await expect(page.getByRole('status').filter({ hasText: '正在读取' })).toBeVisible({timeout: 2200});
  await expect(page.getByText(/尚无项目|此分组下暂无项目/)).toHaveCount(0);
  await expect(page.locator('textarea.yunbao-composer-input')).toHaveCount(0);
  for (const read of pending.splice(0)) await read.fulfill({ status: 503, json: {} }).catch(() => {});
  await expect(page.getByRole('alert')).toContainText('503');
  await page.getByRole('button', { name: '重试读取' }).click();
  await expect.poll(() => pending.length).toBeGreaterThan(0);
  const project = { id: 'a', name: 'Recovered project', workspace_path: '/fixture/a' };
  await pending.at(-1)!.fulfill({ json: { workspaces: [project], active_id: 'a', groups: [] } });
  await expect(page.getByTestId('workspace-row-a')).toBeVisible();
  expect(await visibleRun(page)).toBe('saved-draft');
});

test('cold session list can restore while shell snapshot enrichment is still pending', async ({ page }) => {
  await page.addInitScript(key => localStorage.setItem(key, JSON.stringify({ kind: 'session', runId: 'saved-a' })), startupKey);
  const pending: Route[] = [];
  await workspaceFixture(page, startupRuns, { shellReads: pending });
  await expect.poll(() => pending.length).toBeGreaterThan(0);
  try {
    await expect.poll(() => visibleRun(page), { timeout: 2500 }).toBe('saved-a');
  } finally {
    for (const read of pending) await read.fulfill({ json: { snapshots: [] } }).catch(() => {});
  }
});

test('completed setup enters the existing workbench and not a new setup', async ({ page }) => {
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/workspaces') return route.fulfill({json:{workspaces:[],active_id:null,groups:[]}});
    if (path === '/api/preferences/language') return route.fulfill({ json: { active_language: 'zh' } });
    if (path === '/api/preferences') return route.fulfill({ json: {
      active_language: 'zh', active_theme_id: 'dark', onboarding_completed: 'true', user_name: 'Startup fixture', expert_shortcut_ids: [],
    } });
    return route.abort();
  });
  await mountApp(page);
  await expect(page.locator('.g2-workbench-grid')).toBeVisible();
  await expect(page.getByTestId('onboarding-welcome-continue')).toHaveCount(0);
  await expect(page.locator('.g2-app-startup')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme', 'dark');
});

test('first-use workspace step explains the required project authorization', async ({ page }) => {
  await page.route('**/health', route => route.fulfill({ json: { status: 'ok' } }));
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/preferences/language') return route.fulfill({ json: { active_language: 'zh' } });
    if (path === '/api/preferences') return route.fulfill({ json: { active_language: 'zh', onboarding_completed: false } });
    return route.abort();
  });
  await mountApp(page);
  await page.getByTestId('onboarding-welcome-continue').click();
  await expect(page.getByText('此授权用于访问项目文件和使用工具。', { exact: false })).toBeVisible();
  await expect(page.getByText('请选择一个项目文件夹后继续。', { exact: true })).toBeVisible();
  await expect(page.getByTestId('onboarding-continue')).toBeDisabled();
});

test('welcome consumes the appearance from the same successful startup read', async ({ page }) => {
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/preferences/language') return route.fulfill({ json: { active_language: 'zh' } });
    if (path === '/api/preferences') return route.fulfill({ json: {
      onboarding_completed: false, active_theme_id: 'dark', font_size: 'large', active_language: 'zh',
    } });
    return route.abort();
  });
  await page.route('**/health', route => route.fulfill({ json: { status: 'ok' } }));
  await mountApp(page, 'light');
  await expect(page.getByTestId('onboarding-welcome-continue')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme', 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-font-scale', 'large');
});

test('workbench keeps the startup appearance when a later preferences read fails', async ({ page }) => {
  let layoutReads = 0;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/workspaces') return route.fulfill({json:{workspaces:[],active_id:null,groups:[]}});
    if (path === '/api/preferences/language') return route.fulfill({ json: { active_language: 'zh' } });
    if (path === '/api/preferences') {
      if (await page.locator('.g2-workbench-grid').count()) {
        layoutReads += 1;
        return route.fulfill({ status: 503, json: {} });
      }
      return route.fulfill({ json: {
        onboarding_completed: true, active_theme_id: 'dark', font_size: 'large',
        user_name: '已读取的用户', expert_shortcut_ids: [], active_language: 'zh',
      } });
    }
    return route.abort();
  });
  await mountApp(page, 'light');
  await expect(page.locator('.g2-workbench-grid')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme', 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-font-scale', 'large');
  expect(layoutReads).toBeGreaterThan(0);
});

test('leaving during a state read aborts it and a late response cannot rebuild the App', async ({ page }) => {
  const pending: Route[] = [];
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    const originalFetch = window.fetch.bind(window);
    (window as any).startupAborts = 0;
    window.fetch = (...args) => {
      if (String(args[0]).endsWith('/api/preferences')) args[1]?.signal?.addEventListener('abort', () => { (window as any).startupAborts += 1; });
      return originalFetch(...args);
    };
  });
  await page.route('**/api/**', route => {
    if (new URL(route.request().url()).pathname === '/api/preferences/language') return route.fulfill({ json: { active_language: 'zh' } });
    pending.push(route);
  });
  await mountApp(page);
  await expect(page.locator('.g2-app-startup')).toBeVisible();
  await expect.poll(() => pending.length).toBeGreaterThan(0);
  const abortsBeforeLeave = await page.evaluate(() => (window as any).startupAborts);
  await page.evaluate(() => (window as any).fixtureRoot.unmount());
  expect(await page.evaluate(() => (window as any).startupAborts)).toBe(abortsBeforeLeave + 1);
  for (const route of pending.splice(0)) await route.fulfill({ json: { onboarding_completed: false } });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.locator('#sample')).toBeEmpty();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('Yunbao entrance uses finite Kimi motion without replaying on retry or delaying readiness', async ({ page }) => {
  const pending: Route[] = [];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/preferences/language') return route.fulfill({ json: { active_language: 'zh' } });
    if (path === '/api/workspaces') return route.fulfill({ json: { workspaces: [], active_id: null, groups: [] } });
    if (path === '/api/preferences') { pending.push(route); return; }
    return route.abort();
  });
  await mountApp(page);
  const brand = page.locator('.g2-app-startup__brand');
  await expect(brand).toBeVisible();
  const motion = await brand.evaluate(node => {
    (window as any).entranceBrand = node;
    const style = getComputedStyle(node);
    const durationToken = style.getPropertyValue('--duration-slow').trim();
    return { name: style.animationName, duration: parseFloat(style.animationDuration),
      delay: style.animationDelay, iterations: style.animationIterationCount,
      easing: style.animationTimingFunction,
      expectedDuration: parseFloat(durationToken) / (durationToken.endsWith('ms') ? 1000 : 1),
      expectedEasing: style.getPropertyValue('--ease-out').trim() };
  });
  expect(motion.name).toBe('kimi-card-in');
  expect(motion.duration).toBe(motion.expectedDuration);
  expect(motion.delay).toBe('0s');
  expect(motion.iterations).toBe('1');
  const curve = (value: string) => value.match(/[\d.]+/g)?.map(Number);
  expect(curve(motion.easing)).toEqual(curve(motion.expectedEasing));
  await brand.evaluate(async node => { await Promise.all(node.getAnimations().map(item => item.finished)); });
  for (const route of pending.splice(0)) await route.fulfill({ status: 503, json: {} });
  await expect(page.getByRole('button', { name: '重试读取' })).toBeVisible();
  await page.getByRole('button', { name: '重试读取' }).click();
  await expect.poll(() => pending.length).toBeGreaterThan(0);
  expect(await brand.evaluate(node => node === (window as any).entranceBrand
    && node.getAnimations().every(item => item.playState === 'finished'))).toBe(true);
  // A paused decorative animation must never keep the real workbench waiting.
  await brand.evaluate(node => node.getAnimations().forEach(item => { item.currentTime = 0; item.pause(); }));
  for (const route of pending.splice(0)) await route.fulfill({ json: {
    onboarding_completed: true, active_language: 'zh', active_theme_id: 'light', expert_shortcut_ids: [],
  } });
  await expect(page.locator('.g2-workbench-grid')).toBeVisible();
  await expect(brand).toHaveCount(0);
  await expect(page.locator('audio, video')).toHaveCount(0);
});

for (const theme of ['light', 'dark']) {
  test(`startup image and status remain usable in narrow short ${theme} and reduced motion`, async ({ page }) => {
    const pending: Route[] = [];
    const errors: string[] = [];
    const heavyBrandRequests: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (/\.(?:riv|wasm)(?:\?|$)/u.test(request.url())) heavyBrandRequests.push(request.url()); });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 320, height: 360 });
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/preferences/language') return route.fulfill({ json: { active_language: 'zh' } });
      if (path === '/api/preferences') { pending.push(route); return; }
      return route.abort();
    });
    await mountApp(page, theme);
    const startup = page.locator('.g2-app-startup');
    await expect(startup.getByRole('heading', { name: '云宝工作台' })).toBeVisible();
    await expect(startup.getByRole('status')).toContainText('正在读取工作台状态');
    await expect(startup.locator('img')).toBeVisible();
    await expect(startup.locator('canvas')).toHaveCount(0);
    const geometry = await startup.evaluate(node => {
      const img = node.querySelector('img')!;
      const rect = img.getBoundingClientRect();
      const status = node.querySelector('[role="status"]')!;
      return { right: node.getBoundingClientRect().right, imageWidth: rect.width, imageHeight: rect.height,
        imageLoaded: img.complete && img.naturalHeight > 0, statusFont: getComputedStyle(status).fontSize,
        animations: node.getAnimations({ subtree: true }).filter(item => item.playState === 'running').length };
    });
    expect(geometry).toMatchObject({ right: 320, imageLoaded: true, animations: 0 });
    expect(geometry.imageHeight).toBe(88);
    expect(geometry.imageWidth).toBeLessThan(geometry.imageHeight);
    expect(geometry.statusFont).toBe('14px');
    await startup.screenshot({ path: test.info().outputPath(`startup-loading-${theme}.png`), animations: 'disabled' });
    for (const route of pending.splice(0)) await route.fulfill({ status: 503, json: {} });
    await expect(page.getByRole('button', { name: '重试读取' })).toBeVisible();
    const retry = page.getByRole('button', { name: '重试读取' });
    await retry.focus();
    await expect(retry).toBeFocused();
    await startup.screenshot({ path: test.info().outputPath(`startup-${theme}.png`), animations: 'disabled' });
    await page.evaluate(() => (window as any).fixtureRoot.unmount());
    await expect(startup).toHaveCount(0);
    expect(errors).toEqual([]);
    expect(heavyBrandRequests).toEqual([]);
  });
}

for (const acceptedMode of ['full', 'unknown'] as const) test(`accepted SOP permission scope survives all settings entry points: ${acceptedMode}`, async ({ page }) => {
  await workspaceFixture(page, [{ run_id: 'sop-scope', title: 'SOP scope fixture', workspace_id: 'a', status: 'passed' }]);
  const writes: string[] = [];
  const notesRequests: any[] = [];
  await page.route('**/api/preferences/permission-mode', route => {
    if (route.request().method() !== 'GET') writes.push(route.request().postData()!);
    return route.fulfill({ json: { permission_mode: 'plan' } });
  });
  await page.route('**/api/models/config', route => route.fulfill({json:{active_model_id:'fixture-text',models:[
    {id:'fixture-text',name:'Fixture text',provider_id:'test',available:true,model_kind:'chat'}],provider_catalog:{default_model_ids:{chat:'fixture-text'},providers:[]}}}));
  await page.route('**/api/agents', route => route.fulfill({json:{agents:[{id:'clutch-agent',name:'云宝助手',agentType:'clutch',builtin:true}]}}));
  await page.route('**/api/yunbao/task-notes/**', route => {
    if(route.request().url().endsWith('/update')) {
      notesRequests.push(route.request().postDataJSON());
      return route.fulfill({status:503,json:{detail:{code:'fixture',message:'Synthetic model unavailable'}}});
    }
    return route.fulfill({json:{document:null}});
  });
  await page.route(url => url.pathname === '/api/runs/sop-scope/state', route => route.fulfill({json:{state:{
    run_id:'sop-scope',status:'passed',workflow_id:'sop',workflow_start_message_id:'accepted',terminal_logs:[],changed_files:[],
    active_node_id:'node',active_agent:'云宝助手',context_used:200,context_window:10000,
    messages:[{id:'accepted',agent:'User',text:'Synthetic SOP',metadata:{workflow:{executionContext:{permission_mode:acceptedMode}}}},
      {id:'answer',agent:'云宝助手',text:'Synthetic result'}],
  }}}));
  await page.reload();
  await page.getByText('SOP scope fixture',{exact:true}).click();
  const label = acceptedMode === 'full' ? '本次 SOP · Full（启动设置）' : '本次 SOP 权限未记录';
  const pill = page.locator('.g2-permission-pill');
  await expect(pill).toHaveText(label);
  await expect(pill).toBeDisabled();
  await page.getByRole('button',{name:'附加',exact:true}).click();
  await expect(page.locator('.g2-composer-add-menu').getByRole('menuitem',{name:'计划 启用计划模式'})).toBeDisabled();
  await page.keyboard.press('Escape');
  const input=page.locator('textarea.yunbao-composer-input');
  await input.fill('/plan');
  await input.press('Enter');
  await expect(page.getByText(acceptedMode === 'full' ? '当前 SOP 使用启动时的权限设置；请结束或取消此流程后，为下一次执行选择权限。' : '本次 SOP 权限未记录，无法在此修改；请结束或取消此流程后，为下一次执行选择权限。',{exact:true})).toBeVisible();
  expect(writes).toEqual([]);
  await page.getByRole('button',{name:/^打开任务记录/}).click();
  await page.getByRole('button', {name:'过程记录与回用',exact:true}).click();
  await page.locator('summary').filter({ hasText: /^整理选项$/ }).click();
  await expect(page.getByText('整理模型：fixture-text',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'整理任务记录',exact:true}).click();
  await expect.poll(()=>notesRequests.length).toBe(1);
  expect(notesRequests[0]).toMatchObject({model_id:'fixture-text'});
  await page.getByRole('button',{name:'隐藏面板',exact:true}).click();
  await page.setViewportSize({width:430,height:850});
  await page.getByRole('button',{name:'打开移动端设置',exact:true}).click();
  const sheet=page.getByRole('dialog',{name:'设置',exact:true});
  await expect(sheet).toContainText(label);
  await expect(sheet.getByRole('radiogroup',{name:'权限模式'})).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('Markdown and prose location links reach exact file API and original preview line', async ({page}) => {
  const fixture = await originalBackend(page);
  try {
    const response=await page.request.post(`${fixture.origin}/__execution_fixture/files?locations=true`);
    expect(response.ok()).toBe(true);
    const seeded=await response.json();
    const document=JSON.parse(readFileSync(resolve(process.cwd(),'../packages/shared-types/fixtures/task-notes.json'),'utf8')).document;
    document.run_id='path-proof';
    document.entries[0].task_context.text='[TaskNotes line](source.ts:29)';
    await page.route('**/api/yunbao/task-notes/path-proof', route=>route.fulfill({json:{document,operation:null,watch:null}}));
    await page.reload(); await page.getByText('File provenance',{exact:true}).click();
    const requests:URL[]=[];
    page.on('request',request=>{const url=new URL(request.url());if(url.pathname==='/api/workspace/file/resolve')requests.push(url);});
    for(const [label,path,line] of [
      ['Colon location','source.ts',42],['Hash location','source.ts',17],
      ['Bare target','LICENSE',undefined],['Parentheses','report(1).md',undefined],
      ['Literal hash','literal#L42',undefined],['Literal colon','literal:42',undefined],
      ['Literal closing','file)',undefined],['source.ts:23','source.ts',23],['source.ts#L31','source.ts',31],
      ['@source.ts:19','source.ts',19],
    ] as const){
      await page.getByRole('button',{name:label,exact:true}).click();
      await expect(page.locator('.g2-file-preview-body')).toContainText(`${path} LINE 1`);
      expect(requests.at(-1)!.searchParams.get('path')).toBe(`${seeded.cwd}/${path}`);
      expect(requests.at(-1)!.searchParams.get('exact_only')).toBe('true');
      expect(requests.at(-1)!.searchParams.get('run_id')).toBe('path-proof');
      if(line) await expect(page.locator(`.g2-file-preview-line.is-target[data-preview-line="${line}"]`)).toBeVisible();
      else await expect(page.locator('.g2-file-preview-line.is-target')).toHaveCount(0);
    }
    await page.getByRole('button',{name:'Open link document',exact:true}).click();
    await page.getByRole('button',{name:'Preview line',exact:true}).click();
    await expect(page.locator('.g2-file-preview-line.is-target[data-preview-line="24"]')).toBeVisible();
    await page.getByRole('button',{name:'Open link document',exact:true}).click();
    await page.getByRole('button',{name:'Preview literal',exact:true}).click();
    await expect(page.locator('.g2-file-preview-body')).toContainText('literal#L42 LINE 1');
    expect(requests.at(-1)!.searchParams.get('path')).toBe('literal#L42');
    expect(requests.at(-1)!.searchParams.get('run_id')).toBe('path-proof');
    expect(requests.at(-1)!.searchParams.get('exact_only')).toBe('true');
    await page.getByRole('button',{name:/打开任务记录/}).click();
    const items=page.getByRole('button',{name:'过程记录与回用',exact:true});
    if(await items.getAttribute('aria-expanded')!=='true') await items.click();
    await page.locator('[data-task-note-entry]').first().locator(':scope > details > summary').click();
    await page.getByRole('button',{name:'TaskNotes line',exact:true}).click();
    await expect(page.locator('.g2-file-preview-line.is-target[data-preview-line="29"]')).toBeVisible();
    expect(requests.at(-1)!.searchParams.get('path')).toBe('source.ts');
    expect(requests.at(-1)!.searchParams.get('run_id')).toBe('path-proof');
    expect(requests.at(-1)!.searchParams.get('exact_only')).toBe('true');
  }finally{await fixture.close();}
});

test('task record tab and nested disclosures survive restart only in their own session', async ({ page }) => {
  await workspaceFixture(page, startupRuns);
  const source = JSON.parse(readFileSync(resolve(process.cwd(), '../packages/shared-types/fixtures/task-notes.json'), 'utf8')).document;
  await page.route(/\/api\/yunbao\/task-notes\/saved-[ab]$/, route => {
    const runId = new URL(route.request().url()).pathname.split('/').at(-1);
    return route.fulfill({ json: { document: { ...source, run_id: runId }, operation: null, watch: null } });
  });
  await page.getByText('Saved a', { exact: true }).click();
  await page.getByRole('button', { name: /^打开任务记录/ }).click();
  const support = page.getByRole('button', { name: '过程记录与回用', exact: true });
  const range = page.locator('.task-record-range');
  const row = page.locator('[data-task-note-entry]').first().locator(':scope > details');
  const evidence = row.locator('.task-record-statement details').first();
  const reviewEvidence = row.locator('.task-record-review > details').first();
  const linkedBasis = reviewEvidence.locator('.task-record-statement details').first();
  await support.click();
  await range.locator('summary').first().click();
  await row.locator(':scope > summary').click();
  await evidence.locator('summary').click();
  await reviewEvidence.locator(':scope > summary').click();
  await linkedBasis.locator('summary').click();
  await page.getByRole('button', { name: '展开', exact: true }).click();
  await page.reload();
  await expect.poll(() => visibleRun(page)).toBe('saved-a');
  await expect(support).toBeVisible();
  await expect(support).toHaveAttribute('aria-expanded', 'true');
  for (const item of [range, row, evidence, reviewEvidence, linkedBasis]) await expect(item).toHaveJSProperty('open', true);
  await page.getByRole('button', { name: '收起', exact: true }).click();
  await page.getByText('Saved b', { exact: true }).click();
  await expect.poll(() => visibleRun(page)).toBe('saved-b');
  await expect(support).toBeHidden();
  await page.getByRole('button', { name: /^打开任务记录/ }).click();
  await expect(support).toHaveAttribute('aria-expanded', 'false');
  await expect(range).toHaveJSProperty('open', false);
  await support.click();
  await expect(row).toHaveJSProperty('open', false);
  await page.getByRole('button', {name:'关闭标签页', exact: true}).click();
  await page.reload();
  await expect.poll(() => visibleRun(page)).toBe('saved-b');
  await expect(support).toBeHidden();
  await page.getByText('Saved a', { exact: true }).click();
  await page.getByRole('button', { name: /^打开任务记录/ }).click();
  await expect(evidence).toHaveJSProperty('open', true);
  await evidence.locator('summary').click();
  await page.reload();
  await expect(row).toHaveJSProperty('open', true);
  await expect(evidence).toHaveJSProperty('open', false);
  const direction = page.getByRole('tab', { name: '脉络', exact: true });
  await direction.click();
  await page.reload();
  await expect(direction).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: '新建标签页', exact: true }).click();
  await page.getByRole('menuitem', { name: '文件', exact: true }).click();
  await expect(direction).toBeHidden();
  await page.reload();
  await expect.poll(() => visibleRun(page)).toBe('saved-a');
  await expect(direction).toBeHidden();
  await page.getByRole('button', { name: /^打开任务记录/ }).click();
  await expect(support).toBeVisible();
  await page.getByTestId('nav-new-chat').click();
  const newRun = await visibleRun(page);
  expect(newRun).not.toBe('saved-a');
  await page.reload();
  await expect.poll(() => visibleRun(page)).toBe(newRun);
  await expect(support).toBeHidden();
});

test('session materials and overview name the current session model without borrowing the global default', async ({page}) => {
  await page.setViewportSize({width:1400,height:900});
  await workspaceFixture(page, startupRuns);
  const models = ['Global', 'Atlas', 'Brook-codex'].map(name => ({
    id: name, name, provider_id: 'custom', available: true, model_kind: 'chat',
  }));
  await page.route('**/api/models/config', route => route.fulfill({ json: {
    active_model_id:'Global', models, provider_catalog:{default_model_ids:{chat:'Global'}, providers:[]},
  } }));
  await page.route(/\/api\/runs\/saved-[ab]\/state(?:\?.*)?$/u, route => {
    const run_id = new URL(route.request().url()).pathname.split('/')[3];
    return route.fulfill({ json: { run_id, state: { run_id, workflow_id:'', status:'idle',
      messages:[{id:'one',agent:'User',text:'Question'}, {id:'two',agent:'Assistant',text:'Result'}],
    } } });
  });
  await page.evaluate(() => {
    localStorage.setItem('clutch_session_model_saved-a', 'Atlas');
    localStorage.setItem('clutch_session_model_saved-b', 'Brook-codex');
  });
  await page.reload();
  for (const [id, model] of [['a','Atlas'], ['b','Brook-codex'], ['a','Atlas']]) {
    await page.getByText('Saved ' + id, { exact:true }).click();
    await expect(page.getByTestId('composer-model-trigger')).toContainText(model);
    await page.getByRole('button', { name:/^打开任务记录/ }).click();
    await page.getByRole('button', { name:'会话材料', exact:true }).click();
    const materials = page.locator('[data-surface-contract="context-panel"]');
    await expect(materials.locator('dt').filter({ hasText:'运行引擎' }).locator('+ dd')).toHaveText(model);
    await page.getByRole('button', { name:'新建标签页', exact:true }).click();
    await page.getByRole('menuitem', { name:'概览', exact:true }).click();
    await expect(page.locator('.g2-workspace-panel__overview')).toContainText(model);
    await page.getByRole('button', { name:'隐藏面板', exact:true }).click();
  }
});

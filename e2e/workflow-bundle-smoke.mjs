// Production App UI -> frozen sidecar -> local HTTP model -> human gate -> completion.
// No formal data, user credentials, or external model requests are used.
// node e2e/workflow-bundle-smoke.mjs APP_PATH DIST_PATH NEW_EVIDENCE_DIR [chromium|webkit]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';
import { chromium, webkit, expect } from '@playwright/test';

const [app, dist, root, engine = 'chromium'] = process.argv.slice(2);
assert(app && dist && root, 'Pass App path, matching production dist, and a new evidence directory');
assert(['chromium', 'webkit'].includes(engine), 'Supported browsers: chromium, webkit');
assert.equal(process.platform, 'darwin', 'Frozen App smoke requires macOS sandbox-exec');
await mkdir(root); // Refuse to overwrite previous evidence.
const storage = path.join(root, 'storage');
const workspace = path.join(root, 'workspace');
await mkdir(path.join(storage, 'preferences'), { recursive: true });
await mkdir(workspace);
await writeFile(path.join(workspace, 'SYNTHETIC.txt'), 'Isolated SOP acceptance workspace. No user documents.\n');
await writeFile(path.join(storage, 'preferences/preferences.json'), JSON.stringify({
  active_theme_id: 'pristine-light', active_language: 'zh', permission_mode: 'full',
  onboarding_completed: 'true', user_name: 'SOP test', user_avatar: '',
}));
const manifest = JSON.parse(await readFile(path.join(app, 'Contents/Resources/yunbao-build-info.json'), 'utf8'));
const modelRequests = [];
const commands = [];
const issues = [];
const networkDiagnostics = [];
let fixtureError;
const model = createServer(async (req, res) => {
  try {
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(req.headers.authorization, 'Bearer fixture-not-a-secret');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    assert.equal(body.model, 'workflow-fixture');
    const instruction = body.messages.find(item => item.role === 'user')?.content ?? '';
    const memory = String(body.messages[0]?.content).startsWith('# 任务\n你在维护一份「用户记忆」');
    const briefing = String(instruction).startsWith('# 角色\n你是用户桌面上一只可爱的小云宝');
    const stage = memory ? 'memory' : briefing ? 'briefing'
      : String(instruction).includes('SOP_FINISH') ? 'finish' : 'prepare';
    const workflow = stage === 'prepare' || stage === 'finish';
    modelRequests.push({ stage, instruction, stream: body.stream,
      toolResults: body.messages.filter(item => item.role === 'tool') });
    assert(modelRequests.length <= 10, 'Unexpected model loop');
    if (workflow) {
      assert.match(String(instruction), /SOP_(PREPARE|FINISH)/);
      assert.match(String(instruction), /SOP_USER_INPUT/);
      if (stage === 'finish') assert.match(String(instruction), /SOP_PREPARED/);
    }
    const toolResult = body.messages.find(item => item.role === 'tool');
    let message;
    let finish = 'stop';
    if (workflow && !toolResult) {
      const tool = body.tools.find(item => item.function.name.endsWith('list_dir'));
      assert(tool, 'Missing builtin list_dir');
      message = { role: 'assistant', content: null, tool_calls: [{
        id: `list-${stage}`, type: 'function', function: {
          name: tool.function.name, arguments: JSON.stringify({ path: '.' }),
        },
      }] };
      finish = 'tool_calls';
    } else {
      if (toolResult) assert.match(String(toolResult.content), /SYNTHETIC.txt/);
      message = { role: 'assistant', content: memory ? '本次为合成测试，无需沉淀用户偏好。'
        : briefing ? '本次仅为隔离 SOP 测试，没有真实活动或用户材料。'
        : stage === 'prepare' ? 'SOP_PREPARED：已检查隔离工作区，等待人工确认。'
          : 'SOP_FINISHED：已沿用前一步产出并在同一工作区完成。' };
    }
    const common = { id: `workflow-${modelRequests.length}`, model: body.model, created: 1 };
    if (body.stream) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const delta = message.tool_calls ? { role: 'assistant', tool_calls: message.tool_calls.map((item, index) => ({ index, ...item })) } : message;
      res.write(`data: ${JSON.stringify({ ...common, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ ...common, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: finish }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ...common, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finish }] }));
    }
  } catch (error) {
    fixtureError = error;
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: String(error) } }));
  }
});
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' };
const ui = createServer(async (req, res) => {
  const target = path.resolve(dist, `.${decodeURIComponent(new URL(req.url, 'http://local').pathname === '/' ? '/index.html' : new URL(req.url, 'http://local').pathname)}`);
  if (!target.startsWith(`${path.resolve(dist)}${path.sep}`)) { res.writeHead(403); res.end(); return; }
  try {
    const data = await readFile(target);
    res.writeHead(200, { 'Content-Type': mime[path.extname(target)] ?? 'application/octet-stream' });
    res.end(data);
  } catch (error) {
    if (error.code !== 'ENOENT') issues.push(`asset: ${error.message}`);
    res.writeHead(404); res.end();
  }
});
model.listen(0, '127.0.0.1');
ui.listen(0, '127.0.0.1');
await Promise.all([once(model, 'listening'), once(ui, 'listening')]);
const modelId = 'custom-workflow-fixture';
await writeFile(path.join(storage, 'models.json'), JSON.stringify({
  active_model_id: modelId, api_keys: { custom: 'fixture-not-a-secret' }, custom_models: [{
    id: modelId, name: 'Isolated SOP model', provider_id: 'custom', model_kind: 'chat',
    api_model: 'workflow-fixture', base_url: `http://127.0.0.1:${model.address().port}/v1`, capabilities: ['text', 'tools'],
  }],
}));
// Reserve an unused port before launching our own child. Never use 8124/8125/8300/8400.
const reservation = createServer();
reservation.listen(0, '127.0.0.1');
await once(reservation, 'listening');
const port = reservation.address().port;
await new Promise(resolve => reservation.close(resolve));
const token = randomUUID();
const origin = `http://127.0.0.1:${ui.address().port}`;
// Keep Home unchanged, but deny reading its content except this run's evidence and
// the supplied bundle. This also blocks automatic Claude/cc-switch imports.
// Only our synthetic model is reachable; startup catalog/CLI downloads and
// calls to the formal sidecar are denied by the OS, including child processes.
const sandboxProfile = `(version 1)
(allow default)
(deny file-read-data
  (require-all (subpath ${JSON.stringify(await realpath(homedir()))})
    (require-not (subpath ${JSON.stringify(await realpath(app))}))
    (require-not (subpath ${JSON.stringify(await realpath(root))}))))
(deny file-write*
  (require-all (subpath ${JSON.stringify(await realpath(homedir()))})
    (require-not (subpath ${JSON.stringify(await realpath(root))}))))
(deny file-write* (subpath ${JSON.stringify(await realpath(app))}))
(deny network-outbound (require-not (remote ip "localhost:${model.address().port}")))
`;
const sandboxPath = path.join(root, 'sidecar.sb');
await writeFile(sandboxPath, sandboxProfile);
const inheritedNames = new Set(['PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'HOME', 'USER', 'LOGNAME']);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => inheritedNames.has(key)));
const sidecar = spawn('/usr/bin/sandbox-exec', ['-f', sandboxPath, path.join(app, 'Contents/MacOS/orchestrator')], {
  cwd: root, env: { ...env, YUNBAO_STORAGE_DIR: storage, CLUTCH_RUN_HISTORY_DIR: path.join(storage, 'sessions'),
    CLUTCH_MODELS_CONFIG: path.join(storage, 'models.json'), YUNBAO_USE_KEYCHAIN: '0',
    YUNBAO_SIDECAR_PORT: String(port), YUNBAO_SIDECAR_TOKEN: token }, stdio: ['ignore', 'pipe', 'pipe'],
});
const log = createWriteStream(path.join(root, 'sidecar.log'));
sidecar.stdout.pipe(log, { end: false });
sidecar.stderr.pipe(log, { end: false });
const request = async (endpoint, data) => {
  const response = await fetch(`http://127.0.0.1:${port}${endpoint}`, {
    method: data ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(20000),
  });
  const result = await response.json();
  assert(response.ok, `${endpoint}: ${JSON.stringify(result)}`);
  return result;
};
let browser;
let context;
let page;
let result;
let failure;
try {
  await expect.poll(async () => {
    assert.equal(sidecar.exitCode, null, 'Frozen sidecar exited');
    try { return (await request('/health')).status; }
    catch (error) { if (error.cause?.code === 'ECONNREFUSED') return 'starting'; throw error; }
  }, { timeout: 30000 }).toBe('ok');
  assert.equal((await request('/api/models/config')).active_model_id, modelId);
  const selectedWorkspace = await request('/api/workspaces', { path: workspace });
  browser = await ({ chromium, webkit }[engine]).launch();
  context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    if (!['localhost', '127.0.0.1'].includes(url.hostname) || url.port !== '8125') {
      issues.push(`Blocked unexpected UI request: ${url.origin}${url.pathname}`);
      return route.abort('blockedbyclient');
    }
    const response = await route.fetch({ url: `http://127.0.0.1:${port}${url.pathname}${url.search}`,
      headers: { ...route.request().headers(), Authorization: `Bearer ${token}` } });
    if (url.pathname === '/api/workstation/focus') networkDiagnostics.push({ event: 'focus-response',
      time: Date.now(), method: route.request().method(), status: response.status(),
      origin: route.request().headers().origin, headers: response.headers() });
    if (response.status() >= 500) issues.push(`Sidecar ${response.status()}: ${url.pathname}`);
    await route.fulfill({ response, headers: { ...response.headers(), 'access-control-allow-origin': '*' } });
  });
  await context.addInitScript(({ port, token, origin }) => {
    // A newly opened page starts at opaque about:blank, which has no storage.
    if (location.origin !== origin) return;
    localStorage.setItem('workspace_lang', 'zh');
    const NativeWebSocket = window.WebSocket;
    window.WebSocket = class extends NativeWebSocket {
      constructor(address, protocols) {
        const url = new URL(address, location.href);
        if (['localhost', '127.0.0.1'].includes(url.hostname) && url.port === '8125') {
          url.hostname = '127.0.0.1'; url.port = String(port); url.searchParams.set('token', token);
        } else throw new Error('Unexpected WebSocket destination');
        super(url.toString(), protocols);
      }
    };
  }, { port, token, origin });
  context.on('page', openedPage => {
    openedPage.setDefaultTimeout(15000);
    openedPage.on('pageerror', error => {
      issues.push(error.message);
      networkDiagnostics.push({ event: 'pageerror', time: Date.now(), message: error.message, stack: error.stack });
    });
    openedPage.on('requestfailed', request => networkDiagnostics.push({ event: 'requestfailed',
      time: Date.now(), url: request.url().replace(/token=[^&]+/, 'token=redacted'), failure: request.failure() }));
    openedPage.on('websocket', socket => {
      socket.on('framesent', frame => {
        const payload = JSON.parse(String(frame.payload));
        if (payload.action) commands.push(payload);
      });
      socket.on('framereceived', frame => {
        const payload = JSON.parse(String(frame.payload));
        if (payload.event === 'error') issues.push(`${payload.data.code}: ${payload.data.message}`);
      });
    });
  });
  page = await context.newPage();
  await page.goto(origin);
  await page.getByTestId('nav-workflows').click();
  await page.getByTestId('workflow-create').click();
  await page.getByRole('dialog').locator('input').fill('SOP isolated closure');
  await page.getByTestId('workflow-create-save').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('tab', { name: 'JSON', exact: true }).click();
  const editor = page.locator('.g2-workflow-json-editor');
  const draft = JSON.parse(await editor.inputValue());
  draft.nodes = [
    { id: 'prepare', type: 'agent_task', data: { label: '合成准备', agent: 'clutch-agent', instruction: 'SOP_PREPARE: list the isolated workspace and prepare a short result.' } },
    { id: 'approval', type: 'human_gate', data: { label: '人工确认后继续' } },
    { id: 'finish', type: 'agent_task', data: { label: '合成收尾', agent: 'clutch-agent', instruction: 'SOP_FINISH: use the approved upstream result and finish.' } },
    { id: 'end', type: 'end', data: { label: '完成' } },
  ];
  draft.edges = [{ id: 's', source: 'start', target: 'prepare' }, { id: 'p', source: 'prepare', target: 'approval' },
    { id: 'a', source: 'approval', target: 'finish' }, { id: 'f', source: 'finish', target: 'end' }];
  await editor.fill(JSON.stringify(draft, null, 2));
  await page.getByTestId('workflow-use-in-chat').click();
  await expect(page.getByTestId('chat-input')).toBeVisible();
  const saved = await request(`/api/workflows/user/${draft.id}`);
  assert.deepEqual(saved.workflow.nodes, draft.nodes);
  await page.getByTestId('chat-input').fill('SOP_USER_INPUT: run only this synthetic workflow, pause for confirmation, then finish.');
  await page.getByTestId('chat-send').click();
  const host = page.locator('.g2-chat-feed-host[data-active-run-id]');
  const runId = await host.getAttribute('data-active-run-id');
  assert(runId);
  await expect(page.getByTestId('approval-approve-once')).toBeVisible({ timeout: 30000 });
  await page.screenshot({ path: path.join(root, 'awaiting-human.png') });
  const { state: paused } = await request(`/api/runs/${runId}/state`);
  assert.equal(paused.status, 'awaiting_human');
  assert.equal(modelRequests.filter(item => item.stage === 'finish').length, 0, 'Do not run downstream before approval');
  await page.getByTestId('approval-approve-once').click();
  await expect.poll(async () => (await request(`/api/runs/${runId}/state`)).state.status, { timeout: 30000 }).toBe('passed');
  await expect(page.getByTestId('approval-approve-once')).toHaveCount(0);
  await expect(page.getByText('SOP_FINISHED：已沿用前一步产出并在同一工作区完成。', { exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(root, 'completed.png') });
  // Cold-mount another App page and reopen the exact saved sidebar session.
  // Do not reload the old document: WebKit reports even caught visibilitychange
  // fetches as CORS page errors while unloading (reproduced without App code).
  // This verifies persisted readback, not native-window restart behavior.
  page = await context.newPage();
  await page.goto(origin);
  await page.getByTestId(`sidebar-session-${runId}`).click();
  await expect(page.locator('.g2-chat-feed-host[data-active-run-id]')).toHaveAttribute('data-active-run-id', runId);
  await expect(page.getByText('SOP_FINISHED：已沿用前一步产出并在同一工作区完成。', { exact: true })).toBeVisible();
  await expect(page.getByTestId('approval-approve-once')).toHaveCount(0);
  await page.screenshot({ path: path.join(root, 'reopened.png') });
  const { state: completed } = await request(`/api/runs/${runId}/state`);
  assert.equal(completed.workflow_id, draft.id);
  assert.equal((await request('/api/models/config')).active_model_id, modelId);
  result = { status: 'PASS', engine, manifest, selectedWorkspace, runId, workflowId: draft.id, commands,
    paused, completed, modelRequests, networkDiagnostics, limits: 'Frozen production UI/backend; browser host; synthetic HTTP model; isolated storage. Not native App or real-model acceptance.' };
} catch (error) {
  failure = error;
  console.error(String(error));
  if (page) {
    await page.screenshot({ path: path.join(root, 'failure.png') });
    await writeFile(path.join(root, 'failure-dom.txt'), await page.locator('body').innerText());
  }
} finally {
  // The App polls while it is mounted. Block new network requests before
  // removing the redirect so cleanup can never fall through to formal 8125.
  if (context) {
    await context.setOffline(true);
    await context.unrouteAll({ behavior: 'wait' });
  }
  if (browser) await browser.close();
  if (sidecar.exitCode === null) { sidecar.kill('SIGTERM'); await once(sidecar, 'exit'); }
  log.end();
  for (const server of [ui, model]) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  // Include late startup/background requests before deciding PASS.
  if (!failure) {
    try {
      if (fixtureError) throw fixtureError;
      assert.equal(modelRequests.filter(item => item.stage === 'prepare').length, 2);
      assert.equal(modelRequests.filter(item => item.stage === 'finish').length, 2);
      assert.equal(issues.length, 0, issues.join('\n'));
    } catch (error) { failure = error; }
  }
  await writeFile(path.join(root, 'result.json'), JSON.stringify(failure ? { status: 'FAIL', error: String(failure), fixtureError: String(fixtureError ?? ''), modelRequests, commands, issues, networkDiagnostics } : result, null, 2));
}
if (failure) throw failure;
console.log(JSON.stringify({ status: result.status, engine, runId: result.runId, evidence: path.join(root, 'result.json') }));

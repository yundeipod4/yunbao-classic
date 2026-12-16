import { expect, test, type Page, type Route } from '@playwright/test';

const base = process.env.YUNBAO_EXPERTS_TEST_URL ?? 'http://127.0.0.1:3000';
const role = (id: string, name: string, avatar: string) => ({ id, name, avatar, profileKind: 'expert', description: '业务判断与可核对证据', markdownDoc: '## 工作方式\n先核对，再交付。', lastModified: '', deliverables: [] });

/** Full production App + production Port/Composer/ChatFeed. Only network boundaries are scripted. */
async function mount(page: Page, mode: 'success' | 'unknown' | 'host-conflict' | 'hold' = 'success', theme = 'light', active = false,
  human?: 'question' | 'approval' | 'rejected' | 'unknown' | 'hold' | 'next-question',
  steer?: 'success' | 'unknown' | 'hold' | 'rejected' | 'unconfirmed',
  continuation?: 'success' | 'unknown' | 'hold' | 'rejected' | 'unconfirmed',
  memberStop?: 'success' | 'unknown' | 'hold') {
  const posts: any[] = [], reads: string[] = [], mutations: string[] = [], socketWrites: string[] = [], errors: string[] = [];
  let accepted: any = null, held: Route | null = null, failSource = false;
  let stopped = false;
  const stopPosts: any[] = [];
  const memberStopPosts: any[] = [], memberStopReads: string[] = [];
  let memberStopped = false, heldMemberStop: Route | null = null;
  const memberId = '2c716b9f-b42c-4105-8433-5a9c9c8aa1e1';
  let memberReadStatus: 'interrupted' | 'cancelled' | undefined;
  const responsePosts: any[] = [], responseReads: string[] = [];
  let humanResolved = false, secondQuestion = false, heldResponse: Route | null = null;
  const steerPosts: any[] = [], steerReads: string[] = [], deliveredSteers: any[] = [];
  let heldSteer: Route | null = null;
  const continuationPosts: any[] = [], continuationReads: string[] = [];
  let continuationSource: any = null, heldContinuation: Route | null = null;
  const turnId = 'ca8c7092-285a-4a8c-b708-638f0bc80824';
  // Hold only the scripted network observation open. Production App, command
  // HTTP client, Port, reducer and Composer remain untouched.
  if (steer || continuation || memberStop) await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const response = await fetch(...args);
      if (!String(args[0]).includes('/runtime/watch')) return response;
      const seed = await response.text();
      return new Response(new ReadableStream({ start(controller) {
        let closed = false;
        const close = () => { if (!closed) { closed = true; controller.close(); } };
        controller.enqueue(new TextEncoder().encode(seed));
        (window as any).__nativeWatch = { frame: (event: unknown) => controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n')),
          close, fail: () => { closed = true; controller.error(new Error('Scripted original observation EOF')); } };
        args[1]?.signal?.addEventListener('abort', close, { once: true });
      } }), { headers: { 'Content-Type': 'application/x-ndjson' } });
    };
  });
  const executionId = active ? '731206bb-45c6-4b03-a6ae-7b6f05e576c1' : 'execution';
  const interaction = () => ({ missionId: 'original-mission', executionId, interactionId: secondQuestion ? 'next-question' : 'original-question',
    interaction: human === 'approval' ? { kind: 'approval', title: '确认工具操作', prompt: '只批准本次工具操作',
      approveOption: '允许本次', options: [{ label: '允许本次' }, { label: '拒绝' }], data: { toolName: 'edit', path: 'design.md' } }
      : { kind: 'question', title: '确认范围', questions: [
        { header: '范围', question: secondQuestion ? '继续检查哪些目录？' : '处理哪些目录？', kind: 'multiple_choice', options: [{ label: '目录 A' }, { label: '目录 B' }] },
        { header: '用途', question: '用于什么？', kind: 'text', options: [] },
      ] } });
  const responseOperation = () => ({ requestId: responsePosts.at(-1).request_id, kind: 'respond', state: 'applied',
    result: { executionId, interactionId: responsePosts.at(-1).interaction_id } });
  const applyResponse = () => { humanResolved = true; if (human === 'next-question') { secondQuestion = true; humanResolved = false; } };
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/ws/runs/**', socket => socket.onMessage(message => socketWrites.push(String(message))));
  const workspace = { id: 'project', name: '本机验证项目', workspace_path: '/fixture/project' };
  const runtimeRef = () => ({ runtime: 'pragma', missionId: 'original-mission', workspacePath: workspace.workspace_path });
  const record = () => ({ run_id: accepted.runId, workspace_id: 'project', workspace_name: workspace.name, title: '核查设计', workflow_id: '', status: 'completed', started_at: '2026-10-07T01:00:00Z', runtime_ref: runtimeRef() });
  const source = (): any => continuationSource ?? ({ runId: accepted.runId, missionId: 'original-mission', workspacePath: workspace.workspace_path,
    permissionMode: accepted.request.permission_mode, commandExecution: accepted.request.command_execution, scope: { kind: 'root' },
    execution: { executionId, rootInvocationId: 'lead', status: stopped ? 'cancelled' : active ? 'running' : 'succeeded', lastAppliedSequence: 2 },
    invocations: [{ invocationId: 'lead', contextId: 'context', status: stopped ? 'cancelled' : active ? 'running' : 'succeeded' },
      ...(memberStop ? [
        { invocationId: memberId, parentInvocationId: 'lead', contextId: 'member-context', agentId: 'agent', executorId: 'review',
          name: '云宝全栈交付专家', model: '精确模型 B', prompt: '核对当前接口', status: memberStopped ? 'interrupted' : 'waiting',
          ...(memberStopped ? { terminalText: '接口已读，本次调用由用户停止。' } : {}) },
        { invocationId: 'ba6cae4f-8ec2-48f3-98f1-cc27e4ff7e5f', parentInvocationId: 'lead', contextId: 'member-context', agentId: 'agent',
          executorId: 'review', name: '云宝全栈交付专家', model: '精确模型 B', prompt: '接着核对页面', status: 'queued' },
      ] : [])],
    histories: [{ invocationId: 'lead', contextId: 'context', messages: [{ sequence: 2, runId: 'model-run', message: { role: 'assistant', content: [{ type: 'text', text: '按原任务来源完成核查' }], stopReason: stopped ? 'aborted' : 'stop', timestamp: 2000 } }] }],
    acceptedUser: { messageId: accepted.request.request_id, text: accepted.request.prompt, time: '2026-10-07T01:00:00Z', attachments: accepted.request.attachments },
    ...(steer && !stopped ? { steerTarget: { executionId, turnId } } : {}),
    ...(steer ? { acceptedUsers: [{ messageId: accepted.request.request_id, text: accepted.request.prompt, time: '2026-10-07T01:00:00Z' },
      ...deliveredSteers.map(request => ({ messageId: request.request_id, text: request.prompt, time: '2026-10-08T01:00:00Z',
        steerTurnId: executionId, steerExecutionNumber: 1 }))] } : {}),
    pendingInteraction: human && !humanResolved ? interaction() : null,
    interactionReceipts: humanResolved ? [{ request: interaction(), response: responsePosts.at(-1).response,
      sequence: 5, time: '2026-10-07T01:00:02Z' }] : [], issues: [] });
  const reply = () => ({ run_id: accepted.runId, runtime: 'pragma', receipt: { missionId: 'original-mission', executionId, disposition: 'reserved' } });
  const requestedSource = (url: string) => {
    const query = new URL(url).searchParams;
    const invocationId = query.get('invocation_id');
    const root = source();
    if (!invocationId) return root;
    expect(query.get('execution_id')).toBe(executionId);
    const member = root.invocations.find((item: any) => item.invocationId === invocationId);
    expect(member).toBeDefined();
    if (memberReadStatus && invocationId === memberId) member.status = memberReadStatus;
    return { ...root, scope: { kind: 'invocation', invocationId }, invocations: [member],
      acceptedUser: null, pendingInteraction: null, interactionReceipts: [],
      histories: [{ invocationId, contextId: member.contextId, messages: [{ sequence: 1, runId: 'member-run',
        message: { role: 'user', content: member.prompt, timestamp: 1000 } }] }],
      memberPage: { nextBeforeCursor: null, complete: true, replayAnchors: [] } };
  };
  const memberOperation = () => ({ requestId: memberStopPosts.at(-1).request_id, kind: 'interrupt', state: 'applied',
    result: { executionId, invocationId: memberStopPosts.at(-1).invocation_id, outcome: 'interrupted' } });
  const steerOperation = () => ({ requestId: steerPosts.at(-1).request_id, kind: 'steer', state: 'applied',
    result: { executionId, turnId: steerPosts.at(-1).request_id, mode: 'steer' } });
  const nextExecutionId = '971584b8-c37d-41ca-9725-a5bd0f64f64e';
  const continuationOperation = () => ({ requestId: continuationPosts.at(-1).request_id, kind: 'send', state: 'applied',
    result: { executionId: nextExecutionId, turnId: continuationPosts.at(-1).request_id, mode: 'enqueue' } });
  const applyContinuation = () => {
    if (continuationSource) return;
    const previous = source(), request = continuationPosts.at(-1);
    continuationSource = { ...previous,
      execution: { executionId: nextExecutionId, rootInvocationId: 'next-lead', status: 'running', lastAppliedSequence: 1 },
      invocations: [{ invocationId: 'next-lead', contextId: 'context', status: 'running' }],
      histories: [{ invocationId: 'next-lead', contextId: 'context', messages: [] }],
      acceptedUsers: continuation === 'unconfirmed' ? [] : [{ messageId: request.request_id, text: request.prompt, time: '2026-10-08T01:00:00Z' }],
      acceptedUser: null, pendingInteraction: null,
      historyPage: { turns: [{ ...previous, acceptedUsers: [previous.acceptedUser] }], nextBeforeCursor: null, complete: true } };
  };
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (request.method() !== 'GET') mutations.push(path);
    if (path === '/api/preferences/language') return route.fulfill({ json: { active_language: 'zh' } });
    if (path === '/api/preferences') return route.fulfill({ json: { active_language: 'zh', active_theme_id: theme, onboarding_completed: true, expert_shortcut_ids: ['lead', 'review'] } });
    if (path === '/api/workstation/focus') return route.fulfill({ json: { ok: true } });
    if (path === '/api/agents') return route.fulfill({ json: { agents: [role('lead', '云宝研发专家', 'yunbao-form:f_00'), role('review', '云宝全栈交付专家', 'yunbao-form:f_05')] } });
    if (path === '/api/skills') return route.fulfill({ json: { skills: [], mounted_directories: [] } });
    if (path === '/api/models/config') return route.fulfill({ json: { active_model_id: 'model-a', models: [
      { id: 'model-a', name: '精确模型 A', provider_id: 'custom', available: true, model_kind: 'chat', reasoning_effort: 'low', reasoning_efforts_supported: ['low', 'high', 'max'], effective_capabilities: { tools: true, image: false, source: 'configured' }, request_transport: 'chat_completions' },
      { id: 'model-b', name: '精确模型 B', provider_id: 'custom', available: true, model_kind: 'chat', effective_capabilities: { tools: true, image: false, source: 'configured' }, request_transport: 'anthropic_messages' },
      { id: 'unknown', name: '未核对工具模型', provider_id: 'custom', available: true, model_kind: 'chat', effective_capabilities: { tools: null, image: false, source: 'unknown' }, request_transport: 'chat_completions' },
    ], providers: {}, provider_catalog: { providers: [], default_model_ids: { chat: 'model-a' } } } });
    if (path === '/api/workspaces') return route.fulfill({ json: { workspaces: [workspace], active_id: workspace.id } });
    if (path === '/api/workspace' || path === '/api/workspaces/project/activate') return route.fulfill({ json: workspace });
    if (path === '/api/workspace/tree') return route.fulfill({ json: { nodes: [{ name: 'design.md', path: '/fixture/project/design.md', type: 'file' }] } });
    if (path === '/api/workspace/search') return route.fulfill({ json: { files: [{ name: 'design.md', path: '/fixture/project/design.md', type: 'file' }], truncated: false } });
    if (path === '/api/workspace/git') return route.fulfill({ json: { is_git_repo: false, branch: null, branches: [], ahead: 0, behind: 0 } });
    if (path === '/api/runs/history') return route.fulfill({ json: { runs: accepted ? [record()] : [] } });
    if (path === '/api/shell-snapshots') return route.fulfill({ json: { snapshots: [] } });
    if (path.startsWith('/api/workflows/')) return route.fulfill({ json: { workflow_ids: [] } });
    if (path === '/api/expert-teams/tasks') {
      const body = request.postDataJSON(); posts.push(body);
      accepted = { request: body, runId: `run_${body.request_id.replaceAll('-', '')}` };
      if (mode === 'unknown') return route.abort();
      if (mode === 'host-conflict') return route.fulfill({ status: 409, json: { detail: { code: 'PRAGMA_HOST_FAILED', message: 'Host failed after accepting the original request' } } });
      if (mode === 'hold') { held = route; return; }
      return route.fulfill({ json: reply() });
    }
    if (path.endsWith('/runtime')) return route.fulfill({ json: { run_id: accepted.runId, runtime: 'pragma', runtime_ref: runtimeRef() } });
    if (path.endsWith('/runtime/commands')) {
      const request = route.request().postDataJSON();
      if (request.kind === 'interrupt' && request.invocation_id) {
        memberStopPosts.push(request);
        if (memberStop === 'unknown') return route.abort();
        if (memberStop === 'hold') { heldMemberStop = route; return; }
        memberStopped = true;
        return route.fulfill({ json: { operation: memberOperation() } });
      }
      if (request.kind === 'send') {
        continuationPosts.push(request);
        if (continuation === 'unknown') return route.abort();
        if (continuation === 'hold') { heldContinuation = route; return; }
        if (continuation === 'rejected' && continuationPosts.length === 1) return route.fulfill({ status: 409,
          json: { detail: { code: 'PRAGMA_CONTINUE_TARGET_CHANGED', message: '原继续目标已变化' } } });
        applyContinuation();
        return route.fulfill({ json: { operation: continuationOperation() } });
      }
      if (request.kind === 'steer') {
        steerPosts.push(request);
        if (steer === 'unknown') return route.abort();
        if (steer === 'hold') { heldSteer = route; return; }
        if (steer === 'rejected' && steerPosts.length === 1) return route.fulfill({ status: 409,
          json: { detail: { code: 'STEER_TARGET_CHANGED', message: '原补充目标已变化' } } });
        if (steer !== 'unconfirmed') deliveredSteers.push(request);
        return route.fulfill({ json: { operation: steerOperation() } });
      }
      if (request.kind === 'respond') {
        responsePosts.push(request);
        if (human === 'unknown') return route.abort();
        if (human === 'hold') { heldResponse = route; return; }
        if (human === 'rejected' && responsePosts.length === 1) return route.fulfill({ json: { operation: {
          requestId: request.request_id, kind: 'respond', state: 'rejected', error: { message: '原请求拒绝本次回应' },
        } } });
        applyResponse();
        return route.fulfill({ json: { operation: responseOperation() } });
      }
      stopPosts.push(request); stopped = true;
      return route.fulfill({ json: { operation: { requestId: request.request_id, kind: 'interrupt', state: 'applied' } } });
    }
    if (path.includes('/runtime/commands/')) {
      if (memberStopPosts.some(request => path.endsWith(request.request_id))) {
        memberStopReads.push(path); memberStopped = true;
        return route.fulfill({ json: memberOperation() });
      }
      if (continuationPosts.some(request => path.endsWith(request.request_id))) {
        continuationReads.push(path); applyContinuation(); return route.fulfill({ json: continuationOperation() });
      }
      if (steerPosts.some(request => path.endsWith(request.request_id))) {
        steerReads.push(path); deliveredSteers.push(steerPosts.at(-1)); return route.fulfill({ json: steerOperation() });
      }
      responseReads.push(path); applyResponse(); return route.fulfill({ json: responseOperation() });
    }
    if (path.endsWith('/runtime/watch')) return route.fulfill({ contentType: 'application/x-ndjson', body: [
      { kind: 'source', value: requestedSource(request.url()) }, { kind: 'mission', value: { type: 'watch.ready' } },
    ].map(event => JSON.stringify(event) + '\n').join('') });
    if (path.endsWith('/runtime/source')) {
      reads.push(path);
      return failSource ? route.fulfill({ status: 503, json: { detail: { message: '原来源暂不可读' } } }) : route.fulfill({ json: requestedSource(request.url()) });
    }
    return route.fulfill({ status: 404, json: { detail: { message: `unused fixture endpoint: ${path}` } } });
  });
  await page.route('**/health', route => route.fulfill({ json: { status: 'ok' } }));
  await page.route('**/team-entry-fixture', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><meta charset="utf-8"><body><main id="sample"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    localStorage.setItem('workspace_lang','zh');localStorage.setItem('clutch_active_agent_id','clutch-agent');await import('/src/index.css');
    const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {default:App}=await import('/src/App.tsx');
    createRoot(document.getElementById('sample')).render(React.createElement(React.StrictMode,null,React.createElement(App)));
    </script></body></html>` }));
  await page.goto(`${base}/team-entry-fixture`);
  await expect(page.locator('.g2-workbench-grid')).toBeVisible();
  await expect(page.getByRole('button', { name: '选专家' })).toBeVisible();
  return { posts, reads, mutations, socketWrites, errors, stopPosts, responsePosts, responseReads, steerPosts, steerReads, continuationPosts, continuationReads,
    memberStopPosts, memberStopReads, memberId,
    finishMemberBeforeRoot(status: 'interrupted' | 'cancelled') { memberReadStatus = status; },
    loadHistory: async (count: number) => {
      const current = source();
      const turns = Array.from({ length: count }, (_, i) => ({
        execution: { ...current.execution, executionId: 'earlier-' + i, status: 'succeeded' },
        invocations: [{ ...current.invocations[0], status: 'succeeded' }],
        histories: [{ ...current.histories[0], messages: [{ sequence: 1, runId: 'old-model-' + i,
          message: { role: 'assistant', stopReason: 'stop', timestamp: 2000, content: [{ type: 'text', text: '历史回复 ' + i + '\n\n' + '合成专家记录。'.repeat(48) }] } }] }],
        acceptedUsers: [{ messageId: 'old-user-' + i, text: '合成问题 ' + i, time: '2026-10-06T01:00:00Z' }],
      }));
      continuationSource = { ...current, historyPage: { turns, nextBeforeCursor: null, complete: true } };
      await page.evaluate(value => (window as any).__nativeWatch.frame({ kind: 'source', value }), continuationSource);
    },
    releaseMemberStop: async () => { memberStopped = true; await heldMemberStop!.fulfill({ json: { operation: memberOperation() } }); },
    accepted: () => accepted, failSource: (value: boolean) => { failSource = value; },
    showMethodCitation: async (ambiguous = false, previousExecution = false) => {
      const value = source();
      value.skillReferences = [{ invocationId: 'member', contextId: 'member-context', sequence: 9, toolCallId: 'read',
        skillRead: { key: 'yunbao-builtin/ctyun-research', path: '/native/1/payload/references/workflows.md', relativePath: 'references/workflows.md',
          source: 'registered_skill_file', readAt: '2026-10-29', declaredVersion: null, bodyCharacters: 100,
          nativeRevision: { capabilityId: 'research', revision: 1, contentHash: 'original' } } }];
      if (ambiguous) value.skillReferences.push({ ...value.skillReferences[0], sequence: 10,
        skillRead: { ...value.skillReferences[0].skillRead, path: '/another/1/payload/references/workflows.md' } });
      value.histories[0].messages[0].message.content = [{ type: 'text', text: '方法依据见 workflows.md:3。' }];
      value.histories[0].messages[0].sequence = 11;
      value.execution.lastAppliedSequence = 11;
      if (previousExecution) {
        const older = structuredClone(value);
        older.execution.executionId = 'earlier-execution';
        value.historyPage = { turns: [older], nextBeforeCursor: null, complete: true };
        value.skillReferences = [];
      }
      continuationSource = value;
      await page.reload();
      await page.getByTestId(`sidebar-session-${accepted.runId}`).click();
      await expect(page.locator('.g2-markdown-file-link').last()).toBeVisible();
    },
    releaseResponse: async () => { applyResponse(); await heldResponse!.fulfill({ json: { operation: responseOperation() } }); },
    releaseSteer: async () => { deliveredSteers.push(steerPosts.at(-1)); await heldSteer!.fulfill({ json: { operation: steerOperation() } }); },
    releaseContinuation: async () => { applyContinuation(); await heldContinuation!.fulfill({ json: { operation: continuationOperation() } }); },
    finishContinuation: async (error?: string) => {
      await expect.poll(() => page.evaluate(() => Boolean((window as any).__nativeWatch))).toBe(true);
      continuationSource = { ...continuationSource, execution: { ...continuationSource.execution, status: 'succeeded', lastAppliedSequence: 4 },
        invocations: [{ invocationId: 'next-lead', contextId: 'context', status: 'succeeded' }],
        histories: [{ invocationId: 'next-lead', contextId: 'context', messages: [{ sequence: 4, runId: 'next-run',
          message: { role: 'assistant', content: [{ type: 'text', text: '新一轮原生结果' }], timestamp: 3000, stopReason: 'stop' } }] }] };
      if (error) {
        continuationSource.execution.status = 'failed';
        continuationSource.invocations[0] = { ...continuationSource.invocations[0], status: 'failed', error };
        continuationSource.histories = [];
      }
      await page.evaluate(value => {
        const error = value.invocations[0]?.error;
        if (error) (window as any).__nativeWatch.frame({ kind: 'output', value: {
          sourceEventId: 'first-rejected-attempt', executionId: value.execution.executionId,
          invocationId: value.execution.rootInvocationId, contextId: value.invocations[0].contextId,
          runId: 'next-run', source: { kind: 'runtime', sessionId: 'root' }, channel: 'message',
          occurredAt: '2026-10-07T01:00:02Z', value: { role: 'assistant', timestamp: 2000, stopReason: 'stop',
            content: [{ type: 'text', text: '纠正前不同的过长回答。此完成消息尚未通过原任务校验。' }] },
        } });
        if (error) (window as any).__nativeWatch.frame({ kind: 'output', value: {
          sourceEventId: 'rejected-live-answer', executionId: value.execution.executionId,
          invocationId: value.execution.rootInvocationId, contextId: value.invocations[0].contextId,
          runId: 'next-run', source: { kind: 'runtime', sessionId: 'root' }, channel: 'message',
          occurredAt: '2026-10-07T01:00:03Z', delta: error.split('\nRaw output:\n').slice(1).join('\nRaw output:\n'),
        } });
        (window as any).__nativeWatch.frame({ kind: 'source', value });
        (window as any).__nativeWatch.frame({ kind: 'done', value: { status: 'completed', observedStatus: value.execution.status } });
        (window as any).__nativeWatch.close();
      }, source());
    },
    finish: async () => { stopped = true; await page.evaluate(value => {
      (window as any).__nativeWatch.frame({ kind: 'source', value });
      (window as any).__nativeWatch.frame({ kind: 'done', value: { status: 'completed', observedStatus: 'cancelled' } });
      (window as any).__nativeWatch.close();
    }, source()); },
    release: async () => { await held!.fulfill({ json: reply() }); } };
}

async function prepare(page: Page) {
  await page.getByRole('button', { name: '选专家' }).click();
  await page.getByRole('menuitem', { name: '组队完成任务' }).click();
  const dialog = page.getByRole('dialog', { name: '组队完成任务' });
  await dialog.getByRole('combobox', { name: '协调专家', exact: true }).click();
  await page.getByRole('option', { name: '云宝研发专家', exact: true }).click();
  await dialog.getByText('云宝全栈交付专家', { exact: true }).click();
  await expect(dialog.getByRole('checkbox', { name: '云宝全栈交付专家' })).toBeChecked();
  await dialog.getByRole('combobox', { name: '云宝全栈交付专家的模型' }).click();
  await page.getByRole('option', { name: '精确模型 B', exact: true }).click();
  return dialog;
}

async function openEndedTask(page: Page, mode: Parameters<typeof mount>[6] = 'success', theme = 'light') {
  const state = await mount(page, 'success', theme, false, undefined, undefined, mode);
  await (await prepare(page)).getByRole('button', { name: '准备任务' }).click();
  await page.locator('textarea').first().fill('核查设计');
  await page.getByTestId('chat-send').click();
  await expect(page.getByText('按原任务来源完成核查', { exact: true })).toBeVisible();
  await expect(page.locator('textarea').first()).toHaveValue('');
  return state;
}

for (const theme of ['light', 'dark']) for (const previous of [false, true]) test(`original Skill reference opens through the existing preview with retained draft in ${theme}, previous=${previous}`, async ({ page }, info) => {
  const state = await openEndedTask(page, 'success', theme);
  const requests: string[] = [];
  let unavailable = false;
  await page.route('**/runtime/skill-source?*', route => {
    const url = new URL(route.request().url()); requests.push(url.pathname);
    expect(Object.fromEntries(url.searchParams)).toEqual({ execution_id: previous ? 'earlier-execution' : 'execution', invocation_id: 'member', sequence: '9' });
    return unavailable ? route.fulfill({ status: 404, json: { detail: { message: '原方法修订不可用，未改读新版本。' } } })
      : route.fulfill({ json: { name: 'references/workflows.md', content: '# 原科研方法\n\n原修订证据，不是当前版本。\n',
        key: 'yunbao-builtin/ctyun-research', nativeRevision: { capabilityId: 'research', revision: 1, contentHash: 'original' } } });
  });
  await state.showMethodCitation(false, previous);
  await page.locator('textarea').first().fill('保留的科研续办草稿');
  const link = page.locator('.g2-markdown-file-link[data-path-source="skill-source"]').last();
  await expect(link).toBeVisible();
  const mutationsBeforeOpen = [...state.mutations];
  await link.focus(); await page.keyboard.press('Enter');
  const preview = page.locator('[data-file-preview-owner="g2-file-preview"]');
  await expect(preview).toContainText('修订 1');
  await expect(preview.locator('[data-preview-line="3"]')).toContainText('原修订证据');
  await expect(page.locator('textarea').first()).toHaveValue('保留的科研续办草稿');
  await expect(preview.getByRole('button', { name: '在 Finder 中显示' })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath(`skill-reference-${theme}.png`) });
  unavailable = true;
  await preview.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(preview).toContainText('原方法修订不可用');
  expect(requests).toHaveLength(2);
  expect(state.mutations).toEqual(mutationsBeforeOpen);
});

test('ordinary expert answer opens the saved Skill return, refreshes the same call and preserves the draft', async ({page}) => {
  test.setTimeout(45_000);
  const state = await openEndedTask(page);
  const runId = state.accepted().runId;
  const body = 'Skill reference: exact/research\nSource: /package/references/workflows.md\n\n1|Original retained evidence. ./example.md\n检查文件头是否为 %PDF-，再决定读取方式。';
  const reads: unknown[] = [];
  let missing = false;
  await page.route('**/api/runs/history*', route => route.fulfill({json:{runs:[{
    run_id:runId,workspace_id:'project',title:'已保存来源验收',status:'completed',started_at:'2026-11-10T01:00:00Z',workflow_id:'',
  }]}}));
  await page.route(`**/api/runs/${runId}/runtime`, route => route.fulfill({json:{run_id:runId,runtime:'clutch',runtime_ref:null}}));
  await page.route(`**/api/runs/${runId}/state?message_page=1`, route => route.fulfill({json:{run_id:runId,state:{
    run_id:runId,workflow_id:'',status:'idle',active_agent:'云宝助手',messages:[
      {id:'read',agent:'Assistant',turnId:'read-turn',text:'',toolSteps:[{id:'read-call',kind:'read',tool:'clutch-tools__read_skill',title:'Read method',status:'completed',
        arguments:{key:'exact/research'},skillRead:{key:'exact/research',path:'/package/references/workflows.md',readAt:'2026-11-10',declaredVersion:null,bodyCharacters:body.length,source:'registered_skill_file'},
        result:{status:'complete',characters:body.length,retainedCharacters:body.length,turnId:'read-turn'}}],
        contentBlocks:[{id:'tool',seq:0,kind:'tool',toolStepId:'read-call',lifecycle:'sealed'}]},
      {id:'answer',agent:'Assistant',turnId:'answer-turn',text:'参照 workflows.md。'},
    ],terminal_logs:[],changed_files:[],pending_chat_queue:[],pending_subtasks:[],background_jobs:[],
  }}}));
  await page.route(`**/api/runs/${runId}/tool-result`, route => {
    reads.push(route.request().postDataJSON());
    return missing ? route.fulfill({status:404,json:{detail:{message:'原回执不可用'}}})
      : route.fulfill({json:{data:{result:{text:body}},limitations:[]}});
  });
  await page.reload();
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {configurable:true,
    value:{writeText:async (value:string) => { (window as any).copiedResult = value; }}}));
  await page.getByTestId(`sidebar-session-${runId}`).click();
  await page.locator('textarea').first().fill('保留当前稿');
  const citation = page.locator('[data-path-source="skill-result"]');
  await expect(citation).toBeVisible();
  await citation.click();
  const preview = page.locator('[data-file-preview-owner="g2-file-preview"]');
  await expect(preview).toContainText('已保存的工具返回');
  await expect(preview).toContainText('Original retained evidence.');
  await expect(preview).toContainText('检查文件头是否为 %PDF-，再决定读取方式。');
  await preview.getByRole('button',{name:'更多操作',exact:true}).click();
  const menuGeometry = await page.evaluate(() => {
    const menu = document.querySelector('.g2-file-preview-menu')!;
    const ancestors = [];
    for (let item = menu.parentElement; item; item = item.parentElement) {
      const css = getComputedStyle(item);
      if (css.transform !== 'none' || css.filter !== 'none' || css.backdropFilter !== 'none' || css.contain !== 'none')
        ancestors.push({className:item.className,transform:css.transform,filter:css.filter,backdropFilter:css.backdropFilter,contain:css.contain});
    }
    return {rect:menu.getBoundingClientRect().toJSON(),viewport:[innerWidth,innerHeight],style:menu.getAttribute('style'),ancestors};
  });
  await test.info().attach('preview-menu-geometry', {contentType:'application/json',body:JSON.stringify(menuGeometry)});
  expect(menuGeometry.rect.right, JSON.stringify(menuGeometry)).toBeLessThanOrEqual(menuGeometry.viewport[0]);
  await page.getByRole('menuitem',{name:'复制',exact:true}).click();
  expect(await page.evaluate(() => (window as any).copiedResult)).toBe(body);
  await expect(preview.locator('.g2-markdown-file-link')).toHaveCount(0);
  await expect(preview.getByRole('button',{name:'在 Finder 中显示'})).toHaveCount(0);
  await expect(page.locator('textarea').first()).toHaveValue('保留当前稿');
  await preview.getByRole('button',{name:'刷新',exact:true}).click();
  await expect.poll(() => reads.length).toBe(2);
  expect(reads).toEqual(Array(2).fill({kind:'tool',run_id:runId,turn_id:'read-turn',tool_id:'read-call'}));
  missing = true;
  await preview.getByRole('button',{name:'刷新',exact:true}).click();
  await expect(preview).toContainText('原回执不可用');
  await expect(page.locator('textarea').first()).toHaveValue('保留当前稿');
});

test('same-name Skill references show ambiguity without requesting a guessed source', async ({ page }) => {
  const state = await openEndedTask(page);
  const requests: string[] = [];
  page.on('request', request => { if (request.url().includes('/runtime/skill-source')) requests.push(request.url()); });
  await state.showMethodCitation(true);
  await page.locator('.g2-markdown-file-link[data-path-source="ambiguous"]').click();
  await expect(page.getByText(/找到多个候选「workflows.md」/)).toBeVisible();
  expect(requests).toEqual([]);
});

async function openMemberTask(page: Page, mode: 'success' | 'unknown' | 'hold', theme = 'light') {
  const state = await mount(page, 'success', theme, true, undefined, undefined, undefined, mode);
  await (await prepare(page)).getByRole('button', { name: '准备任务' }).click();
  await page.locator('textarea').first().fill('核查设计');
  await page.getByTestId('chat-send').click();
  await page.getByTestId('dock-work-tab-subtasks').click();
  await expect(page.getByTestId('subagent-grid').locator('article')).toHaveCount(2);
  return state;
}

for (const theme of ['light', 'dark']) test(`full App member-local stop preserves siblings and Kimi detail in ${theme}`, async ({ page }, info) => {
  const state = await openMemberTask(page, 'success', theme);
  if (theme === 'dark') await page.setViewportSize({ width: 380, height: 620 });
  await page.getByTestId('subagent-grid').locator('article').first().getByRole('button').click();
  const detail = page.locator('[data-testid^="agent-detail-"]');
  await expect(detail.getByText('核对当前接口', { exact: true })).toBeVisible();
  await expect(detail.getByRole('button', { name: '停止本次调用', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath(`member-detail-${theme}.png`) });
  await detail.getByRole('button', { name: '停止本次调用', exact: true }).click();
  await expect(detail).toHaveAttribute('data-agent-state', 'stopped');
  await expect(detail.getByText('已停止', { exact: true })).toBeVisible();
  await expect(detail.getByRole('button', { name: '停止本次调用', exact: true })).toHaveCount(0);
  expect(state.memberStopPosts).toEqual([{ kind: 'interrupt', request_id: expect.any(String),
    execution_id: '731206bb-45c6-4b03-a6ae-7b6f05e576c1', invocation_id: state.memberId }]);
  expect(state.stopPosts).toEqual([]);
  expect(state.socketWrites).toEqual([]);
  expect(state.errors).toEqual([]);
  // The task remains running; another call of the same expert remains queued.
  await page.getByRole('button', { name: '关闭标签页', exact: true }).click();
  await page.getByTestId('dock-work-tab-subtasks').click();
  await expect(page.getByTestId('subagent-grid').locator('article[data-testid*="ba6cae4f-8ec2-48f3-98f1-cc27e4ff7e5f"]')).toHaveAttribute('data-agent-state', 'queued');
  await expect(page.getByTestId('chat-stop')).toBeEnabled();
});

for (const terminal of ['interrupted', 'cancelled'] as const) test(`member detail receives ${terminal} before root refresh`, async ({ page }) => {
  const state = await openMemberTask(page, 'success');
  state.finishMemberBeforeRoot(terminal);
  await page.getByTestId('subagent-grid').locator('article').first().getByRole('button').click();
  const detail = page.locator('[data-testid^="agent-detail-"]');
  await expect(detail).toHaveAttribute('data-agent-state', terminal === 'interrupted' ? 'stopped' : 'cancelled', { timeout: 3500 });
  await expect(detail.getByRole('button', { name: '停止本次调用', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('chat-stop')).toBeEnabled();
  expect(state.memberStopPosts).toEqual([]);
  expect(state.stopPosts).toEqual([]);
});

test('full App unknown member stop survives detail changes and only checks its original receipt', async ({ page }) => {
  const state = await openMemberTask(page, 'unknown');
  const cards = page.getByTestId('subagent-grid').locator('article');
  await cards.first().getByRole('button').click();
  const detail = page.locator('[data-testid^="agent-detail-"]');
  await detail.getByRole('button', { name: '停止本次调用', exact: true }).click();
  await expect(detail.getByRole('alert')).toContainText('回执尚未确认');
  await page.getByTestId('dock-work-tab-subtasks').click();
  await cards.nth(1).getByRole('button').click();
  await expect(detail.getByText('接着核对页面', { exact: true })).toBeVisible();
  await expect(detail.getByRole('alert')).toHaveCount(0);
  await cards.first().getByRole('button').click();
  await detail.getByRole('button', { name: '核对停止结果', exact: true }).click();
  await expect(detail).toHaveAttribute('data-agent-state', 'stopped');
  expect(state.memberStopPosts).toHaveLength(1);
  expect(state.memberStopReads).toEqual([expect.stringContaining(state.memberStopPosts[0].request_id)]);
  expect(state.stopPosts).toEqual([]);
});

test('full App a late member receipt cannot replace the currently inspected next call', async ({ page }) => {
  const state = await openMemberTask(page, 'hold');
  const cards = page.getByTestId('subagent-grid').locator('article');
  await cards.first().getByRole('button').click();
  const detail = page.locator('[data-testid^="agent-detail-"]');
  await detail.getByRole('button', { name: '停止本次调用', exact: true }).click();
  await expect(detail.getByRole('button', { name: '停止本次调用', exact: true })).toBeDisabled();
  await page.getByTestId('dock-work-tab-subtasks').click();
  await cards.nth(1).getByRole('button').click();
  await state.releaseMemberStop();
  await expect(detail).toHaveAttribute('data-agent-state', 'queued');
  await expect(detail.getByText('接着核对页面', { exact: true })).toBeVisible();
  await expect(page.getByTestId('subagent-grid').locator(`article[data-testid*="${state.memberId}"]`)).toHaveAttribute('data-agent-state', 'stopped');
  expect(state.memberStopPosts).toHaveLength(1);
  expect(state.stopPosts).toEqual([]);
});

for (const theme of ['light', 'dark']) test(`full App discloses failed native answer once and keeps the same task continuable in ${theme}`, async ({ page }, info) => {
  const state = await openEndedTask(page, 'success', theme);
  if (theme === 'dark') await page.setViewportSize({ width: 380, height: 620 });
  const input = page.locator('textarea').first();
  await input.fill('保留依据，给出短答');
  await page.getByTestId('chat-send').click();
  await expect(page.getByTestId('chat-stop')).toBeEnabled();
  const error = 'Final answer exceeds 180 characters.\nRaw output:\n虚构材料原文：' + '原始依据。'.repeat(60) + '原文结尾。';
  await state.finishContinuation(error);
  const failure = page.locator('.g2-message-error');
  const disclosure = failure.locator('details');
  await expect(failure).toHaveCount(1);
  await expect(failure.getByText('回答为 312 字，超过 180 字限制。可在当前任务中继续调整。', { exact: true })).toBeVisible();
  await expect(page.getByText(error, { exact: true })).toBeHidden();
  await expect(page.getByText(/虚构材料原文：原始依据/u)).toHaveCount(1);
  await expect(page.getByText('纠正前不同的过长回答。此完成消息尚未通过原任务校验。', { exact: true })).toHaveCount(0);
  await disclosure.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(disclosure).toHaveAttribute('open', '');
  await expect(disclosure).toContainText('原文结尾。');
  await page.keyboard.press('Enter');
  await expect(disclosure).not.toHaveAttribute('open');
  await expect(page.getByText('新一轮原生结果', { exact: true })).toHaveCount(0);
  await input.fill('继续核对原证据');
  await expect(page.getByTestId('chat-send')).toBeEnabled();
  await expect(page.getByTestId('chat-send')).toHaveAccessibleName('继续任务');
  await disclosure.locator('summary').click();
  await expect(disclosure).toHaveAttribute('open', '');
  await disclosure.locator('summary').click();
  await expect(disclosure.locator('summary')).toBeInViewport();
  expect(await failure.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(input).toHaveValue('继续核对原证据');
  expect(await failure.evaluate(element => element.getBoundingClientRect().left)).toBeGreaterThanOrEqual(0);
  expect(await page.locator('.g2-chat-feed-host.is-active').evaluate(element => element.scrollLeft)).toBe(0);
  await page.screenshot({ path: info.outputPath('failed-response.png') });
  await page.getByTestId('chat-send').click();
  await expect.poll(() => state.continuationPosts.length).toBe(2);
  expect(state.continuationPosts[1].prompt).toBe('继续核对原证据');
  expect(state.posts).toHaveLength(1);
  expect(state.errors).toEqual([]);
});

for (const theme of ['light', 'dark']) test(`full App response limit follows preparation and continuation in ${theme}`, async ({ page }, info) => {
  const state = await mount(page, 'success', theme, false, undefined, undefined, 'success');
  const limit = page.getByRole('combobox', { name: '本次回复篇幅' });
  await expect(limit).toHaveCount(0);
  await (await prepare(page)).getByRole('button', { name: '准备任务' }).click();
  const bar = page.locator('.g2-composer-configuration');
  await expect(limit).toBeVisible();
  const rows = await bar.evaluate(node => [...node.querySelectorAll('.g2-expert-trigger, .g2-select__trigger, .g2-permission-pill')]
    .map(item => item.getBoundingClientRect().top + item.getBoundingClientRect().height / 2));
  expect(rows).toHaveLength(3);
  expect(Math.max(...rows) - Math.min(...rows)).toBeLessThan(2);
  await limit.click();
  await page.getByRole('option', { name: '简要 · 300 字符', exact: true }).click();
  await page.locator('textarea').first().fill('只依据虚构科研材料汇总');
  await page.getByTestId('chat-send').click();
  await expect(page.getByText('按原任务来源完成核查', { exact: true })).toBeVisible();
  expect(state.posts[0]).toMatchObject({ response_max_chars: 300, prompt: '只依据虚构科研材料汇总' });
  await expect(limit).toContainText('篇幅不限');
  if (theme === 'dark') await page.setViewportSize({ width: 380, height: 620 });
  await limit.click();
  await page.getByRole('option', { name: '极简 · 180 字符', exact: true }).click();
  await expect(limit).toBeInViewport();
  await expect(page.getByTestId('chat-send')).toBeInViewport();
  await page.locator('textarea').first().fill('沿原任务核对退出码和设备归属');
  await page.screenshot({ path: info.outputPath(`response-limit-${theme}.png`) });
  await page.getByTestId('chat-send').click();
  await expect(page.locator('textarea').first()).toHaveValue('');
  expect(state.continuationPosts).toEqual([{ kind: 'send', request_id: expect.any(String), execution_id: 'execution',
    prompt: '沿原任务核对退出码和设备归属', response_max_chars: 180 }]);
  await expect(limit).toBeDisabled();
  await state.finishContinuation();
  await expect(limit).toBeEnabled();
  await expect(limit).toContainText('篇幅不限');
  expect(state.posts).toHaveLength(1);
  expect(state.errors).toEqual([]);
});

for (const theme of ['light', 'dark']) test(`full App ended continuation retains original messages and Kimi Composer in ${theme}`, async ({ page }) => {
  const state = await openEndedTask(page, 'success', theme);
  if (theme === 'dark') await page.setViewportSize({ width: 380, height: 620 });
  const input = page.locator('textarea').first();
  await input.fill('继续核对原任务');
  await expect(page.getByTestId('chat-send')).toHaveAccessibleName('继续任务');
  await input.press('Enter');
  await expect(input).toHaveValue('');
  await expect(page.getByTestId('chat-stop')).toBeEnabled();
  await expect(page.locator('.g2-timeline-turn.is-user').filter({ hasText: '继续核对原任务' })).toHaveCount(1);
  await expect(page.getByText('按原任务来源完成核查', { exact: true })).toHaveCount(1);
  await expect(page.getByTestId('chat-send')).toBeDisabled();
  expect(state.continuationPosts).toEqual([{ kind: 'send', request_id: expect.any(String), execution_id: 'execution', prompt: '继续核对原任务' }]);
  expect(state.posts).toHaveLength(1);
  expect(state.socketWrites).toEqual([]);
  await state.finishContinuation();
  await expect(page.getByText('新一轮原生结果', { exact: true })).toHaveCount(1);
  await expect(page.getByTestId('chat-stop')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath(`native-continuation-${theme}.png`), animations: 'disabled' });
  expect(state.errors).toEqual([]);
});

for (const replacement of ['', '修改后的草稿']) test(`full App unknown continuation checks only its original receipt with draft ${replacement || 'empty'}`, async ({ page }) => {
  const state = await openEndedTask(page, 'unknown');
  const input = page.locator('textarea').first();
  await input.fill('原继续要求');
  await page.getByTestId('chat-send').click();
  await expect(page.getByText(/继续任务回执尚未确认/u)).toBeVisible();
  await expect(page.locator('.g2-timeline-turn.is-user').filter({ hasText: '原继续要求' })).toHaveCount(0);
  await input.fill(replacement);
  await expect(page.getByTestId('chat-send')).toHaveAccessibleName('核对继续回执');
  await page.getByTestId('chat-send').click();
  await expect(page.locator('.g2-timeline-turn.is-user').filter({ hasText: '原继续要求' })).toHaveCount(1);
  await expect(input).toHaveValue(replacement);
  if (replacement) await expect(page.getByText(/修改稿保留/u)).toBeVisible();
  expect(state.continuationPosts).toHaveLength(1);
  expect(state.continuationReads).toHaveLength(1);
  expect(state.errors).toEqual([]);
});

test('full App continuation preserves an edited in-flight draft and does not inject optimistic User', async ({ page }) => {
  const state = await openEndedTask(page, 'hold');
  const input = page.locator('textarea').first();
  await input.fill('原继续要求');
  await page.getByTestId('chat-send').click();
  await expect.poll(() => state.continuationPosts.length).toBe(1);
  await expect(page.locator('.g2-timeline-turn.is-user').filter({ hasText: '原继续要求' })).toHaveCount(0);
  await input.fill('发送期间修改的内容');
  await state.releaseContinuation();
  await expect(page.locator('.g2-timeline-turn.is-user').filter({ hasText: '原继续要求' })).toHaveCount(1);
  await expect(input).toHaveValue('发送期间修改的内容');
  expect(state.errors).toEqual([]);
});

test('full App continuation survives A to B to A without stealing a draft or submitting twice', async ({ page }) => {
  const state = await openEndedTask(page, 'hold');
  const input = page.locator('textarea').first();
  await input.fill('A 的继续要求');
  await page.getByTestId('chat-send').click();
  await expect.poll(() => state.continuationPosts.length).toBe(1);
  await page.getByRole('button', { name: '新任务', exact: true }).first().click();
  await input.fill('B 的独立草稿');
  await state.releaseContinuation();
  await expect(input).toHaveValue('B 的独立草稿');
  await expect(page.getByText('按原任务来源完成核查', { exact: true })).toHaveCount(0);
  await page.getByTestId(`sidebar-session-${state.accepted().runId}`).click();
  await expect(input).toHaveValue('A 的继续要求');
  await expect(page.getByTestId('chat-send')).toHaveAccessibleName('核对继续回执');
  await page.getByTestId('chat-send').click();
  await expect(input).toHaveValue('');
  await expect(page.locator('.g2-timeline-turn.is-user').filter({ hasText: 'A 的继续要求' })).toHaveCount(1);
  expect(state.continuationPosts).toHaveLength(1);
  expect(state.errors).toEqual([]);
});

test('full App continuation requires original delivery and permits a new request after explicit rejection only', async ({ page }) => {
  const state = await openEndedTask(page, 'rejected');
  const input = page.locator('textarea').first();
  await input.fill('继续核查');
  await page.getByTestId('chat-send').click();
  await expect(page.getByText('原继续目标已变化', { exact: true })).toBeVisible();
  await expect(input).toHaveValue('继续核查');
  await expect(page.getByTestId('chat-send')).toHaveAccessibleName('继续任务');
  await page.getByTestId('chat-send').click();
  await expect(input).toHaveValue('');
  expect(state.continuationPosts).toHaveLength(2);
  expect(state.continuationPosts[0].request_id).not.toBe(state.continuationPosts[1].request_id);
  expect(state.errors).toEqual([]);
});

test('full App continuation keeps an applied but unconfirmed source pending without inventing a User', async ({ page }) => {
  const state = await openEndedTask(page, 'unconfirmed');
  const input = page.locator('textarea').first();
  await input.fill('尚未确认的继续');
  await page.getByTestId('chat-send').click();
  await expect(page.getByText(/新执行与送达记录尚未确认/u)).toBeVisible();
  await expect(input).toHaveValue('尚未确认的继续');
  await expect(page.locator('.g2-timeline-turn.is-user').filter({ hasText: '尚未确认的继续' })).toHaveCount(0);
  await page.getByTestId('chat-send').click();
  expect(state.continuationPosts).toHaveLength(1);
  expect(state.continuationReads).toHaveLength(0); // Applied receipt retained; only source re-read.
  expect(state.errors).toEqual([]);
});

async function openHumanTask(page: Page, human: Parameters<typeof mount>[4], theme = 'light') {
  const state = await mount(page, 'success', theme, true, human);
  await (await prepare(page)).getByRole('button', { name: '准备任务' }).click();
  await page.locator('textarea').first().fill('核查设计');
  await page.getByTestId('chat-send').click();
  await expect(page.getByTestId('chat-dock-interaction-question')).toBeVisible();
  return state;
}

async function openSteerTask(page: Page, steer: Parameters<typeof mount>[5], theme = 'light') {
  const state = await mount(page, 'success', theme, true, undefined, steer);
  await (await prepare(page)).getByRole('button', { name: '准备任务' }).click();
  await page.locator('textarea').first().fill('核查设计');
  await page.getByTestId('chat-send').click();
  await expect(page.getByTestId('chat-stop')).toBeEnabled();
  await page.locator('textarea').first().fill('只核对目录 A');
  await expect(page.getByTestId('chat-steer')).toBeEnabled();
  return state;
}

for (const theme of ['light', 'dark']) test(`full App exact coordinator steer keeps Kimi Composer and one original User in ${theme}`, async ({ page }) => {
  const state = await openSteerTask(page, 'success', theme);
  if (theme === 'dark') await page.setViewportSize({ width: 380, height: 620 });
  const input = page.locator('textarea').first();
  await expect(input).not.toHaveAttribute('placeholder', /队列/u);
  await expect(page.getByTestId('chat-send')).toBeDisabled();
  await expect(page.locator('.g2-team-task-status')).toHaveCount(0); // Accepted task already owns status, not the old creation draft.
  await input.press('Enter');
  expect(state.steerPosts).toEqual([]); // Ordinary Enter must not silently become steer.
  await input.press('Control+Enter');
  await expect(input).toHaveValue('');
  await expect(page.locator('.g2-timeline-turn.is-user').filter({ hasText: '只核对目录 A' })).toHaveCount(1);
  expect(state.steerPosts).toEqual([{ kind: 'steer', request_id: expect.any(String),
    execution_id: '731206bb-45c6-4b03-a6ae-7b6f05e576c1', turn_id: 'ca8c7092-285a-4a8c-b708-638f0bc80824', prompt: '只核对目录 A' }]);
  expect(state.posts).toHaveLength(1);
  expect(state.socketWrites.some(message => /只核对目录 A/u.test(message))).toBe(false);
  // Settle the real follow/layout writer before capturing the narrow window;
  // the latest Working row must not remain underneath the fixed Composer.
  await expect.poll(async () => {
    const working = await page.locator('.working-indicator').boundingBox();
    const composer = await page.locator('.yunbao-composer-card').boundingBox();
    return Boolean(working && composer && working.y + working.height <= composer.y);
  }).toBe(true);
  await page.screenshot({ path: test.info().outputPath(`native-steer-${theme}.png`), animations: 'disabled' });
  expect(state.errors).toEqual([]);
});

test('full App unknown steer checks original receipt after termination and retains an edited draft', async ({ page }) => {
  const state = await openSteerTask(page, 'unknown');
  const input = page.locator('textarea').first();
  await page.getByTestId('chat-steer').click();
  await expect(page.getByText(/补充回执尚未确认/u)).toBeVisible();
  await expect(input).toHaveValue('只核对目录 A');
  await expect(page.locator('.g2-timeline-turn.is-user').filter({ hasText: '只核对目录 A' })).toHaveCount(0);
  await state.finish();
  await expect(page.getByTestId('chat-steer')).toHaveText('核对补充');
  await input.fill('修改后的补充');
  await page.getByTestId('chat-steer').click();
  await expect(page.getByText(/修改稿保留/u)).toBeVisible();
  await expect(input).toHaveValue('修改后的补充');
  await expect(page.locator('.g2-timeline-turn.is-user').filter({ hasText: '只核对目录 A' })).toHaveCount(1);
  expect(state.steerPosts).toHaveLength(1);
  expect(state.steerReads).toEqual([`/api/runs/${state.accepted().runId}/runtime/commands/${state.steerPosts[0].request_id}`]);
  await expect(page.getByTestId('chat-steer')).toHaveCount(0);
  await expect(page.locator('.sending-placeholder')).toHaveCount(0);
  expect(state.errors).toEqual([]);
});

test('full App unknown steer remains explicitly checkable after the user clears its draft', async ({ page }) => {
  const state = await openSteerTask(page, 'unknown');
  const input = page.locator('textarea').first();
  await page.getByTestId('chat-steer').click();
  await expect(page.getByText(/补充回执尚未确认/u)).toBeVisible();
  await input.fill('');
  await expect(page.getByTestId('chat-steer')).toHaveText('核对补充');
  await expect(page.getByTestId('chat-steer')).toBeEnabled();
  await page.getByTestId('chat-steer').click();
  await expect(input).toHaveValue('');
  await expect(page.locator('.g2-timeline-turn.is-user').filter({ hasText: '只核对目录 A' })).toHaveCount(1);
  expect(state.steerPosts).toHaveLength(1);
  expect(state.steerReads).toEqual([`/api/runs/${state.accepted().runId}/runtime/commands/${state.steerPosts[0].request_id}`]);
  expect(state.errors).toEqual([]);
});

test('full App explicit strict target rejection permits a new correction; unconfirmed delivery does not clear or duplicate', async ({ page }) => {
  const state = await openSteerTask(page, 'rejected');
  const input = page.locator('textarea').first();
  await page.getByTestId('chat-steer').click();
  await expect(page.getByText('原补充目标已变化', { exact: true })).toBeVisible();
  await expect(input).toHaveValue('只核对目录 A');
  await page.getByTestId('chat-steer').click();
  await expect(input).toHaveValue('');
  expect(state.steerPosts).toHaveLength(2);
  expect(state.steerPosts[0].request_id).not.toBe(state.steerPosts[1].request_id);
  expect(state.steerReads).toEqual([]);
  expect(state.errors).toEqual([]);
});

test('full App a late steer receipt cannot clear a newer draft, and applied is not fabricated delivery', async ({ page }) => {
  const state = await openSteerTask(page, 'hold');
  const input = page.locator('textarea').first();
  await page.getByTestId('chat-steer').click();
  await expect.poll(() => state.steerPosts.length).toBe(1);
  await expect(page.getByTestId('chat-steer')).toBeDisabled();
  await input.fill('新草稿保留');
  await state.releaseSteer();
  await expect(page.locator('.g2-timeline-turn.is-user').filter({ hasText: '只核对目录 A' })).toHaveCount(1);
  await expect(input).toHaveValue('新草稿保留');
  expect(state.steerPosts).toHaveLength(1);
  expect(state.errors).toEqual([]);
});

test('full App applied steer without original confirmed User keeps its draft and does not repost', async ({ page }) => {
  const state = await openSteerTask(page, 'unconfirmed');
  await page.getByTestId('chat-steer').click();
  await expect(page.getByText(/送达记录尚未确认/u)).toBeVisible();
  await expect(page.locator('textarea').first()).toHaveValue('只核对目录 A');
  await expect(page.locator('.g2-timeline-turn.is-user').filter({ hasText: '只核对目录 A' })).toHaveCount(0);
  await page.getByTestId('chat-steer').click();
  await expect(page.getByText(/送达记录尚未确认/u)).toBeVisible();
  expect(state.steerPosts).toHaveLength(1);
  expect(state.steerReads).toEqual([]); // Already applied: only the source is re-read.
  expect(state.errors).toEqual([]);
});

test('full App coordinator steer rejects materials without losing the scoped attachment or draft', async ({ page }) => {
  const state = await openSteerTask(page, 'success');
  await page.getByRole('button', { name: '附加', exact: true }).click();
  await page.getByRole('menuitem', { name: /更多/u }).click();
  await page.getByRole('menuitem', { name: /引用文件/u }).click();
  await page.getByRole('option', { name: /design.md/u }).click();
  await page.getByTestId('chat-steer').click();
  await expect(page.getByText(/运行中补充只接收文字。文件已保留/u)).toBeVisible();
  await expect(page.locator('textarea').first()).toHaveValue('只核对目录 A');
  await expect(page.locator('.yunbao-composer-card')).toContainText('design.md');
  expect(state.steerPosts).toEqual([]);
  expect(state.posts).toHaveLength(1);
  expect(state.errors).toEqual([]);
});

async function fillHumanReply(page: Page) {
  const card = page.getByTestId('question-card');
  await card.getByTestId('question-option-option_2').click();
  await card.getByRole('button', { name: /下一题/u }).click();
  await card.getByTestId('question-other-input').fill('审阅版本');
  return card;
}

test('native questions use the original Dock steps, explicit answer and confirmed expandable receipt', async ({ page }) => {
  const state = await openHumanTask(page, 'question');
  const card = page.getByTestId('question-card');
  await expect(card.getByRole('button', { name: '关闭', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect(state.responsePosts).toEqual([]);
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: '最小化问题卡' }).click();
  await expect(card.getByTestId('question-minimized-summary')).toContainText('处理哪些目录');
  await card.getByRole('button', { name: '展开问题卡' }).click();
  await fillHumanReply(page);
  await card.screenshot({ path: test.info().outputPath('native-question.png'), animations: 'disabled' });
  await card.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
  await expect(page.getByTestId('question-card')).toHaveCount(0);
  expect(state.responsePosts).toEqual([{ request_id: expect.any(String), kind: 'respond',
    execution_id: '731206bb-45c6-4b03-a6ae-7b6f05e576c1', interaction_id: 'original-question',
    response: { answers: { '处理哪些目录？': ['目录 B'], '用于什么？': '审阅版本' } } }]);
  await expect(page.getByTestId('question-receipt')).toHaveCount(0);
  await page.getByTestId('dock-work-tab-questions').click();
  await expect(page.getByTestId('question-receipt')).toHaveCount(1);
  await expect(page.getByTestId('question-receipt')).toContainText('目录 B');
  await expect(page.getByTestId('question-receipt')).toContainText('审阅版本');
  await expect(page.getByTestId('chat-stop')).toBeEnabled(); // Reply did not fake task completion.
  expect(state.socketWrites).toEqual([]);
  expect(state.errors).toEqual([]);
});

test('short narrow dark native approval has no session grant or preselected choice and declines only this request', async ({ page }) => {
  await page.setViewportSize({ width: 380, height: 620 });
  const state = await openHumanTask(page, 'approval', 'dark');
  const card = page.getByTestId('question-card');
  await expect(card.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(card.getByRole('button', { name: /^提交(?:\s|$)/u })).toBeDisabled();
  await expect(card).not.toContainText('当前会话');
  const box = await card.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.width).toBeLessThanOrEqual(380); expect(box!.height).toBeLessThanOrEqual(620);
  await card.getByTestId('question-option-option_2').click();
  await card.screenshot({ path: test.info().outputPath('native-approval-dark-narrow.png'), animations: 'disabled' });
  await card.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
  await expect(page.getByTestId('question-card')).toHaveCount(0);
  expect(state.responsePosts[0].response).toEqual({ approved: false, decision: '拒绝' });
  await page.getByTestId('dock-work-tab-questions').click();
  await expect(page.getByTestId('question-receipt')).toContainText('拒绝');
  expect(state.errors).toEqual([]);
});

test('a rejected original answer keeps step, selections and free text for explicit correction', async ({ page }) => {
  const state = await openHumanTask(page, 'rejected');
  const card = await fillHumanReply(page);
  await card.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
  await expect(card.getByTestId('question-error')).toContainText('原请求拒绝本次回应');
  await expect(card.getByTestId('question-other-input')).toHaveValue('审阅版本');
  await card.getByRole('button', { name: /上一题/u }).click();
  await expect(card.getByTestId('question-option-option_2')).toHaveAttribute('aria-checked', 'true');
  await card.getByRole('button', { name: /下一题/u }).click();
  await card.getByTestId('question-other-input').fill('修改后的用途');
  await card.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
  await expect(page.getByTestId('question-card')).toHaveCount(0);
  expect(state.responsePosts).toHaveLength(2);
  expect(state.responsePosts[1].request_id).not.toBe(state.responsePosts[0].request_id);
  expect(state.responsePosts[1].response.answers['用于什么？']).toBe('修改后的用途');
  expect(state.errors).toEqual([]);
});

test('an unknown response keeps answers and rechecks the original receipt without a second POST', async ({ page }) => {
  const state = await openHumanTask(page, 'unknown');
  const card = await fillHumanReply(page);
  await card.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
  await expect(card.getByTestId('question-error')).toContainText('未重新提交');
  await expect(card.getByTestId('question-other-input')).toHaveValue('审阅版本');
  await card.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
  await expect(page.getByTestId('question-card')).toHaveCount(0);
  expect(state.responsePosts).toHaveLength(1);
  expect(state.responseReads).toEqual([`/api/runs/${state.accepted().runId}/runtime/commands/${state.responsePosts[0].request_id}`]);
  expect(state.errors).toEqual([]);
});

test('a late response after switching tasks cannot replace the new task draft or project its receipt there', async ({ page }) => {
  const state = await openHumanTask(page, 'hold');
  const card = await fillHumanReply(page);
  await card.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
  await expect.poll(() => state.responsePosts.length).toBe(1);
  await page.getByRole('button', { name: '新任务', exact: true }).first().click();
  await page.locator('textarea').first().fill('B 的独立草稿');
  await state.releaseResponse();
  await expect(page.locator('textarea').first()).toHaveValue('B 的独立草稿');
  await expect(page.getByTestId('question-card')).toHaveCount(0);
  await expect(page.getByTestId('dock-work-tab-questions')).toHaveCount(0);
  expect(state.responsePosts).toHaveLength(1);
  expect(state.errors).toEqual([]);
});

test('a newly pending native interaction resets the previous step and answers without declaring completion', async ({ page }) => {
  const state = await openHumanTask(page, 'next-question');
  const card = await fillHumanReply(page);
  await card.getByRole('button', { name: /^提交(?:\s|$)/u }).click();
  await expect(card).toContainText('继续检查哪些目录');
  await expect(card.getByTestId('question-step-q_1')).toBeVisible();
  await expect(card.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await expect(card.getByRole('button', { name: /下一题/u })).toBeDisabled();
  expect(state.responsePosts).toHaveLength(1);
  expect(state.errors).toEqual([]);
});

test('a native task waiting for a mandatory answer can still be explicitly stopped without answering or approving', async ({ page }) => {
  const state = await openHumanTask(page, 'question');
  const banner = page.getByTestId('workspace-readonly-banner');
  await expect(banner).toContainText('等待你的回应');
  const stop = page.getByTestId('native-question-stop');
  for (const width of [1180, 430]) {
    await page.setViewportSize({ width, height: 800 });
    const [action, panel] = await Promise.all([stop.boundingBox(), banner.boundingBox()]);
    expect(action!.height).toBeGreaterThanOrEqual(32);
    expect(action!.width).toBeLessThan(panel!.width / 2);
    expect(action!.x).toBeGreaterThan(panel!.x + panel!.width / 2);
    expect(action!.x + action!.width).toBeLessThanOrEqual(width);
  }
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByTestId('native-question-stop').click();
  await expect(page.getByTestId('question-card')).toBeVisible();
  expect(state.stopPosts).toEqual([]);
  page.once('dialog', dialog => dialog.accept());
  await page.getByTestId('native-question-stop').click();
  await expect(page.getByTestId('question-card')).toHaveCount(0);
  await expect(page.getByTestId('dock-work-tab-questions')).toHaveCount(0);
  expect(state.responsePosts).toEqual([]);
  expect(state.stopPosts).toEqual([{ request_id: expect.any(String), execution_id: '731206bb-45c6-4b03-a6ae-7b6f05e576c1', kind: 'interrupt' }]);
  expect(state.errors).toEqual([]);
});

test('full App stops the same accepted native task through its existing confirmation and Composer', async ({ page }) => {
  const state = await mount(page, 'success', 'light', true);
  await (await prepare(page)).getByRole('button', { name: '准备任务' }).click();
  await page.locator('textarea').first().fill('核查设计');
  await page.getByTestId('chat-send').click();
  await expect(page.getByTestId('chat-stop')).toBeEnabled();
  await expect(page.getByTestId('workspace-readonly-banner')).toContainText('可停止任务');
  await page.locator('textarea').first().fill('未发送的补充');
  page.once('dialog', dialog => dialog.accept());
  await page.getByTestId('chat-stop').click();
  await expect(page.getByTestId('chat-stop')).toHaveCount(0);
  await expect(page.getByTestId('chat-stopping')).toHaveCount(0);
  await expect(page.getByTestId('chat-continue')).toHaveCount(0);
  await expect(page.locator('textarea').first()).toHaveValue('未发送的补充');
  expect(state.stopPosts).toEqual([{ request_id: expect.any(String), execution_id: '731206bb-45c6-4b03-a6ae-7b6f05e576c1', kind: 'interrupt' }]);
  expect(state.mutations.filter(path => path.endsWith('/runtime/commands'))).toEqual([`/api/runs/${state.accepted().runId}/runtime/commands`]);
  expect(state.socketWrites.some(message => /核查设计|未发送的补充/u.test(message))).toBe(false);
  expect(state.errors).toEqual([]);
});

test('full App prepares without executing, sends raw goal and scoped materials, then opens native ChatFeed once', async ({ page }) => {
  const state = await mount(page);
  const dialog = await prepare(page);
  expect(state.posts).toEqual([]);
  await dialog.getByRole('button', { name: '准备任务' }).click();
  await expect(page.getByRole('button', { name: '权限：本次只读' })).toBeDisabled();
  const input = page.locator('textarea').first();
  await input.fill('核查设计');
  await page.getByRole('button', { name: '附加', exact: true }).click();
  await page.getByRole('menuitem', { name: /更多/u }).click();
  await page.getByRole('menuitem', { name: /引用文件/u }).click();
  await page.getByRole('option', { name: /design.md/u }).click();
  await page.getByTestId('chat-send').click();
  await expect(page.getByText('按原任务来源完成核查', { exact: true })).toBeVisible();
  expect(state.posts).toHaveLength(1);
  expect(state.posts[0]).toMatchObject({ prompt: '核查设计', coordinator: { expert_id: 'lead', model_id: 'model-a' }, members: [{ expert_id: 'review', model_id: 'model-b' }], attachments: [{ name: 'design.md', kind: 'file' }] });
  await expect(page.locator('[data-chat-frame-owner="timeline"]').getByText('核查设计', { exact: true })).toHaveCount(1);
  await expect(page.locator('.g2-user-context-rail')).toContainText('design.md');
  expect(state.mutations.filter(path => path.includes('/expert-teams/') || path === '/api/sessions')).toEqual(['/api/expert-teams/tasks']);
  expect(state.socketWrites.some(message => /核查设计/u.test(message))).toBe(false);
  expect(state.errors).toEqual([]);
});

for (const theme of ['light', 'dark']) test(`full App explicit file changes keep per-call permission before and after acceptance in ${theme}`, async ({ page }, info) => {
  await page.setViewportSize({ width: 380, height: 620 });
  const state = await mount(page, 'success', theme);
  const dialog = await prepare(page);
  await dialog.getByRole('combobox', { name: '本次权限', exact: true }).click();
  await page.getByRole('option', { name: '文件修改 · 逐次确认', exact: true }).click();
  await expect(dialog).toContainText('每次修改文件前单独确认，不执行命令');
  await dialog.screenshot({ path: info.outputPath('file-permission-composition.png'), animations: 'disabled' });
  expect(state.posts).toEqual([]);
  await dialog.getByRole('button', { name: '准备任务' }).click();
  await expect(page.getByRole('button', { name: '权限：修改需确认', includeHidden: true })).toBeDisabled();
  await page.getByRole('button', { name: /专家：.*位成员/u }).click();
  await expect(page.getByRole('menu', { name: '选择专家' })).toContainText('修改文件前逐次确认');
  await page.keyboard.press('Escape');
  await page.getByTestId('chat-input').fill('整理报告');
  await page.getByTestId('chat-send').click();
  await expect(page.getByText('按原任务来源完成核查', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '权限：修改需确认', includeHidden: true })).toBeDisabled();
  expect(state.posts[0].permission_mode).toBe('auto_edit');
  expect(state.mutations).not.toContain('/api/permissions');
  expect(state.errors).toEqual([]);
});

for (const theme of ['light', 'dark']) test(`full App independent command opt-in survives task acceptance in ${theme}`, async ({ page }, info) => {
  await page.setViewportSize({ width: 380, height: 620 });
  const state = await mount(page, 'success', theme);
  const dialog = await prepare(page);
  const commands = dialog.getByRole('checkbox', { name: '命令执行 · 逐次确认', exact: true });
  await expect(commands).not.toBeChecked();
  await dialog.getByText('命令执行 · 逐次确认', { exact: true }).click();
  await expect(commands).toBeChecked();
  await expect(dialog.getByRole('combobox', { name: '本次权限', exact: true })).toContainText('文件工具 · 只读');
  await expect(dialog).toContainText('命令可修改文件或外部资源');
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await expect(dialog.getByRole('button', { name: '准备任务' })).toBeInViewport({ ratio: 1 });
  await dialog.screenshot({ path: info.outputPath('command-permission-composition.png'), animations: 'disabled' });
  expect(state.posts).toEqual([]);
  await dialog.getByRole('button', { name: '准备任务' }).click();
  await expect(page.getByRole('button', { name: '权限：命令需确认', includeHidden: true })).toBeDisabled();
  await page.getByRole('button', { name: /专家：.*位成员/u }).click();
  await expect(page.getByRole('menu', { name: '选择专家' })).toContainText('命令执行前逐条确认');
  await page.keyboard.press('Escape');
  await page.getByTestId('chat-input').fill('运行核查');
  await page.getByTestId('chat-send').click();
  await expect(page.getByText('按原任务来源完成核查', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '权限：命令需确认', includeHidden: true })).toBeDisabled();
  expect(state.posts[0]).toMatchObject({ command_execution: 'confirm_each_call', permission_mode: 'read_only' });
  expect(state.mutations).not.toContain('/api/permissions');
  expect(state.errors).toEqual([]);
});

for (const mode of ['unknown', 'host-conflict'] as const) test(`${mode} create receipt is checked from the original source, never reposted`, async ({ page }) => {
  const state = await mount(page, mode);
  await (await prepare(page)).getByRole('button', { name: '准备任务' }).click();
  await page.locator('textarea').first().fill('核查设计');
  await page.getByTestId('chat-send').click();
  await expect(page.getByRole('button', { name: '核对提交' })).toBeVisible();
  await expect(page.locator('textarea').first()).toHaveValue('核查设计');
  await page.getByRole('button', { name: '核对提交' }).click();
  await expect(page.getByText('按原任务来源完成核查', { exact: true })).toBeVisible();
  expect(state.posts).toHaveLength(1);
  expect(state.reads.every(path => path.includes(state.accepted().runId))).toBe(true);
  expect(state.mutations.filter(path => path.endsWith('/runtime/commands'))).toEqual([]);
  expect(state.errors).toEqual([]);
});

test('accepted task with failed source prefetch reopens the same identity without repeating create', async ({ page }) => {
  const state = await mount(page);
  await (await prepare(page)).getByRole('button', { name: '准备任务' }).click();
  state.failSource(true);
  await page.locator('textarea').first().fill('核查设计');
  await page.getByTestId('chat-send').click();
  await expect(page.getByRole('button', { name: '打开已接受的任务' })).toBeVisible();
  await expect(page.getByText(/任务已接受，实时来源暂未打开/u)).toBeVisible();
  state.failSource(false);
  await page.getByRole('button', { name: '打开已接受的任务' }).click();
  await expect(page.getByText('按原任务来源完成核查', { exact: true })).toBeVisible();
  expect(state.posts).toHaveLength(1);
  expect(state.errors).toEqual([]);
});

test('a late acceptance after switching to another new task does not replace its input or conversation', async ({ page }) => {
  const state = await mount(page, 'hold');
  await (await prepare(page)).getByRole('button', { name: '准备任务' }).click();
  await page.locator('textarea').first().fill('核查设计');
  await page.getByTestId('chat-send').click();
  await expect.poll(() => state.posts.length).toBe(1);
  await page.getByRole('button', { name: '新任务', exact: true }).first().click();
  await page.locator('textarea').first().fill('B 的独立草稿');
  await state.release();
  await expect(page.locator('textarea').first()).toHaveValue('B 的独立草稿');
  await expect(page.getByText('按原任务来源完成核查', { exact: true })).toHaveCount(0);
  await expect(page.getByTestId(`sidebar-session-${state.accepted().runId}`)).toBeVisible();
  expect(state.posts).toHaveLength(1);
  expect(state.errors).toEqual([]);
});

for (const theme of ['light', 'dark']) test(`short narrow ${theme} composition keeps original dialog/menu/focus and preparation separate`, async ({ page }) => {
  await page.setViewportSize({ width: 380, height: 620 });
  const state = await mount(page, 'success', theme);
  const dialog = await prepare(page);
  await dialog.getByRole('combobox', { name: '协调专家的模型' }).click();
  await expect(page.getByRole('option', { name: /未核对工具模型/u })).toBeDisabled();
  // WebKit focuses the clicked option; Chrome can leave focus on the trigger.
  // Keyboard behavior must work from either side of the original Portal.
  await page.getByRole('option', { name: '精确模型 B', exact: true }).focus();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: '协调专家的模型' })).toBeFocused();
  const box = await dialog.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.width).toBeLessThanOrEqual(380); expect(box!.height).toBeLessThanOrEqual(620);
  await dialog.screenshot({ path: test.info().outputPath(`${theme}-composition.png`), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(state.posts).toEqual([]); expect(state.errors).toEqual([]);
});

test('ordinary expert selection shows expert policy instead of an unused connection effort', async ({ page }) => {
  const state = await mount(page);
  await page.getByTestId('composer-model-trigger').click();
  await expect(page.getByRole('tablist', { name: '思考程度' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '选专家' }).click();
  await page.getByRole('menuitem').filter({ hasText: '云宝研发专家' }).click();
  await expect(page.getByTestId('composer-model-trigger')).toContainText('专家默认');
  await page.getByTestId('composer-model-trigger').click();
  await expect(page.getByRole('tablist', { name: '思考程度' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '专家：云宝研发专家' }).click();
  await page.getByRole('menuitem', { name: '回到普通对话', exact: true }).click();
  await expect(page.getByTestId('composer-model-trigger')).not.toContainText('专家默认');
  await page.getByTestId('composer-model-trigger').click();
  await expect(page.getByRole('tab', { name: '低', exact: true })).toHaveAttribute('aria-selected', 'true');
  expect(state.posts).toEqual([]);
  expect(state.mutations.filter(path => path.includes('/models/'))).toEqual([]);
  expect(state.errors).toEqual([]);
});

test('recovering an unread research draft retains text typed during the failure and the original attachment', async ({ page }) => {
  const state = await mount(page);
  const input = page.getByTestId('chat-input');
  await page.route('**/api/workspace/attachments/document', route => {
    expect(route.request().postDataJSON()).toMatchObject({
      name: 'training.log', content: Buffer.from('synthetic training log').toString('base64'),
    });
    return route.fulfill({ json: { path: '.clutch/attachments/documents/saved/training.log' } });
  });
  await input.fill('按日志比较两台机器');
  await page.locator('[data-input-owner="g2-composer-file-picker"]').setInputFiles({
    name: 'training.log', mimeType: 'text/plain', buffer: Buffer.from('synthetic training log'),
  });
  await expect(page.locator('.g2-attachment-name')).toHaveText('training.log');
  await expect(page.getByTestId('chat-send')).toBeEnabled();
  await page.addInitScript(() => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key.startsWith('yunbao.composer-draft.') && !sessionStorage.getItem('allow-draft-read')) {
        throw new DOMException('temporary read failure', 'SecurityError');
      }
      return read.call(this, key);
    };
  });
  await page.reload();
  await expect(page.getByText(/无法读取原草稿/u)).toBeVisible();
  await input.fill('只调整 B');
  await expect(page.getByTestId('chat-send')).toBeDisabled();
  await page.getByRole('button', { name: '召唤 云宝研发专家', exact: true }).click();
  await expect(page.getByRole('button', { name: '选专家', exact: true })).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem('allow-draft-read', 'yes'));
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(input).toHaveValue('按日志比较两台机器\n\n只调整 B');
  await expect(page.locator('.g2-attachment-name')).toHaveText('training.log');
  await expect(page.getByTestId('chat-send')).toBeEnabled();
  await page.getByRole('button', { name: '召唤 云宝研发专家', exact: true }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: '专家：云宝研发专家', exact: true })).toBeVisible();
  await expect(input).toHaveValue('按日志比较两台机器\n\n只调整 B');
  await expect(page.locator('.g2-attachment-name')).toHaveText('training.log');
  expect(state.socketWrites).toEqual([]);
});

test('reopening a prepared expert draft reads its historical definition, then sends the same revision', async ({ page }) => {
  const state = await mount(page);
  const skills = ['old/research', 'new/research'].map(key => ({ key, label: key, desc: '核对规格', isActiveGlobally: false, source: 'fixture' }));
  await page.route('**/api/skills', route => route.fulfill({ json: { skills, mounted_directories: [] } }));
  const ref = 'expert:2222222222222222';
  const original = { ...role('pragma:workmethods:' + ref, '科研专家原名', 'yunbao-form:f_05'),
    projectSource: { projectId: 'workmethods', ref, revision: 3 }, configurationIssue: null,
    runtime: { model: 'model-a', providerId: 'model-a' }, scope: '比较两台机器', skills: [] };
  let head = 3;
  const reads: string[] = [];
  await page.route('**/api/expert-teams/library*', route => {
    const revision = new URL(route.request().url()).searchParams.get('revision');
    reads.push(revision ?? 'latest');
    const version = revision === '3' ? 3 : head;
    return route.fulfill({ json: { projectId: 'workmethods', revision: version, teams: [], experts: [{
      ...original, name: version === 3 ? original.name : '新版名称', skills: [version === 3 ? 'old/research' : 'new/research'],
      projectSource: { ...original.projectSource, revision: version },
    }] } });
  });
  await page.getByTestId('chat-input').fill('只更新 B 的条件');
  await page.getByTestId('nav-experts').click();
  await page.locator('[data-expert-id="' + original.id + '"]').getByRole('button', { name: '召唤', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '使用专家', exact: true }).click();
  const trigger = page.getByRole('button', { name: '专家：科研专家原名', exact: true });
  await expect(trigger).toBeVisible();
  // Reopen a pre-name-field draft from the same public input, with a newer catalog head.
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find(key => key.startsWith('yunbao.composer-draft.')
      && JSON.parse(localStorage.getItem(key)!).teamTask?.source?.revision === 3)!;
    const draft = JSON.parse(localStorage.getItem(key)!);
    delete draft.teamTask.name;
    localStorage.setItem(key, JSON.stringify(draft));
  });
  head = 4;
  reads.length = 0;
  await page.reload();
  await expect(trigger).toBeVisible();
  await expect(trigger).toHaveAttribute('title', '科研专家原名 · 修订 3');
  expect(reads).toContain('3');
  await expect(page.getByRole('button', { name: '使用old/research' })).toBeVisible();
  await expect(page.getByRole('button', { name: '使用new/research' })).toHaveCount(0);
  await trigger.click();
  await page.getByRole('menuitem', { name: '查看所选专家' }).click();
  await expect(page.getByText('科研专家原名', { exact: true }).first()).toBeVisible();
  await expect(page.getByTestId('chat-input')).toHaveValue('只更新 B 的条件');
  await page.getByTestId('chat-send').click();
  await expect.poll(() => state.posts.length).toBe(1);
  expect(state.posts[0]).toMatchObject({ prompt: '只更新 B 的条件', source: original.projectSource, skill_invocations: [] });
});

test('team directory finds a member, displays their project responsibilities and restores focus', async ({ page }, info) => {
  const state = await mount(page);
  const ref = 'expert:2222222222222222';
  const member = { ...role('pragma:workmethods:' + ref, '科研材料核查专家', 'yunbao-form:f_05'),
    projectSource: { projectId: 'workmethods', ref, revision: 3 }, configurationIssue: null,
    runtime: { model: 'model-a', providerId: 'custom' }, scope: '核对各机型的实测记录与推断边界', skills: [] };
  await page.route('**/api/expert-teams/library*', route => route.fulfill({ json: {
    projectId: 'workmethods', revision: 3, experts: [member],
    teams: [{ source: { projectId: 'workmethods', revision: 3, ref: 'team:3333333333333333' },
      name: '科研核验组', description: '比较候选机型与验证结果', coordinatorId: 'lead', memberIds: [member.id],
      instructions: '', missingRefs: [], roleRefs: { coordinator: 'expert:1111111111111111', members: [ref] } }],
  } }));
  await page.reload();
  await page.getByTestId('nav-experts').click();
  await page.getByRole('tab', { name: '专家团', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 700 });
  const search = page.getByRole('textbox', { name: '搜索专家团' });
  await search.fill('材料核查');
  const card = page.getByRole('button', { name: '科研核验组', exact: true });
  await card.getByText('比较候选机型与验证结果').click();
  const roster = page.getByRole('group', { name: '团队角色' });
  await expect(roster.getByText(member.scope)).toBeVisible();
  await expect(roster.getByRole('button', { name: member.name + ' 的协作范围' })).toBeVisible();
  expect(await roster.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath('research-team-390.png') });
  await page.getByRole('button', { name: '返回专家团' }).click();
  await expect(card).toBeFocused();
  await expect(search).toHaveValue('材料核查');
  expect(state.posts).toHaveLength(0);
});

test('team offers only bound methods and preserves quoted commands as evidence on selection', async ({ page }) => {
  const state = await mount(page);
  const keys = ['research/core', 'other/core'];
  await page.route('**/api/skills', route => route.fulfill({ json: { mounted_directories: [],
    skills: keys.map(key => ({ key, label: key, source: 'fixture', desc: key, isActiveGlobally: false })) } }));
  await page.route('**/api/agents', route => route.fulfill({ json: { agents: [
    { ...role('lead', '云宝研发专家', 'yunbao-form:f_00'), skills: [keys[0]] },
    { ...role('review', '云宝全栈交付专家', 'yunbao-form:f_05'), skills: [keys[0]] },
    { ...role('outside', '未参与', 'yunbao-form:f_02'), skills: [keys[1]] },
  ] } }));
  await page.reload();
  await (await prepare(page)).getByRole('button', { name: '准备任务' }).click();
  const methods = page.getByRole('group', { name: '专家方法' });
  await expect(methods.getByRole('button')).toHaveCount(1);
  const draft = '> 旧记录 /skill:other/core\n只核对 B';
  await page.getByTestId('chat-input').fill(draft);
  await methods.getByRole('button', { name: '使用research/core' }).click();
  await expect(page.getByTestId('chat-input')).toHaveValue('/skill:research/core\n' + draft);
  const selected = methods.getByRole('button', { name: '已选用research/core', exact: true });
  await expect(selected).toBeDisabled();
  await expect(selected).toHaveCSS('opacity', '1');
  await page.getByTestId('chat-input').fill(draft);
  await methods.getByRole('button', { name: '使用research/core' }).click();
  await expect(page.getByTestId('chat-input')).toHaveValue('/skill:research/core\n' + draft);
  expect(state.posts).toHaveLength(0);
  await page.getByTestId('chat-send').click();
  await expect.poll(() => state.posts.length).toBe(1);
  expect(state.posts[0].skill_invocations).toEqual(['research/core']);
  await expect(methods).toHaveCount(0);
});

test('two consecutive images and draft survive role selection and cancelling both task preparations', async ({ page }) => {
  const state = await mount(page);
  const ref = 'expert:2222222222222222';
  const native = { ...role('pragma:workmethods:' + ref, '项目证据专家', 'yunbao-form:f_05'),
    projectSource: { projectId: 'workmethods', ref, revision: 3 }, configurationIssue: null,
    runtime: { model: 'model-a', providerId: 'custom' }, scope: '核对证据', skills: [] };
  await page.route('**/api/expert-teams/library*', route => route.fulfill({ json: {
    projectId: 'workmethods', revision: 3, teams: [], experts: [native],
  } }));
  const composer = page.getByTestId('chat-input');
  await composer.fill('保留两张图的顺序');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lmV8AAAAASUVORK5CYII=', 'base64');
  const names = ['第一张.png', '第二张.png'];
  for (const name of names) {
    await page.locator('[data-input-owner="g2-composer-file-picker"]').setInputFiles({ name, mimeType: 'image/png', buffer: png });
    await expect(page.locator('.g2-attachment-name').getByText(name, { exact: true })).toBeVisible();
  }
  await page.getByRole('button', { name: '召唤 云宝研发专家', exact: true }).click();
  await page.getByRole('button', { name: '专家：云宝研发专家', exact: true }).click();
  await page.getByRole('menuitem', { name: '组队完成任务', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
  await expect(composer).toHaveValue('保留两张图的顺序');
  await page.getByTestId('nav-experts').click();
  await page.locator('[data-expert-id="' + native.id + '"]').getByRole('button', { name: '召唤', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: '返回对话', exact: true }).click();
  await expect(composer).toHaveValue('保留两张图的顺序');
  await expect(page.locator('.g2-attachment-name')).toHaveText(names);
  expect(state.posts).toEqual([]);
  expect(state.socketWrites).toEqual([]);
});

test('long expert transcript preserves input, reading position and accepted round across disconnect', async ({ page }, info) => {
  test.setTimeout(30000);
  const state = await openSteerTask(page, 'success');
  const input = page.locator('textarea.yunbao-composer-input');
  await page.getByTestId('chat-steer').click();
  const receipt = page.locator('[data-steer-receipt]');
  await expect(receipt).toHaveText('第 1 轮已接收');
  await state.loadHistory(100);
  await expect(page.locator('.u-text').filter({ hasText: /^合成问题 99$/u })).toBeAttached();
  const pane = page.locator('.g2-chat-feed-scroll');
  await input.focus();
  await pane.hover({ position: { x: 120, y: 80 } });
  await page.evaluate(() => {
    const sample = (window as any).__expertSample = { input: [] as number[], scroll: [] as number[], frames: 0 };
    const measure = (values: number[]) => { const at = performance.now(); requestAnimationFrame(() => values.push(performance.now() - at)); };
    document.querySelector('textarea.yunbao-composer-input')!.addEventListener('input', () => measure(sample.input));
    document.querySelector('.g2-chat-feed-scroll')!.addEventListener('scroll', () => measure(sample.scroll));
    (window as any).__frameTimer = setInterval(() => {
      const n = ++sample.frames;
      (window as any).__nativeWatch.frame({ kind: 'output', value: { sourceEventId: 'perf-' + n,
        executionId: '731206bb-45c6-4b03-a6ae-7b6f05e576c1', invocationId: 'lead', contextId: 'context', runId: 'perf-model',
        source: { kind: 'runtime' }, channel: 'message', delta: '输出' + n + ' ', occurredAt: '2026-10-08T01:01:00Z' } });
    }, 40);
  });
  const wheel = async () => {
    for (let i = 0; i < 16; ++i) {
      await page.mouse.wheel(0, 180);
      await new Promise(resolve => setTimeout(resolve, 35));
    }
  };
  await Promise.all([input.pressSequentially('draft-during-live-expert', { delay: 35 }), wheel()]);
  await expect(input).toHaveValue('draft-during-live-expert');
  await expect(page.getByText(/输出1 输出2/u).last()).toBeAttached();
  await expect.poll(() => pane.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeGreaterThan(300);
  const metrics = await page.evaluate(() => { clearInterval((window as any).__frameTimer); return (window as any).__expertSample; });
  expect(metrics.input.length).toBe('draft-during-live-expert'.length);
  expect(metrics.scroll.length).toBeGreaterThan(0);
  expect(metrics.frames).toBeGreaterThan(3);
  console.log('EXPERT_PERFORMANCE', info.project.name, JSON.stringify(metrics));
  await page.evaluate(() => (window as any).__nativeWatch.fail());
  await expect(page.getByRole('status').filter({ hasText: '当前执行进度待核实' })).toBeVisible();
  await expect(page.getByTestId('working-indicator')).toHaveCount(0);
  await expect(receipt).toHaveText('第 1 轮已接收');
  await expect(input).toHaveValue('draft-during-live-expert');
  expect(state.steerPosts).toHaveLength(1);
  expect(state.errors).toEqual([]);
});

test('switching expert details keeps side chat draft separate from the main composer', async ({ page }) => {
  test.setTimeout(25000);
  const state = await openSteerTask(page, 'success');
  await state.loadHistory(2);
  const mainDraft = page.locator('textarea.yunbao-composer-input').first();
  const open = page.getByTitle('在临时讨论中追问').last();
  await open.click();
  const scratch = page.locator('.sc-input');
  await scratch.fill('待核对的独立材料');
  await page.locator('.g2-workspace-panel-tab-tail [aria-haspopup="menu"]').click();
  await page.locator('.g2-workspace-panel-add-menu').getByText(/批注|评论/u).click();
  await expect(scratch).toHaveCount(0);
  await open.click();
  await expect(scratch).toHaveValue('待核对的独立材料');
  await expect(mainDraft).toHaveValue('只核对目录 A');
  expect(state.steerPosts).toHaveLength(0);
});

test('native drop after picker keeps both same-name documents, order, bytes and draft across reload', async ({ page }) => {
  // WebKit cancels Playwright-routed visibility POSTs when navigation destroys
  // the old document. Answer that one fixture request before leaving the page.
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    window.fetch = (...args) => String(args[0]).endsWith('/api/workstation/focus')
      ? Promise.resolve(Response.json({ ok: true })) : fetch(...args);
  });
  const state = await mount(page);
  const input = page.getByTestId('chat-input');
  const chips = page.locator('.g2-attachment-chip');
  const uploaded: string[] = [];
  await page.route('**/api/workspace/attachments/document', route => {
    const body = route.request().postDataJSON();
    expect(body.name).toBe('native-followup.log');
    const text = Buffer.from(body.content, 'base64').toString();
    uploaded.push(text);
    if (text.includes('\0')) return route.fulfill({ status: 400, json: { detail: '日志不是有效文本' } });
    return route.fulfill({ json: { path: `.clutch/attachments/documents/${text}/native-followup.log` } });
  });
  await input.fill('保留正文和两份日志');
  await page.locator('[data-input-owner="g2-composer-file-picker"]').setInputFiles({
    name: 'native-followup.log', mimeType: '', buffer: Buffer.from('LOG-A'),
  });
  await expect(page.locator('.g2-attachment-context')).toHaveText('正文');
  await page.getByRole('button', { name: '召唤 云宝研发专家', exact: true }).click();
  await page.evaluate(() => {
    // Replay the logical event delivered by the native bridge. Mock only
    // the OS file bytes, never the draft, import function or rendered chips.
    const host = window as any;
    host.__TAURI_INTERNALS__ = { invoke: async (cmd: string, { path }: { path: string }) => {
      if (cmd !== 'clutch_take_dropped_document') throw new Error(cmd);
      if (path.includes('/second/')) await new Promise<void>(resolve => { host.finishDrop = resolve; });
      if (path.includes('/removed/')) await new Promise<void>(resolve => { host.finishRemoved = resolve; });
      return new TextEncoder().encode(path.includes('/second/') ? 'LOG-B' : 'bad\0log').buffer;
    } };
    const box = document.querySelector('.g2-chat-feed-host')!.getBoundingClientRect();
    const position = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    const cover = document.createElement('div');
    cover.style.cssText = 'position:fixed;inset:0;z-index:99999';
    document.body.append(cover);
    for (const dir of ['covered', 'second', 'invalid', 'removed']) {
      window.dispatchEvent(new CustomEvent('yunbao:native-file-drop', { detail: {
        type: 'drop', position, paths: [`/tmp/${dir}/native-followup.log`],
      } }));
      cover.remove();
    }
    delete host.__TAURI_INTERNALS__;
  });
  await expect(chips).toHaveCount(4);
  await chips.last().getByRole('button').click();
  await page.evaluate(() => (window as any).finishRemoved());
  await expect(chips).toHaveCount(3);
  await expect(page.getByTestId('chat-send')).toBeDisabled({ timeout: 3000 });
  await expect(page.getByText(/native-followup.log #3 · 日志不是有效文本/)).toBeVisible();
  await chips.last().getByRole('button').click();
  await expect(page.getByTestId('chat-send')).toBeDisabled();
  await page.evaluate(() => (window as any).finishDrop());
  await expect(page.getByTestId('chat-send')).toBeEnabled();
  expect(uploaded).toEqual(['LOG-A', 'bad\0log', 'LOG-B']);
  await page.reload();
  await expect(input).toHaveValue('保留正文和两份日志');
  await expect(page.getByRole('button', { name: '专家：云宝研发专家', exact: true })).toBeVisible();
  await expect(chips).toHaveCount(2);
  await expect(chips.locator('.g2-attachment-name')).toHaveText(['native-followup.log', 'native-followup.log']);
  await expect(chips.first().getByRole('button')).toHaveAccessibleName(/native-followup\.log.*1/);
  await expect(chips.last().getByRole('button')).toHaveAccessibleName(/native-followup\.log.*2/);
  const paths = await page.evaluate(() => Object.keys(localStorage)
    .filter(key => key.startsWith('yunbao.composer-draft.'))
    .flatMap(key => JSON.parse(localStorage.getItem(key)!).attachments.map((item: any) => item.path)));
  expect(paths).toEqual(['LOG-A', 'LOG-B'].map(id => `.clutch/attachments/documents/${id}/native-followup.log`));
  expect(state.socketWrites).toEqual([]);
  expect(state.errors).toEqual([]);
});

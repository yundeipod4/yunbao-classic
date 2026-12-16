import { expect, test, type Page, type Route } from '@playwright/test';
import { checkProductTypography } from '../../helpers/productTypography';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const base = process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000';
test.setTimeout(30_000);

test.beforeEach(async ({ page }) => {
  if (process.env.G2_TEST_PRODUCTION_CSS !== '1') return;
  const root = resolve(process.cwd(), '../apps/desktop/dist');
  const index = readFileSync(resolve(root, 'index.html'), 'utf8');
  const css = index.match(/href="\.\/(assets\/index-[^"]+\.css)"/)![1];
  await page.route('**/src/index.css', route => route.fulfill({ contentType: 'text/javascript',
    body: `const style=document.createElement('style');style.textContent=${JSON.stringify(readFileSync(resolve(root, css), 'utf8'))};document.head.append(style);`,
  }));
});

for (const [status, stepDot, runDot] of [
  ['idle', 'idle', 'idle'], ['running', 'running', 'running'],
  ['awaiting_human', 'running', 'suspended'], ['refining', 'running', 'running'],
  ['passed', 'ok', 'ok'], ['failed', 'error', 'error'],
] as const) test(`right panel workflow indicators use execution status, not selection: ${status}`, async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('workspace_lang', 'en'));
  await page.route('**/api/**', route => new URL(route.request().url()).pathname === '/api/preferences/language'
    ? route.fulfill({ json: { active_language: 'en' } }) : route.abort());
  await page.route('**/workflow-status-fixture', route => route.fulfill({ contentType: 'text/html', body: `
    <html data-color-scheme="light"><meta charset="utf-8"><body><div id="sample" style="height:100vh"></div><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');
    const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const {RightPanel}=await import('/src/components/RightPanel.tsx');
    const {canonicalSnapshotForMessages}=await import('/src/testSupport/canonicalProjectionFixtures.ts');
    const steps=['first','second'].map(nodeId=>({nodeId,label:nodeId,agentRef:'clutch-agent',agentName:'云宝助手',agentType:'clutch',toolId:'clutch'}));
    const reply=nodeId=>({id:nodeId,agent:'云宝助手',text:nodeId+' result',metadata:{workflow:{nodeId,startMessageId:'u1',completed:true}}});
    const messages=[{id:'u1',agent:'User',text:'Run the workflow'},reply('first')];
    if ('${status}'==='passed') messages.push(reply('second'));
    const snapshot=canonicalSnapshotForMessages(messages,'${status}');
    createRoot(document.getElementById('sample')).render(React.createElement(LanguageProvider,null,React.createElement(RightPanel,{
      isOpen:true,detail:{kind:'overview'},runStatus:'${status}',activeNodeId:'second',workflowId:'fixture',
      workflowStartMessageId:'u1',workflowAgentSteps:steps,commandLogs:[],
      messageEnvelopes:snapshot.messageEnvelopes,canonicalTurns:snapshot.turns,
    })));
    </script></body></html>` }));
  await page.goto(`${base}/workflow-status-fixture`);
  const steps = page.locator('.g2-workspace-panel__workflow-step');
  await expect(steps).toHaveCount(2);
  await expect(steps.first().locator('[data-status-dot]')).toHaveAttribute('data-status-dot', 'ok');
  await expect(steps.first().locator('[data-testid^="workflow-step-status-"]')).toHaveText('Completed');
  // The last selected node remains selected after stop/failure/completion. It
  // must not animate as running merely because activeNodeId still points at it.
  await expect(steps.nth(1)).toHaveClass(/is-active/);
  await expect(steps.nth(1).locator('[data-status-dot]')).toHaveAttribute('data-status-dot', stepDot);
  await expect(page.locator('.g2-workspace-panel__status-row [data-status-dot]')).toHaveAttribute('data-status-dot', runDot);
  const badge = steps.nth(1).locator('[data-testid^="workflow-step-status-"]');
  if (status === 'idle') await expect(badge).toHaveCount(0);
  else await expect(badge).toHaveText(status === 'passed' ? 'Completed' : status === 'failed' ? 'Failed' : 'In progress');
});

for (const theme of ['light', 'dark'] as const) test(`workflow typography follows all four shared preferences: ${theme}`, async ({ page }, info) => {
  await mount(page, 'zh');
  const result = await checkProductTypography(page, theme, [
    { selector: '.g2-workflow-editor__title', offset: 0 },
    { selector: '.g2-workflow-node__title', offset: 0 },
    { selector: '.g2-workflow-node__meta', offset: -2 },
  ]);
  await jsonMode(page);
  const editor = await checkProductTypography(page, theme, [{ selector: '.g2-workflow-json-editor', offset: 0, mono: true }]);
  await canvasMode(page);
  await page.setViewportSize({ width: 438, height: 800 });
  // Canvas camera state is independent of text preferences. Refit using its
  // actual control after narrowing the editor, as a reader would do.
  await page.locator('.react-flow__controls-fitview').click();
  await expect(page.locator('.g2-workflow-node__title').first()).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await info.attach('workflow-typography.json', { body: JSON.stringify({ result, editor }, null, 2), contentType: 'application/json' });
  await page.screenshot({ path: info.outputPath('workflow-xlarge.png') });
});

const workflow = (id: string) => ({ id, name: `Flow ${id}`, version: 3,
  nodes: [
    { id: 'first', type: 'agent_task', data: { label: 'First step', agent: 'fixture', instruction: 'Read' } },
    { id: 'second', type: 'agent_task', data: { label: 'Second step', agent: 'fixture', instruction: 'Check' } },
    { id: 'end', type: 'end', data: { label: 'Finish' } },
  ], edges: [{ id: 's', source: 'start', target: 'first' }, { id: 'a', source: 'first', target: 'second' }, { id: 'b', source: 'second', target: 'end' }],
});

async function mount(page: Page, language: 'en' | 'zh' = 'en') {
  await page.addInitScript(language => localStorage.setItem('workspace_lang', language), language);
  const state = { flows: [workflow('a'), workflow('b'), workflow('c')], holdId: '',
    held: undefined as Route | undefined, holdSave: false, save: undefined as Route | undefined,
    holdDelete: false, deleting: undefined as Route | undefined };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (path === '/api/preferences/language') return route.fulfill({ json: { active_language: language } });
    if (path === '/api/workflows/templates') return route.fulfill({ json: { workflow_ids: ['template'] } });
    if (path === '/api/workflows/templates/template') return route.fulfill({ json: { workflow: workflow('template') } });
    if (path === '/api/workflows/user' && method === 'GET') return route.fulfill({ json: { workflow_ids: state.flows.map(flow => flow.id) } });
    if (path === '/api/workflows/user' && method === 'POST') {
      if (state.holdSave) { state.save = route; return; }
      const saved = route.request().postDataJSON().workflow;
      state.flows = [...state.flows.filter(flow => flow.id !== saved.id), saved];
      return route.fulfill({ json: { status: 'saved' } });
    }
    if (path.startsWith('/api/workflows/user/')) {
      const id = path.split('/').at(-1)!;
      if (method === 'DELETE') {
        if (state.holdDelete) { state.deleting = route; return; }
        state.flows = state.flows.filter(flow => flow.id !== id); return route.fulfill({ json: { status: 'deleted' } });
      }
      if (id === state.holdId) { state.holdId = ''; state.held = route; return; }
      return route.fulfill({ json: { workflow: state.flows.find(flow => flow.id === id) } });
    }
    return route.fulfill({ json: path.includes('agents') ? { agents: [
      { id: 'clutch-agent', name: '云宝助手', agentType: 'clutch', builtin: true, description: 'Default execution', markdownDoc: '', avatar: '', deliverables: [], lastModified: '' },
      { id: 'fixture', name: 'Legacy executor', description: 'Execution', markdownDoc: '', avatar: '', deliverables: [], lastModified: '' },
      { id: 'role', name: 'Not a workflow executor', profileKind: 'expert', description: 'Role', markdownDoc: 'Rules', avatar: '', deliverables: [], lastModified: '' },
    ] } : { valid: true } });
  });
  await page.route('**/workflow-fixture', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html data-color-scheme="light"><meta charset="utf-8"><body><div id="sample" style="height:100vh"></div><script type="module">
    import RefreshRuntime from '/@react-refresh'; RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');
    const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const {WorkflowOrchestration}=await import('/src/components/WorkflowOrchestration.tsx');
    window.chosen=[]; window.used=[];
    createRoot(document.getElementById('sample')).render(React.createElement(LanguageProvider,null,React.createElement(WorkflowOrchestration,{onClose:()=>{},onSelectWorkflow:id=>window.chosen.push(id),onUseInChat:(id,name)=>window.used.push({id,name})})));
  </script></body></html>` }));
  page.on('dialog', dialog => dialog.accept());
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${base}/workflow-fixture`);
  await expect(page.locator('.g2-workflow-editor__title')).toHaveText('Flow a');
  return state;
}

const jsonEditor = (page: Page) => page.locator('.g2-workflow-json-editor');
const jsonMode = (page: Page) => page.getByRole('tab', { name: 'JSON', exact: true }).click();
const canvasMode = (page: Page) => page.getByRole('tab', { name: /画布|Canvas/, exact: true }).click();

test('SOP use saves the edited graph and browsing does not apply it', async ({ page }) => {
  const state = await mount(page);
  await page.getByTestId('workflow-item-b').click();
  await expect(page.locator('.g2-workflow-editor__title')).toHaveText('Flow b');
  expect(await page.evaluate(() => (window as any).chosen)).toEqual([]);
  await jsonMode(page);
  const draft = workflow('b'); draft.nodes[0].data.instruction = 'User edited instruction';
  await jsonEditor(page).fill(JSON.stringify(draft));
  await page.getByTestId('workflow-use-in-chat').click();
  await expect.poll(() => page.evaluate(() => (window as any).used)).toEqual([{id:'b',name:'Flow b'}]);
  expect(state.flows.find(flow => flow.id === 'b')!.nodes[0].data.instruction).toBe('User edited instruction');
});

test('SOP use never applies a failed save or a draft changed during saving', async ({ page }) => {
  const state = await mount(page, 'zh');
  state.holdSave = true;
  await page.getByTestId('workflow-use-in-chat').click();
  await expect.poll(() => !!state.save).toBe(true);
  await state.save!.fulfill({status:503,json:{detail:'save failed'}});
  await expect(page.getByTestId('workflow-use-in-chat')).toBeEnabled();
  expect(await page.evaluate(() => (window as any).used)).toEqual([]);
  state.save = undefined;
  await page.getByTestId('workflow-use-in-chat').click();
  await expect.poll(() => !!state.save).toBe(true);
  await jsonMode(page);
  const draft = {...workflow('a'),description:'A newer draft'};
  await jsonEditor(page).fill(JSON.stringify(draft));
  await state.save!.fulfill({json:{status:'saved'}});
  await expect(page.getByTestId('workflow-use-in-chat')).toBeEnabled();
  expect(await page.evaluate(() => (window as any).used)).toEqual([]);
  await expect(page.locator('.g2-workflow-save-error')).toContainText('保存');
  expect(JSON.parse(await jsonEditor(page).inputValue()).description).toBe('A newer draft');
});

test('workflow execution picker keeps old agents but excludes expert profiles', async ({ page }) => {
  await mount(page);
  await page.getByRole('button', { name: 'Add Node', exact: true }).click();
  await page.getByTestId('workflow-add-agent_task').click();
  await page.getByRole('combobox', { name: 'Assigned Agent', exact: true }).click();
  await expect(page.getByRole('option', { name: 'Legacy executor', exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: 'Not a workflow executor', exact: true })).toHaveCount(0);
});

for (const language of ['zh', 'en'] as const) test(`workflow toolbar keeps a compact visual hierarchy: ${language}`, async ({ page }, info) => {
  await mount(page, language);
  await page.getByTestId('workflow-item-template').click();
  await expect(page.locator('.g2-workflow-editor__title')).toHaveText('Flow template');
  const toolbar = page.locator('.g2-workflow-editor__toolbar');
  await page.screenshot({ path: info.outputPath('workflow-toolbar-wide.png') });
  const geometry = await toolbar.evaluate(el => {
    const title = el.querySelector('.g2-workflow-editor__title')!;
    return {
      height: el.getBoundingClientRect().height,
      titleSize: parseFloat(getComputedStyle(title).fontSize),
      controls: [...el.querySelectorAll('.ui-button, .ui-seg')].map(control => ({
        height: control.getBoundingClientRect().height,
        center: control.getBoundingClientRect().y + control.getBoundingClientRect().height / 2,
        size: parseFloat(getComputedStyle(control.querySelector('button') ?? control).fontSize),
      })),
    };
  });
  expect(geometry.height).toBe(48);
  for (const control of geometry.controls) {
    expect(control.height).toBeLessThanOrEqual(30);
    expect(control.size).toBeLessThanOrEqual(geometry.titleSize);
    expect(Math.abs(control.center - geometry.controls[0].center)).toBeLessThanOrEqual(1);
  }
  await expect(page.locator('.g2-workflow-orchestration .ui-button--primary')).toHaveCount(0);
  await expect(page.getByTestId('workflow-use-in-chat')).toHaveAttribute('data-button-variant', 'inverted');
  for (const id of ['workflow-create', 'workflow-save']) {
    expect(await page.getByTestId(id).evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
  }
  await page.getByTestId('workflow-use-in-chat').click();
  await expect.poll(() => page.evaluate(() => (window as any).used)).toEqual([{ id: 'template-custom', name: `Flow template (${language === 'zh' ? '副本' : 'Copy'})` }]);
  await page.setViewportSize({ width: 420, height: 800 });
  await expect.poll(() => page.locator('.g2-workflow-list').evaluate(el => el.getBoundingClientRect().width)).toBe(48);
  expect(await toolbar.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.locator('.react-flow__controls-fitview').click();
  await expect.poll(() => page.locator('.react-flow__node[data-id="first"]').evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.left >= 48 && rect.right <= window.innerWidth && rect.top >= 130 && rect.bottom <= window.innerHeight;
  })).toBe(true);
  await page.screenshot({ path: info.outputPath('workflow-toolbar-narrow.png') });
  await page.getByRole('button', { name: /Add Node|添加节点/, exact: true }).click();
  const item = page.getByTestId('workflow-add-human_gate');
  await expect(item).toBeVisible();
  expect(await item.evaluate(el => { const rect = el.getBoundingClientRect();
    return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest('[data-testid="workflow-add-human_gate"]') === el;
  })).toBe(true);
  await page.screenshot({ path: info.outputPath('workflow-toolbar-menu-narrow.png') });
});

test('workflow colours separate node roles and branch outcomes from selection', async ({ page }, info) => {
  await mount(page, 'zh');
  await jsonMode(page);
  await jsonEditor(page).fill(JSON.stringify({
    id: 'a', name: '内容制作与人工审阅', version: 3,
    nodes: [
      { id: 'first', type: 'agent_task', position: { x: 280, y: 0 }, data: { label: '准备内容', agent: 'fixture', instruction: 'Read' } },
      { id: 'review', type: 'human_gate', position: { x: 280, y: 150 }, data: { label: '人工审阅' } },
      { id: 'check', type: 'check', position: { x: 500, y: 300 }, data: { label: '检查交付文件', checks: [{ type: 'file_exists', path: 'result.md' }] } },
      { id: 'end', type: 'end', data: { label: 'Finish' } },
    ],
    edges: [
      { id: 's', source: 'start', target: 'first' },
      { id: 'r', source: 'first', target: 'review' },
      { id: 'approve', source: 'review', target: 'check', data: { when: 'approve' } },
      { id: 'reject', source: 'review', target: 'end', data: { when: 'reject' } },
      { id: 'passed', source: 'check', target: 'end', data: { when: 'passed' } },
    ],
  }));
  await canvasMode(page);
  await expect(page.locator('[data-node-type="human_gate"]')).toBeVisible();
  const colours = await page.locator('.g2-workflow-orchestration').evaluate(root => {
    const style = getComputedStyle(root);
    const nodes = [...root.querySelectorAll<HTMLElement>('.g2-workflow-node')].map(el => ({
      type: el.dataset.nodeType,
      accent: getComputedStyle(el).getPropertyValue('--g2-workflow-node-accent').trim(),
      meta: el.dataset.nodeType === 'end' ? null : getComputedStyle(el.querySelector('.g2-workflow-node__meta')!).color,
      border: getComputedStyle(el).borderTopColor,
    }));
    return { nodes, warning: style.getPropertyValue('--yunbao-chat-state-warning').trim(), muted: style.getPropertyValue('--yunbao-g2-text-muted').trim() };
  });
  expect(colours.nodes.find(node => node.type === 'human_gate')!.accent).toBe(colours.warning);
  for (const type of ['check', 'end']) expect(colours.nodes.find(node => node.type === type)!.accent).toBe(colours.muted);
  expect(new Set(colours.nodes.filter(node => node.type !== 'end').map(node => node.meta)).size).toBe(1);
  expect(new Set(colours.nodes.map(node => node.border)).size).toBe(1);
  await page.locator('.react-flow__controls-fitview').click();
  await expect.poll(() => page.locator('.react-flow__node[data-id="first"]').evaluate(el => el.getBoundingClientRect().top >= 100)).toBe(true);
  await page.screenshot({ path: info.outputPath('workflow-semantic-colours.png'), animations: 'disabled' });
  const agent = page.locator('.react-flow__node[data-id="first"]');
  const before = await agent.locator('.g2-workflow-node').evaluate(el => getComputedStyle(el).borderTopColor);
  await agent.click();
  await expect(agent).toHaveClass(/selected/);
  await expect.poll(() => agent.locator('.g2-workflow-node').evaluate(el => getComputedStyle(el).borderTopColor)).not.toBe(before);
  for (const outcome of ['批准', '拒绝', '通过']) {
    await expect(page.locator('.react-flow__edge-text').filter({ hasText: new RegExp(`^${outcome}$`) })).toBeVisible();
  }
});

test('a workflow return and a bypass stay outside the review cards, including after a drag', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mount(page, 'zh');
  await jsonMode(page);
  const graph = {
    id: 'a', name: '成片复核', version: 3,
    nodes: [
      { id: 'edit', type: 'agent_task', position: { x: 300, y: 0 }, data: { label: '准备视频工程', agent: 'fixture', instruction: 'Edit' } },
      { id: 'check', type: 'check', position: { x: 300, y: 144 }, data: { label: '合规检查', checks: [{ type: 'file_exists', path: 'clip.md' }] } },
      { id: 'review', type: 'human_gate', position: { x: 300, y: 288 }, data: { label: '人工审阅' } },
      { id: 'end', type: 'end', data: { label: '完成' } },
    ],
    edges: [
      { id: 's', source: 'start', target: 'edit' },
      { id: 'a', source: 'edit', target: 'check' },
      { id: 'b', source: 'check', target: 'review', data: { when: 'failed' } },
      { id: 'c', source: 'check', target: 'end', data: { when: 'passed' } },
      { id: 'd', source: 'review', target: 'end', data: { when: 'approve' } },
      { id: 'e', source: 'review', target: 'edit', data: { when: 'retry' } },
    ],
  };
  await jsonEditor(page).fill(JSON.stringify(graph));
  await canvasMode(page);
  const editor = page.locator('.g2-workflow-canvas');
  const lines = editor.locator('.react-flow__edge-path');
  await expect(lines).toHaveCount(5);
  await expect(editor.getByRole('button', { name: '适应画布', exact: true })).toBeVisible();
  await expect(editor.locator('.react-flow__node[data-id="edit"]').getByRole('button', { name: '编辑节点' })).toBeVisible();
  await expect(editor.locator('.react-flow__node[data-id="end"] .g2-workflow-node__meta')).toHaveCount(0);
  const firstLine = editor.locator('.react-flow__edge-path[id="e-edit-check"]');
  await expect.poll(() => firstLine.evaluate((path: SVGPathElement) => Math.abs(
    path.getPointAtLength(0).x - path.getPointAtLength(path.getTotalLength()).x,
  ))).toBeLessThan(1);
  const overlaps = () => lines.evaluateAll((paths: SVGPathElement[]) => {
    const cards = [...document.querySelectorAll('.g2-workflow-node')].map(c => c.getBoundingClientRect());
    const crosses = (p: DOMPoint) => cards.some(r => p.x > r.left + 2 && p.x < r.right - 2 && p.y > r.top + 2 && p.y < r.bottom - 2);
    return paths.filter(path => {
      const matrix = path.getScreenCTM()!;
      for (let d = 0, end = path.getTotalLength(); d < end; d += 3) {
        if (crosses(path.getPointAtLength(d).matrixTransform(matrix))) return true;
      }
      return false;
    }).map(p => p.id);
  });
  await expect.poll(overlaps, { timeout: 3500 }).toEqual([]);
  for (const name of ['未通过', '通过', '批准', '重试']) {
    const label = editor.locator('.react-flow__edge-text').filter({ hasText: new RegExp(`^${name}$`) });
    await expect(label).toBeVisible();
    expect(await label.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(12);
  }
  await page.screenshot({ path: info.outputPath('workflow-return.png') });
  const position = await editor.locator('.react-flow__node[data-id="check"]').boundingBox();
  const x = position!.x + position!.width / 2, y = position!.y + position!.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 46, y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await editor.locator('.react-flow__node[data-id="check"]').boundingBox())!.x).toBeGreaterThan(position!.x + 20);
  await expect.poll(overlaps).toEqual([]);
  expect(await lines.evaluateAll(elements => elements.every(el => getComputedStyle(el).animationName === 'none'))).toBe(true);
  await jsonMode(page);
  const saved = JSON.parse(await jsonEditor(page).inputValue());
  expect(saved.edges.find((e: { target: string; source: string }) => e.source === 'review' && e.target === 'edit').data.when).toBe('retry');
});

for (const failed of [false, true]) test(`late workflow ${failed ? 'failure' : 'success'} cannot replace the current selection`, async ({ page }) => {
  const state = await mount(page); state.holdId = 'b';
  await page.getByTestId('workflow-item-b').click();
  await expect.poll(() => !!state.held).toBe(true);
  await page.getByTestId('workflow-item-c').click();
  await expect(page.locator('.g2-workflow-editor__title')).toHaveText('Flow c');
  await state.held!.fulfill(failed ? { status: 503, json: { detail: 'old failure' } } : { json: { workflow: workflow('b') } });
  await page.waitForTimeout(150);
  await expect(page.locator('.g2-workflow-editor__title')).toHaveText('Flow c');
  await expect(page.locator('.g2-workflow-list-error')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).chosen)).toEqual([]);
});

test('JSON edits survive switching to canvas and back without changing the version', async ({ page }) => {
  await mount(page); await jsonMode(page);
  const value = workflow('a'); value.nodes[0].data.label = 'Edited in JSON';
  await jsonEditor(page).fill(JSON.stringify(value)); await canvasMode(page);
  await expect(page.locator('.g2-workflow-node__title').filter({ hasText: 'Edited in JSON' })).toBeVisible();
  await jsonMode(page);
  expect(JSON.parse(await jsonEditor(page).inputValue())).toMatchObject({ version: 3, nodes: expect.arrayContaining([expect.objectContaining({ data: expect.objectContaining({ label: 'Edited in JSON' }) })]) });
});

test('invalid JSON stays editable and does not silently restore the old canvas', async ({ page }) => {
  await mount(page); await jsonMode(page); await jsonEditor(page).fill('{ invalid');
  await canvasMode(page);
  await expect(jsonEditor(page)).toHaveValue('{ invalid');
  await expect(page.locator('.g2-workflow-json-error')).toBeVisible();
});

test('a save response cannot switch away from another edited workflow', async ({ page }) => {
  const state = await mount(page); state.holdSave = true;
  await page.getByTestId('workflow-save').click(); await expect.poll(() => !!state.save).toBe(true);
  await page.getByTestId('workflow-item-b').click(); await jsonMode(page);
  const draft = JSON.stringify({ ...workflow('b'), description: 'Unsaved B draft' });
  await jsonEditor(page).fill(draft);
  await state.save!.fulfill({ json: { status: 'saved' } });
  await expect(page.getByTestId('workflow-save')).toBeEnabled();
  await expect(page.locator('.g2-workflow-editor__title')).toHaveText('Flow b');
  await expect(jsonEditor(page)).toHaveValue(draft);
});

test('deleting an inactive workflow retains the active editor and its draft', async ({ page }) => {
  await mount(page); await page.getByTestId('workflow-item-b').click(); await jsonMode(page);
  const draft = JSON.stringify({ ...workflow('b'), description: 'Unsaved B draft' });
  await jsonEditor(page).fill(draft);
  await page.getByTestId('workflow-item-c').getByRole('button', { name: /Delete workflow|删除工作流/ }).click();
  await expect(page.getByTestId('workflow-item-c')).toHaveCount(0);
  await expect(page.locator('.g2-workflow-editor__title')).toHaveText('Flow b');
  await expect(jsonEditor(page)).toHaveValue(draft);
});

test('keyboard node deletion reaches the saved JSON instead of only the canvas', async ({ page }) => {
  await mount(page);
  await page.locator('.react-flow__node[data-id="second"]').click(); await page.keyboard.press('Backspace');
  await expect(page.locator('.react-flow__node[data-id="second"]')).toHaveCount(0);
  await jsonMode(page);
  expect(JSON.parse(await jsonEditor(page).inputValue()).nodes.some((node: { id: string }) => node.id === 'second')).toBe(false);
});

test('saving a template copy twice never writes back under the template identity', async ({ page }) => {
  const state = await mount(page); await page.getByTestId('workflow-item-template').click();
  await expect(page.locator('.g2-workflow-editor__title')).toHaveText('Flow template');
  await page.getByTestId('workflow-save').click();
  await expect(page.getByTestId('workflow-item-template-custom')).toBeVisible();
  await expect(page.getByTestId('workflow-save')).toBeEnabled();
  await page.getByTestId('workflow-save').click();
  await expect(page.getByTestId('workflow-save')).toBeEnabled();
  expect(state.flows.map(flow => flow.id)).not.toContain('template');
  await page.getByTestId('workflow-item-template-custom').getByRole('button', { name: /Delete workflow|删除工作流/ }).click();
  await expect(page.getByTestId('workflow-item-template-custom')).toHaveCount(0);
  await expect(page.locator('.g2-workflow-editor__title')).toHaveText('Flow a');
});

test('saving a snapshot retains edits made while the write is pending', async ({ page }) => {
  const state = await mount(page); state.holdSave = true; await jsonMode(page);
  await page.getByTestId('workflow-save').click(); await expect.poll(() => !!state.save).toBe(true);
  const draft = JSON.stringify({ ...workflow('a'), description: 'Newer unsaved draft' });
  await jsonEditor(page).fill(draft);
  await state.save!.fulfill({ json: { status: 'saved' } });
  await expect(page.getByTestId('workflow-save')).toBeEnabled();
  await expect(jsonEditor(page)).toHaveValue(draft);
});

test('canvas edits reach JSON in a narrow window with the original controls', async ({ page }, info) => {
  await mount(page); await page.setViewportSize({ width: 420, height: 800 });
  await page.locator('.react-flow__controls-fitview').click();
  await page.locator('.react-flow__node[data-id="second"]').getByRole('button', { name: 'Delete node' }).click();
  await jsonMode(page);
  expect(JSON.parse(await jsonEditor(page).inputValue()).nodes.some((node: { id: string }) => node.id === 'second')).toBe(false);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('workflow-json-narrow.png') });
});

test('narrow workflow actions and the node menu stay inside the editor', async ({ page }, info) => {
  await mount(page);
  for (const width of [420, 640, 780]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(() => page.locator('.g2-workflow-list').evaluate(el => el.getBoundingClientRect().width)).toBe(width <= 640 ? 48 : 180);
    const toolbar = page.locator('.g2-workflow-editor__toolbar');
    expect(await toolbar.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const actions = page.locator('.g2-workflow-editor__actions');
    expect(await actions.evaluate(el => [...el.children].every(child => {
      const rect = child.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= window.innerWidth;
    }))).toBe(true);
    await page.getByRole('button', { name: /Add Node|添加节点/, exact: true }).click();
    const item = page.getByTestId('workflow-add-human_gate');
    await expect(item).toBeVisible();
    expect(await item.evaluate(el => { const rect = el.getBoundingClientRect();
      return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest('[data-testid="workflow-add-human_gate"]') === el;
    })).toBe(true);
    await page.getByRole('button', { name: /Add Node|添加节点/, exact: true }).click();
  }
  await page.setViewportSize({ width: 420, height: 800 });
  await expect.poll(() => page.locator('.g2-workflow-list').evaluate(el => el.getBoundingClientRect().width)).toBe(48);
  await page.locator('.react-flow__controls-fitview').click();
  await expect.poll(() => page.locator('.react-flow__node[data-id="first"]').evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.left >= 48 && rect.right <= window.innerWidth && rect.top >= 140 && rect.bottom <= window.innerHeight;
  })).toBe(true);
  await page.screenshot({ path: info.outputPath('workflow-actions-narrow.png') });
});

test('creating a workflow with an existing identity cannot overwrite its graph', async ({ page }) => {
  const state = await mount(page);
  await page.getByTestId('workflow-create').click();
  await page.locator('.g2-workflow-dialog input').first().fill('a');
  await page.getByTestId('workflow-create-save').click();
  await expect(page.locator('.g2-workflow-dialog__error')).toBeVisible();
  expect(state.flows.find(flow => flow.id === 'a')?.nodes).toHaveLength(3);
});

test('renaming the active workflow also updates JSON while preserving its edited nodes', async ({ page }) => {
  await mount(page); await jsonMode(page);
  const draft = workflow('a'); draft.nodes[0].data.label = 'Unsaved step';
  await jsonEditor(page).fill(JSON.stringify(draft));
  await page.getByTestId('workflow-item-a').getByRole('button', { name: /Edit workflow|编辑工作流/ }).click();
  await page.locator('.g2-workflow-dialog input').first().fill('Renamed A');
  await page.getByTestId('workflow-create-save').click();
  await expect(page.locator('.g2-workflow-dialog')).toHaveCount(0);
  expect(JSON.parse(await jsonEditor(page).inputValue())).toMatchObject({ name: 'Renamed A', nodes: expect.arrayContaining([expect.objectContaining({ data: expect.objectContaining({ label: 'Unsaved step' }) })]) });
});

test('a pending read cannot reopen a workflow deleted before its response', async ({ page }) => {
  const state = await mount(page); state.holdId = 'b';
  await page.getByTestId('workflow-item-b').click(); await expect.poll(() => !!state.held).toBe(true);
  await page.getByTestId('workflow-item-b').getByRole('button', { name: /Delete workflow|删除工作流/ }).click();
  await expect(page.getByTestId('workflow-item-b')).toHaveCount(0);
  await state.held!.fulfill({ json: { workflow: workflow('b') } });
  await page.waitForTimeout(150);
  await expect(page.locator('.g2-workflow-editor__title')).toHaveText('Flow a', { timeout: 2000 });
});

test('an in-flight save cannot race a delete or a second metadata write', async ({ page }) => {
  const state = await mount(page); state.holdSave = true;
  await page.getByTestId('workflow-save').click(); await expect.poll(() => !!state.save).toBe(true);
  const row = page.getByTestId('workflow-item-a');
  await expect(row.getByRole('button', { name: /Delete workflow|删除工作流/ })).toBeDisabled({ timeout: 2000 });
  await expect(row.getByRole('button', { name: /Edit workflow|编辑工作流/ })).toBeDisabled();
  await state.save!.fulfill({ json: { status: 'saved' } });
  await expect(row.getByRole('button', { name: /Delete workflow|删除工作流/ })).toBeEnabled();
});

test('an in-flight delete cannot be followed by a save of the removed graph', async ({ page }) => {
  const state = await mount(page); state.holdDelete = true;
  await page.getByTestId('workflow-item-a').getByRole('button', { name: /Delete workflow|删除工作流/ }).click();
  await expect.poll(() => !!state.deleting).toBe(true);
  await expect(page.getByTestId('workflow-save')).toBeDisabled({ timeout: 2000 });
  state.flows = state.flows.filter(flow => flow.id !== 'a');
  await state.deleting!.fulfill({ json: { status: 'deleted' } });
  await expect(page.locator('.g2-workflow-editor__title')).toHaveText('Flow b');
  await expect(page.getByTestId('workflow-save')).toBeEnabled();
});

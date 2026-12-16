import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { extname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  G2_LIVE_DIST_JS,
  G2_LIVE_DIST_MANIFEST,
  G2_LIVE_DIST_ROOT,
} from '../../../apps/desktop/src/testSupport/g2LiveDistTestReference';
const taskNotesFixture = JSON.parse(readFileSync(new URL('../../../packages/shared-types/fixtures/task-notes.json', import.meta.url), 'utf8'));
const taskTraceFixture = JSON.parse(readFileSync(new URL('../../../packages/shared-types/fixtures/task-note-diagnostics.json', import.meta.url), 'utf8'));
const taskRequestFixture = JSON.parse(readFileSync(new URL('../../../packages/shared-types/fixtures/task-note-model-requests.json', import.meta.url), 'utf8'));

// 2.4.0 also used its UI face for prose. Compare every other text metric
// with that release and assert the current reading family independently.
async function proseFamilies(reference: Page, main: Page) {
  const ui = await reference.locator('body').evaluate(el => getComputedStyle(el).fontFamily);
  const reading = await main.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.fontFamily = 'var(--yunbao-font-reading)';
    document.body.append(probe);
    const family = getComputedStyle(probe).fontFamily;
    probe.remove();
    return family;
  });
  expect(ui).toContain('Schibsted Grotesk');
  expect(reading).toMatch(/^-apple-system,/);
  expect(reading).toContain('PingFang SC');
  return { ui, reading };
}

test('task record interrupted stream preserves old content and exposes only current failed request details', async ({ page }) => {
  await local(page, 'task-notes', 'light', 'zh');
  await page.evaluate(() => {
    const previous = window.fetch;
    (window as any).beforeFailureRecord = JSON.stringify((window as any).recordServerDocument);
    window.fetch = (input, init) => String(input).endsWith('/update') ? Promise.resolve(Response.json({ detail: {
      code: 'MODEL_STREAM_INTERRUPTED', message_zh: '模型响应读取超时，已自动重试 3 次。本次结果未保存，已有记录保留。',
      model_requests: { requests: [{ id: 'failed-stream-one', sequence: 1, provider: 'custom', model: 'fixture',
        purpose: 'task_record_update', status: 'failed', attempts: [{ number: 1, transport: 'stream',
          startedAt: '2026-10-30T01:00:00Z', elapsedMs: 180000, status: 'failed', usage: null,
          errorType: 'ReadTimeout', failurePhase: 'stream_read', retryReason: 'readonly_stream_interrupted' }] }], omitted: 0, incomplete: 0 },
    } }, { status: 503 })) : previous(input, init);
  });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await page.getByRole('button', { name: '更新记录', exact: true }).click();
  await expect(page.locator('.task-record-feedback')).toContainText('本次结果未保存');
  const detail = page.locator('details').filter({ has: page.locator('summary', { hasText: '查看本次未完成请求' }) });
  await expect(detail).toHaveCount(1);
  await expect(detail).not.toContainText('failed-stream-one');
  await detail.locator('summary').first().click();
  await detail.locator('[data-model-request="failed-stream-one"] > summary').click();
  await expect(detail).toContainText('failed-stream-one');
  await expect(detail).toContainText('错误类别：ReadTimeout');
  await expect(detail).toContainText('失败阶段：流读取');
  expect(await page.evaluate(() => JSON.stringify((window as any).recordServerDocument) === (window as any).beforeFailureRecord)).toBe(true);
  await page.getByRole('button', { name: '刷新已保存记录', exact: true }).click();
  await expect(detail).toHaveCount(0);
  await expect(page.locator('.task-record-feedback')).toHaveCount(0);
});
const backgroundAgentFixture = Array.from({length:5},(_,index)=>({
  id:'agent-'+index, type:'explore', title:['复核天翼云B级价格与池类','复核移动云全部报价数字','查天翼云ZOS按量官方价','查移动云对象存储EOS价格','查天翼云RocketMQ/RabbitMQ官方价格'][index],
  status:index===4?'failed':'done', model:'glm-5.3', thinkingEffort:'max',
  durationMs:[644000,286000,632000,267000,1166000][index],
  swarmIndex:index, runInBackground:true, createdAt:`2026-10-01T01:0${index}:00Z`,
  completedAt:`2026-10-01T02:0${index}:00Z`,
}));

test('mounted message path scope follows the original receipt when source identity changes', async ({page}) => {
  await page.route('**/method-scope-fixture', route => route.fulfill({contentType:'text/html',body:`
    <!doctype html><html><body><main id="sample"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {MessagePathScope,PlainPathText}=await import('/src/components/chatContentRender.tsx');
    window.opened=[];
    const open=(...args)=>window.opened.push(args);
    function Fixture(){const [turn,setTurn]=React.useState('first');window.changeReceipt=setTurn;
      const evidence=turn.startsWith('file')
        ? [{path:'/work/workflows.md',toolId:'read',savedFile:{turnId:turn,toolId:'read',truncated:turn==='file-B'}}]
        : turn.startsWith('upload')
          ? [{path:'/a/workflows.md',attachment:turn==='upload-A'?'current':'earlier'},
             {path:'/b/workflows.md',attachment:turn==='upload-A'?'earlier':'current'}]
          : [{path:'/package/workflows.md',toolId:'read',skillResult:{turnId:turn,toolId:'read',key:'method',truncated:false}}];
      return React.createElement(MessagePathScope,{runId:turn==='first'?turn:'second',cwd:'/work',evidence,onOpenFile:open},
        ()=>React.createElement(PlainPathText,{text:'workflows.md'}));}
    createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
    </script></body></html>`}));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/method-scope-fixture`);
  await page.locator('.g2-markdown-file-link').click();
  await page.evaluate(() => (window as any).changeReceipt('second'));
  await page.locator('.g2-markdown-file-link').click();
  expect(await page.evaluate(() => (window as any).opened.map((args:any[]) => [args[1],args[3].target.turnId])))
    .toEqual([['first','first'],['second','second']]);
  // The same mounted run and tool name may receive a new retained result
  // or switch which of two identically named documents is the current one.
  for (const id of ['file-A','file-B','upload-A','upload-B']) {
    await page.evaluate(id => (window as any).changeReceipt(id), id);
    await page.locator('.g2-markdown-file-link').click();
  }
  expect(await page.evaluate(() => (window as any).opened.slice(2).map((args:any[]) => args[3]))).toEqual([
    {kind:'saved-result',path:'/work/workflows.md',target:{turnId:'file-A',toolId:'read',truncated:false}},
    {kind:'saved-result',path:'/work/workflows.md',target:{turnId:'file-B',toolId:'read',truncated:true}},
    {kind:'attachment',path:'/a/workflows.md'}, {kind:'attachment',path:'/b/workflows.md'},
  ]);
});

test('saved Skill source paths remain original receipt text instead of workspace navigation', async ({page}) => {
  const body = 'Skill reference: yunbao-builtin/ctyun-research\nSource: /Applications/云宝工作台.app/Contents/Resources/src/builtin_skills/ctyun-research/references/workflows.md\n\n1|Read materials before acting. Example: ./training.log\n检查文件头是否为 %PDF-，再决定读取方式。';
  let responseBody = body;
  const reads: unknown[] = [];
  await page.route('**/api/runs/*/tool-result', async route => {
    const key = route.request().postDataJSON(); reads.push(key);
    await route.fulfill({json:{key,text:responseBody,data:{result:{text:responseBody}},limitations:[]}});
  });
  await page.route('**/skill-source-fixture', route => route.fulfill({contentType:'text/html',body:`
    <!doctype html><html><meta charset="utf-8"><body><main id="sample"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {ToolRetainedResult}=await import('/src/components/toolRenderers/ToolRetainedResult.tsx');
    const {MessagePathScope}=await import('/src/components/chatContentRender.tsx');
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{window.copiedResult=value}}});
    window.openedPaths=[];
    function Fixture(){const [tool,setTool]=React.useState('clutch-tools__read_skill');window.setTool=setTool;
      return React.createElement(MessagePathScope,{runId:'research',cwd:'/research',evidence:[],
        onOpenFile:path=>window.openedPaths.push(path)},()=>React.createElement(ToolRetainedResult,{key:tool,runId:'research',
        step:{id:'skill-read',tool,title:'Read',kind:'read',status:'completed',result:{status:'complete',
          characters:${body.length},retainedCharacters:${body.length},turnId:'research-turn'}}}));}
    createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
    </script></body></html>`}));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/skill-source-fixture`);
  await page.getByTestId('tool-read-retained-result').click();
  const receipt = page.getByTestId('tool-retained-result-text');
  await expect(receipt).toHaveText(body);
  await expect(receipt.locator('a,button')).toHaveCount(0);
  await page.getByRole('button',{name:'复制已保存结果',exact:true}).click();
  expect(await page.evaluate(()=>(window as any).copiedResult)).toBe(body);
  expect(reads).toEqual([{kind:'tool',run_id:'research',turn_id:'research-turn',tool_id:'skill-read'}]);
  // Real workspace tools keep their existing path actions.
  responseBody = body.slice(0, body.lastIndexOf('\n'));
  await page.evaluate(()=>(window as any).setTool('read_file'));
  await page.getByTestId('tool-read-retained-result').click();
  await expect(receipt.locator('button').first()).toBeVisible();
  expect(await page.evaluate(()=>(window as any).openedPaths)).toEqual([]);
});

test('Skill invocation copy, keyboard disclosure and original retained result remain distinct', async ({page}) => {
  await local(page,'tool-consumers');
  const args='  原始 Skill 参数\n'+'long argument '.repeat(40)+'  ';
  const body='FULL ORIGINAL SKILL RESULT\n'.repeat(400)+'END_OF_RESULT';
  const calls: unknown[]=[];
  await page.route('**/api/runs/*/tool-result',async route=>{
    const key=route.request().postDataJSON();calls.push(key);
    await route.fulfill({json:{key,text:body,data:{result:{text:body}},limitations:[]}});
  });
  await page.evaluate(({args,body})=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async (value:string)=>{(window as any).skillCopied=value}}});
    (window as any).setToolConsumers([{id:'skill',runId:'run-skill',open:false,
      step:{id:'model-skill',kind:'read',tool:'Skill',title:'Skill',status:'completed',arguments:{name:'review',args},
        detail:'── result ──\nPREVIEW_ONLY',result:{status:'complete',characters:body.length,retainedCharacters:body.length,turnId:'turn-skill'}}}]);
  },{args,body});
  await page.locator('#skill .tl-car').focus();await page.keyboard.press('Enter');
  await expect(page.getByTestId('skill-tool-arguments')).toHaveText(args);
  await expect(page.getByTestId('skill-inline-result')).toHaveCount(0);
  await page.getByRole('button',{name:'Copy arguments',exact:true}).click();
  expect(await page.evaluate(()=>(window as any).skillCopied)).toBe(args);
  expect(calls).toHaveLength(0);
  await page.getByTestId('tool-read-retained-result').click();
  await expect(page.getByTestId('tool-retained-result-text')).toHaveText(body);
  expect(calls).toEqual([{kind:'tool',run_id:'run-skill',turn_id:'turn-skill',tool_id:'model-skill'}]);
  await page.getByRole('button',{name:'复制已保存结果',exact:true}).click();
  expect(await page.evaluate(()=>(window as any).skillCopied)).toBe(body);
  await page.evaluate(({args,body})=>(window as any).setToolConsumers([{id:'skill',runId:'native-root',open:true,
    step:{id:'native-skill',kind:'read',tool:'read_skill',title:'Skill',status:'completed',arguments:{key:'review',args,path:'references/check.md',offset:3,limit:8},detail:'── result ──\n'+body,
      result:{status:'complete',characters:body.length,retainedCharacters:body.length,turnId:'native-turn',storage:'inline'}}}]),{args,body});
  await expect(page.getByTestId('tool-read-retained-result')).toHaveCount(0);
  await page.getByTestId('skill-inline-result').locator('summary').focus();await page.keyboard.press('Enter');
  await expect(page.getByTestId('skill-inline-result-body')).toContainText('END_OF_RESULT');
  await page.getByRole('button',{name:'Copy output',exact:true}).click();
  expect(await page.evaluate(()=>(window as any).skillCopied)).toBe(body);
  await page.getByRole('button',{name:'Copy reader arguments',exact:true}).click();
  expect(JSON.parse(await page.evaluate(()=>(window as any).skillCopied))).toEqual({key:'review',path:'references/check.md',offset:3,limit:8});
  await expect(page.getByTestId('skill-reader-arguments').locator('a,button')).toHaveCount(0);
});

for (const theme of ['light', 'dark']) {
  test(`2.4.0 actual tool consumers preserve glyphs, typography and output panels: ${theme}`, async ({ context }, info) => {
    test.setTimeout(45_000);
    const ref = await context.newPage(), main = await context.newPage();
    await test.step('mount official tool consumers',()=>official(ref, 'tool-consumers', theme));
    await test.step('mount local tool consumers',()=>local(main, 'tool-consumers', theme));
    const cases = [
      {id:'bash',name:'Bash',renderer:'bash',args:{command:'printf "检查完整命令 '+ 'argument '.repeat(15)+'"'},lines:['done'],open:false},
      {id:'agent',name:'Agent',renderer:'agent',args:{prompt:'核对证据'},lines:['done'],open:false},
      {id:'swarm',name:'AgentSwarm',renderer:'swarm',args:{tasks:[]},lines:['done'],open:false},
      {id:'wait',name:'WaitFor',renderer:'wait',args:{task_ids:['one']},lines:['done'],open:false},
      {id:'glob',name:'Glob',renderer:'glob',args:{pattern:'src/*'},lines:['src/a.ts','src/b.ts'],open:true},
      {id:'ls',name:'LS',renderer:'glob',args:{path:'src'},lines:['a.ts','b.ts'],open:false},
      {id:'grep',name:'Grep',renderer:'grep',args:{pattern:'hit'},lines:['src/a.ts:7: hit','src/b.ts:8: miss'],open:true},
      {id:'plan',name:'ExitPlanMode',renderer:'plan',args:{},lines:['done'],open:false},
      {id:'generic',name:'UnknownTool',renderer:'generic',args:{},lines:['第一行 output','第二行'],open:true},
      {id:'args',name:'UnknownTool',renderer:'generic',args:{query:'很长的参数 '+ 'argument '.repeat(20)},lines:['done'],open:true},
      {id:'short-args',name:'UnknownTool',renderer:'generic',args:{query:'hit'},lines:[],open:false},
      {id:'skill',name:'Skill',renderer:'skill',args:{skill:'review',args:'  审查当前材料\n保留原始参数  '},lines:[],open:true},
      {id:'skill-name',name:'Skill',renderer:'skill',args:{name:'review',args:'Long argument '.repeat(20)},lines:[],open:true},
      {id:'skill-empty',name:'Skill',renderer:'skill',args:{skill:'review'},lines:[],open:false},
      {id:'empty-args',name:'UnknownTool',renderer:'generic',args:{},lines:[],open:false},
      {id:'error-output',name:'UnknownTool',renderer:'generic',args:{query:'hit'},lines:['denied'],status:'failed',open:true},
    ];
    for (const page of [ref,main]) await page.evaluate(value => (window as any).setToolConsumers(value),cases);
    await expect(ref.locator('#glob .file-row')).toHaveCount(2);
    await expect(main.locator('#glob [data-testid="tool-glob-result-open"]')).toHaveCount(2);
    for (const id of ['agent','swarm','wait','glob','ls','plan','skill']) {
      const inlineTools: Record<string, string[]> = { glob: ['node-tree'], plan: ['file-text'], skill: ['bolt'] };
      expect.soft(await iconSlots(main,`#${id} .tl-ic svg`),`${id} final SVG`)
        .toEqual(await iconSlots(ref,`#${id} .tl-ic svg`,inlineTools[id]));
    }
    const style = (page: Page,selector: string,keys: string[]) => page.locator(selector).first().evaluate((element,keys) => {
      const css=getComputedStyle(element);return Object.fromEntries(keys.map(key=>[key,css[key as any]]));
    },keys);
    const font=['fontFamily','fontSize','fontWeight','lineHeight','color'];
    const panel=['padding','gap','borderRadius','borderWidth','backgroundColor','overflow'];
    for (const id of ['short-args', 'empty-args', 'skill-empty']) {
      expect.soft(await main.locator(`#${id} .tl-car`).count(), `${id} disclosure follows actual body`).toEqual(await ref.locator(`#${id} .tl-car`).count());
    }
    for (const size of ['small','medium','large','xlarge']) {
      await ref.evaluate(size=>document.documentElement.dataset.fontScale=size,size);
      await main.evaluate(async ({size,theme})=>{
        const {applyDocumentAppearance}=await import('/src/services/documentAppearance.ts');
        applyDocumentAppearance(document.documentElement,size,'macos',theme);
      },{size,theme});
      expect.soft(await style(main,'#bash .tl-mono',font)).toEqual(await style(ref,'#bash .tl-mono',font));
      expect.soft(await main.locator('#bash .tl-mono').textContent()).toEqual(await ref.locator('#bash .tl-mono').textContent());
      for(const [id,row,localRow] of [['glob','.file-row','.g2-tool-file-row'],['grep','.match-row','.g2-tool-match-row'],['generic','.op','.g2-tool-output-content']]) {
        expect.soft(await style(main,`#${id} ${localRow}`,[...font,'padding','backgroundColor','borderWidth','whiteSpace'])).toEqual(await style(ref,`#${id} ${row}`,[...font,'padding','backgroundColor','borderWidth','whiteSpace']));
        // Parentage comes from the actual disclosure body, not a copied sample.
        const actual = await main.locator(`#${id} [data-testid$="-tool-body"]`).first().evaluate((el,keys)=>Object.fromEntries(keys.map(key=>[key,getComputedStyle(el)[key as any]])),panel);
        expect.soft(actual,`${id} output panel ${size}`).toEqual(await style(ref,`#${id} .tp[data-v-9fc1b2fe]`,panel));
      }
      expect.soft(await style(main,'#args [data-testid="generic-tool-arguments"]',[...font,'marginBottom','borderBottomWidth'])).toEqual(await style(ref,'#args .gt-args',[...font,'marginBottom','borderBottomWidth']));
      expect.soft(await style(main,'#error-output .g2-tool-output-content',font)).toEqual(await style(ref,'#error-output .op',font));
      for(const id of ['skill','skill-name']) {
        expect.soft(await style(main,`#${id} .g2-skill-args`,[...font,'whiteSpace','overflowWrap'])).toEqual(await style(ref,`#${id} .st-args`,[...font,'whiteSpace','overflowWrap']));
        expect.soft(await main.locator(`#${id} .g2-skill-args`).textContent()).toEqual(await ref.locator(`#${id} .st-args`).textContent());
        expect.soft(await style(main,`#${id} [data-testid="skill-tool-body"]`,panel)).toEqual(await style(ref,`#${id} .tp[data-v-9fc1b2fe]`,panel));
      }
    }
    expect.soft(await main.locator('#args [data-testid="generic-tool-arguments"]').textContent()).toEqual(await ref.locator('#args .gt-args').textContent());
    await main.locator('#glob .g2-tool-file-row').first().click();await ref.locator('#glob .file-row').first().click();
    await main.locator('#grep .g2-tool-match-row').first().click();await ref.locator('#grep .match-row').first().click();
    expect(await main.evaluate(()=>(window as any).openedFiles)).toEqual(await ref.evaluate(()=>(window as any).openedFiles));
    for(const page of [ref,main]) await page.locator('#bash .tl-head').click();
    await expect(ref.locator('#bash .tl-mono')).toHaveCount(0);
    await expect(main.locator('#bash .tl-mono')).toHaveCount(0);
    const longList = {...cases.find(item=>item.id==='glob'),lines:Array.from({length:30},(_,index)=>`src/file-${index}.ts`)};
    for (const page of [ref,main]) await page.evaluate(value=>(window as any).setToolConsumers([value]),longList);
    await expect(main.locator('#glob .g2-tool-file-row')).toHaveCount(30);
    await expect(ref.locator('#glob .file-row')).toHaveCount(30);
    const scrollKeys = ['maxHeight','overflow','overscrollBehavior'];
    expect(await style(main,'#glob .g2-tool-panel-body',scrollKeys)).toEqual(await style(ref,'#glob .tp-body.scroll',scrollKeys));
    for (const [page,selector] of [[main,'#glob .g2-tool-panel-body'],[ref,'#glob .tp-body.scroll']] as const) {
      expect(await page.locator(selector).evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);
    }
    await main.screenshot({path:info.outputPath(`tools-${theme}.png`),fullPage:true});
  });

  test(`2.4.0 actual thinking detail typography and surface: ${theme}`, async ({context}) => {
    const ref=await context.newPage(),main=await context.newPage();
    await official(ref,'thinking-detail',theme);await local(main,'thinking-detail',theme);
    for(const size of ['small','medium','large','xlarge']) {
      await ref.evaluate(size=>document.documentElement.dataset.fontScale=size,size);
      await main.evaluate(async ({size,theme})=>{
        const {applyDocumentAppearance}=await import('/src/services/documentAppearance.ts');
        applyDocumentAppearance(document.documentElement,size,'macos',theme);
      },{size,theme});
      const css=(page:Page,selector:string,keys:string[])=>page.locator(selector).evaluate((el,keys)=>Object.fromEntries(keys.map(key=>[key,getComputedStyle(el)[key as any]])),keys);
      expect.soft(await css(main,'.tp',['backgroundColor'])).toEqual(await css(ref,'.tp',['backgroundColor']));
      expect.soft(await css(main,'.tp-body',['fontFamily','fontSize','fontWeight','lineHeight','color','padding'])).toEqual(await css(ref,'.tp-body',['fontFamily','fontSize','fontWeight','lineHeight','color','padding']));
    }
  });
}

test('sidebar context actions fit the viewport and workspace drops preserve order and membership', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 1000 });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', route => route.fulfill({ json: new URL(route.request().url()).pathname.endsWith('/language')
    ? { active_language: 'zh' } : { running: 0, latest_status: null, latest_updated_at: null, latest_message: null } }));
  await page.route('**/sidebar-repair-fixture', route => route.fulfill({ contentType: 'text/html', body: html(`
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {Sidebar}=await import('/src/sidebar.tsx');const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    await import('/src/index.css');window.reorders=[];window.moves=[];
    function Fixture(){const [groups,setGroups]=React.useState([]);window.setGroups=setGroups;
      return React.createElement(LanguageProvider,null,React.createElement(Sidebar,{currentView:'chat',setView:()=>{},folders:[],setFolders:()=>{},
        activeFlow:'',setActiveFlow:()=>{},onNewChat:()=>{},isOpenState:true,width:270,
        sessions:[{run_id:'one',title:'会话 Agent',workspace_id:'a',started_at:'2026-10-01T00:00:00Z'}],
        workspaces:['a','b','c'].map(id=>({id,name:'项目 '+id,workspace_path:'/fixture/'+id})),repositoryGroups:groups,
        onReorderWorkspaces:(...args)=>window.reorders.push(args),onMoveWorkspaceToGroup:(...args)=>window.moves.push(args)}))}
    createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
  `, '', 'light') }));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/sidebar-repair-fixture`);
  const row = page.getByTestId('sidebar-session-one');
  await expect(row).toBeVisible();
  const openAtEdge = async (selector: string) => page.locator(selector).first().evaluate(element => {
    element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: innerWidth - 2, clientY: innerHeight - 2 }));
  });
  const menu = page.locator('.yunbao-g2-sidebar-context-menu');
  const fits = async (selector: string) => {
    const rect = await page.locator(selector).boundingBox();
    expect(rect).not.toBeNull();
    expect(rect!.x).toBeGreaterThanOrEqual(7); expect(rect!.y).toBeGreaterThanOrEqual(7);
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(993); expect(rect!.y + rect!.height).toBeLessThanOrEqual(993);
  };
  await openAtEdge('[data-testid="sidebar-session-one"]');
  await fits('.yunbao-g2-sidebar-context-menu');
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('End'); await expect(menu.getByRole('menuitem').last()).toBeFocused();
  await page.keyboard.press('Home'); await expect(menu.getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('Escape'); await expect(menu).toHaveCount(0); await expect(row).toBeFocused();
  await openAtEdge('.yunbao-g2-sidebar-workspace-row');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.yunbao-g2-sidebar-submenu')).toBeVisible();
  await fits('.yunbao-g2-sidebar-submenu');
  await expect(page.locator('.yunbao-g2-sidebar-submenu').getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('ArrowLeft'); await expect(page.locator('.yunbao-g2-sidebar-submenu')).toHaveCount(0);
  await expect(page.locator('.yunbao-g2-sidebar-submenu-trigger')).toBeFocused();
  await page.keyboard.press('Escape'); await expect(menu).toHaveCount(0);
  await page.getByTestId('workspace-row-a').click({ button: 'right' });
  await page.locator('.yunbao-g2-sidebar-submenu-trigger').hover();
  const submenu = page.locator('.yunbao-g2-sidebar-submenu');
  await expect(submenu).toBeVisible();
  const triggerBox = (await page.locator('.yunbao-g2-sidebar-submenu-trigger').boundingBox())!;
  const subBox = (await submenu.boundingBox())!;
  await page.mouse.move(subBox.x + 15, triggerBox.y + triggerBox.height / 2, { steps: 20 });
  await expect(submenu).toBeVisible();
  await submenu.getByRole('menuitem').first().click();
  expect(await page.evaluate(() => (window as any).moves)).toEqual([['a', '__default__']]);
  await page.evaluate(() => { (window as any).moves = []; });
  const dropBefore = async (source: string, target: string, event: string) => page.getByTestId(`workspace-row-${target}`).evaluate((element, args) => {
    const dataTransfer = new DataTransfer(); dataTransfer.setData('application/x-yunbao-workspace', args.source);
    const rect = element.getBoundingClientRect();
    element.dispatchEvent(new DragEvent(args.event, { bubbles: true, cancelable: true, clientX: rect.x + 15, clientY: rect.y + 1, dataTransfer }));
  }, { source, event });
  await dropBefore('a', 'c', 'dragover');
  await expect(page.locator('.yunbao-g2-sidebar-drop-indicator')).toHaveCount(1);
  await dropBefore('a', 'c', 'drop');
  expect(await page.evaluate(() => (window as any).reorders.at(-1))).toEqual([['b', 'a', 'c'], { workspaceId: 'a', targetGroupId: '__default__' }]);
  await page.evaluate(() => (window as any).setGroups([{ id: 'g', name: '组 G', workspace_ids: ['a', 'b'], collapsed: false }]));
  await expect(page.getByTestId('repo-group-g')).toBeVisible();
  await dropBefore('c', 'b', 'drop');
  expect(await page.evaluate(() => (window as any).reorders.at(-1))).toEqual([['a', 'c', 'b'], { workspaceId: 'c', targetGroupId: 'g' }]);
  // Pointer fallback has the same reorder/membership receipt as HTML5 DnD.
  await page.getByTestId('workspace-row-c').evaluate(element => {
    const rect = element.getBoundingClientRect(); element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: rect.x + 5, clientY: rect.y + 5 }));
  });
  const b = (await page.getByTestId('workspace-row-b').boundingBox())!;
  await page.mouse.move(b.x + 15, b.y + 1); await page.mouse.up();
  expect(await page.evaluate(() => (window as any).reorders.at(-1))).toEqual([['a', 'c', 'b'], { workspaceId: 'c', targetGroupId: 'g' }]);
  expect(await page.evaluate(() => (window as any).moves)).toEqual([]);
  expect(errors).toEqual([]);
});

test('question answer state belongs to the run and interaction, not a reused question ID', async ({ page }) => {
  await local(page, 'runner-feed', 'light', 'zh');
  const show = (run: string, step: string) => page.evaluate(({run, step}) => (window as any).setRunnerState({
    run_id: run, status: 'awaiting_human', workflow_id: '', active_node_id: '', active_agent: 'Assistant',
    current_instruction: '', terminal_logs: [], changed_files: [], messages: [],
    approval_required: { tool_call_id: 'call_auto_0', step_id: step, kind: 'question', func_name: 'ask_user_question', func_args: {} },
    question_card: { questionId: step, question: '选择执行方式', status: 'pending',
      options: [{ id: 'one', label: '检查代码' }, { id: 'two', label: '检查日志' }] },
  }), {run, step});
  const option = page.getByTestId('question-option-two');
  await show('A', 'step-A');
  await option.click(); await expect(option).toHaveAttribute('aria-checked', 'true');
  await show('B', 'step-A');
  await expect(option).toHaveAttribute('aria-checked', 'false');
  await option.click(); await expect(option).toHaveAttribute('aria-checked', 'true');
  await show('B', 'step-C');
  await expect(option).toHaveAttribute('aria-checked', 'false');
});

test('merged assistant footer actions save the complete visible turn and select its visible owner', async ({ page }) => {
  await page.addInitScript(() => { (window as any).recordForkTest = true; });
  await local(page, 'runner-feed', 'light', 'zh');
  const writes: string[] = [];
  await page.route('**/api/workspace/notes/create', route => {
    writes.push(route.request().postDataJSON().content);
    return route.fulfill({json:{name:'Saved',path:'Saved.md'}});
  });
  await page.evaluate(() => (window as any).setRunnerState({
    run_id: 'footer-run', status: 'idle', workflow_id: '', active_node_id: '', active_agent: 'Assistant',
    current_instruction: '', terminal_logs: [], changed_files: [], messages: [
      {id:'narration',turnId:'one-turn',agent:'Assistant',text:'Inspecting source.',contentBlocks:[{id:'narration-block',kind:'narration',seq:0,text:'Inspecting source.',lifecycle:'sealed'}]},
      {id:'answer',turnId:'one-turn',agent:'Assistant',text:'Verified answer.',contentBlocks:[{id:'answer-block',kind:'answer',seq:1,text:'Verified answer.',lifecycle:'sealed'}]},
    ],
  }));
  const more = page.getByTitle('更多操作');
  await expect(more).toHaveCount(1);
  await more.click(); await page.getByRole('menuitem', { name: '存为笔记' }).click();
  await expect.poll(() => writes).toEqual(['Inspecting source.\n\nVerified answer.']);
  await more.click(); await page.getByRole('menuitem', { name: '从此处开分支' }).click();
  expect(await page.evaluate(() => (window as any).forkedMessages)).toEqual(['answer']);
  await more.click(); await page.getByRole('menuitem', { name: '多选（网页 / 笔记）' }).click();
  await expect(page.locator('[data-message-anchor="narration"] .is-message-selected')).toHaveCount(1);
  await page.getByRole('button', { name: '存为笔记', exact: true }).click();
  await expect.poll(() => writes).toEqual(Array(2).fill('Inspecting source.\n\nVerified answer.'));
});

test('visible error aliases select a turn only once and comments anchor rendered Markdown', async ({ page }) => {
  await local(page, 'runner-feed', 'light', 'zh');
  const notes: string[] = [], comments: any[] = [];
  await page.route('**/api/workspace/notes/create', route => {
    notes.push(route.request().postDataJSON().content); return route.fulfill({json:{name:'Saved',path:'Saved.md'}});
  });
  await page.route('**/api/yunbao/annotations', route => {
    if (route.request().method()==='GET') return route.fulfill({json:{annotations:comments}});
    const record = {...route.request().postDataJSON(), id:'comment',status:'open',workspace:'',created_at:'2026-10-11',updated_at:'2026-10-11'};
    comments.push(record); return route.fulfill({json:{annotation:record}});
  });
  await page.evaluate(() => (window as any).setRunnerState({
    run_id:'error-footer',status:'idle',workflow_id:'',active_node_id:'',active_agent:'Assistant',current_instruction:'',terminal_logs:[],changed_files:[],messages:[
      {id:'intro',turnId:'one',agent:'Assistant',text:'**Inspect** source.\n\nNext paragraph.',contentBlocks:[{id:'intro-block',kind:'narration',seq:0,text:'**Inspect** source.\n\nNext paragraph.',lifecycle:'sealed'}]},
      {id:'failure',turnId:'one',agent:'Assistant',text:'Tool failure',status:'FAILED',contentBlocks:[{id:'failure-block',kind:'error',seq:1,payload:{message:'Tool failure'},lifecycle:'failed'}]},
    ],
  }));
  await expect(page.getByText('Tool failure', { exact: true })).toHaveCount(1);
  await page.getByTitle('批注：对这条回复提修改建议').click();
  await page.getByPlaceholder('添加评论…').fill('Verify the error');
  await page.getByRole('button',{name:/^保存/}).click();
  await expect.poll(()=>comments.length).toBe(1);
  expect(comments[0]).toMatchObject({message_id:'intro',anchor_kind:'dom-text-v1',quote:'Inspect source.'});
  expect(comments[0].quote).not.toContain('**');
  const located = await page.locator('[data-message-anchor="intro"] [data-message-content]').evaluate(async (node, record) => {
    const {selectQuoteInElement} = await import('/src/services/annotationDom.ts');
    const ok = selectQuoteInElement(node as HTMLElement, record.quote, record.range_start, record.range_end, record.anchor_kind, true);
    return {ok,selected:window.getSelection()?.toString()};
  }, comments[0]);
  expect(located).toEqual({ok:true,selected:comments[0].quote});
  await page.getByTitle('更多操作').click(); await page.getByRole('menuitem',{name:'多选（网页 / 笔记）'}).click();
  await expect(page.locator('.g2-message-selection-toolbar')).toContainText('1');
  await page.locator('[data-message-anchor="failure"]').click();
  await expect(page.locator('.g2-message-selection-toolbar')).toContainText('0');
  await page.locator('[data-message-anchor="intro"]').click();
  await page.getByRole('button',{name:'存为笔记',exact:true}).click();
  await expect.poll(()=>notes.length).toBe(1);
  expect(notes[0].match(/Tool failure/g)).toHaveLength(1);
  expect(notes[0].match(/Inspect/g)).toHaveLength(1);
});

for (const [kind, markdown] of [
  ['table', '| A | B |\n| --- | --- |\n| one | two |'],
  ['h4', '#### Heading only'], ['h5', '##### Heading only'], ['h6', '###### Heading only'],
  ['code', '```text\nOnly code\n```'],
]) test(`footer comments anchor ${kind}-only replies without including controls`, async ({ page }) => {
  await local(page, 'runner-feed', 'light', 'zh');
  const comments: any[] = [];
  await page.route('**/api/yunbao/annotations', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { annotations: comments } });
    const record = { ...route.request().postDataJSON(), id: 'comment', status: 'open', workspace: '', created_at: '2026-10-11', updated_at: '2026-10-11' };
    comments.push(record); return route.fulfill({ json: { annotation: record } });
  });
  await page.evaluate(text => (window as any).setRunnerState({
    run_id: 'comment-body', status: 'idle', workflow_id: '', active_node_id: '', active_agent: 'Assistant', current_instruction: '', terminal_logs: [], changed_files: [],
    messages: [{ id: 'answer', turnId: 'one', agent: 'Assistant', text, contentBlocks: [{ id: 'body', kind: 'answer', seq: 0, text, lifecycle: 'sealed' }] }],
  }), markdown);
  await page.getByTitle('批注：对这条回复提修改建议').click();
  await expect(page.getByPlaceholder('添加评论…')).toBeVisible({ timeout: 2000 });
  await page.getByPlaceholder('添加评论…').fill('Check this');
  await page.getByRole('button', { name: /^保存/ }).click();
  await expect.poll(() => comments.length).toBe(1);
  expect(comments[0]).toMatchObject({ message_id: 'answer', anchor_kind: 'dom-text-v1', quote: kind === 'table' ? 'A' : kind === 'code' ? 'Only code' : 'Heading only' });
  const located = await page.locator('[data-message-anchor="answer"] [data-message-content]').evaluate(async (node, record) => {
    const { selectQuoteInElement } = await import('/src/services/annotationDom.ts');
    const ok = selectQuoteInElement(node as HTMLElement, record.quote, record.range_start, record.range_end, record.anchor_kind, true);
    return { ok, selected: window.getSelection()?.toString() };
  }, comments[0]);
  expect(located).toEqual({ ok: true, selected: comments[0].quote });
});

test('human cards retain drafts on failure, bind exact targets and release stale visits', async ({ page }) => {
  await page.route('**/api/**', route => route.abort());
  await page.addInitScript(() => { (window as any).recordHumanTest = true; });
  await local(page, 'runner-feed', 'light', 'zh');
  const state = (id: string, plan = false, runId = 'approval-run') => ({
    run_id: runId, workflow_id: '', status: 'awaiting_human', active_node_id: '', active_agent: 'Assistant',
    current_instruction: '', terminal_logs: [], changed_files: [],
    approval_required: { tool_call_id: id, step_id: `step-${id}`, func_name: plan ? 'propose_plan' : 'bash', kind: plan ? 'plan' : 'tool', func_args: plan ? { steps: ['Inspect source'] } : { command: 'echo test' } },
    messages: plan ? [{ id: `message-${id}`, agent: 'Assistant', text: '', planCard: {
      kind: 'plan_review', status: 'pending', title: 'Plan', steps: ['Inspect source'], summary: 'Audit', toolCallId: `step-${id}`,
    } }] : [],
  });
  const show = async (value: ReturnType<typeof state>) => page.evaluate(value => (window as any).setRunnerState(value), value);
  const card = page.getByTestId('chat-dock-interaction-approval');
  await show(state('A'));
  for (const action of ['approval-approve-once', 'approval-reject']) {
    await card.getByTestId(action).click();
    await expect(card.getByRole('alert')).toHaveText('确认传输失败，意见已保留');
    await expect(card.getByTestId(action)).toBeEnabled();
  }
  expect(await page.evaluate(() => (window as any).humanActions[0].args[1])).toEqual({ runId: 'approval-run', toolCallId: 'A', stepId: 'step-A' });
  await show(state('plan', true));
  await card.getByTestId('plan-step-comment-0').fill('Verify it');
  await card.getByTestId('approval-revise').click();
  await card.locator('textarea').fill('Keep it small');
  await card.locator('textarea').press('Enter');
  await expect(card.getByRole('alert')).toBeVisible();
  await expect(card.locator('textarea')).toHaveValue('Keep it small');
  await expect(card.getByTestId('plan-step-comment-0')).toHaveValue('Verify it');
  expect(JSON.parse(await page.evaluate(() => (window as any).humanActions.at(-1).args[0]))).toEqual({ note: 'Keep it small', stepComments: [{ step: 1, text: 'Inspect source', comment: 'Verify it' }] });
  await show(state('A'));
  await page.evaluate(() => { (window as any).humanDeferred = true; });
  await card.getByTestId('approval-approve-once').evaluate(button => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
  const sent = await page.evaluate(() => (window as any).humanActions.length);
  expect(sent).toBe(4); // Same-frame double click submits only once.
  await expect(card.getByTestId('approval-approve-once')).toBeDisabled();
  await show(state('B'));
  await expect(card.getByTestId('approval-approve-once')).toBeEnabled();
  await show(state('A'));
  await page.evaluate(() => (window as any).humanReject(new Error('Old visit error')));
  await expect(card.getByRole('alert')).toHaveCount(0);
  await expect(card.getByTestId('approval-approve-once')).toBeEnabled();
  await card.getByTestId('approval-approve-once').click();
  await show(state('A', false, 'other-run'));
  await page.evaluate(() => (window as any).humanResolve());
  await expect(card.getByTestId('approval-approve-once')).toBeEnabled();
});

for (const theme of ['light', 'dark']) test(`2.4.0 rich Markdown native metadata, math and diagram: ${theme}`, async ({ context }, info) => {
  test.setTimeout(60_000);
  const reference = await context.newPage(), main = await context.newPage();
  const errors: string[] = [];
  main.on('pageerror', error => errors.push(error.message));
  await main.route('**/api/**', route => route.abort());
  await official(reference, 'frontmatter', theme);
  await local(main, 'markdown', theme);
  const yaml = 'title: 核对元数据\ntags: [证据, 0, false, null]\nobject: {nested: value}\ntext: |\n  first\n  second';
  await reference.evaluate(text => (window as any).setMarkdown(text), yaml);
  await main.evaluate(text => (window as any).setMarkdown(`---\n${text}\n---\nBody`), yaml);
  await expect(main.locator('.metadata-fields')).toBeVisible();
  const metadata = (page: Page) => page.locator('.md-frontmatter').evaluate(element => ({
    text: element.textContent,
    styles: ['.metadata-fields', 'dt', 'dd', '.metadata-value', '.metadata-tags', '.ui-badge'].map(selector => {
      const style = getComputedStyle(element.querySelector(selector)!);
      return Object.fromEntries(['color', 'backgroundColor', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'padding', 'gap', 'borderRadius'].map(key => [key, style[key as any]]));
    }),
  }));
  expect(await metadata(main)).toEqual(await metadata(reference));
  await official(reference, 'markdown', theme);
  const math = '公式 $x^2$，预算 $5 和 $10。\n\n$$\n\\frac{a}{b}\n$$';
  for (const page of [reference, main]) {
    await page.evaluate(text => (window as any).setMarkdown(text), math);
    await expect(page.locator('.katex')).toHaveCount(2);
    await expect(page.locator('#sample')).toContainText('预算 $5 和 $10');
  }
  const formula = (page: Page) => page.locator('.katex-display').evaluate(element => {
    const style = getComputedStyle(element), inner = getComputedStyle(element.querySelector('.katex')!);
    return {font: style.fontFamily, size: style.fontSize, margin: style.margin, padding: style.padding, align: inner.textAlign};
  });
  const families = await proseFamilies(reference, main);
  const expectedFormula = await formula(reference);
  expect(expectedFormula.font).toBe(families.ui);
  expect(await formula(main)).toEqual({ ...expectedFormula, font: families.reading });
  for (const content of ['$$x^2$$ 尾文', '$$\nx^2\n$$ 尾文', '\\[x^2\\]', '\\[\nx^2\n\\] 尾文', '    $x^2$', '    $$x^2$$']) {
    for (const page of [reference, main]) await page.evaluate(text => (window as any).setMarkdown(text), content);
    const count = content.startsWith('    ') ? 0 : 1;
    for (const page of [reference, main]) {
      await expect(page.locator('.katex')).toHaveCount(count);
      if (content.includes('尾文')) await expect(page.locator('#sample')).toContainText('尾文');
      else if (!count) await expect(page.locator('pre').filter({ hasText: content.trim() }).first()).toBeVisible();
    }
  }
  for (const page of [reference, main]) {
    await page.evaluate(() => (window as any).setMarkdown('```mermaid\nflowchart LR\n A[开始] --> B[完成]\n```'));
    await expect(page.locator('.mermaid-block-header, .g2-mermaid')).toBeVisible();
    await expect(page.getByText('开始', { exact: true })).toBeVisible();
    const diagram = page === reference ? page.locator('.mermaid-preview-area svg') : page.locator('.g2-mermaid-preview svg');
    await expect(diagram).toHaveCount(1);
  }
  const header = (page: Page, selector: string) => page.locator(selector).evaluate(element => {
    const style = getComputedStyle(element);
    return Object.fromEntries(['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'padding', 'minHeight', 'gap'].map(key => [key, style[key as any]]));
  });
  expect(await header(main, '.g2-mermaid .g2-markdown-code-block__header')).toEqual(await header(reference, '.mermaid-block-header'));
  const diagramAppearance = (page: Page) => page.locator('svg.flowchart').evaluate(element => ({
    viewBox: element.getAttribute('viewBox'),
    box: Object.fromEntries(['backgroundColor', 'height', 'minHeight', 'padding', 'borderRadius'].map(key => [key, getComputedStyle(element.closest('.mermaid-preview-area, .g2-mermaid-preview')!)[key as any]])),
    colors: ['.node rect', '.flowchart-link', '.label text'].map(selector => {
      const style = getComputedStyle(element.querySelector(selector)!);
      return { fill: style.fill, stroke: style.stroke, font: style.fontFamily };
    }),
  }));
  expect(await diagramAppearance(main)).toEqual(await diagramAppearance(reference));
  await main.getByRole('tab', { name: 'Code', exact: true }).click();
  await expect(main.locator('.g2-markdown-code-block__body')).toBeVisible();
  await main.getByRole('tab', { name: 'Preview', exact: true }).click();
  await expect(main.locator('.g2-mermaid-preview')).toBeVisible();
  await main.setViewportSize({ width: 360, height: 700 });
  expect(await main.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await main.screenshot({ path: info.outputPath(`rich-markdown-${theme}.png`) });
  for (const page of [reference, main]) {
    await page.evaluate(() => (window as any).setMarkdown('```mermaid\nsequenceDiagram\n Alice->>Bob: Hello\n```'));
    await expect(page.locator('svg rect.actor').first()).toBeVisible();
  }
  const actors = (page: Page) => page.locator('svg').filter({ has: page.locator('rect.actor') }).evaluate(element => (
    ['rect.actor', 'text.actor', '.actor-line', '.messageText'].map(selector => {
      const style = getComputedStyle(element.querySelector(selector)!);
      return { fill: style.fill, stroke: style.stroke, font: style.fontFamily };
    })
  ));
  expect(await actors(main)).toEqual(await actors(reference));
  await main.evaluate(() => (window as any).setMarkdown('```mermaid\nnot a valid diagram\n```'));
  await expect(main.locator('.g2-markdown-render-error')).toBeVisible();
  await expect(main.locator('.g2-mermaid-preview')).toHaveCount(0);
  await expect(main.locator('.g2-markdown-code-block__body')).toContainText('not a valid diagram');
  await main.evaluate(() => (window as any).setMarkdown('---\nbad: [unfinished\n---\n$$\n\\frac{\n$$'));
  await expect(main.locator('.metadata-source')).toHaveText('bad: [unfinished');
  await expect(main.locator('.g2-math-source')).toContainText('\\frac{');
  await expect(main.locator('.g2-math-block [role="status"]')).toBeVisible();
  expect(errors).toEqual([]);
});

for (const theme of ['light', 'dark']) test(`quoted Markdown keeps 2.4.0 block math, spacing and literal code: ${theme}`, async ({ context }, info) => {
  const reference = await context.newPage(), main = await context.newPage();
  const errors: string[] = [];
  main.on('pageerror', error => errors.push(error.message));
  await official(reference, 'markdown', theme);
  await local(main, 'markdown', theme);
  const families = await proseFamilies(reference, main);
  const geometry = (page: Page) => page.locator('#sample').evaluate(root => {
    const top = root.getBoundingClientRect().top;
    return Array.from(root.querySelectorAll('blockquote,p,.katex-display'), element => {
      const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
      return { tag: element.tagName, top: rect.top - top, height: rect.height,
        font: style.font, color: style.color, margin: style.margin, padding: style.padding };
    });
  });
  for (const source of ['Before.\n\n$$x^2$$\n\nAfter.', '> First.\n>\n> Second.', '> Before.\n>\n> $$\n> x^2\n> $$\n>\n> After.', '>> $$x^2$$']) {
    for (const page of [reference, main]) {
      await page.evaluate(text => (window as any).setMarkdown(text), source);
      await expect(page.locator('.katex-display')).toHaveCount(source.includes('$$') ? 1 : 0);
      if (source.includes('After.')) await expect(page.locator('#sample')).toContainText('After.');
      if (source.includes('Second.')) await expect(page.locator('#sample')).toContainText('Second.');
      await page.evaluate(() => document.fonts.ready);
    }
    await expect(async () => expect(await geometry(main)).toEqual(
      (await geometry(reference)).map(row => ({...row, font: row.font.replace(families.ui, families.reading)}))
    )).toPass({ timeout: 15_000 });
  }
  await main.locator('#sample').screenshot({ path: info.outputPath(`quoted-math-${theme}.png`) });
  for (const source of ['> ```text\n> [!NOTE]\n> $$x$$\n> ```', '>     $$x$$', '> ```note:example.md\n> # Evidence\n> ```', '> $$\n> x^2']) {
    for (const page of [reference, main]) {
      await page.evaluate(text => (window as any).setMarkdown(text), source);
      await expect(page.locator('.katex')).toHaveCount(0);
      await expect(page.locator('blockquote')).toHaveCount(1);
    }
    if (source.includes('[!NOTE]')) {
      for (const page of [reference, main]) await expect(page.locator('pre').first()).toContainText('[!NOTE]');
      await expect(main.locator('.yunbao-chat-callout')).toHaveCount(0);
    }
    if (source.includes('note:')) for (const page of [reference, main]) await expect(page.getByRole('button', { name: 'Copy', exact: true })).toHaveCount(1);
  }
  for (const depth of [1000, 3000]) {
    await main.evaluate(value => (window as any).setMarkdown('> '.repeat(value) + 'deep-leaf'), depth);
    await expect(main.locator('blockquote')).toHaveCount(100);
    await expect(main.locator('#sample')).toContainText('> '.repeat(depth - 100) + 'deep-leaf');
  }
  expect(errors).toEqual([]);
});

for(const stop of ['blur','buttons-zero','pointercancel','lostpointercapture']) test(`Mermaid drag stops after ${stop} and a new gesture works`,async({page})=>{
  await local(page,'markdown');
  await page.evaluate(()=>(window as any).setMarkdown('```mermaid\nflowchart LR\n A --> B\n```'));
  const preview=page.locator('.g2-mermaid-preview[role="img"]');
  await expect(preview.locator('svg')).toBeVisible();
  await preview.evaluate(el=>el.addEventListener('pointerdown',event=>(window as any).mermaidPointer=(event as PointerEvent).pointerId));
  const point=await preview.boundingBox();
  const origin={x:point!.x+70,y:point!.y+100};
  const position=()=>preview.locator('.g2-mermaid-canvas').evaluate(el=>{const m=new DOMMatrix(getComputedStyle(el).transform);return{x:m.e,y:m.f}});
  await page.mouse.move(origin.x,origin.y);await page.mouse.down();
  await page.mouse.move(origin.x+30,origin.y+20);
  await expect.poll(position).toEqual({x:30,y:20});
  await preview.evaluate((el,stop)=>{
    if(stop==='blur')window.dispatchEvent(new Event('blur'));
    else el.dispatchEvent(new PointerEvent(stop==='buttons-zero'?'pointermove':stop,{bubbles:true,pointerId:(window as any).mermaidPointer,buttons:0,clientX:900,clientY:800}));
  },stop);
  await page.mouse.move(origin.x+60,origin.y+50);
  await page.mouse.up();
  await expect.poll(position).toEqual({x:30,y:20});
  await page.mouse.move(origin.x,origin.y);await page.mouse.down();
  await page.mouse.move(origin.x+10,origin.y+10);await page.mouse.up();
  await expect.poll(position).toEqual({x:40,y:30});
});

test('Mermaid ignores other pointers and clears the gesture on close or source replacement',async({page})=>{
  await local(page,'markdown');
  const source='```mermaid\nflowchart LR\n A --> B\n```';
  await page.evaluate(source=>(window as any).setMarkdown(source),source);
  await page.getByRole('button',{name:'Open',exact:true}).click();
  const preview=page.locator('.g2-mermaid-dialog .g2-mermaid-preview');
  await expect(preview.locator('svg')).toBeVisible();
  await preview.evaluate(el=>el.addEventListener('pointerdown',event=>(window as any).mermaidPointer=(event as PointerEvent).pointerId));
  const box=await preview.boundingBox();
  await page.mouse.move(box!.x+60,box!.y+100);await page.mouse.down();
  await preview.evaluate(el=>{
    const id=(window as any).mermaidPointer+100;
    for(const type of ['pointerdown','pointermove','pointercancel','lostpointercapture'])el.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerId:id,button:0,buttons:1,clientX:900,clientY:800}));
  });
  await page.mouse.move(box!.x+90,box!.y+120);
  const position=(selector:string)=>page.locator(selector).evaluate(el=>{const m=new DOMMatrix(getComputedStyle(el).transform);return{x:m.e,y:m.f}});
  await expect.poll(()=>position('.g2-mermaid-dialog .g2-mermaid-canvas')).toEqual({x:30,y:20});
  await page.keyboard.press('Escape');await page.mouse.up();
  await expect(page.locator('.g2-mermaid-dialog')).toHaveCount(0);
  await page.getByRole('button',{name:'Open',exact:true}).click();
  await expect.poll(()=>position('.g2-mermaid-dialog .g2-mermaid-canvas')).toEqual({x:30,y:20});
  await page.evaluate(()=>(window as any).setMarkdown('```mermaid\nflowchart LR\n C --> D\n```'));
  await expect(page.locator('.g2-mermaid-dialog')).toHaveCount(0);
  await expect.poll(()=>position('.g2-mermaid-canvas')).toEqual({x:0,y:0});
});

test('Mermaid ordinary touch leaves page scrolling available and zoom enables panning',async({page})=>{
  await local(page,'markdown');
  await page.evaluate(()=>(window as any).setMarkdown('```mermaid\nflowchart LR\n A --> B\n```'));
  const preview=page.locator('.g2-mermaid-preview[role="img"]');await expect(preview.locator('svg')).toBeVisible();
  const touch=()=>preview.evaluate(el=>{
    // Synthetic pointers have no browser capture; isolate the dispatch boundary.
    el.setPointerCapture=()=>{};
    const accepted=!el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true,pointerType:'touch',pointerId:19,button:0,buttons:1,clientX:10,clientY:10}));
    el.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,pointerType:'touch',pointerId:19,buttons:1,clientX:40,clientY:40}));
    el.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerType:'touch',pointerId:19,buttons:0}));
    return accepted;
  });
  expect(await preview.evaluate(el=>getComputedStyle(el).touchAction)).toBe('auto');
  expect(await touch()).toBe(false);
  await page.getByRole('button',{name:'Zoom in',exact:true}).click();
  expect(await preview.evaluate(el=>getComputedStyle(el).touchAction)).toBe('none');
  expect(await touch()).toBe(true);
  await expect.poll(()=>preview.locator('.g2-mermaid-canvas').evaluate(el=>new DOMMatrix(getComputedStyle(el).transform).e)).toBe(30);
});

test('Mermaid releases active capture and blur listener on dialog close and unmount',async({page})=>{
  await local(page,'markdown');
  await page.evaluate(()=>{
    const active=new Set<EventListenerOrEventListenerObject>();(window as any).mermaidListeners=active;
    const add=window.addEventListener.bind(window),remove=window.removeEventListener.bind(window);
    window.addEventListener=((type:string,listener:EventListenerOrEventListenerObject,options:any)=>{if(type==='blur')active.add(listener);add(type,listener,options)}) as typeof window.addEventListener;
    window.removeEventListener=((type:string,listener:EventListenerOrEventListenerObject,options:any)=>{if(type==='blur')active.delete(listener);remove(type,listener,options)}) as typeof window.removeEventListener;
    (window as any).setMarkdown('```mermaid\nflowchart LR\n A --> B\n```');
  });
  for(const action of ['close','unmount']){
    await page.getByRole('button',{name:'Open',exact:true}).click();
    const preview=page.locator('.g2-mermaid-dialog .g2-mermaid-preview');
    const box=await preview.boundingBox();
    await page.evaluate(()=>(window as any).beforeDragListeners=new Set((window as any).mermaidListeners));
    await page.mouse.move(box!.x+60,box!.y+100);await page.mouse.down();
    expect(await page.evaluate(()=>{
      (window as any).dragListeners=[...(window as any).mermaidListeners].filter(listener=>!(window as any).beforeDragListeners.has(listener));
      return (window as any).dragListeners.length;
    })).toBe(1);
    if(action==='close')await page.keyboard.press('Escape');
    else await page.evaluate(()=>(window as any).setMarkdown('Released diagram'));
    await expect.poll(()=>page.evaluate(()=>(window as any).dragListeners.every((listener:EventListener)=>!(window as any).mermaidListeners.has(listener)))).toBe(true);
    await page.mouse.up();
  }
});

test('Mermaid unzoomed browser touch gesture scrolls the document',async({page},info)=>{
  test.skip(info.project.name!=='visual-browser','真实触摸注入需要 Chromium CDP；WebKit 覆盖事件条件与 touch-action，不冒充设备手势');
  await local(page,'markdown');
  await page.evaluate(()=>{
    document.body.style.minHeight='2400px';
    (window as any).setMarkdown('```mermaid\nflowchart LR\n A --> B\n```');
  });
  const preview=page.locator('.g2-mermaid-preview[role="img"]');await expect(preview.locator('svg')).toBeVisible();
  await preview.scrollIntoViewIfNeeded();
  const box=await preview.boundingBox(),before=await page.evaluate(()=>scrollY);
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
  const x=box!.x+Math.min(box!.width/2,200),y=box!.y+280;
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y,id:1}]});
  for(let offset=20;offset<=160;offset+=20)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y-offset,id:1}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await expect.poll(()=>page.evaluate(()=>scrollY)).toBeGreaterThan(before+50);
  await expect.poll(()=>preview.locator('.g2-mermaid-canvas').evaluate(el=>new DOMMatrix(getComputedStyle(el).transform).e)).toBe(0);
  await cdp.detach();
});

for (const theme of ['light', 'dark']) test(`Mermaid export, zoom and expanded view retain the current source: ${theme}`, async ({ context }, info) => {
  const reference = await context.newPage(), main = await context.newPage();
  await official(reference, 'markdown', theme);
  await local(main, 'markdown', theme);
  const expandedAppearance: unknown[] = [];
  for (const page of [reference, main]) {
    await page.evaluate(() => (window as any).setMarkdown('```mermaid\nflowchart LR\n A[原始证据] --> B[结果]\n```'));
    await expect(page.locator('svg.flowchart')).toHaveCount(1);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^mermaid-diagram-\d+\.svg$/);
    expect(readFileSync((await file.path())!, 'utf8')).toContain('原始证据');
    const trigger = page.getByRole('button', { name: 'Open', exact: true });
    await trigger.focus(); await trigger.click();
    const modal = page.locator('.mermaid-modal-panel, .g2-mermaid-dialog');
    await expect(modal).toBeVisible();
    await expect(modal).toContainText('原始证据');
    const reset = modal.getByRole('button', { name: /100%/ });
    await expect(reset).toBeVisible();
    // The donor's first two modal buttons are zoom-in/out without labels.
    await modal.getByRole('button').nth(1).click();
    await expect(modal.getByRole('button', { name: /90%/ })).toBeVisible();
    await modal.getByRole('button', { name: /90%/ }).click();
    await expect(reset).toBeVisible();
    expandedAppearance.push(await modal.evaluate(node => {
      const svg = node.querySelector('svg.flowchart')!;
      const canvas = node.querySelector('.g2-mermaid-preview, .mermaid-preview-area')!;
      const styles = (element: Element) => Object.fromEntries(['backgroundColor', 'padding'].map(key => [key, getComputedStyle(element)[key as any]]));
      return { panel: styles(node), canvas: styles(canvas), svg: styles(svg),
        buttons: Array.from(node.querySelectorAll('button')).slice(0, 3).map(button => Object.fromEntries(
          ['width', 'height', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'borderRadius'].map(key => [key, getComputedStyle(button)[key as any]]))),
        zoomGlyphs: Array.from(node.querySelectorAll('button')).slice(0, 2).map(button => Boolean(button.querySelector('svg path,svg circle'))) };
    }));
    await modal.screenshot({ path: info.outputPath(`mermaid-${page === main ? 'local' : 'official'}-${theme}.png`) });
    await page.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
    // The donor loses focus after using its zoom controls; our shared Dialog
    // keeps the existing accessibility guarantee on close.
    if (page === main) await expect(trigger).toBeFocused();
  }
  expect(expandedAppearance[1]).toEqual(expandedAppearance[0]);
  await main.getByRole('button', { name: 'Open', exact: true }).click();
  await main.evaluate(() => (window as any).setMarkdown('```mermaid\nflowchart LR\n X[新证据] --> Y\n```'));
  await expect(main.locator('.g2-mermaid-dialog')).toHaveCount(0);
  await expect(main.locator('.g2-mermaid-preview')).toContainText('新证据');
  await expect(main.locator('.g2-mermaid-preview')).not.toContainText('原始证据');
  await main.setViewportSize({ width: 360, height: 500 });
  await main.getByRole('button', { name: 'Open', exact: true }).click();
  await expect.poll(async () => {
    const box = await main.locator('.g2-mermaid-dialog').boundingBox();
    return box!.y + box!.height;
  }).toBeLessThanOrEqual(500);
  const bounds = await main.locator('.g2-mermaid-dialog').boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(360);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(500);
  const canvas = main.locator('.g2-mermaid-dialog .g2-mermaid-preview');
  const position = await canvas.boundingBox();
  await main.mouse.move(position!.x + 40, position!.y + 120);
  await main.mouse.down();
  await main.mouse.move(position!.x + 120, position!.y + 160);
  await main.mouse.up();
  expect(await canvas.locator('.g2-mermaid-canvas').evaluate(node => {
    const transform = new DOMMatrix(getComputedStyle(node).transform);
    return { x: transform.e, y: transform.f };
  })).toEqual({ x: 80, y: 40 });
  const zoomIn = main.getByRole('button', { name: 'Zoom in', exact: true });
  const zoomOut = main.getByRole('button', { name: 'Zoom out', exact: true });
  for (let i = 0; i < 20; i += 1) await zoomIn.click();
  await expect(zoomIn).toBeDisabled();
  await expect(main.getByRole('button', { name: /300%/ })).toBeVisible();
  for (let i = 0; i < 25; i += 1) await zoomOut.click();
  await expect(zoomOut).toBeDisabled();
  await expect(main.getByRole('button', { name: /50%/ })).toBeVisible();
  await main.evaluate(() => (window as any).setMarkdown('```mermaid\ninvalid\n```'));
  await expect(main.locator('.g2-markdown-render-error')).toBeVisible();
  await expect(main.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
  await expect(main.getByRole('button', { name: 'Open', exact: true })).toBeDisabled();
});

test('rich Markdown delayed loading, theme and malicious input retain the current document', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', route => route.abort());
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let requested!: () => void;
  const seen = new Promise<void>(resolve => { requested = resolve; });
  await page.route(url => url.pathname.endsWith('/mermaid.js'), async route => {
    requested(); await held; await route.continue();
  });
  await local(page, 'markdown');
  await page.evaluate(() => (window as any).setMarkdown('```mermaid\nflowchart LR\n A[旧内容] --> B\n```'));
  await seen;
  await page.evaluate(() => (window as any).setMarkdown('```mermaid\nflowchart LR\n A[新内容] --> B\n```'));
  await expect(page.locator('.g2-markdown-code-block__body')).toContainText('新内容');
  release();
  await expect(page.locator('.g2-mermaid-preview svg')).toHaveCount(1);
  await expect(page.locator('.g2-mermaid-preview')).toContainText('新内容');
  await expect(page.locator('#sample')).not.toContainText('旧内容');
  const before = await page.locator('svg.flowchart .node rect').first().evaluate(element => getComputedStyle(element).fill);
  await page.evaluate(() => { document.documentElement.setAttribute('data-color-scheme', 'dark'); document.documentElement.style.colorScheme = 'dark'; });
  await expect.poll(() => page.locator('svg.flowchart .node rect').first().evaluate(element => getComputedStyle(element).fill)).not.toBe(before);
  await page.evaluate(() => (window as any).setMarkdown('```mermaid\nflowchart LR\n A[Safe] --> B\n click A "javascript:window.pwned=1"\n```'));
  await expect(page.locator('.g2-mermaid-preview')).toContainText('Safe');
  expect(await page.locator('.g2-mermaid-preview script, .g2-mermaid-preview [onclick], .g2-mermaid-preview a[href^="javascript:"]').count()).toBe(0);
  expect(await page.evaluate(() => (window as any).pwned)).toBeUndefined();
  await page.evaluate(() => {
    (window as any).setMarkdown('$OLD$');
    requestAnimationFrame(() => (window as any).setMarkdown('$NEW$'));
  });
  await expect(page.locator('.katex')).toContainText('NEW');
  await expect(page.locator('#sample')).not.toContainText('OLD');
  expect(errors).toEqual([]);
});

for (const theme of ['light', 'dark'] as const)
for (const dpr of [1, 2])
test(`2.4.0 global typography and palette actually resolve: ${theme} DPR ${dpr}`, async ({ browser }, info) => {
  test.setTimeout(45_000);
  const context = await browser.newContext({ viewport: { width: 1000, height: 850 }, deviceScaleFactor: dpr });
  try {
    const reference = await context.newPage(), main = await context.newPage();
    await official(reference, 'markdown', theme, 'zh');
    await local(main, 'markdown', theme, 'zh');
    const content = '# 字体核对\n\n任务记录 Agent 0123：正文、**关键结论**与 `pnpm test`。';
    for (const page of [reference, main]) {
      await page.evaluate(content => (window as any).setMarkdown(content), content);
      await expect(page.locator('#sample')).toContainText('任务记录 Agent 0123');
      await page.evaluate(() => document.fonts.ready);
    }
    const appearance = async (page: Page) => page.evaluate(async () => {
      // Resolve the donor's real semantic roles through its loaded stylesheet;
      // this is not a second hand-written component or screenshot palette.
      const roles = ['bg', 'surface', 'surface-raised', 'surface-sunken', 'well',
        'text', 'text-strong', 'text-muted', 'text-faint', 'text-on-accent',
        'line', 'line-strong', 'subtle', 'selected', 'selected-hover', 'hover',
        'accent', 'accent-hover', 'accent-soft', 'accent-bd',
        'success', 'success-soft', 'success-bd', 'warning', 'warning-soft', 'warning-bd',
        'danger', 'danger-soft', 'danger-bd', 'user-bubble-bg', 'menu-bg',
        'composer-bg', 'composer-line', 'composer-focus-line',
        'send-bg', 'send-bg-hover', 'send-icon', 'send-bg-disabled', 'send-icon-disabled'];
      const probe = document.createElement('span');
      probe.textContent = '任务记录 Agent 0123';
      document.body.append(probe);
      // Reading text now uses the system family. Exercise both scripts in a real
      // UI label before comparing the UI fonts, including lazy unicode ranges.
      const label = getComputedStyle(probe);
      await document.fonts.load(label.fontWeight + ' ' + label.fontSize + ' "Noto Sans SC Variable"', '任务记录');
      await document.fonts.load(`${label.fontWeight} ${label.fontSize} ${label.fontFamily}`, probe.textContent);
      await document.fonts.ready;
      const palette = Object.fromEntries(roles.map(role => {
        probe.style.color = `var(--color-${role})`;
        return [role, getComputedStyle(probe).color];
      }));
      probe.remove();
      const body = getComputedStyle(document.body);
      const typography = Object.fromEntries(['fontFamily', 'fontSize', 'fontWeight', 'lineHeight',
        'color', 'backgroundColor', 'fontOpticalSizing', 'fontSynthesis', 'textSizeAdjust', 'hyphens']
        .map(key => [key, body[key as any]]));
      const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!;
      ctx.font = `${body.fontWeight} ${body.fontSize} ${body.fontFamily}`;
      const glyphWidths = ['任务记录：关键结论', 'Agent 0123 — Kimi', '任务记录 Agent 0123']
        .map(text => ctx.measureText(text).width);
      const loadedFonts = Array.from(document.fonts).filter(face => face.status === 'loaded')
        .map(face => face.family.replaceAll('"', '')).filter(family => /Noto Sans SC|Schibsted Grotesk/u.test(family));
      return { palette, typography, glyphWidths, loadedFonts: [...new Set(loadedFonts)].sort() };
    });
    const expected = await appearance(reference), actual = await appearance(main);
    await info.attach('actual-typography-palette.json', { body: JSON.stringify({ expected, actual }, null, 2), contentType: 'application/json' });
    expect(actual.loadedFonts).toEqual(['Noto Sans SC Variable', 'Schibsted Grotesk Variable']);
    expect(actual.loadedFonts).toEqual(expected.loadedFonts);
    expect(actual.glyphWidths).toEqual(expected.glyphWidths);
    expect.soft(actual.typography).toEqual(expected.typography);
    expect(actual.palette).toEqual(expected.palette);
  } finally {
    await context.close();
  }
});

for (const theme of ['light', 'dark'] as const)
for (const width of [438, 1000])
test(`2.4.0 pending controls and evidence typography follows every font preference: ${theme} ${width}`, async ({ context }, info) => {
  test.setTimeout(45_000);
  const reference = await context.newPage(), main = await context.newPage();
  for (const page of [reference, main]) await page.setViewportSize({width, height:1000});
  await main.route('**/api/**', route => route.abort());
  await official(reference, 'font-controls', theme, 'zh');
  await local(main, 'font-controls', theme, 'zh');
  const selectors = ['.akind', '.shell-cmd', '.shell-cwd', '.shell-danger',
    '.qtitle', '.qopt-label', '.qopt-desc', '.qopt-key', '.other-input',
    '#font-files .tf-title', '.tf-row', '.tf-dir', '.tf-base', '.wi-label'];
  const typography = async (page: Page, selectors: string[]) => {
    await page.evaluate(() => document.fonts.ready);
    return page.evaluate(selectors => Object.fromEntries(selectors.map(selector => {
      const node = document.querySelector(selector);
      if (!node) throw new Error(`Missing actual font consumer: ${selector}`);
      const css = getComputedStyle(node);
      return [selector, Object.fromEntries(['fontFamily', 'fontSize', 'fontWeight', 'fontStyle',
        'lineHeight', 'letterSpacing', 'color'].map(key => [key, css[key as any]]))];
    })), selectors);
  };
  const measurements: object[] = [];
  for (const preference of ['small', 'medium', 'large', 'xlarge'] as const) {
    await reference.evaluate(preference => { document.documentElement.dataset.fontScale = preference; }, preference);
    await main.evaluate(async ({preference, theme}) => {
      const {applyDocumentAppearance} = await import('/src/services/documentAppearance.ts');
      applyDocumentAppearance(document.documentElement, preference, 'macos', theme);
    }, {preference, theme});
    const expected = await typography(reference, selectors), actual = await typography(main, selectors);
    measurements.push({preference, expected, actual});
    expect.soft(actual, `${preference} pending question, command and file roles`).toEqual(expected);
  }
  for (const page of [reference, main]) await page.locator('#font-approval .amin').click();
  await expect(reference.locator('.apeek')).toBeVisible();
  await expect(main.locator('.apeek')).toBeVisible();
  expect.soft(await typography(main, ['.apeek'])).toEqual(await typography(reference, ['.apeek']));
  for (const page of [reference, main]) {
    await page.locator('#font-approval .amin').click();
    await page.evaluate(() => (window as any).setFontApproval({kind:'url',method:'GET',url:'https://example.test/字体'}));
  }
  await expect(main.locator('.chip-label')).toBeVisible();
  expect.soft(await typography(main, ['.chip-label', '.chip-value'])).toEqual(await typography(reference, ['.chip-label', '.chip-value']));
  // Typography changes must not remove the original approval or question actions.
  await expect(main.locator('.qopt').first()).toBeVisible();
  await main.locator('.qopt').first().click();
  await expect(main.locator('.qopt').first()).toHaveClass(/selected/);
  await main.locator('.other-input').fill('字体保留原说明');
  await expect(main.locator('.other-input')).toHaveValue('字体保留原说明');
  await info.attach('font-controls.json', {body:JSON.stringify(measurements, null, 2),contentType:'application/json'});
});

for (const theme of ['light', 'dark'] as const)
test(`2.4.0 empty file picker retains its text role at all preferences: ${theme}`, async ({ context }) => {
  const reference = await context.newPage(), main = await context.newPage();
  await official(reference, 'mention-empty', theme, 'zh');
  await local(main, 'mention-empty', theme, 'zh');
  const style = (page: Page) => page.locator('.mention-state').evaluate(node => {
    const css = getComputedStyle(node);
    return Object.fromEntries(['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'color'].map(key => [key, css[key as any]]));
  });
  for (const preference of ['small', 'medium', 'large', 'xlarge'] as const) {
    await reference.evaluate(preference => { document.documentElement.dataset.fontScale = preference; }, preference);
    await main.evaluate(async ({ preference, theme }) => {
      const { applyDocumentAppearance } = await import('/src/services/documentAppearance.ts');
      applyDocumentAppearance(document.documentElement, preference, 'macos', theme);
    }, { preference, theme });
    for (const page of [reference, main]) await expect(page.locator('.mention-state')).toBeVisible();
    expect.soft(await style(main), preference).toEqual(await style(reference));
  }
});

for (const theme of ['light', 'dark'] as const)
test(`2.4.0 completed fold and assistant timestamp retain their text role: ${theme}`, async ({ context }) => {
  test.setTimeout(45_000);
  const reference = await context.newPage(), main = await context.newPage();
  await official(reference, 'sequence', theme, 'zh');
  await local(main, 'activity', theme, 'zh');
  const frame = [{id:'narration',kind:'narration',text:'开始核对字体',status:'completed'},
    {id:'thought',kind:'thinking',text:'保留思考证据',status:'completed'},
    {id:'conclusion',kind:'narration',text:'字体核对完成',status:'completed'}];
  await reference.evaluate(frame => { (window as any).setActivity(frame); (window as any).setSequenceLive(false, true); }, frame);
  await main.evaluate(frame => (window as any).setActivity(frame, '完成说明', 'awaiting_human'), frame);
  const style = (page: Page, selector: string) => page.locator(selector).first().evaluate(node => {
    const css = getComputedStyle(node);
    return Object.fromEntries(['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'color'].map(key => [key, css[key as any]]));
  });
  for (const page of [reference, main]) await expect(page.locator('.tf-head')).toBeVisible();
  expect.soft(await style(main, '.tf-head')).toEqual(await style(reference, '.tf-head'));
  await main.locator('.tf-head').click();
  await expect(main.locator('.think-head')).toBeVisible();
  await main.locator('.think-head').click();
  await expect(main.locator('.think-text')).toHaveText('保留思考证据');

  // This leaf probe uses ChatPane's actual scoped CSS. The local side is the
  // full ChatFeed consumer; this checks timestamp typography, not ChatPane parity.
  await reference.locator('#sample').evaluate(root => {
    root.innerHTML = '<div class="a-msg-ft" data-v-7b85bb28><span class="a-time" data-v-7b85bb28>10:17</span></div>';
  });
  await main.addInitScript(() => { (window as any).initialRunnerState = {
    run_id:'font-feed',status:'idle',messages:[{id:'font-answer',agent:'Assistant',text:'字体验收',time:'10:17',timestamp:'2026-10-10T02:17:00Z'}],
    terminal_logs:[],changed_files:[],
  }; });
  await local(main, 'runner-feed', theme, 'zh');
  await expect(main.locator('.a-time')).toBeVisible();
  expect(await style(main, '.a-time')).toEqual(await style(reference, '.a-time'));
});

for (const density of [1, 2]) test.describe(`sidebar typography DPR ${density}`, () => {
test.use({ deviceScaleFactor: density });
for (const theme of ['light', 'dark'] as const)
test(`2.4.0 primary navigation shares text and icon roles without flattening the sidebar: ${theme}`, async ({ context }, info) => {
  test.setTimeout(60_000);
  const reference = await context.newPage(), main = await context.newPage();
  await official(reference, 'markdown', theme, 'zh');
  // Inspect the actual donor selectors, not a guessed font/color measurement.
  // These probes cover text roles only; they do not claim full Sidebar parity.
  await reference.evaluate(async script => {
    document.querySelector('#sample')!.innerHTML = '<button class="btn-new-chat" data-v-460a27a4>新任务 Agent</button><span class="search-input" data-v-460a27a4>搜索对话 Search</span><span class="side-section-label" data-v-4f5916cf>项目</span><section id="workspace-sample"></section>';
    const { fixtureCreateApp, fixtureI18n, fixtureIcons, fixtureNode: h, fixtureWorkspaceGroup, fixtureRef } = await import('/' + script);
    const title = fixtureRef('字体与状态核对 Agent');
    (window as any).setSidebarTitle = (value: string) => { title.value = value; };
    const common = { activeId: '', activeWorkspaceId: '', renamingId: '', renameValue: '', renameInputRef: { value: null }, pendingBySession: {}, unreadBySession: {}, isCollapsed: () => false, visibleLimit: () => 5 };
    const app = fixtureCreateApp({ render: () => h('div', { style: 'width:270px;--sb-pad-x:16px;--sb-inset:8px;--sb-gutter:16px;--sb-gap:8px' }, [
      h(fixtureWorkspaceGroup, { ...common, group: { workspace: { id: 'nav-workspace', name: '导航核对 Workspace', root: '/fixture/nav' }, sessions: [{ id: 'nav-session', title: title.value, workspaceId: 'nav-workspace', updatedAt: '2026-10-01T00:00:00Z', busy: false }], initialCount: 5, pinnedCount: 0 } }),
      h(fixtureWorkspaceGroup, { ...common, group: { workspace: { id: 'empty-workspace', name: '空项目', root: '/fixture/empty' }, sessions: [], initialCount: 5, pinnedCount: 0 } }),
    ]) });
    app.use(fixtureI18n); fixtureIcons(app); app.mount('#workspace-sample');
  }, G2_LIVE_DIST_MANIFEST.artifacts.script.path);
  await main.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/preferences/language') return route.fulfill({ json: { active_language: 'zh' } });
    if (path === '/api/artifacts/activity') return route.fulfill({ json: { running: 0, latest_status: null, latest_updated_at: null, latest_message: null } });
    return route.abort();
  });
  await main.route('**/sidebar-typography-fixture', route => route.fulfill({ contentType: 'text/html', body: html(`
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const {Sidebar}=await import('/src/sidebar.tsx');await import('/src/index.css');
    window.newChatCalls=0;
    function Fixture(){const [view,setView]=React.useState('notes'),[title,setTitle]=React.useState('字体与状态核对 Agent'),[width,setWidth]=React.useState(270);window.currentView=view;
      window.setSidebarTitle=setTitle;window.setSidebarWidth=setWidth;
      return React.createElement(LanguageProvider,null,
        React.createElement(Sidebar,{currentView:view,setView,folders:[],setFolders:()=>{},
          activeFlow:'',setActiveFlow:()=>{},onNewChat:()=>{window.newChatCalls++},isOpenState:true,width,
          workspaces:[{id:'nav-workspace',name:'导航核对 Workspace',workspace_path:'/fixture/nav'},{id:'empty-workspace',name:'空项目',workspace_path:'/fixture/empty'}],
          repositoryGroups:[{id:'nav-group',name:'项目分组',workspace_ids:['nav-workspace','empty-workspace'],collapsed:false}],
          sessions:[{run_id:'nav-session',title,workspace_id:'nav-workspace',started_at:'2026-10-01T00:00:00Z'}]}))}
    createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
  `, '', theme) }));
  await useProductionCss(main);
  await main.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/sidebar-typography-fixture`);
  const style = async (page: Page, selector: string) => page.locator(selector).first().evaluate(element => {
    const css = getComputedStyle(element);
    return Object.fromEntries(['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'color'].map(key => [key, css[key as any]]));
  });
  const navigationIds = ['nav-new-chat', 'nav-search-conversation', 'nav-agents', 'nav-workflows', 'nav-museum', 'nav-cloudmap', 'nav-notes', 'nav-experts'];
  // Distinct destinations must remain distinguishable by their rendered glyph,
  // not just alias names (hub and list_tree both resolved to node-tree).
  await expect(main.getByTestId('nav-experts').locator('svg')).toHaveAttribute('data-g2-icon-name', 'user');
  await expect(main.getByTestId('nav-cloudmap').locator('svg')).toHaveAttribute('data-g2-icon-name', 'history');
  const navigationGlyphs = await Promise.all(navigationIds.map(id =>
    main.getByTestId(id).locator('svg').evaluate(svg => svg.innerHTML)));
  expect(new Set(navigationGlyphs).size).toBe(navigationIds.length);
  await expect(main.getByTestId('nav-new-repo-group').locator('svg')).toHaveAttribute('data-g2-icon-name', 'node-tree');
  const measurements: unknown[] = [];
  for (const preference of ['small', 'medium', 'large', 'xlarge'] as const) {
    await reference.evaluate(preference => { document.documentElement.dataset.fontScale = preference; }, preference);
    await main.evaluate(async ({ preference, theme }) => {
      const { applyDocumentAppearance } = await import('/src/services/documentAppearance.ts');
      applyDocumentAppearance(document.documentElement, preference, 'macos', theme);
    }, { preference, theme });
    for (const page of [reference, main]) await page.evaluate(() => document.fonts.ready);
    const activeColors = await main.evaluate(() => {
      const sample = document.createElement('span');
      document.body.append(sample);
      const resolve = (role: string) => {
        sample.style.color = 'var(--yunbao-product-' + role + ')';
        return getComputedStyle(sample).color;
      };
      const colors = { active: resolve('accent-ink'), section: resolve('muted') };
      sample.remove();
      return colors;
    });
    for (const id of navigationIds) {
      const selector = `[data-testid="${id}"]`;
      await expect(main.locator(selector)).toBeVisible();
      // Yunbao-only destinations reuse the published primary-action role;
      // this does not claim that Kimi contains those business destinations.
      const expected = await style(reference, id === 'nav-search-conversation' ? '.search-input' : '.btn-new-chat');
      expect.soft(await style(main, selector), `${preference}: ${id}`).toEqual(expected);
      expect.soft((await style(main, `${selector} .yunbao-icon`)).color, `${preference}: ${id} icon`)
        .toBe(id === 'nav-notes' ? activeColors.active : expected.color);
    }
    for (const [localRole, officialRole] of [
      ['.yunbao-g2-sidebar-section-title', '.side-section-label'],
      ['.yunbao-g2-sidebar-group-title', '.gh-name'],
      ['.yunbao-g2-sidebar-workspace-title', '.gh-name'],
      ['.yunbao-g2-sidebar-session-title', '.t'],
      ['.yunbao-g2-sidebar-session-time', '.ts'],
      ['.yunbao-g2-sidebar-empty.is-inline', '.group-empty'],
    ]) {
      const actual = await style(main, localRole), expected = await style(reference, officialRole);
      measurements.push({ preference, localRole, actual, expected });
      expect.soft(actual, `${preference}: ${localRole}`).toEqual(
        localRole === '.yunbao-g2-sidebar-section-title' ? { ...expected, color: activeColors.section } : expected);
    }
    for (const [localRole, officialRole] of [['.yunbao-g2-sidebar-workspace-title', '.gh-name'], ['.yunbao-g2-sidebar-session-title', '.t']]) {
      const textWidth = (page: Page, selector: string) => page.locator(selector).first().evaluate(element => {
        const range = document.createRange();
        range.selectNodeContents(element.querySelector('.t-inner, .yunbao-g2-sidebar-session-title-inner') ?? element);
        return range.getBoundingClientRect().width;
      });
      expect(await main.locator(localRole).first().textContent()).toBe(await reference.locator(officialRole).first().textContent());
      expect(await textWidth(main, localRole), `${preference}: loaded glyph width ${localRole}`).toBeCloseTo(await textWidth(reference, officialRole), 1);
    }
  }
  await info.attach('sidebar-typography.json', { body: JSON.stringify(measurements, null, 2), contentType: 'application/json' });
  const fullTitle = '会话长标题应完整可读 Long session title 0123456789 结尾';
  for (const page of [main, reference]) await page.evaluate(title => (window as any).setSidebarTitle(title), fullTitle);
  const row = main.getByTestId('sidebar-session-nav-session');
  await expect(row).toHaveAccessibleName(fullTitle);
  await row.hover(); await reference.locator('.se').first().hover();
  const titleMotion = (page: Page, selector: string) => page.locator(selector).first().evaluate(frame => {
    const text = frame.firstElementChild!;
    const css = getComputedStyle(frame), inner = getComputedStyle(text);
    return { distance: parseFloat(css.getPropertyValue('--sb-scroll-d')), duration: parseFloat(css.getPropertyValue('--sb-scroll-dur')),
      delay: inner.transitionDelay, easing: inner.transitionTimingFunction, overflow: text.scrollWidth - frame.clientWidth };
  });
  const current = await titleMotion(main, '.yunbao-g2-sidebar-session-title');
  const donor = await titleMotion(reference, '.t');
  expect(current.distance).toBe(-(current.overflow + 8));
  expect(current.duration / -current.distance).toBe(donor.duration / -donor.distance);
  expect([current.delay, current.easing]).toEqual([donor.delay, donor.easing]);
  const innerTitle = row.locator('.yunbao-g2-sidebar-session-title-inner');
  await expect.poll(() => innerTitle.evaluate(text => new DOMMatrix(getComputedStyle(text).transform).m41)).toBeLessThan(0);
  await innerTitle.evaluate(text => text.getAnimations().forEach(animation => animation.finish()));
  expect(await innerTitle.evaluate(text => new DOMMatrix(getComputedStyle(text).transform).m41)).toBeCloseTo(current.distance, 1);
  await main.mouse.move(1000, 800);
  await expect.poll(() => innerTitle.evaluate(text => getComputedStyle(text).transform)).toBe('none');
  for (const width of [220, 480]) {
    await main.evaluate(width => (window as any).setSidebarWidth(width), width);
    await row.hover();
    await expect.poll(async () => { const value = await titleMotion(main, '.yunbao-g2-sidebar-session-title'); return value.distance + value.overflow + 8; }).toBe(0);
  }
  await main.evaluate(() => (window as any).setSidebarTitle('短标题'));
  await expect(row.locator('.yunbao-g2-sidebar-session-title')).not.toHaveClass(/scrollable/);
  await main.evaluate(title => (window as any).setSidebarTitle(title), fullTitle);
  await main.emulateMedia({reducedMotion:'reduce'});
  await expect.poll(() => innerTitle.evaluate(text => getComputedStyle(text).transform)).toBe('none');
  await main.emulateMedia({reducedMotion:'no-preference'});
  await main.mouse.move(800, 700);
  for (const [id, view] of [['nav-agents', 'agents'], ['nav-workflows', 'workflows'], ['nav-museum', 'museum'], ['nav-cloudmap', 'cloudmap'], ['nav-notes', 'notes'], ['nav-experts', 'experts']]) {
    await main.getByTestId(id).click();
    await main.mouse.move(800, 700);
    await expect(main.locator('.yunbao-g2-sidebar-nav-row.is-active')).toHaveCount(1);
    await expect(main.getByTestId(id)).toHaveClass(/is-active/);
    expect(await main.evaluate(() => (window as any).currentView)).toBe(view);
    expect((await style(main, `[data-testid="${id}"]`)).fontWeight).toBe((await style(reference, '.btn-new-chat')).fontWeight);
  }
  await main.getByTestId('nav-search-conversation').click();
  await expect(main.getByRole('dialog', { name: '搜索对话' })).toBeVisible();
  await main.keyboard.press('Escape');
  await main.getByTestId('nav-new-chat').click();
  expect(await main.evaluate(() => (window as any).newChatCalls)).toBe(1);
  await main.mouse.move(800, 700);
  await main.locator('.yunbao-g2-sidebar-shell').screenshot({ path: info.outputPath(`sidebar-navigation-${theme}.png`) });
});
});

for (const [width,theme] of [[1000,'light'],[1000,'dark'],[390,'light']] as const)
test(`2.4.0 actual WorkPill metadata and glyphs: ${width} ${theme}`, async ({context},info) => {
  test.setTimeout(45_000);
  const reference=await context.newPage(),main=await context.newPage();
  await reference.setViewportSize({width,height:850});await main.setViewportSize({width,height:850});
  await official(reference,'workbar',theme,'zh');
  const state={run_id:'workbar',status:'running',workflow_id:'',active_node_id:'',current_instruction:'',active_agent:'云宝助手',terminal_logs:[],
    agent_todo_turn_ids:{0:'workbar-turn',1:'workbar-turn',2:'workbar-turn'},
    assistant_stream:{turn_id:'workbar-turn',last_seq:1,blocks:[]},
    messages:[{id:'plan',agent:'Assistant',text:'',planCard:{title:'核对规范',summary:'保留已有任务',kind:'plan_review',status:'approved',steps:['检查','修复','验证']}}],
    bg_jobs:[{id:'running',command:'pnpm test',status:'running'},{id:'done',command:'pnpm build',status:'done'}],
    pending_subtasks:[{id:'running',type:'explore',title:'核对规范',status:'running',runInBackground:true},{id:'done',type:'explore',title:'已核对',status:'done',runInBackground:true}],
    agent_todos:[{id:'0',content:'已确认',status:'completed'},{id:'1',content:'待执行',status:'pending'},{id:'2',content:'待验证',status:'pending'}]};
  await main.addInitScript(value=>(window as any).initialRunnerState=value,state);
  await local(main,'runner-feed',theme,'zh');
  await main.locator('#sample').evaluate(element=>{element.style.width='100%';});
  const rail=main.getByTestId('chat-dock-accessory-rail');
  await expect(rail.locator('[data-pill]')).toHaveCount(4);
  await main.evaluate(()=>document.fonts.ready);
  const labels=await Promise.all(['background','subtasks','todos','plan'].map(id=>main.getByTestId('dock-work-tab-'+id).locator('.dw-label').textContent()));
  await reference.evaluate(labels=>(window as any).setWorkbar({labels}),labels);
  await reference.locator('#sample').evaluate((element,width)=>{element.style.width=width+'px';},(await rail.boundingBox())!.width);
  const appearance=async(page:Page,selector:string)=>{
    await page.bringToFront();
    return page.locator(selector).evaluate(element=>{
      const s=getComputedStyle(element),r=element.getBoundingClientRect();
      return {...Object.fromEntries(['fontFamily','fontSize','fontWeight','lineHeight','color','backgroundColor','borderRadius','paddingTop','paddingRight','paddingBottom','paddingLeft','gap','display','alignItems'].map(key=>[key,s[key as any]])),width:Math.round(r.width*devicePixelRatio),height:Math.round(r.height*devicePixelRatio)};
    });
  };
  for (const done of [false,true]) {
    if(done){
      await main.evaluate(state=>(window as any).setRunnerState({...state,bg_jobs:state.bg_jobs.map(job=>({...job,status:'done'})),pending_subtasks:state.pending_subtasks.map(task=>({...task,status:'done'})),agent_todos:state.agent_todos.map(todo=>({...todo,status:'completed'}))}),state);
      await reference.evaluate(()=>(window as any).setWorkbar({running:0,done:3,completed:true}));
    }
    for (const id of ['background','subtasks','todos','plan']) {
      const selector=`[data-pill="${id}"]`;
      const collapsed=await main.locator(selector).evaluate(element=>element.classList.contains('pill-collapsed'));
      await reference.locator(selector).evaluate((element,collapsed)=>element.classList.toggle('pill-collapsed',collapsed),collapsed);
      await expect.poll(()=>appearance(main,selector)).toEqual(await appearance(reference,selector));
      expect(await iconSlots(main,selector+' > svg')).toEqual(await iconSlots(reference,selector+' > svg'));
      expect(await main.locator(selector+' > span').allTextContents()).toEqual(await reference.locator(selector+' > span').allTextContents());
    }
    if(done) await expect(rail.locator('.dw-running')).toHaveCount(0);
    else {
      await expect(rail.locator('.dw-running')).toHaveCount(2);
      expect(await appearance(main,'[data-pill="background"] .dw-running')).toEqual(await appearance(reference,'[data-pill="background"] .dw-running'));
      expect(await appearance(main,'[data-pill="background"] .g2-status-dot')).toEqual(await appearance(reference,'[data-pill="background"] .kw-dot'));
    }
    await expect(main.getByTestId('dock-work-tab-todos')).toHaveAccessibleName(done?'当前进度 3/3':'当前进度 1/3');
    await main.screenshot({path:info.outputPath(`workbar-${width}-${theme}-${done?'done':'running'}.png`)});
    await reference.screenshot({path:info.outputPath(`official-workbar-${width}-${theme}-${done?'done':'running'}.png`)});
  }
  expect(await main.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('Dock recomputes pill contraction when running counts change without new records', async ({page}) => {
  const state={run_id:'running-count-change',status:'running',workflow_id:'',active_node_id:'',current_instruction:'',active_agent:'云宝助手',terminal_logs:[],messages:[],
    bg_jobs:Array.from({length:10},(_,index)=>({id:String(index),command:'pnpm test',status:index===9?'done':'running'})),
    pending_subtasks:[{id:'done',type:'explore',title:'已核对',status:'done',runInBackground:true}]};
  await page.addInitScript(value=>(window as any).initialRunnerState=value,state);
  await page.setViewportSize({width:1000,height:850});
  await local(page,'runner-feed','light','zh');
  const rail=page.getByTestId('chat-dock-accessory-rail');
  await expect(rail.locator('[data-pill]')).toHaveCount(2);
  await page.evaluate(()=>document.fonts.ready);
  await rail.evaluate(element=>{
    const style=getComputedStyle(element),buttons=Array.from(element.querySelectorAll('[data-pill]'));
    const width=buttons.reduce((sum,button)=>sum+button.getBoundingClientRect().width,0)+parseFloat(style.columnGap)
      +parseFloat(style.paddingLeft)+parseFloat(style.paddingRight)+3;
    element.style.width=width+'px';
  });
  await expect(rail.locator('.pill-collapsed')).toHaveCount(0);
  await rail.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  await page.evaluate(state=>(window as any).setRunnerState({...state,bg_jobs:state.bg_jobs.map(job=>({...job,status:'running'}))}),state);
  await expect(rail.locator('.dw-running')).toHaveText('10');
  await expect.poll(()=>rail.locator('[data-pill]').evaluateAll(elements=>{
    const root=elements[0].parentElement!,box=root.getBoundingClientRect(),style=getComputedStyle(root);
    const first=elements[0].getBoundingClientRect();
    return elements.every(element=>{
      const pill=element.getBoundingClientRect();
      return pill.right<=box.right-parseFloat(style.paddingRight)+1&&Math.abs(pill.top+pill.height/2-first.top-first.height/2)<1;
    });
  })).toBe(true);
});

for(const [width,theme] of [[1000,'light'],[1000,'dark'],[390,'light']] as const)
test(`2.4.0 complete background panel geometry and filters: ${width} ${theme}`,async({context},info)=>{
  test.setTimeout(45_000);
  const reference=await context.newPage(),main=await context.newPage();
  await reference.setViewportSize({width,height:850});await main.setViewportSize({width,height:850});
  await official(reference,'subagent-panel',theme,'zh');
  const state={run_id:'full-panel',status:'idle',workflow_id:'',active_node_id:'',current_instruction:'',active_agent:'云宝助手',terminal_logs:[],
    messages:[{id:'a1',agent:'Assistant',text:'原消息位置保持不动。'}],pending_subtasks:backgroundAgentFixture};
  await main.addInitScript(value=>(window as any).initialRunnerState=value,state);
  await local(main,'runner-feed',theme,'zh');
  await main.locator('#sample').evaluate(element=>{element.style.width='100%';});
  await main.evaluate(async()=>{
    await document.fonts.ready;
    await Promise.all(document.getAnimations().filter(animation=>animation.effect?.getTiming().iterations!==Infinity).map(animation=>animation.finished));
  });
  const input=main.locator('.yunbao-composer-card');
  const inputBefore=await input.boundingBox();
  await main.getByTestId('dock-work-tab-subtasks').click();
  const panel=main.getByTestId('dock-work-panel-subtasks');
  await expect(panel).toBeVisible();
  await panel.getByRole('tab',{name:'全部',exact:true}).click();
  await expect(main.locator('.g2-subagent-card')).toHaveCount(5);
  await main.evaluate(()=>document.fonts.ready);
  const panelBox=(await panel.boundingBox())!;
  await reference.locator('#sample').evaluate((element,box)=>{
    element.style.width=box.width+'px';
    element.style.position='absolute';
    element.style.left=box.x+'px';
    element.style.top=(box.y+box.height)+'px';
  },panelBox);
  const metrics=async(page:Page,selectors:string[])=>{
    await page.bringToFront();
    return page.evaluate(selectors=>selectors.map(selector=>{
    const el=document.querySelector(selector)!,s=getComputedStyle(el);
    return Object.fromEntries(['fontFamily','fontSize','fontWeight','lineHeight','color','display','flexDirection','gap','paddingTop','paddingRight','paddingBottom','paddingLeft','borderRadius','backgroundColor'].map(key=>[key,s[key as any]]));
    }),selectors);
  };
  expect(await metrics(main,['.g2-subagent-grid','.g2-subagent-card','.g2-subagent-name','.g2-subagent-number','.g2-subagent-foot','.g2-subagent-model','.g2-subagent-status-row','.g2-subagent-status','.g2-subagent-time']))
    .toEqual(await metrics(reference,['.sg-grid','.sg-card','.sg-name','.sg-num','.sg-foot','.sg-model','.sg-status','.sg-state','.sg-time']));
  expect(await metrics(main,['.g2-dock-work-panel','.g2-dock-work-head','.g2-dock-work-body']))
    .toEqual(await metrics(reference,['.dock-work-panel','.dock-work-head','.dock-work-body']));
  const headMetrics=await metrics(reference,['.wp-head-tab','.wp-head-actions','.ui-seg','.ui-seg__item']);
  await expect.poll(()=>metrics(main,['.g2-dock-work-heading','.g2-dock-work-head-actions','.g2-dock-work-head .ui-seg','.g2-dock-work-head .ui-seg__item']))
    .toEqual(headMetrics);
  const geometry=async(page:Page,selector:string)=>{
    await page.bringToFront();
    return page.locator(selector).evaluateAll(elements=>elements.map(el=>{
    const r=el.getBoundingClientRect(),grid=el.closest('.sg-grid,.g2-subagent-grid')!.getBoundingClientRect();
    // Raster positions, not spurious subpixel differences from native scrollbar rounding.
    return [r.x-grid.x,r.y-grid.y,r.width,r.height].map(value=>Math.round(value*devicePixelRatio));
    }));
  };
  expect(await geometry(main,'.g2-subagent-card')).toEqual(await geometry(reference,'.sg-card'));
  expect(await iconSlots(main,'.g2-dock-work-heading svg')).toEqual(await iconSlots(reference,'.wp-head-tab svg'));
  expect(await main.locator('.g2-subagent-card').evaluateAll(elements=>elements.map(element=>element.getAttribute('data-agent-state'))))
    .toEqual(backgroundAgentFixture.map(card=>card.status));
  await expect(main.getByTestId('subagent-card-agent-4').locator('.g2-subagent-status')).toHaveText('失败');
  // The Vue tooltip wraps each card; select the last grid item, not every
  // card which is its tooltip's last child.
  expect(await metrics(main,['.g2-subagent-card:last-child .g2-subagent-status']))
    .toEqual(await metrics(reference,['.sg-grid > :last-child .sg-state']));
  expect(await iconSlots(main,'.g2-subagent-card:last-child .g2-subagent-status svg'))
    .toEqual(await iconSlots(reference,'.sg-grid > :last-child .sg-state svg'));
  await main.bringToFront();
  await main.screenshot({path:info.outputPath(`background-full-${width}-${theme}.png`)});
  await reference.bringToFront();
  await reference.screenshot({path:info.outputPath(`official-background-full-${width}-${theme}.png`)});
  await main.bringToFront();
  await panel.getByRole('tab',{name:'未结束',exact:true}).click();
  await expect(main.getByText('没有符合条件的后台智能体')).toBeVisible();
  await panel.getByRole('tab',{name:'已完成',exact:true}).click();
  await expect(main.locator('.g2-subagent-card')).toHaveCount(5);
  await expect(main.locator('.g2-subagent-number').last()).toHaveText('05');
  const inputAfter=(await input.boundingBox())!;
  expect(inputAfter.y).toBe(inputBefore!.y);expect(inputAfter.height).toBe(inputBefore!.height);
  expect(inputAfter.width).toBe(inputBefore!.width);expect(Math.abs(inputAfter.x-inputBefore!.x)).toBeLessThan(.5);
  await main.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(main.getByTestId('dock-work-tab-subtasks')).toBeFocused();
  await main.getByTestId('dock-work-tab-subtasks').click();
  await expect(main.getByRole('tab',{name:'已完成',exact:true})).toHaveAttribute('aria-selected','true');
  await main.evaluate(state=>(window as any).setRunnerState({...state,run_id:'another-run'}),state);
  await main.getByTestId('dock-work-tab-subtasks').click();
  await expect(main.getByRole('tab',{name:'最近',exact:true})).toHaveAttribute('aria-selected','true');
  expect(await main.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

for (const theme of ['light', 'dark']) test(`2.4.0 real subagent fonts and state hierarchy: ${theme}`, async ({context},info) => {
  test.setTimeout(30_000);
  const reference=await context.newPage(), main=await context.newPage();
  await official(reference,'subagents',theme,'zh');
  await main.route('**/subagents-211',route=>route.fulfill({contentType:'text/html',body:html(`
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {SubagentGrid}=await import('/src/components/chat/SubagentGrid.tsx');await import('/src/index.css');
    const t=key=>({Completed:'完成',Failed:'失败',Running:'进行中'}[key]??key);
    createRoot(document.getElementById('sample')).render(React.createElement(SubagentGrid,{cards:[
      {id:'one',type:'explore',title:'复核云价格与池类',summary:'读取原始材料并保留证据。',status:'done'},
    ],t,onSelect:()=>{}}));
  `,'',theme)}));
  await main.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/subagents-211`);
  await expect(main.getByTestId('subagent-card-one')).toBeVisible();
  await main.evaluate(()=>document.fonts.ready);
  const appearance=(page:Page,selectors:string[])=>page.evaluate(selectors=>selectors.map(selector=>{
    const style=getComputedStyle(document.querySelector(selector)!);
    return Object.fromEntries(['fontFamily','fontSize','fontWeight','lineHeight','color'].map(key=>[key,style[key as any]]));
  }),selectors);
  expect(await appearance(main,['.g2-subagent-name','.g2-subagent-number','.g2-subagent-summary','.g2-subagent-status']))
    .toEqual(await appearance(reference,['.sg-name','.sg-num','.sg-desc','.sg-state']));
  await main.screenshot({path:info.outputPath(`subagent-fonts-${theme}.png`)});
  await reference.screenshot({path:info.outputPath(`official-subagent-fonts-${theme}.png`)});
  await main.addInitScript(()=>{(window as any).initialRunnerState={run_id:'agent-fonts',status:'idle',workflow_id:'',
    active_node_id:'',current_instruction:'',active_agent:'云宝助手',terminal_logs:[],
    messages:[{id:'a1',agent:'Assistant',text:'保留原消息位置。'}],
    pending_subtasks:[{id:'one',type:'explore',title:'复核云价格与池类',goal:'核对证据',
      summary:'读取原始材料并保留证据。',status:'done',runInBackground:true,toolSteps:[]}],
  }});
  await local(main,'runner-feed',theme,'zh');
  await main.getByTestId('dock-work-tab-subtasks').click();
  await expect(main.getByTestId('subagent-card-one')).toBeVisible();
  expect(await appearance(main,['.g2-subagent-name','.g2-subagent-number','.g2-subagent-summary','.g2-subagent-status']))
    .toEqual(await appearance(reference,['.sg-name','.sg-num','.sg-desc','.sg-state']));
});

for(const width of [390,1000]) test(`2.4.0 background panel height keeps media conditions: ${width}`, async ({page})=>{
  test.setTimeout(20_000);
  await page.setViewportSize({width,height:800});
  const state={run_id:'background-size',status:'idle',workflow_id:'',active_node_id:'',current_instruction:'',active_agent:'云宝助手',
    terminal_logs:[],messages:[{id:'a1',agent:'Assistant',text:'保留原消息位置。'}],
    bg_jobs:[{id:'job-one',command:'pnpm test',title:'核对回归',status:'done'}]};
  await page.addInitScript(value=>(window as any).initialRunnerState=value,state);
  await local(page,'runner-feed','light','zh');
  await page.getByTestId('dock-work-tab-background').click();
  const panel=page.getByTestId('dock-work-panel-background');
  await expect(panel).toBeVisible();
  const box=(await panel.boundingBox())!;
  if(width<=640) expect(box.height).toBeLessThan(180);
  else expect(box.height).toBeCloseTo(300,0);
  await expect(panel.locator('.g2-dock-work-heading > .yunbao-icon')).toHaveCount(1);
});

test('2.4.0 confirmation focus survives editing and saving and returns to the original trigger', async ({ page }) => {
  await page.route('**/api/preferences/language', route=>route.fulfill({json:{active_language:'zh'}}));
  await page.route('**/confirmation-fixture',route=>route.fulfill({contentType:'text/html',body:html(`
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const {PromptModal}=await import('/src/App.tsx');await import('/src/index.css');
    window.saved=[];
    function Fixture(){const [open,setOpen]=React.useState(false);return React.createElement(LanguageProvider,null,
      React.createElement('button',{onClick:()=>setOpen(true)},'编辑名称'),
      open?React.createElement(PromptModal,{isOpen:true,title:'检查焦点',hasInput:true,defaultValue:'保留原文',
        onCancel:()=>setOpen(false),onConfirm:value=>{window.saved.push(value);return new Promise(resolve=>{window.finishSave=()=>{resolve();setOpen(false)}})}}):null);}
    createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
  `)}));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/confirmation-fixture`);
  const trigger=page.getByRole('button',{name:'编辑名称'});
  // WebKit on macOS does not focus a button merely because it was clicked.
  await trigger.focus();
  await trigger.press('Enter');
  const dialog=page.getByRole('dialog',{name:'检查焦点'}), input=dialog.getByRole('textbox');
  await expect(input).toBeFocused();
  await input.fill('修改后的名称');
  await expect(input).toBeFocused();
  await dialog.getByRole('button',{name:'取消',exact:true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.press('Enter');
  await input.press('Enter');
  await page.keyboard.press('Escape');
  await page.locator('[data-testid="fullscreen-modal-overlay"]').click({position:{x:2,y:2}});
  await expect(dialog).toBeVisible();
  expect(await page.evaluate(()=>(window as any).saved)).toEqual(['保留原文']);
  await page.evaluate(()=>(window as any).finishSave());
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test('2.4.0 modifier Enter supplements a running turn instead of silently adding another queued send', async ({ page }) => {
  await local(page,'composer','light','zh');
  await page.evaluate(()=>(window as any).setComposerRun({currentRunId:'composer',isRunning:true,isPlainLlmChat:true,runtimeSteerAvailable:true}));
  const input=page.locator('.yunbao-composer-input');
  for(const chord of ['Control+Enter','Meta+Enter']) {
    await input.fill('补充执行证据 '+chord);
    await input.press(chord);
    await expect.poll(()=>page.evaluate(()=>(window as any).composerActions.filter((item:any[])=>item[0]==='send').at(-1)?.[3])).toBe('steer');
  }
});

test('static icon geometry survives prop updates and changes only with its name', async ({page}) => {
  await local(page,'composer','light','zh');
  await page.evaluate(async()=>{
    const entry=await (await fetch('/src/main.tsx')).text();
    const React=(await import(entry.match(/from "([^"]*\/react\.js[^\"]*)"/)![1])).default;
    const {createRoot}=(await import(entry.match(/from "([^"]*\/react-dom_client\.js[^\"]*)"/)![1])).default;
    const {G2IconGlyph}=await import('/src/components/ui/G2IconGlyph.tsx');
    const host=document.createElement('div');host.id='icon-prop-check';document.body.append(host);
    const root=createRoot(host);
    (window as any).drawIcon=(name:string,size:number,label:string)=>root.render(React.createElement(G2IconGlyph,{name,size,'aria-label':label,role:'img'}));
    (window as any).drawIcon('copy',16,'复制');
  });
  const icon=page.locator('#icon-prop-check svg');
  await expect(icon).toHaveAttribute('data-g2-icon-name','copy');
  await icon.evaluate(node=>(window as any).oldIconPath=node.firstElementChild);
  await page.evaluate(()=>(window as any).drawIcon('copy',20,'新复制标签'));
  await expect(icon).toHaveAttribute('width','20');
  await expect(icon).toHaveAttribute('aria-label','新复制标签');
  expect(await icon.evaluate(node=>node.firstElementChild===(window as any).oldIconPath)).toBe(true);
  await page.evaluate(()=>(window as any).drawIcon('check',20,'已复制'));
  await expect(icon).toHaveAttribute('data-g2-icon-name','check');
  expect(await icon.evaluate(node=>node.firstElementChild===(window as any).oldIconPath)).toBe(false);
  await expect(icon).toHaveAttribute('aria-label','已复制');
});

test('2.4.0 composer grows and shrinks intrinsically with wrapping, trailing lines and resize', async ({ page }) => {
  await local(page,'composer','light','zh');
  const input=page.locator('.yunbao-composer-input');
  const size=()=>input.evaluate(node=>({height:node.getBoundingClientRect().height,scroll:node.scrollHeight,
    width:node.clientWidth,min:Number.parseFloat(getComputedStyle(node).minHeight),inlineHeight:node.style.height}));
  await input.fill('');
  const resting=await size();
  const text='中文候选确认后保留 draft '.repeat(40)+'\n\n';
  await input.fill(text);
  await expect.poll(async()=>(await size()).height).toBeGreaterThan(resting.height);
  await expect(page.getByTestId('composer-expand-toggle')).toBeVisible();
  await page.setViewportSize({width:480,height:720});
  await expect.poll(async()=>(await size()).height).toBeLessThanOrEqual(180);
  await expect(input).toHaveValue(text);
  await page.getByTestId('composer-expand-toggle').click();
  await expect.poll(async()=>(await size()).height).toBeCloseTo(504,0);
  await input.fill('短稿');
  await page.getByTestId('composer-expand-toggle').click();
  await expect.poll(async()=>(await size()).height).toBeCloseTo(resting.min,0);
  await expect(page.getByTestId('composer-expand-toggle')).toHaveCount(0);
  expect((await size()).inlineHeight).toBe('');
  await input.fill('第一行\n第二行\n第三行\n');
  await expect.poll(async()=>(await size()).height).toBeGreaterThan(resting.height);
  await input.fill('');
  await expect.poll(async()=>(await size()).height).toBeCloseTo(resting.min,0);
  await input.fill('窄窗中英文 wrap '.repeat(9));
  await expect.poll(async()=>{const box=await size();return box.scroll-box.height;}).toBeLessThanOrEqual(1);
});

test('2.4.0 expanded composer keeps plain Enter as a newline and modifier Enter sends once', async ({ page }) => {
  await local(page,'composer','light','zh');
  const input=page.locator('.yunbao-composer-input');
  await input.fill(Array.from({length:12},(_,i)=>`保留第 ${i} 行`).join('\n'));
  await page.getByTestId('composer-expand-toggle').click();
  await expect(page.locator('.yunbao-composer-card')).toHaveClass(/is-expanded/);
  await input.press('Enter');
  expect(await page.evaluate(()=>(window as any).composerActions.filter((item:any[])=>item[0]==='send'))).toHaveLength(0);
  await input.press('Meta+Enter');
  await expect.poll(()=>page.evaluate(()=>(window as any).composerActions.filter((item:any[])=>item[0]==='send').length)).toBe(1);
});

async function archivePlacementFixture(page: Page, view = 'grouped', theme = 'light', refreshFailure = false) {
  const appSource=readFileSync(new URL('../../../apps/desktop/src/App.tsx',import.meta.url),'utf8');
  const archiveOwner=appSource.match(/const handleArchiveSession = async \(runId: string, archived: boolean\) => \{([\s\S]*?)\n  \};/)![1];
  page.on('pageerror', error => console.error('archive fixture:', error.message));
  await page.route('**/api/**', route => route.fulfill({json: new URL(route.request().url()).pathname.endsWith('/language')
    ? {active_language:'zh'} : {running:0,latest_status:null,latest_updated_at:null,latest_message:null}}));
  await page.route('**/archive-placement-fixture', route => route.fulfill({contentType:'text/html', body:html(`
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const {Sidebar}=await import('/src/sidebar.tsx');
    const {SystemPreferencesModal}=await import('/src/components/SystemPreferencesModal.tsx');
    await import('/src/index.css');
    localStorage.setItem('yunbao.sidebar.sessionView.g2.v1',${JSON.stringify(view)});
    window.archiveCalls=[];
    const initial=[{run_id:'active',title:'未归档任务',workspace_id:'a',workflow_id:'',status:'idle',started_at:'2026-10-01T00:00:00Z'},
      {run_id:'done',title:'独立验收：长回复接续保存',workspace_id:'b',workflow_id:'',status:'completed',started_at:'2026-09-01T00:00:00Z',archived_at:'2026-10-10T00:00:00Z',archived:true},
      {run_id:'legacy',title:'旧归档保留原文',workspace_id:'b',workflow_id:'',status:'idle',started_at:'2026-09-02T00:00:00Z',archived:true},
      {run_id:'note',title:'笔记私有陪写',conversation_scope:'note_companion',workspace_id:'b',workflow_id:'',status:'idle',started_at:'2026-09-01T00:00:00Z',archived:true}];
    window.originalSessions=structuredClone(initial);
    function Fixture(){const [sessions,setSessions]=React.useState(initial),[view,setView]=React.useState('chat');
      window.fixtureSessions=sessions;window.setFixtureSessions=setSessions;
      const workspaces=[{id:'a',name:'云宝工作台',workspace_path:'/fixture/a'},{id:'b',name:'独立验收',workspace_path:'/fixture/b'}];
      const archive=(id,archived)=>{window.archiveCalls.push([id,archived]);return new Promise((resolve,reject)=>{
        window.completeArchive=()=>{setSessions(values=>values.map(value=>value.run_id===id?{...value,archived}:value));resolve()};
        window.failArchive=()=>reject(new Error('恢复失败，原会话仍保留'));
      })};
      const archiveSession=async(id,archived)=>{window.archiveCalls.push([id,archived]);};
      const refreshSessions=async()=>null;
      const handleArchiveSession=async(runId,archived)=>{${archiveOwner}};
      return React.createElement(LanguageProvider,null,
        React.createElement(Sidebar,{currentView:view,setView,folders:[],setFolders:()=>{},activeFlow:'',setActiveFlow:()=>{},
          onNewChat:()=>{},isOpenState:true,width:270,sessions,workspaces,pinnedSessionIds:['done'],activeSessionId:'active',onManageSessionArchive:archive}),
        React.createElement(SystemPreferencesModal,{currentView:view,setView,selectedModel:'',setSelectedModel:()=>{},activeModelId:'',setActiveModelId:()=>{},
          configuredModels:[],setConfiguredModels:()=>{},themeId:'system',setThemeId:()=>{},userAvatar:'',setUserAvatar:()=>{},fontSize:'medium',setFontSize:()=>{},
          saveWorkingMascot:async()=>{},sessions,workspaces,onArchiveSession:${refreshFailure ? 'handleArchiveSession' : 'archive'}}));
    }
    createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
  `,'',theme)}));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/archive-placement-fixture`);
}

for (const view of ['grouped','flat']) test(`2.4.0 archive placement excludes archived pinned tasks from normal ${view} sidebar`, async ({page})=>{
  await archivePlacementFixture(page,view);
  await expect(page.getByTestId('sidebar-session-active')).toBeVisible();
  await expect(page.getByRole('button',{name:/已归档 ·/})).toHaveCount(0);
  await expect(page.getByTestId('sidebar-session-done')).toHaveCount(0);
  await expect(page.getByTestId('sidebar-session-legacy')).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).fixtureSessions)).toEqual(await page.evaluate(()=>(window as any).originalSessions));
});

test('2.4.0 archived settings restores through the original owner and preserves failed and legacy records', async ({page})=>{
  test.setTimeout(30_000);
  await archivePlacementFixture(page);
  await page.getByRole('button',{name:'设置',exact:true}).click();
  await page.getByRole('tab',{name:'已归档',exact:true}).click();
  const panel=page.locator('[data-settings-tab="archived"]');
  await expect(panel.getByText('独立验收：长回复接续保存',{exact:true})).toBeVisible();
  await expect(panel.getByText('旧归档保留原文',{exact:true})).toBeVisible();
  await expect(panel.getByText('未归档任务',{exact:true})).toHaveCount(0);
  await expect(panel.getByText('笔记私有陪写',{exact:true})).toHaveCount(0);
  await expect(panel.getByText('归档时间未记录',{exact:true})).toBeVisible();
  await panel.getByRole('textbox',{name:'搜索已归档会话'}).fill('长回复');
  await expect(panel.locator('.archive-row')).toHaveCount(1);
  await panel.getByRole('button',{name:'恢复',exact:true}).click();
  await expect(panel.getByRole('button',{name:'恢复',exact:true})).toBeDisabled();
  await page.evaluate(()=>(window as any).failArchive());
  await expect(panel.getByRole('alert')).toContainText('恢复失败，原会话仍保留');
  expect(await page.evaluate(()=>(window as any).fixtureSessions)).toEqual(await page.evaluate(()=>(window as any).originalSessions));
  await panel.getByRole('button',{name:'恢复',exact:true}).click();
  await page.evaluate(()=>(window as any).completeArchive());
  await expect(panel.locator('.archive-row')).toHaveCount(0);
  await panel.getByRole('textbox',{name:'搜索已归档会话'}).fill('');
  await expect(panel.getByText('旧归档保留原文',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'关闭面板',exact:true}).click();
  await expect(page.getByTestId('sidebar-session-done')).toBeVisible();
  await expect(page.getByTestId('sidebar-session-legacy')).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).archiveCalls)).toEqual([['done',false],['done',false]]);
});

test('2.4.0 archive restore reports an unconfirmed refresh after the original App handler saves',async({page})=>{
  await archivePlacementFixture(page,'grouped','light',true);
  await page.getByRole('button',{name:'设置',exact:true}).click();
  await page.getByRole('tab',{name:'已归档',exact:true}).click();
  const panel=page.locator('.g2-archive-settings');
  await panel.getByRole('button',{name:'恢复',exact:true}).first().click();
  await expect(panel.getByRole('alert')).toContainText('归档状态已保存，但列表刷新尚未确认');
  await expect(panel.locator('.archive-row')).toHaveCount(2);
  expect(await page.evaluate(()=>(window as any).archiveCalls)).toEqual([['done',false]]);
});

for (const theme of ['light', 'dark']) test(`2.4.0 actual archived SettingsDialog typography cards and controls: ${theme}`, async ({context}, info)=>{
  test.setTimeout(45_000);
  const ref=await context.newPage(),main=await context.newPage();
  await Promise.all([ref.setViewportSize({width:1280,height:900}),main.setViewportSize({width:1280,height:900})]);
  ref.on('pageerror',error=>console.error('archived reference:',error.message));
  await ref.addInitScript(theme=>localStorage.setItem('kimi-web.color-scheme',theme),theme);
  const script=G2_LIVE_DIST_MANIFEST.artifacts.script.path, css=G2_LIVE_DIST_MANIFEST.artifacts.stylesheet.path;
  await ref.route('**/*', async route=>{
    const url=new URL(route.request().url()),path=url.pathname.slice(1);
    if(url.origin!=='http://g2-reference.test') return route.abort();
    if(!path) return route.fulfill({contentType:'text/html',body:html(`
      import {archiveCreateApp as createApp,archiveNode as h,archiveI18n as i18n,archiveSettings as Settings,archiveActions as actions,archiveIcons as icons} from '/${script}';
      i18n.global.locale.value='zh';
      actions().loadArchivedSessions=async()=>({hasMore:false,items:[{id:'done',title:'独立验收：长回复接续保存',cwd:'/fixture/b',archived:true,
        createdAt:'2026-09-01T00:00:00Z',updatedAt:'2026-10-10T00:00:00Z',archivedAt:'2026-10-10T00:00:00Z'}]});
      const app=createApp({setup:()=>()=>h(Settings,{initialTab:'archived',colorScheme:${JSON.stringify(theme)},fontScale:'medium',config:{},models:[]})});
      app.use(i18n);icons(app);app.mount('#sample');
    `,`<link rel="stylesheet" href="/${css}">`,theme)});
    if(path===script) return route.fulfill({contentType:'text/javascript',body:G2_LIVE_DIST_JS.replace('Tb.mount("#app");','')+
      '\nexport {Jk as archiveCreateApp,j as archiveNode,xm as archiveI18n,vtn as archiveSettings,Rn as archiveActions};export const archiveIcons=app=>app.provide(pY,e=>gbt(e)?.component);'});
    if(path.startsWith('assets/')) return route.fulfill({body:readFileSync(resolve(G2_LIVE_DIST_ROOT,path)),contentType:
      {'.js':'text/javascript','.css':'text/css','.woff2':'font/woff2'}[extname(path)]??'application/octet-stream'});
    return route.fulfill({json:{supported:false}});
  });
  await ref.goto('http://g2-reference.test/');
  await expect(ref.locator('.archive-row')).toHaveCount(1);
  await archivePlacementFixture(main,'grouped',theme);
  await main.getByRole('button',{name:'设置',exact:true}).click();
  await main.getByRole('tab',{name:'已归档',exact:true}).click();
  const panel=main.locator('.g2-archive-settings');
  const frame=(page:Page,selector:string)=>page.locator(selector).evaluate(el=>{
    const rect=el.getBoundingClientRect();return {width:rect.width,height:rect.height};});
  expect.soft(await frame(main,'.g2-settings-dialog')).toEqual(await frame(ref,'.ui-dialog'));
  const properties=['fontFamily','fontSize','fontWeight','lineHeight','color','backgroundColor','padding','gap','borderRadius','borderWidth'];
  for(const size of ['small','medium','large','xlarge']) {
    await ref.evaluate(size=>document.documentElement.dataset.fontScale=size,size);
    await main.evaluate(async ({size,theme})=>{const {applyDocumentAppearance}=await import('/src/services/documentAppearance.ts');
      applyDocumentAppearance(document.documentElement,size,'macos',theme);},{size,theme});
    for(const selector of ['.panel-title','.panel-desc','.archive-workspace','.archive-name','.archive-time','.archive-row','.setting-card','.archive-search','.archive-toolbar','.archive-search input']){
      const computed=(locator:ReturnType<Page['locator']>)=>locator.first().evaluate((el,keys)=>Object.fromEntries(keys.map(key=>[key,getComputedStyle(el)[key as any]])),properties);
      expect.soft(await computed(panel.locator(selector)),`${selector} ${size}`).toEqual(await computed(ref.locator(`${selector}[data-v-ea541f69]`)));
    }
    expect.soft(await iconSlots(main,'.g2-archive-settings .ui-seg')).toEqual(await iconSlots(ref,'.archive-toolbar .ui-seg',['calendar-schedule','sort']));
  }
  await ref.evaluate(()=>document.documentElement.dataset.fontScale='medium');
  await main.evaluate(async theme=>{const {applyDocumentAppearance}=await import('/src/services/documentAppearance.ts');
    applyDocumentAppearance(document.documentElement,'medium','macos',theme);},theme);
  await main.screenshot({path:info.outputPath(`archived-settings-${theme}-desktop.png`)});
  await ref.screenshot({path:info.outputPath(`archived-settings-${theme}-reference.png`)});
  await panel.getByRole('tab',{name:'名称',exact:true}).click();
  await panel.getByRole('combobox',{name:'所有工作区'}).click();
  await main.getByRole('option',{name:'/fixture/b',exact:true}).click();
  await expect(panel.locator('.archive-row')).toHaveCount(2);
  await main.evaluate(()=>(window as any).setFixtureSessions((items:any[])=>[...items,{
    run_id:'unassigned',title:'无项目的旧归档',archived:true,status:'idle',workflow_id:'',started_at:'2026-10-01T00:00:00Z'}]));
  await panel.getByRole('combobox',{name:'所有工作区'}).click();
  await main.getByRole('option',{name:'无工作区',exact:true}).click();
  await expect(panel.locator('.archive-row')).toHaveCount(1);
  await expect(panel.locator('.archive-row')).toContainText('无项目的旧归档');
  await panel.getByRole('combobox',{name:'所有工作区'}).click();
  await main.getByRole('option',{name:'/fixture/b',exact:true}).click();
  // Long histories remain fully reachable; the existing settings body owns scrolling.
  await main.evaluate(()=>(window as any).setFixtureSessions(Array.from({length:240},(_,i)=>({
    run_id:'archive-'+i,title:'归档 '+String(i).padStart(3,'0'),workspace_id:'b',archived:true,status:'idle',workflow_id:'',started_at:'2026-10-01T00:00:00Z'}))));
  await expect(panel.locator('.archive-row')).toHaveCount(240);
  await panel.locator('.archive-row').last().scrollIntoViewIfNeeded();
  await expect(panel.locator('.archive-row').last()).toBeInViewport();
  for(const width of [980,438]){
    await main.setViewportSize({width,height:760});
    expect(await main.locator('.g2-settings-content').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  }
  await main.screenshot({path:info.outputPath(`archived-settings-${theme}.png`)});
});

test('2.4.0 session management is reachable and uses the same archive status and pinned ordering', async ({ page }) => {
  await page.route('**/api/runs/history?**', async route => {
    const query = new URL(route.request().url()).searchParams;
    const rows = await page.evaluate(() => (window as any).sessionAdminRows);
    const runs = rows.filter((row: {archived?: boolean}) => !query.has('archived') || Boolean(row.archived) === (query.get('archived') === 'true'));
    await route.fulfill({json:{runs,total:runs.length,page:1,page_size:20,next_cursor:null}});
  });
  await page.route('**/api/preferences/language', route=>route.fulfill({json:{active_language:'zh'}}));
  await page.route('**/api/artifacts/activity', route=>route.fulfill({json:{running:0,latest_status:null,latest_updated_at:null,latest_message:null}}));
  await page.route('**/session-admin-fixture',route=>route.fulfill({contentType:'text/html',body:html(`
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const {Sidebar}=await import('/src/sidebar.tsx');await import('/src/index.css');
    localStorage.setItem('yunbao.sidebar.sessionView.g2.v1','flat');window.archiveCalls=[];window.pinOrders=[];
    const initial=[{run_id:'waiting',title:'等待反馈',status:'running',workspace_id:'a',started_at:new Date().toISOString()},
      {run_id:'failed',title:'失败待核验',status:'failed',workspace_id:'b',started_at:'2026-09-01T00:00:00Z'},
      {run_id:'done',title:'已归档任务',status:'completed',archived:true,workspace_id:'a',started_at:'2026-09-01T00:00:00Z'}];
    function Fixture(){const [sessions,setSessions]=React.useState(initial),[pins,setPins]=React.useState(['waiting','failed']);
      window.sessionAdminRows=sessions;
      return React.createElement(LanguageProvider,null,React.createElement(Sidebar,{currentView:'chat',setView:()=>{},
        folders:[],setFolders:()=>{},activeFlow:'',setActiveFlow:()=>{},onNewChat:()=>{},isOpenState:true,width:260,
        sessions,pinnedSessionIds:pins,activeSessionId:'waiting',runStatus:'awaiting_human',
        workspaces:[{id:'a',name:'项目 A',workspace_path:'/fixture/a'},{id:'b',name:'项目 B',workspace_path:'/fixture/b'}],
        onReorderPinnedSessions:ids=>{window.pinOrders.push(ids);setPins(ids)},
        onManageSessionArchive:(id,archived)=>{window.archiveCalls.push([id,archived]);return new Promise((resolve,reject)=>{
          window.completeArchive=()=>{setSessions(values=>values.map(value=>value.run_id===id?{...value,archived}:value));resolve()};
          window.failArchive=()=>reject(new Error('归档未成功，原会话仍保留'));
        })}}));}
    createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
  `)}));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/session-admin-fixture`);
  const waiting=page.getByTestId('sidebar-session-waiting'), failed=page.getByTestId('sidebar-session-failed');
  await expect(waiting).toHaveAttribute('data-session-status','awaiting_human');
  await expect(waiting.locator('.yunbao-g2-sidebar-session-running')).toHaveCount(0);
  await expect(waiting.locator('.yunbao-g2-sidebar-session-awaiting')).toHaveCount(1);
  await expect(failed.locator('.yunbao-g2-sidebar-session-failed')).toHaveCount(1);
  await failed.dragTo(waiting);
  await expect.poll(()=>page.evaluate(()=>(window as any).pinOrders.at(-1))).toEqual(['failed','waiting']);
  await page.locator('.g2-sidebar-view-menu__trigger').click();
  await page.getByRole('menuitem',{name:'会话管理',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'会话管理',exact:true});
  await expect(dialog).toBeVisible();
  await dialog.getByRole('combobox',{name:'会话状态',exact:true}).click();
  await page.getByRole('option',{name:'已归档',exact:true}).click();
  await expect(dialog.getByRole('option',{name:/已归档任务/})).toBeVisible();
  await expect(dialog.getByRole('option',{name:/失败待核验/})).toHaveCount(0);
  await dialog.getByRole('button',{name:'恢复',exact:true}).click();
  await expect(dialog.getByRole('button',{name:'恢复',exact:true})).toBeDisabled();
  await page.evaluate(()=>(window as any).completeArchive());
  await expect(dialog.getByRole('option',{name:/已归档任务/})).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).archiveCalls)).toEqual([['done',false]]);
  await dialog.getByRole('button',{name:'重置',exact:true}).click();
  await dialog.getByRole('button',{name:'归档',exact:true}).first().click();
  await page.evaluate(()=>(window as any).failArchive());
  await expect(dialog.locator('.session-admin-report')).toContainText('归档未成功，原会话仍保留');
  await expect(dialog.getByRole('button',{name:'归档',exact:true}).first()).toBeEnabled();
});

test('2.4.0 table width column drag and conversation outline share the existing reading surface', async ({ page },info) => {
  test.setTimeout(30_000);
  const state={run_id:'table-211',status:'idle',workflow_id:'',active_node_id:'',active_agent:'云宝助手',current_instruction:'',terminal_logs:[],messages:[
    {id:'u1',agent:'User',text:'检查表格'},
    {id:'a1',agent:'Assistant',text:'| A | B | C |\n| --- | --- | --- |\n| 材料 | 结果 | 证据 |'},
    {id:'u2',agent:'User',text:'核验目录联动'},
    {id:'a2',agent:'Assistant',text:'同一条消息，不复制表格。'},
  ]};
  await page.setViewportSize({width:1560,height:850});
  await page.addInitScript(state=>(window as any).initialRunnerState=state,state);
  await local(page,'runner-feed','light','zh');
  await page.locator('#sample').evaluate(el=>(el as HTMLElement).style.width='100%');
  const table=page.getByTestId('chat-markdown-table');
  const cells=table.locator('thead th');
  const widths=()=>cells.evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().width));
  const before=await widths();
  const handle=table.getByRole('button',{name:'Resize columns 1 and 2'});
  const box=await handle.boundingBox();
  await page.mouse.move(box!.x+4,box!.y+5);await page.mouse.down();
  await page.mouse.move(box!.x+48,box!.y+5);await page.mouse.up();
  const after=await widths();
  expect(after[0]).toBeGreaterThan(before[0]);
  expect(after[0]+after[1]).toBeCloseTo(before[0]+before[1],0);
  await table.getByRole('button',{name:'展开表格',exact:true}).click();
  await expect(table).toHaveClass(/is-wide/);
  await expect(table.locator('table')).toHaveCount(1);
  await expect(page.locator('.chat-message-rail')).toHaveAttribute('aria-hidden','true');
  await page.screenshot({path:info.outputPath('table-211-wide.png')});
  await table.getByRole('button',{name:'恢复表格宽度',exact:true}).click();
  await expect(table).not.toHaveClass(/is-wide/);
  await expect(page.locator('.chat-message-rail')).not.toHaveAttribute('aria-hidden','true');
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.evaluate(() => {
    const scroll=HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView=function(opts) {
      if(this.dataset.messageAnchor) (window as any).railScroll=[this.dataset.messageAnchor,opts];
      scroll.call(this,opts);
    };
  });
  await page.getByRole('button',{name:'跳到用户消息：检查表格'}).click();
  const [anchor,options]=await page.evaluate(()=>(window as any).railScroll);
  expect(anchor).toContain('u1');
  expect(options.behavior).not.toBe('smooth');
});

test('SOP file reference searches deep project files and retains the surrounding draft', async ({ page }) => {
  test.setTimeout(30_000);
  await page.setViewportSize({width:900,height:800});
  await local(page,'composer','light','zh');
  const queries: string[] = [];
  await page.route('**/api/workspace/search?**', route => {
    const url = new URL(route.request().url());
    expect(url.searchParams.get('run_id')).toBe('composer');
    queries.push(url.searchParams.get('query')!);
    return route.fulfill({json:{files:[{name:'final.md',path:'.clutch/artifacts/deep/final.md',type:'file'}],truncated:false}});
  });
  const input = page.locator('.yunbao-composer-input');
  await input.fill('保留前文 @final');
  const file = page.getByRole('option',{name:/final.md.*\.clutch\/artifacts\/deep\/final.md/});
  await expect(file).toBeVisible();
  await file.click();
  await expect(input).toHaveValue('保留前文 ');
  await expect(page.locator('.g2-attachment-chip')).toContainText('final.md');
  expect(queries).toContain('final');
  await input.fill('保留前文 @missing');
  await page.route('**/api/workspace/search?**', route => route.fulfill({status:403,json:{detail:{message:'原项目不可用'}}}));
  await expect(page.getByText('原项目不可用',{exact:true})).toBeVisible();
  await expect(input).toHaveValue('保留前文 @missing');
});

test('SOP keyboard file selection does not select a missing workflow step or send the draft', async ({ page }) => {
  test.setTimeout(20_000);
  await local(page, 'composer', 'light', 'zh');
  await page.evaluate(() => (window as any).setComposerRun({
    currentRunId: 'composer', isRunning: false, awaitingContinue: false, isFlowRefining: true,
    workflowAgents: [{ nodeId: 'prepare', agentName: '云宝助手', label: '准备材料' }],
  }));
  await page.route('**/api/workspace/search?**', route => route.fulfill({ json: {
    files: [{ name: 'final.md', path: '.clutch/artifacts/deep/final.md', type: 'file' }], truncated: false,
  } }));
  const input = page.locator('.yunbao-composer-input');
  await input.fill('保留意见 @final');
  await expect(page.getByRole('option', { name: /final.md.*\.clutch\/artifacts\/deep\/final.md/ })).toBeVisible();
  await input.press('Enter');
  await expect(page.locator('.g2-attachment-chip')).toContainText('final.md');
  await expect(input).toHaveValue('保留意见 ');
  expect(await page.evaluate(() => (window as any).composerActions.filter((action: any[]) => action[0] === 'send'))).toEqual([]);
});

test('Dock 2.4.0 contracts individual pills and bounds its panel without moving the composer', async ({ page }, info) => {
  test.setTimeout(30_000);
  const state = {run_id:'dock-211',status:'idle',workflow_id:'',active_node_id:'',current_instruction:'',active_agent:'云宝助手',
    terminal_logs:[],changed_files:['.clutch/artifacts/final.md'],messages:[{id:'u',agent:'User',text:'检查 Dock'},
      {id:'result',agent:'Assistant',text:'已写入',filesChanged:['.clutch/artifacts/final.md']},
      {id:'question',agent:'Assistant',text:'',questionCard:{questionId:'dock-question',question:'完成了吗？',
        options:[],status:'answered',selected:'检查后确认'}}],
    agent_todos:Array.from({length:30},(_,index)=>({id:String(index),content:`核验第 ${index} 项`,status:'pending'})),
    agent_goal:{title:'核验当前目标',done:false,progress:5}};
  await page.addInitScript(state => (window as any).initialRunnerState=state,state);
  await page.setViewportSize({width:900,height:800});
  await local(page,'runner-feed','light','zh');
  await page.locator('#sample').evaluate(el => {
    (el as HTMLElement).style.width='100%';
    (el.firstElementChild as HTMLElement).style.height='100vh';
  });
  const rail=page.getByTestId('chat-dock-accessory-rail');
  const pills=rail.locator('[data-pill]');
  await expect(pills).toHaveCount(3);
  await page.setViewportSize({width:360,height:800});
  await expect.poll(() => rail.locator('.pill-collapsed').count()).toBeGreaterThan(0);
  await expect.poll(() => pills.evaluateAll(elements => elements.every(element=>{
    const box=element.getBoundingClientRect(),root=element.parentElement!.getBoundingClientRect();
    const first=elements[0].getBoundingClientRect();
    return box.left>=root.left&&box.right<=root.right&&Math.abs(box.top+box.height/2-first.top-first.height/2)<1;
  }))).toBe(true);
  const todo=page.getByTestId('dock-work-tab-todos');
  await expect(todo).toHaveAccessibleName('任务清单 0/30');
  const input=page.getByTestId('chat-input');
  const before=await input.boundingBox();
  await todo.click();
  const panel=page.getByTestId('dock-work-panel-todos');
  await expect(panel).toBeVisible();
  expect(await panel.evaluate(el=>el.getBoundingClientRect().height)).toBeLessThanOrEqual(300);
  const after=await input.boundingBox();
  expect(after!.y).toBe(before!.y);
  expect(after!.height).toBe(before!.height);
  expect(after!.width).toBeCloseTo(before!.width,0);
  await page.screenshot({path:info.outputPath('dock-211-narrow.png')});
  await page.keyboard.press('Escape');
  await expect(todo).toBeFocused();
  await page.setViewportSize({width:900,height:800});
  await expect(rail.locator('.pill-collapsed')).toHaveCount(0);
  await expect.poll(() => page.locator('.g2-chat-composer-host').evaluate(el=>getComputedStyle(el).paddingBottom)).toBe('14px');
  await page.screenshot({path:info.outputPath('dock-211-wide.png')});
});

for (const [width, theme] of [[438, 'light'], [900, 'dark']] as const) test(`changed file disclosure preserves all file actions ${width}`, async ({ page }) => {
  test.setTimeout(30_000);
  await page.setViewportSize({ width, height: 800 });
  await page.route('**/api/**', route => route.abort());
  await page.route('**/files-disclosure-fixture', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-color-scheme="${theme}"><meta charset="utf-8"><body><main id="sample" style="margin:16px"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {FilesChangedChips}=await import('/src/components/FilesChangedChips.tsx');
    window.opens=[];
    createRoot(document.getElementById('sample')).render(React.createElement(FilesChangedChips,{
      paths:Array.from({length:100},(_,i)=>'src/file-'+i+'.ts'),label:'100 files changed',runId:'source-run',onOpen:(...args)=>window.opens.push(args)}));
    </script></body></html>` }));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/files-disclosure-fixture`);
  await expect(page.getByTestId('workspace-output-row')).toHaveCount(8);
  await page.getByRole('button', { name: 'Show all 100 files' }).click();
  await expect(page.getByTestId('workspace-output-row')).toHaveCount(100);
  expect(await page.locator('.tf-list').evaluate(el => el.clientHeight)).toBeLessThanOrEqual(220);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'src/ file-99.ts', exact: true }).click();
  expect(await page.evaluate(() => (window as any).opens)).toEqual([['src/file-99.ts', 'source-run']]);
  await page.getByRole('button', { name: 'Collapse' }).click();
  await expect(page.getByTestId('workspace-output-row')).toHaveCount(8);
});

test('normal sends retain drafts and original receipt IDs across delay retry and session switches', async ({ page }) => {
  test.setTimeout(45_000);
  await page.route('**/api/**', route => route.abort());
  const state = { run_id: 'normal-receipt', status: 'running', workflow_id: '', active_node_id: '', current_instruction: '',
    active_agent: '云宝助手', terminal_logs: [], changed_files: [], messages: [], chat_steer_available: true };
  await page.addInitScript(state => { Object.assign(window, { initialRunnerState: state, recordSendTest: true, recordSendDeferred: true }); }, state);
  await local(page, 'runner-feed', 'light', 'zh');
  const input = page.locator('.yunbao-composer-input'), send = page.getByTestId('chat-send');
  await input.fill('第一条');
  await send.click();
  await expect(input).toHaveValue('第一条');
  await expect(send).toHaveAccessibleName('正在提交，等待接收确认');
  await expect(send.locator('svg')).toBeVisible();
  await expect(send).toBeDisabled();
  await input.press('Enter');
  expect(await page.evaluate(() => (window as any).recordSendCalls.length)).toBe(1);
  const originalId = await page.evaluate(() => (window as any).recordSendCalls[0][2].clientMessageId);
  expect(originalId).toBeTruthy();
  await page.evaluate(() => (window as any).recordSendReject());
  await expect(page.getByText('接收结果未知，请核对后重试')).toBeVisible();
  await page.evaluate(state => (window as any).setRunnerState({ ...state, run_id: 'other-receipt' }), state);
  await expect(input).toHaveValue('');
  await page.evaluate(state => (window as any).setRunnerState(state), state);
  await expect(input).toHaveValue('第一条');
  await send.click();
  expect(await page.evaluate(() => (window as any).recordSendCalls[1][2].clientMessageId)).toBe(originalId);
  // Editing while the previous input awaits confirmation must not be erased
  // when that input's receipt arrives.
  await input.fill('第二条');
  await page.evaluate(() => (window as any).recordSendResolve(true));
  await expect(input).toHaveValue('第二条');
  await expect(send).toBeEnabled();
  await send.click();
  expect(await page.evaluate(() => (window as any).recordSendCalls[2][2].clientMessageId)).not.toBe(originalId);
  await page.evaluate(() => (window as any).recordSendResolve(true));
  await expect(input).toHaveValue('');
  // Retyping identical content is a new draft, not the input awaiting a receipt.
  await input.fill('同样的文字');
  await send.click();
  await input.fill('');
  await input.fill('同样的文字');
  await page.evaluate(() => (window as any).recordSendResolve(true));
  await expect(input).toHaveValue('同样的文字');
  await send.click();
  expect(await page.evaluate(() => (window as any).recordSendCalls[4][2].clientMessageId))
    .not.toBe(await page.evaluate(() => (window as any).recordSendCalls[3][2].clientMessageId));
  await page.evaluate(() => (window as any).recordSendResolve(true));
  await expect(input).toHaveValue('');
});

for (const failsOnce of [false, true]) test(`consumed input remains visible until the original User is synchronized: ${failsOnce}`, async ({ page }) => {
  test.setTimeout(30_000);
  await page.route('**/api/**', route => route.abort());
  const state = { run_id: 'consumed-receipt', status: 'running', workflow_id: '', active_node_id: '', current_instruction: '',
    active_agent: '云宝助手', terminal_logs: [], changed_files: [], messages: [], pending_chat_queue: [], chat_steer_available: true };
  await page.addInitScript(state => Object.assign(window, {
    initialRunnerState: state, recordSendTest: true, steerControlsTest: true, realInputReceiptTest: true,
  }), state);
  await local(page, 'runner-feed', 'light', 'zh');
  const requests: any[] = [];
  await page.route('**/api/yunbao/chat/steer', route => {
    const body = route.request().postDataJSON(); requests.push(body);
    return requests.length === 1 ? route.abort() : route.fulfill({ json: {
      status: 'consumed', run_id: body.run_id, client_message_id: body.client_message_id, pending_chat_queue: [],
    } });
  });
  const stateReads: any[] = [];
  await page.route(url => url.pathname === '/api/runs/consumed-receipt/state', route => { stateReads.push(route); });
  const input = page.locator('.yunbao-composer-input'), steer = page.getByTestId('chat-steer');
  await input.fill('请核对这条补充');
  await steer.click();
  await expect(steer).toHaveText('核对补充');
  const id = requests[0].client_message_id;
  await page.evaluate(({ state, id }) => (window as any).setRunnerState({ ...state,
    pending_chat_queue: [{ text: '请核对这条补充', client_message_id: id, submitted_at: 1234 }],
  }), { state, id });
  const submitted = page.locator(`[data-submitted-prompt="${id}"]`);
  await expect(submitted).toBeVisible();
  await steer.click();
  await expect.poll(() => stateReads.length).toBe(1);
  await expect(input).toHaveValue('请核对这条补充');
  await expect(submitted).toBeVisible();
  if (failsOnce) {
    await stateReads[0].fulfill({ status: 503, json: { detail: 'temporary synthetic failure' } });
    await expect(steer).toHaveText('核对补充');
    await expect(input).toHaveValue('请核对这条补充');
    await expect(submitted).toBeVisible();
    await steer.click();
    await expect.poll(() => stateReads.length).toBe(2);
  }
  await stateReads.at(-1).fulfill({ json: { run_id: state.run_id, state: { ...state,
    messages: [{ id, agent: 'User', text: '请核对这条补充', timestamp: '2026-10-24T02:00:00Z' }],
  } } });
  await expect(input).toHaveValue('');
  await expect(submitted).toHaveCount(0);
  await expect(page.locator(`[data-message-anchor="${id}"]`)).toHaveCount(1);
  expect(requests.every(body => body.client_message_id === id)).toBe(true);
  expect(requests.slice(1).every(body => body.check_only === true)).toBe(true);
  expect(await page.evaluate(() => (window as any).recordSendCalls ?? [])).toEqual([]);
});

test('ordinary unknown delivery retains one identity when switched to steer after visiting another session', async ({ page }) => {
  test.setTimeout(30_000);
  await page.route('**/api/**', route => route.abort());
  const state = { run_id: 'switch-action', status: 'running', workflow_id: '', active_node_id: '', current_instruction: '',
    active_agent: '云宝助手', terminal_logs: [], changed_files: [], messages: [], chat_steer_available: true };
  await page.addInitScript(state => Object.assign(window, { initialRunnerState: state,
    recordSendTest: true, recordSendFail: true, steerControlsTest: true }), state);
  await local(page, 'runner-feed', 'light', 'zh');
  const requests: any[] = [];
  await page.route('**/api/yunbao/chat/steer', route => {
    const body = route.request().postDataJSON(); requests.push(body);
    return route.fulfill({ json: { status: 'queued', run_id: body.run_id, client_message_id: body.client_message_id } });
  });
  const input = page.getByTestId('chat-input');
  await input.fill('A unchanged');
  await input.press('Enter');
  await expect(page.getByRole('alert')).toContainText('传输结果未知');
  const id = await page.evaluate(() => (window as any).recordSendCalls[0][2].clientMessageId);
  await page.evaluate(state => (window as any).setRunnerState({ ...state, run_id: 'other-action' }), state);
  await expect(input).toHaveValue('');
  await page.evaluate(state => (window as any).setRunnerState(state), state);
  await expect(input).toHaveValue('A unchanged');
  await page.getByTestId('chat-steer').click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0].client_message_id).toBe(id);
  await expect(input).toHaveValue('');
  await input.fill('A unchanged');
  await page.getByTestId('chat-steer').click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1].client_message_id).not.toBe(id);
});

for (const status of ['idle', 'failed', 'stopped']) for (const shortcut of ['Control+Enter', 'Meta+s']) {
  test(`unresolved steer uses receipt lookup after ${status} with ${shortcut}`, async ({ page }) => {
    test.setTimeout(30_000);
    await page.route('**/api/**', route => route.abort());
    const state = { run_id: 'unknown-idle', status: 'running', workflow_id: '', active_node_id: '', current_instruction: '',
      active_agent: '云宝助手', terminal_logs: [], changed_files: [], messages: [], chat_steer_available: true };
    await page.addInitScript(state => Object.assign(window, {
      initialRunnerState: state, recordSendTest: true, steerControlsTest: true,
    }), state);
    await local(page, 'runner-feed', 'light', 'zh');
    const requests: any[] = [];
    await page.route('**/api/yunbao/chat/steer', route => {
      const body = route.request().postDataJSON(); requests.push(body);
      return requests.length === 1 ? route.abort() : route.fulfill({ json: {
        status: 'queued', run_id: body.run_id, client_message_id: body.client_message_id,
      } });
    });
    const input = page.getByTestId('chat-input');
    await input.fill('original');
    await page.getByTestId('chat-steer').click();
    await expect(page.getByTestId('chat-steer')).toHaveText('核对补充');
    await page.evaluate(({ state, status }) => (window as any).setRunnerState({
      ...state, status: status === 'failed' ? 'failed' : 'idle',
      awaiting_continue: status === 'stopped', chat_steer_available: false,
    }), { state, status });
    await input.fill('new draft');
    await input.dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true });
    expect(requests).toHaveLength(1);
    await input.press(shortcut);
    await expect.poll(() => requests.length).toBe(2);
    expect(requests[1]).toMatchObject({ client_message_id: requests[0].client_message_id, check_only: true });
    expect(await page.evaluate(() => (window as any).recordSendCalls ?? [])).toEqual([]);
    await expect(input).toHaveValue('new draft');
  });
}

test('checking an unknown steer receipt cannot clear a later identical draft', async ({ page }) => {
  test.setTimeout(30_000);
  await page.route('**/api/**', route => route.abort());
  const state = { run_id: 'unknown-receipt', status: 'running', workflow_id: '', active_node_id: '', current_instruction: '',
    active_agent: '云宝助手', terminal_logs: [], changed_files: [], messages: [], chat_steer_available: true };
  await page.addInitScript(state => Object.assign(window, { initialRunnerState: state, recordSendTest: true, steerControlsTest: true }), state);
  await local(page, 'runner-feed', 'light', 'zh');
  const requests: any[] = [];
  await page.route('**/api/yunbao/chat/steer', route => {
    const body = route.request().postDataJSON(); requests.push(body);
    return requests.length === 1 ? route.abort() : route.fulfill({ json: { status: 'queued', run_id: body.run_id, client_message_id: body.client_message_id } });
  });
  const input = page.locator('.yunbao-composer-input'), steer = page.getByTestId('chat-steer');
  await input.fill('同样的文字'); await steer.click();
  await expect(steer).toHaveText('核对补充');
  await input.fill(''); await input.fill('同样的文字');
  await steer.click();
  await expect(steer).toHaveText('补充本轮');
  expect(requests[1].check_only).toBe(true);
  expect(requests[1].client_message_id).toBe(requests[0].client_message_id);
  await expect(input).toHaveValue('同样的文字');
  await steer.click();
  await expect.poll(() => requests.length).toBe(3);
  expect(requests[2].client_message_id).not.toBe(requests[0].client_message_id);
  await expect(input).toHaveValue('');
});

for (const [width, shortcut] of [[360, 'Control+s'], [438, 'Control+Enter'], [900, 'Meta+Enter']] as const) test(`steer capability and rejection retain the real composer draft ${width}`, async ({ page }, info) => {
  test.setTimeout(30_000);
  await page.setViewportSize({ width, height: 800 });
  await page.route('**/api/**', route => route.abort());
  const requests: Array<{ run_id: string; text: string; client_message_id: string }> = [];
  let accepted = false;
  const state = { run_id: 'steer-fixture', status: 'running', workflow_id: '', active_node_id: '', current_instruction: '',
    active_agent: '云宝助手', terminal_logs: [], changed_files: [], messages: [], chat_steer_available: false };
  await page.addInitScript(state => { (window as any).initialRunnerState = state; (window as any).recordSendTest = true; (window as any).steerControlsTest = true; }, state);
  await local(page, 'runner-feed', 'light', 'zh');
  await page.locator('#sample').evaluate(el => { (el as HTMLElement).style.width = '100%'; });
  await page.route('**/api/yunbao/chat/steer', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { injected: accepted } });
  });
  const input = page.locator('.yunbao-composer-input');
  await input.fill('先检查错误，不要重做');
  // Submission is available during setup/settling; loop eligibility only
  // decides whether the backend steers or retains it for the next turn.
  await expect(page.getByTestId('chat-steer')).toBeEnabled();
  expect(await page.locator('.yunbao-composer-toolbar').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await input.press(shortcut);
  await expect(page.getByText(/当前运行时未接收补充/)).toBeVisible();
  await expect(input).toHaveValue('先检查错误，不要重做');
  expect(await page.evaluate(() => (window as any).recordSendCalls ?? [])).toEqual([]);
  accepted = true;
  await input.press('Meta+s');
  await expect(input).toHaveValue('');
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
  expect(await page.evaluate(() => (window as any).recordSendCalls ?? [])).toEqual([]);
  // Acceptance must not optimistically invent a consumed User message.
  await expect(page.locator('[data-message-anchor]')).toHaveCount(0);
  await page.evaluate(state => (window as any).setRunnerState({ ...state, run_id: 'other-run' }), state);
  await expect(page.getByTestId('chat-steer')).toBeDisabled();
  await expect(page.getByText(/当前运行时未接收补充/)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath(`steer-${width}.png`) });
});

for (const [width,theme] of [[360,'dark'],[900,'light']] as const) test(`message disclosures preserve queue editing and agent actions ${width}`,async({page},info)=>{
  test.setTimeout(30_000);
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',route=>route.abort());
  await page.route('**/disclosure-fixture',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><html data-color-scheme="${theme}"><meta charset="utf-8"><body><main id="sample" style="width:calc(100% - 32px);max-width:760px;margin:16px"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {PromptText}=await import('/src/components/chat/PromptText.tsx');
    const {ThinkingBlock}=await import('/src/components/chat/ThinkingBlock.tsx');
    const {ToolStepRenderer}=await import('/src/components/toolRenderers/ToolStepRenderer.tsx');
    window.edits=0;window.agentOpens=0;
    function Fixture(){const[open,setOpen]=React.useState(false),[streaming,setStreaming]=React.useState(true);
      window.endThinking=()=>setStreaming(false);
      return React.createElement(React.Fragment,null,
        React.createElement('div',{className:'g2-queue-bubble'},React.createElement(PromptText,{text:'待发原文\\n'.repeat(12),onEdit:()=>window.edits++})),
        React.createElement(ThinkingBlock,{text:'真实思考内容',streaming}),
        React.createElement(ToolStepRenderer,{step:{id:'agent-one',tool:'Agent',kind:'other',status:'running',title:'Agent',arguments:{description:'核对消息投影',subagent_type:'review'}},open,onToggle:()=>setOpen(x=>!x),onOpenAgent:()=>window.agentOpens++,t:x=>x}));}
    createRoot(document.getElementById('sample')).render(React.createElement(Fixture));</script></body></html>`}));
  await page.setViewportSize({width,height:800});await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/disclosure-fixture`);
  await page.getByRole('button',{name:'展开消息',exact:true}).click();
  expect(await page.evaluate(()=>(window as any).edits)).toBe(0);
  await page.getByRole('button',{name:'收起消息',exact:true}).click();
  await page.getByTitle('编辑待发送消息',{exact:true}).click({position:{x:15,y:8}});
  expect(await page.evaluate(()=>(window as any).edits)).toBe(1);
  await page.locator('.think-head').click();await expect(page.locator('.think-body')).not.toHaveAttribute('inert');
  await expect(page.locator('.think-body-inner')).toHaveCSS('padding-left','28px');
  await page.evaluate(()=>(window as any).endThinking());await expect(page.locator('.think-body')).toHaveAttribute('inert');
  await expect(page.getByTestId('agent-tool-step')).toHaveCount(1);
  await page.getByRole('button',{name:'Show details',exact:true}).click();
  await page.getByTestId('tool-agent-open-detail').click();
  expect(await page.evaluate(()=>(window as any).agentOpens)).toBe(1);
  await expect(page.locator('.tl-body-inner')).toHaveCSS('padding-left','28px');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:info.outputPath(`disclosures-${theme}-${width}.png`)});
  await page.emulateMedia({reducedMotion:'reduce'});
  expect(await page.locator('.tl-body').evaluate(el=>Number.parseFloat(getComputedStyle(el).transitionDuration))).toBeLessThanOrEqual(.00001);
  expect(errors).toEqual([]);
});

test('retained tool results load only on request and cannot cross run or turn identities', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const keys: unknown[] = [];
  let releaseOld: (() => Promise<void>) | undefined;
  const body = '实际返回\n'.repeat(80) + '<script>window.badResult=true</script>TAIL_EVIDENCE';
  await page.route('**/api/**', route => route.abort());
  await page.route('**/api/runs/*/tool-result', async route => {
    const key = route.request().postDataJSON();
    keys.push(key);
    const respond = (text: string) => route.fulfill({json:{key,text,data:{result:{text}},limitations:[]}});
    if (key.run_id === 'run-a') { releaseOld = () => respond('WRONG_OLD_RESULT'); return; }
    if (keys.length === 2) { await route.fulfill({status:503,json:{detail:{message:'临时读取失败'}}}); return; }
    await respond(body);
  });
  await page.route('**/retained-result-fixture', route => route.fulfill({contentType:'text/html',body:`
    <!doctype html><html><meta charset="utf-8"><body><main id="sample" style="width:380px;margin:24px"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {ToolStepRenderer}=await import('/src/components/toolRenderers/ToolStepRenderer.tsx');
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{window.copiedResult=value}}});
    function Fixture(){const [open,setOpen]=React.useState(false),[run,setRun]=React.useState('run-a'),
      [status,setStatus]=React.useState('complete');window.setResultRun=setRun;window.setResultStatus=setStatus;
      return React.createElement(ToolStepRenderer,{workspaceRunId:run,
        step:{id:'call-1',tool:'inspect',title:'Inspect',kind:'other',status:'completed',detail:'原预览',
          result:{status,characters:400,retainedCharacters:400,turnId:run+'-turn'}},
        open,onToggle:()=>setOpen(x=>!x),t:x=>x});}
    createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
    </script></body></html>`}));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/retained-result-fixture`);
  await page.getByRole('button',{name:'Show details',exact:true}).click();
  const read = page.getByTestId('tool-read-retained-result');
  await expect(read).toBeVisible();
  expect(keys).toHaveLength(0);
  await read.focus();
  await page.keyboard.press('Enter');
  await expect(read).toBeDisabled();
  await expect.poll(() => keys.length).toBe(1);
  await page.evaluate(() => (window as any).setResultRun('run-b'));
  await expect(read).toBeEnabled();
  await read.click();
  await expect(page.getByRole('alert')).toContainText('临时读取失败');
  await read.click();
  const text = page.getByTestId('tool-retained-result-text');
  await expect(text).toHaveText(body);
  expect(keys).toEqual([
    {kind:'tool',run_id:'run-a',turn_id:'run-a-turn',tool_id:'call-1'},
    {kind:'tool',run_id:'run-b',turn_id:'run-b-turn',tool_id:'call-1'},
    {kind:'tool',run_id:'run-b',turn_id:'run-b-turn',tool_id:'call-1'},
  ]);
  await releaseOld!();
  await expect(text).toHaveText(body);
  expect(await page.evaluate(() => (window as any).badResult)).toBeUndefined();
  await page.getByRole('button',{name:'复制已保存结果',exact:true}).click();
  expect(await page.evaluate(() => (window as any).copiedResult)).toBe(body);
  expect(await text.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
  await text.focus();
  await page.keyboard.press('End');
  await expect.poll(() => text.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  await page.screenshot({path:info.outputPath('retained-tool-result.png')});
  await page.getByRole('button',{name:'Hide details',exact:true}).click();
  await expect(text).toHaveCount(0);
  await page.evaluate(() => (window as any).setResultStatus('withheld'));
  await page.getByRole('button',{name:'Show details',exact:true}).click();
  await expect(page.getByText('含敏感标记，未保留返回正文', {exact:true})).toBeVisible();
  await expect(read).toHaveCount(0);
  expect(keys).toHaveLength(3);
  expect(errors).toEqual([]);
});

test('Markdown file images retain their run, ignore stale resolution and refresh without remounting', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', route => route.abort());
  await page.route('https://example.test/remote.png', route => route.fulfill({status:404}));
  await page.route('**/fixture-media/**', route => route.fulfill({contentType:'image/svg+xml',body:
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#1683ff"/></svg>'}));
  await page.route('**/relative-image-fixture', route => route.fulfill({contentType:'text/html',body:`
    <!doctype html><html><meta charset="utf-8"><body><main id="sample" style="height:500px;width:400px"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {G2FilePreview}=await import('/src/components/G2FilePreview.tsx');
    window.mediaCalls=[];
    const resolveMedia=(path,run)=>new Promise((resolve,reject)=>window.mediaCalls.push({path,run,resolve,reject}));
    function Fixture(){
      const [run,setRun]=React.useState('run-a'),[file,setFile]=React.useState({name:'docs/report.md',
        content:'![diagram](./images/%E5%9B%BE.png)\\n\\nExternal ![remote](https://example.test/remote.png)',mediaRevision:1});
      window.setPreviewRun=setRun;window.patchPreview=patch=>setFile(value=>({...value,...patch}));
      return React.createElement(G2FilePreview,{file,workspaceRunId:run,onResolveWorkspaceMedia:resolveMedia,
        onRefresh:()=>setFile(value=>({...value,mediaRevision:value.mediaRevision+1}))});
    }
    createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
    </script></body></html>`}));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/relative-image-fixture`);
  await expect(page.locator('[data-file-preview-owner]')).toBeVisible();
  const calls = () => page.evaluate(() => (window as any).mediaCalls.map((x:any) => ({path:x.path,run:x.run})));
  await expect.poll(calls).toEqual([{path:'docs/images/图.png',run:'run-a'}]);
  const image = page.getByRole('img',{name:'diagram',exact:true});
  const surface = page.locator('.yunbao-chat-image-container').first();
  await expect(image).not.toHaveAttribute('src');
  await page.evaluate(() => (window as any).setPreviewRun('run-b'));
  await expect.poll(calls).toHaveLength(2);
  expect((await calls())[1]).toEqual({path:'docs/images/图.png',run:'run-b'});
  await page.evaluate(() => (window as any).mediaCalls[1].resolve('/fixture-media/run-b?file=diagram'));
  await expect(surface).toHaveAttribute('data-chat-image-state','loaded');
  await expect(image).toHaveAttribute('src','/fixture-media/run-b?file=diagram&preview=1');
  await page.evaluate(() => (window as any).mediaCalls[0].resolve('/fixture-media/obsolete-run-a'));
  await expect(image).toHaveAttribute('src','/fixture-media/run-b?file=diagram&preview=1');
  const originalImage = await image.elementHandle();
  await page.getByRole('button',{name:'刷新',exact:true}).click();
  await expect.poll(calls).toHaveLength(3);
  await expect(surface).toHaveAttribute('data-chat-image-state','loaded');
  await page.evaluate(() => (window as any).mediaCalls[2].resolve('/fixture-media/run-b?file=diagram'));
  await expect(image).toHaveAttribute('src','/fixture-media/run-b?file=diagram&preview=2');
  await expect(surface).toHaveAttribute('data-chat-image-state','loaded');
  expect(await originalImage!.evaluate(node => node === document.querySelector('img[alt="diagram"]'))).toBe(true);
  await page.getByRole('button',{name:'刷新',exact:true}).click();
  await expect.poll(calls).toHaveLength(4);
  await page.evaluate(() => (window as any).mediaCalls[3].reject(new Error('workspace missing')));
  await expect(surface).toHaveAttribute('data-chat-image-state','failed');
  await expect(surface.getByRole('status')).toHaveText('图片无法加载');
  await expect(image).toHaveAttribute('src','/fixture-media/run-b?file=diagram&preview=2');
  await page.getByRole('button',{name:'刷新',exact:true}).click();
  await expect.poll(calls).toHaveLength(5);
  await page.evaluate(() => (window as any).mediaCalls[4].resolve('/fixture-media/run-b?file=diagram'));
  await expect(surface).toHaveAttribute('data-chat-image-state','loaded');
  await expect(image).toHaveAttribute('src','/fixture-media/run-b?file=diagram&preview=4');
  expect(await originalImage!.evaluate(node => node === document.querySelector('img[alt="diagram"]'))).toBe(true);
  await page.evaluate(() => (window as any).patchPreview({name:'other/report.md',content:'Inline ![diagram](./images/other.png)'}));
  await expect.poll(calls).toHaveLength(6);
  expect((await calls())[5]).toEqual({path:'other/images/other.png',run:'run-b'});
  await expect(image).not.toHaveAttribute('src');
  await page.evaluate(() => (window as any).mediaCalls[5].resolve('/fixture-media/other'));
  await expect(surface).toHaveAttribute('data-chat-image-state','loaded');
  await expect.poll(() => image.evaluate(element => getComputedStyle(element).opacity)).toBe('1');
  expect(errors).toEqual([]);
  await page.screenshot({path:info.outputPath('relative-markdown-image.png')});
});

test('mixed MCP material keeps one tool and opens its saved image through the file owner', async ({ page }) => {
  await page.route('**/api/**', route => route.abort());
  await page.route('**/mixed-tool-fixture', route => route.fulfill({contentType:'text/html',body:`
    <!doctype html><html><meta charset="utf-8"><body><main id="sample"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {ToolStepRenderer}=await import('/src/components/toolRenderers/ToolStepRenderer.tsx');
    const step={id:'mixed',tool:'remote__inspect',title:'Inspect',kind:'other',status:'completed',detail:'Found result',
      mcpResult:{textPreview:'Found result',content:[{type:'image',index:1,path:'.clutch/attachments/fixture.png'},
        {type:'resource_link',index:2,uri:'mcp://fixture/report',notice:'未自动读取'}],structuredContent:{count:3}}};
    function Fixture(){const [open,setOpen]=React.useState(false);return React.createElement(ToolStepRenderer,{
      step,open,onToggle:()=>setOpen(x=>!x),t:x=>x,onOpenFile:path=>{window.openedPath=path}})}
    createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
    </script></body></html>`}));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/mixed-tool-fixture`);
  await expect(page.getByTestId('agent-tool-step')).toHaveCount(1);
  await expect(page.getByTestId('mcp-result-material')).toHaveCount(0);
  await page.getByRole('button',{name:'Show details',exact:true}).click();
  await expect(page.getByTestId('mcp-result-material')).toContainText('mcp://fixture/report');
  await expect(page.getByTestId('mcp-result-material')).toContainText('"count": 3');
  await page.getByTestId('tool-artifact-open').click();
  expect(await page.evaluate(()=>(window as any).openedPath)).toBe('.clutch/attachments/fixture.png');
  await page.getByRole('button',{name:'Hide details',exact:true}).click();
  await expect(page.getByTestId('mcp-result-material')).toHaveCount(0);
});

test('skill registry keeps same-name sources separate through the existing toggle', async ({ page }) => {
  const skills = ['/fixture/project-a/skills', '/fixture/project-b/skills'].map(source => ({
    key: `${encodeURIComponent(source)}/review`, label: 'Review', source,
    relativePath: 'review', desc: 'Source-specific instructions', isActiveGlobally: false,
  }));
  const toggled: string[] = [];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/capability-packs') return route.fulfill({ json: { packs: [] } });
    if (path === '/api/skills/toggle') {
      const body = route.request().postDataJSON(); toggled.push(body.key);
      skills.find(item => item.key === body.key)!.isActiveGlobally = body.is_active;
    } else if (path !== '/api/skills') return route.abort();
    return route.fulfill({ json: { mounted_directories: skills.map(item => item.source), skills } });
  });
  await page.route('**/skills-fixture', route => route.fulfill({ contentType: 'text/html', body: `
    <!doctype html><html><meta charset="utf-8"><body><main id="sample"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const {SkillsRegistry}=await import('/src/components/SkillsRegistry.tsx');
    createRoot(document.getElementById('sample')).render(React.createElement(LanguageProvider,null,React.createElement(SkillsRegistry)));
    </script></body></html>` }));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/skills-fixture`);
  const rows = page.locator('.g2-skills-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText(skills[0].source);
  await expect(rows.nth(1)).toContainText(skills[1].source);
  await rows.nth(1).getByRole('switch').click();
  await expect(rows.nth(1).getByRole('switch')).toBeChecked();
  await expect(rows.nth(0).getByRole('switch')).not.toBeChecked();
  expect(toggled).toEqual([skills[1].key]);
  await page.reload();
  await expect(rows.nth(1).getByRole('switch')).toBeChecked();
});

test('retained compaction projects real backend history without remounting or resurrecting undo', async ({ page }, info) => {
  const orchestrator = resolve(process.cwd(), '../services/orchestrator');
  const samples = JSON.parse(execFileSync(resolve(orchestrator, '.venv/bin/python'), ['-c', `
import asyncio, copy, json, os, tempfile
from pathlib import Path
with tempfile.TemporaryDirectory(prefix="yunbao-history-browser-") as directory:
    for key in ("YUNBAO_STORAGE_DIR", "CLUTCH_STORAGE_DIR", "CLUTCH_RUN_HISTORY_DIR"):
        os.environ[key] = directory
    from src import compaction
    from src.state import initial_state
    from src.chat_history import history_for_llm
    from src.chat_turn_edit import undo_latest_chat_turn
    from src.run_state_store import load_run_state
    compaction.get_archive_dir = lambda _: Path(directory)
    async def summarize(*args, **kwargs):
        return "Bounded summary"
    compaction._generate_llm_digest = summarize
    state = initial_state("compaction-browser")
    state["messages"] = [{"id": f"history-{i}", "agent": "User" if i % 2 == 0 else "Assistant",
                          "text": (f"Original evidence {i}.\\n\\n" * 5)} for i in range(24)]
    before = copy.deepcopy(state)
    asyncio.run(compaction.compact_run_messages(state["run_id"], state))
    once = copy.deepcopy(state)
    state["messages"].extend([{"id": "history-24", "agent": "User", "text": "Continue"},
                              {"id": "history-25", "agent": "Assistant", "text": "New result"}])
    asyncio.run(compaction.compact_run_messages(state["run_id"], state))
    restored = load_run_state(state["run_id"])
    undone = undo_latest_chat_turn(state, expected_latest_user_message_id="history-24").state
    print(json.dumps({"before": before, "once": once, "restored": restored, "undone": undone,
                      "requestCount": len(history_for_llm(restored["messages"]))}))
`], { cwd: orchestrator, encoding: 'utf8' }));
  expect(samples.requestCount).toBe(6);
  await page.addInitScript(initial => { (window as any).initialRunnerState = initial; }, samples.before);
  await page.route('**/api/**', route => route.abort());
  await local(page, 'runner-feed', 'light', 'zh');
  const rows = page.locator('[data-message-anchor^="history-"]');
  await expect(rows).toHaveCount(24);
  const handles = await rows.elementHandles();
  const scroll = page.locator('.g2-chat-feed-scroll');
  await scroll.hover();
  await page.mouse.wheel(0, -100000);
  await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBe(0);
  for (const state of [samples.once, samples.restored, samples.restored]) {
    await page.evaluate(value => (window as any).setRunnerState(value), state);
    await expect(rows).toHaveCount(state === samples.once ? 24 : 26);
    for (const handle of handles) expect(await handle.evaluate(el => el.isConnected)).toBe(true);
    expect(await scroll.evaluate(el => el.scrollTop)).toBe(0);
  }
  await page.screenshot({ path: info.outputPath('retained-history.png') });
  await page.evaluate(state => (window as any).setRunnerState(state), samples.undone);
  await expect(rows).toHaveCount(24);
  await expect(page.locator('[data-message-anchor="history-24"]')).toHaveCount(0);
  await page.evaluate(state => (window as any).setRunnerState({ ...state, messages: [] }), samples.undone);
  await expect(rows).toHaveCount(0);
});

test('verification reports remain claims in narrow and wide cards', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('workspace_lang', 'zh'));
  await page.route('**/api/**', route => route.abort());
  await page.route('**/verification-fixture', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <!doctype html><html data-color-scheme="light"><meta charset="utf-8"><body><main id="sample"></main><script type="module">
    import RefreshRuntime from '/@react-refresh'; RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');
    const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {LanguageProvider,useLanguage}=await import('/src/components/LanguageContext.tsx');
    const {VerificationReportCardView}=await import('/src/components/VerificationReportCardView.tsx');
    const report={title:'项目检查报告',source:'model_report',conclusion:'passed',steps:[{id:'check',name:'构建和测试',status:'passed'}],changedFiles:['src/fixture.ts']};
    function Fixture(){const {t}=useLanguage();return React.createElement(VerificationReportCardView,{report,t,onOpenChangedFile:path=>{window.opened=path}});}
    createRoot(document.getElementById('sample')).render(React.createElement(LanguageProvider,null,React.createElement(Fixture)));
    </script></body></html>` }));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://localhost:3000'}/verification-fixture`);
  await expect(page.getByTestId('verification-report-card')).toContainText('报告称通过');
  await expect(page.getByTestId('verification-report-card')).toHaveAttribute('data-evidence-source', 'model_report');
  for (const width of [360, 760]) {
    await page.setViewportSize({ width, height: 500 });
    await expect(page.getByTestId('verification-report-card')).toContainText('不等于已执行验证');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`verification-report-${width}.png`) });
    await page.getByRole('button', { name: '查看变更', exact: true }).click();
    expect(await page.evaluate(() => (window as any).opened)).toBe('src/fixture.ts');
  }
});

// All active component fixtures read the same audited 2.4.0 release. A missing
// reference is a test failure, not a reason to skip the new presentation.
for (const scale of [1, 2]) for (const theme of ['light', 'dark']) test(`task reading tabs match runnable 2.4.0 SegmentedControl: ${theme} ${scale}x`, async ({ browser }, info) => {
  const root = G2_LIVE_DIST_ROOT;
  const script = G2_LIVE_DIST_MANIFEST.artifacts.script.path;
  const stylesheet = G2_LIVE_DIST_MANIFEST.artifacts.stylesheet.path;
  const index = readFileSync(resolve(root!, 'index.html'), 'utf8');
  expect(index).toContain(script);
  expect(index).toContain(stylesheet);
  const js = readFileSync(resolve(root!, script), 'utf8');
  expect(js).toContain('Ur=pt(B8e,[["__scopeId","data-v-d1055351"]])');
  expect(js.match(/Tb\.mount\("#app"\);/gu)).toHaveLength(1);
  const options = [{ value: 'overview', label: '总览' }, { value: 'direction', label: '走向' }, { value: 'diagnosis', label: '诊断' }];
  const context = await browser.newContext({ deviceScaleFactor: scale, viewport: { width: 760, height: 700 } });
  const page = await context.newPage();
  const reference = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  reference.on('pageerror', error => errors.push(error.message));
  await reference.addInitScript(theme => localStorage.setItem('kimi-web.color-scheme', theme), theme);
  await reference.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://kimi-240-reference.test') return route.abort();
    const path = url.pathname.slice(1);
    if (!path) return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-color-scheme="${theme}"><meta charset="utf-8"><link rel="stylesheet" href="/${stylesheet}"><body><main id="sample"></main><script type="module">
      import { fixtureSegmented, fixtureCreateApp, fixtureNode, fixtureRef } from '/${script}';
      const state=fixtureRef({modelValue:'overview',size:'sm',disabled:false});
      window.setSegmentState=patch=>{state.value={...state.value,...patch}};
      fixtureCreateApp({setup(){return ()=>fixtureNode(fixtureSegmented,{...state.value,options:${JSON.stringify(options)},'onUpdate:modelValue':value=>{state.value={...state.value,modelValue:value}}})}}).mount('#sample');
      </script></body></html>` });
    if (path === script) return route.fulfill({ contentType: 'text/javascript', body: js.replace('Tb.mount("#app");', '')
      + '\nexport {Ur as fixtureSegmented,Jk as fixtureCreateApp,j as fixtureNode,q as fixtureRef};' });
    if (!path.startsWith('assets/')) return route.abort();
    const mime: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
    return route.fulfill({ body: readFileSync(resolve(root!, path)), contentType: mime[extname(path)] ?? 'application/octet-stream' });
  });
  await page.route('**/segmented-fixture', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-color-scheme="${theme}"><meta charset="utf-8"><body><main id="sample"></main><script type="module">
    import RefreshRuntime from '/@react-refresh'; RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');
    const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {SegmentedControl}=await import('/src/components/ui/SegmentedControl.tsx');
    function Fixture(){const [state,setState]=React.useState({modelValue:'overview',size:'sm',disabled:false});
      window.setSegmentState=patch=>setState(prev=>({...prev,...patch}));
      return React.createElement(SegmentedControl,{value:state.modelValue,size:state.size,disabled:state.disabled,ariaLabel:'阅读方式',
        options:${JSON.stringify(options.map(option => ({ id: option.value, label: option.label })))},onChange:value=>setState(prev=>({...prev,modelValue:value}))});}
    createRoot(document.getElementById('sample')).render(React.createElement(Fixture));</script></body></html>` }));
  const styles = (p: Page) => p.locator('.ui-seg').evaluate(root => [root, ...root.querySelectorAll('button')].map(el => {
    const css = getComputedStyle(el);
    return Object.fromEntries(['height', 'width', 'padding', 'gap', 'border', 'borderRadius', 'color', 'backgroundColor', 'boxShadow', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'opacity', 'cursor', 'transition'].map(key => [key, css[key as keyof CSSStyleDeclaration]]));
  }));
  try {
    await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/segmented-fixture`);
    await reference.goto('http://kimi-240-reference.test/');
    for (const p of [page, reference]) {
      await expect(p.getByRole('tab', { name: '总览', exact: true })).toBeVisible();
      await p.evaluate(() => document.fonts.ready);
      await p.mouse.move(400, 400);
      await expect(p.locator('.ui-seg__indicator')).toHaveCount(0);
    }
    for (const size of ['xs', 'sm', 'md']) {
      for (const disabled of [false, true]) {
        for (const p of [page, reference]) await p.evaluate(patch => (window as any).setSegmentState(patch), { size, disabled, modelValue: 'direction' });
        await expect(async () => expect(await styles(page)).toEqual(await styles(reference))).toPass({ timeout: 5000 });
        await expect(page.getByRole('tab', { name: '走向', exact: true })).toHaveAttribute('aria-selected', 'true');
        if (disabled) for (const p of [page, reference]) await expect(p.getByRole('tab', { name: '诊断', exact: true })).toBeDisabled();
      }
    }
    const tab = await page.getByRole('tab', { name: '走向', exact: true }).elementHandle();
    for (const p of [page, reference]) {
      await p.evaluate(() => (window as any).setSegmentState({ disabled: false }));
      await p.getByRole('tab', { name: '总览', exact: true }).click();
      await expect(p.getByRole('tab', { name: '总览', exact: true })).toHaveAttribute('aria-selected', 'true');
      await p.getByRole('tab', { name: '走向', exact: true }).focus();
      await p.keyboard.press('Enter');
      await expect(p.getByRole('tab', { name: '走向', exact: true })).toHaveAttribute('aria-selected', 'true');
    }
    for (const width of [360, 760, 360]) await page.setViewportSize({ width, height: 700 });
    expect(await page.getByRole('tab', { name: '走向', exact: true }).evaluate((el, original) => el === original, tab)).toBe(true);
    await expect(page.getByRole('tab', { name: '走向', exact: true })).toBeFocused();
    await page.locator('#sample').screenshot({ path: info.outputPath(`tabs-${theme}-${scale}x.png`) });
    for (const colorScheme of ['light', 'dark'] as const) {
      for (const p of [page, reference]) {
        await p.emulateMedia({ colorScheme });
        await p.evaluate(() => { document.documentElement.dataset.colorScheme = 'system'; });
        await p.mouse.move(300, 400);
      }
      await expect(async () => expect(await styles(page)).toEqual(await styles(reference))).toPass({ timeout: 5000 });
      const tokens = (p: Page) => p.locator('html').evaluate(el => ['--color-text', '--color-text-muted', '--color-text-faint'].map(name => getComputedStyle(el).getPropertyValue(name).replace(/\s+/gu, '').replace(/0\./gu, '.')));
      expect(await tokens(page)).toEqual(await tokens(reference));
    }
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

async function openRecordIndex(page: Page) {
  await page.getByRole('tab', { name: '复盘', exact: true }).click();
  // Reopening the view can restore its retained source and unsaved comment.
  if (await page.getByRole('region', { name: '来源证据', exact: true }).isVisible()) return;
  const toggle = page.getByRole('button', { name: '执行索引与计量（独立读取范围）', exact: true });
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
}

async function openRecordItems(page: Page) {
  const toggle = page.getByRole('button', { name: '过程记录与回用', exact: true });
  // Collections still use the original standalone item reader.
  if (await toggle.isVisible() && await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
}

for (const width of [360, 760]) test(`full task evolution collection preserves the same reader and selected-only reuse ${width}`, async ({ page }, info) => {
  const doc = structuredClone(taskNotesFixture.document);
  const correction = { ...structuredClone(doc.entries[0]), id: 'saved-correction', origin: 'manual',
    task_context: { text: '只是源码通过，不能当作安装通过', basis: 'manual', sources: [] },
    evolution_target: { node_id: 'branch', report_revision: 2 } };
  doc.entries.push(correction);
  const statement = { text: '用户追加兼容要求，安装仍待验证', basis: 'inference', sources: [{ key: { kind: 'entry', run_id: doc.run_id, document_id: doc.id, entry_id: correction.id }, excerpt: correction.task_context.text }] };
  const report = { summary: statement, instruction: null, choice: statement, result: null, status: 'awaiting', evidence_refs: [], remaining_questions: [statement], return_to_node_id: null, created_revision: 2 };
  doc.evolution = { summaries: [], mainline: ['goal'], nodes: [
    { id: 'goal', kind: 'goal', title: '交付可读任务走向', origin_node_id: null, reports: [{ ...report, status: 'running' }] },
    { id: 'branch', kind: 'branch', title: '兼容性排查', origin_node_id: 'goal', reports: [report] },
  ] };
  const collection = { id: 'saved-whole', type: 'task-note', title: '完整历程', room: '', created_at: '2026-09-27T03:00:00Z', content: { kind: 'task_note_snapshot', document: doc } };
  const requests: any[] = [], reads: any[] = [];
  await page.route('**/api/yunbao/artifact/collect-task-notes', async route => {
    requests.push(route.request().postDataJSON());
    await route.fulfill(requests.length === 1 ? { status: 503, json: { detail: '暂时无法确认' } } : { json: { artifact: collection } });
  });
  await page.addInitScript(document => { (window as any).recordServerDocument = document; }, doc);
  await page.setViewportSize({ width, height: 900 });
  await local(page, 'task-notes', width === 360 ? 'dark' : 'light', 'zh');
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await page.getByRole('button', { name: '收藏完整历程', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: '收藏完整历程', exact: true });
  await expect(confirmation).toContainText('不自动');
  await confirmation.getByRole('button', { name: '收藏到博物馆', exact: true }).click();
  await expect(confirmation.getByRole('alert')).toContainText('收藏未确认');
  await confirmation.getByRole('button', { name: '收藏到博物馆', exact: true }).click();
  await expect(confirmation).toContainText('已收藏到博物馆');
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[0]).toMatchObject({ kind: 'snapshot', run_id: doc.run_id, document_id: doc.id, revision: doc.revision });
  expect(requests[0]).not.toHaveProperty('document');
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.method !== 'GET'))).toEqual([]);
  // Original task is no longer available; only the fixed Museum content is read.
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/yunbao/artifact/task-notes/saved-whole') return route.fulfill({ json: { artifact: collection } });
    if (path === '/api/yunbao/artifact/task-notes/saved-whole/source') {
      const key = route.request().postDataJSON(); reads.push(key);
      return route.fulfill({ json: { key, text: correction.task_context.text, data: { entry: correction, source_location: 'artifact' }, limitations: [] } });
    }
    throw new Error(`Unexpected snapshot request ${path}`);
  });
  await page.route('**/museum-evolution-fixture', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-color-scheme="${width === 360 ? 'dark' : 'light'}"><meta charset="utf-8"><body><div id="sample"></div><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {TaskNoteCollectionPanel}=await import('/src/components/TaskNoteCollectionPanel.tsx');const {Dialog}=await import('/src/components/ui/Dialog.tsx');
    createRoot(document.getElementById('sample')).render(React.createElement(Dialog,{title:'完整历程',onClose:()=>{}},React.createElement(TaskNoteCollectionPanel,{artifactId:'saved-whole',onChooseTarget:material=>window.selectedMaterial=material})));
  </script></body></html>` }));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/museum-evolution-fixture`);
  const views = page.getByRole('tablist', {name: '收藏历程视图'});
  await expect(views.getByRole('tab', { name: '概况', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: '手动更新', exact: true })).toHaveCount(0);
  await views.getByRole('tab', { name: '脉络', exact: true }).click();
  const branch = page.locator('[data-evolution-node="branch"]');
  await branch.click();
  await expect(branch).toHaveAttribute('data-status', 'awaiting');
  await expect(page.getByRole('button', { name: '更正这段理解', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '去复盘处理', exact: true }).click();
  const review = page.getByRole('region', { name: '任务复盘' });
  // The approved guided review keeps process evidence behind its disclosure.
  await review.locator('.task-review-basis > summary').click();
  await expect(review.locator('.task-evolution-corrections')).toContainText('只是源码通过');
  await page.locator('.task-evolution-statement > details > summary').first().click();
  const sourceButton = page.getByRole('button', { name: '打开原来源', exact: true }).first();
  await sourceButton.click();
  await expect(page.getByRole('region', { name: '来源证据' })).toContainText('只是源码通过');
  expect(reads).toEqual([{ kind: 'artifact', artifact_id: 'saved-whole', content_id: 'saved-correction' }]);
  await page.getByRole('button', { name: '返回收藏', exact: true }).click();
  await expect(sourceButton).toBeFocused();
  await page.getByRole('button', { name: '查看脉络位置', exact: true }).click();
  await expect(branch).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '引用本段内容', exact: true }).click();
  const reused = await page.evaluate(() => (window as any).selectedMaterial);
  expect(reused).toMatchObject({ kind: 'experience', experience: { context: { kind: 'collection', artifact_id: 'saved-whole' } } });
  expect(reused.experience.text).toContain('不是完整走向快照');
  expect(reused.experience.text).toContain('只是源码通过');
  expect(reused).not.toHaveProperty('document');
  expect(await page.getByRole('dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.getByRole('dialog').screenshot({ path: info.outputPath(`museum-evolution-${width}.png`) });
});

for (const width of [360, 760]) test(`task record memory host isolates correction failures and late results ${width}`, async ({ page }, info) => {
  const errors: string[] = [];
  const requests: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => requests.push(request.url()));
  await page.route('**/api/**', route => route.abort());
  const statement = (text: string) => ({ text, basis: 'source', sources: [{
    key: { kind: 'message', run_id: 'external-task', message_id: 'instruction' }, excerpt: '用户要求保留主线',
  }] });
  const report = { summary: statement('兼容性排查仍待安装核验'), status: 'awaiting', evidence_refs: [],
    remaining_questions: [statement('安装验证仍缺')], return_to_node_id: null, created_revision: 2 };
  const record = { ...taskNotesFixture.document, id: 'external-record', run_id: 'external-task', evolution: {
    summaries: [{ statement: statement('主线源码已修，支线仍待核验'), created_revision: 2,
      source_range: { captured_at: '2026-09-21T00:00:00Z', coverage: 'partial', limitations: ['早期对话未保留'], first_message_id: 'start', last_message_id: 'end' } }],
    mainline: ['goal'], nodes: [
      { id: 'goal', kind: 'goal', title: '交付可读走向', origin_node_id: null, reports: [report] },
      { id: 'branch', kind: 'branch', title: '兼容性排查', origin_node_id: 'goal', reports: [report] },
    ],
  } };
  // Test-only host supplies an authorized in-memory snapshot and narrow callbacks.
  // No TaskNotesDetail, useTaskNotes, App, Store, network or model adapter is loaded.
  await page.route('**/task-record-memory-host', route => route.fulfill({ contentType: 'text/html', body: `
    <!doctype html><html data-color-scheme="${width === 360 ? 'dark' : 'light'}"><meta charset="utf-8"><body>
    <main id="sample" style="max-width:560px;margin:auto;padding:12px"></main><script type="module">
    import RefreshRuntime from '/@react-refresh'; RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>type=>type; window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css'); const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {TaskNoteEvolutionReader}=await import('/src/components/TaskNoteEvolutionReader.tsx');
    const {SegmentedControl}=await import('/src/components/ui/SegmentedControl.tsx');
    const initial=${JSON.stringify(record)};
    window.correctionCalls=[]; window.sourceCalls=[]; window.correctionMode='reject';
    function Host(){
      const [record,setRecord]=React.useState(initial),[view,setView]=React.useState('overview'),
        [selected,onSelect]=React.useState(null),[enabled,setEnabled]=React.useState(false),[source,setSource]=React.useState(null);
      window.setHostCapabilities=setEnabled; window.setHostRecord=setRecord;
      const correct=(target,text)=>{
        window.correctionCalls.push({recordId:record.id,target,text});
        if(window.correctionMode==='reject') return Promise.reject(new Error('宿主暂不可用'));
        if(window.correctionMode==='conflict') return Promise.resolve(false);
        return new Promise(resolve=>{window.finishCorrection=resolve});
      };
      return React.createElement(React.Fragment,null,
        React.createElement('input',{'aria-label':'宿主主对话草稿',defaultValue:'主对话继续可用'}),
        React.createElement(SegmentedControl,{value:view,onChange:setView,ariaLabel:'任务记录读法',options:[{id:'overview',label:'总览'},{id:'direction',label:'走向'},{id:'diagnosis',label:'诊断'}]}),
        source?React.createElement('p',{role:'status'},'原来源已失效，保留摘录：'+source.excerpt):null,
        React.createElement(TaskNoteEvolutionReader,{document:record,view,selectedNodeId:selected,onSelect,onViewChange:setView,
          renderText:text=>React.createElement('p',{'data-host-text':true},text),
          onCorrect:enabled?correct:undefined,
          onSource:enabled?(source)=>{window.sourceCalls.push(source.key);setSource(source)}:undefined}));
    }
    createRoot(document.getElementById('sample')).render(React.createElement(Host));
    </script></body></html>` }));
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/task-record-memory-host`);
  await expect(page.getByRole('region', { name: '任务概况' })).toContainText('主线源码已修，支线仍待核验');
  await expect(page.getByRole('region', { name: '任务概况' })).toContainText('早期对话未保留');
  // Overview also retains a collapsed "关注支线" copy. Select the visible
  // mainline entry, not both DOM representations of the same node.
  await page.getByRole('region', { name: '主线概览', exact: true }).locator('[data-evolution-node="branch"]').click();
  await page.getByRole('button', { name: '去复盘处理', exact: true }).click();
  await expect(page.getByRole('button', { name: /^更正这段记录/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '引用本段内容', exact: true })).toHaveCount(0);
  await page.locator('.task-review-basis > summary').click();
  await page.locator('.task-evolution-statement > details > summary').first().click();
  await expect(page.getByText('用户要求保留主线', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '打开原来源', exact: true })).toHaveCount(0);
  await page.evaluate(() => (window as any).setHostCapabilities(true));
  await page.getByRole('button', { name: '打开原来源', exact: true }).first().click();
  await expect(page.getByRole('status')).toContainText('原来源已失效，保留摘录：用户要求保留主线');
  expect(await page.evaluate(() => (window as any).sourceCalls)).toEqual([{kind:'message',run_id:'external-task',message_id:'instruction'}]);
  await page.getByRole('button', { name: /^更正这段记录/ }).click();
  const draft = page.getByRole('textbox', { name: '这段理解哪里不对？', exact: true });
  const save = page.getByRole('button', { name: '保存更正', exact: true });
  await draft.fill('这是用户追加要求，安装验证仍缺');
  await save.click();
  await expect(page.getByRole('alert')).toContainText('更正未确认保存');
  await expect(draft).toHaveValue('这是用户追加要求，安装验证仍缺');
  await page.getByRole('textbox', { name: '宿主主对话草稿' }).fill('失败不阻塞主对话');
  await page.getByRole('tab', { name: '走向', exact: true }).click();
  await expect(draft).toHaveValue('这是用户追加要求，安装验证仍缺');
  await page.evaluate(() => { (window as any).correctionMode = 'conflict'; });
  await save.click();
  await expect(page.getByRole('alert')).toContainText('更正未确认保存');
  await expect(draft).toHaveValue('这是用户追加要求，安装验证仍缺');
  await page.evaluate(() => { (window as any).correctionMode = 'delayed'; });
  // Same-frame submit must not duplicate a pending callback, even without a host busy flag.
  await page.locator('.task-evolution-correction-form').evaluate(form => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await expect.poll(() => page.evaluate(() => (window as any).correctionCalls.length)).toBe(3);
  await expect(save).toBeDisabled();
  await page.evaluate(record => (window as any).setHostRecord({ ...record, id: 'other-record', run_id: 'other-task' }), record);
  await page.locator('.task-review-basis > summary').click();
  await page.getByRole('button', { name: '更正这段理解', exact: true }).click();
  await draft.fill('第二个任务的独立更正');
  await page.evaluate(() => (window as any).finishCorrection(true));
  await expect(draft).toHaveValue('第二个任务的独立更正');
  await expect(save).toBeEnabled();
  await page.evaluate(() => { (window as any).correctionMode = 'delayed'; });
  await save.click();
  await page.evaluate(() => (window as any).finishCorrection(true));
  await expect(draft).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: '宿主主对话草稿' })).toHaveValue('失败不阻塞主对话');
  expect(await page.evaluate(() => (window as any).correctionCalls)).toEqual([
    ...Array.from({length:3}, () => ({recordId:'external-record',target:{node_id:'branch',report_revision:2},text:'这是用户追加要求，安装验证仍缺'})),
    {recordId:'other-record',target:{node_id:'branch',report_revision:2},text:'第二个任务的独立更正'},
  ]);
  expect(requests.filter(url => /\/api\/|\/src\/(?:App\.|stores\/|hooks\/useTaskNotes|lib\/taskNotesApi)/.test(url))).toEqual([]);
  expect(errors).toEqual([]);
  expect(await page.locator('#sample').evaluate(node => node.scrollWidth > node.clientWidth + 1)).toBe(false);
  await page.screenshot({ path: info.outputPath(`task-record-memory-host-${width}.png`) });
});

for (const width of [360, 760]) test(`task evolution reader preserves selection and exact-source actions ${width}`, async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: width === 360 ? 'reduce' : 'no-preference' });
  const collections: any[] = [];
  await page.route('**/api/yunbao/artifact/collect-task-notes', async route => {
    collections.push(route.request().postDataJSON());
    await route.fulfill({ json: { artifact: { id: 'saved-branch' } } });
  });
  const statement = (text: string) => ({ text, basis: 'source', sources: [{ key: { kind: 'message', run_id: 'run-a', message_id: 'instruction' }, excerpt: '用户要求保留主线' }] });
  const report = { summary: statement('为核对兼容性临时展开'), instruction: statement('用户要求先保留主线'), choice: statement('助手选择先排查兼容性'), result: statement('源码修复，安装未验'), status: 'awaiting', evidence_refs: [], remaining_questions: [statement('安装验证仍缺')], return_to_node_id: 'delivery', created_revision: 2 };
  const document = { ...taskNotesFixture.document, evolution: { summaries: [{ statement: statement('主线已完成源码，兼容支线仍待安装核验'), source_range: { captured_at: '2026-09-21T00:00:00Z', coverage: 'partial', limitations: ['早期对话未保留'], first_message_id: 'start', last_message_id: 'end' }, created_revision: 2 }], mainline: ['goal', 'delivery'], nodes: [
    { id: 'goal', kind: 'goal', title: '交付可读任务走向', origin_node_id: null, reports: [{ ...report, status: 'running', return_to_node_id: null }] },
    { id: 'compat', kind: 'branch', title: '兼容性排查', origin_node_id: 'goal', reports: [report] },
    { id: 'delivery', kind: 'stage', title: '回到主线交付', origin_node_id: null, reports: [{ ...report, status: 'running', return_to_node_id: null }] },
  ] } };
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(document => { (window as any).recordServerDocument = document; (window as any).recordLocateResult = true; (window as any).recordReuseActions = true; }, document);
  await local(page, 'task-notes', width === 360 ? 'dark' : 'light', 'zh');
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await expect(page.getByRole('tab', { name: '概况', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('region', { name: '任务概况' })).toContainText('主线已完成源码，兼容支线仍待安装核验');
  // A person should reach the story before administrative controls, not scroll
  // past a metadata/feature wall just to discover the current mainline.
  const overview = await page.getByRole('region', { name: '任务概况' }).boundingBox();
  const viewport = await page.locator('.task-record-view-body:visible').boundingBox();
  expect(overview!.y - viewport!.y).toBeLessThan(100);
  await expect(page.getByRole('button', { name: '更新记录', exact: true })).toBeInViewport();
  await page.locator('.task-record-detail').screenshot({ path: info.outputPath(`task-overview-${width}.png`) });
  await expect(page.getByRole('textbox', { name: '整理起始消息 ID' })).toBeHidden();
  await page.getByRole('tab', { name: '脉络', exact: true }).click();
  const branch = page.locator('[data-evolution-node="compat"]');
  await branch.focus(); await page.keyboard.press('Enter');
  await expect(branch).toHaveAttribute('aria-pressed', 'true');
  if (width === 360) {
    expect(await branch.evaluate(el => parseFloat(getComputedStyle(el).transitionDuration))).toBeLessThanOrEqual(0.01);
  }
  expect(await page.evaluate(() => (window as any).recordLocateCalls ?? [])).toEqual([]);
  const node = await branch.elementHandle();
  await page.evaluate(() => (window as any).refreshTaskRecordFixture());
  expect(await branch.evaluate((element, original) => element === original, node)).toBe(true);
  await page.getByRole('button', { name: '去复盘处理', exact: true }).click();
  await expect(page.getByRole('region', { name: '任务复盘' })).toContainText('安装验证仍缺');
  await page.locator('.task-review-brief').screenshot({ path: info.outputPath(`task-review-focus-${width}.png`) });
  await page.locator('.task-review-basis > summary').click();
  await page.locator('.task-evolution-statement > details > summary').first().click();
  await page.getByRole('button', { name: '打开原来源', exact: true }).first().click();
  expect(await page.evaluate(() => (window as any).recordLocateCalls)).toEqual([{ key: { kind: 'message', run_id: 'run-a', message_id: 'instruction' }, excerpt: '用户要求保留主线' }]);
  await page.getByRole('button', { name: '查看脉络位置', exact: true }).click();
  await expect(branch).toHaveAttribute('aria-pressed', 'true');
  await expect(branch).toBeFocused();
  await page.getByRole('button', { name: '刷新已保存记录', exact: true }).click();
  await expect(branch).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => (window as any).recordRequests.filter((item: any) => item.method !== 'GET'))).toEqual([]);
  expect(await page.evaluate(() => (window as any).recordRequests.filter((item: any) => item.url.includes('/diagnostics')))).toEqual([]);
  const overflow = await page.locator('.task-record-view-body:visible').evaluate(element => element.scrollWidth > element.clientWidth + 1);
  expect(overflow).toBe(false);
  await page.locator('.task-record-detail').screenshot({ path: info.outputPath(`task-evolution-${width}.png`) });
  await page.getByRole('button', { name: '添加观察', exact: true }).click();
  await page.getByRole('textbox', { name: /人工观察/ }).fill('先补安装验证，不重新开发');
  await page.getByRole('tab', { name: '概况', exact: true }).click();
  await expect(page.getByRole('textbox', { name: /人工观察/ })).toHaveValue('先补安装验证，不重新开发');
  // A correction belongs to the selected interpretation, not an extra task or model run.
  await page.getByRole('tab', { name: '脉络', exact: true }).click();
  await page.locator('.task-review-basis > summary').click();
  await page.getByRole('button', { name: '更正这段理解', exact: true }).click();
  const correction = page.getByRole('textbox', { name: '这段理解哪里不对？', exact: true });
  await correction.fill('这是我追加的要求，不是助手自行扩展');
  await page.getByRole('tab', { name: '复盘', exact: true }).click();
  await page.getByRole('button', { name: /^更正这段记录/ }).click();
  await expect(correction).toHaveValue('这是我追加的要求，不是助手自行扩展');
  await page.evaluate(() => { (window as any).recordSaveError = true; });
  await page.getByRole('button', { name: '保存更正', exact: true }).click();
  await expect(page.getByText('更正未确认保存，文字已保留。请重试。', { exact: true })).toBeVisible();
  await expect(correction).toHaveValue('这是我追加的要求，不是助手自行扩展');
  await page.evaluate(() => { (window as any).recordSaveError = false; });
  await page.getByRole('button', { name: '保存更正', exact: true }).click();
  await page.locator('.task-review-basis > summary').click();
  await expect(page.getByText('用户更正 · 待后续整理回应', { exact: true })).toBeVisible();
  await expect(correction).toBeHidden();
  const writes = await page.evaluate(() => (window as any).recordRequests.filter((item: any) => item.method === 'POST'));
  expect(writes).toHaveLength(2);
  expect(JSON.parse(writes[0].body)).toMatchObject({ evolution_target: { node_id: 'compat', report_revision: 2 }, text: '这是我追加的要求，不是助手自行扩展' });
  expect(writes[1].body).toEqual(writes[0].body);
  expect(writes.some((item: any) => item.url.endsWith('/update'))).toBe(false);
  await page.getByRole('tab', { name: '概况', exact: true }).click();
  await page.getByRole('button', { name: '有 1 处解释待回应 · 查看更正', exact: true }).click();
  await expect(branch).toBeFocused();
  await expect(branch).toContainText('解释待回应');
  await expect(branch.getByText('解释待回应', { exact:true })).toBeVisible();
  const savedNode = await branch.elementHandle();
  await page.evaluate(() => {
    const document = (window as any).recordServerDocument;
    const entry = document.entries.at(-1);
    const branch = document.evolution.nodes.find((item: any) => item.id === 'compat');
    document.revision++;
    branch.reports.push({ ...branch.reports.at(-1), created_revision: document.revision,
      summary: { text: '这是用户追加要求形成的兼容支线', basis: 'inference', sources: [] },
      observation_responses: [{ entry_id: entry.id, response: { text: '已更正支线原因；安装验证仍缺', basis: 'inference', sources: [{ key: { kind: 'entry', run_id: document.run_id, document_id: document.id, entry_id: entry.id }, excerpt: entry.task_context.text }] } }] });
  });
  await page.getByRole('button', { name: '刷新已保存记录', exact: true }).click();
  await expect(page.getByText('已有整理回应，仍需核对', { exact: true })).toBeVisible();
  expect(await branch.evaluate((element, original) => element === original, savedNode)).toBe(true);
  await expect(branch).not.toContainText('解释待回应');
  await expect(branch).toHaveAttribute('data-status', 'awaiting');
  await page.getByText('此前判断 · 1', { exact: true }).click();
  await expect(page.getByText('为核对兼容性临时展开', { exact: true })).toBeVisible();
  await page.getByText('此前判断 · 1', { exact: true }).click();
  await branch.scrollIntoViewIfNeeded();
  expect(await page.locator('.task-record-view-body:visible').evaluate(element => element.scrollWidth > element.clientWidth + 1)).toBe(false);
  await page.locator('.task-record-detail').screenshot({ path: info.outputPath(`task-evolution-correction-${width}.png`) });
  // Continue the same human story: reuse this corrected branch, never the whole graph.
  const writesBeforeReuse = await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.method !== 'GET').length);
  await page.getByRole('button', { name: '引用本段内容', exact: true }).click();
  const preview = page.getByRole('dialog', { name: '任务记录 · 经验' });
  await expect(preview).toContainText('这是用户追加要求形成的兼容支线');
  await expect(preview).toContainText('已更正支线原因；安装验证仍缺');
  await expect(preview).toContainText('不是完整走向快照');
  expect(await preview.locator('.ui-dialog__foot').evaluate(el => {
    const frame = el.getBoundingClientRect();
    return [...el.querySelectorAll('button')].every(button => { const box = button.getBoundingClientRect(); return box.left >= frame.left && box.right <= frame.right; });
  })).toBe(true);
  await preview.screenshot({ path: info.outputPath(`task-evolution-material-${width}.png`) });
  expect(collections).toHaveLength(0);
  await preview.getByRole('button', { name: '收藏到博物馆', exact: true }).click();
  await expect(preview).toContainText('已收藏到博物馆');
  await page.evaluate(() => { (window as any).recordServerDocument = null; });
  await preview.locator('summary').filter({ hasText: /^来源与使用边界$/ }).click();
  await preview.getByRole('button', { name: '核对来源记录', exact: true }).click();
  await expect(preview).toContainText('来源记录已不存在');
  await expect(preview).toContainText('已更正支线原因；安装验证仍缺');
  await preview.getByRole('button', { name: '在侧聊中核查', exact: true }).click();
  const discussed = await page.evaluate(() => (window as any).recordDiscussionMaterials[0]);
  expect(collections).toHaveLength(1);
  expect(collections[0]).toMatchObject({ kind: 'experience', experience: discussed.experience });
  expect(discussed.experience.sources).toContainEqual({ key: { kind: 'message', run_id: 'run-a', message_id: 'instruction' }, excerpt: '用户要求保留主线' });
  await page.getByRole('button', { name: '引用本段内容', exact: true }).click();
  await preview.getByRole('button', { name: '选择其他对话', exact: true }).click();
  const shared = await page.evaluate(() => (window as any).recordSharedMaterials[0]);
  expect(shared.runId).toBe('run-a');
  expect(shared.material.experience.sources).toEqual(discussed.experience.sources);
  await page.getByRole('button', { name: '引用本段内容', exact: true }).click();
  await preview.getByRole('button', { name: '附到当前输入框', exact: true }).click();
  await expect(preview).toBeHidden();
  const transfers = await page.evaluate(async () => {
    const path = '/src/services/composerTransfer.ts';
    return (await import(/* @vite-ignore */ path)).takeComposerTransfers('run-a');
  });
  expect(transfers).toHaveLength(1);
  expect(transfers[0]).toMatchObject({ kind: 'task_note_selection', targetRunId: 'run-a', payload: { experience: { sources: discussed.experience.sources } } });
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.method !== 'GET').length)).toBe(writesBeforeReuse);
});

test('handoff selected material retains edits through failure and cancels stale generation', async ({ page }, info) => {
  test.setTimeout(45_000);
  const material = { kind: 'experience', experience: { selection_id: 'selected', origin: 'user_selection',
    context: { kind: 'live', run_id: 'original', document_id: 'doc', revision: 1 },
    text: '安装仍未验证，不是完成证明', sources: [{ key: { kind: 'message', run_id: 'original', message_id: 'feedback' }, excerpt: '停止失败' }] } };
  const requests: any[] = [];
  let release: (() => void) | undefined;
  await page.route('**/api/yunbao/handoff/summary', async route => {
    const body = route.request().postDataJSON(); requests.push(body);
    if (body.run_id === 'slow') await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ json: { summary: '【任务计划】核验', package: JSON.stringify({ id: body.run_id, created_at: 123,
      source: { run_id: body.run_id }, refs: { task_note_materials: [material] }, chain: {},
      summary: { plan: body.run_id === 'slow' ? '迟到结果' : '仅补安装验证', progress: '未验收' } }) } });
  });
  await page.route('**/handoff-editor-fixture', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-color-scheme="light"><meta charset="utf-8"><body><div id="sample"></div><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {HandoffCard}=await import('/src/components/HandoffCard.tsx');const root=createRoot(document.getElementById('sample'));
    window.confirmed=[];window.fail=true;window.closeCount=0;
    window.openHandoff=(runId,modelId='chosen')=>root.render(React.createElement(HandoffCard,{key:runId,runId,modelId,sourceTitle:'原任务',material:${JSON.stringify(material)},agents:[{id:'agent',name:'云宝'}],currentAgentId:'agent',onClose:()=>{window.closeCount++;root.render(null);},onHandoff:async(payload)=>{window.confirmed.push(JSON.parse(payload));await new Promise(resolve=>window.finish=resolve);if(window.fail)throw Error('创建失败，编辑保留');}}));
    window.openHandoff('first');
  </script></body></html>` }));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/handoff-editor-fixture`);
  const editor = page.getByRole('group', { name: '任务计划', exact: true }).getByRole('textbox');
  await expect(editor).toHaveValue('仅补安装验证');
  expect(requests[0]).toMatchObject({ model_id: 'chosen', task_note_materials: [material] });
  await expect(page.getByRole('button', { name: '原地压缩继续', exact: true })).toHaveCount(0);
  await editor.fill('人工修订\n## 保留正文');
  await editor.press('End');
  await editor.pressSequentially(' ABC');
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue('人工修订\n## 保留正文 ABC');
  await editor.fill('人工修订\n## 保留正文');
  await page.getByRole('group', { name: '进度', exact: true }).getByRole('textbox').fill('');
  const start = page.getByRole('button', { name: '开始交接', exact: true });
  await expect(start).toHaveAttribute('data-button-variant', 'inverted', { timeout: 2000 });
  await start.evaluate(el => { (el as HTMLButtonElement).click(); (el as HTMLButtonElement).click(); });
  await expect(start).toBeDisabled();
  await expect(page.getByRole('button', { name: '关闭任务交接', exact: true })).toBeDisabled({ timeout: 2000 });
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => (window as any).closeCount)).toBe(0);
  expect(await page.evaluate(() => (window as any).confirmed.length)).toBe(1);
  await page.evaluate(() => (window as any).finish());
  await expect(page.getByRole('alert')).toContainText('创建失败');
  await expect(editor).toHaveValue('人工修订\n## 保留正文');
  const sent = await page.evaluate(() => (window as any).confirmed[0]);
  expect(sent).toMatchObject({ id: 'first', refs: { task_note_materials: [material] }, summary: { plan: '人工修订\n## 保留正文', progress: '' } });
  await page.setViewportSize({ width: 390, height: 700 });
  await page.screenshot({ path: info.outputPath('handoff-edited-390.png') });
  const bounds = await page.getByRole('dialog').boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: '返回选材', exact: true }).click();
  await page.evaluate(() => (window as any).openHandoff('slow'));
  await expect.poll(() => requests.length).toBe(2);
  await page.getByRole('button', { name: '返回选材', exact: true }).click();
  await page.evaluate(() => (window as any).openHandoff('next'));
  await expect(editor).toHaveValue('仅补安装验证');
  release!();
  await expect(editor).not.toHaveValue('迟到结果');
  await page.evaluate(() => (window as any).openHandoff('manual', ''));
  await page.getByRole('button', { name: '手动写交接 →', exact: true }).click();
  await editor.fill('手动目标');
  await start.click();
  await page.evaluate(() => (window as any).finish());
  await expect(page.getByRole('alert')).toContainText('创建失败');
  expect(await page.evaluate(() => (window as any).confirmed.at(-1).refs.task_note_materials)).toEqual([material]);
  expect(requests).toHaveLength(3);
});

test('museum relations stay inside fixed selected items without following the live task', async ({ page }, info) => {
  const first = structuredClone(taskNotesFixture.document.entries[0]);
  first.relations = [{ kind: 'supersedes', entry_id: 'old' }, { kind: 'responds_to', entry_id: 'not-selected' }];
  const old = { ...structuredClone(first), id: 'old', title: '收藏时的旧要求', relations: [] };
  const collection = { id: 'saved-relations', type: 'task-note', title: '固定任务记录', room: '', created_at: '2026-09-20T00:00:00Z',
    content: { kind: 'task_note_selection', selection: { selection_id: 'fixed', selected_at: '2026-09-20T00:00:00Z', source: { kind: 'live', run_id: 'gone-run', document_id: 'gone-doc', revision: 1 }, entries: [first, old] } } };
  const reads: any[] = [];
  await page.route('**/api/**', route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path === '/api/yunbao/artifact/task-notes/saved-relations') return route.fulfill({ json: { artifact: collection } });
    if (path === '/api/yunbao/artifact/task-notes/saved-relations/source') {
      const key = request.postDataJSON(); reads.push(key);
      expect(key).toEqual({ kind: 'artifact', artifact_id: collection.id, content_id: old.id });
      return route.fulfill({ json: { key, text: '', data: { entry: old, source_location: 'artifact' }, limitations: [] } });
    }
    throw new Error(`Unexpected request: ${request.method()} ${path}`);
  });
  await page.route('**/museum-relations-fixture', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-color-scheme="dark"><meta charset="utf-8"><body><div id="sample"></div><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {TaskNoteCollectionPanel}=await import('/src/components/TaskNoteCollectionPanel.tsx');const {Dialog}=await import('/src/components/ui/Dialog.tsx');
    createRoot(document.getElementById('sample')).render(React.createElement(Dialog,{title:'固定记录',onClose:()=>{}},React.createElement(TaskNoteCollectionPanel,{artifactId:'saved-relations'})));
  </script></body></html>` }));
  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/museum-relations-fixture`);
  await openRecordItems(page);
  const row = page.locator('[data-task-note-entry]').first();
  await row.locator(':scope > details > summary').click();
  const relation = row.locator('details').filter({ has: page.locator('summary').filter({ hasText: /^事项关系/ }) }).last();
  await relation.locator(':scope > summary').click();
  await expect(relation).toContainText('本事项 → 替代 →');
  await expect(relation).toContainText('收藏时的旧要求');
  await expect(relation).toContainText('当前阅读范围未包含此事项 · not-selected');
  await expect(relation.getByRole('button', { name: '查看关联事项' })).toHaveCount(1);
  expect(reads).toEqual([]);
  const trigger = relation.getByRole('button', { name: '查看关联事项' });
  await trigger.click();
  await expect(page.getByRole('region', { name: '来源证据' })).toContainText('收藏时的旧要求');
  await expect(page.getByRole('region', { name: '来源证据' })).toContainText('博物馆 · 固定选材');
  await page.getByRole('button', { name: '返回收藏', exact: true }).click();
  await expect(trigger).toBeFocused();
  await expect(relation).toHaveAttribute('open');
  await trigger.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('fixed-relations-dark.png') });
  expect(reads).toHaveLength(1);
  expect(await relation.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('museum source drilldown preserves the shared reader and reports missing evidence', async ({ page }, info) => {
  test.setTimeout(45_000);
  const source = { key: { kind: 'message', run_id: 'original-run', message_id: 'original-message' }, excerpt: '保存时的摘录' };
  const collection = { id: 'saved-source', type: 'task-note', title: '固定经验', room: '', created_at: '2026-09-15T00:00:00Z',
    content: { kind: 'experience', experience: { selection_id: 'selected', context: { kind: 'live', run_id: 'original-run', document_id: 'original-doc', revision: 1 },
      origin: 'user_selection', text: '固定经验，尚缺安装验证。', sources: [source] } } };
  const reads: any[] = [];
  let missing = false;
  await page.route('**/api/**', route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path === '/api/yunbao/artifact/task-notes/saved-source') return route.fulfill({ json: { artifact: collection } });
    if (path === '/api/yunbao/artifact/task-notes/other-source') return route.fulfill({ json: { artifact: { ...collection, id: 'other-source' } } });
    if (path === '/api/yunbao/artifact/task-notes/saved-source/source') {
      reads.push(request.postDataJSON());
      return missing ? route.fulfill({ status: 404, json: { detail: { code: 'SOURCE_NOT_FOUND', message: '原来源已不可定位' } } })
        : route.fulfill({ json: { key: source.key, text: '完整保留的原始反馈', data: {}, limitations: ['未保留完整工具日志'] } });
    }
    throw new Error(`Unexpected request: ${request.method()} ${path}`);
  });
  await page.route('**/museum-source-fixture', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-color-scheme="light"><meta charset="utf-8"><body><div id="sample"></div><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {TaskNoteCollectionPanel}=await import('/src/components/TaskNoteCollectionPanel.tsx');const {Dialog}=await import('/src/components/ui/Dialog.tsx');
    const root=createRoot(document.getElementById('sample'));
    window.selectCollection=id=>root.render(React.createElement(Dialog,{title:'固定经验',onClose:()=>{}},React.createElement(TaskNoteCollectionPanel,{artifactId:id})));
    window.selectCollection('saved-source');
  </script></body></html>` }));
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/museum-source-fixture`);
  const reader = page.locator('[data-surface-contract="task-records-panel"]');
  await expect(reader).toContainText('固定经验，尚缺安装验证');
  const original = await reader.elementHandle();
  expect(reads).toEqual([]);
  await reader.locator('summary').filter({ hasText: /^来源与记录信息$/ }).click();
  await expect(reader.getByRole('button', { name: '定位消息', exact: true })).toBeVisible();
  await reader.getByRole('button', { name: '定位消息', exact: true }).click();
  const detail = page.locator('.task-record-source-detail');
  await expect(detail).toContainText('完整保留的原始反馈');
  await expect(detail.getByRole('heading', { name: '来源证据' })).toBeFocused();
  await expect(reader).not.toBeVisible();
  expect(reads).toEqual([source.key]);
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await detail.getByRole('button', { name: '返回收藏', exact: true }).click();
  await expect(reader.getByRole('button', { name: '定位消息', exact: true })).toBeFocused();
  expect(await original!.evaluate(el => el === document.querySelector('[data-surface-contract="task-records-panel"]'))).toBe(true);
  missing = true;
  await reader.getByRole('button', { name: '定位消息', exact: true }).click();
  await expect(detail.getByRole('alert')).toContainText('原来源已不可定位');
  await expect(detail).toContainText('保存时的摘录');
  await expect(detail).not.toContainText('完整保留的原始反馈');
  await page.screenshot({ path: info.outputPath('museum-source-missing.png') });
  await page.evaluate(() => (window as any).selectCollection('other-source'));
  await expect(reader).toBeVisible();
  await expect(detail).toHaveCount(0);
  await page.evaluate(() => (window as any).selectCollection('saved-source'));
  await expect(reader).toBeVisible();
  await expect(detail).toHaveCount(0);
  expect(reads).toEqual([source.key, source.key]);
  await reader.locator('summary').filter({ hasText: /^来源与记录信息$/ }).click();
  await reader.getByRole('button', { name: '定位消息', exact: true }).click();
  await expect(detail.getByRole('alert')).toContainText('原来源已不可定位');
  await detail.getByRole('button', { name: '返回收藏', exact: true }).click();
  await expect(reader).toContainText('固定经验，尚缺安装验证');
  expect(reads).toEqual([source.key, source.key, source.key]);
});

for (const [width, theme] of [[1040, 'light'], [390, 'dark']] as const) test(`task record fixed fragment prioritizes readable cards and preserves reuse ${width}`, async ({ page }, info) => {
  const text = '## 核对追加材料的数据口径\n\n（来源记录）\n追加访谈与原资料口径不同，需要先确认可比范围。\n\n整理时状态：待核验／决定（不是实时执行状态）\n\n分出自：改为面向负责人的两页简报\n回归：简报初稿已整理，等待确认\n回归、延期或回应不等于已解决。\n\n### 当时的用户指示\n（来源记录）\n新增材料仅作补充，未经核实的数字不要合并。\n\n### 助手选择与行动\n（来源记录）\n在初稿中保留差异说明，暂不据此给出量化排名。\n\n### 结果与验证范围\n本段解释未记录此项，不代表原对话缺失。\n\n### 仍待核对\n第三个方案的统计周期仍需确认。\n\n### 选材范围与时点\n仅含本段当前解释，不是完整走向快照。';
  const experience = { selection_id: 'fixed-fragment', text, sources: [], origin: 'user_selection', context: { kind: 'live', run_id: 'internal-task-id', document_id: 'internal-record-id', revision: 2 } };
  const collection = { id: 'fixed-fragment-collection', type: 'task-note', title: '任务记录 · 经验', room: '主馆', created_at: '2026-10-26T00:00:00Z', content: { kind: 'experience', experience } };
  const method = JSON.parse(readFileSync(new URL('../../../packages/shared-types/fixtures/task-note-experience.json', import.meta.url), 'utf8'));
  const savedMethod = { ...collection, id: 'saved-method', title: method.content.title,
    content: { kind: 'experience', experience: { ...experience, selection_id: 'method', ...method, text: method.content.body } } };
  const requests: string[] = [], errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    requests.push(route.request().method() + ' ' + path);
    if (path === '/api/yunbao/museum') return route.fulfill({ json: { artifacts: [collection, savedMethod].map(item => ({
      id: item.id, type: item.type, title: item.title, room: '', created_at: item.created_at, content_kind: 'experience',
      project: { id: 'writing', name: '调研与交付' },
      experience: item.id === savedMethod.id ? { kind: method.content.kind, when_to_use: method.content.when_to_use } : undefined,
    })), images: [] } });
    if (path === '/api/yunbao/museum/rooms') return route.fulfill({ json: { rooms: [] } });
    if (path === '/api/yunbao/artifact/activity') return route.fulfill({ json: { running: 0, latest_status: null, latest_updated_at: null, latest_message: null } });
    if (path.endsWith('/annotations')) return route.fulfill({ json: { annotations: [] } });
    if (path.endsWith('/task-notes/saved-method')) return route.fulfill({ json: { artifact: savedMethod } });
    if (route.request().url().endsWith('/task-notes/fixed-fragment-collection')) return route.fulfill({ json: { artifact: collection } });
    return route.fulfill({ status: 503, json: { detail: '来源暂不可用' } });
  });
  await page.route('**/fixed-fragment-fixture', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-color-scheme="${theme}"><meta charset="utf-8"><body><div id="sample"></div><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {YunbaoFeaturePanel}=await import('/src/components/YunbaoFeaturePanel.tsx');const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    createRoot(document.getElementById('sample')).render(React.createElement(LanguageProvider,null,React.createElement(YunbaoFeaturePanel,{feature:'museum',onShareMaterial:material=>window.reusedFragment=material,onDiscussMaterial:material=>window.discussedFragment=material})));
  </script></body></html>` }));
  await page.setViewportSize({ width, height: 860 });
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/fixed-fragment-fixture`);
  const trigger = page.locator('[data-museum-artifact-id="fixed-fragment-collection"] .g2-museum-card');
  await expect(trigger).toBeVisible();
  expect(requests.some(request => request.includes('/task-notes/'))).toBe(false);
  await trigger.focus(); await trigger.press('Enter');
  const card = page.getByRole('article', { name: '固定片段阅读' });
  await expect(card.getByRole('heading', { name: '核对追加材料的数据口径', exact: true })).toBeVisible();
  const focus = card.locator('.task-record-excerpt-focus');
  await expect(focus).toContainText('不代表原对话缺失');
  await expect(focus).toContainText('第三个方案的统计周期仍需确认');
  const full = card.locator('.task-record-excerpt-full');
  await expect(full).not.toHaveAttribute('open', '');
  await expect(page.locator('[data-task-record-comment-content]')).not.toBeVisible();
  const provenance = page.locator('.task-record-collection-provenance');
  await expect(provenance).not.toHaveAttribute('open', '');
  expect(requests.filter(request => request.includes('/task-notes/'))).toEqual(['GET /api/yunbao/artifact/task-notes/fixed-fragment-collection']);
  expect(await page.getByRole('dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const boxes = await focus.locator('section').evaluateAll(elements => elements.map(el => {const r=el.getBoundingClientRect();return {x:r.x,y:r.y};}));
  if (width > 600) expect(boxes[0].y).toBe(boxes[1].y);
  else expect(boxes[1].y).toBeGreaterThan(boxes[0].y);
  await page.getByRole('dialog').screenshot({ path: info.outputPath(`fixed-fragment-${width}-${theme}.png`) });
  await full.locator(':scope > summary').focus(); await full.locator(':scope > summary').press('Enter');
  await expect(page.getByRole('heading', { name: '当时的用户指示', exact: true })).toBeVisible();
  await expect(page.locator('[data-task-record-comment-content]')).toContainText('未经核实的数字不要合并');
  await full.locator(':scope > summary').press('Enter');
  await page.getByRole('button', { name: '添加到对话', exact: true }).click();
  expect(await page.evaluate(() => (window as any).reusedFragment.experience.text)).toBe(text);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.press('Enter');
  await page.getByRole('button', { name: '在侧聊中核查', exact: true }).click();
  expect(await page.evaluate(() => (window as any).discussedFragment.experience.text)).toBe(text);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.press('Enter');
  await provenance.locator(':scope > summary').click();
  await expect(provenance).toContainText('internal-record-id');
  await provenance.getByRole('button', { name: '核对来源记录', exact: true }).click();
  await expect(provenance).toContainText('HTTP 503');
  await expect(provenance).toContainText('未判定来源失效');
  await expect(card.getByRole('heading', { name: '核对追加材料的数据口径', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(trigger).toBeFocused();
  const methodTrigger = page.locator('[data-museum-artifact-id="saved-method"] .g2-museum-card');
  await methodTrigger.focus(); await methodTrigger.press('Enter');
  const methodCard = page.locator('.task-record-collection-body .task-experience-card');
  await expect(methodCard.getByRole('heading', { name: method.content.title })).toBeVisible();
  await expect(methodCard.locator('.task-experience-scene')).toContainText(method.content.when_to_use);
  await expect(methodCard.locator('.task-experience-output li')).toHaveCount(4);
  await expect(methodCard.locator('.task-experience-basis')).not.toHaveAttribute('open', '');
  expect(await page.getByRole('dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.getByRole('dialog').screenshot({ path: info.outputPath(`museum-method-${width}-${theme}.png`) });
  await methodCard.getByRole('button', { name: '作为参考带回对话', exact: true }).click();
  expect(await page.evaluate(() => (window as any).reusedFragment.experience.content.body)).toBe(method.content.body);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(methodTrigger).toBeFocused();
  expect(requests.filter(request => !request.startsWith('GET '))).toEqual([]);
  expect(errors).toEqual([]);
});

for (const surface of ['live', 'collection', 'experience']) test(`task record text comments retain exact ${surface} identity and stale quotes`, async ({ page }, info) => {
  let saved: any[] = [], failSave = true, failDelete = true;
  let pendingSave: Promise<void> | null = null;
  const writes: any[] = [], reads: string[] = [];
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname.endsWith('/annotations') && request.method() === 'GET') {
      reads.push(url.search); return route.fulfill({ json: { annotations: saved } });
    }
    if (url.pathname.endsWith('/annotations') && request.method() === 'POST') {
      const body = request.postDataJSON(); writes.push(body);
      if (failSave) return route.fulfill({ status: 503, json: { detail: '保存暂不可用' } });
      if (pendingSave) await pendingSave;
      const annotation = { ...body, id: 'comment-a', workspace: '', status: 'open', created_at: '2026-09-14T00:00:00Z', updated_at: '2026-09-14T00:00:00Z' };
      saved = [annotation]; return route.fulfill({ json: { annotation } });
    }
    if (request.method() === 'DELETE') {
      if (failDelete) return route.fulfill({ status: 503, json: { detail: '删除暂不可用' } });
      saved = []; return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: {} });
  });
  await page.route('**/record-comment-fixture', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-color-scheme="light"><meta charset="utf-8"><body><div id="sample"></div><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {TaskNotesPanel}=await import('/src/components/TaskNotesPanel.tsx');const {Dialog}=await import('/src/components/ui/Dialog.tsx');
    const initial=${JSON.stringify(taskNotesFixture.document)};initial.entries=initial.entries.slice(0,1);initial.entries[0].task_context.text='暂停仍需安装验证';
    function App(){const [doc,setDoc]=React.useState(initial),[active,setActive]=React.useState(true);window.recordActive=setActive;window.changeRecord=()=>setDoc(d=>({...d,revision:d.revision+1,entries:d.entries.map(e=>({...e,updated_revision:e.updated_revision+1,task_context:{...e.task_context,text:'不同内容不能被旧评论强贴，另一处同文：暂停仍需安装验证'}}))}));
      const collection={id:'saved-record',type:'task-note',title:'固定记录',room:'',created_at:'2026-09-14T00:00:00Z',content:${JSON.stringify(surface)}==='experience'?{kind:'experience',experience:{selection_id:'experience-content',context:{kind:'collection',artifact_id:'old-record'},text:doc.entries[0].task_context.text,sources:[],origin:'user_selection'}}:{kind:'task_note_selection',selection:{selection_id:'saved-selection',source:{kind:'live',run_id:doc.run_id,document_id:doc.id,revision:doc.revision},entries:doc.entries,selected_at:'2026-09-14T00:00:00Z'}}};
      const reader=React.createElement(TaskNotesPanel,{document:${JSON.stringify(surface)}==='live'?doc:null,collection:${JSON.stringify(surface)}==='live'?undefined:collection,active,onChooseTarget:material=>window.quotedRecord=material,onDiscussMaterial:material=>window.discussedRecord=material});return ${JSON.stringify(surface)}==='live'?reader:React.createElement(Dialog,{title:'固定收藏',onClose:()=>{}},reader);}
    createRoot(document.getElementById('sample')).render(React.createElement(App));
  </script></body></html>` }));
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/record-comment-fixture`);
  if (surface !== 'experience') await page.locator('[data-task-note-entry] > details > summary').click();
  else await page.locator('.task-record-excerpt-full > summary').click();
  const content = page.locator('[data-task-record-comment-content]').first();
  await expect(content).toBeVisible();
  expect(reads).toEqual([]); // No per-entry eager GET or polling.
  await content.evaluate(el => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let node: Node | null;
    while ((node = walker.nextNode())) if (node.textContent === '暂停仍需安装验证') {
      const range = document.createRange(); range.selectNodeContents(node); const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); break;
    }
  });
  await content.dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: '评论', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '评论所选内容' });
  await editor.getByPlaceholder('添加评论…').fill('仍缺安装证据');
  await editor.getByRole('button', { name: '保存' }).click();
  await expect(editor).toContainText('保存暂不可用');
  await expect(editor.getByPlaceholder('添加评论…')).toHaveValue('仍缺安装证据');
  if (surface === 'experience') {
    await page.locator('.task-record-excerpt-full').evaluate(el => { (el as HTMLDetailsElement).open = false; });
    await expect(editor).not.toBeVisible();
    await page.locator('.task-record-excerpt-full > summary').click();
    await expect(editor.getByPlaceholder('添加评论…')).toHaveValue('仍缺安装证据');
  }
  await page.evaluate(() => (window as any).recordActive(false));
  await expect(editor).not.toBeVisible();
  await page.evaluate(() => (window as any).recordActive(true));
  await expect(editor.getByPlaceholder('添加评论…')).toHaveValue('仍缺安装证据');
  await expect(editor.getByPlaceholder('添加评论…')).toBeFocused();
  await editor.getByPlaceholder('添加评论…').press('Tab');
  await expect(editor.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  expect(await editor.evaluate(el => { const r = el.getBoundingClientRect(); return r.left >= 12 && r.right <= innerWidth - 12; })).toBe(true);
  expect(writes[0]).toMatchObject(surface === 'live' ? { source_type: 'task_note', run_id: taskNotesFixture.document.run_id, document_id: taskNotesFixture.document.id, entry_id: taskNotesFixture.document.entries[0].id } : { source_type: 'artifact', artifact_id: 'saved-record', content_id: surface === 'experience' ? 'experience-content' : taskNotesFixture.document.entries[0].id });
  expect(writes[0]).toMatchObject({ message_id: '', note_path: '', anchor_kind: 'dom-text-v1', quote: '暂停仍需安装验证', comment: '仍缺安装证据' });
  failSave = false;
  let releaseSave!: () => void;
  pendingSave = new Promise(resolve => { releaseSave = resolve; });
  await editor.getByRole('button', { name: '保存' }).click();
  await expect(editor.getByRole('button', { name: '保存' })).toBeDisabled();
  await editor.getByPlaceholder('添加评论…').fill('等待期间增加的观察');
  releaseSave();
  await expect(editor).toContainText('此前提交已保存');
  await expect(editor.getByPlaceholder('添加评论…')).toHaveValue('等待期间增加的观察');
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const card = page.locator('[data-task-record-comments] .g2-saved-annotation');
  await expect(card).toContainText('仍缺安装证据');
  await card.getByRole('button', { name: '定位', exact: true }).click();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('暂停仍需安装验证');
  const original = await content.elementHandle();
  await page.evaluate(() => (window as any).changeRecord());
  await card.getByRole('button', { name: '定位', exact: true }).click();
  await expect(page.locator('[data-task-record-comments]')).toContainText('无法定位');
  await expect(card).toContainText('暂停仍需安装验证');
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('');
  expect(await original!.evaluate(el => el === document.querySelector('[data-task-record-comment-content]'))).toBe(true);
  expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`record-comment-${surface}.png`) });
  await card.getByRole('button', { name: '附到输入', exact: true }).click();
  if (surface === 'live') {
    const preview = page.getByRole('dialog', { name: '任务记录 · 经验' });
    await expect(preview).toContainText('仍缺安装证据');
    await preview.getByRole('button', { name: '选择其他对话' }).click();
  }
  expect(await page.evaluate(() => (window as any).quotedRecord.experience.sources)).toContainEqual({ key: { kind: 'annotation', annotation_id: 'comment-a' }, excerpt: '仍缺安装证据' });
  await card.getByRole('button', { name: '删除评论' }).click();
  await expect(page.locator('[data-task-record-comments]')).toContainText('删除暂不可用');
  await expect(card).toHaveCount(1);
  failDelete = false; await card.getByRole('button', { name: '删除评论' }).click(); await expect(card).toHaveCount(0);
  if (surface !== 'experience') {
    await content.evaluate(el => { const range = document.createRange(); range.selectNodeContents(el); window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range); });
    await content.dispatchEvent('contextmenu');
    await expect(page.getByRole('alert')).toContainText('选段跨过折叠内容');
    await expect(page.getByRole('menuitem', { name: '评论', exact: true })).toHaveCount(0);
  }
  expect(writes).toHaveLength(2);
});

test('task records product sources use the original reader and retain selection draft and focus', async ({ page }, info) => {
  await page.setViewportSize({ width: 460, height: 740 });
  await local(page, 'task-notes', 'light', 'zh');
  const entry = taskNotesFixture.document.entries[0];
  const sources = [
    { key: { kind: 'annotation', annotation_id: 'ann-a' }, data: { source_location: 'annotation', quote: '用户反馈的原文', comment: '安装仍缺证据', status: 'open' }, expected: '安装仍缺证据' },
    { key: { kind: 'entry', run_id: 'run-a', document_id: 'doc-a', entry_id: entry.id }, data: { source_location: 'task_record', entry, revision: 2 }, expected: entry.task_context.text },
    { key: { kind: 'artifact', artifact_id: 'artifact-a', content_id: 'content-a' }, data: { source_location: 'artifact', title: '固定经验', experience: { selection_id: 'content-a', text: '侧聊回答（未经核验）：待安装验证', sources: [], context: { kind: 'collection', artifact_id: 'old' }, origin: 'user_selection' } }, expected: '侧聊回答（未经核验）：待安装验证' },
  ];
  await page.evaluate(sources => {
    const w = window as any;
    w.recordServerDocument.entries[0].task_context.sources = sources.map(source => ({ key: source.key, excerpt: '固定摘录' }));
    w.recordLocateResult = true; // Product sources must not be routed into ChatFeed.
  }, sources);
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordItems(page);
  const row = page.locator('[data-task-note-entry]').first();
  await row.locator(':scope > details > summary').click();
  await row.locator(':scope > label').click();
  await page.getByRole('button', { name: '添加观察', exact: true }).click();
  await page.getByLabel(/^人工观察/).fill('还没有保存的观察');
  const original = await row.elementHandle();
  const statement = row.locator('.task-record-statement').first();
  await statement.locator('details > summary').click();
  for (const [index, source] of sources.entries()) {
    await page.evaluate(source => { (window as any).sourceReadResponse = { ...source, text: '原始字段不应代替结构化呈现', limitations: ['只读来源，不代表已经核验'] }; }, source);
    const trigger = statement.getByRole('button', { name: '查看来源', exact: true }).nth(index);
    await trigger.press('Enter');
    const detail = page.getByRole('region', { name: '来源证据' });
    await expect(detail).toContainText(source.expected);
    await expect(detail).not.toContainText('原始字段不应代替结构化呈现');
    await expect(detail.locator('h3')).toBeFocused();
    expect(await detail.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`product-source-${source.key.kind}.png`) });
    await detail.getByRole('button', { name: '返回概况', exact: true }).click();
    await expect(trigger).toBeFocused();
    await expect(row.getByRole('checkbox')).toBeChecked();
    await expect(page.getByLabel(/^人工观察/)).toHaveValue('还没有保存的观察');
    expect(await original!.evaluate(el => el === document.querySelector('[data-task-note-entry]'))).toBe(true);
  }
  expect(await page.evaluate(() => (window as any).recordLocateCalls ?? [])).toEqual([]);
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r:any) => r.url.endsWith('/source')).map((r:any) => JSON.parse(r.body)))).toEqual(sources.map(source => source.key));
});

test('record observation target switch aborts pending save without inheriting its late success', async ({ page }, info) => {
  const material = { kind: 'experience', experience: { selection_id: 'selection', context: { kind: 'live', run_id: 'run-a', document_id: 'doc-a', revision: 1 }, text: '用户选择的发言：需要核查\n\n侧聊回答（未经核验）：尚未验证', origin: 'user_selection', sources: [] } };
  let organizing = true;
  await page.route('**/api/**', route => route.fulfill({ json: { document: null, operation: organizing ? {request_id: 'same-run-update', status: 'generating'} : null } }));
  await page.route('**/record-observation-fixture', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-color-scheme="light"><meta charset="utf-8"><body><div id="sample"></div><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');
    const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const {TaskNoteMaterialPreview}=await import('/src/components/TaskNotesPanel.tsx');
    window.saves=[];const fetchOriginal=window.fetch;window.fetch=(url,init)=>{
      if(!String(url).endsWith('/observations'))return fetchOriginal(url,init);
      return new Promise(resolve=>window.saves.push({url,body:JSON.parse(init.body),signal:init.signal,finish:()=>resolve(new Response(JSON.stringify({document:null}),{status:201,headers:{'Content-Type':'application/json'}}))}));
    };
    function App(){const [run,setRun]=React.useState('run-a');const [open,setOpen]=React.useState(true);window.changeTarget=setRun;window.reopen=()=>setOpen(true);return React.createElement(LanguageProvider,null,open&&React.createElement(TaskNoteMaterialPreview,{material:${JSON.stringify(material)},observationRunId:run,onClose:()=>setOpen(false)}));}
    createRoot(document.getElementById('sample')).render(React.createElement(App));
  </script></body></html>` }));
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/record-observation-fixture`);
  await page.getByRole('button', { name: '保存为任务观察', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('目标正在整理，所选内容保留；整理结束后可确认保存。');
  await expect(page.getByRole('button', { name: '确认保存观察', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => (window as any).saves.length)).toBe(0);
  organizing = false;
  await expect(page.getByRole('button', { name: '确认保存观察', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '确认保存观察', exact: true }).click();
  await expect(page.getByRole('button', { name: '确认保存观察', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => (window as any).saves.length)).toBe(1);
  await page.evaluate(() => (window as any).changeTarget('run-b'));
  await expect.poll(() => page.evaluate(() => (window as any).saves[0].signal.aborted)).toBe(true);
  await page.evaluate(() => (window as any).saves[0].finish());
  await expect(page.getByRole('dialog')).not.toContainText('已保存为任务观察');
  await page.getByRole('button', { name: '保存为任务观察', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('目标任务：run-b');
  await page.getByRole('button', { name: '确认保存观察', exact: true }).click();
  expect(await page.evaluate(() => (window as any).saves[1].url)).toContain('run-b/observations');
  await page.evaluate(() => (window as any).saves[1].finish());
  await expect(page.getByRole('dialog')).toContainText('已保存为任务观察');
  const overflow = await page.getByRole('dialog').evaluate(element => element.scrollWidth > element.clientWidth);
  expect(overflow).toBe(false);
  await page.screenshot({ path: info.outputPath('observation-narrow.png') });
});

async function scratchLifecycleFixture(page: Page) {
  await page.route('**/scratch-lifecycle-fixture', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-color-scheme="light"><meta charset="utf-8"><body><div id="sample" style="height:620px;width:380px"></div><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');
    const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const {ScratchDiscussionPanel}=await import('/src/components/ScratchDiscussionPanel.tsx');
    const {useScratchDiscussionController}=await import('/src/components/chat/useScratchDiscussionController.ts');
    const originalFetch=window.fetch;window.scratchRequests=[];
    window.fetch=async (url,init)=>{
      if(!String(url).endsWith('/scratch/stream'))return originalFetch(url,init);
      const body=JSON.parse(init.body),request={body,signal:init.signal,seq:0};
      const stream=new ReadableStream({start(controller){request.emit=(lifecycle,kind,payload={})=>controller.enqueue(new TextEncoder().encode(JSON.stringify({request_id:body.request_id,turn_id:'turn:'+body.request_id,message_id:'reply:'+body.request_id,seq:request.seq++,lifecycle,kind,...payload})+'\\n'));request.end=()=>controller.close();}});
      request.emit('started','started');
      window.scratchRequests.push(request);return new Response(stream,{headers:{'Content-Type':'application/x-ndjson'}});
    };
    function App(){const chat=useScratchDiscussionController();const [run,setRun]=React.useState('a');window.chat=chat;window.selectScratchRun=setRun;
      React.useEffect(()=>chat.open('a','引用 A'),[]);const state=chat.sessions[run];
      return React.createElement(LanguageProvider,null,state?React.createElement(React.Fragment,null,
        React.createElement('button',{'data-testid':'sync-scratch',disabled:!chat.summary(run)},'整理后带回主对话'),
        React.createElement(ScratchDiscussionPanel,{key:run,...state,onToggleAnchor:()=>chat.setAnchorExpanded(run,!state.anchorExpanded),onInputChange:v=>chat.setInput(run,v),onSubmit:()=>chat.submit(run)})):React.createElement('p',null,'侧聊已关闭'));}
    createRoot(document.getElementById('sample')).render(React.createElement(App));
  </script></body></html>` }));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/scratch-lifecycle-fixture`);
  await expect(page.locator('.sc-input')).toBeVisible();
}

for (const theme of ['light', 'dark'] as const)
for (const variant of ['main', 'side-chat'] as const)
test(`composer input preserves the actual 2.4.0 mobile text role: ${variant} ${theme}`, async ({context}, info) => {
  const reference = await context.newPage(), main = await context.newPage();
  await official(reference, variant === 'main' ? 'composer' : 'side-composer', theme, 'zh');
  if (variant === 'main') await local(main, 'composer', theme, 'zh');
  else await scratchLifecycleFixture(main);
  const input = main.locator(variant === 'main' ? '.yunbao-composer-input' : '.sc-input');
  await expect(reference.locator('.composer-card .ph')).toBeVisible();
  const measured: object[] = [];
  for (const width of [438, 640, 641, 900]) {
    await reference.setViewportSize({width, height:760});
    await main.setViewportSize({width, height:760});
    for (const [preference, pixels] of [['small', 12], ['medium', 14], ['large', 16], ['xlarge', 18]] as const) {
      await reference.evaluate(pixels => document.documentElement.style.setProperty('--base-font', `${pixels}px`), pixels);
      await main.evaluate(async ({preference, theme}) => {
        const {applyDocumentAppearance} = await import('/src/services/documentAppearance.ts');
        applyDocumentAppearance(document.documentElement, preference, 'macos', theme);
      }, {preference, theme});
      const expected = await reference.locator('.composer-card .ph').evaluate(el => getComputedStyle(el).fontSize);
      await expect(input).toHaveCSS('font-size', expected);
      expect(expected).toBe(`${width <= 640 ? 16 : pixels}px`);
      measured.push({variant, theme, width, preference, fontSize:expected});
    }
  }
  await info.attach('composer-input-font-roles', {body:JSON.stringify(measured),contentType:'application/json'});
});

for (const terminal of ['failed', 'eof'] as const) {
  test(`side chat ends partial thinking after ${terminal} without a completed conclusion`, async ({ page }) => {
    await scratchLifecycleFixture(page);
    await page.locator('.sc-input').fill('核对当前问题');
    await page.locator('.sc-input').press('Enter');
    await expect.poll(() => page.evaluate(() => (window as any).scratchRequests.length)).toBe(1);
    await page.evaluate(() => (window as any).scratchRequests[0].emit('delta', 'reasoning_delta', {delta:'部分思考保留'}));
    await expect(page.locator('.think')).toHaveClass(/streaming/);
    await page.evaluate(terminal => { const r=(window as any).scratchRequests[0]; if(terminal==='failed')r.emit('failed','error',{message:'请求未完成'});r.end(); }, terminal);
    await expect(page.locator('.g2-side-chat-error')).toBeVisible();
    await expect(page.locator('.think')).not.toHaveClass(/streaming/);
    await expect(page.locator('.think-text')).toHaveText('部分思考保留');
    await expect(page.getByTestId('sync-scratch')).toBeDisabled();
    expect(await page.evaluate(() => (window as any).chat.sessions.a.messages.at(-1).lifecycle)).toBe('failed');
    await expect(page.locator('.sc-input')).toBeEnabled();
  });
}

test('side chat ends thinking on text, keeps run isolation and rejects late closed replies', async ({ page }) => {
  await scratchLifecycleFixture(page);
  await page.locator('.sc-input').fill('问题 A');await page.locator('.sc-input').press('Enter');
  await expect.poll(() => page.evaluate(() => (window as any).scratchRequests.length)).toBe(1);
  await page.evaluate(() => (window as any).scratchRequests[0].emit('delta','reasoning_delta',{delta:'先思考'}));
  await expect(page.locator('.think')).toHaveClass(/streaming/);
  await page.evaluate(() => (window as any).scratchRequests[0].emit('delta','text_delta',{delta:'部分回答 A'}));
  await expect(page.locator('.think')).not.toHaveClass(/streaming/);
  await expect(page.getByTestId('sync-scratch')).toBeDisabled();
  await page.evaluate(() => {const w=window as any;w.chat.open('b','引用 B');w.selectScratchRun('b');});
  await expect(page.locator('.g2-side-chat-transcript')).toHaveCount(0);
  await page.evaluate(() => {const r=(window as any).scratchRequests[0];r.emit('sealed','completed',{reply:'完整回答 A'});r.end();});
  await expect(page.locator('.g2-side-chat-transcript')).toHaveCount(0);
  await page.locator('.sc-input').fill('问题 B');await page.locator('.sc-input').press('Enter');
  await expect.poll(() => page.evaluate(() => (window as any).scratchRequests.length)).toBe(2);
  await page.evaluate(() => (window as any).chat.close('b'));
  expect(await page.evaluate(() => (window as any).scratchRequests[1].signal.aborted)).toBe(true);
  await page.evaluate(() => {const r=(window as any).scratchRequests[1];r.emit('sealed','completed',{reply:'迟到回答 B'});r.end();});
  await expect(page.getByText('侧聊已关闭')).toBeVisible();
  expect(await page.evaluate(() => (window as any).chat.sessions.b)).toBeUndefined();
  await page.evaluate(() => (window as any).selectScratchRun('a'));
  await expect(page.locator('.g2-side-chat-transcript')).toContainText('完整回答 A');
  await expect(page.getByTestId('sync-scratch')).toBeEnabled();
  expect(await page.evaluate(() => (window as any).chat.summary('a'))).toEqual({anchor:'引用 A',focus:'问题 A',conclusion:'完整回答 A'});
});

test('record side chat preserves fixed provenance, explicit multi-selection and failed collection retry', async ({ page }, info) => {
  const requests: any[] = [], collections: any[] = [], observations: any[] = [];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/scratch/stream')) {
      const body = route.request().postDataJSON(); requests.push(body);
      const reply = requests.length === 1 ? '第一次回答，尚未核验。' : '第二次纠正，请保留两段。';
      const identity = {request_id: body.request_id, turn_id: `t${requests.length}`, message_id: `a${requests.length}`};
      const events = [
        {...identity, seq: 0, lifecycle: 'started', kind: 'started'},
        {...identity, seq: 1, lifecycle: 'sealed', kind: 'completed', reply},
      ];
      return route.fulfill({ contentType:'application/x-ndjson', body: events.map(event => JSON.stringify(event)).join('\n') + '\n' });
    }
    if (path.endsWith('/collect-task-notes')) {
      collections.push(route.request().postDataJSON());
      return route.fulfill({ status: collections.length === 1 ? 503 : 200, json: collections.length === 1 ? { detail: { message: '保存未确认' } } : { artifact: { id: 'saved' } } });
    }
    if (path.endsWith('/observations')) {
      observations.push(route.request().postDataJSON());
      return route.fulfill({ status: observations.length === 1 ? 503 : 201, json: observations.length === 1 ? { detail: { message: '观察保存未确认' } } : { document: taskNotesFixture.document } });
    }
    return route.fulfill({ json: { document: taskNotesFixture.document } });
  });
  await page.route('**/record-discussion-fixture', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-color-scheme="light"><meta charset="utf-8"><body><div id="sample" style="height:600px;width:340px"></div><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');
    const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const {TaskNotesPanel}=await import('/src/components/TaskNotesPanel.tsx');
    const {ScratchDiscussionPanel}=await import('/src/components/ScratchDiscussionPanel.tsx');
    const {useScratchDiscussionController}=await import('/src/components/chat/useScratchDiscussionController.ts');
    function App(){const chat=useScratchDiscussionController();const state=chat.sessions['current'];window.chat=chat;return React.createElement(LanguageProvider,null,state?
      React.createElement(ScratchDiscussionPanel,{key:state.material.selection.selection_id,...state,observationRunId:${JSON.stringify(taskNotesFixture.document.run_id)},onToggleAnchor:()=>chat.setAnchorExpanded('current',!state.anchorExpanded),onInputChange:v=>chat.setInput('current',v),onSubmit:()=>chat.submit('current'),onShareMaterial:m=>{window.sharedExperience=m;}}):
      React.createElement(TaskNotesPanel,{document:${JSON.stringify(taskNotesFixture.document)},onDiscussMaterial:m=>chat.open('current','',m)}));}
    createRoot(document.getElementById('sample')).render(React.createElement(App));
  </script></body></html>` }));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/record-discussion-fixture`);
  await page.locator('[data-task-note-entry]').first().locator(':scope > label').click();
  await page.getByRole('button', { name: '在侧聊中核查' }).click();
  const input = page.locator('.sc-input');
  await input.fill('帮我核查'); await input.press('Enter');
  await expect(page.locator('.g2-side-chat-transcript')).toContainText('第一次回答');
  await input.fill('刚才有遗漏'); await input.press('Enter');
  await expect(page.locator('.g2-side-chat-transcript')).toContainText('第二次纠正');
  expect(requests).toHaveLength(2);
  expect(requests[1].task_note_materials).toEqual(requests[0].task_note_materials);
  await page.getByRole('checkbox', { name: '选择第 2 段侧聊' }).locator('..').click();
  await page.getByRole('checkbox', { name: '选择第 4 段侧聊' }).focus();
  await page.keyboard.press('Space');
  const messageNode = await page.locator('.g2-side-chat-transcript > *').nth(1).elementHandle();
  await page.getByRole('button', { name: '预览选中 2 段' }).click();
  const preview = page.getByRole('dialog');
  await expect(preview).toContainText('第一次回答'); await expect(preview).toContainText('第二次纠正');
  expect(collections).toHaveLength(0);
  expect(observations).toHaveLength(0);
  await preview.getByRole('button', { name: '保存为任务观察', exact: true }).click();
  await expect(preview).toContainText(`目标任务：${taskNotesFixture.document.run_id}`);
  expect(observations).toHaveLength(0);
  await preview.getByRole('button', { name: '确认保存观察', exact: true }).click();
  await expect(preview.getByRole('alert')).toContainText('观察保存未确认');
  await expect(preview).toContainText('第一次回答');
  await preview.getByRole('button', { name: '确认保存观察', exact: true }).click();
  await expect(preview).toContainText('已保存为任务观察');
  expect(observations).toHaveLength(2);
  expect(observations[0]).toEqual(observations[1]);
  expect(observations[0].text).toContain('侧聊回答（未经核验）');
  expect(observations[0].text).toContain('第二次纠正');
  expect(observations[0].sources[0].key.kind).toBe('entry');
  expect(collections).toHaveLength(0);
  await preview.getByRole('button', { name: '收藏到博物馆' }).click();
  await expect(preview.getByRole('alert')).toContainText('保存未确认');
  await preview.getByRole('button', { name: '收藏到博物馆' }).click();
  await expect(preview).toContainText('已收藏到博物馆');
  expect(collections[1]).toEqual(collections[0]);
  expect(collections[0].experience.sources[0].key.kind).toBe('entry');
  await preview.getByRole('button', { name: '选择其他对话' }).click();
  await expect(preview).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).sharedExperience.experience.text)).toContain('第二次纠正');
  expect(await messageNode!.evaluate(node => node.isConnected)).toBe(true);
  await expect(page.getByRole('checkbox', { name: '选择第 2 段侧聊' })).toBeChecked();
  const sizes = await page.locator('.sc-composer').evaluate(element => {
    const input = element.querySelector('textarea')!.getBoundingClientRect();
    const actions = element.querySelector('.task-record-actions')!.getBoundingClientRect();
    return { inputWidth: input.width, separateRow: actions.bottom <= input.top, overflow: element.scrollWidth > element.clientWidth };
  });
  expect(sizes.inputWidth).toBeGreaterThan(200);
  expect(sizes.separateRow).toBe(true); expect(sizes.overflow).toBe(false);
  await page.screenshot({ path: info.outputPath('record-discussion-narrow.png') });
  await page.evaluate(() => {
    const w = window as any, original = window.fetch;
    window.fetch = async (url, init) => {
      if (!String(url).endsWith('/scratch/stream')) return original(url, init);
      const request = JSON.parse(init!.body as string); w.scratchSignal = init!.signal;
      return new Response(new ReadableStream({ start(controller) {
        let seq = 0;
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ request_id: request.request_id, turn_id: 'third', message_id: 'a3', seq, lifecycle: 'started', kind: 'started' }) + '\n'));
        w.emitScratch = (delta: string, done = false) => {
          controller.enqueue(new TextEncoder().encode(JSON.stringify({ request_id: request.request_id, turn_id: 'third', message_id: 'a3', seq: ++seq, lifecycle: done ? 'sealed' : 'delta', kind: done ? 'completed' : 'text_delta', ...(done ? { reply: delta } : { delta }) }) + '\n'));
          if (done) controller.close();
        };
        w.emitScratch('流式核查\n\n' + '很长的保留内容\n\n'.repeat(90));
      } }), { headers: { 'Content-Type': 'application/x-ndjson' } });
    };
  });
  await input.fill('继续核查'); await input.press('Enter');
  await expect(page.locator('.g2-side-chat-transcript')).toContainText('流式核查');
  const body = page.locator('.sc-body');
  await body.hover(); await page.mouse.wheel(0, -250);
  await expect.poll(() => body.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeGreaterThan(100);
  const before = await body.evaluate(el => el.scrollTop);
  await page.evaluate(() => (window as any).emitScratch('后来到达的增量'));
  await expect(page.locator('.g2-side-chat-transcript')).toContainText('后来到达的增量');
  expect(await body.evaluate(el => el.scrollTop)).toBeCloseTo(before, 0);
  await page.evaluate(() => { const w = window as any; w.chat.close('current'); w.emitScratch('关闭后的迟到结果', true); });
  await expect(page.locator('[data-task-note-entry]').first()).toBeVisible();
  expect(await page.evaluate(() => (window as any).scratchSignal.aborted)).toBe(true);
  expect(await page.evaluate(() => (window as any).chat.sessions.current)).toBeUndefined();
});

async function collectionFixture(page: Page, view: 'museum' | 'record', theme = 'light') {
  page.on('pageerror', error => console.error('collection fixture:', error.message));
  await page.route('**/collection-fixture', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html data-color-scheme="${theme}"><head><meta charset="utf-8"></head><body><div id="sample" style="height:100vh"></div><script type="module">
    import RefreshRuntime from '/@react-refresh';
    RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');
    const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {YunbaoFeaturePanel}=await import('/src/components/YunbaoFeaturePanel.tsx');
    const {TaskNotesPanel}=await import('/src/components/TaskNotesPanel.tsx');
    const {TaskNoteMaterialPreview}=await import('/src/components/TaskNotesPanel.tsx');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const record=${JSON.stringify(taskNotesFixture.document)};
    function App(){const [shared,setShared]=React.useState(null);return React.createElement(LanguageProvider,null,
      ${JSON.stringify(view)}==='record'?React.createElement(TaskNotesPanel,{document:record}):React.createElement(YunbaoFeaturePanel,{feature:'museum',onShareMaterial:material=>{window.sharedCollection=material;setShared(material)}}),
      shared?React.createElement(TaskNoteMaterialPreview,{material:shared,onClose:()=>setShared(null)}):null);}
    createRoot(document.getElementById('sample')).render(React.createElement(App));window.fixtureReady=true;
  </script></body></html>` }));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/collection-fixture`);
  await page.waitForFunction(() => (window as any).fixtureReady);
  await page.evaluate(() => document.fonts.ready);
}

test('task record collection retries the exact fixed request and retains selected content', async ({ page }) => {
  test.setTimeout(35_000);
  const writes: any[] = [];
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/collect-task-notes')) {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ status: writes.length === 1 ? 503 : 201, json: writes.length === 1 ? { detail: { code: 'STORAGE_FAILED', message_zh: '保存结果未确认' } } : { artifact: { id: 'saved-a' } } });
    }
    return route.fulfill({ json: path.includes('preferences') ? {} : { document: taskNotesFixture.document } });
  });
  await collectionFixture(page, 'record');
  await openRecordItems(page);
  const entry = page.locator('[data-task-note-entry]').first();
  const originalNode = await entry.elementHandle();
  await entry.locator(':scope > label').click();
  await page.getByRole('button', { name: '预览并收藏', exact: true }).click();
  const preview = page.getByRole('dialog');
  await expect(preview).toContainText(taskNotesFixture.document.entries[0].title);
  expect(writes).toHaveLength(0);
  await preview.getByRole('button', { name: '收藏到博物馆', exact: true }).click();
  await expect(preview.getByRole('alert')).toContainText('保存结果未确认');
  await expect(preview).toContainText(taskNotesFixture.document.entries[0].title);
  await preview.getByRole('button', { name: '收藏到博物馆', exact: true }).click();
  await expect(preview.getByRole('button', { name: '已收藏到博物馆', exact: true })).toBeDisabled();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[0].selected[0]).toEqual({ entry_id: taskNotesFixture.document.entries[0].id, revision: taskNotesFixture.document.entries[0].updated_revision });
  await page.keyboard.press('Escape');
  expect(await originalNode!.evaluate(el => el === document.querySelector('[data-task-note-entry]'))).toBe(true);
  await expect(entry.getByRole('checkbox')).toBeChecked();
});

for (const [width, theme] of [[1000, 'light'], [438, 'dark']] as const) test(`museum title search opens fixed records without reading every collection ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 760 });
  const content = { kind: 'task_note_selection', selection: { selection_id: 'fixed-search', selected_at: '2026-09-11T00:00:00Z', source: { kind: 'live', run_id: 'deleted-run', document_id: 'deleted-doc', revision: 1 }, entries: taskNotesFixture.document.entries } };
  const artifacts = [
    { id: 'saved-main', type: 'task-note', title: '暂停验证记录', room: '', created_at: '2026-09-12T00:00:00Z' },
    { id: 'saved-room', type: 'task-note', title: 'Skill 核验记录', room: 'room-a', created_at: '2026-09-12T00:00:00Z' },
    { id: 'web-a', title: 'Skill 参考网页', room: '', created_at: '2026-09-12T00:00:00Z', mode: 'chat', path: '/fixture/legacy.html' },
  ];
  const reads: string[] = [], writes: string[] = [], unexpected: string[] = [];
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') writes.push(path);
    if (path === '/api/yunbao/museum') return route.fulfill({ json: { artifacts, images: [{ name: 'Skill 参考图.png', path: '/fixture/image.png', mtime: 1 }] } });
    if (path === '/api/yunbao/media') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>' });
    if (path === '/api/yunbao/museum/rooms') return route.fulfill({ json: { rooms: [{ id: 'room-a', name: '核验经验' }] } });
    if (path === '/api/yunbao/artifact/activity') return route.fulfill({ json: { running: 0, latest_status: null, latest_updated_at: null, latest_message: null } });
    if (path === '/api/yunbao/artifact/task-notes/saved-room') { reads.push(path); return route.fulfill({ json: { artifact: { ...artifacts[1], content } } }); }
    if (path.includes('preferences')) return route.fulfill({ json: {} });
    unexpected.push(path); return route.abort();
  });
  await collectionFixture(page, 'museum', theme);
  await expect(page.locator('[data-museum-artifact-id]')).toHaveCount(2);
  const search = page.getByRole('textbox', { name: '搜索藏品标题', exact: true });
  await expect(search).toBeVisible({ timeout: 2000 });
  const input = await search.elementHandle();
  await search.fill('  sKiLl  ');
  await expect(page.locator('[data-museum-artifact-id]')).toHaveCount(2);
  await expect(page.locator('[data-museum-artifact-id="saved-room"]')).toContainText('核验经验');
  await expect(search).toBeFocused();
  expect(reads).toEqual([]);
  await page.getByRole('tab', { name: '图片', exact: true }).click();
  await expect(search).toHaveValue('  sKiLl  ');
  await expect(page.locator('.g2-museum-card')).toHaveCount(1);
  await expect(page.locator('.g2-museum-card')).toContainText('Skill 参考图.png');
  await page.getByRole('tab', { name: '网页', exact: true }).click();
  await expect(search).toHaveValue('  sKiLl  ');
  await expect(page.locator('.g2-museum-card')).toHaveCount(1);
  await expect(page.locator('.g2-museum-card')).toContainText('Skill 参考网页');
  await page.getByRole('tab', { name: '任务记录', exact: true }).click();
  await expect(search).toHaveValue('  sKiLl  ');
  await expect(page.locator('[data-museum-artifact-id]')).toHaveCount(1);
  const recordCard = page.locator('[data-museum-artifact-id="saved-room"] .g2-museum-card');
  await expect(recordCard).toHaveClass(/is-record/);
  await expect(recordCard.locator('.g2-museum-artifact-cover')).toHaveCount(0);
  await expect(recordCard.locator('.g2-museum-card__kind')).toContainText('任务记录');
  await expect(recordCard.locator('.g2-museum-card__read')).toHaveText('阅读记录');
  await expect(recordCard.locator('.g2-museum-card__mark svg')).toBeVisible();
  await page.screenshot({ path: info.outputPath(`museum-search-results-${width}.png`) });
  const card = page.locator('[data-museum-artifact-id="saved-room"] .g2-museum-card');
  await card.focus(); await page.keyboard.press('Enter');
  const reader = page.getByRole('dialog', { name: 'Skill 核验记录', exact: true });
  await expect(reader.locator('[data-task-note-entry]')).toHaveCount(taskNotesFixture.document.entries.length);
  await expect(reader).toContainText('收藏于');
  expect(reads).toHaveLength(1);
  await expect(page.locator('iframe')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(reader).toHaveCount(0);
  await expect(search).toHaveValue('  sKiLl  ');
  expect(await input!.evaluate(el => el === document.querySelector('[aria-label="搜索藏品标题"]'))).toBe(true);
  await search.fill('不存在的标题');
  await expect(page.getByText('没有匹配的藏品', { exact: true })).toBeVisible();
  await expect(page.getByText('还没有收藏任务记录', { exact: false })).toHaveCount(0);
  await search.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  await expect(search).toHaveValue('不存在的标题');
  await search.press('Escape');
  await expect(search).toHaveValue(''); await expect(search).toBeFocused();
  await expect(page.locator('[data-museum-artifact-id]')).toHaveCount(1);
  await page.getByText('核验经验', { exact: true }).click();
  await search.fill('暂停');
  await expect(page.getByText('没有匹配的藏品', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '清空藏品搜索', exact: true }).click();
  await expect(search).toBeFocused();
  await expect(page.locator('[data-museum-artifact-id="saved-room"]')).toBeVisible();
  await page.screenshot({ path: info.outputPath(`museum-title-search-${width}.png`) });
  expect(await page.locator('.g2-museum-view').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(reads).toHaveLength(1); expect(writes).toEqual([]); expect(unexpected).toEqual([]);
});

for (const [width, theme] of [[1000, 'light'], [438, 'dark']] as const) test(`museum records use same bounded reader and ID operations ${width}`, async ({ page }, info) => {
  test.setTimeout(45_000);
  await page.setViewportSize({ width, height: 760 });
  const content = { kind: 'task_note_selection', selection: { selection_id: 'fixed-a', selected_at: '2026-09-11T00:00:00Z', source: { kind: 'live', run_id: 'deleted-run', document_id: 'deleted-doc', revision: 1 }, entries: taskNotesFixture.document.entries } };
  const artifact = { id: 'saved-a', type: 'task-note', title: '固定任务记录', room: '', created_at: '2026-09-12T00:00:00Z', content };
  let deleted = false, failRename = true, failExport = true, failDelete = true, failAssign = true, failRead = false;
  let reads = 0;
  const writes: { path: string; body: any }[] = [];
  const unexpected: string[] = [];
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/yunbao/museum') { const { content: _content, ...metadata } = artifact; return route.fulfill({ json: { artifacts: deleted ? [] : [metadata], images: [] } }); }
    if (path === '/api/yunbao/museum/rooms') return route.fulfill({ json: { rooms: [{ id: 'room-a', name: '核验经验' }] } });
    if (path === '/api/yunbao/artifact/activity') return route.fulfill({ json: { running: 0, latest_status: null, latest_updated_at: null, latest_message: null } });
    if (path.endsWith('/artifact/task-notes/saved-a')) { reads++; return route.fulfill(failRead ? { status: 503, json: { detail: { code: 'STORAGE_FAILED', message_zh: '固定内容暂不可读' } } } : { json: { artifact } }); }
    if (path === '/api/yunbao/task-notes/deleted-run') return route.fulfill({ status: 404, json: { detail: { code: 'SOURCE_NOT_FOUND', message_zh: '原任务已删除' } } });
    if (['/rename', '/assign', '/delete', '/export'].some(end => path === `/api/yunbao/museum${end}`)) {
      const body = route.request().postDataJSON(); writes.push({ path, body });
      expect(body.artifact_id).toBe('saved-a'); expect(body).not.toHaveProperty('path');
      if (path.endsWith('/rename')) { if (failRename) { failRename = false; return route.fulfill({ status: 503, json: { detail: { message: '未保存' } } }); } artifact.title = body.title; }
      if (path.endsWith('/assign')) { if (failAssign) { failAssign = false; return route.fulfill({ status: 503, json: {} }); } artifact.room = body.room; }
      if (path.endsWith('/export') && failExport) { failExport = false; return route.fulfill({ status: 503, json: {} }); }
      if (path.endsWith('/delete')) { if (failDelete) { failDelete = false; return route.fulfill({ json: { deleted: false } }); } deleted = true; }
      return route.fulfill({ json: { deleted: true } });
    }
    if (path.includes('preferences')) return route.fulfill({ json: {} });
    unexpected.push(path); return route.abort();
  });
  await collectionFixture(page, 'museum', theme);
  const card = page.locator('.g2-museum-card');
  await expect(card).toHaveCount(1); expect(reads).toBe(0);
  await card.focus(); await page.keyboard.press('Enter');
  const reader = page.getByRole('dialog', { name: '固定任务记录', exact: true });
  await expect(reader.locator('[data-task-note-entry]')).toHaveCount(taskNotesFixture.document.entries.length);
  await expect(reader).toContainText('收藏于'); expect(reads).toBe(1);
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect(reader.getByRole('button', { name: '更新记录', exact: true })).toHaveCount(0);
  await reader.getByRole('button', { name: '核对来源记录', exact: true }).click();
  await expect(reader).toContainText('来源任务不存在');
  await reader.locator('[data-task-note-entry] summary').first().click();
  await expect(reader).toContainText('助手回复');
  const node = await reader.locator('[data-task-note-entry]').first().elementHandle();
  failRead = true;
  await reader.getByRole('button', { name: '刷新已保存记录', exact: true }).click();
  await expect(reader.locator('.task-record-feedback[aria-live="assertive"]')).toContainText('固定内容暂不可读');
  expect(await node!.evaluate(el => el === document.querySelector('[data-task-note-entry]'))).toBe(true);
  failRead = false;
  await reader.getByRole('button', { name: '刷新已保存记录', exact: true }).click();
  await expect(reader.locator('.task-record-feedback')).toHaveCount(0);
  await expect(reader.getByRole('alert')).toHaveCount(0);
  await reader.getByRole('combobox', { name: '藏品储藏间' }).click();
  await page.getByRole('option', { name: '核验经验', exact: true }).click();
  await expect(reader.getByRole('alert')).toContainText('已恢复原归属');
  await expect(reader.getByRole('combobox', { name: '藏品储藏间' })).toContainText('主馆');
  await reader.getByRole('combobox', { name: '藏品储藏间' }).click();
  await page.getByRole('option', { name: '核验经验', exact: true }).click();
  await expect(reader.getByRole('alert')).toHaveCount(0);
  await expect(reader.getByRole('combobox', { name: '藏品储藏间' })).toContainText('核验经验');
  await reader.getByRole('combobox', { name: '藏品储藏间' }).click();
  await page.getByRole('option', { name: '主馆', exact: true }).click();
  await expect(reader.getByRole('combobox', { name: '藏品储藏间' })).toContainText('主馆');
  await reader.getByRole('button', { name: '导出 Markdown', exact: true }).click();
  await expect(reader.getByRole('alert')).toContainText('导出未完成');
  await reader.getByRole('button', { name: '导出 Markdown', exact: true }).click();
  await expect(reader.getByRole('alert')).toHaveCount(0);
  expect(await node!.evaluate(el => el === document.querySelector('[data-task-note-entry]'))).toBe(true);
  await expect.poll(() => reader.evaluate(el => el.parentElement!.getAnimations({ subtree: true }).filter(a => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime)).length)).toBe(0);
  const bounds = await reader.boundingBox(); expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
  await page.screenshot({ path: info.outputPath(`museum-record-${width}-${theme}.png`) });
  await reader.locator('[data-task-note-entry]').first().locator(':scope > label').click();
  await reader.getByRole('button', { name: '添加到对话', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(page.getByRole('dialog')).toHaveAccessibleName('任务记录 · 1 项');
  expect(await page.evaluate(() => (window as any).sharedCollection.selection.source)).toEqual({ kind: 'collection', artifact_id: 'saved-a' });
  await page.keyboard.press('Escape');
  await card.hover();
  await card.getByRole('button', { name: /^更多操作：/ }).click();
  await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
  const title = card.getByRole('textbox', { name: '藏品标题' });
  await title.fill('核验记录'); await title.press('Enter');
  await expect(page.getByRole('alert')).toContainText('改名未完成');
  await expect(title).toHaveValue('核验记录');
  expect(writes.filter(write => write.path.endsWith('/rename'))).toHaveLength(1);
  await title.press('Enter'); await expect(card).toContainText('核验记录');
  await expect(title).toHaveCount(0);
  page.on('dialog', dialog => dialog.accept());
  await card.getByRole('button', { name: /^更多操作：/ }).click();
  await page.getByRole('menuitem', { name: '删除', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('删除未完成'); await expect(card).toHaveCount(1);
  await card.getByRole('button', { name: /^更多操作：/ }).click();
  await page.getByRole('menuitem', { name: '删除', exact: true }).click(); await expect(card).toHaveCount(0);
  expect(unexpected).toEqual([]);
  expect(writes.filter(write => write.path.endsWith('/export'))).toHaveLength(2);
});

// Render published components in a test-only page. The official application
// never mounts and every reference request is fulfilled from local release
// files. No Kimi session, socket, credentials or runtime is used.
const items = [
  { id: 'done', title: '完成契约', status: 'done' },
  { id: 'running', title: '验证契约与消息投影', status: 'in_progress' },
  { id: 'pending', title: '检查长路径以及下一阶段的界面状态', status: 'pending' },
];
const pickerSkills=Array.from({length:20},(_,index)=>({key:`skill-${String(index).padStart(2,'0')}`,label:`skill-${String(index).padStart(2,'0')}`,desc:'完整的云宝技能说明，保留真实调用与当前草稿。'.repeat(index===19?80:5)}));

for (const theme of ['light','dark']) test(`Dock Questions preserve answers and use 2.4.0 receipt tokens: ${theme}`, async ({context}, info) => {
  test.setTimeout(30_000);
  const root=G2_LIVE_DIST_ROOT;
  const reference=await context.newPage(),main=await context.newPage();
  const questions=[{id:'q_0',question:'需要核对什么？',options:[{id:'flow',label:'流式消息'},{id:'stop',label:'停止回执'}],multiSelect:true},
    {id:'q_1',question:'是否增加其他范围？',options:[{id:'extra',label:'新增能力'}]}];
  const state={run_id:'receipt-parity',status:'idle',workflow_id:'',active_node_id:'',current_instruction:'',active_agent:'云宝助手',
    terminal_logs:[],changed_files:[],messages:[{id:'receipt',agent:'Assistant',text:'',questionCard:{questionId:'receipt-parity',
      question:questions[0].question,options:questions[0].options,questions,status:'answered',
      answers:{q_0:{kind:'multiWithOther',optionIds:['stop','flow'],otherText:'保留原有数据'},q_1:{kind:'skipped'}}}}]};
  await main.addInitScript(value=>{(window as any).initialRunnerState=value;},state);
  const tool={id:'receipt-parity',name:'AskUserQuestion',status:'ok',
    arg:JSON.stringify({questions:questions.map(question=>({...question,multi_select:question.multiSelect}))}),
    output:[JSON.stringify({answers:{[questions[0].question]:'停止回执, 流式消息, 保留原有数据'}})]};
  const script=G2_LIVE_DIST_MANIFEST.artifacts.script.path, stylesheet=G2_LIVE_DIST_MANIFEST.artifacts.stylesheet.path;
  const js=readFileSync(resolve(root!,script),'utf8');
  expect(js).toContain('ECt=pt(MCt,[["__scopeId","data-v-62b1d48a"]])');
  await reference.addInitScript(theme=>localStorage.setItem('kimi-web.color-scheme',theme),theme);
  await reference.route('**/*',route=>{
    const url=new URL(route.request().url());if(url.origin!=='http://kimi-240-receipt.test')return route.abort();
    const path=url.pathname.slice(1);
    if(!path)return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-color-scheme="${theme}"><meta charset="utf-8"><link rel="stylesheet" href="/${stylesheet}"><main id="sample"></main><script type="module">
      import {receipt,app,node,i18n,icons} from '/${script}';i18n.global.locale.value='zh';const instance=app({render:()=>node(receipt,{tool:${JSON.stringify(tool)}})}).use(i18n);icons(instance);instance.mount('#sample');</script></html>`});
    if(path===script)return route.fulfill({contentType:'text/javascript',body:js.replace('Tb.mount("#app");','')+'\nexport {ECt as receipt,Jk as app,j as node,xm as i18n};export const icons=app=>app.provide(pY,e=>gbt(e)?.component);'});
    if(!path.startsWith('assets/'))return route.abort();
    const mime:Record<string,string>={'.js':'text/javascript','.css':'text/css','.woff2':'font/woff2'};
    return route.fulfill({body:readFileSync(resolve(root!,path)),contentType:mime[extname(path)]??'application/octet-stream'});
  });
  await reference.goto('http://kimi-240-receipt.test/');await local(main,'runner-feed',theme,'zh');
  await main.getByTestId('dock-work-tab-questions').click();
  const panel = main.getByTestId('dock-work-panel-questions');
  // The Dock owns placement/scrolling, not a second card around the published receipt.
  await expect(panel.locator('.g2-dock-work-head')).toHaveCount(0);
  await expect(panel).toHaveCSS('border-top-width', '0px');
  await expect(panel).toHaveCSS('box-shadow', 'none');
  await expect(panel).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(panel.locator('.g2-dock-work-body')).toHaveCSS('padding', '0px');
  await expect(reference.locator('.rc-answer').first()).toBeVisible();
  await expect(main.locator('.rc-answer')).toHaveCount(3);
  await expect(main.locator('.rc-g')).toHaveCount(0);
  for (const width of [760,360]) {
    await main.locator('#sample').evaluate((el,width)=>{(el as HTMLElement).style.width=width+'px'},width);
    await expect.poll(()=>main.locator('.g2-chat-dock-shell').evaluate(el=>el.getAnimations({subtree:true})
      .filter(animation=>animation.playState==='running'&&Number.isFinite(animation.effect?.getComputedTiming().endTime)).length)).toBe(0);
    const size=await main.locator('.ask-receipt').boundingBox();
    const availableWidth=await panel.evaluate(element=>{
      const style=getComputedStyle(element);
      return element.parentElement!.clientWidth-parseFloat(style.left)-parseFloat(style.right);
    });
    expect(size!.width).toBeCloseTo(availableWidth,0);
    await reference.locator('#sample').evaluate((el,width)=>{(el as HTMLElement).style.width=width+'px'},size!.width);
    const metrics=(page:Page,surface:string)=>page.evaluate(surface=>Object.fromEntries([surface,'.rc-qtext','.rc-answer'].map((selector,index)=>{
      const element=document.querySelector(selector)!,css=getComputedStyle(element),rect=element.getBoundingClientRect();
      return [index,{...(index===0?{padding:css.padding,borderRadius:css.borderRadius,background:css.backgroundColor}:{}),
        // Tailwind's reset uses solid at zero width; compare every visible edge,
        // not a non-painting border style. Geometry remains exact.
        ...(index>0?{color:css.color,font:css.fontFamily,fontSize:css.fontSize,lineHeight:css.lineHeight,fontWeight:css.fontWeight}:{})}];
    })),surface);
    const expected=await metrics(reference,'.tp'),actual=await metrics(main,'.ask-receipt');
    await info.attach(`question-metrics-${width}`,{body:JSON.stringify({expected,actual},null,2),contentType:'application/json'});
    // Published ToolPanel sits on the transcript canvas. Our floating receipt
    // paints that canvas itself, under the same fill, to occlude older messages.
    const {background:fill,...referenceSurface}=expected[0];
    expect(actual[0]).toEqual({...referenceSurface,background:theme==='dark'?'rgb(18, 18, 18)':'rgb(255, 255, 255)'});
    await expect(main.locator('.ask-receipt')).toHaveCSS('background-image',`linear-gradient(${fill}, ${fill})`);
    expect(actual[1]).toEqual(expected[1]);
    expect(actual[2]).toEqual(expected[2]);
    expect(await main.locator('.rc-answer').allTextContents()).toEqual(['流式消息','停止回执','保留原有数据（自由输入）']);
    await main.locator('#sample').screenshot({path:info.outputPath(`questions-${theme}-${width}.png`)});
  }
});


for (const theme of ['light', 'dark']) for (const width of [360, 900]) {
  test(`Dock Questions occlude transcript without moving it ${theme} ${width}`, async ({ page }, info) => {
    test.setTimeout(30_000);
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const state = { run_id: 'receipt-overlay', status: 'idle', workflow_id: '', active_node_id: '',
      current_instruction: '', active_agent: '云宝助手', terminal_logs: [], changed_files: [],
      messages: [
        { id: 'answer', agent: 'Assistant', text: '背后的消息必须仍在，不能透过问题回执。\\n\\n'.repeat(70) },
        ...[1, 2].map(id => ({ id: 'receipt-' + id, agent: 'Assistant', text: '', questionCard: {
          questionId: 'q-' + id, question: '当前任务需要核对什么？', status: 'answered',
          options: [{ id: 'keep', label: '保留原回答与原消息。'.repeat(12) }],
          selectedId: 'keep', selectedLabel: '保留原回答与原消息。'.repeat(12),
        } })),
      ] };
    await page.addInitScript(value => { (window as any).initialRunnerState = value; }, state);
    await local(page, 'runner-feed', theme, 'zh');
    await page.locator('#sample').evaluate(el => { (el as HTMLElement).style.width = '100%'; });
    const scroll = page.locator('.g2-chat-feed-scroll');
    const tab = page.getByTestId('dock-work-tab-questions');
    const composer = page.getByTestId('chat-input');
    // ResizeObserver applies the responsive Composer width after the fixture widens.
    await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await Promise.all(document.getAnimations().map(animation => animation.finished));
    });
    const before = await composer.boundingBox();
    const top = await scroll.evaluate(el => el.scrollTop);
    await tab.click();
    const panel = page.getByTestId('dock-work-panel-questions');
    await expect(panel.locator('.ask-receipt')).toHaveCount(2);
    await expect(panel.locator('.g2-dock-work-head')).toHaveCount(0);
    expect(await composer.boundingBox()).toEqual(before);
    expect(await scroll.evaluate(el => el.scrollTop)).toBe(top);
    const receipt = panel.locator('.ask-receipt').first();
    const rect = (await receipt.boundingBox())!;
    const clip = { x: rect.x + 16, y: rect.y + 16, width: rect.width - 32, height: 32 };
    const scrollRect = (await scroll.boundingBox())!;
    expect(clip.y).toBeGreaterThanOrEqual(scrollRect.y);
    expect(clip.y + clip.height).toBeLessThan(scrollRect.y + scrollRect.height);
    // Exercise compositing over actual ChatFeed, not a receipt on an empty page.
    // Either contrast colour behind the floating card must yield identical pixels.
    await scroll.evaluate(el => { (el as HTMLElement).style.backgroundColor = '#fe001b'; });
    const red = await page.screenshot({ clip, animations: 'disabled' });
    await scroll.evaluate(el => { (el as HTMLElement).style.backgroundColor = '#003bff'; });
    const blue = await page.screenshot({ clip, animations: 'disabled' });
    await info.attach('receipt-over-red', { body: red, contentType: 'image/png' });
    await info.attach('receipt-over-blue', { body: blue, contentType: 'image/png' });
    expect(blue.equals(red), 'Transcript paint must not leak through the receipt').toBe(true);
    expect(await receipt.evaluate(el => {
      const range = document.createRange(); range.selectNodeContents(el);
      const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
      return selection.toString();
    })).toContain('保留原回答');
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await panel.locator('.g2-dock-work-body').evaluate(el => { el.scrollTop = el.scrollHeight; });
    expect(await scroll.evaluate(el => el.scrollTop)).toBe(top);
    await scroll.evaluate(el => { (el as HTMLElement).style.removeProperty('background-color'); });
    await page.screenshot({ path: info.outputPath('questions-overlay.png') });
    await tab.press('Escape');
    await expect(panel).toHaveCount(0);
    expect(await composer.boundingBox()).toEqual(before);
    await tab.click();
    await page.evaluate(state => (window as any).setRunnerState({ ...state, run_id: 'other-run' }), state);
    await expect(panel).toHaveCount(0);
  });
}

test('Dock disclosure survives same-run updates but isolates local job IDs across sessions', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const state = {
    run_id: 'dock-scope-a', status: 'idle', workflow_id: '', active_node_id: '',
    current_instruction: '', active_agent: '云宝助手', terminal_logs: [], changed_files: [],
    messages: [{ id: 'request-a', agent: 'User', text: '核对后台结果' }],
    bg_jobs: [{ id: 'local-job', command: 'printf A', output: '结果 A', status: 'done' }],
  };
  await page.route('**/api/**', route => route.abort());
  await page.addInitScript(value => { (window as any).initialRunnerState = value; }, state);
  await local(page, 'runner-feed', 'light', 'zh');
  const tab = page.getByTestId('dock-work-tab-background');
  const panel = page.getByTestId('dock-work-panel-background');
  const row = page.getByTestId('task-row-local-job');
  await expect(panel).toHaveCount(0);
  await tab.click();
  await row.getByRole('button', { name: /printf A/ }).click();
  await expect(row).toHaveAttribute('data-selected', 'true');
  await expect(row.locator('.g2-task-detail')).toContainText('结果 A');
  await page.evaluate(value => (window as any).setRunnerState(value), {
    ...state, bg_jobs: [{ ...state.bg_jobs[0], output: '结果 A 已补充' }],
  });
  await expect(row).toHaveAttribute('data-selected', 'true');
  await expect(row.locator('.g2-task-detail')).toContainText('结果 A 已补充');
  await tab.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(tab).toBeFocused();
  await page.evaluate(value => (window as any).setRunnerState(value), {
    ...state, agent_todos: [{ id: 'new-todo', content: '补充核验', status: 'pending' }],
  });
  await expect(page.getByTestId('dock-work-tab-todos')).toBeVisible();
  await expect(panel).toHaveCount(0);
  await tab.click();
  await expect(row).toHaveAttribute('data-selected', 'true');
  await page.evaluate(value => (window as any).setRunnerState(value), {
    ...state, run_id: 'dock-scope-b',
    messages: [{ id: 'request-b', agent: 'User', text: '另一个任务' }],
    bg_jobs: [{ id: 'local-job', command: 'printf B', output: '结果 B', status: 'done' }],
  });
  await expect(panel).toHaveCount(0);
  await tab.click();
  await expect(row).toHaveAttribute('data-selected', 'false');
  await expect(row.locator('.g2-task-detail')).toHaveCount(0);
  await expect(row).toContainText('printf B');
});

for (const panelId of ['questions', 'todos']) test(`Dock Escape closes ${panelId} without arming conversation undo`, async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const state = { run_id: 'escape-owner', status: 'idle', workflow_id: '', active_node_id: '',
    current_instruction: '', active_agent: '云宝助手', terminal_logs: [], changed_files: [],
    messages: [
      { id: 'request', agent: 'User', text: '保留这一轮任务和当前草稿' },
      { id: 'answer', agent: 'Assistant', text: '原回复仍可阅读。', questionCard: {
        questionId: 'q-escape', question: '保留什么？', status: 'answered',
        options: [{ id: 'keep', label: '保留消息' }], selectedId: 'keep', selectedLabel: '保留消息',
      } },
    ], agent_todos: [{ id: 'pending', content: '尚待核验', status: 'pending' }],
  };
  await page.route('**/api/**', route => route.abort());
  await page.addInitScript(value => { (window as any).initialRunnerState = value; }, state);
  await local(page, 'runner-feed', 'light', 'zh');
  const composer = page.getByTestId('chat-input');
  await composer.fill('未发送草稿');
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const before = await composer.boundingBox();
  const tab = page.getByTestId(`dock-work-tab-${panelId}`);
  const panel = page.getByTestId(`dock-work-panel-${panelId}`);
  for (let repeat = 0; repeat < 2; repeat++) {
    await tab.click();
    await expect(panel).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(tab).toBeFocused();
    await expect(page.locator('.u-edit-hint')).toHaveCount(0, { timeout: 1000 });
  }
  await expect(composer).toHaveValue('未发送草稿');
  expect(await composer.boundingBox()).toEqual(before);
  await expect(page.getByText('保留这一轮任务和当前草稿', { exact: true })).toBeVisible();
});

for (const panelId of ['questions', 'todos']) test(`Dock outside click preserves composer focus after closing ${panelId}`, async ({ page }) => {
  const state = { run_id: 'dock-outside-focus', status: 'idle', workflow_id: '', active_node_id: '',
    current_instruction: '', active_agent: '云宝助手', terminal_logs: [], changed_files: [],
    messages: [{ id: 'request', agent: 'User', text: '继续核验' },
      { id: 'answer', agent: 'Assistant', text: '保留原回执。', questionCard: {
        questionId: 'q-outside', question: '保留什么？', status: 'answered',
        options: [{ id: 'keep', label: '保留消息' }], selectedId: 'keep', selectedLabel: '保留消息',
      } }],
    agent_todos: [{ id: 'pending', content: '尚待核验', status: 'pending' }],
  };
  await page.route('**/api/**', route => route.abort());
  await page.addInitScript(value => { (window as any).initialRunnerState = value; }, state);
  await local(page, 'runner-feed', 'light', 'zh');
  const tab = page.getByTestId(`dock-work-tab-${panelId}`);
  const panel = page.getByTestId(`dock-work-panel-${panelId}`);
  const composer = page.getByTestId('chat-input');
  await tab.click();
  await expect(panel).toBeVisible();
  await composer.click();
  await expect(panel).toHaveCount(0);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(composer).toBeFocused({ timeout: 1000 });
  // A fill() would refocus the textarea and hide the actual pointer regression.
  await page.keyboard.type('继续核验');
  await expect(composer).toHaveValue('继续核验');
  await expect(page.locator('.u-edit-hint')).toHaveCount(0);
});

test('Dock Escape yields to IME and an already handled key', async ({ page }) => {
  const state = { run_id: 'escape-ime', status: 'idle', workflow_id: '', active_node_id: '',
    current_instruction: '', active_agent: '云宝助手', terminal_logs: [], changed_files: [],
    messages: [{ id: 'request', agent: 'User', text: '保留原消息' }],
    agent_todos: [{ id: 'pending', content: '尚待核验', status: 'pending' }],
  };
  await page.route('**/api/**', route => route.abort());
  await page.addInitScript(value => { (window as any).initialRunnerState = value; }, state);
  await local(page, 'runner-feed', 'light', 'zh');
  const tab = page.getByTestId('dock-work-tab-todos');
  const panel = page.getByTestId('dock-work-panel-todos');
  await tab.click();
  await tab.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  await expect(panel).toBeVisible();
  await tab.dispatchEvent('keydown', { key: 'Escape', keyCode: 229 });
  await expect(panel).toBeVisible();
  await tab.evaluate(element => element.addEventListener('keydown', event => event.preventDefault(), { once: true }));
  await tab.press('Escape');
  await expect(panel).toBeVisible();
  await expect(page.locator('.u-edit-hint')).toHaveCount(0, { timeout: 1000 });
  await tab.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(tab).toBeFocused();
  await expect(page.locator('.u-edit-hint')).toHaveCount(0, { timeout: 1000 });
});

test('conversation undo only accepts two unhandled Escape keys, not typing or IME', async ({ page }) => {
  const state = { run_id: 'escape-undo', status: 'idle', workflow_id: '', active_node_id: '',
    current_instruction: '', active_agent: '云宝助手', terminal_logs: [], changed_files: [],
    messages: [{ id: 'request', agent: 'User', text: '只在明确撤销时操作' },
      { id: 'answer', agent: 'Assistant', text: '保留本轮回复。' }],
  };
  await page.route('**/api/**', route => route.abort());
  await page.addInitScript(value => { (window as any).initialRunnerState = value; }, state);
  await local(page, 'runner-feed', 'light', 'zh');
  const calls: unknown[] = [];
  await page.route('**/api/yunbao/chat/undo', route => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { detail: { message: '本测试保留原会话，不撤销数据' } } });
  });
  const composer = page.getByTestId('chat-input');
  await composer.fill('正在编辑的草稿');
  await composer.press('Escape');
  await expect(page.locator('.u-edit-hint')).toHaveCount(0, { timeout: 1000 });
  await page.getByText('只在明确撤销时操作', { exact: true }).click();
  await page.locator('body').dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  await expect(page.locator('.u-edit-hint')).toHaveCount(0, { timeout: 1000 });
  await page.locator('body').evaluate(element => element.addEventListener('keydown', event => event.preventDefault(), { once: true }));
  await page.keyboard.press('Escape');
  await expect(page.locator('.u-edit-hint')).toHaveCount(0, { timeout: 1000 });
  await page.keyboard.press('Escape');
  await expect(page.locator('.u-edit-hint')).toHaveCount(1);
  expect(calls).toEqual([]);
  await page.locator('body').dispatchEvent('keydown', { key: 'Escape', repeat: true });
  await expect(page.locator('.u-edit-hint')).toHaveCount(1);
  expect(calls).toEqual([]);
  await page.keyboard.press('Escape');
  await expect.poll(() => calls).toEqual([{ run_id: state.run_id, message_id: 'request', count: 1 }]);
  await expect(page.locator('.u-edit-hint')).toHaveCount(0, { timeout: 1000 });
  await expect(composer).toHaveValue('正在编辑的草稿');
  await expect(page.getByText('保留本轮回复。', { exact: true })).toBeVisible();
});

test('A denied checklist update keeps the saved count and exposes the failed receipt', async ({ page }) => {
  const state = {
    run_id: 'denied', status: 'idle', workflow_id: '', active_node_id: '', current_instruction: '',
    active_agent: '云宝助手', terminal_logs: [], changed_files: [],
    messages: [
      { id: 'later', agent: 'User', text: '检查进度' },
      { id: 'response', agent: '云宝助手', text: '已收到工具回执。', turnId: 'later',
        toolSteps: [{ id: 'blocked', tool: 'todo_write', kind: 'other', status: 'failed',
          title: 'Update todos', arguments: { todos: [{ content: '未提交项', status: 'completed' }] },
          detail: 'attempt\n── error ──\nBlocked by ask mode' }],
        contentBlocks: [{ id: 'tool', kind: 'tool', toolStepId: 'blocked' }] },
    ],
    agent_todo_turn_ids: { one: 'previous' },
    agent_todos: [{ id: 'one', content: '原清单', status: 'in_progress' }],
  };
  await page.route('**/api/**', route => route.abort());
  await page.addInitScript(value => { (window as any).initialRunnerState = value; }, state);
  await local(page, 'runner-feed', 'light', 'zh');
  await expect(page.getByTestId('dock-work-tab-todos')).toHaveAccessibleName('上次任务进度 0/1');
  await page.getByText('工作过程', { exact: true }).click();
  const failed = page.locator('[data-tool-id="blocked"]');
  await expect(failed).toContainText('清单更新失败');
  await failed.getByTestId('tool-disclosure').click();
  await expect(failed.getByText('Blocked by ask mode', { exact: true })).toBeVisible();
  await expect(failed.getByTestId('tool-progress-chip')).toHaveCount(0);
  await expect(failed).not.toContainText('未提交项');
});

test('Dock keeps an interrupted checklist static until the active execution writes it again', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const state = {
    run_id: 'period', status: 'running', workflow_id: '', active_node_id: '', current_instruction: '',
    active_agent: '云宝助手', terminal_logs: [], changed_files: [],
    messages: [{ id: 'first', agent: 'User', text: '检查进度' }],
    assistant_stream: { turn_id: 'first', last_seq: 1, blocks: [] },
    agent_todo_turn_ids: { one: 'first', two: 'first' },
    agent_todos: [
      { id: 'one', content: '已核对', status: 'completed' },
      { id: 'two', content: '待复验', status: 'in_progress' },
    ],
  };
  await page.route('**/api/**', route => route.abort());
  await page.addInitScript(value => { (window as any).initialRunnerState = value; }, state);
  await local(page, 'runner-feed', 'light', 'zh');
  const tab = page.getByTestId('dock-work-tab-todos');
  const panel = page.getByTestId('dock-work-panel-todos');
  const update = (patch: Record<string, unknown>) => page.evaluate(
    value => (window as any).setRunnerState(value), { ...state, ...patch });
  const check = async (label: string, running: boolean) => {
    await expect(tab).toHaveAccessibleName(label + ' 1/2');
    await expect(panel).toHaveAccessibleName(label);
    await expect(panel).toContainText('待复验');
    await expect.poll(() => panel.locator('.ui-spinner').evaluate(el => el.getAnimations().length))
      .toBe(running ? 1 : 0);
  };
  await tab.click();
  await check('当前进度', true);
  await update({ status: 'awaiting_human' });
  await check('当前进度', false);
  await update({ status: 'idle', awaiting_continue: true });
  await check('上次任务进度', false);
  const followup = { assistant_stream: { turn_id: 'second', last_seq: 1, blocks: [] } };
  await update(followup);
  await check('上次任务进度', false);
  await update({ ...followup, agent_todo_turn_ids: { one: 'second', two: 'first' } });
  await check('当前进度', false);
  await expect(panel.getByText('此前记录', { exact: true })).toBeVisible();
  await expect(tab).toHaveAttribute('data-pill-priority', '0');
  await update({ ...followup, agent_todo_turn_ids: { one: 'first', two: 'second' } });
  await check('当前进度', true);
  await expect(panel.getByText('此前记录', { exact: true })).toHaveCount(0);
  await expect(tab).not.toHaveAttribute('data-pill-priority', '0');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await check('当前进度', false);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await update({ agent_todo_turn_ids: undefined });
  await check('任务清单', false);
  await update({ agent_todos: [], agent_todo_turn_ids: {} });
  await expect(tab).toHaveCount(0);
  await expect(panel).toHaveCount(0);
});

test('current Todo has one Dock owner across history, streaming and resize', async ({page}, info) => {
  const state = {run_id:'todo-owner',status:'idle',workflow_id:'',active_node_id:'',current_instruction:'',
    active_agent:'云宝助手',terminal_logs:[],changed_files:[],messages:[
      {id:'history',agent:'Assistant',text:Array.from({length:30},(_,i)=>`历史 ${i}：保留原消息内容。`).join('\n\n'),
        todoList:[{id:'old',content:'旧清单不是当前执行',status:'in_progress'}]},
      {id:'next-request',agent:'User',text:'继续检查'},
      {id:'latest',agent:'Assistant',text:'工具失败，任务尚未完成。'},
    ],agent_todos:[{id:'new',content:'当前任务仍待核验',status:'in_progress'}],
  };
  await page.addInitScript(value=>{(window as any).initialRunnerState=value;},state);
  await local(page,'runner-feed','light','zh');
  await page.locator('#sample').evaluate(el=>{(el as HTMLElement).style.width='100%';});
  const scroll=page.locator('.g2-chat-feed-scroll');
  await expect(scroll.getByTestId('todo-card-flat')).toHaveCount(0);
  await page.getByTestId('dock-work-tab-todos').click();
  await expect(page.getByTestId('dock-work-panel-todos')).toContainText('当前任务仍待核验');
  await expect(page.getByTestId('todo-card-flat')).toHaveCount(1);
  await page.getByTestId('dock-work-tab-todos').click();
  for (const width of [1100,640,390,1100]) {
    await page.setViewportSize({width,height:850});
    await expect(scroll).toContainText('工具失败，任务尚未完成。');
    await expect(scroll.getByTestId('todo-card-flat')).toHaveCount(0);
  }
  await expect.poll(()=>scroll.evaluate(el=>el.scrollHeight-el.clientHeight)).toBeGreaterThan(600);
  // Real input yields the initial history restore and layout anchor owner.
  await scroll.hover();
  await page.mouse.wheel(0, 1800);
  await expect.poll(()=>scroll.evaluate(el=>el.scrollTop)).toBeGreaterThan(600);
  const beforeScroll=await scroll.evaluate(el=>el.scrollTop);
  await scroll.hover();
  await page.mouse.wheel(0,-600);
  await expect.poll(()=>scroll.evaluate(el=>el.scrollTop)).toBeLessThan(beforeScroll-100);
  await page.screenshot({path:info.outputPath('todo-single-owner.png')});
  await page.evaluate(value=>(window as any).setRunnerState({...value,status:'running',assistant_stream:{
    turn_id:'live',last_seq:1,blocks:[{block_id:'live-answer',seq:0,kind:'answer',text:'继续检查。',sealed:false}],
  }}),state);
  await expect(scroll.getByTestId('todo-card-flat')).toHaveCount(0);
});

test('answered Questions stay in one lazy Dock panel through streaming, stop and session return', async ({page}, info) => {
  test.setTimeout(30_000);
  const card = { questionId:'ask-dock',question:'需要修正什么？',options:[],status:'answered',questions:[
    {id:'scope',question:'需要修正什么？',options:[{id:'stream',label:'流式与停止'}]},
    {id:'keep',question:'必须保留什么？',options:[{id:'data',label:'云宝自己的数据和队列'}],multiSelect:true},
  ],answers:{scope:{kind:'single',optionId:'stream'},keep:{kind:'multi',optionIds:['data']}}};
  const state = {run_id:'questions-run',status:'running',workflow_id:'',active_node_id:'',current_instruction:'',
    active_agent:'云宝助手',terminal_logs:[],changed_files:[],messages:[
      {id:'history',agent:'Assistant',text:Array.from({length:24},(_,i)=>`历史 ${i}：保持阅读位置。`).join('\n\n')},
      {id:'receipt',agent:'Assistant',text:'',contentBlocks:[{id:'receipt-block',kind:'interaction-receipt',interaction:'question',payload:card}]},
      {id:'tool-result',agent:'Assistant',text:'',toolSteps:[{id:card.questionId,tool:'ask_user',kind:'other',title:'Questions',status:'completed',
        arguments:{questions:card.questions},detail:JSON.stringify({answers:card.answers})}]},
    ],agent_todos:[{id:'check',content:'核对投影',status:'pending'}],
    assistant_stream:{turn_id:'live',last_seq:1,blocks:[{block_id:'live-answer',seq:0,kind:'answer',text:'继续核对。',sealed:false}]},
  };
  await page.addInitScript(value=>{(window as any).initialRunnerState=value;},state);
  await local(page,'runner-feed','light','zh');
  const tab=page.getByTestId('dock-work-tab-questions'),panel=page.getByTestId('dock-work-panel-questions');
  await expect(tab).toHaveText('问题(2)',{timeout:2000});
  await expect(page.getByTestId('question-receipt')).toHaveCount(0);
  // Initial scrollbar measurement animates the existing Dock gutter. Compare
  // the settled layout, not an arbitrary frame in that entrance transition.
  await expect.poll(()=>page.locator('.g2-chat-dock-shell').evaluate(el=>el.getAnimations({subtree:true})
    .filter(animation=>animation.playState==='running' && Number.isFinite(animation.effect?.getComputedTiming().endTime)).length)).toBe(0);
  const scroll=page.locator('.g2-chat-feed-scroll'),composer=page.getByTestId('chat-input');
  const top=await scroll.evaluate(el=>el.scrollTop),rect=await composer.boundingBox();
  const working=await page.getByTestId('working-indicator').elementHandle();
  await tab.click();
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('question-receipt')).toHaveCount(1);
  await expect(panel).toContainText('云宝自己的数据和队列');
  await expect(scroll.getByTestId('question-receipt')).toHaveCount(0);
  expect(await composer.boundingBox()).toEqual(rect);
  expect(await scroll.evaluate(el=>el.scrollTop)).toBe(top);
  const answer=await panel.locator('.rc-lb').first().boundingBox();
  await page.mouse.move(answer!.x+1,answer!.y+answer!.height/2);
  await page.mouse.down();
  await page.mouse.move(answer!.x+answer!.width-1,answer!.y+answer!.height/2,{steps:12});
  await page.mouse.up();
  await expect.poll(()=>page.evaluate(()=>window.getSelection()?.toString())).toContain('流式');
  await page.evaluate(()=>window.getSelection()?.removeAllRanges());
  const receipt=await panel.getByTestId('question-receipt').elementHandle();
  await page.evaluate(value=>(window as any).setRunnerState(value),{...state,assistant_stream:{...state.assistant_stream,last_seq:2,
    blocks:[{...state.assistant_stream.blocks[0],text:'继续核对。新的增量。'}]}});
  expect(await receipt!.evaluate(el=>el.isConnected)).toBe(true);
  expect(await working!.evaluate(el=>el.isConnected)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(tab).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(panel).toBeVisible();
  await page.getByTestId('dock-work-tab-todos').click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId('dock-work-panel-todos')).toBeVisible();
  await tab.click();
  const terminalReceipt=await panel.getByTestId('question-receipt').elementHandle();
  const terminal={...state,status:'idle',awaiting_continue:true,assistant_stream:null,pending_tool_steps:[]};
  await page.evaluate(value=>(window as any).setRunnerState(value),terminal);
  await expect(panel).toBeVisible();
  expect(await terminalReceipt!.evaluate(el=>el.isConnected)).toBe(true);
  await expect(panel.getByTestId('question-receipt')).toHaveCount(1);
  await expect(page.getByTestId('working-indicator')).toHaveCount(0);
  await expect(scroll.getByTestId('question-receipt')).toHaveCount(0);
  await page.screenshot({path:info.outputPath('questions-dock.png')});
  await page.evaluate(value=>(window as any).setRunnerState(value),{...terminal,run_id:'other',messages:[],agent_todos:[]});
  await expect(tab).toHaveCount(0);
  await expect(page.getByTestId('question-receipt')).toHaveCount(0);
  await page.evaluate(value=>(window as any).setRunnerState(value),terminal);
  await expect(tab).toBeVisible();
  await expect(panel).toHaveCount(0);
  await tab.click();
  await expect(panel.getByTestId('question-receipt')).toHaveCount(1);
  // A new pending question keeps its original interaction surface; history is
  // not another answer editor and cannot submit a second decision.
  await page.evaluate(value=>(window as any).setRunnerState(value),{...terminal,status:'awaiting_human',awaiting_continue:false,
    question_card:{...card,questionId:'next-question',status:'pending',answers:undefined}});
  await expect(page.getByTestId('question-card')).toHaveCount(1);
  await expect(composer).toHaveCount(0);
  await expect(tab).toHaveText('问题(2)');
});

test('long Questions history scrolls only in its bounded Dock panel on a narrow window', async ({page}) => {
  await page.setViewportSize({width:390,height:780});
  const state={run_id:'long-questions',status:'idle',workflow_id:'',active_node_id:'',current_instruction:'',active_agent:'云宝助手',
    terminal_logs:[],changed_files:[],messages:[
      {id:'history',agent:'Assistant',text:Array.from({length:20},(_,index)=>`历史消息 ${index} 保持当前位置。`).join('\n\n')},
      ...Array.from({length:20},(_,index)=>({id:`receipt-${index}`,agent:'Assistant',text:'',questionCard:{questionId:`ask-${index}`,
        question:`核对事项 ${index}`,options:[{id:'keep',label:'保留云宝的数据、队列和实际后端事实。'}],status:'answered',selectedId:'keep',
        selectedLabel:'保留云宝的数据、队列和实际后端事实。'}})),
    ]};
  await page.addInitScript(value=>{(window as any).initialRunnerState=value;},state);
  await local(page,'runner-feed','light','zh');
  await page.locator('#sample').evaluate(el=>{(el as HTMLElement).style.width='100%'});
  const tab=page.getByTestId('dock-work-tab-questions'),panel=page.getByTestId('dock-work-panel-questions');
  await expect(tab).toHaveText('问题(20)');
  await expect(page.getByTestId('question-receipt')).toHaveCount(0);
  await expect.poll(()=>page.locator('.g2-chat-dock-shell').evaluate(el=>el.getAnimations({subtree:true})
    .filter(animation=>animation.playState==='running'&&Number.isFinite(animation.effect?.getComputedTiming().endTime)).length)).toBe(0);
  const scroll=page.locator('.g2-chat-feed-scroll'),composer=page.getByTestId('chat-input');
  const top=await scroll.evaluate(el=>el.scrollTop),rect=await composer.boundingBox();
  await tab.click();
  await expect(panel.getByTestId('question-receipt')).toHaveCount(20);
  const box=(await panel.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x+box.width).toBeLessThanOrEqual(390);
  expect(box.height).toBeLessThanOrEqual(360);
  expect(box.y).toBeGreaterThanOrEqual(0);
  const body=panel.locator('.g2-dock-work-body');
  await body.hover();
  await page.mouse.wheel(0,420);
  await expect.poll(()=>body.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
  expect(await scroll.evaluate(el=>el.scrollTop)).toBe(top);
  expect(await composer.boundingBox()).toEqual(rect);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('question-receipt')).toHaveCount(0);
});

test('composer stop failure is retryable and late replies stay in their session', async ({page}) => {
  await local(page,'composer','light','zh');
  await page.evaluate(()=>(window as any).setComposerRun({currentRunId:'stop-a',isRunning:true,awaitingContinue:false}));
  const stop=page.getByTestId('chat-stop');
  const before=await stop.boundingBox();
  await stop.evaluate(element=>{(element as HTMLButtonElement).click();(element as HTMLButtonElement).click()});
  await expect(page.getByTestId('chat-stopping')).toBeDisabled();
  expect(await page.evaluate(()=>(window as any).composerStopCalls)).toEqual(['stop-a']);
  // Stop marks continuation before cleanup; that is not an idle receipt.
  await page.evaluate(()=>(window as any).setComposerRun({currentRunId:'stop-a',isRunning:true,awaitingContinue:true}));
  await expect(page.getByTestId('chat-stopping')).toBeDisabled();
  await page.evaluate(()=>(window as any).rejectComposerStop('socket unavailable'));
  await expect(page.getByRole('alert')).toContainText('socket unavailable');
  await expect(stop).toBeEnabled();
  expect(await stop.boundingBox()).toEqual(before);
  await stop.click();
  await page.evaluate(()=>(window as any).setComposerRun({currentRunId:'stop-b',isRunning:true,awaitingContinue:false}));
  await expect(stop).toBeEnabled();
  await page.evaluate(()=>(window as any).rejectComposerStop('late failure from A'));
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(stop).toBeEnabled();
  await stop.click();
  await page.evaluate(()=>(window as any).resolveComposerStop());
  // Socket send success is not a backend terminal fact.
  await expect(page.getByTestId('chat-stopping')).toBeVisible();
  await page.evaluate(()=>(window as any).setComposerRun({currentRunId:'stop-b',isRunning:false,awaitingContinue:true}));
  await expect(page.getByTestId('chat-continue')).toBeVisible();
  await expect(page.getByTestId('chat-stopping')).toHaveCount(0);
});

test('reconnected composer can retry incomplete Stop while Continue stays unavailable', async ({page}) => {
  await local(page,'composer','light','zh');
  await page.evaluate(()=>(window as any).setComposerRun({currentRunId:'stop-reconnect',isRunning:true,awaitingContinue:true}));
  await expect(page.getByTestId('chat-stop')).toBeEnabled();
  await expect(page.getByTestId('chat-continue')).toHaveCount(0);
  await page.getByTestId('chat-stop').click();
  await expect(page.getByTestId('chat-stopping')).toBeDisabled();
  expect(await page.evaluate(()=>(window as any).composerStopCalls)).toEqual(['stop-reconnect']);
  await page.evaluate(()=>(window as any).rejectComposerStop('cleanup failed'));
  await expect(page.getByRole('alert')).toContainText('cleanup failed');
  await expect(page.getByTestId('chat-stop')).toBeEnabled();
  await expect(page.getByTestId('chat-continue')).toHaveCount(0);
});

for (const theme of ['light', 'dark']) test(`file text presentation matches published geometry and tokens: ${theme}`, async ({context}, info) => {
  const reference = await context.newPage(), main = await context.newPage();
  await reference.emulateMedia({colorScheme:theme as 'light' | 'dark'});
  await main.emulateMedia({colorScheme:theme as 'light' | 'dark'});
  await official(reference, 'file-preview', theme); await local(main, 'file-preview', theme);
  // The ancestry-scroll fixture is only for the navigation test. Compare the
  // same available component width, without that extra ancestor scrollbar.
  const read = (page:Page, upstream:boolean) => page.evaluate(upstream => {
    const metric = (selector:string) => {
      const element = document.querySelector(selector)!;
      const style = getComputedStyle(element), rect = element.getBoundingClientRect();
      return {width:rect.width,height:rect.height,font:style.fontFamily,fontSize:style.fontSize,lineHeight:style.lineHeight,
        padding:style.padding,color:style.color,background:style.backgroundColor,borderRight:style.borderRight};
    };
    return {row:metric(upstream?'.hl-row':'.g2-file-preview-line'),gutter:metric(upstream?'.hl-gutter':'.g2-file-preview-gutter'),
      text:metric(upstream?'.hl-text':'.g2-file-preview-line-text')};
  }, upstream);
  await expect(reference.locator('.hl-row')).toHaveCount(100);
  const expected = await read(reference,true), actual = await read(main,false);
  await info.attach('file-text-metrics',{body:JSON.stringify({expected,actual},null,2),contentType:'application/json'});
  if (actual.row.width !== expected.row.width) {
    const ancestry = (page: Page, selector: string) => page.locator(selector).first().evaluate(element => {
      const result = [];
      for (let current: Element | null = element; current; current = current.parentElement) {
        const css = getComputedStyle(current);
        result.push({tag: current.tagName, class: current.className, rect: current.getBoundingClientRect().width,
          client: current.clientWidth, overflowX: css.overflowX, overflowY: css.overflowY, gutter: css.scrollbarGutter});
      }
      return result;
    });
    console.log(JSON.stringify({official: await ancestry(reference, '.hl-row'), local: await ancestry(main, '.g2-file-preview-line')}));
  }
  expect(actual).toEqual(expected);
});

test('file line navigation scrolls only the preview body and not the page or panel ancestor',async({page})=>{
  await local(page,'file-preview');
  await page.getByTestId('outer-scroll').evaluate(element=>{
    (element as HTMLElement).style.overflow='auto'; element.scrollTop=100;
  });
  await page.evaluate(()=>(window as any).setPreview({line:80}));
  await expect.poll(()=>page.locator('.g2-file-preview-code').evaluate(element=>element.scrollTop)).toBeGreaterThan(0);
  expect(await page.getByTestId('outer-scroll').evaluate(element=>element.scrollTop)).toBe(100);
  expect(await page.evaluate(()=>window.scrollY)).toBe(0);
});

for (const state of ['loading', 'image', 'binary'] as const) test(`file ${state} uses the published surface`, async ({context}, info) => {
  const reference=await context.newPage(), main=await context.newPage();
  await official(reference,'file-preview'); await local(main,'file-preview');
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="red"/></svg>';
  const upstream=state==='loading'?{loading:true}:state==='image'?{file:{path:'image.svg',mime:'image/svg+xml',content:svg}}:{file:{path:'file.bin',isBinary:true,content:''}};
  const localFile=state==='loading'?{loading:true}:state==='image'?{name:'image.svg',content:'',mediaSrc:'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg)}:{name:'file.bin',isBinary:true,content:''};
  await reference.evaluate(value=>(window as any).setFilePreview(value),upstream);
  await main.evaluate(value=>(window as any).setPreview(value),localFile);
  const selectors=state==='loading'?['.fp-loading','.g2-file-preview-loading']:state==='image'?['.fp-image','.g2-file-preview-image']:['.fp-binary-card','.g2-file-preview-binary-card'];
  const measure=(page:Page,selector:string)=>page.locator(selector).evaluate(element=>{
    const css=getComputedStyle(element);return Object.fromEntries(['fontSize','lineHeight','padding','gap','color','backgroundColor','borderRadius','border','maxWidth','maxHeight','objectFit'].map(key=>[key,css[key as any]]));
  });
  await expect(reference.locator(selectors[0])).toBeVisible();await expect(main.locator(selectors[1])).toBeVisible();
  expect(await measure(main,selectors[1])).toEqual(await measure(reference,selectors[0]));
  if(state==='loading') expect(await main.locator('[data-file-preview-header]').count()).toBe(0);
  await main.screenshot({path:info.outputPath('file-'+state+'.png')});
});

test('file image decode failure remains actionable and a refreshed source recovers in place', async ({page}) => {
  await local(page, 'file-preview');
  await page.evaluate(() => (window as any).setPreview({name:'image.png',content:'',mediaSrc:'data:image/png;base64,AA=='}));
  await expect(page.getByRole('alert')).toContainText('图片加载失败');
  const image = await page.locator('.g2-file-preview-image').elementHandle();
  await page.getByRole('button',{name:'刷新',exact:true}).click();
  expect(await page.evaluate(() => (window as any).refreshCount)).toBe(1);
  await page.evaluate(() => (window as any).setPreview({mediaSrc:'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="red"/></svg>')}));
  await expect.poll(() => page.locator('.g2-file-preview-image').evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(800);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await image!.evaluate(element => element === document.querySelector('.g2-file-preview-image'))).toBe(true);
  const fitWidth = await page.locator('.g2-file-preview-image').evaluate(element=>element.getBoundingClientRect().width);
  await page.getByRole('tab',{name:'原始',exact:true}).click();
  await expect(page.locator('.g2-file-preview-image')).toHaveClass(/is-actual/);
  expect(await page.locator('.g2-file-preview-image').evaluate(element=>element.getBoundingClientRect().width)).toBeGreaterThan(fitWidth);
});

test('message footer copy reports missing clipboard and rejected writes, then retries canonical text', async ({page}) => {
  test.setTimeout(30_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    (window as any).initialRunnerState = {run_id:'copy-fixture',status:'idle',messages:[
      {id:'answer-copy',agent:'Assistant',text:'保留 **Markdown** 与原始证据。',timestamp:'2026-09-22T00:00:00Z'},
    ],terminal_logs:[],changed_files:[]};
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:undefined});
  });
  await local(page,'runner-feed','light','zh');
  const copy = page.getByRole('button',{name:'复制',exact:true});
  const toast = page.locator('.g2-chat-note-toast');
  await copy.click();
  await expect(toast).toContainText('当前环境无法访问剪贴板');
  await page.evaluate(() => Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
    writeText: () => Promise.reject(new DOMException('Write permission denied','NotAllowedError')),
  }}));
  await copy.click();
  await expect(toast).toContainText('复制失败');
  await expect(toast).not.toContainText('已复制');
  await page.evaluate(() => Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
    writeText: (text:string) => {
      (window as any).copiedMessage=text;
      return new Promise<void>(resolve => { (window as any).resolveMessageCopy=resolve; });
    },
  }}));
  await copy.click();
  await expect(toast).not.toContainText('已复制');
  expect(await page.evaluate(() => (window as any).copiedMessage)).toBe('保留 **Markdown** 与原始证据。');
  await page.clock.install();
  await page.clock.pauseAt(new Date());
  await page.evaluate(() => (window as any).resolveMessageCopy());
  await expect(toast).toContainText('已复制');
  await page.clock.runFor(999);
  await expect(toast).toBeVisible();
  await page.clock.runFor(1);
  await expect(toast).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('file clipboard failure is visible without copied success',async({page})=>{
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{throw new Error('clipboard denied')}},configurable:true}));
  await local(page,'file-preview');
  await page.getByRole('button',{name:'复制路径',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('clipboard denied');
  await expect(page.getByRole('button',{name:'已复制',exact:true})).toHaveCount(0);
  expect(errors).toEqual([]);
});

for (const placement of ['inline', 'dock', 'ambiguous']) test(`foreground ${placement} click carries the rendered identity through the real Runtime Port`, async ({ page }, info) => {
  test.setTimeout(30_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const state = {
    run_id: 'foreground-click', status: 'running', messages: [], terminal_logs: [], changed_files: [],
    foreground_shell: { id: 'fg-rendered', command: 'sleep 30', title: 'sleep 30', status: 'running' },
    pending_tool_steps: (placement === 'dock' ? [] : placement === 'ambiguous' ? ['second', 'first'] : ['first'])
      .map(id => ({ id, kind: 'execute', tool: 'run_terminal_cmd', title: 'Run same command',
        arguments: { command: 'sleep 30' }, status: 'running' })),
  };
  await page.addInitScript(value => { (window as any).initialRunnerState = value; }, state);
  await local(page, 'runner-feed', 'light', 'zh');
  await page.evaluate(async () => {
    const path = '/src/services/clutchState.ts';
    const { clutchStore } = await import(path);
    // The underlying store is ahead of the rendered button. Only transport is
    // captured; the production ChatFeed, projection and Runtime Port execute.
    clutchStore.replaceState({ ...clutchStore.getSnapshot(), run_id: 'foreground-click',
      foreground_shell: { id: 'fg-newer', command: 'sleep 30', title: 'sleep 30', status: 'running' } });
    (window as any).foregroundPayloads = [];
    clutchStore.send = async (payload: unknown) => { (window as any).foregroundPayloads.push(payload); };
  });
  const action = page.getByTestId('foreground-shell-move-action');
  await expect(action).toHaveCount(1);
  expect(await action.evaluate(element => Boolean(element.closest('.dock-workbar')))).toBe(placement !== 'inline');
  await action.click();
  await expect.poll(() => page.evaluate(() => (window as any).foregroundPayloads)).toEqual([
    { action: 'move_fg_to_background', command_id: 'fg-rendered' },
  ]);
  // The command text stays identical, so wait for React to commit the new
  // identity explicitly; visibility cannot distinguish these two frames.
  await page.evaluate(value => (window as any).flushComposerUpdate(() => (window as any).setRunnerState(value)), {
    ...state, foreground_shell: { ...state.foreground_shell, id: 'fg-next' },
  });
  await expect(action).toHaveAttribute('aria-busy', 'false');
  await action.focus();
  await expect(action).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => (window as any).foregroundPayloads)).toEqual([
    { action: 'move_fg_to_background', command_id: 'fg-rendered' },
    { action: 'move_fg_to_background', command_id: 'fg-next' },
  ]);
  await page.evaluate(value => (window as any).flushComposerUpdate(() => (window as any).setRunnerState(value)), {
    ...state, foreground_shell: { command: 'sleep 30', title: 'sleep 30', status: 'running' },
  });
  await action.click();
  await expect(page.getByRole('alert')).toContainText('缺少前台命令标识');
  expect(await page.evaluate(() => (window as any).foregroundPayloads.length)).toBe(2);
  await expect(action).toBeVisible();
  await page.screenshot({ path: info.outputPath(`foreground-${placement}-identity.png`) });
  expect(errors).toEqual([]);
});

for (const presentation of ['inline', 'dock']) test(`foreground ${presentation} action waits for transport and reports failure without removing the task`, async ({page}) => {
  await local(page, 'foreground-actions');
  await page.evaluate(value => (window as any).setForegroundPresentation(value), presentation);
  const action = page.getByTestId('foreground-shell-move-action');
  await action.evaluate(element => { (element as HTMLElement).click(); (element as HTMLElement).click(); });
  await expect(action).toHaveAttribute('aria-busy', 'true');
  expect(await page.evaluate(() => (window as any).foregroundCalls)).toBe(1);
  await page.evaluate(() => (window as any).foregroundFailed());
  await expect(page.getByRole('alert')).toHaveText('transport failed');
  await expect(action).toBeVisible();
  await action.focus(); await page.keyboard.press('Enter');
  expect(await page.evaluate(() => (window as any).foregroundCalls)).toBe(2);
  await page.evaluate(() => (window as any).foregroundSent());
  await expect(action).toHaveAttribute('aria-busy', 'false');
  await expect(action).toBeVisible();
});

test('background stop waits for send, preserves backend state, reports failure and avoids duplicate clicks',async({page})=>{
  await local(page,'background-actions');
  const row=page.getByTestId('task-row-bg-1'),stop=page.getByRole('button',{name:'Stop',exact:true});
  const identity=await row.elementHandle();
  await stop.evaluate(element=>{(element as HTMLButtonElement).click();(element as HTMLButtonElement).click()});
  await expect(stop).toBeDisabled();
  await expect(row).toHaveAttribute('data-work-state','running');
  expect(await page.evaluate(()=>(window as any).stopCalls)).toEqual(['bg-1']);
  await page.evaluate(()=>(window as any).stopFailed());
  await expect(page.getByRole('alert')).toHaveText('socket unavailable');
  await expect(stop).toBeEnabled();
  await expect(row).toHaveAttribute('data-work-state','running');
  await stop.click();
  await page.evaluate(()=>(window as any).stopSent());
  await expect(stop).toBeEnabled();
  await expect(row).toHaveAttribute('data-work-state','running');
  await page.evaluate(()=>(window as any).finishBackground());
  await expect(row).toHaveAttribute('data-work-state','failed');
  await expect(stop).toHaveCount(0);
  expect(await identity!.evaluate(element=>element===document.querySelector('[data-testid="task-row-bg-1"]'))).toBe(true);
});

test('saved comment actions fit the panel width and remain individually clickable', async ({ page }, info) => {
  await page.setViewportSize({width: 1229, height: 768});
  await local(page, 'annotation-manager');
  const manager = page.locator('.g2-annotation-manager');
  const identity = await manager.elementHandle();
  for (const width of [306, 280, 520, 306]) {
    await manager.evaluate((element, value) => { element.style.width = `${value}px`; }, width);
    for (const card of await page.locator('.g2-saved-annotation').all()) {
      const boundary = await card.boundingBox();
      for (const button of await card.getByRole('button').all()) {
        const box = (await button.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(boundary!.x);
        expect(box.x + box.width).toBeLessThanOrEqual(boundary!.x + boundary!.width);
        expect(await button.evaluate(element => {
          const rect = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        })).toBe(true);
      }
    }
  }
  const first = page.locator('.g2-saved-annotation').first();
  for (const name of ['标记为已解决', '删除评论', '定位', '附到输入']) {
    await first.getByRole('button', {name, exact: true}).click();
  }
  expect(await page.evaluate(() => (window as any).annotationActions)).toEqual([
    ['toggle', 'ann-open'], ['delete', 'ann-open'], ['locate', 'ann-open'], ['attach', 'ann-open'],
  ]);
  expect(await identity!.evaluate(element => element === document.querySelector('.g2-annotation-manager'))).toBe(true);
  await page.screenshot({path: info.outputPath('comment-narrow-panel.png')});
});

test('long annotation quote keeps the editable comment visible and copies each section independently', async ({ page }) => {
  await page.setViewportSize({width: 438, height: 800});
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {configurable:true,value:{writeText:async (text:string)=>{(window as any).annotationCopies.push(text)}}}));
  await local(page, 'annotations');
  const quote=page.locator('.g2-annotation-quote');
  const editor=page.getByRole('textbox', {name:'修改第 1 条批注'});
  const geometry=await quote.evaluate(element=>{const css=getComputedStyle(element);return {height:element.getBoundingClientRect().height,lineHeight:parseFloat(css.lineHeight),weight:css.fontWeight,scroll:element.scrollHeight,client:element.clientHeight}});
  expect(geometry.height).toBeLessThanOrEqual(geometry.lineHeight*8.5);
  expect(geometry.weight).toBe('400');
  expect(geometry.scroll).toBeGreaterThan(geometry.client);
  await expect(editor).toBeInViewport();
  expect(await page.locator('.g2-composer-annotations').evaluate(element=>element.getBoundingClientRect().width)).toBeLessThanOrEqual(320);
  await page.getByRole('button',{name:'复制引用',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as any).annotationCopies[0])).toContain('**不转换 Markdown**');
  await editor.fill('修改后的评论\n不自动发送');
  await page.getByRole('button',{name:'复制评论',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as any).annotationCopies[1])).toBe('修改后的评论\n不自动发送');
  await expect.poll(()=>page.evaluate(()=>(window as any).annotationSaves)).toEqual(['修改后的评论\n不自动发送']);
  const identity=await editor.elementHandle();
  await editor.fill('再次修改');
  expect(await identity!.evaluate(element=>element===document.querySelector('.g2-annotation-input'))).toBe(true);
});

for (const theme of ['light', 'dark']) test(`annotation quote geometry and copy glyph follow the published preview in ${theme}`, async ({context}, info) => {
  const reference=await context.newPage(),main=await context.newPage();
  await official(reference,'quote',theme);
  await local(main,'annotations',theme);
  await main.evaluate(()=>Promise.all(document.getAnimations().filter(animation=>animation.effect?.getTiming().iterations!==Infinity).map(animation=>animation.finished)));
  const measure=async(page:Page,selector:string)=>page.locator(selector).first().evaluate(element=>{const css=getComputedStyle(element);return Object.fromEntries(['fontFamily','fontSize','fontWeight','lineHeight','maxHeight','whiteSpace','overflowY','scrollbarWidth'].map(key=>[key,css[key as any]]))});
  expect(await measure(main,'.g2-annotation-quote')).toEqual(await measure(reference,'.mention-tip-quote-text'));
  const glyph=async(page:Page,selector:string)=>page.locator(selector).first().evaluate(element=>({viewBox:element.getAttribute('viewBox'),body:Array.from(element.children).map(child=>child.outerHTML),width:element.getBoundingClientRect().width,height:element.getBoundingClientRect().height}));
  expect(await glyph(main,'.g2-annotation-copy svg')).toEqual(await glyph(reference,'.mention-tip-copy svg'));
  const head=await measure(main,'.g2-annotation-block-head:first-child');
  const label=await measure(reference,'.mention-tip-quote-block-label:first-child');
  expect({fontSize:head.fontSize,lineHeight:head.lineHeight}).toEqual({fontSize:label.fontSize,lineHeight:label.lineHeight});
  await main.screenshot({path:info.outputPath('annotation-editor.png')});
  await reference.screenshot({path:info.outputPath('official-quote-preview.png')});
});
for (const width of [320, 1024]) test(`2.4.0 described Select keeps content, viewport and keyboard ownership: ${width}`, async ({ context }) => {
  const reference = await context.newPage(), main = await context.newPage();
  for (const page of [reference, main]) await page.setViewportSize({width,height:700});
  await official(reference, 'select', 'light', 'zh'); await local(main, 'select', 'light', 'zh');
  const measurements = (page: Page) => page.getByRole('listbox').evaluate(menu => {
    const rect = menu.getBoundingClientRect();
    return {left:rect.left,width:rect.width,bottom:rect.bottom,
      options:[...menu.querySelectorAll('button')].map(button => ({text:button.textContent,
        height:button.getBoundingClientRect().height,align:getComputedStyle(button).alignItems,padding:getComputedStyle(button).padding})),
    };
  });
  const described = [], compact = [];
  for (const page of [reference, main]) {
    await page.bringToFront();
    await page.getByRole('combobox').click();
    await expect(page.getByRole('listbox')).toBeVisible();
    described.push(await measurements(page));
    // The published Vue Select does not focus a pointer-activated button in
    // WebKit. Compare its keyboard path with keyboard focus; Classic retains
    // its native fix so Escape cannot reach a dialog underneath the menu.
    if (page === reference) await page.getByRole('combobox').focus();
    else await expect(page.getByRole('combobox')).toBeFocused();
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
    expect(await page.evaluate(() => (window as any).selectValue)).toBe('c');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(page.getByRole('combobox')).toBeFocused();
    await page.getByRole('combobox').press('Enter'); await page.keyboard.press('Escape');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await page.evaluate(() => (window as any).setSelectOptions([{value:'a',label:'简短'}]));
    await page.getByRole('combobox').click();
    await expect(page.getByRole('listbox')).toBeVisible();
    compact.push(await measurements(page));
  }
  expect(described[1]).toEqual(described[0]);
  expect(described[1].width).toBe(Math.min(360,width-16));
  expect(compact[1].width).toBe(180);
  expect(compact[1]).toEqual(compact[0]);
});

for (const language of ['zh', 'en']) test(`2.4.0 decision cards follow their own container width: ${language}`, async ({ context }) => {
  const reference = await context.newPage(), main = await context.newPage();
  for (const page of [reference, main]) await page.setViewportSize({ width: 1440, height: 1100 });
  await official(reference, 'font-controls', 'light', language);
  await local(main, 'font-controls', 'light', language);
  for (const width of [360, 480, 640, 760]) {
    for (const page of [reference, main]) {
      await page.locator('#sample').evaluate((element, width) => { (element as HTMLElement).style.width = `${width}px`; }, width);
      await page.evaluate(() => document.fonts.ready);
    }
    for (const card of ['.appr', '.qcard']) {
      const metrics = (page: Page) => page.locator(card).evaluate(element => {
        const buttons = element.querySelector('.abtns, .qbtns')!;
        const footer = element.querySelector('.af, .qfoot')!;
        const box = element.getBoundingClientRect();
        return { container: getComputedStyle(element).containerType,
          direction: getComputedStyle(buttons).flexDirection,
          wrap: getComputedStyle(buttons).flexWrap,
          footer: getComputedStyle(footer).flexDirection,
          actions: [...buttons.querySelectorAll('button')].map(button => {
            const rect = button.getBoundingClientRect();
            return { height: Number(rect.height.toFixed(2)), outside: rect.left < box.left - 1 || rect.right > box.right + 1,
              hintIcons: [...button.querySelectorAll('.cbtn-cap svg')].map(icon => [getComputedStyle(icon).width, getComputedStyle(icon).height]),
              order: getComputedStyle(button).order };
          }),
        };
      });
      const native = await metrics(reference), current = await metrics(main);
      expect(current.container).toBe('inline-size');
      expect(current).toEqual(native);
      expect(current.actions.every(action => !action.outside)).toBe(true);
      if (width <= 640) expect(current.actions.every(action => action.height >= 46)).toBe(true);
      for (const button of await main.locator(`${card} .cbtn`).all()) {
        await button.scrollIntoViewIfNeeded();
        expect(await button.evaluate(element => {
          const rect = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
        })).toBe(true);
      }
    }
  }
});

test('2.4.0 approval keyboard protects composition focused controls and the existing dialog stack', async ({ page }) => {
  await local(page, 'font-controls', 'light', 'zh');
  await page.evaluate(() => (window as any).setDecisionMode('approval'));
  await expect(page.locator('.qcard')).toHaveCount(0);
  const decisions = () => page.evaluate(() => (window as any).decisions);
  const clear = () => page.evaluate(() => { (window as any).decisions = []; (document.activeElement as HTMLElement)?.blur(); });
  await clear(); await page.keyboard.press('Enter'); expect(await decisions()).toEqual([['approve', 'once']]);
  await clear(); await page.keyboard.press('Escape'); expect(await decisions()).toEqual([['reject']]);
  await clear();
  const mac = await page.evaluate(() => /Mac|iPod|iPhone|iPad/i.test(navigator.platform));
  await page.keyboard.press(mac ? 'Meta+Enter' : 'Control+Enter'); expect(await decisions()).toEqual([['approve', 'session']]);
  await clear();
  for (const init of [{key:'Enter',repeat:true},{key:'Enter',isComposing:true},{key:'Enter',keyCode:229},{key:'1',shiftKey:true}]) {
    await page.evaluate(init => document.dispatchEvent(new KeyboardEvent('keydown', {...init,bubbles:true,cancelable:true})), init);
  }
  expect(await decisions()).toEqual([]);
  await page.getByTestId('approval-reject').focus(); await page.keyboard.press('Enter');
  expect(await decisions()).toEqual([['reject']]);
  await clear(); await page.getByTestId('approval-feedback').click();
  const feedback = page.locator('.appr textarea'); await feedback.fill('保留反馈');
  await feedback.dispatchEvent('compositionstart');
  await feedback.dispatchEvent('keydown', {key:'Enter'});
  await feedback.dispatchEvent('keydown', {key:'Escape',keyCode:229});
  expect(await decisions()).toEqual([]); await expect(feedback).toHaveValue('保留反馈');
  await feedback.dispatchEvent('compositionend'); await feedback.press('Escape');
  await expect(feedback).toHaveCount(0); expect(await decisions()).toEqual([]);
  await page.evaluate(() => (window as any).setDecisionDialog(true));
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('1'); await page.keyboard.press('Enter'); await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0); expect(await decisions()).toEqual([]);
  const select = page.getByRole('combobox', {name:'卡片外的菜单'});
  await select.click(); await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('1'); await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0); expect(await decisions()).toEqual([]);
  await page.getByTestId('plan-card').getByRole('button', {name:'最小化审批卡'}).click();
  await clear(); await page.keyboard.press('Enter'); expect(await decisions()).toEqual([]);
});

test('2.4.0 selection stays open on unrelated scrolling and still closes on outside interaction', async ({ page }) => {
  await local(page, 'selection-actions', 'light', 'zh');
  await expect(page.locator('.sab')).toBeVisible();
  await page.evaluate(() => {
    const scroll = document.createElement('div'); scroll.id = 'unrelated-scroll';
    scroll.style.cssText = 'position:absolute;top:400px;height:80px;overflow:auto;width:200px';
    const content = document.createElement('div'); content.style.height = '800px'; scroll.appendChild(content); document.body.appendChild(scroll);
    scroll.scrollTop = 200;
  });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.locator('.sab')).toBeVisible();
  await page.locator('#unrelated-scroll').click(); await expect(page.locator('.sab')).toHaveCount(0);
});

const html = (script: string, css = '', theme = 'light') => `<!doctype html><html lang="en" data-color-scheme="${theme}"><head>
  <meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">${css}
  <style>body{margin:0;font-family:var(--font-ui)}#sample{width:min(400px,100vw);padding:0;margin:0}</style>
  </head><body><div id="sample"></div><script type="module">${script}</script></body></html>`;

test('composer quote attachments preview individually and preserve copy edit and detach associations', async ({ page }) => {
  test.setTimeout(20000);
  await page.setViewportSize({width:800,height:600});
  await page.addInitScript(() => { (window as any).quoteCopies=[]; Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(text:string)=>(window as any).quoteCopies.push(text)}}); });
  await local(page,'composer','light','zh');
  const pills=page.locator('.g2-composer-context-row .quote-pill');
  await expect(pills).toHaveCount(2,{timeout:1500});
  await pills.first().hover();
  const tip=page.getByRole('tooltip');
  await expect(tip.locator('.mention-tip-quote-text')).toHaveText('走一遍纠偏流程给你看');
  await tip.getByRole('button',{name:'复制引用',exact:true}).click();
  expect(await page.evaluate(()=>(window as any).quoteCopies)).toEqual(['走一遍纠偏流程给你看']);
  await pills.nth(1).focus();
  await expect(tip.locator('.mention-tip-quote-comment')).toHaveText('也需要走一遍');
  await page.keyboard.press('Tab');
  await expect(tip.getByRole('button',{name:'复制引用',exact:true})).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(tip).toHaveCount(0);
  await expect(pills.nth(1)).toBeFocused();
  await pills.first().click();
  const editor=page.getByRole('textbox',{name:'修改第 1 条批注'});
  await editor.fill('保留独立保存');
  await page.getByRole('button',{name:'复制评论',exact:true}).first().click();
  expect(await page.evaluate(()=>(window as any).composerActions)).toEqual([['save','first','保留独立保存']]);
  await page.getByRole('button',{name:'从本次输入移除评论',exact:true}).first().click();
  await expect(pills).toHaveCount(1);
  await expect(pills).toContainText('taskboard 支持卡片');
});

test('open quote preview closes on viewport resize without a DOM event error', async ({page}) => {
  await local(page,'composer','light','zh');
  await page.locator('.quote-pill').first().hover();
  const tip=page.getByRole('tooltip');
  await expect(tip).toHaveCount(1);
  const errors: string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.setViewportSize({width:438,height:430});
  await expect(tip).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('skill picker follows one active identity for keys hover filtering and draft insertion', async ({page}) => {
  await page.setViewportSize({width:800,height:600});
  await local(page,'composer','light','zh');
  await page.evaluate(()=>(window as any).setComposerAnnotations([]));
  const input=page.locator('.yunbao-composer-card textarea');
  await input.fill('保留原草稿 /旧 #旧');
  await page.locator('button').filter({has:page.locator('[data-icon-name="add"]')}).first().click();
  await page.getByRole('menuitem',{name:/更多/}).click();
  await page.getByRole('menuitem',{name:/调用技能/}).click();
  await page.mouse.move(0,0);
  const filter=page.getByPlaceholder('按名称筛选技能');
  await filter.fill('skill');
  const active=page.locator('.slash-item[aria-selected="true"]');
  await expect(active).toContainText('skill-00',{timeout:1000});
  await filter.press('ArrowDown');
  await expect(active).toContainText('skill-01');
  await expect(filter).toHaveAttribute('aria-activedescendant',await active.getAttribute('id') ?? 'missing-option-id');
  for(let i=0;i<12;i++) await filter.press('ArrowDown');
  await expect(active).toContainText('skill-13');
  expect(await page.locator('.slash-scroll').evaluate(element=>element.scrollTop)).toBeGreaterThan(0);
  await page.locator('.slash-item').nth(12).hover();
  await expect(active).toContainText('skill-12');
  await filter.fill('skill-19');
  await expect(active).toContainText('skill-19');
  await filter.dispatchEvent('keydown',{key:'Enter',isComposing:true});
  await expect(page.locator('.slash-menu')).toBeVisible();
  await filter.dispatchEvent('keydown',{key:'Escape',isComposing:true});
  await expect(page.locator('.slash-menu')).toBeVisible();
  await filter.press('Enter');
  await expect(input).toHaveValue('保留原草稿 /旧 #旧 /skill:skill-19 ');
  expect(await page.evaluate(()=>(window as any).composerActions)).toEqual([]);
});

test('skill picker clamps to the real anchor and preserves reachable rows after shrinking', async ({page}) => {
  await page.setViewportSize({width:800,height:600});
  await local(page,'composer','light','zh');
  await page.evaluate(()=>(window as any).setComposerAnnotations([]));
  await page.locator('button').filter({has:page.locator('[data-icon-name="add"]')}).first().click();
  await page.getByRole('menuitem',{name:/更多/}).click();
  await page.getByRole('menuitem',{name:/调用技能/}).click();
  await page.mouse.move(0,0);
  await page.getByPlaceholder('按名称筛选技能').fill('skill');
  await page.setViewportSize({width:800,height:280});
  await expect.poll(()=>page.locator('.slash-menu').evaluate(element=>element.getBoundingClientRect().top),{timeout:1000}).toBeGreaterThanOrEqual(6);
  const scroll=page.locator('.slash-scroll');
  expect(await scroll.evaluate(element=>getComputedStyle(element).maskImage)).not.toBe('none');
  await expect(page.locator('.slash-menu .scroll-thumb')).toBeVisible();
  await page.getByPlaceholder('按名称筛选技能').press('ArrowUp');
  await expect(page.locator('.slash-item[aria-selected="true"]')).toContainText('skill-19');
  expect(await scroll.evaluate(element=>element.scrollTop)).toBeGreaterThan(0);
});

test('skill rows fades and scrollbar use the published responsive geometry', async ({context}) => {
  const main=await context.newPage(),ref=await context.newPage();
  await main.setViewportSize({width:800,height:700}); await ref.setViewportSize({width:800,height:700});
  await local(main,'composer','light','zh'); await official(ref,'slash','light','zh');
  await main.evaluate(()=>(window as any).setComposerAnnotations([]));
  await main.locator('button').filter({has:main.locator('[data-icon-name="add"]')}).first().click();
  await main.getByRole('menuitem',{name:/更多/}).click();
  await main.getByRole('menuitem',{name:/调用技能/}).click();
  await main.mouse.move(0,0); await main.getByPlaceholder('按名称筛选技能').fill('skill');
  const metric=(page:Page,selector:string)=>page.locator(selector).first().evaluate(element=>{
    const css=getComputedStyle(element),rect=element.getBoundingClientRect();
    return {width:rect.width,height:rect.height,...Object.fromEntries(['fontFamily','fontSize','fontWeight','lineHeight','padding','gap','margin','color','borderRadius','maskImage','flexDirection'].map(key=>[key,css[key as any]]))};
  });
  for(const width of [800,438]) {
    await main.setViewportSize({width,height:700}); await ref.setViewportSize({width,height:700});
    const box=await main.locator('.slash-menu').evaluate(element=>({left:element.getBoundingClientRect().left,width:element.getBoundingClientRect().width}));
    await ref.locator('#slash-anchor').evaluate((element,box)=>Object.assign((element as HTMLElement).style,{left:box.left+'px',width:box.width+'px',right:'auto'}),box);
    for(const selector of ['.slash-item','.slash-name','.slash-desc','.slash-scroll','.scroll-thumb']) {
      expect(await metric(main,selector),selector).toEqual(await metric(ref,selector));
    }
    const seam=(page:Page)=>page.locator('.slash-item').evaluateAll(elements=>elements[1].getBoundingClientRect().top-elements[0].getBoundingClientRect().bottom);
    expect(await seam(main)).toBe(await seam(ref));
  }
  // Scroll the actual body with its thumb, then reach a full description by focus.
  const thumb=main.locator('.scroll-thumb'); const box=await thumb.boundingBox();
  await main.mouse.move(box!.x+1,box!.y+3); await main.mouse.down();
  await main.mouse.move(box!.x+1,box!.y+35); await main.mouse.up();
  expect(await main.locator('.slash-scroll').evaluate(element=>element.scrollTop)).toBeGreaterThan(0);
  await main.locator('.slash-item').last().focus();
  await expect(main.getByRole('tooltip')).toHaveText(pickerSkills[19].desc);
  const description=main.getByRole('tooltip').locator(':scope > div').first();
  await expect(description).toHaveCSS('overflow-y','auto',{timeout:1000});
  expect(await description.evaluate(element=>element.scrollHeight>element.clientHeight)).toBe(true);
  await description.hover();
  await main.mouse.wheel(0,300);
  await expect.poll(()=>description.evaluate(element=>element.scrollTop)).toBeGreaterThan(0);
  await expect(main.locator('.slash-menu')).toBeVisible();
});

test('annotation markers follow only visible message text and never intercept the dock or its popup', async ({page,browserName},info) => {
  await page.setViewportSize({width:1100,height:700});
  await local(page,'annotated-feed','light','zh');
  if(browserName==='webkit') info.annotations.push({type:'coverage',description:'After viewport resize the WebKit driver emits an unprevented wheel without displacement. This test exercises the input boundary plus deterministic scroll; native resize/wheel remains open.'});
  const marker=page.locator('.g2-annotation-marker');
  const positionQuote=async(offset:number)=>{
    await page.locator('.g2-chat-feed-scroll').hover({position:{x:350,y:30}});
    const delta=await page.evaluate(offset=>{
      const quote=[...document.querySelectorAll('[data-message-anchor="answer-1"] p')].find(element=>element.textContent==='注释锚点')!;
      const dock=document.querySelector('[data-chat-frame-owner="dock"]')!.getBoundingClientRect();
      return quote.getBoundingClientRect().top-(dock.top+offset);
    },offset);
    if(browserName==='webkit') {
      await page.locator('.g2-chat-feed-scroll').evaluate((element,delta)=>{
        element.dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:delta}));
        element.scrollTop+=delta;
      },delta);
    } else await page.mouse.wheel(0,delta);
    await expect.poll(()=>page.evaluate(offset=>{
      const quote=[...document.querySelectorAll('[data-message-anchor="answer-1"] p')].find(element=>element.textContent==='注释锚点')!;
      return Math.abs(quote.getBoundingClientRect().top-document.querySelector('[data-chat-frame-owner="dock"]')!.getBoundingClientRect().top-offset);
    },offset)).toBeLessThanOrEqual(1);
  };
  await expect(page.getByText('注释锚点',{exact:true})).toHaveCount(1);
  await positionQuote(-180);
  await expect(marker).toHaveCount(1);
  await positionQuote(40);
  await expect(marker).toHaveCount(0,{timeout:1000});
  await positionQuote(-60);
  await expect(marker).toHaveCount(1);
  const plus=page.locator('.yunbao-composer-card button').filter({has:page.locator('[data-icon-name="add"]')}).first();
  await plus.click();
  await expect(page.locator('.g2-composer-add-menu')).toBeVisible();
  await expect(marker).toHaveCount(0);
  await plus.click();
  await expect(marker).toHaveCount(1);
  await page.setViewportSize({width:700,height:500});
  await positionQuote(-100);
  await expect(marker).toHaveCount(1);
  await page.evaluate(()=>(window as any).setAnnotationRun('different-run'));
  await expect(marker).toHaveCount(0);
});

test('message multi selection keeps geometry counts empty actions and session scope', async ({page}) => {
  await page.setViewportSize({width:1100,height:700});
  await local(page,'annotated-feed','light','zh');
  const user=page.locator('[data-message-anchor="user-1"]');
  const scroll=page.locator('.g2-chat-feed-scroll');
  await scroll.hover({position:{x:350,y:30}});
  await page.mouse.wheel(0,-10000);
  await expect.poll(()=>scroll.evaluate(element=>element.scrollTop)).toBe(0);
  await user.hover();
  await user.getByTitle('更多操作', {exact:true}).click();
  // WebKit selects the word under a text right-click; that opens quote actions,
  // not the whole-message menu. Use the explicit menu for this multi-select test.
  const before=await user.boundingBox();
  await page.getByRole('menuitem',{name:'多选（网页 / 笔记）'}).click();
  const toolbar=page.locator('[data-message-selection-toolbar]');
  await expect(toolbar).toContainText('已选 1');
  expect(await user.boundingBox()).toEqual(before);
  await user.click();
  await expect(toolbar).toContainText('已选 0');
  await expect(toolbar.getByRole('button',{name:'生成网页'})).toBeDisabled();
  await expect(toolbar.getByRole('button',{name:'存为笔记'})).toBeDisabled();
  await user.click();
  await expect(toolbar).toContainText('已选 1');
  await page.evaluate(()=>(window as any).setAnnotationRun('different-run'));
  await expect(toolbar).toHaveCount(0);
});

test('same-session history replacement prunes removed selections without selecting restored or same-text messages', async ({page}) => {
  const messages=[{id:'select-one',agent:'User',text:'相同内容',timestamp:'2026-09-06T09:00:00Z'},
    {id:'select-two',agent:'Assistant',text:'保留的回答',timestamp:'2026-09-06T09:01:00Z'}];
  const state={run_id:'selection-history',status:'idle',workflow_id:'',active_node_id:'',current_instruction:'',active_agent:'云宝助手',
    terminal_logs:[],changed_files:[],messages};
  await page.addInitScript(state=>(window as any).initialRunnerState=state,state);
  await local(page,'runner-feed','light','zh');
  const row=page.locator('[data-message-anchor="select-one"]');
  // WebKit selects the clicked word on right-click, correctly opening the text
  // selection menu. This regression needs the whole-message action instead.
  await row.getByRole('button',{name:'更多操作',exact:true}).click();
  await page.getByRole('menuitem',{name:'多选（网页 / 笔记）'}).click();
  const toolbar=page.locator('[data-message-selection-toolbar]');
  await expect(toolbar).toContainText('已选 1');
  await page.locator('[data-message-anchor="select-two"]').click();
  await expect(toolbar).toContainText('已选 2');
  await page.evaluate(state=>(window as any).setRunnerState(state),{...state,messages:[messages[1]]});
  await expect(row).toHaveCount(0);
  await expect(toolbar).toContainText('已选 1');
  await expect(page.locator('[data-message-anchor="select-two"] [data-message-content]')).toHaveClass(/is-message-selected/);
  await page.evaluate(state=>(window as any).setRunnerState(state),{...state,messages:[{...messages[0],id:'same-text-new-id'}]});
  await expect(toolbar).toContainText('已选 0');
  await expect(toolbar.getByRole('button',{name:'生成网页'})).toBeDisabled();
  await expect(toolbar.getByRole('button',{name:'存为笔记'})).toBeDisabled();
  await page.evaluate(state=>(window as any).setRunnerState(state),state);
  await expect(toolbar).toContainText('已选 0');
  await expect(page.locator('[data-message-content].is-message-selected')).toHaveCount(0);
  await row.click();
  await expect(toolbar).toContainText('已选 1');
});

test('long tool history retains row identity and reading position while authoritative content updates', async ({page})=>{
  const messages=Array.from({length:120},(_,index)=>({
    id:`history-${index}`,agent:index%2?'Assistant':'User',
    text:index%2?`回答 ${index}\n\n保留 **Markdown** 和 [文件](docs/report.md)。\n\n| 结果 | 数量 |\n| --- | --- |\n| 已读取 | 5 |`:`检查 ${index}`,
    timestamp:`2026-09-06T09:${String(Math.floor(index/2)).padStart(2,'0')}:00Z`,
    ...(index%2?{toolSteps:Array.from({length:5},(_,tool)=>({
      id:`read-${index}-${tool}`,tool:'Read',kind:'read',title:'Read',status:'completed',
      arguments:{path:`docs/report-${tool}.md`},detail:'{}\n\n── result ──\n读取结果\n',
    }))}:{}),
  }));
  const state={run_id:'long-tool-history',status:'idle',workflow_id:'',active_node_id:'',current_instruction:'',active_agent:'云宝助手',
    terminal_logs:[],changed_files:[],messages};
  await page.addInitScript(state=>(window as any).initialRunnerState=state,state);
  await local(page,'runner-feed','light','zh');
  const scroll=page.locator('.g2-chat-feed-scroll');
  // First-open history restores to its start on the next layout frame. Read
  // with real input after that frame, not an unowned scrollTop write during hydration.
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await scroll.hover({position:{x:350,y:40}});
  await page.mouse.wheel(0,250);
  await expect.poll(()=>scroll.evaluate(element=>element.scrollTop)).toBe(250);
  const top=await scroll.evaluate(element=>element.scrollTop);
  await expect(page.locator('[data-message-anchor]')).toHaveCount(120);
  await page.evaluate(()=>{(window as any).historyRows=[...document.querySelectorAll('[data-message-anchor]')]});
  for(let pass=0;pass<3;pass++)await page.evaluate(state=>(window as any).setRunnerState(state),state);
  await page.evaluate(state=>(window as any).setRunnerState(state),{
    ...state,messages:messages.map((message,index)=>index===119?{...message,text:message.text+'\n\n权威补充结果已到达'}:message),
  });
  await expect(page.getByText('权威补充结果已到达',{exact:true})).toHaveCount(1);
  expect(await page.evaluate(()=>(window as any).historyRows.every((node:Element)=>node.isConnected
    &&document.querySelector(`[data-message-anchor="${node.getAttribute('data-message-anchor')}"]`)===node))).toBe(true);
  expect(await scroll.evaluate(element=>element.scrollTop)).toBe(top);
  await scroll.hover({position:{x:350,y:40}});
  await page.mouse.wheel(0,400);
  await expect.poll(()=>scroll.evaluate(element=>element.scrollTop)).toBeGreaterThan(top);
});

test('multiple comment editors stay inside the space above the actual composer anchor', async ({ page }, info) => {
  await page.setViewportSize({width:800,height:600});
  await local(page,'composer','light','zh');
  await page.locator('.g2-composer-context-row button').first().click();
  await page.evaluate(() => Promise.all(document.getAnimations().filter(animation=>animation.effect?.getTiming().iterations!==Infinity).map(animation=>animation.finished)));
  const panel=page.locator('.g2-composer-annotations');
  expect(await panel.evaluate(element=>element.getBoundingClientRect().top)).toBeGreaterThanOrEqual(12);
  await page.setViewportSize({width:438,height:430});
  await expect.poll(() => panel.evaluate(element=>element.getBoundingClientRect().top)).toBeGreaterThanOrEqual(12);
  await page.getByRole('textbox',{name:'修改第 2 条批注'}).scrollIntoViewIfNeeded();
  await expect(page.getByRole('textbox',{name:'修改第 2 条批注'})).toBeInViewport();
  await page.screenshot({path:info.outputPath('bounded-comment-editor.png')});
});

for (const theme of ['light','dark']) test(`composer inverse quote preview matches the published surface in ${theme}`, async ({ context }, info) => {
  const ref=await context.newPage(),main=await context.newPage();
  for (const page of [ref,main]) await page.setViewportSize({width:800,height:600});
  await official(ref,'quote',theme); await local(main,'composer',theme,'zh');
  await main.evaluate(() => (window as any).setComposerAnnotations(['first','second'].map((id,index)=>({
    id,sourceLabel:'很长的来源标题'.repeat(10),quote:'保持原文 **不转换 Markdown**。\n'.repeat(35),
    comment:(index===0?'保留云宝的独立编辑。\n':'保留云宝的独立评论。\n').repeat(12),persistedComment:'原评论',
  }))));
  const pills=main.locator('.quote-pill');
  await pills.first().hover();
  await expect(main.getByRole('tooltip')).toHaveCSS('opacity','1');
  const selectors=['.mention-tip','.mention-tip-quote-card','.mention-tip-quote-source','.mention-tip-quote-block','.mention-tip-quote-block-head','.mention-tip-quote-block-label','.mention-tip-quote-text','.mention-tip-quote-comment','.mention-tip-copy'];
  const surface=async(page:Page)=>page.evaluate(selectors=>Object.fromEntries(selectors.map(selector=>[selector,[...document.querySelectorAll(selector)].map(element=>{
    const css=getComputedStyle(element),box=element.getBoundingClientRect();
    return {width:box.width,height:box.height,...Object.fromEntries(['color','backgroundColor','fontFamily','fontSize','fontWeight','lineHeight','padding','gap','borderRadius','maxHeight','overflowY','whiteSpace'].map(key=>[key,css[key as any]]))};
  })])),selectors);
  expect(await surface(main)).toEqual(await surface(ref));
  expect(await iconSlots(main,'.mention-tip-copy svg')).toEqual(await iconSlots(ref,'.mention-tip-copy svg',['copy','copy']));
  await pills.nth(1).focus();
  await expect(main.getByRole('tooltip')).toHaveCount(1);
  await expect(main.locator('.mention-tip-quote-comment')).toContainText('保留云宝的独立评论。');
  await expect(main.getByRole('tooltip')).toHaveCSS('opacity','1');
  await main.screenshot({path:info.outputPath(`composer-quote-${theme}.png`)});
});

async function official(page: Page, component: 'select' | 'chat-pane' | 'tool-consumers' | 'thinking-detail' | 'todo' | 'tool' | 'spinner' | 'activity' | 'sequence' | 'resize' | 'markdown' | 'frontmatter' | 'composer' | 'side-composer' | 'quote' | 'slash' | 'mention-empty' | 'file-preview' | 'selection-actions' | 'question-receipt' | 'subagents' | 'subagent-panel' | 'workbar' | 'font-controls', theme = 'light', language = 'en') {
  await page.bringToFront();
  // The published module initializes its theme store on import. Set the real
  // preference before loading it, rather than letting it replace dark with system.
  await page.addInitScript(theme => localStorage.setItem('kimi-web.color-scheme',theme),theme);
  // Compare ChatPane in Yunbao's established auto-fold mode. The official
  // default is off; leaving it unset hides the TurnFold host from this test.
  if(component==='chat-pane') await page.addInitScript(()=>localStorage.setItem('kimi-web.turn-folding','1'));
  page.on('pageerror', error => console.error('official component:', error.message));
  const script = G2_LIVE_DIST_MANIFEST.artifacts.script.path;
  const css = G2_LIVE_DIST_MANIFEST.artifacts.stylesheet.path;
  // These bindings are verified against the pinned published component names.
  expect(G2_LIVE_DIST_JS).toContain('hzt=et({__name:"TodoCard"');
  expect(G2_LIVE_DIST_JS).toContain('JIt=et({__name:"TodoTool"');
  expect(G2_LIVE_DIST_JS).toContain('L5e=et({__name:"Spinner"');
  expect(G2_LIVE_DIST_JS).toContain('KTt=et({__name:"ActivityRun"');
  expect(G2_LIVE_DIST_JS.match(/Tb\.mount\("#app"\);/g)).toHaveLength(1);
  expect(G2_LIVE_DIST_JS).toContain('qO=pt(Mkt,[["__scopeId","data-v-56c1557a"]])');
  expect(G2_LIVE_DIST_JS).toContain('df=pt(e8t,[["__scopeId","data-v-e10e0375"]])');
  expect(G2_LIVE_DIST_JS).toContain('function m5t(e,t={})');
  expect(G2_LIVE_DIST_JS).toContain('GBt=et({__name:"SubagentGrid"');
  expect(G2_LIVE_DIST_JS).toContain('ECt=pt(MCt,[["__scopeId","data-v-62b1d48a"]])');
  expect(G2_LIVE_DIST_JS).toContain('Dy=et({__name:"WorkPill"');
  expect(G2_LIVE_DIST_JS).toContain('ph=pt(eke,[["__scopeId","data-v-ddf97fc4"]])');
  expect(G2_LIVE_DIST_JS).toContain('Vtt=pt(Wtt,[["__scopeId","data-v-88212169"]])');
  expect(G2_LIVE_DIST_JS).toContain('hF=pt(WNt,[["__scopeId","data-v-a06adab9"]])');
  expect(G2_LIVE_DIST_JS).toContain('rEt=pt(sEt,[["__scopeId","data-v-9abc3962"]])');
  expect(G2_LIVE_DIST_JS).toContain('V$t=pt(W$t,[["__scopeId","data-v-8de61039"]])');
  expect(G2_LIVE_DIST_JS).toContain('ZZt=pt(KZt,[["__scopeId","data-v-c6caca69"]])');
  expect(G2_LIVE_DIST_JS).toContain('yG=pt(EDt,[["__scopeId","data-v-0714828b"]])');
  const fixture = `import {fixtureSelect,fixtureMention,fixtureApproval,fixtureQuestion,fixtureFiles,fixtureWorking,fixtureComposer,fixtureFrontmatter,fixtureWorkPill,fixtureStatusDot,fixtureWorkHead,fixtureSegmented,fixtureModelKey,fixtureEffortKey,fixtureSubagents,fixtureQuestionReceipt,fixtureSlash,fixtureSelection,fixtureFilePreview,fixtureQuote,fixtureCreateApp as hk, fixtureI18n as gp, fixtureTodo as Ost, fixtureTool as LGe, fixtureSpinner as go, fixtureResize, fixtureMarkdown, fixtureActivity, fixtureFold, fixtureGroup, fixtureRef as q, fixtureNode as U, fixtureIcons} from '/${script}';
    const {fixtureChatPane,fixtureToolConsumers,fixtureThinkingDetail,fixtureToolContext,fixtureSummary}=await import('/${script}');
    gp.global.locale.value=${JSON.stringify(language)};
    const tools=q([]);window.setToolConsumers=value=>tools.value=value;
    window.openedFiles=[];window.toolSummary=(name,args,full)=>fixtureSummary(name,JSON.stringify(args),full);
    const state=q(${JSON.stringify(items)}); window.setTodos=(value)=>{state.value=value};
    const questionTool=q({id:'question-fixture',name:'AskUserQuestion',status:'ok',arg:'{}',output:[]});window.setQuestionTool=value=>{questionTool.value=value};
    const filePreview=q({file:{path:'file.txt',mime:'text/plain',languageId:'plaintext',content:Array.from({length:100},(_,i)=>'line '+(i+1)).join('\\n')}});window.setFilePreview=patch=>{filePreview.value={...filePreview.value,...patch}};
    const markdown=q('Fixture'),streaming=q(false);window.setMarkdown=(text,live=false)=>{markdown.value=text;streaming.value=live};
    const activity=q([]),sequenceLive=q(true),sequenceHasAnswer=q(false);window.setActivity=value=>{activity.value=value};window.setSequenceLive=(value,hasAnswer=false)=>{sequenceLive.value=value;sequenceHasAnswer.value=hasAnswer};
    const blocks=()=>activity.value.map(item=>item.kind==='thinking'?{kind:'thinking',thinking:item.text}:
      item.kind==='narration'?{kind:'text',text:item.text}:
      {kind:'tool',tool:{id:item.id,name:item.tool??'Read',arg:JSON.stringify(item.arguments??{file_path:item.id+'.md'}),status:item.status==='completed'?'ok':item.status==='failed'?'error':item.status,output:item.lines??['result'],media:item.media,defaultExpanded:false}});
    const component=${JSON.stringify(component)};
    const historyState=new Map();
    const selectValue=q('a'),selectOptions=q([{"value":"a","label":"自动","description":"采用已知模型声明，不代表此网关已经实测。"},{"value":"b","label":"不可用","disabled":true,"description":"当前连接不支持"},{"value":"c","label":"显式声明","description":"按当前网关实际支持的思考开关和档位配置，仅作用于此连接。","group":"连接"}]);window.setSelectOptions=value=>selectOptions.value=value;window.selectValue='a';
    const approval=q({kind:'shell',command:'printf "字体 Agent 0123"',cwd:'/fixture/字体',danger:'请核对命令'});
    window.setFontApproval=value=>approval.value=value;
    const pendingQuestion={questionId:'font-question',questions:[{id:'q1',question:'选择执行方式 Agent',body:'保留原始证据。',options:[{id:'one',label:'核对样式 Font',description:'说明文字 Chinese 0123'}],allowOther:true,otherLabel:'自定义',otherDescription:'补充要求 Other'}]};
    const fullAgents=${JSON.stringify(backgroundAgentFixture.map(card=>({id:card.id,agentId:card.id,name:card.title,state:card.status==='done'?'done':'fail',model:card.model,thinkingEffort:card.thinkingEffort,durationMs:card.durationMs,swarmIndex:card.swarmIndex})))};
    const slashActive=q(0);window.setSlashActive=value=>slashActive.value=value;
    const workbar=q({running:1,done:1,completed:false,labels:['后台任务','后台智能体','当前进度','Plan']});window.setWorkbar=patch=>{workbar.value={...workbar.value,...patch}};
    const workPills=()=>['background','subtasks','todos','plan'].map((id,index)=>U(fixtureWorkPill,{icon:['terminal','sparkles',workbar.value.completed?'check-list':'list','file-edit'][index],label:workbar.value.labels[index],'data-pill':id,'data-v-9747ac49':''},{
      default:()=>workbar.value.labels[index],meta:()=>index<2?workbar.value.running>0?U('span',{class:'dw-running','data-v-9747ac49':''},[U(fixtureStatusDot,{status:'running'}),String(workbar.value.running)]):null:index===2?U('span',{class:'dw-count','data-v-9747ac49':''},workbar.value.done+'/3'):null}));
    const app=hk({setup(){return ()=>component==='select'?U('div',{style:'position:fixed;right:18px;bottom:16px;width:180px'},[U(fixtureSelect,{'aria-label':'能力选择',modelValue:selectValue.value,options:selectOptions.value,'onUpdate:modelValue':value=>{selectValue.value=value;window.selectValue=value}})]):component==='todo'?U(Ost,{todos:state.value}):
      component==='thinking-detail'?U('div',{style:'height:300px'},[U(fixtureThinkingDetail,{text:'检查思考详情 Thinking 0123\\n保留流式正文。'})]):
      component==='tool-consumers'?U('div',{},tools.value.map(tool=>U('section',{id:tool.id,key:tool.id,style:'margin-bottom:16px'},[U(fixtureToolConsumers[tool.renderer],{tool:{id:tool.id,name:tool.name,arg:JSON.stringify(tool.args),output:tool.lines,status:tool.status==='failed'?'error':'ok',defaultExpanded:tool.open}})]))):
      component==='font-controls'?U('div',{},[
        U('section',{id:'font-approval'},[U(fixtureApproval,{block:approval.value})]),
        U('section',{id:'font-question'},[U(fixtureQuestion,{question:pendingQuestion})]),
        U('section',{id:'font-files'},[U(fixtureFiles,{changes:[{path:'docs/字体-Agent.md',added:0,removed:0,status:'modified'}],turnId:'font-turn'})]),
        U('section',{id:'font-working'},[U(fixtureWorking,{label:'工作中 Agent…'})])]):
      component==='workbar'?U('div',{class:'chat-dock'},[U('div',{class:'dock-workbar','data-v-9747ac49':'',style:'--dock-inline-left:16px;--dock-inline-right:16px'},workPills())]):
      component==='subagents'?U(fixtureSubagents,{tasks:[{id:'one',agentId:'one',name:'复核云价格与池类',meta:'读取原始材料并保留证据。',state:'done'}]}):
      component==='subagent-panel'?U('div',{class:'dock-work-panel panel-subagent','data-v-9747ac49':'',style:'left:0;right:0;bottom:0'},[
        U('div',{class:'dock-work-head','data-v-9747ac49':''},[U(fixtureWorkHead,{icon:'sparkles',title:'后台智能体',meta:'0 进行中'},{actions:()=>U(fixtureSegmented,{modelValue:'all',options:[{value:'active',label:'最近',icon:'clock'},{value:'running',label:'进行中',icon:'play'},{value:'done',label:'已完成',icon:'circle-check'},{value:'all',label:'全部',icon:'list'}]})})]),
        U('div',{class:'dock-work-body','data-v-9747ac49':''},[U(fixtureSubagents,{tasks:fullAgents,filter:'all'})])]):
      component==='question-receipt'?U(fixtureQuestionReceipt,{tool:questionTool.value}):
      component==='selection-actions'?U(fixtureSelection,{visible:true,x:200,y:80,bottom:110,quote:'保持原文',onAction:()=>{},onClose:()=>{}}):
      component==='slash'?U('div',{id:'slash-anchor',style:'position:fixed;left:24px;right:24px;bottom:24px;height:112px'},[U(fixtureSlash,{items:${JSON.stringify(pickerSkills.map(skill=>({name:skill.label,desc:skill.desc,isSkill:true})))},activeIndex:slashActive.value,onHover:value=>slashActive.value=value})]):
      component==='mention-empty'?U('div',{style:'position:fixed;left:24px;right:24px;bottom:24px;height:112px'},[U(fixtureMention,{items:[],activeIndex:0,loading:false})]):
      component==='file-preview'?U('div',{style:'height:400px'},[U(fixtureFilePreview,filePreview.value)]):
      component==='quote'?U('div',{class:'mention-tip positioned',style:'position:relative;opacity:1',ref:element=>{if(element&&!element.firstChild)element.append(fixtureQuote('保持原文 **不转换 Markdown**。\\n'.repeat(35),{source:'很长的来源标题'.repeat(10),comment:'保留云宝的独立编辑。\\n'.repeat(12),quoteLabel:'引用',commentLabel:'评论',copyLabel:'复制引用',copyCommentLabel:'复制评论'}))}}):
      component==='frontmatter'?U(fixtureFrontmatter,{source:markdown.value}):
      component==='composer'||component==='side-composer'?U(fixtureComposer,{variant:component==='side-composer'?'side-chat':undefined,hideContext:true,draftScopeKey:'ui-font-fixture'}):
      component==='markdown'?U(fixtureMarkdown,{text:markdown.value,streaming:streaming.value}):
      component==='resize'?U('div',{style:'display:flex;height:240px;padding-left:100px'},[U(fixtureResize,{storageKey:'resize-fixture',defaultWidth:100,min:50,max:300})]):
      component==='spinner'?U(go,{size:'xs',label:'Loading'}):
      component==='activity'?U(fixtureActivity,{items:blocks().map((item,sourceIndex)=>({...item,sourceIndex})),streaming:activity.value.some(item=>item.kind==='thinking'&&item.status==='running')}):
      component==='chat-pane'?U(fixtureChatPane,{turns:[{id:'fixture-turn',role:'assistant',blocks:blocks()}],sessionId:'fixture',cwd:'/fixture',turnActive:sequenceLive.value,readOnly:true,renderAllHistory:true,windowHistory:true,historyState}):
      component==='sequence'?U(fixtureFold,{items:fixtureGroup({blocks:blocks()}),live:sequenceLive.value,streamingTailIndex:sequenceLive.value?(sequenceHasAnswer.value?-1:activity.value.length-1):null}):
      U(LGe,{tool:{id:'todo-tool',name:'TodoList',status:'ok',arg:JSON.stringify({todos:state.value}),defaultExpanded:true}})}});
    app.use(gp); fixtureIcons(app); app.provide(fixtureModelKey,value=>value);app.provide(fixtureEffortKey,value=>value);app.provide(fixtureToolContext,{openFile:value=>window.openedFiles.push(value)}); app.mount('#sample'); window.unmountFixture=()=>app.unmount(); window.fixtureReady=true;`;
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://g2-reference.test') return route.abort();
    const path = url.pathname.slice(1);
    if (!path) return route.fulfill({ contentType: 'text/html', body: html(fixture, `<link rel="stylesheet" href="/${css}">`, theme) });
    if (path === script) return route.fulfill({
      contentType: 'text/javascript',
      body: G2_LIVE_DIST_JS.replace('Tb.mount("#app");', '') + '\nexport {dT as fixtureSelect, yG as fixtureMention, ZZt as fixtureApproval, V$t as fixtureQuestion, rEt as fixtureFiles, hfe as fixtureWorking, hF as fixtureComposer, Vtt as fixtureFrontmatter, Dy as fixtureWorkPill, ph as fixtureStatusDot, Fy as fixtureWorkHead, Ur as fixtureSegmented, Iv as fixtureModelKey, Tv as fixtureEffortKey, QBt as fixtureSubagents, ECt as fixtureQuestionReceipt, bG as fixtureSlash, pfe as fixtureSelection, kde as fixtureFilePreview, m5t as fixtureQuote, qO as fixtureResize, df as fixtureMarkdown};'
        + '\nexport {oF as fixtureChatPane,Jk as fixtureCreateApp, xm as fixtureI18n, pzt as fixtureTodo, XIt as fixtureTool, Wi as fixtureSpinner, efe as fixtureActivity, qMt as fixtureFold, Nkt as fixtureGroup, q as fixtureRef, j as fixtureNode, fBt as fixtureThinkingDetail, tr as fixtureToolContext, iv as fixtureSummary, S6t as fixtureWorkspaceGroup}; export const fixtureIcons=app=>app.provide(pY,e=>gbt(e)?.component); export const fixtureToolConsumers={bash:DCt,glob:p_t,grep:$_t,generic:_Z,agent:gCt,swarm:HIt,wait:sTt,plan:Yde,skill:yIt};',
    });
    if (!path.startsWith('assets/')) return route.abort();
    const mime: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
    await route.fulfill({ body: readFileSync(resolve(G2_LIVE_DIST_ROOT, path)), contentType: mime[extname(path)] ?? 'application/octet-stream' });
  });
  await page.goto('http://g2-reference.test/');
  await page.waitForFunction(() => (window as any).fixtureReady === true, undefined, {timeout: 10000});
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme',theme);
}

async function local(page: Page, component: 'select' | 'tool-consumers' | 'thinking-detail' | 'context-ring' | 'task-notes' | 'task-execution' | 'todo' | 'tool' | 'spinner' | 'queue' | 'activity' | 'runner-feed' | 'annotated-feed' | 'panel' | 'mascot' | 'resize' | 'markdown' | 'mobile-header' | 'model-controls' | 'selection-actions' | 'quick-comment' | 'annotations' | 'composer' | 'annotation-manager' | 'background-actions' | 'foreground-actions' | 'file-preview' | 'font-controls' | 'mention-empty', theme = 'light', language = 'en') {
  await page.bringToFront();
  page.on('pageerror', error => console.error('main component:', error.stack ?? error.message));
  const origin = process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000';
  const fixture = `import RefreshRuntime from '/@react-refresh';
    RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;
    window.__vite_plugin_react_preamble_installed__=true;
    const {React, createRoot, flushSync}=await import('/src/testSupport/reactFixture.ts');
    window.flushComposerUpdate=flushSync;
    const {TodoCard}=await import('/src/components/chat/TodoCard.tsx');
    const {ToolStepRenderer}=await import('/src/components/toolRenderers/ToolStepRenderer.tsx');
    const {ThinkingPanel}=await import('/src/components/chat/ThinkingPanel.tsx');
    const {G2Spinner}=await import('/src/components/ui/G2Spinner.tsx');
    const {QueuedPromptStack}=await import('/src/components/chat/QueuedPromptStack.tsx');
    const {SubmittedPromptStack}=await import('/src/components/chat/SubmittedPromptStack.tsx');
    const {ChatMessageStructuredContent}=await import('/src/components/ChatMessageStructuredContent.tsx');
    const {ChatFeed}=await import('/src/components/ChatFeed.tsx');
    const {ToolDiffPanel}=await import('/src/components/chat/ToolDiffPanel.tsx');
    const {clutchStore}=await import('/src/services/clutchState.ts');
    if(window.realInputReceiptTest)clutchStore.replaceState(window.initialRunnerState);
    const {adaptClutchStateToYunbaoRunSnapshot}=await import('/src/services/yunbaoRuntimeAdapter.ts');
    const {projectChatFeedState}=await import('/src/components/chatFeedProjection.ts');
    const {canonicalSnapshotForMessages}=await import('/src/testSupport/canonicalProjectionFixtures.ts');
    const {YunbaoHomePeek}=await import('/src/components/ui/YunbaoBrandMark.tsx');
    const {WorkspacePanelTabBar}=await import('/src/components/WorkspacePanelTabBar.tsx');
    const {WorkspacePanelLauncher}=await import('/src/components/WorkspacePanelLauncher.tsx');
    const {ResizeHandle}=await import('/src/components/ui/ResizeHandle.tsx');
    const {useResizablePanel}=await import('/src/hooks/useResizablePanel.ts');
    const {renderChatMarkdown}=await import('/src/components/chatContentRender.tsx');
    const {useWorkspacePanelState}=await import('/src/components/workspacePanelState.ts');
    const {useWorkbenchViewportState,deriveWorkbenchChromeLayout}=await import('/src/services/responsiveWorkbenchLayout.ts');
    const {LanguageProvider,translateText}=await import('/src/components/LanguageContext.tsx');
    const {G2MobileTopBar}=await import('/src/components/mobile/G2MobileTopBar.tsx');
    const {G2BottomSheet}=await import('/src/components/mobile/G2BottomSheet.tsx');
    const {ComposerRuntimeControls}=await import('/src/components/chat/ComposerRuntimeControls.tsx');
    const {SelectionActionBubble,AnnotationQuickEditor}=await import('/src/components/chat/AnnotationAffordances.tsx');
    const {ComposerAnnotationsPopover}=await import('/src/components/ComposerAnnotationsPopover.tsx');
    const {ChatInputBar}=await import('/src/components/ChatInputBar.tsx');
    const {AnnotationsManagerPanel}=await import('/src/components/chat/AnnotationsManagerPanel.tsx');
    const {TasksPane}=await import('/src/components/chat/TasksPane.tsx');
    const {ForegroundShellAction}=await import('/src/components/toolRenderers/ForegroundShellAction.tsx');
    const {G2FilePreview}=await import('/src/components/G2FilePreview.tsx');
    const {ChatContextIndicator}=await import('/src/components/chat/ChatContextIndicator.tsx');
    const {PlanCardView}=await import('/src/components/PlanCardView.tsx');
    const {QuestionCardView}=await import('/src/components/QuestionCardView.tsx');
    const {Dialog}=await import('/src/components/ui/Dialog.tsx');
    const {G2Select}=await import('/src/components/ui/G2Select.tsx');
    const {FilesChangedChips}=await import('/src/components/FilesChangedChips.tsx');
    const {WorkingIndicator}=await import('/src/components/chat/WorkingIndicator.tsx');
    const {ComposerPickerMenu,ComposerPickerState}=await import('/src/components/chat/ComposerPickerMenu.tsx');
    await import('/src/index.css');
    const root=createRoot(document.querySelector('#sample'));let open=true;
    let items=${JSON.stringify(items)}; const component=${JSON.stringify(component)};
    let tools=[];window.openedFiles=[];window.setToolConsumers=value=>{tools=value;render()};
    function SelectFixture(){
      const [value,setValue]=React.useState('a'),[options,setOptions]=React.useState([{"value":"a","label":"自动","description":"采用已知模型声明，不代表此网关已经实测。"},{"value":"b","label":"不可用","disabled":true,"description":"当前连接不支持"},{"value":"c","label":"显式声明","description":"按当前网关实际支持的思考开关和档位配置，仅作用于此连接。","group":"连接"}]);
      window.setSelectOptions=setOptions;window.selectValue=value;
      return React.createElement('div',{style:{position:'fixed',right:18,bottom:16,width:180}},React.createElement(G2Select,{ariaLabel:'能力选择',value,options,onChange:setValue}));
    }
    function FontControls(){
      const [approval,setApproval]=React.useState({kind:'shell',command:'printf "字体 Agent 0123"',cwd:'/fixture/字体',danger:'请核对命令'});
      const [mode,setMode]=React.useState('both'),[dialog,setDialog]=React.useState(false);
      window.setDecisionMode=setMode;window.setDecisionDialog=setDialog;window.decisions??=[];
      window.setFontApproval=setApproval;
      const t=key=>translateText(key,${JSON.stringify(language)});
      return React.createElement(React.Fragment,null,
        mode!=='question'?React.createElement('section',{id:'font-approval'},React.createElement(PlanCardView,{card:{id:'font-approval',status:'pending',title:'',steps:[],...approval},t,interactive:true,onApprove:scope=>window.decisions.push(['approve',scope]),onReject:()=>window.decisions.push(['reject']),onFeedback:value=>window.decisions.push(['feedback',value])})):null,
        mode!=='approval'?React.createElement('section',{id:'font-question'},React.createElement(QuestionCardView,{card:{id:'font-question',status:'pending',questions:[{id:'q1',question:'选择执行方式 Agent',body:'保留原始证据。',options:[{id:'one',label:'核对样式 Font',description:'说明文字 Chinese 0123'}],allowOther:true,otherLabel:'自定义',otherDescription:'补充要求 Other'}]},t,interactive:true,onAnswer:value=>window.decisions.push(['answer',value])})):null,
        dialog?React.createElement(Dialog,{title:'上层确认',onClose:()=>setDialog(false)},React.createElement('input',{'aria-label':'弹窗输入'})):null,
        mode==='approval'?React.createElement(G2Select,{ariaLabel:'卡片外的菜单',value:'a',options:[{value:'a',label:'A'},{value:'b',label:'B'}],onChange:()=>{}}):null,
        React.createElement('section',{id:'font-files'},React.createElement(FilesChangedChips,{paths:['docs/字体-Agent.md'],label:'1 个文件已变更'})),
        React.createElement('section',{id:'font-working'},React.createElement(WorkingIndicator,{label:'工作中 Agent…'})));
    }
    const {TaskNoteExecutionPanel}=component==='task-execution'?await import('/src/components/TaskNoteExecutionPanel.tsx'):{};
    const {projectTaskNoteExecution}=component==='task-execution'?await import('/src/components/taskNoteExecution.ts'):{};
    let executionSnapshot=canonicalSnapshotForMessages([]);
    window.setExecutionFixture=(messages,status='idle',patch={})=>{executionSnapshot=canonicalSnapshotForMessages(messages,status,patch);render()};
    window.executionSourceCalls=[];
    const {TaskNotesDetail}=component==='task-notes'?await import('/src/components/TaskNotesDetail.tsx'):{};
    const {RightPanel}=component==='task-notes'?await import('/src/components/RightPanel.tsx'):{};
    const {useTaskNoteAttention}=component==='task-notes'?await import('/src/hooks/useTaskNoteAttention.ts'):{};
    function TaskRecords(){
      const panel=useWorkspacePanelState();
      const viewport=useWorkbenchViewportState();
      const chromeLayout=deriveWorkbenchChromeLayout({...viewport,preferredSidebarOpen:true,preferredRightPanelOpen:panel.state.visible});
      const [recordRunId,setRecordRunId]=React.useState('run-a');
      const attention=useTaskNoteAttention(recordRunId,Boolean(window.taskRecordsAttention));
      const [attentionRequest,setAttentionRequest]=React.useState(null);
      const attentionRead=React.useCallback(id=>{setAttentionRequest(null);void attention.markRead(id);},[attention.markRead]);
      window.changeAttentionRun=setRecordRunId;
      const [recordModel,setRecordModel]=React.useState(window.recordModelId??'session-model');
      window.changeRecordModel=setRecordModel;
      window.recordRequests??=[];window.pendingRecordReads??=[];
      if(!('recordServerDocument' in window))window.recordServerDocument=${JSON.stringify(taskNotesFixture.document)};
      const readMaterials=React.useCallback(runId=>({runId,scope:'task',sessionTitle:'Fixture',engineLabel:'Yunbao',contextUsed:0,contextWindow:0,pendingContexts:[],messages:[{id:'material-a',author:'用户',role:'user',text:'当前会话材料',explicitContexts:[]}]}),[]);
      const locateSource=source=>{window.recordLocateCalls??=[];window.recordLocateCalls.push(source);return window.recordLocateResult??false;};
      const open=(runId='run-a')=>{setRecordRunId(runId);setAttentionRequest(attention.attention);panel.openDetail({kind:'taskNotes',runId,view:'records'});};
      window.openTaskRecords=open;window.hideTaskRecords=panel.hidePanel;window.closeTaskRecords=panel.closeDetail;
      window.refreshTaskRecordFixture=()=>panel.updateDetail({...panel.getState().detail});
      window.previewTaskRecordSource=()=>panel.openDetail({kind:'file',runId:'run-a',file:{name:'source.txt',content:'当前文件，不是历史版本'}});
      if(window.taskRecordsUseHost)return React.createElement(LanguageProvider,null,
        React.createElement('button',{onClick:()=>open()},'打开任务记录'),
        window.taskRecordsAttention?React.createElement(ChatContextIndicator,{used:100,windowSize:1000,percentage:10,estimated:false,onOpenTaskNotes:()=>open(),taskNoteAttention:Boolean(attention.attention),taskNoteAttentionError:attention.error}):null,
        React.createElement('div',{className:'g2-workbench-grid',style:{height:'calc(100vh - 40px)'}},React.createElement(React.Profiler,{id:'task-record-host',onRender:(id,phase,actualDuration)=>{window.recordCommits??=[];window.recordCommits.push({id,phase,actualDuration});}},React.createElement(RightPanel,{runStatus:'idle',commandLogs:[],isOpen:panel.state.visible,
          detail:panel.state.detail,expanded:panel.state.expanded,onToggleExpanded:panel.toggleExpanded,
          ...(window.taskRecordsRealLayout?{width:chromeLayout.rightPanelWidth||viewport.viewportWidth,compactDetail:viewport.mobile&&panel.state.visible}:{}),
          sessionRunId:recordRunId,taskNotesReading:panel.state.taskNotesReading,
          taskNotesRunId:recordRunId,taskNotesModelId:recordModel,taskNotesReadOnly:window.recordReadOnly,readTaskMaterials:readMaterials,
          taskExecutionSnapshot:window.recordExecutionMessages?canonicalSnapshotForMessages(window.recordExecutionMessages,'idle',{run_id:recordRunId}):undefined,
          taskNoteAttentionRequest:attentionRequest,onTaskNoteAttentionRead:attentionRead,
          onTaskNotesViewChange:view=>panel.updateDetail({...panel.getState().detail,view}),onLocateTaskSource:locateSource,
          onOpenTaskNotes:()=>open(),onCloseDetail:panel.closeDetail,onHide:panel.hidePanel}))));
      return React.createElement(LanguageProvider,null,
        React.createElement('div',{style:{position:'fixed',top:20,left:20}},React.createElement(ChatContextIndicator,{used:100,windowSize:1000,percentage:10,estimated:false,onOpenTaskNotes:()=>open()})),
        window.recordMaterialComposer?React.createElement(Composer):null,
        React.createElement('div',{style:{position:'fixed',top:20,bottom:window.recordMaterialComposer?240:20,right:20,width:'min(420px, calc(100vw - 80px))',display:panel.state.visible?'flex':'none',flexDirection:'column',border:'1px solid var(--yunbao-g2-line)'}},
          React.createElement(WorkspacePanelTabBar,{detail:panel.state.detail,expanded:panel.state.expanded,canExpand:true,onCloseTab:panel.closeDetail,onHide:panel.hidePanel,onToggleExpanded:panel.toggleExpanded,onOpenTaskNotes:()=>open()}),
          panel.state.detail?.kind==='taskNotes'?React.createElement(TaskNotesDetail,{key:panel.state.detail.runId,runId:panel.state.detail.runId,modelId:recordModel,view:panel.state.detail.view,active:panel.state.visible,onViewChange:view=>panel.updateDetail({...panel.getState().detail,view}),readMaterials,onLocate:locateSource,
            onDiscussMaterial:window.recordReuseActions?material=>{window.recordDiscussionMaterials??=[];window.recordDiscussionMaterials.push(material);}:undefined,
            onShareMaterial:window.recordReuseActions?(runId,material)=>{window.recordSharedMaterials??=[];window.recordSharedMaterials.push({runId,material});}:undefined}):null));
    }
    if(component==='task-notes'){
      const nativeFetch=window.fetch;
      window.fetch=(url,init)=>{
        if(!String(url).includes('/api/yunbao/task-notes/'))return nativeFetch(url,init);
        window.recordRequests??=[];window.pendingRecordReads??=[];
        window.recordRequests.push({url:String(url),method:init?.method??'GET',body:init?.body});
        if(String(url).endsWith('/attention/read')){
          window.attentionReads??=[];window.attentionReads.push({request:JSON.parse(init.body),focused:document.activeElement?.classList.contains('task-check')});
          if(window.attentionReadError)return Promise.reject(new TypeError('读取确认连接中断'));
          return Promise.resolve(Response.json({attention:null}));
        }
        if(String(url).endsWith('/attention')){
          if(window.holdAttentionReads)return new Promise(resolve=>{window.pendingAttentionReads??=[];window.pendingAttentionReads.push(value=>resolve(Response.json({attention:value})));});
          return Promise.resolve(Response.json({attention:null}));
        }
        if(String(url).endsWith('/cancel')){
          if(window.recordCancelError)return Promise.reject(new TypeError('取消连接中断'));
          if(window.holdRecordCancels)return new Promise(resolve=>{window.pendingRecordCancels??=[];window.pendingRecordCancels.push(data=>resolve(Response.json(data)));});
          return Promise.resolve(Response.json(window.recordCancelResult??{status:'cancelling'},{status:202}));
        }
        if(String(url).endsWith('/update')){
          window.recordUpdateSignals??=[];window.recordUpdateSignals.push(init.signal);
          if(window.holdRecordUpdates)return new Promise(resolve=>{window.pendingRecordUpdates??=[];window.pendingRecordUpdates.push((document,status=200)=>resolve(Response.json(status===200?{document}:{detail:{code:status===409?'UPDATE_CANCELLED':'STORAGE_FAILED',message_zh:'整理未保存'}},{status})));});
          if(window.recordUpdateError)return Promise.resolve(Response.json({detail:{code:'STORAGE_FAILED',message_zh:'整理保存失败'}},{status:503}));
          const request=JSON.parse(init.body);
          window.recordServerDocument={...window.recordServerDocument,revision:window.recordServerDocument.revision+1,last_update_request_id:request.request_id};
          return Promise.resolve(Response.json({document:window.recordServerDocument}));
        }
        if(String(url).includes('/range-options')){
          window.rangeReadSignals??=[];window.rangeReadSignals.push(init.signal);
          if(window.holdRangeReads)return new Promise(resolve=>{window.pendingRangeReads??=[];window.pendingRangeReads.push(data=>resolve(Response.json(data)));});
          if(window.rangeReadError)return Promise.resolve(Response.json({detail:{code:'SOURCE_NOT_FOUND',message_zh:'范围来源已变化，请重新读取并选择'}},{status:404}));
          return Promise.resolve(Response.json(window.rangeResponse??{run_id:'run-a',captured_at:'2026-09-24T09:00:00Z',items:[
            {message_id:'message-a',position:0,role:'User',time:'09:00',preview:'请先修复暂停问题'},
            {message_id:'message-b',position:1,role:'Assistant',time:'09:01',preview:'自动回归通过，安装尚未验证'},
          ],total:2,before_message_id:null,has_archive:false,include_archive:false,limitations:[]}));
        }
        if(String(url).includes('/diagnostics')){
          window.traceReadSignals??=[];window.traceReadSignals.push(init.signal);
          if(window.holdTraceReads)return new Promise(resolve=>{window.pendingTraceReads??=[];window.pendingTraceReads.push(data=>resolve(Response.json(data)));});
          if(window.traceReadError)return Promise.resolve(Response.json({detail:{code:'STORAGE_FAILED',message_zh:'轨迹读取失败，保留原内容'}},{status:503}));
          return Promise.resolve(Response.json(window.traceResponse??JSON.parse(JSON.stringify(${JSON.stringify(taskTraceFixture)}).replaceAll('run-diagnostic','run-a'))));
        }
        if(String(url).endsWith('/source')){
          window.sourceReadSignals??=[];window.sourceReadSignals.push(init.signal);
          if(window.holdSourceReads)return new Promise(resolve=>{window.pendingSourceReads??=[];window.pendingSourceReads.push(source=>resolve(Response.json(source)));});
          if(window.sourceReadError)return Promise.resolve(Response.json({detail:{code:'STORAGE_FAILED',message_zh:'原压缩归档损坏，请核对'}},{status:503}));
          return Promise.resolve(Response.json(window.sourceReadResponse));
        }
        if(init?.method==='POST'){
          if(window.recordSaveError)return Promise.resolve(Response.json({detail:{code:'STORAGE_FAILED',message_zh:'保存失败，请重试'}},{status:503}));
          const request=JSON.parse(init.body),base=window.recordServerDocument??{id:'doc-manual',run_id:'task-a',revision:0,entries:[],source_range:null,last_update_request_id:null};
          window.recordSaveResults??={};
          if(window.recordSaveResults[request.request_id])return Promise.resolve(Response.json(window.recordSaveResults[request.request_id]));
          const revision=base.revision+1;
          window.recordServerDocument={...base,revision,updated_at:new Date().toISOString(),entries:[...base.entries,{id:'manual-'+revision,title:request.text,task_context:{text:request.text,sources:request.sources??[],basis:'manual'},requirements:[],feedback:[],attempts:[],evidence:[],reviews:[],relations:[],origin:'manual',evolution_target:request.evolution_target??null,created_revision:revision,updated_revision:revision}]};
          const result={document:window.recordServerDocument,entry_id:'manual-'+revision};
          window.recordSaveResults[request.request_id]=result;
          if(window.recordLoseSaveResponse)return Promise.reject(new TypeError('连接中断，保存结果不确定'));
          return Promise.resolve(Response.json(result));
        }
        // Deliberately ignore AbortSignal to exercise stale-response identity too.
        if(window.recordReadError)return Promise.resolve(Response.json({detail:{code:'STORAGE_FAILED',message_zh:'读取失败，原记录仍保留'}},{status:503}));
        if(window.holdRecordReads)return new Promise(resolve=>window.pendingRecordReads.push(doc=>resolve(Response.json({document:doc,operation:null}))));
        return Promise.resolve(Response.json({document:window.recordServerDocument,operation:window.recordServerOperation??null}));
      };
    }
    let markdown='Fixture',streaming=false;window.setMarkdown=(text,live=false)=>{markdown=text;streaming=live;render()};
    function Composer(){
      const [run,setRun]=React.useState({currentRunId:window.composerRunId??'composer',isRunning:false,awaitingContinue:false});
      const [visible,setVisible]=React.useState(true);window.setComposerVisible=setVisible;
      window.setComposerRun=setRun;window.composerStopCalls??=[];
      const [annotations,setAnnotations]=React.useState([
        {id:'first',sourceLabel:'第一处原文',quote:'走一遍纠偏流程给你看',comment:'需要',persistedComment:'需要'},
        {id:'second',sourceLabel:'第二处原文',quote:'taskboard 支持卡片',comment:'也需要走一遍',persistedComment:'也需要走一遍'},
      ]),[annotationsOpen,setAnnotationsOpen]=React.useState(false);
      window.setComposerAnnotations=setAnnotations;window.composerActions??=[];
      if(!visible)return null;
      return React.createElement('div',{style:{position:'fixed',left:24,right:24,bottom:24}},React.createElement(LanguageProvider,null,React.createElement(ChatInputBar,{
        ref:value=>{window.composerHandle=value},
        ...run,isPlainLlmChat:true,permissionMode:'full',onPermissionModeChange:()=>{},
        onStopRun:()=>{window.composerStopCalls.push(run.currentRunId);return new Promise((resolve,reject)=>{window.resolveComposerStop=resolve;window.rejectComposerStop=message=>reject(new Error(message))})},
        onContinueRun:()=>{},
        skills:${JSON.stringify(pickerSkills)},
        canClearConversation:true,
        onPrepareClearConversation:()=>new Promise((resolve,reject)=>{window.resolveRecordClear=()=>resolve({document_id:'clear-doc',revision:4,entry_count:3,observation_count:2});window.rejectRecordClear=()=>reject(new Error('记录读取失败，不得清空'))}),
        onClearConversation:confirmation=>window.composerActions.push(['clear',confirmation]),
        onSendMessage:(...args)=>{window.composerActions.push(['send',...args]);if(window.composerHoldSend)return new Promise(resolve=>window.finishComposerSend=resolve);if(window.composerSendFails)return Promise.reject(new Error('发送失败，保留选材'));},
        composerAnnotations:annotations,composerAnnotationsOpen:annotationsOpen,
        onToggleComposerAnnotations:()=>setAnnotationsOpen(value=>!value),
        onChangeComposerAnnotation:(id,comment)=>setAnnotations(items=>items.map(item=>item.id===id?{...item,comment}:item)),
        onSaveComposerAnnotation:(id,comment)=>{window.composerActions.push(['save',id,comment]);setAnnotations(items=>items.map(item=>item.id===id?{...item,comment,persistedComment:comment}:item))},
        onRemoveComposerAnnotation:id=>setAnnotations(items=>items.filter(item=>item.id!==id)),
        onClearComposerAnnotations:()=>setAnnotations([]),
      })));
    }
    function RunnerFeed(){
      const [openedDiff,setOpenedDiff]=React.useState(null);
      const [snapshot,setSnapshot]=React.useState(()=>window.initialRunnerState
        ?adaptClutchStateToYunbaoRunSnapshot(window.initialRunnerState):canonicalSnapshotForMessages([]));
      const feed=React.useRef(null);
      React.useEffect(()=>window.realInputReceiptTest?clutchStore.subscribe(()=>{
        setSnapshot(previous=>adaptClutchStateToYunbaoRunSnapshot(clutchStore.getSnapshot(),previous));
      }):undefined,[]);
      window.taskSourceReveals??=[];
      window.locateTaskSource=source=>feed.current?.locateTaskSource(source,()=>window.taskSourceReveals.push(source.key));
      window.openedTaskDiffs??=[];
      window.setRunnerState=value=>{
        // The App saves through this public handle before switching sessions.
        if(value.run_id!==snapshot.runId)feed.current?.rememberScrollPosition();
        if(window.realInputReceiptTest){clutchStore.replaceState(value);return;}
        setSnapshot(previous=>adaptClutchStateToYunbaoRunSnapshot(value,previous));
      };
      const projection=React.useMemo(()=>projectChatFeedState(snapshot),[snapshot]);
      const humanAction=(action,...args)=>{
        if(!window.recordHumanTest)throw new Error('Replay must not submit a human response');
        window.humanActions??=[];window.humanActions.push({action,args});
        if(window.humanDeferred)return new Promise((resolve,reject)=>{window.humanResolve=resolve;window.humanReject=reject});
        return Promise.reject(new Error('确认传输失败，意见已保留'));
      };
      return React.createElement(LanguageProvider,null,React.createElement('div',{style:{height:600,display:'flex'}},
        React.createElement(ChatFeed,{ref:feed,projection,sessionRunId:snapshot.runId,workspaceAuthorized:true,
          onForkAtMessage:window.recordForkTest?id=>{window.forkedMessages??=[];window.forkedMessages.push(id);}:undefined,
          onApprove:(...args)=>humanAction('approve',...args),onReject:(...args)=>humanAction('reject',...args),
          onRetryWithInstructions:(...args)=>humanAction('retry',...args),
          onAnswerQuestion:(...args)=>humanAction('answer',...args),
          runtimeControls:window.steerControlsTest?{modelId:'fixture',modelLabel:'deepseek-v4-pro-0813',models:[{id:'fixture',label:'deepseek-v4-pro-0813',provider:'custom'}],effortId:'default',effortLabel:'思考',efforts:[{id:'default',label:'思考'}],agents:[],workflows:[],onSelectModel:()=>{},onSelectEffort:()=>{},onSelectAgent:()=>{},onSelectWorkflow:()=>{},onClearWorkflow:()=>{},onManageModels:()=>{},onManageAgents:()=>{},onManageWorkflows:()=>{}}:undefined,
          onContinueRun:window.recordContinueTest?queuedMessageId=>window.recordContinueCalls.push(queuedMessageId?{runId:snapshot.runId,queuedMessageId}:snapshot.runId):undefined,
          onOpenToolDiff:target=>{window.openedTaskDiffs.push(target);setOpenedDiff(target)},
          onSendMessage:(...args)=>{if(!window.recordSendTest)throw new Error('Replay must not send model requests');window.recordSendCalls??=[];window.recordSendCalls.push(args);if(window.recordSendDeferred)return new Promise((resolve,reject)=>{window.recordSendResolve=resolve;window.recordSendReject=()=>reject(new Error('接收结果未知，请核对后重试'))});if(window.recordSendFail)return Promise.reject(new Error('传输结果未知，请重试原材料'));return true;},
          onPermissionModeChange:()=>{throw new Error('Replay must not change permissions')},onDismissSlashNotice:()=>{}}),
        openedDiff?.kind==='edit'?React.createElement(ToolDiffPanel,{target:openedDiff,t:key=>key}):null));
    }
    function AnnotatedFeed(){
      const messages=[{id:'user-1',agent:'User',text:'审查展示',timestamp:'2026-09-06T09:00:00Z'},
        {id:'answer-1',agent:'云宝助手',text:Array.from({length:18},(_,i)=>'前置第 '+i+' 段：核验展示。').join('\\n\\n')+'\\n\\n注释锚点\\n\\n'+Array.from({length:32},(_,i)=>'后续第 '+i+' 段：核验展示。').join('\\n\\n'),timestamp:'2026-09-06T09:01:00Z'}];
      const [runId,setRunId]=React.useState('annotated-run');window.setAnnotationRun=setRunId;
      const projection=React.useMemo(()=>projectChatFeedState(canonicalSnapshotForMessages(messages,'idle',{run_id:runId})),[runId]);
      return React.createElement(LanguageProvider,null,React.createElement('div',{style:{position:'fixed',inset:'48px 0 0',display:'flex'}},
        React.createElement(ChatFeed,{projection,sessionRunId:runId,workspacePath:'fixture',workspaceAuthorized:true,
          onSendMessage:()=>{throw new Error('Annotation fixture must not send a request')},onPermissionModeChange:()=>{},onDismissSlashNotice:()=>{}})));
    }
    function MobileHeader(){
      const [destination,setDestination]=React.useState(null);
      const [labels,setLabels]=React.useState({workspaceName:'豆包项目目录',sessionTitle:'Ctyun-AI-Toolkit'});
      window.setMobileHeaderLabels=setLabels;
      return React.createElement('div',{className:'g2-app-root'},React.createElement('div',{className:'g2-workbench-grid','data-mobile-shell':true},
        React.createElement(G2MobileTopBar,{...labels,sessionCount:6,
          onOpenSwitcher:()=>setDestination('项目与会话'),onOpenSettings:()=>setDestination('移动端设置')}),
        React.createElement('main',{className:'g2-workbench-conversation'},'Conversation'),
        React.createElement(G2BottomSheet,{open:destination!==null,label:destination||'',onClose:()=>setDestination(null)},destination)));
    }
    function Resize(){
      const [width,setWidth]=React.useState(100);
      const resize=useResizablePanel({storageKey:'resize-fixture',defaultWidth:100,min:50,max:300,width,onWidthChange:setWidth});
      return React.createElement('div',{style:{display:'flex',height:240,paddingLeft:100}},React.createElement(ResizeHandle,{ariaLabel:'Resize',dragging:resize.dragging,onPointerDown:resize.onPointerDown}));
    }
    function ModelControls(){
      const [modelId,setModelId]=React.useState('glm-5.2');
      const [effortId,setEffortId]=React.useState('');
      const efforts=modelId==='glm-5.3'
        ? [{id:'',label:'默认'},{id:'low',label:'低'},{id:'high',label:'高'},{id:'max',label:'最大'}]
        : [{id:'off',label:'关闭'},{id:'on',label:'开启'}];
      return React.createElement('div',{style:{height:'560px',display:'flex',alignItems:'flex-end'}},
        React.createElement('div',{style:{position:'relative',width:'100%',height:'80px',display:'flex',alignItems:'flex-end',justifyContent:'flex-end'}},
          React.createElement(ComposerRuntimeControls,{contract:{
            modelId,modelLabel:modelId,modelSelectable:true,
            models:[{id:'glm-5.2',label:'glm-5.2',provider:'CUSTOM'},{id:'glm-5.3',label:'glm-5.3',provider:'CUSTOM'}],
            effortId:efforts.some(item=>item.id===effortId)?effortId:efforts[0].id,effortLabel:'思考',efforts,effortSelectable:true,
            branchLabel:'main',agentId:'yunbao',agentLabel:'云宝助手',agents:[],workflowId:'',workflowLabel:'—',workflows:[],
            onSelectModel:id=>{setModelId(id);setEffortId('')},onSelectEffort:setEffortId,
            onSelectAgent:()=>{},onSelectWorkflow:()=>{},onClearWorkflow:()=>{},
            onManageModels:()=>{},onManageAgents:()=>{},onManageWorkflows:()=>{},
          }})));
    }
    function Panel(){
      const panel=useWorkspacePanelState(true);window.panel=panel;
      const actions={onOpenAnnotations:()=>panel.openDetail({kind:'annotations'}),onOpenSideChat:()=>panel.openDetail({kind:'sideChat',runId:'run-one'})};
      return React.createElement(React.Fragment,null,
        React.createElement('button',{onClick:panel.showPanel},'Show panel'),
        panel.state.visible?React.createElement('section',{'data-testid':'panel'},
          React.createElement(WorkspacePanelTabBar,{detail:panel.state.detail,expanded:panel.state.expanded,canExpand:!panel.state.compact,onCloseTab:panel.closeDetail,onHide:panel.hidePanel,onToggleExpanded:panel.toggleExpanded,...actions}),
          panel.state.detail?React.createElement('output',{'data-file-content':panel.state.detail.kind==='file'?panel.state.detail.file.content:undefined},panel.state.detail.kind):React.createElement(WorkspacePanelLauncher,actions)):null);
    }
    window.selectionCalls=[];
    window.annotationSaves=[];window.annotationCopies=[];
    window.stopCalls=[];
    function FilePreview(){
      const [file,setFile]=React.useState({name:'file.txt',content:Array.from({length:100},(_,i)=>'line '+(i+1)).join('\\n')});
      window.setPreview=patch=>setFile(value=>({...value,...patch}));window.refreshCount=0;
      return React.createElement('div',{'data-testid':'outer-scroll',style:{height:200,overflow:'visible'}},
        React.createElement('div',{style:{height:100}}),React.createElement('div',{style:{height:400}},
          React.createElement(G2FilePreview,{file,onRefresh:()=>{window.refreshCount+=1}})),React.createElement('div',{style:{height:100}}));
    }
    function BackgroundActions(){
      const [rows,setRows]=React.useState([{id:'bg-1',title:'Real background task',state:'running',canStop:true}]);
      window.finishBackground=()=>setRows([{id:'bg-1',title:'Real background task',state:'failed',canStop:false}]);
      return React.createElement(TasksPane,{rows,t:key=>key,onStop:id=>{window.stopCalls.push(id);return new Promise((resolve,reject)=>{window.stopSent=resolve;window.stopFailed=()=>reject(new Error('socket unavailable'))})}});
    }
    function ForegroundActions(){
      const [presentation,setPresentation]=React.useState('inline');
      window.setForegroundPresentation=setPresentation;
      window.foregroundCalls ??= 0;
      return React.createElement(ForegroundShellAction,{command:'sleep 10',label:'Move to background',presentation,
        onMoveToBackground:()=>{window.foregroundCalls+=1;return new Promise((resolve,reject)=>{window.foregroundSent=resolve;window.foregroundFailed=()=>reject(new Error('transport failed'))})}});
    }
    function Annotations(){
      const [annotation,setAnnotation]=React.useState({id:'ann-one',sourceLabel:'很长的来源标题'.repeat(10),quote:'保持原文 **不转换 Markdown**。\\n'.repeat(35),comment:'保留云宝的独立编辑。\\n'.repeat(12),persistedComment:'原评论'});
      return React.createElement('div',{style:{position:'relative',marginTop:'600px',height:'1px'}},React.createElement(ComposerAnnotationsPopover,{
        annotations:[annotation],onChange:(_,comment)=>setAnnotation(value=>({...value,comment})),
        onSave:(_,comment)=>{window.annotationSaves.push(comment);setAnnotation(value=>({...value,persistedComment:comment}))},onRemove:()=>{},
      }));
    }
    function QuickComment(){
      const [value,setValue]=React.useState(''),[busy,setBusy]=React.useState(false),[error,setError]=React.useState(null);
      const [visible,setVisible]=React.useState(true);
      window.commentSubmissions??=[];
      window.commentFailure=()=>{setBusy(false);setError('保存失败，请重试')};
      return visible?React.createElement(AnnotationQuickEditor,{x:200,y:window.innerHeight-30,quote:'原文',value,busy,error,
        onChange:setValue,onCancel:()=>setVisible(false),onSubmit:()=>{window.commentSubmissions.push(value);setBusy(true)}}):null;
    }
    function SelectionActions(){
      const [visible,setVisible]=React.useState(true);
      const [outcome,setOutcome]=React.useState('');
      window.reopenSelection=()=>setVisible(true);
      const finish=value=>{window.selectionCalls.push(value);setOutcome(value)};
      return React.createElement('div',{style:{minHeight:'180px'}},
        React.createElement('output',{'data-testid':'selection-outcome',style:{display:'block',minHeight:'20px'}},outcome),
        visible?React.createElement(SelectionActionBubble,{
          x:200,y:80,bottom:112,quote:'选中的消息',focusOnOpen:true,
          onAddComment:value=>finish('comment:'+value),
          onAskInSideChat:()=>finish('side-chat'),
          onAddToConversation:()=>finish('add-to-conversation'),
          onClose:()=>setVisible(false),
        }):null);
    }
    let activity=[],answer='',runStatus='running';
    window.activityToolLookups=0;
    window.setActivity=(value,text='',status='running')=>{activity=value;answer=text;runStatus=status;render()};
    function activityProps(){
      const snapshot=canonicalSnapshotForMessages([], runStatus, {
        assistant_stream:{last_seq:activity.length+answer.length,blocks:[...activity.map(item=>item.kind==='thinking'||item.kind==='narration'?{block_id:'block-'+item.id,kind:item.kind,text:item.text,sealed:item.status!=='running'}:{block_id:'block-'+item.id,kind:'tool',tool_step_id:item.id,sealed:item.status!=='running'}),...(answer?[{block_id:'answer',kind:'answer',text:answer,sealed:false}]:[])]},
        pending_tool_steps:activity.filter(item=>item.kind!=='thinking'&&item.kind!=='narration').map(item=>({id:item.id,tool:item.tool??'Read',kind:item.toolKind??'read',status:item.status,title:item.tool??'Read',arguments:item.arguments??{file_path:item.id+'.md'},output:item.lines??['result'],detail:item.detail}))
      });
      const presentation=projectChatFeedState(snapshot).presentationRows.find(row=>row.kind==='turn'&&row.orderedPresentation)?.orderedPresentation;
      return {presentation,t:key=>translateText(key,${JSON.stringify(language)}),renderOrderedText:text=>renderChatMarkdown(text),resolveAgentTaskId:()=>{window.activityToolLookups+=1;return undefined}};
    }
    let submittedQueue=[],queue=['one','two','three','four'].map(id=>({id,text:'同一内容',sourceText:'同一内容',attachments:[]})),queueSteerAvailable=true,queueStatus='running',queueAwaitingContinue=false;
    window.queueCalls=[];window.setQueue=ids=>{queue=ids.map(id=>({id,text:'同一内容',sourceText:'同一内容',attachments:[]}));render()};
    window.setQueueState=state=>{const projection=projectChatFeedState(canonicalSnapshotForMessages([],state.status,state));queue=projection.queuedPrompts;submittedQueue=projection.submittedPrompts;queueSteerAvailable=projection.chatSteerAvailable;queueStatus=state.status;queueAwaitingContinue=Boolean(state.awaiting_continue);render()};
    const queueAction=(action,value)=>{window.queueCalls.push({action,value});return new Promise((resolve,reject)=>{window.resolveQueueAction=resolve;window.rejectQueueAction=reject})};
    function QueueFixture(props){return React.createElement(React.Fragment,null,
      React.createElement(SubmittedPromptStack,{...props,items:submittedQueue,onResume:item=>queueAction('resume',item.id)}),
      React.createElement(QueuedPromptStack,{...props,onResume:submittedQueue.length?undefined:props.onResume}));}
    window.fixtureCommits=0;
    function render(){
      if(component==='thinking-detail'){root.render(React.createElement(LanguageProvider,null,React.createElement('div',{style:{height:300}},React.createElement(ThinkingPanel,{text:'检查思考详情 Thinking 0123\\n保留流式正文。'}))));return}
      if(component==='tool-consumers'){root.render(React.createElement('div',null,tools.map(tool=>React.createElement('section',{key:tool.id,id:tool.id,style:{marginBottom:16}},React.createElement(ToolStepRenderer,{
        step:tool.step??{id:tool.id,tool:tool.name,kind:'other',status:tool.status??'completed',title:tool.name,arguments:tool.args,output:tool.lines,detail:JSON.stringify(tool.args)+'\\n── '+(tool.status==='failed'?'error':'result')+' ──\\n'+tool.lines.join('\\n')},
        open:tool.open,workspaceRunId:tool.runId,onToggle:()=>{tool.open=!tool.open;render()},t:key=>translateText(key,${JSON.stringify(language)}),onOpenFile:(path,line)=>window.openedFiles.push({path,...(line?{line}:{})}),
      })))));return}
      if(component==='annotation-manager'){
        window.annotationActions=[];
        root.render(React.createElement(AnnotationsManagerPanel,{
          records:['open','resolved'].map(status=>({id:'ann-'+status,workspace:'fixture',source_type:'message',run_id:'run-one',message_id:'msg-one',note_path:'',quote:'云宝独立评论',comment:'保留数据关联与全部操作',status,range_start:null,range_end:null,created_at:'2026-09-06T06:00:00Z',updated_at:'2026-09-06T06:00:00Z'})),
          retentionDays:3,busy:false,error:null,onRetentionChange:()=>{},
          onToggleStatus:record=>window.annotationActions.push(['toggle',record.id]),onDelete:id=>window.annotationActions.push(['delete',id]),
          onLocate:record=>window.annotationActions.push(['locate',record.id]),onAttach:id=>window.annotationActions.push(['attach',id]),
        }));return;
      }
      if(component==='context-ring'){
        window.recordOpenCount??=0;window.recordSubmitCount??=0;
        root.render(React.createElement('form',{onSubmit:e=>{e.preventDefault();window.recordSubmitCount++}},
          React.createElement(ChatContextIndicator,{used:0,windowSize:0,percentage:0,estimated:false,onOpenTaskNotes:()=>window.recordOpenCount++})));return;
      }
      if(component==='task-notes'){root.render(React.createElement(TaskRecords));return}
      if(component==='task-execution'){
        window.executionProjection=projectTaskNoteExecution(executionSnapshot);
        root.render(React.createElement('div',{className:'task-evolution',style:{fontSize:'var(--yunbao-product-text-body)',padding:16}},
          React.createElement(TaskNoteExecutionPanel,{execution:window.executionProjection,following:false,onFollow:()=>{},
            onSource:source=>window.executionSourceCalls.push(source)})));return;
      }
      if(component==='mobile-header'){root.render(React.createElement(MobileHeader));return}
      if(component==='model-controls'){root.render(React.createElement(ModelControls));return}
      if(component==='markdown'){root.render(renderChatMarkdown(markdown,{}, {streaming}));return}
      if(component==='select'){root.render(React.createElement(SelectFixture));return}
      if(component==='font-controls'){root.render(React.createElement(FontControls));return}
      if(component==='mention-empty'){root.render(React.createElement('div',{style:{position:'fixed',left:24,right:24,bottom:24,height:112}},
        React.createElement(ComposerPickerMenu,{variant:'mention',title:'文件'},React.createElement(ComposerPickerState,null,'没有匹配的文件'))));return}
      if(component==='resize'){root.render(React.createElement(Resize));return}
      if(component==='panel'){root.render(React.createElement(LanguageProvider,null,React.createElement(Panel)));return}
      if(component==='selection-actions'){root.render(React.createElement(SelectionActions));return}
      if(component==='quick-comment'){root.render(React.createElement(QuickComment));return}
      if(component==='annotations'){root.render(React.createElement(Annotations));return}
      if(component==='composer'){root.render(React.createElement(window.composerStrict?React.StrictMode:React.Fragment,null,React.createElement(Composer)));return}
      if(component==='background-actions'){root.render(React.createElement(BackgroundActions));return}
      if(component==='foreground-actions'){root.render(React.createElement(ForegroundActions));return}
      if(component==='file-preview'){root.render(React.createElement(FilePreview));return}
      if(component==='runner-feed'){root.render(React.createElement(RunnerFeed));return}
      if(component==='annotated-feed'){root.render(React.createElement(AnnotatedFeed));return}
      if(component==='activity'&&activity.length===0){root.render(null);return}
      if(component==='mascot'){root.render(React.createElement(YunbaoHomePeek));return}
      root.render(React.createElement(React.Profiler,{id:'fixture',onRender:()=>{window.fixtureCommits+=1}},React.createElement(component==='activity'?ChatMessageStructuredContent:component==='queue'?QueueFixture:component==='todo'?TodoCard:component==='spinner'?G2Spinner:ToolStepRenderer,
      component==='activity'?activityProps():component==='queue'?{items:queue,steerAvailable:queueSteerAvailable,status:queueStatus,awaitingContinue:queueAwaitingContinue,onResume:item=>queueAction('resume',item.id),onEdit:item=>queueAction('edit',item.id),onRemove:id=>queueAction('remove',id),onSteer:item=>queueAction('steer',item.id),onReorder:ids=>queueAction('reorder',ids)}:
      component==='todo'?{todos:items.map(i=>({id:i.id,content:i.title,status:i.status==='done'?'completed':i.status})),t:k=>k}:
      component==='spinner'?{size:'xs',label:'Loading'}:
      {step:{id:'todo-tool',tool:'TodoList',kind:'todo',status:'completed',title:'Todo',arguments:{todos:items}},
       open,onToggle:()=>{open=!open;render()},t:k=>k})));}
    window.setTodos=(value)=>{items=value;render()};window.unmountFixture=()=>root.unmount();render();window.fixtureReady=true;`;
  await page.route('**/__component_fixture', route => route.fulfill({ contentType: 'text/html', body: html(fixture, '', theme) }));
  await useProductionCss(page);
  if (component === 'panel' || component === 'composer' || component === 'task-notes' || component === 'thinking-detail') await page.route('**/api/preferences/language', route => route.fulfill({json:{active_language:language}}));
  if (component === 'runner-feed' || component === 'annotated-feed') await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    // The real command owner reads saved identity when the fixture only owns a
    // local React snapshot. These fixtures explicitly exercise Clutch tasks.
    if (/^\/api\/runs\/[^/]+\/runtime$/u.test(path)) return route.fulfill({json:{
      run_id: decodeURIComponent(path.split('/')[3]), runtime: 'clutch', runtime_ref: null,
    }});
    if (path === '/api/preferences/language') return route.fulfill({json:{active_language:'zh'}});
    if (path === '/api/yunbao/annotations/settings') return route.fulfill({json:{retention_days:0}});
    if (path === '/api/yunbao/annotations') return route.fulfill({json:{annotations:component==='annotated-feed'?[{
      id:'ann-1',workspace:'fixture',source_type:'message',run_id:'annotated-run',message_id:'answer-1',note_path:'',quote:'注释锚点',comment:'一条独立评论',status:'open',range_start:null,range_end:null,created_at:'2026-09-06T09:00:00Z',updated_at:'2026-09-06T09:00:00Z',
    }]:[]}});
    return route.abort();
  });
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/__component_fixture`);
  await page.waitForFunction(() => (window as any).fixtureReady === true, undefined, {timeout: 10000});
  if (component !== 'activity' && component !== 'tool-consumers') await page.locator('#sample > *').first().waitFor();
  await page.evaluate(() => document.fonts.ready);
}

async function useProductionCss(page: Page) {
  if (process.env.G2_TEST_PRODUCTION_CSS !== '1') return;
  const index = readFileSync(resolve(process.cwd(), '../apps/desktop/dist/index.html'), 'utf8');
  const css = index.match(/href="\.\/(assets\/index-[^"]+\.css)"/)![1];
  await page.route('**/src/index.css', route => route.fulfill({
    contentType: 'text/javascript',
    body: `const style=document.createElement('style');style.textContent=${JSON.stringify(readFileSync(resolve(process.cwd(), '../apps/desktop/dist', css), 'utf8'))};document.head.append(style);`,
  }));
}

test('task records circle opens once by pointer and keyboard without submitting the Composer', async ({ page }) => {
  await local(page, 'context-ring');
  const trigger = page.getByRole('button', { name: /打开任务记录/ });
  await page.mouse.move(0, 0);
  await trigger.hover();
  await expect(page.getByRole('tooltip')).toContainText('暂无用量');
  await trigger.click();
  await trigger.focus();
  await trigger.press('Enter');
  await trigger.press('Space');
  expect(await page.evaluate(() => (window as any).recordOpenCount)).toBe(3);
  expect(await page.evaluate(() => (window as any).recordSubmitCount)).toBe(0);
  await expect(trigger.locator('svg')).toHaveCSS('width', '16px');
  await expect(trigger.locator('svg')).toHaveCSS('height', '16px');
});

for (const theme of ['light', 'dark']) test(`task execution readable headings keep live detail and source identity: ${theme}`, async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', route => route.abort());
  await local(page, 'task-execution', theme, 'zh');
  await page.locator('#sample').evaluate(el => { (el as HTMLElement).style.width = '100%'; });
  const title = '核对简报的受众、比较依据与待确认事项，保留来源和已有成果，不把整理初稿当作负责人已认可建议';
  const text = `### **${title}**\n\n**结果与边界**：初稿已整理，但建议顺序和数据口径仍待确认。`;
  const user = { id: 'user', agent: 'User', text: '请保留比较依据，给出清楚的建议和待确认项。' };
  await page.evaluate(({ user, text }) => (window as any).setExecutionFixture([user], 'running', {
    assistant_stream: { turn_id: 'user', execution_steps: 1, last_seq: 1, blocks: [
      { block_id: 'answer', seq: 0, kind: 'answer', text, sealed: false },
    ] },
  }), { user, text });
  const round = page.locator('[data-execution-current] .task-execution-round');
  const heading = round.locator('.task-execution-copy > strong');
  const toggle = round.locator('.task-execution-toggle');
  await expect(heading).toHaveText(title);
  await expect(round).toHaveAttribute('data-state', 'running');
  const measurements = [];
  for (const width of [360, 980]) for (const fontSize of [14, 18]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(async ({size, theme}) => {
      const {applyDocumentAppearance} = await import('/src/services/documentAppearance.ts');
      applyDocumentAppearance(document.documentElement,size === 14 ? 'medium' : 'xlarge','macos',theme);
      await document.fonts.ready;
    }, {size:fontSize,theme});
    const size = await heading.evaluate(el => {
      const css = getComputedStyle(el), rect = el.getBoundingClientRect();
      return { height: rect.height, lineHeight: parseFloat(css.lineHeight), fontSize: parseFloat(css.fontSize),
        weight: css.fontWeight, clamp: css.webkitLineClamp,
        expectedWeight: css.getPropertyValue('--yunbao-g2-weight-section').trim(),
        overflow: document.documentElement.scrollWidth > innerWidth };
    });
    expect(size.fontSize).toBe(fontSize);
    expect(size.weight).toBe(size.expectedWeight);
    expect(size.clamp).toBe('2');
    expect(size.height).toBeLessThanOrEqual(size.lineHeight * 2 + 1);
    expect(size.overflow).toBe(false);
    measurements.push({ width, ...size });
    await page.locator('.task-execution').screenshot({ path: info.outputPath(`execution-${theme}-${width}-${fontSize}.png`) });
  }
  await page.setViewportSize({ width: 360, height: 800 });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const item = round.locator('[data-execution-item][data-role="assistant"]');
  await expect(item).toContainText('结果与边界');
  const originalItem = await item.elementHandle();
  const activityKey = await page.evaluate(() => (window as any).executionProjection.activityKey);
  const updatedText = text + '\n下一步只补数据口径核对。';
  await page.evaluate(({ user, text }) => (window as any).setExecutionFixture([user], 'running', {
    assistant_stream: { turn_id: 'user', execution_steps: 1, last_seq: 2, blocks: [
      { block_id: 'answer', seq: 0, kind: 'answer', text, sealed: false },
    ] },
  }), { user, text: updatedText });
  await expect(item).toContainText('下一步只补');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(await item.evaluate((el, original) => el === original, originalItem)).toBe(true);
  expect(await page.evaluate(() => (window as any).executionProjection.activityKey)).toBe(activityKey);
  await item.getByRole('button', { name: /^定位助手内容/ }).click();
  expect(await page.evaluate(() => (window as any).executionSourceCalls)).toEqual([{
    key: { kind: 'block', run_id: 'run-test-canonical', message_id: 'live:user', block_id: 'answer' }, excerpt: updatedText,
  }]);
  await page.evaluate(({ user, text }) => (window as any).setExecutionFixture([
    user, { id: 'answer', agent: '云宝', turnId: 'user', text, executionSteps: 1 },
  ]), { user, text: updatedText });
  await expect(round).toHaveAttribute('data-state', 'recorded');
  await expect(heading).toHaveText(title);
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  // Recorded is the quiet state. Only running, waiting or failed work carries a state label.
  await expect(round.locator('.task-execution-state')).toHaveCount(0);
  await page.locator('.task-execution').screenshot({ path: info.outputPath(`execution-expanded-${theme}.png`) });
  await info.attach('heading-layout.json', { body: JSON.stringify(measurements), contentType: 'application/json' });
  expect(errors).toEqual([]);
});

for (const theme of ['light', 'dark']) test(`trace source comments preserve identity and explicit reuse: ${theme}`, async ({ page }, info) => {
  const writes: any[] = [], reads: string[] = [];
  let saved: any[] = [], failSave = true;
  await page.route('**/api/yunbao/annotations**', route => {
    const request = route.request();
    if (request.method() === 'GET') {
      reads.push(request.url()); return route.fulfill({ json: { annotations: saved } });
    }
    const body = request.postDataJSON(); writes.push(body);
    if (failSave) return route.fulfill({ status: 503, json: { detail: '保存暂不可用' } });
    const annotation = { ...body, id: 'trace-comment', workspace: '', status: 'open', created_at: '2026-09-19T00:00:00Z', updated_at: '2026-09-19T00:00:00Z' };
    saved = [annotation]; return route.fulfill({ json: { annotation } });
  });
  await page.setViewportSize({ width: 460, height: 740 });
  await page.addInitScript(() => { (window as any).recordReuseActions = true; });
  await local(page, 'task-notes', theme, 'zh');
  const key = { kind: 'tool', run_id: 'run-a', turn_id: 'turn-a', tool_id: 'same-id' };
  await page.evaluate(key => { (window as any).sourceReadResponse = { key, text: '失败，仍缺安装验证', data: {}, limitations: [] }; }, key);
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  const failed = page.locator('[data-task-trace-position]').filter({ hasText: 'm-failed' });
  await failed.getByRole('button', { name: /助手内容/ }).click();
  await failed.locator('.task-trace-source').filter({ hasText: 'read_skill' }).getByRole('button', { name: '查看来源', exact: true }).click();
  const detail = page.getByRole('region', { name: '来源证据', exact: true });
  const content = detail.locator('[data-task-record-comment-content]');
  await expect(content).toBeVisible();
  expect(reads).toEqual([]);
  await content.evaluate(el => {
    const node = el.querySelector('code')!;
    const range = document.createRange(); range.selectNodeContents(node);
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
  });
  await content.dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: '评论', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '评论所选内容' });
  await editor.getByPlaceholder('添加评论…').fill('不能把声明当验证');
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await expect(editor).toContainText('保存暂不可用');
  await expect(editor.getByPlaceholder('添加评论…')).toHaveValue('不能把声明当验证');
  const originalContent = await content.elementHandle();
  await page.evaluate(() => { (window as any).sourceReadResponse.data.verificationReport = {
    title: '原验证结果', conclusion: 'failed', steps: [{ name: '安装验证', status: 'failed' }],
  }; });
  await page.evaluate(() => (window as any).hideTaskRecords());
  await expect(editor).not.toBeVisible();
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  await expect(editor.getByPlaceholder('添加评论…')).toHaveValue('不能把声明当验证');
  await expect(detail).toContainText('原验证结果');
  expect(await content.evaluate((node, original) => node === original, originalContent)).toBe(true);
  await page.evaluate(() => { (window as any).sourceReadResponse.data = {}; (window as any).hideTaskRecords(); });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  await expect(detail).not.toContainText('原验证结果');
  await expect(editor.getByPlaceholder('添加评论…')).toHaveValue('不能把声明当验证');
  expect(await content.evaluate((node, original) => node === original, originalContent)).toBe(true);
  failSave = false;
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await expect(editor).toHaveCount(0);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toMatchObject({ source_type: 'trace', run_id: 'run-a', message_id: '', trace_source: key, quote: '失败，仍缺安装验证', anchor_kind: 'dom-text-v1' });
  expect(JSON.parse(new URL(reads[0]).searchParams.get('trace_source')!)).toEqual(key);
  const card = detail.locator('.g2-saved-annotation');
  await expect(card).toContainText('不能把声明当验证');
  await card.getByRole('button', { name: '定位', exact: true }).click();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('失败，仍缺安装验证');
  await page.evaluate(() => { (window as any).sourceReadResponse.text = '来源已经变化，旧内容：失败，仍缺安装验证'; (window as any).hideTaskRecords(); });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  await expect(content).toContainText('来源已经变化');
  await card.getByRole('button', { name: '定位', exact: true }).click();
  await expect(detail).toContainText('原选段已变化');
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('');
  await page.screenshot({ path: info.outputPath(`trace-comment-${theme}.png`) });
  await card.getByRole('button', { name: '附到输入', exact: true }).click();
  const preview = page.getByRole('dialog', { name: '任务轨迹 · 选材' });
  await expect(preview).toContainText('不能把声明当验证');
  await preview.getByRole('button', { name: '选择其他对话' }).click();
  const material = await page.evaluate(() => (window as any).recordSharedMaterials[0].material);
  expect(material.experience.context).toMatchObject({ kind: 'trace', run_id: 'run-a' });
  expect(material.experience.sources).toContainEqual({ key, excerpt: '失败，仍缺安装验证' });
  expect(material.experience.sources).toContainEqual({ key: { kind: 'annotation', annotation_id: 'trace-comment' }, excerpt: '不能把声明当验证' });
  expect(await page.evaluate(() => (window as any).recordRequests.some((r: any) => /observations|update|cancel/.test(r.url)))).toBe(false);
});

test('task record relations follow exact targets without recursive expansion or losing the root focus', async ({ page }, info) => {
  const record = structuredClone(taskNotesFixture.document);
  const current = record.entries[0];
  current.title = '暂停问题再次出现';
  current.relations = [{ kind: 'recurrence_of', entry_id: 'old' }];
  const old = { ...structuredClone(current), id: 'old', title: '最初的暂停反馈', origin: 'manual', relations: [{ kind: 'responds_to', entry_id: current.id }] };
  old.reviews.at(-1).state = 'open';
  record.entries = [current, old];
  await page.addInitScript(record => { (window as any).recordServerDocument = record; }, record);
  await local(page, 'task-notes', 'light', 'zh');
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordItems(page);
  const row = page.locator('[data-task-note-entry]').first();
  await row.locator(':scope > details > summary').click();
  const relation = row.locator('details').filter({ has: page.locator('summary').filter({ hasText: /^事项关系/ }) }).last();
  await expect(relation).not.toContainText('最初的暂停反馈');
  await relation.locator(':scope > summary').click();
  await expect(relation).toContainText('本事项 → 再次出现，关联 →');
  await expect(relation).toContainText('归纳关系，需核对依据');
  await expect(relation).toContainText('原事项记录判断 · 未解决');
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.method === 'POST').length)).toBe(0);
  const key = (id: string) => ({ kind: 'entry', run_id: record.run_id, document_id: record.id, entry_id: id });
  await page.evaluate(value => { (window as any).sourceReadResponse = value; }, { key: key('old'), text: '', data: { entry: old, revision: record.revision }, limitations: [] });
  const trigger = relation.getByRole('button', { name: '查看关联事项' });
  await trigger.click();
  const detail = page.getByRole('region', { name: '来源证据' });
  await expect(detail).toContainText('最初的暂停反馈');
  const next = detail.locator('details').filter({ has: page.locator('summary').filter({ hasText: /^事项关系/ }) }).last();
  await expect(next.getByRole('button')).toHaveCount(0);
  await next.locator(':scope > summary').click();
  await expect(next).toContainText('人工关联');
  await page.evaluate(value => { (window as any).sourceReadResponse = value; }, { key: key(current.id), text: '', data: { entry: current, revision: record.revision }, limitations: [] });
  await next.getByRole('button', { name: '查看关联事项' }).click();
  await expect(detail).toContainText('暂停问题再次出现');
  await page.getByRole('button', { name: '返回概况', exact: true }).click();
  await expect(trigger).toBeFocused();
  await expect(relation).toHaveAttribute('open');
  await page.setViewportSize({ width: 390, height: 740 });
  await trigger.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('record-relations-light.png') });
  expect(await relation.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const posts = await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.method === 'POST'));
  expect(posts.map((r: any) => JSON.parse(r.body))).toEqual([key('old'), key(current.id)]);
  expect(posts.every((r: any) => r.url.endsWith('/source'))).toBe(true);
});

test('task records trace links exact feedback to readable evidence without changing execution facts', async ({ page }, info) => {
  const record = structuredClone(taskNotesFixture.document);
  const entry = record.entries[0];
  const source = { key: { kind: 'message', run_id: 'run-a', message_id: 'm-failed' }, excerpt: '原始失败' };
  entry.feedback[1].sources = [source, source];
  entry.feedback[1].text = '继续只授权执行，不确认修复';
  entry.evidence = [{ id: 'evidence-A', kind: 'tool_result', outcome: 'failed', scope: 'A 的自动测试', basis: 'source', text: '退出码 1，暂停仍失败', sources: [source] }];
  entry.reviews = [{ ...entry.reviews[0], state: 'needs_check', evidence_ids: ['evidence-A'], sources: [source] }];
  await page.addInitScript(record => { (window as any).recordServerDocument = record; }, record);
  await page.setViewportSize({ width: 460, height: 740 });
  await local(page, 'task-notes', 'light', 'zh');
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  const failed = page.locator('[data-task-trace-position]').filter({ hasText: 'm-failed' });
  await failed.getByRole('button', { name: /助手内容/ }).click();
  const disclosure = failed.locator('details').filter({ has: page.locator('summary').filter({ hasText: /^记录关联/ }) }).first();
  await expect(disclosure).not.toContainText('继续只授权执行');
  const requestCount = await page.evaluate(() => (window as any).recordRequests.length);
  await disclosure.locator(':scope > summary').focus();
  await disclosure.locator(':scope > summary').press('Enter');
  await expect(disclosure).toContainText('授权继续');
  await expect(disclosure).toContainText('工具结果 · 失败 · A 的自动测试');
  await expect(disclosure).toContainText('当前记录判断 · 待核验');
  expect(await page.evaluate(() => (window as any).recordRequests.length)).toBe(requestCount);
  await expect(failed.locator('.task-trace-signals')).toContainText('失败 1');
  await disclosure.getByRole('button', { name: '查看完整事项与依据' }).first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('trace-record-links-light.png') });
  const key = { kind: 'entry', run_id: 'run-a', document_id: record.id, entry_id: entry.id };
  await page.evaluate(value => { (window as any).sourceReadResponse = value; }, { key, text: '', data: { entry }, limitations: [] });
  const trigger = disclosure.getByRole('button', { name: '查看完整事项与依据' }).first();
  await trigger.click();
  const reader = page.getByRole('region', { name: '来源证据' });
  await expect(reader).toBeVisible();
  const review = reader.locator('section').filter({ has: page.locator('h4').filter({ hasText: '当前判断与剩余疑问' }) });
  const evidence = review.locator('details').filter({ has: page.locator('summary').filter({ hasText: /^关联证据/ }) });
  await expect(evidence).not.toContainText('退出码 1');
  await evidence.locator('summary').click();
  await expect(evidence).toContainText('退出码 1，暂停仍失败');
  await expect(evidence).toContainText('工具结果 · 失败 · A 的自动测试');
  await page.evaluate(() => { document.documentElement.setAttribute('data-color-scheme', 'dark'); });
  await page.screenshot({ path: info.outputPath('record-linked-evidence-dark.png') });
  await page.getByRole('button', { name: '返回复盘', exact: true }).click();
  await expect(trigger).toBeFocused();
  await expect(disclosure).toHaveAttribute('open');
  expect(await failed.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const posts = await page.evaluate(() => (window as any).recordRequests.filter((request: any) => request.method === 'POST'));
  expect(posts).toHaveLength(1); // The existing read-only source endpoint uses POST for its scoped key.
  expect(posts[0].url).toMatch(/\/task-notes\/run-a\/source$/);
  expect(JSON.parse(posts[0].body)).toEqual(key);
});

test('task records trace is an explicit secondary read and does not replace the reader', async ({ page }) => {
  await local(page, 'task-notes', 'light', 'zh');
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordItems(page);
  await expect(page.locator('[data-task-note-entry]').first()).toBeVisible();
  expect(await page.evaluate(() => (window as any).recordRequests.some((r:any)=>r.url.includes('/diagnostics')))).toBe(false);
  await expect(page.getByRole('tab', { name: '复盘', exact: true })).toBeVisible({ timeout: 2000 });
  await openRecordItems(page);
  const row = page.locator('[data-task-note-entry]').first();
  const rowNode = await row.elementHandle();
  await row.locator(':scope > details > summary').click();
  await row.locator(':scope > label').click();
  await page.getByRole('button', { name: '添加观察', exact: true }).click();
  await page.getByLabel(/^人工观察/).fill('不能用成功 Todo 核销失败');
  await openRecordIndex(page);
  const trace = page.getByRole('region', {name:'任务轨迹',exact:true});
  await expect(trace).toContainText('6 个消息位置');
  await expect(trace.getByRole('group', {name:'消息位置概览'}).getByRole('button')).toHaveCount(6);
  await trace.locator('summary').filter({hasText:'工具统计'}).click();
  await expect(trace).toContainText('33.3%');
  await expect(trace).toContainText('后续无关成功不核销原失败');
  const failed = trace.locator('[data-task-trace-position]').filter({hasText:'m-failed'});
  await failed.getByRole('button', {name:/助手内容/}).click();
  await expect(failed.locator('.task-trace-source')).toHaveCount(3); // message plus 2 calls, no block aliases
  await expect(failed).toContainText('失败');
  await expect(failed).toContainText('已完成');
  await expect(trace.locator('pre')).toHaveCount(0);
  const call = failed.locator('.task-trace-source').filter({hasText:'read_skill'});
  await page.evaluate(source => { (window as any).sourceReadResponse=source; }, { ...taskTraceFixture.sources.find((s:any)=>s.key.kind==='tool'&&s.key.tool_id==='same-id'),
    key:{kind:'tool',run_id:'run-a',turn_id:'turn-a',tool_id:'same-id'} });
  const trigger = call.getByRole('button', {name:'查看来源',exact:true});
  const traceNode = await failed.elementHandle();
  await trigger.click();
  await expect(page.getByRole('region',{name:'来源证据'})).toBeVisible();
  await page.getByRole('button',{name:'返回复盘',exact:true}).click();
  await expect(trigger).toBeFocused();
  expect(await traceNode!.evaluate(el=>el===document.querySelector('[data-trace-selected="true"]')?.closest('li'))).toBe(true);
  await page.getByRole('button', { name: '会话材料', exact: true }).click();
  await openRecordIndex(page);
  expect(await page.evaluate(()=>(window as any).recordRequests.filter((r:any)=>r.url.includes('/diagnostics')).length)).toBe(1);
  await page.getByRole('tablist',{name:'任务记录视图'}).getByRole('tab',{name:'概况',exact:true}).click();
  expect(await rowNode!.evaluate(el=>el===document.querySelector('[data-task-note-entry]'))).toBe(true);
  await expect(row.getByRole('checkbox')).toBeChecked();
  await expect(page.getByLabel(/^人工观察/)).toHaveValue('不能用成功 Todo 核销失败');
  expect(await page.evaluate(()=>(window as any).recordRequests.some((r:any)=>/observations|update|cancel/.test(r.url)))).toBe(false);
});

for (const theme of ['light', 'dark']) test(`task records result previews retain failures and independent card heights: ${theme}`, async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.addInitScript(() => { const w = window as any; w.taskRecordsUseHost = true; w.taskRecordsRealLayout = true; });
  await local(page, 'task-notes', theme, 'zh');
  await page.locator('#sample').evaluate(el => { (el as HTMLElement).style.width = '100%'; });
  await page.evaluate(async () => {
    const w = window as any;
    const { researchWritingDocument } = await import('/src/testSupport/taskNoteResearchFixture.ts');
    const record = JSON.parse(JSON.stringify(researchWritingDocument).replaceAll('research-writing-example', 'run-a'));
    const entry = record.entries[0];
    const failed = { ...entry.evidence[0], id: 'later-failed-check', kind: 'human_check', outcome: 'failed',
      scope: '后续人工核验：第三个方案的数据口径尚未确认，不能合并为同口径排名。' };
    entry.evidence.push(failed);
    record.evolution.nodes.find((node: any) => node.id === 'draft').reports[0].evidence_refs.push({ entry_id: entry.id, evidence_id: failed.id });
    w.recordServerDocument = record;
    w.originalRecord = JSON.stringify(record);
  });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await page.locator('.g2-workspace-panel').getByRole('button', { name: /^(Expand|展开)$/ }).click();
  const tabs = page.getByRole('tablist', { name: '任务记录视图' });
  for (const view of ['概况', '脉络']) {
    await tabs.getByRole('tab', { name: view, exact: true }).click();
    await page.screenshot({ path: info.outputPath(`record-${view}-${theme}-1440.png`), animations: 'disabled' });
    if (view === '概况') {
      await page.getByRole('region', {name:'主线概览',exact:true}).scrollIntoViewIfNeeded();
      await page.getByRole('region', {name:'主线概览',exact:true}).screenshot({ path: info.outputPath(`record-overview-cards-${theme}-1440.png`), animations: 'disabled' });
    }
  }
  await tabs.getByRole('tab', { name: '复盘', exact: true }).click();
  const review = page.getByRole('region', { name: '任务复盘', exact: true });
  const stage = review.locator('[data-evolution-node="draft"]');
  if (await stage.getAttribute('aria-expanded') !== 'true') await stage.click();
  const result = review.getByRole('region', { name: '已记录结果', exact: true });
  const pending = review.getByRole('region', { name: '仍待核对', exact: true });
  const more = result.locator('details');
  await expect(result.getByRole('heading')).toHaveText('已记录结果3 项 · 1 项失败');
  await expect(result.locator(':scope > ul > li')).toHaveCount(2);
  await expect(more.getByText('人工核验 · 失败', { exact: true })).toBeHidden();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const size of ['medium', 'xlarge']) {
    await page.evaluate(async ({ size, theme }) => {
      const { applyDocumentAppearance } = await import('/src/services/documentAppearance.ts');
      applyDocumentAppearance(document.documentElement, size, 'macos', theme);
    }, { size, theme });
    for (const width of [1440, 438]) {
      await page.setViewportSize({ width, height: 960 });
      await page.evaluate(() => document.fonts.ready);
      // Measure the pending card after its own resize has settled, not while
      // WebKit is still laying out the other card at the previous host width.
      await pending.scrollIntoViewIfNeeded();
      const pendingHeight = (await pending.boundingBox())!.height;
      await more.locator('summary').press('Enter');
      await expect(more.getByText('人工核验 · 失败', { exact: true })).toBeVisible();
      expect((await pending.boundingBox())!.height).toBeCloseTo(pendingHeight, 0);
      for (const card of [result, pending]) expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await more.locator('summary').press('Space');
      await expect(more).not.toHaveAttribute('open', '');
      await expect(more.locator('summary')).toBeFocused();
      await result.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`result-preview-${theme}-${size}-${width}.png`) });
    }
  }
  await tabs.getByRole('tab', { name: '脉络', exact: true }).click();
  await tabs.getByRole('tab', { name: '复盘', exact: true }).click();
  await expect(stage).toHaveAttribute('aria-expanded', 'true');
  await expect(result.getByRole('heading')).toContainText('1 项失败');
  await more.locator('summary').press('Enter');
  await expect(more.getByText('人工核验 · 失败', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify((window as any).recordServerDocument) === (window as any).originalRecord)).toBe(true);
  expect(await page.evaluate(() => (window as any).recordRequests.every((r: any) => r.method === 'GET'))).toBe(true);
});

for (const theme of ['light', 'dark']) test(`task records historical review retains questions and next actions: ${theme}`, async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.addInitScript(record => {
    const w = window as any;
    w.taskRecordsUseHost = true; w.taskRecordsRealLayout = true;
    const entry = record.entries[0];
    entry.reviews[0].remaining_questions[0].sources = [{ key: { kind: 'message', run_id: 'run-a', message_id: 'old-check' }, excerpt: '原安装核验问题' }];
    entry.reviews.push({ ...entry.reviews[0], text: '安装核验已完成', state: 'resolved', remaining_questions: [], next_steps: [] });
    w.recordServerDocument = record;
  }, structuredClone(taskNotesFixture.document));
  await local(page, 'task-notes', theme, 'zh');
  await page.locator('#sample').evaluate(el => { (el as HTMLElement).style.width = '100%'; });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordItems(page);
  const row = page.locator('[data-task-note-entry]').first();
  await row.locator(':scope > details > summary').click();
  const history = row.locator('details').filter({ has: page.locator('summary').filter({ hasText: /^过往判断/ }) }).last();
  await expect(history).not.toContainText('安装应用暂停后是否真正停止？');
  await history.locator(':scope > summary').click();
  await expect(history).toContainText('安装应用暂停后是否真正停止？');
  await expect(history).toContainText('只补安装验证，保留已通过回归');
  await expect(history).toContainText('请人核对安装行为');
  await expect(history).toContainText('关联证据 · 1');
  await history.getByText('查看依据 · 1', { exact: true }).click();
  await expect(history.getByText('原安装核验问题', { exact: true })).toBeVisible();
  const linkedEvidence = history.locator('details').filter({ has: page.locator('summary').filter({ hasText: /^关联证据/ }) }).last();
  await linkedEvidence.locator(':scope > summary').click();
  await expect(linkedEvidence).toContainText('工具结果 · 通过');
  await expect(linkedEvidence).toContainText('5 passed');
  const body = history.locator('.task-record-review').first();
  const original = await body.elementHandle();
  await history.locator(':scope > summary').click();
  await expect(body).toBeHidden();
  await history.locator(':scope > summary').press('Enter');
  await expect(body).toBeVisible();
  expect(await body.evaluate((el, previous) => el === previous, original)).toBe(true);
  await expect(history.getByText('原安装核验问题', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(history).toContainText('请人核对安装行为');
  await expect.poll(async () => {
    const bounds = await history.boundingBox();
    return bounds !== null && bounds.x >= 0 && bounds.x + bounds.width <= 391;
  }).toBe(true);
  await history.screenshot({ path: info.outputPath(`review-history-${theme}.png`) });
  expect(await page.evaluate(() => (window as any).recordRequests.every((r: any) => r.method === 'GET'))).toBe(true);
});

for (const theme of ['light', 'dark']) test(`task records actual Skill read stays distinct from status and legacy uncertainty: ${theme}`, async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.addInitScript(value => {
    const w = window as any;
    w.taskRecordsUseHost = true; w.taskRecordsRealLayout = true;
    const data = JSON.parse(JSON.stringify(value).replaceAll('run-diagnostic', 'run-a'));
    const source = data.sources.find((source: any) => source.key.kind === 'tool' && source.data.tool === 'read_skill');
    source.data.tool = 'clutch-tools__read_skill';
    source.data.detail = '文件已读取，后处理检查失败';
    source.text = 'tool: clutch-tools__read_skill\nstatus: failed\ndetail: 文件已读取，后处理检查失败';
    source.data.skillRead = { key: 'skills/review', path: '/project/skills/long-directory-for-reviewed-instructions/review/SKILL.md',
      readAt: '2026-09-17T00:00:00Z', declaredVersion: '2.1', bodyCharacters: 123, source: 'registered_skill_file' };
    w.traceResponse = data; w.sourceReadResponse = source;
  }, taskTraceFixture);
  await local(page, 'task-notes', theme, 'zh');
  await page.locator('#sample').evaluate(el => { (el as HTMLElement).style.width = '100%'; });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  const trace = page.getByRole('region', { name: '任务轨迹', exact: true });
  const skills = trace.locator('details').filter({ has: page.locator('summary', { hasText: 'Skill 使用 · 仅显式来源' }) });
  await skills.locator(':scope > summary').click();
  const read = skills.locator('.task-record-skill-read');
  await expect(read.locator('summary')).toHaveText('已读取 Skill 文件 · 声明版本 2.1');
  await expect(read.locator('dl')).toHaveCount(0);
  await read.locator('summary').click();
  await expect(read).toContainText('123 字符（含 frontmatter，不是 token）');
  await expect(read).toContainText('读取不等于正确遵循');
  const call = read.locator('..');
  await expect(call.locator('.task-record-actions')).toContainText('失败');
  const origin = call.getByRole('button', { name: '查看来源', exact: true });
  await origin.click();
  const detail = page.getByRole('region', { name: '来源证据', exact: true });
  await detail.locator('.task-record-skill-read > summary').click();
  await expect(detail).toContainText('/project/skills/long-directory-for-reviewed-instructions/review/SKILL.md');
  await page.getByRole('button', { name: '返回复盘', exact: true }).click();
  await expect(origin).toBeFocused();
  for (const width of [505, 390]) {
    if (width === 390) await page.setViewportSize({ width, height: 760 });
    await read.scrollIntoViewIfNeeded();
    expect(await trace.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.locator('.g2-workspace-panel').screenshot({ path: info.outputPath(`skill-read-${theme}-${width}.png`) });
  }
  await page.evaluate(() => {
    const w = window as any;
    w.traceResponse.sources.find((source: any) => source.key.kind === 'tool' && source.data.skillRead).data.skillRead.declaredVersion = null;
  });
  await trace.getByRole('button', { name: '刷新轨迹', exact: true }).click();
  await expect(read.locator('summary')).toHaveText('已读取 Skill 文件 · 版本未保留');
  await page.evaluate(() => {
    const w = window as any;
    delete w.traceResponse.sources.find((source: any) => source.key.kind === 'tool' && source.data.skillRead).data.skillRead;
  });
  await trace.getByRole('button', { name: '刷新轨迹', exact: true }).click();
  await expect(skills).toContainText('未保留实际文件读取出处');
  await expect(read).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).recordRequests.some((r: any) => /update|observations|cancel/.test(r.url)))).toBe(false);
});

for (const theme of ['light', 'dark']) test(`task records desktop trace uses real host width and readable visual categories: ${theme}`, async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.addInitScript(() => { const w = window as any; w.taskRecordsUseHost = true; w.taskRecordsRealLayout = true; });
  await local(page, 'task-notes', theme, 'zh');
  await page.locator('#sample').evaluate(el => { (el as HTMLElement).style.width = '100%'; });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  const panel = page.locator('.g2-workspace-panel');
  const trace = page.getByRole('region', { name: '任务轨迹', exact: true });
  await expect(trace.getByRole('list', { name: '消息顺序轨迹图' })).toBeVisible();
  expect((await panel.boundingBox())!.width).toBe(505);
  const colors = await trace.locator('.task-trace-node-marker').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).color));
  expect(new Set(colors).size).toBe(1);
  const markerBackgrounds = await trace.locator('.task-trace-node-marker').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor));
  expect(new Set(markerBackgrounds).size).toBe(1);
  const overviewColors = await trace.locator('.task-trace-mark').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).fill));
  expect(new Set(overviewColors).size).toBe(4); // navigation blue, observed failure/success, unknown grey
  const legend = trace.getByRole('group', { name: '概览颜色含义' });
  await expect(legend).toContainText('消息位置');
  await expect(legend).toContainText('含失败');
  await expect(legend).toContainText('调用完成');
  await expect(legend).not.toContainText('等待处理');
  const markGeometry = await trace.locator('.task-trace-overview').evaluate(el => {
    const box = el.getBoundingClientRect();
    const marks = [...el.querySelectorAll('.task-trace-mark')].map(mark => mark.getBoundingClientRect());
    return { width: box.width, span: marks.at(-1)!.right - marks[0].left, markWidth: marks[0].width };
  });
  expect(markGeometry.span).toBeGreaterThan(markGeometry.width * .8);
  expect(markGeometry.markWidth).toBe(8);
  const failed = trace.locator('[data-task-trace-position]').filter({ hasText: 'm-failed' });
  const badges = await failed.locator('.task-trace-signals > span').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).color));
  expect(badges[0]).toBe(overviewColors[1]); // compact result text shares the overview's factual tone
  expect(badges[1]).toBe(overviewColors[3]);
  const statusIcons = await failed.locator('.task-trace-signals svg').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).color));
  expect(statusIcons[0]).toBe(overviewColors[1]);
  expect(statusIcons[1]).toBe(overviewColors[3]);
  const badgeBackgrounds = await trace.locator('.task-trace-signals > span').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor));
  expect(new Set(badgeBackgrounds).size).toBe(3); // failure, success and neutral; no whole-card tint
  const body = panel.locator('.task-record-view-body:visible');
  expect(await body.evaluate(el => getComputedStyle(el, '::-webkit-scrollbar').width)).toBe('4px');
  await page.mouse.move(0, 0);
  await panel.screenshot({ path: info.outputPath(`task-record-sidebar-${theme}.png`) });
  await body.hover();
  await page.mouse.wheel(0, 500);
  await expect.poll(() => body.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.mouse.wheel(0, -5000);
  await expect.poll(() => body.evaluate(el => el.scrollTop)).toBe(0);
  await failed.getByRole('button', { name: /助手内容/ }).click();
  const selectedMark = trace.locator('.task-trace-overview .is-selected');
  await expect(selectedMark).toHaveAccessibleName(/含失败调用/);
  expect(await selectedMark.locator('.task-trace-mark').evaluate(el => getComputedStyle(el).fill)).toBe(overviewColors[1]);
  await expect(selectedMark.locator('.task-trace-locator')).toBeVisible();
  expect(await failed.locator('.task-trace-node-marker').evaluate(el => getComputedStyle(el).color)).not.toBe(colors[0]);
  const selectedColors = await failed.locator('.task-trace-node-marker').evaluate(el => {
    const probe = document.createElement('span');
    probe.style.backgroundColor = 'var(--yunbao-g2-accent-soft)';
    el.append(probe);
    const soft = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { background: getComputedStyle(el).backgroundColor, soft, accent: getComputedStyle(el).color };
  });
  expect(selectedColors.background).toBe(selectedColors.soft);
  expect(await failed.locator('.task-trace-node-meta').evaluate(el => getComputedStyle(el).color)).toBe(selectedColors.accent);
  await expect(selectedMark.locator('.task-trace-selection-halo')).toBeVisible();
  expect(await selectedMark.locator('.task-trace-selection-halo').evaluate(el => getComputedStyle(el).fill)).toBe(selectedColors.soft);
  // Navigation emphasis must not repaint a failure or tint the whole reading surface.
  expect(await failed.locator('.task-trace-signals [data-tone="error"]').evaluate(el => getComputedStyle(el).color)).toBe(overviewColors[1]);
  expect(await failed.locator('.task-trace-position').evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe(selectedColors.soft);
  await page.mouse.move(0, 0);
  await panel.screenshot({ path: info.outputPath(`task-record-sidebar-selected-${theme}.png`) });
  const node = await failed.elementHandle();
  await panel.getByRole('button', { name: '展开', exact: true }).click();
  await expect(panel).toHaveClass(/is-expanded-detail/);
  expect((await panel.boundingBox())!.width).toBeGreaterThan(900);
  expect(await node!.evaluate(el => el.isConnected)).toBe(true);
  await panel.getByRole('button', { name: '收起', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 760 });
  await expect(panel).toHaveClass(/is-compact-detail/);
  expect((await panel.boundingBox())!.width).toBe(390);
  expect(await trace.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await node!.evaluate(el => el.isConnected)).toBe(true);
  await page.evaluate(value => {
    const response = JSON.parse(JSON.stringify(value).replaceAll('run-diagnostic', 'run-a'));
    response.sources.find((source: any) => source.key.kind === 'tool' && source.key.turn_id === 'turn-b').data.status = 'awaiting';
    (window as any).traceResponse = response;
  }, taskTraceFixture);
  await trace.getByRole('button', { name: '刷新轨迹', exact: true }).click();
  const attention = trace.locator('.task-trace-overview [data-tone="attention"]');
  await expect(attention).toHaveAccessibleName(/含等待处理调用/);
  const orange = await attention.locator('.task-trace-mark').evaluate(el => getComputedStyle(el).fill);
  expect(overviewColors).not.toContain(orange);
  await expect(legend).toContainText('等待处理');
  expect(await legend.locator('[data-tone="attention"] i').evaluate(el => getComputedStyle(el).backgroundColor)).toBe(orange);
  await trace.getByRole('tab', { name: '全部位置', exact: true }).click();
  const waiting = trace.locator('.task-trace-signals [data-tone="attention"]');
  await expect(waiting).toHaveText('等待处理 1');
  expect(await waiting.locator('svg').evaluate(el => getComputedStyle(el).color)).toBe(orange);
  expect(await waiting.evaluate(el => getComputedStyle(el).color)).toBe(orange);
  await panel.screenshot({ path: info.outputPath(`task-record-sidebar-waiting-${theme}.png`) });
});

test('task records trace compares retained call parameters without inventing waste or recovery', async ({ page }, info) => {
  await page.setViewportSize({ width: 460, height: 780 });
  await page.addInitScript(value => {
    const w = window as any;
    w.taskRecordsUseHost = true; w.taskRecordsRealLayout = true;
    const data = JSON.parse(JSON.stringify(value).replaceAll('run-diagnostic', 'run-a'));
    const original = data.sources.find((source: any) => source.key.kind === 'tool' && source.key.turn_id === 'turn-a' && source.key.tool_id === 'same-id');
    for (const [turn, args] of [['repeated', { key: 'skill-a' }], ['changed', { key: 'skill-a', section: 2 }], ['missing', null]]) {
      data.sources.push({ ...original, key: { ...original.key, turn_id: turn },
        data: { ...original.data, arguments: args, status: 'completed' }, text: `retained ${turn}` });
    }
    w.traceResponse = data;
  }, taskTraceFixture);
  await local(page, 'task-notes', 'light', 'zh');
  await page.locator('#sample').evaluate(el => { (el as HTMLElement).style.width = '100%'; });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  const trace = page.getByRole('region', { name: '任务轨迹' });
  const summary = trace.getByText('调用参数核查 · 1 组', { exact: true });
  await expect(summary).toBeVisible();
  await expect(trace.locator('[data-task-call-comparison]')).toHaveCount(0);
  await summary.click();
  const group = trace.locator('[data-task-call-comparison="read_skill"]');
  await expect(group).toContainText('4 次调用 · 2 组已知参数 · 1 次参数缺失');
  await group.locator('summary').first().click();
  await expect(group.getByText('参数组合 1 · 2 次调用', { exact: true })).toBeVisible();
  await expect(group.getByText('参数组合 2 · 1 次调用', { exact: true })).toBeVisible();
  await expect(group.locator('pre').nth(1)).toContainText('"section": 2');
  await expect(group.getByText('失败', { exact: true })).toHaveCount(1);
  await expect(trace).toContainText('相同参数不等于浪费');
  await expect(trace).toContainText('不把后续成功视为原失败已恢复');
  await expect(group).not.toContainText('已恢复');
  const failed = group.locator('.task-trace-source').filter({ hasText: 'not found' });
  await failed.getByRole('button', { name: '记为观察', exact: true }).click();
  await expect(page.getByRole('group', { name: '观察来源' })).toContainText('not found');
  expect(await page.evaluate(() => (window as any).recordRequests.some((r: any) => r.method === 'POST'))).toBe(false);
  await openRecordIndex(page);
  expect(await trace.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('trace-call-comparison.png') });
  await summary.click();
  await expect(trace.locator('[data-task-call-comparison]')).toHaveCount(0);
  await page.evaluate(() => {
    const w = window as any;
    const data = w.traceResponse;
    data.sources = data.sources.filter((source: any) => source.key.kind !== 'tool');
    for (let group = 0; group < 21; group++) for (let call = 0; call < (group === 0 ? 25 : 2); call++) {
      data.sources.push({ key: { kind: 'tool', run_id: 'run-a', turn_id: `turn-${group}`, tool_id: `call-${call}` },
        text: 'retained result', data: { tool: `tool-${group}`, arguments: { page: call }, status: 'completed' }, limitations: [] });
    }
  });
  await trace.getByRole('button', { name: '刷新轨迹', exact: true }).click();
  await trace.getByText('调用参数核查 · 21 组', { exact: true }).click();
  await expect(trace.locator('[data-task-call-comparison]')).toHaveCount(20);
  const many = trace.locator('[data-task-call-comparison="tool-0"]');
  await many.locator('summary').click();
  await expect(many.locator('pre')).toHaveCount(20);
  await many.getByRole('button', { name: '再显示 20 组参数' }).click();
  await expect(many.locator('pre')).toHaveCount(25);
  await trace.getByRole('button', { name: '再显示 20 组工具' }).click();
  await expect(trace.locator('[data-task-call-comparison]')).toHaveCount(21);
  expect(await page.evaluate(() => (window as any).recordRequests.some((r: any) => r.method === 'POST'))).toBe(false);
});

test('task records trace directly reuses fixed evidence without generating a record', async ({ page }, info) => {
  test.setTimeout(45_000);
  const duplicateKeys: string[] = [];
  page.on('console', message => { if (message.type() === 'error' && message.text().includes('same key')) duplicateKeys.push(message.text()); });
  await page.setViewportSize({ width: 900, height: 900 });
  await page.addInitScript(() => {
    const w = window as any;
    w.recordMaterialComposer = true; w.composerRunId = 'run-a'; w.recordReuseActions = true;
    w.recordServerDocument = null;
  });
  const collections: any[] = [];
  await page.route('**/api/yunbao/artifact/collect-task-notes', async route => {
    collections.push(route.request().postDataJSON());
    await route.fulfill({ status: collections.length === 1 ? 503 : 200, contentType: 'application/json', body: JSON.stringify(collections.length === 1 ? { detail: { code: 'STORAGE_FAILED', message_zh: '存储暂不可用' } } : { artifact: { id: 'saved-trace' } }) });
  });
  await local(page, 'task-notes', 'light', 'zh');
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await expect(page.getByText('尚未整理', { exact: false }).first()).toBeVisible();
  await openRecordIndex(page);
  const trace = page.getByRole('region', { name: '任务轨迹' });
  const failed = trace.locator('[data-task-trace-position]').filter({ hasText: 'm-failed' });
  await failed.getByRole('button', { name: /助手内容/ }).click();
  const source = failed.locator('.task-trace-source').filter({ hasText: 'read_skill' });
  await expect(source.getByRole('button', { name: '使用这份来源' })).toHaveCount(1);
  await source.getByRole('button', { name: '使用这份来源' }).click();
  const preview = page.getByRole('dialog', { name: '任务轨迹 · 选材' });
  await expect(preview).toContainText('轨迹捕获于');
  await expect(preview).toContainText('detail: not found');
  await page.setViewportSize({ width: 390, height: 740 });
  const footerGeometry = await preview.locator('.ui-dialog__foot').evaluate(el => {
    const frame = el.getBoundingClientRect();
    return [...el.querySelectorAll('button')].every(button => { const box = button.getBoundingClientRect(); return box.left >= frame.left && box.right <= frame.right; });
  });
  expect(footerGeometry).toBe(true);
  await preview.screenshot({ path: info.outputPath('trace-source-preview-390.png') });
  await page.setViewportSize({ width: 900, height: 900 });
  await preview.locator('summary').filter({ hasText: /^来源与使用边界$/ }).click();
  await expect(preview.getByRole('button', { name: '核对轨迹来源', exact: true })).toHaveCount(1);
  expect(duplicateKeys).toEqual([]);
  expect(collections).toHaveLength(0);
  await preview.getByRole('button', { name: '收藏到博物馆', exact: true }).click();
  await expect(preview.getByRole('alert')).toContainText('收藏未确认');
  await preview.getByRole('button', { name: '收藏到博物馆', exact: true }).click();
  await expect(preview).toContainText('已收藏到博物馆');
  expect(collections[1]).toEqual(collections[0]);
  const material = collections[0].experience;
  expect(material.context).toMatchObject({ kind: 'trace', run_id: 'run-a' });
  expect(material.context.document_id).toBeUndefined();
  expect(material.sources[0].key).toMatchObject({ kind: 'tool', turn_id: 'turn-a', tool_id: 'same-id' });
  await page.evaluate(value => { (window as any).sourceReadResponse = value; }, taskTraceFixture.sources.find((s: any) => s.key.kind === 'tool' && s.key.tool_id === 'same-id'));
  await preview.getByRole('button', { name: '核对轨迹来源' }).click();
  await expect(preview.locator('.task-record-source [role=status]')).toContainText('引用的原文还能打开。这里显示收藏时的摘录。');
  await page.evaluate(() => { (window as any).sourceReadError = true; });
  await preview.getByRole('button', { name: '核对轨迹来源' }).click();
  await expect(preview.getByRole('alert')).toContainText('未能核对');
  await expect(preview).toContainText('detail: not found');
  await page.evaluate(() => { (window as any).sourceReadError = false; });
  await preview.getByRole('button', { name: '在侧聊中核查' }).click();
  await expect(preview).toBeHidden();
  expect(await page.evaluate(() => (window as any).recordDiscussionMaterials[0].experience)).toEqual(material);
  await source.getByRole('button', { name: '使用这份来源' }).click();
  await preview.getByRole('button', { name: '附到当前输入框' }).click();
  await expect(preview).toBeHidden();
  await expect(page.getByRole('button', { name: '预览任务轨迹 · 选材' })).toBeVisible();
  expect(await page.evaluate(() => (window as any).composerActions.some((a: any[]) => a[0] === 'send'))).toBe(false);
  expect(await page.evaluate(() => (window as any).recordRequests.some((r: any) => /observations|update|cancel/.test(r.url)))).toBe(false);
  expect(await page.evaluate(() => (window as any).recordServerDocument)).toBeNull();
  await source.getByRole('button', { name: '使用这份来源' }).click();
  await preview.getByRole('button', { name: '选择其他对话' }).click();
  await expect(preview).toBeHidden();
  expect(await page.evaluate(() => (window as any).recordSharedMaterials[0].runId)).toBe('run-a');
  await page.screenshot({ path: info.outputPath('trace-material-attached.png') });
  await source.getByRole('button', { name: '使用这份来源' }).click();
  await page.evaluate(() => { (window as any).holdSourceReads = true; });
  await preview.locator('summary').filter({ hasText: /^来源与使用边界$/ }).click();
  await preview.getByRole('button', { name: '核对轨迹来源' }).click();
  await page.evaluate(() => (window as any).openTaskRecords('run-b'));
  await expect(preview).toBeHidden();
  expect(await page.evaluate(() => (window as any).sourceReadSignals.at(-1).aborted)).toBe(true);
  await page.evaluate(() => (window as any).pendingSourceReads[0]({ text: 'late', key: {}, data: {}, limitations: [] }));
  await expect(preview).toBeHidden();
});

test('task records trace attaches exact evidence to the existing observation draft', async ({ page }, info) => {
  await page.setViewportSize({ width: 460, height: 740 });
  await page.addInitScript(() => { (window as any).taskRecordsUseHost = true; });
  await local(page, 'task-notes', 'light', 'zh');
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await page.getByRole('button', { name: '添加观察', exact: true }).click();
  const draft = page.getByLabel(/^人工观察/);
  await draft.fill('读取失败，Todo 成功不等于这个问题已解决');
  await openRecordIndex(page);
  const trace = page.getByRole('region', { name: '任务轨迹', exact: true });
  const row = trace.locator('[data-task-trace-position]').filter({ hasText: 'm-failed' });
  await row.getByRole('button', { name: /助手内容/ }).click();
  const source = row.locator('.task-trace-source').filter({ hasText: 'read_skill' });
  const observe = source.getByRole('button', { name: '记为观察', exact: true });
  await expect(observe).toBeVisible({ timeout: 2000 });
  await observe.click();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue('读取失败，Todo 成功不等于这个问题已解决');
  const attached = page.getByRole('group', { name: '观察来源' });
  await expect(attached).toContainText('not found');
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.method === 'POST'))).toHaveLength(0);
  await openRecordIndex(page);
  await expect(observe).toBeDisabled();
  await page.getByRole('tablist', { name: '任务记录视图' }).getByRole('tab', { name: '概况', exact: true }).click();
  await page.evaluate(() => { (window as any).recordSaveError = true; });
  await page.getByRole('button', { name: '保存观察', exact: true }).click();
  await expect(page.locator('.task-record-feedback')).toContainText('保存失败');
  await expect(draft).toHaveValue('读取失败，Todo 成功不等于这个问题已解决');
  await expect(attached).toBeVisible();
  await page.screenshot({ path: info.outputPath('trace-observation-draft.png') });
  await page.evaluate(() => { (window as any).recordSaveError = false; });
  await page.getByRole('button', { name: '保存观察', exact: true }).click();
  await expect(page.getByText('观察已保存', { exact: true })).toBeVisible();
  const posts = await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.method === 'POST'));
  expect(posts).toHaveLength(2);
  expect(posts.every((r: any) => r.url.endsWith('/run-a/observations'))).toBe(true);
  expect(JSON.parse(posts[0].body)).toEqual(JSON.parse(posts[1].body));
  expect(JSON.parse(posts[0].body).sources).toEqual([{
    key: { kind: 'tool', run_id: 'run-a', turn_id: 'turn-a', tool_id: 'same-id' },
    excerpt: 'id: same-id\ntool: read_skill\nstatus: failed\narguments: key: skill-a\ndetail: not found',
  }]);
  await page.getByRole('button', { name: '添加观察', exact: true }).click();
  await expect(draft).toBeEmpty();
  await expect(attached).toHaveCount(0);
  await openRecordIndex(page);
  await expect(observe).toBeEnabled();
  await row.locator('summary').filter({ hasText: '记录关联' }).click();
  await expect(row).toContainText('读取失败，Todo 成功不等于这个问题已解决');
});

test('task records trace observation can detach evidence and never carries a draft into another task', async ({ page }) => {
  await page.addInitScript(() => { (window as any).taskRecordsUseHost = true; });
  await local(page, 'task-notes', 'dark', 'zh');
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  const row = page.locator('[data-task-trace-position]').filter({ hasText: 'm-skill' });
  await row.getByRole('button', { name: /用户发言/ }).click();
  await row.getByRole('button', { name: '记为观察', exact: true }).click();
  const draft = page.getByLabel(/^人工观察/);
  await draft.fill('需要核对 Skill 的实际读取');
  await page.getByRole('button', { name: '移除来源', exact: true }).click();
  await expect(page.getByRole('group', { name: '观察来源' })).toHaveCount(0);
  await expect(draft).toHaveValue('需要核对 Skill 的实际读取');
  await openRecordIndex(page);
  await row.getByRole('button', { name: '记为观察', exact: true }).click();
  await expect(draft).toHaveValue('需要核对 Skill 的实际读取');
  await page.evaluate(() => (window as any).openTaskRecords('run-b'));
  await page.getByRole('button', { name: '添加观察', exact: true }).click();
  await expect(draft).toBeEmpty();
  await expect(page.getByRole('group', { name: '观察来源' })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.method === 'POST'))).toHaveLength(0);
});

test('task records frozen trace keeps evidence readable without observation writes', async ({ page }) => {
  await page.addInitScript(() => { const w = window as any; w.taskRecordsUseHost = true; w.recordReadOnly = true; });
  await local(page, 'task-notes', 'light', 'zh');
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  const row = page.locator('[data-task-trace-position]').filter({ hasText: 'm-failed' });
  await row.getByRole('button', { name: /助手内容/ }).click();
  await expect(row.getByRole('button', { name: '查看来源', exact: true }).first()).toBeEnabled();
  await expect(row.getByRole('button', { name: '记为观察', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.method === 'POST'))).toHaveLength(0);
});

test('task records trace presents a node path before expanding text', async ({ page }, info) => {
  await page.setViewportSize({ width: 460, height: 740 });
  await page.addInitScript(() => { (window as any).taskRecordsUseHost = true; });
  await local(page, 'task-notes', 'light', 'zh');
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  const trace = page.getByRole('region', { name: '任务轨迹', exact: true });
  const path = trace.getByRole('list', { name: '消息顺序轨迹图' });
  await expect(path).toBeVisible();
  await expect(trace.getByRole('region', { name: '局部来源' })).toHaveCount(0);
  await expect(trace.locator('.task-trace-local')).toHaveCount(0);
  await expect(path.locator('.task-trace-node-marker')).toHaveCount(5);
  const failed = path.locator('[data-task-trace-position]').filter({ hasText: 'm-failed' });
  await expect(failed.locator('.task-trace-signals')).toContainText('失败');
  await expect(failed.locator('.task-trace-signals')).toContainText('已完成');
  const scope = trace.locator('summary').filter({ hasText: '范围与口径' });
  await expect(scope.locator('..')).not.toHaveAttribute('open');
  await page.screenshot({ path: info.outputPath('task-trace-path.png') });
  await failed.getByRole('button', { name: /助手内容/ }).focus();
  await failed.getByRole('button', { name: /助手内容/ }).press('Enter');
  await expect(failed.locator('.task-trace-local')).toBeVisible();
  const node = await failed.elementHandle();
  await page.getByRole('tablist', { name: '任务记录视图' }).getByRole('tab', { name: '概况', exact: true }).click();
  await openRecordIndex(page);
  expect(await node!.evaluate(el => el.isConnected)).toBe(true);
  await expect(failed.locator('.task-trace-local')).toBeVisible();
  expect(await trace.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 1100, height: 740 });
  const host = page.locator('.g2-workspace-panel');
  const sideWidth = (await host.boundingBox())!.width;
  await host.getByRole('button', { name: '展开', exact: true }).click();
  await expect(host).toHaveClass(/is-expanded-detail/);
  expect((await host.boundingBox())!.width).toBeGreaterThan(sideWidth);
  expect(await node!.evaluate(el => el.isConnected)).toBe(true);
  await expect(failed.locator('.task-trace-local')).toBeVisible();
  await host.getByRole('button', { name: '收起', exact: true }).click();
  await expect(host).not.toHaveClass(/is-expanded-detail/);
});

for (const theme of ['light', 'dark'] as const) test(`task records prompt sources ${theme} distinguish layers and compaction without hidden text`, async ({ page }, info) => {
  await local(page, 'task-notes', theme, 'zh');
  await page.evaluate(({ trace, measured }) => {
    const response = JSON.parse(JSON.stringify(trace).replaceAll('run-diagnostic', 'run-a'));
    measured.requests[0].inputComposition = { measurement: 'text_heuristic_v1', parts: [], unmeasuredBlocks: 0,
      sources: { omitted: 0, unattributedMessages: 0, items: [
        { kind: 'prompt_layer', id: 'rules', characters: 80, messageIndex: 0, components: { omitted: 2,
          items: Array.from({ length: 22 }, (_, i) => ({ kind: 'rule_file', id: i === 0 ? `project/${'long-rule-'.repeat(20)}.md` : `project/rules/rule-${i}.md`, characters: 2, truncated: i === 0 })) } },
        { kind: 'prompt_layer', id: 'skills', characters: 60, messageIndex: 0, components: { omitted: 0, items: [
          { kind: 'skill_catalog', id: 'project/review', characters: 20, truncated: false },
          { kind: 'skill_body', id: 'project/verify', characters: 30, truncated: false },
        ] } },
        { kind: 'compaction', id: 'digest-one', characters: 40, messageIndex: 1 },
      ] } };
    response.sources.find((s: any) => s.key.kind === 'message' && s.key.message_id === 'm-failed').data.modelRequests = measured;
    (window as any).traceResponse = response;
  }, { trace: taskTraceFixture, measured: structuredClone(taskRequestFixture) });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  const row = page.getByRole('region', { name: '任务轨迹', exact: true }).locator('[data-task-trace-position]').filter({ hasText: 'm-failed' });
  await row.getByRole('button', { name: /助手内容/ }).click();
  const request = row.locator('[data-model-request="request-a"]');
  await request.locator(':scope > summary').click();
  await expect(request.locator('[data-input-source]')).toHaveCount(0);
  const sources = request.getByText('明确加入的来源 · 3', { exact: true });
  await sources.focus();
  await sources.press('Enter');
  await expect(request).toContainText('系统提示层 · 项目规则');
  await expect(request).toContainText('系统提示层 · Skill 目录／提示');
  await expect(request).toContainText('压缩摘要');
  await expect(request).toContainText('不等于正文已读取或正确遵循');
  await expect(request.locator('[data-input-source]')).toHaveCount(3);
  await expect(request.locator('[data-input-component]')).toHaveCount(0);
  const members = request.getByText('层内来源 · 22', { exact: true });
  await members.focus(); await members.press('Enter');
  await expect(request.locator('[data-input-component="rule_file"]')).toHaveCount(20);
  await expect(request).toContainText('正文已截取');
  await expect(request).toContainText('容量省略 2 项');
  await request.getByRole('button', { name: '再显示 20 个层内来源' }).click();
  await expect(request.locator('[data-input-component="rule_file"]')).toHaveCount(22);
  const firstMember = await request.locator('[data-input-component]').first().elementHandle();
  await members.click(); await members.click();
  expect(await firstMember!.evaluate(el => el.isConnected)).toBe(true);
  await request.getByText('层内来源 · 2', { exact: true }).click();
  await expect(request).toContainText('Skill 目录项');
  await expect(request).toContainText('Skill 正文');
  await expect(request).toContainText('已计入所属提示层，不重复累加');
  const scope = request.getByText('系统提示按实际组装层计量', { exact: false });
  await scope.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath(`prompt-sources-${theme}.png`) });
  await page.setViewportSize({ width: 390, height: 700 });
  const composition = request.getByRole('group', { name: '输入组成 · 文字估算' });
  await expect.poll(async () => { const box = await composition.boundingBox(); return box!.x + box!.width; }).toBeLessThanOrEqual(390);
  await request.locator('[data-input-component="rule_file"]').first().scrollIntoViewIfNeeded();
  expect(await composition.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`prompt-components-${theme}-390.png`) });
  await scope.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath(`prompt-sources-${theme}-390.png`) });
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.url.includes('/diagnostics')).length)).toBe(1);
});

for (const theme of ['light', 'dark'] as const) test(`task records accepted roles ${theme} retain request identity without a library lookup`, async ({ page }, info) => {
  const libraryReads: string[] = [];
  await page.route('**/api/agents**', route => {
    libraryReads.push(route.request().url());
    return route.fulfill({ json: [] }); // The old definition may have been edited or deleted.
  });
  await local(page, 'task-notes', theme, 'zh');
  const longId = `role-a-${'accepted-'.repeat(24)}`;
  await page.evaluate(({ trace, measured, longId }) => {
    const response = JSON.parse(JSON.stringify(trace).replaceAll('run-diagnostic', 'run-a'));
    const roles = [
      { executionAgentId: 'execution-a', expertId: longId, definitionUpdatedAt: '2026-10-07T09:10:00Z' },
      { executionAgentId: 'execution-b', expertId: 'role-b', definitionUpdatedAt: '2026-10-08T10:11:12Z' },
      undefined,
      { executionAgentId: 'execution-a', expertId: 'role-without-update', definitionUpdatedAt: '' },
    ];
    measured.requests = roles.map((role, index) => ({ ...measured.requests[0], id: `request-role-${index}`, sequence: index + 1,
      inputComposition: { measurement: 'text_heuristic_v1', parts: [], unmeasuredBlocks: 0,
        sources: { omitted: 0, unattributedMessages: 0, items: [
          { kind: 'prompt_layer', id: 'protocol', characters: 80, messageIndex: 0, ...(role ? { role } : {}) },
          { kind: 'prompt_layer', id: 'env', characters: 20, messageIndex: 0 },
        ] } } }));
    response.sources.find((s: any) => s.key.kind === 'message' && s.key.message_id === 'm-failed').data.modelRequests = measured;
    (window as any).traceResponse = response;
  }, { trace: taskTraceFixture, measured: structuredClone(taskRequestFixture), longId });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  const row = page.getByRole('region', { name: '任务轨迹', exact: true }).locator('[data-task-trace-position]').filter({ hasText: 'm-failed' });
  await row.getByRole('button', { name: /助手内容/ }).click();
  const requests = row.locator('[data-model-request]');
  for (let index = 0; index < 4; index++) {
    const request = requests.nth(index);
    await request.locator(':scope > summary').click();
    await expect(request.locator('[data-input-source]')).toHaveCount(0);
    await request.getByText('明确加入的来源 · 2', { exact: true }).press('Enter');
  }
  // Defect: same-size protocol layers hid the accepted role. Design: only retained provenance, never current library content.
  const first = requests.nth(0);
  const second = requests.nth(1);
  await expect(first).toContainText(`角色 ID ${longId}`);
  await expect(first).toContainText('执行配置 ID execution-a');
  await expect(first).toContainText('定义更新时间 2026-10-07T09:10:00Z');
  await expect(second).toContainText('角色 ID role-b');
  await expect(second).toContainText('执行配置 ID execution-b');
  await expect(second).toContainText('定义更新时间 2026-10-08T10:11:12Z');
  await expect(first).not.toContainText('角色 ID role-b');
  await expect(first).toContainText('角色纳入不等于模型已遵循');
  await second.getByText('与请求 1 比较 · 来源变化', { exact: true }).click();
  await expect(second).toContainText('新增 0 · 移除 0 · 次数／规模变化 0');
  await expect(second).toContainText('未比较角色或正文');
  await expect(requests.nth(2).getByText('此请求未保留角色信息，不从当前专家库补齐。', { exact: true })).toHaveCount(1);
  await expect(requests.nth(3)).toContainText('定义更新时间未保留');
  for (let index = 1; index < 4; index++) await requests.nth(index).locator(':scope > summary').click();
  const role = first.locator('[data-input-source]').first();
  await role.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath(`accepted-role-${theme}.png`) });
  const node = await role.elementHandle();
  await first.getByText('明确加入的来源 · 2', { exact: true }).click();
  await first.getByText('明确加入的来源 · 2', { exact: true }).press('Enter');
  expect(await node!.evaluate(el => el.isConnected)).toBe(true);
  await page.setViewportSize({ width: 390, height: 700 });
  await role.scrollIntoViewIfNeeded();
  const composition = first.getByRole('group', { name: '输入组成 · 文字估算' });
  await expect.poll(async () => { const box = await composition.boundingBox(); return box!.x + box!.width; }).toBeLessThanOrEqual(390);
  expect(await composition.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`accepted-role-${theme}-390.png`) });
  expect(libraryReads).toEqual([]);
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.url.includes('/diagnostics')).length)).toBe(1);
});

for (const theme of ['light', 'dark'] as const) test(`task records source changes ${theme} compare retained requests without another reader`, async ({ page }, info) => {
  await local(page, 'task-notes', theme, 'zh');
  await page.evaluate(({ trace, measured }) => {
    const response = JSON.parse(JSON.stringify(trace).replaceAll('run-diagnostic', 'run-a'));
    const composition = (items: any[]) => ({ measurement: 'text_heuristic_v1', parts: [], unmeasuredBlocks: 0,
      sources: { items, omitted: 0, unattributedMessages: 2 } });
    measured.requests[0].inputComposition = composition([
      { kind: 'message', id: 'same-message', characters: 10, messageIndex: 0 },
      { kind: 'attachment', id: '/workspace/已移除的材料.md', characters: 20, messageIndex: 0 },
      { kind: 'task_record', id: 'same-selection', characters: 30, messageIndex: 1 },
    ]);
    measured.requests[1].inputComposition = composition([
      { kind: 'message', id: 'same-message', characters: 10, messageIndex: 4 },
      { kind: 'task_record', id: 'same-selection', characters: 60, messageIndex: 5 },
      ...Array.from({ length: 22 }, (_, i) => ({ kind: 'tool_result', id: `added-call-${i}`, characters: 5, messageIndex: i + 6 })),
    ]);
    response.sources.find((s: any) => s.key.kind === 'message' && s.key.message_id === 'm-failed').data.modelRequests = measured;
    (window as any).traceResponse = response;
  }, { trace: taskTraceFixture, measured: structuredClone(taskRequestFixture) });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  const trace = page.getByRole('region', { name: '任务轨迹', exact: true });
  const row = trace.locator('[data-task-trace-position]').filter({ hasText: 'm-failed' });
  await row.getByRole('button', { name: /助手内容/ }).click();
  const current = row.locator('[data-model-request="request-b"]');
  await current.locator(':scope > summary').click();
  const toggle = current.getByText('与请求 1 比较 · 来源变化', { exact: true });
  await expect(toggle).toBeVisible();
  await expect(current.locator('[data-input-change]')).toHaveCount(0);
  await toggle.focus();
  await toggle.press('Enter');
  const comparison = current.getByRole('group', { name: '已知来源变化' });
  await expect(comparison).toContainText('新增 22 · 移除 1 · 次数／规模变化 1');
  await expect(comparison).toContainText('无来源标识的消息 2 → 2');
  await expect(comparison).toContainText('模型或供应商已变化');
  const changes = comparison.locator('[data-input-change]');
  await expect(changes).toHaveCount(20);
  const kept = await changes.first().elementHandle();
  await expect(changes.first()).toContainText('已移除的材料.md');
  const bars = comparison.locator('.task-input-bar > span');
  expect(await bars.evaluateAll(els => els.map(el => Math.round(100 * el.getBoundingClientRect().width / el.parentElement!.getBoundingClientRect().width)))).toEqual([33, 100]);
  await comparison.getByRole('button', { name: '再显示 20 项变化' }).click();
  await expect(changes).toHaveCount(24);
  await toggle.click();
  await toggle.click();
  expect(await kept!.evaluate(el => el.isConnected)).toBe(true);
  await comparison.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath(`source-changes-${theme}.png`) });
  await page.setViewportSize({ width: 390, height: 700 });
  await expect.poll(async () => { const box = await comparison.boundingBox(); return box!.x + box!.width; }).toBeLessThanOrEqual(390);
  expect(await kept!.evaluate(el => el.isConnected)).toBe(true);
  await page.screenshot({ path: info.outputPath(`source-changes-${theme}-390.png`) });
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.url.includes('/diagnostics')).length)).toBe(1);
});

for (const reason of ['missing', 'truncated'] as const) test(`task records source changes ${reason} do not imply removed inputs`, async ({ page }) => {
  await local(page, 'task-notes', 'light', 'zh');
  await page.evaluate(({ trace, measured, reason }) => {
    const response = JSON.parse(JSON.stringify(trace).replaceAll('run-diagnostic', 'run-a'));
    for (const request of measured.requests) request.inputComposition = { measurement: 'text_heuristic_v1', parts: [], unmeasuredBlocks: 0,
      sources: { items: [], omitted: 0, unattributedMessages: 0 } };
    if (reason === 'missing') delete measured.requests[0].inputComposition.sources;
    else measured.requests[0].inputComposition.sources.omitted = 1;
    response.sources.find((s: any) => s.key.kind === 'message' && s.key.message_id === 'm-failed').data.modelRequests = measured;
    (window as any).traceResponse = response;
  }, { trace: taskTraceFixture, measured: structuredClone(taskRequestFixture), reason });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  const row = page.getByRole('region', { name: '任务轨迹', exact: true }).locator('[data-task-trace-position]').filter({ hasText: 'm-failed' });
  await row.getByRole('button', { name: /助手内容/ }).click();
  const current = row.locator('[data-model-request="request-b"]');
  await current.locator(':scope > summary').click();
  await expect(current).toContainText(reason === 'missing' ? '前后请求未完整保留来源清单，无法比较。' : '来源清单有容量截断，不能把未保留项算作移除。');
  await expect(current.getByRole('group', { name: '已知来源变化' })).toHaveCount(0);
  await expect(current.locator('[data-input-change]')).toHaveCount(0);
});

for (const theme of ['light', 'dark'] as const) test(`task records input composition ${theme} stays local and separates estimates`, async ({ page }, info) => {
  await local(page, 'task-notes', theme, 'zh');
  await page.evaluate(({ trace, measured }) => {
    const response = JSON.parse(JSON.stringify(trace).replaceAll('run-diagnostic', 'run-a'));
    response.availability.context_composition = 'partial';
    measured.requests[0].inputComposition = { measurement: 'text_heuristic_v1', unmeasuredBlocks: 1, parts: [
      { kind: 'system', items: 1, characters: 40, estimatedTokens: 10 },
      { kind: 'user', items: 2, characters: 80, estimatedTokens: 20 },
      { kind: 'tool', items: 4, characters: 400, estimatedTokens: 100 },
    ], sources: { items: [
      { kind: 'attachment', id: '/workspace/设计/需要核对的输入材料.md', characters: 40, messageIndex: 1 },
      ...Array.from({ length: 22 }, (_, i) => ({ kind: 'task_record', id: `selection-${i}`, characters: 80, messageIndex: i + 2 })),
    ], omitted: 3, unattributedMessages: 2 } };
    response.sources.find((s: any) => s.key.kind === 'message' && s.key.message_id === 'm-failed').data.modelRequests = measured;
    (window as any).traceResponse = response;
  }, { trace: taskTraceFixture, measured: structuredClone(taskRequestFixture) });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  const trace = page.getByRole('region', { name: '任务轨迹', exact: true });
  const row = trace.locator('[data-task-trace-position]').filter({ hasText: 'm-failed' });
  await row.getByRole('button', { name: /助手内容/ }).click();
  await expect(row.locator('.task-input-composition')).toHaveCount(0);
  const first = row.locator('[data-model-request="request-a"]');
  await first.locator('summary').focus();
  await first.locator('summary').press('Enter');
  const composition = first.getByRole('group', { name: '输入组成 · 文字估算' });
  await expect(composition).toBeVisible();
  await expect(composition).toContainText('非文本块 1 项未计量');
  await expect(composition).toContainText('不是厂商用量分配');
  await expect(first).toContainText('输入 100');
  const bars = composition.locator('.task-input-bar > span');
  await expect(bars).toHaveCount(3);
  expect(await bars.evaluateAll(els => els.map(el => Math.round(100 * el.getBoundingClientRect().width / el.parentElement!.getBoundingClientRect().width)))).toEqual([10, 20, 100]);
  expect(new Set(await bars.evaluateAll(els => els.map(el => getComputedStyle(el).backgroundColor))).size).toBe(1);
  const sourceList = composition.locator('[data-input-source]');
  await expect(sourceList).toHaveCount(0);
  const sourceDisclosure = composition.getByText('明确加入的来源 · 23', { exact: true });
  await expect(sourceDisclosure).toBeVisible();
  await sourceDisclosure.click();
  await expect(sourceList).toHaveCount(20);
  await expect(composition).toContainText('无来源标识的消息 2');
  await expect(composition).toContainText('容量省略 3');
  await expect(sourceList.first()).toContainText('需要核对的输入材料.md');
  await expect(sourceList.first()).toContainText('请求位置 2');
  const retainedSource = await sourceList.first().elementHandle();
  await composition.getByRole('button', { name: '再显示 20 个来源' }).click();
  await expect(sourceList).toHaveCount(23);
  await sourceDisclosure.click();
  await sourceDisclosure.click();
  expect(await retainedSource!.evaluate(el => el.isConnected)).toBe(true);
  await page.screenshot({ path: info.outputPath(`input-composition-${theme}.png`) });
  await page.setViewportSize({ width: 390, height: 700 });
  await expect.poll(async () => { const box = await composition.boundingBox(); return box!.x + box!.width; }).toBeLessThanOrEqual(390);
  await composition.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath(`input-composition-${theme}-390.png`) });
  await first.locator(':scope > summary').click();
  await expect(composition).toHaveCount(0);
  await first.locator(':scope > summary').click();
  await expect(composition).toBeVisible();
  const old = row.locator('[data-model-request="request-b"]');
  await old.locator('summary').click();
  await expect(old).toContainText('未保留输入组成');
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.url.includes('/diagnostics')).length)).toBe(1);
});

for (const theme of ['light', 'dark'] as const) test(`task records image usage retains multimodal subsets ${theme}`, async ({ page }, info) => {
  await local(page, 'task-notes', theme, 'zh');
  await page.evaluate(({ trace }) => {
    const response = JSON.parse(JSON.stringify(trace).replaceAll('run-diagnostic', 'run-a'));
    const source = response.sources.find((s: any) => s.key.kind === 'message' && s.key.message_id === 'm-failed');
    source.data.modelRequests = { requests: [{ id: 'image-request', sequence: 1, provider: 'openai_images',
      model: 'image-model', purpose: 'chat', status: 'completed', attempts: [{ number: 1, transport: 'json',
        startedAt: '2026-09-20T00:00:00Z', elapsedMs: 250, status: 'completed', usage: {
          format: 'openai_images', inputTokens: 12, outputTokens: 30,
          inputTextTokens: 10, inputImageTokens: 2, outputImageTokens: 30,
        } }] }], omitted: 0, incomplete: 0 };
    (window as any).traceResponse = response;
  }, { trace: taskTraceFixture });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  const row = page.getByRole('region', { name: '任务轨迹', exact: true })
    .locator('[data-task-trace-position]').filter({ hasText: 'm-failed' });
  await row.getByRole('button', { name: /助手内容/ }).click();
  const request = row.locator('[data-model-request="image-request"]');
  await expect(request.locator('p')).toHaveCount(0);
  await request.locator('summary').focus();
  await request.locator('summary').press('Enter');
  await expect(request).toContainText('输入 12 · 输出 30 token');
  await expect(request).toContainText('输入子项：文字 10 · 图片 2');
  await expect(request).toContainText('输出子项：文字 未知 · 图片 30');
  await expect(request).toContainText('子项已包含在对应总量中');
  await expect(request).not.toContainText('缓存读取');
  await page.setViewportSize({ width: 390, height: 700 });
  const box = await request.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  await request.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath(`image-usage-${theme}-390.png`) });
  await request.locator(':scope > summary').click();
  await expect(request.locator('p')).toHaveCount(0);
});

for (const theme of ['light', 'dark'] as const) test(`task records CLI totals stay separate and bounded ${theme}`, async ({ page }, info) => {
  await local(page, 'task-notes', theme, 'zh');
  await page.evaluate(({ trace }) => {
    const response = JSON.parse(JSON.stringify(trace).replaceAll('run-diagnostic', 'run-a'));
    const source = response.sources.find((s: any) => s.key.kind === 'message' && s.key.message_id === 'm-failed');
    source.data.modelRequests = { requests: [], omitted: 0, incomplete: 0, cliOmitted: 2,
      cliTurns: Array.from({ length: 25 }, (_, index) => ({ id: `shell-${index}`, engine: index === 1 ? 'claude' : 'codex', scope: 'cli_turn',
        outcome: index === 1 ? 'reported_failed' : index === 2 ? 'not_reported' : 'reported_completed',
        usage: index === 1 || index === 2 ? null : { inputTokens: 100, outputTokens: 0, cacheReadTokens: 80 },
        ...(index === 1 ? { limitation: 'crash_usage_unreliable', modelUsage: {
          scope: 'cli_call_snapshot', omittedModels: 2,
          items: Array.from({ length: 25 }, (_, i) => ({ model: `model-${i}`, usage: i === 2 ? null : {
            inputTokens: i * 10, outputTokens: i * 2, cacheReadTokens: i * 5 } })),
        }, inputMessages: {
          items: Array.from({ length: 25 }, (_, i) => ({ messageId: `msg-${i}`, model: i > 1 ? 'claude-second' : 'claude-first',
            usage: i === 2 ? null : { inputTokens: i * 10, cacheReadTokens: i * 5 } })), omittedReports: 3,
        } } : {}) })) };
    (window as any).traceResponse = response;
    (window as any).sourceReadResponse = source;
  }, { trace: taskTraceFixture });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  const trace = page.getByRole('region', { name: '任务轨迹', exact: true });
  const row = trace.locator('[data-task-trace-position]').filter({ hasText: 'm-failed' });
  await expect(trace.locator('[data-cli-turn]')).toHaveCount(0);
  await row.getByRole('button', { name: /助手内容/ }).click();
  await expect(row.locator('[data-cli-turn]')).toHaveCount(20);
  await expect(row).toContainText('不是单次请求、当前上下文占用');
  await expect(row.locator('[data-model-request]')).toHaveCount(0);
  const first = row.locator('[data-cli-turn="shell-0"]');
  await expect(first.locator('p')).toHaveCount(0);
  await first.locator('summary').focus();
  await first.locator('summary').press('Enter');
  await expect(first).toContainText('输入 100 · 输出 0');
  await expect(first).not.toContainText('输入 180');
  const body = await first.locator('p').first().elementHandle();
  await first.locator('summary').click();
  await first.locator('summary').click();
  expect(await body!.evaluate(el => el.isConnected)).toBe(true);
  await row.getByRole('button', { name: '再显示 20 个 CLI 回合' }).click();
  await expect(row.locator('[data-cli-turn]')).toHaveCount(25);
  await row.locator('[data-cli-turn="shell-1"] summary').click();
  await expect(row.locator('[data-cli-turn="shell-1"]')).toContainText('可能被清零');
  const claude = row.locator('[data-cli-turn="shell-1"]');
  await expect(claude.locator('[data-cli-input-message]')).toHaveCount(0);
  const inputsToggle = claude.locator('summary').filter({ hasText: '主循环输入' });
  await inputsToggle.focus();
  await inputsToggle.press('Enter');
  const inputs = claude.getByRole('group', { name: 'CLI 逐消息输入' });
  await expect(inputs.locator('[data-cli-input-message]')).toHaveCount(20);
  await expect(inputs).toContainText('容量省略 3 次报告（可能重复）');
  await expect(inputs.locator('[data-cli-input-message="msg-0"]')).toContainText('输入 0 token');
  await expect(inputs.locator('[data-cli-input-message="msg-2"]')).toContainText('输入 未知 token');
  await expect(inputs.locator('[data-cli-input-message="msg-2"] .task-input-bar')).toHaveCount(0);
  const inputNode = await inputs.locator('[data-cli-input-message="msg-0"]').elementHandle();
  await inputsToggle.click();
  await inputsToggle.click();
  expect(await inputNode!.evaluate(el => el.isConnected)).toBe(true);
  await inputs.getByRole('button', { name: '再显示 20 条输入消息' }).click();
  await expect(inputs.locator('[data-cli-input-message]')).toHaveCount(25);
  const modelsToggle = claude.locator('summary').filter({ hasText: '按模型用量' });
  await expect(claude.locator('[data-cli-model]')).toHaveCount(0);
  await expect(modelsToggle).toBeVisible();
  await modelsToggle.focus();
  await modelsToggle.press('Enter');
  const models = claude.getByRole('group', { name: 'CLI 按模型用量' });
  await expect(models.locator('[data-cli-model]')).toHaveCount(20);
  await expect(models).toContainText('包含子代理，不与主循环用量相加');
  await expect(models).toContainText('容量省略 2 个模型');
  await expect(models.locator('[data-cli-model="model-0"]')).toContainText('输入 0 · 输出 0');
  await expect(models.locator('[data-cli-model="model-2"]')).toContainText('输入 未知 · 输出 未知');
  await expect(models.locator('[data-cli-model="model-2"] .task-input-bar')).toHaveCount(0);
  const modelNode = await models.locator('[data-cli-model="model-0"]').elementHandle();
  await modelsToggle.click();
  await modelsToggle.click();
  expect(await modelNode!.evaluate(el => el.isConnected)).toBe(true);
  await models.getByRole('button', { name: '再显示 20 个模型' }).click();
  await expect(models.locator('[data-cli-model]')).toHaveCount(25);
  await page.setViewportSize({ width: 390, height: 760 });
  const box = await first.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  expect(await body!.evaluate(el => el.isConnected)).toBe(true);
  const inputBox = await inputs.boundingBox();
  expect(inputBox!.x + inputBox!.width).toBeLessThanOrEqual(390);
  expect(await inputNode!.evaluate(el => el.isConnected)).toBe(true);
  const modelBox = await models.boundingBox();
  expect(modelBox!.x + modelBox!.width).toBeLessThanOrEqual(390);
  expect(await modelNode!.evaluate(el => el.isConnected)).toBe(true);
  await modelsToggle.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath(`cli-totals-${theme}.png`) });
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.url.includes('/diagnostics')).length)).toBe(1);
});

test('task records trace reads model attempts locally and preserves unknown usage', async ({ page }, info) => {
  test.setTimeout(45_000);
  await local(page, 'task-notes', 'light', 'zh');
  await page.evaluate(({ trace, measured }) => {
    const response = JSON.parse(JSON.stringify(trace).replaceAll('run-diagnostic', 'run-a'));
    response.availability.request_usage = 'partial';
    Object.assign(measured.requests[0].attempts[0], {
      errorType: 'HTTPError', failurePhase: 'response_headers', retryReason: 'stream_http_fallback',
    });
    const source = response.sources.find((s: any) => s.key.kind === 'message' && s.key.message_id === 'm-failed');
    source.data.modelRequests = measured;
    (window as any).sourceReadResponse = source;
    (window as any).traceResponse = response;
  }, { trace: taskTraceFixture, measured: taskRequestFixture });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  const trace = page.getByRole('region', { name: '任务轨迹', exact: true });
  const row = trace.locator('[data-task-trace-position]').filter({ hasText: 'm-failed' });
  await expect(trace.locator('[data-model-request]')).toHaveCount(0);
  await row.getByRole('button', { name: /助手内容/ }).click();
  const requests = row.getByRole('group', { name: '已保存模型请求' });
  await expect(requests).toBeVisible();
  await expect(requests).toContainText('容量省略 3 项');
  await expect(requests).toContainText('未返回 1 项');
  await expect(requests.locator('[data-model-attempt]')).toHaveCount(0);
  const first = requests.locator('[data-model-request="request-a"]');
  await first.locator('summary').focus();
  await first.locator('summary').press('Enter');
  await expect(first.locator('[data-model-attempt]')).toHaveCount(2);
  await expect(first).toContainText('用量未返回');
  await expect(first).toContainText('输入 100');
  await expect(first).toContainText('输出 0');
  await expect(first).toContainText('缓存读取 40');
  await expect(first).toContainText('HTTP 502');
  await expect(first).toContainText('失败阶段：响应头');
  await expect(first).toContainText('HTTPError');
  await expect(first).toContainText('重试原因：流式请求收到可重试 HTTP 状态，改用 JSON');
  await expect(first).not.toContainText('输入 140');
  const node = await first.elementHandle();
  await page.setViewportSize({ width: 390, height: 700 });
  await expect(first).toBeVisible();
  expect(await node!.evaluate(el => el.isConnected)).toBe(true);
  const box = await requests.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: info.outputPath('model-request-details.png') });
  const source = row.locator('.task-trace-source').first().getByRole('button', { name: '查看来源', exact: true });
  await source.click();
  const detail = page.getByRole('region', { name: '来源证据' });
  await expect(detail.getByRole('group', { name: '已保存模型请求' })).toBeVisible();
  await page.getByRole('button', { name: '返回复盘', exact: true }).click();
  await expect(source).toBeFocused();
  await expect(first.locator('[data-model-attempt]')).toHaveCount(2);
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.url.includes('/diagnostics')).length)).toBe(1);
});

test('task records trace shows measured calls without inventing legacy duration', async ({ page }) => {
  await local(page, 'task-notes', 'light', 'zh');
  await page.evaluate(value => {
    const response = JSON.parse(JSON.stringify(value).replaceAll('run-diagnostic', 'run-a'));
    response.availability.tool_duration = 'partial';
    const tool = response.sources.find((source: any) => source.key.kind === 'tool' && source.key.tool_id === 'same-id');
    tool.data.executionTiming = { startedAt: '2026-09-16T00:00:00Z', finishedAt: '2026-09-16T00:00:00.125Z', elapsedMs: 125, measurement: 'executor_wall' };
    (window as any).traceResponse = response;
  }, taskTraceFixture);
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  const trace = page.getByRole('region', { name: '任务轨迹', exact: true });
  const failed = trace.locator('[data-task-trace-position]').filter({ hasText: 'm-failed' });
  await failed.getByRole('button', { name: /助手内容/ }).click();
  await expect(failed.getByText('调用耗时 125 ms', { exact: true })).toHaveCount(1);
  await expect(trace.getByText('调用耗时 0 ms', { exact: true })).toHaveCount(0);
  const row = await failed.elementHandle();
  await trace.locator('summary').filter({ hasText: '部分调用有实测' }).click();
  await expect(trace).toContainText('不含审批等待');
  await expect(trace).toContainText('不代表后台任务耗时');
  await page.setViewportSize({ width: 390, height: 700 });
  await expect(failed.getByText('调用耗时 125 ms', { exact: true })).toBeVisible();
  expect(await row!.evaluate(el => el.isConnected)).toBe(true);
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r:any) => r.url.includes('/diagnostics')).length)).toBe(1);
});

test('task records request history bounds DOM and keeps disclosure on replay', async ({ page }) => {
  await local(page, 'task-notes', 'dark', 'zh');
  await page.evaluate(({ trace, measured }) => {
    const response = JSON.parse(JSON.stringify(trace).replaceAll('run-diagnostic', 'run-a'));
    response.availability.request_usage = 'partial';
    const source = response.sources.find((s: any) => s.key.kind === 'message' && s.key.message_id === 'm-failed');
    source.data.modelRequests = { ...measured, requests: Array.from({ length: 128 }, (_, i) => ({ ...measured.requests[0], id: `request-${i}`, sequence: i + 1 })) };
    (window as any).traceResponse = response;
  }, { trace: taskTraceFixture, measured: taskRequestFixture });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordIndex(page);
  const trace = page.getByRole('region', { name: '任务轨迹', exact: true });
  const row = trace.locator('[data-task-trace-position]').filter({ hasText: 'm-failed' });
  await row.getByRole('button', { name: /助手内容/ }).click();
  await expect(row.locator('[data-model-request]')).toHaveCount(20);
  await expect(row.locator('[data-model-attempt]')).toHaveCount(0);
  const first = row.locator('[data-model-request="request-0"]');
  await first.locator('summary').click();
  const original = await first.elementHandle();
  await row.getByRole('button', { name: '再显示 20 个请求' }).click();
  await expect(row.locator('[data-model-request]')).toHaveCount(40);
  await trace.getByRole('button', { name: '刷新轨迹', exact: true }).click();
  await expect(trace.getByRole('status')).toContainText('本次读取已完成');
  expect(await original!.evaluate(el => el === document.querySelector('[data-model-request="request-0"]'))).toBe(true);
  await expect(first.locator('[data-model-attempt]')).toHaveCount(2);
  await expect(row.locator('[data-model-request]')).toHaveCount(40);
});

for (const theme of ['light', 'dark']) test(`task records trace recovers with an explicit recent range: ${theme}`, async ({ page }, info) => {
  await local(page, 'task-notes', theme, 'zh');
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await page.evaluate(() => { (window as any).traceReadError = true; });
  await openRecordIndex(page);
  const trace = page.getByRole('region', { name: '任务轨迹', exact: true });
  await expect(trace.getByRole('alert')).toBeVisible();
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.url.includes('/diagnostics')).length)).toBe(1);
  await page.evaluate(() => { (window as any).traceReadError = false; });
  await trace.getByRole('combobox', { name: '读取最近消息范围' }).click();
  await page.getByRole('option', { name: '最近 10 条消息' }).click();
  await expect(trace).toContainText('6 个消息位置');
  expect(await page.evaluate(() => (window as any).recordRequests.at(-1).url)).toContain('recent_messages=10');
  const node = await trace.locator('[data-task-trace-position]').first().elementHandle();
  await page.evaluate(() => { (window as any).traceReadError = true; });
  await trace.getByRole('combobox', { name: '读取最近消息范围' }).click();
  await page.getByRole('option', { name: '最近 20 条消息' }).click();
  await expect(trace.getByRole('alert')).toContainText('保留上次结果');
  expect(await node!.evaluate(el => el.isConnected)).toBe(true);
  await trace.getByRole('button', { name: '刷新轨迹', exact: true }).click();
  expect(await page.evaluate(() => (window as any).recordRequests.at(-1).url)).toContain('recent_messages=20');
  await page.getByRole('button', { name: '会话材料', exact: true }).click();
  await openRecordIndex(page);
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.url.includes('/diagnostics')).length)).toBe(4);
  await page.setViewportSize({ width: 390, height: 780 });
  const controls = trace.getByRole('group', { name: '最近消息范围' });
  await controls.scrollIntoViewIfNeeded();
  await expect(controls.getByRole('combobox')).toHaveCount(1);
  const box = await controls.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  // Keyboard entry targets the trigger; WebKit pointer clicks do not imply keyboard focus.
  await controls.getByRole('combobox').press('ArrowDown');
  await controls.getByRole('combobox').press('Home');
  await controls.getByRole('combobox').press('Enter');
  await expect.poll(() => page.evaluate(() => (window as any).recordRequests.at(-1).url)).toContain('recent_messages=1');
  expect(await page.evaluate(() => (window as any).recordRequests.every((r: any) => r.method === 'GET'))).toBe(true);
  await page.screenshot({ path: info.outputPath(`trace-range-${theme}.png`) });
});

test('task records trace retains prior results on error, validates range and rejects hidden or other-task responses', async ({page}) => {
  await local(page,'task-notes','light','zh');
  await page.getByRole('button',{name:/打开任务记录/}).click();
  await openRecordIndex(page);
  const trace=page.getByRole('region',{name:'任务轨迹',exact:true});
  await expect(trace).toContainText('6 个消息位置');
  await page.evaluate(()=>{(window as any).traceReadError=true;});
  await trace.getByRole('button',{name:'刷新轨迹',exact:true}).click();
  await expect(trace.getByRole('alert')).toContainText('保留上次结果');
  await expect(trace).toContainText('6 个消息位置');
  await trace.locator('summary').filter({hasText:'限定消息范围'}).click();
  await trace.getByLabel('起始消息 ID',{exact:true}).fill('m-failed');
  await trace.getByRole('button',{name:'读取此范围',exact:true}).click();
  await expect(trace.getByText('请同时填写起止消息 ID，或同时留空。')).toBeVisible();
  expect(await page.evaluate(()=>(window as any).recordRequests.filter((r:any)=>r.url.includes('/diagnostics')).length)).toBe(2);
  await trace.getByLabel('结束消息 ID',{exact:true}).fill('m-read');
  await page.evaluate(()=>{const w=window as any;w.traceReadError=false;w.holdTraceReads=true;});
  await trace.getByRole('button',{name:'读取此范围',exact:true}).click();
  await expect(trace.getByRole('status')).toContainText('正在读取');
  expect(await page.evaluate(()=>(window as any).recordRequests.at(-1).url)).toContain('first_message_id=m-failed&last_message_id=m-read');
  await page.getByRole('button', { name: '会话材料', exact: true }).click();
  await expect.poll(()=>page.evaluate(()=>(window as any).traceReadSignals.at(-1).aborted)).toBe(true);
  await page.evaluate(value=>{const w=window as any;w.pendingTraceReads.shift()({...value,run_id:'run-a',source_range:{...value.source_range,last_message_id:'迟到旧范围'}});w.holdTraceReads=false;},taskTraceFixture);
  await openRecordIndex(page);
  await expect(trace.getByRole('status')).toContainText('已完成');
  await expect(trace).not.toContainText('迟到旧范围');
  await page.evaluate(()=>{(window as any).holdTraceReads=true;});
  await trace.getByRole('button',{name:'刷新轨迹',exact:true}).click();
  await expect(trace.getByRole('status')).toContainText('正在读取');
  await page.evaluate(()=>(window as any).openTaskRecords('run-b'));
  await expect.poll(()=>page.evaluate(()=>(window as any).traceReadSignals.at(-1).aborted)).toBe(true);
  await page.evaluate(value=>{const w=window as any;w.pendingTraceReads.at(-1)({...value,run_id:'run-a',source_range:{...value.source_range,last_message_id:'另一任务迟到'}});w.holdTraceReads=false;},taskTraceFixture);
  await page.evaluate(()=>(window as any).openTaskRecords('run-a'));
  await expect(page.getByRole('tablist',{name:'任务记录视图'}).getByRole('tab',{name:'概况',exact:true})).toHaveAttribute('aria-selected','true');
  await openRecordIndex(page);
  await expect(trace).toContainText('6 个消息位置');
  await expect(trace).not.toContainText('另一任务迟到');
});

for(const theme of ['light','dark']) test(`task records trace bounds long history and keeps native host reading: ${theme}`,async({page},info)=>{
  await page.setViewportSize({width:460,height:740});
  await page.addInitScript(()=>{(window as any).taskRecordsUseHost=true;});
  await local(page,'task-notes',theme,'zh');
  await page.evaluate(value=>{
    const w=window as any;
    w.traceResponse={...value,run_id:'run-a',source_range:{...value.source_range,first_message_id:'m-0',last_message_id:'m-99'},
      sources:Array.from({length:100},(_,i)=>({key:{kind:'message',run_id:'run-a',message_id:'m-'+i},text:'用户原话：核对反馈对象，不能自动当作认可。'.repeat(8),data:{agent:'User'},limitations:[]}))};
    w.traceLongTasks=null;
    if(PerformanceObserver.supportedEntryTypes.includes('longtask')){w.traceLongTasks=[];new PerformanceObserver(list=>w.traceLongTasks.push(...list.getEntries().map(e=>e.duration))).observe({type:'longtask'});}
  },taskTraceFixture);
  await page.getByRole('button',{name:/打开任务记录/}).click();
  await openRecordIndex(page);
  const trace=page.getByRole('region',{name:'任务轨迹',exact:true});
  await expect(trace).toContainText('100 个消息位置');
  await expect(trace.locator('[data-task-trace-position]')).toHaveCount(20);
  const overview=trace.getByRole('group',{name:'消息位置概览'});
  await expect(overview.getByRole('button')).toHaveCount(24);
  const node=await trace.locator('[data-task-trace-position]').first().elementHandle();
  expect(await trace.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  const before=await trace.evaluate(el=>el.querySelectorAll('*').length);
  expect(before).toBeLessThan(600);
  await page.screenshot({path:info.outputPath(`trace-${theme}-overview.png`)});
  await overview.getByRole('button').last().focus();
  await overview.getByRole('button').last().press('Space');
  await expect(trace.locator('[data-trace-selected="true"]')).toBeFocused();
  await expect(trace.locator('[data-task-trace-position]')).toHaveCount(100);
  expect(await node!.evaluate(el=>el===document.querySelector('[data-task-trace-position]'))).toBe(true);
  const body=page.locator('.task-record-view-body:not([hidden])');
  await expect.poll(()=>body.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
  const position=await body.evaluate(el=>el.scrollTop);
  await page.getByRole('tablist',{name:'任务记录视图'}).getByRole('tab',{name:'概况',exact:true}).click();
  await openRecordIndex(page);
  expect(await body.evaluate(el=>el.scrollTop)).toBe(position);
  // Profile the real RightPanel subtree and sample frames; lack of longtask support is null.
  const metrics=await page.evaluate(async()=>{
    const w=window as any,frames:number[]=[];
    await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
    const commitsBefore=w.recordCommits.length;
    await new Promise<void>(resolve=>{let last=performance.now();const sample=(now:number)=>{frames.push(now-last);last=now;if(frames.length<30)requestAnimationFrame(sample);else resolve();};requestAnimationFrame(sample);});
    return {commits:w.recordCommits,idleCommits:w.recordCommits.length-commitsBefore,longTasks:w.traceLongTasks,frames,dom:document.querySelector('.task-trace-reader')!.querySelectorAll('*').length,bodyScroll:document.scrollingElement!.scrollTop,requests:w.recordRequests.filter((r:any)=>r.url.includes('/diagnostics')).length};
  });
  expect(metrics.idleCommits).toBe(0);
  expect(metrics.requests).toBe(1);
  expect(metrics.bodyScroll).toBe(0);
  await info.attach('trace-performance',{body:JSON.stringify({...metrics,initialDom:before}),contentType:'application/json'});
  await page.screenshot({path:info.outputPath(`trace-${theme}-local.png`)});
  const refreshButton = await trace.getByRole('button',{name:'刷新轨迹',exact:true}).elementHandle();
  await page.evaluate(()=>(window as any).hideTaskRecords());
  await expect(page.locator('.g2-workspace-panel')).toHaveClass(/is-closed/);
  expect(await refreshButton!.evaluate(element=>{(element as HTMLElement).focus();return document.activeElement===element;})).toBe(false);
  // The host intentionally retains/clips its DOM for the existing close motion.
  await expect(page.locator('.g2-workspace-panel')).toHaveCSS('width','0px');
  await expect(page.locator('.g2-workspace-panel__shell')).toHaveCSS('pointer-events','none');
  const requests=await page.evaluate(()=>(window as any).recordRequests.length);
  await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  expect(await page.evaluate(()=>(window as any).recordRequests.length)).toBe(requests);
});

test('task records clear confirmation shows counts and never clears on preparation failure', async ({ page }) => {
  await local(page, 'composer', 'light', 'zh');
  await page.getByRole('button', { name: '附加', exact: true }).click();
  await page.getByRole('menuitem', { name: /更多/ }).click();
  const clear = page.getByTestId('clear-conversation-menu-item');
  await clear.click();
  await expect(clear).toBeDisabled();
  await page.evaluate(() => (window as any).rejectRecordClear());
  await expect(page.getByRole('alert')).toContainText('记录读取失败');
  expect(await page.evaluate(() => (window as any).composerActions.filter((action:any[])=>action[0]==='clear'))).toEqual([]);
  await clear.click();
  await page.evaluate(() => (window as any).resolveRecordClear());
  await expect(page.locator('.task-record-clear-notice[role="status"]')).toContainText('任务记录 3 项，其中人工观察 2 项');
  await clear.click();
  expect(await page.evaluate(() => (window as any).composerActions.filter((action:any[])=>action[0]==='clear'))).toEqual([['clear',{document_id:'clear-doc',revision:4,entry_count:3,observation_count:2}]]);
});

test('task records readable range does not generate and rejects reversed endpoints', async ({page}) => {
  await local(page, 'task-notes', 'light', 'zh');
  await page.getByRole('button', {name: /打开任务记录/}).click();
  await page.getByText('整理范围：全部已保留来源', {exact: true}).click();
  expect(await page.evaluate(() => (window as any).recordRequests.some((r: any) => r.url.includes('/range-options')))).toBe(false);
  await page.getByRole('button', {name:'选择一段对话',exact:true}).click();
  const update = page.getByRole('button', {name:'更新记录',exact:true});
  await expect(update).toBeDisabled();
  await page.getByRole('button', {name:'设为开始：自动回归通过，安装尚未验证',exact:true}).click();
  await page.getByRole('button', {name:'设为结束：请先修复暂停问题',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('结束在开始之前');
  await expect(update).toBeDisabled();
  await page.getByRole('button', {name:'设为开始：请先修复暂停问题',exact:true}).click();
  await expect(update).toBeEnabled();
  await expect(page.getByText('本次更新仅限已选对话范围；可在下方调整。', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r:any)=>r.method==='POST'))).toEqual([]);
  await expect(page.getByRole('textbox',{name:/消息 ID/})).toHaveCount(0);
  await page.getByRole('button',{name:'全部已保留来源',exact:true}).click();
  await expect(page.getByText('本次更新仅限已选对话范围；可在下方调整。', { exact: true })).toHaveCount(0);
  await update.click();
  expect(await page.evaluate(() => JSON.parse((window as any).recordRequests.find((r:any)=>r.url.endsWith('/update')).body).range)).toBeNull();
});

test('task records range read failure preserves selection and hiding rejects late responses', async ({page}) => {
  await page.addInitScript(() => { (window as any).taskRecordsUseHost=true; });
  await local(page, 'task-notes', 'light', 'zh');
  await page.getByRole('button',{name:'打开任务记录',exact:true}).click();
  await page.getByText('整理范围：全部已保留来源',{exact:true}).click();
  await page.getByRole('button',{name:'选择一段对话',exact:true}).click();
  await page.getByRole('button',{name:'设为开始：请先修复暂停问题',exact:true}).click();
  await page.getByRole('button',{name:'设为结束：自动回归通过，安装尚未验证',exact:true}).click();
  await page.evaluate(() => { (window as any).rangeReadError=true; });
  await page.getByRole('button',{name:'重新读取并选择',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('范围来源已变化');
  await expect(page.locator('.task-record-range-selection')).toContainText('请先修复暂停问题');
  await expect(page.getByRole('button',{name:'更新记录',exact:true})).toBeEnabled();
  await page.evaluate(() => { const w=window as any; w.rangeReadError=false;w.holdRangeReads=true; });
  await page.getByRole('button',{name:'重新读取并选择',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as any).pendingRangeReads?.length)).toBe(1);
  await expect(page.getByRole('button',{name:'更新记录',exact:true})).toBeDisabled();
  await expect(page.getByRole('button',{name:'选择一段对话',exact:true})).toBeDisabled();
  await page.evaluate(()=>(window as any).hideTaskRecords());
  await expect.poll(()=>page.evaluate(()=>(window as any).rangeReadSignals.at(-1).aborted)).toBe(true);
  await page.evaluate(() => { const w=window as any;w.pendingRangeReads[0]({items:[],total:0,limitations:[],before_message_id:null});w.holdRangeReads=false;w.openTaskRecords(); });
  await expect(page.locator('.task-record-range-selection')).toContainText('请先修复暂停问题');
  await expect(page.getByRole('button',{name:'设为开始：请先修复暂停问题',exact:true})).toBeVisible();
  // Reopening does not silently start another request or change to all sources.
  expect(await page.evaluate(()=>(window as any).rangeReadSignals.length)).toBe(3);
  await page.getByRole('button',{name:'重新读取并选择',exact:true}).click();
  await expect(page.locator('.task-record-range-selection')).toContainText('尚未选择');
});

test('task records range request cannot cross A B A session identity or replace all-source choice', async ({page}) => {
  await page.addInitScript(() => { const w=window as any;w.taskRecordsUseHost=true;w.holdRangeReads=true; });
  await local(page,'task-notes','light','zh');
  await page.getByRole('button',{name:'打开任务记录',exact:true}).click();
  await page.getByText('整理范围：全部已保留来源',{exact:true}).click();
  await page.getByRole('button',{name:'选择一段对话',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as any).pendingRangeReads?.length)).toBe(1);
  await page.evaluate(()=>(window as any).openTaskRecords('run-b'));
  await expect.poll(()=>page.evaluate(()=>(window as any).rangeReadSignals[0].aborted)).toBe(true);
  await page.evaluate(()=>(window as any).openTaskRecords('run-a'));
  // Disclosure state belongs to A. Its previous in-flight read does not.
  await expect(page.locator('.task-record-range')).toHaveJSProperty('open',true);
  await page.getByRole('button',{name:'选择一段对话',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as any).pendingRangeReads?.length)).toBe(2);
  await page.getByRole('button',{name:'全部已保留来源',exact:true}).click();
  await page.evaluate(() => { const w=window as any;const late={items:[{message_id:'late',position:0,role:'User',time:null,preview:'过期来源'}],total:1,limitations:[]};w.pendingRangeReads.forEach((resolve:any)=>resolve(late)); });
  await expect(page.getByText('整理范围：全部已保留来源',{exact:true})).toBeVisible();
  await expect(page.getByText('过期来源',{exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'更新记录',exact:true}).click();
  expect(await page.evaluate(()=>JSON.parse((window as any).recordRequests.find((r:any)=>r.url.endsWith('/update')).body).range)).toBeNull();
});

for (const theme of ['light','dark']) test(`task records readable range paginates bounded previews in narrow sidebar: ${theme}`, async ({page},info) => {
  await page.setViewportSize({width:390,height:800});
  await page.addInitScript(() => { const w=window as any;w.rangeResponse={run_id:'run-a',captured_at:'2026-09-24T09:00:00Z',items:Array.from({length:50},(_,i)=>({message_id:'later-'+i,position:10+i,role:i%2?'Assistant':'User',time:'09:30',preview:'消息 '+i+'：核对当前目标，继续验证暂停问题'})),total:60,before_message_id:'later-0',has_archive:true,include_archive:false,limitations:['仅当前保留对话']}; });
  await local(page,'task-notes',theme,'zh');
  await page.evaluate(() => { const w=window as any;w.rangeLatestResponse=structuredClone(w.rangeResponse); });
  await page.getByRole('button',{name:/打开任务记录/}).click();
  await page.getByText('整理范围：全部已保留来源',{exact:true}).click();
  await page.getByRole('button',{name:'选择一段对话',exact:true}).click();
  await expect(page.locator('.task-record-range-list > li')).toHaveCount(50);
  await page.getByRole('button',{name:'设为结束：消息 0：核对当前目标，继续验证暂停问题',exact:true}).click();
  await page.evaluate(() => { const w=window as any;w.rangeResponse={...w.rangeResponse,items:[{message_id:'early',position:0,role:'User',time:null,preview:'最初要求：完成安装验证'}],before_message_id:null}; });
  await page.getByRole('button',{name:'更早的对话',exact:true}).click();
  await expect(page.locator('.task-record-range-list > li')).toHaveCount(1);
  await page.getByRole('button',{name:'设为开始：最初要求：完成安装验证',exact:true}).click();
  await expect(page.getByRole('button',{name:'更新记录',exact:true})).toBeEnabled();
  await expect(page.locator('.task-record-range-selection')).toContainText('消息 0');
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r:any)=>r.url.includes('/range-options')).at(-1).url)).toContain('before_message_id=later-0');
  const geometry = await page.locator('.task-record-view-body:visible').evaluate(el=>({width:el.clientWidth,scrollWidth:el.scrollWidth}));
  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width+1);
  await page.screenshot({path:info.outputPath(`range-${theme}.png`)});
  await page.evaluate(() => { const w=window as any;w.rangeResponse=w.rangeLatestResponse; });
  await page.getByRole('button',{name:'最近的对话',exact:true}).click();
  await expect(page.locator('.task-record-range-list > li')).toHaveCount(50);
  await expect(page.locator('.task-record-range-selection')).toContainText('最初要求：完成安装验证');
  await page.evaluate(() => { const w=window as any;w.rangeResponse={...w.rangeResponse,include_archive:true}; });
  await page.getByRole('button',{name:'读取压缩前记录',exact:true}).click();
  await expect(page.locator('.task-record-range-selection')).toContainText('尚未选择');
  await expect(page.getByRole('button',{name:'更新记录',exact:true})).toBeDisabled();
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r:any)=>r.url.includes('/range-options')).at(-1).url)).toContain('include_archive=true');
});

for (const theme of ['light', 'dark']) test(`task records manual update fixes model scope and preserves original host DOM: ${theme}`, async ({page}, info) => {
  await page.setViewportSize({width: 500, height: 760});
  await page.addInitScript(() => { const w = window as any; w.taskRecordsUseHost = true; w.holdRecordUpdates = true; });
  await local(page, 'task-notes', theme, 'zh');
  expect(await page.evaluate(() => (window as any).recordRequests.length)).toBe(0);
  await page.getByRole('button', {name: '打开任务记录', exact: true}).click();
  await openRecordItems(page);
  const row = page.locator('[data-task-note-entry]').first();
  await row.locator(':scope > details > summary').click();
  await row.locator(':scope > label').click();
  await page.getByRole('button', {name: '添加观察', exact: true}).click();
  await page.getByLabel(/^人工观察/).fill('尚缺安装验证，继续保留这个草稿');
  await page.getByText('整理范围：全部已保留来源', {exact: true}).click();
  await page.getByRole('button', {name: '选择一段对话', exact: true}).click();
  await page.getByRole('button', {name: '设为开始：请先修复暂停问题', exact: true}).click();
  const update = page.getByRole('button', {name: '更新记录', exact: true});
  await expect(update).toBeDisabled();
  await expect(page.getByRole('status').filter({hasText:'请选好开始和结束'})).toBeVisible();
  await page.getByRole('button', {name: '设为结束：自动回归通过，安装尚未验证', exact: true}).click();
  await page.getByText('整理选项', {exact: true}).click();
  await page.getByText('仅更新所选事项', {exact: true}).click();
  await expect(page.getByRole('checkbox', {name: '仅更新所选事项', exact: true})).toBeChecked();
  await page.evaluate(() => { (window as any).originalRecordRow = document.querySelector('[data-task-note-entry]'); });
  // Two synchronous clicks exercise the request ref before React commits disabled.
  await update.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect.poll(() => page.evaluate(() => (window as any).pendingRecordUpdates?.length)).toBe(1);
  await expect(page.locator('.task-record-operation')).toContainText('整理目标与脉络');
  await expect(page.getByRole('timer')).toHaveText(/\d+:\d{2}/);
  const firstTime = await page.getByRole('timer').textContent();
  await expect(page.getByRole('timer')).not.toHaveText(firstTime!);
  expect(await page.evaluate(() => (window as any).pendingRecordUpdates.length)).toBe(1);
  const request = await page.evaluate(() => JSON.parse((window as any).recordRequests.find((r: any) => r.url.endsWith('/update')).body));
  expect(request.model_id).toBe('session-model');
  expect(request.range).toEqual({first_message_id: 'message-a', last_message_id: 'message-b'});
  expect(request.entry_ids).toHaveLength(1);
  await page.evaluate(() => (window as any).changeRecordModel('next-model'));
  await expect(update).toBeDisabled();
  await expect(page.getByRole('button', {name: '保存观察', exact: true})).toBeDisabled();
  await expect(page.getByLabel(/^人工观察/)).toHaveValue('尚缺安装验证，继续保留这个草稿');
  await page.screenshot({path: info.outputPath(`record-updating-${theme}.png`)});
  await page.locator('.task-record-toolbar').screenshot({ path: info.outputPath(`record-progress-${theme}.png`), animations: 'disabled' });
  await page.evaluate(() => {
    const w = window as any, next = structuredClone(w.recordServerDocument);
    next.revision++; next.entries[0].updated_revision++;
    w.recordServerDocument = next; w.pendingRecordUpdates.shift()(next);
  });
  await expect(page.getByText('任务记录已保存，请核对归纳与证据。', {exact: true})).toBeVisible();
  await expect(page.getByText('选中内容已变化，请重新核对。', {exact: true})).toBeVisible();
  expect(await page.evaluate(() => (window as any).originalRecordRow === document.querySelector('[data-task-note-entry]'))).toBe(true);
  await expect(row.locator(':scope > details')).toHaveAttribute('open', '');
  await expect(row.getByRole('checkbox')).toBeChecked();
  await expect(page.getByLabel(/^人工观察/)).toHaveValue('尚缺安装验证，继续保留这个草稿');
  await expect(update).toBeDisabled();
  await page.getByRole('button', {name: '已核对当前内容'}).click();
  await update.click();
  const calls = await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.url.endsWith('/update')).map((r: any) => JSON.parse(r.body)));
  expect(calls).toHaveLength(2);
  expect(calls[1].model_id).toBe('next-model');
  expect(calls[1].request_id).not.toBe(request.request_id);
  await page.evaluate(() => (window as any).pendingRecordUpdates.shift()((window as any).recordServerDocument));
});

test('task records manual cancel waits for release and stale acknowledgement cannot overwrite a later save', async ({page}) => {
  await page.addInitScript(() => { (window as any).holdRecordUpdates = true; });
  await local(page, 'task-notes', 'light', 'zh');
  await page.getByRole('button', {name: /打开任务记录/}).click();
  await openRecordItems(page);
  const update = page.getByRole('button', {name: '更新记录', exact: true});
  await update.click();
  await page.getByRole('button', {name: '取消整理', exact: true}).click();
  await expect(page.getByText('正在取消')).toBeVisible();
  await expect(update).toBeDisabled();
  await expect(page.getByRole('button', {name: '刷新已保存记录'})).toBeDisabled();
  await page.evaluate(() => (window as any).pendingRecordUpdates.shift()(null, 409));
  await expect(page.getByText('本次整理已取消，已有记录保留。')).toBeVisible();
  await expect(page.locator('.task-record-feedback')).toHaveCount(0);
  await update.click();
  await page.evaluate(() => { (window as any).holdRecordCancels = true; });
  await page.getByRole('button', {name: '取消整理', exact: true}).click();
  await page.evaluate(() => {
    const w = window as any;
    w.oldCancelDocument = structuredClone(w.recordServerDocument);
    const next = structuredClone(w.recordServerDocument); next.revision++; next.entries[0].title = '真实已保存的新记录';
    w.recordServerDocument = next; w.pendingRecordUpdates.shift()(next);
  });
  await expect(page.locator('[data-task-note-entry]').getByText('真实已保存的新记录', {exact: true})).toBeVisible();
  // A late cancel response from the completed request must not replace later data.
  await page.evaluate(() => (window as any).pendingRecordCancels.shift()({status: 'saved', document: (window as any).oldCancelDocument}));
  await expect(page.locator('[data-task-note-entry]').getByText('真实已保存的新记录', {exact: true})).toBeVisible();
  await expect(page.getByText('任务记录已保存，请核对归纳与证据。')).toBeVisible();
  const calls = await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.method === 'POST'));
  expect(JSON.parse(calls[1].body).request_id).toBe(JSON.parse(calls[0].body).request_id);
});

test('task records manual update closes exact request and rejects A-B-A late responses', async ({page}) => {
  await page.addInitScript(() => { const w = window as any; w.taskRecordsUseHost = true; w.holdRecordUpdates = true; });
  await local(page, 'task-notes', 'light', 'zh');
  await page.getByRole('button', {name: '打开任务记录', exact: true}).click();
  await page.getByRole('button', {name: '更新记录', exact: true}).click();
  await page.evaluate(() => (window as any).hideTaskRecords());
  await expect.poll(() => page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.url.endsWith('/cancel')).length)).toBe(1);
  expect(await page.evaluate(() => (window as any).recordUpdateSignals[0].aborted)).toBe(true);
  await page.evaluate(() => (window as any).openTaskRecords('run-b'));
  await expect(page.getByRole('button', {name: '更新记录', exact: true})).toBeEnabled();
  await page.evaluate(() => (window as any).openTaskRecords('run-a'));
  await expect(page.getByRole('button', {name: '更新记录', exact: true})).toBeEnabled();
  await page.evaluate(() => {
    const w = window as any, stale = structuredClone(w.recordServerDocument);
    stale.entries[0].title = '迟到整理禁止显示'; w.pendingRecordUpdates.shift()(stale);
  });
  await expect(page.getByText('迟到整理禁止显示')).toHaveCount(0);
  const calls = await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.method === 'POST'));
  expect(calls).toHaveLength(2);
  expect(calls[1].url).toMatch(/run-a\/cancel$/);
  expect(JSON.parse(calls[1].body).request_id).toBe(JSON.parse(calls[0].body).request_id);
});

test('task records manual uncertain retry preserves original request after refresh and never chooses a fallback model', async ({page}) => {
  await page.addInitScript(() => { (window as any).recordUpdateError = true; });
  await local(page, 'task-notes', 'light', 'zh');
  await page.getByRole('button', {name: /打开任务记录/}).click();
  await page.getByRole('button', {name: '更新记录', exact: true}).click();
  await expect(page.locator('.task-record-feedback')).toContainText('整理保存失败');
  await page.evaluate(() => { const w = window as any; w.recordServerDocument.revision++; });
  await page.getByRole('button', {name: '刷新已保存记录'}).click();
  await page.evaluate(() => { (window as any).recordUpdateError = false; });
  await page.getByRole('button', {name: '更新记录', exact: true}).click();
  await expect(page.getByText('任务记录已保存，请核对归纳与证据。')).toBeVisible();
  const requests = await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.url.endsWith('/update')).map((r: any) => JSON.parse(r.body)));
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
  await page.evaluate(() => (window as any).changeRecordModel(''));
  await expect(page.getByRole('button', {name: '更新记录', exact: true})).toBeDisabled();
  await expect(page.getByText('当前任务没有可直接调用的整理模型；已有记录仍可阅读，也可添加观察。')).toBeVisible();
  await expect(page.getByRole('button', {name: '添加观察', exact: true})).toBeEnabled();
  await page.getByRole('button', {name: '添加观察', exact: true}).click();
  await page.getByLabel(/^人工观察/).fill('整理之后补充的人工核对');
  await page.getByRole('button', {name: '保存观察', exact: true}).click();
  await expect(page.getByText('观察已保存', {exact: true})).toBeVisible();
});

test('task records manual reopened operation checks only known work and stops after release', async ({page}) => {
  await page.addInitScript(() => { (window as any).recordServerOperation = {request_id: 'known-request', status: 'cancelling'}; });
  await local(page, 'task-notes', 'light', 'zh');
  await page.clock.install();
  await page.getByRole('button', {name: /打开任务记录/}).click();
  await expect(page.getByText('正在取消')).toBeVisible();
  await page.evaluate(() => { (window as any).holdRecordReads = true; });
  await page.clock.runFor(600);
  await expect.poll(() => page.evaluate(() => (window as any).recordRequests.length)).toBe(2);
  await page.clock.runFor(2000);
  expect(await page.evaluate(() => (window as any).recordRequests.length)).toBe(2);
  await page.evaluate(() => { const w = window as any; w.recordServerOperation = null; w.pendingRecordReads.shift()(w.recordServerDocument); });
  await expect(page.getByRole('button', {name: '更新记录', exact: true})).toBeEnabled();
  const count = await page.evaluate(() => (window as any).recordRequests.length);
  await page.clock.runFor(5000);
  expect(await page.evaluate(() => (window as any).recordRequests.length)).toBe(count);
  expect(await page.evaluate(() => (window as any).recordRequests.every((r: any) => r.method === 'GET'))).toBe(true);
});

test('task records manual cancellation failure offers a working retry and reports an already saved result', async ({page}) => {
  await page.addInitScript(() => { const w = window as any; w.holdRecordUpdates = true; w.recordCancelError = true; });
  await local(page, 'task-notes', 'light', 'zh');
  await page.getByRole('button', {name: /打开任务记录/}).click();
  await page.getByRole('button', {name: '更新记录', exact: true}).click();
  await page.getByRole('button', {name: '取消整理', exact: true}).click();
  await expect(page.locator('.task-record-feedback')).toContainText('取消未确认');
  await expect(page.getByRole('button', {name: '刷新已保存记录'})).toBeDisabled();
  await page.evaluate(() => {
    const w = window as any;
    w.recordCancelError = false; w.recordCancelResult = {status: 'saved', document: w.recordServerDocument};
  });
  await page.getByRole('button', {name: '重试取消整理', exact: true}).click();
  await expect(page.getByText('记录已在取消前保存，未撤销保存。')).toBeVisible();
  await expect(page.locator('.task-record-feedback')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).recordUpdateSignals[0].aborted)).toBe(true);
  await page.evaluate(() => (window as any).pendingRecordUpdates.shift()(null, 409));
  await expect(page.getByText('记录已在取消前保存，未撤销保存。')).toBeVisible();
  await expect(page.getByRole('button', {name: '更新记录', exact: true})).toBeEnabled();
});

test('task records manual reopening waits for the first slow read before checking retained operation', async ({page}) => {
  await page.addInitScript(() => { const w = window as any; w.taskRecordsUseHost = true; w.holdRecordUpdates = true; });
  await local(page, 'task-notes', 'light', 'zh');
  await page.clock.install();
  await page.getByRole('button', {name: '打开任务记录', exact: true}).click();
  await page.getByRole('button', {name: '更新记录', exact: true}).click();
  await page.evaluate(() => (window as any).hideTaskRecords());
  await expect.poll(() => page.evaluate(() => (window as any).recordUpdateSignals[0].aborted)).toBe(true);
  await page.evaluate(() => { const w = window as any; w.holdRecordReads = true; w.openTaskRecords(); });
  await expect.poll(() => page.evaluate(() => (window as any).pendingRecordReads.length)).toBe(1);
  await page.clock.runFor(2000);
  expect(await page.evaluate(() => (window as any).pendingRecordReads.length)).toBe(1);
  await page.evaluate(() => { const w = window as any; w.pendingRecordReads.shift()(w.recordServerDocument); w.pendingRecordUpdates.shift()(null, 409); });
  await expect(page.getByRole('button', {name: '更新记录', exact: true})).toBeEnabled();
});

test('task records manual first organization starts from no document while frozen tasks remain read only', async ({page}) => {
  await page.addInitScript(() => { const w = window as any; w.recordServerDocument = null; w.holdRecordUpdates = true; });
  await local(page, 'task-notes', 'light', 'zh');
  await page.getByRole('button', {name: /打开任务记录/}).click();
  await page.getByRole('button', {name: '整理任务记录', exact: true}).click();
  const request = await page.evaluate(() => JSON.parse((window as any).recordRequests.find((r: any) => r.url.endsWith('/update')).body));
  expect(request).toMatchObject({document_id: null, expected_revision: 0, range: null, entry_ids: null, model_id: 'session-model'});
  await page.evaluate(document => (window as any).pendingRecordUpdates.shift()(document), taskNotesFixture.document);
  await expect(page.getByRole('button', {name: '更新记录', exact: true})).toBeEnabled();
  await page.addInitScript(() => { const w = window as any; w.taskRecordsUseHost = true; w.recordReadOnly = true; });
  await local(page, 'task-notes', 'light', 'zh');
  await page.getByRole('button', {name: '打开任务记录', exact: true}).click();
  await expect(page.getByRole('button', {name: '整理任务记录', exact: true})).toBeDisabled();
  await expect(page.getByText('任务已冻结，已有记录只读。', {exact: true})).toHaveCount(1);
  await expect(page.getByRole('button', {name: '添加观察', exact: true})).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).recordRequests.every((r: any) => r.method === 'GET'))).toBe(true);
});

test('task records read once, retain DOM and selections, and save manual observations without model calls', async ({ page }) => {
  await local(page, 'task-notes', 'light', 'zh');
  expect(await page.evaluate(() => (window as any).recordRequests.length)).toBe(0);
  const ring = page.getByRole('button', { name: /打开任务记录/ });
  await ring.click();
  await openRecordItems(page);
  const row = page.locator('[data-task-note-entry]').first();
  await expect(row).toBeVisible();
  await expect(page.getByRole('button', { name: '更新记录', exact: true })).toBeEnabled();
  await row.locator(':scope > details > summary').click();
  await expect(row.locator('[data-task-note-evidence]')).toBeVisible();
  const before = await row.boundingBox();
  await row.locator(':scope > label').click();
  await expect(row.getByRole('checkbox')).toBeChecked();
  expect((await row.boundingBox())?.height).toBe(before?.height);
  await page.evaluate(() => { (window as any).originalRecordRow = document.querySelector('[data-task-note-entry]'); });
  await ring.click();
  expect(await page.evaluate(() => (window as any).recordRequests.length)).toBe(1);
  await page.getByRole('button', { name: '会话材料', exact: true }).click();
  await expect(page.getByText('当前会话材料', { exact: true })).toBeVisible();
  await ring.click();
  expect(await page.evaluate(() => (window as any).recordRequests.length)).toBe(1);
  await expect(row.getByRole('checkbox')).toBeChecked();
  await expect(row.locator(':scope > details')).toHaveAttribute('open', '');
  await page.evaluate(() => { const w = window as any; w.recordServerDocument = structuredClone(w.recordServerDocument); w.recordServerDocument.revision++; w.recordServerDocument.entries[0].updated_revision++; w.holdRecordReads = true; });
  await page.getByRole('button', { name: '刷新已保存记录' }).click();
  await expect(row).toBeVisible();
  await page.evaluate(() => { const w = window as any; w.pendingRecordReads.shift()(w.recordServerDocument); w.holdRecordReads = false; });
  await expect(page.getByText('选中内容已变化，请重新核对。')).toBeVisible();
  expect(await page.evaluate(() => (window as any).originalRecordRow === document.querySelector('[data-task-note-entry]'))).toBe(true);
  await page.getByRole('button', { name: '已核对当前内容' }).click();
  await page.getByRole('button', { name: '添加观察', exact: true }).click();
  await page.getByLabel(/^人工观察/).fill('安装验证仍缺，不能标记全部解决');
  await page.evaluate(() => { (window as any).recordSaveError = true; });
  await page.getByRole('button', { name: '保存观察', exact: true }).click();
  await expect(page.locator('.task-record-feedback')).toContainText('保存失败');
  await expect(page.getByLabel(/^人工观察/)).toHaveValue('安装验证仍缺，不能标记全部解决');
  await page.evaluate(() => { (window as any).recordSaveError = false; });
  await page.getByRole('button', { name: '保存观察', exact: true }).click();
  await expect(page.getByText('观察已保存', { exact: true })).toBeVisible();
  const requests = await page.evaluate(() => (window as any).recordRequests);
  expect(requests.filter((request: any) => request.method === 'POST')).toHaveLength(2);
  expect(requests.every((request: any) => request.method === 'GET' || request.url.endsWith('/observations'))).toBe(true);
  expect(JSON.parse(requests.at(-1).body).request_id).toBe(JSON.parse(requests.at(-2).body).request_id);
  await page.screenshot({ path: '/tmp/yunbao-task-records-t3-nMIsyL/task-records-reader.png' });
});

for (const theme of ['light', 'dark']) test(`task records question source stays on its trace position and returns from retained evidence: ${theme}`, async ({ page }, info) => {
  await page.setViewportSize({ width: 460, height: 740 });
  await page.addInitScript(value => {
    const w = window as any;
    w.taskRecordsUseHost = true;
    const data = JSON.parse(JSON.stringify(value).replaceAll('run-diagnostic', 'run-a'));
    const payload = { questionId: 'question-old', question: '先核验哪个问题？', status: 'answered', answer: '暂停按钮', options: [] };
    const source = { key: { kind: 'interaction', run_id: 'run-a', interaction_id: 'question-old' },
      text: 'question: 先核验哪个问题？\nanswer: 暂停按钮\nstatus: answered', data: payload, limitations: [] };
    data.sources.push({ key: { kind: 'block', run_id: 'run-a', message_id: 'm-failed', block_id: 'question-block' },
      text: '问题回执块', data: { kind: 'interaction-receipt', interaction: 'question', payload }, limitations: [] }, source);
    w.traceResponse = data;
    w.sourceReadResponse = { ...source, data: { ...payload, source_location: 'compaction_archive' } };
  }, taskTraceFixture);
  await local(page, 'task-notes', theme, 'zh');
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await page.getByRole('button', { name: '添加观察', exact: true }).click();
  await page.getByLabel(/^人工观察/).fill('只核验暂停，不扩大确认范围');
  await openRecordIndex(page);
  const trace = page.getByRole('region', { name: '任务轨迹', exact: true });
  const row = trace.locator('[data-task-trace-position]').filter({ hasText: 'm-failed' });
  await row.getByRole('button', { name: /助手内容/ }).click();
  const original = await row.elementHandle();
  const source = row.locator('.task-trace-source').filter({ hasText: '交互回执' });
  await expect(source).toHaveCount(1);
  await expect(row.locator('.task-trace-source').filter({ hasText: '问题回执块' })).toHaveCount(0);
  await expect(source).toContainText('暂停按钮');
  const trigger = source.getByRole('button', { name: '查看来源', exact: true });
  await trigger.click();
  const detail = page.getByRole('region', { name: '来源证据', exact: true });
  await expect(detail).toContainText('压缩归档 · 只读证据');
  await expect(detail).toContainText('question-old');
  await expect(detail).toContainText('暂停按钮');
  await detail.screenshot({ path: info.outputPath(`question-source-${theme}.png`) });
  await detail.getByRole('button', { name: '返回复盘', exact: true }).click();
  await expect(trigger).toBeFocused();
  expect(await original!.evaluate(node => node.isConnected)).toBe(true);
  await page.getByRole('tablist', { name: '任务记录视图' }).getByRole('tab', { name: '概况', exact: true }).click();
  await expect(page.getByLabel(/^人工观察/)).toHaveValue('只核验暂停，不扩大确认范围');
  const requests = await page.evaluate(() => (window as any).recordRequests);
  expect(requests.filter((r: any) => r.url.endsWith('/source')).map((r: any) => JSON.parse(r.body))).toEqual([
    { kind: 'interaction', run_id: 'run-a', interaction_id: 'question-old' },
  ]);
  expect(requests.some((r: any) => /update|observations|cancel/.test(r.url))).toBe(false);
});

for (const theme of ['light', 'dark']) test(`task records retained verification reuses the read-only card without replacing raw evidence: ${theme}`, async ({ page }, info) => {
  await page.setViewportSize({ width: 460, height: 740 });
  await page.addInitScript(() => { (window as any).taskRecordsUseHost = true; });
  await local(page, 'task-notes', theme, 'zh');
  const report = { title: '历史暂停验证', conclusion: 'failed', summary: '自动回归通过，安装尚未验证。',
    steps: [{ id: 'unit', name: '自动回归', status: 'passed', detail: 'pnpm test · 12 passed' },
      { id: 'native', name: '安装验证', status: 'skipped', detail: '尚未执行' }],
    nextActions: ['在正式 App 核验暂停'], changedFiles: ['src/stop.ts'] };
  const key = { kind: 'tool', run_id: 'run-a', turn_id: 'turn-a', tool_id: 'tool-a' };
  const source = { key, text: 'status: failed\nverificationReport: 历史暂停验证\ndetail: 原始保留输出',
    data: { verificationReport: report, source_location: 'compaction_archive' }, limitations: [] };
  await page.evaluate(source => { (window as any).sourceReadResponse = source; (window as any).recordLocateResult = false; }, source);
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordItems(page);
  const row = page.locator('[data-task-note-entry]').first();
  await row.locator(':scope > details > summary').click();
  const evidence = row.locator('.task-record-statement').filter({ has: page.locator('p').filter({ hasText: /^1 failed$/ }) }).first();
  await evidence.locator('details > summary').click();
  const trigger = evidence.getByRole('button', { name: '查看来源', exact: true });
  await trigger.click();
  const detail = page.getByRole('region', { name: '来源证据', exact: true });
  const card = detail.getByTestId('verification-report-card');
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-conclusion', 'failed');
  await expect(card).toContainText('12 passed');
  await expect(card).toContainText('尚未执行');
  await expect(detail).toContainText('不代表本次重新验证或用户验收');
  await expect(card.getByRole('button')).toHaveCount(0);
  await expect(detail.locator('pre')).toHaveCount(0);
  expect(await detail.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await detail.screenshot({ path: info.outputPath(`retained-verification-${theme}.png`) });
  const disclosure = detail.locator('summary').filter({ hasText: '保留原文与文字评论' });
  await disclosure.click();
  await expect(detail.locator('pre code')).toHaveText(source.text, { useInnerText: true });
  await expect(detail.locator('[data-task-record-comments]')).toHaveCount(1);
  // Collapsing retains the mounted raw text/comment owner; expanding never rereads the API.
  const originalCode = await detail.locator('pre code').elementHandle();
  await disclosure.click();
  await disclosure.click();
  expect(await originalCode!.evaluate(node => node.isConnected)).toBe(true);
  await detail.getByRole('button', { name: '返回概况', exact: true }).click();
  await expect(trigger).toBeFocused();
  // An unknown historical status cannot be normalized to a fabricated failure or skipped step.
  for (const oldReport of [
    { title: '旧报告', conclusion: 'unknown', steps: [] },
    { ...report, steps: [{ id: 'unknown', name: '旧步骤', status: 'unknown' }] },
  ]) {
    await page.evaluate(({ source, oldReport }) => { (window as any).sourceReadResponse = { ...source,
      data: { verificationReport: oldReport } }; }, { source, oldReport });
    await trigger.click();
    await expect(detail.locator('pre code')).toHaveText(source.text, { useInnerText: true });
    await expect(detail.getByTestId('verification-report-card')).toHaveCount(0);
    await detail.getByRole('button', { name: '返回概况', exact: true }).click();
    await expect(trigger).toBeFocused();
  }
  const requests = await page.evaluate(() => (window as any).recordRequests);
  expect(requests.filter((r: any) => r.url.endsWith('/source'))).toHaveLength(3);
  expect(requests.every((r: any) => r.method === 'GET' || r.url.endsWith('/source'))).toBe(true);
});

for (const theme of ['light', 'dark']) for (const kind of ['todo-receipt', 'diff', 'tool-diff', 'file-diff', 'verification', 'background-job', 'subtask'])
test(`task records retained ${kind} uses its own historical payload: ${theme}`, async ({ page }, info) => {
  test.setTimeout(30_000);
  await page.setViewportSize({ width: 460, height: 740 });
  const key = kind === 'tool-diff' || kind === 'file-diff'
    ? { kind: 'tool', run_id: 'run-a', turn_id: 'turn-a', tool_id: 'tool-a' }
    : { kind: 'block', run_id: 'run-a', message_id: 'm-tool-a', block_id: 'history' };
  const payload = kind === 'todo-receipt' ? [
    { id: 'first', content: '当时已完成', status: 'completed' },
    { id: 'second', content: '当时进行中', status: 'in_progress' },
    { id: 'third', content: '当时未开始', status: 'pending' },
  ] : kind.includes('diff') ? { title: '当时的文件变更', files: [
    { path: 'src/old.ts', status: 'M', patch: kind === 'diff'
      ? '@@ -1,40 +1,40 @@\n' + Array.from({ length: 40 }, (_, index) => `-before ${index}\n+after ${index}`).join('\n')
      : '@@ -1 +1 @@\n-before\n+after' },
    { path: 'src/missing.ts', status: 'A' },
  ] } : kind === 'background-job' ? { id: 'old-job', command: 'pnpm test', title: '当时后台检查', status: 'running',
    started_at: 100, output: Array.from({ length: 40 }, (_, i) => `原输出 ${i}`).join('\n') }
    : kind === 'subtask' ? [{ id: 'old-agent', type: 'explore', title: '当时的子任务', status: 'failed', goal: '查找失败原因',
      error: '原调用失败', summary: '仍缺验证', toolSteps: Array.from({ length: 40 }, (_, i) => ({ name: `原工具 ${i}`, status: 'unknown' })) }]
    : { title: '当时的验证', conclusion: 'passed', steps: [{ id: 'test', name: '自动测试', status: 'passed' }] };
  const source = { key, text: '原保留历史正文：不代表当前执行状态',
    data: { ...(kind === 'tool-diff' ? { status: 'completed', diffSummary: payload }
      : kind === 'file-diff' ? { status: 'completed', fileDiff: (payload as any).files[0] } : { kind, payload }), source_location: 'compaction_archive' }, limitations: [] };
  const document = structuredClone(taskNotesFixture.document);
  document.entries[0].evidence.find((item: any) => item.id === 'e-fail').sources = [{ key, excerpt: source.text }];
  await page.addInitScript(({ document, source }) => {
    const w = window as any;
    w.taskRecordsUseHost = true; w.recordServerDocument = document;
    w.sourceReadResponse = source; w.recordLocateResult = false;
  }, { document, source });
  await local(page, 'task-notes', theme, 'zh');
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordItems(page);
  const row = page.locator('[data-task-note-entry]').first();
  await row.locator(':scope > details > summary').click();
  const evidence = row.locator('.task-record-statement').filter({ has: page.locator('p').filter({ hasText: /^1 failed$/ }) }).first();
  await evidence.locator('details > summary').click();
  const trigger = evidence.getByRole('button', { name: '查看来源', exact: true });
  await trigger.click();
  const detail = page.getByRole('region', { name: '来源证据', exact: true });
  if (kind === 'todo-receipt') {
    const card = detail.getByTestId('todo-card-flat');
    await expect(card).toHaveAttribute('data-progress', '1/3');
    await expect(card.getByRole('heading')).toContainText('当时进度');
    await expect(card.locator('[data-todo-state="in_progress"]')).toContainText('当时进行中');
    expect(await card.locator('.ui-spinner').evaluate(el => el.getAnimations().length)).toBe(0);
  } else if (kind.includes('diff')) {
    await detail.getByTitle('src/old.ts', { exact: true }).click();
    await expect(detail.locator('.dl-del').first()).toContainText('before');
    await expect(detail.locator('.dl-add').first()).toContainText('after');
    if (kind === 'diff') {
      const scroll = detail.locator('.task-record-source-content');
      expect(await scroll.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
      expect(await detail.locator('.dv-lines-wrap').evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
      await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
      await expect(detail.locator('.dl-add').last()).toBeInViewport();
      await scroll.evaluate(el => { el.scrollTop = 0; });
    }
    await expect(detail.getByRole('button', { name: /打开文件|Open file/ })).toHaveCount(0);
    await detail.screenshot({ path: info.outputPath(`${kind}-${theme}-patch.png`) });
    if (kind !== 'file-diff') {
      await detail.getByRole('button', { name: '返回', exact: true }).click();
      await detail.getByTitle('src/missing.ts', { exact: true }).click();
      await expect(detail).toContainText('没有可显示的差异');
      await expect(detail.locator('.diff-lines')).toHaveCount(0);
    }
  } else if (kind === 'background-job') {
    const card = detail.getByTestId('tasks-pane');
    await expect(card).toContainText('当时后台检查');
    await expect(card.locator('.g2-task-time')).toHaveCount(0);
    await expect(card.getByRole('button', { name: /停止|Stop/ })).toHaveCount(0);
    expect(await card.locator('[data-status-dot="running"]').evaluate(el => getComputedStyle(el, '::after').animationName)).toBe('none');
    await card.getByRole('button').click();
    await expect(card).toContainText('原输出 39');
    expect(await card.locator('.g2-task-output').last().evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    await detail.screenshot({ path: info.outputPath(`${kind}-${theme}-running.png`) });
    const originalCard = await card.elementHandle();
    await page.evaluate(() => {
      Object.assign((window as any).sourceReadResponse.data.payload, { status: 'killed', finished_at: 125, output: '原执行已终止' });
      (window as any).hideTaskRecords();
    });
    await page.getByRole('button', { name: /打开任务记录/ }).click();
    await expect(card.locator('.g2-task-time')).toHaveText('25s');
    await expect(card).toContainText('原执行已终止');
    await expect(card.locator('[data-work-state]')).toHaveAttribute('data-work-state', 'cancelled');
    await expect(card).toHaveAttribute('data-failed', '0');
    expect(await card.evaluate((el, original) => el === original, originalCard)).toBe(true);
  } else if (kind === 'subtask') {
    const card = detail.getByTestId('subagent-card-old-agent');
    await expect(card).toHaveAttribute('data-agent-state', 'failed');
    await card.getByRole('button').click();
    const panel = detail.getByTestId('agent-detail-old-agent');
    await expect(panel).toContainText('查找失败原因');
    await expect(panel).toContainText('仍缺验证');
    await expect(panel.locator('.ap-step-state').last()).toHaveText('unknown');
    expect(await panel.locator('.ap-body').evaluate(el => el.scrollTop)).toBe(0);
    expect(await panel.locator('.ap-body').evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    const scroll = detail.locator('.task-record-source-content');
    await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect(panel.locator('.ap-step-state').last()).toBeInViewport();
    await scroll.evaluate(el => { el.scrollTop = 0; });
  } else {
    await expect(detail.getByTestId('verification-report-card')).toHaveAttribute('data-conclusion', 'passed');
    await expect(detail).toContainText('不代表本次重新验证或用户验收');
  }
  expect(await detail.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(detail.locator('pre code')).toHaveCount(0);
  await detail.screenshot({ path: info.outputPath(`${kind}-${theme}.png`) });
  await detail.locator('summary').filter({ hasText: '保留原文与文字评论' }).click();
  await expect(detail.locator('pre code')).toHaveText(source.text);
  await detail.getByRole('button', { name: '返回概况', exact: true }).click();
  await expect(trigger).toBeFocused();
  const requests = await page.evaluate(() => (window as any).recordRequests);
  expect(requests.filter((r: any) => r.url.endsWith('/source')).map((r: any) => JSON.parse(r.body))).toEqual(kind === 'background-job' ? [key, key] : [key]);
  expect(requests.every((r: any) => r.method === 'GET' || r.url.endsWith('/source'))).toBe(true);
  if (kind === 'todo-receipt' || kind === 'diff' || kind === 'background-job' || kind === 'subtask') {
    await page.evaluate(source => { const next = structuredClone(source) as any;
      if (next.data.kind === 'todo-receipt') next.data.payload[0].status = 'unknown';
      else if (next.data.kind === 'diff') next.data.payload.files[0].status = 'unknown';
      else if (next.data.kind === 'subtask') next.data.payload[0].status = 'unknown';
      else next.data.payload.status = 'unknown';
      (window as any).sourceReadResponse = next;
    }, source);
    await trigger.click();
    await expect(detail.locator('pre code')).toHaveText(source.text);
    await expect(detail.getByTestId('todo-card-flat')).toHaveCount(0);
    await expect(detail.locator('.changes-pane')).toHaveCount(0);
    await expect(detail.getByTestId('tasks-pane')).toHaveCount(0);
    await expect(detail.getByTestId('subagent-grid')).toHaveCount(0);
  }
  if (kind === 'file-diff') {
    for (const failure of [{ status: 'failed' }, { status: 'completed', detail: 'Error: write rejected' }]) {
      await page.evaluate(({ source, failure }) => { (window as any).sourceReadResponse = { ...source,
        text: '原调用失败', data: { ...source.data, ...failure } }; }, { source, failure });
      await trigger.click();
      await expect(detail.locator('pre code')).toContainText('原调用失败');
      await expect(detail.locator('.changes-pane')).toHaveCount(0);
      await detail.getByRole('button', { name: '返回概况', exact: true }).click();
    }
  }
});

for (const theme of ['light', 'dark']) test(`task records archive source reads on demand and returns to the same reader: ${theme}`, async ({ page }, info) => {
  await page.setViewportSize({ width: 460, height: 740 });
  await page.addInitScript(() => { (window as any).taskRecordsUseHost = true; });
  await local(page, 'task-notes', theme, 'zh');
  const source = { key: { kind: 'tool', run_id: 'run-a', turn_id: 'turn-a', tool_id: 'tool-a' },
    text: 'status: failed\ndetail: 1 failed\n' + '保留的失败输出，不等于安装已验证。\n'.repeat(50),
    data: { status: 'failed', source_location: 'compaction_archive' }, limitations: ['原工具 detail 保存结果预览，不能据此声称完整原始输出已保留'] };
  await page.evaluate(source => { (window as any).sourceReadResponse = source; }, source);
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordItems(page);
  const row = page.locator('[data-task-note-entry]').first();
  await row.locator(':scope > details > summary').click();
  await row.locator(':scope > label').click();
  await page.getByRole('button', { name: '添加观察', exact: true }).click();
  await page.getByLabel(/^人工观察/).fill('保留我的未保存观察');
  const originalRow = await row.elementHandle();
  const evidence = row.locator('.task-record-statement').filter({has:page.locator('p').filter({hasText:/^1 failed$/})}).first();
  await evidence.locator('details > summary').click();
  const trigger = evidence.getByRole('button', { name: '查看来源', exact: true });
  await trigger.focus();
  const beforeScroll = await page.locator('.task-record-view-body:not([hidden])').evaluate(el => el.scrollTop);
  // A current navigation still wins and must not trigger an archive read.
  await page.evaluate(() => { (window as any).recordLocateResult = true; });
  await trigger.press('Enter');
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r:any)=>r.url.endsWith('/source')).length)).toBe(0);
  console.log('source-reader-after-live-locate', theme, beforeScroll, await page.locator('.task-record-view-body:not([hidden])').evaluate(el => ({top:el.scrollTop,height:el.clientHeight,content:el.scrollHeight})));
  await page.evaluate(() => { (window as any).recordLocateResult = false; });
  await trigger.press('Enter');
  const detail = page.getByRole('region', { name: '来源证据' });
  await expect(detail).toBeVisible({ timeout: 3000 });
  await expect(detail.getByText('压缩归档 · 只读证据', { exact: true })).toBeVisible();
  await expect(detail).toContainText(source.limitations[0]);
  await expect(detail).toContainText('turn-a');
  await expect(detail).toContainText('tool-a');
  await expect(detail.locator('h3')).toBeFocused();
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r:any)=>r.url.endsWith('/source')).map((r:any)=>JSON.parse(r.body)))).toEqual([source.key]);
  const code = detail.locator('pre');
  await expect(code).toContainText('status: failed');
  expect(await detail.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const metrics = await detail.evaluate(el => {
    const meta = el.querySelector('.task-record-meta')!;
    const expected = document.createElement('span');
    expected.style.color = 'var(--yunbao-g2-text-muted)';
    expected.style.fontSize = 'var(--yunbao-product-text-meta)';
    el.append(expected);
    const actual = getComputedStyle(meta), token = getComputedStyle(expected);
    const result = {actual:{color:actual.color,fontSize:actual.fontSize},expected:{color:token.color,fontSize:token.fontSize},nodes:el.querySelectorAll('*').length};
    expected.remove(); return result;
  });
  expect(metrics.actual).toEqual(metrics.expected);
  await info.attach('source-view-metrics', {body:JSON.stringify(metrics),contentType:'application/json'});
  await page.screenshot({ path: info.outputPath(`archive-source-${theme}-top.png`) });
  const detailBody = detail.locator('.task-record-source-content');
  const codeViewport = detail.locator('.g2-markdown-code-block__body > code');
  const scrollMetrics = async () => ({
    source: await detailBody.evaluate(el => ({top:el.scrollTop,height:el.clientHeight,content:el.scrollHeight})),
    code: await codeViewport.evaluate(el => ({top:el.scrollTop,height:el.clientHeight,content:el.scrollHeight})),
  });
  await info.attach('source-scroll-before', {body:JSON.stringify(await scrollMetrics()),contentType:'application/json'});
  await detailBody.hover(); await page.mouse.wheel(0, 450);
  await expect.poll(async () => (await detailBody.evaluate(el => el.scrollTop)) + (await codeViewport.evaluate(el => el.scrollTop))).toBeGreaterThan(0);
  const afterWheel = await scrollMetrics();
  await info.attach('source-scroll-after', {body:JSON.stringify(afterWheel),contentType:'application/json'});
  console.log('source-scroll-owners', theme, JSON.stringify(afterWheel));
  await expect.poll(() => detailBody.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  expect(await codeViewport.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(false);
  expect(await codeViewport.evaluate(el => el.scrollTop)).toBe(0);
  await page.screenshot({ path: info.outputPath(`archive-source-${theme}.png`) });
  await detail.getByRole('button', { name: '返回概况', exact: true }).click();
  console.log('source-reader-after-return', theme, await page.locator('.task-record-view-body:not([hidden])').evaluate(el => ({top:el.scrollTop,height:el.clientHeight,content:el.scrollHeight})));
  await expect(trigger).toBeFocused();
  expect(await originalRow!.evaluate(el => el === document.querySelector('[data-task-note-entry]'))).toBe(true);
  await expect(row.getByRole('checkbox')).toBeChecked();
  await expect(page.getByLabel(/^人工观察/)).toHaveValue('保留我的未保存观察');
  expect(await page.locator('.task-record-view-body:not([hidden])').evaluate(el => el.scrollTop)).toBe(beforeScroll);
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r:any)=>r.url.endsWith('/source')).length)).toBe(1);
});

test('task records archive source failure and late reads cannot replace another source or task', async ({ page }) => {
  await local(page, 'task-notes', 'light', 'zh');
  const openSource = async () => {
    await openRecordItems(page);
    const row = page.locator('[data-task-note-entry]').first();
    await row.locator(':scope > details > summary').click();
    const evidence = row.locator('.task-record-statement').first();
    await evidence.locator('details > summary').click();
    await evidence.getByRole('button', { name: '定位消息', exact: true }).click();
  };
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await page.evaluate(() => { (window as any).holdSourceReads = true; });
  await openSource();
  const detail = page.getByRole('region', { name: '来源证据' });
  await expect(detail.getByRole('status')).toContainText('正在读取');
  await page.evaluate(() => (window as any).hideTaskRecords());
  await expect(detail).toBeHidden();
  await expect.poll(() => page.evaluate(() => (window as any).sourceReadSignals[0].aborted)).toBe(true);
  await page.evaluate(() => {
    const w = window as any;
    w.pendingSourceReads[0]({ key: {kind:'message',run_id:'run-a',message_id:'m-feedback'},text:'迟到的旧来源禁止显示',data:{},limitations:[] });
    w.holdSourceReads = false; w.sourceReadError = true;
  });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await expect(detail.getByRole('alert')).toContainText('原压缩归档损坏');
  await expect(detail).not.toContainText('迟到的旧来源');
  await page.evaluate(() => { (window as any).sourceReadError = false; (window as any).holdSourceReads = true; });
  await detail.getByRole('button', { name: '重试读取', exact: true }).click();
  await page.evaluate(() => (window as any).openTaskRecords('run-b'));
  await expect(detail).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).sourceReadSignals.at(-1).aborted)).toBe(true);
  await page.evaluate(() => {
    const w = window as any;
    w.pendingSourceReads.at(-1)({ key: {kind:'message',run_id:'run-a',message_id:'m-feedback'},text:'另一任务迟到数据',data:{},limitations:[] });
  });
  await expect(detail).toHaveCount(0);
  await page.evaluate(() => (window as any).openTaskRecords('run-a'));
  await expect(detail).toHaveCount(0);
  await expect(page.getByText('另一任务迟到数据', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).recordRequests.some((r:any)=>/diagnostics|observations|update/.test(r.url)))).toBe(false);
});

test('task records source navigation validates block and turn identity before opening retained evidence', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).initialRunnerState = {
      run_id: 'source-run', status: 'idle', workflow_id: '', active_node_id: '', current_instruction: '',
      active_agent: 'Assistant', terminal_logs: [], changed_files: [], messages: [
        { id: 'answer-source', turnId: 'provider-source', agent: 'Assistant', text: '',
          contentBlocks: [
            { id: 'answer-block', kind: 'answer', text: '已保留的正文', seq: 0, lifecycle: 'sealed' },
            { id: 'edit-block', kind: 'tool', toolStepId: 'edit-source', seq: 1, lifecycle: 'sealed' },
          ],
          toolSteps: [{ id: 'edit-source', tool: 'Edit', kind: 'edit', title: 'Edit', status: 'completed',
            arguments: { path: 'README.md', old_string: '原版本', new_string: '新版本' } }],
        },
      ],
    };
  });
  await local(page, 'runner-feed', 'light', 'zh');
  await expect(page.getByText('已保留的正文', { exact: true })).toBeVisible();
  const locate = (key: object) => page.evaluate(key => (window as any).locateTaskSource({ key, excerpt: '旧摘录' }), key);
  expect(await locate({ kind: 'block', run_id: 'source-run', message_id: 'answer-source', block_id: 'deleted' })).toBe(false);
  expect(await locate({ kind: 'block', run_id: 'other-run', message_id: 'answer-source', block_id: 'answer-block' })).toBe(false);
  expect(await page.evaluate(() => (window as any).taskSourceReveals)).toEqual([]);
  await page.evaluate(() => {
    const decoy = document.createElement('div');
    decoy.dataset.messageAnchor = 'answer-source';
    decoy.scrollIntoView = () => { (window as any).decoyScrolled = true; };
    document.body.prepend(decoy);
  });
  expect(await locate({ kind: 'block', run_id: 'source-run', message_id: 'answer-source', block_id: 'answer-block' })).toBe(true);
  expect(await page.evaluate(() => Boolean((window as any).decoyScrolled))).toBe(false);
  expect(await locate({ kind: 'tool', run_id: 'source-run', turn_id: 'wrong-turn', tool_id: 'edit-source' })).toBe(false);
  expect(await locate({ kind: 'tool', run_id: 'source-run', turn_id: 'provider-source', tool_id: 'edit-source' })).toBe(true);
  const targets = await page.evaluate(() => (window as any).openedTaskDiffs);
  expect(targets).toHaveLength(1);
  expect(targets[0]).toMatchObject({kind:'edit',path:'README.md',lines:null,input:{before:'原版本',after:'新版本'}});
  await expect(page.locator('.tdp .dl-del .dl-text')).toHaveText('原版本');
  await expect(page.locator('.tdp .dl-add .dl-text')).toHaveText('新版本');
  // Missing evidence stays in its reader; Diff opens the right detail instead
  // of revealing the conversation underneath that newly opened detail.
  expect(await page.evaluate(() => (window as any).taskSourceReveals)).toEqual([
    { kind: 'block', run_id: 'source-run', message_id: 'answer-source', block_id: 'answer-block' },
  ]);
});

test('task records explicit source selection replaces a pending layout anchor', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).initialRunnerState = {
      run_id: 'source-layout', status: 'idle', workflow_id: '', active_node_id: '', current_instruction: '',
      active_agent: 'Assistant', terminal_logs: [], changed_files: [], messages: Array.from({ length: 24 }, (_, index) => ({
        id: `source-${index}`, turnId: `turn-${index}`, agent: 'Assistant', text: '',
        contentBlocks: [{ id: `answer-${index}`, kind: 'answer', seq: 0, lifecycle: 'sealed',
          text: `第 ${index + 1} 个回合的原始结果。\n\n保留任务目标与当时的执行证据。` }],
      })),
    };
  });
  await local(page, 'runner-feed', 'light', 'zh');
  const source = page.locator('[data-ordered-block="answer-2"]');
  await page.locator('.g2-chat-feed-scroll').evaluate(element => {
    element.dispatchEvent(new WheelEvent('wheel', { deltaY: 10000, bubbles: true }));
    element.scrollTop = element.scrollHeight;
  });
  await page.waitForTimeout(400);
  await expect(page.locator('[data-ordered-block="answer-23"]')).toBeInViewport();
  await expect(source).not.toBeInViewport();
  expect(await page.evaluate(() => {
    window.dispatchEvent(new Event('yunbao:before-workspace-layout-change'));
    return (window as any).locateTaskSource({ key: { kind: 'block', run_id: 'source-layout',
      message_id: 'source-2', block_id: 'answer-2' }, excerpt: '原始结果' });
  })).toBe(true);
  // A pre-navigation layout restore must not reclaim the user's new location.
  await page.waitForTimeout(400);
  await expect(source).toBeInViewport();
});

test('task records hidden historical blocks do not claim their parent prose is the evidence', async ({ page }) => {
  const state = { run_id: 'historical-source', status: 'running', workflow_id: '', active_node_id: '',
    current_instruction: '', active_agent: 'Assistant', terminal_logs: [], changed_files: [],
    agent_todos: [{ id: 'current', content: '当前待办不能替代历史', status: 'in_progress' }],
    messages: ['old', 'new'].map(id => ({ id, turnId: `${id}-turn`, agent: 'Assistant', text: '',
      contentBlocks: [
        { id: `${id}-edit`, kind: 'tool', toolStepId: 'reused-edit', seq: 0, lifecycle: 'sealed' },
        { id: `${id}-todo`, kind: 'todo-receipt', payload: [{ id: `${id}-item`, content: `${id} 历史待办`, status: 'completed' }], seq: 1, lifecycle: 'sealed' },
        { id: `${id}-answer`, kind: 'answer', text: `${id} 正文不是工具或待办证据`, seq: 2, lifecycle: 'sealed' },
      ], toolSteps: [{ id: 'reused-edit', tool: 'Edit', kind: 'edit', title: 'Edit', status: 'completed',
        arguments: { path: 'README.md', old_string: `${id} before`, new_string: `${id} after` } }],
    })),
  };
  await page.addInitScript(value => { (window as any).initialRunnerState = value; }, state);
  await local(page, 'runner-feed', 'light', 'zh');
  await expect(page.getByText('old 正文不是工具或待办证据', { exact: true })).toBeVisible();
  const oldRow = page.locator('[data-turn-id="turn:assistant:old-turn"]');
  for (const head of ['.tf-head', '.ar-head']) {
    const disclosure = oldRow.locator(head);
    if (await disclosure.count() && await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
  }
  await oldRow.locator('[data-tool-id="reused-edit"] .tl-head').click();
  await expect(page.locator('.tdp .dl-add .dl-text')).toHaveText('old after');
  const locate = (key: object) => page.evaluate(key => (window as any).locateTaskSource({ key, excerpt: '原始证据' }), key);
  const blockKey = { kind: 'block', run_id: state.run_id, message_id: 'old' };
  expect(await locate({ ...blockKey, block_id: 'old-todo' })).toBe(false);
  expect(await locate({ kind: 'tool', run_id: state.run_id, turn_id: 'old-turn', tool_id: 'reused-edit' })).toBe(true);
  await expect(page.locator('.tdp .dl-add .dl-text')).toHaveText('old after');
  expect(await locate({ ...blockKey, block_id: 'old-answer' })).toBe(true);
  expect(await locate({ kind: 'message', run_id: state.run_id, message_id: 'old' })).toBe(true);
  expect(await locate({ kind: 'tool', run_id: state.run_id, turn_id: 'new-turn', tool_id: 'reused-edit' })).toBe(true);
  const diffs = await page.evaluate(() => (window as any).openedTaskDiffs);
  expect(diffs).toHaveLength(3);
  expect(diffs[0].id).toBe(diffs[1].id);
  expect(diffs[1].id).not.toBe(diffs[2].id);
  expect(diffs[2]).toMatchObject({kind:'edit',path:'README.md',lines:null,input:{before:'new before',after:'new after'}});
  await expect(page.locator('.tdp .dl-del .dl-text')).toHaveText('new before');
  await expect(page.locator('.tdp .dl-add .dl-text')).toHaveText('new after');

});

test('task records tool source reveals original folds and keeps user disclosure on replay', async ({ page }, info) => {
  const state = {run_id:'source-reveal',status:'idle',workflow_id:'',active_node_id:'',current_instruction:'',active_agent:'Assistant',terminal_logs:[],changed_files:[],messages:[
    {id:'old',turnId:'old-turn',agent:'Assistant',text:'',contentBlocks:[
      {id:'tool-one',kind:'tool',toolStepId:'reused-tool',seq:0,lifecycle:'sealed'},
      {id:'tool-two',kind:'tool',toolStepId:'other-tool',seq:1,lifecycle:'sealed'},
      {id:'answer',kind:'answer',text:'旧回合结论',seq:2,lifecycle:'sealed'},
    ],toolSteps:[
      {id:'reused-tool',tool:'Bash',kind:'bash',title:'Bash',status:'completed',detail:'{}\n── result ──\n原始工具结果：失败尝试 A',arguments:{command:'echo attempt-a'}},
      {id:'other-tool',tool:'Bash',kind:'bash',title:'Bash',status:'completed',detail:'{}\n── result ──\n另一个工具结果',arguments:{command:'echo other'}},
    ]},
    {id:'new',turnId:'new-turn',agent:'Assistant',text:'',contentBlocks:[
      {id:'tool-one',kind:'tool',toolStepId:'reused-tool',seq:0,lifecycle:'sealed'},
      {id:'answer',kind:'answer',text:Array.from({length:35},(_,i)=>`后续内容 ${i}`).join('\n\n'),seq:1,lifecycle:'sealed'},
    ],toolSteps:[{id:'reused-tool',tool:'Bash',kind:'bash',title:'Bash',status:'completed',detail:'{}\n── result ──\n后续调用不得替换原来源',arguments:{command:'echo later'}}]},
  ]};
  await page.addInitScript(value => { (window as any).initialRunnerState=value; },state);
  await local(page,'runner-feed','light','zh');
  const oldTurn = page.locator('[data-turn-id="turn:assistant:old-turn"]');
  const newTurn = page.locator('[data-turn-id="turn:assistant:new-turn"]');
  await expect(oldTurn.getByTestId('turn-fold')).toHaveAttribute('data-fold-mounted','false');
  const key = {kind:'tool',run_id:'source-reveal',turn_id:'old-turn',tool_id:'reused-tool'};
  const locate = () => page.evaluate(key => (window as any).locateTaskSource({key,excerpt:'保留来源'}),key);
  expect(await locate()).toBe(true);
  await expect(oldTurn.locator('.tf-head')).toHaveAttribute('aria-expanded','true');
  await expect(oldTurn.locator('.ar-head')).toHaveAttribute('aria-expanded','true');
  const tool = oldTurn.locator('[data-ordered-block="tool-one"]');
  await expect(tool.locator('.tl-car')).toHaveAttribute('aria-expanded','true');
  await expect(tool.getByText('原始工具结果：失败尝试 A',{exact:true})).toBeVisible();
  await expect(newTurn.getByTestId('turn-fold')).toHaveAttribute('data-fold-mounted','false');
  await expect.poll(() => tool.evaluate(node => {
    const rect=node.getBoundingClientRect(),pane=node.closest('.g2-chat-feed-scroll')!.getBoundingClientRect();
    return rect.top>=pane.top && rect.top<pane.bottom;
  })).toBe(true);
  const original = await tool.elementHandle();
  await tool.locator('.tl-car').click();
  await page.evaluate(value => (window as any).setRunnerState(value),state);
  await expect(tool.locator('.tl-car')).toHaveAttribute('aria-expanded','false');
  expect(await original!.evaluate(node=>node.isConnected)).toBe(true);
  expect(await locate()).toBe(true);
  await expect(tool.locator('.tl-car')).toHaveAttribute('aria-expanded','true');
  await oldTurn.locator('.tf-head').click();
  await expect(oldTurn.getByTestId('turn-fold')).toHaveAttribute('data-fold-mounted','false');
  await page.emulateMedia({reducedMotion:'reduce'});
  expect(await locate()).toBe(true);
  await expect(tool.locator('.tl-car')).toHaveAttribute('aria-expanded','true');
  await page.screenshot({path:info.outputPath('task-source-reveal.png')});
  await oldTurn.locator('.tf-head').click();
  await expect(oldTurn.getByTestId('turn-fold')).toHaveAttribute('data-fold-mounted','false');
  await page.emulateMedia({reducedMotion:'no-preference'});
  const cancelledReveal = await page.evaluate(async key => {
    const pane=document.querySelector<HTMLElement>('.g2-chat-feed-scroll')!;
    const scrollTo=pane.scrollTo;
    let writes=0;
    pane.scrollTo=function(...args:any[]) { writes++; return (scrollTo as any).apply(this,args); };
    (window as any).locateTaskSource({key,excerpt:'旧来源'});
    for(let frame=0;frame<4;frame++) await new Promise(resolve=>requestAnimationFrame(resolve));
    const animations=pane.getAnimations({subtree:true}).filter(animation=>
      animation.playState==='running' && Number.isFinite(animation.effect?.getComputedTiming().endTime));
    animations.forEach(animation=>animation.pause());
    const beforeCancel=writes;
    pane.dispatchEvent(new WheelEvent('wheel',{deltaY:-120,bubbles:true}));
    animations.forEach(animation=>animation.finish());
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    pane.scrollTo=scrollTo;
    return {writes,beforeCancel,animationCount:animations.length};
  },key);
  expect(cancelledReveal.animationCount).toBeGreaterThan(0);
  expect(cancelledReveal.beforeCancel).toBe(0);
  expect(cancelledReveal.writes).toBe(0);
  await oldTurn.locator('.tf-head').click();
  await expect(oldTurn.getByTestId('turn-fold')).toHaveAttribute('data-fold-mounted','false');
  await page.evaluate(({key,state}) => {
    (window as any).locateTaskSource({key,excerpt:'旧来源'});
    (window as any).setRunnerState({...state,run_id:'switched-run'});
  },{key,state});
  await expect(page.locator('.g2-chat-feed-host')).toHaveAttribute('data-active-run-id','switched-run');
  await expect(oldTurn.getByTestId('turn-fold')).toHaveAttribute('data-fold-mounted','false');
});

test('task records source opens the original Questions Dock without a duplicate receipt', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).initialRunnerState = {
      run_id: 'source-questions', status: 'idle', workflow_id: '', active_node_id: '', current_instruction: '',
      active_agent: 'Assistant', terminal_logs: [], changed_files: [], messages: [
        { id: 'question-source', agent: 'Assistant', text: '', contentBlocks: [
          { id: 'question-block', kind: 'interaction-receipt', interaction: 'question', payload: {
            questionId: 'question-id', question: '来源仍可核对吗？', options: [{ id: 'yes', label: '原始回执' }],
            status: 'answered', selectedOptionId: 'yes',
          } },
        ] },
      ],
    };
  });
  await local(page, 'runner-feed', 'light', 'zh');
  await expect(page.getByTestId('dock-work-tab-questions')).toBeVisible();
  await expect(page.locator('.ask-receipt')).toHaveCount(0);
  const key = { kind: 'block', run_id: 'source-questions', message_id: 'question-source', block_id: 'question-block' };
  expect(await page.evaluate(key => (window as any).locateTaskSource({ key, excerpt: '原始回执' }), key)).toBe(true);
  await expect(page.getByTestId('dock-work-panel-questions')).toBeVisible();
  await expect(page.locator('.ask-receipt')).toHaveCount(1);
  await expect(page.getByText('来源仍可核对吗？', { exact: true })).toBeVisible();
  expect(await page.evaluate(key => (window as any).locateTaskSource({ key, excerpt: '原始回执' }), key)).toBe(true);
  await expect(page.getByTestId('dock-work-panel-questions')).toBeVisible();
  await expect(page.locator('.ask-receipt')).toHaveCount(1);
});

test('task records attention uses the original ring and acknowledges only a loaded focused check', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    Object.assign(window, { taskRecordsUseHost: true, taskRecordsRealLayout: true, taskRecordsAttention: true,
      holdAttentionReads: true, holdRecordReads: true, attentionReadError: true });
  });
  await local(page, 'task-notes', 'light', 'zh');
  await page.locator('#sample').evaluate(el => { (el as HTMLElement).style.width = '100%'; });
  await page.evaluate(async () => {
    const w = window as any;
    const { researchWritingDocument } = await import('/src/testSupport/taskNoteResearchFixture.ts');
    const doc = JSON.parse(JSON.stringify(researchWritingDocument).replaceAll('research-writing-example', 'run-a'));
    const statement = (text: string) => ({ text, basis: 'source', sources: doc.entries[0].evidence[1].sources });
    doc.revision++;
    doc.checks = [{ request_id: 'watch-attention', created_revision: doc.revision, source_range: doc.source_range, range: null, entry_ids: null, focus: null,
      findings: [{ id: 'new-evidence', target: null, requirement_refs: [], conclusion: statement('受控检查：数据口径仍待核对'), agreement: statement('形成可追溯简报'), change: statement('新增材料口径尚未确认'), impact: statement('结论仍受影响'), next_step: { ...statement('核对数据来源'), kind: 'human_decision' } }], unknowns: [] }];
    w.recordServerDocument = doc;
    w.attentionValue = { document_id: doc.id, request_id: 'watch-attention', finding_ids: ['new-evidence'] };
    const { publishTaskNoteAttention } = await import('/src/services/taskNoteAttention.ts');
    publishTaskNoteAttention({ run_id: 'run-a', attention: w.attentionValue });
    w.pendingAttentionReads.shift()(null); // Late initial GET must not erase the push.
  });
  const ring = page.getByRole('button', { name: /检查有新依据，待你核对/ });
  await expect(ring).toHaveAttribute('data-task-note-attention', 'true');
  await expect(page.locator('[data-surface-contract="task-records-panel"]')).toBeHidden();
  await page.screenshot({ path: info.outputPath('attention-closed-1440.png') });
  await ring.press('Enter');
  expect(await page.evaluate(() => (window as any).attentionReads ?? [])).toEqual([]);
  await page.evaluate(() => {
    const w = window as any; w.holdRecordReads = false;
    for (const resolve of w.pendingRecordReads.splice(0)) resolve(w.recordServerDocument);
  });
  await expect(page.getByText('受控检查：数据口径仍待核对', { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).attentionReads)).toEqual([
    { request: { request_id: 'watch-attention' }, focused: true },
  ]);
  await expect(ring).toHaveAttribute('data-task-note-attention', 'true'); // Failed ACK does not silently clear.
  await page.screenshot({ path: info.outputPath('attention-check-1440.png') });
  await page.evaluate(() => { (window as any).attentionReadError = false; (window as any).hideTaskRecords(); });
  await ring.press('Enter');
  await expect(page.locator('[data-task-note-attention="true"]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).attentionReads.every((read: any) => read.focused))).toBe(true);
  // Other-session pushes cannot mutate this entry; switching discards late old reads.
  await page.evaluate(async () => {
    const w = window as any, { publishTaskNoteAttention } = await import('/src/services/taskNoteAttention.ts');
    publishTaskNoteAttention({ run_id: 'run-b', attention: w.attentionValue });
    w.changeAttentionRun('run-b');
  });
  await expect(page.locator('[data-task-note-attention="true"]')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).pendingAttentionReads.length)).toBe(1);
  await page.evaluate(() => (window as any).changeAttentionRun('run-a'));
  await expect.poll(() => page.evaluate(() => (window as any).pendingAttentionReads.length)).toBe(2);
  await page.evaluate(async () => {
    const w = window as any; w.pendingAttentionReads.shift()(w.attentionValue); w.pendingAttentionReads.shift()(null);
    const { publishTaskNoteAttention } = await import('/src/services/taskNoteAttention.ts');
    publishTaskNoteAttention({ run_id: 'run-a', attention: w.attentionValue });
    w.hideTaskRecords();
  });
  await page.setViewportSize({ width: 438, height: 820 });
  await expect(ring).toHaveAttribute('data-task-note-attention', 'true');
  await page.screenshot({ path: info.outputPath('attention-closed-438.png') });
  await ring.press('Enter');
  await expect(page.locator('.task-check')).toBeFocused();
  expect(await page.locator('.task-check').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('attention-check-438.png') });
  const writes = await page.evaluate(() => (window as any).recordRequests.filter((request: any) => request.method !== 'GET'));
  expect(writes.every((request: any) => request.url.endsWith('/attention/read'))).toBe(true);
});

for (const initial of ['empty', 'observation'] as const) test(`task records mid-task ${initial} organizes once before explicit watch consent`, async ({ page }, info) => {
  await page.setViewportSize({ width: 438, height: 820 });
  await page.addInitScript(() => { const w = window as any; w.taskRecordsUseHost = true; w.taskRecordsRealLayout = true; });
  await local(page, 'task-notes', 'light', 'zh');
  await page.locator('#sample').evaluate(el => { (el as HTMLElement).style.width = '100%'; });
  await page.evaluate(async initial => {
    const w = window as any;
    const { researchWritingDocument } = await import('/src/testSupport/taskNoteResearchFixture.ts');
    w.organizedDocument = JSON.parse(JSON.stringify(researchWritingDocument).replaceAll('research-writing-example', 'run-a'));
    w.recordServerDocument = initial === 'empty' ? null : { ...w.recordServerDocument, evolution: null,
      entries: [{ ...w.recordServerDocument.entries[0], origin: 'manual', title: '已有人工观察', requirements: [], feedback: [], attempts: [], evidence: [], reviews: [], relations: [] }] };
    w.watchWrites = []; w.limitReads = 0; w.watch = null; w.recordUpdateError = true;
    const fetch = window.fetch;
    window.fetch = async (url, init) => {
      const path = new URL(String(url), location.origin).pathname;
      if (path.endsWith('/watch-options')) { w.limitReads++; return Response.json({ input_tokens: 27904, output_tokens: 16384, max_checks: 4 }); }
      if (path.endsWith('/watch')) {
        const request = JSON.parse(String(init!.body)); w.watchWrites.push(request);
        w.watch = { enabled: true, model_id: request.model_id, limits: request.limits, remaining: 4, reason: null };
        return Response.json({ watch: w.watch });
      }
      if (path.endsWith('/update') && !w.recordUpdateError) {
        w.recordRequests.push({ url: String(url), method: init!.method, body: init!.body });
        const request = JSON.parse(String(init!.body));
        w.recordServerDocument = { ...w.organizedDocument, last_update_request_id: request.request_id };
        return Response.json({ document: w.recordServerDocument });
      }
      const response = await fetch(url, init);
      return path === '/api/yunbao/task-notes/run-a' ? Response.json({ ...await response.json(), watch: w.watch }) : response;
    };
  }, initial);
  await page.getByRole('button', { name: '打开任务记录', exact: true }).click();
  const methods = page.locator('details').filter({ has: page.locator(':scope > summary').filter({ hasText: /^检查方式/ }) });
  await methods.locator('summary').press('Enter');
  const organize = methods.getByRole('button', { name: '先整理目标与脉络', exact: true });
  await expect(organize).toBeVisible();
  expect(await page.evaluate(() => (window as any).limitReads)).toBe(0);
  expect(await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.method !== 'GET'))).toEqual([]);
  await page.locator('.task-record-range > summary').click();
  await page.getByRole('button', { name: '选择一段对话', exact: true }).click();
  await expect(organize).toBeDisabled();
  await page.getByRole('button', { name: '设为开始：请先修复暂停问题', exact: true }).click();
  await page.getByRole('button', { name: '设为结束：自动回归通过，安装尚未验证', exact: true }).click();
  await expect(methods).toContainText('已选对话范围');
  await organize.click();
  await expect(page.locator('.task-record-feedback')).toContainText('整理保存失败');
  await expect(organize).toBeEnabled();
  expect(await page.evaluate(() => (window as any).watchWrites)).toEqual([]);
  await methods.scrollIntoViewIfNeeded();
  expect(await methods.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`midtask-${initial}-438.png`) });
  await page.evaluate(() => { (window as any).recordUpdateError = false; });
  await organize.click();
  await expect(page.getByRole('region', { name: '主线概览', exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).watchWrites)).toEqual([]);
  const writes = await page.evaluate(() => (window as any).recordRequests.filter((r: any) => r.method !== 'GET').map((r: any) => JSON.parse(r.body)));
  expect(writes).toHaveLength(2); // One failed explicit attempt and one user retry, no chained check.
  for (const request of writes) {
    expect(request.purpose ?? 'organize').toBe('organize'); // Original API defaults to organize.
    expect(request.range).toEqual({ first_message_id: 'message-a', last_message_id: 'message-b' });
    expect(request.model_id).toBe('session-model');
  }
  if (await methods.getAttribute('open') === null) await methods.locator('summary').press('Enter');
  await expect(methods).toContainText('核对目标与来源后');
  await methods.getByRole('button', { name: '开启本次持续观察', exact: true }).click();
  await expect(methods.locator('summary')).toContainText('剩余 4 次');
  expect(await page.evaluate(() => (window as any).watchWrites.length)).toBe(1);
  await page.setViewportSize({ width: 1440, height: 900 });
  await methods.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath(`midtask-${initial}-1440.png`) });
});

test('task records opt-in check survives panel close and shows bounded progress in the original reader', async ({ page }, info) => {
  test.setTimeout(40_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => { const w = window as any; w.taskRecordsUseHost = true; w.taskRecordsRealLayout = true; });
  await local(page, 'task-notes', 'light', 'zh');
  await page.locator('#sample').evaluate(el => { (el as HTMLElement).style.width = '100%'; });
  await page.evaluate(async () => {
    const w = window as any;
    const { researchWritingDocument } = await import('/src/testSupport/taskNoteResearchFixture.ts');
    w.recordServerDocument = JSON.parse(JSON.stringify(researchWritingDocument).replaceAll('research-writing-example', 'run-a'));
    w.watchWrites = []; w.watchReads = 0; w.watch = null; w.holdRecordReads = true;
    const fetch = window.fetch;
    window.fetch = async (url, init) => {
      const path = new URL(String(url), location.origin).pathname;
      if (path.endsWith('/watch-options')) return Response.json({ input_tokens: 27904, output_tokens: 16384, max_checks: 4 });
      if (path.endsWith('/watch')) {
        const request = JSON.parse(String(init!.body)); w.watchWrites.push(request);
        w.watch = request.enabled ? { enabled: true, model_id: request.model_id, limits: request.limits, remaining: 4, reason: null }
          : { ...w.watch, enabled: false, reason: '持续观察已关闭，已有记录保留。' };
        return Response.json({ watch: w.watch });
      }
      const response = await fetch(url, init);
      if (path === '/api/yunbao/task-notes/run-a') {
        w.watchReads++;
        return Response.json({ ...await response.json(), watch: w.watch });
      }
      return response;
    };
  });
  await page.getByRole('button', { name: '打开任务记录', exact: true }).click();
  const methods = page.locator('details').filter({ has: page.locator(':scope > summary').filter({ hasText: /^检查方式/ }) });
  await expect.poll(() => page.evaluate(() => (window as any).pendingRecordReads.length)).toBe(1);
  // Initial hydration changes the reader layout; do not offer an ephemeral
  // disclosure whose open state would be discarded when the document arrives.
  await expect(methods).toHaveCount(0);
  await page.evaluate(() => { const w = window as any; w.holdRecordReads = false; w.pendingRecordReads.shift()(w.recordServerDocument); });
  await expect(methods).toBeVisible();
  await expect(methods).not.toHaveAttribute('open', '');
  expect(await page.evaluate(() => (window as any).watchWrites)).toEqual([]);
  await methods.locator('summary').press('Enter');
  await expect(methods).toContainText('输出 ≤ 16,384');
  await expect(methods).toContainText('新回合结束 · 至多一次整理或检查');
  await expect(methods).toContainText('4 次共用 · 发起即计次');
  await methods.getByRole('button', { name: '开启本次持续观察' }).click();
  await expect(methods.locator('summary')).toContainText('剩余 4 次');
  await page.evaluate(() => {
    const w = window as any;
    w.recordServerOperation = { request_id: 'watch-case', purpose: 'check', origin: 'automatic', status: 'generating' };
    w.watch.remaining = 3;
    w.hideTaskRecords();
  });
  await expect(page.locator('[data-surface-contract="task-records-panel"]')).toBeHidden();
  await page.getByRole('button', { name: '打开任务记录', exact: true }).click();
  await expect(page.getByRole('button', { name: '停止本次检查', exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).recordRequests.filter((request: any) => request.url.endsWith('/cancel')))).toEqual([]);
  await page.evaluate(() => {
    const w = window as any, doc = w.recordServerDocument;
    const statement = (text: string) => ({ text, basis: 'inference', sources: [] });
    doc.revision++;
    doc.checks = [{ request_id: 'watch-case', created_revision: doc.revision, source_range: doc.source_range, range: null, entry_ids: null, focus: null,
      findings: [{ id: 'watch-finding', target: null, requirement_refs: [], conclusion: statement('受控检查：简报仍有待核对项'), agreement: statement('完成可追溯的决策简报'), change: statement('仍在核对数据口径'), impact: statement('完整交付仍需确认'), next_step: { ...statement('先确认未决口径'), kind: 'human_decision' } }], unknowns: [] }];
    w.recordServerOperation = null;
  });
  await expect(page.getByText('受控检查：简报仍有待核对项', { exact: true })).toBeVisible();
  await expect(methods.locator('summary')).toContainText('剩余 3 次');
  await page.evaluate(() => {
    const w = window as any;
    w.recordServerOperation = { request_id: 'watch-organize', purpose: 'organize', origin: 'automatic', status: 'generating' };
    w.watch.remaining = 2;
    w.hideTaskRecords();
  });
  await page.getByRole('button', { name: '打开任务记录', exact: true }).click();
  await expect(page.getByRole('button', { name: '取消整理', exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).recordRequests.filter((request: any) => request.url.endsWith('/cancel')))).toEqual([]);
  await page.evaluate(() => {
    const w = window as any, doc = w.recordServerDocument;
    doc.revision++;
    const original = doc.evolution.nodes.find((node: any) => node.kind === 'branch');
    const report = original.reports.at(-1);
    doc.evolution.nodes.push({ ...original, id: 'watch-new-branch', title: '受控更新：补核第三方案口径',
      reports: [{ ...report, created_revision: doc.revision }] });
    w.recordServerOperation = null;
  });
  await expect(page.getByRole('button', { name: '取消整理', exact: true })).toHaveCount(0);
  await expect(methods.locator('summary')).toContainText('剩余 2 次');
  const newBranch = page.getByRole('region', { name: '主线概览', exact: true }).locator('[data-evolution-node="watch-new-branch"]');
  await expect(newBranch).toContainText('第三个方案是否采用相同统计周期？');
  await expect(newBranch.locator('.task-evolution-node-label')).toHaveAttribute('title', '受控更新：补核第三方案口径');
  await expect(page.getByText('受控检查：简报仍有待核对项', { exact: true })).toBeVisible();
  // A background update remains readable through the existing path and source
  // reader; navigating it must not spend another observation or change records.
  await page.getByRole('region', { name: '主线概览', exact: true }).locator('[data-evolution-node="watch-new-branch"]').click();
  const direction = page.getByRole('region', { name: '任务脉络', exact: true });
  const branch = direction.locator('[data-evolution-node="watch-new-branch"]');
  await expect(branch).toHaveAttribute('aria-pressed', 'true');
  await expect(direction).toContainText('第三个方案是否采用相同统计周期？');
  const source = await page.evaluate(() => {
    const w = window as any;
    const ref = w.recordServerDocument.evolution.nodes.find((node: any) => node.id === 'watch-new-branch').reports.at(-1).instruction.sources[0];
    w.sourceReadResponse = { key: ref.key, text: ref.excerpt, data: {}, limitations: [] };
    return ref;
  });
  const sources = direction.locator('[data-evolution-source-of="watch-new-branch"]');
  await sources.locator('summary').click();
  const sourceTrigger = sources.getByRole('button', { name: /用户指示/ });
  await sourceTrigger.click();
  await expect(page.getByRole('region', { name: '来源证据', exact: true })).toContainText(source.excerpt);
  await page.getByRole('button', { name: '返回脉络', exact: true }).click();
  await expect(sourceTrigger).toBeFocused();
  await expect(branch).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('tab', { name: '概况', exact: true }).click();
  await expect(page.getByText('受控检查：简报仍有待核对项', { exact: true })).toBeVisible();
  await expect(methods.locator('summary')).toContainText('剩余 2 次');
  await methods.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('watch-method-1440.png') });
  await page.setViewportSize({ width: 438, height: 820 });
  await methods.scrollIntoViewIfNeeded();
  const box = await methods.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.x + box!.width).toBeLessThanOrEqual(438);
  await page.screenshot({ path: info.outputPath('watch-method-438.png') });
  if (await methods.getAttribute('open') === null) await methods.locator('summary').click();
  await methods.scrollIntoViewIfNeeded();
  expect(await methods.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('watch-options-438.png') });
  await methods.getByRole('button', { name: '关闭持续观察' }).click();
  await expect(methods.locator('summary')).toContainText('已暂停');
  expect(await page.evaluate(() => (window as any).watchWrites)).toEqual([
    { enabled: true, model_id: 'session-model', limits: { input_tokens: 27904, output_tokens: 16384, max_checks: 4 } }, { enabled: false },
  ]);
  const writes = await page.evaluate(() => (window as any).recordRequests.filter((request: any) => request.method !== 'GET'));
  expect(writes.map((request: any) => ({ source: request.url.endsWith('/source'), body: JSON.parse(request.body) }))).toEqual([
    { source: true, body: source.key },
  ]);
});

test('task records can close an accepted watch after the current organizing model becomes unavailable', async ({ page }) => {
  await page.addInitScript(() => { (window as any).taskRecordsUseHost = true; });
  await local(page, 'task-notes', 'light', 'zh');
  await page.evaluate(async () => {
    const w = window as any;
    const { researchWritingDocument } = await import('/src/testSupport/taskNoteResearchFixture.ts');
    w.recordServerDocument = JSON.parse(JSON.stringify(researchWritingDocument).replaceAll('research-writing-example', 'run-a'));
    w.watchWrites = []; w.watchOptionsReads = 0; w.watch = null;
    const fetch = window.fetch;
    window.fetch = async (url, init) => {
      const path = new URL(String(url), location.origin).pathname;
      if (path.endsWith('/watch-options')) {
        w.watchOptionsReads++;
        return Response.json({ input_tokens: 27904, output_tokens: 16384, max_checks: 4 });
      }
      if (path.endsWith('/watch')) {
        const request = JSON.parse(String(init!.body)); w.watchWrites.push(request);
        w.watch = request.enabled ? { enabled: true, model_id: request.model_id, limits: request.limits, remaining: 4, reason: null }
          : { ...w.watch, enabled: false, reason: '持续观察已关闭，已有记录保留。' };
        return Response.json({ watch: w.watch });
      }
      const response = await fetch(url, init);
      return path === '/api/yunbao/task-notes/run-a' ? Response.json({ ...await response.json(), watch: w.watch }) : response;
    };
  });
  await page.getByRole('button', { name: '打开任务记录', exact: true }).click();
  const methods = page.locator('details').filter({ has: page.locator(':scope > summary').filter({ hasText: /^检查方式/ }) });
  await methods.locator('summary').click();
  await methods.getByRole('button', { name: '开启本次持续观察', exact: true }).click();
  await expect(methods.locator('summary')).toContainText('剩余 4 次');
  const optionsReads = await page.evaluate(() => (window as any).watchOptionsReads);

  await page.evaluate(() => (window as any).changeRecordModel(undefined));
  await expect(page.getByRole('button', { name: '更新记录', exact: true })).toBeDisabled();
  await expect(methods).toBeVisible();
  if (await methods.getAttribute('open') === null) await methods.locator('summary').click();
  await expect(methods.locator('.task-watch-facts > div').filter({ has: page.getByText('模型', { exact: true }) }).locator('dd')).toHaveText('session-model');
  await expect(methods.getByRole('button', { name: '开启本次持续观察', exact: true })).toHaveCount(0);
  await methods.getByRole('button', { name: '关闭持续观察', exact: true }).click();
  await expect(methods).toHaveCount(0);
  await expect(page.getByRole('button', { name: '更新记录', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: '开启本次持续观察', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).watchOptionsReads)).toBe(optionsReads);
  expect(await page.evaluate(() => (window as any).watchWrites)).toEqual([
    { enabled: true, model_id: 'session-model', limits: { input_tokens: 27904, output_tokens: 16384, max_checks: 4 } },
    { enabled: false },
  ]);
  expect(await page.evaluate(() => (window as any).recordRequests.filter((request: any) => request.method !== 'GET'))).toEqual([]);
});

test('task records preserve reading and an unsaved observation through original file detail roundtrip', async ({ page }) => {
  await page.addInitScript(() => { (window as any).taskRecordsUseHost = true; });
  await local(page, 'task-notes', 'light', 'zh');
  await page.getByRole('button', { name: '打开任务记录', exact: true }).click();
  await openRecordItems(page);
  const row = page.locator('[data-task-note-entry]').first();
  await row.locator(':scope > details > summary').click();
  await row.locator(':scope > label').click();
  await page.getByRole('button', { name: '添加观察', exact: true }).click();
  await page.getByLabel(/^人工观察/).fill('查看来源后继续核对，尚未保存');
  await page.evaluate(() => {
    (window as any).beforePreviewRow = document.querySelector('[data-task-note-entry]');
    (window as any).previewTaskRecordSource();
  });
  await expect(page.getByText('当前文件，不是历史版本', { exact: true })).toBeVisible();
  await expect(page.locator('[data-surface-contract="task-records-panel"]')).toBeHidden();
  const reads = await page.evaluate(() => (window as any).recordRequests.length);
  await page.evaluate(() => (window as any).refreshTaskRecordFixture());
  expect(await page.evaluate(() => (window as any).recordRequests.length)).toBe(reads);
  await page.getByRole('button', { name: '打开任务记录', exact: true }).click();
  await expect(page.getByLabel(/^人工观察/)).toHaveValue('查看来源后继续核对，尚未保存');
  await expect(row.getByRole('checkbox')).toBeChecked();
  await expect(row.locator(':scope > details')).toHaveAttribute('open', '');
  expect(await page.evaluate(() => (window as any).beforePreviewRow === document.querySelector('[data-task-note-entry]'))).toBe(true);
  expect(await page.evaluate(() => (window as any).recordRequests.filter((request: any) => request.method !== 'GET'))).toEqual([]);
  await page.evaluate(() => (window as any).openTaskRecords('run-b'));
  await expect(page.getByRole('button', { name: '添加观察', exact: true })).toBeVisible();
  await expect(page.getByLabel(/^人工观察/)).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).beforePreviewRow === document.querySelector('[data-task-note-entry]'))).toBe(false);
});

test('task records ignore closed and A-B-A late reads while keeping saved content on failure', async ({ page }) => {
  await local(page, 'task-notes', 'light', 'zh');
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordItems(page);
  await expect(page.locator('[data-task-note-entry]').first()).toBeVisible();
  await page.evaluate(() => { const w = window as any; w.holdRecordReads = true; w.hideTaskRecords(); });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await expect(page.locator('[data-task-note-entry]').first()).toBeVisible();
  await page.evaluate(() => (window as any).openTaskRecords('run-b'));
  await expect(page.locator('[data-task-note-entry]')).toHaveCount(0);
  await page.evaluate(() => (window as any).openTaskRecords('run-a'));
  await openRecordItems(page);
  await expect.poll(() => page.evaluate(() => (window as any).pendingRecordReads.length)).toBe(3);
  await page.evaluate(() => {
    const w = window as any, pending = w.pendingRecordReads;
    pending[2](w.recordServerDocument);
    const stale = structuredClone(w.recordServerDocument); stale.entries[0].title = '迟到旧内容，禁止显示';
    pending[0](stale); pending[1](stale);
  });
  await expect(page.locator('[data-task-note-entry]').first()).toBeVisible();
  await expect(page.getByText('迟到旧内容，禁止显示')).toHaveCount(0);
  await page.evaluate(() => { const w = window as any; w.closeTaskRecords(); w.pendingRecordReads[0]({ ...w.recordServerDocument, entries: [] }); });
  await expect(page.locator('[data-task-note-entry]')).toHaveCount(0);
});

test('task records retry an uncertain observation after refresh with the original receipt', async ({ page }) => {
  await local(page, 'task-notes', 'light', 'zh');
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await page.getByRole('button', { name: '添加观察', exact: true }).click();
  await page.getByLabel(/^人工观察/).fill('网络断开时只保存一次');
  await page.evaluate(() => { (window as any).recordLoseSaveResponse = true; });
  await page.getByRole('button', { name: '保存观察', exact: true }).click();
  // The shared feedback Banner owns its live-region role. The retry contract
  // requires the actual uncertain-save message and retained draft, not a tag.
  await expect(page.getByText('连接中断，保存结果不确定', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '刷新已保存记录' }).click();
  await expect(page.getByLabel(/^人工观察/)).toHaveValue('网络断开时只保存一次');
  await page.evaluate(() => { (window as any).recordLoseSaveResponse = false; });
  await page.getByRole('button', { name: '保存观察', exact: true }).click();
  await expect(page.getByText('观察已保存', { exact: true })).toBeVisible();
  const calls = await page.evaluate(() => (window as any).recordRequests.filter((request:any) => request.method === 'POST'));
  expect(JSON.parse(calls[1].body)).toEqual(JSON.parse(calls[0].body));
  expect(await page.evaluate(() => (window as any).recordServerDocument.entries.filter((entry:any) => entry.title === '网络断开时只保存一次').length)).toBe(1);
});

test('task records empty and narrow dark reader remain explicit and scrollable', async ({ page }) => {
  await page.setViewportSize({ width: 460, height: 700 });
  await local(page, 'task-notes', 'dark', 'zh');
  await page.evaluate(() => { (window as any).recordServerDocument = null; });
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await expect(page.getByRole('button', { name: '整理任务记录', exact: true })).toBeEnabled();
  await openRecordItems(page);
  await expect(page.getByText('尚未整理', { exact: true })).toBeVisible();
  await page.evaluate(doc => { const w = window as any; w.recordServerDocument = { ...doc, entries: Array.from({length:45},(_,i)=>({...doc.entries[0],id:'long-'+i,title:'事项 '+i+' · 保留已确认要求、证据范围和待核验内容'})) }; }, taskNotesFixture.document);
  await page.getByRole('button', { name: '刷新已保存记录' }).click();
  await expect(page.locator('[data-task-note-entry]')).toHaveCount(20);
  await openRecordItems(page);
  const body = page.locator('.task-record-view-body:not([hidden])');
  expect(await body.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await body.hover(); await page.mouse.wheel(0, 550);
  await expect.poll(() => body.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  await page.getByRole('button', { name: '再显示 20 项', exact: true }).click();
  await expect(page.locator('[data-task-note-entry]')).toHaveCount(40);
  await page.evaluate(() => { (window as any).recordReadError = true; });
  await page.getByRole('button', { name: '刷新已保存记录' }).click();
  await expect(page.locator('.task-record-feedback')).toContainText('原记录仍保留');
  await expect(page.locator('[data-task-note-entry]')).toHaveCount(40);
  await page.screenshot({ path: '/tmp/yunbao-task-records-t3-nMIsyL/task-records-narrow-dark.png' });
});

test('quick model selection keeps the menu open for immediate thinking-depth selection', async ({ page }) => {
  await local(page, 'model-controls');
  const trigger = page.getByTestId('composer-model-trigger');
  await trigger.click();
  const menu = page.getByRole('menu', {name:'模型与会话设置'});
  await expect(menu).toBeVisible();

  await menu.getByRole('menuitem', {name:'glm-5.3'}).click();
  await expect(menu).toBeVisible();
  await expect(trigger).toContainText('glm-5.3');

  const maximum = menu.getByRole('tab', {name:'最大'});
  await expect(maximum).toBeVisible();
  await maximum.click();
  await expect(maximum).toHaveAttribute('aria-selected', 'true');
});

for (const entry of ['selection-actions', 'quick-comment'] as const) for (const theme of ['light', 'dark']) test(`${entry} selection comment colors and input states match the published component in ${theme}`, async ({context}, info) => {
  const reference=await context.newPage(),main=await context.newPage();
  await official(reference,'selection-actions',theme);
  await local(main,entry,theme);
  await reference.getByRole('menuitem').first().click();
  if(entry==='selection-actions') await main.getByRole('menuitem',{name:'评论',exact:true}).click();
  // Opening the published bubble initializes its appearance preference. Set
  // the same explicit theme after that initialization, not just before mount.
  for(const page of [reference,main]) await page.evaluate(theme=>{document.documentElement.dataset.colorScheme=theme;},theme);
  const measure=async(page:Page,selector:string)=>page.locator(selector).evaluate(element=>{
    const css=getComputedStyle(element);
    return Object.fromEntries(['backgroundColor','color','borderTopColor','borderTopWidth','borderRadius','boxShadow','fontFamily','fontSize','fontWeight','lineHeight','paddingTop','paddingRight','paddingBottom','paddingLeft','gap','height'].map(key=>[key,css[key as any]]));
  });
  for (const value of ['', '是否', '第一行\n第二行']) {
    for(const page of [reference,main]) await page.locator('.sab-input').fill(value);
    for(const page of [reference,main]) await page.evaluate(()=>Promise.all(document.getAnimations().filter(animation=>animation.effect?.getTiming().iterations!==Infinity).map(animation=>animation.finished)));
    for(const selector of ['.sab','.sab-comment','.sab-input','.sab-actions','.sab-actions button:first-child','.sab-actions button:last-child']) {
      expect.soft(await measure(main,selector),`${theme} ${JSON.stringify(value)} ${selector}`).toEqual(await measure(reference,selector));
    }
  }
  await main.screenshot({path:info.outputPath('main-selection-comment.png')});
  await reference.screenshot({path:info.outputPath('official-selection-comment.png')});
});

test('quick comment keeps multiline draft and viewport placement while save is pending or fails', async ({page}) => {
  await page.setViewportSize({width:320,height:480});
  await local(page,'quick-comment');
  const input=page.locator('.sab-input');
  await expect(input).toBeVisible();
  await input.fill('第一行\n第二行');
  await input.dispatchEvent('compositionstart');
  await input.press('Enter');
  await input.dispatchEvent('compositionend');
  await expect.poll(()=>page.evaluate(()=>(window as any).commentSubmissions.length)).toBe(0);
  await input.fill('长评论\n'.repeat(30));
  const draft=await input.inputValue();
  await page.getByRole('button',{name:'保存',exact:false}).click();
  await expect(page.getByRole('button',{name:'保存',exact:false})).toBeDisabled();
  await expect.poll(()=>page.evaluate(()=>(window as any).commentSubmissions.length)).toBe(1);
  await expect(input).toHaveValue(draft);
  await page.evaluate(()=>(window as any).commentFailure());
  await expect(page.getByRole('status')).toContainText('保存失败');
  await expect(input).toHaveValue(draft);
  await page.setViewportSize({width:287,height:400});
  await expect.poll(async()=>{
    const rect=await page.locator('.sab').boundingBox();
    return Boolean(rect && rect.x>=12 && rect.y>=12 && rect.x+rect.width<=275 && rect.y+rect.height<=388);
  }).toBe(true);
  await page.getByRole('button',{name:'取消',exact:true}).click();
  await expect(input).toHaveCount(0);
});

test('selection bubble keeps comment, side chat and add-to-conversation as three distinct Yunbao actions', async ({ page }) => {
  await local(page, 'selection-actions');
  const outcome = page.getByTestId('selection-outcome');

  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem')).toHaveCount(3);
  await expect(menu.getByRole('menuitem', {name:'评论', exact:true})).toBeFocused();
  await menu.getByRole('menuitem', {name:'评论', exact:true}).click();
  const editor = page.getByRole('dialog', {name:'评论所选内容'});
  await expect(editor).toBeVisible();
  await editor.getByPlaceholder('添加评论…').fill('保留云宝批注');
  await editor.getByRole('button', {name:'保存', exact:true}).click();
  await expect(outcome).toHaveText('comment:保留云宝批注');

  await page.evaluate(() => (window as any).reopenSelection());
  await page.getByRole('menuitem', {name:'在侧聊中提问', exact:true}).click();
  await expect(outcome).toHaveText('side-chat');

  await page.evaluate(() => (window as any).reopenSelection());
  await page.getByRole('menuitem', {name:'添加到对话', exact:true}).click();
  await expect(outcome).toHaveText('add-to-conversation');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).selectionCalls)).toEqual([
    'comment:保留云宝批注',
    'side-chat',
    'add-to-conversation',
  ]);
});

test('selection comment grows within the viewport, keeps multiline IME input and cycles only enabled actions', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 360 });
  await local(page, 'selection-actions');
  await page.getByRole('menuitem', { name: '评论', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '评论所选内容' });
  const input = editor.getByPlaceholder('添加评论…');
  await expect(editor.locator('textarea')).toHaveCount(1);
  await expect(input).toBeFocused();
  await input.press('Shift+Tab');
  await expect(editor.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  await input.fill('第一行');
  await input.press('End');
  await input.press('Shift+Enter');
  await input.pressSequentially('second');
  await expect(input).toHaveValue('第一行\nsecond');
  await input.fill(Array.from({ length: 30 }, (_, i) => `长评论 ${i}`).join('\n'));
  const bounds = await editor.evaluate(el => {
    const box = el.getBoundingClientRect();
    const text = el.querySelector('textarea')!;
    return { left: box.left, right: box.right, top: box.top, bottom: box.bottom,
      inputHeight: text.getBoundingClientRect().height, overflow: getComputedStyle(text).overflowY };
  });
  expect(bounds.left).toBeGreaterThanOrEqual(12);
  expect(bounds.right).toBeLessThanOrEqual(308);
  expect(bounds.top).toBeGreaterThanOrEqual(12);
  expect(bounds.bottom).toBeLessThanOrEqual(348);
  expect(bounds.inputHeight).toBeLessThanOrEqual(160);
  expect(bounds.overflow).toBe('auto');
  await input.dispatchEvent('compositionstart');
  await input.press('Enter');
  await expect(editor).toBeVisible();
  await input.dispatchEvent('compositionend');
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await expect(editor).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).selectionCalls)).toEqual([]);
});

for (const platform of ['macos', 'web', 'windows'] as const) test(`mobile header reserves native window controls only for macOS: ${platform}`, async ({ page }, info) => {
  await local(page, 'mobile-header');
  await page.evaluate(platform => {
    document.body.dataset.platform = platform;
    document.querySelector<HTMLElement>('#sample')!.style.width = '100%';
  }, platform);
  // Returning through the breakpoint must not accumulate another inset. These
  // are browser layout/interaction checks, not native traffic-light evidence.
  for (const width of [640, 522, 438, 287, 320, 360, 640]) {
    await page.setViewportSize({width, height:962});
    const labels = width === 320
      ? {workspaceName:'只有项目名的很长工作目录'.repeat(4),sessionTitle:''}
      : width === 360
        ? {workspaceName:'特别长的项目目录'.repeat(4),sessionTitle:'需要继续阅读的长会话标题'.repeat(6)}
        : {workspaceName:'豆包项目目录',sessionTitle:'Ctyun-AI-Toolkit'};
    await page.evaluate(labels => (window as any).setMobileHeaderLabels(labels), labels);
    const header = page.locator('.g2-mobile-topbar');
    await expect(header).toHaveCount(1);
    await expect(header.locator('.g2-mobile-topbar-workspace')).toHaveText(labels.workspaceName);
    const geometry = await header.evaluate(element => {
      const chip = element.querySelector('.g2-mobile-workspace-chip')!.getBoundingClientRect();
      const settings = element.querySelector('.ui-icon-button')!.getBoundingClientRect();
      return {
        chip: {left:chip.left, width:chip.width, height:chip.height},
        headerHeight:element.getBoundingClientRect().height,
        contentLeft:element.querySelector('.g2-mobile-topbar-middle')!.getBoundingClientRect().left,
        chipCenterY:chip.top+chip.height/2,
        settingsCenterY:settings.top+settings.height/2,
        overflow:document.documentElement.scrollWidth > innerWidth,
      };
    });
    expect(geometry.chip).toEqual({left:platform==='macos'?108:12,width:28,height:28});
    expect(geometry.headerHeight).toBe(platform === 'macos' ? 48 : 50);
    expect(geometry.contentLeft).toBe(geometry.chip.left+38);
    expect(geometry.settingsCenterY).toBe(geometry.chipCenterY);
    expect(geometry.settingsCenterY).toBe((geometry.headerHeight-1)/2);
    expect(geometry.overflow).toBe(false);
    const content = await header.locator('.g2-mobile-topbar-middle').evaluate(element => {
      const rect = element.getBoundingClientRect();
      return {
        bounds: {left: rect.left, right: rect.right},
        caretRight: element.querySelector('.g2-mobile-topbar-caret')!.getBoundingClientRect().right,
        rows: Array.from(element.children, child => {
          const row = child.getBoundingClientRect();
          const style = getComputedStyle(child);
          return {left: row.left, right: row.right, width: style.width, overflow: style.overflow};
        }),
      };
    });
    await info.attach(`mobile-header-${platform}-${width}-geometry`, {
      body: JSON.stringify(content), contentType: 'application/json',
    });
    await header.screenshot({path:info.outputPath(`mobile-header-${platform}-${width}.png`)});
    for (const row of content.rows) {
      expect(row.left, 'Title/status must stay inside their button, not paint over settings').toBeGreaterThanOrEqual(content.bounds.left);
      expect(row.right).toBeLessThanOrEqual(content.bounds.right);
    }
    expect(content.caretRight, 'Truncation must reserve the switcher caret, not clip it with the title')
      .toBeLessThanOrEqual(content.bounds.right);
    for (const [label, destination] of [
      ['打开项目与会话切换器', '项目与会话'],
      ['打开移动端设置', '移动端设置'],
    ]) {
      const button = header.getByRole('button', {name:label});
      await expect.poll(() => button.evaluate(element => {
        const rect=element.getBoundingClientRect();
        return rect.left>=0 && rect.right<=innerWidth
          && element.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
      })).toBe(true);
      await button.click();
      await expect(page.getByRole('dialog', {name:destination})).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    if(width===522) await header.screenshot({path:info.outputPath(`mobile-header-${platform}.png`)});
  }
});

for (const source of ['First paragraph.', '# First heading', '---'])
test(`Markdown first block retains the published leading space: ${source}`, async ({context}) => {
  const reference=await context.newPage(),main=await context.newPage();
  await official(reference,'markdown');await local(main,'markdown');
  for (const page of [reference,main]) await page.evaluate(text=>(window as any).setMarkdown(text),source);
  const geometry=(page:Page)=>page.locator('#sample').evaluate(root=>{
    const slot=root.querySelector('.node-slot,.g2-markdown-node-slot')!;
    return {padding:getComputedStyle(slot).paddingTop,height:root.getBoundingClientRect().height};
  });
  await expect.poll(()=>geometry(main)).toEqual(await geometry(reference));
});

for (const theme of ['light','dark'])
test(`real structured fold preserves 2.4.0 prose and thinking rhythm: ${theme}`, async ({context},info) => {
  test.setTimeout(30_000);
  const reference=await context.newPage(),main=await context.newPage();
  await official(reference,'sequence',theme);await local(main,'activity',theme);
  // The chat host owns --chat-strip-gap in the donor; comparing the child
  // without it silently turns a missing CSS variable into a zero margin.
  await reference.locator('#sample').evaluate(root=>{root.className='chat a-msg';root.setAttribute('data-v-7b85bb28','');});
  const frame=[
    {id:'first',kind:'narration',text:'First narrative',status:'completed'},
    {id:'thought',kind:'thinking',text:'Thinking material',status:'completed'},
    {id:'second',kind:'narration',text:'Second narrative',status:'completed'},
  ];
  const families = await proseFamilies(reference, main);
  const expectedGeometry = async () => {
    const expected = await geometry(reference);
    return {...expected, blocks: expected.blocks.map(block => block.prose
      ? {...block, font:block.font.replace(families.ui, families.reading)} : block)};
  };
  const geometry=(page:Page)=>page.locator('.tf-body-inner').evaluate(root=>{
    const top=root.getBoundingClientRect().top;
    return {height:root.getBoundingClientRect().height,blocks:Array.from(root.querySelectorAll('p,.think-head'),node=>{
      const r=node.getBoundingClientRect(),s=getComputedStyle(node);
      return {top:r.top-top,height:r.height,font:s.font,color:s.color,prose:node.matches('p')};
    })};
  });
  for (const live of [true,false]) {
    await reference.evaluate(({frame,live})=>{(window as any).setActivity(frame);(window as any).setSequenceLive(live,true);},{frame,live});
    await main.evaluate(({frame,live})=>(window as any).setActivity(frame,'Final answer',live?'running':'awaiting_human'),{frame,live});
    for (const page of [reference,main]) {
      if(!live) {
        await expect(page.locator('.tf-head')).toHaveAttribute('aria-expanded','false');
        await page.locator('.tf-head').click();
      }
      await expect(page.locator('.tf-body')).toHaveClass(/open/);
      await expect(page.locator('.think-head')).toHaveCount(1);
      await expect(page.locator('.think-head')).toHaveAttribute('aria-expanded','false');
    }
    // WebKit lays out the donor's fractional line-height as 99.96875px.
    await expect.poll(async()=>(await geometry(reference)).height).toBeCloseTo(100, 1);
    await expect.poll(()=>geometry(main)).toEqual(await expectedGeometry());
    expect((await geometry(main)).height).toBeCloseTo(100, 1);
    const first=main.locator('[data-ordered-block="block-first"]');
    expect(await first.evaluate(node=>{
      const range=document.createRange();range.selectNodeContents(node);
      const selection=getSelection()!;selection.removeAllRanges();selection.addRange(range);return selection.toString().replace(/\n$/u,'');
    })).toBe('First narrative');
    await main.locator('.think-head').click();
    await expect(main.locator('.think-body')).toHaveClass(/open/);
    await expect(main.locator('.think-text')).toHaveText('Thinking material');
    await main.locator('.think-head').click();
    await info.attach(`fold-${theme}-${live?'live':'sealed'}.json`,{body:JSON.stringify(await geometry(main)),contentType:'application/json'});
  }
  await reference.evaluate(frame=>{(window as any).setActivity(frame);(window as any).setSequenceLive(true,true);},frame.slice(1));
  await main.evaluate(frame=>(window as any).setActivity(frame,'Final answer','running'),frame.slice(1));
  for (const page of [reference, main]) {
    await page.bringToFront();
    const viewport = page.viewportSize()!;
    await page.mouse.move(viewport.width - 2, viewport.height - 2);
    await page.locator('.think-head').evaluate(async element => {
      (document.activeElement as HTMLElement)?.blur();
      getComputedStyle(element).color;
      await Promise.all(element.getAnimations().map(animation => animation.finished));
    });
  }
  await expect.poll(async()=>(await geometry(reference)).height).toBeCloseTo(54, 1);
  await expect.poll(()=>geometry(main)).toEqual(await expectedGeometry());
  expect((await geometry(main)).blocks[0].top).toBe(0);
});

for (const theme of ['light', 'dark']) test(`2.4.0 complete narration tools thinking rhythm: ${theme}`, async ({context}, info) => {
  test.setTimeout(90_000);
  const reference = await context.newPage(), main = await context.newPage();
  await official(reference, 'chat-pane', theme, 'zh');
  await local(main, 'runner-feed', theme, 'zh');
  const families = await proseFamilies(reference, main);
  const frame: Array<{id:string;kind:string;text?:string;status:string;tool?:string;arguments?:Record<string,string>;lines?:string[];media?:{kind:string;url:string;path:string;mimeType:string}}> = [
    {id:'narrative', kind:'narration', text:'接口和规范都清楚了。再确认下 pages.json 的 schema 和 build 对标题/装饰的处理，然后写这一页的文稿和构图。', status:'completed'},
    ...['1460,1560', '1560,1680'].map((range, index) => ({id:`bash-${index}`, kind:'tool', tool:'Bash', arguments:{command:`sed -n '${range}p' /fixture/skills/shared/scripts/build_native.py`}, lines:['result'], status:'completed'})),
    {id:'thought', kind:'thinking', text:'核对完字段以后整理文稿。', status:'running'},
  ];
  const media = {kind:'image',url:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aEJ8AAAAASUVORK5CYII=',path:'preview.png',mimeType:'image/png'};
  const mediaFrame = [frame[0], ...['image-one','image-two'].map(id=>({id,kind:'tool',tool:'Image',status:'completed',arguments:{path:media.path,mime_type:media.mimeType},media,lines:[JSON.stringify({path:media.path,mime_type:media.mimeType,data_url:media.url})]}))];
  const interleaved = [
    {...frame[1],id:'before-tool'},
    {...frame[3],id:'before-thought',status:'completed'},
    {...frame[0],text:'之前已有产出（20261012目录里有 pptx/pdf/png）。先检查现有成品的完整性和质量，再决定是重做还是补充。'},
    frame[1], {...frame[3],id:'thought-one',status:'completed'},
    frame[2], {...frame[3],id:'thought-two',status:'completed'},
    {id:'followup',kind:'narration',text:'已有成品存在（12号做的），包含 PPTX/PDF/PNG。先检查渲染质量再决定是否重做。',status:'completed'},
    {...frame[1],id:'after-tool'}, {...frame[3],id:'after-thought'},
  ];
  const inspect = (page: Page) => page.locator('#sample').evaluate(root => {
    const start = root.querySelector('p')!.getBoundingClientRect();
    return Array.from(root.querySelectorAll('p,.tf-head,.ar-head,.tl-head,.think-head,.think-body,.media-title,.g2-media-tool-title'), el => {
      const rect = el.getBoundingClientRect(), css = getComputedStyle(el);
      if(rect.height===0) return null;
      // React retains reading-state DOM under collapsed grid bodies; Vue may
      // unmount it. Neither contributes a visible row after clipping settles.
      for(let parent=el.parentElement;parent&&parent!==root;parent=parent.parentElement){
        if(parent.matches('.ar-body,.tf-body,.think-body') && parent.getBoundingClientRect().height===0
          && ['hidden','clip'].includes(getComputedStyle(parent).overflowY))return null;
      }
      const range = document.createRange();
      range.selectNodeContents(el);
      // Mixed CJK, links and inline code can have several fragment tops on
      // the same line. Their midpoints still share one line-height band.
      const lines = el.matches('p') ? new Set(Array.from(range.getClientRects())
        .filter(box => box.height && box.width)
        .map(box => Math.floor(((box.top + box.bottom) / 2 - rect.top) / parseFloat(css.lineHeight)))).size : 1;
      return {top:rect.top-start.top, height:rect.height, lines,
        ...(el.matches('.think-body') ? {} : {font:css.font, color:css.color, prose:el.matches('p')})};
    }).filter(row=>row!==null);
  });
  const expectRhythm = async () => {
    // Glyph advance changed with the system reading face. The same sentence
    // can wrap one line earlier. Remove only measured extra lines, never gaps.
    const rhythm = async (page:Page) => {
      let wrapped = 0;
      const rows = (await inspect(page)).map(({ lines, ...row }) => {
        const top = row.top - wrapped, height = row.height / Math.max(1, lines);
        wrapped += row.height - height;
        const font = page === reference && row.prose ? row.font?.replace(families.ui, families.reading) : row.font;
        return {...row, top, height, font};
      });
      return { rows, wrapped };
    };
    const {rows:expected, wrapped} = await rhythm(reference);
    await expect.poll(async()=> (await rhythm(main)).rows.map((row,index)=>{
      const target=expected[index];
      if(!target) return row;
      // WebKit rounds nested flow geometry in 1/64 CSS-pixel units.
      return {...row,top:Math.abs(row.top-target.top)<=1/32?target.top:row.top,height:Math.abs(row.height-target.height)<=1/32?target.height:row.height};
    })).toEqual(expected);
    // Compare the message boundary as well: normalizing to the first paragraph
    // alone hides legacy padding on the assistant document wrapper.
    const bounds=(page:Page,selector:string)=>page.locator(selector).evaluate(el=>{
      // 2.4.0 HistoryRow contains the first block's collapsed margin. Compare
      // occupied flow roots on both sides, not the inner .a-msg block alone.
      const flowRoot=el.closest('.history-row')??el;
      const rect=flowRoot.getBoundingClientRect(),css=getComputedStyle(flowRoot);
      // ChatPane nests the sealed-turn action footer inside .a-msg; ChatFeed
      // places it after the document. Exclude that observed footer, not padding.
      const footer=el.querySelector(':scope > .a-msg-ft');
      const footerHeight=footer?footer.getBoundingClientRect().height+parseFloat(getComputedStyle(footer).marginTop):0;
      const firstTop=Math.min(...Array.from(el.querySelectorAll('p,.tf-head,.ar-head,.tl-head,.think-head'),node=>node.getBoundingClientRect()).filter(box=>box.height>0).map(box=>box.top));
      return {height:Math.round((rect.height-footerHeight)*100)/100,firstOffset:Math.round((firstTop-rect.top)*100)/100,
        paddingTop:css.paddingTop,paddingBottom:css.paddingBottom};
    });
    const expectedBounds=await bounds(reference,'.a-msg');
    await expect.poll(async()=>{
      const actual=await bounds(main,'.yunbao-chat-assistant-document');
      actual.height += wrapped - (await rhythm(main)).wrapped;
      return {...actual,height:Math.abs(actual.height-expectedBounds.height)<=1/32?expectedBounds.height:actual.height,
        firstOffset:Math.abs(actual.firstOffset-expectedBounds.firstOffset)<=1/32?expectedBounds.firstOffset:actual.firstOffset};
    }).toEqual(expectedBounds);
  };
  for (const width of [438, 900]) for (const size of ['small','medium','large','xlarge']) {
    for (const page of [reference,main]) await page.setViewportSize({width,height:1000});
    await reference.locator('#sample').evaluate((el,width)=>(el as HTMLElement).style.width=`${width}px`,width);
    await reference.evaluate(size => document.documentElement.dataset.fontScale=size, size);
    await main.evaluate(async ({size,theme}) => {
      const {applyDocumentAppearance}=await import('/src/services/documentAppearance.ts');
      applyDocumentAppearance(document.documentElement,size,'macos',theme);
    }, {size,theme});
    const scenarios=width===900 && size==='medium'
      ?[frame,frame.slice(0,2),[frame[0],frame[3]],mediaFrame,[...frame,{id:'answer',kind:'narration',text:'核对完成。保留此前的执行证据。',status:'completed'}],interleaved]:[frame,interleaved];
    for(const scenario of scenarios) for (const live of [true,false]) {
      const items = scenario.map(item => ({...item,status:live?item.status:'completed'}));
      await reference.evaluate(({items,live}) => {(window as any).setActivity(items);(window as any).setSequenceLive(live);}, {items,live});
      const tools=items.filter(item=>item.kind==='tool').map(item=>({id:item.id,tool:item.tool,kind:item.tool==='Bash'?'bash':'other',title:item.tool,status:item.status,arguments:item.arguments,detail:`${item.tool}\n── result ──\n${(item.lines ?? []).join('\n')}`}));
      const blocks=items.map((item,seq)=>({block_id:item.id,seq,kind:item.kind,text:item.text,tool_step_id:item.kind==='tool'?item.id:undefined,sealed:item.status!=='running'}));
      await main.evaluate(state => (window as any).setRunnerState(state), {
        run_id:'rhythm',status:live?'running':'idle',workflow_id:'',active_node_id:'',active_agent:'Assistant',current_instruction:'',terminal_logs:[],changed_files:[],
        messages:live?[]:[{id:'message',turnId:'fixture-turn',agent:'Assistant',text:'',toolSteps:tools,contentBlocks:blocks.map(block=>({id:block.block_id,seq:block.seq,kind:block.kind,text:block.text,toolStepId:block.tool_step_id,lifecycle:'sealed'}))}],
        assistant_stream:live?{turn_id:'fixture-turn',last_seq:1,blocks}:null,pending_tool_steps:live?tools:[],
      });
      await expect(reference.locator('.a-msg')).toHaveCount(1);
      if(scenario===mediaFrame) for(const page of [reference,main]){
        await expect.poll(()=>page.locator('#sample img').evaluateAll(images=>images.map(image=>(image as HTMLImageElement).complete&&(image as HTMLImageElement).naturalWidth===1))).toEqual([true,true]);
      }
      await main.locator('#sample').evaluate((el,width)=>(el as HTMLElement).style.width=`${width}px`,width);
      const contentWidth=await main.locator('.yunbao-chat-assistant-document').evaluate(el=>el.getBoundingClientRect().width);
      const referenceWidth=await reference.locator('.a-msg').evaluate(el=>el.getBoundingClientRect().width);
      await reference.locator('#sample').evaluate((el,delta)=>(el as HTMLElement).style.width=`${el.getBoundingClientRect().width+delta}px`,contentWidth-referenceWidth);
      for (const page of [reference,main]) {
        const fold=page.locator('.tf-head');
        if(await fold.count() && await fold.getAttribute('aria-expanded')==='false') await fold.click();
        for (const group of await page.locator('.ar-head').all()) {
          if(await group.getAttribute('aria-expanded')==='false') await group.click();
        }
        await page.evaluate(() => document.fonts.ready);
        await page.mouse.move(width-1, 999);
        await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
        await page.locator('#sample').evaluate(async el => {
          await Promise.allSettled(el.getAnimations({subtree:true}).filter(animation=>Number.isFinite(animation.effect?.getComputedTiming().endTime)).map(animation=>animation.finished));
        });
      }
      await expectRhythm();
      if(scenario===interleaved) {
        for(const page of [reference,main]) {
          const groups=await page.locator('.ar-head').all();
          await groups[0].click(); await groups[groups.length-1].click();
          await expect(groups[0]).toHaveAttribute('aria-expanded','false');
          await expect(groups[groups.length-1]).toHaveAttribute('aria-expanded','false');
          await page.mouse.move(width-1,999);
          await page.evaluate(()=>(document.activeElement as HTMLElement)?.blur());
          await page.locator('#sample').evaluate(async el=>{
            await Promise.allSettled(el.getAnimations({subtree:true}).filter(animation=>Number.isFinite(animation.effect?.getComputedTiming().endTime)).map(animation=>animation.finished));
          });
        }
        await expectRhythm();
        if(width===900 && size==='medium' && live && theme==='light') {
          for(const [label,page] of [['kimi',reference],['yunbao',main]] as const) {
            const metrics={rows:await inspect(page),groups:await page.locator('.activity-run').evaluateAll(groups=>groups.map(group=>{
              const body=group.querySelector('.ar-body-inner');
              if(!body)return {open:group.classList.contains('open'),mounted:false,rows:[]};
              const css=getComputedStyle(body);
              return {open:group.classList.contains('open'),gap:css.gap,paddingTop:css.paddingTop,
                rows:Array.from(body.querySelectorAll('.tl-head,.think-head'),el=>({text:el.textContent,height:el.getBoundingClientRect().height,top:el.getBoundingClientRect().top-group.getBoundingClientRect().top}))};
            }))};
            writeFileSync(info.outputPath(`interleaved-${label}.json`),JSON.stringify(metrics,null,2));
            const surface=label==='kimi'?page.locator('.history-row').filter({has:page.locator('.a-msg')}):page.locator('.yunbao-chat-assistant-document');
            await surface.screenshot({path:info.outputPath(`interleaved-${label}.png`)});
          }
        }
      }
      if(width===900 && size==='medium' && scenario===frame) {
        for(const page of [reference,main]) {
          for(const row of await page.locator('.tl-head,.think-head').all()) await row.click();
          await page.mouse.move(width-1,999);
          await page.evaluate(()=>(document.activeElement as HTMLElement)?.blur());
          await page.locator('#sample').evaluate(async el=>{
            await Promise.allSettled(el.getAnimations({subtree:true}).filter(animation=>Number.isFinite(animation.effect?.getComputedTiming().endTime)).map(animation=>animation.finished));
          });
        }
        await expectRhythm();
        for(const page of [reference,main]) for(const row of await page.locator('.tl-head,.think-head').all()) await row.click();
      }
      await info.attach(`${theme}-${width}-${size}-${live}.json`, {body:JSON.stringify(await inspect(main)),contentType:'application/json'});
    }
  }
  // Sample transitions with the same mounted, expanded rows. The preceding
  // scenarios already verify collapsed clipping and exact occupied geometry.
  for(const page of [reference,main]){
    for(const group of await page.locator('.ar-head').all()){
      if(await group.getAttribute('aria-expanded')==='false')await group.click();
    }
    await expect(page.locator('.ar-head[aria-expanded="false"]')).toHaveCount(0);
  }
  for(const reducedMotion of ['no-preference','reduce'] as const) {
    for(const page of [reference,main]) await page.emulateMedia({reducedMotion});
    const transitions=(page:Page)=>page.locator('.think,.tool-line').evaluateAll(nodes=>nodes.map(node=>{
      const css=getComputedStyle(node);
      // Both apps globally cap reduced-motion durations to a nonzero epsilon;
      // with transition-property:none that epsilon produces no animation.
      return css.transitionProperty==='none'?['none']:[css.transitionProperty,css.transitionDuration,css.transitionTimingFunction];
    }));
    expect(await transitions(main)).toEqual(await transitions(reference));
  }
});

test('production Shell receipts display and copy the original result without false empty output', async ({page})=>{
  await local(page,'tool-consumers');
  const fixture=JSON.parse(readFileSync(new URL('../../../packages/shared-types/fixtures/shell-tool-receipt.json',import.meta.url),'utf8'));
  const detail='Error executing tool: command timed out after 1s\npartial evidence\n── result ──\nquoted divider';
  await page.evaluate(({fixture,detail})=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(text:string)=>{(window as any).copiedOutput=text;}}});
    (window as any).setToolConsumers([
      {id:'real-success',step:fixture,open:true},
      {id:'real-timeout',step:{...fixture,id:'timeout',status:'failed',detail,result:{status:'complete',characters:detail.length,retainedCharacters:detail.length}},open:true},
      {id:'real-preview',step:{...fixture,id:'preview',result:{status:'complete',characters:5000,retainedCharacters:5000}},open:true},
      {id:'real-withheld',step:{...fixture,id:'withheld',detail:'exit_code=0\nPRIVATE_SENTINEL',result:{status:'withheld',characters:28,retainedCharacters:0}},open:true},
    ]);
  },{fixture,detail});
  await expect(page.locator('#real-success [data-testid="agent-tool-step-detail"]')).toHaveText(fixture.detail);
  await expect(page.locator('#real-timeout [data-testid="agent-tool-step-detail"]')).toHaveText(detail);
  await page.locator('#real-timeout').getByRole('button',{name:'Copy output',exact:true}).click();
  expect(await page.evaluate(()=>(window as any).copiedOutput)).toBe(detail);
  await expect(page.locator('#real-preview').getByRole('button',{name:'Copy output preview',exact:true})).toBeVisible();
  await expect(page.locator('#sample')).not.toContainText('No output');
  await expect(page.locator('#sample')).not.toContainText('PRIVATE_SENTINEL');
});

test('Bash compact panels preserve long output copy and bounded two-axis scrolling', async ({context})=>{
  const ref=await context.newPage(),main=await context.newPage();
  await official(ref,'tool-consumers'); await local(main,'tool-consumers');
  const command=Array.from({length:20},(_,i)=>`printf "${i} ${'long argument '.repeat(40)}"`).join('\n');
  const output='complete result '.repeat(800)+'END';
  const tool={id:'bash',name:'Bash',renderer:'bash',args:{command,cwd:'/fixture'},lines:[output],open:false};
  for(const page of [ref,main]) {
    await page.setViewportSize({width:438,height:1000});
    await page.evaluate(tool=>(window as any).setToolConsumers([tool]),tool);
  }
  await expect(main.locator('.g2-bash-command code')).toHaveCount(0);
  for(const page of [ref,main]) await page.locator('.tl-head').click();
  expect(await iconSlots(main,'.g2-tool-panel-head button svg')).toEqual(await iconSlots(ref,'.tp-head button svg',['text-wrap','text-wrap']));
  const geometry=(page:Page,selector:string)=>page.locator(selector).evaluate(el=>{const s=getComputedStyle(el);return {height:el.getBoundingClientRect().height,x:el.scrollWidth>el.clientWidth,y:el.scrollHeight>el.clientHeight,fontSize:s.fontSize,lineHeight:s.lineHeight};});
  await expect.poll(()=>geometry(main,'.g2-bash-command code')).toEqual(await geometry(ref,'.bash-cmd'));
  await main.locator('.g2-bash-command code').evaluate(el=>{el.scrollLeft=150;el.scrollTop=80;});
  expect(await main.locator('.g2-bash-command code').evaluate(el=>el.scrollLeft>0&&el.scrollTop>0)).toBe(true);
  await expect(main.locator('.g2-bash-command .g2-markdown-scrollbar--horizontal')).toBeVisible();
  for(const [page,selector] of [[ref,'.tp'],[main,'.g2-tool-panel']] as const) {
    await page.locator(selector).first().locator('button').first().click();
  }
  expect(await main.locator('.g2-bash-command pre').getAttribute('data-overflow')).toBe('wrap');
  expect(await main.locator('.g2-bash-boxes').getAttribute('class')).toContain('is-output-nowrap');
  await main.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(text:string)=>{(window as any).copiedOutput=text;}}}));
  await main.getByTestId('bash-output-panel').getByRole('button',{name:'Copy output',exact:true}).click();
  expect(await main.evaluate(()=>(window as any).copiedOutput)).toBe(output);
  await main.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw new Error('Clipboard unavailable');}}}));
  await main.getByTestId('bash-command-panel').getByRole('button',{name:'Copy code',exact:true}).click();
  await expect(main.getByRole('alert')).toHaveText('Clipboard unavailable');
  await main.locator('.tl-head').click(); await main.locator('.tl-head').click();
  expect(await main.locator('.g2-bash-command pre').getAttribute('data-overflow')).toBe('wrap');
});

for (const width of [360, 980]) for (const theme of ['light', 'dark'] as const) test(`Markdown prose follows 2.4.0 heading and paragraph hierarchy: ${theme} ${width}`, async ({ context }, info) => {
  const reference = await context.newPage(), main = await context.newPage();
  for (const page of [reference, main]) await page.setViewportSize({width, height:800});
  await official(reference, 'markdown', theme);
  await local(main, 'markdown', theme);
  const text = '# First heading\n\nFirst paragraph.\n\nSecond **confirmed** paragraph with `evidence`.\n\n## Second heading\n\n### Third heading\n\n#### Fourth heading\n\n##### Fifth heading\n\n###### Sixth heading\n\n- First item\n- Second item\n\n> Quoted evidence.\n\n---\n\nLast paragraph.';
  for (const page of [reference, main]) {
    await page.evaluate(text => (window as any).setMarkdown(text), text);
    await expect(page.locator('#sample h6')).toHaveText('Sixth heading');
    await page.evaluate(() => document.fonts.ready);
  }
  const inspect = (page: Page) => page.locator('#sample').evaluate(root => {
    const first = root.querySelector('h1')!.getBoundingClientRect();
    return Array.from(root.querySelectorAll('h1,h2,h3,h4,h5,h6,p,ul,li,blockquote,hr,strong,code'), el => {
      // Markstream nests a paragraph in list/quote nodes; compare the visible
      // block once, not renderer-specific wrappers that have no extra geometry.
      if (el.matches('p') && el.closest('blockquote,li')) return null;
      const s = getComputedStyle(el), r = el.getBoundingClientRect();
      // A word's natural offset and glyph box depend on the face. Keep
      // block geometry exact and verify each inline stays inside that line.
      const inline = el.matches('strong,code');
      const parent = el.parentElement!.getBoundingClientRect();
      const bounds = inline ? {inLine: r.left >= parent.left && r.right <= parent.right
        && r.top >= parent.top && r.bottom <= parent.bottom} : {left:r.left-first.left, height:r.height};
      return {tag:el.tagName, text:el.textContent, top:r.top-first.top, ...bounds,
        fontSize:s.fontSize, lineHeight:s.lineHeight, weight:s.fontWeight,
        color:s.color, background:s.backgroundColor, margin:s.margin, padding:s.padding,
        border:s.border, radius:s.borderRadius};
    }).filter(Boolean);
  });
  const expected = await inspect(reference);
  const actual = await inspect(main);
  // WebKit's inline Latin glyph metrics shift a mixed bold/code line by
  // a fraction of a CSS pixel. Never round a missing row or a whole pixel.
  for (const [index, row] of actual.entries()) {
    const donor = expected[index];
    if (!donor) continue;
    for (const key of ['top', 'left', 'height'] as const) {
      const a = row[key], b = donor[key];
      if (a !== undefined && b !== undefined && Math.abs(a - b) < 0.5) row[key] = b;
    }
  }
  expect(actual).toEqual(expected);
  const families = await proseFamilies(reference, main);
  await expect(main.locator('#sample p').first()).toHaveCSS('font-family',families.reading);
  await main.locator('#sample').screenshot({path:info.outputPath(`markdown-prose-${theme}-${width}.png`)});
});

for (const theme of ['light', 'dark'] as const) test(`Frontmatter compact card matches the real 2.4.0 consumer: ${theme}`, async ({context}) => {
  const reference = await context.newPage(), main = await context.newPage();
  await official(reference, 'markdown', theme, 'zh');
  await local(main, 'markdown', theme, 'zh');
  // Complex/invalid YAML keeps the existing raw-source presentation in both
  // products. This is a visual comparison, not a new YAML parsing feature.
  const source = 'nested: [\n  原始元数据，保留尚未解析的值';
  for(const page of [reference,main]) await page.evaluate(source => (window as any).setMarkdown(`---\n${source}\n---\n\n正文。`), source);
  for (const page of [reference, main]) await expect(page.locator('.metadata-source')).toHaveText(source);
  const inspect = (page: Page) => page.locator('.md-frontmatter,.ui-card__body,.metadata-title,.metadata-source').evaluateAll(elements => elements.map(element => {
    const css = getComputedStyle(element);
    return {...Object.fromEntries(['fontFamily','fontSize','fontWeight','lineHeight','color','backgroundColor','padding','margin','borderRadius','borderWidth'].map(key => [key, css[key as keyof CSSStyleDeclaration]])),
      border: css.borderWidth === '0px' ? null : css.border};
  }));
  for (const width of [380, 980]) {
    for (const fontScale of ['small', 'medium', 'large', 'xlarge'] as const) {
      for (const page of [reference, main]) await page.setViewportSize({width, height: 800});
      const pixels = {small: 12, medium: 14, large: 16, xlarge: 18}[fontScale];
      await reference.evaluate(pixels => document.documentElement.style.setProperty('--base-font', `${pixels}px`), pixels);
      await main.evaluate(async ({fontScale, theme}) => {
        const {applyDocumentAppearance} = await import('/src/services/documentAppearance.ts');
        applyDocumentAppearance(document.documentElement, fontScale, 'macos', theme);
      }, {fontScale, theme});
      expect(await inspect(main)).toEqual(await inspect(reference));
    }
  }
});

for (const theme of ['light', 'dark'] as const) test(`table column affordance has the published visible drag color: ${theme}`, async ({context}, info) => {
  const reference = await context.newPage(), main = await context.newPage();
  await official(reference, 'markdown', theme);
  await local(main, 'markdown', theme);
  const text = '| Material | Evidence |\n| --- | --- |\n| 本次输入 | 已有测试 |';
  for (const page of [reference, main]) await page.evaluate(text => (window as any).setMarkdown(text), text);
  const handle = main.locator('.table-node__resize-handle').first();
  const referenceHandle = reference.locator('.table-node__resize-handle').first();
  await expect(referenceHandle).toBeAttached();
  const style = (page: Page) => page.locator('.table-node__resize-handle').first().evaluate(element => {
    const css = getComputedStyle(element, '::after');
    // The production optimizer serializes this static mix as rgb, while the
    // donor retains color(srgb). Compare the actual painted sRGB pixel instead.
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = css.backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    return {color: Array.from(ctx.getImageData(0, 0, 1, 1).data), width: css.width, opacity: css.opacity};
  });
  await referenceHandle.hover();
  await expect.poll(() => referenceHandle.evaluate(element => getComputedStyle(element, '::after').opacity)).toBe('1');
  await handle.hover();
  await expect.poll(() => style(main)).toEqual(await style(reference));
  expect((await style(main)).color[3]).toBe(255);
  await info.attach('painted-table-drag-cue.json', {body: JSON.stringify({theme, main: await style(main), reference: await style(reference)}), contentType: 'application/json'});
  await handle.focus();
  await main.mouse.move(0, 0);
  await expect.poll(() => handle.evaluate(element => getComputedStyle(element, '::after').opacity)).toBe('1');
});

test('Markdown font preference keeps the 2.4.0 heading proportions without a second setting', async ({context}) => {
  const reference = await context.newPage(), main = await context.newPage();
  await official(reference, 'markdown');
  await local(main, 'markdown');
  for (const page of [reference, main]) {
    await page.evaluate(() => (window as any).setMarkdown('# Heading\n\n## Heading\n\n### Heading\n\nParagraph.'));
    await expect(page.locator('#sample h3')).toBeVisible();
  }
  const typography = (page: Page) => page.locator('#sample h1,#sample h2,#sample h3,#sample p').evaluateAll(elements => elements.map(element => {
    const css = getComputedStyle(element);
    return {fontSize:css.fontSize, lineHeight:css.lineHeight};
  }));
  for (const font of [12, 16, 18]) {
    await reference.evaluate(font => document.documentElement.style.setProperty('--markdown-font-scale', String(font / 14)), font);
    await main.evaluate(font => document.documentElement.style.setProperty('--base-font', `${font}px`), font);
    expect(await typography(main)).toEqual(await typography(reference));
  }
});

test('Markdown scrollbars keep code scrollable without occupying the text layout', async ({page}) => {
  await local(page,'markdown');
  const text='```js\n'+Array.from({length:80},(_,i)=>`const line${i} = "${'evidence'.repeat(25)}";`).join('\n')+'\n```';
  await page.evaluate(text=>(window as any).setMarkdown(text),text);
  const host=page.locator('.g2-markdown-scroll-host'),viewport=page.locator('.g2-markdown-code-block__body > code');
  await expect.poll(()=>viewport.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeGreaterThan(500);
  await expect.poll(()=>viewport.evaluate(el=>el.scrollHeight-el.clientHeight)).toBeGreaterThan(500);
  expect(await viewport.evaluate(el=>el.offsetHeight-el.clientHeight)).toBe(0);
  await host.hover();
  const thumb=host.locator('.g2-markdown-scrollbar--horizontal .g2-markdown-scrollbar-thumb');
  const rect=await thumb.boundingBox();
  expect(rect).not.toBeNull();
  await page.mouse.move(rect!.x+rect!.width/2,rect!.y+rect!.height/2);
  await page.mouse.down();await page.mouse.move(rect!.x+rect!.width/2+80,rect!.y+rect!.height/2,{steps:8});await page.mouse.up();
  await expect.poll(()=>viewport.evaluate(el=>el.scrollLeft)).toBeGreaterThan(100);
  await viewport.focus();await page.keyboard.press('PageDown');
  await expect.poll(()=>viewport.evaluate(el=>el.scrollTop)).toBeGreaterThan(100);
  await page.evaluate(()=>(window as any).setMarkdown('```js\nconst done = 1;\n```'));
  await expect(host.locator('.g2-markdown-scrollbar')).toHaveCount(0);
  await expect(viewport.locator('[data-line]')).toHaveCount(1);
});

test('Markdown tilde fences remain code across streaming and final states', async ({ context }, info) => {
  const reference = await context.newPage();
  const main = await context.newPage();
  await official(reference, 'markdown');
  await local(main, 'markdown');
  for (const streaming of [true, false]) {
    const text = `~~~js\nconst a = 1;${streaming ? '' : '\n~~~'}`;
    for (const page of [reference, main]) {
      await page.evaluate(({text, streaming}) => (window as any).setMarkdown(text, streaming), {text, streaming});
      await expect(page.locator('pre')).toHaveCount(1);
      await expect(page.locator('pre')).toContainText('const a = 1;');
      await expect(page.locator('pre')).not.toContainText('~~~');
    }
  }
  await reference.locator('#sample').screenshot({path:info.outputPath('official-markdown-code.png')});
  await main.locator('#sample').screenshot({path:info.outputPath('main-markdown-code.png')});
});

for (const theme of ['light', 'dark'] as const) test(`Markdown ordinary code exposes the published internal controls and geometry: ${theme}`, async ({ context }, info) => {
  const reference = await context.newPage();
  const main = await context.newPage();
  await reference.emulateMedia({colorScheme:theme});
  await main.emulateMedia({colorScheme:theme});
  await official(reference, 'markdown', theme);
  await local(main, 'markdown', theme);
  for (const page of [reference, main]) {
    await page.evaluate(() => (window as any).setMarkdown('```js\nconst a = 1;\nconst b = 2;\n```'));
  }
  await expect(reference.getByRole('button', { name: 'Show line numbers', exact: true })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Show line numbers', exact: true })).toBeVisible();
  for (const page of [reference, main]) {
    // Controls mount before the asynchronous highlighter in both renderers.
    // Compare the same settled state, including theme colours, not raw vs highlighted.
    await expect.poll(() => page.locator('pre [data-line] > span').count()).toBeGreaterThan(1);
  }
  const inspect = (page: Page, official: boolean) => page.locator('#sample').evaluate((root, official) => {
    const header = root.querySelector(official ? '.code-block-header' : '.g2-markdown-code-block__header')!;
    const pre = root.querySelector('diffs-container')?.shadowRoot?.querySelector('pre') ?? root.querySelector('pre')!;
    const metrics = (el: Element) => {
      const style = getComputedStyle(el), rect = el.getBoundingClientRect();
      return { width: rect.width, height: rect.height, fontSize: style.fontSize, lineHeight: style.lineHeight,
        padding: style.padding, gap: style.gap, color: style.color, background: style.backgroundColor,
        border: style.border, radius: style.borderRadius, tabSize: style.tabSize };
    };
    const rect = pre.getBoundingClientRect(), headerRect = header.getBoundingClientRect();
    const { padding: _padding, border: _border, ...bodyMetrics } = metrics(pre);
    const scroller = pre.querySelector('code')!;
    const scrollStyle = getComputedStyle(scroller);
    return { header: metrics(header), pre: bodyMetrics, numbers: pre.getAttribute('data-md-nums'), overflow: pre.getAttribute('data-overflow'),
      scroller: { height:scroller.getBoundingClientRect().height, gutter:scroller.offsetHeight-scroller.clientHeight,
        overflowX:scrollStyle.overflowX, overflowY:scrollStyle.overflowY, padding:scrollStyle.padding,
        scrollbarGutter:scrollStyle.scrollbarGutter },
      lines: Array.from(pre.querySelectorAll('[data-line]'), line => {
        const lineRect = line.getBoundingClientRect(), style = getComputedStyle(line);
        return {text: line.textContent, x: lineRect.x - rect.x, y: lineRect.y - rect.y,
          width: lineRect.width, height: lineRect.height, padding: style.padding,
          whiteSpace: style.whiteSpace, overflowWrap: style.overflowWrap, wordBreak: style.wordBreak};
      }),
      actions: Array.from(header.querySelectorAll('button'), button => {
        const svg = button.querySelector('svg')!, buttonRect = button.getBoundingClientRect();
        return {pressed: button.getAttribute('aria-pressed'), metrics: metrics(button),
          x: buttonRect.x-headerRect.x, y: buttonRect.y-headerRect.y,
          svg: {paint: Boolean(svg.querySelector('path, circle, rect')), viewBox: svg.getAttribute('viewBox'), width: svg.getBoundingClientRect().width, height: svg.getBoundingClientRect().height}};
      }) };
  }, official);
  const compare = async (wrapped=false) => {
    for (const page of [reference, main]) {
      await page.mouse.move(500,500);
      await page.locator('#sample').evaluate(async root => {
        await document.fonts.ready;
        await Promise.all(root.getAnimations({subtree:true}).map(animation => animation.finished));
      });
    }
    await info.attach('code-scrollbar-surface', { contentType:'application/json', body:JSON.stringify(await Promise.all([main,reference].map(p => p.locator('#sample').evaluate(root => {
      const pre=root.querySelector('diffs-container')?.shadowRoot?.querySelector('pre') ?? root.querySelector('pre')!;
      const code=pre.querySelector('code')!,s=getComputedStyle(code), scrollbar=getComputedStyle(code,'::-webkit-scrollbar');
      return {class:code.className,bodyStyle:pre.getAttribute('style'),nativeDisplay:scrollbar.display,nativeHeight:scrollbar.height,
        supports:CSS.supports('-webkit-touch-callout','none'),fallback:s.getPropertyValue('--g2-code-scrollbar-gutter-fallback')};
    })))) });
    const actual=await inspect(main,false),expected=await inspect(reference,true);
    if(!wrapped){expect(actual).toEqual(expected);return;}
    // 2.4.0 toggles data-overflow but its initial unsafeCSS still forces pre /
    // normal in Shadow DOM. Keep usable wrapping rather than copy that defect.
    expect(actual.header).toEqual(expected.header);
    expect(actual.actions).toEqual(expected.actions);
    expect(actual.numbers).toBe(expected.numbers);
    expect(actual.overflow).toBe('wrap');
    for(const key of ['width','fontSize','lineHeight','color','background','radius','tabSize'] as const)
      expect(actual.pre[key],key).toEqual(expected.pre[key]);
    expect(actual.lines.map(line=>line.text)).toEqual(expected.lines.map(line=>line.text));
    for(const line of actual.lines){
      expect(line).toMatchObject({whiteSpace:'pre-wrap',overflowWrap:'anywhere',wordBreak:'normal'});
      expect(line.width).toBeLessThanOrEqual(actual.pre.width);
      expect(line.y+line.height).toBeLessThanOrEqual(actual.pre.height);
    }
    await info.attach('published-wrap-lines',{contentType:'application/json',body:JSON.stringify({expected:expected.lines,actual:actual.lines})});
  };
  await compare();
  for (const label of ['Show line numbers', 'Enable word wrap', 'Hide line numbers', 'Disable word wrap']) {
    for (const page of [reference, main]) await page.getByRole('button', {name:label, exact:true}).click();
    await compare(label==='Enable word wrap'||label==='Hide line numbers');
  }
  const longLine = '\tconst long = "' + 'abcdefghij'.repeat(12) + '";';
  for (const page of [reference, main]) {
    await page.evaluate(code => (window as any).setMarkdown('```js\n' + code + '\n```'), longLine);
    await expect(page.locator('pre [data-line]').first()).toHaveText(longLine);
    // Compare enhanced to enhanced, not main's immediately visible raw source
    // while its existing debounced worker is still finishing the update.
    await expect.poll(() => page.locator('pre [data-line] > span').count()).toBeGreaterThan(1);
  }
  await compare();
  for (const page of [reference, main]) await page.getByRole('button', {name:'Enable word wrap',exact:true}).click();
  await compare(true);
  const wrapped=await inspect(main,false);
  expect(wrapped.lines[0].text).toBe(longLine);
  expect(wrapped.lines[0].height).toBeGreaterThan(parseFloat(wrapped.pre.lineHeight));
  await reference.bringToFront();
  await reference.evaluate(() => new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  // Open reference issue: in this isolated published fixture the editor's
  // fixed outer height can lag behind wrapped Shadow DOM content. Record it;
  // internal geometry equality must not claim whole-card visual acceptance
  // or make Yunbao clip readable content to match this unverified condition.
  const outer = await reference.locator('.code-editor-container').evaluate(editor => ({
    height:editor.getBoundingClientRect().height,
    contentHeight:editor.querySelector('diffs-container')!.getBoundingClientRect().height,
    overflow:getComputedStyle(editor).overflow,
  }));
  await info.attach('published-wrap-outer-observation', {body:JSON.stringify(outer),contentType:'application/json'});
  expect(await main.locator('.g2-markdown-code-block').evaluate(card =>
    card.getBoundingClientRect().bottom >= card.querySelector('pre')!.getBoundingClientRect().bottom)).toBe(true);
  await reference.locator('#sample').screenshot({path:info.outputPath('official-code-controls.png')});
  await main.locator('#sample').screenshot({path:info.outputPath('main-code-controls.png')});
});

test('Markdown copy feedback waits for the clipboard and uses the published success lifetime', async ({ context }) => {
  const reference = await context.newPage(), main = await context.newPage();
  await official(reference, 'markdown');
  await local(main, 'markdown');
  for (const page of [reference, main]) {
    await page.evaluate(() => {
      (window as any).setMarkdown('```js\nconst a = 1;\n```');
      Object.defineProperty(navigator, 'clipboard', { configurable:true, value: { writeText: (text:string) => {
        (window as any).copiedSource = text;
        return new Promise<void>((resolve, reject) => { (window as any).resolveCopy = resolve; (window as any).rejectCopy = reject; });
      }}});
    });
  }
  await expect(reference.getByRole('button', {name:'Show line numbers',exact:true})).toBeVisible();
  for (const page of [reference, main]) {
    await page.getByRole('button', {name:'Copy',exact:true}).click();
    expect(await page.evaluate(() => (window as any).copiedSource)).toBe('const a = 1;\n');
    expect(await page.getByRole('button', {name:'Copied',exact:true}).count()).toBe(0);
    const failure = page.waitForEvent('console', message => message.type()==='error' && message.text().includes('复制失败'));
    await page.evaluate(() => (window as any).rejectCopy(new Error('Clipboard denied')));
    await failure;
    expect(await page.getByRole('button', {name:'Copied',exact:true}).count()).toBe(0);
    await page.getByRole('button', {name:'Copy',exact:true}).click();
    await page.clock.install({time:new Date('2026-09-05T00:00:00Z')});
    await page.clock.pauseAt(new Date('2026-09-05T00:00:01Z'));
    await page.evaluate(() => (window as any).resolveCopy());
    await expect(page.getByRole('button', {name:'Copied',exact:true})).toBeVisible();
    await page.clock.runFor(999);
    await expect(page.getByRole('button', {name:'Copied',exact:true})).toBeVisible();
    await page.clock.runFor(1);
    await expect(page.getByRole('button', {name:'Copied',exact:true})).toHaveCount(0);
  }
});

test('Markdown fenced code preserves published copy bytes and the single-line display terminator', async ({ context }, info) => {
  const reference = await context.newPage(), main = await context.newPage();
  await official(reference, 'markdown');
  await local(main, 'markdown');
  const cases = [
    {text:'```js\nconst a = 1;\n```', live:false},
    {text:'~~~js\nconst a = 1;\n\n~~~', live:false},
    {text:'```js\nconst a = 1;\n\n\n```', live:false},
    {text:'```js\nconst a = 1;', live:true},
    {text:'```js\nconst a = 1;\n', live:true},
    {text:'```js\nconst a = 1;\n\n', live:true},
    {text:'```js\nconst a = 1;  \n', live:true},
    {text:'```js\nconst a = 1;', live:false},
    {text:'```js\r\nconst a = 1;\r\n```', live:false},
  ].map((fixture, index) => ({...fixture, text:fixture.text.replace('const a =', `const fixture${index} =`)}));
  const inspect = async (page: Page) => {
    const results = [];
    await page.bringToFront();
    await page.evaluate(() => Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText:async (text:string)=>{(window as any).copiedSource=text},
    }}));
    for (const {text,live} of cases) {
      await page.evaluate(()=>(window as any).setMarkdown('Between code fixtures'));
      await expect(page.locator('pre')).toHaveCount(0);
      await page.evaluate(({text,live})=>(window as any).setMarkdown(text,live),{text,live});
      // Published Markdown does not enhance fresh streaming code with line
      // numbers / wrap controls until streaming ends. Await the shared copy
      // control, not a control that only exists in the settled phase.
      await expect(page.getByRole('button',{name:'Copy',exact:true})).toBeVisible();
      if (!live) {
        await expect(page.getByRole('button',{name:'Show line numbers',exact:true})).toBeVisible();
        if (page === reference) await expect(page.locator('[data-markstream-code-block]'))
          .toHaveAttribute('data-markstream-enhancement-state','ready');
        await expect(page.locator('pre [data-line]').first()).toBeVisible();
      }
      await page.getByRole('button',{name:/^(Copy|Copied)$/}).click();
      const copied = await page.evaluate(()=>(window as any).copiedSource);
      // Copy bytes are checked for every case. Trailing blank rows in the
      // published enhanced editor differ from its fallback; keep that separate
      // from this single-line geometry check rather than trimming user content
      // or adopting an unverified editor clipping / blank-row policy.
      results.push({copied,lines:live || text.includes('\n\n')
        ? undefined : await page.locator('pre [data-line]').allTextContents()});
    }
    return results;
  };
  const published = await inspect(reference);
  await info.attach('published-fence-content',{body:JSON.stringify(published),contentType:'application/json'});
  expect(await inspect(main)).toEqual(published);
});

test('Markdown code controls enhance after streaming; local reading choices survive append', async ({ context },info) => {
  const reference = await context.newPage(), main = await context.newPage();
  await official(reference,'markdown');
  await local(main,'markdown');
  for (const [label,page] of [['official',reference],['local',main]] as const) await test.step(label,async()=>{
    await page.bringToFront();
    await page.evaluate(()=>(window as any).setMarkdown('```js\nconst a = 1;',true));
    await expect(page.getByRole('button',{name:'Copy',exact:true})).toBeVisible();
    expect(await page.getByRole('button',{name:'Show line numbers',exact:true}).count()).toBe(0);
    expect(await page.getByRole('button',{name:'Enable word wrap',exact:true}).count()).toBe(0);
    const copyButton = await page.getByRole('button',{name:'Copy',exact:true}).elementHandle();
    await page.evaluate(()=>(window as any).setMarkdown('```js\nconst a = 1;\n```'));
    await page.getByRole('button',{name:'Show line numbers',exact:true}).click();
    await page.getByRole('button',{name:'Enable word wrap',exact:true}).click();
    await expect(page.getByRole('button',{name:'Hide line numbers',exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'Disable word wrap',exact:true})).toBeVisible();
    for (const live of [true,false]) {
      await page.evaluate(live=>(window as any).setMarkdown(`\`\`\`js\nconst a = 1;\nconst b = 2;${live?'':'\n```'}`,live),live);
      // Bare official Markdown resets its classes without a HistoryRow
      // provider. Preserve the stronger, already adopted local reading rule.
      if(label==='local'){
        await expect(page.getByRole('button',{name:'Hide line numbers',exact:true})).toBeVisible();
        await expect(page.getByRole('button',{name:'Disable word wrap',exact:true})).toBeVisible();
      } else {
        await info.attach(`official-bare-code-${live?'live':'sealed'}`,{contentType:'application/json',body:JSON.stringify(await page.getByRole('button').allTextContents())});
      }
      expect(await copyButton!.evaluate(button=>button.isConnected)).toBe(true);
    }
  });
});

for (const lang of ['js', 'ts', 'jsx', 'tsx', 'json', 'py', 'rust', 'bash', 'text', 'html', 'css', 'yaml', 'sql', 'cs', 'dockerfile', 'swift', 'terraform', 'madeup_language']) {
test(`Markdown language header retains the label and licensed symbol: ${lang}`, async ({ context }) => {
  const reference = await context.newPage();
  const main = await context.newPage();
  await official(reference, 'markdown');
  await local(main, 'markdown');
  const text = `\`\`\`${lang}\nvalue\n\`\`\``;
  for (const page of [reference, main]) await page.evaluate(text => (window as any).setMarkdown(text), text);
  const headers = (page: Page, official: boolean) => page.locator(official ? '.code-header-main' : '.g2-markdown-code-block__header-main')
    .evaluateAll(headers => headers.map(header => {
      const icon = header.querySelector('svg')!;
      return { title: header.textContent, paint: Boolean(icon.querySelector('path,circle,rect')),
        width: icon.getBoundingClientRect().width, height: icon.getBoundingClientRect().height };
    }));
  await expect(reference.locator('.code-header-main svg')).toHaveCount(1);
  const glyph = main.locator('.g2-markdown-code-block__header-main svg');
  const aliases: Record<string,string> = { js: 'javascript', ts: 'typescript', py: 'python', bash: 'shell', text: 'plain', cs: 'csharp', madeup_language: 'unknown' };
  const expected = aliases[lang] ?? lang;
  await expect(glyph).toHaveCount(1);
  await expect(glyph).toHaveAttribute('data-g2-icon-name', `code-language-${expected}`);
  await expect(glyph).toHaveAttribute('data-icon-source', ['unknown','plain'].includes(expected) ? 'lucide' : 'material-icon-theme');
  await expect.poll(() => headers(reference, true)).toEqual(await headers(main, false));
});
}

test('Markdown table escaped pipes preserve official cells without shifting or dropping content', async ({ context }) => {
  const reference = await context.newPage();
  const main = await context.newPage();
  await official(reference, 'markdown');
  await local(main, 'markdown');
  const text = [
    String.raw`| Name\|kind | Value |`,
    '| --- | --- |',
    String.raw`| x \| y | z |`,
    '| `a\\|b` | code |',
    String.raw`| x \\| y | z |`,
    String.raw`| x \\\| y | z |`,
    String.raw`| escaped at end | tail\|`,
  ].join('\n');
  const cells = (page: Page) => page.locator('table tr').evaluateAll(rows => rows.map(row =>
    Array.from(row.querySelectorAll('th,td'), cell => cell.textContent?.trim())));
  for (const page of [reference, main]) {
    await page.evaluate(text => (window as any).setMarkdown(text), text);
    await expect(page.locator('table tr')).toHaveCount(6);
  }
  const expected = await cells(reference);
  expect(expected[0]).toEqual(['Name|kind', 'Value']);
  expect(expected[1]).toEqual(['x | y', 'z']);
  await expect.poll(() => cells(main)).toEqual(expected);
});

test('Markdown code append preserves highlighted prefix and line nodes while new text is rendered', async ({ page }) => {
  await local(page, 'markdown');
  await page.evaluate(() => {
    const postMessage = Worker.prototype.postMessage;
    (window as any).codeHighlightRequests = 0;
    Worker.prototype.postMessage = function (...args: Parameters<typeof postMessage>) {
      if (args[0]?.type === 'highlight') (window as any).codeHighlightRequests += 1;
      return Reflect.apply(postMessage,this,args);
    };
  });
  // Start with an already enhanced block, then resume cumulative streaming.
  // Fresh streaming has no wrap / line controls (verified against dist above).
  await page.evaluate(() => (window as any).setMarkdown('~~~ts\nconst a = 1;'));
  const tokens = page.locator('pre code [data-line] > span');
  await expect(tokens.first()).toHaveText('const');
  await page.getByRole('button', {name:'Enable word wrap',exact:true}).click();
  await page.getByRole('button', {name:'Show line numbers',exact:true}).click();
  await page.evaluate(() => {
    const firstLine = document.querySelector('pre [data-line]')!;
    const token = firstLine.firstElementChild!;
    (window as any).codeFrames = [];
    (window as any).codeObserver = new MutationObserver(() => {
      (window as any).codeFrames.push({
        lineConnected: firstLine.isConnected,
        tokenConnected: token.isConnected,
        text: document.querySelector('pre code')?.textContent,
      });
    });
    (window as any).codeObserver.observe(document.querySelector('pre')!, {subtree:true,childList:true,characterData:true});
    (window as any).setMarkdown('~~~ts\nconst a = 1;\nconst b = 2;', true);
  });
  await expect(page.locator('pre [data-line]').nth(1).locator('span').first()).toHaveText('const');
  const frames = await page.evaluate(() => {
    (window as any).codeObserver.disconnect();
    return (window as any).codeFrames as {lineConnected:boolean;tokenConnected:boolean;text:string}[];
  });
  expect(frames.length).toBeGreaterThan(0);
  expect(frames.every(frame => frame.lineConnected && frame.tokenConnected)).toBe(true);
  expect(frames.every(frame => frame.text === 'const a = 1;const b = 2;')).toBe(true);
  const highlightRequests = await page.evaluate(()=>(window as any).codeHighlightRequests);
  expect(highlightRequests).toBeGreaterThan(0);
  const firstLine = await page.locator('pre [data-line]').first().elementHandle();
  const firstToken = await tokens.first().elementHandle();
  await page.clock.install();
  await page.evaluate(() => (window as any).setMarkdown('~~~ts\nconst a = 1;\nconst b = 2;\n~~~'));
  await expect(page.locator('[data-streaming-markdown]')).toHaveCount(0);
  await page.clock.runFor(64);
  expect(await page.evaluate(()=>(window as any).codeHighlightRequests)).toBe(highlightRequests);
  expect(await firstLine!.evaluate(node=>node.isConnected)).toBe(true);
  expect(await firstToken!.evaluate(node=>node.isConnected)).toBe(true);
  await expect(page.getByRole('button', {name:'Disable word wrap',exact:true})).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('pre')).toHaveAttribute('data-overflow', 'wrap');
  await expect(page.getByRole('button', {name:'Hide line numbers',exact:true})).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('pre')).toHaveAttribute('data-md-nums', 'on');
});

test('highlight failure keeps current code and late receipts cannot replace a newer language or theme', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).highlightRequests=[];
    (window as any).Worker=class extends EventTarget {
      postMessage(request:any){(window as any).highlightRequests.push({worker:this,request});}
      terminate(){}
    };
  });
  const warnings:string[]=[];
  page.on('console',message=>{if(message.type()==='warning')warnings.push(message.text());});
  await local(page,'markdown');
  await page.evaluate(()=>(window as any).setMarkdown('~~~ts\nconst old = 1;\n~~~'));
  await expect.poll(()=>page.evaluate(()=>(window as any).highlightRequests.length)).toBe(1);
  await page.evaluate(()=>{
    document.documentElement.dataset.colorScheme='dark';
    (window as any).setMarkdown('~~~py\nnew_value = 2\n~~~');
  });
  await expect.poll(()=>page.evaluate(()=>(window as any).highlightRequests.some(({request}:any)=>
    request.code==='new_value = 2'&&request.language==='python'&&request.theme==='github-dark'))).toBe(true);
  await page.evaluate(()=>{
    const entries=(window as any).highlightRequests;
    const latest=entries.at(-1);
    latest.worker.dispatchEvent(new MessageEvent('message',{data:{type:'highlight-result',id:latest.request.id,
      result:{lines:[[{content:'new_value = 2',color:'#123456'}]]}}}));
  });
  await expect(page.locator('pre [data-line] > span')).toHaveText('new_value = 2');
  await page.evaluate(()=>{
    const first=(window as any).highlightRequests[0];
    first.worker.dispatchEvent(new MessageEvent('message',{data:{type:'highlight-result',id:first.request.id,
      result:null,failure:{errorType:'TypeError'}}}));
  });
  await expect(page.locator('pre code')).toHaveText('new_value = 2');
  await expect(page.locator('pre [data-line] > span')).toHaveCSS('color','rgb(18, 52, 86)');
  expect(warnings.filter(value=>value.includes('Code highlighting failed'))).toHaveLength(1);
  expect(warnings.join(' ')).not.toContain('const old');
  await page.evaluate(()=>(window as any).setMarkdown('~~~py\nvisible_after_failure = 3\n~~~'));
  await expect.poll(()=>page.evaluate(()=>(window as any).highlightRequests.at(-1).request.code)).toBe('visible_after_failure = 3');
  await page.evaluate(()=>{
    const last=(window as any).highlightRequests.at(-1);
    last.worker.dispatchEvent(new MessageEvent('message',{data:{type:'highlight-result',id:last.request.id,
      result:null,failure:{errorType:'TypeError'}}}));
  });
  await expect(page.locator('pre code')).toHaveText('visible_after_failure = 3');
  await expect(page.getByRole('button',{name:'Copy',exact:true})).toBeVisible();
});

test('Markdown replacement shows authoritative code immediately and keeps it after highlighting', async ({ page }) => {
  await local(page, 'markdown');
  await page.evaluate(() => (window as any).setMarkdown('~~~ts\nconst old = 12345;', true));
  await expect(page.locator('pre [data-line] > span').first()).toHaveText('const');
  const firstRender = await page.evaluate(() => new Promise<string | null>(resolve => {
    const code = document.querySelector('pre code')!;
    const observer = new MutationObserver(() => {
      observer.disconnect();
      resolve(code.textContent);
    });
    observer.observe(code, {childList:true,subtree:true,characterData:true});
    (window as any).setMarkdown('~~~ts\nlet newest = 7;', true);
  }));
  expect(firstRender).toBe('let newest = 7;');
  await expect(page.locator('pre [data-line] > span').first()).toHaveText('let');
  await expect(page.locator('pre code')).toHaveText('let newest = 7;');
});

for (const mode of ['system', 'attribute'] as const) {
  test(`Markdown highlighting follows ${mode} theme changes without a content rerender`, async ({ page }) => {
    await page.emulateMedia({colorScheme:'light'});
    await local(page, 'markdown', mode === 'system' ? 'system' : 'light');
    await page.evaluate(() => (window as any).setMarkdown('~~~ts\nconst a = 1;\n~~~'));
    const firstToken = page.locator('pre code [data-line] > span').first();
    await expect(firstToken).toHaveText('const');
    const lightColor = await firstToken.evaluate(element => getComputedStyle(element).color);
    if (mode === 'system') await page.emulateMedia({colorScheme:'dark'});
    else await page.evaluate(() => {document.documentElement.dataset.colorScheme = 'dark'});
    await expect.poll(() => firstToken.evaluate(element => getComputedStyle(element).color)).not.toBe(lightColor);
    if (mode === 'system') await page.emulateMedia({colorScheme:'light'});
    else await page.evaluate(() => {document.documentElement.dataset.colorScheme = 'light'});
    await expect.poll(() => firstToken.evaluate(element => getComputedStyle(element).color)).toBe(lightColor);
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`resize separator matches official neutral idle, hover, dragging and release: ${theme}`, async ({ context }) => {
    const reference = await context.newPage();
    const main = await context.newPage();
    await reference.emulateMedia({colorScheme:theme});
    await main.emulateMedia({colorScheme:theme});
    await official(reference, 'resize', theme);
    await local(main, 'resize', theme);
    const measure = (page: Page) => page.getByRole('separator').evaluate(element => {
      const bar = element.firstElementChild!;
      const style = getComputedStyle(bar);
      return { hit: element.getBoundingClientRect().width, line: bar.getBoundingClientRect().width,
        color: style.backgroundColor, transition: style.transition };
    });
    for (const state of ['idle', 'hover', 'dragging', 'release']) {
      for (const page of [reference, main]) {
        await page.bringToFront();
        if (state === 'idle' || state === 'release') {
          if (state === 'release') await page.mouse.up();
          await page.mouse.move(350, 260);
        } else if (state === 'hover') {
          await page.getByRole('separator').hover();
        } else {
          await page.mouse.down();
          await page.mouse.move(125, 100);
        }
        await page.getByRole('separator').evaluate(async element => {
          getComputedStyle(element.firstElementChild!).backgroundColor;
          await Promise.all(element.getAnimations({subtree:true}).map(animation => animation.finished));
        });
      }
      const color = state === 'hover'
        ? theme === 'light' ? 'rgba(0, 0, 0, 0.05)' : 'rgba(255, 255, 255, 0.1)'
        : state === 'dragging'
          ? theme === 'light' ? 'rgba(0, 0, 0, 0.15)' : 'rgba(255, 255, 255, 0.18)'
          : 'rgba(0, 0, 0, 0)';
      await expect.poll(async () => (await measure(reference)).color).toBe(color);
      await expect.poll(async () => measure(main)).toEqual(await measure(reference));
    }
  });
}

async function runtimePanelFixture(page: Page) {
  page.on('pageerror', error => console.error('runtime panel fixture:', error.message));
  const origin = process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000';
  const transformed = await (await page.request.get(`${origin}/src/components/chat/PromptText.tsx`)).text();
  const deps = transformed.match(/from "([^"]+\/deps\/)react\.js/)?.[1];
  expect(deps).toBeTruthy();
  const directoryReads:Array<{run:string|null;path:string|null}>=[];
  await page.route('**/api/**', route => {
    const url=new URL(route.request().url());
    if(url.pathname!=='/api/workspace/tree')return route.abort();
    const path=url.searchParams.get('path');
    directoryReads.push({run:url.searchParams.get('run_id'),path});
    return route.fulfill({json:{nodes:path==='.'?[{name:'src',path:'src',type:'folder'}]
      :[{name:'one.ts',path:'src/one.ts',type:'file'}]}});
  });
  await page.route('**/runtime-panel-fixture', route => route.fulfill({contentType:'text/html', body:`
    <!doctype html><html><meta charset="utf-8"><body><main id="sample" style="position:fixed;inset:48px 0 0;display:flex;justify-content:flex-end"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    localStorage.setItem('workspace_lang','zh');
    await import('/src/index.css');const {default:React}=await import('${deps}react.js');
    const {createRoot}=(await import('${deps}react-dom_client.js')).default;
    const {RightPanel}=await import('/src/components/RightPanel.tsx');
    const {useWorkspaceFileTree}=await import('/src/components/useWorkspaceFileTree.ts');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    function Fixture(){
      const [runId,setRun]=React.useState('one'),[detail,setDetail]=React.useState({kind:'output'});
      const [logs,setLogs]=React.useState(Array.from({length:100},(_,i)=>'[CHAT] '+i+' 保留运行记录'));
      const scope=React.useMemo(()=>({key:runId,runId,authorized:true}),[runId]);
      const selectionVersion=React.useRef(0);
      const tree=useWorkspaceFileTree(scope,selectionVersion,detail?.kind==='files');
      window.panelFixture={append:()=>setLogs(previous=>[...previous,'[CHAT] 新日志']),setRun,setDetail,refreshFiles:tree.refresh};
      return React.createElement(LanguageProvider,null,React.createElement(RightPanel,{runStatus:'idle',sessionRunId:runId,isOpen:true,width:320,commandLogs:logs,detail,workspaceAuthorized:true,workspaceFileTree:tree,
        onCloseDetail:()=>setDetail(null),onHide:()=>{},onClearCommandOutput:()=>setLogs([]),
        onOpenOverview:()=>setDetail({kind:'overview'}),onOpenFiles:()=>setDetail({kind:'files'}),onOpenOutput:()=>setDetail({kind:'output'}),
        onOpenDiff:()=>{},onOpenSideChat:()=>{},onOpenAnnotations:()=>{},onOpenTaskNotes:()=>{},onOpenHandoff:()=>{}}));
    }
    createRoot(document.querySelector('#sample')).render(React.createElement(Fixture));</script></body></html>`}));
  await page.goto(`${origin}/runtime-panel-fixture`);
  await expect(page.locator('.g2-workspace-panel__command-output-log')).toBeVisible();
  return directoryReads;
}

test('runtime panel preserves history reading while appending logs and fits a short window', async ({ page }, info) => {
  await page.setViewportSize({width:620,height:700});
  await runtimePanelFixture(page);
  const log=page.locator('.g2-workspace-panel__command-output-log');
  await expect.poll(()=>log.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop)).toBeLessThan(2);
  await log.hover();await page.mouse.wheel(0,-2000);
  await expect.poll(()=>log.evaluate(el=>el.scrollTop)).toBeLessThan(100);
  const top=await log.evaluate(el=>el.scrollTop);
  await page.evaluate(()=>(window as any).panelFixture.append());
  await expect(log).toContainText('新日志');
  expect(await log.evaluate(el=>el.scrollTop)).toBeCloseTo(top,0);
  await page.setViewportSize({width:620,height:350});
  const bounds=await log.boundingBox();
  expect(bounds!.y+bounds!.height).toBeLessThanOrEqual(350);
  await page.screenshot({path:info.outputPath('runtime-panel-short.png')});
});

test('runtime panel menu is reachable in a short window and closes when its run changes', async ({page}) => {
  await page.setViewportSize({width:620,height:260});
  await runtimePanelFixture(page);
  await page.getByRole('button',{name:'新建标签页',exact:true}).click();
  const menu=page.getByRole('menu'), bounds=await menu.boundingBox();
  expect(bounds!.y+bounds!.height).toBeLessThanOrEqual(260);
  await menu.getByRole('menuitem',{name:'执行输出',exact:true}).scrollIntoViewIfNeeded();
  await menu.getByRole('menuitem',{name:'执行输出',exact:true}).click();
  await expect(menu).toHaveCount(0);
  await page.getByRole('button',{name:'新建标签页',exact:true}).click();
  await page.evaluate(()=>(window as any).panelFixture.setRun('two'));
  await expect(menu).toHaveCount(0);
});

test('runtime panel file refresh retains expansion but a new run resets it', async ({page}) => {
  const reads=await runtimePanelFixture(page);
  await page.evaluate(()=>(window as any).panelFixture.setDetail({kind:'files'}));
  await page.getByRole('button',{name:'src',exact:true}).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('one.ts',{exact:true})).toBeVisible();
  const beforeRefresh=reads.length;
  await page.evaluate(()=>(window as any).panelFixture.refreshFiles());
  await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  await expect(page.getByText('one.ts',{exact:true})).toBeVisible();
  expect(reads.slice(beforeRefresh)).toEqual([{run:'one',path:'.'},{run:'one',path:'src'}]);
  await page.evaluate(()=>(window as any).panelFixture.setRun('two'));
  await expect(page.getByText('one.ts',{exact:true})).toHaveCount(0);
  await expect.poll(()=>reads.at(-1)).toEqual({run:'two',path:'.'});
});

test('runtime panel clears only through its existing action and presents one readable empty state', async ({page}, info) => {
  await runtimePanelFixture(page);
  const clear=page.getByRole('button',{name:'清除当前显示',exact:true});
  await expect(clear).toHaveAttribute('title','仅清除当前显示，不删除已保存的运行历史');
  await clear.click();
  await expect(page.getByText('暂无运行日志',{exact:true})).toBeVisible();
  await expect(clear).toBeDisabled();
  await page.evaluate(()=>(window as any).panelFixture.append());
  await expect(clear).toBeEnabled();
  await expect(page.getByRole('region',{name:'运行日志',exact:true})).toHaveText('[CHAT] 新日志');
  await page.getByRole('button',{name:'新建标签页',exact:true}).click();
  await expect(page.getByRole('menuitem')).toHaveCount(8);
  await page.screenshot({path:info.outputPath('runtime-panel-menu.png')});
});

test('Chinese panel tabs and controls use the existing product language', async ({ page }) => {
  await local(page, 'panel', 'light', 'zh');
  const launcher = page.locator('[data-panel-launcher-item] svg[data-icon-glyph]');
  await expect(launcher).toHaveCount(5);
  const toolIcons = await launcher.evaluateAll(icons => icons.map(icon => icon.getAttribute('data-icon-glyph')));
  expect(new Set(toolIcons).size).toBe(toolIcons.length);
  await page.locator('[data-panel-launcher-item="comments"]').click();
  await expect(page.getByRole('tab', {name: '评论', exact: true})).toBeVisible();
  await expect(page.getByRole('tab', {name: '评论', exact: true}).locator('svg').first()).toHaveAttribute('data-icon-glyph', toolIcons[2]!);
  await page.getByRole('button', {name: '新建标签页', exact: true}).click();
  const menuIcons = page.getByRole('menuitem').locator('svg[data-icon-glyph]');
  await expect(menuIcons).toHaveCount(8);
  const glyphs = await menuIcons.evaluateAll(icons => icons.map(icon => icon.getAttribute('data-icon-glyph')));
  expect(glyphs.slice(0, toolIcons.length)).toEqual(toolIcons);
  expect(new Set(glyphs).size).toBe(glyphs.length);
  await page.getByRole('menuitem', {name: '侧边聊天', exact: true}).click();
  await expect(page.getByRole('tab', {name: '侧边聊天', exact: true})).toBeVisible();
  await expect(page.getByRole('tab', {name: '侧边聊天', exact: true}).locator('svg').first()).toHaveAttribute('data-icon-glyph', toolIcons[1]!);
  await page.getByRole('button', {name: '隐藏面板', exact: true}).click();
  await page.getByRole('button', {name: 'Show panel', exact: true}).click();
  await expect(page.getByRole('tab', {name: '侧边聊天', exact: true})).toBeVisible();
  await page.evaluate(() => (window as any).panel.openDetail({kind:'handoff',inspectedRunId:'run-one'}));
  await expect(page.getByRole('tab', {name:'交接',exact:true})).toBeVisible();
  await page.getByRole('button', {name: '关闭标签页', exact: true}).click();
  await expect(page.getByRole('tab')).toHaveCount(0);
});

test('panel buttons preserve one detail across hide, reopen, compact and unavailable actions', async ({ page }) => {
  await local(page, 'panel');
  await expect(page.locator('[data-panel-launcher-item="handoff"]')).toBeDisabled();
  await page.locator('[data-panel-launcher-item="side-chat"]').click();
  await expect(page.getByRole('tab')).toHaveCount(1);
  await expect(page.locator('output')).toHaveText('sideChat');
  await page.getByRole('button',{name:'Expand',exact:true}).click();
  await page.evaluate(() => (window as any).panel.setCompact(true));
  await expect(page.getByRole('button',{name:'Collapse',exact:true})).toHaveCount(0);
  await page.evaluate(() => (window as any).panel.setCompact(false));
  await expect(page.getByRole('button',{name:'Collapse',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Hide panel',exact:true}).click();
  await expect(page.getByTestId('panel')).toHaveCount(0);
  await page.getByRole('button',{name:'Show panel',exact:true}).click();
  await expect(page.locator('output')).toHaveText('sideChat');
  const add=page.getByRole('button',{name:'New tab',exact:true});
  await add.click();
  await expect(page.getByRole('menuitem',{name:'Handoff',exact:true})).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(add).toBeFocused();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await add.click();
  await page.evaluate(() => {
    (window as any).panelEvents = [];
    for (const type of ['mousedown', 'focusout', 'click']) document.addEventListener(type, event => {
      (window as any).panelEvents.push({ type, target: (event.target as HTMLElement).textContent, related: ((event as FocusEvent).relatedTarget as HTMLElement)?.outerHTML ?? null });
    }, true);
  });
  await page.getByRole('menuitem',{name:'Comments',exact:true}).click();
  expect(await page.evaluate(() => (window as any).panelEvents.filter((event: {type:string;target:string}) => event.type === 'click' && event.target === 'Comments').length)).toBe(1);
  await expect(page.getByRole('tab')).toHaveCount(1);
  await expect(page.locator('output')).toHaveText('annotations');
  await page.getByRole('button',{name:'Close tab',exact:true}).click();
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect(page.locator('[data-panel-launcher-item="comments"]')).toBeVisible();
});

test('panel menu remains operable during same-file refresh but closes on target change', async ({ page }) => {
  test.setTimeout(30000);
  await local(page,'panel');
  const file={kind:'file',runId:'run-one',file:{name:'one.md',content:'before',language:'markdown'}};
  await page.evaluate(value=>(window as any).panel.openDetail(value),file);
  await page.getByRole('button',{name:'New tab',exact:true}).click();
  await page.evaluate(value=>(window as any).panel.updateDetail({...value,file:{...value.file,content:'after'}}),file);
  await expect(page.locator('output')).toHaveAttribute('data-file-content','after');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.getByRole('menuitem',{name:'Comments',exact:true}).click();
  await expect(page.locator('output')).toHaveText('annotations');
  await page.getByRole('button',{name:'New tab',exact:true}).click();
  await page.evaluate(value=>(window as any).panel.openDetail(value),file);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.getByRole('button',{name:'New tab',exact:true}).click();
  await page.evaluate(value=>(window as any).panel.openDetail({...value,file:{...value.file,name:'two.md'}}),file);
  await expect(page.getByRole('tab')).toHaveAttribute('title','two.md');
  await expect(page.getByRole('menu')).toHaveCount(0);
});

test('panel menu keyboard skips unavailable actions and restores trigger focus', async ({ page }) => {
  test.setTimeout(30000);
  await local(page,'panel');
  const add=page.getByRole('button',{name:'New tab',exact:true});
  const menu=page.getByRole('menu');
  await add.focus();await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem',{name:'Side chat',exact:true})).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem',{name:'Comments',exact:true})).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem',{name:'Side chat',exact:true})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(add).toBeFocused();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await add.click();
  await page.getByRole('button',{name:'Show panel',exact:true}).focus();
  await expect(page.getByRole('menu')).toHaveCount(0);
});

for (const reduced of [true, false]) {
  for (const scale of [1, 2]) {
    test(`home brand works offline across focus, motion, theme and resize DPR ${scale} reduced ${reduced}`, async ({browser}, info) => {
      const context = await browser.newContext({reducedMotion: reduced ? 'reduce' : 'no-preference', deviceScaleFactor: scale});
      const page = await context.newPage();
      const binaries: string[] = [];
      page.on('request', request => {
        if (/[.](?:riv|wasm)(?:[?#]|$)|@rive-app/u.test(request.url())) binaries.push(request.url());
      });
      await local(page, 'mascot');
      const control = page.getByRole('button', { name: '云宝', exact: true });
      const svg = control.locator('svg');
      await expect(svg).toBeVisible();
      await expect(control).toHaveAttribute('data-pose', 'smile');
      await control.click();
      await expect(control).toHaveAttribute('data-pose', 'tilt');
      if (reduced) expect(await control.locator('.yunbao-home-peek__entrance').evaluate(el => el.getAnimations().length)).toBe(0);
      await page.setViewportSize({width: 438, height: 720});
      await page.evaluate(() => {document.documentElement.dataset.colorScheme = 'dark';});
      await control.press('Enter');
      await expect(control).toHaveAttribute('data-pose', 'shy');
      await control.press('Space');
      await expect(control).toHaveAttribute('data-pose', 'look');
      await expect(svg).toBeVisible();
      await expect(page.locator('canvas')).toHaveCount(0);
      expect(binaries).toEqual([]);
      await control.screenshot({path: info.outputPath('brand.png')});
      await page.evaluate(() => (window as any).unmountFixture());
      await expect(control).toHaveCount(0);
      await context.close();
    });
  }
}

for (const firstKind of ['tool', 'thinking'] as const) {
  test(`activity single ${firstKind} upgrades to the published group shell without duplicate content`, async ({ browser }) => {
    const context = await browser.newContext({ reducedMotion:'reduce' });
    const ref = await context.newPage(), main = await context.newPage();
    await official(ref, 'sequence'); await local(main, 'activity');
    for (const page of [ref, main]) {
      const first = {id:'one',kind:firstKind,status:'running',text:'Real reasoning'};
      await page.evaluate(item => (window as any).setActivity([item]), first);
      await expect(page.locator('.activity-run')).toHaveCount(0);
      const selector = firstKind==='thinking'?'.think-head':'.tl-car';
      await page.locator(selector).click();
      await expect(page.locator(selector)).toHaveAttribute('aria-expanded','true');
      await page.evaluate(selector => { (window as any).singleNode=document.querySelector(selector); }, selector);
      await page.evaluate(item => (window as any).setActivity([{...item,text:'Real reasoning continued'}]), first);
      await expect(page.locator(selector)).toHaveAttribute('aria-expanded','true');
      expect(await page.evaluate(selector => document.querySelector(selector) === (window as any).singleNode, selector)).toBe(true);
      await page.evaluate(item => (window as any).setActivity([{...item,status:'completed',text:'Real reasoning continued'},{id:'two',status:'running'}]), first);
      await expect(page.locator('.activity-run')).toHaveCount(1);
      await expect(page.locator('.ar-head')).toHaveAttribute('aria-expanded','true');
      // The published parent replaces a singleton with a group, intentionally
      // creating a fresh disclosure. Do not invent a second state cache to hide it.
      await expect(page.locator(selector).first()).toHaveAttribute('aria-expanded','false');
      await expect(page.locator('.tool-line')).toHaveCount(firstKind==='tool'?2:1);
      await expect(page.locator('.think')).toHaveCount(firstKind==='thinking'?1:0);
    }
    await context.close();
  });
}

test('short Chinese streamed paragraphs stay visible like the published Markdown', async ({context}) => {
  const reference=await context.newPage(),main=await context.newPage();
  await official(reference,'markdown');await local(main,'markdown');
  for (const count of [1,8,9,12]) {
    for (const page of [reference,main]) {
      await page.evaluate(text=>(window as any).setMarkdown(text,true),'继续处理。\n\n'.repeat(count));
      await expect(page.locator('#sample p').filter({hasText:'继续处理。'})).toHaveCount(count,{timeout:2000});
      await expect(page.locator('#sample')).not.toContainText('已自动移除乱码');
    }
  }
  for (const page of [reference,main]) {
    await page.evaluate(text=>(window as any).setMarkdown(text,false),'继续处理。\n\n'.repeat(12));
    await expect(page.locator('#sample p').filter({hasText:'继续处理。'})).toHaveCount(12);
  }
});

test('running feed releases follow on small upward wheel and stays readable as content grows', async ({ page }, info) => {
  test.setTimeout(30_000);
  const state = {
    run_id: 'scrolling-run', status: 'running', workflow_id: '', active_node_id: '',
    current_instruction: '', active_agent: '云宝助手', terminal_logs: [], changed_files: [],
    messages: [{id:'history',agent:'云宝助手',text:Array.from({length:30},(_,i)=>`历史段落 ${i}：保持阅读位置。`).join('\n\n')},
      {id:'question',agent:'云宝助手',text:'',questionCard:{question:'继续执行？',status:'answered',
        options:[{id:'yes',label:'继续'}],answers:{q_1:{kind:'single',optionId:'yes'}}}}],
    agent_todos: [{id:'one',content:'检查滚动',status:'pending'}],
    assistant_stream: {turn_id:'live-turn',last_seq:1,blocks:[{block_id:'live-answer',seq:0,kind:'answer',text:'继续处理。',sealed:false}]},
  };
  await page.addInitScript(value => { (window as any).initialRunnerState=value; }, state);
  await local(page, 'runner-feed', 'light', 'zh');
  await page.evaluate(value => (window as any).setRunnerState(value), state);
  const scroll = page.locator('.g2-chat-feed-scroll');
  await expect(page.getByTestId('working-indicator')).toHaveCount(1);
  await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,200)));
  expect(await scroll.evaluate(el=>el.scrollTop), 'first open of existing history starts at its restored position').toBe(0);
  await scroll.hover({position:{x:200,y:100}});
  await scroll.evaluate(el=>{
    (window as any).scrollTrace=[];
    const record=(event:Event)=>{
      (window as any).scrollTrace.push({type:event.type,at:performance.now(),top:el.scrollTop,
        remaining:el.scrollHeight-el.clientHeight-el.scrollTop,class:el.className,target:(event.target as HTMLElement).className});
    };
    el.addEventListener('wheel',record,{capture:true});el.addEventListener('scroll',record);
  });
  await page.mouse.wheel(0,10000);
  await expect.poll(()=>scroll.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop)).toBeLessThanOrEqual(1);
  await info.attach('initial-scroll-events',{body:JSON.stringify(await page.evaluate(()=>(window as any).scrollTrace)),contentType:'application/json'});
  await expect(scroll).toHaveClass(/is-following/);
  const bottom = await scroll.evaluate(el=>el.scrollTop);
  // An incoming snapshot may be delivered between wheel intent and the first
  // scroll event. Keep that update in the real React/decoder/projection chain.
  await scroll.evaluate((el,state)=>{
    el.addEventListener('wheel',()=>{
      (window as any).setRunnerState({...state,assistant_stream:{...state.assistant_stream,last_seq:2,
        blocks:[{...state.assistant_stream.blocks[0],text:'继续处理。新'}]}});
    },{once:true});
  },state);
  await page.mouse.wheel(0,-24);
  await expect.poll(()=>scroll.evaluate(el=>el.scrollTop),{timeout:2000}).toBeLessThan(bottom-10);
  await expect(scroll).not.toHaveClass(/is-following/,{timeout:2000});
  const readingTop = await scroll.evaluate(el=>el.scrollTop);
  const working = await page.getByTestId('working-indicator').elementHandle();
  const answer = await page.locator('[data-ordered-block="live-answer"]').elementHandle();
  await page.evaluate(()=>{(window as any).scrollTrace=[];});
  // Let the input window expire, then exercise both the semantic update and
  // the frame ResizeObserver. Neither may restart a near-bottom pin.
  await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,240)));
  for (let index=3;index<=6;index++) {
    await page.evaluate(value=>(window as any).setRunnerState(value), {...state,
      assistant_stream:{...state.assistant_stream,last_seq:index,blocks:[{...state.assistant_stream.blocks[0],text:'继续处理。新段落验证消息流在阅读历史时不抢占位置。\n\n'.repeat(index-2)}]}});
    await expect(page.getByTestId('ordered-message-text').last()).toContainText('继续处理。');
    await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,200)));
    expect(Math.abs(await scroll.evaluate(el=>el.scrollTop)-readingTop)).toBeLessThanOrEqual(1);
    await expect(scroll).not.toHaveClass(/is-following/);
    await expect(page.getByTestId('working-indicator')).toHaveCount(1);
    expect(await working!.evaluate(el=>el.isConnected)).toBe(true);
    expect(await answer!.evaluate(el=>el.isConnected)).toBe(true);
  }
  await page.screenshot({path:info.outputPath('running-history-scroll.png')});
  // A viewport reflow can expose the bottom sentinel without any user scroll.
  // Visibility alone must not turn reading into follow mode.
  await page.evaluate(()=>{
    const host = document.querySelector('#sample > div') as HTMLElement;
    host.style.height = '240px';
  });
  await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,80)));
  await expect(scroll).not.toHaveClass(/is-following/);
  await scroll.evaluate(el=>{
    const host = document.querySelector('#sample > div') as HTMLElement;
    host.style.height = `${host.getBoundingClientRect().height + el.scrollHeight - el.clientHeight - el.scrollTop - 60}px`;
  });
  await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,200)));
  await expect(scroll).not.toHaveClass(/is-following/,{timeout:1000});
  expect(Math.abs(await scroll.evaluate(el=>el.scrollTop)-readingTop)).toBeLessThanOrEqual(1);
  const trace = await page.evaluate(()=>(window as any).scrollTrace as Array<{type:string;top:number}>);
  await info.attach('history-scroll-events',{body:JSON.stringify(trace),contentType:'application/json'});
  for (const event of trace.filter(event=>event.type==='scroll')) {
    expect(Math.abs(event.top-readingTop)).toBeLessThanOrEqual(1);
  }
  // Returning downward to latest is an explicit way to resume following.
  await page.mouse.wheel(0,10000);
  await expect.poll(()=>scroll.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop)).toBeLessThanOrEqual(1);
  await expect(scroll).toHaveClass(/is-following/);
});

for (const sample of [
  {name:'Bash',selector:'.g2-tool-output-content',step:{tool:'run_terminal_cmd',kind:'execute',
    arguments:{command:'fixture output'},detail:'{}\n\n── result ──\n'+Array.from({length:80},(_,i)=>`Output line ${i}`).join('\n')}},
  // Published ToolPanel owns scrolling; the list is its content, not another
  // viewport. Exercise wheel/follow behavior at the actual overflow element.
  {name:'Grep',selector:'[data-testid="grep-tool-body"] .g2-tool-panel-body',step:{tool:'Grep',kind:'search',arguments:{pattern:'owner',path:'src'},
    detail:'{}\n\n── result ──\n'+Array.from({length:80},(_,i)=>`src/App.tsx:${i+1}:owner`).join('\n')}},
  {name:'Glob',selector:'[data-testid="glob-tool-body"] .g2-tool-panel-body',step:{tool:'Glob',kind:'list',arguments:{pattern:'*.md',path:'.'},
    detail:'{}\n\n── result ──\n'+Array.from({length:80},(_,i)=>`result-${i}.md`).join('\n')}},
  {name:'Todo',selector:'.g2-tool-todo-list',step:{tool:'todo_write',kind:'other',arguments:{
    todos:Array.from({length:80},(_,i)=>({id:`todo-${i}`,content:`检查步骤 ${i}`,status:'pending'}))}}},
]) {
test(`nested tool output scrolling never changes the main conversation follow intent (${sample.name})`, async ({ page }, info) => {
  const state = {
    run_id:'nested-scroll-run',status:'running',workflow_id:'',active_node_id:'',
    current_instruction:'',active_agent:'云宝助手',terminal_logs:[],changed_files:[],
    messages:[{id:'history',agent:'云宝助手',text:'历史内容保持可回看。\n\n'.repeat(30)}],
    pending_tool_steps:[{id:'command',title:sample.name,status:'completed',...sample.step}],
    assistant_stream:{turn_id:'live-turn',last_seq:2,blocks:[
      {block_id:'tool-block',seq:0,kind:'tool',tool_step_id:'command',sealed:true,lifecycle:'sealed'},
      {block_id:'live-answer',seq:1,kind:'answer',text:'继续处理。',sealed:false}]},
  };
  await page.addInitScript(value=>{(window as any).initialRunnerState=value;},state);
  await local(page,'runner-feed','light','zh');
  await page.locator('.tl-car').click();
  const scroll=page.locator('.g2-chat-feed-scroll');
  const output=page.locator(sample.selector);
  const hoverOutput=async()=>{
    const target=(await output.boundingBox())!,pane=(await scroll.boundingBox())!;
    const top=Math.max(target.y,pane.y),bottom=Math.min(target.y+target.height,pane.y+pane.height);
    expect(bottom-top).toBeGreaterThan(0);
    // Locator.hover scrolls a partially clipped element into view. A real user
    // can point at its visible part without writing the outer scroll position.
    await page.mouse.move(target.x+target.width/2,(top+bottom)/2);
  };
  await expect(output).toBeVisible();
  expect(await output.evaluate(el=>el.scrollHeight-el.clientHeight)).toBeGreaterThan(40);
  // Finish the real disclosure's layout transition before positioning the
  // reading viewport; this test exercises nested wheel ownership, not opening.
  await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,500)));
  await scroll.hover({position:{x:4,y:20}});
  await page.mouse.wheel(0,10000);
  await expect.poll(()=>scroll.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop)).toBeLessThanOrEqual(1);
  await expect(scroll).toHaveClass(/is-following/);
  const bottom=await scroll.evaluate(el=>el.scrollTop);
  await page.mouse.wheel(0,-24);
  await expect.poll(async()=>Math.abs(await scroll.evaluate(el=>el.scrollTop)-(bottom-24))).toBeLessThanOrEqual(1);
  await expect(scroll).not.toHaveClass(/is-following/);
  const readingTop=await scroll.evaluate(el=>el.scrollTop);
  await scroll.evaluate(el=>{
    (window as any).nestedScrollTrace=[];
    const record=(event:Event)=>(window as any).nestedScrollTrace.push({type:event.type,at:performance.now(),top:el.scrollTop,
      target:(event.target as HTMLElement).className,class:el.className});
    el.addEventListener('scroll',record,true);el.addEventListener('wheel',record,true);
  });
  await hoverOutput();
  expect(Math.abs(await scroll.evaluate(el=>el.scrollTop)-readingTop), 'hover must not move the reading viewport').toBeLessThanOrEqual(1);
  await page.mouse.wheel(0,80);
  await expect.poll(()=>output.evaluate(el=>el.scrollTop)).toBeGreaterThan(40);
  await expect(scroll).not.toHaveClass(/is-following/,{timeout:1000});
  expect(Math.abs(await scroll.evaluate(el=>el.scrollTop)-readingTop)).toBeLessThanOrEqual(1);
  await page.evaluate(value=>(window as any).setRunnerState(value),{...state,
    assistant_stream:{...state.assistant_stream,last_seq:3,blocks:[state.assistant_stream.blocks[0],
      {...state.assistant_stream.blocks[1],text:'继续处理。新段落。\n\n'.repeat(4)}]}});
  await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,300)));
  const trace=await page.evaluate(()=>(window as any).nestedScrollTrace as Array<{type:string;top:number}>);
  await info.attach('nested-scroll-trace',{body:JSON.stringify(trace),contentType:'application/json'});
  for (const event of trace.filter(event=>event.type==='scroll')) {
    expect(Math.abs(event.top-readingTop)).toBeLessThanOrEqual(1);
  }
  expect(Math.abs(await scroll.evaluate(el=>el.scrollTop)-readingTop)).toBeLessThanOrEqual(1);
  await expect(scroll).not.toHaveClass(/is-following/);
  // Scrolling a nested output upward must likewise leave main follow intact.
  await scroll.hover({position:{x:4,y:20}});
  await page.mouse.wheel(0,10000);
  await expect(scroll).toHaveClass(/is-following/);
  await hoverOutput();
  await page.mouse.wheel(0,-40);
  await expect.poll(()=>output.evaluate(el=>el.scrollTop)).toBeLessThan(60);
  await expect(scroll).toHaveClass(/is-following/,{timeout:1000});
});
}

for (const input of ['wheel','keyboard','no input'] as const) test(`history hydration respects ${input} before its queued restore frame`, async ({page})=>{
  await local(page,'runner-feed','light','zh');
  await page.clock.install({time:new Date('2026-09-07T00:00:00Z')});
  await page.clock.pauseAt(new Date('2026-09-07T00:00:01Z'));
  const state={run_id:'hydration-input',status:'idle',workflow_id:'',active_node_id:'',
    current_instruction:'',active_agent:'云宝助手',terminal_logs:[],changed_files:[],
    messages:[{id:'hydration-history',agent:'Assistant',text:'保持历史阅读位置。\n\n'.repeat(80)}]};
  await page.evaluate(state=>(window as any).setRunnerState(state),state);
  const scroll=page.locator('.g2-chat-feed-scroll');
  await expect(page.locator('[data-message-anchor="hydration-history"]')).toHaveCount(1);
  if(input==='wheel'){
    const box=(await scroll.boundingBox())!;
    await page.mouse.move(box.x+4,box.y+30);
    await page.mouse.wheel(0,250);
    await expect.poll(()=>scroll.evaluate(element=>element.scrollTop)).toBe(250);
  }else if(input==='keyboard'){
    await page.locator('[data-message-anchor="hydration-history"]').getByRole('button',{name:'复制',exact:true}).first().focus();
    await page.keyboard.press('PageUp');
    await expect.poll(()=>scroll.evaluate(element=>element.scrollTop)).toBeGreaterThan(250);
  }else{
    // A layout/programmatic displacement without user input still restores.
    await scroll.evaluate(element=>{element.scrollTop=250});
  }
  await page.clock.runFor(32);
  if(input==='keyboard')expect(await scroll.evaluate(element=>element.scrollTop)).toBeGreaterThan(0);
  else expect(await scroll.evaluate(element=>element.scrollTop)).toBe(input==='wheel'?250:0);
  await page.evaluate(state=>(window as any).setRunnerState(state),{
    ...state,messages:[{...state.messages[0],text:state.messages[0].text+'\n\n后续权威内容'}],
  });
  await page.clock.runFor(64);
  await expect(page.getByText('后续权威内容',{exact:true})).toHaveCount(1);
  if(input==='keyboard')expect(await scroll.evaluate(element=>element.scrollTop)).toBeGreaterThan(0);
  else expect(await scroll.evaluate(element=>element.scrollTop)).toBe(input==='wheel'?250:0);
});

test('returning to a session preserves near-bottom history reading rather than restarting follow', async ({ page }) => {
  const state={
    run_id:'restore-follow-run',status:'running',workflow_id:'',active_node_id:'',
    current_instruction:'',active_agent:'云宝助手',terminal_logs:[],changed_files:[],
    messages:[{id:'history',agent:'云宝助手',text:'历史内容保持可回看。\n\n'.repeat(30)}],
    assistant_stream:{turn_id:'live-turn',last_seq:1,blocks:[
      {block_id:'live-answer',seq:0,kind:'answer',text:'继续处理。',sealed:false}]},
  };
  await page.addInitScript(value=>{(window as any).initialRunnerState=value;},state);
  await local(page,'runner-feed','light','zh');
  const scroll=page.locator('.g2-chat-feed-scroll');
  await scroll.hover({position:{x:4,y:20}});
  await page.mouse.wheel(0,10000);
  await expect.poll(()=>scroll.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop)).toBeLessThanOrEqual(1);
  const bottom=await scroll.evaluate(el=>el.scrollTop);
  await page.mouse.wheel(0,-24);
  await expect.poll(async()=>Math.abs(await scroll.evaluate(el=>el.scrollTop)-(bottom-24))).toBeLessThanOrEqual(1);
  await expect(scroll).not.toHaveClass(/is-following/);
  const readingTop=await scroll.evaluate(el=>el.scrollTop);
  await page.evaluate(value=>(window as any).setRunnerState(value),{...state,run_id:'other-run',status:'idle',
    messages:[{id:'other-message',agent:'云宝助手',text:'另一会话'}],assistant_stream:null});
  await expect(page.getByTestId('ordered-message-text')).toContainText('另一会话');
  await page.evaluate(value=>(window as any).setRunnerState(value),state);
  await expect.poll(async()=>Math.abs(await scroll.evaluate(el=>el.scrollTop)-readingTop)).toBeLessThanOrEqual(1);
  await expect(scroll).not.toHaveClass(/is-following/,{timeout:1000});
  // After hydration, a fresh real snapshot must not reclassify that restored
  // near-bottom geometry as permission to follow.
  await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,1300)));
  await page.evaluate(value=>(window as any).setRunnerState(value),{...state,
    assistant_stream:{...state.assistant_stream,last_seq:2,blocks:[
      {...state.assistant_stream.blocks[0],text:'继续处理。新段落。\n\n'.repeat(4)}]}});
  await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,300)));
  expect(Math.abs(await scroll.evaluate(el=>el.scrollTop)-readingTop)).toBeLessThanOrEqual(1);
  await expect(scroll).not.toHaveClass(/is-following/);
});


test('explicit goal continuation keeps historical plans separate and uses the original action', async ({ page }, info) => {
  const state = {
    run_id: 'goal-boundary', status: 'running', workflow_id: '', active_node_id: '',
    current_instruction: '', active_agent: '云宝助手', terminal_logs: [], changed_files: [],
    messages: [
      { id: 'old-plan', agent: 'Agent', text: '旧目标历史证据', planCard: {
        title: '旧目标计划', steps: ['旧任务步骤'], status: 'approved', kind: 'plan_review',
      } },
      { id: 'new-goal', agent: 'User', text: '本轮只核验新目标' },
    ],
    agent_goal: { title: '核验新目标', progress: 10, done: false, startMessageId: 'new-goal' },
    agent_todos: [], awaiting_continue: false, pending_chat_queue: [],
  };
  await page.addInitScript(value => {
    (window as any).initialRunnerState = value;
    (window as any).recordContinueTest = true;
    (window as any).recordContinueCalls = [];
  }, state);
  await local(page, 'runner-feed', 'light', 'zh');
  const history = page.locator('.g2-chat-feed-scroll');
  await expect(history).toContainText('旧目标计划');
  await expect(page.getByTestId('dock-work-tab-plan')).toHaveCount(0);
  await expect(page.getByTestId('dock-work-tab-todos')).toHaveCount(0);
  await expect(page.getByTestId('chat-continue')).toHaveCount(0);
  const idle = { ...state, status: 'idle' };
  await page.evaluate(value => (window as any).setRunnerState(value), idle);
  const resume = page.getByTestId('chat-continue');
  await expect(resume).toBeVisible();
  await expect(page.getByTestId('working-indicator')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).recordContinueCalls)).toEqual([]);
  await resume.click();
  expect(await page.evaluate(() => (window as any).recordContinueCalls)).toEqual(['goal-boundary']);
  await page.evaluate(value => (window as any).setRunnerState(value), {
    ...idle, pending_chat_queue: [{ text: '已经排队的下一步', client_message_id: 'queued' }],
  });
  await expect(resume).toHaveCount(0);
  await page.evaluate(value => (window as any).setRunnerState(value), {
    ...idle, agent_goal: { ...idle.agent_goal, done: true, progress: 100 },
  });
  await expect(resume).toHaveCount(0);
  await page.evaluate(value => (window as any).setRunnerState(value), idle);
  await expect(resume).toBeVisible();
  await expect(history).toContainText('旧目标计划');
  expect(await page.evaluate(() => (window as any).recordContinueCalls)).toEqual(['goal-boundary']);
  await page.screenshot({ path: info.outputPath('goal-history-and-continue.png') });
});

test('plan approval stays separate from real Todo progress in Dock and history', async ({ page }, info) => {
  await local(page, 'runner-feed', 'light', 'zh');
  const state = {
    run_id: 'plan-review-run', status: 'running', workflow_id: '', active_node_id: '',
    current_instruction: '', active_agent: '云宝助手', terminal_logs: [], changed_files: [],
    messages: [{
      id: 'plan-message', agent: '云宝助手', text: '',
      planCard: {title: '改进执行流程', summary: '保留云宝执行事实',
        steps: ['重写 workflow.md\n保留引用', '验证改进落地'], status: 'approved', kind: 'plan_review'},
    }],
    agent_todos: [{id:'one',content:'重写 workflow.md',status:'pending'},
      {id:'two',content:'验证改进落地',status:'pending'}],
  };
  await page.evaluate(value => (window as any).setRunnerState(value), state);
  await page.locator('[aria-controls="dock-work-panel-plan"]').click();
  const panel = page.getByTestId('plan-panel');
  await expect(panel).toContainText('计划已批准');
  await expect(panel).toContainText('2 步');
  await expect(panel.locator('.g2-plan-step-index')).toHaveText(['1.', '2.']);
  await expect(panel.locator('[data-g2-icon-name="circle-check"]')).toHaveCount(0);
  await expect(page.locator('[aria-controls="dock-work-panel-todos"]')).toContainText('0/2');
  await page.evaluate(value => (window as any).setRunnerState(value), {...state,status:'idle'});
  await expect(page.getByTestId('dock-work-panel-plan')).toHaveCount(0);
  await expect(panel).toHaveCount(1);
  await expect(panel).toContainText('计划已批准');
  await expect(panel.locator('.g2-plan-step-copy').first()).toHaveText('重写 workflow.md\n保留引用');
  await expect(page.locator('[aria-controls="dock-work-panel-todos"]')).toContainText('0/2');
  await page.screenshot({path:info.outputPath('plan-review-not-todo.png')});
});

test('real Runner frames retain reasoning and partial answer through completion failure and stop', async ({ browser }, info) => {
  test.setTimeout(45_000);
  const cases = JSON.parse(execFileSync(
    resolve(process.cwd(), '../services/orchestrator/.venv/bin/python'),
    [resolve(process.cwd(), 'fixtures/runner-lifecycle.py')], {encoding:'utf8'},
  ));
  const context = await browser.newContext();
  for (const sample of cases) {
    const page = await context.newPage();
    page.setDefaultTimeout(6_000);
    await local(page, 'runner-feed');
    let working: Awaited<ReturnType<Page['$']>>;
    for (const frame of sample.frames) {
      await page.evaluate(value => (window as any).setRunnerState(value), frame);
      await expect(page.getByTestId('working-indicator')).toHaveCount(1);
      await expect(page.getByTestId('working-indicator')).toContainText(
        frame.chat_delivery_phase === 'settling' ? '正在同步结果' : '工作中',
      );
      const consumed = frame.messages.some((message: any) => message.id === 'followup');
      await expect(page.locator('[data-message-anchor="followup"]')).toHaveCount(consumed ? 1 : 0);
      const submitted=frame.pending_chat_queue.filter((item:any)=>item.steer||item.submitted_at);
      const queued=frame.pending_chat_queue.filter((item:any)=>!item.steer&&!item.submitted_at);
      await expect(page.locator('.g2-queue-turn')).toHaveCount(queued.length);
      await expect(page.locator('[data-submitted-prompt="followup"]')).toHaveCount(submitted.length);
      if (consumed) {
        await expect(page.locator('[data-message-anchor="followup"]')).toContainText('补充原要求');
        await expect(page.locator('[data-steer-receipt]')).toHaveCount(1);
        await expect(page.locator('[data-steer-receipt]')).toContainText('已接收');
      } else if (submitted.length) {
        await expect(page.locator('[data-submitted-prompt="followup"]')).toContainText('补充原要求');
        await expect(page.locator('[data-submitted-prompt="followup"]')).toContainText('已提交');
      } else if (queued.length) {
        await expect(page.locator('.g2-queue-turn')).toContainText('补充原要求');
      }
      if (!working) working = await page.getByTestId('working-indicator').elementHandle();
      expect(await working!.evaluate(element => element === document.querySelector('[data-testid="working-indicator"]'))).toBe(true);
    }
    const answer = page.getByTestId('ordered-message-text').filter({hasText:'真实部分回答'});
    await expect(answer).toHaveCount(1);
    const answerNode = await answer.elementHandle();
    await page.evaluate(value => (window as any).setRunnerState(value), sample.final);
    expect(sample.final.chat_delivery_phase).toBeNull();
    expect(sample.final.pending_chat_queue).toHaveLength(0);
    expect(sample.final.messages.filter((message: any) => message.id === 'followup')).toHaveLength(1);
    await expect(page.locator('[data-steer-receipt]')).toContainText('已接收');
    await expect(page.getByTestId('working-indicator')).toHaveCount(0);
    await expect(answer).toHaveCount(1);
    await expect(page.getByText('真实部分回答', {exact:true})).toHaveCount(1);
    if (sample.ending === 'failed') await expect(page.getByRole('alert')).toContainText('provider disconnected');
    const identity = await answerNode!.evaluate(element => ({
      connected: element.isConnected,
      previous: element.outerHTML,
      current: document.querySelector('[data-testid="ordered-message-text"]')?.outerHTML,
      rows: [...document.querySelectorAll('[data-turn-id]')].map(node => node.getAttribute('data-turn-id')),
    }));
    await info.attach(`runner-${sample.ending}-identity`, {body:JSON.stringify(identity),contentType:'application/json'});
    expect(identity.connected, sample.ending).toBe(true);
    // The real consumption boundary keeps pre-steer reasoning in its own
    // segment, before the user supplement. Open both original work groups.
    await expect(page.locator('.tf-head')).toHaveCount(2);
    for (const header of await page.locator('.tf-head').all()) await header.click();
    await expect(page.locator('.ar-head')).toHaveCount(0); // Each segment has one work item.
    await page.locator('.think-head').click();
    await expect(page.locator('.think-text')).toContainText('真实思考内容');
    await expect(page.locator('[data-tool-renderer="read"]')).toHaveCount(1);
    await page.screenshot({path:info.outputPath(`runner-${sample.ending}.png`)});
    await page.close();
  }
  await context.close();
});

for (const [width, theme] of [[438, 'light'], [900, 'dark']] as const) test(`ordinary tool status and inline counts match 2.4.0 ${width}`, async ({ context }, info) => {
  const reference = await context.newPage(), main = await context.newPage();
  for (const page of [reference, main]) await page.setViewportSize({width, height:720});
  await official(reference, 'activity', theme, 'zh');
  await local(main, 'activity', theme, 'zh');
  const activity = [
    {id:'first', kind:'thinking', text:'第一段真实思考', status:'completed'},
    {id:'read', kind:'tool', tool:'Read', status:'completed', arguments:{file_path:'src/evidence.md'}, detail:'{}\n── result ──\nresult'},
    {id:'grep', kind:'tool', tool:'Grep', status:'completed', arguments:{pattern:'evidence',path:'src'}, detail:'{}\n── result ──\nresult'},
    {id:'next', kind:'thinking', text:'第二段真实思考', status:'running'},
  ];
  for (const page of [reference, main]) {
    await page.evaluate(value => (window as any).setActivity(value), activity);
    await expect(page.locator('.think-head')).toHaveCount(2);
    await expect(page.locator('.tool-line')).toHaveCount(2);
    await expect(page.locator('.tool-line .tl-status')).toHaveCount(0);
  }
  const appearance = (page: Page) => page.locator('.tool-line').evaluateAll(elements => elements.map(element => {
    const lead = element.querySelector('.tl-lead')!;
    const count = [...lead.querySelectorAll('.tl-faint')].at(-1)!;
    const style = getComputedStyle(count);
    return {text:lead.textContent, count:count.textContent,
      beforeArrow:Boolean(count.compareDocumentPosition(lead.querySelector('.tl-car')!) & Node.DOCUMENT_POSITION_FOLLOWING),
      style:Object.fromEntries(['fontFamily','fontSize','fontWeight','lineHeight','color'].map(key => [key, style[key as any]])),
      // Text slots are direct siblings; the upstream arrow's tooltip wrapper is not text.
      parts:[...lead.children].filter(child => child.matches('.tl-name,.tl-file,.tl-dim,.tl-faint,.tl-mono')).map(child => ({
        text:child.textContent, class:child.className,
        style:Object.fromEntries(['fontFamily','fontSize','fontWeight','lineHeight','color','padding','whiteSpace','textOverflow'].map(key => [key, getComputedStyle(child)[key as any]])),
      }))};
  }));
  expect(await appearance(main)).toEqual(await appearance(reference));
  await main.locator('.think-head').first().click();
  await expect(main.locator('.think-body.open')).toContainText('第一段真实思考');
  for (const status of ['running', 'failed']) {
    const updated = activity.map(item => item.id === 'read' ? {...item, status} : item);
    for (const page of [reference, main]) {
      await page.evaluate(value => (window as any).setActivity(value), updated);
      await expect(page.locator('.tool-line .tl-status')).toHaveCount(1);
      await expect(page.locator('.think-head')).toHaveCount(2);
    }
    await expect(main.locator('.think-body.open')).toContainText('第一段真实思考');
  }
  // Yunbao intentionally does not count a failed response as file contents;
  // the upstream fallback still counts its raw output lines.
  await expect(main.locator('[data-tool-id="read"] [data-testid="tool-stat-chip"]')).toHaveCount(0);
  await expect(main.locator('[data-tool-id="read"] .tl-status')).toHaveAttribute('aria-label', 'failed');
  await main.screenshot({path:info.outputPath(`tool-line-211-${width}.png`)});
});

for (const language of ['en', 'zh']) test(`activity summary matches published categories and states in ${language}`, async ({ browser }, info) => {
  const context = await browser.newContext();
  const ref = await context.newPage(), main = await context.newPage();
  for (const page of [ref, main]) await page.clock.setFixedTime(new Date('2026-09-06T00:00:00Z'));
  await official(ref, 'activity', 'light', language); await local(main, 'activity', 'light', language);
  const frames = [
    [{id:'ls',tool:'LS',toolKind:'list',arguments:{path:'.clutch/artifacts'},status:'completed'}, {id:'thinking',kind:'thinking',text:'Real reasoning',status:'running'}],
    [{id:'read',tool:'Read',arguments:{file_path:'README.md'},status:'completed'}, {id:'next',tool:'Read',arguments:{file_path:'next.md'},status:'running'}],
    [{id:'read',tool:'Read',status:'completed'}, {id:'next',tool:'Read',status:'failed'}, {id:'bash',tool:'Bash',toolKind:'execute',arguments:{command:'pwd'},status:'completed'}],
    [{id:'one',tool:'InspectExtension',toolKind:'other',status:'completed'}, {id:'two',tool:'InspectExtension',toolKind:'other',status:'running'}],
    ['Grep','Search','Glob','WebFetch','Edit','MultiEdit','Write'].map((tool,index)=>({id:String(index),tool,status:'completed'})),
  ];
  const fragments = (page: Page) => page.locator('.ar-sum').evaluate(element => ({title:element.getAttribute('title'), fragments:[...element.children].map(node=>({text:node.textContent,class:node.className}))}));
  for (const frame of frames) {
    for (const page of [ref, main]) await page.evaluate(value => (window as any).setActivity(value), frame);
    // Compare text and per-fragment tones, not a screenshot-only approximation.
    await expect.poll(() => main.locator('.ar-sum').textContent()).toBe(await ref.locator('.ar-sum').textContent());
    expect(await fragments(main)).toEqual(await fragments(ref));
  }
  for (const page of [ref, main]) await page.evaluate(() => Promise.all(document.getAnimations().filter(animation=>animation.effect?.getTiming().iterations!==Infinity).map(animation=>animation.finished)));
  for (const page of [ref, main]) await page.mouse.move(700,500);
  expect(await metrics(main, ['.ar-head', '.ar-sum'])).toEqual(await metrics(ref, ['.ar-head', '.ar-sum']));
  await main.screenshot({path:info.outputPath(`activity-summary-${language}.png`)});
  await context.close();
});

test('activity duration observes a live interval then stops without inventing historical time', async ({ browser }) => {
  test.setTimeout(20000);
  const context = await browser.newContext();
  const ref = await context.newPage(), main = await context.newPage();
  await official(ref, 'activity'); await local(main, 'activity');
  for (const page of [ref, main]) {
    await page.evaluate(() => (window as any).setActivity([{id:'one',status:'completed'},{id:'two',status:'completed'}]));
    await expect(page.locator('.ar-sum')).toHaveText('Read 2 files');
  }
  await Promise.all([ref, main].map(page => page.evaluate(() => (window as any).setActivity([{id:'one',status:'completed'},{id:'two',status:'running'}]))));
  await expect(main.locator('.ar-sr-only')).toHaveText('running');
  const toolLookups = await main.evaluate(() => (window as any).activityToolLookups);
  for (const page of [ref, main]) await expect(page.locator('.ar-sum')).toHaveText(/ · [1-9]\d*s$/, {timeout:4000});
  expect(await main.evaluate(() => (window as any).activityToolLookups)).toBe(toolLookups);
  for (const page of [ref, main]) {
    await page.evaluate(() => (window as any).setActivity([{id:'one',status:'completed'},{id:'two',status:'completed'}]));
    await expect(page.locator('.ar-sr-only')).toHaveText('done');
  }
  const sealed = await Promise.all([ref, main].map(page => page.locator('.ar-sum').textContent()));
  // Real wall-clock observation: a stopped interval must not keep incrementing.
  await main.waitForTimeout(1300);
  expect(await Promise.all([ref, main].map(page => page.locator('.ar-sum').textContent()))).toEqual(sealed);
  for (const page of [ref, main]) await page.evaluate(() => (window as any).unmountFixture());
  await context.close();
});

test('completed thinking gap preserves the owning process until the turn ends', async ({ page }) => {
  await local(page, 'activity');
  const activity = [
    { id: 'before', kind: 'thinking', text: '先核对问题。', status: 'completed' },
    { id: 'list', status: 'completed' },
    { id: 'after', kind: 'thinking', text: '根据目录继续核对。', status: 'running' },
  ];
  await page.evaluate(value => (window as any).setActivity(value), activity);
  await expect(page.locator('.turn-fold')).toHaveClass(/open streaming/);
  await page.evaluate(() => { (window as any).thinkingGapNode = document.querySelector('.tool-line'); });
  activity[2].status = 'completed';
  await page.evaluate(value => (window as any).setActivity(value), activity);
  await page.waitForTimeout(300);
  await expect(page.locator('.turn-fold')).toHaveClass(/open streaming/);
  expect(await page.evaluate(() => document.querySelector('.tool-line') === (window as any).thinkingGapNode)).toBe(true);
  await page.evaluate(value => (window as any).setActivity(value, '最终答复'), activity);
  await expect(page.getByTestId('ordered-message-text')).toHaveText('最终答复');
  expect(await page.evaluate(() => document.querySelector('.tool-line') === (window as any).thinkingGapNode)).toBe(true);
  await page.evaluate(value => (window as any).setActivity(value, '最终答复', 'awaiting_human'), activity);
  await expect(page.locator('.turn-fold')).not.toHaveClass(/streaming/);
  await expect(page.getByTestId('ordered-message-text')).toHaveText('最终答复');
});

test('completed tool pause retains the published outer fold and disclosure nodes', async ({ browser }) => {
  const context = await browser.newContext();
  const ref = await context.newPage(), main = await context.newPage();
  await official(ref, 'sequence'); await local(main, 'activity');
  for (const page of [ref, main]) {
    await page.evaluate(() => (window as any).setActivity([{id:'one',status:'running'}]));
    await page.locator('.tl-car').click();
    await expect(page.locator('.tl-car')).toHaveAttribute('aria-expanded','true');
    await page.evaluate(() => { (window as any).pauseNode=document.querySelector('.tool-line'); });
    await page.evaluate(() => (window as any).setActivity([{id:'one',status:'completed'}]));
    // Let the published 200 ms exit window pass: the gap is not a terminal turn.
    await page.waitForTimeout(300);
    await expect(page.locator('.turn-fold')).toHaveClass(/open streaming/);
    await expect(page.locator('.tl-car')).toHaveAttribute('aria-expanded','true');
    expect(await page.evaluate(() => document.querySelector('.tool-line') === (window as any).pauseNode)).toBe(true);
    await page.evaluate(() => (window as any).setActivity([{id:'one',status:'completed'}], 'Next answer'));
    expect(await page.evaluate(() => document.querySelector('.tool-line') === (window as any).pauseNode)).toBe(true);
  }
  await main.evaluate(() => (window as any).setActivity([{id:'one',status:'completed'}], '', 'awaiting_human'));
  await expect(main.locator('.tf-head')).toBeVisible();
  await expect(main.locator('.tool-line')).toHaveCount(0);
  await main.locator('.tf-head').click();
  await expect(main.locator('.tool-line')).toBeVisible();
  await context.close();
});

for (const terminal of ['completed', 'failed'] as const) {
  test(`activity settles as ${terminal} while the answer continues streaming`, async ({ browser }, info) => {
    // Compare high-DPI surface geometry; low-DPI contrast has its own token tests.
    const context = await browser.newContext({ reducedMotion:'reduce', deviceScaleFactor: 2 });
    const ref = await context.newPage(), main = await context.newPage();
    await official(ref, 'activity'); await local(main, 'activity');
    const running = [{id:'one',status:'completed'},{id:'two',status:'running'}];
    for (const page of [ref, main]) {
      await page.evaluate(value => (window as any).setActivity(value), running);
      await expect(page.locator('.ar-sr-only')).toHaveText('running');
      await expect(page.locator('.ar-head')).toHaveAttribute('aria-expanded','true');
      await page.evaluate(() => { (window as any).activityNode=document.querySelector('.activity-run'); });
    }
    const ended = [{id:'one',status:'completed'},{id:'two',status:terminal}];
    for (const page of [ref, main]) {
      await page.evaluate(value => (window as any).setActivity(value, 'Answer is streaming'), ended);
      await expect(page.locator('.ar-sr-only')).toHaveText(terminal==='completed'?'done':'error');
      await expect(page.locator('.ar-head')).toHaveAttribute('aria-expanded','false');
      expect(await page.evaluate(() => document.querySelector('.activity-run') === (window as any).activityNode)).toBe(true);
      // Explicitly reopening a settled group is a user choice, not a live flag.
      await page.locator('.ar-head').click();
      await page.evaluate(value => (window as any).setActivity(value, 'Answer is streaming more'), ended);
      await expect(page.locator('.ar-head')).toHaveAttribute('aria-expanded','true');
    }
    await expect(main.getByTestId('ordered-message-text')).toHaveText('Answer is streaming more');
    const selectors = ['.ar-head', '.ar-sum', '.ar-car'];
    for (const page of [ref, main]) await page.mouse.move(700,500);
    expect(await metrics(main, selectors)).toEqual(await metrics(ref, selectors));
    expect(await iconSlots(main, '.ar-car')).toEqual(await iconSlots(ref, '.ar-car'));
    await main.screenshot({path:info.outputPath(`activity-${terminal}.png`)});
    await context.close();
  });
}

test('growing activity retains group, tool nodes and user disclosure across result updates', async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion:'reduce' });
  const ref = await context.newPage(), main = await context.newPage();
  await official(ref, 'activity'); await local(main, 'activity');
  for (const page of [ref, main]) {
    await page.evaluate(() => (window as any).setActivity([{id:'one',status:'completed'},{id:'two',status:'running'}]));
    await page.locator('.tl-car').first().click();
    await expect(page.locator('.tl-car').first()).toHaveAttribute('aria-expanded','true');
    await page.evaluate(() => { (window as any).toolNode=document.querySelector('.tool-line'); });
    await page.locator('.ar-head').click();
    await page.evaluate(() => (window as any).setActivity([{id:'one',status:'completed'},{id:'two',status:'completed'},{id:'three',status:'running'}]));
    await expect(page.locator('.tool-line')).toHaveCount(3);
    await expect(page.locator('.ar-head')).toHaveAttribute('aria-expanded','false');
    await expect(page.locator('.tl-car').first()).toHaveAttribute('aria-expanded','true');
    expect(await page.evaluate(() => document.querySelector('.tool-line') === (window as any).toolNode)).toBe(true);
  }
  await context.close();
});

for (const theme of ['light', 'dark']) test(`Kimi 2.4.0 actual ChatPane queue geometry and glyphs: ${theme}`, async ({ context }, info) => {
  test.setTimeout(30_000);
  const main = await context.newPage(), ref = await context.newPage();
  ref.on('pageerror', error => console.error('Kimi 2.4.0 reference:', error.message));
  const dist = G2_LIVE_DIST_ROOT;
  const script = G2_LIVE_DIST_MANIFEST.artifacts.script.path, css = G2_LIVE_DIST_MANIFEST.artifacts.stylesheet.path;
  const published = G2_LIVE_DIST_JS;
  expect(published).toContain('oF=pt(cPt,[["__scopeId","data-v-7b85bb28"]])');
  expect(published).toContain('Tb.mount("#app");');
  await ref.addInitScript(theme => localStorage.setItem('kimi-web.color-scheme', theme), theme);
  const fixture = `import {Pane,createApp,queueNode as h,i18n,icons} from '/${script}';
    i18n.global.locale.value='zh'; const app=createApp({render:()=>h(Pane,{turns:[],sessionId:'synthetic',cwd:'/fixture',queued:[{id:'one',text:'检查这条输入 Queue',attachments:[]}],turnActive:true})});
    app.use(i18n);icons(app);app.mount('#sample');window.fixtureReady=true;`;
  await ref.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://kimi-240-queue.test') return route.abort();
    const path = url.pathname.slice(1);
    if (!path) return route.fulfill({ contentType: 'text/html', body: html(fixture, `<link rel="stylesheet" href="/${css}">`, theme) });
    if (path === script) return route.fulfill({ contentType: 'text/javascript', body: published.replace('Tb.mount("#app");', '')
      + '\nexport {oF as Pane,Jk as createApp,j as queueNode,xm as i18n};export const icons=app=>app.provide(pY,e=>gbt(e)?.component);' });
    if (!path.startsWith('assets/')) return route.abort();
    return route.fulfill({ body: readFileSync(resolve(dist, path)), contentType: ({'.js':'text/javascript','.css':'text/css','.woff2':'font/woff2'} as Record<string,string>)[extname(path)] ?? 'application/octet-stream' });
  });
  await ref.goto('http://kimi-240-queue.test/');
  await ref.waitForFunction(() => (window as any).fixtureReady, undefined, { timeout: 10_000 });
  await local(main, 'queue', theme, 'zh');
  // The published ChatPane includes its 20px host inset; the local fixture mounts only its queue.
  await main.locator('#sample').evaluate(el => { (el as HTMLElement).style.padding = '20px'; });
  await main.evaluate(() => (window as any).setQueueState({ status:'running',chat_steer_available:true,pending_chat_queue:[{client_message_id:'one',text:'检查这条输入 Queue'}] }));
  for (const page of [ref, main]) { await page.evaluate(() => document.fonts.ready); await page.mouse.move(1000,600); }
  const read = (page:Page, selector:string) => page.locator(selector).first().evaluate(el => {
    const s=getComputedStyle(el); return Object.fromEntries(['fontFamily','fontSize','fontWeight','lineHeight','color','backgroundColor','borderRadius','borderWidth','padding','gap','height','boxShadow'].map(k=>[k,s.getPropertyValue(k.replace(/[A-Z]/g,c=>'-'+c.toLowerCase()))]));
  });
  for (const [upstream, localSelector] of [['.q-bub','.g2-queue-bubble'],['.q-send','.g2-queue-send'],['.q-grip','.g2-queue-grip'],['.q-rm','.g2-queue-remove']]) {
    expect.soft(await read(main,localSelector),localSelector).toEqual(await read(ref,upstream));
    expect.soft(await iconSlots(main,localSelector),`${localSelector} glyph`).toEqual(await iconSlots(ref,upstream));
  }
  await main.screenshot({path:info.outputPath(`queue-220-${theme}.png`)});
  await ref.screenshot({path:info.outputPath(`official-220-${theme}.png`)});
});

for (const width of [438, 900]) test(`Kimi 2.2 submission leaves the queue and Stop retains its original input: ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 800 });
  await local(page, 'queue');
  const state = {
    status: 'running',
    chat_steer_available: true,
    pending_chat_queue: [
      { client_message_id: 'one', text: '核对已选任务记录', task_note_materials: [] },
      { client_message_id: 'two', text: '保留后续任务' },
    ],
  };
  await page.evaluate(state => (window as any).setQueueState(state), state);
  const rows = page.locator('.g2-queue-turn');
  await expect(rows).toHaveCount(2);
  const second = await rows.nth(1).elementHandle();
  await page.getByRole('button', { name: '立即发送到当前回合' }).click();
  await page.evaluate(state => {
    (window as any).setQueueState({ ...state, pending_chat_queue: state.pending_chat_queue.map((item, index) => ({ ...item, steer: index === 0, submitted_at: index === 0 ? 1234 : undefined })) });
    (window as any).resolveQueueAction({ runId: 'fixture', clientMessageId: 'one', status: 'accepted' });
  }, state);
  const submitted = page.locator('[data-submitted-prompt="one"]');
  await expect(submitted).toContainText('已提交 · 等待接收');
  await expect(submitted.locator('.u-bub')).toBeVisible();
  await expect(rows).toHaveCount(1);
  await expect(page.getByRole('button', { name: '立即发送到当前回合' })).toBeEnabled();
  expect(await second!.evaluate(el => el === document.querySelector('.g2-queue-turn'))).toBe(true);
  await expect(rows.first().getByRole('button', { name: '移出队列' })).toBeEnabled();
  await page.screenshot({ path: info.outputPath(`queue-accepted-${width}.png`) });

  await page.evaluate(state => (window as any).setQueueState({ ...state, status: 'idle', awaiting_continue: true,
    pending_chat_queue: state.pending_chat_queue.map((item, index) => ({ ...item, submitted_at: index === 0 ? 1234 : undefined })) }), state);
  await expect(submitted).toContainText('已提交 · 已暂停');
  await expect(page.getByRole('button', { name: '发送下一条' })).toBeEnabled();
  await expect(page.locator('.g2-queue-hint')).toContainText('队列不会自动发送');
  await page.getByRole('button', { name: '发送下一条' }).click();
  expect(await page.evaluate(() => (window as any).queueCalls)).toEqual([{ action: 'steer', value: 'one' }, { action: 'resume', value: 'one' }]);
  await expect(rows).toHaveCount(1);
  await page.evaluate(() => (window as any).resolveQueueAction(true));
  // A command receipt is not consumption. Only the original state patch removes the row.
  await expect(rows).toHaveCount(1);
  await expect(submitted).toBeVisible();
  expect(await page.locator('.g2-queue-stack').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`queue-paused-${width}.png`) });
  await page.evaluate(state => (window as any).setQueueState({ ...state, pending_chat_queue: state.pending_chat_queue.slice(1) }), state);
  await expect(rows).toHaveCount(1);
  await expect(submitted).toHaveCount(0);
  expect(await second!.evaluate(el => el === document.querySelector('.g2-queue-turn'))).toBe(true);
});

test('queue send stays blocked while stopping or awaiting human, and explains why', async ({ page }) => {
  await local(page, 'queue');
  for (const status of ['running', 'awaiting_human']) {
    await page.evaluate(status => (window as any).setQueueState({
      status, awaiting_continue: status === 'running', chat_steer_available: true,
      pending_chat_queue: [{ client_message_id: 'waiting', text: '先理解目标' }],
    }), status);
    await expect(page.locator('.g2-queue-send')).toBeDisabled();
    await expect(page.locator('.g2-queue-hint')).toContainText(status === 'running' ? '正在停止' : '等待你回答问题或确认操作');
    await expect(page.getByRole('button', { name: '移出队列' })).toBeEnabled();
  }
  expect(await page.evaluate(() => (window as any).queueCalls)).toEqual([]);
});

test('queue handoff does not flash a manual-pause claim between automatic turns', async ({ page }) => {
  await local(page, 'queue');
  const state = {
    status: 'idle', awaiting_continue: false,
    pending_chat_queue: [{ client_message_id: 'waiting', text: '下一条合成输入' }],
  };
  await page.evaluate(state => (window as any).setQueueState(state), state);
  await expect(page.locator('.g2-queue-hint')).toHaveText('消息已排队，等待下一轮发送');
  await expect(page.getByRole('button', { name: '发送下一条' })).toBeEnabled();
  await page.evaluate(state => (window as any).setQueueState({ ...state, awaiting_continue: true }), state);
  await expect(page.locator('.g2-queue-hint')).toContainText('队列不会自动发送');
  await page.evaluate(state => (window as any).setQueueState({ ...state, status: 'failed' }), state);
  await expect(page.locator('.g2-queue-hint')).toContainText('队列不会自动发送');
  await expect(page.locator('.g2-queue-turn')).toContainText('下一条合成输入');
  expect(await page.evaluate(() => (window as any).queueCalls)).toEqual([]);
});

test('paused ChatFeed wires both queue arrow and Continue to the exact queued correction', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).recordContinueTest = true;
    (window as any).recordContinueCalls = [];
    (window as any).initialRunnerState = {
      run_id: 'paused-queue', status: 'idle', awaiting_continue: true, workflow_id: '',
      messages: [], terminal_logs: [], changed_files: [],
      pending_chat_queue: [{ client_message_id: 'correction', text: '先理解我的目标' }],
    };
  });
  await local(page, 'runner-feed');
  await page.locator('.g2-queue-send').click();
  await expect(page.getByTestId('chat-continue')).toHaveText('发送下一条');
  await page.getByTestId('chat-continue').click();
  expect(await page.evaluate(() => (window as any).recordContinueCalls)).toEqual([
    { runId: 'paused-queue', queuedMessageId: 'correction' },
    { runId: 'paused-queue', queuedMessageId: 'correction' },
  ]);
  await expect(page.locator('.g2-queue-turn')).toHaveCount(1);
});

test('queue drag remains bound to the message ID while the backend consumes the head', async ({ page }) => {
  await local(page, 'queue');
  const rows = page.locator('.g2-queue-turn');
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await rows.nth(1).locator('.g2-queue-grip').dispatchEvent('dragstart', { dataTransfer: transfer });
  await page.evaluate(() => { (window as any).queueNode = document.querySelectorAll('.g2-queue-turn')[1]; (window as any).setQueue(['two','three','four']); });
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toHaveClass(/is-dragging/);
  const target = await rows.nth(2).boundingBox();
  await rows.nth(2).dispatchEvent('dragover', { dataTransfer: transfer, clientY: target!.y + target!.height - 1 });
  await rows.nth(2).dispatchEvent('drop', { dataTransfer: transfer, clientY: target!.y + target!.height - 1 });
  expect(await page.evaluate(() => (window as any).queueCalls)).toEqual([{action:'reorder',value:['three','four','two']}]);
  expect(await page.evaluate(() => document.querySelector('.g2-queue-turn') === (window as any).queueNode)).toBe(true);
  await page.evaluate(() => (window as any).resolveQueueAction(true));
});

test('queue drop uses the release position before a continuous dragover render commits', async ({ page }) => {
  await local(page, 'queue');
  const rows = page.locator('.g2-queue-turn');
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await rows.first().locator('.g2-queue-grip').dispatchEvent('dragstart', { dataTransfer: transfer });
  await rows.nth(2).evaluate(el => {
    const bounds = el.getBoundingClientRect();
    const init = { bubbles: true, cancelable: true, clientY: bounds.bottom - 1, dataTransfer: new DataTransfer() };
    el.dispatchEvent(new DragEvent('dragover', init));
    el.dispatchEvent(new DragEvent('drop', init));
  });
  expect(await page.evaluate(() => (window as any).queueCalls)).toEqual([
    { action: 'reorder', value: ['two', 'three', 'one', 'four'] },
  ]);
  await page.evaluate(() => (window as any).resolveQueueAction(true));
});

test('queue drop does not move another message after its dragged message was consumed', async ({ page }) => {
  await local(page, 'queue');
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await page.locator('.g2-queue-grip').nth(1).dispatchEvent('dragstart', { dataTransfer: transfer });
  await page.evaluate(() => (window as any).setQueue(['one','three','four']));
  await expect(page.locator('.g2-queue-turn')).toHaveCount(3);
  await page.locator('.g2-queue-turn').first().dispatchEvent('drop', { dataTransfer: transfer });
  expect(await page.evaluate(() => (window as any).queueCalls)).toEqual([]);
});

test('queue actions expose rejected receipts, retain rows and prevent concurrent mutations', async ({ page }, info) => {
  await page.setViewportSize({width:438,height:800});
  await local(page, 'queue');
  const rows = page.locator('.g2-queue-turn');
  const initialRect = await rows.first().boundingBox();
  await page.locator('.g2-queue-send').evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(rows.first().getByRole('button', { name:'移出队列' })).toBeDisabled();
  await expect(rows.first().locator('.g2-queue-body')).toBeDisabled();
  await expect(rows.first().locator('.g2-queue-edit')).toBeDisabled();
  await expect(rows.first().locator('.g2-queue-grip')).toHaveAttribute('draggable','false');
  await page.evaluate(() => (window as any).resolveQueueAction({
    runId: 'fixture', clientMessageId: 'one', status: 'not_accepted', reason: 'unclassified',
  }));
  await expect(page.getByRole('status')).toContainText('当前运行时未接收补充，未提供具体原因。内容保留。');
  await expect(rows).toHaveCount(4);
  expect(await rows.first().boundingBox()).toEqual(initialRect);
  await page.screenshot({path:info.outputPath('queue-rejected.png')});
  await page.getByRole('button', { name:'立即发送到当前回合' }).click();
  await page.evaluate(() => (window as any).rejectQueueAction(new Error('Network disconnected')));
  await expect(page.getByRole('status')).toContainText('Network disconnected');
  await expect(page.getByRole('button', { name:'立即发送到当前回合' })).toBeEnabled();
  expect(await page.evaluate(() => (window as any).queueCalls)).toEqual([{action:'steer',value:'one'},{action:'steer',value:'one'}]);
});

test('Kimi 2.2 touch queue keeps the edit action reachable without a drag grip', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 360, height: 800 } });
  const page = await context.newPage();
  await local(page, 'queue');
  // Keep the actual pane inset: upstream touch hit areas extend beyond the glyph box.
  await page.locator('#sample').evaluate(el => { (el as HTMLElement).style.padding = '20px'; });
  const row = page.locator('.g2-queue-turn').first();
  await expect(row.locator('.g2-queue-grip')).toBeHidden();
  await expect(row.locator('.g2-queue-edit')).toBeVisible();
  await row.locator('.g2-queue-edit').click();
  await expect.poll(() => page.evaluate(() => (window as any).queueCalls)).toEqual([{ action: 'edit', value: 'one' }]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await context.close();
});

test('queue dragover within the same drop zone does not repeatedly commit the message list', async ({ page }) => {
  await local(page, 'queue');
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await page.locator('.g2-queue-grip').first().dispatchEvent('dragstart', { dataTransfer: transfer });
  const target = page.locator('.g2-queue-turn').nth(2);
  await target.dispatchEvent('dragover', { dataTransfer: transfer, clientY: 0 });
  await expect(target).toHaveClass(/drop-before/);
  const before = await page.evaluate(() => (window as any).fixtureCommits);
  for (let i = 0; i < 20; i++) {
    await target.dispatchEvent('dragover', { dataTransfer: transfer, clientY: 0 });
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  }
  expect(await page.evaluate(() => (window as any).fixtureCommits) - before).toBe(0);
});

test('composer transfer ACK waits for target attachment commit and never sends or requeues', async ({ page }) => {
  await local(page, 'composer', 'light', 'zh');
  await page.locator('textarea').first().fill('原会话草稿');
  const queued = await page.evaluate(async document => {
    const transfer = await import('/src/services/composerTransfer.ts');
    const { captureTaskNoteSelection } = await import('/src/services/taskNoteMaterial.ts');
    const entry = document.entries[0];
    const envelope = transfer.createTaskNoteTransfer({sourceRunId: document.run_id, targetRunId:'other', material:captureTaskNoteSelection(document,{[entry.id]:entry.updated_revision})});
    (window as any).ackEnvelope = envelope;
    (window as any).attachmentAcks = [];
    await transfer.listenForComposerTransferEvent('notes',transfer.COMPOSER_TRANSFER_ACK_EVENT,ack => {
      (window as any).attachmentAcks.push({ack,chipPresent: Boolean(window.document.querySelector('.g2-attachment-chip'))});
    });
    transfer.queueComposerTransfer(envelope, true);
    return transfer.composerTransferAck(envelope.transferId,envelope.targetRunId);
  }, structuredClone(taskNotesFixture.document));
  expect(queued.stage).toBe('queued');
  await expect(page.getByRole('button',{name:'预览任务记录 · 1 项',exact:true})).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).attachmentAcks)).toEqual([]);
  await page.evaluate(() => (window as any).setComposerRun({currentRunId:'other',isRunning:false,awaitingContinue:false}));
  const chip = page.getByRole('button',{name:'预览任务记录 · 1 项',exact:true});
  await expect(chip).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).attachmentAcks)).toEqual([{ack:{...queued,stage:'attached'},chipPresent:true}]);
  const receipt = await page.evaluate(async () => {
    const transfer = await import('/src/services/composerTransfer.ts');
    const envelope = (window as any).ackEnvelope;
    return {accepted:transfer.queueComposerTransfer(envelope,true),ack:transfer.composerTransferAck(envelope.transferId,envelope.targetRunId)};
  });
  expect(receipt).toEqual({accepted:false,ack:{...queued,stage:'attached'}});
  await expect(chip).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).composerActions)).toEqual([]);
  await page.evaluate(() => (window as any).setComposerRun({currentRunId:'composer',isRunning:false,awaitingContinue:false}));
  await expect(page.locator('textarea').first()).toHaveValue('原会话草稿');
  await page.evaluate(() => (window as any).setComposerRun({currentRunId:'other',isRunning:false,awaitingContinue:false}));
  await expect(chip).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).attachmentAcks.length)).toBe(1);
  await page.evaluate(async () => {
    const transfer = await import('/src/services/composerTransfer.ts');
    transfer.queueComposerTransfer({...((window as any).ackEnvelope),transferId:'second-explicit-transfer'},true);
  });
  await expect.poll(() => page.evaluate(() => (window as any).attachmentAcks.length)).toBe(2);
  await expect(chip).toHaveCount(1);
});

for (const kind of ['task-record','note','quote']) for (const transition of ['switch','unmount']) test(`composer transfer receipt survives a pre-commit ${transition} for ${kind}`, async ({page}) => {
  test.setTimeout(20_000);
  await local(page,'composer','light','zh');
  await page.locator('textarea').first().fill('原会话草稿');
  await page.evaluate(async ({document,transition,kind}) => {
    const transfer=await import('/src/services/composerTransfer.ts');
    const {captureTaskNoteSelection}=await import('/src/services/taskNoteMaterial.ts');
    const entry=document.entries[0];
    const envelope=kind==='task-record'
      ?transfer.createTaskNoteTransfer({sourceRunId:document.run_id,targetRunId:'composer',material:captureTaskNoteSelection(document,{[entry.id]:entry.updated_revision})})
      :kind==='note'
        ?transfer.createNoteSnapshotTransfer({targetRunId:'composer',note:{id:'note',name:'记录.md',path:'/notes/记录.md',content:'固定笔记摘录'}})
        :transfer.createMessageQuoteTransfer({sourceRunId:document.run_id,targetRunId:'composer',text:'固定引用'});
    (window as any).ackEnvelope=envelope;(window as any).attachmentAcks=[];
    await transfer.listenForComposerTransferEvent('notes',transfer.COMPOSER_TRANSFER_ACK_EVENT,ack=>(window as any).attachmentAcks.push({ack,chipPresent:Boolean(window.document.querySelector('.g2-attachment-chip'))}));
    (window as any).flushComposerUpdate(()=>{
      transfer.queueComposerTransfer(envelope,true);
      if(transition==='unmount')(window as any).setComposerVisible(false);
      else (window as any).setComposerRun({currentRunId:'other',isRunning:false,awaitingContinue:false});
    });
  },{document:structuredClone(taskNotesFixture.document),transition,kind});
  await expect(page.locator('.g2-attachment-chip')).toHaveCount(0);
  const before=await page.evaluate(async()=>{
    const transfer=await import('/src/services/composerTransfer.ts');
    const envelope=(window as any).ackEnvelope;
    return {ack:transfer.composerTransferAck(envelope.transferId,envelope.targetRunId),pending:(window as any).__yunbaoComposerTransferStore.pending,sent:(window as any).attachmentAcks};
  });
  expect(before.ack?.stage).toBe('queued');expect(before.pending).toEqual([]);expect(before.sent).toEqual([]);
  await page.evaluate(transition=>{
    if(transition==='unmount')(window as any).setComposerVisible(true);
    else (window as any).setComposerRun({currentRunId:'composer',isRunning:false,awaitingContinue:false});
  },transition);
  await expect(page.locator('textarea').first()).toHaveValue('原会话草稿');
  await expect(page.locator('.g2-attachment-chip')).toHaveCount(1);
  await expect.poll(()=>page.evaluate(()=>(window as any).attachmentAcks.length),{timeout:2000}).toBe(1);
  expect(await page.evaluate(()=>(window as any).attachmentAcks[0])).toMatchObject({ack:{stage:'attached'},chipPresent:true});
  // Returning a second time must not send another receipt or remount an
  // existing chip when the same transfer notification is replayed.
  const chip=await page.locator('.g2-attachment-chip').elementHandle();
  const rect=await page.locator('.g2-attachment-chip').boundingBox();
  await page.evaluate(async()=>{
    const transfer=await import('/src/services/composerTransfer.ts');
    transfer.queueComposerTransfer((window as any).ackEnvelope,true);
    transfer.notifyComposerTransfers('composer');
  });
  expect(await chip!.evaluate(el=>el===document.querySelector('.g2-attachment-chip'))).toBe(true);
  expect(await page.locator('.g2-attachment-chip').boundingBox()).toEqual(rect);
  expect(await page.evaluate(()=>(window as any).attachmentAcks.length)).toBe(1);
  expect(await page.evaluate(()=>(window as any).composerActions)).toEqual([]);
});

test('composer reports removal before commit without confirming or requeueing material', async ({page}) => {
  await local(page,'composer','light','zh');
  await page.evaluate(async()=>{
    const transfer=await import('/src/services/composerTransfer.ts');
    const envelope=transfer.createMessageQuoteTransfer({sourceRunId:'source',targetRunId:'composer',text:'未显示的引用'});
    (window as any).ackEnvelope=envelope;(window as any).attachmentAcks=[];
    await transfer.listenForComposerTransferEvent('notes',transfer.COMPOSER_TRANSFER_ACK_EVENT,ack=>(window as any).attachmentAcks.push(ack));
    (window as any).flushComposerUpdate(()=>{
      transfer.queueComposerTransfer(envelope,true);
      (window as any).composerHandle.loadForEdit('显式替换草稿',[]);
    });
  });
  await expect(page.locator('textarea').first()).toHaveValue('显式替换草稿');
  await expect(page.locator('.g2-attachment-chip')).toHaveCount(0);
  await expect.poll(()=>page.evaluate(()=>(window as any).attachmentAcks.length),{timeout:2000}).toBe(1);
  expect(await page.evaluate(()=>(window as any).attachmentAcks[0])).toMatchObject({ok:false,stage:'queued'});
  expect(await page.evaluate(async()=>{
    const transfer=await import('/src/services/composerTransfer.ts');
    const envelope=(window as any).ackEnvelope;
    return {retried:transfer.retryComposerTransfer(envelope.transferId,envelope.targetRunId),pending:(window as any).__yunbaoComposerTransferStore.pending};
  })).toEqual({retried:false,pending:[]});
  expect(await page.evaluate(()=>(window as any).composerActions)).toEqual([]);
});

test('composer does not confirm a note snapshot replaced before attachment commit or duplicate its rejection on Strict Mode remount', async ({page}) => {
  await page.addInitScript(()=>(window as any).composerStrict=true);
  await local(page,'composer','light','zh');
  await page.locator('textarea').first().fill('原草稿');
  await page.evaluate(async()=>{
    const transfer=await import('/src/services/composerTransfer.ts');
    const original=transfer.createNoteSnapshotTransfer({targetRunId:'composer',note:{id:'same-note',name:'记录.md',path:'/notes/记录.md',content:'旧摘录'}});
    const replacement=transfer.createNoteSnapshotTransfer({targetRunId:'composer',note:{...original.payload,content:'最新摘录'}});
    (window as any).noteTransfers=[original,replacement];(window as any).attachmentAcks=[];
    await transfer.listenForComposerTransferEvent('notes',transfer.COMPOSER_TRANSFER_ACK_EVENT,ack=>(window as any).attachmentAcks.push(ack));
    (window as any).flushComposerUpdate(()=>{
      transfer.queueComposerTransfer(original,true);
      transfer.queueComposerTransfer(replacement,true);
      (window as any).setComposerVisible(false);
    });
  });
  await expect(page.locator('.g2-attachment-chip')).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).attachmentAcks)).toEqual([]);
  await page.evaluate(()=>(window as any).setComposerVisible(true));
  await expect(page.locator('.g2-attachment-chip')).toHaveCount(1);
  await expect.poll(()=>page.evaluate(()=>(window as any).attachmentAcks.length)).toBe(2);
  const receipts=await page.evaluate(async()=>{
    const transfer=await import('/src/services/composerTransfer.ts');
    return (window as any).noteTransfers.map(envelope=>transfer.composerTransferAck(envelope.transferId,envelope.targetRunId));
  });
  expect(receipts[0]).toMatchObject({ok:false,stage:'queued'});
  expect(receipts[0].error).toContain('替换或移除');
  expect(receipts[1]).toMatchObject({ok:true,stage:'attached'});
  expect(await page.evaluate(()=>(window as any).composerActions)).toEqual([]);
  await page.locator('textarea').first().press('Enter');
  await expect.poll(()=>page.evaluate(()=>(window as any).composerActions.length)).toBe(1);
  expect(await page.evaluate(()=>(window as any).composerActions[0][2])).toEqual([expect.objectContaining({id:'same-note',content:'最新摘录'})]);
});

test('task record material source check is explicit, scoped and never replaces the fixed attachment', async ({page}, info) => {
  test.setTimeout(35_000);
  await page.setViewportSize({width:438,height:760});
  await local(page,'composer','dark','zh');
  const document = structuredClone(taskNotesFixture.document);
  let reads = 0;
  let response: any = {document,operation:null};
  let status = 200;
  let release: (()=>void) | undefined;
  let hold = false;
  await page.route(`**/api/yunbao/task-notes/${document.run_id}`,async route=>{
    reads++;
    if (hold) await new Promise<void>(resolve=>{release=resolve;});
    await route.fulfill({status,json:response});
  });
  await page.evaluate(async document=>{
    const {captureTaskNoteSelection}=await import('/src/services/taskNoteMaterial.ts');
    const {createTaskNoteTransfer,queueComposerTransfer}=await import('/src/services/composerTransfer.ts');
    const entry=document.entries[0];
    const material=captureTaskNoteSelection(document,{[entry.id]:entry.updated_revision});
    (window as any).chosenTaskMaterial=structuredClone(material);
    queueComposerTransfer(createTaskNoteTransfer({sourceRunId:document.run_id,targetRunId:'composer',material}));
  },document);
  const chip=page.getByRole('button',{name:'预览任务记录 · 1 项',exact:true});
  await chip.click();
  expect(reads).toBe(0);
  const dialog=page.getByRole('dialog');
  await expect(dialog.getByRole('button',{name:'核对来源记录',exact:true})).toBeVisible({timeout:3000});
  await dialog.getByRole('button',{name:'核对来源记录',exact:true}).click();
  await expect(dialog.getByRole('status')).toContainText('所选事项修订一致');
  response={document:{...document,entries:[]},operation:null};
  await dialog.getByRole('button',{name:'核对来源记录',exact:true}).click();
  await expect(dialog.getByRole('status')).toContainText('所选事项已缺失');
  await expect(dialog).toContainText(document.entries[0].title);
  status=503;response={detail:{code:'HTTP_ERROR',message_zh:'读取暂不可用'}};
  await dialog.getByRole('button',{name:'核对来源记录',exact:true}).click();
  await expect(dialog.getByRole('alert')).toContainText('未能核对');
  await expect(dialog.getByRole('alert')).toContainText('读取暂不可用');
  await expect(dialog.getByRole('status')).toContainText('上次核对');
  status=404;response={detail:{code:'SOURCE_NOT_FOUND',message_zh:'任务不存在或原会话无法读取'}};
  await dialog.getByRole('button',{name:'核对来源记录',exact:true}).click();
  await expect(dialog.getByRole('status')).toContainText('来源任务不存在或无法读取');
  await dialog.evaluate(async el=>{await Promise.all(el.parentElement!.getAnimations({subtree:true}).map(a=>a.finished));});
  await page.screenshot({path:info.outputPath('material-source-missing-438.png')});
  status=200;response={document,operation:null};hold=true;
  await dialog.getByRole('button',{name:'核对来源记录',exact:true}).click();
  await expect.poll(()=>Boolean(release)).toBe(true);
  await expect(dialog.getByRole('button',{name:'核对来源记录',exact:true})).toBeDisabled();
  await page.keyboard.press('Escape');
  release!();hold=false;
  await chip.click();
  await expect(dialog).toContainText('来源可用性未重新查询');
  expect(reads).toBe(5);
  await page.keyboard.press('Escape');
  await page.locator('textarea').first().fill('继续使用固定摘录');
  await page.locator('textarea').first().press('Enter');
  const sends=await page.evaluate(()=>(window as any).composerActions.filter((item:any[])=>item[0]==='send'));
  expect(sends[0][2][0].taskNoteMaterial).toEqual(await page.evaluate(()=>(window as any).chosenTaskMaterial));
});

for (const [width, theme] of [[900, 'light'], [438, 'dark']] as const) test(`task record material uses original composer draft, preview and failed-send retention ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 760 });
  await local(page, 'composer', theme, 'zh');
  await page.evaluate(async (document) => {
    const { captureTaskNoteSelection } = await import('/src/services/taskNoteMaterial.ts');
    const { createTaskNoteTransfer, queueComposerTransfer } = await import('/src/services/composerTransfer.ts');
    const entry = document.entries[0];
    const material = captureTaskNoteSelection(document, { [entry.id]: entry.updated_revision });
    (window as any).chosenTaskMaterial = structuredClone(material);
    queueComposerTransfer(createTaskNoteTransfer({ sourceRunId: document.run_id, targetRunId: 'composer', material }));
    document.entries[0].title = '不能替换已选内容';
    (window as any).composerSendFails = true;
  }, structuredClone(taskNotesFixture.document));
  const chip = page.getByRole('button', { name: '预览任务记录 · 1 项', exact: true });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(page.getByRole('dialog')).toContainText(taskNotesFixture.document.entries[0].title);
  await expect(page.getByRole('dialog')).toContainText('助手回复');
  await page.getByRole('dialog').evaluate(async el => {
    await Promise.all(el.parentElement!.getAnimations({ subtree: true }).map(animation => animation.finished));
  });
  const visual = await page.getByRole('dialog').evaluate(el => {
    const rect = el.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.bottom - 30);
    return { opacity: getComputedStyle(el).opacity, overlayZ: getComputedStyle(el.parentElement!).zIndex, hitInside: Boolean(hit && el.contains(hit)), text: getComputedStyle(el.querySelector('.ui-dialog__body')!).color };
  });
  expect(visual.hitInside, JSON.stringify(visual)).toBe(true);
  expect(visual.opacity).toBe('1');
  const bounds = await page.getByRole('dialog').boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
  await page.screenshot({ path: info.outputPath(`task-record-preview-${width}.png`) });
  await page.keyboard.press('Escape');
  const input = page.locator('textarea').first();
  await input.fill('只核对未验证部分');
  await input.press('Enter');
  await expect(page.getByRole('alert')).toContainText('发送失败，保留选材');
  await expect(input).toHaveValue('只核对未验证部分');
  await expect(chip).toBeVisible();
  await page.evaluate(() => { (window as any).composerSendFails = false; });
  await input.press('Enter');
  await expect(input).toHaveValue('');
  await expect(chip).toHaveCount(0);
  const sends = await page.evaluate(() => (window as any).composerActions.filter((item: any[]) => item[0] === 'send'));
  expect(sends).toHaveLength(2);
  expect(sends[1][1]).toBe('只核对未验证部分');
  expect(sends[1][2][0].taskNoteMaterial).toEqual(await page.evaluate(() => (window as any).chosenTaskMaterial));
});

test('task record selected revisions enter the current composer only after preview confirmation', async ({ page }) => {
  test.setTimeout(40_000);
  await page.addInitScript(() => { (window as any).recordMaterialComposer = true; (window as any).composerRunId = 'run-a'; });
  await local(page, 'task-notes', 'light', 'zh');
  await page.getByRole('button', { name: /打开任务记录/ }).click();
  await openRecordItems(page);
  const row = page.locator('[data-task-note-entry]').first();
  const node = await row.elementHandle();
  await row.locator(':scope > label').click();
  await expect(row.getByRole('checkbox')).toBeChecked();
  await page.getByRole('button', { name: '添加到当前对话', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText(taskNotesFixture.document.entries[0].title);
  expect(await page.evaluate(() => (window as any).composerActions)).toEqual([]);
  await page.getByRole('button', { name: '附到当前输入框', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '预览任务记录 · 1 项', exact: true })).toBeVisible();
  expect(await node!.evaluate(el => el === document.querySelector('[data-task-note-entry]'))).toBe(true);
  expect(await page.evaluate(() => (window as any).composerActions)).toEqual([]);
  expect(await page.evaluate(() => (window as any).recordRequests.every((r: any) => r.method === 'GET'))).toBe(true);
  await page.getByRole('button', { name: 'Remove 任务记录 · 1 项', exact: true }).click();
  await expect(page.getByRole('button', { name: '预览任务记录 · 1 项', exact: true })).toHaveCount(0);
});

test('task record send completion does not erase later typing or another conversation', async ({ page }) => {
  test.setTimeout(40_000);
  await local(page, 'composer', 'light', 'zh');
  await page.evaluate(() => { (window as any).composerHoldSend = true; });
  const input = page.locator('textarea').first();
  await input.fill('提交前的内容'); await input.press('Enter');
  await input.fill('等待时继续写的新内容');
  await page.evaluate(() => (window as any).finishComposerSend(true));
  await expect(input).toHaveValue('等待时继续写的新内容');
  await input.press('Enter');
  await page.evaluate(() => (window as any).setComposerRun({currentRunId:'other',isRunning:false,awaitingContinue:false}));
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', 'other');
  await input.fill('另一个会话草稿');
  await page.evaluate(() => (window as any).finishComposerSend(true));
  await expect(input).toHaveValue('另一个会话草稿');
});

test('task record queue editing waits for cancellation and keeps the original draft on rejection', async ({ page }, info) => {
  test.setTimeout(35_000);
  const material = {kind:'experience',experience:{selection_id:'edit-fixed',context:{kind:'collection',artifact_id:'kept'},origin:'user_selection',text:'失败不等于已取消',sources:[]}};
  const state = {run_id:'edit-rejected',status:'running',workflow_id:'',active_node_id:'',current_instruction:'',active_agent:'云宝助手',terminal_logs:[],changed_files:[],messages:[],pending_chat_queue:[{client_message_id:'edit-queued',text:'撤回的内容',task_note_materials:[material]}]};
  await page.addInitScript(state=>{(window as any).initialRunnerState=state;},state);
  await local(page,'runner-feed','light','zh');
  let calls=0;
  let release!:()=>void;
  await page.route('**/api/yunbao/chat/queue/cancel',async route=>{calls++;await new Promise<void>(resolve=>release=resolve);await route.fulfill({json:{cancelled:false}});});
  const input=page.getByTestId('chat-input'),queue=page.locator('.g2-queue-stack');
  await input.fill('已有草稿');
  const node=await input.elementHandle();
  await queue.locator('.g2-queue-body').click();
  await expect.poll(()=>calls).toBe(1);
  await expect(input).toHaveValue('已有草稿',{timeout:2000});
  await expect(queue.locator('.g2-queue-body')).toBeDisabled();
  await input.fill('等待期间的新草稿');
  release();
  await expect(queue.getByRole('status')).toContainText('编辑未完成',{timeout:2000});
  await expect(input).toHaveValue('等待期间的新草稿');
  await expect(page.locator('.g2-composer-attachment-list')).toHaveCount(0);
  expect(await node!.evaluate(el=>el.isConnected)).toBe(true);
  expect(calls).toBe(1);
  await page.route('**/api/yunbao/chat/queue/cancel',route=>route.fulfill({status:503,json:{detail:'取消回执不可用'}}));
  await queue.locator('.g2-queue-body').click();
  await expect(queue.getByRole('status')).toContainText('取消回执不可用',{timeout:2000});
  await expect(input).toHaveValue('等待期间的新草稿');
  await page.evaluate(state=>(window as any).setRunnerState({...state,pending_chat_queue:[]}),state);
  await expect(page.getByRole('status').filter({hasText:'取消回执不可用'})).toBeVisible();
  await page.screenshot({path:info.outputPath('queue-edit-rejected.png')});
});

for (const transition of ['same','away','returned','unmounted']) test(`task record queue edit receipt restores its original draft: ${transition}`, async ({page},info)=>{
  test.setTimeout(35_000);
  const material={kind:'experience',experience:{selection_id:'queue-edit-fixed',context:{kind:'collection',artifact_id:'kept'},origin:'user_selection',text:'原始固定材料，不跟随最新记录变化',sources:[]}};
  const state={run_id:`edit-${transition}`,status:'running',workflow_id:'',active_node_id:'',current_instruction:'',active_agent:'云宝助手',terminal_logs:[],changed_files:[],messages:[],pending_chat_queue:[{client_message_id:'queued-source',text:'【云宝侧聊上下文】 1 条\n临时结论：保留关联\n【/云宝侧聊上下文】\n[file: /tmp/queued-source.md]\n撤回正文',task_note_materials:[material]}]};
  await page.addInitScript(state=>{(window as any).initialRunnerState=state;(window as any).recordSendTest=true;(window as any).recordSendFail=true;},state);
  await local(page,'runner-feed','dark','zh');
  await page.setViewportSize({width:438,height:760});
  await page.locator('#sample').evaluate(el=>{(el as HTMLElement).style.width='100%';});
  let calls=0;let release!:()=>void;
  await page.route('**/api/yunbao/chat/queue/cancel',async route=>{calls++;await new Promise<void>(resolve=>release=resolve);await route.fulfill({json:{cancelled:true}});});
  const input=page.getByTestId('chat-input');
  await input.fill('原任务草稿');
  const editButton=page.locator('.g2-queue-stack .g2-queue-body');
  const rect=await editButton.boundingBox();
  await info.attach('queue-edit-hit-area',{body:JSON.stringify(rect),contentType:'application/json'});
  expect(rect!.width).toBeGreaterThan(0);
  expect(rect!.x).toBeGreaterThanOrEqual(0);
  expect(rect!.x+rect!.width).toBeLessThanOrEqual(438);
  expect(await page.locator('.g2-queue-stack').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await page.screenshot({path:info.outputPath(`queue-before-edit-${transition}-438.png`)});
  await editButton.click({timeout:3000});
  await expect.poll(()=>calls).toBe(1);
  await expect(input).toHaveValue('原任务草稿');
  await page.locator('.g2-queue-stack .g2-queue-body').evaluate((button:HTMLButtonElement)=>{button.click();button.click();});
  let expected='原任务草稿\n\n撤回正文';
  if(transition==='same') { await input.fill('等待时继续输入');expected='等待时继续输入\n\n撤回正文'; }
  if(transition==='away'||transition==='returned') {
    await page.evaluate(state=>(window as any).setRunnerState({...state,run_id:'other-draft',status:'idle',pending_chat_queue:[]}),state);
    await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id','other-draft');
    await input.fill('另一任务草稿');
    if(transition==='returned') {
      await page.evaluate(state=>(window as any).setRunnerState(state),state);
      await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id',state.run_id);
      await expect(input).toHaveValue('原任务草稿');
      await input.fill('返回后补充');expected='返回后补充\n\n撤回正文';
    }
  }
  if(transition==='unmounted') {
    await page.evaluate(state=>(window as any).setRunnerState({...state,status:'awaiting_human',question_card:{questionId:'pending',question:'请选择',options:[{id:'yes',label:'继续'}],status:'pending'}}),state);
    await expect(input).toHaveCount(0);
  }
  const response=page.waitForResponse('**/api/yunbao/chat/queue/cancel');release();await response;
  if(transition==='away') {
    await expect(input).toHaveValue('另一任务草稿');
    await expect(input).toBeFocused();
  }
  await page.evaluate(state=>(window as any).setRunnerState({...state,pending_chat_queue:[]}),state);
  await expect(input).toHaveValue(expected,{timeout:2000});
  await expect(page.getByRole('status').filter({hasText:'原草稿与附件保留'})).toBeVisible();
  const chip=page.locator('.g2-composer-attachment-list').getByRole('button',{name:'预览任务记录 · 经验',exact:true});
  await expect(chip).toHaveCount(1,{timeout:2000});
  await chip.click();
  await expect(page.getByRole('dialog')).toContainText(material.experience.text);
  await page.keyboard.press('Escape');
  await page.evaluate(state=>(window as any).setRunnerState({...state,run_id:'visit-before-send',status:'idle',pending_chat_queue:[]}),state);
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id','visit-before-send');
  await page.evaluate(state=>(window as any).setRunnerState({...state,pending_chat_queue:[]}),state);
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id',state.run_id);
  await expect(input).toHaveValue(expected);
  await input.press('Enter');
  await expect(page.getByRole('alert')).toContainText('传输结果未知');
  await expect(input).toHaveValue(expected);
  await page.setViewportSize({width:438,height:760});
  await page.locator('#sample').evaluate(el=>{(el as HTMLElement).style.width='100%';});
  await page.screenshot({path:info.outputPath(`queue-edit-${transition}-438.png`)});
  await page.evaluate(() => {(window as any).recordSendFail=false;});
  await input.press('Enter');
  await expect(input).toHaveValue('');
  const sends=await page.evaluate(()=>(window as any).recordSendCalls);
  expect(sends).toHaveLength(2);
  expect(sends[0][0]).toContain('临时结论：保留关联');
  expect(sends[0][0].match(/\[file: \/tmp\/queued-source.md\]/g)).toHaveLength(1);
  expect(sends[0][0]).toContain(expected);
  expect(sends[0][2].productContext.taskNoteMaterials).toEqual([material]);
  expect(sends[1][2].clientMessageId).toBe(sends[0][2].clientMessageId);
  expect(calls).toBe(1);
});

test('merged fixed note inputs keep their materials hidden through edit and resend', async ({ page }) => {
  test.setTimeout(35_000);
  await page.route('**/api/**', route => route.abort());
  await page.addInitScript(() => { (window as any).recordSendTest = true; });
  await local(page, 'runner-feed', 'light', 'zh');
  const prompts = await page.evaluate(async () => {
    const { formatComposerNoteContexts } = await import('/src/services/noteComposerContext.ts');
    return ['First', 'Second'].map((name, index) => ({
      client_message_id: name,
      text: formatComposerNoteContexts([{
        id: name, name: 'same.md', path: '/tmp/same.md',
        content: name + ' FIXED [file: /tmp/example-in-material]',
      }], '[file: /tmp/' + name + '.pdf]\n' + name + ' question'),
      task_note_materials: [{ kind: 'experience', experience: {
        selection_id: name, context: { kind: 'collection', artifact_id: name },
        origin: 'user_selection', text: 'Fixed task record ' + index, sources: [],
      } }],
    }));
  });
  const orchestrator = resolve(process.cwd(), '../services/orchestrator');
  const state = JSON.parse(execFileSync(resolve(orchestrator, '.venv/bin/python'), ['-c', `
import json, sys
from src.chat_queue import BackendChatQueue
from src.state import initial_state
states = {"material-browser": initial_state("material-browser")}
queue = BackendChatQueue(load_state=lambda key: states[key], store_state=lambda key, value: states.__setitem__(key, value))
for prompt in json.load(sys.stdin):
    queue.enqueue("material-browser", **prompt)
queue.steer_into_active("material-browser", text="", client_message_id="offer", consumer=lambda _: True)
states["material-browser"]["status"] = "running"
print(json.dumps(states["material-browser"]))
`], { cwd: orchestrator, encoding: 'utf8', input: JSON.stringify(prompts) }));
  await page.evaluate(state => (window as any).setRunnerState(state), state);
  const submitted = page.locator('[data-submitted-prompt]');
  await expect(submitted).toHaveCount(1);
  await expect(submitted).toContainText('First question');
  await expect(submitted).toContainText('Second question');
  await expect(submitted).not.toContainText('FIXED');
  await expect(submitted).not.toContainText('【云宝');
  await page.route('**/api/yunbao/chat/queue/cancel', route => route.fulfill({ json: { cancelled: true } }));
  await submitted.getByRole('button', { name: '编辑' }).click();
  const input = page.getByTestId('chat-input');
  await expect(input).toHaveValue('First question\n\nSecond question');
  await page.evaluate(state => (window as any).setRunnerState({ ...state, pending_chat_queue: [] }), state);
  await expect(page.locator('.g2-composer-attachment-list').getByRole('button', { name: '预览任务记录 · 经验', exact: true })).toHaveCount(2);
  await input.fill('Edited question');
  await input.press('Enter');
  const sends = await page.evaluate(() => (window as any).recordSendCalls);
  expect(sends).toHaveLength(1);
  expect(sends[0][2].productContext.taskNoteMaterials).toEqual(prompts.flatMap(part => part.task_note_materials));
  for (const name of ['First', 'Second']) {
    expect(sends[0][0].split(name + ' FIXED')).toHaveLength(2);
    expect(sends[0][0].split('[file: /tmp/' + name + '.pdf]')).toHaveLength(2);
  }
  const visible = await page.evaluate(async text => {
    const { projectConversationPromptEnvelope } = await import('/src/services/conversationPromptEnvelope.ts');
    return projectConversationPromptEnvelope(text);
  }, sends[0][0]);
  expect(visible.noteCount).toBe(2);
  expect(visible.visibleText).toContain('Edited question');
  expect(visible.visibleText).not.toContain('FIXED');
});

test('task record repeated queue edits retain both context envelopes and distinct attachments', async ({page}) => {
  const material=(id:string)=>({kind:'experience',experience:{selection_id:id,context:{kind:'collection',artifact_id:id},origin:'user_selection',text:`固定材料 ${id}`,sources:[]}});
  const materials=[material('first'),material('second')];
  const prompts=[
    {client_message_id:'edit-first',text:'【云宝整篇笔记上下文】 1 篇\n\n1. 笔记：原引用.md\n原引用内容\n【/云宝整篇笔记上下文】\n[file: /tmp/first.md]\n第一份正文',task_note_materials:[materials[0]]},
    {client_message_id:'edit-second',text:'【云宝侧聊上下文】 1 条\n临时结论：撤回结论\n【/云宝侧聊上下文】\n[file: /tmp/second.md]\n第二份正文',task_note_materials:[materials[1]]},
  ];
  const state={run_id:'edit-twice',status:'running',workflow_id:'',active_node_id:'',current_instruction:'',active_agent:'云宝助手',terminal_logs:[],changed_files:[],messages:[],pending_chat_queue:prompts};
  await page.addInitScript(state=>{(window as any).initialRunnerState=state;(window as any).recordSendTest=true;},state);
  await local(page,'runner-feed','light','zh');
  let cancellations=0;
  await page.route('**/api/yunbao/chat/queue/cancel',route=>{cancellations++;return route.fulfill({json:{cancelled:true}});});
  const input=page.getByTestId('chat-input');
  await page.locator('.g2-queue-stack .g2-queue-body').first().click();
  await expect(input).toHaveValue('第一份正文');
  await page.evaluate(state=>(window as any).setRunnerState({...state,pending_chat_queue:state.pending_chat_queue.slice(1)}),state);
  await expect(page.locator('.g2-queue-turn')).toHaveCount(1);
  await page.locator('.g2-queue-stack .g2-queue-body').click();
  await expect(input).toHaveValue('第一份正文\n\n第二份正文');
  await expect(page.locator('.g2-composer-attachment-list').getByRole('button',{name:'预览任务记录 · 经验',exact:true})).toHaveCount(2);
  await input.press('Enter');
  await expect(input).toHaveValue('');
  const calls=await page.evaluate(()=>(window as any).recordSendCalls);
  expect(cancellations).toBe(2);
  expect(calls).toHaveLength(1);
  expect(calls[0][2].productContext.taskNoteMaterials).toEqual(materials);
  for(const token of ['原引用内容','撤回结论','[file: /tmp/first.md]','[file: /tmp/second.md]']) {
    expect(calls[0][0].split(token)).toHaveLength(2);
  }
  const visible=await page.evaluate(async text=>{
    const {projectConversationPromptEnvelope}=await import('/src/services/conversationPromptEnvelope.ts');
    return projectConversationPromptEnvelope(text);
  },calls[0][0]);
  expect(visible.noteCount).toBe(1);
  expect(visible.scratchCount).toBe(1);
  expect(visible.visibleText).not.toContain('【云宝');
});

test('task record ChatFeed routes fixed material separately and retries the original message identity', async ({ page }) => {
  test.setTimeout(40_000);
  await page.addInitScript(() => { (window as any).recordSendTest = true; (window as any).recordSendFail = true; });
  await local(page, 'runner-feed', 'light', 'zh');
  await page.evaluate(async (document) => {
    const { captureTaskNoteSelection } = await import('/src/services/taskNoteMaterial.ts');
    const { createTaskNoteTransfer, queueComposerTransfer } = await import('/src/services/composerTransfer.ts');
    const entry = document.entries[0];
    const material = captureTaskNoteSelection(document, { [entry.id]: entry.updated_revision });
    (window as any).chosenTaskMaterial = material;
    const runId = window.document.querySelector('.g2-chat-feed-host')!.getAttribute('data-active-run-id')!;
    queueComposerTransfer(createTaskNoteTransfer({ sourceRunId: document.run_id, targetRunId: runId, material }));
  }, structuredClone(taskNotesFixture.document));
  const input = page.locator('textarea').first();
  await input.fill('只检查安装证据'); await input.press('Enter');
  await expect(page.getByRole('alert')).toContainText('传输结果未知');
  await expect(input).toHaveValue('只检查安装证据');
  await page.evaluate(() => { (window as any).recordSendFail = false; });
  await input.press('Enter');
  await expect(input).toHaveValue('');
  const calls = await page.evaluate(() => (window as any).recordSendCalls);
  expect(calls).toHaveLength(2);
  expect(calls[0][0]).toBe('只检查安装证据');
  expect(calls[1][2].clientMessageId).toBe(calls[0][2].clientMessageId);
  expect(calls[1][2].productContext.taskNoteMaterials).toEqual([await page.evaluate(() => (window as any).chosenTaskMaterial)]);
});

const goalTableFixture = {
  objective: '核对接口字段\n保留原始证据',
  completionCriterion: '完成测试\n核对最终产物',
  markdown: [String.raw`| Name\|kind | Value | Result |`, '| :--- | :---: | ---: |',
    '| **文件** | `a\\|b` | [证据](https://example.com) |', '| 重试 | 0 | 待验证 |'].join('\n'),
};

async function goalTablePresentation(page: Page, reference: boolean, theme: string) {
  await page.addInitScript(theme => localStorage.setItem('kimi-web.color-scheme', theme), theme);
  const fixture = JSON.stringify(goalTableFixture);
  if (!reference) {
    await page.route('**/api/**', route => route.abort());
    await page.route('**/goal-table-fixture', route => route.fulfill({contentType:'text/html',body:`
      <!doctype html><html data-color-scheme="${theme}"><meta charset="utf-8"><body>
      <main id="sample" style="width:calc(100% - 32px);max-width:760px;margin:16px"></main>
      <script type="module">
      import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
      await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
      const {GoalTool}=await import('/src/components/toolRenderers/GoalTool.tsx');
      const {renderChatMarkdown}=await import('/src/components/chatContentRender.tsx');
      const fixture=${fixture};function Fixture(){const[text,setText]=React.useState(fixture.markdown),[live,setLive]=React.useState(false);
        window.setTable=(text,live=false)=>{setText(text);setLive(live)};
        return React.createElement(React.Fragment,null,React.createElement(GoalTool,{
          step:{id:'goal',tool:'create_goal',status:'completed'},parsed:{},metadata:{goal:{objective:fixture.objective,criterion:fixture.completionCriterion}},t:x=>x}),
          renderChatMarkdown(text,{}, {streaming:live}));}
      createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
      </script></body></html>`}));
    await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/goal-table-fixture`);
  } else {
    const root=G2_LIVE_DIST_ROOT;
    const index=readFileSync(resolve(root,'index.html'),'utf8');
    const script=index.match(/src="([^"]*assets\/index-[^"]+\.js)"/)![1].replace(/^\//,'');
    const css=index.match(/href="([^"]+\.css)"/)![1].replace(/^\//,'');
    const js=readFileSync(resolve(root,script),'utf8');
    expect(js).toContain('A_t=pt(C_t,[["__scopeId","data-v-a5593c6a"]])');
    expect(js).toContain('df=pt(e8t,[["__scopeId","data-v-e10e0375"]])');
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());if(url.origin!=='http://kimi-240-presentation.test')return route.abort();
      const path=url.pathname.slice(1);
      if(!path)return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-color-scheme="${theme}"><meta charset="utf-8">
        <link rel="stylesheet" href="/${css}"><body><main id="sample" style="width:calc(100% - 32px);max-width:760px;margin:16px"></main><script type="module">
        import {goal,markdown,app,node,i18n,icons} from '/${script}';i18n.global.locale.value='en';const fixture=${fixture};
        const instance=app({render(){return node('div',{class:'a-msg'},[node(goal,{tool:{id:'goal',name:'CreateGoal',status:'ok',arg:JSON.stringify(fixture),defaultExpanded:true}}),
          node('div',{class:'msg'},[node(markdown,{text:fixture.markdown})])])}}).use(i18n);icons(instance);instance.mount('#sample');
        </script></body></html>`});
      if(path===script)return route.fulfill({contentType:'text/javascript',body:js.replace('Tb.mount("#app");','')+
        '\nexport {A_t as goal,df as markdown,Jk as app,j as node,xm as i18n};export const icons=app=>app.provide(pY,e=>gbt(e)?.component);'});
      if(!path.startsWith('assets/'))return route.abort();
      return route.fulfill({body:readFileSync(resolve(root,path)),contentType:({'.css':'text/css','.js':'text/javascript','.woff2':'font/woff2'} as Record<string,string>)[extname(path)]??'application/octet-stream'});
    });
    await page.goto('http://kimi-240-presentation.test/');
  }
  await expect(page.locator('table tr')).toHaveCount(3);
  await page.evaluate(()=>document.fonts.ready);
}

for(const theme of ['light','dark'])for(const width of [360,980])test(`2.4.0 goal and table presentation ${width} ${theme}`,async({context},info)=>{
  const ref=await context.newPage(),main=await context.newPage();
  for(const page of [ref,main])await page.setViewportSize({width,height:800});
  await goalTablePresentation(ref,true,theme);await goalTablePresentation(main,false,theme);
  const styles=(page:Page,selector:string,keys:string[])=>page.locator(selector).evaluateAll((elements,keys)=>elements.map(element=>{
    const css=getComputedStyle(element);return Object.fromEntries(keys.map(key=>[key,css[key as any]]));
  }),keys);
  const goalKeys=['whiteSpace','wordBreak','fontSize','lineHeight','fontWeight','color'];
  expect(await styles(main,'.g2-tool-goal-text,.g2-tool-goal-criterion',goalKeys)).toEqual(await styles(ref,'.goal-text,.goal-criterion',goalKeys));
  expect(await styles(main,'.g2-tool-goal-block',['gap','padding','borderWidth'])).toEqual(await styles(ref,'.goal-block',['gap','padding','borderWidth']));
  const tableKeys=['borderCollapse','borderSpacing','fontSize','lineHeight'];
  expect(await styles(main,'table',tableKeys)).toEqual(await styles(ref,'table',tableKeys));
  const cellKeys=['padding','borderWidth','borderColor','backgroundColor','fontWeight','color'];
  expect(await styles(main,'th,td',cellKeys)).toEqual(await styles(ref,'th,td',cellKeys));
  await expect(main.locator('th').nth(1)).toHaveCSS('text-align','center');
  await expect(main.locator('td').nth(2)).toHaveCSS('text-align','right');
  expect(await main.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await main.screenshot({path:info.outputPath(`goal-table-${width}-${theme}.png`)});
});

test('table copy keeps original Markdown, handles denial and retains narrow internal scrolling',async({page},info)=>{
  test.setTimeout(30000);
  await page.setViewportSize({width:360,height:800});await goalTablePresentation(page,false,'light');
  const source=goalTableFixture.markdown;
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:()=>Promise.reject(new Error('clipboard denied'))}}));
  const copy=page.getByRole('button',{name:'Copy table',exact:true});
  await copy.focus();await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('clipboard denied');
  await expect(page.getByRole('button',{name:'Copied',exact:true})).toHaveCount(0);
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:(text:string)=>new Promise<void>(resolve=>{
    (window as any).copiedTable=text;(window as any).finishCopy=resolve;
  })}}));
  await copy.click();await expect(page.getByRole('button',{name:'Copied',exact:true})).toHaveCount(0);
  await page.evaluate(()=>(window as any).finishCopy());
  await expect(page.getByRole('button',{name:'Copied',exact:true})).toBeVisible();
  expect(await page.evaluate(()=>(window as any).copiedTable)).toBe(source);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(copy).toBeVisible();
  await page.evaluate(source=>(window as any).setTable(source+'\n| '+('long_token'.repeat(50))+' | next | end |',true),source);
  await expect(copy).toHaveCount(0);
  const table=page.locator('.table-node-wrapper');
  expect(await table.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
  await table.focus();await page.keyboard.press('End');
  await page.evaluate(()=>{document.querySelector('.table-node-wrapper')!.scrollLeft=1000});
  expect(await table.evaluate(el=>el.scrollLeft)).toBeGreaterThan(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:info.outputPath('table-narrow-scroll.png')});
});

test('table copy acknowledgement cannot mark replacement content copied',async({page})=>{
  await goalTablePresentation(page,false,'light');
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:()=>new Promise<void>(resolve=>{
    (window as any).finishOldTableCopy=resolve;
  })}}));
  await page.getByRole('button',{name:'Copy table',exact:true}).click();
  await page.evaluate(()=>(window as any).setTable('| 新内容 | 状态 |\n| --- | --- |\n| 不能沿用复制结果 | 待核对 |'));
  await expect(page.locator('table')).toContainText('不能沿用复制结果');
  await page.evaluate(()=>(window as any).finishOldTableCopy());
  await expect(page.getByRole('button',{name:'Copied',exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Copy table',exact:true})).toBeVisible();
});

// Current Todo/ToolDisclosure evidence comes from the same 2.4.0 source as the
// other active components, never a retired shell or optional environment path.
async function officialTodo240(page: Page, component: 'todo' | 'tool', theme: string) {
  const root = G2_LIVE_DIST_ROOT;
  const index = readFileSync(resolve(root, 'index.html'), 'utf8');
  const script = index.match(/src="([^"]*assets\/index-[^"]+\.js)"/)![1].replace(/^\//, '');
  const css = index.match(/href="([^"]+\.css)"/)![1].replace(/^\//, '');
  const js = readFileSync(resolve(root, script), 'utf8');
  expect(js).toContain('JIt=et({__name:"TodoTool"');
  expect(js).toContain('hzt=et({__name:"TodoCard"');
  await page.addInitScript(theme => localStorage.setItem('kimi-web.color-scheme', theme), theme);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://kimi-240-todo.test') return route.abort();
    const path = url.pathname.slice(1);
    if (!path) return route.fulfill({ contentType: 'text/html', body: html(`
      import {todo,tool,app,node,i18n,icons} from '/${script}';
      i18n.global.locale.value='en';
      const instance=app({data:()=>({todos:${JSON.stringify(items)}}),
        render(){return node(${component === 'todo' ? 'todo' : 'tool'},
          ${component === 'todo' ? '{todos:this.todos}' : "{tool:{id:'todo-tool',name:'TodoList',status:'ok',arg:JSON.stringify({todos:this.todos}),defaultExpanded:false}}"})}}).use(i18n);
      icons(instance);const vm=instance.mount('#sample');window.setTodos=value=>vm.todos=value;
      window.fixtureReady=true;`, `<link rel="stylesheet" href="/${css}">`, theme) });
    if (path === script) return route.fulfill({ contentType: 'text/javascript',
      body: js.replace('Tb.mount("#app");', '') + '\nexport {pzt as todo,XIt as tool,Jk as app,j as node,xm as i18n};export const icons=app=>app.provide(pY,e=>gbt(e)?.component);' });
    if (!path.startsWith('assets/')) return route.abort();
    return route.fulfill({ body: readFileSync(resolve(root, path)), contentType:
      ({'.css':'text/css','.js':'text/javascript','.woff2':'font/woff2'} as Record<string,string>)[extname(path)] ?? 'application/octet-stream' });
  });
  await page.goto('http://kimi-240-todo.test/');
  await page.waitForFunction(() => (window as any).fixtureReady === true);
  await page.evaluate(() => document.fonts.ready);
  if (component === 'tool') await page.locator('.tl-car').click();
}

async function metrics(page: Page, selectors: string[]) {
  // Chrome retains :hover on a background tab. Compare each page in the same
  // foreground, pointer-outside state rather than depending on click order.
  await page.bringToFront();
  await page.mouse.move(0, 790);
  await expect.poll(() => page.locator('#sample :hover').count()).toBe(0);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  return page.evaluate(selectors => selectors.map(selector => Array.from(document.querySelectorAll(selector)).map(el => {
    const s=getComputedStyle(el), r=el.getBoundingClientRect(), root=document.querySelector('#sample')!.getBoundingClientRect();
    return {left:r.left-root.left,top:r.top-root.top,width:r.width,height:r.height,fontFamily:s.fontFamily,fontSize:s.fontSize,lineHeight:s.lineHeight,fontWeight:s.fontWeight,
      color:s.color,gap:s.gap,padding:s.padding,borderWidth:s.borderWidth,
      borderStyle:parseFloat(s.borderTopWidth)>0?s.borderStyle:null,
      borderColor:parseFloat(s.borderTopWidth)>0?s.borderColor:null,borderRadius:s.borderRadius,
      background:s.backgroundColor,textDecoration:s.textDecorationLine,alignItems:s.alignItems};
  })), selectors);
}

// Match the reference component by its existing fingerprint in memory. The
// app renders independently licensed outlines in the same slot. Never put
// upstream path data in a fixture, screenshot diff or source export.
const referenceIconNames = new Map(
  Object.entries(JSON.parse(readFileSync(new URL('../../../apps/desktop/src/uiContract/directDistPresentationAbi.generated.json', import.meta.url), 'utf8')).javascript.iconRegistry as Record<string, {sha256:string}>)
    .map(([name, entry]) => [entry.sha256, name]),
);

function referenceIcon(body: string) {
  const clean = body.replace(/ data-v-[0-9a-f]+=""/gu, '');
  for (const variant of [clean, clean.replace(/><\/(?:path|line|circle|polyline|polygon|rect|ellipse)>/gu, '/>')]) {
    const name = referenceIconNames.get(createHash('sha256').update(variant).digest('hex'));
    if (name) return name;
  }
  return undefined;
}

// A few reference controls render a non-registry inline symbol. Their user
// intent is declared at the call site in DOM order. Never accept an unnamed
// product glyph, even when both implementations have the same box size.
async function iconSlots(page: Page, selector: string, inline: readonly string[] = []) {
  await page.bringToFront();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  const slots = await page.locator(selector).evaluateAll(elements => elements.flatMap(element => {
    const icons = element.matches('svg') ? [element] : [...element.querySelectorAll('svg')];
    return icons.map(svg => {
      const css = getComputedStyle(svg);
      const hasInk = [...svg.querySelectorAll('path,circle,rect,line,polyline,polygon,ellipse')].some(node => {
        const ink = getComputedStyle(node);
        return (ink.fill !== 'none' || ink.stroke !== 'none') && ink.visibility !== 'hidden' && ink.opacity !== '0';
      });
      return {
        name: svg.getAttribute('data-g2-icon-name'),
        spinner: svg.classList.contains('ui-spinner__svg'),
        body: svg.innerHTML,
        viewBox: svg.getAttribute('viewBox'), hasInk,
        width: css.width, height: css.height, color: css.color,
      };
    });
  }));
  let index = 0;
  const measured = slots.map(({body, name, spinner, ...slot}) => {
    const intent = spinner ? 'spinner' : name ?? referenceIcon(body) ?? inline[index++];
    expect(intent, selector).toBeTruthy();
    expect(slot.hasInk, selector).toBe(true);
    return { ...slot, intent };
  });
  expect(index, selector).toBe(inline.length);
  return measured;
}

for (const theme of ['light', 'dark'] as const) {
for (const width of [438, 640, 980, 1440]) {
  test(`2.4.0 Todo dock and tool component geometry at ${width}px ${theme}`, async ({ browser }, info) => {
    const compare = (actual: Awaited<ReturnType<typeof metrics>>, expected: Awaited<ReturnType<typeof metrics>>, component: 'todo' | 'tool') => {
      expect(actual.map(group => group.length)).toEqual(expected.map(group => group.length));
      actual.forEach((group, i) => group.forEach((row, j) => Object.entries(row).forEach(([key, value]) => {
        // Textless flex/grid containers do not paint inherited text styles.
        // Compare those on the actual text leaves; SVG paint is checked below.
        const textGroup = (component === 'todo' ? [1] : [6, 8, 9]).includes(i);
        if (!textGroup && ['fontFamily','fontSize','lineHeight','fontWeight','color','textDecoration'].includes(key)) return;
        const reference = expected[i][j][key as keyof typeof row];
        // Nested Vue inline slots and React blocks can differ by one 1/64px
        // layout quantum. Colors, typography and every non-numeric token stay exact.
        if (typeof value === 'number') expect(value, `group ${i} row ${j} ${key}`).toBeCloseTo(reference as number, 1);
        else expect(value, `group ${i} row ${j} ${key}`).toEqual(reference);
      })));
    };
    const ctx=await browser.newContext({ viewport:{width,height:800}, reducedMotion:'reduce', colorScheme:theme });
    const ref=await ctx.newPage(), main=await ctx.newPage();
    for (const component of ['todo','tool'] as const) {
      await officialTodo240(ref,component,theme); await local(main,component,theme);
      // Both bare fixtures inherit the same app UI typography. The real chat
      // has a separate content font; do not depend on a browser's bare body.
      for (const page of [ref, main]) await page.locator('#sample').evaluate(el => {
        (el as HTMLElement).style.color = 'var(--color-text)';
        (el as HTMLElement).style.font = 'var(--text-base)/var(--leading-normal) var(--font-ui)';
      });
      // Yunbao retains an explicit execution-status tail; compare the new
      // disclosure and panel, not that intentional product-status difference.
      const refSelectors=component==='todo'?['.tc-row','.tc-name','.tc-glyph','.tc-glyph svg']:['.tl-head','.tl-car','.tp','.todo-head','.todo-list','.todo-row','.todo-title','.status-glyph','.todo-current','.todo-count'];
      const mainSelectors=component==='todo'?['.g2-todo-row','.g2-todo-name','.g2-todo-glyph','.g2-todo-glyph svg']:['.tl-head','.tl-car','.g2-tool-todo-panel','.g2-tool-todo-head','.g2-tool-todo-list','.g2-tool-todo-row','.g2-tool-todo-title','.g2-status-glyph','.g2-tool-todo-current','.g2-tool-todo-count'];
      const expected=await metrics(ref,refSelectors), actual=await metrics(main,mainSelectors);
      await info.attach(`${component}-reference.html`,{body:await ref.locator('#sample').innerHTML(),contentType:'text/html'});
      await info.attach(`${component}-${width}-rects.json`,{body:JSON.stringify({expected,actual},null,2),contentType:'application/json'});
      if(JSON.stringify(actual)!==JSON.stringify(expected)) {
        const ancestry=(page:Page,selector:string)=>page.locator(selector).first().evaluate(element=>{
          const result=[];for(let current:Element|null=element;current;current=current.parentElement){
            const css=getComputedStyle(current);result.push({tag:current.tagName,class:current.className,font:css.fontSize,color:css.color});
          }return result;
        });
        await info.attach('tool-ancestry.json',{body:JSON.stringify({main:await ancestry(main,mainSelectors[3]),reference:await ancestry(ref,refSelectors[3])}),contentType:'application/json'});
      }
      compare(actual, expected, component);
      const slots = await iconSlots(ref, component === 'todo' ? '.tc-glyph svg' : '.status-glyph svg');
      if (component === 'todo') {
        // The classic desktop uses an ink check, with no green success tint.
        // Preserve the reference positions, geometry and every other status.
        const check = slots.find(slot => slot.intent === 'circle-check')!;
        expect(check).toBeDefined();
        check.color = await main.locator('.g2-todo-glyph.g-completed').first().evaluate(element => {
          const swatch = document.createElement('span');
          swatch.style.color = 'var(--yunbao-product-ink)';
          element.append(swatch);
          const color = getComputedStyle(swatch).color;
          swatch.remove();
          return color;
        });
      }
      expect(await iconSlots(main, component === 'todo' ? '.g2-todo-glyph svg' : '.g2-status-glyph svg')).toEqual(slots);
      if (component==='tool') {
        await main.locator('.g2-tool-todo-row').first().evaluate(el=>(window as any).originalRow=el);
        await main.locator('.tl-car').click();await ref.locator('.tl-car').click();
        await expect(main.locator('.tl-body')).not.toHaveClass(/open/);
        await expect(ref.locator('.tl-body')).not.toHaveClass(/open/);
        const update=items.map(item=>({...item,status:'done'}));
        await main.evaluate(update=>(window as any).setTodos(update),update);
        await ref.evaluate(update=>(window as any).setTodos(update),update);
        await expect(main.locator('[data-testid="tool-progress-chip"]')).toHaveText('3 / 3');
        await expect(ref.locator('.todo-count')).toHaveText('3 / 3');
        await expect(main.locator('.tl-body')).not.toHaveClass(/open/);
        expect(await main.locator('.g2-tool-todo-row').first().evaluate(el=>el===(window as any).originalRow)).toBe(true);
        await main.locator('.tl-car').click(); await ref.locator('.tl-car').click();
        await expect(main.locator('.tl-body')).toHaveClass(/open/);
        await main.mouse.move(0, 790); await ref.mouse.move(0, 790);
        compare(await metrics(main,mainSelectors), await metrics(ref,refSelectors), component);
      }
      await main.screenshot({path:info.outputPath(`${component}-${width}.png`)});
    }
    await ctx.close();
  });
}
}

test('2.4.0 spinner respects live reduced-motion changes and cleans up', async ({ browser }) => {
  const ctx=await browser.newContext({reducedMotion:'no-preference'});
  const ref=await ctx.newPage(), main=await ctx.newPage();
  await official(ref,'spinner');await local(main,'spinner');
  for (const page of [ref,main]) {
    const timing=await page.locator('.ui-spinner').evaluate(el=>el.getAnimations()[0]?.effect?.getTiming());
    expect(timing?.duration).toBe(850);expect(timing?.iterations).toBe(Infinity);
    await page.emulateMedia({reducedMotion:'reduce'});
    await expect.poll(()=>page.locator('.ui-spinner').evaluate(el=>el.getAnimations({subtree:true}).length)).toBe(0);
    await page.emulateMedia({reducedMotion:'no-preference'});
    await expect.poll(()=>page.locator('.ui-spinner').evaluate(el=>el.getAnimations().length)).toBe(1);
    await page.evaluate(()=>(window as any).unmountFixture());
    await expect(page.locator('.ui-spinner')).toHaveCount(0);
    expect(await page.evaluate(()=>document.getAnimations().length)).toBe(0);
  }
  await ctx.close();
});

test('Todo incremental update retains existing rows and history scroll position', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await local(page, 'tool');
  const history = Array.from({ length: 200 }, (_, index) => ({
    id: `todo-${index}`, title: `检查消息投影 ${index}`, status: 'pending',
  }));
  await page.evaluate(items => (window as any).setTodos(items), history);
  await expect(page.locator('.g2-tool-todo-row')).toHaveCount(200);
  await page.locator('.g2-tool-todo-list').evaluate(el => {
    el.scrollTop = 300;
    (window as any).priorRows = Array.from(el.children);
  });
  const before = await page.locator('.g2-tool-todo-list').evaluate(el => ({
    scrollTop: el.scrollTop, height: el.getBoundingClientRect().height, scrollHeight: el.scrollHeight,
  }));
  await page.evaluate(items => (window as any).setTodos(items), history.map((item, index) => (
    index === 199 ? { ...item, status: 'done' } : item
  )));
  await expect(page.locator('[data-testid="tool-progress-chip"]')).toHaveText('1 / 200');
  const after = await page.locator('.g2-tool-todo-list').evaluate(el => ({
    scrollTop: el.scrollTop, height: el.getBoundingClientRect().height, scrollHeight: el.scrollHeight,
  }));
  expect(after).toEqual(before);
  expect(await page.locator('.g2-tool-todo-list').evaluate(el => (
    Array.from(el.children).every((row, index) => row === (window as any).priorRows[index])
  ))).toBe(true);
  await info.attach('todo-200-row-stability.json', {
    body: JSON.stringify({ fixtureRows: 200, before, after, retainedRows: 200 }), contentType: 'application/json',
  });
});

test('Todo SVG status colors follow live theme changes', async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: 'reduce' });
  const ref = await ctx.newPage(), main = await ctx.newPage();
  await official(ref, 'tool'); await local(main, 'tool');
  for (const theme of ['dark', 'light']) {
    for (const page of [ref, main]) {
      await page.bringToFront();
      await page.evaluate(theme => document.documentElement.dataset.colorScheme = theme, theme);
    }
    await expect(main.locator('html')).toHaveAttribute('data-color-scheme',theme);
    await ref.bringToFront();
    await ref.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const expectedColor = await ref.locator('.status-glyph.s-done').evaluate(el => getComputedStyle(el).color);
    await main.bringToFront();
    await main.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect.poll(()=>main.locator('.g2-status-glyph.s-done').evaluate(el=>({color:getComputedStyle(el).color,animations:document.getAnimations().map(a=>({state:a.playState,timing:a.effect?.getTiming()}))})),{timeout:2000}).toEqual({color:expectedColor,animations:[]});
    expect(await iconSlots(main, '.g2-status-glyph svg')).toEqual(await iconSlots(ref, '.status-glyph svg'));
  }
  await ctx.close();
});

// Measure the painted labels of the approved horizontal map. Full accessible
// titles in the compact map are clipped for sighted users, not link obstacles.
async function expectReadableRecordLinks(root: Locator) {
  await expect.poll(() => root.evaluate(map => {
    const labels = Array.from(map.querySelectorAll('.task-map-tag, .task-dir-node-label, .task-dir-branch-pill'),
      el => ({ label: el.textContent, rect: el.getBoundingClientRect() }));
    if (!labels.length) return 'no visible labels';
    for (const link of map.querySelectorAll<SVGPathElement>('.task-evolution-wires > path, .task-evolution-wires g > path')) {
      const matrix = link.getScreenCTM()!, length = link.getTotalLength();
      for (let d = 0; d < length; d += 2) {
        const {x, y} = link.getPointAtLength(d).matrixTransform(matrix);
        for (const {rect:r, label} of labels) {
          if (x > r.left + 1 && x < r.right - 1 && y > r.top + 1 && y < r.bottom - 1) {
            return [link.dataset.evolutionSplit ?? link.dataset.evolutionReturn ?? link.className.baseVal, label];
          }
        }
      }
    }
    return [];
  }), {timeout: 3000}).toEqual([]);
}

for (const [width, branchCount] of [[438, 2], [900, 2], [1280, 2], [1280, 1]]) test(`task record pending change keeps its branch above the axis and direction compact ${width} ${branchCount} branches`, async ({ page, browserName }, info) => {
  await page.setViewportSize({width,height:1000});
  await page.emulateMedia({reducedMotion:'reduce'});
  const source={key:{kind:'message',run_id:'run-a',message_id:'instruction'},excerpt:'新增材料仅作补充，未核实数字不合并；核对后回到简报。'};
  const statement={text:source.excerpt,basis:'source',sources:[source]};
  const report={summary:statement,instruction:statement,choice:null,result:null,status:'awaiting',evidence_refs:[],remaining_questions:[],return_to_node_id:null,created_revision:2};
  const doc={...taskNotesFixture.document,evolution:{summaries:[],mainline:['goal','change','delivery'],nodes:[
    {id:'goal',kind:'goal',title:'比较方案，保留出处',origin_node_id:null,reports:[report]},
    {id:'change',kind:'turn',title:'改为面向负责人的两页简报',origin_node_id:null,reports:[report]},
    {id:'returned',kind:'branch',title:'核对追加材料的数据口径',origin_node_id:'change',reports:[{...report,return_to_node_id:'delivery'}]},
    ...(branchCount===2?[{id:'open',kind:'branch',title:'补访负责人，核对决策重点',origin_node_id:'change',reports:[report]}]:[]),
    {id:'delivery',kind:'stage',title:'简报初稿已整理，等待确认',origin_node_id:null,reports:[report]},
  ]}};
  await page.addInitScript(doc=>{(window as any).recordServerDocument=doc;(window as any).recordLocateResult=true;(window as any).taskRecordsUseHost=true;(window as any).taskRecordsRealLayout=true;},doc);
  await local(page,'task-notes',width===438?'dark':'light','zh');
  await page.locator('#sample').evaluate(el=>{(el as HTMLElement).style.width='100%';});
  await page.getByRole('button',{name:/打开任务记录/}).click();
  if(width>=900)await page.locator('.g2-workspace-panel').getByRole('button',{name:/^(Expand|展开)$/}).click();
  const graph=page.getByRole('region',{name:'主线概览',exact:true});
  await expect(graph.locator('path[data-evolution-split="returned"]')).toHaveCount(1);
  // A change and its first recorded branch read left-to-right on one lane.
  // Connected SVG endpoints alone do not catch the former staircase layout.
  await expect.poll(()=>graph.evaluate(root=>{
    const point=(id:string)=>root.querySelector(`[data-evolution-node="${id}"] .task-evolution-mark`)!.getBoundingClientRect();
    const change=point('change'),branch=point('returned'),delivery=point('delivery');
    const goal=point('goal');
    return change.top < goal.top && branch.bottom < change.top && branch.left > change.right && delivery.left > branch.right
      && (root.scrollWidth <= root.clientWidth + 1);
  })).toBe(true);
  await graph.screenshot({path:info.outputPath(`pending-overview-${width}.png`)});
  if(width===438){
    await graph.focus();
    // Traverse actual controls, without locator.focus() auto-scrolling the
    // endpoint. macOS WebKit uses Option+Tab to include buttons.
    const nodeCount=await graph.locator('[data-evolution-node]').count();
    for(let i=0;i<nodeCount;i++){
      await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
    }
    await expect(graph.locator('[data-evolution-node="delivery"]')).toBeFocused();
    writeFileSync(info.outputPath('keyboard-endpoint.json'),JSON.stringify(await graph.evaluate(root=>{
      const endpoint=root.querySelector('[data-evolution-node="delivery"]')!;
      return {scrollLeft:root.scrollLeft,scrollWidth:root.scrollWidth,clientWidth:root.clientWidth,
        frame:root.getBoundingClientRect().toJSON(),node:endpoint.getBoundingClientRect().toJSON(),
        active:document.activeElement===endpoint};
    }),null,2));
    await graph.screenshot({path:info.outputPath('keyboard-endpoint.png')});
    await expect.poll(()=>graph.evaluate(root=>{
      const frame=root.getBoundingClientRect();
      const endpoint=root.querySelector('[data-evolution-node="delivery"]')!.getBoundingClientRect();
      return Math.max(0,frame.left-endpoint.left,endpoint.right-frame.right);
    })).toBeLessThanOrEqual(1);
    for(let i=1;i<nodeCount;i++){
      await page.keyboard.press(browserName === 'webkit' ? 'Alt+Shift+Tab' : 'Shift+Tab');
    }
    await expect(graph.locator('[data-evolution-node="goal"]')).toBeFocused();
    await expect.poll(()=>graph.evaluate(root=>{
      const frame=root.getBoundingClientRect();
      const goal=root.querySelector('[data-evolution-node="goal"]')!.getBoundingClientRect();
      return Math.max(0,frame.left-goal.left,goal.right-frame.right);
    })).toBeLessThanOrEqual(1);
  }
  expect((await graph.boundingBox())!.height).toBeLessThan(branchCount===1?320:480);
  await expect.poll(()=>graph.evaluate(root=>{
    const axis=root.querySelector<SVGPathElement>('.task-evolution-main-wire')!;
    const axisY=axis.getPointAtLength(0).matrixTransform(axis.getScreenCTM()!).y;
    return [...root.querySelectorAll<SVGPathElement>('path[data-evolution-split]')].every(path=>{
      for(let i=0;i<=100;i++)if(path.getPointAtLength(path.getTotalLength()*i/100).matrixTransform(path.getScreenCTM()!).y>=axisY-1)return false;
      return true;
    });
  })).toBe(true);
  await expect(graph.locator('path[data-evolution-pending="change"]')).toHaveCount(1);
  await expect(graph.locator('path[data-evolution-return="returned"]')).toHaveCount(1);
  await expect(graph.locator('path[data-evolution-return="open"]')).toHaveCount(0);
  await expectReadableRecordLinks(graph);
  await page.getByRole('tab',{name:'脉络',exact:true}).click();
  const direction=page.locator('.task-evolution[data-view="direction"]');
  const cards=direction.locator('.task-evolution-card');
  await expect(cards).toHaveCount(3+branchCount);
  const layout=await direction.evaluate(root=>({
    width:root.querySelector('.task-evolution-map')!.getBoundingClientRect().width,
    heights:[...root.querySelectorAll('.task-evolution-card')].map(el=>el.getBoundingClientRect().height),
    height:root.querySelector('.task-evolution-map')!.getBoundingClientRect().height,
    overflow:root.scrollWidth>root.clientWidth,
  }));
  await info.attach('collapsed-layout',{body:JSON.stringify(layout),contentType:'application/json'});
  writeFileSync(info.outputPath('collapsed-layout.json'),JSON.stringify(layout,null,2));
  expect(layout.overflow).toBe(false);
  await expectReadableRecordLinks(direction);
  await expect(direction.locator('.task-dir-branch-pill')).toHaveCount(branchCount);
  // Long names may elide; short state labels and adjacent pills never clip.
  expect(await direction.locator('.task-dir-branch-meta').evaluateAll(labels =>
    labels.every(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1))).toBe(true);
  if(width>=900){expect(layout.width).toBeLessThanOrEqual(1020);expect(Math.max(...layout.heights)).toBeLessThan(140);expect(layout.height).toBeLessThan(700);}
  await direction.locator('.task-evolution-map').screenshot({path:info.outputPath(`compact-direction-${width}.png`)});
  const branch=direction.locator('[data-evolution-node="returned"]');
  await branch.focus();await page.keyboard.press('Enter');
  await expect(branch).toHaveAttribute('aria-expanded','true');
  await expect(direction.getByText(source.excerpt,{exact:true}).first()).toBeVisible();
  await expect(direction.locator('[data-evolution-source-of="returned"]')).toBeVisible();
  const flow = direction.locator('.task-branch-flow-visual');
  const stops = await flow.locator('.task-flow-chip').evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().toJSON()));
  expect(stops).toHaveLength(3);
  // Each leg has a stable relation, never an arrow pointing into empty space.
  if (width <= 438) {
    expect(stops[1].top).toBeGreaterThan(stops[0].bottom);
    expect(stops[2].top).toBeGreaterThan(stops[1].bottom);
    await expect(flow.locator('.task-flow-arrow')).toHaveCount(0);
  } else {
    expect(stops[1].left).toBeGreaterThan(stops[0].right);
    expect(stops[2].left).toBeGreaterThan(stops[1].right);
  }
  await expect(direction.locator('path[data-evolution-return="returned"]')).toHaveCount(1);
  await direction.locator('.task-evolution-map').screenshot({path:info.outputPath(`expanded-direction-${width}.png`)});
  expect(await direction.evaluate(root=>root.scrollWidth>root.clientWidth)).toBe(false);
  await page.keyboard.press('Enter');await expect(branch).toHaveAttribute('aria-expanded','false');
});

for (const [width, returnTarget] of [[438, 'delivery'], [1280, 'delivery'], [1280, 'goal']] as const) test(`task overview branch lanes show grounded returns without crossing labels ${width} to ${returnTarget}`, async ({ page }, info) => {
  await page.setViewportSize({width,height:1000});
  await page.emulateMedia({reducedMotion:'reduce'});
  const source={key:{kind:'message',run_id:'run-a',message_id:'instruction'},excerpt:'核对后回到交付，仍需验收'};
  const statement={text:'核对后回到交付，仍需验收',basis:'source',sources:[source]};
  const report={summary:statement,instruction:statement,choice:null,result:null,status:'awaiting',evidence_refs:[],remaining_questions:[],return_to_node_id:null,created_revision:2};
  const longTitle='核对追加材料的统计周期及服务范围，保留尚未确认的差异，不以另一个项目的承诺替代本项目依据。'.repeat(2);
  const doc={...taskNotesFixture.document,evolution:{summaries:[],mainline:['goal','delivery'],nodes:[
    {id:'goal',kind:'goal',title:'比较方案，保留来源',origin_node_id:null,reports:[report]},
    {id:'returned',kind:'branch',title:longTitle,origin_node_id:'goal',reports:[{...report,return_to_node_id:returnTarget}]},
    {id:'open',kind:'branch',title:'继续等待负责人确认',origin_node_id:'goal',reports:[report]},
    {id:'delivery',kind:'stage',title:'回到简报交付，尚未验收',origin_node_id:null,reports:[report]},
  ]}};
  await page.addInitScript(doc=>{(window as any).recordServerDocument=doc;(window as any).recordLocateResult=true;(window as any).taskRecordsUseHost=true;(window as any).taskRecordsRealLayout=true;},doc);
  await local(page,'task-notes',width===438?'dark':'light','zh');
  await page.locator('#sample').evaluate(el=>{(el as HTMLElement).style.width='100%';});
  await page.getByRole('button',{name:/打开任务记录/}).click();
  if(width===1280)await page.locator('.g2-workspace-panel').getByRole('button',{name:/^(Expand|展开)$/}).click();
  await expect.poll(async()=>(await page.locator('.task-record-detail').boundingBox())!.width).toBeGreaterThan(width===1280?1000:350);
  const graph=page.getByRole('region',{name:'主线概览',exact:true});
  await expect(graph.locator('path[data-evolution-return="returned"]')).toHaveCount(1);
  await expect(graph.locator('path[data-evolution-return="open"]')).toHaveCount(0);
  await expect.poll(()=>graph.evaluate((root, target)=>{
    const wire=root.querySelector<SVGPathElement>('path[data-evolution-return="returned"]')!;
    const point=wire.getPointAtLength(wire.getTotalLength()).matrixTransform(wire.getScreenCTM()!);
    const mark=root.querySelector(`[data-evolution-node="${target}"] .task-evolution-mark`)!.getBoundingClientRect();
    return Math.hypot(point.x-mark.left-mark.width/2,point.y-mark.top-mark.height/2);
  },returnTarget)).toBeLessThan(1);

  await expect(graph.getByRole('button',{name:/定位聊天/})).toHaveCount(0);
  await expect(graph.locator('[data-evolution-node="returned"]')).toContainText(longTitle);
  await expect(graph.locator('[data-evolution-node="returned"]')).toHaveAccessibleName(new RegExp(longTitle));
  await expect(graph.locator('[data-evolution-node="returned"] .task-map-tag')).toHaveText('支线 1');
  await graph.screenshot({path:info.outputPath(`overview-branches-${width}.png`)});
  await expectReadableRecordLinks(graph);
  await graph.locator('[data-evolution-node="returned"]').focus();await page.keyboard.press('Enter');
  await expect(page.getByRole('tab',{name:'脉络',exact:true})).toHaveAttribute('aria-selected','true');
  const node=page.locator('.task-evolution[data-view="direction"] [data-evolution-node="returned"]');
  await expect(node).toHaveAttribute('aria-expanded','true');
  await expect(node).toHaveAttribute('title',longTitle);
  await expect(page.getByRole('region',{name:'当前阶段经过'}).locator('.task-desk-title')).toHaveText(longTitle);
  await expect(page.locator('[data-evolution-source-of="returned"]')).toBeVisible();
  await expect(page.locator('.task-evolution[data-view="direction"] path[data-evolution-return="returned"]')).toHaveCount(1);
});

for (const width of [438, 1760]) test(`task overview preserves adjacent branch groups and their own split points ${width}`, async ({ page }, info) => {
  await page.setViewportSize({width,height:1100});
  await page.emulateMedia({reducedMotion:'reduce'});
  const source={key:{kind:'message',run_id:'run-a',message_id:'instruction'},excerpt:'保留出处，先核对数据，再补充建议。'};
  const statement={text:source.excerpt,basis:'source',sources:[source]};
  const report={summary:statement,instruction:statement,choice:null,result:null,status:'awaiting',evidence_refs:[],remaining_questions:[],return_to_node_id:null,created_revision:2};
  const doc={...taskNotesFixture.document,evolution:{summaries:[],mainline:['goal','data-change','audience-change','delivery'],nodes:[
    {id:'goal',kind:'goal',title:'比较方案，保留出处',origin_node_id:null,reports:[report]},
    {id:'data-change',kind:'turn',title:'补充访谈数据',origin_node_id:null,reports:[report]},
    {id:'data-branch',kind:'branch',title:'核对追加访谈材料与原项目数据的可比口径',origin_node_id:'data-change',reports:[{...report,return_to_node_id:'delivery'}]},
    {id:'audience-change',kind:'turn',title:'改为负责人简报',origin_node_id:null,reports:[report]},
    {id:'audience-branch',kind:'branch',title:'重排两页负责人简报并核对尚未确认的条件',origin_node_id:'audience-change',reports:[{...report,return_to_node_id:'delivery'}]},
    {id:'delivery',kind:'stage',title:'简报待确认',origin_node_id:null,reports:[report]},
  ]}};
  await page.addInitScript(text=>{(window as any).recordExecutionMessages=[
    {id:'instruction',agent:'User',text},
    {id:'reply',agent:'云宝',text:'保留差异并列出待确认项。',turnId:'instruction'},
  ];},source.excerpt);
  await page.addInitScript(doc=>{(window as any).recordServerDocument=doc;(window as any).recordLocateResult=true;(window as any).taskRecordsUseHost=true;(window as any).taskRecordsRealLayout=true;},doc);
  await local(page,'task-notes',width===438?'dark':'light','zh');
  await page.locator('#sample').evaluate(el=>{(el as HTMLElement).style.width='100%';});
  await page.getByRole('button',{name:/打开任务记录/}).click();
  if(width>900)await page.locator('.g2-workspace-panel').getByRole('button',{name:/^(Expand|展开)$/}).click();
  const graph=page.getByRole('region',{name:'主线概览',exact:true});
  await expect.poll(()=>graph.evaluate(root=>{
    const point=(id:string)=>root.querySelector(`[data-evolution-node="${id}"] .task-evolution-mark`)!.getBoundingClientRect();
    const axis=point('goal').top;
    return ['data', 'audience'].every(id => {
      const change=point(id+'-change'), split=point(id+'-branch');
      return split.bottom<change.top&&change.top<axis&&split.left>change.right;
    });
  })).toBe(true);
  for (const id of ['data', 'audience']) {
    await expect(graph.locator('path[data-evolution-split="'+id+'-branch"]')).toHaveAttribute('data-origin-node',id+'-change');
  }
  await expect(graph.locator('[data-evolution-node="data-branch"] .task-map-tag')).toHaveText('1 轮');
  expect((await graph.boundingBox())!.height).toBeLessThan(480);
  await expect(graph.locator('path[data-evolution-return="audience-branch"]')).toHaveCount(1);
  await expectReadableRecordLinks(graph);
  // The earlier branch also lands at delivery. Its arc must clear the
  // later split, even where no text would reveal the incorrect crossing.
  await expect.poll(()=>graph.evaluate(root=>{
    const prior=root.querySelector<SVGPathElement>('path[data-evolution-return="data-branch"]')!;
    const later=root.querySelector<SVGPathElement>('path[data-evolution-split="audience-branch"]')!;
    const end=later.getPointAtLength(later.getTotalLength());
    const start=later.getPointAtLength(0);
    for(let d=0;d<prior.getTotalLength();d+=1) {
      const p=prior.getPointAtLength(d);
      if(p.x >= start.x && p.x <= end.x && p.y >= end.y-4) return false;
    }
    return true;
  }), {timeout:3000}).toBe(true);
  await graph.locator('.task-evolution-map').screenshot({path:info.outputPath(`balanced-overview-${width}.png`)});
  if(width===438){
    // Exercise the reader's actual scroll surface, not Playwright's implicit
    // scroll-into-view before clicking an otherwise clipped endpoint.
    await graph.hover();
    await page.mouse.wheel(2000,0);
    const endpointReading=()=>graph.evaluate(root=>{
      const frame=root.getBoundingClientRect();
      const endpoint=root.querySelector('[data-evolution-node="delivery"]')!.getBoundingClientRect();
      return {scrollLeft:root.scrollLeft,scrollWidth:root.scrollWidth,clientWidth:root.clientWidth,
        frame:{left:frame.left,right:frame.right},endpoint:{left:endpoint.left,right:endpoint.right},
        clipped:Math.max(0,frame.left-endpoint.left,endpoint.right-frame.right)};
    });
    await expect.poll(async()=>(await endpointReading()).clipped).toBeLessThanOrEqual(1);
    writeFileSync(info.outputPath('endpoint-reading.json'),JSON.stringify(await endpointReading(),null,2));
    await graph.screenshot({path:info.outputPath('overview-right-endpoint-438.png')});
  }
  await graph.locator('[data-evolution-node="audience-branch"]').focus();await page.keyboard.press('Enter');
  await expect(page.getByRole('tab',{name:'脉络',exact:true})).toHaveAttribute('aria-selected','true');
  await expect(page.locator('.task-evolution[data-view="direction"] [data-evolution-node="audience-branch"]')).toHaveAttribute('aria-expanded','true');
  await expectReadableRecordLinks(page.locator('.task-direction-graph'));
  await expect(page.locator('[data-evolution-source-of="audience-branch"]')).toBeVisible();
});

for (const width of [438, 1280]) test(`task overview stays bounded through long history and opens omitted work ${width}`, async ({ page, browserName }, info) => {
  await page.setViewportSize({width,height:1000});
  await page.emulateMedia({reducedMotion:'reduce'});
  const source={key:{kind:'message',run_id:'run-a',message_id:'instruction'},excerpt:'保留出处，核对完成后回到简报，未核实的材料不合并。'};
  const statement={text:source.excerpt,basis:'source',sources:[source]};
  const report={summary:statement,instruction:statement,choice:null,result:null,status:'awaiting',evidence_refs:[],remaining_questions:[],return_to_node_id:null,created_revision:2};
  const evolution:any={summaries:[],mainline:['goal'],nodes:[{id:'goal',kind:'goal',title:'交付有依据的简报',origin_node_id:null,reports:[report]}]};
  for(let index=1;index<=24;index++){
    evolution.mainline.push(`change-${index}`,`result-${index}`);
    evolution.nodes.push(
      {id:`change-${index}`,kind:'turn',title:`补充第 ${index} 组材料`,origin_node_id:null,reports:[report]},
      {id:`branch-${index}`,kind:'branch',title:`核对第 ${index} 组口径`,origin_node_id:`change-${index}`,reports:[{...report,return_to_node_id:`result-${index}`}]},
      {id:`result-${index}`,kind:'stage',title:`简报第 ${index} 次更新`,origin_node_id:null,reports:[report]},
    );
  }
  const doc={...taskNotesFixture.document,evolution};
  await page.addInitScript(doc=>{(window as any).recordServerDocument=doc;(window as any).recordLocateResult=true;(window as any).taskRecordsUseHost=true;(window as any).taskRecordsRealLayout=true;},doc);
  await local(page,'task-notes',width===438?'dark':'light','zh');
  await page.locator('#sample').evaluate(el=>{(el as HTMLElement).style.width='100%';});
  await page.getByRole('button',{name:/打开任务记录/}).click();
  if(width>900)await page.locator('.g2-workspace-panel').getByRole('button',{name:/^(Expand|展开)$/}).click();
  const graph=page.getByRole('region',{name:'主线概览',exact:true});
  await expect(graph.locator('[data-evolution-node]')).toHaveCount(7);
  await expect(graph.locator('[data-evolution-node="goal"]')).toHaveCount(1);
  await expect(graph.locator('[data-evolution-node="result-24"]')).toHaveCount(1);
  await expect(graph.locator('path[data-evolution-return="branch-23"]')).toHaveAttribute('data-return-target','result-23');
  expect((await graph.boundingBox())!.height).toBeLessThan(480);
  const layout=await graph.evaluate(root=>({width:root.scrollWidth,height:root.clientHeight,background:getComputedStyle(root.closest('.task-map-shell')!).backgroundImage}));
  expect(layout.width).toBeLessThanOrEqual(1480);
  expect(layout.background).toContain('radial-gradient');
  writeFileSync(info.outputPath('bounded-layout.json'),JSON.stringify(layout,null,2));
  await graph.screenshot({path:info.outputPath(`bounded-overview-${width}.png`)});
  // The condensed drawing keeps the complete saved record reachable through the original reader.
  await page.getByRole('button',{name:'另 66 处记录 · 查看完整脉络',exact:true}).click();
  await expect(page.getByRole('tab',{name:'脉络',exact:true})).toHaveAttribute('aria-selected','true');
  const older=page.locator('.task-evolution[data-view="direction"] [data-evolution-node="branch-1"]');
  await older.click();
  await expect(older).toHaveAttribute('aria-expanded','true');
  await expect(page.locator('[data-evolution-source-of="branch-1"]')).toBeVisible();
  await page.getByRole('tab',{name:'概况',exact:true}).click();
  await expect(graph.locator('[data-evolution-node]')).toHaveCount(7);
  await expect(graph.locator('[data-evolution-node="branch-1"]')).toHaveCount(1);
  await expect(graph.locator('[data-evolution-node="branch-23"]')).toHaveCount(0);
  await expect(graph.locator('[data-evolution-node="result-24"]')).toHaveCount(1);
  await expect.soft(page.getByRole('button',{name:/查看完整脉络/})).toHaveCount(1,{timeout:1000});
  await page.getByRole('tab',{name:'复盘',exact:true}).click();
  const rail=page.locator('.task-evolution-review-list');
  const selected=rail.locator('[aria-pressed="true"]');
  await expect(selected).toContainText('核对第 1 组口径');
  await expect.soft(selected).toBeInViewport({ratio:0.97,timeout:1400});
  const analyze=page.getByRole('button',{name:'分析这一段'});
  await expect(analyze).toBeVisible();
  expect.soft((await analyze.boundingBox())!.height).toBeGreaterThanOrEqual(30);
  if(width===438){
    await rail.evaluate(el=>{el.style.width='235px';});
    await expect(selected).toBeInViewport({ratio:0.97,timeout:1400});
    await rail.locator('button').first().focus();
    await expect(rail.locator('button').first()).toBeInViewport({ratio:0.97});
    const nextControl = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
    await page.keyboard.press(nextControl);
    await page.keyboard.press(nextControl);
    await expect(selected).toBeFocused();
    await expect(selected).toBeInViewport({ratio:0.97});
  }
  expect(await page.evaluate(()=>(window as any).recordServerDocument.evolution.nodes.length)).toBe(73);
});

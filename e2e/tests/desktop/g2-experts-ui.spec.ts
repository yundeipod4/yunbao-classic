import { expect, test, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const exampleRoot = new URL('../../../services/orchestrator/src/expert_examples/', import.meta.url);

test('selected expert chip removes only the role and preserves the shared draft', async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/expert-chip-fixture', route => route.fulfill({ contentType: 'text/html', body: `
  <!doctype html><html><meta charset="utf-8"><body><main id="sample" class="g2-app-root" style="padding:24px;background:var(--color-bg)"></main><script type="module">
  import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
  window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
  await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
  const {ExpertDockControl}=await import('/src/components/chat/ExpertDockControl.tsx');
  const {useExpertSelection}=await import('/src/components/chat/useExpertSelection.ts');
  const {updateComposerDraft,readComposerDraft}=await import('/src/services/composerDraft.ts');
  updateComposerDraft('chip-test',d=>({...d,inputValue:'核对追加日志，保留原稿',expertId:'research'}));
  window.readDraft=()=>readComposerDraft('chip-test');window.commands=[];
  function App(){const [loading,setLoading]=React.useState(false);window.setExpertLoading=setLoading;
  const [error,setError]=React.useState(null);window.setExpertError=setError;
  const role=useExpertSelection({runId:'chip-test',registered:false,disabledReason:null,commands:{selectExpert:()=>window.commands.push('unexpected')}});
  return React.createElement(ExpertDockControl,{controls:{scope:'chip-test',agents:[{id:'research',name:'云宝天翼云科研助手专家',profileKind:'expert',avatar:'yunbao-form:f_03'}],
  selectedId:role.selectedId,running:false,loading,busy:role.busy,error:error??role.error,notice:null,disabledReason:null,favoriteIds:[],skillKeys:[],
  onSelect:role.select,onRefresh:()=>{},onInspect:()=>{},onBrowse:()=>{},onFavorite:()=>{},onPrepareTeam:()=>{},onAuthor:()=>true}});}
  createRoot(document.getElementById('sample')).render(React.createElement(App));</script></body></html>` }));
  await page.goto(`${process.env.YUNBAO_EXPERTS_TEST_URL ?? 'http://127.0.0.1:3000'}/expert-chip-fixture`);
  const remove = page.getByRole('button', { name: '移除专家', exact: true });
  await expect(remove).toBeVisible();
  await expect.poll(() => remove.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => document.documentElement.dataset.colorScheme = value, theme);
    await page.setViewportSize({ width: 480, height: 620 });
    await remove.focus();
    await expect(page.locator('.g2-expert-remove__icon')).toHaveCSS('opacity', '1');
    await expect(page.getByRole('tooltip')).toContainText('移除专家');
    await page.screenshot({ path: testInfo.outputPath(`expert-chip-${theme}.png`) });
  }
  await remove.press('Enter');
  await expect(page.getByRole('button', { name: '选专家', exact: true })).toBeFocused();
  expect(await page.evaluate(() => (window as any).readDraft().inputValue)).toBe('核对追加日志，保留原稿');
  expect(await page.evaluate(() => (window as any).readDraft().expertId)).toBeNull();
  expect(await page.evaluate(() => (window as any).commands)).toEqual([]);
  await page.reload();
  await expect(remove).toBeVisible();
  await page.evaluate(() => Object.assign(document.getElementById('sample')!.style, {position:'fixed',bottom:'24px',top:'auto',left:'24px',padding:'0',minHeight:'0',height:'auto'}));
  await page.screenshot({ path: testInfo.outputPath('expert-chip-selected.png') });
  await page.getByRole('button', { name: '专家：云宝天翼云科研助手专家', exact: true }).click();
  await expect(page.getByRole('menu', { name: '选择专家' })).toBeVisible();
  const menu = page.getByRole('menu', { name: '选择专家' });
  await expect(menu.locator('[aria-current="true"]')).toBeFocused();
  await expect(menu.getByText('切换专家', { exact: true })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: '回到普通对话' })).toBeVisible();
  const before = await menu.boundingBox();
  await page.evaluate(() => (window as any).setExpertLoading(true));
  await expect(menu.getByRole('status')).toContainText('正在刷新');
  const refreshing = await menu.boundingBox();
  expect(Math.abs(refreshing!.height - before!.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(refreshing!.y - before!.y)).toBeLessThanOrEqual(1);
  await page.evaluate(() => (window as any).setExpertLoading(false));
  await page.evaluate(() => (window as any).setExpertError('暂时无法刷新，保留当前专家列表。'));
  await expect.poll(async () => {
    const bounds = await menu.boundingBox();
    const anchor = await page.locator('.g2-expert-trigger').boundingBox();
    return Math.abs(anchor!.y - bounds!.y - bounds!.height - 4);
  }).toBeLessThanOrEqual(1);
  await page.evaluate(() => (window as any).setExpertError(null));
  await expect.poll(async () => {
    const bounds = await menu.boundingBox();
    const anchor = await page.locator('.g2-expert-trigger').boundingBox();
    return Math.abs(anchor!.y - bounds!.y - bounds!.height - 4);
  }).toBeLessThanOrEqual(1);
  await page.screenshot({path:testInfo.outputPath('expert-switch-menu.png')});
  await remove.click();
  await expect(page.getByRole('menu', { name: '选择专家' })).toHaveCount(0);
  await expect(remove).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).readDraft().inputValue)).toBe('核对追加日志，保留原稿');
  expect(errors).toEqual([]);
});
const exampleManifest = JSON.parse(readFileSync(new URL('pack.json', exampleRoot), 'utf8'));
const examplePreview = {
  source_path: '/test/yunbao-examples', package_id: exampleManifest.id,
  version: exampleManifest.version, license: exampleManifest.license,
  source: { path: '/test/yunbao-examples', files: [], archive_size: null, archive_modified_ns: null },
  roles: exampleManifest.agents.map((path: string) => {
    const [, header, core] = readFileSync(new URL(path, exampleRoot), 'utf8').split('---', 3);
    return { path, name: header.match(/^name: (.+)$/m)?.[1], description: header.match(/^description: (.+)$/m)?.[1],
      markdownDoc: core.trim(), defaults: exampleManifest.expert_defaults[path],
      method_paths: [], unresolved_methods: [], unmapped_fields: [], copy_allowed: true, existing_agent_id: null };
  }),
  skills: [], unmapped_fields: [],
};

async function memberProcessFixture(page: Page, initialFailure = false) {
  page.setDefaultTimeout(10_000);
  const errors: string[] = [], unexpectedApi: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', route => {
    if (new URL(route.request().url()).pathname === '/api/preferences/language') {
      return route.fulfill({ json: { active_language: 'zh' } });
    }
    unexpectedApi.push(route.request().url());
    return route.abort();
  });
  await page.route('**/member-process-fixture', route => route.fulfill({ contentType: 'text/html', body: `
  <!doctype html><html><meta charset="utf-8"><body><main id="sample" class="g2-app-root" style="height:100vh;display:flex"></main><script type="module">
  import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
  window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
  await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
  const {RightPanel}=await import('/src/components/RightPanel.tsx');
  const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
  const {createEmptyYunbaoRunSnapshot}=await import('/src/services/yunbaoRuntimePort.ts');
  const {createInMemoryYunbaoRuntimePort}=await import('/src/services/inMemoryYunbaoRuntimePort.ts');
  const {createTaskRoutedYunbaoRuntimePort}=await import('/src/services/yunbaoRuntimeComposition.ts');
  const target={runId:'native-member',executionId:'execution-a',invocationId:'member-a'};
  const longText='当前成员正文\\n\\n'+Array.from({length:32},(_,i)=>'第'+(i+1)+'项成员记录：按原来源核验完整过程，保持已读位置。').join('\\n\\n');
  const source={runId:target.runId,missionId:'mission',workspacePath:'/fixture/project',scope:{kind:'invocation',invocationId:'member-a'},
    execution:{executionId:'execution-a',rootInvocationId:'lead',status:'running',lastAppliedSequence:12},
    invocations:[{invocationId:'member-a',contextId:'member-context',status:'running'}],
    histories:[{invocationId:'member-a',contextId:'member-context',messages:[
      {sequence:1,runId:'same-model-run',message:{role:'user',content:'成员原始输入，不是人类发言',timestamp:100}},
      {sequence:5,runId:'same-model-run',textOrdinalStart:{assistant:1,thinking:0},message:{role:'assistant',timestamp:2000,stopReason:'toolUse',content:[
        {type:'thinking',thinking:'成员原始思考'}, {type:'text',text:longText},
        {type:'toolCall',id:'tool-a',name:'Read',arguments:{file_path:'/fixture/project/member.md'}},
      ]}},
      {sequence:6,runId:'same-model-run',message:{role:'toolResult',toolCallId:'tool-a',toolName:'Read',isError:false,timestamp:2100,
        content:[{type:'text',text:'完整工具结果\\n'+Array.from({length:800},(_,i)=>'完整原始工具记录 '+i).join('\\n')+'\\nTOOL_END_MARKER'}]}},
    ]}],memberPage:{nextBeforeCursor:'earlier-member',complete:false,replayAnchors:[{contextId:'member-context',runId:'same-model-run',sequence:5,timestamp:2000,assistantAfter:2,thinkingAfter:1}]},
    pendingInteraction:null,issues:[]};
  const root={...structuredClone(source),scope:{kind:'root'},execution:{...source.execution,status:'succeeded'},
    invocations:[{invocationId:'lead',contextId:'root-context',status:'succeeded'}],
    histories:[{invocationId:'lead',contextId:'root-context',messages:[{sequence:1,runId:'root-model',message:{role:'assistant',timestamp:1,stopReason:'stop',content:[{type:'text',text:'ROOT_SECRET'}]}}]}]};
  window.memberReads=[];window.memberWatchers=[];window.memberOpens=[];window.memberStops=[];window.memberFiles=[];
  window.failNextRead=${initialFailure};window.failNextPage=false;window.pendingPage=null;
  const clone=value=>structuredClone(value);
  const port=createTaskRoutedYunbaoRuntimePort({clutchPort:createInMemoryYunbaoRuntimePort(createEmptyYunbaoRunSnapshot('legacy')),
    readRuntimeIdentity:async id=>({run_id:id,runtime:'pragma',runtime_ref:{runtime:'pragma',missionId:'mission',workspacePath:'/fixture/project'}}),
    readPragmaSource:async(id,signal,cursor,scope)=>{
      if(!scope)return clone(root);window.memberReads.push({id,cursor,scope});
      if(window.failNextRead){window.failNextRead=false;throw Error('成员来源暂不可读')}
      if(cursor){if(window.failNextPage){window.failNextPage=false;throw Error('较早页暂不可读')}
        return new Promise(resolve=>window.pendingPage={resolve,signal})}
      if(scope.invocationId==='member-b'){const other=clone(source);other.scope.invocationId='member-b';
        other.invocations=[{invocationId:'member-b',contextId:'b-context',status:'succeeded'}];
        other.histories=[{invocationId:'member-b',contextId:'b-context',messages:[{sequence:1,runId:'b-model',message:{role:'assistant',timestamp:1,stopReason:'stop',content:[{type:'text',text:'B_MEMBER_ONLY'}]}}]}];
        other.memberPage={nextBeforeCursor:null,complete:true,replayAnchors:[]};return other}
      return clone(source);
    },observePragmaSource:async(id,signal,send,scope)=>new Promise(resolve=>{
      window.memberWatchers.push({signal,send,scope,resolve});signal.addEventListener('abort',resolve,{once:true});
    })});
  await port.commands.prepareRunSwitch(target.runId);await port.commands.connect(target.runId);const rootSnapshot=port.getSnapshot();
  window.rootUnchanged=()=>port.getSnapshot()===rootSnapshot;
  const open=async(t,signal,send)=>{window.memberOpens.push({target:t,signal});return port.openMemberProcess(t,signal,send)};
  window.memberSeal=()=>{source.invocations[0].status='succeeded';source.invocations[0].terminalText='成员最终结果\\n\\n|项目|核查|\\n|---|---|\\n|原始来源|准确|';
    source.histories[0].messages.push({sequence:9,runId:'same-model-run',textOrdinalStart:{assistant:2,thinking:1},
      message:{role:'assistant',timestamp:3000,stopReason:'stop',content:[{type:'text',text:'成员最终结果\\n\\n|项目|核查|\\n|---|---|\\n|原始来源|准确|'}]}});
    const w=window.memberWatchers.at(-1);w.send({kind:'source',value:clone(source)});w.send({kind:'done',value:{status:'succeeded'}});w.resolve()};
  window.memberStream=()=>{const send=window.memberWatchers.at(-1).send;
    const value={executionId:'execution-a',invocationId:'member-a',contextId:'member-context',runId:'same-model-run',source:{kind:'runtime'},channel:'message',occurredAt:'2026-10-08T01:00:00Z'};
    send({kind:'output',value:{...value,sourceEventId:'stream-anchor',value:clone(source.histories[0].messages[1].message)}});
    send({kind:'output',value:{...value,sourceEventId:'stream-one',delta:'成员最终'}})};
  window.memberDisconnect=()=>window.memberWatchers.at(-1).send({kind:'error',error:{code:'lost',message:'成员观察断开，已读内容保留'}});
  window.memberReleasePage=()=>{const earlier=clone(source);earlier.histories[0].messages=[{sequence:2,runId:'same-model-run',textOrdinalStart:{assistant:0,thinking:0},
    message:{role:'assistant',timestamp:500,content:[{type:'text',text:'更早完整过程\\n\\n'+Array.from({length:12},(_,i)=>'更早项 '+i).join('\\n\\n')}]}}];
    earlier.memberPage={nextBeforeCursor:null,complete:true,replayAnchors:[]};window.pendingPage.resolve(earlier)};
  function Fixture(){const [id,setId]=React.useState('member-a');const [active,setActive]=React.useState(true);
    window.memberSelect=setId;window.memberVisible=setActive;
    const card={id,type:'implement',status:'running',title:'核查成员',summary:'摘要不可冒充完整过程',memberStopAvailable:true,memberTarget:{...target,invocationId:id}};
    return React.createElement(LanguageProvider,null,React.createElement(RightPanel,{sessionRunId:target.runId,runStatus:'running',commandLogs:[],
      isOpen:active,width:Math.min(window.innerWidth,480),detail:{kind:'agent',target:{subtaskId:id,card}},
      onOpenMemberProcess:open,onStopMember:async t=>window.memberStops.push(t),
      onOpenWorkspaceFile:(...args)=>window.memberFiles.push(args)}))};
  createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
  </script></body></html>` }));
  await page.goto(`${process.env.YUNBAO_EXPERTS_TEST_URL ?? 'http://127.0.0.1:3000'}/member-process-fixture`);
  if (initialFailure) await expect(page.getByTestId('agent-detail-member-a')).toContainText('成员来源暂不可读');
  else await expect(page.getByTestId('agent-member-process')).toContainText('当前成员正文');
  return { errors, unexpectedApi };
}

test('member process seal preserves only an explicitly paused original TurnFold', async ({ page }) => {
  await page.route('**/member-fold-fixture', route => route.fulfill({ contentType: 'text/html', body: `
  <!doctype html><html><meta charset="utf-8"><body><main id="sample"></main><script type="module">
  import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
  window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
  await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
  const {TurnFold}=await import('/src/components/chat/TurnFold.tsx');
  function Fixture(){const [live,setLive]=React.useState(true);window.sealFolds=()=>setLive(false);
    return ['default','paused'].map(id=>React.createElement('section',{key:id,'data-testid':id},
      React.createElement(TurnFold,{unitCount:1,live,t:key=>key,preserveOpenOnSeal:id==='paused'},
        React.createElement('p',{'data-testid':id+'-content'},'Original process'))))}
  createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
  </script></body></html>` }));
  await page.goto(`${process.env.YUNBAO_EXPERTS_TEST_URL ?? 'http://127.0.0.1:3000'}/member-fold-fixture`);
  await expect(page.getByTestId('default-content')).toBeVisible();
  await page.getByTestId('paused-content').evaluate(node => { (window as any).preservedFoldNode=node; });
  await page.evaluate(() => (window as any).sealFolds());
  await expect(page.getByTestId('default-content')).toHaveCount(0);
  await expect(page.getByTestId('paused-content')).toBeVisible();
  expect(await page.getByTestId('paused-content').evaluate(node => node === (window as any).preservedFoldNode)).toBe(true);
  await page.getByTestId('paused').getByRole('button', { name: 'Work details' }).click();
  await expect(page.getByTestId('paused-content')).toHaveCount(0);
});

test('member process uses the original tool reader and scopes switch, hide, retry and late callbacks', async ({ page }, info) => {
  await page.setViewportSize({ width: 480, height: 760 });
  const audit = await memberProcessFixture(page);
  const panel = page.getByTestId('agent-detail-member-a');
  await expect(panel).toContainText('成员输入／上下文');
  await expect(panel.locator('[data-member-origin="user"]')).toHaveCount(0);
  await expect(panel).not.toContainText('ROOT_SECRET');
  await expect(panel).not.toContainText('摘要不可冒充完整过程');
  await expect(panel.locator('textarea')).toHaveCount(0);
  await panel.getByRole('button', { name: '停止本次调用', exact: true }).click();
  expect(await page.evaluate(() => (window as any).memberStops)).toEqual([{runId:'native-member',executionId:'execution-a',invocationId:'member-a'}]);
  const tool = panel.locator('.tool-line').first();
  await tool.locator('.tl-head').click();
  await expect(tool).toContainText('TOOL_END_MARKER');
  await expect(tool.getByTestId('tool-stat-chip')).toContainText('802');
  await expect(tool.locator('.tl-body')).not.toHaveAttribute('inert');
  await tool.evaluate(async node => {
    await Promise.all(node.getAnimations({ subtree: true }).map(animation => animation.finished));
  });
  const output = tool.getByTestId('agent-tool-step-detail');
  await output.hover();
  const outerTop = await panel.locator('.ap-body').evaluate(node => node.scrollTop);
  await page.mouse.wheel(0, 180);
  await expect.poll(() => output.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  expect(await panel.locator('.ap-body').evaluate(node => node.scrollTop)).toBe(outerTop);
  await output.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await page.screenshot({ path: info.outputPath('member-process-tool.png') });
  await panel.getByTestId('tool-read-header-open').click();
  expect(await page.evaluate(() => (window as any).memberFiles[0])).toEqual([
    '/fixture/project/member.md', 'native-member', undefined,
    {kind: 'cwd-assumed', path: '/fixture/project/member.md'},
  ]);
  await page.evaluate(() => (window as any).memberDisconnect());
  await expect(panel).toContainText('成员观察断开');
  await expect(panel).toContainText('当前成员正文');
  await page.evaluate(() => { (window as any).memberVisible(false); });
  await expect.poll(() => page.evaluate(() => (window as any).memberOpens[0].signal.aborted)).toBe(true);
  await page.evaluate(() => { (window as any).failNextRead=true; (window as any).memberVisible(true); });
  await expect(panel).toContainText('成员来源暂不可读');
  await expect(panel).toContainText('当前成员正文');
  await panel.getByRole('button', { name: '重试读取' }).click();
  await expect(panel.getByRole('button', { name: '重试读取' })).toHaveCount(0);
  await expect(tool.locator('.tl-body')).not.toHaveAttribute('inert');
  await page.evaluate(() => (window as any).memberSelect('member-b'));
  await expect(page.getByTestId('agent-detail-member-b')).toContainText('B_MEMBER_ONLY');
  expect(await page.evaluate(() => (window as any).memberOpens.at(-2).signal.aborted)).toBe(true);
  await page.evaluate(() => (window as any).memberWatchers[0].send({kind:'error',error:{code:'late',message:'LATE_A_SECRET'}}));
  await expect(page.getByTestId('agent-detail-member-b')).not.toContainText('LATE_A_SECRET');
  await expect(page.getByTestId('agent-detail-member-b')).not.toContainText('当前成员正文');
  expect(await page.evaluate(() => (window as any).rootUnchanged())).toBe(true);
  expect(audit).toEqual({ errors: [], unexpectedApi: [] });
});

test('member process initial failure retries a read and closing a pending page never applies its result', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 760 });
  const audit = await memberProcessFixture(page, true);
  await expect(page.getByTestId('agent-member-process')).toHaveCount(0);
  await page.getByRole('button', { name: '重试读取' }).click();
  await expect(page.getByTestId('agent-member-process')).toContainText('当前成员正文');
  await page.getByTestId('member-read-earlier').click();
  await expect.poll(() => page.evaluate(() => Boolean((window as any).pendingPage))).toBe(true);
  await page.evaluate(() => (window as any).memberSelect('member-b'));
  await expect(page.getByTestId('agent-detail-member-b')).toContainText('B_MEMBER_ONLY');
  expect(await page.evaluate(() => (window as any).pendingPage.signal.aborted)).toBe(true);
  await page.evaluate(() => (window as any).memberReleasePage());
  await expect(page.getByTestId('agent-detail-member-b')).not.toContainText('更早完整过程');
  expect(await page.evaluate(() => (window as any).memberStops)).toEqual([]);
  expect(await page.evaluate(() => (window as any).rootUnchanged())).toBe(true);
  expect(audit).toEqual({ errors: [], unexpectedApi: [] });
});

test('member process live seal keeps the original opened tool disclosure and final block', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 760 });
  const audit = await memberProcessFixture(page);
  const panel = page.getByTestId('agent-detail-member-a');
  await page.evaluate(() => (window as any).memberStream());
  await expect(panel).toContainText('成员最终');
  const tool = panel.locator('.tool-line').first();
  await tool.locator('.tl-head').click();
  await expect(tool.getByTestId('agent-tool-step-detail')).toContainText('TOOL_END_MARKER');
  await expect(tool.locator('.tl-body')).not.toHaveAttribute('inert');
  await tool.evaluate(node => { (window as any).liveMemberTool=node; });
  await page.evaluate(() => (window as any).memberSeal());
  await expect(panel).toHaveAttribute('data-agent-state', 'done');
  await expect(tool.locator('.tl-body')).not.toHaveAttribute('inert');
  expect(await tool.evaluate(node => node === (window as any).liveMemberTool)).toBe(true);
  await expect(panel.getByTestId('ordered-message-text').filter({ hasText: '成员最终结果' })).toHaveCount(1);
  expect(audit).toEqual({ errors: [], unexpectedApi: [] });
});

for (const width of [360, 480]) test(`member process retains same-run block anchors across earlier pages and live seal (${width})`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 760 });
  const audit = await memberProcessFixture(page);
  const panel = page.getByTestId('agent-detail-member-a'), body = panel.locator('.ap-body');
  const earlier = panel.getByTestId('member-read-earlier');
  await page.evaluate(() => { (window as any).failNextPage=true; });
  await earlier.click();
  await expect(panel).toContainText('较早页暂不可读');
  await expect(panel).toContainText('当前成员正文');
  await earlier.click();
  await expect(earlier).toBeDisabled();
  await expect.poll(() => page.evaluate(() => Boolean((window as any).pendingPage))).toBe(true);
  await body.hover(); await page.mouse.wheel(0, 400);
  await expect.poll(() => body.evaluate(node => node.scrollTop)).toBeGreaterThan(100);
  await expect(panel.getByTestId('member-jump-latest')).toBeInViewport();
  const text = panel.getByTestId('ordered-message-text').filter({ hasText: '当前成员正文' });
  await expect(text).toHaveCount(1);
  const before = await text.evaluate(node => { (window as any).originalMemberBlock=node; return node.getBoundingClientRect().top; });
  await page.evaluate(() => { (window as any).memberStream(); });
  await expect(panel).toContainText('成员最终');
  await expect.poll(async () => Math.abs(await text.evaluate(node => node.getBoundingClientRect().top) - before)).toBeLessThan(3);
  const streamed = panel.getByTestId('ordered-message-text').filter({ hasText: '成员最终' });
  await streamed.evaluate(node => { (window as any).streamedMemberBlock=node; });
  await page.evaluate(() => { (window as any).memberSeal(); (window as any).memberReleasePage(); });
  await expect(earlier).toHaveCount(0);
  await expect(panel).toContainText('更早完整过程');
  await expect(panel).toContainText('成员最终结果');
  await expect(panel).toHaveAttribute('data-agent-state', 'done');
  await expect(panel.getByRole('button', { name: '停止本次调用', exact: true })).toHaveCount(0);
  await expect.poll(async () => Math.abs(await text.evaluate(node => node.getBoundingClientRect().top) - before)).toBeLessThan(3);
  expect(await streamed.evaluate(node => node === (window as any).streamedMemberBlock)).toBe(true);
  await page.evaluate(() => (window as any).memberVisible(false));
  await expect.poll(() => page.evaluate(() => (window as any).memberOpens[0].signal.aborted)).toBe(true);
  await page.evaluate(() => (window as any).memberVisible(true));
  await expect(panel).toContainText('更早完整过程');
  await expect.poll(async () => Math.abs(await text.evaluate(node => node.getBoundingClientRect().top) - before)).toBeLessThan(3);
  await expect(panel.getByTestId('ordered-message-text').filter({ hasText: '成员最终结果' })).toHaveCount(1);
  expect(await body.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await panel.getByTestId('member-jump-latest').click();
  await expect.poll(() => body.evaluate(node => node.scrollHeight-node.scrollTop-node.clientHeight)).toBeLessThan(3);
  await page.screenshot({ path: info.outputPath('member-process.png') });
  expect(await page.evaluate(() => (window as any).rootUnchanged())).toBe(true);
  expect(audit).toEqual({ errors: [], unexpectedApi: [] });
});

for (const control of ['observe', 'interrupt', 'unknown', 'disconnected'] as const)
test(`active original task ${control} through ChatFeed, detaches without stopping and retains exact identity`, async ({ page }) => {
  const errors: string[] = [];
  const commands: any[] = [];
  let receipt: Route | null = null;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/preferences/language') return route.fulfill({ json: { active_language: 'zh' } });
    if (path.endsWith('/runtime/commands') && route.request().method() === 'POST') {
      const request = route.request().postDataJSON(); commands.push(request);
      return control === 'unknown' ? route.abort() : route.fulfill({ json: { operation: { requestId: request.request_id, kind: 'interrupt', state: 'queued' } } });
    }
    if (path.includes('/runtime/commands/')) { receipt = route; return; }
    return route.abort();
  });
  await page.route('**/task-observation-fixture', route => route.fulfill({ contentType: 'text/html', body: `
  <!doctype html><html><meta charset="utf-8"><body><main id="sample" class="g2-app-root"></main><script type="module">
  import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
  window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
  await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
  const {ChatFeed}=await import('/src/components/ChatFeed.tsx');
  const {WarningToasts}=await import('/src/components/WarningToasts.tsx');
  const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
  const {projectChatFeedState}=await import('/src/components/chatFeedProjection.ts');
  const {createEmptyYunbaoRunSnapshot}=await import('/src/services/yunbaoRuntimePort.ts');
  const {createInMemoryYunbaoRuntimePort}=await import('/src/services/inMemoryYunbaoRuntimePort.ts');
  const {createTaskRoutedYunbaoRuntimePort}=await import('/src/services/yunbaoRuntimeComposition.ts');
  const original={runId:'native-a',missionId:'mission-a',workspacePath:'/fixture/project',scope:{kind:'root'},
    execution:{executionId:'execution-a',rootInvocationId:'lead',status:'running',lastAppliedSequence:1},
    invocations:[{invocationId:'lead',contextId:'context-a',status:'running'}],
    histories:[{invocationId:'lead',contextId:'context-a',messages:[]}],
    acceptedUser:{messageId:'accepted-user',text:'核查当前任务',time:'2026-10-07T01:00:00Z',attachments:[
      {id:'file-a',kind:'file',name:'evidence.md',path:'/fixture/project/evidence.md'}]},pendingInteraction:null,issues:[]};
  const observers=[];const replay=[];window.sends=[];window.stopCalls=0;window.observers=observers;
  const clutch=createInMemoryYunbaoRuntimePort(createEmptyYunbaoRunSnapshot('legacy'));
  const stopLegacy=clutch.commands.stopRun;
  clutch.commands.stopRun=async()=>{window.stopCalls++;await stopLegacy()};
  const port=createTaskRoutedYunbaoRuntimePort({clutchPort:clutch,
    readRuntimeIdentity:async id=>id==='native-a'?{run_id:id,runtime:'pragma',runtime_ref:{runtime:'pragma',missionId:'mission-a',workspacePath:'/fixture/project'}}:{run_id:id,runtime:'clutch',runtime_ref:null},
    readPragmaSource:async()=>structuredClone(original),
    observePragmaSource:async(id,signal,send)=>new Promise(resolve=>{
      observers.push({signal,send,resolve});signal.addEventListener('abort',resolve,{once:true});
      send({kind:'source',value:structuredClone(original)});replay.forEach(send);send({kind:'mission',value:{type:'watch.ready'}});
    })});
  window.switchTask=async id=>{await port.commands.prepareRunSwitch(id);await port.commands.connect(id)};
  window.startLegacy=async()=>{await window.switchTask('legacy');await port.commands.sendChatMessage({text:'核查普通会话停止'})};
  window.frame=event=>{replay.push(event);observers.at(-1).send(event);observers.at(-1).send({kind:'mission',value:{type:'render-barrier'}})};
  window.disconnectObservation=()=>observers.at(-1).send({kind:'error',error:{code:'original-disconnect',message:'观察断开，原执行仍需核对'}});
  window.finishTask=(status='succeeded')=>{
    const text=status==='succeeded'?'核查_完成':'核查_';
    original.execution.status=status;original.execution.terminalText=text;original.invocations[0].status=status;
    original.histories[0].messages=[{sequence:9,runId:'model-a',message:{role:'assistant',content:[{type:'text',text}],stopReason:status==='succeeded'?'stop':'aborted',timestamp:2000}}];
    const current=observers.at(-1);current.send({kind:'source',value:structuredClone(original)});
    current.send({kind:'done',value:{status:'completed',observedStatus:status}});current.resolve();
  };
  function Fixture(){const snapshot=React.useSyncExternalStore(port.subscribe,port.getSnapshot);return React.createElement(LanguageProvider,null,
    React.createElement('div',{className:'g2-app-chat-host',style:{height:'100vh'}},
      React.createElement(ChatFeed,{projection:projectChatFeedState(snapshot),runtimeCapabilities:port.capabilities,
        sessionRunId:snapshot.runId,currentRunId:snapshot.runId,isRunning:snapshot.status==='running',isPlainLlmChat:true,
        onSendMessage:text=>{window.sends.push(text);return false},onStopRun:()=>port.commands.stopRun(),onDismissSlashNotice:()=>{},
        permissionMode:'full',onPermissionModeChange:()=>{},runtimeControls:{modelLabel:'受控测试模型',models:[],efforts:[],agents:[],workflows:[],
          onSelectModel:()=>{},onSelectEffort:()=>{},onSelectAgent:()=>{},onSelectWorkflow:()=>{},onClearWorkflow:()=>{},onManageModels:()=>{},onManageAgents:()=>{},onManageWorkflows:()=>{}}}),
      React.createElement('output',{'data-testid':'task-id'},snapshot.runId),
      React.createElement(WarningToasts,{notices:snapshot.notices,onDismiss:port.commands.dismissRuntimeNotice})))};
  createRoot(document.getElementById('sample')).render(React.createElement(Fixture));await window.switchTask('native-a');
  </script></body></html>` }));
  await page.setViewportSize({ width: 1000, height: 850 });
  await page.goto(`${process.env.YUNBAO_EXPERTS_TEST_URL ?? 'http://127.0.0.1:3000'}/task-observation-fixture`);
  await expect(page.getByTestId('task-id')).toHaveText('native-a');
  const material = page.getByTestId('user-prompt-context-rail').locator('[title="/fixture/project/evidence.md"]');
  await expect(material).toHaveCount(1);
  await expect(material).toHaveText('evidence.md');
  await expect(page.getByTestId('workspace-readonly-banner')).toContainText('可停止任务');
  await expect(page.getByTestId('workspace-readonly-banner')).not.toContainText('补充');
  await expect(page.locator('.working-indicator')).toHaveCount(1);
  await expect(page.getByTestId('chat-stop')).toBeEnabled();
  await expect(page.getByTestId('chat-stop')).toHaveAttribute('title', '停止');
  expect(await page.getByTestId('chat-stop').evaluate(node => ({
    width: node.getBoundingClientRect().width,
    height: node.getBoundingClientRect().height,
  }))).toEqual({ width: 32, height: 32 });
  const prefix = { kind: 'output', value: { sourceEventId: 'prefix', executionId: 'execution-a', invocationId: 'lead',
    contextId: 'context-a', runId: 'model-a', source: { kind: 'runtime' }, channel: 'message', delta: '核查_', occurredAt: '2026-10-07T01:00:01Z' } };
  await page.evaluate(event => { (window as any).frame(event); (window as any).frame(event); }, prefix);
  await expect(page.getByText('核查_', { exact: true })).toHaveCount(1);
  if (control !== 'observe') {
    if (control === 'disconnected') {
      await page.evaluate(() => (window as any).disconnectObservation());
      await expect(page.locator('.working-indicator')).toHaveCount(0);
      await expect(page.getByTestId('chat-stop')).toBeEnabled();
      await expect(page.getByText(/观察断开，原执行仍需核对/)).toBeVisible();
    }
    await page.locator('textarea').first().fill('仍未发送的核对草稿');
    await page.getByTestId('chat-stop').click();
    if (control === 'unknown') {
      await expect(page.getByText(/停止回执尚未确认/)).toBeVisible();
      await expect(page.getByTestId('chat-stop')).toBeEnabled();
      await page.getByTestId('chat-stop').click();
    }
    await expect.poll(() => receipt !== null).toBe(true);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ kind: 'interrupt', execution_id: 'execution-a' });
    await expect(page.getByTestId('chat-stopping')).toBeDisabled();
    await expect(page.locator('textarea').first()).toHaveValue('仍未发送的核对草稿');
    if (control === 'unknown') {
      await page.evaluate(() => (window as any).switchTask('legacy'));
      await page.locator('textarea').first().fill('另一会话的草稿');
    }
    if (control === 'disconnected') await page.evaluate(() => (window as any).finishTask('cancelled'));
    await receipt!.fulfill({ json: { requestId: commands[0].request_id, kind: 'interrupt', state: 'applied' } });
    if (control === 'unknown') {
      await expect(page.getByTestId('task-id')).toHaveText('legacy');
      await expect(page.getByTestId('chat-stopping')).toHaveCount(0);
      await expect(page.locator('textarea').first()).toHaveValue('另一会话的草稿');
      await page.evaluate(() => (window as any).switchTask('native-a'));
      await expect(page.locator('textarea').first()).toHaveValue('仍未发送的核对草稿');
      await page.getByTestId('chat-stop').click();
    }
    if (control !== 'disconnected') {
      await expect(page.getByTestId('chat-stopping')).toBeDisabled();
      await expect(page.locator('.working-indicator')).toHaveCount(1); // Applied is not terminal.
      await page.evaluate(() => (window as any).finishTask('cancelled'));
    }
    await expect(page.getByTestId('chat-stopping')).toHaveCount(0);
    await expect(page.locator('.working-indicator')).toHaveCount(0);
    await expect(page.getByText('核查_', { exact: true })).toHaveCount(1);
    await expect(page.locator('textarea').first()).toHaveValue('仍未发送的核对草稿');
    await expect(page.getByTestId('chat-continue')).toHaveCount(0);
    expect(commands).toHaveLength(1);
    expect(await page.evaluate(() => ({ sends: (window as any).sends, stops: (window as any).stopCalls }))).toEqual({ sends: [], stops: 0 });
    expect(errors).toEqual([]);
    return;
  }
  await page.evaluate(() => (window as any).switchTask('legacy'));
  expect(await page.evaluate(() => (window as any).observers[0].signal.aborted)).toBe(true);
  await page.evaluate(event => (window as any).observers[0].send(event), prefix);
  await expect(page.getByTestId('task-id')).toHaveText('legacy');
  await expect(material).toHaveCount(0);
  await expect(page.getByText('核查_', { exact: true })).toHaveCount(0);
  await page.evaluate(() => (window as any).switchTask('native-a'));
  await expect(material).toHaveCount(1);
  await expect(page.getByText('核查_', { exact: true })).toHaveCount(1);
  await page.evaluate(() => (window as any).finishTask());
  await expect(page.getByText('核查_完成', { exact: true })).toHaveCount(1);
  await expect(page.getByText('核查_', { exact: true })).toHaveCount(0);
  await expect(page.getByTestId('workspace-readonly-banner')).toBeVisible();
  await expect(page.locator('.working-indicator')).toHaveCount(0);
  await expect(material).toHaveCount(1);
  expect(await page.evaluate(() => ({ sends: (window as any).sends, stops: (window as any).stopCalls }))).toEqual({ sends: [], stops: 0 });
  await page.evaluate(() => (window as any).startLegacy());
  await expect(page.getByTestId('task-id')).toHaveText('legacy');
  await expect(page.getByTestId('workspace-readonly-banner')).toHaveCount(0);
  await expect(page.locator('.working-indicator')).toHaveCount(1);
  await expect(page.getByTestId('chat-stop')).toBeEnabled();
  await expect(page.getByTestId('chat-stop')).toHaveAttribute('title', '停止');
  await page.getByTestId('chat-stop').click();
  await expect(page.locator('.working-indicator')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).stopCalls)).toBe(1);
  expect(errors).toEqual([]);
});

for (const appearance of [{ width: 380, theme: 'light' }, { width: 1050, theme: 'dark' }]) {
test(`native history reads earlier pages without losing live messages, draft or reading anchor (${appearance.theme})`, async ({ page }, testInfo) => {
  test.setTimeout(45_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  let delayedImage: Route | undefined;
  await page.route('https://history.fixture/late.svg', route => { delayedImage = route; });
  await page.route('**/api/**', route => new URL(route.request().url()).pathname === '/api/preferences/language'
    ? route.fulfill({ json: { active_language: 'zh' } }) : route.abort());
  await page.route('**/task-history-fixture', route => route.fulfill({ contentType: 'text/html', body: `
  <!doctype html><html data-color-scheme="${appearance.theme}"><meta charset="utf-8"><body><main id="sample" class="g2-app-root"></main><script type="module">
  import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
  window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
  await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
  const {ChatFeed}=await import('/src/components/ChatFeed.tsx');const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
  const {projectChatFeedState}=await import('/src/components/chatFeedProjection.ts');
  const {createEmptyYunbaoRunSnapshot}=await import('/src/services/yunbaoRuntimePort.ts');
  const {createInMemoryYunbaoRuntimePort}=await import('/src/services/inMemoryYunbaoRuntimePort.ts');
  const {createTaskRoutedYunbaoRuntimePort}=await import('/src/services/yunbaoRuntimeComposition.ts');
  const {captureVisibleMessageAnchor}=await import('/src/components/chatScrollAnchor.ts');
  const current={runId:'native-history',missionId:'mission-history',workspacePath:'/fixture/project',scope:{kind:'root'},
    execution:{executionId:'current',rootInvocationId:'lead',status:'running',lastAppliedSequence:1},
    invocations:[{invocationId:'lead',contextId:'context',status:'running'}],
    histories:[{invocationId:'lead',contextId:'context',messages:[{sequence:1,runId:'model',message:{role:'assistant',timestamp:2000,
      content:[{type:'text',text:'当前已保存过程\\n\\n'+Array.from({length:12},(_,i)=>'第'+(i+1)+'项核查记录：保留准确来源与当前阅读位置。').join('\\n\\n')}]}}]}],
    acceptedUsers:[{messageId:'current-user',text:'当前用户问题',time:'2026-10-07T01:00:00Z',attachments:[
      {id:'current-file',kind:'file',name:'当前核查材料与详细记录.md',path:'/fixture/project/current.md'}]}],pendingInteraction:null,issues:[]};
  const turn=read=>({execution:read.execution,invocations:read.invocations,histories:read.histories,acceptedUsers:read.acceptedUsers});
  current.historyPage={turns:[turn(current)],nextBeforeCursor:'before-current',complete:true};
  const earlier={...current,execution:{...current.execution,executionId:'earlier',status:'succeeded',terminalText:'更早已保存结果'},
    invocations:[{invocationId:'lead',contextId:'context',status:'succeeded'}],
    acceptedUsers:[{messageId:'earlier-user',text:'更早用户问题',time:'2026-10-06T01:00:00Z',attachments:[
      {id:'earlier-directory',kind:'directory',name:'更早的来源目录',path:'/fixture/project/sources'}]}],
    histories:[{invocationId:'lead',contextId:'context',messages:[{sequence:1,runId:'old-model',message:{role:'assistant',timestamp:1000,
      stopReason:'stop',content:[{type:'text',text:'更早已保存结果\\n\\n![迟到的历史图片](https://history.fixture/late.svg)'}]}}]}]};
  const oldest={...earlier,execution:{...earlier.execution,executionId:'oldest'},
    acceptedUsers:[{messageId:'oldest-user',text:'最早用户问题',time:'2026-10-05T01:00:00Z'}],
    histories:[{invocationId:'lead',contextId:'context',messages:[{sequence:1,runId:'oldest-model',message:{role:'assistant',timestamp:500,
      stopReason:'stop',content:[{type:'text',text:'最早记录：验证多次补页及公式 $x^2+y^2=z^2$。'}]}}]}]};
  window.pageReads=[];window.stops=0;window.sends=[];let emit;let release;
  const clutch=createInMemoryYunbaoRuntimePort(createEmptyYunbaoRunSnapshot('legacy'));
  const port=createTaskRoutedYunbaoRuntimePort({clutchPort:clutch,
    readRuntimeIdentity:async id=>({run_id:id,runtime:'pragma',runtime_ref:{runtime:'pragma',missionId:'mission-history',workspacePath:'/fixture/project'}}),
    readPragmaSource:async(id,signal,cursor)=>{
      if(!cursor)return structuredClone(current);
      window.pageReads.push({id,cursor});if(window.pageReads.length===1)throw new Error('原历史页暂不可读');
      await new Promise(resolve=>{release=resolve});signal.throwIfAborted();
      return {...structuredClone(current),execution:{...current.execution,status:'failed'},
        historyPage:{turns:[turn(cursor==='before-current'?earlier:oldest)],nextBeforeCursor:cursor==='before-current'?'before-earlier':null,complete:true}};
    },observePragmaSource:async(id,signal,send)=>new Promise(resolve=>{
      emit=send;signal.addEventListener('abort',resolve,{once:true});send({kind:'source',value:structuredClone(current)});
      send({kind:'mission',value:{type:'watch.ready'}});
    })});
  window.releasePage=()=>release();window.refresh=()=>emit({kind:'source',value:structuredClone(current)});
  document.addEventListener('click',event=>{if(event.target.closest('[data-testid="pragma-read-earlier"]')){
    const pane=document.querySelector('.g2-chat-feed-scroll');
    window.historyReadAnchor=captureVisibleMessageAnchor(Array.from(pane.querySelectorAll('[data-scroll-anchor]')).map(node=>({
      messageId:node.dataset.scrollAnchor,top:node.getBoundingClientRect().top,bottom:node.getBoundingClientRect().bottom})),pane.getBoundingClientRect().top);
  }},true);
  window.live=()=>{emit({kind:'output',value:{sourceEventId:'live',executionId:'current',invocationId:'lead',contextId:'context',runId:'next-model',
    source:{kind:'runtime'},channel:'message',delta:'实时补充内容',occurredAt:'2026-10-07T01:00:05Z'}});emit({kind:'mission',value:{type:'barrier'}})};
  function Fixture(){const snapshot=React.useSyncExternalStore(port.subscribe,port.getSnapshot);return React.createElement(LanguageProvider,null,
    React.createElement('div',{className:'g2-app-chat-host',style:{height:'100vh'}},React.createElement(ChatFeed,{
      projection:projectChatFeedState(snapshot),runtimeCapabilities:port.capabilities,sessionRunId:snapshot.runId,currentRunId:snapshot.runId,
      isRunning:snapshot.status==='running',isPlainLlmChat:true,onSendMessage:text=>window.sends.push(text),onStopRun:()=>window.stops++,
      onLoadEarlierMessages:(id,signal)=>port.loadEarlierMessages(id,signal),onDismissSlashNotice:()=>{},permissionMode:'full',onPermissionModeChange:()=>{},
      runtimeControls:{modelLabel:'受控测试模型',models:[],efforts:[],agents:[],workflows:[],onSelectModel:()=>{},onSelectEffort:()=>{},onSelectAgent:()=>{},
        onSelectWorkflow:()=>{},onClearWorkflow:()=>{},onManageModels:()=>{},onManageAgents:()=>{},onManageWorkflows:()=>{}}}))) };
  createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
  await port.commands.prepareRunSwitch('native-history');await port.commands.connect('native-history');
  </script></body></html>` }));
  await page.setViewportSize({ width: appearance.width, height: 850 });
  await page.goto(`${process.env.YUNBAO_EXPERTS_TEST_URL ?? 'http://127.0.0.1:3000'}/task-history-fixture`);
  const draft = page.locator('textarea[data-textarea-owner="g2-chat-composer"]');
  await draft.fill('保留我的未发送草稿');
  const pane = page.locator('.g2-chat-feed-scroll');
  await pane.evaluate(node => { node.scrollTop = 0; node.dispatchEvent(new Event('scroll')); });
  const earlierButton = page.getByTestId('pragma-read-earlier');
  await expect(earlierButton).toBeVisible();
  await expect(page.getByTestId('chat-stop')).toBeEnabled();
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(appearance.theme);
  await page.screenshot({ path: testInfo.outputPath(`history-before-${appearance.theme}.png`), animations: 'disabled' });
  await earlierButton.click();
  await expect(page.getByRole('alert')).toContainText('原历史页暂不可读');
  await expect(page.getByText('当前用户问题', { exact: true })).toHaveCount(1);
  await earlierButton.focus();
  await page.keyboard.press('Enter');
  await expect(earlierButton).toBeDisabled();
  // Read the same visible anchor at the native click boundary, before React
  // removes the error row. WebKit keyboard focus may scroll the User offscreen.
  const anchor = await page.evaluate(() => (window as any).historyReadAnchor as { messageId: string; offsetFromTop: number });
  expect(anchor).toBeTruthy();
  await page.evaluate(() => (window as any).live());
  const currentUser = page.locator('[data-message-anchor="current-user"]');
  await expect(currentUser.locator('[title="/fixture/project/current.md"]')).toHaveCount(1);
  await page.evaluate(() => (window as any).releasePage());
  await expect(earlierButton).toBeEnabled();
  // The separate conversation outline legitimately repeats a user preview.
  // Assert the canonical timeline and original message identity, not all DOM text.
  await expect(pane.locator('[data-message-anchor="earlier-user"]')).toHaveCount(1);
  await expect(pane.getByText('更早用户问题', { exact: true })).toHaveCount(1);
  await expect(pane.locator('[data-message-anchor="earlier-user"] [title="/fixture/project/sources"]')).toHaveCount(1);
  await expect(currentUser.locator('[title="/fixture/project/current.md"]')).toHaveCount(1);
  await expect.poll(() => pane.evaluate((node, reading) => {
    const target = Array.from(node.querySelectorAll<HTMLElement>('[data-scroll-anchor]')).find(item => item.dataset.scrollAnchor === reading.messageId)!;
    return Math.abs(target.getBoundingClientRect().top - node.getBoundingClientRect().top - reading.offsetFromTop);
  }, anchor)).toBeLessThan(3);
  // The earlier image finishes after prepend has settled. Its real intrinsic
  // height and repeated viewport reflow must preserve the same reading row.
  await expect.poll(() => Boolean(delayedImage)).toBe(true);
  await delayedImage!.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="420"><rect width="600" height="420" fill="#2585ff"/></svg>' });
  await expect(pane.locator('img[alt="迟到的历史图片"]')).toHaveJSProperty('complete', true);
  for (const width of [appearance.width + 120, appearance.width, appearance.width + 60, appearance.width]) {
    await page.setViewportSize({ width, height: 850 });
    await expect.poll(() => pane.evaluate((node, reading) => {
      const target = Array.from(node.querySelectorAll<HTMLElement>('[data-scroll-anchor]')).find(item => item.dataset.scrollAnchor === reading.messageId)!;
      return Math.abs(target.getBoundingClientRect().top - node.getBoundingClientRect().top - reading.offsetFromTop);
    }, anchor)).toBeLessThan(3);
  }
  await page.evaluate(() => (window as any).refresh());
  await expect(pane.getByText('更早用户问题', { exact: true })).toHaveCount(1);
  await expect(pane.locator('[title="/fixture/project/sources"]')).toHaveCount(1);
  await expect(pane.locator('[title="/fixture/project/current.md"]')).toHaveCount(1);
  await expect(page.getByText('实时补充内容', { exact: true })).toHaveCount(1);
  await expect(page.locator('.working-indicator')).toHaveCount(1);
  await expect(draft).toHaveValue('保留我的未发送草稿');
  expect(await page.evaluate(() => ({ pages: (window as any).pageReads, sends: (window as any).sends, stops: (window as any).stops }))).toEqual({
    pages: [{ id: 'native-history', cursor: 'before-current' }, { id: 'native-history', cursor: 'before-current' }], sends: [], stops: 0,
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  // Real upward intent releases the retained reading anchor. A synthetic
  // scroll event is a layout change, not a user request to leave that anchor.
  await pane.hover();
  await page.mouse.wheel(0, -10000);
  await expect(pane.getByText('更早用户问题', { exact: true })).toBeInViewport();
  await earlierButton.click();
  await expect(earlierButton).toBeDisabled();
  const nextAnchor = await page.evaluate(() => (window as any).historyReadAnchor);
  await page.evaluate(() => (window as any).releasePage());
  await expect(earlierButton).toHaveCount(0);
  await expect(pane.locator('[data-message-anchor="oldest-user"]')).toHaveCount(1);
  await expect(pane.locator('.katex')).toHaveCount(1);
  await expect.poll(() => pane.evaluate((node, reading) => {
    const target = Array.from(node.querySelectorAll<HTMLElement>('[data-scroll-anchor]')).find(item => item.dataset.scrollAnchor === reading.messageId)!;
    return Math.abs(target.getBoundingClientRect().top - node.getBoundingClientRect().top - reading.offsetFromTop);
  }, nextAnchor)).toBeLessThan(3);
  await expect(draft).toHaveValue('保留我的未发送草稿');
  await page.screenshot({ path: testInfo.outputPath(`history-${appearance.theme}.png`), animations: 'disabled' });
  expect(errors).toEqual([]);
});
}

async function openExecutionEditor(page: Page, previewMode?: 'late-success' | 'late-error') {
  const agent = { id: 'old', name: 'Existing agent', description: 'Original description', markdownDoc: 'Original role', lastModified: 'same-minute', avatar: '', deliverables: [], skills: [], mcpServerIds: [], agentType: 'clutch', futureField: { keep: true } };
  const otherAgent = { ...agent, id: 'other', name: 'Other agent' };
  const writes: any[] = [];
  let heldPreview: Route | null = null;
  let fail = true;
  let receipt: (() => void) | undefined;
  let hold = false;
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/agents' && request.method() === 'GET') return route.fulfill({ json: { agents: previewMode ? [agent, otherAgent] : [agent] } });
    if (previewMode && path.endsWith('/prompt-assembly')) {
      if (path.includes('/old/')) { heldPreview = route; return; }
      return route.fulfill({ json: { agent_id: 'other', permission_mode: 'read_only', layer_count: 1, total_chars: 22, layers: [{ name: 'CURRENT_ROLE_LAYER', chars: 22, injected: true }] } });
    }
    if (path.startsWith('/api/agents') && ['POST', 'PUT', 'DELETE'].includes(request.method())) {
      const body = request.postDataJSON(); writes.push({ path, method: request.method(), body });
      if (hold) await new Promise<void>(resolve => { receipt = resolve; });
      if (fail) return route.fulfill({ status: 409, json: { detail: { message: '配置已变化，请查看最新配置后合并' } } });
      return route.fulfill({ json: { agent: body.agent } });
    }
    if (path === '/api/preferences/language') return route.fulfill({ json: { active_language: 'en' } });
    if (path === '/api/mcp/status') return route.fulfill({ json: { servers: [] } });
    if (path === '/api/skills') return route.fulfill({ json: { skills: [], mounted_directories: [] } });
    if (path === '/api/models/config') return route.fulfill({ json: { models: [], active_model_id: '', providers: {}, provider_catalog: { providers: [], default_model_ids: {} } } });
    if (path === '/api/tools/status') return route.fulfill({ json: { tools: [] } });
    return route.fulfill({ json: {} });
  });
  await page.route('**/execution-editor-fixture', route => route.fulfill({ contentType: 'text/html', body: `
  <!doctype html><html><meta charset="utf-8"><body><main id="sample" class="g2-app-root"></main><script type="module">
  import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
  window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
  await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
  const {AgentManager}=await import('/src/components/AgentManager.tsx');
  const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
  window.activated = [];
  createRoot(document.getElementById('sample')).render(React.createElement(LanguageProvider,null,React.createElement(AgentManager, {
    activeAgentId: 'old', onActivateAgent: agent => window.activated.push(agent.id),
  })));
  </script></body></html>` }));
  await page.setViewportSize({ width: 1050, height: 900 });
  await page.goto(`${process.env.YUNBAO_EXPERTS_TEST_URL ?? 'http://127.0.0.1:3000'}/execution-editor-fixture`);
  await expect(page.getByRole('button', { name: 'Create Agent', exact: true })).toBeVisible();
  return { agent, writes, pass: () => { fail = false; }, hold: () => { hold = true; }, release: () => receipt?.(),
    previewPending: () => Boolean(heldPreview),
    releasePreview: () => previewMode === 'late-error'
      ? heldPreview!.fulfill({ status: 503, json: { detail: 'STALE_ROLE_PREVIEW_ERROR' } })
      : heldPreview!.fulfill({ json: { agent_id: 'old', permission_mode: 'full', layer_count: 1, total_chars: 90, layers: [{ name: 'STALE_ROLE_LAYER', chars: 90, injected: true }] } }),
  };
}

test('opening agent details with the keyboard preserves the selection and only labels the chosen agent', async ({ page }) => {
  const fixture = await openExecutionEditor(page, 'late-success');
  const other = page.locator('.g2-agent-row').filter({ hasText: 'Other agent' });
  const open = other.getByRole('button', { name: 'View details', exact: true });
  await open.press('Enter');
  expect(await page.evaluate(() => (window as any).activated)).toEqual([]);
  await expect(page.getByText('CURRENT_ROLE_LAYER', { exact: true })).toBeVisible();
  await expect(page.locator('.g2-agent-meta-status')).not.toContainText(/ACTIVE|Selected/);
  await page.getByRole('button', { name: 'Back to List', exact: true }).click();
  const current = page.locator('.g2-agent-row').filter({ hasText: 'Existing agent' });
  await current.getByRole('button', { name: 'View details', exact: true }).press('Space');
  await expect(page.locator('.g2-agent-meta-status')).toContainText('Selected');
  await expect.poll(fixture.previewPending).toBe(true);
  await fixture.releasePreview();
  await page.getByRole('button', { name: 'Back to List', exact: true }).click();
  await other.getByRole('button', { name: 'Other agent', exact: true }).press('Enter');
  expect(await page.evaluate(() => (window as any).activated)).toEqual(['other']);
  expect(fixture.writes).toEqual([]);
});

for (const previewMode of ['late-success', 'late-error'] as const) test(`original role preview ignores ${previewMode} after switching to another role`, async ({ page }) => {
  const fixture = await openExecutionEditor(page, previewMode);
  await page.locator('.g2-agent-row').filter({ hasText: 'Existing agent' }).getByRole('button', { name: 'View details', exact: true }).click();
  await expect.poll(fixture.previewPending).toBe(true);
  await page.getByRole('button', { name: 'Back to List', exact: true }).click();
  await page.locator('.g2-agent-row').filter({ hasText: 'Other agent' }).getByRole('button', { name: 'View details', exact: true }).click();
  await expect(page.getByText('CURRENT_ROLE_LAYER', { exact: true })).toBeVisible();
  await fixture.releasePreview();
  // Wait for the released old response to finish, not merely for B to appear once.
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('CURRENT_ROLE_LAYER', { exact: true })).toBeVisible();
  await expect(page.getByText('STALE_ROLE_LAYER', { exact: true })).toHaveCount(0);
  await expect(page.getByText('prompt assembly fetch failed (503)', { exact: true })).toHaveCount(0);
  expect(fixture.writes).toEqual([]);
});

test('original editor keeps conflict draft and only closes after a successful per-ID receipt', async ({ page }) => {
  const fixture = await openExecutionEditor(page);
  await page.getByRole('button', { name: 'Edit settings', exact: true }).click();
  const editor = page.getByRole('dialog');
  const name = editor.getByPlaceholder('e.g. Orchestration Dispatcher v2.0');
  await name.fill('Manual edit');
  await editor.getByRole('button', { name: 'Save Configuration', exact: true }).click();
  await expect(editor).toBeVisible();
  await expect(editor.getByRole('status').filter({ hasText: '配置已变化，请查看最新配置后合并' })).toBeVisible();
  await expect(name).toHaveValue('Manual edit');
  expect(fixture.writes[0]).toMatchObject({ method: 'PUT', path: '/api/agents/old', body: { previous: fixture.agent, agent: { name: 'Manual edit', futureField: { keep: true } } } });
  await editor.getByRole('button', { name: '查看最新配置', exact: true }).click();
  await expect(editor.getByText('最新配置（只读；不会替换当前编辑稿）')).toBeVisible();
  await expect(name).toHaveValue('Manual edit');
  fixture.pass(); fixture.hold();
  await editor.getByRole('button', { name: 'Save Configuration', exact: true }).click();
  await expect(editor.getByRole('button', { name: '保存中…', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(editor).toBeVisible();
  fixture.release();
  await expect(editor).toHaveCount(0);
  await expect(page.getByText('Manual edit', { exact: true })).toBeVisible();
  expect(fixture.writes.every(write => write.method === 'PUT')).toBe(true);
});

test('a failed create retries the same ID', async ({ page }) => {
  const fixture = await openExecutionEditor(page);
  await page.getByRole('button', { name: 'Create Agent', exact: true }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('textbox').first().fill('New configuration');
  await editor.getByRole('button', { name: 'Create AI Agent', exact: true }).click();
  await expect(editor.getByRole('status').filter({ hasText: '配置已变化，请查看最新配置后合并' })).toBeVisible();
  const initial = fixture.writes[0];
  fixture.pass();
  await editor.getByRole('button', { name: 'Create AI Agent', exact: true }).click();
  await expect(editor).toHaveCount(0);
  expect(fixture.writes[1].path).toBe(initial.path);
  expect(fixture.writes[1].body.previous).toBeNull();
});

test('a failed delete retains the original definition and shows the server error', async ({ page }) => {
  const fixture = await openExecutionEditor(page);
  page.on('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Delete agent', exact: true }).click();
  await expect(page.getByText('配置已变化，请查看最新配置后合并', { exact: true })).toBeVisible();
  await expect(page.getByText('Existing agent', { exact: true })).toBeVisible();
  expect(fixture.writes[0]).toEqual({ method: 'DELETE', path: '/api/agents/old', body: { previous: fixture.agent } });
});

async function openExpertImport(page: Page) {
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: /^导入/u }).click();
}

async function openExperts(page: Page, expandedPalette = false, home = false) {
  page.on('pageerror', error => { throw error; });
  const writes: unknown[] = [];
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/preferences/language') return route.fulfill({ json: { active_language: 'zh' } });
    if (path === '/api/preferences/expert-shortcuts') {
      const body = route.request().postDataJSON(); writes.push(body);
      return route.fulfill({ json: { expert_shortcut_ids: body.pinned ? [body.agent_id] : [] } });
    }
    if (path === '/api/skills') return route.fulfill({ json: { skills: [{ key: 'test/review', label: '测试审查方法', desc: '按证据审查' }], mounted_directories: [] } });
    if (path === '/api/models/config') return route.fulfill({ json: { models: [], active_model_id: '', providers: {}, provider_catalog: { providers: [], default_model_ids: {} } } });
    if (path === '/api/agents' && request.method() === 'GET') return route.fulfill({ json: { agents: await page.evaluate(() => (window as any).fixtureAgents) } });
    if (path === '/api/agents/generate-prompt') {
      const body = request.postDataJSON();
      await page.evaluate(body => (window as any).generationRequests.push(body), body);
      return body.generation === 'template'
        ? route.fulfill({ json: { prompt: '## 定位与适用范围\n待核对的模板。', source: 'template' } })
        : route.fulfill({ status: 503, json: { detail: { message: '没有可用的模型；输入保留，可手工编辑或明确使用模板。' } } });
    }
    if (path.startsWith('/api/agents/') && request.method() === 'PUT') {
      const body = request.postDataJSON();
      await page.evaluate(body => {
        const state = window as any;
        state.definitionWrites.push(body);
        state.setFixtureAgents((old: any[]) => old.some(item => item.id === body.agent.id)
          ? old.map(item => item.id === body.agent.id ? body.agent : item) : [...old, body.agent]);
      }, body);
      return route.fulfill({ json: { agent: body.agent } });
    }
    return route.abort();
  });
  await page.route('**/experts-fixture', route => route.fulfill({ contentType: 'text/html', body: `
  <!doctype html><html><meta charset="utf-8"><body><main id="sample" class="g2-app-root"></main><script type="module">
  import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
  window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
  await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
  const {AgentManager}=await import('/src/components/AgentManager.tsx');
  const {ChatInputBar}=await import('/src/components/ChatInputBar.tsx');
  const {ChatFeed}=await import('/src/components/ChatFeed.tsx');
  const {adaptClutchStateToYunbaoRunSnapshot}=await import('/src/services/yunbaoRuntimeAdapter.ts');
  const {projectChatFeedState}=await import('/src/components/chatFeedProjection.ts');
  const {updateComposerDraft}=await import('/src/services/composerDraft.ts');
  const {ExpertDefinitionPanel}=await import('/src/components/chat/ExpertDefinitionPanel.tsx');
  const {useExpertSelection}=await import('/src/components/chat/useExpertSelection.ts');
  const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
  const {saveExpertShortcut}=await import('/src/services/themeApi.ts');
  const {fetchAgents}=await import('/src/services/agentApi.ts');
  const forms={research:'f_00',web:'f_10',workflow:'f_21',coach:'f_12',fullstack:'f_05',ai:'f_03'};
  const role=(id,name,extra={})=>({id,name,description:'行业知识、业务规则与判断方法',markdownDoc:'## 关键判断\\n先明确业务约束，再选择执行方法。\\n\\n## 验证方式\\n保留实际运行结果与失败证据。',avatar:forms[id]?'yunbao-form:'+forms[id]:'',lastModified:'',deliverables:[],profileKind:'expert',...extra});
  const agents=[role('research','云宝研发专家',{tags:['工程研发','代码审查']}),role('web','云宝 Web 应用专家',{tags:['Web 应用','前端设计']}),role('missing','缺依赖专家',{skills:['not/installed'],skillUsage:{'not/installed':{required:true,when:'需要时'}}}),role('exec','旧执行配置',{profileKind:'execution'})];
  if (${expandedPalette}) agents.push(role('workflow','云宝工程推进专家',{tags:['阶段推进']}),role('coach','云宝编程教练',{tags:['代码学习']}),role('fullstack','云宝全栈交付专家',{tags:['接口集成']}),role('ai','云宝 Agent 工程专家',{tags:['智能体工程']}));
  window.calls=[];window.sends=[];window.newChatCalls=[];window.hold=false;window.rejectNext=false;window.pendingSelections={};window.definitionWrites=[];window.generationRequests=[];window.workspaceClicks=0;
  if (${home}) updateComposerDraft('draft',draft=>({...draft,inputValue:'保留正文与 /skill:example'}));
  function Fixture(){
    const [libraryAgents,setLibraryAgents]=React.useState(agents);window.fixtureAgents=libraryAgents;window.setFixtureAgents=setLibraryAgents;
    const [editAgentId,setEditAgentId]=React.useState(null);
    const [createMaterial,setCreateMaterial]=React.useState(null);window.createExpertFromMaterial=setCreateMaterial;
    window.authoringReceipts??=[];
    const [skillKeys,setSkillKeys]=React.useState(['test/review']);window.setFixtureSkillKeys=setSkillKeys;
    const [run,setRun]=React.useState('draft');window.changeRun=setRun;
    const [canonical,setCanonical]=React.useState({});
    const [library,setLibrary]=React.useState(!${home});const [detail,setDetail]=React.useState(null);
    const [favorites,setFavorites]=React.useState(${home} ? ['research','fullstack','web','workflow','coach','ai'] : []);window.setFixtureFavorites=setFavorites;const [error,setError]=React.useState(null);window.setFixtureError=setError;
    const [history,setHistory]=React.useState([]);window.setHomeHistory=setHistory;
    const [companion,setCompanion]=React.useState(false);window.setHomeCompanion=setCompanion;
    const [disabled,setDisabled]=React.useState(null);window.blockSelection=setDisabled;
    const [native,setNative]=React.useState(true);window.switchEngine=setNative;
    const [legacy,setLegacy]=React.useState(undefined);window.setLegacyRole=setLegacy;
    const [running,setRunning]=React.useState(false);window.setRunning=setRunning;
    const composer=React.useRef(null);
    React.useEffect(()=>{if(!${home})updateComposerDraft(run, draft => ({...draft, inputValue:'保留正文与 /skill:example'}))},[]);
    window.replaceDraft=()=>composer.current.loadForEdit('撤回的消息',[]);
    const commands={selectExpert:async(run,id,executor)=>{
      window.calls.push({run,id,executor});
      if(window.hold)await new Promise((resolve,reject)=>{window.settle={resolve,reject};window.pendingSelections[run]=window.settle});
      if(window.rejectNext){window.rejectNext=false;throw new Error('选择保存失败，请重试')}
      setCanonical(old=>({...old,[run]:id}));
    }};
    const selection=useExpertSelection({runId:run,registered:run!=='draft',selectedExpertId:canonical[run],executionAgentId:'executor',supportsExperts:native,disabledReason:disabled,commands});
    const controls={scope:run,agents:libraryAgents,favoriteIds:favorites,skillKeys,selectedId:selection.selectedId,running,
      supportsExperts:native,legacyExecutionLabel:legacy,
      loading:false,busy:selection.busy,error:selection.error||error,notice:selection.notice,disabledReason:disabled,
      onRefresh:()=>{fetchAgents().then(setLibraryAgents)},onPrepareTeam:()=>{window.teamPrepares=(window.teamPrepares||0)+1},
      onSelect:async id=>{const ok=await selection.select(id);if(ok)setLibrary(false);return ok;},
      onUseNewChat:async id=>{window.newChatCalls.push(id);return true;},
      editAgentId,onEditHandled:()=>setEditAgentId(null),onEdit:agent=>{setEditAgentId(agent.id);setLibrary(true)},
      createMaterial,onCreateMaterialHandled:(material,issue)=>{window.authoringReceipts.push({material,issue,mounted:!!document.querySelector('[aria-label="已选制作材料"]')});setError(issue||null);setCreateMaterial(null);},
      onFavorite:async(id,pinned)=>{try{setFavorites(await saveExpertShortcut(id,pinned));setError(null)}catch(e){setError(e.message)}},
      onInspect:setDetail,onBrowse:()=>setLibrary(true)};
    return React.createElement(LanguageProvider,null,React.createElement('div',{style:{display:'flex',flexDirection:'column',height:'100vh'}},
      React.createElement('div',{style:{display:'flex',flex:1,minHeight:0}},
      library?React.createElement(AgentManager,{mode:'experts',controls,onClose:()=>setLibrary(false)}):null,
      React.createElement('div',{className:'g2-app-chat-host',hidden:library,style:{flex:1,justifyContent:'flex-end',minWidth:0}},React.createElement(${home} ? ChatFeed : ChatInputBar,{
        ...(${home} ? {projection:projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot({run_id:run,workflow_id:'',current_instruction:'',active_node_id:'',active_agent:'云宝助手',status:running?'running':'idle',messages:history,terminal_logs:[],changed_files:[]})),
          sessionRunId:run,sessionTitle:history.length?'已有任务':'',dockPositioning:companion?'absolute':'fixed',workspaceAuthorized:true,workspacePath:'/fixture/云宝工作区',
          onPickWorkspace:()=>window.workspaceClicks++} : {}),
        ref:composer,currentRunId:run,isRunning:running,isPlainLlmChat:true,permissionMode:'full',onPermissionModeChange:()=>{},onDismissSlashNotice:()=>{},
        onSendMessage:(text,attachments)=>{window.sends.push({text,attachments,expertId:selection.selectionForSend});return false;},onStopRun:()=>{},
        runtimeControls:{expert:controls,modelLabel:'测试模型',models:[],efforts:[],agents:[],workflows:[],
          onSelectModel:()=>{},onSelectEffort:()=>{},onSelectAgent:()=>{},onSelectWorkflow:()=>{},onClearWorkflow:()=>{},onManageModels:()=>{},onManageAgents:()=>{},onManageWorkflows:()=>{}}
      })),
      detail?React.createElement('aside',{style:{flex:'0 0 360px',minHeight:0}},React.createElement(ExpertDefinitionPanel,{agent:detail,controls})):null),
      React.createElement('button',{onClick:()=>setLibrary(true)},'专家集合'),
      React.createElement('output',{'data-testid':'run'},run),
      React.createElement('output',{'data-testid':'selected'},selection.selectedId||'默认助手')));
  }
  createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
  </script></body></html>` }));
  await page.setViewportSize({ width: 1000, height: 850 });
  await page.goto(`${process.env.YUNBAO_EXPERTS_TEST_URL ?? 'http://127.0.0.1:3000'}/experts-fixture`);
  if (home) await expect(page.getByTestId('g2-empty-session-title')).toBeVisible();
  else await expect(page.getByRole('heading', { name: '专家', exact: true })).toBeVisible();
  return writes;
}

test('selected expert chip fits the real home and toolbar and removes the original selection without changing the draft', async ({ page }, info) => {
  await openExperts(page, true, true);
  const input = page.getByTestId('chat-input');
  const chip = page.locator('.g2-expert-dock--selected');
  const remove = page.getByRole('button', { name: '移除专家', exact: true });
  await page.getByRole('button', { name: '召唤 云宝研发专家', exact: true }).click();
  for (const host of ['home', 'toolbar']) {
    if (host === 'toolbar') await page.evaluate(() => (window as any).setHomeHistory([
      { id: 'user', agent: 'User', text: '已有任务', timestamp: '2026-10-01T00:00:00Z' },
    ]));
    await expect(page.locator('.g2-composer-configuration .g2-expert-dock--selected')).toHaveCount(1);
    for (const width of [1000, 380, 320]) {
      await page.setViewportSize({ width, height: 700 });
      await remove.scrollIntoViewIfNeeded();
      const bounds = await chip.evaluate(node => {
        const root = node.getBoundingClientRect();
        return { left: root.left, right: root.right, width: root.width,
          children: [...node.querySelectorAll('button')].map(child => {
            const rect = child.getBoundingClientRect(); return { left: rect.left, right: rect.right, width: rect.width };
          }) };
      });
      expect(bounds.left).toBeGreaterThanOrEqual(0);
      expect(bounds.right).toBeLessThanOrEqual(width);
      for (const child of bounds.children) {
        expect(child.left).toBeGreaterThanOrEqual(bounds.left);
        expect(child.right).toBeLessThanOrEqual(bounds.right);
        expect(child.width).toBeGreaterThan(0);
      }
      await expect(input).toHaveValue('保留正文与 /skill:example');
      await page.screenshot({ path: info.outputPath(`selected-chip-${host}-${width}.png`), animations: 'disabled' });
    }
  }
  await remove.focus(); await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: '选专家', exact: true })).toBeFocused();
  await expect(chip).toHaveCount(0);
  await expect(input).toHaveValue('保留正文与 /skill:example');
  expect(await page.evaluate(() => ({ sends: (window as any).sends, calls: (window as any).calls }))).toEqual({ sends: [], calls: [] });
});

test('home context selector shares the original role, closes other menus and fits narrow or short viewports', async ({ page }) => {
  await openExperts(page, true, true);
  const trigger = page.locator('.g2-composer-configuration .g2-expert-trigger');
  const input = page.getByTestId('chat-input');
  await page.getByRole('button', { name: /^权限：/ }).click();
  await expect(page.locator('.g2-permission-dropdown')).toBeVisible();
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.g2-permission-dropdown')).toHaveCount(0);
  const menu = page.getByRole('menu', { name: '选择专家', exact: true });
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitem').filter({ hasText: '云宝研发专家' }).focus();
  await page.keyboard.press('Enter');
  await expect(trigger).toHaveAccessibleName('专家：云宝研发专家');
  await expect(page.locator('[data-home-expert-id="research"]')).toHaveAttribute('aria-pressed', 'true');
  for (const [width, height] of [[1440, 900], [800, 400], [380, 700], [320, 360]]) {
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width, height });
      await page.evaluate(value => { document.documentElement.dataset.colorScheme = value; }, theme);
      await trigger.scrollIntoViewIfNeeded();
      await trigger.focus();
      await page.keyboard.press('Enter');
      await expect(menu).toBeVisible();
      const rect = await menu.boundingBox();
      expect(rect!.x).toBeGreaterThanOrEqual(8);
      expect(rect!.y).toBeGreaterThanOrEqual(8);
      expect(rect!.x + rect!.width).toBeLessThanOrEqual(width - 8);
      expect(rect!.y + rect!.height).toBeLessThanOrEqual(height - 8);
      await page.keyboard.press('End');
      await expect(menu.getByRole('menuitem', { name: '浏览全部专家', exact: true })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await expect(input).toHaveValue('保留正文与 /skill:example');
      expect(await page.locator('body').evaluate(body => body.scrollWidth <= window.innerWidth)).toBe(true);
    }
  }
  await page.getByRole('button', { name: /全部专家|浏览专家/u }).click();
  await expect(page.getByRole('heading', { name: '专家', exact: true })).toBeVisible();
  expect(await page.evaluate(() => ({ sends: (window as any).sends, calls: (window as any).calls }))).toEqual({ sends: [], calls: [] });
});

test('home selects a favorite directly and returns to a normal conversation with its draft intact', async ({ page }, info) => {
  await openExperts(page, true, true);
  await page.evaluate(() => (window as any).setFixtureFavorites(['research']));
  const trigger = page.getByRole('button', { name: '选专家', exact: true });
  const menu = page.getByRole('menu', { name: '选择专家', exact: true });
  const favorite = menu.getByRole('menuitem', { name: '云宝研发专家', exact: true });
  const tile = page.locator('[data-home-expert-id="research"]');
  await expect(tile).toBeVisible();
  const initialHeight = await tile.evaluate(node => node.clientHeight);
  await trigger.press('Enter');
  await expect(favorite).toBeFocused();
  await expect(menu.getByRole('menuitem').first()).toHaveAccessibleName('云宝研发专家');
  await expect(menu.locator('[aria-current="true"]')).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: '回到普通对话' })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('home-select-expert.png'), animations: 'disabled' });
  await favorite.press('Enter');
  await expect(tile).toHaveAttribute('aria-pressed', 'true');
  expect(await tile.evaluate(node => node.clientHeight)).toBe(initialHeight);
  await page.getByRole('button', { name: '专家：云宝研发专家', exact: true }).press('Enter');
  await expect(favorite).toBeFocused();
  await expect(favorite).toHaveAttribute('aria-current', 'true');
  await menu.getByRole('menuitem', { name: '回到普通对话', exact: true }).press('Enter');
  await expect(trigger).toBeFocused();
  await expect(menu).toHaveCount(0);
  await expect(page.getByTestId('chat-input')).toHaveValue('保留正文与 /skill:example');
  expect(await page.evaluate(() => (window as any).sends)).toEqual([]);
});

test('empty home keeps a compact expert entry and warm brand artwork without sending or selecting', async ({ page }, info) => {
  await openExperts(page, true, true);
  await page.evaluate(() => (window as any).setFixtureFavorites([]));
  const shortcuts = page.getByRole('region', { name: '常用专家', exact: true });
  await expect(shortcuts.locator('.g2-home-expert-tile')).toHaveCount(0);
  await expect(shortcuts).toHaveCount(0);
  const trigger = page.locator('.g2-composer-configuration .g2-expert-trigger');
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { document.documentElement.dataset.colorScheme = value; }, theme);
    const mark = page.locator('.yunbao-home-peek .yunbao-brand-mark');
    await expect(mark).toHaveAttribute('data-variant', 'milk');
    await expect(mark.locator('.brand-ear').first()).toHaveCSS('fill', 'rgb(234, 104, 113)');
    await expect(mark.locator('.brand-shell').first()).toHaveCSS('fill', 'rgb(255, 253, 248)');
    await trigger.click();
    const menu = page.getByRole('menu', { name: '选择专家' });
    await expect(menu.getByText('尚无常用专家，可从集合添加。')).toHaveCount(0);
    await expect(menu.getByRole('menuitem', { name: '默认助手' })).toHaveCount(0);
    await expect(menu.getByRole('separator')).toHaveCount(0);
    await expect(menu.getByRole('menuitem', { name: '回到普通对话' })).toHaveCount(0);
    await expect(menu.getByRole('menuitem', { name: '浏览全部专家' })).toBeEnabled();
    expect((await menu.boundingBox())!.width).toBeLessThanOrEqual(280);
    await page.screenshot({ path: info.outputPath(`empty-menu-${theme}.png`), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await page.screenshot({ path: info.outputPath(`empty-home-${theme}.png`), animations: 'disabled' });
  }
  await expect(page.getByTestId('chat-input')).toHaveValue('保留正文与 /skill:example');
  expect(await page.evaluate(() => ({ sends: (window as any).sends, calls: (window as any).calls }))).toEqual({ sends: [], calls: [] });
});

test('home mascot entrance respects reduced motion and does not replay while typing', async ({ page }) => {
  await page.addInitScript(() => {
    const animate = Element.prototype.animate;
    (window as any).homeEntrances = 0;
    Element.prototype.animate = function (...args) {
      if (this.closest('.yunbao-home-peek')) (window as any).homeEntrances += 1;
      return animate.apply(this, args);
    };
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openExperts(page, true, true);
  const peek = page.locator('.yunbao-home-peek');
  const input = page.getByTestId('chat-input');
  await expect(peek).toBeVisible();
  await expect(peek).toHaveRole('button');
  await expect(peek).toHaveAccessibleName('云宝');
  expect(await page.evaluate(() => (window as any).homeEntrances)).toBe(0);
  await input.evaluate(node => { (window as any).initialHomeInput = node; });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  expect(await page.evaluate(() => (window as any).homeEntrances)).toBe(0);
  await page.evaluate(() => (window as any).setHomeHistory([{ id: 'one', agent: 'User', text: '合成消息' }]));
  await expect(peek).toHaveCount(0);
  await page.evaluate(() => (window as any).setHomeHistory([]));
  await expect(peek).toBeVisible();
  expect(await page.evaluate(() => (window as any).homeEntrances)).toBe(1);
  await input.fill('保留未发送草稿');
  await page.setViewportSize({ width: 800, height: 900 });
  expect(await page.evaluate(() => (window as any).homeEntrances)).toBe(1);
  expect(await input.evaluate(node => node === (window as any).initialHomeInput)).toBe(true);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => peek.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
  await expect(input).toHaveValue('保留未发送草稿');
  expect(await page.evaluate(() => ({ sends: (window as any).sends, calls: (window as any).calls }))).toEqual({ sends: [], calls: [] });
});

test('home mascot follows the focused composer and pointer without watching the draft', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openExperts(page, true, true);
  const input = page.getByTestId('chat-input');
  const peek = page.getByRole('button', { name: '云宝', exact: true });
  const gaze = peek.locator('.brand-gaze');
  await page.mouse.move(0, 0);
  await input.focus();
  await expect(gaze).toHaveCSS('transform', 'matrix(1, 0, 0, 1, -3, 2)');
  await peek.hover();
  await expect(gaze).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 2, -1)');
  await expect(input).toBeFocused();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(gaze).toHaveCSS('transform', 'none');
  await expect(input).toHaveValue('保留正文与 /skill:example');
});

test('home mascot responds to clicks and keyboard without stealing the draft or repeating animations', async ({ page }) => {
  await openExperts(page, true, true);
  const peek = page.getByRole('button', { name: '云宝', exact: true });
  const input = page.getByTestId('chat-input');
  await input.focus();
  await expect(peek).toHaveAttribute('data-pose', 'smile');
  await peek.click();
  await expect(peek).toHaveAttribute('data-pose', 'tilt');
  await expect(input).toBeFocused();
  await peek.click();
  await expect(peek).toHaveAttribute('data-pose', 'shy');
  expect(await peek.evaluate(node => node.getAnimations({ subtree: true }).length)).toBeLessThanOrEqual(1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await peek.focus();
  await page.keyboard.press('Enter');
  await expect(peek).toHaveAttribute('data-pose', 'look');
  await page.keyboard.press('Space');
  await expect(peek).toHaveAttribute('data-pose', 'smile');
  await expect.poll(() => peek.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
  await expect(input).toHaveValue('保留正文与 /skill:example');
  await input.press('End');
  await input.pressSequentially('abc');
  await expect(peek).toHaveAttribute('data-pose', 'smile');
  expect(await page.evaluate(() => ({ sends: (window as any).sends, calls: (window as any).calls }))).toEqual({ sends: [], calls: [] });
});

test('G2 home artwork keeps favorites, workspace and the one original draft across layout changes', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await openExperts(page, true, true);
  const input = page.getByTestId('chat-input');
  await expect(input).toHaveValue('保留正文与 /skill:example');
  await expect(page.locator('[data-home-expert-id]')).toHaveCount(5);
  expect(await page.locator('.g2-home-expert-tile .ui-card__body').evaluateAll(nodes => nodes.every(node => getComputedStyle(node).backgroundImage === 'none'))).toBe(true);
  const summon = page.getByRole('button', { name: '召唤 云宝全栈交付专家', exact: true });
  await summon.focus(); await page.keyboard.press('Enter');
  await expect(summon).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: '专家：云宝全栈交付专家', exact: true })).toBeVisible();
  await expect(page.locator('.g2-composer-configuration .g2-expert-trigger')).toHaveCount(1);
  await expect(page.locator('.yunbao-composer-toolbar .g2-expert-trigger')).toHaveCount(0);
  expect(await page.locator('.g2-chat-dock').evaluate(node => getComputedStyle(node, '::before').display)).toBe('none');
  await expect(page.getByRole('button', { name: '全部专家 · 常用 6', exact: true })).toBeVisible();
  await expect(input).toHaveValue('保留正文与 /skill:example');
  expect(await page.evaluate(() => (window as any).sends)).toEqual([]);
  expect(await page.evaluate(() => (window as any).calls)).toEqual([]);
  await page.getByTestId('g2-empty-workspace-picker').click();
  expect(await page.evaluate(() => (window as any).workspaceClicks)).toBe(1);

  for (const [width, height] of [[1440, 900], [800, 900], [380, 700], [800, 400]]) {
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width, height });
      const model = page.getByTestId('composer-model-trigger');
      if (width === 380) {
        await expect(model).toHaveAttribute('title', /测试模型/u);
        await expect(model.locator('.g2-model-pill-icon')).toBeVisible();
        await expect(model.locator('.g2-model-pill-chevron')).toBeHidden();
      } else if (width === 1440) {
        await expect(model.locator('.g2-model-pill-name')).toBeVisible();
        await expect(model.locator('.g2-model-pill-icon')).toBeHidden();
      }
      await page.evaluate(value => { document.documentElement.dataset.colorScheme = value; }, theme);
      const geometry = await page.locator('.g2-chat-feed-host').evaluate(host => {
        const composer = host.querySelector('.yunbao-composer-card')!.getBoundingClientRect();
        const rect = host.getBoundingClientRect();
        const context = host.querySelector('.g2-home-mascot')!.getBoundingClientRect();
        const peek = host.querySelector('.yunbao-home-peek')!.getBoundingClientRect();
        const controls = host.querySelector('.g2-composer-configuration')!.getBoundingClientRect();
        const grid = getComputedStyle(host.querySelector('.g2-home-shortcuts__list')!);
        return { composer: { width: composer.width, height: composer.height, left: composer.left, right: composer.right },
          host: { width: rect.width, left: rect.left, right: rect.right }, context: { width: context.width, height: context.height },
          peek: { width: peek.width, height: peek.height, left: peek.left, bottom: peek.bottom }, controlsTop: controls.top, controlsBottom: controls.bottom, composerBottom: composer.bottom, composerTop: composer.top,
          gutter: getComputedStyle(host).scrollbarGutter, offsetWidth: (host as HTMLElement).offsetWidth,
          contentWidth: host.clientWidth - parseFloat(getComputedStyle(host).paddingLeft) - parseFloat(getComputedStyle(host).paddingRight),
          shortcutsLayout: grid.display, scrollWidth: host.scrollWidth, clientWidth: host.clientWidth };
      });
      expect(geometry.composer.width).toBeLessThanOrEqual(780);
      expect(geometry.composer.height).toBeGreaterThanOrEqual(204);
      expect(Math.abs(geometry.context.width - geometry.composer.width)).toBeLessThan(1);
      expect(geometry.peek.width).toBe(65);
      expect(geometry.peek.height).toBe(36);
      expect(Math.abs(geometry.peek.bottom - geometry.composerTop)).toBeLessThan(1);
      expect(geometry.controlsTop).toBeGreaterThan(geometry.composerTop);
      expect(geometry.controlsBottom).toBeLessThanOrEqual(geometry.composerBottom);
      await expect(page.locator('.g2-composer-configuration .g2-permission-pill-label')).toBeVisible();
      await page.getByRole('button', { name: '权限：Full', exact: true }).click();
      await expect(page.getByRole('menuitemradio', { name: /Full/u })).toBeFocused();
      const permissionMenu = await page.locator('.g2-permission-dropdown').boundingBox();
      expect(permissionMenu!.x).toBeGreaterThanOrEqual(7);
      expect(permissionMenu!.x + permissionMenu!.width).toBeLessThanOrEqual(width - 7);
      expect(permissionMenu!.y).toBeGreaterThanOrEqual(7);
      expect(permissionMenu!.y + permissionMenu!.height).toBeLessThanOrEqual(height - 7);
      await page.getByRole('menuitemradio', { name: /Full/u }).click();
      await expect(page.getByRole('button', { name: '权限：Full', exact: true })).toBeFocused();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menuitemradio', { name: /Full/u })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '权限：Full', exact: true })).toBeFocused();
      // Classic WebKit scrollbars occupy space; center within the actual viewport,
      // without a second active-transcript scrollbar compensation on the home Dock.
      expect(Math.abs((geometry.composer.left - geometry.host.left) - (geometry.host.left + geometry.clientWidth - geometry.composer.right)), JSON.stringify({ width, height, theme, ...geometry })).toBeLessThan(1);
      expect(geometry.shortcutsLayout).toBe('flex');
      expect(geometry.scrollWidth).toBe(geometry.clientWidth);
      await expect(input).toHaveValue('保留正文与 /skill:example');
      await page.getByRole('button', { name: '全部专家', exact: false }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`expert-home-${width}-${height}-${theme}.png`), animations: 'disabled' });
    }
  }
  await page.setViewportSize({ width: 1000, height: 850 });
  await page.getByRole('button', { name: '全部专家', exact: false }).click();
  await expect(page.getByRole('heading', { name: '专家', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '返回对话', exact: true }).click();
  await expect(input).toHaveValue('保留正文与 /skill:example');
  await page.evaluate(() => (window as any).switchEngine(false));
  await expect(summon).toBeDisabled();
  await page.evaluate(() => (window as any).switchEngine(true));
  await expect(summon).toBeEnabled();
  await page.evaluate(() => (window as any).setHomeCompanion(true));
  await expect(page.locator('.g2-home-shortcuts')).toHaveCount(0);
  await expect(input).toHaveValue('保留正文与 /skill:example');
  await page.evaluate(() => (window as any).setHomeCompanion(false));
  await expect(summon).toBeEnabled();
  await input.focus();
  const originalInput = await input.elementHandle();
  await page.evaluate(() => (window as any).setHomeHistory([{ id: 'user', agent: 'User', text: '开始实际任务', timestamp: '2026-10-01T00:00:00Z' }]));
  await expect(page.locator('.g2-home-shortcuts')).toHaveCount(0);
  await expect(page.locator('.yunbao-home-peek')).toHaveCount(0);
  expect(await page.locator('.g2-chat-message-frame').evaluate(node => node.getBoundingClientRect().width)).toBe(760);
  expect(await input.evaluate((node, original) => node === original, originalInput)).toBe(true);
  await expect(input).toBeFocused();
  await expect(page.locator('.g2-composer-configuration .g2-composer-workspace.is-readonly')).toContainText('云宝工作区');
  await expect(page.locator('.g2-composer-configuration .g2-expert-trigger')).toHaveCount(1);
  await expect(input).toHaveValue('保留正文与 /skill:example');
  expect(errors).toEqual([]);
});

const expertAuthoringAdvice = {
  prompt: '## 关键判断\n核对来源与证据，再给出建议。', source: 'llm',
  draft: {
    name: '云宝证据顾问', description: '核对业务依据与验证结果',
    markdownDoc: '## 关键判断\n核对来源与证据，再给出建议。',
    skills: ['test/review'], skillUsage: { 'test/review': { required: true, when: '交付前核对证据', avoid: '闲聊时不调用' } },
    tags: ['证据核对'],
  },
  assumptions: ['先面向个人项目使用'], gaps: ['还需确认业务资料来源'], references_read: false,
};

test('fixed expert material stays explicit, removable and separate from late generation or new drafts', async ({ page }, info) => {
  page.setDefaultTimeout(8_000);
  await openExperts(page);
  const document = JSON.parse(readFileSync(new URL('../../../packages/shared-types/fixtures/task-notes.json', import.meta.url), 'utf8')).document;
  const material = { kind: 'task_note_selection', selection: {
    selection_id: 'fixed-creator-selection', source: { kind: 'live', run_id: document.run_id, document_id: document.id, revision: document.revision },
    selected_at: '2026-10-10T01:00:00Z', entries: [document.entries[0]],
  } };
  await page.evaluate(material => (window as any).createExpertFromMaterial(material), material);
  const editor = page.getByRole('dialog', { name: '创建专家', exact: true });
  await expect(editor.getByRole('button', { name: '预览任务记录 · 1 项', exact: true })).toBeVisible();
  await editor.getByRole('button', { name: '手工编辑' }).click();
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  const previewButton = editor.getByRole('button', { name: '预览任务记录 · 1 项', exact: true });
  await previewButton.click();
  const preview = page.getByRole('dialog', { name: '任务记录 · 1 项', exact: true });
  await expect(preview).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);
  await expect(editor).toBeVisible();
  await expect(previewButton).toBeFocused();
  expect(await page.evaluate(() => (window as any).generationRequests)).toEqual([]);
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  await expect(editor).toContainText('没有可用的模型');
  expect(await page.evaluate(() => (window as any).generationRequests[0].task_note_materials)).toEqual([material]);
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await expect(editor.getByRole('button', { name: '预览任务记录 · 1 项', exact: true })).toBeVisible();
  let release: (() => void) | undefined;
  await page.route('**/api/agents/generate-prompt', async route => {
    await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ json: expertAuthoringAdvice });
  });
  for (const theme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: 380, height: 600 });
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate(value => { document.documentElement.dataset.colorScheme = value; document.documentElement.style.colorScheme = value; }, theme);
    await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
    const sources = editor.getByRole('region', { name: '已选固定材料', exact: true });
    await sources.scrollIntoViewIfNeeded();
    expect(await sources.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await expect(editor.getByRole('button', { name: '保存专家', exact: true })).toBeInViewport();
    await page.screenshot({ path: info.outputPath(`expert-fixed-material-${theme}.png`) });
  }
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  await expect.poll(() => Boolean(release)).toBe(true);
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await editor.getByRole('button', { name: '移除任务记录 · 1 项', exact: true }).click();
  release?.();
  const review = editor.locator('.g2-expert-draft-review');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(review).toBeVisible();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(review.getByRole('button', { name: '应用所选建议', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => (window as any).definitionWrites)).toEqual([]);
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  await expect(editor.getByRole('button', { name: '预览任务记录 · 1 项', exact: true })).toHaveCount(0);
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  await expect(editor).toContainText('先描述专家的用途');
});

test('note selections cannot replace a busy authoring draft and are acknowledged only after mounting', async ({ page }, info) => {
  await openExperts(page);
  const material = { kind: 'note_selection', id: 'note-fixed', name: '业务判断', path: '/notes/business.md',
    content: 'NOTE_SELECTED_RULE：只使用当次证据。', from: 8, to: 36, captured_at: '2026-10-10T01:00:00Z' };
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog', { name: '创建专家', exact: true });
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByRole('textbox', { name: '专家名称', exact: true }).fill('不可覆盖的人工稿');
  await page.evaluate(material => (window as any).createExpertFromMaterial(material), material);
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '专家名称', exact: true })).toHaveValue('不可覆盖的人工稿');
  expect(await page.evaluate(() => (window as any).authoringReceipts[0])).toMatchObject({ mounted: false, issue: expect.stringContaining('正在使用') });
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await page.evaluate(material => (window as any).createExpertFromMaterial(material), material);
  const previewButton = editor.getByRole('button', { name: '预览笔记选文 · 业务判断', exact: true });
  await previewButton.click();
  await expect(page.getByRole('dialog', { name: '笔记选文 · 业务判断', exact: true })).toContainText(material.content);
  await page.keyboard.press('Escape');
  await expect(previewButton).toBeFocused();
  await editor.getByRole('button', { name: '手工编辑' }).click();
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await expect(previewButton).toBeVisible();
  expect(await page.evaluate(() => (window as any).authoringReceipts[1])).toMatchObject({ mounted: true, material });
  expect(await page.evaluate(() => (window as any).generationRequests)).toEqual([]);
  await previewButton.click();
  const preview = page.getByRole('dialog', { name: '笔记选文 · 业务判断', exact: true });
  await expect(preview).toContainText(material.content);
  await expect(preview).toContainText('选区 8–36');
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);
  await expect(editor).toBeVisible();
  await expect(previewButton).toBeFocused();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  await expect(editor).toContainText('没有可用的模型');
  expect(await page.evaluate(() => (window as any).generationRequests[0].note_selections)).toEqual([material]);
  for (const theme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: 380, height: 600 });
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate(value => { document.documentElement.dataset.colorScheme = value; document.documentElement.style.colorScheme = value; }, theme);
    await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
    const sources = editor.getByRole('region', { name: '已选笔记段落', exact: true });
    await sources.scrollIntoViewIfNeeded();
    expect(await sources.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await expect(editor.getByRole('button', { name: '保存专家', exact: true })).toBeInViewport();
    await page.screenshot({ path: info.outputPath(`expert-note-selection-${theme}.png`) });
  }
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await editor.getByRole('button', { name: '移除笔记选文 · 业务判断', exact: true }).click();
  await expect(previewButton).toHaveCount(0);
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  await expect(editor).toContainText('先描述专家的用途');
  expect(await page.evaluate(() => (window as any).definitionWrites)).toEqual([]);
});

test('selected reference documents are removable, bounded and reviewed without implicit saving', async ({ page }, info) => {
  page.setDefaultTimeout(10_000);
  await openExperts(page);
  let submitted: any;
  await page.route('**/api/agents/generate-prompt', route => {
    submitted = route.request().postDataJSON();
    return route.fulfill({ json: { ...expertAuthoringAdvice, materials: submitted.reference_paths.map((path: string) => ({
      kind: 'attachment', key: path, path, status: 'read', characters: 321,
    })) } });
  });
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog');
  const input = editor.getByRole('textbox', { name: '参考文件路径', exact: true });
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await editor.getByText('参考材料（可选）', { exact: true }).click();
  const selectedPath = '/本机资料/' + '行业规则'.repeat(15) + ' [已选].md';
  for (const path of [selectedPath, '/not-selected.md', selectedPath]) {
    await input.fill(path);
    await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
    await editor.getByRole('button', { name: '添加文件', exact: true }).click();
  }
  await expect(editor.locator('.g2-expert-reference-input li')).toHaveCount(2);
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await editor.getByRole('button', { name: '移除参考材料 /not-selected.md', exact: true }).click();
  await expect(editor.locator('.g2-expert-reference-input li')).toHaveCount(1);
  // Files alone can start a proposal; they do not become registry fields.
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  await expect(editor.locator('.g2-expert-draft-review')).toBeVisible();
  expect(submitted).toMatchObject({ name: '', purpose: '', reference_paths: [selectedPath] });
  const sources = editor.locator('.g2-expert-generation-materials');
  await sources.locator('summary').click();
  await expect(sources).toContainText('参考文件');
  await expect(sources).toContainText(selectedPath);
  expect(await page.evaluate(() => (window as any).definitionWrites)).toEqual([]);
  for (const theme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: 380, height: 600 });
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate(value => { document.documentElement.dataset.colorScheme = value; document.documentElement.style.colorScheme = value; }, theme);
    const fileMaterials = editor.locator('details').filter({ has: page.locator('summary', { hasText: /^参考材料（可选）/ }) });
    await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
    await fileMaterials.scrollIntoViewIfNeeded();
    expect(await fileMaterials.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await expect(editor.getByRole('button', { name: '保存专家', exact: true })).toBeInViewport();
    await expect(editor.getByRole('button', { name: '保存专家', exact: true })).toHaveAttribute('data-button-variant', 'inverted');
    await page.screenshot({ path: info.outputPath(`expert-reference-selection-${theme}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await editor.getByText('参考材料（可选）', { exact: true }).click();
  await expect(editor.locator('.g2-expert-reference-input li')).toHaveCount(0);
  for (let index = 0; index < 9; index++) {
    await input.fill(`/material-${index}.md`);
    await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
    await editor.getByRole('button', { name: '添加文件', exact: true }).click();
  }
  await expect(editor.getByText('最多选择 8 份文件，请先移除不需要的材料。', { exact: true })).toBeVisible();
  await expect(editor.locator('.g2-expert-reference-input li')).toHaveCount(8);
});

test('reference read errors and changes during generation retain inputs and require fresh review', async ({ page }) => {
  page.setDefaultTimeout(10_000);
  await openExperts(page);
  let release: (() => void) | undefined;
  let count = 0;
  await page.route('**/api/agents/generate-prompt', async route => {
    if (++count === 1) return route.fulfill({ status: 400, json: { detail: { message: '参考材料不存在：/missing.md；尚未调用模型，输入已保留。' } } });
    await new Promise<void>(resolve => { release = resolve; });
    return route.fulfill({ json: expertAuthoringAdvice });
  });
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await editor.getByText('参考材料（可选）', { exact: true }).click();
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await editor.getByRole('textbox', { name: '参考文件路径', exact: true }).fill('/missing.md');
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await editor.getByRole('button', { name: '添加文件', exact: true }).click();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '用途与需求', exact: true }).fill('不要编造缺失的业务规则。');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  await expect(editor.getByText('参考材料不存在：/missing.md；尚未调用模型，输入已保留。', { exact: true })).toBeVisible();
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await expect(editor.getByRole('button', { name: '移除参考材料 /missing.md', exact: true })).toBeVisible();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '用途与需求', exact: true })).toHaveValue('不要编造缺失的业务规则。');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  await expect.poll(() => Boolean(release)).toBe(true);
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await editor.getByRole('button', { name: '移除参考材料 /missing.md', exact: true }).click();
  release?.();
  const review = editor.locator('.g2-expert-draft-review');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(review).toBeVisible();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(review.getByRole('button', { name: '应用所选建议', exact: true })).toBeDisabled();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(review.getByRole('checkbox', { name: '应用角色正文', exact: true })).not.toBeChecked();
  expect(await page.evaluate(() => (window as any).definitionWrites)).toEqual([]);
});

test('trial feedback revises the current expert draft without replacing manual edits or other fields', async ({ page }, info) => {
  page.setDefaultTimeout(8_000);
  await openExperts(page);
  const original = await page.evaluate(() => (window as any).fixtureAgents.find((agent: any) => agent.id === 'research'));
  const requests: any[] = [];
  let release: (() => void) | undefined;
  await page.route('**/api/agents/generate-prompt', async route => {
    requests.push(route.request().postDataJSON());
    await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ json: expertAuthoringAdvice });
  });
  await page.getByRole('button', { name: '更多操作：云宝研发专家', exact: true }).click();
  await page.getByRole('menuitem', { name: '编辑 云宝研发专家', exact: true }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成修改建议', exact: true }).click();
  await expect(editor.getByText('请说明本次修改要求或试用反馈；当前编辑稿保留。', { exact: true })).toBeVisible();
  expect(requests).toEqual([]);
  const feedback = editor.getByRole('textbox', { name: '本次修改与试用反馈', exact: true });
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await feedback.fill('实际试用遗漏来源，只补来源核对；不改名称、方法或适用范围。');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '角色正文', exact: true }).fill(original.markdownDoc + '\n生成前的人工补充。');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成修改建议', exact: true }).click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0].current_draft).toEqual({
    markdownDoc: original.markdownDoc + '\n生成前的人工补充。', skillUsage: {}, tags: original.tags, examplePrompts: [],
  });
  expect(requests[0].purpose).toContain('实际试用遗漏来源');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '角色正文', exact: true }).fill('生成期间继续写的人工稿。');
  await expect.poll(() => Boolean(release)).toBe(true); release?.();
  const review = editor.locator('.g2-expert-draft-review');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(review).toBeVisible();
  for (const label of ['应用名称', '应用简介', '应用角色正文', '应用方法绑定', '应用标签']) {
    await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
    await expect(review.getByRole('checkbox', { name: label, exact: true })).not.toBeChecked();
  }
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue('生成期间继续写的人工稿。');
  for (const theme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: 380, height: 600 });
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate(value => { document.documentElement.dataset.colorScheme = value; document.documentElement.style.colorScheme = value; }, theme);
    await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
    await feedback.scrollIntoViewIfNeeded();
    expect(await editor.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await expect(editor.getByRole('button', { name: '保存专家', exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath(`expert-revision-${theme}.png`) });
  }
  await page.setViewportSize({ width: 1050, height: 900 });
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await review.getByText('应用角色正文', { exact: true }).click();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await review.getByRole('button', { name: '应用所选建议', exact: true }).click();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(feedback).toHaveValue('实际试用遗漏来源，只补来源核对；不改名称、方法或适用范围。');
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const saved = await page.evaluate(() => (window as any).definitionWrites[0]);
  expect(saved.previous).toEqual(original);
  expect(saved.agent).toMatchObject({ id: original.id, name: original.name, description: original.description,
    avatar: original.avatar, tags: original.tags, markdownDoc: expertAuthoringAdvice.draft.markdownDoc, skills: [], skillUsage: {} });
  expect(saved.agent).not.toHaveProperty('purpose');
  expect(saved.agent).not.toHaveProperty('current_draft');
  expect(await page.evaluate(() => (window as any).calls)).toEqual([]);
  await page.getByRole('button', { name: '更多操作：云宝研发专家', exact: true }).click();
  await page.getByRole('menuitem', { name: '编辑 云宝研发专家', exact: true }).click();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(feedback).toHaveValue('');
});

test('purpose-first expert advice needs explicit field application before saving or summoning', async ({ page }, info) => {
  page.setDefaultTimeout(10_000);
  await openExperts(page);
  let request: any;
  await page.route('**/api/agents/generate-prompt', route => {
    request = route.request().postDataJSON();
    return route.fulfill({ json: expertAuthoringAdvice });
  });
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog');
  const purpose = '我需要一个核对项目证据的专家，先确认来源，区分事实与判断，并在交付前检查。';
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '用途与需求', exact: true }).fill(purpose);
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('combobox', { name: '创建来源', exact: true }).click();
  await page.getByRole('option', { name: '从技能组合专家', exact: true }).click();
  await editor.getByText('测试审查方法', { exact: true }).click();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  const review = editor.locator('.g2-expert-draft-review');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(review).toBeVisible();
  expect(request).toMatchObject({ name: '', purpose, description: '', skill_keys: ['test/review'] });
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '专家名称', exact: true })).toHaveValue('');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue('');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(review.getByRole('checkbox', { name: '应用名称', exact: true })).toBeChecked();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(review.getByRole('checkbox', { name: '应用方法绑定', exact: true })).not.toBeChecked();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await review.getByText('应用方法绑定', { exact: true }).click();
  await editor.getByText('假设与待补充', { exact: true }).click();
  await expect(editor.getByText('还需确认业务资料来源', { exact: true })).toBeVisible();
  await editor.getByText('假设与待补充', { exact: true }).click();
  for (const theme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: 640, height: 600 });
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate(value => { document.documentElement.dataset.colorScheme = value; document.documentElement.style.colorScheme = value; }, theme);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
    await review.scrollIntoViewIfNeeded();
    expect(await review.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath(`expert-advice-${theme}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => { document.documentElement.dataset.colorScheme = 'light'; document.documentElement.style.colorScheme = 'light'; });
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await review.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('expert-advice-wide.png') });
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await review.getByRole('button', { name: '应用所选建议', exact: true }).click();
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '专家名称', exact: true })).toHaveValue(expertAuthoringAdvice.draft.name);
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '专家简介', exact: true })).toHaveValue(expertAuthoringAdvice.draft.description);
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '用途与需求', exact: true })).toHaveValue(purpose);
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue(expertAuthoringAdvice.draft.markdownDoc);
  await editor.getByText('假设与待补充', { exact: true }).click();
  await expect(editor.getByText('还需确认业务资料来源', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).definitionWrites)).toEqual([]);
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const saved = await page.evaluate(() => (window as any).definitionWrites[0].agent);
  expect(saved).toMatchObject(expertAuthoringAdvice.draft);
  expect(saved).not.toHaveProperty('purpose');
  expect(saved).not.toHaveProperty('modelId');
  expect(await page.evaluate(() => (window as any).calls)).toEqual([]);
  await page.getByRole('button', { name: '召唤到当前对话', exact: true }).click();
  await expect(page.getByRole('button', { name: '专家：云宝证据顾问', exact: true })).toBeVisible();
  await expect(page.getByTestId('chat-input')).toHaveValue('保留正文与 /skill:example');
  expect(await page.evaluate(() => (window as any).sends)).toEqual([]);
});

test('structured advice preserves edits during and after generation and applies only selected fields', async ({ page }) => {
  page.setDefaultTimeout(10_000);
  await openExperts(page);
  let release: (() => void) | undefined;
  await page.route('**/api/agents/generate-prompt', async route => {
    await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ json: expertAuthoringAdvice });
  });
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '用途与需求', exact: true }).fill('核对业务证据');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByRole('textbox', { name: '专家名称', exact: true }).fill('我的人工名称');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '角色正文', exact: true }).fill('人工判断正文');
  await expect.poll(() => Boolean(release)).toBe(true); release?.();
  const review = editor.locator('.g2-expert-draft-review');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(review).toBeVisible();
  for (const label of ['应用名称', '应用简介', '应用角色正文', '应用方法绑定', '应用标签']) {
    await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
    await expect(review.getByRole('checkbox', { name: label, exact: true })).not.toBeChecked();
  }
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(review.getByRole('button', { name: '应用所选建议', exact: true })).toBeDisabled();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await review.getByText('应用名称', { exact: true }).click();
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByRole('textbox', { name: '专家名称', exact: true }).fill('更新后的人工名称');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(review.getByRole('checkbox', { name: '应用名称', exact: true })).not.toBeChecked();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await review.getByText('应用简介', { exact: true }).click();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await review.getByRole('button', { name: '应用所选建议', exact: true }).click();
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '专家名称', exact: true })).toHaveValue('更新后的人工名称');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue('人工判断正文');
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '专家简介', exact: true })).toHaveValue(expertAuthoringAdvice.draft.description);
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const saved = await page.evaluate(() => (window as any).definitionWrites[0].agent);
  expect(saved).toMatchObject({ name: '更新后的人工名称', markdownDoc: '人工判断正文', skills: [], skillUsage: {}, tags: [] });
});

test('expert creation uses the same manual editor and separates save from summon and send', async ({ page }) => {
  await openExperts(page);
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog');
  await expect(editor.getByText('MCP Hub Server Bindings')).toHaveCount(0);
  await expect(editor.getByRole('combobox', { name: 'Model', exact: true })).toHaveCount(0);
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByRole('textbox', { name: '专家名称', exact: true }).fill('手工专家');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '用途与需求', exact: true }).fill('核对业务边界和证据');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '角色正文', exact: true }).fill('## 关键判断\n保持人工稿。');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  await expect(editor.getByText('没有可用的模型；输入保留，可手工编辑或明确使用模板。')).toBeVisible();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue('## 关键判断\n保持人工稿。');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '使用模板', exact: true }).click();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '生成稿（只读）', exact: true })).toHaveValue('## 定位与适用范围\n待核对的模板。');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue('## 关键判断\n保持人工稿。');
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const savedNotice = page.getByRole('status').filter({ hasText: '已保存「手工专家」' });
  await expect(savedNotice).toBeVisible();
  await expect(savedNotice).toContainText('选择一个对话开始使用。');
  const records = await page.evaluate(() => ({ writes: (window as any).definitionWrites, calls: (window as any).calls, sends: (window as any).sends }));
  expect(records.calls).toEqual([]); expect(records.sends).toEqual([]);
  expect(records.writes[0]).toMatchObject({ previous: null, agent: { profileKind: 'expert', agentType: 'clutch', markdownDoc: '## 关键判断\n保持人工稿。' } });
  expect(records.writes[0].agent).not.toHaveProperty('modelId');
  expect(records.writes[0].agent).not.toHaveProperty('mcpServerIds');
  await page.getByRole('button', { name: '召唤到当前对话', exact: true }).click();
  await expect(page.getByRole('button', { name: '专家：手工专家', exact: true })).toBeVisible();
  await expect(page.getByTestId('chat-input')).toHaveValue('保留正文与 /skill:example');
  expect(await page.evaluate(() => (window as any).sends)).toEqual([]);
});

test('saved expert offers the existing new-task action without selecting or sending in the source', async ({ page }, info) => {
  await openExperts(page);
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByRole('textbox', { name: '专家名称', exact: true }).fill('试用专家');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '角色正文', exact: true }).fill('## 关键判断\n保留证据。');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('combobox', { name: '创建来源', exact: true }).click();
  await page.getByRole('option', { name: '从技能组合专家', exact: true }).click();
  await editor.getByText('测试审查方法', { exact: true }).click();
  await editor.getByText('必要方法 · test/review', { exact: true }).click();
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const trial = page.getByRole('button', { name: '在新任务试用', exact: true });
  await expect(trial).toBeEnabled();
  await page.evaluate(() => (window as any).setFixtureSkillKeys([]));
  await expect(trial).toBeDisabled();
  await page.evaluate(() => { (window as any).setFixtureSkillKeys(['test/review']); (window as any).switchEngine(false); });
  await expect(trial).toBeEnabled();
  await expect(page.getByRole('button', { name: '召唤到当前对话', exact: true })).toBeDisabled();
  for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width: 380, height: 600 });
    await page.emulateMedia({ colorScheme: theme as 'light' | 'dark' });
    await page.evaluate(value => { document.documentElement.dataset.colorScheme = value; }, theme);
    expect(await trial.evaluate(node => { const box = node.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth; })).toBe(true);
    await page.screenshot({ path: info.outputPath(`expert-save-receipt-${theme}.png`) });
  }
  await trial.click();
  const result = await page.evaluate(() => ({
    saved: (window as any).definitionWrites[0].agent,
    trials: (window as any).newChatCalls,
    selections: (window as any).calls,
    sends: (window as any).sends,
  }));
  expect(result.trials).toEqual([result.saved.id]);
  expect(result.selections).toEqual([]);
  expect(result.sends).toEqual([]);
  await page.evaluate(() => (window as any).changeRun('another-source'));
  await expect(trial).toBeDisabled();
  await expect(page.getByText('来源对话已改变，请返回来源对话后再操作。', { exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).changeRun('draft'));
  await expect(trial).toBeEnabled();
  await page.evaluate(() => (window as any).setFixtureAgents([]));
  await expect(trial).toBeDisabled();
});

test('a save receipt keeps the editor source when the active conversation changes before saving', async ({ page }) => {
  await openExperts(page);
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByRole('textbox', { name: '专家名称', exact: true }).fill('来源专家');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '角色正文', exact: true }).fill('保留原编辑来源。');
  await page.evaluate(() => (window as any).changeRun('another-source'));
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByRole('button', { name: '在新任务试用', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: '召唤到当前对话', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => (window as any).newChatCalls)).toEqual([]);
  await page.evaluate(() => (window as any).changeRun('draft'));
  await expect(page.getByRole('button', { name: '在新任务试用', exact: true })).toBeEnabled();
});

test('six bundled Yunbao roles start in the same editor and only explicit saves populate the library', async ({ page }, info) => {
  await openExperts(page);
  await page.evaluate(() => (window as any).setFixtureAgents([]));
  await expect(page.locator('.g2-expert-card')).toHaveCount(0);
  await page.route('**/api/agents/examples', route => route.fulfill({ json: examplePreview }));
  await page.route('**/api/agents/import-preview', route => route.fulfill({ json: examplePreview }));
  for (const [index, role] of examplePreview.roles.entries()) {
    await page.getByRole('button', { name: '创建专家', exact: true }).click();
    await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
    const editor = page.getByRole('dialog');
    await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
    await editor.getByRole('combobox', { name: '创建来源', exact: true }).click();
    await page.getByRole('option', { name: '从云宝样本开始', exact: true }).click();
    await expect(editor.getByText('六位云宝样本是独立编写的角色核心；选择后仍需明确保存。未安装参考包技能，可按需绑定已有方法。')).toBeVisible();
    expect(await page.evaluate(() => (window as any).definitionWrites.length)).toBe(index);
    await editor.getByText(`${role.name} · ${role.path}`, { exact: true }).click();
    await editor.getByRole('button', { name: '使用此角色草稿', exact: true }).click();
    await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
    await expect(editor.getByRole('textbox', { name: '专家名称', exact: true })).toHaveValue(role.name);
    await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
    await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue(role.markdownDoc);
    if (!index) await editor.getByRole('textbox', { name: '角色正文', exact: true }).fill(role.markdownDoc + '\n\n本任务保持已有技术栈。');
    await editor.getByRole('button', { name: '保存专家', exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expect(page.locator('.g2-expert-card')).toHaveCount(index + 1);
  }
  const writes = await page.evaluate(() => (window as any).definitionWrites);
  for (const [index, { agent, previous }] of writes.entries()) {
    const role = examplePreview.roles[index];
    expect(previous).toBeNull();
    expect(agent.avatar).toBe(role.defaults.avatar);
    expect(agent.tags).toEqual(role.defaults.tags);
    expect(agent.skills).toEqual([]);
    expect(agent.expertSource.rolePath).toBe(role.path);
    expect(agent.expertSource.adaptationNotes).toEqual(expect.arrayContaining(role.defaults.adaptationNotes));
  }
  expect(await page.evaluate(() => (window as any).generationRequests)).toEqual([]);
  expect(await page.evaluate(() => (window as any).sends)).toEqual([]);
  expect(await page.evaluate(() => (window as any).calls)).toEqual([]);
  await page.setViewportSize({ width: 1440, height: 960 });
  await expect.poll(async () => page.locator('.g2-expert-grid').evaluate(node =>
    getComputedStyle(node).gridTemplateColumns.split(' ').length)).toBe(4);
  await page.screenshot({ path: info.outputPath('yunbao-examples-collection.png') });
  const card = page.locator(`.g2-expert-card[data-expert-id="${writes[1].agent.id}"]`);
  await card.getByRole('button', { name: '设为常用', exact: true }).click();
  await card.getByRole('button', { name: /^(?:本次使用|下轮使用|召唤|准备新任务)$/u }).click();
  await expect(page.getByRole('button', { name: '专家：云宝全栈交付专家', exact: true })).toBeVisible();
  await expect(page.getByTestId('chat-input')).toHaveValue('保留正文与 /skill:example');
});

test('skill references need preview and explicit selection and remain scoped to the chosen method', async ({ page }, info) => {
  page.setDefaultTimeout(10_000);
  await openExperts(page);
  const reads: any[] = []; let submitted: any;
  await page.route('**/api/agents/skill-reference-preview', route => {
    const input = route.request().postDataJSON(); reads.push(input);
    return route.fulfill({ json: { ...input, source: '/methods/review/' + input.path,
      content: '1|REFERENCE_ONLY_RULE：核验原始依据，不沿用旧结论。', characters: 49, truncated: false } });
  });
  await page.route('**/api/agents/generate-prompt', route => {
    submitted = route.request().postDataJSON();
    return route.fulfill({ json: { ...expertAuthoringAdvice, references_read: true, materials: [
      { kind: 'skill_reference', key: 'test/review', path: 'references/rules.md', status: 'read', characters: 49 },
    ] } });
  });
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog', { name: '创建专家', exact: true });
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '用途与需求', exact: true }).fill('按参考规则提炼业务判断');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('combobox', { name: '创建来源', exact: true }).click();
  await page.getByRole('option', { name: '从技能组合专家', exact: true }).click();
  await editor.getByText('测试审查方法', { exact: true }).click();
  await editor.getByText('方法参考（可选）', { exact: true }).click();
  const section = editor.getByLabel('方法参考选取', { exact: true });
  const path = section.getByRole('textbox', { name: 'Skill 相对参考路径', exact: true });
  await path.fill('references/rules.md');
  await section.getByRole('button', { name: '预览参考', exact: true }).click();
  const preview = page.getByRole('dialog', { name: '参考文件', exact: true });
  await expect(preview.getByRole('textbox', { name: '参考正文（只读）' })).toHaveValue(/REFERENCE_ONLY_RULE/);
  await expect(preview.getByRole('button', { name: '关闭', exact: true })).toBeFocused();
  expect(submitted).toBeUndefined();
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);
  await expect(editor).toBeVisible();
  await expect(section.getByRole('button', { name: '预览参考', exact: true })).toBeFocused();
  await expect(section.getByLabel('已选择的方法参考')).toHaveCount(0);
  await section.getByRole('button', { name: '预览参考', exact: true }).click();
  await preview.getByRole('button', { name: '用于本次生成', exact: true }).click();
  await expect(section.getByLabel('已选择的方法参考').locator('li')).toHaveCount(1);
  await path.fill('references/next.md');
  await section.getByLabel('已选择的方法参考').getByRole('button', { name: '查看', exact: true }).click();
  await preview.getByRole('button', { name: '用于本次生成', exact: true }).click();
  await expect(path).toHaveValue('references/next.md');
  await path.fill('references/rules.md');
  await section.getByRole('button', { name: '预览参考', exact: true }).click();
  await preview.getByRole('button', { name: '用于本次生成', exact: true }).click();
  await expect(section.getByLabel('已选择的方法参考').locator('li')).toHaveCount(1);
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  await expect(editor.locator('.g2-expert-draft-review')).toBeVisible();
  expect(submitted.skill_references).toEqual([{ key: 'test/review', path: 'references/rules.md' }]);
  expect(reads.every(read => read.key === 'test/review')).toBe(true);
  expect(await page.evaluate(() => (window as any).definitionWrites)).toEqual([]);
  for (const theme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: 380, height: 600 });
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate(value => { document.documentElement.dataset.colorScheme = value; document.documentElement.style.colorScheme = value; }, theme);
    await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
    await section.scrollIntoViewIfNeeded();
    expect(await section.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await expect(editor.getByRole('button', { name: '保存专家', exact: true })).toBeInViewport();
    await page.screenshot({ path: info.outputPath(`expert-skill-reference-${theme}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await editor.locator('.g2-agent-selection-pills').getByRole('button', { name: '测试审查方法' }).click();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('checkbox', { name: '应用角色正文', exact: true })).not.toBeChecked();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  expect(submitted.skill_references).toEqual([]);
});

test('skill reference errors and late previews preserve the manual editor and a new draft', async ({ page }) => {
  page.setDefaultTimeout(10_000);
  await openExperts(page);
  let waiting: Route | undefined;
  await page.route('**/api/agents/skill-reference-preview', route => {
    if (route.request().postDataJSON().path === 'missing.md') return route.fulfill({ status: 400, json: { detail: { message: '参考读取失败：文件已移走' } } });
    waiting = route;
  });
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog', { name: '创建专家', exact: true });
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByRole('textbox', { name: '专家名称', exact: true }).fill('保留我的名字');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '角色正文', exact: true }).fill('保留人工判断。');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('combobox', { name: '创建来源', exact: true }).click();
  await page.getByRole('option', { name: '从技能组合专家', exact: true }).click();
  await editor.getByText('测试审查方法', { exact: true }).click();
  await editor.getByText('方法参考（可选）', { exact: true }).click();
  const section = editor.getByLabel('方法参考选取', { exact: true });
  await section.getByRole('textbox', { name: 'Skill 相对参考路径', exact: true }).fill('missing.md');
  await section.getByRole('button', { name: '预览参考', exact: true }).click();
  await expect(section).toContainText('文件已移走');
  await expect(section.getByRole('textbox', { name: 'Skill 相对参考路径', exact: true })).toHaveValue('missing.md');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue('保留人工判断。');
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await section.getByRole('textbox', { name: 'Skill 相对参考路径', exact: true }).fill('references/late.md');
  await section.getByRole('button', { name: '预览参考', exact: true }).click();
  await expect.poll(() => Boolean(waiting)).toBe(true);
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByRole('textbox', { name: '专家名称', exact: true }).fill('新的人工稿');
  await waiting!.fulfill({ json: { key: 'test/review', path: 'references/late.md', source: '/methods/review/references/late.md', content: 'LATE_PRIVATE_PREVIEW', characters: 20, truncated: false } });
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '专家名称', exact: true })).toHaveValue('新的人工稿');
  await expect(page.getByRole('dialog', { name: '参考文件', exact: true })).toHaveCount(0);
  await expect(page.getByText('LATE_PRIVATE_PREVIEW')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).definitionWrites)).toEqual([]);
});

test('skill-origin authoring keeps exact binding metadata and live editing uses the same dialog', async ({ page }) => {
  await openExperts(page);
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByRole('textbox', { name: '专家名称', exact: true }).fill('方法组合专家');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '角色正文', exact: true }).fill('## 关键判断\n业务判断与操作分开。');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('combobox', { name: '创建来源', exact: true }).click();
  await page.getByRole('option', { name: '从技能组合专家', exact: true }).click();
  await editor.getByText('测试审查方法', { exact: true }).click();
  await editor.getByText('必要方法 · test/review', { exact: true }).click();
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await expect(editor.getByRole('checkbox', { name: '必要方法 · test/review', exact: true })).toBeChecked();
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await editor.getByRole('textbox', { name: '何时使用 test/review', exact: true }).fill('提交前核验');
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await editor.getByRole('textbox', { name: '何时不使用 test/review', exact: true }).fill('非代码咨询');
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByText('形象、标签与来源（可选）', { exact: true }).click();
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByRole('textbox', { name: '专家标签', exact: true }).fill('工程研发、代码审查');
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const written = await page.evaluate(() => (window as any).definitionWrites[0].agent);
  expect(written.skills).toEqual(['test/review']);
  expect(written.skillUsage).toEqual({ 'test/review': { required: true, when: '提交前核验', avoid: '非代码咨询' } });
  await page.getByRole('button', { name: '更多操作：方法组合专家', exact: true }).click();
  await page.getByRole('menuitem', { name: '编辑 方法组合专家', exact: true }).click();
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '专家名称', exact: true })).toHaveValue('方法组合专家');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '角色正文', exact: true }).fill('更新人工角色。');
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const update = await page.evaluate(() => (window as any).definitionWrites[1]);
  expect(update.previous).toEqual(written);
  expect(update.agent.id).toBe(written.id);
  await page.getByRole('button', { name: '方法组合专家', exact: true }).click();
  await page.getByRole('button', { name: '更多专家操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '编辑', exact: true }).click();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue('更新人工角色。');
});

test('cancel, manual typing during generation and closing the dialog never apply a late result', async ({ page }) => {
  await openExperts(page);
  let release: (() => void) | undefined;
  await page.route('**/api/agents/generate-prompt', async route => {
    await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ json: { prompt: '迟到生成正文', source: 'llm', references_read: false,
      materials: [{ key: 'test/review', status: 'truncated', characters: 12000, path: '/test/selected/SKILL.md', reason: '仅纳入长度上限内的正文，后续内容未读取' }],
    } }).catch(() => {});
  });
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByRole('textbox', { name: '专家名称', exact: true }).fill('迟到测试');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '角色正文', exact: true }).fill('生成期间的人工输入');
  await expect.poll(() => Boolean(release)).toBe(true); release?.();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '生成稿（只读）', exact: true })).toHaveValue('迟到生成正文');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue('生成期间的人工输入');
  await editor.getByText('本次生成的资料 · 1/1 项已读取', { exact: true }).click();
  await expect(editor.getByText('test/review · 正文部分读取 · 12,000 字符', { exact: true })).toBeVisible();
  await editor.getByRole('button', { name: '应用生成稿', exact: true }).click();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue('迟到生成正文');
  release = undefined;
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  await expect.poll(() => Boolean(release)).toBe(true);
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '取消生成', exact: true }).click(); release?.();
  await expect(editor.getByText('生成已取消，当前编辑稿保留。', { exact: true })).toBeVisible();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '生成稿（只读）', exact: true })).toHaveCount(0);
  await expect(editor.locator('.g2-expert-generation-materials')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue('');
  expect(await page.evaluate(() => (window as any).definitionWrites)).toEqual([]);
});

test('expert generation shows bounded source evidence without changing bindings or the manual draft', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await openExperts(page);
  const longKey = 'source/' + '准确来源'.repeat(30) + '/review';
  await page.route('**/api/agents/generate-prompt', route => route.fulfill({ json: {
    prompt: '## 判断\n先核对原始证据。', source: 'llm', references_read: false,
    materials: [
      { key: longKey, status: 'read', characters: 210, path: '/test/' + '目录'.repeat(50) + '/SKILL.md' },
      { key: 'test/partial', status: 'truncated', characters: 12000, reason: '仅纳入长度上限内的正文，后续内容未读取' },
      { key: 'test/missing', status: 'unavailable', characters: 0, reason: '准确 key 未注册' },
      { key: 'test/budget', status: 'not_read', characters: 0, reason: '已达到本次正文读取总量上限' },
    ],
  } }));
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByRole('textbox', { name: '专家名称', exact: true }).fill('读取来源测试');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '角色正文', exact: true }).fill('保留人工判断。');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '生成草稿', exact: true }).click();
  const sources = editor.locator('.g2-expert-generation-materials');
  await expect(sources).toHaveJSProperty('open', false);
  await sources.locator('summary').click();
  await expect(sources.getByText('test/partial · 正文部分读取 · 12,000 字符', { exact: true })).toBeVisible();
  await expect(sources.getByText('test/missing · 正文不可用', { exact: true })).toBeVisible();
  await expect(sources.getByText('test/budget · 未读取', { exact: true })).toBeVisible();
  await expect(sources.getByText('仅核对所选正文；正文内的其他引用未展开，不代表任务中已调用或验证技能。', { exact: true })).toBeVisible();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue('保留人工判断。');
  for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width: 640, height: 600 });
    await page.emulateMedia({ colorScheme: theme as 'light' | 'dark' });
    await page.evaluate(value => {
      document.documentElement.dataset.colorScheme = value;
      document.documentElement.style.colorScheme = value;
    }, theme);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    await sources.scrollIntoViewIfNeeded();
    expect(await sources.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath(`expert-materials-${theme}.png`) });
  }
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  await expect(editor.locator('.g2-expert-generation-materials')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).definitionWrites)).toEqual([]);
  expect(errors).toEqual([]);
});

const sourcePreview = {
  source_path: '/test/reference', package_id: 'reference', version: '1.0', license: 'MIT',
  source: { path: '/test/reference', files: [{ path: 'agents/reviewer.md', size: 20, modified_ns: '1234567890123456789' }], archive_size: null, archive_modified_ns: null },
  roles: [{ path: 'agents/reviewer.md', name: 'reviewer', description: '审查业务与证据', markdownDoc: '# Reviewer\n参考判断。', method_paths: ['skills/review'], unresolved_methods: [], unmapped_fields: ['maxTurns', 'skills'], copy_allowed: true, existing_agent_id: null }],
  skills: [{ path: 'skills/review', name: 'review', description: '方法资料', license: 'MIT', installable: true, key: 'source/review', registered: false }],
  unmapped_fields: ['rules', 'hooks', 'mcp'],
};

test('same-source update reviews selected fields and preserves the scientific expert identity and draft', async ({ page }, info) => {
  page.setDefaultTimeout(15_000);
  await openExperts(page);
  const original = await page.evaluate(() => {
    const state = window as any;
    const old = state.fixtureAgents.find((agent: any) => agent.id === 'research');
    const agent = { ...old, name: '云宝天翼云科研助手专家', avatar: 'yunbao-form:f_02',
      markdownDoc: '保留已验证的科研判断。', description: '原业务介绍',
      skills: ['source/review'], skillUsage: { 'source/review': { required: false, when: '明确核查时' } },
      examplePrompts: ['请核对当前科研环境。'],
      expertSource: { packageId: 'reference', rolePath: 'agents/reviewer.md', version: '1.0', adaptationNotes: ['本地适配说明'] },
    };
    state.setFixtureAgents(state.fixtureAgents.map((item: any) => item.id === agent.id ? agent : item));
    return agent;
  });
  const preview = { ...sourcePreview, version: '2.0', roles: [{ ...sourcePreview.roles[0], existing_agent_id: original.id,
    display: { profession: '源科研专家', displayName: '源花名', displayDescription: '来源业务介绍' } }] };
  let sourceChanged = false;
  const writes: unknown[] = [];
  let rejectSave = true;
  await page.route('**/api/capability-packs/import', async route => {
    await page.evaluate(() => (window as any).setFixtureSkillKeys(['source/review', 'copied/review']));
    return route.fulfill({ json: { id: 'pack_selected', skill_map: { 'skills/review': 'copied/review' }, component_counts: { skills: 1, hooks: 0, mcp: 0 } } });
  });
  await page.route('**/api/agents/import-preview', route => route.fulfill({ json: sourceChanged
    ? { ...preview, source: { ...preview.source, files: [{ ...preview.source.files[0], size: 40 }] } } : preview }));
  await page.route('**/api/agents/research', route => {
    writes.push(route.request().postDataJSON());
    return rejectSave ? route.fulfill({ status: 409, json: { detail: '配置已变化，请查看最新配置后合并' } }) : route.fallback();
  });
  await openExpertImport(page);
  const editor = page.getByRole('dialog');
  await editor.getByRole('textbox', { name: '参考包路径', exact: true }).fill('/test/reference');
  await editor.getByRole('button', { name: '只读检查', exact: true }).click();
  await editor.getByText('reviewer · agents/reviewer.md', { exact: true }).click();
  await editor.getByText('源卡片展示信息', { exact: true }).click();
  await expect(editor.getByText('花名：源花名', { exact: true })).toBeVisible();
  await editor.getByRole('button', { name: '对照来源更新', exact: true }).click();
  const review = editor.getByRole('region', { name: '来源更新对照' });
  await expect(review.getByRole('button', { name: '应用所选字段' })).toBeDisabled();
  await expect(review).toContainText('已保存来源 1.0 → 本次来源 2.0');
  await expect(editor.getByRole('textbox', { name: '参考包路径', exact: true })).toHaveCount(0);
  await expect(editor.getByRole('button', { name: '只读检查', exact: true })).toHaveCount(0);
  const sourceSummary = editor.locator('summary').filter({ hasText: /^来源内容与兼容说明$/ });
  const sourceDisclosure = sourceSummary.locator('..');
  // WebKit's descendant visibility predicate ignores a closed ancestor details;
  // check the disclosure state and actual occupied height, with screenshots below.
  await expect(sourceDisclosure).toHaveJSProperty('open', false);
  expect(await sourceDisclosure.evaluate(node => Math.abs(node.getBoundingClientRect().height
    - node.querySelector('summary')!.getBoundingClientRect().height))).toBeLessThan(1);
  await expect(editor.getByRole('button', { name: '安装所选方法资源', exact: true })).toHaveCount(0);
  await editor.getByText('来源内容与兼容说明', { exact: true }).click();
  await expect(editor.getByText('花名：源花名', { exact: true })).toBeVisible();
  await expect(editor.getByRole('button', { name: '对照来源更新', exact: true })).toHaveCount(0);
  await editor.getByText('来源内容与兼容说明', { exact: true }).click();
  await page.screenshot({ path: info.outputPath('source-review-overview.png') });
  await editor.getByRole('textbox', { name: '角色正文', exact: true }).fill('当前手工补充，不能被简介更新覆盖。');
  await review.getByRole('button', { name: '保留原稿，退出对照' }).click();
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue('当前手工补充，不能被简介更新覆盖。');
  await editor.getByRole('button', { name: '对照来源更新', exact: true }).click();
  await review.getByText('简介 · 有差异', { exact: true }).click();
  await expect(review.getByRole('textbox', { name: '当前简介', exact: true })).toHaveValue('原业务介绍');
  await review.getByText('更新简介', { exact: true }).click();
  await expect(review.getByRole('checkbox', { name: '更新简介', exact: true })).toBeChecked();
  await review.getByRole('checkbox', { name: '更新简介', exact: true }).press('Space');
  await expect(review.getByRole('button', { name: '应用所选字段' })).toBeDisabled();
  await review.getByRole('checkbox', { name: '更新简介', exact: true }).press('Space');
  for (const theme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: 640, height: 600 });
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate(value => { document.documentElement.dataset.colorScheme = value; document.documentElement.style.colorScheme = value; }, theme);
    await review.scrollIntoViewIfNeeded();
    await expect(review.getByRole('checkbox', { name: '更新简介', exact: true })).toBeVisible();
    expect(await editor.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await expect(editor.getByRole('button', { name: '保存专家', exact: true })).toBeInViewport();
    await page.screenshot({ path: info.outputPath(`source-review-${theme}.png`) });
  }
  await review.getByRole('button', { name: '应用所选字段' }).click();
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue('当前手工补充，不能被简介更新覆盖。');
  await editor.getByText('更新前已保存稿', { exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '更新前已保存配置' })).toHaveValue(/保留已验证的科研判断。/);
  sourceChanged = true;
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toContainText('源包已变化，请重新预览');
  expect(writes).toEqual([]);
  await editor.getByRole('button', { name: '只读检查', exact: true }).click();
  await editor.getByRole('button', { name: '对照来源更新', exact: true }).click();
  await review.getByText('简介 · 内容相同', { exact: true }).click();
  await review.getByText('更新简介', { exact: true }).click();
  await review.getByRole('button', { name: '应用所选字段' }).click();
  await editor.getByText('review · skills/review · MIT', { exact: true }).click();
  await editor.getByRole('button', { name: '安装所选方法资源', exact: true }).click();
  await expect(editor.getByText('所选方法已安装；角色仍未保存，Hook／MCP 未启用。', { exact: true })).toBeVisible();
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toContainText('配置已变化，请查看最新配置后合并');
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue('当前手工补充，不能被简介更新覆盖。');
  rejectSave = false;
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const saved = await page.evaluate(() => (window as any).definitionWrites[0]);
  expect(saved.previous).toEqual(original);
  expect(saved.agent).toMatchObject({ id: original.id, name: original.name, avatar: original.avatar,
    description: preview.roles[0].description, markdownDoc: '当前手工补充，不能被简介更新覆盖。',
    skills: original.skills, skillUsage: original.skillUsage, examplePrompts: original.examplePrompts,
    expertSource: { ...original.expertSource, version: '2.0', adaptationNotes: expect.arrayContaining(['本地适配说明']) } });
  expect(await page.evaluate(() => (window as any).sends)).toEqual([]);
});

test('same-source review invalidates only choices whose draft fields were edited after selection', async ({ page }) => {
  page.setDefaultTimeout(15_000);
  await openExperts(page);
  await page.evaluate(() => { const state = window as any; state.setFixtureAgents(state.fixtureAgents.map((item: any) => item.id === 'research'
    ? { ...item, skills: ['test/review'], skillUsage: { 'test/review': { required: false, when: '原使用条件' } },
      expertSource: { packageId: 'reference', rolePath: 'agents/reviewer.md', version: '1.0' } } : item)); });
  const preview = { ...sourcePreview, version: '2.0', roles: [{ ...sourcePreview.roles[0], existing_agent_id: 'research',
    defaults: { avatar: 'yunbao-form:f_02', tags: ['来源标签'], examplePrompts: ['来源问题'] } }] };
  await page.route('**/api/agents/import-preview', route => route.fulfill({ json: preview }));
  await openExpertImport(page);
  const editor = page.getByRole('dialog');
  await editor.getByRole('textbox', { name: '参考包路径', exact: true }).fill('/test/reference');
  await editor.getByRole('button', { name: '只读检查', exact: true }).click();
  await editor.getByText('reviewer · agents/reviewer.md', { exact: true }).click();
  await editor.getByRole('button', { name: '对照来源更新', exact: true }).click();
  const review = editor.getByRole('region', { name: '来源更新对照' });
  const labels = ['名称', '简介', '角色正文', '方法绑定', '云宝形象', '标签', '示例问题'];
  for (const label of labels) {
    const summary = review.locator('summary').filter({ hasText: new RegExp(`^${label} · `) });
    await summary.click();
    await review.getByText(`更新${label}`, { exact: true }).click();
    await summary.click();
  }
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByRole('textbox', { name: '专家简介', exact: true }).fill('勾选来源后重新写的科研介绍');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await review.getByText('简介 · 有差异', { exact: true }).click();
  await expect(review.getByRole('checkbox', { name: '更新简介', exact: true })).not.toBeChecked();
  await review.getByText('名称 · 有差异', { exact: true }).click();
  await expect(review.getByRole('checkbox', { name: '更新名称', exact: true })).toBeChecked();
  await editor.getByRole('textbox', { name: '角色正文', exact: true }).fill('人工修订后的科研判断');
  await editor.getByRole('tab', { name: '方法与材料', exact: true }).click();
  await editor.getByRole('textbox', { name: '何时使用 test/review', exact: true }).fill('用户明确核查时再读取');
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByRole('textbox', { name: '专家名称', exact: true }).fill('云宝天翼云科研助手专家');
  await editor.getByText('形象、标签与来源（可选）', { exact: true }).click();
  await editor.getByRole('textbox', { name: '专家标签', exact: true }).fill('科研计算、证据核查');
  await editor.getByRole('combobox', { name: '云宝形象', exact: true }).click();
  await page.getByRole('option').locator('visible=true').last().click();
  await editor.getByText('示例问题（可选）', { exact: true }).click();
  await editor.getByRole('textbox', { name: '示例问题 1', exact: true }).fill('请核对科研环境与数据盘。');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  for (const label of labels) {
    const summary = review.locator('summary').filter({ hasText: new RegExp(`^${label} · `) });
    if (!(await summary.evaluate(node => node.parentElement?.hasAttribute('open')))) await summary.click();
    await expect(review.getByRole('checkbox', { name: `更新${label}`, exact: true })).not.toBeChecked();
  }
  await expect(review.getByRole('button', { name: '应用所选字段' })).toBeDisabled();
  // A fresh, explicit choice is still allowed; other hand edits survive the save.
  await review.getByText('更新简介', { exact: true }).click();
  await review.getByRole('button', { name: '应用所选字段' }).click();
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const saved = await page.evaluate(() => (window as any).definitionWrites[0].agent);
  expect(saved).toMatchObject({ id: 'research', name: '云宝天翼云科研助手专家', description: preview.roles[0].description,
    markdownDoc: '人工修订后的科研判断', skills: ['test/review'],
    skillUsage: { 'test/review': { required: false, when: '用户明确核查时再读取' } },
    tags: ['科研计算', '证据核查'], examplePrompts: ['请核对科研环境与数据盘。'] });
  expect(saved.avatar).not.toBe(preview.roles[0].defaults.avatar);
  expect(await page.evaluate(() => (window as any).sends)).toEqual([]);
});

for (const generation of ['advice', 'template'] as const) test(`same-source review keeps newly applied ${generation} instead of a stale source choice`, async ({ page }) => {
  page.setDefaultTimeout(15_000);
  await openExperts(page);
  await page.evaluate(() => { const state = window as any; state.setFixtureAgents(state.fixtureAgents.map((item: any) => item.id === 'research'
    ? { ...item, expertSource: { packageId: 'reference', rolePath: 'agents/reviewer.md', version: '1.0' } } : item)); });
  await page.route('**/api/agents/import-preview', route => route.fulfill({ json: { ...sourcePreview,
    roles: [{ ...sourcePreview.roles[0], existing_agent_id: 'research' }] } }));
  await page.route('**/api/agents/generate-prompt', route => route.fulfill({ json: generation === 'advice'
    ? expertAuthoringAdvice : { prompt: '已审阅的模板正文', source: 'template' } }));
  await openExpertImport(page);
  const editor = page.getByRole('dialog');
  await editor.getByRole('textbox', { name: '参考包路径', exact: true }).fill('/test/reference');
  await editor.getByRole('button', { name: '只读检查', exact: true }).click();
  await editor.getByText('reviewer · agents/reviewer.md', { exact: true }).click();
  await editor.getByRole('button', { name: '对照来源更新', exact: true }).click();
  const review = editor.getByRole('region', { name: '来源更新对照' });
  for (const label of ['名称', '角色正文']) {
    await review.getByText(`${label} · 有差异`, { exact: true }).click();
    await review.getByText(`更新${label}`, { exact: true }).click();
  }
  await editor.getByRole('textbox', { name: '本次修改与试用反馈', exact: true }).fill('补齐科研判断，保留身份');
  await editor.getByRole('button', { name: generation === 'advice' ? '生成修改建议' : '使用模板', exact: true }).click();
  if (generation === 'advice') {
    await editor.locator('.g2-expert-draft-review').getByText('应用角色正文', { exact: true }).click();
    await editor.getByRole('button', { name: '应用所选建议', exact: true }).click();
  } else {
    await editor.getByRole('button', { name: '应用生成稿', exact: true }).click();
  }
  await expect(review.getByRole('checkbox', { name: '更新角色正文', exact: true })).not.toBeChecked();
  await expect(review.getByRole('checkbox', { name: '更新名称', exact: true })).toBeChecked();
  await review.getByRole('button', { name: '应用所选字段' }).click();
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const saved = await page.evaluate(() => (window as any).definitionWrites[0].agent);
  expect(saved).toMatchObject({ id: 'research', name: '云宝 reviewer 专家',
    markdownDoc: generation === 'advice' ? expertAuthoringAdvice.draft.markdownDoc : '已审阅的模板正文' });
});

for (const recheck of [false, true]) test(`same-source sequential updates preserve method consent only within the reviewed source: recheck=${recheck}`, async ({ page }) => {
  page.setDefaultTimeout(15_000);
  await openExperts(page);
  await page.evaluate(() => { const state = window as any; state.setFixtureAgents(state.fixtureAgents.map((item: any) => item.id === 'research'
    ? { ...item, expertSource: { packageId: 'reference', rolePath: 'agents/reviewer.md' } } : item)); });
  const preview = { ...sourcePreview, skills: [{ ...sourcePreview.skills[0], key: null }],
    roles: [{ ...sourcePreview.roles[0], existing_agent_id: 'research' }] };
  let version = '2.0';
  await page.route('**/api/agents/import-preview', route => route.fulfill({ json: { ...preview, version } }));
  await page.route('**/api/capability-packs/import', async route => {
    await page.evaluate(() => (window as any).setFixtureSkillKeys(['test/review', 'copied/review']));
    return route.fulfill({ json: { id: 'pack_selected', skill_map: { 'skills/review': 'copied/review' }, component_counts: { skills: 1, hooks: 0, mcp: 0 } } });
  });
  await openExpertImport(page);
  const editor = page.getByRole('dialog');
  const review = editor.getByRole('region', { name: '来源更新对照' });
  await editor.getByRole('textbox', { name: '参考包路径', exact: true }).fill('/test/reference');
  await editor.getByRole('button', { name: '只读检查', exact: true }).click();
  await editor.getByText('reviewer · agents/reviewer.md', { exact: true }).click();
  await editor.getByRole('button', { name: '对照来源更新', exact: true }).click();
  await review.getByText('方法绑定 · 有差异', { exact: true }).click();
  await review.getByText('更新方法绑定', { exact: true }).click();
  await review.getByRole('button', { name: '应用所选字段' }).click();
  if (recheck) {
    version = '3.0';
    await editor.getByRole('button', { name: '只读检查', exact: true }).click();
  }
  await editor.getByRole('button', { name: '对照来源更新', exact: true }).click();
  await review.getByText('简介 · 有差异', { exact: true }).click();
  await review.getByText('更新简介', { exact: true }).click();
  await review.getByRole('button', { name: '应用所选字段' }).click();
  await editor.getByText('review · skills/review · MIT', { exact: true }).click();
  await editor.getByRole('button', { name: '安装所选方法资源', exact: true }).click();
  await expect(editor.getByText('所选方法已安装；角色仍未保存，Hook／MCP 未启用。', { exact: true })).toBeVisible();
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  if (recheck) {
    await expect(editor).toContainText('部分方法尚未映射到准确 key');
    expect(await page.evaluate(() => (window as any).definitionWrites)).toEqual([]);
    await editor.getByRole('button', { name: '对照来源更新', exact: true }).click();
    await review.getByText('方法绑定 · 有差异', { exact: true }).click();
    await review.getByText('更新方法绑定', { exact: true }).click();
    await review.getByRole('button', { name: '应用所选字段' }).click();
    await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  }
  await expect(editor).toHaveCount(0);
  const saved = await page.evaluate(() => (window as any).definitionWrites[0].agent);
  expect(saved.skills).toEqual(['copied/review']);
  expect(saved.expertSource.version).toBe(version);
  expect(await page.evaluate(() => (window as any).sends)).toEqual([]);
});

for (const field of ['角色正文', '专家名称', '专家简介'] as const) test(`same-source import preserves a different unsaved ${field}`, async ({ page }) => {
  page.setDefaultTimeout(15_000);
  await openExperts(page);
  await page.evaluate(() => { const state = window as any; state.setFixtureAgents(state.fixtureAgents.map((item: any) => item.id === 'research'
    ? { ...item, expertSource: { packageId: 'reference', rolePath: 'agents/reviewer.md' } } : item)); });
  await page.route('**/api/agents/import-preview', route => route.fulfill({ json: {
    ...sourcePreview, roles: [{ ...sourcePreview.roles[0], existing_agent_id: 'research' }],
  } }));
  await openExpertImport(page);
  const editor = page.getByRole('dialog');
  if (field !== '角色正文') await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByRole('textbox', { name: field, exact: true }).fill('另一份尚未保存的人工稿');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '参考包路径', exact: true }).fill('/test/reference');
  await editor.getByRole('button', { name: '只读检查', exact: true }).click();
  await editor.getByText('reviewer · agents/reviewer.md', { exact: true }).click();
  await editor.getByRole('button', { name: '对照来源更新', exact: true }).click();
  await expect(editor).toContainText('当前还有另一份编辑稿，请先保存或关闭');
  if (field !== '角色正文') await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: field, exact: true })).toHaveValue('另一份尚未保存的人工稿');
  expect(await page.evaluate(() => (window as any).definitionWrites)).toEqual([]);
});

for (const restriction of ['builtin', 'changed-source'] as const) test(`same-source review refuses ${restriction} targets`, async ({ page }) => {
  page.setDefaultTimeout(15_000);
  await openExperts(page);
  await page.evaluate(value => { const state = window as any; state.setFixtureAgents(state.fixtureAgents.map((item: any) => item.id === 'research'
    ? { ...item, builtin: value === 'builtin', expertSource: { packageId: value === 'builtin' ? 'reference' : 'another-source', rolePath: 'agents/reviewer.md' } } : item)); }, restriction);
  await page.route('**/api/agents/import-preview', route => route.fulfill({ json: {
    ...sourcePreview, roles: [{ ...sourcePreview.roles[0], existing_agent_id: 'research' }],
  } }));
  await openExpertImport(page);
  const editor = page.getByRole('dialog');
  await editor.getByRole('textbox', { name: '参考包路径', exact: true }).fill('/test/reference');
  await editor.getByRole('button', { name: '只读检查', exact: true }).click();
  await editor.getByText('reviewer · agents/reviewer.md', { exact: true }).click();
  await editor.getByRole('button', { name: '对照来源更新', exact: true }).click();
  await expect(editor).toContainText(restriction === 'builtin' ? '内置原稿只读，请从原卡片另存副本' : '原来源角色已变化，请刷新集合后重新核对');
  await expect(editor.getByRole('region', { name: '来源更新对照' })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).definitionWrites)).toEqual([]);
});

test('changing authoring source cancels a late sample preview without losing the manual draft', async ({ page }) => {
  await openExperts(page);
  let release: (() => void) | undefined;
  let requested = false;
  await page.route('**/api/agents/examples', async route => {
    requested = true;
    await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ json: examplePreview });
  });
  await page.route('**/api/agents/import-preview', route => route.fulfill({ json: sourcePreview }));
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '角色正文', exact: true }).fill('保留人工判断。');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('combobox', { name: '创建来源', exact: true }).click();
  await page.getByRole('option', { name: '从云宝样本开始', exact: true }).click();
  await expect.poll(() => requested).toBe(true);
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('combobox', { name: '创建来源', exact: true }).click();
  await page.getByRole('option', { name: '导入本机参考包', exact: true }).click();
  // The shared Select restores trigger focus in the next animation frame.
  // Wait for that real interaction to finish before WebKit types into a new field.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  await expect(editor.getByRole('combobox', { name: '创建来源', exact: true })).toBeFocused();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '参考包路径', exact: true }).fill('/test/reference');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '参考包路径', exact: true })).toHaveValue('/test/reference');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('button', { name: '只读检查', exact: true })).toBeEnabled();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '只读检查', exact: true }).click();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByText('reviewer · agents/reviewer.md', { exact: true })).toBeVisible();
  release?.();
  await expect(editor.getByText('云宝研发专家 · agents/development.md', { exact: true })).toHaveCount(0);
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue('保留人工判断。');
  expect(await page.evaluate(() => (window as any).definitionWrites)).toEqual([]);
});

test('reference preview is readonly; selective installation maps only chosen methods into the shared draft', async ({ page }) => {
  await openExperts(page);
  const installs: any[] = [];
  await page.route('**/api/agents/import-preview', route => route.fulfill({ json: sourcePreview }));
  await page.route('**/api/capability-packs/import', async route => {
    installs.push(route.request().postDataJSON());
    await page.evaluate(() => (window as any).setFixtureSkillKeys(['test/review', 'copied/review']));
    return route.fulfill({ json: { id: 'pack_selected', skill_map: { 'skills/review': 'copied/review' }, component_counts: { skills: 1, hooks: 0, mcp: 0 } } });
  });
  await openExpertImport(page);
  const editor = page.getByRole('dialog');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '参考包路径', exact: true }).fill('/test/reference');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '只读检查', exact: true }).click();
  await expect(editor.getByText('未映射：rules、hooks、mcp。角色与方法分开核对，不表示原宿主行为已迁移。')).toBeVisible();
  expect(installs).toEqual([]);
  expect(await page.evaluate(() => (window as any).definitionWrites)).toEqual([]);
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByText('reviewer · agents/reviewer.md', { exact: true }).click();
  await editor.getByRole('button', { name: '使用此角色草稿', exact: true }).click();
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByRole('textbox', { name: '专家名称', exact: true }).fill('云宝核验专家');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '角色正文', exact: true }).fill('# 云宝核验专家\n## 关键判断\n按业务目标取证。');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByText('review · skills/review · MIT', { exact: true }).click();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '安装所选方法资源', exact: true }).click();
  await expect(editor.getByText('所选方法已安装；角色仍未保存，Hook／MCP 未启用。', { exact: true })).toBeVisible();
  expect(installs).toEqual([{ path: '/test/reference', confirm: true, selected_skills: ['skills/review'], previous_source: sourcePreview.source }]);
  expect(await page.evaluate(() => (window as any).definitionWrites)).toEqual([]);
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const written = await page.evaluate(() => (window as any).definitionWrites[0].agent);
  expect(written.skills).toEqual(['copied/review']);
  expect(written.expertSource).toMatchObject({ packageId: 'reference', rolePath: 'agents/reviewer.md', version: '1.0', license: 'MIT' });
  expect(await page.evaluate(() => (window as any).sends)).toEqual([]);
});

test('restricted sources stay independent drafts and a changed source cannot silently be saved', async ({ page }) => {
  await openExperts(page);
  const preview = structuredClone(sourcePreview);
  preview.license = 'Proprietary'; preview.roles[0].copy_allowed = false;
  preview.skills[0].license = 'Proprietary'; preview.skills[0].installable = false;
  let changed = false;
  await page.route('**/api/agents/import-preview', route => route.fulfill({ json: changed
    ? { ...preview, source: { ...preview.source, files: [{ ...preview.source.files[0], size: 21 }] } } : preview }));
  await openExpertImport(page);
  const editor = page.getByRole('dialog');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '参考包路径', exact: true }).fill('/test/reference');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('button', { name: '只读检查', exact: true }).click();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByText('reviewer · agents/reviewer.md', { exact: true }).click();
  await editor.getByRole('button', { name: '使用此角色草稿', exact: true }).click();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue('');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('checkbox', { name: 'review · skills/review · Proprietary（不复制）', exact: true })).toBeDisabled();
  await editor.getByRole('tab', { name: '基础信息', exact: true }).click();
  await editor.getByRole('textbox', { name: '专家名称', exact: true }).fill('云宝独立核验专家');
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await editor.getByRole('textbox', { name: '角色正文', exact: true }).fill('独立编写的判断原则。');
  changed = true;
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor.getByRole('status').filter({ hasText: '源包已变化，请重新预览；当前编辑稿保留，尚未保存。' })).toBeVisible();
  await editor.getByRole('tab', { name: '判断方法', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue('独立编写的判断原则。');
  expect(await page.evaluate(() => (window as any).definitionWrites)).toEqual([]);
});

test('expert detail uses the original Kimi panel reveal without animating resize or losing its reader', async ({ page }, info) => {
  page.on('pageerror', error => { throw error; });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.route('**/api/preferences/language', route => route.fulfill({ json: { active_language: 'zh' } }));
  await page.route('**/expert-panel-motion', route => route.fulfill({ contentType: 'text/html', body: `
  <!doctype html><html><meta charset="utf-8"><body><main id="sample" class="g2-app-root"></main><script type="module">
  import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
  window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
  await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
  const {ExpertCatalog}=await import('/src/components/ExpertCatalog.tsx');
  const {RightPanel}=await import('/src/components/RightPanel.tsx');
  const {ResizeHandle}=await import('/src/components/ui/ResizeHandle.tsx');
  const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
  const agents=['研发','交付'].map((name,index)=>({id:'expert-'+index,name:'云宝'+name+'专家',description:'核对目标与材料，形成有依据的判断。',
    avatar:'yunbao-form:f_00',profileKind:'expert',markdownDoc:'## 关键判断\\n先核对依据。',tags:['业务判断'],deliverables:[],lastModified:''}));
  function Fixture(){const [open,setOpen]=React.useState(false);const [agent,setAgent]=React.useState(agents[0]);
    const [width,setWidth]=React.useState(360);const [dragging,setDragging]=React.useState(false);const [compact,setCompact]=React.useState(false);
    window.panelGeometry=(width,dragging=false,compact=false)=>{setWidth(width);setDragging(dragging);setCompact(compact)};
    window.togglePanel=setOpen;
    const controls={scope:'draft',agents,favoriteIds:[],skillKeys:[],onRefresh:()=>{},onSelect:async()=>true,onFavorite:async()=>{},
      onInspect:agent=>{setAgent(agent);setOpen(true)}};
    return React.createElement(LanguageProvider,null,React.createElement('div',{className:'g2-workbench-grid',style:{height:'100vh'}},
      React.createElement('main',{className:'g2-workbench-conversation'},React.createElement(ExpertCatalog,{controls,onClose:()=>{}})),
      React.createElement(ResizeHandle,{ariaLabel:'调整右侧详情宽度',className:'g2-workbench-detail-handle',dragging}),
      React.createElement(RightPanel,{sessionRunId:'draft',runStatus:'idle',commandLogs:[],isOpen:open,width,compactDetail:compact,
        detail:{kind:'expert',agent},expertControls:controls,onHide:()=>setOpen(false),onCloseDetail:()=>setOpen(false)})))}
  createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
  </script></body></html>` }));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${process.env.YUNBAO_EXPERTS_TEST_URL ?? 'http://127.0.0.1:3000'}/expert-panel-motion`);
  const panel = page.locator('.g2-workspace-panel');
  await expect(panel).toHaveCSS('width', '0px');
  await page.getByRole('button', { name: '云宝研发专家', exact: true }).click();
  await expect(panel).toHaveCSS('transition-duration', '0.26s');
  await expect(panel).toHaveCSS('transition-timing-function', 'cubic-bezier(0.4, 0, 0.2, 1)');
  await expect(panel).toHaveCSS('width', '360px');
  const reader = panel.locator('.g2-expert-definition__body');
  await reader.evaluate(node => { (window as any).originalExpertReader = node; });
  await page.getByRole('button', { name: '云宝交付专家', exact: true }).click();
  expect(await reader.evaluate(node => node === (window as any).originalExpertReader)).toBe(true);
  await expect(panel.locator('.g2-expert-definition__identity h2')).toHaveText('云宝交付专家');
  expect(await panel.evaluate(node => node.getAnimations().length)).toBe(0);
  // Sample an actual closing transition, rather than only checking CSS text.
  const closingWidths = await page.evaluate(async () => {
    const panel = document.querySelector('.g2-workspace-panel')!;
    (window as any).togglePanel(false);
    const widths: number[] = [];
    const start = performance.now();
    while (performance.now() - start < 340) {
      await new Promise(requestAnimationFrame);
      widths.push(panel.getBoundingClientRect().width);
    }
    return widths;
  });
  expect(closingWidths.some(width => width > 2 && width < 358)).toBe(true);
  await expect(panel).toHaveCSS('width', '0px');
  await expect(panel).toHaveAttribute('inert');
  await page.getByRole('button', { name: '云宝研发专家', exact: true }).click();
  await expect(panel).toHaveCSS('width', '360px');
  await page.evaluate(() => (window as any).panelGeometry(420, true));
  await expect(panel).toHaveCSS('transition-property', 'none');
  await expect(panel).toHaveCSS('width', '420px');
  await page.evaluate(() => (window as any).panelGeometry(360));
  await expect(panel).toHaveCSS('width', '360px');
  await page.screenshot({ path: info.outputPath('expert-fusion-reader.png'), animations: 'disabled' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => (window as any).togglePanel(false));
  await expect(panel).toHaveCSS('width', '0px');
  expect(await panel.evaluate(node => parseFloat(getComputedStyle(node).transitionDuration))).toBeLessThan(.001);
  await page.setViewportSize({ width: 390, height: 620 });
  await page.evaluate(() => { (window as any).panelGeometry(390, false, true); (window as any).togglePanel(true); });
  await expect(panel).toHaveCSS('transition-property', 'none');
  await expect(panel.getByRole('button', { name: /^(?:本次使用|下轮使用|召唤|准备新任务)$/u })).toBeInViewport();
  expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('expert-fusion-reader-compact.png'), animations: 'disabled' });
});

test('fusion entry keeps context actions, keyboard menus and readonly copies on the original editor', async ({ page }) => {
  await openExperts(page);
  await expect(page.getByRole('button', { name: '组队完成任务', exact: true })).toHaveCount(0);
  await page.getByRole('tab', { name: '专家团', exact: true }).click();
  await page.getByRole('button', { name: '组队完成任务', exact: true }).click();
  expect(await page.evaluate(() => (window as any).teamPrepares)).toBe(1);
  await expect(page.getByRole('button', { name: '创建专家', exact: true })).toHaveCount(0);
  await page.getByRole('tab', { name: '专家', exact: true }).click();
  const card = page.locator('[data-expert-id="research"]');
  const more = card.getByRole('button', { name: '更多操作：云宝研发专家', exact: true });
  await more.click();
  await expect(page.getByRole('menuitem', { name: '编辑 云宝研发专家', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: '删除 云宝研发专家', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.getByTestId('selected')).toHaveText('默认助手');
  await page.evaluate(() => (window as any).setFixtureAgents((current: any[]) => current.map(agent => agent.id === 'research' ? { ...agent, builtin: true } : agent)));
  await more.click();
  await expect(page.getByRole('menuitem', { name: '删除 云宝研发专家' })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: '编辑 云宝研发专家' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: '另存副本 云宝研发专家', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '创建专家', exact: true });
  await expect(editor.getByRole('textbox', { name: '专家名称', exact: true })).toHaveValue(/云宝研发专家/);
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await expect(more).toBeFocused();
  await page.getByRole('button', { name: '集合更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '刷新', exact: true }).click();
  expect(await page.evaluate(() => (window as any).definitionWrites)).toEqual([]);
  expect(await page.evaluate(() => (window as any).sends)).toEqual([]);
});

test('fusion configuration preserves one draft through all groups, preview, save and reopen', async ({ page }, info) => {
  await openExperts(page);
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog');
  const group = (name: string) => editor.getByRole('tab', { name, exact: true }).click();
  await editor.getByRole('textbox', { name: '专家名称', exact: true }).fill('云宝业务核验专家');
  await editor.getByRole('textbox', { name: '专家简介', exact: true }).fill('核对业务资料，明确条件、证据和交付。');
  await editor.getByText('示例问题（可选）', { exact: true }).click();
  await editor.getByRole('textbox', { name: '示例问题 1', exact: true }).fill('请核对材料并列出还缺哪些依据。');
  await group('判断方法');
  await editor.getByRole('textbox', { name: '角色正文', exact: true }).fill('## 关键判断\n按实际材料核验，不代替用户批准。');
  await editor.getByRole('combobox', { name: '创建来源', exact: true }).click();
  await page.getByRole('option', { name: '从技能组合专家', exact: true }).click();
  await expect(editor.getByRole('tab', { name: '方法与材料', exact: true })).toHaveAttribute('aria-selected', 'true');
  await editor.getByText('测试审查方法', { exact: true }).click();
  await editor.getByRole('textbox', { name: '何时使用 test/review', exact: true }).fill('需要核对原始证据时');
  await group('预览');
  const preview = editor.getByLabel('专家卡片预览，尚未保存');
  await expect(preview).toContainText('云宝业务核验专家');
  await expect(preview.getByRole('button')).toHaveCount(0);
  await editor.getByText('绑定方法 · 1', { exact: true }).click();
  await expect(editor.locator('.g2-expert-definition__method-key').filter({ hasText: 'test/review' })).toBeVisible();
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => document.documentElement.dataset.colorScheme = theme, theme);
    await page.setViewportSize({ width: 390, height: 620 });
    for (const name of ['基础信息', '判断方法', '方法与材料', '预览']) {
      await group(name);
      await expect(editor.getByRole('button', { name: '保存专家', exact: true })).toBeInViewport();
      expect(await editor.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    }
    await page.screenshot({ path: info.outputPath(`expert-config-fusion-${theme}.png`), animations: 'disabled' });
  }
  await editor.getByRole('button', { name: '保存专家', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const saved = await page.evaluate(() => (window as any).definitionWrites[0].agent);
  expect(saved).toMatchObject({ name: '云宝业务核验专家', examplePrompts: ['请核对材料并列出还缺哪些依据。'], skills: ['test/review'], skillUsage: { 'test/review': { when: '需要核对原始证据时' } } });
  await page.getByRole('button', { name: '更多操作：云宝业务核验专家', exact: true }).click();
  await page.getByRole('menuitem', { name: '编辑 云宝业务核验专家', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '专家名称', exact: true })).toHaveValue(saved.name);
  await group('判断方法');
  await expect(editor.getByRole('textbox', { name: '角色正文', exact: true })).toHaveValue(saved.markdownDoc);
  expect(await page.evaluate(() => (window as any).sends)).toEqual([]);
});

test('collection favorite is a real independent preference write; summon preserves the mounted draft', async ({ page }, info) => {
  const writes = await openExperts(page);
  const card = page.locator('[data-expert-id="research"]');
  await card.getByRole('button', { name: '设为常用', exact: true }).click();
  await expect(card.getByRole('button', { name: '移出常用', exact: true })).toBeVisible();
  expect(writes).toEqual([{ agent_id: 'research', pinned: true }]);
  await expect(page.getByTestId('selected')).toHaveText('默认助手');
  await expect(page.getByText('旧执行配置', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('expert-catalog.png') });
  await page.getByRole('button', { name: '云宝研发专家', exact: true }).click();
  await expect(page.getByText('角色定义预览', { exact: false })).toBeVisible();
  await page.evaluate(() => { (window as any).draftNode = document.querySelector('textarea'); });
  await card.getByRole('button', { name: /^(?:本次使用|下轮使用|召唤|准备新任务)$/u }).click();
  await expect(page.getByTestId('selected')).toHaveText('research');
  await expect(page.getByTestId('chat-input')).toHaveValue('保留正文与 /skill:example');
  expect(await page.evaluate(() => (window as any).draftNode === document.querySelector('textarea'))).toBe(true);
  expect(await page.evaluate(() => (window as any).calls)).toEqual([]);
  expect(await page.evaluate(() => (window as any).sends)).toEqual([]);
  await page.evaluate(() => (window as any).replaceDraft());
  await expect(page.getByTestId('chat-input')).toHaveValue('撤回的消息');
  await expect(page.getByTestId('selected')).toHaveText('research');
  await page.evaluate(() => (window as any).changeRun('b'));
  await expect(page.getByTestId('selected')).toHaveText('默认助手');
  await page.evaluate(() => (window as any).changeRun('draft'));
  await expect(page.getByTestId('selected')).toHaveText('research');
  await expect(page.getByTestId('chat-input')).toHaveValue('撤回的消息');
  await page.getByTestId('chat-send').click();
  expect(await page.evaluate(() => (window as any).sends)).toEqual([{ text: '撤回的消息', attachments: [], expertId: 'research' }]);
  await expect(page.getByTestId('chat-input')).toHaveValue('撤回的消息');
  await page.screenshot({ path: info.outputPath('expert-draft.png') });
});

test('legacy role is not a default selection; CLI leaves the native expert dormant and draft intact', async ({ page }) => {
  await openExperts(page);
  await page.getByRole('button', { name: '返回对话' }).click();
  await page.evaluate(() => (window as any).setLegacyRole('已有研发角色'));
  await page.getByRole('button', { name: '专家：已有研发角色', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: '回到普通对话', exact: true })).toBeEnabled();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '专家集合', exact: true }).click();
  await page.locator('[data-expert-id="research"]').getByRole('button', { name: /^(?:本次使用|下轮使用|召唤|准备新任务)$/u }).click();
  await page.evaluate(() => (window as any).switchEngine(false));
  const trigger = page.getByRole('button', { name: '专家：CLI 不使用专家', exact: true });
  await expect(trigger).toBeVisible();
  await trigger.click();
  await expect(page.getByRole('menuitem', { name: '云宝研发专家', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.getByTestId('chat-send').click();
  expect(await page.evaluate(() => (window as any).sends)).toEqual([{ text: '保留正文与 /skill:example', attachments: [] }]);
  expect(await page.evaluate(() => (window as any).calls)).toEqual([]);
  await page.evaluate(() => (window as any).switchEngine(true));
  await expect(page.getByRole('button', { name: '专家：云宝研发专家', exact: true })).toBeVisible();
  await expect(page.getByTestId('chat-input')).toHaveValue('保留正文与 /skill:example');
});

test('registered selection failure remains actionable and late A receipt does not affect B', async ({ page }) => {
  await openExperts(page);
  await page.evaluate(() => { (window as any).changeRun('a'); (window as any).rejectNext = true; });
  await page.locator('[data-expert-id="research"]').getByRole('button', { name: /^(?:本次使用|下轮使用|召唤|准备新任务)$/u }).click();
  await expect(page.getByText('选择保存失败，请重试')).toBeVisible();
  await expect(page.getByTestId('selected')).toHaveText('默认助手');
  await page.evaluate(() => { (window as any).hold = true; });
  await page.locator('[data-expert-id="research"]').getByRole('button', { name: /^(?:本次使用|下轮使用|召唤|准备新任务)$/u }).click();
  await page.evaluate(() => { (window as any).changeRun('b'); });
  await expect(page.getByTestId('run')).toHaveText('b');
  await page.evaluate(() => { (window as any).settle.resolve(); });
  await expect(page.getByTestId('selected')).toHaveText('默认助手');
  await expect(page.getByRole('heading', { name: '专家', exact: true })).toBeVisible();
  await page.evaluate(() => { (window as any).changeRun('a'); });
  await expect(page.getByTestId('selected')).toHaveText('research');
});

test('pending expert choices are isolated by session and remain locked on return', async ({ page }) => {
  await openExperts(page);
  const summon = (id: string) => page.locator(`[data-expert-id="${id}"]`).getByRole('button', { name: /^(?:本次使用|下轮使用|召唤|准备新任务)$/u });
  const switchTo = async (id: string) => {
    await page.evaluate(id => (window as any).changeRun(id), id);
    await expect(page.getByTestId('run')).toHaveText(id);
  };
  await page.evaluate(() => { (window as any).changeRun('a'); (window as any).hold = true; });
  await expect(page.getByTestId('run')).toHaveText('a');
  await summon('research').click();
  await expect(summon('web')).toBeDisabled();
  await switchTo('b');
  // Defect: A's unresolved save must not block B; design: each session still serializes its own choices.
  await expect(summon('web')).toBeEnabled();
  await summon('web').click();
  await expect(summon('research')).toBeDisabled();
  await switchTo('a');
  await expect(summon('web')).toBeDisabled();
  await switchTo('b');
  await page.getByRole('button', { name: '返回对话' }).click();
  await page.getByTestId('chat-input').fill('B 会话的新草稿');
  await page.getByRole('button', { name: '专家集合', exact: true }).click();
  await page.evaluate(() => (window as any).pendingSelections.a.resolve());
  await expect(summon('research')).toBeDisabled();
  await expect(page.getByTestId('selected')).toHaveText('默认助手');
  await expect(page.getByText('选择已保存，下次发送时使用；当前执行不变。', { exact: true })).toHaveCount(0);
  await page.evaluate(() => (window as any).pendingSelections.b.resolve());
  await expect(page.getByTestId('selected')).toHaveText('web');
  // B was left and reopened too: its saved role updates, but the old view's response cannot close this view.
  await expect(page.getByRole('heading', { name: '专家', exact: true })).toBeVisible();
  await expect(summon('research')).toBeEnabled();
  await switchTo('a');
  await expect(page.getByTestId('selected')).toHaveText('research');
  await expect(summon('web')).toBeEnabled();
  await switchTo('b');
  await page.getByRole('button', { name: '返回对话' }).click();
  await expect(page.getByTestId('chat-input')).toHaveValue('B 会话的新草稿');
  expect(await page.evaluate(() => (window as any).calls)).toEqual([
    { run: 'a', id: 'research', executor: 'executor' }, { run: 'b', id: 'web', executor: 'executor' },
  ]);
  expect(await page.evaluate(() => (window as any).sends)).toEqual([]);
});

test('late expert choice failure cannot overwrite another session feedback or draft', async ({ page }) => {
  await openExperts(page);
  const summon = (id: string) => page.locator(`[data-expert-id="${id}"]`).getByRole('button', { name: /^(?:本次使用|下轮使用|召唤|准备新任务)$/u });
  await page.evaluate(() => { (window as any).changeRun('a'); (window as any).hold = true; });
  await expect(page.getByTestId('run')).toHaveText('a');
  await summon('research').click();
  await page.evaluate(() => (window as any).changeRun('b'));
  await expect(page.getByTestId('run')).toHaveText('b');
  await expect(summon('web')).toBeEnabled();
  await summon('web').click();
  await page.evaluate(() => (window as any).pendingSelections.b.resolve());
  await expect(page.getByTestId('selected')).toHaveText('web');
  await page.getByTestId('chat-input').fill('B 保留正文');
  await page.evaluate(() => (window as any).pendingSelections.a.reject(new Error('A 的保存失败')));
  await expect(page.getByTestId('chat-input')).toHaveValue('B 保留正文');
  await page.getByRole('button', { name: '专家集合', exact: true }).click();
  await expect(page.getByText('A 的保存失败', { exact: true })).toHaveCount(0);
  await expect(page.getByText('选择已保存，下次发送时使用；当前执行不变。', { exact: true })).toBeVisible();
  await page.evaluate(() => { (window as any).changeRun('a'); (window as any).hold = false; });
  await expect(page.getByTestId('selected')).toHaveText('默认助手');
  await summon('research').click();
  await expect(page.getByTestId('selected')).toHaveText('research');
  expect(await page.evaluate(() => (window as any).calls)).toHaveLength(3);
  expect(await page.evaluate(() => (window as any).sends)).toEqual([]);
});

test('missing methods and workflow restrictions do not prevent favorites; menu supports narrow keyboard use', async ({ page }, info) => {
  await openExperts(page);
  const missing = page.locator('[data-expert-id="missing"]');
  await expect(missing.getByRole('button', { name: /^(?:本次使用|下轮使用|召唤|准备新任务)$/u })).toBeDisabled();
  await missing.getByRole('button', { name: '设为常用', exact: true }).click();
  await page.evaluate(() => { (window as any).blockSelection('工作流使用原配置'); });
  await expect(page.locator('[data-expert-id="research"]').getByRole('button', { name: /^(?:本次使用|下轮使用|召唤|准备新任务)$/u })).toBeDisabled();
  await page.getByRole('button', { name: '返回对话' }).click();
  await page.setViewportSize({ width: 320, height: 640 });
  const trigger = page.getByRole('button', { name: '选专家', exact: true });
  await trigger.click();
  await expect(page.getByRole('menu', { name: '选择专家' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: '回到普通对话', exact: true })).toHaveCount(0);
  const rect = await page.getByRole('menu', { name: '选择专家' }).boundingBox();
  expect(rect!.x).toBeGreaterThanOrEqual(0);
  expect(rect!.x + rect!.width).toBeLessThanOrEqual(320);
  await page.screenshot({ path: info.outputPath('expert-menu-320.png') });
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await page.evaluate(() => (window as any).setRunning(true));
  await expect(page.getByTestId('chat-stop')).toBeVisible();
  await expect(trigger).toContainText('下条使用：');
  const stop = await page.getByTestId('chat-stop').boundingBox();
  const role = await trigger.boundingBox();
  expect(stop!.x + stop!.width).toBeLessThanOrEqual(320);
  expect(role!.y + role!.height <= stop!.y || role!.x + role!.width <= stop!.x).toBe(true);
  await trigger.click();
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitem', { name: '浏览全部专家' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: '专家', exact: true })).toBeVisible();
});

test('expert popup remains visible near the top of a short viewport and uses the shared error color', async ({ page }) => {
  await openExperts(page);
  await page.getByRole('button', { name: '返回对话', exact: true }).click();
  await page.setViewportSize({ width: 320, height: 180 });
  const trigger = page.getByRole('button', { name: '选专家', exact: true });
  // Exercise the same top-edge condition after a viewport/keyboard resize.
  await trigger.evaluate(node => Object.assign(node.style, { position: 'fixed', top: '20px', left: '12px' }));
  await page.evaluate(() => (window as any).setFixtureError('原配置读取失败，请重试'));
  await trigger.click();
  const menu = page.getByRole('menu', { name: '选择专家' });
  await expect(menu).toBeVisible();
  const rect = (await menu.boundingBox())!;
  expect(rect.y).toBeGreaterThanOrEqual(8);
  expect(rect.y + rect.height).toBeLessThanOrEqual(172);
  const alert = menu.getByRole('alert');
  expect(await alert.evaluate(node => getComputedStyle(node).color)).toBe(await page.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--color-danger)';
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }));
  await page.keyboard.press('End');
  await expect(menu.getByRole('menuitem', { name: '浏览全部专家', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
});

test('expert typography and creator dialog follow the shared Kimi scale in light, dark and narrow windows', async ({ page }) => {
  await openExperts(page);
  const readStyle = (selector: string) => page.locator(selector).first().evaluate(node => {
    const css = getComputedStyle(node);
    return { size: css.fontSize, weight: css.fontWeight, leading: css.lineHeight };
  });
  for (const theme of ['light', 'dark']) {
    for (const base of [14, 18]) {
      await page.evaluate(({ theme, base }) => {
        document.documentElement.dataset.colorScheme = theme;
        document.documentElement.style.setProperty('--base-font', `${base}px`);
      }, { theme, base });
      expect(await readStyle('.g2-expert-catalog__header.is-directory h2')).toEqual({
        size: `${Math.min(base + 6, 24)}px`, weight: '600', leading: `${Math.min(base + 6, 24) * 1.25}px`,
      });
      expect(await readStyle('.g2-expert-card__identity strong')).toEqual({
        size: `${base + 2}px`, weight: '600', leading: `${(base + 2) * 1.4}px`,
      });
      const description = await readStyle('.g2-expert-card__description');
      expect(description).toMatchObject({ size: `${base}px`, weight: '400' });
      expect(parseFloat(description.leading)).toBeCloseTo(base * 1.65, 3);
    }
  }
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手工编辑' }).click();
  const editor = page.getByRole('dialog');
  expect(await readStyle('.ui-dialog__title')).toEqual({ size: '20px', weight: '500', leading: '25px' });
  for (const height of [700, 400]) {
    await page.setViewportSize({ width: 380, height });
    await editor.evaluate(async node => { await Promise.all(node.getAnimations().map(animation => animation.finished)); });
    const rect = (await editor.boundingBox())!;
    expect(rect.y).toBeGreaterThanOrEqual(0);
    expect(rect.y + rect.height).toBeLessThanOrEqual(height);
    expect(rect.height).toBeLessThanOrEqual(height * .86 + 1);
    const scroll = editor.locator('.ui-dialog__body');
    expect(await scroll.evaluate(node => getComputedStyle(node).overflowY)).toBe('auto');
    await editor.getByRole('button', { name: '保存专家', exact: true }).scrollIntoViewIfNeeded();
    await expect(editor.getByRole('button', { name: '保存专家', exact: true })).toBeVisible();
  }
});

test('failed preference write preserves the favorite and active role and can be retried', async ({ page }) => {
  await openExperts(page);
  const card = page.locator('[data-expert-id="research"]');
  await card.getByRole('button', { name: '设为常用', exact: true }).click();
  await page.route('**/api/preferences/expert-shortcuts', route => route.fulfill({ status: 500, json: { detail: 'test write failed' } }));
  await card.getByRole('button', { name: '移出常用', exact: true }).click();
  await expect(page.locator('.g2-banner-danger')).toBeVisible();
  await expect(card.getByRole('button', { name: '移出常用', exact: true })).toBeVisible();
  await expect(page.getByTestId('selected')).toHaveText('默认助手');
  await page.route('**/api/preferences/expert-shortcuts', route => route.fulfill({ json: { expert_shortcut_ids: [] } }));
  await card.getByRole('button', { name: '移出常用', exact: true }).click();
  await expect(card.getByRole('button', { name: '设为常用', exact: true })).toBeVisible();
  await expect(page.locator('.g2-banner-danger')).toHaveCount(0);
});

test('expert surfaces and artwork stay unadorned in light, dark and narrow layouts', async ({ page }, info) => {
  await openExperts(page, true);
  expect((await page.locator('[data-expert-id="research"]').boundingBox())!.height).toBeLessThan(215);
  const web = page.locator('[data-expert-id="web"]');
  await expect(web.locator('.ui-card__body')).toHaveCSS('background-image', 'none');
  await expect(web.locator('.g2-expert-avatar')).toHaveCSS('background-image', 'none');
  const artwork = await web.locator('.g2-expert-avatar img').getAttribute('src');
  await page.getByRole('textbox', { name: '搜索专家' }).fill('Web');
  await expect(web.locator('.g2-expert-avatar img')).toHaveAttribute('src', artwork!);
  await page.getByRole('textbox', { name: '搜索专家' }).fill('');
  const title = await web.locator('.g2-expert-card__identity > strong').evaluate(node => {
    const range = document.createRange(); range.selectNodeContents(node);
    return [...range.getClientRects()].length;
  });
  expect(title).toBe(1);
  await page.screenshot({ path: info.outputPath('experts-color-light.png'), animations: 'disabled' });
  await page.evaluate(() => { document.documentElement.dataset.colorScheme = 'dark'; });
  await expect(web.locator('.ui-card__body')).toHaveCSS('background-image', 'none');
  await expect(web.locator('.g2-expert-avatar')).toHaveCSS('background-image', 'none');
  await page.screenshot({ path: info.outputPath('experts-color-dark.png'), animations: 'disabled' });
  const colors = await web.evaluate(node => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d')!;
    const rgb = (color: string) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data]; };
    const tag = node.querySelector('.g2-expert-tags span')!;
    return { text: rgb(getComputedStyle(tag).color), tag: rgb(getComputedStyle(tag).backgroundColor), base: rgb(getComputedStyle(node).getPropertyValue('--color-bg')) };
  });
  const luminance = (rgb: number[]) => rgb.slice(0, 3).map(value => { const c = value / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; }).reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0);
  const alpha = colors.text[3] / 255, tagAlpha = colors.tag[3] / 255;
  const tagBase = colors.tag.slice(0, 3).map((value, i) => value * tagAlpha + colors.base[i] * (1 - tagAlpha));
  const compositedText = colors.text.slice(0, 3).map((value, i) => value * alpha + tagBase[i] * (1 - alpha));
  const contrast = (luminance(compositedText) + .05) / (luminance(tagBase) + .05);
  expect(contrast).toBeGreaterThanOrEqual(4.5);
  await page.setViewportSize({ width: 320, height: 740 });
  const bounds = await web.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(320);
  await web.getByRole('button', { name: '设为常用', exact: true }).click();
  await expect(web.getByRole('button', { name: '移出常用', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('experts-color-320.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 1280, height: 850 });
  await web.locator('.g2-expert-card__inspect').click();
  await expect(page.locator('.g2-expert-definition__identity')).toHaveCSS('background-image', 'none');
  await expect(page.locator('.g2-expert-definition .g2-expert-avatar')).toHaveCSS('background-image', 'none');
  await expect(page.locator('.g2-expert-definition__actions').getByRole('button', { name: /^(?:本次使用|下轮使用|召唤|准备新任务)$/u })).toBeVisible();
  await page.screenshot({ path: info.outputPath('experts-neutral-detail-dark.png'), animations: 'disabled' });
  await page.evaluate(() => { document.documentElement.dataset.colorScheme = 'light'; });
  await expect(page.locator('.g2-expert-definition .g2-expert-avatar')).toHaveCSS('background-image', 'none');
  await page.screenshot({ path: info.outputPath('experts-neutral-detail-light.png'), animations: 'disabled' });
});

test('Yunbao artwork has equal visible height and one identity across collection, detail, menu and Dock', async ({ page }, info) => {
  await openExperts(page, true);
  const cards = page.locator('.g2-expert-card .g2-expert-avatar:not([data-form="base"])');
  await expect(cards).toHaveCount(6);
  const heights = await cards.evaluateAll(async nodes => Promise.all(nodes.map(async node => {
    const image = node.querySelector('img')!;
    await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const ctx = canvas.getContext('2d')!; ctx.drawImage(image, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let top = canvas.height, bottom = 0;
    for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
      if (data[(y * canvas.width + x) * 4 + 3] > 0) { top = Math.min(top, y); bottom = Math.max(bottom, y + 1); }
    }
    return image.getBoundingClientRect().height * (bottom - top) / image.naturalHeight;
  })));
  for (const height of heights) expect(Math.abs(height - 48)).toBeLessThan(.4);
  await page.screenshot({ path: info.outputPath('yunbao-artwork-light.png'), animations: 'disabled' });
  const card = page.locator('[data-expert-id="fullstack"]');
  await card.getByRole('button', { name: '云宝全栈交付专家', exact: true }).click();
  const detail = page.locator('.g2-expert-definition');
  await expect(detail.locator('[data-size="detail"]')).toHaveAttribute('data-form', 'f_05');
  await expect(detail.getByText('怎样做', { exact: true })).toBeHidden();
  await detail.getByText('工作方法与核验', { exact: true }).click();
  await expect(detail.getByText('怎样做', { exact: true })).toBeVisible();
  await expect(detail.locator('details').filter({ hasText: '完整角色正文' })).not.toHaveAttribute('open');
  await card.getByRole('button', { name: '设为常用', exact: true }).click();
  await card.getByRole('button', { name: /^(?:本次使用|下轮使用|召唤|准备新任务)$/u }).click();
  const dockAvatar = page.locator('.g2-expert-dock [data-size="dock"]');
  await expect(dockAvatar).toHaveCount(1);
  await expect(dockAvatar).toHaveAttribute('data-form', 'f_05');
  await page.getByRole('button', { name: '专家：云宝全栈交付专家', exact: true }).click();
  await expect(page.locator('.g2-expert-menu [data-size="menu"]')).toHaveAttribute('data-form', 'f_05');
  await page.keyboard.press('Escape');
  await page.evaluate(() => { document.documentElement.dataset.colorScheme = 'dark'; });
  await page.getByRole('button', { name: '专家集合', exact: true }).click();
  await page.screenshot({ path: info.outputPath('yunbao-artwork-dark.png'), animations: 'disabled' });
});

test('built-in research expert preserves business identity and readonly actions across wide, narrow and short layouts', async ({ page }, info) => {
  // Read the packaged role without starting a service or accessing account settings.
  const source = fileURLToPath(new URL('../../../services/orchestrator/', import.meta.url));
  const research = JSON.parse(execFileSync(source + '.venv/bin/python', ['-c',
    'import json; from src.builtin_experts import builtin_experts, RESEARCH_EXPERT_ID; print(json.dumps(next(role for role in builtin_experts() if role["id"] == RESEARCH_EXPERT_ID)))',
  ], { cwd: source, encoding: 'utf8' })) as {
    id: string; name: string; description: string; examplePrompts: string[]; skills: string[];
    skillUsage: Record<string, { when: string; avoid: string }>;
  };
  const methodsCatalog = JSON.parse(execFileSync(source + '.venv/bin/python', ['-c',
    'import json; from src.skills_storage import _with_builtin_skills; print(json.dumps([{k:r[k] for k in ("key","label","desc")} for r in _with_builtin_skills([])]))',
  ], { cwd: source, encoding: 'utf8' }));
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/preferences/language', route => route.fulfill({ json: { active_language: 'zh' } }));
  await page.route('**/research-expert-ui', route => route.fulfill({ contentType: 'text/html', body: `
  <!doctype html><html><meta charset="utf-8"><body><main id="sample" class="g2-app-root"></main><script type="module">
  import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
  window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
  await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
  const {ExpertCatalog}=await import('/src/components/ExpertCatalog.tsx');
  const {RightPanel}=await import('/src/components/RightPanel.tsx');
  const {ResizeHandle}=await import('/src/components/ui/ResizeHandle.tsx');
  const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
  const research=${JSON.stringify(research)};
  window.researchActions=[];
  function Fixture(){
    const [open,setOpen]=React.useState(false);window.closeResearchDetail=()=>setOpen(false);
    const [compact,setCompact]=React.useState(innerWidth<=640);
    React.useEffect(()=>{const resize=()=>setCompact(innerWidth<=640);addEventListener('resize',resize);return()=>removeEventListener('resize',resize)},[]);
    const [favoriteIds,setFavorites]=React.useState([]);const [selectedId,setSelected]=React.useState(null);
    const controls={scope:'draft',agents:[research],favoriteIds,selectedId,skillKeys:research.skills,skillCatalog:${JSON.stringify(methodsCatalog)},
      onRefresh:()=>{},onInspect:()=>setOpen(true),onSelect:async id=>{setSelected(id);window.researchActions.push({kind:'select',id});return true},
      onFavorite:async(id,pinned)=>setFavorites(pinned?[id]:[]),
      onEdit:agent=>window.researchActions.push({kind:'copy',id:agent.id}),
      onDelete:agent=>window.researchActions.push({kind:'delete',id:agent.id}),
      onUseExample:(agent,prompt)=>window.researchActions.push({kind:'example',id:agent.id,prompt})};
    return React.createElement(LanguageProvider,null,React.createElement('div',{className:'g2-workbench-grid',style:{height:'100vh'}},
      React.createElement('main',{className:'g2-workbench-conversation'},React.createElement(ExpertCatalog,{controls,onClose:()=>{}})),
      React.createElement(ResizeHandle,{ariaLabel:'调整右侧详情宽度',className:'g2-workbench-detail-handle'}),
      React.createElement(RightPanel,{sessionRunId:'draft',runStatus:'idle',commandLogs:[],isOpen:open,width:360,compactDetail:compact,
        detail:{kind:'expert',agent:research},expertControls:controls,onHide:()=>setOpen(false),onCloseDetail:()=>setOpen(false)})))}
  createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
  </script></body></html>` }));
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto(`${process.env.YUNBAO_EXPERTS_TEST_URL ?? 'http://127.0.0.1:3000'}/research-expert-ui`);
  const card = page.locator(`[data-expert-id="${research.id}"]`);
  await expect(card).toBeVisible();
  const search = page.getByRole('textbox', { name: '搜索专家' });
  await search.fill('试机机会');
  await expect(card).toBeVisible();
  await page.getByRole('button', { name: '清空搜索', exact: true }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(card.locator('.g2-expert-avatar img')).toHaveJSProperty('draggable', false);
  const visibleHeight = await card.locator('.g2-expert-avatar img').evaluate(async image => {
    const img = image as HTMLImageElement;
    await img.decode();
    const canvas = document.createElement('canvas'); canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d')!; ctx.drawImage(img, 0, 0);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let top = canvas.height, bottom = 0;
    for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
      if (pixels[(y * canvas.width + x) * 4 + 3] > 0) { top = Math.min(top, y); bottom = Math.max(bottom, y + 1); }
    }
    return { visible: img.getBoundingClientRect().height * (bottom - top) / img.naturalHeight, naturalHeight: img.naturalHeight, artHeight: bottom - top };
  });
  await info.attach('research-avatar-geometry', { body: JSON.stringify(visibleHeight), contentType: 'application/json' });
  expect.soft(Math.abs(visibleHeight.visible - 48), `research f_02 visible artwork: ${JSON.stringify(visibleHeight)}`).toBeLessThan(.4);
  await card.getByRole('button', { name: `更多操作：${research.name}`, exact: true }).click();
  await expect(page.getByRole('menuitem', { name: `另存副本 ${research.name}`, exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: `编辑 ${research.name}`, exact: true })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: `删除 ${research.name}`, exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  const panel = page.locator('.g2-workspace-panel');
  const detail = panel.locator('.g2-expert-definition');
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.colorScheme = theme; }, theme);
    for (const viewport of [{ width: 1280, height: 850 }, { width: 390, height: 620 }, { width: 320, height: 400 }]) {
      await page.evaluate(() => (window as any).closeResearchDetail());
      await page.setViewportSize(viewport);
      await expect(panel).toHaveAttribute('inert');
      await card.scrollIntoViewIfNeeded();
      await expect(card.locator('.g2-expert-avatar')).toHaveAttribute('data-form', 'f_02');
      await expect(card.locator('.g2-expert-avatar')).toHaveCSS('background-image', 'none');
      await expect(card.locator('.g2-expert-card__identity strong')).toHaveText(research.name);
      await expect(card.locator('.g2-expert-card__identity strong')).toHaveCSS('font-size', '16px');
      await expect(card.locator('.g2-expert-card__description')).toHaveText(research.description);
      expect(await card.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await expect(card.getByRole('button', { name: /^(?:本次使用|下轮使用|召唤|准备新任务)$/u })).toBeInViewport();
      await page.screenshot({ path: info.outputPath(`research-card-${theme}-${viewport.width}x${viewport.height}.png`), animations: 'disabled' });
      await card.getByRole('button', { name: research.name, exact: true }).click();
      await expect(panel).toHaveCSS('width', `${viewport.width <= 640 ? viewport.width : 360}px`);
      await expect(detail.locator('.g2-expert-definition__identity h2')).toHaveText(research.name);
      await expect(detail.locator('.g2-expert-definition__identity p')).toHaveText(research.description);
      await expect(detail.getByText('内置专家 · 原稿只读', { exact: true })).toBeVisible();
      await expect(detail.locator('.g2-expert-avatar')).toHaveAttribute('data-form', 'f_02');
      await expect(detail.locator('.g2-expert-avatar')).toHaveCSS('background-image', 'none');
      // The reading renderer normally adds its own inter-block gap. It must
      // not insert a blank line between a panel heading and its first paragraph.
      const gap = await detail.locator('.g2-expert-definition__section').first().evaluate(section => {
        const title = section.querySelector('h3')!;
        const first = section.querySelector('.markdown-body p')!;
        return (first.getBoundingClientRect().top - title.getBoundingClientRect().bottom)
          / parseFloat(getComputedStyle(first).lineHeight);
      });
      expect(gap).toBeGreaterThan(0);
      expect(gap).toBeLessThan(1);
      if (theme === 'light' && viewport.width === 1280) {
        const imageHeight = await detail.locator('.g2-expert-avatar img').evaluate(node => node.getBoundingClientRect().height);
        expect.soft(Math.abs(imageHeight * visibleHeight.artHeight / visibleHeight.naturalHeight - 60), 'research detail visible artwork').toBeLessThan(.4);
      }
      const summon = detail.locator('.g2-expert-definition__actions').getByRole('button', { name: /^(?:本次使用|下轮使用|召唤|准备新任务)$/u });
      await expect(summon).toBeInViewport();
      await expect(summon).toBeEnabled();
      expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath(`research-detail-${theme}-${viewport.width}x${viewport.height}.png`), animations: 'disabled' });
      const examples = detail.locator('.g2-expert-definition__example');
      await expect(examples).toHaveCount(research.examplePrompts.length);
      for (const prompt of research.examplePrompts) await expect(detail.getByRole('button', { name: `使用示例：${prompt}`, exact: true })).toBeEnabled();
      const methods = detail.locator('.g2-expert-definition__methods');
      await methods.scrollIntoViewIfNeeded();
      await expect(methods.locator('strong')).toHaveText('科研计算');
      await expect(methods.getByText(research.skills[0], { exact: true })).not.toBeVisible();
      await expect(methods).toContainText('必要');
      await expect(methods).toContainText(research.skillUsage[research.skills[0] as keyof typeof research.skillUsage].when);
      await methods.getByText('绑定与边界', { exact: true }).click();
      await expect(methods.getByText(research.skills[0], { exact: true })).toBeVisible();
      await expect(methods).toContainText(research.skillUsage[research.skills[0] as keyof typeof research.skillUsage].avoid);
      if (viewport.width === 320) await page.screenshot({ path: info.outputPath(`research-methods-${theme}-320x400.png`), animations: 'disabled' });
      await methods.getByText('绑定与边界', { exact: true }).click();
      await detail.locator('.g2-expert-definition__body').evaluate(node => { node.scrollTop = node.scrollHeight; });
      await expect(summon).toBeInViewport();
      expect(await detail.locator('.g2-expert-definition__body').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await detail.locator('.g2-expert-definition__body').evaluate(node => { node.scrollTop = 0; });
    }
  }
  await detail.getByRole('button', { name: `使用示例：${research.examplePrompts[0]}`, exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).researchActions)).toEqual([{ kind: 'example', id: research.id, prompt: research.examplePrompts[0] }]);
  await detail.getByRole('button', { name: '更多专家操作', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: '另存副本', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: '编辑', exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

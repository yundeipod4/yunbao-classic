import { expect, test, type Page } from '@playwright/test';

const base = process.env.YUNBAO_SELECTION_TEST_URL ?? 'http://127.0.0.1:3000';
test.setTimeout(40_000);

async function openReadingFeed(page: Page, longCode = false) {
  const entry = await (await page.request.get(`${base}/src/main.tsx`)).text();
  const reactUrl = entry.match(/from "([^"]*\/react\.js[^\"]*)"/)?.[1];
  const domUrl = entry.match(/from "([^"]*\/react-dom_client\.js[^\"]*)"/)?.[1];
  expect(reactUrl).toBeTruthy(); expect(domUrl).toBeTruthy();
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/preferences/language') return route.fulfill({json:{active_language:'en'}});
    if (path === '/api/yunbao/annotations') return route.fulfill({json:{annotations:[]}});
    if (path === '/api/yunbao/annotations/settings') return route.fulfill({json:{retention_days:0}});
    if (path.startsWith('/api/yunbao/task-notes/')) return route.fulfill({json:{document:null}});
    return route.abort();
  });
  const code = longCode ? 'x'.repeat(30_000) : 'const first = "'+ 'value '.repeat(60)+'";';
  await page.route('**/reading-state-fixture', route => route.fulfill({contentType:'text/html',body:`
    <!doctype html><html><meta charset="utf-8"><body><main id="sample" class="g2-app-root"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {default:React}=await import(${JSON.stringify(reactUrl)});
    const {createRoot}=(await import(${JSON.stringify(domUrl)})).default;
    const {ChatFeed}=await import('/src/components/ChatFeed.tsx');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const {canonicalSnapshotForMessages}=await import('/src/testSupport/canonicalProjectionFixtures.ts');
    const {projectChatFeedState}=await import('/src/components/chatFeedProjection.ts');
    function Fixture(){
      const [run,setRun]=React.useState('reading-A');window.setReadingRun=setRun;
      const [shown,setShown]=React.useState(true);window.setReadingShown=setShown;
      const [code,setCode]=React.useState(${JSON.stringify(code)});window.setReadingCode=setCode;
      const [suffix,setSuffix]=React.useState('');window.setReadingSuffix=setSuffix;
      const [outputSuffix,setOutputSuffix]=React.useState('');window.setReadingOutputSuffix=setOutputSuffix;
      const [listKind,setListKind]=React.useState('');window.setReadingListKind=setListKind;
      const [live,setLive]=React.useState(false);window.setReadingLive=setLive;
      const [notice,setNotice]=React.useState(false);window.setReadingNotice=setNotice;
      const readingMemory=React.useRef(new Map());
      const body='\`\`\`js\\n'+code+'\\n\`\`\`\\n\\n\`\`\`js\\nconst second = true;\\n\`\`\`\\n\\n| Name | Value |\\n| --- | --- |\\n| A | '+ 'wide '.repeat(100)+' |';
      const tool={id:'shell-1',tool:'Bash',kind:'execute',status:'completed',title:'Synthetic shell',arguments:{command:'printf synthetic'},detail:'{}\\n── result ──\\n'+Array.from({length:100},(_,i)=>'Line '+i+' '+ 'output '.repeat(60)).join('\\n')+outputSuffix};
      if(listKind){tool.tool=listKind;tool.detail='{}\\n── result ──\\n'+Array.from({length:40},(_,i)=>'src/file-'+i+'.md'+(listKind==='Grep'?':12: synthetic match':'')).join('\\n');}
      const messages=[{id:'user-1',agent:'User',text:'Synthetic reading fixture'},
        {id:'answer-1',agent:'云宝助手',text:'Final answer',status:live?'RUNNING':'COMPLETED',toolSteps:[tool],contentBlocks:[
          {id:'body-1',kind:'text',text:body+suffix},{id:'thinking-1',kind:'thinking',text:'Synthetic thinking'},
          {id:'tool-1',kind:'tool',toolStepId:tool.id},{id:'body-final',kind:'text',text:'Final answer'}]}];
      if (notice) {
        messages[1].toolSteps.push({...tool,id:'shell-2'});
        messages[1].contentBlocks.splice(-1,0,
          {id:'notice',kind:'notification',items:[{id:'notice-1',type:'task.completed',sourceKind:'task',sourceId:'job',title:'Background checkpoint',severity:'info',raw:'',status:'completed'}]},
          {id:'tool-2',kind:'tool',toolStepId:'shell-2'});
      }
      const projection=projectChatFeedState(canonicalSnapshotForMessages(messages,live?'running':'idle',{run_id:run}));
      return React.createElement(LanguageProvider,null,shown?React.createElement('div',{style:{position:'fixed',inset:'0',display:'flex'}},
        React.createElement(ChatFeed,{projection,sessionRunId:run,readingMemory:readingMemory.current,workspacePath:'fixture',workspaceAuthorized:true,
          onPermissionModeChange:()=>{},onDismissSlashNotice:()=>{}})):null);
    }
    createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
    </script></body></html>`}));
  await page.setViewportSize({width:1100,height:1000});
  await page.goto(`${base}/reading-state-fixture`);
  await expect(page.getByText('Final answer',{exact:true})).toBeVisible();
  await page.locator('.tf-head').click();
  await expect(page.locator('[data-fold-mounted="true"]')).toHaveCount(1);
}

async function foldRoundTrip(page: Page) {
  await page.locator('.tf-head').click();
  await expect(page.locator('[data-fold-mounted="false"]')).toHaveCount(1);
  await page.locator('.tf-head').click();
  await expect(page.locator('[data-fold-mounted="true"]')).toHaveCount(1);
}

test('long draft keeps its original text and returns focus after preview', async ({ page }) => {
  await openReadingFeed(page);
  const composer = page.locator('textarea.yunbao-composer-input');
  const opener = page.getByTestId('composer-preview-draft');
  await composer.fill('短草稿');
  await expect(opener).toHaveCount(0);
  const text = '中 English\t示例  保留空格\n'.repeat(90);
  await composer.fill(text);
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(async theme => {
      const { applyDocumentAppearance } = await import('/src/services/documentAppearance.ts');
      applyDocumentAppearance(document.documentElement, 'medium', 'macos', theme);
    }, theme);
    await page.setViewportSize({ width: theme === 'dark' ? 470 : 1100, height: 850 });
    await opener.click();
    const dialog = page.locator('[data-dialog-purpose="composer-draft-text"]');
    const draft = dialog.locator('pre');
    await expect(draft).toBeFocused();
    expect(await draft.textContent()).toBe(text);
    const css = await draft.evaluate(element => {
      const style = getComputedStyle(element);
      return { family: style.fontFamily, size: style.fontSize, color: style.color, background: style.backgroundColor };
    });
    expect(css.family).toContain('JetBrains Mono Variable');
    expect(css.size).toBe('12px');
    expect(css.color).not.toBe(css.background);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
    await expect(composer).toHaveValue(text);
  }
});

test('failed side chat retries its own question and preserves drafts by source', async ({ page }) => {
  const entry = await (await page.request.get(`${base}/src/main.tsx`)).text();
  const reactUrl = entry.match(/from "([^"]*\/react\.js[^"]*)"/)?.[1];
  const domUrl = entry.match(/from "([^"]*\/react-dom_client\.js[^"]*)"/)?.[1];
  expect(reactUrl).toBeTruthy();
  expect(domUrl).toBeTruthy();
  const payloads: { request_id: string; text: string; history: unknown[]; source_message_id: string }[] = [];
  await page.route('**/api/yunbao/chat/scratch/stream', route => {
    const payload = route.request().postDataJSON();
    payloads.push(payload);
    if (payload.text === '预算超限') return route.fulfill({ status: 413, json: { detail: { message_zh: '缩短后发送' } } });
    const identity = { request_id: payload.request_id, turn_id: 'turn-' + payload.request_id, message_id: 'reply-' + payload.request_id };
    const terminal = payloads.length === 1
      ? { kind: 'error', lifecycle: 'failed', message: '合成断流' }
      : { kind: 'completed', lifecycle: 'sealed', reply: '独立核对后答复' };
    return route.fulfill({ contentType: 'application/x-ndjson', body: [
      { ...identity, seq: 0, kind: 'started', lifecycle: 'started', source_status: payload.source_message_id === 'message-B' ? 'missing' : 'resolved' },
      { ...identity, seq: 1, kind: 'text_delta', lifecycle: 'delta', delta: '可见片段' },
      { ...identity, seq: 2, ...terminal },
    ].map(evt => JSON.stringify(evt)).join('\n') + '\n' });
  });
  await page.route('**/scratch-retry-fixture', route => route.fulfill({ contentType: 'text/html', body: `
    <!doctype html><html><meta charset="utf-8"><body><main id="sample" class="g2-app-root"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {default:React}=await import(${JSON.stringify(reactUrl)});
    const {createRoot}=(await import(${JSON.stringify(domUrl)})).default;
    const {ScratchDiscussionPanel}=await import('/src/components/ScratchDiscussionPanel.tsx');
    const {useScratchDiscussionController}=await import('/src/components/chat/useScratchDiscussionController.ts');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    function Fixture(){
      const controller=useScratchDiscussionController();
      const run='scratch-run';
      window.openScratchSource=(id)=>controller.open(run,'相同摘录',undefined,id);
      React.useEffect(()=>window.openScratchSource('message-A'),[]);
      window.getSummary=()=>controller.summary(run);
      const state=controller.sessions[run];
      return state&&React.createElement(ScratchDiscussionPanel,{...state,sourceMissing:state.sourceStatus==="missing",
        onToggleAnchor:()=>controller.setAnchorExpanded(run,!state.anchorExpanded),
        onInputChange:value=>controller.setInput(run,value),onSubmit:()=>controller.submit(run),
        onRetry:state.failedUserId?()=>controller.submit(run,true):undefined});
    }
    createRoot(document.getElementById('sample')).render(React.createElement(LanguageProvider,null,React.createElement(Fixture)));
    </script></body></html>` }));
  await page.goto(`${base}/scratch-retry-fixture`);
  const input = page.locator('textarea.sc-input');
  await input.fill('原始问题');
  await input.press('Enter');
  await expect(page.getByRole('alert')).toContainText('合成断流');
  await expect(page.getByText('可见片段', { exact: true })).toBeVisible();
  await input.fill('未发送的另一条');
  await page.getByRole('button', { name: '重试这条提问' }).click();
  await expect(page.getByText('独立核对后答复', { exact: true })).toBeVisible();
  await expect(page.getByText('原始问题', { exact: true })).toHaveCount(1);
  await expect(input).toHaveValue('未发送的另一条');
  expect(payloads.map(payload => [payload.text, payload.history])).toEqual([['原始问题', []], ['原始问题', []]]);
  expect(payloads[0].request_id).not.toBe(payloads[1].request_id);
  await page.evaluate(() => (window as any).openScratchSource('message-B'));
  await expect(input).toHaveValue('');
  expect(payloads.map(payload => payload.source_message_id)).toEqual(['message-A', 'message-A']);
  const longQuestion = '请'.repeat(8000) + '只用英文';
  await input.fill(longQuestion);
  await input.press('Enter');
  await expect(page.getByText('原消息已不可用，本次仅引用所选文字。')).toBeVisible();
  expect(payloads.at(-1)?.text).toBe(longQuestion);
  expect(await page.evaluate(() => (window as any).getSummary())).toEqual({
    anchor: '相同摘录', focus: longQuestion, conclusion: '独立核对后答复', sourceUnavailable: true,
  });
  await input.fill('预算超限');
  await input.press('Enter');
  await expect(page.getByRole('alert')).toContainText('缩短后发送');
  await expect(input).toHaveValue('预算超限');
  await expect(page.locator('.g2-side-chat-transcript')).not.toContainText('预算超限');
  await input.fill('B 的草稿');
  await page.evaluate(() => (window as any).openScratchSource('message-A'));
  await expect(input).toHaveValue('未发送的另一条');
});

for(const longCode of [false,true]) test(`code reading survives real projected fold and route unmount (pre=${longCode})`,async({page})=>{
  await openReadingFeed(page,longCode);
  const code=page.locator('[data-ordered-block="body-1"] .g2-markdown-code-block').first();
  const wrap=code.getByRole('button',{name:'Enable word wrap',exact:true});
  await wrap.click();
  if(!longCode) await code.getByRole('button',{name:'Show line numbers',exact:true}).click();
  await foldRoundTrip(page);
  await expect(code.getByRole('button',{name:'Disable word wrap',exact:true})).toHaveAttribute('aria-pressed','true');
  if(!longCode) await expect(code.getByRole('button',{name:'Hide line numbers',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.evaluate(()=>(window as any).setReadingShown(false));
  await expect(page.locator('.g2-chat-feed-host')).toHaveCount(0);
  await page.evaluate(()=>(window as any).setReadingShown(true));
  await expect(page.locator('.tf-head')).toHaveAttribute('aria-expanded','true');
  await expect(code.getByRole('button',{name:'Disable word wrap',exact:true})).toHaveAttribute('aria-pressed','true');
});

test('code settings are block-scoped and invalidate only changed source',async({page})=>{
  await openReadingFeed(page);
  const codes=page.locator('[data-ordered-block="body-1"] .g2-markdown-code-block');
  for(const code of await codes.all()) await code.getByRole('button',{name:'Enable word wrap',exact:true}).click();
  await page.evaluate(()=>(window as any).setReadingCode('const changed = true;'));
  await expect(codes.first().getByRole('button',{name:'Enable word wrap',exact:true})).toHaveAttribute('aria-pressed','false');
  await expect(codes.nth(1).getByRole('button',{name:'Disable word wrap',exact:true})).toHaveAttribute('aria-pressed','true');
  await foldRoundTrip(page);
  await expect(codes.nth(1).getByRole('button',{name:'Disable word wrap',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.evaluate(()=>(window as any).setReadingRun('reading-B'));
  await page.locator('.tf-head').click();
  await expect(codes.nth(1).getByRole('button',{name:'Enable word wrap',exact:true})).toHaveAttribute('aria-pressed','false');
  await page.evaluate(()=>(window as any).setReadingRun('reading-A'));
  await expect(codes.nth(1).getByRole('button',{name:'Disable word wrap',exact:true})).toHaveAttribute('aria-pressed','true');
});

test('tool disclosure, Bash wrapping and scrolling survive parent fold',async({page})=>{
  await openReadingFeed(page);
  await page.locator('.ar-head').click();
  await page.locator('[data-tool-id="shell-1"] .tl-car').click();
  const tool=page.locator('[data-tool-id="shell-1"]');
  await tool.locator('[data-testid="bash-output-panel"]').getByRole('button',{name:'Enable word wrap',exact:true}).click();
  await page.locator('.think-head').click();
  const output=tool.locator('.g2-tool-output-content');
  await output.evaluate(node=>{node.scrollTop=120;node.dispatchEvent(new Event('scroll'));});
  expect(await output.evaluate(node=>node.scrollTop)).toBeGreaterThan(100);
  await foldRoundTrip(page);
  await expect(page.locator('.ar-head')).toHaveAttribute('aria-expanded','true');
  await expect(tool.locator('.tl-car')).toHaveAttribute('aria-expanded','true');
  await expect(page.locator('.think-head')).toHaveAttribute('aria-expanded','true');
  await expect(tool.locator('[data-testid="bash-output-panel"]').getByRole('button',{name:'Disable word wrap',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect.poll(()=>output.evaluate(node=>node.scrollTop)).toBeGreaterThan(100);
});

test('wide table survives fold without sharing state with another session',async({page})=>{
  await openReadingFeed(page);
  const table=page.locator('[data-testid="chat-markdown-table"]');
  await table.getByRole('button',{name:'Widen table',exact:true}).click();
  await foldRoundTrip(page);
  await expect(table.locator('.md-table-wide')).toHaveCount(1);
  await page.evaluate(()=>(window as any).setReadingRun('reading-B'));
  await page.locator('.tf-head').click();
  await expect(table.locator('.md-table-wide')).toHaveCount(0);
  await page.evaluate(()=>(window as any).setReadingRun('reading-A'));
  await expect(table.locator('.md-table-wide')).toHaveCount(1);
});

test('nested note fallback does not overwrite its parent code reading state',async({page})=>{
  await openReadingFeed(page);
  await page.evaluate(()=>(window as any).setReadingSuffix([
    '', '', '````note:This is an example!', '```js', 'const nested = true;', '```', '````',
  ].join('\n')));
  const code=page.locator('[data-ordered-block="body-1"] .g2-markdown-code-block').first();
  const nested=page.locator('.g2-note-fallback .g2-markdown-code-block');
  await expect(nested).toHaveCount(1);
  await code.getByRole('button',{name:'Enable word wrap',exact:true}).click();
  await foldRoundTrip(page);
  await expect(code.getByRole('button',{name:'Disable word wrap',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(nested.getByRole('button',{name:'Enable word wrap',exact:true})).toHaveAttribute('aria-pressed','false');
  await foldRoundTrip(page);
  await expect(code.getByRole('button',{name:'Disable word wrap',exact:true})).toHaveAttribute('aria-pressed','true');
});

test('cumulative code and Bash output append preserve live reader choices',async({page})=>{
  await openReadingFeed(page);
  const code=page.locator('[data-ordered-block="body-1"] .g2-markdown-code-block').first();
  await code.getByRole('button',{name:'Enable word wrap',exact:true}).click();
  await code.getByRole('button',{name:'Show line numbers',exact:true}).click();
  await page.evaluate(()=>(window as any).setReadingCode((current:string)=>current+'\nconst appended = true;'));
  await expect(code).toContainText('const appended = true;');
  await expect(code.getByRole('button',{name:'Disable word wrap',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(code.getByRole('button',{name:'Hide line numbers',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.locator('.ar-head').click();
  await page.locator('[data-tool-id="shell-1"] .tl-car').click();
  const output=page.getByTestId('bash-output-panel');
  await output.getByRole('button',{name:'Enable word wrap',exact:true}).click();
  await page.evaluate(()=>(window as any).setReadingOutputSuffix('\nAdditional output'));
  await expect(output.getByRole('button',{name:'Disable word wrap',exact:true})).toHaveAttribute('aria-pressed','true');
  await foldRoundTrip(page);
  await expect(code.getByRole('button',{name:'Disable word wrap',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(output.getByRole('button',{name:'Disable word wrap',exact:true})).toHaveAttribute('aria-pressed','true');
});

for(const sameName of [false,true]) test(`removing an earlier note cannot transfer its code choices (same name=${sameName})`,async({page})=>{
  await openReadingFeed(page);
  const card=(name:string)=>['````note:'+(sameName?'Same!':name),'Description '+name,'```js','const identical = true;','```','````'].join('\n');
  await page.evaluate(source=>(window as any).setReadingSuffix('\n\n'+source),card('A!')+'\n\n'+card('B!'));
  const codes=page.locator('.g2-note-fallback .g2-markdown-code-block');
  await expect(codes).toHaveCount(2);
  await codes.first().getByRole('button',{name:'Enable word wrap',exact:true}).click();
  await page.evaluate(source=>(window as any).setReadingSuffix('\n\n'+source),card('B!'));
  await expect(codes).toHaveCount(1);
  await expect(codes.getByRole('button',{name:'Enable word wrap',exact:true})).toHaveAttribute('aria-pressed','false');
  await foldRoundTrip(page);
  await expect(codes.getByRole('button',{name:'Enable word wrap',exact:true})).toHaveAttribute('aria-pressed','false');
  await codes.getByRole('button',{name:'Show line numbers',exact:true}).click();
  await page.evaluate(source=>(window as any).setReadingSuffix('\n\n'+source),card('A!')+'\n\n'+card('B!'));
  await expect(codes.nth(1).getByRole('button',{name:'Hide line numbers',exact:true})).toHaveAttribute('aria-pressed','true');
  await foldRoundTrip(page);
  await expect(codes.nth(1).getByRole('button',{name:'Hide line numbers',exact:true})).toHaveAttribute('aria-pressed','true');
});

for(const kind of ['Glob','Grep']) test(`${kind} result-list scrolling survives outer fold`,async({page})=>{
  await openReadingFeed(page);
  await page.evaluate(kind=>(window as any).setReadingListKind(kind),kind);
  await page.locator('.ar-head').click();
  await page.locator('[data-tool-id="shell-1"] .tl-car').click();
  const panel=page.getByTestId(kind.toLowerCase()+'-tool-body').locator('.g2-tool-panel-body');
  await panel.evaluate(node=>{node.scrollTop=120;node.dispatchEvent(new Event('scroll'));});
  expect(await panel.evaluate(node=>node.scrollTop)).toBeGreaterThan(100);
  await foldRoundTrip(page);
  await expect.poll(()=>panel.evaluate(node=>node.scrollTop)).toBeGreaterThan(100);
});

test('a closed historical turn remains visible when remounted as live work',async({page})=>{
  await openReadingFeed(page);
  await page.locator('.tf-head').click();
  await expect(page.locator('[data-fold-mounted="false"]')).toHaveCount(1);
  await page.evaluate(()=>(window as any).setReadingShown(false));
  await expect(page.locator('.g2-chat-feed-host')).toHaveCount(0);
  await page.evaluate(()=>{(window as any).setReadingLive(true);(window as any).setReadingShown(true);});
  await expect(page.locator('.turn-fold.streaming .tf-body')).toBeVisible();
  await expect(page.locator('.turn-fold.streaming .tf-body')).not.toHaveAttribute('inert','');
  await expect(page.locator('[data-ordered-block="body-1"] .g2-markdown-code-block').first()).toBeVisible();
});

test('code and table horizontal scroll restore on the actual viewport',async({page})=>{
  await openReadingFeed(page);
  const code=page.locator('[data-ordered-block="body-1"] .g2-markdown-code-block code').first();
  await page.evaluate(()=>(window as any).setReadingSuffix('\n\n'+[
    '| '+Array.from({length:30},(_,i)=>'Column'+i).join(' | ')+' |',
    '| '+Array(30).fill('---').join(' | ')+' |',
    '| '+Array(30).fill('Reading').join(' | ')+' |',
  ].join('\n')));
  const table=page.locator('.table-node-wrapper').last();
  for(const viewport of [code,table]) {
    await viewport.evaluate(node=>{node.scrollLeft=120;node.dispatchEvent(new Event('scroll'));});
    expect(await viewport.evaluate(node=>node.scrollLeft)).toBeGreaterThan(100);
  }
  await foldRoundTrip(page);
  await expect.poll(()=>code.evaluate(node=>node.scrollLeft)).toBeGreaterThan(100);
  await expect.poll(()=>table.evaluate(node=>node.scrollLeft)).toBeGreaterThan(100);
});

test('a surviving same-name note saves its scroll under its new sibling position',async({page})=>{
  await openReadingFeed(page);
  const card=(description:string)=>['````note:Same!','Description '+description,'```js',
    'const long = "'+'value '.repeat(100)+'";','```','````'].join('\n');
  await page.evaluate(source=>(window as any).setReadingSuffix('\n\n'+source),card('A')+'\n\n'+card('B'));
  const viewport=page.locator('.g2-note-fallback .g2-markdown-code-block code').last();
  await viewport.evaluate(node=>{node.scrollLeft=120;node.dispatchEvent(new Event('scroll'));});
  expect(await viewport.evaluate(node=>node.scrollLeft)).toBeGreaterThan(100);
  await page.evaluate(source=>(window as any).setReadingSuffix('\n\n'+source),card('B'));
  await expect(page.locator('.g2-note-fallback')).toHaveCount(1);
  await foldRoundTrip(page);
  await expect.poll(()=>viewport.evaluate(node=>node.scrollLeft)).toBeGreaterThan(100);
});


test('sealed work on either side of a background notification can fold independently', async ({page}) => {
  await openReadingFeed(page);
  await page.evaluate(() => (window as any).setReadingNotice(true));
  const heads = page.locator('.tf-head');
  const notice = page.getByText('Background checkpoint', {exact: true});
  await expect(heads).toHaveCount(2);
  await expect(notice).toBeVisible();
  const beforeNotice = await heads.first().evaluate((head, item) =>
    Boolean(head.compareDocumentPosition(item as Node) & Node.DOCUMENT_POSITION_FOLLOWING), await notice.elementHandle());
  expect(beforeNotice).toBe(true);
  const afterNotice = await heads.last().evaluate((head, item) =>
    Boolean(head.compareDocumentPosition(item as Node) & Node.DOCUMENT_POSITION_PRECEDING), await notice.elementHandle());
  expect(afterNotice).toBe(true);
  await heads.last().click();
  await expect(page.locator('[data-fold-mounted="true"]')).toHaveCount(2);
  await heads.first().click();
  await expect(page.locator('[data-fold-mounted="true"]')).toHaveCount(1);
  await expect(notice).toBeVisible();
  await expect(page.getByText('Final answer', {exact:true})).toBeVisible();
});

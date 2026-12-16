import { expect, test, type Page, type Route } from '@playwright/test';

const base = process.env.YUNBAO_SELECTION_TEST_URL ?? 'http://127.0.0.1:3000';

const userText = '[file: /workspace/接口说明 2025年7月(1).pdf]\n这里有接口字段要求。基于文档理解，画出对接架构。\n核对请求示例，不自动执行。';
const quote = '这里有接口字段要求';

async function openFeed(page: Page, text = userText, notesCompanion = false, historyCount = 0) {
  const entry = await (await page.request.get(`${base}/src/main.tsx`)).text();
  const reactUrl = entry.match(/from "([^"]*\/react\.js[^\"]*)"/)?.[1];
  const reactDomUrl = entry.match(/from "([^"]*\/react-dom_client\.js[^\"]*)"/)?.[1];
  expect(reactUrl).toBeTruthy();
  expect(reactDomUrl).toBeTruthy();
  const writes: Record<string, unknown>[] = [];
  const records: Record<string, unknown>[] = [];
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/preferences/language') return route.fulfill({ json: { active_language: 'zh' } });
    if (path.startsWith('/api/yunbao/task-notes/')) return route.fulfill({ json: { document: null } });
    if (path === '/api/yunbao/annotations/settings') return route.fulfill({ json: { retention_days: 0 } });
    if (path === '/api/yunbao/annotations') {
      if (route.request().method() === 'POST') {
        const input = route.request().postDataJSON();
        writes.push(input);
        const record = { ...input, id: `annotation-${writes.length}`, workspace: 'fixture', status: 'open',
          created_at: '2026-09-29T10:00:00Z', updated_at: '2026-09-29T10:00:00Z' };
        records.push(record);
        return route.fulfill({ json: { annotation: record } });
      }
      return route.fulfill({ json: { annotations: records } });
    }
    return route.abort();
  });
  await page.route('**/message-selection-fixture', route => route.fulfill({ contentType: 'text/html', body: `
    <!doctype html><html><meta charset="utf-8"><body><main id="sample" class="g2-app-root"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {default:React}=await import(${JSON.stringify(reactUrl)});
    const {createRoot}=(await import(${JSON.stringify(reactDomUrl)})).default;
    const {ChatFeed}=await import('/src/components/ChatFeed.tsx');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const {setActiveNotesTarget}=await import('/src/services/notesTarget.ts');
    if (${notesCompanion}) setActiveNotesTarget('/fixture/same-note.md');
    const {canonicalSnapshotForMessages}=await import('/src/testSupport/canonicalProjectionFixtures.ts');
    const {projectChatFeedState}=await import('/src/components/chatFeedProjection.ts');
    const history=Array.from({length:${historyCount}},(_,i)=>({id:'history-'+i,agent:i%2?'云宝助手':'User',text:i%2?('Historical '+i+' **body** paragraph.\\n\\n').repeat(120):'历史提问 '+i,timestamp:'2026-09-29T09:00:00Z'}));
    const messages=[...history,{id:'user-1',agent:'User',text:${JSON.stringify(text)},timestamp:'2026-09-29T10:00:00Z'},
      {id:'answer-1',agent:'云宝助手',text:'助手回复仍可选择评论。',timestamp:'2026-09-29T10:01:00Z'}];
    window.sideQuotes=[];window.sends=[];window.openedPaths=[];
    function Fixture(){const [run,setRun]=React.useState('selection-run');window.setRun=setRun;
      const [answer,setAnswer]=React.useState(messages.at(-1).text);window.setAnswer=setAnswer;
      const [historyEdit,setHistoryEdit]=React.useState(null);window.setHistoryEdit=setHistoryEdit;
      const [status,setStatus]=React.useState(history.length?'running':'idle');window.setStatus=setStatus;
      const [pathVersion,setPathVersion]=React.useState(0);window.setPathVersion=setPathVersion;
      const onOpenPath=React.useCallback((path,run)=>window.openedPaths.push({path,run,version:pathVersion}),[pathVersion]);
      const projection=React.useMemo(()=>projectChatFeedState(canonicalSnapshotForMessages([...messages.slice(0,-1).map(message=>message.id==='history-1'&&historyEdit!==null?{...message,text:historyEdit}:message),{...messages.at(-1),text:answer}],status,{run_id:run})),[run,answer,historyEdit,status]);
      return React.createElement(LanguageProvider,null,React.createElement('div',{'data-fixture-run':run,style:{position:'fixed',inset:'48px 0 0',display:'flex'}},
        React.createElement(ChatFeed,{projection,sessionRunId:run,workspacePath:'fixture',workspaceAuthorized:true,
          dockPositioning:${JSON.stringify(notesCompanion ? 'absolute' : 'fixed')},
          onClearConversation:()=>new Promise((resolve,reject)=>{window.pendingClear={resolve,reject};}),
          onOpenWorkspaceFile:onOpenPath,onOpenSideChat:quote=>window.sideQuotes.push(quote),onSendMessage:(...args)=>window.sends.push(args),
          onPermissionModeChange:()=>{},onDismissSlashNotice:()=>{}})));}
    createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
    </script></body></html>` }));
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto(`${base}/message-selection-fixture`);
  await expect(page.locator('.u-text').last()).toContainText(quote);
  return writes;
}

// Geometry only: the browser's actual mouse gesture, not addRange(), selects text.
async function dragQuote(page: Page, selector: string, text: string) {
  const target = page.locator(selector);
  // Explicit reader intent releases the resize/follow anchor before selection.
  const box = await target.boundingBox();
  await page.mouse.move(box!.x + 20, Math.max(100, Math.min(400, box!.y + 30)));
  await page.mouse.wheel(0, -1000);
  await target.evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' }));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const points = await target.evaluate((element, text) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const start = node.textContent!.indexOf(text);
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start); range.setEnd(node, start + 1);
      const first = range.getBoundingClientRect();
      range.setStart(node, start + text.length - 1); range.setEnd(node, start + text.length);
      const last = range.getBoundingClientRect();
      return { x1: first.left + 1, y1: first.top + first.height / 2,
        x2: last.right - 1, y2: last.top + last.height / 2 };
    }
    throw new Error('Missing quote');
  }, text);
  await page.mouse.move(points.x1, points.y1);
  await page.mouse.down();
  await page.mouse.move(points.x2, points.y2, { steps: 15 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(text);
}

async function switchRun(page: Page, run: string) {
  await page.evaluate(run => (window as any).setRun(run), run);
  await expect(page.locator('[data-fixture-run]')).toHaveAttribute('data-fixture-run', run);
}

async function settleRendering(page: Page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

test('typing does not reparse message history but incoming answers still render', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'V8 function coverage measures actual Markdown work, not elapsed time');
  await openFeed(page);
  const input = page.locator('textarea.yunbao-composer-input');
  await input.fill('warmup');
  await input.fill('');
  await settleRendering(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  const markdownCalls = async () => {
    const coverage = await cdp.send('Profiler.takePreciseCoverage');
    return coverage.result.flatMap(script => script.functions)
      .filter(fn => fn.functionName === 'renderChatMarkdown')
      .reduce((sum, fn) => sum + fn.ranges[0].count, 0);
  };
  try {
    await input.pressSequentially('input response test abcdefghijklmnopqrstuvwxyz', { delay: 20 });
    await settleRendering(page);
    const typingCalls = await markdownCalls();
    await expect(input).toHaveValue('input response test abcdefghijklmnopqrstuvwxyz');
    // Positive control: the real renderer must remain subscribed to message changes.
    await page.evaluate(() => (window as any).setAnswer('新的助手正文仍须正常展示。'));
    await expect(page.getByText('新的助手正文仍须正常展示。', { exact: true })).toBeVisible();
    await settleRendering(page);
    expect(await markdownCalls()).toBeGreaterThan(0);
    expect(typingCalls).toBe(0);
  } finally {
    await cdp.send('Profiler.stopPreciseCoverage');
    await cdp.detach();
  }
});

for (const historyCount of [20, 100]) {
  test(`streaming updates only the changing Markdown body with ${historyCount} historical messages`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'V8 function coverage measures real renderer calls');
    await openFeed(page, userText, false, historyCount);
    await settleRendering(page);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
    const calls = async () => (await cdp.send('Profiler.takePreciseCoverage')).result
      .flatMap(script => script.functions).filter(fn => fn.functionName === 'renderChatMarkdown')
      .reduce((sum, fn) => sum + fn.ranges[0].count, 0);
    try {
      for (let i = 1; i <= 20; i++) {
        await page.evaluate(i => (window as any).setAnswer(`Streaming latest ${i}`), i);
        await expect(page.locator('.yunbao-chat-assistant-document').last()).toContainText(`Streaming latest ${i}`);
        await settleRendering(page);
      }
      const streamingCalls = await calls();
      // Positive control: a real edit to an existing historical ID cannot be frozen.
      await page.evaluate(() => (window as any).setHistoryEdit('Revised historical body'));
      await expect(page.getByText('Revised historical body', { exact: true })).toBeAttached();
      await settleRendering(page);
      expect(await calls()).toBe(1);
      expect(streamingCalls).toBe(20);
      await page.evaluate(() => (window as any).setHistoryEdit('[Current source](src/current.ts)'));
      const link = page.getByText('Current source', { exact: true });
      await link.click();
      await page.evaluate(() => (window as any).setPathVersion(1));
      await settleRendering(page);
      await link.click();
      expect(await page.evaluate(() => (window as any).openedPaths)).toEqual([
        {path:'src/current.ts',run:'selection-run',version:0},
        {path:'src/current.ts',run:'selection-run',version:1},
      ]);
    } finally {
      await cdp.send('Profiler.stopPreciseCoverage');
      await cdp.detach();
    }
  });
}

for (const suffix of [' plus more', ' **bold addition**\n\nSeparate paragraph']) {
  test(`streaming keeps selected text through append and seal: ${suffix}`, async ({page}) => {
    await openFeed(page, userText, false, 2);
    await page.evaluate(() => (window as any).setAnswer('Base text'));
    await settleRendering(page);
    await page.evaluate(() => (window as any).setAnswer('Base text selected suffix'));
    const body = page.locator('.yunbao-chat-assistant-document').last();
    await expect(body).toContainText('selected suffix');
    await page.evaluate(() => {
      const root = [...document.querySelectorAll('.yunbao-chat-assistant-document')].at(-1)!;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      while ((node = walker.nextNode())) {
        const index = node.textContent!.indexOf('selected');
        if (index < 0) continue;
        const range = document.createRange(); range.setStart(node,index);range.setEnd(node,index+8);
        getSelection()!.removeAllRanges();getSelection()!.addRange(range);return;
      }
      throw new Error('selection target missing');
    });
    expect(await page.evaluate(() => getSelection()?.toString())).toBe('selected');
    await page.evaluate(suffix => (window as any).setAnswer('Base text selected suffix' + suffix), suffix);
    await page.waitForTimeout(450); // exercise the real animation-end merge
    expect(await page.evaluate(() => getSelection()?.toString())).toBe('selected');
    await page.evaluate(() => (window as any).setStatus('idle'));
    await settleRendering(page);
    expect(await page.evaluate(() => getSelection()?.toString())).toBe('selected');
    await page.evaluate(() => {getSelection()!.removeAllRanges();document.dispatchEvent(new Event('selectionchange'));});
    await expect(body).toContainText(suffix.includes('bold') ? 'bold addition' : 'plus more');
    expect((await body.innerText()).match(/selected/g)).toHaveLength(1);
  });
}

for (const backward of [false, true]) {
  test(`cross-node streaming selection stays readable without freezing other paragraphs (backward=${backward})`, async ({page}) => {
    await openFeed(page, userText, false, 2);
    const source = 'Start selected **bold words** and end.\n\nIndependent old';
    await page.evaluate(source => (window as any).setAnswer(source), source);
    await page.waitForTimeout(450);
    const selected = await page.evaluate(backward => {
      const root = [...document.querySelectorAll('.yunbao-chat-assistant-document')].at(-1)!;
      const nodes: Node[] = []; const walker = document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
      let node: Node | null; while ((node=walker.nextNode())) nodes.push(node);
      const start = nodes.find(n=>n.textContent!.includes('selected'))!;
      const end = nodes.find(n=>n.textContent!.includes('and end.'))!;
      const a = start.textContent!.indexOf('selected'), b = end.textContent!.indexOf('end.')+3;
      getSelection()!.setBaseAndExtent(backward?end:start,backward?b:a,backward?start:end,backward?a:b);
      return getSelection()!.toString();
    }, backward);
    expect(selected).toBe('selected bold words and end');
    await page.evaluate(() => (window as any).setAnswer('Start selected **bold words** and end. plus tail\n\nIndependent NEW'));
    await expect(page.getByText('Independent NEW', {exact:true})).toBeAttached();
    await page.waitForTimeout(450);
    expect(await page.evaluate(() => getSelection()?.toString())).toBe(selected);
    await page.evaluate(() => {getSelection()!.removeAllRanges();document.dispatchEvent(new Event('selectionchange'));});
    await expect(page.locator('.yunbao-chat-assistant-document').last()).toContainText('plus tail');
  });
}

test('mouse-selected streaming quote reaches side chat unchanged', async ({page}) => {
  await openFeed(page, userText, false, 2);
  await page.evaluate(() => (window as any).setAnswer('Base selected suffix'));
  await page.waitForTimeout(450);
  await dragQuote(page, '[data-message-anchor="answer-1"] [data-message-content]', 'selected');
  await page.evaluate(() => (window as any).setAnswer('Base selected suffix plus more'));
  await page.waitForTimeout(450);
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('selected');
  await page.getByRole('menuitem', {name:'在侧聊中提问', exact:true}).click();
  expect(await page.evaluate(() => (window as any).sideQuotes)).toEqual(['selected']);
});

for (const prefix of ['', 'Intro\n\n', 'Intro\n']) test(`streaming block upgrade preserves selection without duplicate source: ${JSON.stringify(prefix)}`, async ({page}) => {
  await openFeed(page, userText, false, 2);
  await page.evaluate(prefix => (window as any).setAnswer(prefix+'selected | value'),prefix);
  await page.waitForTimeout(450);
  await dragQuote(page,'[data-message-anchor="answer-1"] [data-message-content]','selected');
  await page.evaluate(prefix => (window as any).setAnswer(prefix+'selected | value\n--- | ---\n\nIndependent NEW'),prefix);
  await page.waitForTimeout(450);
  expect(await page.evaluate(()=>getSelection()?.toString())).toBe('selected');
  await expect(page.getByText('Independent NEW',{exact:true})).toBeAttached();
  expect((await page.locator('[data-message-anchor="answer-1"] [data-message-content]').innerText()).match(/selected/g)).toHaveLength(1);
  await page.evaluate(()=>{getSelection()!.removeAllRanges();document.dispatchEvent(new Event('selectionchange'));});
  await expect(page.locator('[data-message-anchor="answer-1"] table')).toHaveCount(1);
  expect((await page.locator('[data-message-anchor="answer-1"] [data-message-content]').innerText()).match(/selected/g)).toHaveLength(1);
});

for (const noteFallback of [false,true]) test(`selected text does not freeze file handler changes (note fallback=${noteFallback})`,async({page})=>{
  await openFeed(page,userText,false,2);
  await page.evaluate(note => (window as any).setAnswer(note ? '```note:Example?\nselected [Current source](src/current.ts)\n```' : 'selected [Current source](src/current.ts)'), noteFallback);
  await page.waitForTimeout(450);
  await dragQuote(page,'[data-message-anchor="answer-1"] [data-message-content]','selected');
  await page.evaluate(()=>(window as any).setPathVersion(1));
  await page.waitForTimeout(50);
  // Programmatic focus preserves the range; keyboard activation tests the
  // live callback without the mouse collapsing selection before React settles.
  await page.getByRole('button',{name:'Current source',exact:true}).focus();
  await page.keyboard.press('Enter');
  expect(await page.evaluate(()=>(window as any).openedPaths)).toEqual([{path:'src/current.ts',run:'selection-run',version:1}]);
});

for (const kind of ['math','math-rewrite','metadata']) test(`selected source upgrade retains all overlapping old blocks: ${kind}`,async({page})=>{
  await openFeed(page,userText,false,2);
  const math=kind.startsWith('math');
  const source = math ? '$$\nselected A\n\nExisting B' : '---\ntitle: selected';
  await page.evaluate(source=>(window as any).setAnswer(source),source+(kind==='math-rewrite'?'\n\nIndependent old':''));
  await page.waitForTimeout(450);
  await dragQuote(page,'[data-message-anchor="answer-1"] [data-message-content]','selected');
  await page.evaluate(source=>(window as any).setAnswer(source),source+(math?'\n$$':'\n---')+'\n\nIndependent NEW');
  await expect(page.getByText('Independent NEW',{exact:true})).toBeAttached();
  expect(await page.evaluate(()=>getSelection()?.toString())).toBe('selected');
  const body=page.locator('[data-message-anchor="answer-1"] [data-message-content]');
  expect((await body.innerText()).match(/selected/g)).toHaveLength(1);
  if(math) await expect(body).toContainText('Existing B');
  await page.evaluate(()=>{getSelection()!.removeAllRanges();document.dispatchEvent(new Event('selectionchange'));});
  await expect(body.locator(math?'[data-math-display="block"]':'.md-frontmatter')).toHaveCount(1);
});

test('moving selection to appended text does not stall the next independent block',async({page})=>{
  await openFeed(page,userText,false,2);
  await page.evaluate(()=>(window as any).setAnswer('First selected'));
  await page.waitForTimeout(450);
  await dragQuote(page,'[data-message-anchor="answer-1"] [data-message-content]','First');
  await page.evaluate(()=>(window as any).setAnswer('First selected\n\nSecond selected'));
  await expect(page.getByText('Second selected',{exact:true})).toBeAttached();
  // Replace the range directly (as keyboard selection can), without clicking
  // through First's action bubble or collapsing it before the replacement.
  await page.evaluate(()=>{
    const walker=document.createTreeWalker(document.querySelector('[data-message-anchor="answer-1"] [data-message-content]')!,NodeFilter.SHOW_TEXT);
    let node:Node|null; while((node=walker.nextNode())) {
      const index=node.textContent!.indexOf('Second');
      if(index<0)continue;
      getSelection()!.setBaseAndExtent(node,index,node,index+6);return;
    }
    throw new Error('Missing Second');
  });
  await page.evaluate(()=>(window as any).setAnswer('First selected\n\nSecond selected\n\nThird NEW'));
  await expect(page.getByText('Third NEW',{exact:true})).toBeAttached();
  expect(await page.evaluate(()=>getSelection()?.toString())).toBe('Second');
});

for(const filename of ['Example.md','Example?']) test(`selected note identity survives preceding prose updates: ${filename}`,async({page})=>{
  await openFeed(page,userText,false,2);
  await page.evaluate(filename=>(window as any).setAnswer('Intro\n\n```note:'+filename+'\nselected\n```'),filename);
  await page.waitForTimeout(450);
  await dragQuote(page,'[data-message-anchor="answer-1"] [data-message-content]','selected');
  await page.evaluate(filename=>(window as any).setAnswer('Intro updated\n\n```note:'+filename+'\nselected\n```'),filename);
  await expect(page.getByText('Intro updated',{exact:true})).toBeAttached();
  expect(await page.evaluate(()=>getSelection()?.toString())).toBe('selected');
});

for (const filename of ['New.md', 'Old.md']) test(`frontmatter upgrade does not reuse a retained product identity: ${filename}`, async ({page}) => {
  const errors: string[]=[];
  page.on('console', message => {if(message.type()==='error')errors.push(message.text());});
  await openFeed(page,userText,false,2);
  const source='---\ntitle: selected\n\n```note:Old.md\nOld preview\n```\n';
  await page.evaluate(source=>(window as any).setAnswer(source),source);
  await page.waitForTimeout(450);
  await dragQuote(page,'[data-message-anchor="answer-1"] [data-message-content]','selected');
  await page.evaluate(source=>(window as any).setAnswer(source),source+'---\n\n```note:'+filename+'\nNew preview\n```');
  await expect(page.getByText('New preview',{exact:true})).toBeAttached();
  await expect(page.getByText('Old preview',{exact:true})).toBeAttached();
  expect(await page.evaluate(()=>getSelection()?.toString())).toBe('selected');
  expect(errors.filter(text=>text.includes('same key'))).toEqual([]);
  await page.evaluate(()=>{getSelection()!.removeAllRanges();document.dispatchEvent(new Event('selectionchange'));});
  await expect(page.locator('[data-note-artifact]')).toHaveCount(1);
  await expect(page.getByText('New preview',{exact:true})).toBeAttached();
});

test('identical note text appended after frontmatter is a distinct source occurrence', async ({page}) => {
  const errors:string[]=[];
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
  await openFeed(page,userText,false,2);
  const card='```note:Same.md\nSame preview\n```';
  const source='---\ntitle: selected\n\n'+card+'\n';
  await page.evaluate(source=>(window as any).setAnswer(source),source);
  await page.waitForTimeout(450);
  await dragQuote(page,'[data-message-anchor="answer-1"] [data-message-content]','selected');
  await page.evaluate(source=>(window as any).setAnswer(source),source+'---\n\n'+card);
  await expect(page.locator('[data-note-artifact]')).toHaveCount(2);
  expect(await page.evaluate(()=>getSelection()?.toString())).toBe('selected');
  expect(errors.filter(text=>text.includes('same key'))).toEqual([]);
  await page.evaluate(()=>{getSelection()!.removeAllRanges();document.dispatchEvent(new Event('selectionchange'));});
  await expect(page.locator('[data-note-artifact]')).toHaveCount(1);
});

test('selected unchanged note keeps identity when a preceding same-name card is removed', async ({page}) => {
  await openFeed(page,userText,false,2);
  await page.evaluate(()=>(window as any).setAnswer('Intro\n\n```note:Same.md\nA\n```\n\n```note:Same.md\nB selected\n```'));
  await page.waitForTimeout(450);
  await dragQuote(page,'[data-message-anchor="answer-1"] [data-message-content]','selected');
  await page.evaluate(()=>(window as any).setAnswer('Intro updated\n\n```note:Same.md\nB selected\n```'));
  await expect(page.getByText('Intro updated',{exact:true})).toBeAttached();
  expect(await page.evaluate(()=>getSelection()?.toString())).toBe('selected');
  await expect(page.locator('[data-note-artifact]')).toHaveCount(1);
});

test('retained obsolete note cannot steal the current selected note identity', async ({page}) => {
  await openFeed(page,userText,false,2);
  const prefix='---\ntitle: selected\n\n```note:Same.md\nOld preview\n```\n';
  const complete=prefix+'---\n\n```note:Same.md\nNew preview\n```';
  await page.evaluate(source=>(window as any).setAnswer(source),prefix);
  await page.waitForTimeout(450);
  await dragQuote(page,'[data-message-anchor="answer-1"] [data-message-content]','selected');
  await page.evaluate(source=>(window as any).setAnswer(source),complete);
  await expect(page.getByText('New preview',{exact:true})).toBeAttached();
  await page.evaluate(source=>{
    const walker=document.createTreeWalker(document.querySelector('[data-message-anchor="answer-1"] [data-message-content]')!,NodeFilter.SHOW_TEXT);
    let node:Node|null; while((node=walker.nextNode())) {
      const start=node.textContent!.indexOf('New preview');
      if(start<0)continue;
      getSelection()!.setBaseAndExtent(node,start,node,start+3);
      (window as any).setAnswer(source.replace('title: selected','title: changed'));return;
    }
    throw new Error('Missing New preview');
  },complete);
  await expect(page.locator('[data-note-artifact]')).toHaveCount(1);
  expect(await page.evaluate(()=>getSelection()?.toString())).toBe('New');
});

test('selected note preview does not freeze the product action payload',async({page})=>{
  await openFeed(page,userText,false,2);
  await page.evaluate(()=>{
    (window as any).setAnswer('```note:Example.md\nselected\n```');
    window.addEventListener('yunbao:annotate-note',event=>{(window as any).annotatedNote=(event as CustomEvent).detail;});
  });
  await page.waitForTimeout(450);
  await dragQuote(page,'[data-note-artifact] .g2-note-artifact-preview','selected');
  await page.evaluate(()=>(window as any).setAnswer('```note:Example.md\nselected updated\n```'));
  await expect(page.locator('.g2-note-artifact-copy')).toContainText('16 字符');
  await page.getByRole('button',{name:'批注：对这份内容提修改建议',exact:true}).focus();
  await page.keyboard.press('Enter');
  expect(await page.evaluate(()=>(window as any).annotatedNote.quote)).toBe('selected updated');
});

test('legal long code uses pre while small code retains Shiki and exact copy', async ({page}) => {
  await openFeed(page);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {configurable:true,value:{writeText:async value=>{(window as any).codeCopied=value;}}}));
  for (const [prefix, closer] of [['  ```js','  ```'],['~~~js','~~~~~']]) {
    await page.evaluate(({prefix,closer}) => (window as any).setAnswer([prefix,'x'.repeat(30_000),closer].join('\n')), {prefix,closer});
    const code = page.locator('[data-code-renderer="pre"]');
    await expect(code).toHaveCount(1);
    await code.locator('.g2-markdown-code-action:not(.g2-markdown-code-action--toggle)').click();
    await expect.poll(() => page.evaluate(() => (window as any).codeCopied)).toBe('x'.repeat(30_000)+'\n');
  }
  await page.evaluate(() => (window as any).setAnswer('```js\nconst ok = true;\n```'));
  await expect(page.locator('[data-code-renderer="shiki"]')).toHaveCount(1);
});

test('native selection collapse dismisses the menu but not an active comment draft', async ({ page }) => {
  await page.clock.install();
  await openFeed(page);
  await dragQuote(page, '.u-text', quote);
  await expect(page.locator('.sab')).toBeVisible();
  await page.evaluate(() => window.getSelection()!.collapseToEnd());
  await expect(page.locator('.sab')).toHaveCount(0);
  await dragQuote(page, '.u-text', quote);
  await page.getByRole('menuitem', { name: '评论', exact: true }).click();
  await page.locator('.sab-input').fill('正在编辑，不能因选区折叠丢失');
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await page.clock.runFor(300);
  await expect(page.locator('.sab-input')).toHaveValue('正在编辑，不能因选区折叠丢失');
});

for (const returnToOrigin of [false, true]) {
  for (const result of ['resolve', 'reject'] as const) {
    for (const notesCompanion of [false, true]) {
      test(`late copy ${result} cannot notify ${returnToOrigin ? 'a new visit to A' : 'B'} in ${notesCompanion ? 'same-note companion' : 'main chat'}`, async ({ page }) => {
        await openFeed(page, userText, notesCompanion);
        await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
          writeText: () => new Promise((resolve, reject) => { (window as any).pendingCopy = { resolve, reject }; }),
        } }));
        await page.locator('.a-cpbtn').click();
        await expect.poll(() => page.evaluate(() => Boolean((window as any).pendingCopy))).toBe(true);
        await switchRun(page, 'other-run');
        if (returnToOrigin) await switchRun(page, 'selection-run');
        await page.evaluate(result => (window as any).pendingCopy[result](new Error('origin-copy-error')), result);
        await settleRendering(page);
        expect(await page.locator('.g2-chat-note-toast').count()).toBe(0);
      });
    }

    test(`late clear ${result} preserves ${returnToOrigin ? 'new A' : 'B'} comment draft`, async ({ page }) => {
      await openFeed(page);
      await page.getByRole('button', { name: '附加', exact: true }).click();
      await page.getByRole('menuitem', { name: /更多/ }).click();
      const clear = page.getByTestId('clear-conversation-menu-item');
      await clear.click();
      await expect(clear).toContainText('再次确认');
      await clear.click();
      await expect.poll(() => page.evaluate(() => Boolean((window as any).pendingClear))).toBe(true);
      await switchRun(page, 'other-run');
      if (returnToOrigin) await switchRun(page, 'selection-run');
      await dragQuote(page, '.u-text', quote);
      await page.getByRole('menuitem', { name: '评论', exact: true }).click();
      await page.locator('.sab-input').fill('当前访问的评论草稿');
      await page.evaluate(result => (window as any).pendingClear[result](new Error('origin-clear-error')), result);
      await settleRendering(page);
      await expect(page.locator('.sab-input')).toHaveValue('当前访问的评论草稿');
      await expect(page.locator('.g2-chat-note-toast')).toHaveCount(0);
      await expect(page.getByText('origin-clear-error', { exact: true })).toHaveCount(0);
    });
  }

  for (const multiple of [false, true]) {
    test(`late ${multiple ? 'multi' : 'single'} note save stays with ${returnToOrigin ? 'old A' : 'A, not B'}`, async ({ page }) => {
      await openFeed(page);
      let pending: Route | undefined;
      await page.route('**/api/workspace/notes/create', route => { pending = route; });
      await page.locator('.u-bub').click({ button: 'right', position: { x: 4, y: 4 } });
      if (multiple) {
        await page.getByRole('menuitem', { name: '多选（网页 / 笔记）', exact: true }).click();
        await page.locator('[data-message-selection-toolbar]').getByRole('button', { name: '存为笔记', exact: true }).click();
      } else {
        await page.getByRole('menuitem', { name: '存为笔记', exact: true }).click();
      }
      await expect.poll(() => Boolean(pending)).toBe(true);
      await switchRun(page, 'other-run');
      if (returnToOrigin) await switchRun(page, 'selection-run');
      await pending!.fulfill({ json: { path: 'origin-note.md', name: 'origin-note' } });
      await settleRendering(page);
      expect(await page.locator('.g2-chat-note-toast').count()).toBe(0);
    });
  }
}

test('replacing a notice cancels the old expiry and leaving clears current feedback', async ({ page }) => {
  await page.clock.install();
  await openFeed(page);
  const copy = page.locator('.a-cpbtn');
  await dragQuote(page, '.u-text', quote);
  await page.getByRole('menuitem', { name: '评论', exact: true }).click();
  await page.locator('.sab-input').fill('保存评论');
  await page.locator('.sab-actions button').last().click();
  await expect(page.locator('.g2-chat-note-toast')).toContainText('评论已保存');
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: () => Promise.reject(new Error('current-copy-error')),
  } }));
  await copy.click();
  await expect(page.locator('.g2-chat-note-toast')).toContainText('current-copy-error');
  await page.clock.runFor(1900);
  await expect(page.locator('.g2-chat-note-toast')).toContainText('current-copy-error');
  await switchRun(page, 'other-run');
  await expect(page.locator('.g2-chat-note-toast')).toHaveCount(0);
});

test('expanded long user messages keep exact quote offsets, comments and side chat after resize', async ({ page }, info) => {
  const longText = `${userText}\n${'补充材料，保持原文和所属会话。\n'.repeat(18)}最后一句`;
  const writes = await openFeed(page, longText);
  const text = page.locator('.u-text');
  await expect(page.getByRole('button', { name: '展开消息', exact: true })).toBeVisible();
  expect(await text.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
  await page.getByRole('button', { name: '展开消息', exact: true }).click();
  await expect(page.getByRole('button', { name: '收起消息', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 640, height: 900 });
  await dragQuote(page, '.u-text', quote);
  await page.getByRole('menuitem', { name: '评论', exact: true }).click();
  await page.locator('.sab-input').fill('长消息引用');
  await page.locator('.sab-actions button').last().click();
  await expect.poll(() => writes.length).toBe(1);
  expect(longText.slice(writes[0].range_start as number, writes[0].range_end as number)).toBe(quote);
  await dragQuote(page, '.u-text', quote);
  await page.getByRole('menuitem', { name: '在侧聊中提问', exact: true }).click();
  expect(await page.evaluate(() => (window as any).sideQuotes)).toEqual([quote]);
  await expect(text).toHaveText(longText);
  await page.screenshot({ path: info.outputPath('expanded-user-message.png') });
  await page.getByRole('button', { name: '收起消息', exact: true }).click();
  await expect(page.getByRole('button', { name: '展开消息', exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).setRun('other-run'));
  await expect(page.getByRole('button', { name: '展开消息', exact: true })).toBeVisible();
});

test('user message font preference survives the mobile breakpoint without a legacy minimum', async ({ page }) => {
  await openFeed(page);
  for (const [fontScale, pixels] of [['small', 12], ['medium', 14], ['large', 16], ['xlarge', 18]] as const) {
    await page.evaluate(async ({fontScale}) => {
      const {applyDocumentAppearance} = await import('/src/services/documentAppearance.ts');
      applyDocumentAppearance(document.documentElement, fontScale, 'macos', 'light');
    }, {fontScale});
    for (const width of [480, 640, 641, 1100]) {
      await page.setViewportSize({width, height: 900});
      const expected = `${pixels + (width <= 640 ? 2 : 0)}px`;
      await expect(page.locator('.u-text')).toHaveCSS('font-size', expected);
      await expect(page.locator('.u-text')).toHaveText(userText);
    }
  }
});

test('user message real selection saves its own comment and opens side chat without sending', async ({ page }, info) => {
  test.setTimeout(30_000);
  const writes = await openFeed(page);
  await dragQuote(page, '.u-text', quote);
  await expect(page.getByRole('menuitem', { name: '评论', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('user-selection.png') });
  await page.getByRole('menuitem', { name: '评论', exact: true }).click();
  await page.locator('.sab-input').fill('先核对这些字段');
  await page.locator('.sab-actions button').last().click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ source_type: 'message', run_id: 'selection-run', message_id: 'user-1',
    quote, comment: '先核对这些字段', anchor_kind: 'dom-text-v1' });
  const body = await page.locator('.u-bub').textContent();
  expect(body!.slice(writes[0].range_start as number, writes[0].range_end as number)).toBe(quote);
  await dragQuote(page, '.u-text', quote);
  await page.getByRole('menuitem', { name: '在侧聊中提问', exact: true }).click();
  expect(await page.evaluate(() => (window as any).sideQuotes)).toEqual([quote]);
  expect(await page.evaluate(() => (window as any).sends)).toEqual([]);
  await expect(page.locator('.u-text')).toHaveText(userText);
});

test('selection keeps assistant actions and closes user actions when switching sessions', async ({ page }) => {
  test.setTimeout(30_000);
  await openFeed(page);
  await dragQuote(page, '[data-message-role="assistant"] [data-message-content]', '助手回复仍可选择评论');
  await expect(page.getByRole('menuitem', { name: '评论', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await dragQuote(page, '.u-text', quote);
  await expect(page.getByRole('menuitem', { name: '评论', exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).setRun('other-run'));
  await expect(page.locator('.sab')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).sends)).toEqual([]);
});

test('user selection context menu and multi-select remain distinct; cross-message ranges cannot bind', async ({ page }) => {
  test.setTimeout(30_000);
  const writes = await openFeed(page);
  await dragQuote(page, '.u-text', quote);
  await page.keyboard.press('Escape');
  // Preserve the real drag-created range and request its keyboard-equivalent context menu.
  await page.locator('.u-text').dispatchEvent('contextmenu', { bubbles: true, cancelable: true });
  await expect(page.getByRole('menuitem', { name: '评论', exact: true })).toBeVisible();
  await expect(page.locator('.g2-chat-message-menu')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const start = document.querySelector('.u-text')!.firstChild!;
    const end = document.querySelector('[data-message-role="assistant"] [data-message-content] p')!.firstChild!;
    const range = document.createRange();
    range.setStart(start, 0); range.setEnd(end, 4);
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
    document.querySelector('.u-text')!.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  });
  await expect(page.locator('.sab')).toHaveCount(0);
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  // WebKit selects the word when right-clicking text; use the bubble padding for the row menu.
  await page.locator('.u-bub').click({ button: 'right', position: { x: 4, y: 4 } });
  await page.getByRole('menuitem', { name: '多选（网页 / 笔记）', exact: true }).click();
  await expect(page.locator('[data-message-selection-toolbar]')).toBeVisible();
  await page.locator('.u-text').click();
  await expect(page.locator('.sab')).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(await page.evaluate(() => (window as any).sends)).toEqual([]);
});

const noteProposal = (content: string, base = 'new', filename = 'Receipt.md') =>
  '````note:' + filename + '|base-sha256=' + base + '\n' + content + '\n````';

async function noteReceiptFixture(page: Page) {
  await openFeed(page);
  const calls: Record<string, unknown>[] = [];
  let pending: Route | undefined;
  let hold = false;
  let fail = false;
  await page.route('**/api/yunbao/notes/apply', async route => {
    calls.push(route.request().postDataJSON());
    if (hold) { pending = route; return; }
    if (fail) return route.fulfill({status:409,json:{detail:{message:'笔记版本已变化'}}});
    return route.fulfill({json:{path:route.request().postDataJSON().saveAsNew ? 'Receipt-copy.md' : 'Receipt.md', name:'Receipt'}});
  });
  return { calls, setHold: (value: boolean) => {hold=value;}, setFail:(value:boolean)=>{fail=value;},
    release: async () => {
      expect(pending).toBeTruthy();
      await pending!.fulfill(fail ? {status:409,json:{detail:{message:'笔记版本已变化'}}}
        : {json:{path:'Receipt.md',name:'Receipt'}});
    } };
}

for (const variant of ['middle', 'base', 'run', 'remount'] as const) test(`note apply receipt belongs to exact proposal: ${variant}`, async ({page}) => {
  const fixture = await noteReceiptFixture(page);
  const content = 'A'.repeat(100) + 'old' + 'Z'.repeat(100);
  const initial = noteProposal(content);
  await page.evaluate(text => (window as any).setAnswer(text), initial);
  await page.getByRole('button',{name:'应用',exact:true}).click();
  await expect(page.locator('.g2-note-artifact-status')).toContainText('Receipt.md');
  if (variant === 'run') await switchRun(page, 'second-run');
  else if (variant === 'remount') {
    await page.evaluate(() => (window as any).setAnswer('Plain answer'));
    await expect(page.locator('[data-note-artifact]')).toHaveCount(0);
    await page.evaluate(text => (window as any).setAnswer(text), initial);
  } else await page.evaluate(text => (window as any).setAnswer(text),
    variant === 'base' ? noteProposal(content,'a'.repeat(64)) : noteProposal(content.replace('old','new')));
  await expect(page.locator('.g2-note-artifact-status')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'应用',exact:true})).toBeEnabled();
  expect(fixture.calls).toHaveLength(1);
});

test('note copy receipt is not evidence of replacing the original target', async ({page}) => {
  const fixture = await noteReceiptFixture(page);
  await page.evaluate(text => (window as any).setAnswer(text), noteProposal('Copy content','a'.repeat(64)));
  await page.getByRole('button',{name:'另存为',exact:true}).click();
  await expect(page.locator('.g2-note-artifact-status')).toContainText('已另存副本「Receipt-copy.md」');
  await expect(page.getByRole('button',{name:'应用',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'应用',exact:true}).click();
  await expect(page.locator('.g2-note-artifact-status')).toContainText('已写入「Receipt.md」');
  expect(fixture.calls.map(item => item.saveAsNew)).toEqual([true,false]);
});

test('late note receipt cannot mark a changed proposal saved and failure remains retryable', async ({page}) => {
  const fixture = await noteReceiptFixture(page);
  fixture.setHold(true);
  await page.evaluate(text => (window as any).setAnswer(text), noteProposal('Original'));
  await page.getByRole('button',{name:'应用',exact:true}).click();
  await expect.poll(() => fixture.calls.length).toBe(1);
  await page.evaluate(text => (window as any).setAnswer(text), noteProposal('Changed'));
  await fixture.release(); fixture.setHold(false); fixture.setFail(true);
  await expect(page.locator('.g2-note-artifact-status')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'应用',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'应用',exact:true}).click();
  await expect(page.locator('.g2-note-artifact-error')).toBeVisible();
  fixture.setFail(false);
  await page.getByRole('button',{name:'应用',exact:true}).click();
  await expect(page.locator('.g2-note-artifact-status')).toContainText('已写入「Receipt.md」');
  expect(fixture.calls).toHaveLength(3);
  expect(fixture.calls[1].content).toContain('Changed');
});

test('inline note save reports failure and does not reuse a receipt for new content', async ({page}) => {
  const fixture = await noteReceiptFixture(page);
  const filename = 'A'.repeat(61);
  const content = 'A'.repeat(210);
  await page.evaluate(text => (window as any).setAnswer(text), noteProposal(content,'new',filename));
  fixture.setFail(true);
  await page.getByRole('button',{name:'存为笔记',exact:true}).click();
  await expect(page.getByRole('alert')).toBeVisible();
  fixture.setFail(false);
  await page.getByRole('button',{name:'存为笔记',exact:true}).click();
  await expect(page.locator('.g2-inline-note-saved')).toContainText('Receipt-copy.md');
  await page.evaluate(text => (window as any).setAnswer(text), noteProposal(content+'B','new',filename));
  await expect(page.locator('.g2-inline-note-saved')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'存为笔记',exact:true})).toBeEnabled();
  expect(fixture.calls).toHaveLength(2);
});

for (const inline of [false,true]) test(`late note failure belongs to its original proposal: inline=${inline}`, async ({page}) => {
  const fixture = await noteReceiptFixture(page);
  const filename = inline ? 'A'.repeat(61) : 'Receipt.md';
  const content = 'A'.repeat(210);
  fixture.setFail(true); fixture.setHold(true);
  await page.evaluate(text => (window as any).setAnswer(text), noteProposal(content,'new',filename));
  await page.getByRole('button',{name:inline?'存为笔记':'应用',exact:true}).click();
  await expect.poll(()=>fixture.calls.length).toBe(1);
  await page.evaluate(text => (window as any).setAnswer(text), noteProposal(content+'B','new',filename));
  await fixture.release();
  await expect(page.getByRole('button',{name:inline?'存为笔记':'应用',exact:true})).toBeEnabled();
  await expect(page.locator('.g2-note-artifact-error')).toHaveCount(0);
});

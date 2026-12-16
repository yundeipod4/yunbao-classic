import { test, expect } from '@playwright/test';

test('Edit detail calculates only on demand and releases the real worker on switch and close', async ({ page }) => {
  const origin = process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000';
  const entry = await (await page.request.get(`${origin}/src/main.tsx`)).text();
  const react = entry.match(/from "([^"]*\/react\.js[^\"]*)"/)![1];
  const dom = entry.match(/from "([^"]*\/react-dom_client\.js[^\"]*)"/)![1];
  await page.route('**/api/**', route => route.abort());
  await page.route('**/diff-detail-fixture', route => route.fulfill({ contentType: 'text/html', body: `
    <html data-color-scheme="light"><meta charset="utf-8"><body><main id="sample" style="height:650px;max-width:600px"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');
    const {default:React}=await import(${JSON.stringify(react)});
    const {createRoot}=(await import(${JSON.stringify(dom)})).default;
    const {ToolDiffPanel}=await import('/src/components/chat/ToolDiffPanel.tsx');
    const {projectToolDetails,toolDiffDetailId}=await import('/src/components/chat/toolDiffDetail.ts');
    const NativeWorker=window.Worker;window.workersCreated=0;window.workersActive=0;
    window.Worker=class extends NativeWorker{
      constructor(...args){super(...args);window.workersCreated++;window.workersActive++;this.closed=false}
      terminate(){if(!this.closed){this.closed=true;window.workersActive--}super.terminate()}
    };
    const before=Array.from({length:2000},(_,i)=>'line '+i).join('\\n');
    const step={id:'a',kind:'edit',tool:'Edit',title:'Edit',status:'completed',
      arguments:{path:'example.txt',old_string:before,new_string:before+'\\nnew'}};
    const target=projectToolDetails([{kind:'tool',turnId:'turn-worker',payload:step}]).toolDiffDetailById[toolDiffDetailId('turn-worker','tool','a')];
    window.projected=target;
    function Fixture(){const [current,setCurrent]=React.useState(null);window.setTarget=setCurrent;
      return React.createElement(React.Fragment,null,React.createElement('button',{onClick:()=>setCurrent(target)},'Open diff'),
        current&&React.createElement(ToolDiffPanel,{target:current,t:key=>key}));}
    createRoot(document.getElementById('sample')).render(React.createElement(React.StrictMode,null,React.createElement(Fixture)));
    </script></body></html>` }));
  await page.goto(`${origin}/diff-detail-fixture`);
  await expect(page.getByRole('button', {name:'Open diff'})).toBeVisible();
  expect(await page.evaluate(() => (window as any).workersCreated)).toBe(0);
  await page.getByRole('button', {name:'Open diff'}).click();
  await expect(page.locator('.dl-add .dl-text')).toHaveText(['line 1999', 'new']);
  expect(await page.evaluate(() => (window as any).workersActive)).toBe(0);
  await page.evaluate(() => {
    const w = window as any;
    w.setTarget({...w.projected,id:'b',input:{before:'old',after:'next'}});
  });
  await expect(page.locator('.dl-add .dl-text')).toHaveText('next');
  await page.screenshot({path:test.info().outputPath('diff.png')});
  await page.evaluate(() => {
    const w = window as any;
    w.setTarget({...w.projected,id:'oversize',input:{before:'a'.repeat(256 * 1024 + 1),after:'b'}});
  });
  await expect(page.getByText('Diff exceeds the calculation limit; original receipt remains available')).toBeVisible();
  expect(await page.evaluate(() => (window as any).workersActive)).toBe(0);
  await page.evaluate(() => (window as any).setTarget(null));
  await expect(page.locator('.tdp')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).workersActive)).toBe(0);
});

test('Composer reserves attachments before Enter or steering and ignores removed or discarded selections', async ({ page }) => {
  const origin = process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000';
  const entry = await (await page.request.get(`${origin}/src/main.tsx`)).text();
  const react = entry.match(/from "([^"]*\/react\.js[^"]*)"/)![1];
  const dom = entry.match(/from "([^"]*\/react-dom_client\.js[^"]*)"/)![1];
  const component = await (await page.request.get(`${origin}/src/components/ChatInputBar.tsx`)).text();
  const owner = component.match(/from "([^"]*\/composerDraft\.ts[^"]*)"/)![1];
  await page.route('**/api/**', route => route.abort());
  const imports: Array<{run_id: string; draft_workspace_path: string; name: string}> = [];
  await page.route('**/api/workspace/attachments/document', route => {
    imports.push(route.request().postDataJSON());
    return route.fulfill({ json: { path: '.clutch/attachments/documents/fixture/材料.pdf' } });
  });
  await page.route('**/composer-intake-fixture', route => route.fulfill({ contentType: 'text/html', body: `
    <meta charset="utf-8"><main id="sample"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    const {default:React}=await import(${JSON.stringify(react)});
    const {createRoot}=(await import(${JSON.stringify(dom)})).default;
    const {ChatInputBar}=await import('/src/components/ChatInputBar.tsx');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const owner=await import(${JSON.stringify(owner)});
    window.readDraft=owner.readComposerDraft;window.discardDraft=owner.discardComposerDraft;
    window.sends=[];window.reads={};
    window.FileReader=class { readAsDataURL(file){window.reads[file.name]=this;} };
    window.finish=(name,fail=false)=>{const r=window.reads[name];if(fail)r.onerror();else{r.result='data:image/png;base64,YQ==';r.onload();}};
    function Fixture(){
      const [runId,setRun]=React.useState('a');window.switchRun=setRun;
      return React.createElement(ChatInputBar,{currentRunId:runId,draftWorkspacePath:'/fixture/'+runId,permissionMode:'full',onPermissionModeChange:()=>{},
        isPlainLlmChat:true,isRunning:true,runtimeSteerAvailable:true,
        onSendMessage:(text,attachments,intent)=>{window.sends.push([text,attachments.map(item=>item.name),intent]);return true;}});
    }
    createRoot(document.getElementById('sample')).render(React.createElement(LanguageProvider,null,React.createElement(Fixture)));
    </script>` }));
  await page.goto(`${origin}/composer-intake-fixture`);
  const input = page.getByTestId('chat-input');
  await input.fill('compare');
  const pick = async (name: string) => page.locator('input[type=file]').setInputFiles({
    name, mimeType: 'image/png', buffer: Buffer.from(name),
  });
  await pick('one.png');
  await pick('two.png');
  await input.press('Enter');
  await input.press('Control+Enter');
  await expect(page.getByTestId('chat-send')).toBeDisabled();
  await expect(page.getByTestId('chat-steer')).toBeDisabled();
  await page.evaluate(() => (window as any).finish('two.png'));
  await expect(page.getByTestId('chat-send')).toBeDisabled();
  await page.evaluate(() => (window as any).finish('one.png'));
  await expect(page.locator('.g2-attachment-name')).toHaveText(['one.png','two.png']);
  await page.getByTestId('chat-steer').click();
  expect(await page.evaluate(() => (window as any).sends)).toEqual([['compare',['one.png','two.png'],'steer']]);
  await input.fill('send both');
  await pick('chosen.png');
  await input.evaluate(node => {
    const clipboard = new DataTransfer();
    clipboard.items.add(new File(['second'], 'pasted.png', { type: 'image/png' }));
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }));
  });
  await input.press('Enter');
  expect(await page.evaluate(() => (window as any).sends.length)).toBe(1);
  await page.evaluate(() => {
    const w = window as any;
    w.finish('pasted.png');
    w.finish('chosen.png');
  });
  await page.getByTestId('chat-send').click();
  expect(await page.evaluate(() => (window as any).sends[1])).toEqual(['send both',['chosen.png','pasted.png'],'submit']);
  await pick('remove.png');
  await page.getByRole('button', {name:'Remove remove.png'}).click();
  await page.evaluate(() => (window as any).finish('remove.png'));
  await expect(page.locator('.g2-attachment-name')).toHaveCount(0);
  await pick('late.png');
  await page.evaluate(() => (window as any).switchRun('b'));
  await input.fill('B draft');
  await page.evaluate(() => {
    const w = window as any;
    w.discardDraft('a');
    w.finish('late.png');
  });
  expect(await page.evaluate(() => [(window as any).readDraft('a').attachments,
    localStorage.getItem('yunbao.composer-draft.a'),(window as any).readDraft('b').attachments])).toEqual([[],null,[]]);
  await pick('bad.png');
  await page.evaluate(() => (window as any).finish('bad.png', true));
  await expect(page.getByRole('alert')).toContainText('bad.png');
  await expect(page.getByTestId('chat-send')).toBeDisabled();
  await page.getByRole('button', {name:'Remove bad.png'}).click();
  await page.getByTestId('chat-send').click();
  expect(await page.evaluate(() => (window as any).sends[2])).toEqual(['B draft',[],'submit']);
  await page.locator('input[type=file]').setInputFiles({
    name: '材料.pdf', mimeType: 'application/pdf', buffer: Buffer.from('browser fixture'),
  });
  await page.evaluate(() => (window as any).switchRun('c'));
  await page.evaluate(() => (window as any).finish('材料.pdf'));
  await expect.poll(() => imports).toEqual([expect.objectContaining({
    run_id: 'b', draft_workspace_path: '/fixture/b', name: '材料.pdf',
  })]);
  await page.evaluate(() => (window as any).switchRun('b'));
  await expect(page.locator('.g2-attachment-name')).toHaveText(['材料.pdf']);
  await expect(page.getByTestId('chat-send')).toBeEnabled();

});

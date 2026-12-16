import { readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { G2_LIVE_DIST_ROOT, G2_LIVE_DIST_MANIFEST } from '../../../apps/desktop/src/testSupport/g2LiveDistTestReference';
import { expect, test, type Page } from '@playwright/test';

const base = process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000';

async function localPreview(page: Page, theme = 'light') {
  await page.route('**/api/**', route => route.abort());
  await page.route('**/structured-preview', route => route.fulfill({contentType:'text/html',body:`
    <!doctype html><html data-color-scheme="${theme}"><meta charset="utf-8"><body><main id="sample" style="width:100%;height:400px"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {G2FilePreview}=await import('/src/components/G2FilePreview.tsx');
    Object.defineProperty(navigator,'clipboard',{value:{writeText:value=>{window.copiedText=value;return window.deferCopy?new Promise(resolve=>window.resolveCopy=resolve):Promise.resolve()}}});
    function Fixture(){const [file,setFile]=React.useState({name:'data.csv',content:'name,value\\nA,one'}),[run,setRun]=React.useState('run-a');
      window.setPreviewFile=setFile;window.setPreviewRun=setRun;
      return React.createElement(G2FilePreview,{file,workspaceRunId:run,onOpenExternal:()=>window.openedRun=run,
        onRefresh:()=>setFile(prev=>({...prev,refreshing:true})),onReveal:()=>window.revealedRun=run});}
    createRoot(document.getElementById('sample')).render(React.createElement(Fixture));
    </script></body></html>`}));
  await page.goto(`${base}/structured-preview`);
  await expect(page.getByRole('table')).toBeVisible();
}

test('structured preview keeps raw copy, source lines, refresh DOM and run-scoped feedback', async ({page}, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({width:380,height:520});
  await localPreview(page);
  const raw = 'name,detail\nA,"one, two\n<script>bad()</script>"';
  await page.evaluate(content => (window as any).setPreviewFile({name:'data.csv',content}),raw);
  await expect(page.getByRole('cell').last()).toHaveText('one, two\n<script>bad()</script>');
  const cell = await page.getByRole('cell').last().elementHandle();
  await page.getByRole('button',{name:'刷新',exact:true}).click();
  expect(await page.getByRole('cell').last().evaluate((el,old)=>el===old,cell)).toBe(true);
  await expect(page.locator('.g2-file-preview')).toHaveAttribute('aria-busy','true');
  await page.evaluate(content=>(window as any).setPreviewFile({name:'data.csv',content}),raw);
  await page.getByRole('button',{name:'更多操作',exact:true}).click();
  await page.getByRole('menuitem',{name:'复制',exact:true}).click();
  expect(await page.evaluate(()=>(window as any).copiedText)).toBe(raw);
  await page.getByRole('tab',{name:'源码',exact:true}).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.locator('[data-preview-line="3"]')).toContainText('<script>bad()</script>');

  const json='{"n":9007199254740993,"n":-0}';
  await page.evaluate(content=>(window as any).setPreviewFile({name:'data.json',content}),json);
  await expect(page.locator('[data-preview-line="4"]')).toBeVisible();
  await expect(page.locator('.g2-file-preview-body')).toContainText('9007199254740993');
  await page.getByRole('button',{name:'更多操作',exact:true}).click();
  await page.getByRole('menuitem',{name:'复制',exact:true}).click();
  expect(await page.evaluate(()=>(window as any).copiedText)).toBe(json);
  await page.evaluate(content=>(window as any).setPreviewFile({name:'data.json',content,line:1}),json);
  await expect(page.locator('.g2-file-preview-line')).toHaveCount(1);
  await expect(page.locator('.g2-file-preview-line')).toHaveClass(/is-target/);
  await page.evaluate(()=>(window as any).setPreviewFile({name:'data.json',content:'{bad'}));
  await expect(page.getByRole('alert')).toContainText('显示原文');
  await expect(page.locator('.g2-file-preview-body')).toContainText('{bad');
  await page.evaluate(()=>{(window as any).deferCopy=true});
  await page.getByRole('button',{name:'复制路径',exact:true}).click();
  await page.evaluate(()=>(window as any).setPreviewRun('run-b'));
  await page.evaluate(()=>(window as any).resolveCopy());
  await expect(page.getByRole('button',{name:'已复制',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'更多操作',exact:true}).click();
  await page.getByRole('menuitem',{name:'打开',exact:true}).click();
  expect(await page.evaluate(()=>(window as any).openedRun)).toBe('run-b');
  const large = Array.from({length:201},(_,i)=>`${i},${'long cell '.repeat(30)}`).join('\n');
  await page.evaluate(content=>(window as any).setPreviewFile({name:'data.csv',content}),large);
  await expect(page.getByRole('row')).toHaveCount(200);
  await expect(page.getByRole('status')).toContainText('前 200 条记录');
  const region=page.getByRole('region',{name:'CSV 表格预览'});
  await region.focus();
  await page.keyboard.press('PageDown');
  await expect.poll(()=>region.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:info.outputPath('bounded-csv-narrow.png')});
  expect(errors).toEqual([]);
});

for (const theme of ['light','dark']) test(`CSV cells match runnable ${G2_LIVE_DIST_MANIFEST.authority.referenceVersion} FilePreview: ${theme}`, async ({page,context},info) => {
  const root=G2_LIVE_DIST_ROOT;
  const script=G2_LIVE_DIST_MANIFEST.artifacts.script.path, stylesheet=G2_LIVE_DIST_MANIFEST.artifacts.stylesheet.path;
  const js=readFileSync(resolve(root!,script),'utf8');
  expect(js).toContain('kde=pt(ckt,[["__scopeId","data-v-31f9f972"]])');
  expect(js.match(/Tb\.mount\("#app"\);/gu)).toHaveLength(1);
  const reference=await context.newPage();
  await reference.addInitScript(theme=>localStorage.setItem('kimi-web.color-scheme',theme),theme);
  await reference.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!=='http://kimi-reference.test')return route.abort();
    const path=url.pathname.slice(1);
    if(!path)return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-color-scheme="${theme}"><meta charset="utf-8"><link rel="stylesheet" href="/${stylesheet}"><body><main id="sample" style="height:400px"></main><script type="module">
      import {preview,create,node,i18n} from '/${script}';
      create({setup(){return()=>node(preview,{file:{path:'data.csv',mime:'text/csv',encoding:'utf-8',content:'name,value\\nA,one',isBinary:false},closable:false})}}).use(i18n).mount('#sample');
      </script></body></html>`});
    if(path===script)return route.fulfill({contentType:'text/javascript',body:js.replace('Tb.mount("#app");','')+'\nexport {kde as preview,Jk as create,j as node,xm as i18n};'});
    if(!path.startsWith('assets/'))return route.abort();
    const mime:Record<string,string>={'.js':'text/javascript','.css':'text/css','.woff2':'font/woff2'};
    return route.fulfill({body:readFileSync(resolve(root!,path)),contentType:mime[extname(path)]??'application/octet-stream'});
  });
  await reference.goto('http://kimi-reference.test/');
  await expect(reference.locator('.fp-table')).toBeVisible();
  await localPreview(page,theme);
  const style=(p:Page,selector:string)=>p.locator(selector).first().evaluate(el=>{
    const css=getComputedStyle(el);
    return Object.fromEntries(['fontFamily','fontSize','lineHeight','fontWeight','padding','borderRight','borderBottom','backgroundColor','color','whiteSpace','minWidth'].map(key=>[key,css[key as any]]));
  });
  for(const width of [380,760]){
    await page.setViewportSize({width,height:520});await reference.setViewportSize({width,height:520});
    expect(await style(page,'.g2-file-preview-table td')).toEqual(await style(reference,'.fp-table td'));
    expect(await style(page,'.g2-file-preview-table th')).toEqual(await style(reference,'.fp-table th'));
    await page.screenshot({path:info.outputPath(`csv-${theme}-${width}.png`)});
  }
  await reference.close();
});

import { test, expect, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';

test.beforeEach(async ({ page }) => {
  if (process.env.G2_TEST_PRODUCTION_CSS !== '1') return;
  const root = resolve(process.cwd(), '../apps/desktop/dist');
  const index = readFileSync(resolve(root, 'index.html'), 'utf8');
  const css = index.match(/href="\.\/(assets\/index-[^"]+\.css)"/)![1];
  await page.route('**/src/index.css', route => route.fulfill({ contentType: 'text/javascript',
    body: `const style=document.createElement('style');style.textContent=${JSON.stringify(readFileSync(resolve(root, css), 'utf8'))};document.head.append(style);`,
  }));
});

async function nestedModelSettings(page: Page, custom = true, initialNested = false) {
  const origin = process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000';
  const models = ['A', 'B'].map(name => ({ id: 'custom-' + name, name, api_model: name,
    provider_id: 'custom', available: true, clutch_managed: !custom, is_custom: custom, model_kind: 'chat', endpoint: 'https://fixture.invalid' }));
  const config = { active_model_id: models[0].id, models, provider_catalog: {
    default_model_ids: { chat: models[0].id }, providers: [{ id: 'custom', model_kinds: ['chat'],
      default_model_ids: {}, credential_mode: 'required', custom_model_allowed: true, remote_catalog: null }],
  } };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/models/config') return route.fulfill({ json: config });
    if (path === '/api/preferences/language') return route.fulfill({ json: { active_language: 'zh' } });
    return route.abort();
  });
  const entry = await (await page.request.get(`${origin}/src/main.tsx`)).text();
  const react = entry.match(/from "([^"]*\/react\.js[^\"]*)"/)![1];
  const dom = entry.match(/from "([^"]*\/react-dom_client\.js[^\"]*)"/)![1];
  // Use the consumer's exact Vite module identity, including its HMR timestamp.
  const settingsSource = await (await page.request.get(`${origin}/src/components/SystemPreferencesModal.tsx`)).text();
  const dialogModule = settingsSource.match(/import \{ Dialog \} from "([^"]+)"/)![1];
  await page.route('**/nested-model-fixture', route => route.fulfill({ contentType: 'text/html', body: `
    <html data-color-scheme="light"><meta charset="utf-8"><body><main id="sample"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    localStorage.setItem('workspace_lang','zh');await import('/src/index.css');
    const {default:React}=await import(${JSON.stringify(react)});
    const {createRoot}=(await import(${JSON.stringify(dom)})).default;
    const {SystemPreferencesModal}=await import('/src/components/SystemPreferencesModal.tsx');
    const {Dialog}=await import(${JSON.stringify(dialogModule)});
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const {mapModelConfigToUi}=await import('/src/services/modelsApi.ts');
    function Fixture(){const [view,setView]=React.useState('models'),[models,setModels]=React.useState([]),[child,setChild]=React.useState(null);
      const [,setBindingModels]=React.useState([]);
      const [selectedModel,setSelectedModel]=React.useState('A'),[activeModelId,setActiveModelId]=React.useState('custom-A');
      window.setBlockedDialog=setChild;window.closeSettings=()=>setView(null);
      window.refreshModelItems=config=>setModels(mapModelConfigToUi(config).models);
      if(${initialNested})return view&&React.createElement(Dialog,{title:'外层',purpose:'outer',onClose:()=>setView(null)},
        React.createElement('button',null,'外层按钮'),child!==false&&React.createElement(Dialog,{
          title:'内层',purpose:'inner',onClose:()=>setChild(false)},React.createElement('button',null,'内层按钮')));
      return React.createElement(React.Fragment,null,React.createElement('button',{onClick:()=>setView('models')},'重新打开设置'),React.createElement(SystemPreferencesModal,{
        currentView:view,setView,selectedModel,setSelectedModel,activeModelId,setActiveModelId,
        configuredModels:models,setConfiguredModels:setModels,setConfiguredBindingModels:setBindingModels,themeId:'light',setThemeId:()=>{},userAvatar:'',setUserAvatar:()=>{},
        fontSize:'medium',setFontSize:()=>{},saveWorkingMascot:async()=>{}}),child&&React.createElement(Dialog,{
        title:'受保护操作',purpose:'protected',onClose:()=>setChild(null),...child},React.createElement('button',null,'first'),React.createElement('button',null,'last')));}
    createRoot(document.getElementById('sample')).render(React.createElement(React.StrictMode,null,React.createElement(LanguageProvider,null,React.createElement(Fixture))));
    </script></body></html>` }));
  await page.goto(`${origin}/nested-model-fixture`);
  if (initialNested) await expect(page.locator('[data-dialog-purpose="inner"]')).toBeVisible();
  else await expect(page.locator('.g2-model-row')).toHaveCount(2);
  return config;
}

test('nested settings dialogs expose only the top modal and restore focus one level at a time', async ({ page }) => {
  await nestedModelSettings(page);
  const settings = page.locator('[data-surface-owner="ui-dialog"]').first();
  await page.getByRole('button', { name: '添加模型', exact: true }).click();
  await page.getByRole('menuitem', { name: '新增文本模型', exact: true }).click();
  const editor = page.locator('[data-dialog-purpose="model-editor"]');
  await expect(settings).toHaveAttribute('aria-modal', 'false');
  await expect(settings).toHaveAttribute('inert', '');
  await expect(editor).toHaveAttribute('aria-modal', 'true');
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await expect(settings).toHaveAttribute('aria-modal', 'true');
  await expect(settings).not.toHaveAttribute('inert');
  await expect(page.getByRole('button', { name: '添加模型', exact: true })).toBeFocused();
});

test('initially nested dialogs keep child above parent and return focus after child disposal', async ({ page }) => {
  await nestedModelSettings(page, true, true);
  const outer = page.locator('[data-dialog-purpose="outer"]');
  const inner = page.locator('[data-dialog-purpose="inner"]');
  await expect(outer).toHaveAttribute('inert', '');
  await expect(inner).not.toHaveAttribute('inert');
  await expect(inner.getByRole('button', { name: '关闭' })).toBeFocused();
  expect(await inner.locator('..').evaluate(node => Number(getComputedStyle(node).zIndex)))
    .toBeGreaterThan(await outer.locator('..').evaluate(node => Number(getComputedStyle(node).zIndex)));
  await page.keyboard.press('Escape');
  await expect(inner).toHaveCount(0);
  await expect(outer).not.toHaveAttribute('inert');
  await expect(outer.getByRole('button', { name: '关闭' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('unmounting a lower dialog preserves the current modal and keyboard owner', async ({ page }) => {
  await nestedModelSettings(page);
  await page.evaluate(() => (window as unknown as { setBlockedDialog(value: object): void }).setBlockedDialog({}));
  const top = page.locator('[data-dialog-purpose="protected"]');
  await top.getByRole('button', { name: 'last', exact: true }).focus();
  await page.evaluate(() => (window as unknown as { closeSettings(): void }).closeSettings());
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(top).toHaveAttribute('aria-modal', 'true');
  await expect(top.getByRole('button', { name: 'last', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(top.getByRole('button', { name: '关闭', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: '重新打开设置' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(page.getByRole('dialog')).not.toHaveAttribute('inert');
});

test('IME Escape and Enter do not dismiss a dialog or select a candidate option', async ({ page }) => {
  await nestedModelSettings(page);
  await page.locator('.g2-model-row').first().getByRole('button', { name: '编辑模型' }).click();
  const editor = page.locator('[data-dialog-purpose="model-editor"]');
  const select = editor.locator('[role="combobox"]:not(:disabled)').first();
  await select.click();
  await select.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  await select.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 });
  await expect(page.getByRole('listbox')).toBeVisible();
  await expect(editor).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await select.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  await expect(editor).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
});

async function tooltipMenuFixture(page: Page) {
  const origin = process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000';
  const entry = await (await page.request.get(`${origin}/src/main.tsx`)).text();
  const react = entry.match(/from "([^"]*\/react\.js[^\"]*)"/)![1];
  const dom = entry.match(/from "([^"]*\/react-dom_client\.js[^\"]*)"/)![1];
  await page.route('**/ui-lifecycle-fixture', route => route.fulfill({ contentType: 'text/html', body: `
    <html data-color-scheme="light"><meta charset="utf-8"><body><main id="sample"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');
    const {default:React}=await import(${JSON.stringify(react)});
    const {createRoot}=(await import(${JSON.stringify(dom)})).default;
    const {G2Tooltip}=await import('/src/components/ui/G2Tooltip.tsx');
    const {G2Menu}=await import('/src/components/ui/G2Menu.tsx');
    const {G2Select}=await import('/src/components/ui/G2Select.tsx');
    const listeners=new Map();
    for(const method of ['addEventListener','removeEventListener']){
      const original=window[method].bind(window);
      window[method]=(type,fn,options)=>{
        if(type==='scroll'||type==='resize'){
          const entries=listeners.get(type)||new Set();listeners.set(type,entries);
          if(method==='addEventListener')entries.add(fn);else entries.delete(fn);
        }
        return original(type,fn,options);
      };
    }
    window.viewportListenerCount=()=>[...listeners.values()].reduce((n,set)=>n+set.size,0);
    const h=React.createElement;
    function Fixture(){
      const [menu,setMenu]=React.useState(false),[mounted,setMounted]=React.useState(true);
      window.setMenu=setMenu;window.setTipsMounted=setMounted;
      return h('section',{style:{padding:40,display:'grid',gap:20}},
        h('button',{id:'before'},'前一项'),
        mounted&&h(G2Tooltip,{content:'菜单外提示'},h('button',{id:'outside'},'外部按钮')),
        mounted&&h(G2Tooltip,{content:'第二提示'},h('button',{id:'second'},'第二按钮')),
        h('button',{id:'toggle',onClick:()=>setMenu(v=>!v)},'菜单'),
        h(G2Menu,{open:menu,style:menu?{}:{display:'none'},inert:!menu},
          h(G2Tooltip,{content:'菜单内提示'},h('button',{id:'inside'},'菜单内按钮'))),
        h(G2Select,{ariaLabel:'选择',value:'a',options:[{value:'a',label:'甲'},{value:'b',label:'乙'}],onChange:()=>{}}));
    }
    createRoot(document.getElementById('sample')).render(h(React.StrictMode,null,h(Fixture)));
    </script></body></html>` }));
  await page.goto(`${origin}/ui-lifecycle-fixture`);
  await expect(page.locator('#outside')).toBeVisible();
  await page.mouse.move(1, 1);
}

test('tooltip viewport listeners exist only while open and are released on unmount', async ({ page }) => {
  await tooltipMenuFixture(page);
  const count = () => page.evaluate(() => (window as unknown as { viewportListenerCount(): number }).viewportListenerCount());
  expect(await count()).toBe(0);
  await page.locator('#outside').hover();
  await expect(page.getByRole('tooltip')).toHaveText('菜单外提示');
  await expect.poll(count).toBe(2);
  await page.evaluate(() => (window as unknown as { setTipsMounted(value: boolean): void }).setTipsMounted(false));
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await expect.poll(count).toBe(0);
});

test('open menus suppress outside tooltip delays but preserve menu item tips and release on close', async ({ page }) => {
  await tooltipMenuFixture(page);
  await page.locator('#outside').hover();
  await page.evaluate(() => (window as unknown as { setMenu(value: boolean): void }).setMenu(true));
  await page.waitForTimeout(200);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.locator('#inside').hover();
  await expect(page.getByRole('tooltip')).toHaveText('菜单内提示');
  await page.locator('#outside').hover();
  await page.waitForTimeout(200);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { setMenu(value: boolean): void }).setMenu(false));
  await page.locator('#second').hover();
  await expect(page.getByRole('tooltip')).toHaveText('第二提示');
  await page.getByRole('combobox').click();
  await page.locator('#outside').hover();
  await page.waitForTimeout(200);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.locator('#second').hover();
  await expect(page.getByRole('tooltip')).toHaveText('第二提示');
});

test('tooltip uses keyboard-visible focus and does not resurrect after pointer activation', async ({ page }) => {
  await tooltipMenuFixture(page);
  await page.locator('#outside').click();
  await page.waitForTimeout(200);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.locator('#before').focus();
  // WebKit's button Tab order follows the host full-keyboard-access preference.
  // Establish keyboard modality without changing that system preference.
  await page.keyboard.press('ArrowRight');
  await page.locator('#outside').focus();
  await expect(page.locator('#outside')).toBeFocused();
  expect(await page.locator('#outside').evaluate(node => node.matches(':focus-visible'))).toBe(true);
  await expect(page.getByRole('tooltip')).toHaveText('菜单外提示');
  await page.locator('#second').focus();
  await expect(page.getByRole('tooltip')).toHaveText('第二提示');
});

test('custom model discovery rejects stale gateway results and preserves manual entry', async ({ page }, info) => {
  test.setTimeout(40_000);
  const browserErrors: string[] = [];
  page.on('pageerror', error => browserErrors.push(error.message));
  await nestedModelSettings(page);
  const pending: Route[] = [];
  const writes: unknown[] = [];
  await page.route('**/api/models/custom/probe', route => { pending.push(route); });
  await page.route('**/api/models/custom/chat', route => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ status: 400, json: { detail: { message: 'synthetic save blocked' } } });
  });
  await page.getByRole('button', { name: '添加模型', exact: true }).click();
  await page.getByRole('menuitem', { name: '新增文本模型', exact: true }).click();
  const editor = page.locator('[data-dialog-purpose="model-editor"]');
  const url = editor.getByPlaceholder('https://api.example.com/v1');
  const key = editor.getByPlaceholder('sk-••••••••');
  const fetchModels = editor.getByRole('button', { name: /^(获取模型|测试连接)$/ });
  await url.fill('https://old.invalid/v1');
  await key.fill('synthetic-old');
  await fetchModels.click();
  await expect.poll(() => pending.length).toBe(1);
  await url.fill('https://current.invalid/v1');
  await pending[0].fulfill({ json: { ok: true, models: ['old-model'], message: 'old receipt' } });
  await expect(editor.getByText('old receipt')).toHaveCount(0);
  await expect(editor.getByRole('button', { name: '+ old-model' })).toHaveCount(0);
  await expect(fetchModels).toBeEnabled();

  await fetchModels.click();
  await expect.poll(() => pending.length).toBe(2);
  await key.fill('synthetic-current');
  await fetchModels.click();
  await expect.poll(() => pending.length).toBe(3);
  await pending[1].fulfill({ json: { ok: true, models: ['old-key-model'], message: 'old key receipt' } });
  await expect(fetchModels).toBeDisabled(); // The old finally cannot end the new request.
  await expect(editor.getByText('old key receipt')).toHaveCount(0);
  await pending[2].fulfill({ json: { ok: false, models: ['not-selectable'], message: 'Model list access denied (HTTP 401)' } });
  await expect(editor.getByText('Model list access denied (HTTP 401)')).toBeVisible();
  await expect(editor.getByRole('button', { name: '+ not-selectable' })).toHaveCount(0);
  await expect(fetchModels).toHaveText('获取模型');
  await page.screenshot({ path: info.outputPath('custom-model-list.png') });
  await editor.getByPlaceholder('model-id', { exact: true }).fill('manual-model');
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ base_url: 'https://current.invalid/v1', api_key: 'synthetic-current', api_model: 'manual-model' });
  await expect(editor.getByText('synthetic save blocked')).toBeVisible();

  await fetchModels.click();
  await expect.poll(() => pending.length).toBe(4);
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await expect(editor).toHaveCount(0);
  await pending[3].fulfill({ json: { ok: true, models: ['closed-model'], message: 'closed receipt' } });
  await page.getByRole('button', { name: '添加模型', exact: true }).click();
  await page.getByRole('menuitem', { name: '新增文本模型', exact: true }).click();
  await expect(editor.getByText('closed receipt')).toHaveCount(0);
  await expect(url).toHaveValue('');
  await expect(key).toHaveValue('');
  expect(browserErrors).toEqual([]);
});

test('saved gateway discovery keeps credentials server-side and leaves explicit model settings untouched', async ({ page }) => {
  await nestedModelSettings(page);
  const pending: Route[] = [];
  const mutations: string[] = [];
  await page.route('**/api/models/custom/probe', route => { pending.push(route); });
  await page.route('**/api/models/custom/custom-*', route => {
    mutations.push(route.request().url()); return route.abort();
  });
  const open = (index: number) => page.locator('.g2-model-row').nth(index).getByRole('button', { name: '编辑模型' }).click();
  await open(0);
  const editor = page.locator('[data-dialog-purpose="model-editor"]');
  const model = editor.getByPlaceholder('chat-model-id');
  const budget = editor.getByPlaceholder('服务端默认（未声明输出上限）');
  await budget.fill('4096');
  const fetchModels = editor.getByRole('button', { name: '获取模型', exact: true });
  await fetchModels.click();
  await expect.poll(() => pending.length).toBe(1);
  expect(pending[0].request().postDataJSON()).toEqual({ model_id: 'custom-A' });
  await pending[0].fulfill({ json: { ok: true, models: ['remote-model'], message: '已获取模型列表；尚未测试对话。' } });
  await expect(editor.getByRole('status')).toContainText('尚未测试对话');
  await expect(model).toHaveValue('A');
  await expect(budget).toHaveValue('4096');
  await expect(editor.getByPlaceholder('sk-••••••••')).toHaveValue('');
  await editor.getByRole('combobox', { name: '可用模型', exact: true }).click();
  await page.getByRole('option', { name: 'remote-model', exact: true }).click();
  await expect(model).toHaveValue('remote-model');
  await expect(budget).toHaveValue('4096');
  expect(mutations).toEqual([]);

  await fetchModels.click();
  await expect.poll(() => pending.length).toBe(2);
  await editor.getByPlaceholder('https://api.example.com/v1').fill('https://new.invalid/v1');
  await pending[1].fulfill({ json: { ok: true, models: ['old-endpoint'], message: 'stale endpoint' } });
  await expect(editor.getByText('stale endpoint')).toHaveCount(0);
  await fetchModels.click();
  await expect.poll(() => pending.length).toBe(3);
  expect(pending[2].request().postDataJSON()).toEqual({ base_url: 'https://new.invalid/v1' });
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await open(1);
  await pending[2].fulfill({ json: { ok: true, models: ['other-model'], message: 'old visit' } });
  await expect(model).toHaveValue('B');
  await expect(editor.getByText('old visit')).toHaveCount(0);
  await fetchModels.click();
  await expect.poll(() => pending.length).toBe(4);
  expect(pending[3].request().postDataJSON()).toEqual({ model_id: 'custom-B' });
  await pending[3].fulfill({ json: { ok: false, models: [], message: '目录访问被拒绝 (401)' } });
  await expect(editor.getByRole('status')).toContainText('401');
  await expect(model).toHaveValue('B');
  await expect(editor.getByRole('button', { name: '保存', exact: true })).toBeEnabled();
  expect(mutations).toEqual([]);
});

test('model budget editor preserves an unknown default and an explicit output cap', async ({ page }) => {
  const config = await nestedModelSettings(page);
  const saved: unknown[] = [];
  await page.route('**/api/models/custom/custom-A', route => {
    const body = route.request().postDataJSON();
    saved.push(body.max_output_tokens);
    Object.assign(config.models[0], { max_output_tokens: body.max_output_tokens,
      default_max_output_tokens: null });
    return route.fulfill({ json: { config } });
  });
  const open = () => page.locator('.g2-model-row').first().getByRole('button', { name: '编辑模型' }).click();
  await open();
  const budget = page.getByPlaceholder('服务端默认（未声明输出上限）');
  await expect(budget).toHaveValue('');
  await budget.fill('2048');
  await page.locator('[data-dialog-purpose="model-editor"]').getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('[data-dialog-purpose="model-editor"]')).toHaveCount(0);
  await open();
  await expect(budget).toHaveValue('2048');
  await budget.fill('');
  await page.locator('[data-dialog-purpose="model-editor"]').getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('[data-dialog-purpose="model-editor"]')).toHaveCount(0);
  expect(saved).toEqual([2048, 0]);
});

test('stale model editor saves only edited fields after another entry restores automatic budget', async ({ page }) => {
  const config = await nestedModelSettings(page);
  const saved: unknown[] = [];
  Object.assign(config.models[0], { max_output_tokens: 8192, context_window: 1024000 });
  const refresh = () => page.evaluate(config => (window as any).refreshModelItems(config), config);
  await refresh();
  await page.locator('.g2-model-row').first().getByRole('button', { name: '编辑模型' }).click();
  const editor = page.locator('[data-dialog-purpose="model-editor"]');
  await expect(editor.getByPlaceholder('服务端默认（未声明输出上限）')).toHaveValue('8192');
  // A different caller changes the stored model while this editor keeps its draft.
  Object.assign(config.models[0], { max_output_tokens: 0, name: 'A latest', api_model: 'A-latest',
    endpoint: 'https://latest.invalid/v1', context_window: 512000, reasoning_effort: 'high' });
  await refresh();
  await page.route('**/api/models/custom/custom-A', route => {
    const body = route.request().postDataJSON();
    saved.push(body);
    Object.assign(config.models[0], body);
    return route.fulfill({ json: { config } });
  });
  await editor.getByPlaceholder('sk-••••••••').fill('synthetic-replacement-key');
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await expect(editor).toHaveCount(0);
  expect(saved).toEqual([{ api_key: 'synthetic-replacement-key' }]);
  expect(config.models[0]).toMatchObject({ max_output_tokens: 0, name: 'A latest', api_model: 'A-latest',
    endpoint: 'https://latest.invalid/v1', context_window: 512000, reasoning_effort: 'high' });
});

test('unchanged model editor closes without a write or connection probe', async ({ page }) => {
  await nestedModelSettings(page);
  const mutations: string[] = [];
  await page.route('**/api/**', route => {
    if (route.request().method() !== 'GET') mutations.push(route.request().url());
    return route.fallback();
  });
  await page.locator('.g2-model-row').first().getByRole('button', { name: '编辑模型' }).click();
  const editor = page.locator('[data-dialog-purpose="model-editor"]');
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await expect(editor).toHaveCount(0);
  expect(mutations).toEqual([]);
});

test('nested production settings gives Escape and Tab only to the top dialog', async ({ page }) => {
  await nestedModelSettings(page);
  const edit = page.locator('.g2-model-row').first().getByRole('button', { name: '编辑模型' });
  await edit.focus();
  await page.keyboard.press('Enter');
  const editor = page.locator('[data-dialog-purpose="model-editor"]');
  await expect(page.getByRole('dialog', { includeHidden: true })).toHaveCount(2);
  await editor.getByRole('button', { name: '保存', exact: true }).focus();
  await page.keyboard.press('Tab');
  expect(await editor.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Shift+Tab');
  expect(await editor.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await expect(page.locator('[data-dialog-purpose="system-preferences"]')).toBeVisible();
  await expect(edit).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('pointer-opened select consumes Escape without closing its nested editor', async ({ page }) => {
  test.setTimeout(30_000);
  await nestedModelSettings(page);
  await page.locator('.g2-model-row').first().getByRole('button', { name: '编辑模型' }).click();
  const editor = page.locator('[data-dialog-purpose="model-editor"]');
  const select = editor.locator('[role="combobox"]:not(:disabled)').first();
  await select.click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(page.getByRole('dialog', { includeHidden: true })).toHaveCount(2);
  await expect(select).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(1);
});

for (const target of ['A', 'B']) for (const failed of [false, true]) test(`late model save leaves the new editor visit intact: ${target}/${failed}`, async ({ page }) => {
  const config = await nestedModelSettings(page);
  let pending: Route | undefined;
  await page.route('**/api/models/custom/custom-A', route => { pending = route; });
  const open = (name: string) => page.locator('.g2-model-row').filter({ has: page.locator('.g2-model-row__name', { hasText: new RegExp('^' + name + '$') }) })
    .getByRole('button', { name: '编辑模型' }).click();
  await open('A');
  const editor = page.locator('[data-dialog-purpose="model-editor"]');
  await editor.getByPlaceholder('服务端默认（未声明输出上限）').fill('4096');
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await expect.poll(() => !!pending).toBe(true);
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await open(target);
  await editor.getByPlaceholder('chat-model-id').fill('new-visit-draft');
  const response = page.waitForResponse('**/api/models/custom/custom-A');
  await pending!.fulfill(failed ? { status: 500, json: { detail: { message: 'OLD SAVE FAILED' } } } : { json: { config } });
  await (await response).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(editor.getByPlaceholder('chat-model-id')).toHaveValue('new-visit-draft');
  await expect(editor.getByRole('button', { name: '保存', exact: true })).toBeEnabled();
  await expect(page.getByText('OLD SAVE FAILED')).toHaveCount(0);
});

test('late model save cannot release the next visits in-flight save', async ({ page }) => {
  const config = await nestedModelSettings(page), pending: Route[] = [];
  await page.route('**/api/models/custom/*', route => { pending.push(route); });
  const editor = page.locator('[data-dialog-purpose="model-editor"]');
  await page.locator('.g2-model-row').first().getByRole('button', { name: '编辑模型' }).click();
  await editor.getByPlaceholder('服务端默认（未声明输出上限）').fill('4096');
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await expect.poll(() => pending.length).toBe(1);
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await page.locator('.g2-model-row').last().getByRole('button', { name: '编辑模型' }).click();
  await editor.getByPlaceholder('服务端默认（未声明输出上限）').fill('4096');
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await expect.poll(() => pending.length).toBe(2);
  await pending[0].fulfill({ json: { config } });
  await expect(editor).toBeVisible();
  await expect(editor.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  await pending[1].fulfill({ json: { config } });
  await expect(editor).toHaveCount(0);
});

test('late credential read cannot overwrite a reopened provider draft', async ({ page }) => {
  await nestedModelSettings(page, false);
  const pending: Route[] = [];
  await page.route('**/api/models/credentials/custom', route => { pending.push(route); });
  const open = () => page.locator('.g2-model-row').first().getByRole('button', { name: '编辑模型' }).click();
  const editor = page.locator('[data-dialog-purpose="model-editor"]');
  await open();
  await expect.poll(() => pending.length).toBe(1);
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await open();
  await expect.poll(() => pending.length).toBe(2);
  await pending[1].fulfill({ json: { configured: false } });
  const key = editor.getByPlaceholder('sk-••••••••');
  await key.fill('synthetic-new-draft');
  const response = page.waitForResponse('**/api/models/credentials/custom');
  await pending[0].fulfill({ json: { configured: true, api_key: 'synthetic-old-key' } });
  await (await response).finished();
  await expect(key).toHaveValue('synthetic-new-draft');
  await expect(key).toBeEnabled();
});

for (const failed of [false, true]) test(`late model snapshot cannot undo a newer save or error: ${failed}`, async ({ page }) => {
  const config = await nestedModelSettings(page), pending: Route[] = [];
  const staleConfig = structuredClone(config);
  await page.route('**/api/models/custom/*', route => { pending.push(route); });
  const editor = page.locator('[data-dialog-purpose="model-editor"]');
  await page.locator('.g2-model-row').first().getByRole('button', { name: '编辑模型' }).click();
  await editor.getByPlaceholder('服务端默认（未声明输出上限）').fill('4096');
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await expect.poll(() => pending.length).toBe(1);
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await page.locator('.g2-model-row').last().getByRole('button', { name: '编辑模型' }).click();
  await editor.getByPlaceholder('服务端默认（未声明输出上限）').fill('4096');
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await expect.poll(() => pending.length).toBe(2);
  config.models[1].name = 'B updated';
  await pending[1].fulfill(failed ? { status: 500, json: { detail: { message: 'NEW SAVE FAILED' } } } : { json: { config } });
  if (failed) await expect(editor.getByText('NEW SAVE FAILED')).toBeVisible();
  else await expect(editor).toHaveCount(0);
  const response = page.waitForResponse('**/api/models/custom/custom-A');
  await pending[0].fulfill({ json: { config: staleConfig } });
  await (await response).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if (failed) await expect(editor.getByText('NEW SAVE FAILED')).toBeVisible();
  else await expect(page.locator('.g2-model-row__name', { hasText: 'B updated' })).toBeVisible();
});

for (const phase of ['read', 'save']) test(`unmounted model editor cannot publish a late ${phase}`, async ({ page }) => {
  const config = await nestedModelSettings(page), stale = structuredClone(config), pending: Route[] = [];
  let oldRead: Route | undefined, holdRead = phase === 'read', reads = 0;
  await page.route('**/api/models/config', route => {
    reads++;
    if (holdRead) { holdRead = false; oldRead = route; return; }
    return route.fulfill({ json: config });
  });
  await page.route('**/api/models/custom/*', route => { pending.push(route); });
  const editor = page.locator('[data-dialog-purpose="model-editor"]');
  const open = () => page.locator('.g2-model-row').first().getByRole('button', { name: '编辑模型' }).click();
  await open();
  await editor.getByPlaceholder('服务端默认（未声明输出上限）').fill('4096');
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await expect.poll(() => pending.length).toBe(1);
  if (phase === 'read') {
    await pending[0].fulfill({ json: { config: stale } });
    await expect.poll(() => !!oldRead).toBe(true);
  }
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: '重新打开设置' }).click();
  await open();
  await editor.getByPlaceholder('服务端默认（未声明输出上限）').fill('8192');
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await expect.poll(() => pending.length).toBe(2);
  config.models[0].name = 'A latest';
  await pending[1].fulfill({ json: { config } });
  await expect(editor).toHaveCount(0);
  await expect(page.locator('.g2-model-row__name', { hasText: 'A latest' })).toBeVisible();
  const readsBefore = reads;
  const response = page.waitForResponse(phase === 'read' ? '**/api/models/config' : '**/api/models/custom/custom-A');
  await (phase === 'read' ? oldRead! : pending[0]).fulfill({ json: phase === 'read' ? stale : { config: stale } });
  await (await response).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(reads).toBe(readsBefore);
  await expect(page.locator('.g2-model-row__name', { hasText: 'A latest' })).toBeVisible();
});

test('successful key save still exposes a failed configuration readback', async ({ page }) => {
  const config = await nestedModelSettings(page, false);
  await page.route('**/api/models/credentials/custom', route => route.fulfill({ json: { configured: false } }));
  await page.route('**/api/models/config', route => route.request().method() === 'POST'
    ? route.fulfill({ json: config }) : route.fulfill({ status: 500, json: {} }));
  await page.locator('.g2-model-row').first().getByRole('button', { name: '编辑模型' }).click();
  const editor = page.locator('[data-dialog-purpose="model-editor"]');
  await editor.getByPlaceholder('sk-••••••••').fill('synthetic-key');
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.locator('.g2-models-error-banner')).toBeVisible();
  await expect(page.locator('.g2-models-error-banner')).not.toHaveText('');
});

for (const policy of [{ closeDisabled: true }, { closeOnEsc: false }]) test(`nested protected dialog owns keyboard: ${JSON.stringify(policy)}`, async ({ page }) => {
  await nestedModelSettings(page);
  await page.evaluate(policy => (window as any).setBlockedDialog(policy), policy);
  const child = page.locator('[data-dialog-purpose="protected"]');
  await expect(child).toBeVisible();
  await expect(page.locator('[data-dialog-purpose="system-preferences"]')).toHaveAttribute('inert', '');
  await expect.poll(() => child.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { includeHidden: true })).toHaveCount(2);
  await child.getByRole('button', { name: 'last', exact: true }).focus();
  await page.keyboard.press('Tab');
  expect(await child.evaluate(node => node.contains(document.activeElement))).toBe(true);
});

for (const surface of ['settings', 'onboarding'] as const) test(`model connection probe preserves limited evidence in ${surface}`, async ({ page }, info) => {
  test.setTimeout(30_000);
  const origin = process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000';
  const model = { id: 'probe-model', name: 'Gateway probe', api_model: 'gateway-alias', provider_id: 'custom',
    available: true, is_custom: true, model_kind: 'chat', endpoint: 'https://fixture.invalid' };
  const config = { active_model_id: model.id, models: [model], provider_catalog: {
    default_model_ids: { chat: model.id }, providers: [{ id: 'custom', model_kinds: ['chat'],
      default_model_ids: { chat: model.id }, credential_mode: 'required', custom_model_allowed: true, remote_catalog: null }],
  } };
  const partial = 'Connection verified — the 16-token probe reached its output limit; a complete response is not verified.';
  let receipt = { ok: true, model_id: model.id, response_complete: false, message: partial };
  let calls = 0;
  await page.addInitScript(() => localStorage.setItem('workspace_lang', 'zh'));
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/preferences/language') return route.fulfill({ json: { active_language: 'zh' } });
    if (path === '/api/models/config') return route.fulfill({ json: config });
    if (path === '/api/models/test') {
      expect(route.request().postDataJSON()).toEqual({ model_id: model.id });
      calls += 1;
      return route.fulfill({ json: receipt });
    }
    return route.abort();
  });
  const entry = await (await page.request.get(`${origin}/src/main.tsx`)).text();
  const reactUrl = entry.match(/from "([^"]*\/react\.js[^\"]*)"/)?.[1];
  const domUrl = entry.match(/from "([^"]*\/react-dom_client\.js[^\"]*)"/)?.[1];
  expect(reactUrl).toBeTruthy(); expect(domUrl).toBeTruthy();
  await page.route('**/model-probe-fixture', route => route.fulfill({ contentType: 'text/html', body: `
    <html data-color-scheme="light"><meta charset="utf-8"><body><main id="sample"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {default:React}=await import(${JSON.stringify(reactUrl)});
    const {createRoot}=(await import(${JSON.stringify(domUrl)})).default;
    const {ModelsManager}=await import('/src/components/ModelsManager.tsx');
    const {ModelsStep}=await import('/src/components/onboarding/steps/ModelsStep.tsx');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const {mapModelConfigToUi}=await import('/src/services/modelsApi.ts');
    function Fixture(){const [models,setModels]=React.useState(mapModelConfigToUi(${JSON.stringify(config)}).models);
      const [ready,setReady]=React.useState(false);
      const [,setActiveModelId]=React.useState('probe-model'),[,setSelectedModel]=React.useState('Gateway probe');
      const [,setConfiguredBindingModels]=React.useState([]);
      return ${surface === 'settings' ? `React.createElement(ModelsManager,{activeModelId:'probe-model',setActiveModelId,
        selectedModel:'Gateway probe',setSelectedModel,configuredModels:models,setConfiguredModels:setModels,setConfiguredBindingModels})`
      : `React.createElement(ModelsStep,{modelReady:ready,onModelReady:setReady,onSkip:()=>{}})`};}
    createRoot(document.getElementById('sample')).render(React.createElement(LanguageProvider,null,React.createElement(Fixture)));
    </script></body></html>` }));
  await page.goto(`${origin}/model-probe-fixture`);
  if (surface === 'onboarding') await page.getByTestId('onboarding-model-api-key').fill('synthetic-test-only');
  const probe = () => surface === 'settings'
    ? page.getByRole('button', { name: /^(测试连接|重新测试)$/ })
    : page.getByTestId('onboarding-model-test');
  await probe().click();
  await expect(page.getByText('连接已验证；本次 16-token 探测已达输出上限，完整回复尚未验证。').first()).toBeVisible();
  if (surface === 'settings') {
    await expect(page.getByText('连接已验证', { exact: true })).toBeVisible();
    await expect(page.getByText('就绪', { exact: true })).toHaveCount(0);
    await page.reload();
    await expect(page.getByText('连接已验证', { exact: true })).toBeVisible();
  } else await expect(page.locator('[data-toast-variant="info"]')).toBeVisible();
  expect(calls).toBe(1);
  await page.screenshot({ path: info.outputPath(`probe-${surface}.png`) });
  receipt = { ...receipt, response_complete: true, message: 'Connection OK — this model is ready to use.' };
  await probe().click();
  await expect(surface === 'settings' ? page.getByText('就绪', { exact: true }) : page.locator('[data-toast-variant="success"]')).toBeVisible();
  receipt = { ...receipt, ok: false, message: '实际鉴权失败' };
  await probe().click();
  await expect(page.getByText('实际鉴权失败').first()).toBeVisible();
  await expect(surface === 'settings' ? page.getByText('连接失败', { exact: true }) : page.getByRole('alert')).toBeVisible();
  expect(calls).toBe(3);
});

async function reviewFeed(page: Page) {
  const origin = process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000';
  const transformed = await (await page.request.get(`${origin}/src/components/chat/PromptText.tsx`)).text();
  const deps = transformed.match(/from "([^"]+\/deps\/)react\.js/)?.[1];
  expect(deps).toBeTruthy();
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/preferences/language')) return route.fulfill({ json: { active_language: 'zh' } });
    if (path.endsWith('/annotations/settings')) return route.fulfill({ json: { retention_days: 3 } });
    if (path.endsWith('/annotations') && route.request().method() === 'GET') return route.fulfill({ json: { annotations: [] } });
    return route.abort();
  });
  await page.route('**/review-feed', route => route.fulfill({ contentType: 'text/html', body: `
    <html lang="zh" data-color-scheme="light"><head><meta charset="utf-8"></head><body style="margin:0"><main id="sample"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    const {default:React}=await import('${deps}react.js');const {createRoot}=(await import('${deps}react-dom_client.js')).default;
    const {Header}=await import('/src/components/Header.tsx');const {ChatFeed}=await import('/src/components/ChatFeed.tsx');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const {projectChatFeedState}=await import('/src/components/chatFeedProjection.ts');
    const {canonicalSnapshotForMessages}=await import('/src/testSupport/canonicalProjectionFixtures.ts');await import('/src/index.css');
    const noop=()=>{};
    function Fixture(){const [run,setRun]=React.useState('review-A');window.switchReviewRun=setRun;
      const snapshot=canonicalSnapshotForMessages([{id:'u',agent:'User',text:'检查交互边界'},
        {id:'answer-1',agent:'云宝助手',text:'保留这段原文，核对评论失败后草稿是否还在。'}],'idle',{run_id:run});
      const sessionActions={sessionId:run,archived:false,pinned:false,onCopyAll:noop,onCopyFinalSummary:noop,
        onTogglePin:noop,onRename:noop,onFork:noop,onExport:noop,onArchive:noop,onRestore:noop};
      return React.createElement(React.Fragment,null,
        React.createElement(Header,{currentFlow:run,workspaceName:'隔离夹具',sessionActions,panelOpen:false,onOpenPanel:noop}),
        React.createElement('div',{style:{height:'calc(100vh - 48px)',display:'flex'}},React.createElement(ChatFeed,{
          projection:projectChatFeedState(snapshot),sessionRunId:run,workspaceAuthorized:true,
          onSendMessage:()=>{throw new Error('fixture must not send')},onPermissionModeChange:noop,onDismissSlashNotice:noop})));}
    createRoot(document.getElementById('sample')).render(React.createElement(LanguageProvider,null,React.createElement(Fixture)));
    </script></body></html>` }));
  await page.goto(`${origin}/review-feed`);
  await expect(page.locator('[data-message-anchor="answer-1"]')).toBeVisible();
}

async function selectReviewComment(page: Page, draft: string) {
  const paragraph = page.locator('[data-message-anchor="answer-1"] [data-message-content] p').first();
  await paragraph.evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element);
    const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range);
  });
  const box = (await paragraph.boundingBox())!;
  await paragraph.dispatchEvent('pointerup', { clientX: box.x + 60, clientY: box.y + 10 });
  await page.getByRole('menuitem', { name: '评论', exact: true }).click();
  await page.locator('.sab-input').fill(draft);
}

test('2.1.1 menu Escape closes only its own surface, then restores conversation shortcuts', async ({ page }) => {
  await reviewFeed(page);
  const trigger = page.getByTestId('header-overflow-trigger');
  await trigger.focus(); await trigger.press('Enter');
  await expect(page.locator('[data-header-menu]')).toBeVisible();
  // Pointer-open and reverse-Tab may leave focus on the trigger, outside role=menu.
  await trigger.focus();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.keyboard.press('Escape');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.locator('[data-header-menu]')).toHaveCount(0);
  // Do not retry this absence: the erroneous edit arm expires after 10 seconds.
  expect(await page.locator('.u-edit-armed').count()).toBe(0);
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.u-edit-armed')).toHaveCount(1);
});

test('2.1.1 selected comment preserves a failed draft and closes only after retry succeeds', async ({ page }) => {
  await reviewFeed(page);
  let fail = true;
  await page.route('**/api/yunbao/annotations', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    if (fail) return route.fulfill({ status: 500, json: { detail: '隔离测试：保存失败' } });
    return route.fulfill({ json: { annotation: { ...route.request().postDataJSON(), id: 'saved', workspace: '/fixture', status: 'open', created_at: new Date().toISOString(), updated_at: new Date().toISOString() } } });
  });
  await selectReviewComment(page, '保存失败后仍保留的草稿');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('隔离测试：保存失败', { exact: true })).toBeVisible();
  await expect(page.locator('.sab-input')).toHaveValue('保存失败后仍保留的草稿');
  fail = false;
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.sab-input')).toHaveCount(0);
  await expect(page.getByText('评论已保存', { exact: true })).toBeVisible();
});

for (const returnToOriginal of [false, true]) test(`2.1.1 comment save completion cannot close or unlock ${returnToOriginal ? 'a revisited' : 'another'} session draft`, async ({ page }) => {
  await reviewFeed(page);
  const pending: Route[] = [];
  await page.route('**/api/yunbao/annotations', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    pending.push(route);
  });
  const reply = (route: Route) => route.fulfill({ json: { annotation: {
    ...route.request().postDataJSON(), id: `saved-${route.request().postDataJSON().run_id}`,
    workspace: '/fixture', status: 'open', created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  } } });
  await selectReviewComment(page, 'A 会话草稿');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect.poll(() => pending.length).toBe(1);
  await page.evaluate(() => (window as any).switchReviewRun('review-B'));
  await expect(page.locator('.sab-input')).toHaveCount(0);
  if (returnToOriginal) {
    await page.evaluate(() => (window as any).switchReviewRun('review-A'));
    await expect(page.getByTestId('header-overflow-trigger')).toBeVisible();
  }
  await selectReviewComment(page, 'B 会话草稿');
  const save = page.getByRole('button', { name: '保存', exact: true });
  await expect(save).toBeEnabled();
  await save.click();
  await expect.poll(() => pending.length).toBe(2);
  const oldResponse = page.waitForResponse(response => response.request().postData()?.includes('review-A') ?? false);
  await reply(pending[0]); await (await oldResponse).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.locator('.sab-input')).toHaveValue('B 会话草稿');
  await expect(save).toBeDisabled();
  await reply(pending[1]);
  await expect(page.locator('.sab-input')).toHaveCount(0);
});

test('DeepSeek effort projection keeps Dock and Settings on the same three levels', async ({ page }, info) => {
  test.setTimeout(30_000);
  const model = {
    id: 'custom-deepseek', name: 'deepseek-v4-pro-0813', api_model: 'deepseek-v4-pro-0813',
    provider_id: 'custom', available: true, is_custom: true, model_kind: 'chat',
    endpoint: 'https://fixture.invalid', reasoning: '', reasoning_effort: '',
    reasoning_toggle_supported: true, reasoning_efforts_supported: ['low', 'high', 'max'],
    reasoning_default_effort: 'high', default_max_output_tokens: 4096,
    request_transport: 'chat_completions', reasoning_capabilities: {},
    automatic_reasoning: { toggle_supported: true, efforts_supported: ['low', 'high', 'max'], default_effort: 'high' },
  };
  const config = { active_model_id: model.id, models: [model], provider_catalog: {
    default_model_ids: { chat: model.id }, providers: [{
      id: 'custom', model_kinds: ['chat'], default_model_ids: {}, credential_mode: 'required',
      custom_model_allowed: true, remote_catalog: null,
    }],
  } };
  const writes: any[] = [];
  let rejectSave = false;
  await page.route('**/api/**', route => route.abort());
  await page.route('**/api/models/config', route => route.fulfill({ json: config }));
  await page.route('**/api/models/custom/custom-deepseek', async route => {
    const input = route.request().postDataJSON();
    writes.push(input);
    if (rejectSave) return route.fulfill({ status: 400, json: { detail: { message: '网关档位配置被拒绝' } } });
    Object.assign(model, input);
    if (input.reasoning_capabilities?.efforts_supported) {
      model.reasoning_efforts_supported = input.reasoning_capabilities.efforts_supported;
      model.reasoning_toggle_supported = input.reasoning_capabilities.toggle_supported;
      model.reasoning_default_effort = '';
    }
    await route.fulfill({ json: { config } });
  });
  await page.route('**/deepseek-effort-fixture', route => route.fulfill({ contentType: 'text/html', body: `
    <html><meta charset="utf-8"><body><main id="sample"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {ComposerRuntimeControls}=await import('/src/components/chat/ComposerRuntimeControls.tsx');
    const {ModelsManager}=await import('/src/components/ModelsManager.tsx');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const {mapModelConfigToUi,modelReasoningEffortOptions,fetchModelsConfig,updateCustomModel}=await import('/src/services/modelsApi.ts');
    function Fixture(){const [models,setModels]=React.useState([]),[settings,setSettings]=React.useState(false),[error,setError]=React.useState('');
      const [,setActiveModelId]=React.useState(''),[,setSelectedModel]=React.useState('');
      const [,setConfiguredBindingModels]=React.useState([]);
      const sync=async()=>setModels(mapModelConfigToUi(await fetchModelsConfig()).models);
      React.useEffect(()=>{void sync()},[]);
      if(!models.length)return null;const model=models[0];
      const off=model.reasoningToggleSupported===true&&model.reasoning==='disabled';
      const efforts=modelReasoningEffortOptions(model.reasoningEffortsSupported,model.reasoningDefaultEffort,off);
      return React.createElement(React.Fragment,null,React.createElement('button',{onClick:()=>setSettings(!settings)},'切换设置'),
        React.createElement('output',null,error),settings?React.createElement(ModelsManager,{
          activeModelId:model.id,setActiveModelId,selectedModel:model.name,setSelectedModel,configuredModels:models,setConfiguredModels:setModels,setConfiguredBindingModels,
        }):React.createElement('div',{style:{position:'fixed',right:20,bottom:20}},React.createElement(ComposerRuntimeControls,{contract:{
          modelId:model.id,modelLabel:model.name,models:[{id:model.id,label:model.name,provider:'CUSTOM'}],modelSelectable:true,
          effortId:model.reasoningEffort,effortLabel:off?'思考已关闭':'思考',efforts,effortSelectable:true,
          agents:[],workflows:[],onSelectModel:()=>{},onSelectAgent:()=>{},onSelectWorkflow:()=>{},onClearWorkflow:()=>{},
          onManageModels:()=>setSettings(true),onManageAgents:()=>{},onManageWorkflows:()=>{},
          onSelectEffort:async value=>{try{await updateCustomModel(model.id,{name:model.name,api_model:model.apiModel,base_url:model.endpoint,reasoning_effort:value});await sync();setError('')}catch(e){setError(e.message)}},
        }})));
    }
    createRoot(document.getElementById('sample')).render(React.createElement(LanguageProvider,null,React.createElement(Fixture)));
    </script></body></html>` }));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/deepseek-effort-fixture`);
  const open = page.getByRole('button', { name: /模型 deepseek-v4-pro-0813/ });
  await open.click();
  const tabs = page.getByRole('tablist', { name: '思考程度' });
  await expect(tabs.getByRole('tab')).toHaveText(['默认（高）', '低', '高', '最大']);
  await expect(tabs.getByRole('tab', { name: '默认（高）', exact: true })).toHaveAttribute('aria-selected', 'true');
  for (const [label, value] of [['低', 'low'], ['高', 'high'], ['最大', 'max'], ['默认（高）', '']]) {
    await tabs.getByRole('tab', { name: label, exact: true }).click();
    await expect(tabs.getByRole('tab', { name: label, exact: true })).toHaveAttribute('aria-selected', 'true');
    expect(writes.at(-1).reasoning_effort).toBe(value);
    expect(writes.at(-1).api_model).toBe(model.api_model);
  }
  rejectSave = true;
  await tabs.getByRole('tab', { name: '最大', exact: true }).click();
  await expect(page.getByText('网关档位配置被拒绝', { exact: true })).toBeVisible();
  await expect(tabs.getByRole('tab', { name: '默认（高）', exact: true })).toHaveAttribute('aria-selected', 'true');
  rejectSave = false;
  await tabs.getByRole('tab', { name: '最大', exact: true }).click();
  await expect(tabs.getByRole('tab', { name: '最大', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.screenshot({ path: info.outputPath('deepseek-effort.png') });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '切换设置' }).click();
  await page.getByRole('button', { name: /编辑模型|Edit model/ }).click();
  const effort = page.getByRole('combobox', { name: '思考程度（Effort）' });
  await effort.click();
  await expect(page.getByRole('option')).toHaveText(['默认（高）', '低', '高', '最大']);
  await page.getByRole('option', { name: '高', exact: true }).click();
  await page.getByRole('combobox', { name: '思考（Reasoning）' }).click();
  await page.getByRole('option', { name: '关闭（快速回答）' }).click();
  await expect(effort).toBeDisabled();
  await page.getByRole('dialog').getByRole('button', { name: /^(保存|Save)$/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(writes.at(-1).reasoning).toBe('disabled');
  expect(writes.at(-1).reasoning_effort).toBe('high');
  await page.getByRole('button', { name: '切换设置' }).click();
  await expect(open).toHaveAccessibleName(/思考已关闭/);
  await open.click();
  await expect(tabs).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '切换设置' }).click();
  await page.getByRole('button', { name: /编辑模型|Edit model/ }).click();
  await page.getByRole('combobox', { name: '思考（Reasoning）' }).click();
  await page.getByRole('option', { name: '开启（深度思考）' }).click();
  await expect(effort).toBeEnabled();
  await page.getByRole('dialog').getByRole('button', { name: /^(保存|Save)$/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: '切换设置' }).click();
  await open.click();
  await expect(tabs.getByRole('tab', { name: '高', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '切换设置' }).click();
  await page.getByRole('button', { name: /编辑模型|Edit model/ }).click();
  await page.getByRole('combobox', { name: '当前连接的思考能力' }).click();
  await page.getByRole('option', { name: '显式声明此连接的能力' }).click();
  await page.getByRole('combobox', { name: '工具调用能力' }).click();
  await page.getByRole('option', { name: '此连接支持工具调用' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '中', exact: true }).click();
  await effort.click();
  await page.getByRole('option', { name: '中', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^(保存|Save)$/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(writes.at(-1).reasoning_capabilities).toEqual({ toggle_supported: true, efforts_supported: ['low', 'high', 'max', 'medium'] });
  expect(writes.at(-1).reasoning_effort).toBe('medium');
  expect(writes.at(-1).capabilities).toEqual(['tools']);
  await page.getByRole('button', { name: '切换设置' }).click();
  await open.click();
  await expect(tabs.getByRole('tab', { name: '中', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '切换设置' }).click();
  await page.getByRole('button', { name: /编辑模型|Edit model/ }).click();
  await page.getByRole('combobox', { name: '当前连接的思考能力' }).click();
  await page.getByRole('option', { name: '自动（模型声明）' }).click();
  await effort.click();
  await expect(page.getByRole('option', { name: 'medium（旧值未确认，请重新选择）' })).toBeDisabled();
  await expect(page.getByRole('option', { name: '默认（高）', exact: true })).toBeVisible();
  await page.getByRole('option', { name: '默认（高）', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^(保存|Save)$/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(writes.at(-1).reasoning_capabilities).toEqual({});
});

test('session menu waits for real results, retries errors and isolates late completion', async ({ page }, info) => {
  await page.route('**/api/**', route => route.abort());
  await page.route('**/session-menu-fixture', route => route.fulfill({ contentType: 'text/html', body: `
    <html><meta charset="utf-8"><body><main id="sample"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css'); const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {Header}=await import('/src/components/Header.tsx');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    window.calls=0; window.fail=false;
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:undefined});
    function Fixture(){const [run,setRun]=React.useState('a');window.setRun=setRun;
      return React.createElement(Header,{currentFlow:'测试',workspaceName:'项目',panelOpen:true,onOpenPanel:()=>{},sessionActions:{
        sessionId:run,archived:false,pinned:false,archiveDisabled:true,
        onCopyAll:()=>new Promise((resolve,reject)=>{window.calls++;window.finishCopy=()=>window.fail?reject(new Error('剪贴板拒绝')):resolve()}),
        onCopyFinalSummary:()=>{throw new Error('暂无完整回复')},onTogglePin:()=>{},onRename:()=>{},
        onFork:()=>Promise.reject(new Error('分叉失败')),onExport:()=>{},onArchive:()=>{throw new Error('不应执行')},onRestore:()=>{}
      }});}
    createRoot(document.getElementById('sample')).render(React.createElement(LanguageProvider,null,React.createElement(Fixture)));
    </script></body></html>` }));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/session-menu-fixture`);
  const open = page.getByTestId('header-overflow-trigger');
  await open.click();
  const copy = page.getByRole('menuitem', { name: /复制.*对话.*Markdown/ });
  await copy.click();
  await expect(copy).toBeDisabled();
  await expect(page.getByText('已复制', { exact: true })).toHaveCount(0);
  await page.evaluate(() => { (window as any).fail=true; (window as any).finishCopy(); });
  await expect(page.getByText(/剪贴板拒绝/)).toBeVisible();
  await expect(copy).toBeEnabled();
  await copy.click();
  await page.evaluate(() => { (window as any).fail=false; (window as any).finishCopy(); });
  await expect(page.getByText('已复制', { exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: '归档会话', exact: true })).toBeDisabled();
  await page.getByRole('menuitem', { name: '复制 Session ID', exact: true }).click();
  await expect(page.getByText(/剪贴板不可用/)).toBeVisible();
  await page.getByRole('menuitem', { name: '分叉会话', exact: true }).click();
  await expect(page.getByText(/分叉失败/)).toBeVisible();
  await copy.click();
  await page.evaluate(() => (window as any).setRun('b'));
  await expect(page.getByRole('menu')).toHaveCount(0);
  await open.click();
  await page.evaluate(() => (window as any).finishCopy());
  await expect(page.getByText('已复制', { exact: true })).toHaveCount(0);
  await expect(copy).toBeEnabled();
  expect(await page.evaluate(() => (window as any).calls)).toBe(3);
  await page.getByRole('menuitem', { name: '复制最后完整回复' }).click();
  await expect(page.getByText('暂无完整回复')).toBeVisible();
  const box = await page.getByRole('menu').boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(8);
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width - 7);
  await page.screenshot({ path: info.outputPath('session-menu-feedback.png') });
});

test('rename dialog keeps the entered name on failure and blocks duplicate saves', async ({ page }) => {
  await page.route('**/api/**', route => route.abort());
  await page.route('**/rename-fixture', route => route.fulfill({ contentType: 'text/html', body: `
    <html><meta charset="utf-8"><body><main id="sample"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {PromptModal}=await import('/src/App.tsx');const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    window.names=[];window.cancelled=0;
    function Fixture(){const [open,setOpen]=React.useState(true);
      return React.createElement(PromptModal,{isOpen:open,title:'重命名会话',hasInput:true,defaultValue:'原名称',
        onCancel:()=>{window.cancelled++;setOpen(false)},onConfirm:value=>new Promise((resolve,reject)=>{
          window.names.push(value);window.finishRename=ok=>ok?(setOpen(false),resolve()):reject(new Error('保存被拒绝'));
        })});}
    createRoot(document.getElementById('sample')).render(React.createElement(LanguageProvider,null,React.createElement(Fixture)));
    </script></body></html>` }));
  await page.goto(`${process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000'}/rename-fixture`);
  const input = page.getByRole('textbox');
  await input.fill('保留我的新名称');
  await input.press('Enter');
  await expect(input).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await page.evaluate(() => (window as any).names)).toEqual(['保留我的新名称']);
  await page.evaluate(() => (window as any).finishRename(false));
  await expect(page.getByText('保存被拒绝')).toBeVisible();
  await expect(input).toHaveValue('保留我的新名称');
  await input.press('Enter');
  await page.evaluate(() => (window as any).finishRename(true));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).cancelled)).toBe(0);
});

async function sessionManagementFixture(page: Page) {
  test.setTimeout(45_000);
  page.on('pageerror', error => console.error('session management browser:', error.message));
  const origin = process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000';
  const root = resolve(process.cwd(), '..');
  const child = spawn(resolve(root, 'services/orchestrator/.venv/bin/python'),
    [resolve(root, 'e2e/fixtures/session-admin-server.py')], { cwd: root });
  let diagnostics = '';
  child.stderr.on('data', chunk => { diagnostics += chunk.toString(); });
  const port = await new Promise<number>((resolvePort, reject) => {
    const timer = setTimeout(() => reject(new Error(diagnostics || 'Session fixture startup timeout')), 15000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`${code}: ${diagnostics}`)); });
    child.stdout.on('data', chunk => {
      const match = chunk.toString().match(/SESSION_ADMIN_PORT=(\d+)/);
      if (match) { clearTimeout(timer); resolvePort(Number(match[1])); }
    });
  }).catch(error => { child.kill('SIGTERM'); throw error; });
  const api = `http://127.0.0.1:${port}`;
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/preferences/language') return route.fulfill({ json: { active_language: 'zh' } });
    const response = await route.fetch({ url: `${api}${url.pathname}${url.search}` });
    await route.fulfill({ response });
  });
  const entry = await (await page.request.get(`${origin}/src/main.tsx`)).text();
  const react = entry.match(/from "([^"]*\/react\.js[^\"]*)"/)![1];
  const dom = entry.match(/from "([^"]*\/react-dom_client\.js[^\"]*)"/)![1];
  await page.route('**/session-management-fixture', route => route.fulfill({ contentType: 'text/html', body: `
    <html data-color-scheme="light"><meta charset="utf-8"><body><main id="sample"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    localStorage.setItem('workspace_lang','zh');await import('/src/index.css');
    const {default:React}=await import(${JSON.stringify(react)});
    const {createRoot}=(await import(${JSON.stringify(dom)})).default;
    const {SidebarSearchDialog}=await import('/src/components/sidebar/SidebarSearchDialog.tsx');
    const {archiveSession}=await import('/src/services/runApi.ts');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    function Fixture(){const [open,setOpen]=React.useState(true);return open&&React.createElement(SidebarSearchDialog,{
      mode:'manage',sessions:[],workspaces:[{id:'fixture',name:'合成项目',workspace_path:'/synthetic'}],
      onSelect:()=>{},onSelectWorkspace:()=>{},onClose:()=>setOpen(false),onArchive:archiveSession});}
    createRoot(document.getElementById('sample')).render(React.createElement(React.StrictMode,null,React.createElement(LanguageProvider,null,React.createElement(Fixture))));
    </script></body></html>` }));
  const close = async () => {
    await page.close();
    if (child.exitCode === null) {
      const exit = new Promise<void>(resolveExit => child.once('exit', () => resolveExit()));
      child.kill('SIGTERM');
      await exit;
    }
  };
  try {
    await page.goto(`${origin}/session-management-fixture`);
    await expect(page.locator('.session-admin-result')).toHaveCount(20);
    return close;
  } catch (error) { await close(); throw error; }
}

test('session management pages original HTTP data and reports partial archive without losing selections', async ({ page }) => {
  const close = await sessionManagementFixture(page);
  try {
    await expect(page.getByText('505 个会话', { exact: false })).toBeVisible();
    await page.getByRole('checkbox', { name: '选择 合成会话 504', exact: true }).locator('..').click();
    await page.getByRole('button', { name: '下一页', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: '选择 合成会话 484', exact: true })).toBeVisible();
    await page.getByRole('checkbox', { name: '选择 合成会话 484', exact: true }).locator('..').click();
    await expect(page.getByText('已选 2', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '归档所选', exact: true }).click();
    await expect(page.locator('.session-admin-report')).toContainText('成功 1，未确认成功 1，未处理 0');
    await expect(page.locator('.session-admin-report')).toContainText('任务仍在执行');
    await expect(page.getByText('已选 1', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '清除选择', exact: true }).click();
    await page.getByRole('button', { name: '选择全部匹配', exact: true }).click();
    await expect(page.getByText('已选 505', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '清除选择', exact: true }).click();
    await page.setViewportSize({ width: 760, height: 800 });
    await page.screenshot({ path: test.info().outputPath('session-management-populated.png'), fullPage: true });
    await page.getByLabel('开始日期', { exact: true }).fill('2026-10-02');
    await expect(page.getByText('正在读取会话…', { exact: true })).toHaveCount(0);
    await expect(page.getByText('0 个会话', { exact: false })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('session-management-narrow.png'), fullPage: true });
  } finally { await close(); }
});

test('session management keeps long titles and date controls within the dialog at large type', async ({ page }) => {
  const close = await sessionManagementFixture(page);
  try {
    await page.evaluate(() => document.documentElement.style.setProperty('--ui-font-size', '18px'));
    await page.evaluate(() => document.fonts.ready);
    for (const width of [1280, 760, 438]) {
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate(async () => {
        await Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {})));
      });
      await expect.poll(() => page.locator('.g2-sidebar-search__list').evaluate(list => list.clientHeight)).toBeGreaterThan(0);
      const geometry = await page.locator('.g2-sidebar-search__list').evaluate(list => {
        const row = Array.from(list.querySelectorAll<HTMLElement>('.session-admin-result'))
          .find(item => item.textContent?.includes('长标题布局验收：'))!;
        const title = row.querySelector<HTMLElement>('.g2-sidebar-search__title')!;
        const primary = row.querySelector<HTMLElement>('.g2-sidebar-search__line-primary')!;
        const button = row.querySelector<HTMLElement>('.g2-sidebar-search__row')!;
        return { scroll: list.scrollWidth, client: list.clientWidth,
          title: title.getBoundingClientRect().right, button: button.getBoundingClientRect().right,
          primary: primary.getBoundingClientRect().right,
          align: getComputedStyle(button).alignItems,
          rowWidth: getComputedStyle(button).width };
      });
      expect(geometry, `dialog at ${width}`).toMatchObject({ scroll: geometry.client });
      expect(geometry.primary).toBeLessThanOrEqual(geometry.button + 1);
      expect(geometry.title).toBeLessThanOrEqual(geometry.button + 1);
    }
    await page.screenshot({ path: test.info().outputPath('session-management-long-title.png'), fullPage: true });
  } finally { await close(); }
});

test('session management cancels late all-matching IDs after manual selection and ignores old search replies', async ({ page }) => {
  const close = await sessionManagementFixture(page);
  try {
    let pendingIds: Route | undefined;
    let idReads = 0;
    await page.route('**/api/runs/history?*', async route => {
      if (new URL(route.request().url()).searchParams.get('fields') === 'ids') {
        idReads++;
        pendingIds = route;
      } else await route.fallback();
    });
    await page.getByRole('button', { name: '选择全部匹配', exact: true }).click();
    await expect.poll(() => Boolean(pendingIds)).toBe(true);
    await page.getByRole('checkbox', { name: '选择 合成会话 504', exact: true }).locator('..').click();
    await pendingIds!.fulfill({ json: { runs: [{run_id:'late',archived:false}], total:505, next_cursor:'late',has_more:true } });
    await expect(page.getByText('已选 1', { exact: true })).toBeVisible();
    await page.waitForTimeout(350);
    expect(idReads).toBe(1);
    let oldQuery: Route | undefined;
    await page.route('**/api/runs/history?*', async route => {
      if (new URL(route.request().url()).searchParams.get('q') === 'old-query') oldQuery = route;
      else await route.fallback();
    });
    const input = page.getByPlaceholder('搜索对话…');
    await input.fill('old-query');
    await expect.poll(() => Boolean(oldQuery)).toBe(true);
    await input.fill('合成会话 001');
    await expect(page.locator('.session-admin-result')).toHaveCount(1);
    await oldQuery!.fulfill({ json: { runs: [], total:0, has_more:false,next_cursor:null } });
    await expect(page.locator('.session-admin-result')).toHaveCount(1);
    await expect(page.getByRole('checkbox', { name: '选择 合成会话 001', exact: true })).toBeVisible();
  } finally { await close(); }
});

test('session management stops only future archive requests and keeps the in-flight receipt', async ({ page }) => {
  const close = await sessionManagementFixture(page);
  try {
    await page.getByRole('checkbox', { name: '选择 合成会话 503', exact: true }).locator('..').click();
    await page.getByRole('checkbox', { name: '选择 合成会话 502', exact: true }).locator('..').click();
    let pending: Route | undefined;
    let writes = 0;
    await page.route('**/api/sessions/archive', route => { writes++; pending = route; });
    await page.getByRole('button', { name: '归档所选', exact: true }).click();
    await expect.poll(() => Boolean(pending)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('button', { name: '停止后续操作' }).click();
    await pending!.fallback();
    await expect(page.locator('.session-admin-report')).toContainText('成功 1，未确认成功 0，未处理 1');
    expect(writes).toBe(1);
    await expect(page.getByText('已选 1', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '关闭', exact: true })).toBeEnabled();
  } finally { await close(); }
});

test('web sources read original scoped receipts only after expansion and cancel on collapse', async ({ page }) => {
  const close = await sessionManagementFixture(page);
  const origin = process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000';
  try {
    const entry = await (await page.request.get(`${origin}/src/main.tsx`)).text();
    const react = entry.match(/from "([^"]*\/react\.js[^\"]*)"/)![1];
    const dom = entry.match(/from "([^"]*\/react-dom_client\.js[^\"]*)"/)![1];
    let resultReads = 0;
    page.on('request', request => { if (request.url().endsWith('/tool-result')) resultReads++; });
    await page.route('**/web-sources-fixture', route => route.fulfill({ contentType:'text/html',body:`
      <html data-color-scheme="light"><meta charset="utf-8"><body><main id="sample" style="max-width:650px;padding:24px"></main><script type="module">
      import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
      await import('/src/index.css');
      const {default:React}=await import(${JSON.stringify(react)});
      const {createRoot}=(await import(${JSON.stringify(dom)})).default;
      const {WebSources}=await import('/src/components/chat/WebSources.tsx');
      const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
      const {projectChatFeedState}=await import('/src/components/chatFeedProjection.ts');
      const {adaptClutchStateToYunbaoRunSnapshot}=await import('/src/services/yunbaoRuntimeAdapter.ts');
      const {state}=await (await fetch('/api/runs/run_source/state')).json();
      const projected=projectChatFeedState(adaptClutchStateToYunbaoRunSnapshot(state));
      const calls=Object.values(projected.webSourceCallsByTurnId).flat();
      window.sourceCalls=calls;
      createRoot(document.getElementById('sample')).render(React.createElement(LanguageProvider,null,React.createElement(WebSources,{runId:'run_source',calls})));
      </script></body></html>` }));
    await page.goto(`${origin}/web-sources-fixture`);
    const trigger = page.getByRole('button', {name:'网页来源 · 4 次调用'});
    await expect(trigger).toBeVisible();
    expect(resultReads).toBe(0);
    let held: Route | undefined;
    await page.route('**/tool-result', route => { held = route; });
    await trigger.click();
    await expect.poll(()=>Boolean(held)).toBe(true);
    await trigger.click();
    await held!.fulfill({json:{data:{result:{status:'complete',text:'{"results":[{"url":"https://late.invalid","title":"LATE"}]}'}}}});
    await expect(page.getByRole('region',{name:'网页来源记录'})).toHaveCount(0);
    await page.unroute('**/tool-result');
    let rejectFirst = true;
    await page.route('**/tool-result', async route => {
      if (rejectFirst) { rejectFirst=false; await route.fulfill({status:503,json:{detail:'temporary fixture failure'}}); }
      else await route.fallback();
    });
    await trigger.click();
    await expect(page.getByRole('region',{name:'已抓取'})).toBeVisible();
    await expect(page.getByRole('region',{name:'正文截断'})).toBeVisible();
    await expect(page.getByText('搜索重定向命中')).toBeVisible();
    await expect(page.getByRole('button',{name:'重试读取'})).toBeVisible();
    await page.getByRole('button',{name:'重试读取'}).click();
    await expect(page.getByText('合成搜索命中')).toBeVisible();
    await expect(page.getByRole('region',{name:'搜索命中'})).toContainText('搜索重定向命中');
    await expect(page.getByText('正在读取已保存的回执…')).toHaveCount(0);
    await expect(page.getByText('LATE',{exact:true})).toHaveCount(0);
    await page.setViewportSize({width:760,height:800});
    await page.screenshot({path:test.info().outputPath('web-sources.png'),fullPage:true});
  } finally { await close(); }
});

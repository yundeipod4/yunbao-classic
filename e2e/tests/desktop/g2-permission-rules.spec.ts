import { expect, test, type Page, type Route } from '@playwright/test';
import { checkProductTypography } from '../../helpers/productTypography';

const base = process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000';

test('settings and agent details keep the same confirmed preferences through read failure, retry and an in-flight save', async ({ page }) => {
  let valid = false;
  const reads: string[] = [];
  const writes: Route[] = [];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/language')) return route.fulfill({ json: { active_language: 'zh' } });
    if (path.endsWith('/permission-rules')) return route.fulfill({ json: { rules: [] } });
    if (path === '/api/agents') return route.fulfill({ json: { agents: [{
      id:'test-agent', name:'编辑助手', agentType:'clutch', description:'文档整理', markdownDoc:'编辑', avatar:'', deliverables:[], skills:[], mcpServerIds:[],
    }] } });
    if (path.endsWith('/prompt-assembly')) return route.fulfill({ json: { agent_id:'test-agent', layers:[], permission_mode:'read_only', total_chars:0 } });
    if (path.endsWith('/mcp/status')) return route.fulfill({ json: { servers: [] } });
    if (path.endsWith('/skills')) return route.fulfill({ json: { skills: [] } });
    if (path.endsWith('/tools/status')) return route.fulfill({ json: { tools: [] } });
    if (/strict-sandbox|allow-network|cross-session-memory/.test(path)) {
      if (route.request().method() !== 'GET') { writes.push(route); return; }
      reads.push(path);
      if (!valid && path.endsWith('strict-sandbox')) return route.fulfill({ status:503, json:{} });
      return route.fulfill({ json: valid ? { strict_sandbox:true, allow_network:false, enabled:true, entries:[] } : { allow_network:'false', entries:[] } });
    }
    return route.fulfill({ json: {} });
  });
  const show = (tab:string) => page.evaluate(tab => (window as any).setView(tab), tab);
  const openDetails = async () => {
    await show('agents');
    await page.locator('.g2-agent-row__actions').getByRole('button',{name:'查看详情'}).click();
  };
  await mount(page);
  const status=page.getByTestId('settings-preference-status');
  await expect(status).toContainText('未确认');
  await expect.soft(page.getByTestId('strict-sandbox-toggle')).not.toHaveAttribute('aria-checked',/true|false/,{timeout:900});
  const calls=reads.length;
  await openDetails();
  const details=page.locator('.g2-agent-capability-grid');
  await expect(details).toBeVisible();
  await expect.soft(details).toContainText('严格沙盒: 未确认',{timeout:900});
  await expect.soft(details).toContainText('允许网络访问: 已关闭',{timeout:900});
  await expect.soft(details).toContainText('显式记忆: 未确认',{timeout:900});
  expect.soft(reads).toHaveLength(calls);
  expect(writes).toHaveLength(0);
  await show('settings');
  valid = true;
  await status.getByRole('button',{name:'重试'}).click();
  const toggle=page.getByTestId('strict-sandbox-toggle');
  await expect(toggle).toHaveAttribute('aria-checked','true');
  await toggle.click();
  await expect.poll(()=>writes.length).toBe(1);
  const afterRetry=reads.length;
  await openDetails();
  await expect.soft(details).toContainText('严格沙盒: 保存中',{timeout:900});
  await writes[0].fulfill({json:{strict_sandbox:'false'}});
  await expect(details).toContainText('严格沙盒: 已关闭');
  await expect(details).toContainText('显式记忆: 已开启');
  await show('settings');
  await expect(toggle).toHaveAttribute('aria-checked','false');
  expect(reads).toHaveLength(afterRetry);
  expect(writes).toHaveLength(1);
});

test('failed preference reads stay unknown and unwritable; failed saves keep the last receipt', async ({ page }) => {
  let failLoad = true, failSave = true;
  const writes: string[] = [];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/language')) return route.fulfill({ json: { active_language: 'zh' } });
    if (path.endsWith('/permission-rules')) return route.fulfill({ json: { rules: [] } });
    if (/strict-sandbox|allow-network|cross-session-memory/.test(path)) {
      if (route.request().method() !== 'GET') { writes.push(path); return route.fulfill({ status: failSave ? 503 : 200, json: { strict_sandbox: 'true', allow_network: 'false', enabled: true, entries: [] } }); }
      return route.fulfill({ status: failLoad ? 503 : 200, json: { strict_sandbox: true, allow_network: false, enabled: true, entries: [] } });
    }
    return route.fulfill({ json: {} });
  });
  await mount(page);
  const preferences = page.getByTestId('settings-preference-status');
  await expect(preferences).toContainText('未确认');
  for (const id of ['strict-sandbox-toggle', 'allow-network-toggle', 'cross-session-memory-toggle']) await expect(page.getByTestId(id)).toBeDisabled();
  expect(writes).toEqual([]);
  failLoad = false;
  await preferences.getByRole('button', { name: '重试' }).click();
  await expect(page.getByTestId('strict-sandbox-toggle')).toBeEnabled();
  await expect(page.getByTestId('strict-sandbox-toggle')).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('strict-sandbox-toggle').click();
  await expect(preferences).toContainText('保存失败');
  await expect(page.getByTestId('strict-sandbox-toggle')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('strict-sandbox-toggle')).toBeEnabled();
});
test.setTimeout(60_000);
test.use({ actionTimeout: 15_000 });

for (const theme of ['light', 'dark'] as const) test(`settings typography follows all four shared preferences: ${theme}`, async ({ page }, info) => {
  await page.route('**/api/**', route => route.fulfill({ json: route.request().url().endsWith('/language')
    ? { active_language: 'zh' } : route.request().url().endsWith('/permission-rules') ? { rules: [] } : {} }));
  await mount(page);
  const result = await checkProductTypography(page, theme, [
    { selector: '.g2-settings-dialog__title', offset: 2 },
    { selector: '.g2-settings-tab', offset: -1 },
    { selector: '.g2-settings-section__title', offset: -1 },
    { selector: '.g2-settings-hint', offset: -2 },
  ]);
  await page.getByTestId('settings-nav-appearance').click();
  await expect(page.locator('[data-settings-tab="appearance"]')).toBeVisible();
  await page.setViewportSize({ width: 438, height: 800 });
  await page.locator('.g2-settings-dialog').evaluate(async node => {
    await Promise.all(node.getAnimations().map(animation => animation.finished));
  });
  await expect(page.locator('.g2-settings-dialog__title')).toBeInViewport();
  expect(await page.locator('.g2-settings-dialog').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await info.attach('settings-typography.json', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
  await page.screenshot({ path: info.outputPath('settings-xlarge.png') });
});
async function mount(page: Page) {
  const entry = await (await page.request.get(`${base}/src/main.tsx`)).text();
  const react = entry.match(/from "([^"]*\/react\.js[^\"]*)"/)![1];
  const dom = entry.match(/from "([^"]*\/react-dom_client\.js[^\"]*)"/)![1];
  await page.route('**/permission-fixture', route => route.fulfill({ contentType: 'text/html', body: `
    <!doctype html><html data-color-scheme="light"><meta charset="utf-8"><body><main id="sample"></main><script type="module">
    import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);
    window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    localStorage.setItem('workspace_lang','zh');await import('/src/index.css');
    const {default:React}=await import(${JSON.stringify(react)});
    const {createRoot}=(await import(${JSON.stringify(dom)})).default;
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const {SystemPreferencesModal}=await import('/src/components/SystemPreferencesModal.tsx');
    function Fixture(){const [view,setView]=React.useState('settings');window.setView=setView;return React.createElement(SystemPreferencesModal,{
      currentView:view,setView,selectedModel:'',setSelectedModel:()=>{},activeModelId:'',setActiveModelId:()=>{},configuredModels:[],setConfiguredModels:()=>{},
      themeId:'light',setThemeId:()=>{},userAvatar:'',setUserAvatar:()=>{},fontSize:'medium',setFontSize:()=>{}})}
    createRoot(document.getElementById('sample')).render(React.createElement(React.StrictMode,null,React.createElement(LanguageProvider,null,React.createElement(Fixture))));
    </script></body></html>` }));
  await page.goto(`${base}/permission-fixture`);
}

test('original General settings edits ordered rules only after successful load and explicit save', async ({ page }) => {
  const writes: unknown[] = [];
  let failLoad = true, failSave = true;
  let rules = [{ pattern: '^git push', action: 'deny' }, { pattern: '^git', action: 'allow' }];
  await page.route('**/api/**', async route => {
    if (route.request().url().endsWith('/language')) return route.fulfill({ json: { active_language: 'zh' } });
    if (!route.request().url().endsWith('/permission-rules')) return route.fulfill({ json: {} });
    if (route.request().method() === 'GET') return failLoad ? route.fulfill({ status: 503, json: {} }) : route.fulfill({ json: { rules } });
    writes.push(route.request().postDataJSON());
    if (failSave) return route.fulfill({ status: 500, json: {} });
    rules = route.request().postDataJSON().rules;
    return route.fulfill({ json: { rules } });
  });
  await mount(page);
  const section = page.getByTestId('permission-rules-settings');
  await expect(section.getByRole('alert')).toBeVisible();
  await expect(section.getByRole('button', { name: '添加规则' })).toHaveCount(0);
  failLoad = false;
  await section.getByRole('button', { name: '重试' }).click();
  await expect(section.getByRole('textbox')).toHaveCount(2);
  await section.getByRole('button', { name: '上移' }).nth(1).click();
  await expect(section.getByRole('textbox').first()).toHaveValue('^git');
  await section.getByRole('button', { name: '添加规则' }).click();
  await expect(section.getByRole('button', { name: '保存规则' })).toBeDisabled();
  await section.getByRole('textbox').nth(2).fill('npm publish');
  expect(writes).toEqual([]);
  await section.getByRole('button', { name: '保存规则' }).click();
  await expect(section.getByRole('alert')).toBeVisible();
  await expect(section.getByRole('textbox').nth(2)).toHaveValue('npm publish');
  failSave = false;
  await section.getByRole('button', { name: '保存规则' }).click();
  await expect(section.getByRole('status')).toHaveText('已保存规则');
  expect(rules.map(rule => rule.pattern)).toEqual(['^git', '^git push', 'npm publish']);
  expect(rules[2].action).toBe('ask');
  await page.setViewportSize({ width: 540, height: 760 });
  expect(await section.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await section.screenshot({ path: test.info().outputPath('permission-rules.png') });
  for (let i = 0; i < 3; i++) await section.getByRole('button', { name: '删除规则' }).first().click();
  await section.getByRole('button', { name: '保存规则' }).click();
  await expect(section.getByRole('status')).toHaveText('已保存规则');
  expect(rules).toEqual([]);
});

test('late save from a closed settings visit cannot replace the next visit', async ({ page }) => {
  let pending: Route | undefined;
  let pattern = 'old';
  await page.route('**/api/**', route => {
    if (route.request().url().endsWith('/language')) return route.fulfill({ json: { active_language: 'zh' } });
    if (!route.request().url().endsWith('/permission-rules')) return route.fulfill({ json: {} });
    if (route.request().method() === 'POST') { pending = route; return; }
    return route.fulfill({ json: { rules: [{ pattern, action: 'deny' }] } });
  });
  await mount(page);
  const section = page.getByTestId('permission-rules-settings');
  await section.getByRole('textbox').fill('first edit');
  await section.getByRole('button', { name: '保存规则' }).click();
  await expect.poll(() => Boolean(pending)).toBe(true);
  await expect(section.getByRole('textbox')).toBeDisabled();
  await page.evaluate(() => (window as any).setView('chat'));
  await expect(section).toHaveCount(0);
  pattern = 'current';
  await page.evaluate(() => (window as any).setView('settings'));
  await expect(section.getByRole('textbox')).toHaveValue('current');
  await pending!.fulfill({ status: 500, json: {} });
  await expect(section.getByRole('textbox')).toHaveValue('current');
  await expect(section.getByRole('alert')).toHaveCount(0);
});

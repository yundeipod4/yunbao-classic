import { expect, test, type Page, type Route } from '@playwright/test';
import { checkProductTypography } from '../../helpers/productTypography';

const base = process.env.NOTES_FIXTURE_URL ?? 'http://127.0.0.1:3000';
test.setTimeout(30_000);

for (const theme of ['light', 'dark'] as const) test(`museum typography follows all four shared preferences: ${theme}`, async ({ page }, info) => {
  const state = await museumApi(page);
  state.artifacts[0].title = '核对任务记录 Agent 0123';
  await mount(page);
  const result = await checkProductTypography(page, theme, [
    { selector: '.g2-museum-card__title', offset: 6 },
    { selector: '.g2-museum-card__date', offset: -2 },
    { selector: '.g2-museum-search input', offset: -1 },
  ]);
  await page.setViewportSize({ width: 438, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await info.attach('museum-typography.json', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
  await page.screenshot({ path: info.outputPath('museum-xlarge.png') });
});

async function mount(page: Page, feature: 'museum' | 'cloudmap' = 'museum') {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route('**/museum-fixture', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `<!doctype html><html data-color-scheme="light"><meta charset="utf-8"><body>
      <div id="sample" class="g2-app-overlay is-feature"></div><script type="module">
      import RefreshRuntime from '/@react-refresh';
      RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};
      window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
      await import('/src/index.css');
      const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
      const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
      const {YunbaoFeaturePanel}=await import('/src/components/YunbaoFeaturePanel.tsx');
      const panel = React.createElement(YunbaoFeaturePanel,{feature:'${feature}',onShareMaterial:material=>window.selectedMaterial=material});
      window.commits=0;
      createRoot(document.getElementById('sample')).render(React.createElement(LanguageProvider,null,
        '${feature}' === 'museum' ? panel : React.createElement(React.Profiler,{id:'graph',onRender:()=>window.commits++},panel)));
      </script></body></html>`,
  }));
  page.on('dialog', dialog => dialog.accept());
  await page.goto(`${base}/museum-fixture`);
  await expect(page.locator(feature === 'museum' ? '.g2-museum-toolbar' : '.g2-feature-body.is-cloudmap')).toBeVisible();
}

async function mountMap(page: Page) {
  const conversations = ['算力规划', '项目评审', '交付记录'].map((title, i) => ({
    id: 'dot-' + i, title, preview: title, message_count: i + 2, starred: false, updated_at: Date.now() / 1000,
    keywords: ['独立实验', '资料复核', '开发项目'], mode: 'chat',
  }));
  const calls = { stars: 0, visits: 0, fail: true };
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/yunbao/graph') {
      const days = url.searchParams.get('since_days');
      if (days === '30' && calls.fail) return route.fulfill({ status: 503, json: { detail: { message: '暂时无法读取云图' } } });
      return route.fulfill({ json: { conversations: days === '7' ? [] : conversations, topic_edges: [] } });
    }
    if (url.pathname === '/api/yunbao/memory/star') {
      calls.stars++;
      if (calls.fail) return route.fulfill({ status: 503, json: { detail: { message: '写入失败' } } });
      const { run_id, starred } = route.request().postDataJSON();
      conversations.find(c => c.id === run_id)!.starred = starred;
      return route.fulfill({ json: { ok: true, run_id, starred } });
    }
    if (url.pathname.endsWith('/open')) calls.visits++;
    return route.fulfill({ json: { ok: true } });
  });
  await mount(page, 'cloudmap');
  await expect(page.locator('.g2-cloudmap-node')).toHaveCount(3);
  return calls;
}

test('cloud map retains the period control after an empty range or a read failure', async ({ page }) => {
  const calls = await mountMap(page);
  const period = (name: string) => page.getByRole('button', { name, exact: true });
  await period('周').click();
  await expect(page.locator('.g2-cloudmap-node')).toHaveCount(0);
  await expect(period('全部')).toBeVisible();
  await period('月').click();
  await expect(page.getByText('暂时无法读取云图', { exact: false })).toBeVisible();
  calls.fail = false;
  await period('重试').click();
  await expect(page.locator('.g2-cloudmap-node')).toHaveCount(3);
  await expect(period('月')).toHaveAttribute('aria-pressed', 'true');
});

test('cloud map never shows an unconfirmed star and retains a successful star on reopen', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const calls = await mountMap(page);
  await page.getByRole('button', { name: '查看对话：算力规划' }).click();
  await expect(page.locator('.g2-cloudmap-detail')).toContainText('算力规划');
  const star = page.locator('.g2-cloudmap-star');
  await star.click();
  await expect.poll(() => calls.stars).toBe(1);
  await expect(star).not.toHaveClass(/is-starred/);
  await expect(page.getByRole('alert')).toContainText('星标');
  calls.fail = false;
  await star.click();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await page.getByRole('button', { name: '查看对话：算力规划' }).press('Enter');
  await expect(star).toHaveAttribute('aria-pressed', 'true');
});

test('cloud map respects reduced motion, drag and keyboard, without committing the tree on each frame', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const calls = await mountMap(page);
  await page.setViewportSize({ width: 420, height: 710 });
  await page.evaluate(async () => {
    const { applyDocumentAppearance } = await import('/src/services/documentAppearance.ts');
    applyDocumentAppearance(document.documentElement, 'xlarge', 'macos', 'dark');
    await document.fonts.ready;
  });
  await finishEntrance(page);
  const node = page.locator('.g2-cloudmap-node').first();
  const capture = () => node.evaluate(async el => {
    const start = el.getAttribute('transform');
    const commits = (window as any).commits;
    for (let n = 0; n < 16; n++) await new Promise(resolve => requestAnimationFrame(resolve));
    return { moved: start !== el.getAttribute('transform'), commits: (window as any).commits - commits };
  });
  expect(await capture()).toEqual({ moved: false, commits: 0 });
  const toolbar = page.locator('.g2-cloudmap-toolbar');
  expect(await toolbar.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth)).toBe(true);
  const pos = await node.boundingBox();
  const x = pos!.x + pos!.width / 2, y = pos!.y + pos!.height / 2;
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + 54, y - 25, { steps: 4 }); await page.mouse.up();
  await expect.poll(async () => (await node.boundingBox())!.x).toBeGreaterThan(pos!.x + 25);
  await expect(page.locator('.g2-cloudmap-detail')).toHaveCount(0);
  expect(calls.visits).toBe(0);
  await page.mouse.move(2, 2);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(capture).toEqual({ moved: true, commits: 0 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(capture).toEqual({ moved: false, commits: 0 });
  await node.press('Space');
  await expect(page.locator('.g2-cloudmap-detail')).toContainText('算力规划');
  await page.screenshot({ path: info.outputPath('cloudmap-dark-narrow.png'), animations: 'disabled' });
});

// Geometry and screenshots use the settled entrance/theme, not mid-transition.
async function finishEntrance(page: Page) {
  await page.locator('#sample').evaluate(async root => {
    await Promise.all(root.getAnimations({ subtree: true }).map(animation => animation.finished));
  });
}

async function museumApi(page: Page) {
  const item = { id: 'fixture-record', type: 'task-note', title: 'Fixture record',
    room: '', created_at: '2026-09-27T00:00:00Z' };
  const state = {
    artifacts: [item], images: [] as { name: string; path: string; mtime: number }[],
    rooms: [{ id: 'room-a', name: 'Room A', count: 0 }],
    roomFailure: false, mutationFailure: false, listFailure: false,
    reads: 0, activity: '', holdNext: false, stale: undefined as Route | undefined,
    holdAssign: false, assign: undefined as Route | undefined,
    holdRooms: false, staleRooms: undefined as Route | undefined,
  };
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (path === '/api/yunbao/museum') {
      state.reads++;
      if (state.holdNext) { state.holdNext = false; state.stale = route; return; }
      if (state.listFailure) return route.fulfill({ status: 503, json: { detail: 'fixture list unavailable' } });
      return route.fulfill({ json: { artifacts: state.artifacts, images: state.images } });
    }
    if (path === '/api/yunbao/museum/rooms' && method === 'GET') {
      if (state.holdRooms) { state.holdRooms = false; state.staleRooms = route; return; }
      return state.roomFailure
        ? route.fulfill({ status: 503, json: { detail: 'fixture rooms unavailable' } })
        : route.fulfill({ json: { rooms: state.rooms } });
    }
    if (path === '/api/yunbao/artifact/activity') return route.fulfill({ json: {
      running: 0, latest_status: state.activity ? 'done' : null,
      latest_updated_at: state.activity || null, latest_message: null,
    } });
    if (path === '/api/yunbao/museum/assign' && state.holdAssign) { state.assign = route; return; }
    if (method === 'POST' && state.mutationFailure) return route.fulfill({ status: 503, json: { detail: 'fixture mutation failed' } });
    if (path === '/api/yunbao/museum/delete') state.artifacts = [];
    if (path === '/api/yunbao/museum/rooms/delete') {
      state.rooms = []; state.artifacts.forEach(item => { item.room = ''; });
    }
    if (path === '/api/yunbao/museum/rename') state.artifacts[0].title = route.request().postDataJSON().title;
    return route.fulfill({ json: { deleted: true, ok: true } });
  });
  return state;
}

async function holdRefresh(state: Awaited<ReturnType<typeof museumApi>>) {
  state.holdNext = true; state.activity = '2026-09-27T01:00:00Z';
  await expect.poll(() => !!state.stale, { timeout: 7000 }).toBe(true);
}

test('collection cards retain their hierarchy across content types, themes and panel widths', async ({ page }, info) => {
  const state = await museumApi(page);
  Object.assign(state.artifacts[0], {
    title: '先确认资源池，再选择 GPU 规格',
    content_kind: 'experience', project: { id: 'research', name: '天翼云科研助手' },
    experience: { when_to_use: '科研开发机创建前，先核对地域、资源池与可用规格，避免方案和实际条件脱节。' },
  });
  state.artifacts.push(Object.assign({ ...state.artifacts[0] }, {
    id: 'record', title: '科研开发机准备与核查记录', content_kind: 'task_note_snapshot', experience: undefined,
  }));
  state.artifacts.push(Object.assign({ ...state.artifacts[0] }, {
    id: 'web', type: 'html', title: '资源配置说明网页', path: '/fixture/page.html', mode: 'web',
  }));
  state.images.push({ name: '资源池连接示意图.svg', path: '/fixture/diagram.svg', mtime: 1792252800 });
  state.artifacts.push(Object.assign({ ...state.artifacts[0] }, {
    id: 'experience-access', title: '先验证入口，再执行资源变更',
    experience: { when_to_use: '先确认当前工作区、访问方式与变更范围，再按授权执行。' },
  }));
  state.artifacts.push(Object.assign({ ...state.artifacts[0] }, {
    id: 'record-environment', title: '开发环境检查记录', content_kind: 'task_note_snapshot', experience: undefined,
    project: { id: 'development', name: '研发工作区' },
  }));
  await page.route('**/api/yunbao/media?*', route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="200"><rect width="800" height="200" rx="16" fill="#eaf3f9"/><rect x="30" y="35" width="260" height="130" rx="10" fill="#fff0e5"/><rect x="510" y="35" width="260" height="130" rx="10" fill="#f2effa"/><path d="M290 100H510" stroke="#75639a" stroke-width="2"/></svg>',
  }));
  await mount(page);
  const cards = page.locator('.g2-museum-card');
  const experience = page.locator('[data-museum-artifact-id="fixture-record"] .g2-museum-card');
  await expect(experience.locator('.g2-museum-card__kind')).toHaveText('项目经验');
  await expect(cards).toHaveCount(6);
  await expect(page.locator('[data-content-kind="web"] .g2-museum-card__kind')).toHaveText('网页');
  await expect(page.locator('[data-content-kind="image"] img')).toHaveCSS('object-fit', 'contain');
  await expect(page.locator('[data-content-kind="web"] .g2-museum-artifact-cover')).toHaveCount(0);
  await finishEntrance(page);

  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(async theme => {
      const { applyDocumentAppearance } = await import('/src/services/documentAppearance.ts');
      applyDocumentAppearance(document.documentElement, 'medium', 'macos', theme);
      await document.fonts.ready;
    }, theme);
    await finishEntrance(page);
    for (const width of [1280, 768, 438, 320]) {
      await page.setViewportSize({ width, height: 860 });
      const first = (await cards.nth(0).boundingBox())!;
      const second = (await cards.nth(1).boundingBox())!;
      if (width >= 768) {
        expect(Math.abs(first.y - second.y)).toBeLessThan(1);
        expect(second.x).toBeGreaterThan(first.x + first.width);
      } else {
        expect(second.y).toBeGreaterThan(first.y + first.height);
        expect(Math.abs(first.x - second.x)).toBeLessThan(1);
      }
      expect(first.height).toBeGreaterThanOrEqual(width >= 768 ? 246 : 220);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath(`collection-${theme}-${width}.png`) });
    }
  }
  await page.setViewportSize({ width: 1280, height: 860 });
  const border = await experience.evaluate(node => getComputedStyle(node).borderColor);
  await experience.hover();
  await expect(experience).not.toHaveCSS('border-color', border);
  await page.keyboard.press('Tab'); await experience.focus();
  await expect(experience).toBeFocused();
  await expect(experience).toHaveCSS('outline-style', 'solid');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(experience).toHaveCSS('transform', 'none');
  await expect(experience.locator('.g2-museum-card__read svg')).toHaveCSS('transform', 'none');
});

test('generated webpage headings are readable and searchable without rewriting their saved titles', async ({ page }) => {
  const state = await museumApi(page);
  const title = '基于**文件证据**的 `ctyun-ppt` 复查，保留 2 ** 3';
  Object.assign(state.artifacts[0], { type: 'html', title, path: '/fixture/notes.html', mode: 'web' });
  await mount(page);
  const plain = '基于文件证据的 ctyun-ppt 复查，保留 2 ** 3';
  const card = page.locator('.g2-museum-card');
  await expect(card.locator('.g2-museum-card__title')).toHaveText(plain);
  const search = page.getByLabel('搜索藏品标题', { exact: true });
  for (const phrase of ['**文件证据**', '文件证据的 ctyun']) {
    await search.fill(phrase);
    await expect(card).toHaveAccessibleName('打开网页：' + plain);
  }
  await page.getByRole('button', { name: '更多操作：' + plain }).click();
  await page.getByRole('menuitem', { name: '重命名' }).click();
  await expect(page.getByLabel('藏品标题', { exact: true })).toHaveValue(title);
  await page.keyboard.press('Escape');
  await expect(card.locator('.g2-museum-card__title')).toHaveText(plain);
  expect(state.artifacts[0].title).toBe(title);
});

test('uncovered pages retain a large card and generated headings are searchable without Markdown delimiters', async ({ page }, info) => {
  const state = await museumApi(page);
  Object.assign(state.artifacts[0], { type: 'html', title: '资源**配置**与 `ctyun-ppt` 说明网页', path: '/fixture/page.html', mode: 'web' });
  for (const [index, title] of ['云宝工作台设计备忘录', '科研资源使用指南', '产品方案与验证记录', '开发环境准备说明'].entries()) {
    state.artifacts.push({ ...state.artifacts[0], id: `web-${index}`, title });
  }
  await mount(page);
  await finishEntrance(page);
  const cards = page.locator('.g2-museum-card');
  await expect(cards).toHaveCount(5);
  const card = cards.first();
  const metrics = await card.evaluate(card => {
    const title = getComputedStyle(card.querySelector('.g2-museum-card__title')!);
    const date = getComputedStyle(card.querySelector('.g2-museum-card__date')!);
    const read = getComputedStyle(card.querySelector('.g2-museum-card__read')!);
    const arrow = getComputedStyle(card.querySelector('.g2-museum-card__read svg')!);
    return {
      height: card.getBoundingClientRect().height, shadow: getComputedStyle(card).boxShadow,
      titleSize: parseFloat(title.fontSize), dateSize: parseFloat(date.fontSize),
      titleWeight: title.fontWeight, dateWeight: date.fontWeight,
      titleColor: title.color, dateColor: date.color, readColor: read.color, arrowColor: arrow.color,
    };
  });
  expect(metrics.height).toBeGreaterThanOrEqual(246);
  expect(metrics.titleSize).toBeGreaterThan(metrics.dateSize);
  expect(Number(metrics.titleWeight)).toBeGreaterThan(Number(metrics.dateWeight));
  expect(metrics.titleColor).not.toBe(metrics.dateColor);
  expect(metrics.shadow).toBe('none');
  const search = page.getByRole('textbox', { name: /搜索藏品/ });
  await search.fill('资源配置与 ctyun-ppt');
  await expect(cards).toHaveCount(1);
  await expect(card).toHaveAccessibleName('打开网页：资源配置与 ctyun-ppt 说明网页');
  await card.getByRole('button', { name: /更多操作/ }).click();
  await page.getByRole('menuitem', { name: '重命名' }).click();
  await expect(page.getByRole('textbox', { name: '藏品标题', exact: true })).toHaveValue('资源**配置**与 `ctyun-ppt` 说明网页');
  await page.keyboard.press('Escape');
  await search.fill('');
  await expect(cards).toHaveCount(5);
  // Scrolling is layout, not a second framed surface around the collection.
  const scrollSurface = await page.locator('.g2-museum-scroll').evaluate(node => {
    const style = getComputedStyle(node);
    return { background: style.backgroundColor, image: style.backgroundImage, radius: style.borderRadius, shadow: style.boxShadow };
  });
  expect(scrollSurface).toEqual({ background: 'rgba(0, 0, 0, 0)', image: 'none', radius: '0px', shadow: 'none' });
  // Old webpages have no cover or summary. Inspect that actual sparse-content case,
  // rather than relying on the richer mixed-content design examples alone.
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(async theme => {
      const { applyDocumentAppearance } = await import('/src/services/documentAppearance.ts');
      applyDocumentAppearance(document.documentElement, 'medium', 'macos', theme);
      await document.fonts.ready;
    }, theme);
    await finishEntrance(page);
    expect(await cards.evaluateAll(nodes => nodes.every(node =>
      getComputedStyle(node).backgroundImage === 'none'))).toBe(true);
    await page.screenshot({ path: info.outputPath(`collection-web-${theme}.png`) });
  }
  await info.attach('web-card.json', { body: JSON.stringify(metrics, null, 2), contentType: 'application/json' });
});

test('a filed record remains legible in the room preview in both themes and with reduced motion', async ({ page }, info) => {
  const state = await museumApi(page);
  state.artifacts[0].room = 'room-a';
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mount(page);
  const room = page.locator('[data-museum-room-id="room-a"]');
  const cover = room.locator('.g2-museum-fan-card');
  await expect(cover).toBeVisible();
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(async theme => {
      const { applyDocumentAppearance } = await import('/src/services/documentAppearance.ts');
      applyDocumentAppearance(document.documentElement, 'medium', 'macos', theme);
      await document.fonts.ready;
    }, theme);
    await finishEntrance(page);
    const sample = await cover.evaluate(node => {
      const ratio = (value: string) => {
        const [r, g, b] = value.match(/[\d.]+/g)!.slice(0, 3).map(v => {
          const c = Number(v) / 255;
          return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
        });
        return .2126 * r + .7152 * g + .0722 * b;
      };
      const bg = ratio(getComputedStyle(node).backgroundColor);
      const fg = ratio(getComputedStyle(node.querySelector('svg')!).color);
      return { contrast: (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05), pose: getComputedStyle(node).transform };
    });
    expect(sample.contrast).toBeGreaterThanOrEqual(3);
    await room.hover();
    await finishEntrance(page);
    expect(await cover.evaluate(node => getComputedStyle(node).transform)).toBe(sample.pose);
    await room.screenshot({path: info.outputPath('room-' + theme + '.png')});
    await page.mouse.move(0, 0);
  }
});

test('mixed cards preserve their text and controls with long content and every text preference', async ({ page }, info) => {
  const state = await museumApi(page);
  Object.assign(state.artifacts[0], {
    title: '核查资源池与 GPU 可用条件，保留跨项目使用前的必要检查',
    content_kind: 'experience', room: 'room-a',
    project: { id: 'research', name: '天翼云科研助手：长期环境与资源可用性核查项目' },
    experience: { when_to_use: '准备创建科研开发机之前，核对地域、资源池、可用规格、访问入口和当前授权范围。' },
  });
  state.artifacts.push({ id: 'snapshot', type: 'task-note', title: '核查记录', room: '', created_at: '2026-09-27T00:00:00Z' });
  state.artifacts.push(Object.assign({ ...state.artifacts[1] }, {
    id: 'web', type: 'html', title: '核查资料网页：跨项目使用条件与访问配置说明', path: '/fixture/page.html',
  }));
  state.images.push({ name: '核查资源池连接与训练结果文件关系图.svg', path: '/fixture/diagram.svg', mtime: 1792252800 });
  await page.route('**/api/yunbao/media?*', route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="200"><rect width="800" height="200" fill="#eaf3f9"/></svg>',
  }));
  await mount(page);
  // Search includes the item in a storage room; its location must not move the final action row.
  await page.getByRole('textbox', { name: /搜索藏品/ }).fill('核查');
  const cards = page.locator('.g2-museum-card');
  await expect(cards).toHaveCount(4);
  await expect(cards.first()).toContainText('储藏间 · Room A');
  await finishEntrance(page);
  const measurements = [];
  for (const theme of ['light', 'dark'] as const) {
    for (const scale of ['small', 'medium', 'large', 'xlarge'] as const) {
      await page.evaluate(async ({ scale, theme }) => {
        const { applyDocumentAppearance } = await import('/src/services/documentAppearance.ts');
        applyDocumentAppearance(document.documentElement, scale, 'macos', theme);
        await document.fonts.ready;
      }, { scale, theme });
      await finishEntrance(page);
      for (const width of [1280, 1024, 910, 768, 438, 320]) {
        await page.setViewportSize({ width, height: 860 });
        const geometry = await cards.evaluateAll(nodes => nodes.map(card => {
          const rect = card.getBoundingClientRect();
          const read = card.querySelector('.g2-museum-card__read')!.getBoundingClientRect();
          const body = card.querySelector('.g2-museum-card__body') as HTMLElement;
          const cover = card.querySelector('.g2-museum-card__head')!.getBoundingClientRect();
          const title = card.querySelector('.g2-museum-card__title')!.getBoundingClientRect();
          return {
            kind: card.getAttribute('data-content-kind'),
            width: rect.width, height: rect.height, footerInset: rect.bottom - read.bottom,
            bodyOverflow: body.scrollHeight - body.clientHeight,
            bottomSafe: rect.bottom - body.getBoundingClientRect().bottom,
            titleGap: title.top - cover.bottom, horizontalOverflow: card.scrollWidth - card.clientWidth,
            overflowElements: [...card.querySelectorAll('*')].filter(node => node.getBoundingClientRect().right > rect.right + 1)
              .map(node => node.getAttribute('class')),
          };
        }));
        for (const card of geometry) {
          expect(card.bodyOverflow).toBeLessThanOrEqual(1);
          expect(card.horizontalOverflow, JSON.stringify(card)).toBeLessThanOrEqual(1);
          expect(card.overflowElements).toEqual([]);
          expect(card.bottomSafe).toBeGreaterThanOrEqual(12);
        }
        measurements.push({ theme, scale, width, geometry });
      }
    }
  }
  await info.attach('index-row-geometry.json', { body: JSON.stringify(measurements, null, 2), contentType: 'application/json' });
  await page.screenshot({ path: info.outputPath('index-dark-xlarge-320.png') });
});

test('card actions use the keyboard menu without opening or dragging the collection', async ({ page }, info) => {
  const state = await museumApi(page);
  await mount(page);
  const more = page.getByRole('button', { name: '更多操作：Fixture record', exact: true });
  const mutations: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST') mutations.push(new URL(request.url()).pathname);
  });
  await more.focus(); await more.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: '重命名', exact: true })).toBeFocused();
  // AX/DOM visibility alone misses body portals hidden behind the real App host.
  await expect.poll(() => page.getByRole('menu').evaluate(menu => {
    const rect = menu.getBoundingClientRect();
    return menu.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
  })).toBe(true);
  await page.screenshot({ path: info.outputPath('museum-menu-above-host.png') });
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitem', { name: '删除', exact: true })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(page.getByRole('menuitem', { name: '重命名', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const button = await more.boundingBox();
  const room = await page.locator('[data-museum-room-id="room-a"]').boundingBox();
  await page.mouse.move(button!.x + 10, button!.y + 10); await page.mouse.down();
  await page.mouse.move(room!.x + 20, room!.y + 20, { steps: 10 }); await page.mouse.up();
  expect(mutations).toEqual([]);
  await more.click();
  await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '藏品标题', exact: true })).toBeFocused();
  await page.getByRole('textbox', { name: '藏品标题', exact: true }).fill('核对后的记录');
  await page.getByRole('textbox', { name: '藏品标题', exact: true }).press('Enter');
  await expect(page.locator('.g2-museum-card__title')).toHaveText('核对后的记录');
  expect(state.artifacts[0].title).toBe('核对后的记录');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('touch card actions remain reachable without hover', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    await museumApi(page); await mount(page); await page.setViewportSize({ width: 390, height: 844 });
    await finishEntrance(page);
    const more = page.getByRole('button', { name: /更多操作/ });
    const bounds = await more.boundingBox();
    expect(bounds!.width).toBeGreaterThanOrEqual(44);
    expect(bounds!.height).toBeGreaterThanOrEqual(44);
    await more.tap();
    await expect(page.getByRole('menuitem', { name: '重命名', exact: true })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('opening a refined card keeps fixed-content reading and explicit reuse in the original owner', async ({ page }) => {
  const state = await museumApi(page);
  Object.assign(state.artifacts[0], { content_kind: 'experience', title: '固定的资源池核查经验' });
  const experience = { selection_id: 'selected-evidence', context: { kind: 'collection', artifact_id: 'original' },
    text: '先核对资源池，再决定 GPU 规格。此记录不代表已创建开发机。', sources: [], origin: 'user_selection' };
  const reads: string[] = [];
  await page.route('**/api/yunbao/artifact/task-notes/fixture-record', route => {
    reads.push(route.request().method());
    return route.fulfill({ json: { artifact: { ...state.artifacts[0], content: { kind: 'experience', experience } } } });
  });
  await mount(page);
  expect(reads).toEqual([]);
  await page.locator('.g2-museum-card').focus(); await page.keyboard.press('Enter');
  const reader = page.getByRole('dialog');
  await expect(reader).toContainText(experience.text);
  expect(reads).toEqual(['GET']);
  expect(await page.evaluate(() => (window as any).selectedMaterial)).toBeUndefined();
  await reader.getByRole('button', { name: '添加到对话', exact: true }).click();
  const material = await page.evaluate(() => (window as any).selectedMaterial);
  expect(material).toMatchObject({ kind: 'experience', experience: { text: experience.text,
    context: { kind: 'collection', artifact_id: 'fixture-record' } } });
});

test('experience cards lead with reuse conditions, retain legacy context and do not prefetch bodies', async ({ page }) => {
  const state = await museumApi(page);
  Object.assign(state.artifacts[0], { content_kind: 'experience', experience: {
    kind: 'workflow', scenario: '这一次的长任务背景', when_to_use: '需要把比较材料整理为决策简报时',
  } });
  state.artifacts.push(Object.assign({ ...state.artifacts[0] }, { id: 'legacy-experience',
    title: 'Legacy experience', experience: { kind: 'workflow', scenario: '旧收藏保留的适用背景' } }));
  state.artifacts.push(Object.assign({ ...state.artifacts[0] }, { id: 'legacy-excerpt',
    experience: { excerpt: '原来选中的片段提供了不同的阅读线索。' } }));
  const bodyReads: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/yunbao/artifact/task-notes/')) bodyReads.push(request.url());
  });
  await mount(page);
  const current = page.locator('[data-museum-artifact-id="fixture-record"]');
  await expect(current.locator('.g2-museum-card__scenario')).toHaveText('需要把比较材料整理为决策简报时');
  await expect(current).not.toContainText('这一次的长任务背景');
  await expect(page.locator('[data-museum-artifact-id="legacy-experience"] .g2-museum-card__scenario'))
    .toHaveText('旧收藏保留的适用背景');
  await expect(page.locator('[data-museum-artifact-id="legacy-excerpt"] .g2-museum-card__scenario'))
    .toHaveText('原来选中的片段提供了不同的阅读线索。');
  expect(bodyReads).toEqual([]);
});

test('same-title legacy selections remain distinguishable among sparse generated pages', async ({ page }, info) => {
  const state = await museumApi(page);
  const first = state.artifacts[0];
  Object.assign(first, { title: '任务记录 · 经验', content_kind: 'experience',
    project: { workspace_id: 'p', name: '云宝工作台' },
    experience: { excerpt: '先用反例复现，再验证修复覆盖了同一个入口。' } });
  state.artifacts.push(Object.assign({ ...first }, { id: 'second', created_at: '2026-09-26T05:55:00',
    experience: { excerpt: '更新前记录会话与草稿，重开后逐项核对。' } }));
  for (const [index, title] of [
    '云宝工作设计备忘录／10 月版本规划', 'kimi-code CLI（MoonshotAI 官方）',
    '基于**文件证据**的检查结论', '关于 `ctyun-ppt-skill` 的项目记录', '收藏整理指南',
  ].entries()) {
    state.artifacts.push(Object.assign({ ...first }, { id: `page-${index}`, type: 'html', title,
      path: `/fixture/${index}.html`, mode: 'web' }));
  }
  await mount(page);
  await finishEntrance(page);
  const rows = page.locator('.g2-museum-card');
  await expect(rows).toHaveCount(7);
  await expect(rows.nth(0)).toContainText('先用反例复现');
  await expect(rows.nth(1)).toContainText('更新前记录会话与草稿');
  await expect(rows.nth(4)).toHaveAccessibleName('打开网页：基于文件证据的检查结论');
  await page.screenshot({ path: info.outputPath('museum-index.png') });
});

test('late activity refresh cannot resurrect a deleted collection', async ({ page }) => {
  const state = await museumApi(page); await mount(page); await holdRefresh(state);
  const old = structuredClone(state.artifacts);
  await page.locator('.g2-museum-card').hover();
  await page.locator('.g2-museum-card').getByRole('button', { name: /更多操作/ }).click();
  await page.getByRole('menuitem', { name: '删除', exact: true }).click();
  await expect(page.locator('.g2-museum-card')).toHaveCount(0);
  await state.stale!.fulfill({ json: { artifacts: old, images: [] } });
  await page.waitForTimeout(300);
  await expect(page.locator('.g2-museum-card')).toHaveCount(0);
});

test('late refresh cannot undo optimistic room assignment; failure restores its original room', async ({ page }) => {
  const state = await museumApi(page); state.holdAssign = true;
  await mount(page); await holdRefresh(state);
  const card = await page.locator('.g2-museum-card').boundingBox();
  const room = await page.locator('[data-museum-room-id="room-a"]').boundingBox();
  await page.mouse.move(card!.x + 20, card!.y + 20); await page.mouse.down();
  await page.mouse.move(room!.x + 30, room!.y + 30, { steps: 10 }); await page.mouse.up();
  await expect.poll(() => !!state.assign).toBe(true);
  await expect(page.locator('.g2-museum-card')).toHaveCount(0);
  await state.stale!.fulfill({ json: { artifacts: state.artifacts, images: [] } });
  await page.waitForTimeout(300);
  await expect(page.locator('.g2-museum-card')).toHaveCount(0);
  await state.assign!.fulfill({ status: 503, json: { detail: 'fixture move failed' } });
  await expect(page.getByRole('alert')).toContainText('移动未完成');
  await expect(page.locator('.g2-museum-card')).toHaveCount(1);
});

test('unavailable room metadata is visible and does not hide filed collections', async ({ page }, info) => {
  const state = await museumApi(page); state.roomFailure = true; state.artifacts[0].room = 'room-a';
  await mount(page);
  await expect(page.getByRole('alert')).toContainText('储藏间');
  await expect(page.locator('.g2-museum-card')).toContainText('Fixture record');
  await expect(page.getByText(/博物馆还空着/)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('room-read-failure.png') });
  state.roomFailure = false;
  await page.getByRole('button', { name: '重试读取储藏间' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.locator('[data-museum-room-id="room-a"]').click();
  await expect(page.locator('.g2-museum-card')).toContainText('Fixture record');
});

test('refresh failure retains the existing list and exposes retry', async ({ page }) => {
  const state = await museumApi(page); await mount(page);
  state.listFailure = true; state.activity = '2026-09-27T01:00:00Z';
  await expect(page.getByRole('alert')).toContainText('刷新失败');
  await expect(page.locator('.g2-museum-card')).toHaveCount(1);
  state.listFailure = false;
  await page.getByRole('button', { name: '重试读取博物馆' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('room failure and retry remain usable in a narrow window', async ({ page }, info) => {
  const state = await museumApi(page); state.roomFailure = true; state.artifacts[0].room = 'room-a';
  await mount(page); await page.setViewportSize({ width: 360, height: 800 });
  await expect(page.getByRole('alert')).toContainText('储藏间');
  await expect(page.locator('.g2-museum-card')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('room-read-failure-narrow.png') });
  state.roomFailure = false;
  await page.getByRole('button', { name: '重试读取储藏间' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

for (const action of ['create', 'rename', 'delete']) test(`room ${action} failure is visible and retains the room`, async ({ page }) => {
  const state = await museumApi(page); state.mutationFailure = true; await mount(page);
  const room = page.locator('[data-museum-room-id="room-a"]');
  if (action === 'create') {
    await page.getByRole('button', { name: '新建储藏间' }).click();
    await page.getByPlaceholder('储藏间名字…').fill('New room');
    await page.getByPlaceholder('储藏间名字…').press('Enter');
  } else if (action === 'rename') {
    await room.hover(); await room.getByRole('button', { name: '重命名', exact: true }).click();
    await page.locator('.g2-museum-room-rename').fill('Changed room');
    await page.locator('.g2-museum-room-rename').press('Enter');
  } else {
    await room.hover(); await room.getByRole('button', { name: /删除储藏间/ }).click();
  }
  await expect(page.getByRole('alert')).toContainText('未完成');
  await expect(room).toContainText('Room A');
});

test('a room is accessible by keyboard', async ({ page }) => {
  const state = await museumApi(page); state.artifacts[0].room = 'room-a'; await mount(page);
  await page.locator('[data-museum-room-id="room-a"]').focus(); await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: '返回博物馆' })).toBeVisible();
  await expect(page.locator('.g2-museum-card')).toHaveCount(1);
});

test('late refresh cannot revert a renamed collection', async ({ page }) => {
  const state = await museumApi(page); await mount(page); await holdRefresh(state);
  const old = structuredClone(state.artifacts);
  await page.locator('.g2-museum-card').hover();
  await page.locator('.g2-museum-card').getByRole('button', { name: /更多操作/ }).click();
  await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
  await page.getByRole('textbox', { name: '藏品标题', exact: true }).fill('Renamed record');
  await page.getByRole('textbox', { name: '藏品标题', exact: true }).press('Enter');
  await expect(page.locator('.g2-museum-card__title')).toHaveText('Renamed record');
  await state.stale!.fulfill({ json: { artifacts: old, images: [] } });
  await page.waitForTimeout(300);
  await expect(page.locator('.g2-museum-card__title')).toHaveText('Renamed record');
});

test('late room metadata cannot resurrect a removed room', async ({ page }) => {
  const state = await museumApi(page); state.artifacts[0].room = 'room-a'; await mount(page);
  const old = structuredClone(state.rooms);
  state.holdRooms = true; state.activity = '2026-09-27T01:00:00Z';
  await expect.poll(() => !!state.staleRooms, { timeout: 7000 }).toBe(true);
  const room = page.locator('[data-museum-room-id="room-a"]');
  await room.hover(); await room.getByRole('button', { name: /删除储藏间/ }).click();
  await expect(room).toHaveCount(0);
  await state.staleRooms!.fulfill({ json: { rooms: old } });
  await page.waitForTimeout(300);
  await expect(room).toHaveCount(0);
  await expect(page.locator('.g2-museum-card')).toHaveCount(1);
});

async function webMuseumApi(page: Page) {
  const artifact = (name: string) => ({ id: name, title: `Page ${name}`, path: `/fixture/${name}.html`, mode: 'web', created_at: '2026-09-28T00:00:00Z' });
  const state = { artifacts: [artifact('A'), artifact('B')], holdProbe: false, html: '',
    probe: undefined as Route | undefined, job: undefined as Route | undefined, failedPage: '',
    exportRequest: undefined as Route | undefined };
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/yunbao/museum/export') { state.exportRequest = route; return; }
    if (url.pathname === '/api/yunbao/museum') return route.fulfill({ json: { artifacts: state.artifacts, images: [] } });
    if (url.pathname === '/api/yunbao/museum/rooms') return route.fulfill({ json: { rooms: [] } });
    if (url.pathname === '/api/yunbao/artifact/activity') return route.fulfill({ json: { running: 0 } });
    if (url.pathname === '/api/yunbao/artifact/revise') return route.fulfill({ json: { job_id: 'revision', timeout_sec: 30 } });
    if (url.pathname === '/api/yunbao/artifact/job') { state.job = route; return; }
    if (url.pathname === '/api/yunbao/media') {
      const path = url.searchParams.get('path')!;
      if (state.holdProbe && path.endsWith('/A.html') && route.request().resourceType() === 'fetch') {
        state.holdProbe = false; state.probe = route; return;
      }
      const image = path.endsWith('.svg');
      return route.fulfill({ status: path === state.failedPage ? 404 : 200,
        headers: { 'access-control-allow-origin': '*' },
        contentType: image ? 'image/svg+xml' : 'text/html',
        body: image
          ? '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="2400"><rect width="400" height="2400" fill="teal"/></svg>'
          : state.html || `<p>${path}</p>` });
    }
    return route.fulfill({ json: {} });
  });
  return { state, artifact };
}

test('museum preview exposes export failures and does not attribute a late receipt to another visit', async ({ page }) => {
  const { state } = await webMuseumApi(page); await mount(page);
  await page.locator('.g2-museum-card').filter({ hasText: 'Page A' }).click();
  const dialog = page.getByRole('dialog', { name: '内容预览' });
  const exportButton = dialog.getByRole('button', { name: '导出到「下载」并在访达中显示' });
  await exportButton.click(); await expect.poll(() => !!state.exportRequest).toBe(true);
  await expect(exportButton).toBeDisabled();
  await state.exportRequest!.fulfill({ status: 503, json: {} });
  await expect(dialog.getByRole('alert')).toContainText('导出未完成');
  await expect(exportButton).toBeEnabled();
  state.exportRequest = undefined;
  await exportButton.click(); await expect.poll(() => !!state.exportRequest).toBe(true);
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('.g2-museum-card').filter({ hasText: 'Page B' }).click();
  await state.exportRequest!.fulfill({ status: 503, json: {} });
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog).toContainText('Page B');
});

for (const viewport of [{ width: 1280, height: 800 }, { width: 438, height: 720 }, { width: 1024, height: 440 }]) {
  test(`HTML preview fills its dialog and scrolls to the end: ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    const { state } = await webMuseumApi(page);
    state.html = '<!doctype html><html><meta charset="utf-8"><body style="margin:0;background:#e8f3ef"><h1>Preview start</h1><div style="height:2400px">Long document</div><footer>Preview end</footer></body></html>';
    await mount(page);
    await page.setViewportSize(viewport);
    await page.locator('.g2-museum-card').filter({ hasText: 'Page A' }).click();
    const dialog = page.getByRole('dialog', { name: '内容预览' });
    const frame = dialog.locator('iframe.is-ready');
    await expect(frame).toBeVisible();
    await dialog.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
    // Catch an unconnected flex child collapsing the iframe to its 150px default.
    const bounds = await dialog.boundingBox();
    const preview = await frame.boundingBox();
    await info.attach('preview-geometry.json', { body: JSON.stringify({ bounds, preview }), contentType: 'application/json' });
    await page.screenshot({ path: info.outputPath('preview-layout.png') });
    expect(Math.abs(bounds!.y + bounds!.height - preview!.y - preview!.height)).toBeLessThan(2);
    expect(preview!.width).toBeGreaterThan(bounds!.width - 3);
    await expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
    await expect(page.frameLocator('iframe').getByText('Preview start')).toBeInViewport();
    await page.frameLocator('iframe').getByText('Preview end').scrollIntoViewIfNeeded();
    await expect(page.frameLocator('iframe').getByText('Preview end')).toBeInViewport();
    await expect(dialog.getByRole('button', { name: '关闭', exact: true })).toBeInViewport();
    expect(await dialog.locator('.ui-dialog__body').evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThan(2);
    await dialog.getByRole('button', { name: '提出修改意见' }).click();
    await expect(dialog.getByRole('textbox', { name: '想怎样修改这个网页？' })).toBeInViewport();
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  });
}

test('a tall image is contained in the preview reading area without scrolling away the toolbar', async ({ page }) => {
  const { state } = await webMuseumApi(page);
  state.artifacts[0].path = '/fixture/A.svg';
  await mount(page);
  await page.locator('.g2-museum-card').filter({ hasText: 'Page A' }).click();
  const dialog = page.getByRole('dialog', { name: '内容预览' });
  const image = dialog.locator('img.is-ready');
  await expect(image).toBeVisible();
  await dialog.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
  const bounds = await dialog.boundingBox();
  const media = await image.boundingBox();
  expect(media!.y + media!.height).toBeLessThanOrEqual(bounds!.y + bounds!.height);
  expect(media!.height).toBeGreaterThan(400);
  expect(await dialog.locator('.ui-dialog__body').evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThan(2);
  await expect(dialog.getByRole('button', { name: '关闭', exact: true })).toBeInViewport();
});

test('a late failed preview probe cannot hide the newly opened page', async ({ page }) => {
  const { state } = await webMuseumApi(page); state.holdProbe = true; await mount(page);
  await page.locator('.g2-museum-card').filter({ hasText: 'Page A' }).click();
  await expect.poll(() => !!state.probe).toBe(true);
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('.g2-museum-card').filter({ hasText: 'Page B' }).click();
  await expect(page.locator('iframe.is-ready')).toHaveAttribute('title', 'Page B');
  await state.probe!.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: 'old preview failed' });
  await page.waitForTimeout(200);
  await expect(page.locator('iframe.is-ready')).toHaveAttribute('title', 'Page B');
  await expect(page.getByText('预览暂时无法显示')).toHaveCount(0);
});

test('an HTTP error document is not a successful iframe preview', async ({ page }) => {
  const { state } = await webMuseumApi(page); state.failedPage = '/fixture/A.html'; await mount(page);
  await page.locator('.g2-museum-card').filter({ hasText: 'Page A' }).click();
  await expect(page.getByText('预览暂时无法显示')).toBeVisible();
  await expect(page.locator('iframe.is-ready')).toHaveCount(0);
  state.failedPage = '';
  await page.getByRole('button', { name: '重新加载', exact: true }).first().click();
  await expect(page.locator('iframe.is-ready')).toHaveAttribute('title', 'Page A');
});

async function startRevision(page: Page) {
  await page.locator('.g2-museum-card').filter({ hasText: 'Page A' }).click();
  await expect(page.locator('iframe.is-ready')).toHaveAttribute('title', 'Page A');
  await page.getByRole('button', { name: '提出修改意见' }).click();
  await page.getByRole('textbox', { name: '想怎样修改这个网页？' }).fill('Change fixture');
  await page.getByRole('button', { name: '生成新网页', exact: true }).click();
}

test('a closed revision remains in the museum without stealing a reopened preview', async ({ page }) => {
  const { state, artifact } = await webMuseumApi(page); await mount(page); await startRevision(page);
  await expect.poll(() => !!state.job).toBe(true);
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('.g2-museum-card').filter({ hasText: 'Page A' }).click();
  state.artifacts.push(artifact('C'));
  await state.job!.fulfill({ json: { status: 'done', artifact: artifact('C') } });
  await expect(page.locator('.g2-museum-card').filter({ hasText: 'Page C' })).toHaveCount(1);
  await page.waitForTimeout(500);
  await expect(page.locator('iframe.is-ready')).toHaveAttribute('title', 'Page A');
});

test('a failed generated preview retains the source and exposes a real error', async ({ page }) => {
  const { state, artifact } = await webMuseumApi(page); await mount(page); await startRevision(page);
  await expect.poll(() => !!state.job).toBe(true);
  state.artifacts.push(artifact('C')); state.failedPage = '/fixture/C.html';
  await state.job!.fulfill({ json: { status: 'done', artifact: artifact('C') } });
  await expect(page.locator('.artifact-revision-error')).toBeVisible();
  await expect(page.locator('iframe.is-ready')).toHaveAttribute('title', 'Page A');
  await expect(page.locator('.g2-museum-card').filter({ hasText: 'Page C' })).toHaveCount(1);
});

test('a successfully loaded revision promotes only its generated page', async ({ page }) => {
  const { state, artifact } = await webMuseumApi(page); await mount(page); await startRevision(page);
  await expect.poll(() => !!state.job).toBe(true);
  state.artifacts.push(artifact('C'));
  await state.job!.fulfill({ json: { status: 'done', artifact: artifact('C') } });
  await expect(page.locator('iframe.is-ready:not(.is-pending)')).toHaveAttribute('title', 'Page C');
  await expect(page.locator('iframe.is-pending')).toHaveCount(0);
  await expect(page.locator('.artifact-revision-error')).toHaveCount(0);
});

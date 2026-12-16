import { expect, test, type Page } from '@playwright/test';
import { G2_LIVE_DIST_CSS } from '../../../apps/desktop/src/testSupport/g2LiveDistTestReference';

const base = process.env.WORKING_FIXTURE_URL ?? 'http://127.0.0.1:3000';

async function openWorking(page: Page, theme: string) {
  await page.route('**/working-fixture', route => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><html data-color-scheme="${theme}"><meta charset="utf-8">
      <body><main style="padding:32px"><div id="sample"></div></main><script type="module">
      import RefreshRuntime from '/@react-refresh';
      RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;
      window.__vite_plugin_react_preamble_installed__=true;
      await import('/src/index.css');
      const {React, createRoot, flushSync}=await import('/src/testSupport/reactFixture.ts');
      const {WorkingIndicator}=await import('/src/components/chat/WorkingIndicator.tsx');
      const root=createRoot(document.getElementById('sample'));
      window.renderWorking=(state='working')=>flushSync(()=>root.render(React.createElement(WorkingIndicator,{state,label:'工作中…'})));
      window.renderWorking();</script></body></html>`,
  }));
  await page.goto(`${base}/working-fixture`);
  await expect(page.getByRole('status', { name: '工作中…' })).toBeVisible();
}

async function faceStyle(page: Page) {
  return page.locator('.wi-face').evaluate(face => {
    const css = getComputedStyle(face);
    const eyes = getComputedStyle(face.querySelector('.wi-eyes')!);
    const eye = getComputedStyle(face.querySelector('.wi-eye')!);
    return {
      width: css.width, height: css.height, radius: css.borderRadius,
      color: css.backgroundColor, gap: getComputedStyle(face.parentElement!).gap,
      eyeWidth: eye.width, eyeHeight: eye.height, eyeColor: eye.backgroundColor,
      eyeTop: eye.top, eyeLeft: eye.left,
      rightEyeLeft: getComputedStyle(face.querySelector('.wi-eye--right')!).left,
      glance: eyes.animationDuration, blink: eye.animationDuration,
      labelDuration: getComputedStyle(face.parentElement!.querySelector('.wi-label')!).animationDuration,
      easing: eyes.animationTimingFunction,
    };
  });
}

for (const [theme, width, scale] of [['light', 980, 1], ['dark', 360, 2]] as const) {
  test(`CSS Working retains geometry and animation across updates: ${theme}`, async ({ browser }, info) => {
    const context = await browser.newContext({ viewport: { width, height: 500 }, deviceScaleFactor: scale });
    const page = await context.newPage();
    const heavyRequests: string[] = [];
    page.on('request', request => {
      if (/\.(riv|wasm)(?:[?#]|$)|@rive-app/u.test(request.url())) heavyRequests.push(request.url());
    });
    try {
      await openWorking(page, theme);
      const original = await faceStyle(page);
      expect(original).toMatchObject({ width: '24px', height: '16.125px', gap: '12px',
        eyeWidth: '3px', eyeHeight: '4.5px', glance: '2.4s', blink: '2.4s' });
      expect(original.color).toBe(theme === 'dark' ? 'rgb(26, 136, 255)' : 'rgb(23, 131, 255)');
      await expect(page.locator('canvas, [data-testid="yunbao-mascot"]')).toHaveCount(0);
      const stable = await page.evaluate(async () => {
        const host = document.querySelector('[role="status"]');
        const face = document.querySelector('.wi-face');
        const animation = document.querySelector('.wi-eyes')!.getAnimations()[0];
        const started = animation.startTime;
        for (let i = 0; i < 100; i++) (window as any).renderWorking();
        await new Promise(requestAnimationFrame);
        return host === document.querySelector('[role="status"]') && face === document.querySelector('.wi-face')
          && animation === document.querySelector('.wi-eyes')!.getAnimations()[0]
          && (started === null || animation.startTime === started);
      });
      expect(stable).toBe(true);
      const face = await page.locator('.wi-face').elementHandle();
      for (const nextTheme of [theme === 'light' ? 'dark' : 'light', theme]) {
        await page.evaluate(value => { document.documentElement.dataset.colorScheme = value; }, nextTheme);
        expect(await page.locator('.wi-face').evaluate((el, previous) => el === previous, face)).toBe(true);
        expect((await faceStyle(page)).color).toBe(nextTheme === 'dark' ? 'rgb(26, 136, 255)' : 'rgb(23, 131, 255)');
      }
      for (const zoom of [0.8, 1.25, 1]) {
        await page.locator('#sample').evaluate((el, value) => { (el as HTMLElement).style.zoom = String(value); }, zoom);
        const scaled = await faceStyle(page);
        // Layout units are quantized by both Chromium and WebKit at fractional zoom.
        for (const key of ['width', 'height', 'eyeWidth', 'eyeHeight'] as const) {
          expect(parseFloat(scaled[key])).toBeCloseTo(parseFloat(original[key]), 1);
        }
        expect(scaled.color).toBe(original.color);
        expect(scaled.glance).toBe(original.glance);
        const box = await page.locator('.wi-face').boundingBox();
        expect(box!.width).toBeCloseTo(24 * zoom, 1);
        expect(box!.height).toBeCloseTo(16.125 * zoom, 1);
      }
      await page.emulateMedia({ reducedMotion: 'reduce' });
      for (const selector of ['.wi-eyes', '.wi-eye', '.wi-label']) {
        expect(await page.locator(selector).first().evaluate(el => getComputedStyle(el).animationName)).toBe('none');
      }
      expect(await page.locator('.wi-face').evaluate(el => el.getBoundingClientRect().width)).toBe(24);
      await page.locator('main').screenshot({ path: info.outputPath(`working-${theme}.png`) });
      await page.evaluate(() => (window as any).renderWorking('sealed'));
      await expect(page.getByRole('status')).toHaveCount(0);
      expect(heavyRequests).toEqual([]);
    } finally { await context.close(); }
  });

  test(`Working shape matches approved 2.1.1 dist: ${theme}`, async ({ page }) => {
    await openWorking(page, theme);
    const local = await faceStyle(page);
    const css = G2_LIVE_DIST_CSS.replace(/\[data-v-[\da-f]+\]/gu, '');
    await page.setContent(`<!doctype html><html data-color-scheme="${theme}"><style>${css}</style><body>
      <div class="working-indicator" role="status"><span class="wi-face" aria-hidden="true"><span class="wi-eyes">
      <span class="wi-eye wi-eye--left"></span><span class="wi-eye wi-eye--right"></span></span></span>
      <span class="wi-label">工作中…</span></div></body></html>`);
    expect(await faceStyle(page)).toEqual(local);
  });
}

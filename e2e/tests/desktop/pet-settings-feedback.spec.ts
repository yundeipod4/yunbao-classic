import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const petHost = pathToFileURL(resolve(process.cwd(), '../apps/desktop-pet/Resources/pet/pet-host.html')).href;

test('desktop companion gallery decodes every layer and offers every action, including load levels', async ({ page }) => {
  const renderErrors: string[] = [];
  page.on('pageerror', error => renderErrors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') renderErrors.push(message.text());
  });
  const renderer = readFileSync(new URL('js/pixelbao.js', petHost), 'utf8');
  const names = new Set([...renderer.matchAll(/scene\s*===\s*['"]([a-zA-Z]+)['"]/g)].map(match => match[1]));
  names.delete('sweeping'); // legacy alias for cleanup
  for (const variant of ['working:1', 'working:2', 'juggling:1']) names.add(variant);
  await page.goto(new URL('gallery.html', petHost).href);
  const cards = page.locator('[data-entry]');
  await expect(cards).toHaveCount(names.size);
  expect(new Set(await cards.evaluateAll(nodes => nodes.map(n => n.getAttribute('data-entry'))))).toEqual(names);
  const loaded = await page.evaluate(async () => {
    const sources = [...new Set([...document.querySelectorAll('svg image')].map(img => img.getAttribute('href')!))];
    return Promise.all(sources.map(async src => {
      const img = new Image();
      img.src = src;
      await img.decode();
      return img.naturalWidth > 0 && img.naturalHeight > 0;
    }));
  });
  expect(loaded).toEqual([true, true, true, true]);
  // An invalid SVG rectangle can vanish while all four PNG layers decode.
  expect(renderErrors).toEqual([]);
  expect(await cards.locator('svg rect').evaluateAll(nodes => nodes.filter(node =>
    Number(node.getAttribute('height')) < 0 || Number(node.getAttribute('width')) < 0
  ).length)).toBe(0);
  await page.locator('[data-entry="juggling:1"]').click();
  await expect(page.locator('#hero [data-selected="juggling:1"] circle')).toHaveCount(3);
  await page.locator('#motion').click();
  await page.locator('[data-entry="working:1"]').click();
  expect(await page.locator('#hero').evaluate(n => n.getAnimations({subtree:true}).filter(a => a.playState === 'running').length)).toBe(0);
  await page.setViewportSize({width: 350, height: 720});
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(350);
});

test('desktop companion gallery can play a single landing and return from the portal', async ({page}) => {
  await page.emulateMedia({reducedMotion: 'reduce'});
  await page.goto(new URL('gallery.html', petHost).href);
  await page.locator('[data-entry="dropIn"]').click();
  const stage = page.locator('#showcase');
  const landingFrame = await stage.evaluate(n => {
    const fall = n.getAnimations({subtree:true}).find(a => (a as CSSAnimation).animationName.endsWith('-dp'))!;
    return {paused:fall.playState === 'paused',remaining: Number(fall.effect!.getComputedTiming().endTime) - Number(fall.currentTime)};
  });
  expect(landingFrame.paused).toBe(true);
  expect(landingFrame.remaining).toBeGreaterThan(300);
  await page.locator('#motion').click();
  await page.locator('[data-entry="suckUp"]').click();
  await expect.poll(() => stage.evaluate(n => n.getAnimations({subtree:true})
    .some(a => (a as CSSAnimation).animationName.endsWith('-dp')))).toBe(true);
});

test('desktop companion gallery keeps the paused pose when switching size and language', async ({page}) => {
  await page.goto(new URL('gallery.html', petHost).href);
  await page.locator('[data-entry="working:2"]').click();
  await page.locator('#motion').click();
  const pose = () => page.locator('#showcase svg').evaluate(svg => ({
    width: svg.getBoundingClientRect().width,
    times: svg.getAnimations({subtree:true}).map(a => Number(a.currentTime)),
  }));
  const paused = await pose();
  await page.locator('#size').click();
  const small = await pose();
  expect(small.width).toBeLessThan(paused.width);
  expect.soft(small.times).toEqual(paused.times);
  await page.locator('#lang').click();
  await expect(page.locator('#name')).toHaveText('Fixing things');
  await expect(page.locator('#motion')).toHaveText('Play');
  expect((await pose()).times).toEqual(paused.times);
});

test('desktop companion keeps moving props attached and within the picture', async ({ page }) => {
  await page.goto(petHost);
  const drift = await page.evaluate(() => {
    const root = document.createElement('div');
    document.body.append(root);
    const pose = (scene: string, milliseconds: number) => {
      root.innerHTML = (window as any).PixelBao.build({ scene, h: 200 });
      for (const animation of root.getAnimations({subtree:true})) {
        animation.pause();
        animation.currentTime = milliseconds;
      }
    };
    const part = (suffix: string) => root.querySelector<SVGGElement>('g[class$="-' + suffix + '"]')!;
    const center = (node: Element) => {
      const {x,y,width,height} = node.getBoundingClientRect();
      return {x:x+width/2,y:y+height/2};
    };
    pose('watering', 2540);
    const flower = center(part('fl').lastElementChild!);
    const stem = center(part('leaf').previousElementSibling!);
    pose('coldstart', 320);
    const lever = center(part('cslv'));
    const screen = root.firstElementChild!.getBoundingClientRect();
    pose('packaging', 1460);
    const lid = center(part('lid'));
    const box = root.firstElementChild!.getBoundingClientRect();
    pose('balancing', 1180);
    const sphere = part('ball').getBoundingClientRect();
    const floor = root.firstElementChild!.getBoundingClientRect().bottom;
    return {
      flower: Math.abs(flower.x - stem.x),
      lever: lever.x > screen.x && lever.x < screen.right && lever.y > screen.y && lever.y < screen.bottom,
      lid: lid.x > box.x && lid.x < box.right && lid.y > box.y && lid.y < box.bottom,
      sphere: sphere.bottom - floor,
    };
  });
  expect.soft(drift.flower).toBeLessThan(2);
  expect.soft(drift.lever).toBe(true);
  expect.soft(drift.lid).toBe(true);
  expect.soft(drift.sphere).toBeLessThanOrEqual(1);
});

test('desktop companion seats both ear cups on the original red ears during work and dancing', async ({page}) => {
  await page.goto(petHost);
  const fit = await page.evaluate(() => {
    const root = document.createElement('div');
    document.body.append(root);
    let worst = 0, highestY = -Infinity, lowestY = Infinity;
    for (const [scene, tier] of [['working', 1], ['juggling', 0]] as const) {
      root.innerHTML = (window as any).PixelBao.build({scene, tier, h: 200});
      const base = root.querySelector<SVGImageElement>('image[href$="yunbao-base.png"]')!;
      const cups = root.querySelectorAll<SVGGraphicsElement>('[data-ear-pad],rect[width="22"][height="38"][rx="10"]');
      const band = root.querySelector<SVGPathElement>('[data-head-band],path[stroke-width="10"]')!;
      if (cups.length !== 2 || !band || !base) throw new Error('incomplete headset');
      for (let t = 0; t <= 7200; t += 90) {
        for (const animation of root.getAnimations({subtree:true})) {
          animation.pause();
          animation.currentTime = t;
        }
        const inverse = base.getScreenCTM()!.inverse();
        cups.forEach((cup, index) => {
          const r = cup.getBBox();
          const center = new DOMPoint(r.x + r.width / 2, r.y + r.height / 2)
            .matrixTransform(cup.getScreenCTM()!).matrixTransform(inverse);
          worst = Math.max(worst, Math.hypot(center.x - [9, 191][index], center.y - 88));
        });
        const point = band.getPointAtLength(band.getTotalLength() / 2);
        const middle = new DOMPoint(point.x, point.y).matrixTransform(band.getScreenCTM()!).matrixTransform(inverse);
        highestY = Math.max(highestY, middle.y);
        lowestY = Math.min(lowestY, middle.y);
      }
    }
    return {worst, highestY, lowestY};
  });
  // Red ear centres and crown measured in the original 200 × 172 coordinate space.
  expect.soft(fit.worst).toBeLessThan(1.2);
  expect.soft(fit.highestY).toBeLessThan(0);
  expect.soft(fit.lowestY).toBeGreaterThan(-17);
});

test('desktop companion hard hat follows the crown and covers the temples without hiding the face', async ({page}) => {
  await page.goto(petHost);
  const bounds = await page.evaluate(() => {
    const root = document.createElement('div');
    root.innerHTML = (window as any).PixelBao.build({scene:'working', tier:2, h:200});
    document.body.append(root);
    const base = root.querySelector<SVGImageElement>('image[href$="yunbao-base.png"]')!;
    const brim = root.querySelector<SVGGraphicsElement>('[data-brim],rect[width="122"]')!;
    const result = [];
    for (let t = 0; t <= 6500; t += 130) {
      for (const a of root.getAnimations({subtree:true})) { a.pause(); a.currentTime = t; }
      const {x,y,width,height} = brim.getBBox();
      const inverse = base.getScreenCTM()!.inverse();
      const point = (a:number,b:number) => new DOMPoint(a,b).matrixTransform(brim.getScreenCTM()!).matrixTransform(inverse);
      const left = point(x,y), right = point(x+width,y+height);
      result.push([left.x, right.x, right.y]);
    }
    return result;
  });
  // The head is 200 wide. At the temples its outline is x=22..178;
  // the top edge of the eyes is y=80.
  expect.soft(Math.max(...bounds.map(b=>b[0]))).toBeLessThan(25);
  expect.soft(Math.min(...bounds.map(b=>b[1]))).toBeGreaterThan(175);
  expect.soft(Math.min(...bounds.map(b=>b[2]))).toBeGreaterThan(38);
  expect.soft(Math.max(...bounds.map(b=>b[2]))).toBeLessThan(62);
});

test('desktop companion passes each ball between paws above the eyes and seats the wrench on the nut', async ({page}) => {
  await page.goto(petHost);
  const result = await page.evaluate(() => {
    const root = document.createElement('div');
    document.body.append(root);
    const pose = (scene: string, tier: number) => {
      root.innerHTML = (window as any).PixelBao.build({scene, tier, h: 200});
      const animations = root.getAnimations({subtree:true});
      return (ms: number) => {
        for (const animation of animations) {
          animation.pause();
          animation.currentTime = ms;
        }
      };
    };
    const element = (selector: string) => root.querySelector<SVGGraphicsElement>(selector)!;
    const point = (el: SVGGraphicsElement, x: number, y: number) =>
      new DOMPoint(x, y).matrixTransform(el.getScreenCTM()!);
    const distance = (a: DOMPoint, b: DOMPoint) => Math.hypot(a.x - b.x, a.y - b.y);
    const juggle = pose('juggling', 1);
    const balls = [...root.querySelectorAll('circle')];
    const left = element('image[href$="yunbao-hand-l.png"]');
    const right = element('image[href$="yunbao-hand-r.png"]');
    const turns = balls.map(() => ({left: Infinity, right: Infinity, eye: Infinity, space: Infinity}));
    for (let t = 0; t <= 4200; t += 35) {
      juggle(t);
      const centers = balls.map(node => point(node, node.cx.baseVal.value, node.cy.baseVal.value));
      const eyes = element('image[href$="yunbao-eyes.png"]');
      centers.forEach((c, i) => {
        const row = turns[i];
        row.left = Math.min(row.left, distance(c, point(left, 52, 155)));
        row.right = Math.min(row.right, distance(c, point(right, 149, 155)));
        row.eye = Math.min(row.eye, ...[70, 131].map(x => distance(c, point(eyes, x, 93))));
        centers.forEach((other, j) => { if (i !== j) row.space = Math.min(row.space, distance(c, other)); });
      });
    }
    const turn = pose('working', 2);
    const socket = element('[data-socket]'), nut = element('[data-nut]');
    let distanceToNut = 0;
    for (let t = 0; t <= 3500 && socket && nut; t += 50) {
      turn(t);
      distanceToNut = Math.max(distanceToNut, distance(point(socket, 0, 0), point(nut, 0, 0)));
    }
    return {turns, seated: !!socket && !!nut, distanceToNut};
  });
  expect(result.turns).toHaveLength(3);
  for (const ball of result.turns) {
    expect.soft(Math.max(ball.left, ball.right)).toBeLessThan(23);
    expect.soft(ball.eye).toBeGreaterThan(24);
    expect.soft(ball.space).toBeGreaterThan(20);
  }
  expect.soft(result.seated).toBe(true);
  expect.soft(result.distanceToNut).toBeLessThan(0.5);
});

test('desktop companion claps on contact and waves beside the face with a free wrist', async ({page}) => {
  await page.goto(petHost);
  const ranges = await page.evaluate(() => {
    const root = document.createElement('div');
    document.body.append(root);
    const output: Record<string, { near: number; far: number; high: number; low: number }> = {};
    for (const scene of ['happy','hello','cheer','snapshot']) {
      root.innerHTML = (window as any).PixelBao.build({scene,h:200});
      const animations = root.getAnimations({subtree:true});
      const layer = (suffix: string) => root.querySelector<SVGImageElement>('image[href$="yunbao-' + suffix + '.png"]')!;
      const body = layer('base');
      const left = layer('hand-l');
      const right = layer('hand-r');
      const x: number[] = [], y: number[] = [];
      for (let ms = 0; ms <= 3600; ms += 30) {
        for (const a of animations) { a.pause(); a.currentTime = ms; }
        const relative = body.getScreenCTM()!.inverse();
        const point = (layer: SVGImageElement, x: number) => new DOMPoint(x, 161)
          .matrixTransform(layer.getScreenCTM()!).matrixTransform(relative);
        const paw = point(right, 148);
        x.push(scene === 'happy' ? paw.x - point(left, 53).x : paw.x);
        y.push(paw.y);
      }
      output[scene] = {near:Math.min(...x),far:Math.max(...x),high:Math.min(...y),low:Math.max(...y)};
    }
    return output;
  });
  // Paw centres use the opaque 38 × 21 px silhouettes in the 200-unit drawing.
  expect.soft(ranges.happy.near).toBeLessThan(37);
  expect.soft(ranges.happy.near).toBeGreaterThan(25);
  expect.soft(ranges.happy.far).toBeGreaterThan(64);
  expect.soft(ranges.hello.near).toBeGreaterThan(179);
  expect.soft(ranges.hello.far - ranges.hello.near).toBeGreaterThan(14);
  expect.soft(ranges.cheer.near).toBeGreaterThan(177);
  expect.soft(ranges.cheer.low - ranges.cheer.high).toBeGreaterThan(19);
  expect.soft(ranges.snapshot.low).toBeGreaterThan(137);
  expect.soft(ranges.snapshot.high).toBeLessThan(110);
});

test('desktop companion preserves its head position when scenery switches sides away from screen edges', async ({page}) => {
  await page.setViewportSize({width:1100,height:450});
  await page.goto(petHost);
  const x = await page.evaluate(() => {
    const api = (window as any).ctyunPet;
    api.setQuiet(true);
    return ['working', 'reading', 'monitor', 'attention', 'thinking', 'working:1'].map(id => {
      api.setScene(id, true);
      const body = document.querySelector<SVGImageElement>('#pet image[href$="yunbao-base.png"]')!;
      return new DOMPoint(100, 92).matrixTransform(body.getScreenCTM()!).x;
    });
  });
  // Breathing or a tilt may move the eyes slightly. A desk changing sides
  // should not shift the companion by the full width of the desk.
  expect(Math.max(...x) - Math.min(...x)).toBeLessThan(12);
});

test('desktop companion hands a card to the slot and stays on the lever through both turns', async ({page}) => {
  await page.goto(petHost);
  const contact = await page.evaluate(() => {
    const root = document.createElement('div');
    document.body.append(root);
    function scene(name: string) {
      root.innerHTML = (window as any).PixelBao.build({scene:name,h:200});
      const paw = root.querySelector<SVGImageElement>('image[href$="yunbao-hand-r.png"]')!;
      const animations = root.getAnimations({subtree:true});
      return (ms: number, selector: string) => {
        for(const a of animations) { a.pause(); a.currentTime = ms; }
        const target = root.querySelector<SVGGraphicsElement>(selector)!;
        const box = target.getBBox();
        const c = new DOMPoint(box.x + box.width/2, box.y + box.height/2).matrixTransform(target.getScreenCTM()!);
        const hand = new DOMPoint(148,161).matrixTransform(paw.getScreenCTM()!);
        return Math.hypot(hand.x-c.x,hand.y-c.y);
      };
    }
    const card = scene('training')(768, 'g[class$="-fly"]');
    const crank = scene('coldstart');
    const handle = Array.from({length:36}, (_,i) => crank(285 + i*30, 'g[class$="-cslv"] > circle:last-of-type'));
    return {card,handle};
  });
  expect.soft(contact.card).toBeLessThan(17);
  expect.soft(Math.max(...contact.handle)).toBeLessThan(14);
});

test('desktop companion idle scenes yield to a real state and do not replay over approval or reduced motion', async ({ page }) => {
  await page.goto(petHost);
  const outcome = await page.evaluate(() => {
    const api = (window as any).ctyunPet;
    const current = () => document.querySelector('#pet')!.getAttribute('data-scene');
    api.relax();
    const leisure = current();
    api.setScene('attention');
    api.pause(true);
    api.relax();
    api.pause(false);
    const waiting = current();
    api.setScene('idle');
    api.setQuiet(true);
    api.relax();
    return { leisure, waiting, quiet: current() };
  });
  expect(['coffee', 'drink', 'watering', 'dozing']).toContain(outcome.leisure);
  expect(outcome).toMatchObject({waiting: 'attention', quiet:'idle'});
});

test('desktop companion keeps active gestures, hit bounds and plain text across small displays', async ({ page }) => {
  await page.setViewportSize({ width: 332, height: 245 });
  await page.goto(petHost);
  const bounds = await page.evaluate(() => {
    const api = (window as any).ctyunPet;
    api.setScale(1.5);
    api.setScene('working', true);
    const current = document.querySelector('#pet svg');
    api.setScene('working', true);
    const kept = current === document.querySelector('#pet svg');
    const work = api.rect();
    api.greet();
    const untouched = current === document.querySelector('#pet svg');
    api.setAnchor('bottom');
    api.setScene('attention', true);
    const wait = api.rect();
    api.bubble('<b>报告</b> <img src=x>');
    const bubble = document.querySelector('#bub')!;
    const rect = bubble.getBoundingClientRect();
    return { kept, untouched, work, wait, text: bubble.textContent, left: rect.left, right: rect.right };
  });
  expect(bounds.kept && bounds.untouched).toBe(true);
  expect(bounds.text).toBe('<b>报告</b> <img src=x>');
  for (const rect of [bounds.work, bounds.wait]) {
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.y).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.w).toBeLessThanOrEqual(332);
    expect(rect.y + rect.h).toBeLessThanOrEqual(245);
  }
  expect(bounds.left).toBeGreaterThanOrEqual(0);
  expect(bounds.right).toBeLessThanOrEqual(332);
});

test('desktop companion starts quietly and honors live reduced motion without losing a real state', async ({ page }) => {
  await page.goto(petHost);
  await expect(page.locator('#bub')).toBeEmpty();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => (window as any).ctyunPet.setScene('attention', true));
  await expect.poll(() => page.locator('#pet').evaluate(e =>
    e.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length)).toBe(0);
  await expect(page.locator('#pet svg')).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(() => page.locator('#pet').evaluate(e => e.getAnimations({ subtree: true }).length)).toBeGreaterThan(0);
});

test('pet defaults, silence, custom sound and failed save remain distinct', async ({ page }) => {
  let writes: Record<string, unknown>[] = [];
  let reject = true;
  let state: 'offline' | 'unavailable' | 'ready' = 'offline';
  await page.route('**/api/**', async route => {
    if (route.request().url().endsWith('/preferences/language')) {
      return route.fulfill({ json: { active_language: 'zh' } });
    }
    if (route.request().url().includes('/pet-settings')) {
      if (route.request().method() === 'POST') {
        const { settings } = route.request().postDataJSON();
        writes.push(settings);
        return route.fulfill({ json: { applied: reject ? {} : settings, restarted: true } });
      }
      if (state === 'offline') return route.fulfill({ status: 503, json: {} });
      if (state === 'unavailable') return route.fulfill({ json: { available: false, settings: {}, sound_defaults: {} } });
      return route.fulfill({ json: {
        settings: { voiceStartSound: null, voiceFinishSound: '', errorSound: '/tmp/custom.aiff' },
        sound_defaults: { voiceStartSound: 'Funk', voiceFinishSound: 'Glass', dragInSound: 'Pop', sendSound: '', errorSound: 'Basso' },
      } });
    }
    return route.fulfill({ json: {} });
  });
  await page.route('**/pet-settings-fixture', route => route.fulfill({ contentType: 'text/html', body: `
    <html><body><div id="root"></div><script type="module">
    import RefreshRuntime from '/@react-refresh';
    RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};
    window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
    await import('/src/index.css');
    const {React, createRoot}=await import('/src/testSupport/reactFixture.ts');
    const {LanguageProvider}=await import('/src/components/LanguageContext.tsx');
    const {YunbaoSettingsPanel}=await import('/src/components/YunbaoSettingsPanel.tsx');
    createRoot(document.getElementById('root')).render(React.createElement(LanguageProvider,null,React.createElement(YunbaoSettingsPanel)));
    </script></body></html>` }));
  await page.goto('http://127.0.0.1:3000/pet-settings-fixture');
  await expect(page.getByText('未能读取桌宠设置')).toBeVisible({timeout: 3000});
  await expect(page.getByRole('switch', { name: /专注模式/ })).toHaveCount(0);
  state = 'unavailable';
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.getByText('请在带有内嵌桌宠的 macOS 版云宝中调整这些设置。')).toBeVisible();
  await expect(page.getByRole('switch', { name: /专注模式/ })).toHaveCount(0);
  expect(writes).toEqual([]);
  state = 'ready';
  await page.reload();
  await expect(page.getByRole('combobox', { name: '开始语音', exact: true })).toHaveText('默认（Funk）');
  await expect(page.getByRole('combobox', { name: '回复完成', exact: true })).toHaveText('静音');
  await expect(page.getByRole('combobox', { name: '出错提示', exact: true })).toHaveText('/tmp/custom.aiff');
  await page.getByRole('switch', { name: /专注模式/ }).click();
  const save = page.locator('.g2-settings-section').filter({ has: page.getByRole('combobox', { name: '开始语音', exact: true }) }).getByRole('button').last();
  await save.click();
  await expect(page.getByText('部分桌宠设置未保存，请核对后重试。')).toBeVisible();
  await expect(save).toBeEnabled();
  expect(writes).toEqual([{ companionFocusMode: true }]);
  reject = false;
  await save.click();
  await expect(save).toBeDisabled();
  expect(writes).toEqual([{ companionFocusMode: true }, { companionFocusMode: true }]);
  await expect(page.getByRole('button', { name: '基础云宝' })).toHaveAttribute('aria-pressed', 'true');
  const gallery = page.locator('.g2-ctyun-settings__gallery');
  for (const width of [680, 452, 292]) {
    await gallery.evaluate((el, width) => { el.style.width = width + 'px'; }, width);
    const layout = await gallery.locator('button').evaluateAll(nodes => {
      const rows = new Map<number, number>();
      let narrowest = Infinity;
      for (const n of nodes) {
        const {y, width} = n.getBoundingClientRect();
        rows.set(y, (rows.get(y) ?? 0) + 1);
        narrowest = Math.min(narrowest, width);
      }
      return {counts:[...rows.values()], narrowest};
    });
    expect.soft(Math.min(...layout.counts)).toBeGreaterThan(1);
    expect.soft(layout.narrowest).toBeGreaterThanOrEqual(44);
    if (width === 680) expect.soft(layout.counts).toEqual([11]);
  }
  await gallery.evaluate(el => el.style.removeProperty('width'));
  await page.getByRole('button', { name: '云息云宝' }).click();
  await expect(gallery.locator('[aria-pressed="true"]')).toHaveCount(1);
  await expect(gallery.getByRole('button', { name:'云息云宝' }).locator('svg')).toBeVisible();
  await page.getByRole('switch', { name: /减少桌宠动效/ }).click();
  await save.click();
  await expect(save).toBeDisabled();
  expect(writes.at(-1)).toEqual({ ctyunForm: 'f_04', quietMode: true });
});

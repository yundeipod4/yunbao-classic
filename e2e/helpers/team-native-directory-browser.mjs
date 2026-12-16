import { expect } from '@playwright/test';
import { join } from 'node:path';

/** Native definitions created through the real authoring port, not browser mocks. */
export async function prepareNativeTeam({ page, evidence }) {
  await page.getByTestId('nav-experts').click();
  const library = page.getByRole('region', { name: '专家集合' });
  const waitForLibrary = async () => {
    await library.getByRole('button', { name: '集合更多操作', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: '刷新', exact: true })).toBeEnabled();
    await page.keyboard.press('Escape');
  };
  await waitForLibrary();
  await library.getByRole('button', { name: '云宝交付专家', exact: true }).click();
  const reader = page.locator('.g2-expert-definition');
  await expect(reader.getByRole('button', { name: '召唤', exact: true })).toBeEnabled();
  await expect(reader.getByRole('button', { name: '编辑', exact: true })).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await expect(reader.locator('details[open]')).toHaveCount(0);
  await expect(reader.getByText('ROLE_member: use the exact Skill key', { exact: false })).toBeHidden();
  const cardSurfaces = await library.locator('.g2-expert-card .ui-card__body').evaluateAll(elements => elements.map(element => getComputedStyle(element).backgroundImage));
  expect(cardSurfaces.length).toBeGreaterThanOrEqual(3);
  expect(new Set(cardSurfaces)).toEqual(new Set(['none']));
  const type = await library.locator('.g2-expert-card__inspect').first().evaluate(element => ({
    title: getComputedStyle(element.querySelector('strong')).fontWeight,
    description: getComputedStyle(element.querySelector('.g2-expert-card__description')).fontWeight,
    tag: getComputedStyle(element.querySelector('.g2-expert-tags span')).fontWeight,
    titleToken: getComputedStyle(element).getPropertyValue('--yunbao-g2-weight-section').trim(),
    regularToken: getComputedStyle(element).getPropertyValue('--weight-regular').trim(),
  }));
  expect(type.title).toBe(type.titleToken);
  expect(Number(type.title)).toBeGreaterThan(Number(type.description));
  expect(type.description).toBe(type.regularToken);
  expect(type.tag).toBe(type.regularToken);
  await page.screenshot({ path: join(evidence, 'native-definition.png') });
  const fullRole = reader.locator('summary').filter({ hasText: '完整角色正文' });
  await fullRole.focus();
  await fullRole.press('Enter');
  await expect(reader).toContainText('ROLE_member: use the exact Skill key');
  await reader.getByText('模型与来源', { exact: true }).click();
  await expect(reader).toContainText('kimi-k3');
  await expect(reader.locator('dd')).toContainText(['kimi-k3', '低', '修订 1']);
  const title = await library.getByRole('heading', { name: '专家', exact: true }).boundingBox();
  const close = await library.getByRole('button', { name: '返回对话', exact: true }).boundingBox();
  expect(Math.abs(title.y + title.height / 2 - close.y - close.height / 2)).toBeLessThan(1);
  const header = await library.locator('.g2-expert-catalog__header').boundingBox();
  const actions = await library.getByRole('button', { name: '集合更多操作', exact: true }).boundingBox();
  expect(actions.y + actions.height).toBeLessThanOrEqual(header.y + header.height);
  expect(await library.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: join(evidence, 'native-definition-expanded.png') });
  await fullRole.press('Enter');
  await reader.getByText('模型与来源', { exact: true }).click();
  await page.setViewportSize({ width: 480, height: 620 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await reader.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await reader.locator('.g2-expert-definition__body').evaluate(element => { element.scrollTop = 0; });
  await page.screenshot({ path: join(evidence, 'native-definition-narrow.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.locator('.g2-workspace-panel.is-open .g2-workspace-panel-tab__close').click();
  // Change the actual product preference, not an injected screenshot-only theme.
  for (const theme of ['dark', 'light']) {
    await page.getByTestId('nav-settings').click();
    await page.getByTestId('settings-nav-appearance').click();
    await page.getByRole('tablist', { name: /Light\/Dark|明暗/ }).getByRole('tab', { name: theme === 'dark' ? /Dark|深色/ : /Light|浅色/ }).click();
    await page.locator('.g2-settings-region__header button').click();
    await page.getByTestId('nav-experts').click();
    await expect(page.locator('html')).toHaveAttribute('data-color-scheme', theme);
    await waitForLibrary();
    if (theme === 'light') break;
    await library.getByRole('button', { name: '云宝交付专家', exact: true }).click();
    await expect(reader.locator('details[open]')).toHaveCount(0);
    await page.screenshot({ path: join(evidence, 'native-definition-dark.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 480, height: 620 });
    expect(await reader.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await fullRole.focus();
    await fullRole.press('Enter');
    await expect(reader.getByText('ROLE_member: use the exact Skill key', { exact: false })).toBeVisible();
    await page.screenshot({ path: join(evidence, 'native-definition-narrow-dark.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.locator('.g2-workspace-panel.is-open .g2-workspace-panel-tab__close').click();
  }
  // The existing single-expert actions stay reachable while long definitions scroll.
  await library.getByRole('button', { name: '云宝全栈交付专家', exact: true }).click();
  const useOnce = reader.getByRole('button', { name: '本次使用', exact: true });
  await expect(useOnce).toBeEnabled();
  await page.screenshot({ path: join(evidence, 'legacy-definition.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 480, height: 620 });
  await fullRole.focus();
  await fullRole.press('Enter');
  await reader.locator('.g2-expert-definition__body').evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(useOnce).toBeInViewport();
  expect(await reader.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: join(evidence, 'legacy-definition-narrow.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.locator('.g2-workspace-panel.is-open .g2-workspace-panel-tab__close').click();
  await library.getByRole('tab', { name: '专家团', exact: true }).click();
  await library.getByRole('button', { name: '原生证据团队', exact: true }).click();
  const detail = library.locator('.g2-team-detail');
  await expect(detail.getByRole('button', { name: '云宝交付专家', exact: true })).toBeVisible();
  await expect(detail.locator('.g2-team-detail__relations')).toBeHidden();
  await expect(detail.getByText('最大并发', { exact: true })).toBeHidden();
  const avatar = detail.locator('.g2-team-detail__purpose .g2-expert-avatar');
  await expect(avatar).toHaveAttribute('data-form', 'base');
  await expect(avatar.locator('img')).toBeVisible();
  await expect.poll(() => avatar.locator('img').evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
  await page.screenshot({ path: join(evidence, 'native-team-detail.png') });

  // Save the actual Project Team, retaining its native Expert and Runtime refs.
  await detail.getByRole('button', { name: '编辑团队', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '编辑专家团', exact: true });
  await editor.getByRole('textbox', { name: '团队名称', exact: true }).fill('原生证据团队（复核）');
  const receipt = page.waitForResponse(response => response.url().endsWith('/api/expert-teams/library') && response.request().method() === 'POST');
  await editor.getByRole('button', { name: '保存修改', exact: true }).click();
  const saved = await (await receipt).json();
  expect(saved.revision).toBe(2);
  expect(saved.teams[0].missingRefs).toEqual([]);
  expect(saved.experts.find(item => item.name === '云宝交付专家').runtime).toMatchObject({ providerId: 'connection-b', model: 'kimi-k3', thinkingLevel: 'low' });
  await expect(editor).toHaveCount(0);
  await detail.getByRole('button', { name: '准备任务', exact: true }).click();
  const preparation = page.getByRole('dialog', { name: '组队完成任务', exact: true });
  await expect(preparation.getByLabel('云宝交付专家的模型', { exact: true })).toContainText('kimi-k3');
  await expect(preparation.getByLabel('云宝交付专家的模型', { exact: true })).toContainText('思考 低');
  await expect(preparation.getByRole('combobox', { name: '协调专家的模型', exact: true })).toHaveCount(0);
  await expect(preparation.getByText('云宝研发专家', { exact: true })).toHaveCount(0);
  await expect(preparation.getByText('调整为临时组队', { exact: true })).toHaveCount(0);
  await expect(preparation.getByRole('button', { name: '准备任务', exact: true })).toBeEnabled();
  await page.setViewportSize({ width: 480, height: 620 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(preparation.getByRole('button', { name: '准备任务', exact: true })).toBeInViewport();
  expect(await preparation.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: join(evidence, 'native-preparation-narrow.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 1280, height: 850 });
  return preparation;
}

import { expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Same App, API and native Project as the following delivery; only fixture
 * deletion uses HTTP setup. Repair itself is entirely user-facing interaction. */
export async function repairDeletedTeamMember({ page, base, evidence, library, card, savedRef, selectAppearance }) {
  const roles = (await (await page.request.get(`${base}/api/agents`)).json()).agents;
  const original = roles.find(role => role.id === 'member');
  const { pragmaResourceId, ...copy } = original;
  const created = await page.request.put(`${base}/api/agents/replacement`, { data: { agent: { ...copy, id: 'replacement' }, previous: null } });
  expect(created.ok(), await created.text()).toBe(true);
  const removed = await page.request.delete(`${base}/api/agents/member`, { data: { previous: original } });
  expect(removed.ok(), await removed.text()).toBe(true);
  await library.getByRole('button', { name: '集合更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '刷新', exact: true }).click();
  await expect(card.getByRole('button', { name: '准备任务', exact: true })).toBeDisabled();
  await expect(library.getByRole('button', { name: '修复引用', exact: true })).toHaveCount(2);
  const repair = page.getByRole('dialog', { name: '修复团队引用', exact: true });
  const selector = repair.getByRole('combobox', { name: '替换成员 1', exact: true });
  const publications = [];
  let written;
  await page.route('**/api/expert-teams/library', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    publications.push(route.request().postDataJSON());
    if (publications.length !== 1) return route.continue();
    const response = await route.fetch();
    expect(response.ok(), await response.text()).toBe(true);
    written = await response.json();
    await route.abort('failed');
  });
  for (const theme of ['light', 'dark']) {
    await selectAppearance(theme, theme === 'light' ? /Light|浅色/ : /Dark|深色/);
    await card.getByRole('button', { name: '修复引用', exact: true }).click();
    // A new expert has exactly the same name, but is never selected by name.
    await expect(selector).toHaveText('选择替换专家');
    await expect(repair.getByRole('button', { name: '保存修复', exact: true })).toBeDisabled();
    await selector.click();
    await expect(page.getByRole('option', { name: '云宝研发专家', exact: true })).toBeDisabled();
    await page.getByRole('option', { name: '移除此成员', exact: true }).click();
    await expect(repair.getByText('至少保留一位成员，请选择替换专家。', { exact: true })).toBeVisible();
    await selector.focus();
    await selector.press('Enter');
    await page.getByRole('option', { name: '云宝全栈交付专家', exact: true }).click();
    await repair.getByText('原引用', { exact: true }).click();
    await expect(repair.getByText(`expert:${pragmaResourceId}`, { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 480, height: 620 });
    await expect(repair.getByRole('button', { name: '保存修复', exact: true })).toBeInViewport();
    expect(await repair.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: join(evidence, `team-repair-${theme}.png`), animations: 'disabled' });
    await page.setViewportSize({ width: 1280, height: 850 });
    if (theme === 'light') {
      await repair.getByRole('button', { name: '取消', exact: true }).click();
      expect(publications).toEqual([]);
      await expect(card.getByRole('button', { name: '准备任务', exact: true })).toBeDisabled();
    }
  }
  // This write uses the real SDK; wait for its deliberately lost receipt,
  // not a five-second UI assertion while the transaction is still running.
  const lostReceipt = page.waitForEvent('requestfailed', { predicate: request => request.url().endsWith('/api/expert-teams/library') && request.method() === 'POST' });
  await repair.getByRole('button', { name: '保存修复', exact: true }).click();
  await lostReceipt;
  await expect(repair.getByRole('button', { name: '核对原修复请求', exact: true })).toBeEnabled();
  await expect(selector).toBeDisabled();
  const receipt = page.waitForResponse(response => response.url().endsWith('/api/expert-teams/library') && response.request().method() === 'POST');
  await repair.getByRole('button', { name: '核对原修复请求', exact: true }).click();
  const response = await receipt;
  expect(response.ok(), await response.text()).toBe(true);
  const value = await response.json();
  expect(publications).toHaveLength(2);
  expect(publications[0]).toEqual(publications[1]);
  expect(publications[0].repair_refs).toEqual({ [`expert:${pragmaResourceId}`]: 'replacement' });
  expect(value).toEqual(written);
  expect(value.savedRef).toBe(savedRef);
  expect(value.revision).toBe(4);
  const fixed = value.teams.find(team => team.source.ref === savedRef);
  const untouched = value.teams.find(team => team.source.ref !== savedRef);
  expect(fixed.collaboration).toEqual({ spawn: { replacement: ['lead'] }, interact: { replacement: ['replacement'] }, maxConcurrency: 3, maxDepth: 4 });
  expect(fixed.contextSources[0]).toMatchObject({ mode: 'whitelist', expertIds: ['replacement'] });
  expect(untouched.missingRefs).toEqual([`expert:${pragmaResourceId}`]);
  await expect(repair).toHaveCount(0);
  await expect(library.locator('p[role="status"]')).toHaveText('已修复原团队引用，已接受的任务保持原配置。');
  await expect(card.getByRole('button', { name: '准备任务', exact: true })).toBeEnabled();
  await expect(library.getByRole('button', { name: '修复引用', exact: true })).toHaveCount(1);
  await page.unroute('**/api/expert-teams/library');
  await writeFile(join(evidence, 'repair-receipt.json'), JSON.stringify({ publications, value }, null, 2));
  return value;
}

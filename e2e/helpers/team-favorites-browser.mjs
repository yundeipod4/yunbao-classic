import { expect } from '@playwright/test';
import { join } from 'node:path';

/** Runs inside the continuous native delivery story, against the same real
 * Project and preferences. Only an intentional failed write is intercepted. */
export async function useSavedTeamFavorites({ page, base, evidence, library, savedLibrary, selectAppearance, mutations }) {
  const saved = savedLibrary.teams.find(team => team.name === '证据核查团队');
  const broken = savedLibrary.teams.find(team => team.name === '证据核查团队 副本');
  const target = { kind: 'team', projectId: saved.source.projectId, ref: saved.source.ref };
  const preferences = async () => {
    const response = await page.request.get(`${base}/api/preferences`);
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  await library.getByRole('tab', { name: '专家', exact: true }).click();
  await library.locator(`[data-expert-id="${saved.coordinatorId}"]`).getByRole('button', { name: '设为常用', exact: true }).click();
  await expect(library.locator(`[data-expert-id="${saved.coordinatorId}"]`).getByRole('button', { name: '移出常用', exact: true })).toBeVisible();
  await library.getByRole('tab', { name: '专家团', exact: true }).click();
  const add = library.getByRole('button', { name: '设为常用 证据核查团队', exact: true });
  const remove = library.getByRole('button', { name: '移出常用 证据核查团队', exact: true });
  await add.click();
  await expect(remove).toHaveAttribute('aria-pressed', 'true');
  const before = (await preferences()).expert_shortcuts;
  expect(before).toEqual([{ kind: 'expert', id: saved.coordinatorId }, target]);
  await page.route('**/api/preferences/expert-shortcuts', route => route.fulfill({ status: 500, json: { detail: { message: '测试：偏好暂不可写' } } }));
  await remove.click();
  await expect(library.locator('.g2-banner-danger')).toContainText('测试：偏好暂不可写');
  await expect(remove).toHaveAttribute('aria-pressed', 'true');
  expect((await preferences()).expert_shortcuts).toEqual(before);
  await page.unroute('**/api/preferences/expert-shortcuts');
  await remove.click();
  await expect(add).toBeVisible();
  await add.click();
  await expect(remove).toBeVisible();
  await library.getByRole('button', { name: '设为常用 证据核查团队 副本', exact: true }).click();
  await expect(library.getByRole('button', { name: '移出常用 证据核查团队 副本', exact: true })).toBeVisible();
  await library.getByRole('button', { name: '我的常用', exact: true }).click();
  await expect(library.locator('.g2-expert-grid .g2-expert-card')).toHaveCount(2);
  await library.getByRole('button', { name: '返回对话', exact: true }).click();
  // A persisted unsent draft keeps its original ID and materials on refresh.
  const input = page.getByTestId('chat-input');
  await input.fill('保留这份首页草稿，不自动发送。');
  await page.locator('[data-input-owner="g2-composer-file-picker"]').setInputFiles({
    name: '科研依据.txt', mimeType: 'text/plain', buffer: Buffer.from('仅供草稿恢复核对，不执行。'),
  });
  const originalDraftId = await page.locator('[data-composer-run-id]').getAttribute('data-composer-run-id');
  await page.reload();
  await expect(page.locator('[data-composer-run-id]')).toHaveAttribute('data-composer-run-id', originalDraftId);
  await expect(input).toHaveValue('保留这份首页草稿，不自动发送。');
  await expect(page.locator('.g2-composer-attachment-list').getByText('科研依据.txt', { exact: true })).toBeVisible();
  const shortcuts = page.locator('.g2-home-shortcuts');
  const teamTile = shortcuts.locator(`[data-home-team-ref="${saved.source.ref}"]`);
  await expect(teamTile).toBeEnabled();
  await expect(shortcuts.locator(`[data-home-team-ref="${broken.source.ref}"]`)).toBeDisabled();
  expect(await shortcuts.locator('[data-home-expert-id], [data-home-team-ref]').evaluateAll(elements => elements.map(element => element.dataset.homeExpertId ?? element.dataset.homeTeamRef)))
    .toEqual([saved.coordinatorId, saved.source.ref, broken.source.ref]);
  const noExecution = mutations.length;
  await teamTile.click();
  const preparation = page.getByRole('dialog', { name: '组队完成任务', exact: true });
  await expect(preparation.getByRole('combobox', { name: '本次权限', exact: true })).toHaveText('只读核查');
  await expect(preparation.getByRole('textbox', { name: '业务依据 文件路径', exact: true })).toHaveValue('');
  await preparation.getByRole('button', { name: '取消', exact: true }).click();
  await expect(input).toHaveValue('保留这份首页草稿，不自动发送。');
  expect(mutations.length).toBe(noExecution);
  // Home and Dock use the same target, not a coordinator-only summon.
  const trigger = page.locator('.g2-composer-configuration .g2-expert-trigger');
  await trigger.click();
  const menu = page.getByRole('menu', { name: '选择专家', exact: true });
  const menuTeam = menu.getByRole('menuitem', { name: /^证据核查团队\s*专家团 · 准备任务$/ });
  await expect(menuTeam).toBeEnabled();
  await menuTeam.focus();
  await menuTeam.press('Enter');
  await expect(preparation.getByRole('combobox', { name: '协调专家', exact: true })).toBeDisabled();
  await preparation.getByRole('button', { name: '取消', exact: true }).click();
  await expect(input).toHaveValue('保留这份首页草稿，不自动发送。');
  expect(mutations.length).toBe(noExecution);
  for (const theme of ['light', 'dark']) {
    await selectAppearance(theme, theme === 'light' ? /Light|浅色/ : /Dark|深色/);
    // The shared theme helper deliberately returns to the team collection.
    await library.getByRole('button', { name: '返回对话', exact: true }).click();
    await page.setViewportSize({ width: 1280, height: 850 });
    await expect(teamTile).toBeEnabled();
    await expect(teamTile).toBeInViewport();
    await page.screenshot({ path: join(evidence, `team-favorites-home-${theme}.png`), animations: 'disabled' });
    await page.setViewportSize({ width: 480, height: 620 });
    await teamTile.scrollIntoViewIfNeeded();
    expect(await shortcuts.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: join(evidence, `team-favorites-narrow-${theme}.png`), animations: 'disabled' });
    await page.setViewportSize({ width: 1280, height: 850 });
  }
  await input.fill('');
  await page.getByRole('button', { name: 'Remove 科研依据.txt', exact: true }).click();
  await page.getByTestId('nav-experts').click();
  await library.getByRole('tab', { name: '专家团', exact: true }).click();
  await library.getByRole('button', { name: '移出常用 证据核查团队 副本', exact: true }).click();
  await expect(library.getByRole('button', { name: '设为常用 证据核查团队 副本', exact: true })).toBeVisible();
  expect((await preferences()).expert_shortcuts).toEqual(before);
  const current = await (await page.request.get(`${base}/api/expert-teams/library`)).json();
  expect(current.revision).toBe(savedLibrary.revision);
  expect(current.teams.find(team => team.source.ref === saved.source.ref)).toEqual(saved);
}

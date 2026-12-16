import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Agent } from '../../types';
import type { ExpertControls } from '../../services/expertPresentation';
import { NewTaskExpertShortcuts } from './NewTaskExpertShortcuts';

const role = (id: string, extra: Partial<Agent> = {}): Agent => ({
  id, name: `专家 ${id}`, description: '业务判断', markdownDoc: '## 判断\n明确目标',
  avatar: 'yunbao-form:f_05', lastModified: '', skills: [], deliverables: [], profileKind: 'expert', ...extra,
});
const base: ExpertControls = {
  scope: 'unsent', agents: [], favoriteIds: [], skillKeys: [], selectedId: null,
  running: false, loading: false, busy: false, error: null, notice: null, disabledReason: null,
  onRefresh: vi.fn(), onSelect: vi.fn(), onFavorite: vi.fn(), onInspect: vi.fn(), onBrowse: vi.fn(),
};
const render = (overrides: Partial<ExpertControls> = {}) => renderToStaticMarkup(<NewTaskExpertShortcuts controls={{ ...base, ...overrides }} language="zh" />);

describe('new task expert shortcuts are a view of original favorites', () => {
  it('shows at most five favorites, in their original deduplicated order, plus the collection', () => {
    const html = render({ agents: ['a', 'b', 'c', 'd', 'e', 'f'].map(id => role(id)), favoriteIds: ['b', 'a', 'b', 'c', 'd', 'e', 'f'], selectedId: 'f' });
    expect([...html.matchAll(/data-home-expert-id="([^"]+)"/gu)].map(match => match[1])).toEqual(['b', 'a', 'c', 'd', 'e']);
    expect(html).toContain('全部专家 · 常用 6');
    expect(html.match(/g2-home-expert-tile/g)).toHaveLength(5);
    expect(html).not.toContain('aria-pressed="true"');
  });
  it('does not auto-add the selected role or turn empty preferences into sample favorites', () => {
    const html = render({ agents: [role('a')], selectedId: 'a' });
    expect(html).not.toContain('data-home-expert-id');
    expect(html).toBe('');
    expect(base.onSelect).not.toHaveBeenCalled();
    expect(base.onFavorite).not.toHaveBeenCalled();
  });
  it('keeps unavailable identities and the exact missing Skill reason without substituting a role', () => {
    const html = render({ agents: [role('need', { skills: ['exact/method'], skillUsage: { 'exact/method': { required: true, when: '执行时' } } })], favoriteIds: ['deleted', 'need'] });
    expect(html).toContain('data-home-expert-id="deleted"');
    expect(html).toContain('专家已删除或不可用');
    expect(html).toContain('缺少必要技能：exact/method');
    expect((html.match(/disabled=""/gu) ?? [])).toHaveLength(2);
  });
  it.each([{ supportsExperts: false }, { busy: true }, { disabledReason: '当前使用工作流' }])('cannot select through another unavailable execution path: %j', state => {
    const html = render({ agents: [role('a')], favoriteIds: ['a'], selectedId: 'a', ...state });
    expect((html.match(/disabled=""/gu) ?? [])).toHaveLength(1);
    if (state.supportsExperts === false) expect(html).not.toContain('aria-pressed="true"');
    expect(html).toContain('浏览专家');
  });
  it('keeps selection feedback and failure visible', () => {
    const html = render({ agents: [role('a')], favoriteIds: ['a'], selectedId: 'a', error: '选择保存失败', notice: '草稿已保留' });
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('data-size="shortcut"');
    expect(html).toContain('role="alert">选择保存失败');
    expect(html).toContain('role="status">草稿已保留');
  });
  it('keeps a prepared favorite recognizable during a library refresh without enabling another preparation', () => {
    const source = { projectId: 'workmethods' as const, ref: 'expert:2222222222222222', revision: 3 };
    const id = 'pragma:workmethods:' + source.ref;
    const html = render({ loading: true, teamsLoading: true,
      shortcuts: [{ kind: 'project-expert', projectId: source.projectId, ref: source.ref }],
      teamLibrary: { projectId: source.projectId, revision: 3, teams: [], experts: [{
        ...role(id), projectSource: source, scope: '核对证据', profileKind: 'expert', deliverables: [],
        runtime: null, configurationIssue: null,
      }] },
      teamTask: { executorKind: 'expert', source, coordinator: { expertId: id, modelId: 'm' },
        members: [], workspaceId: 'research', instructions: '' },
    });
    expect(html).toContain('disabled=""');
    expect(html).toContain('专家 · 已准备');
    expect(html).not.toContain('不可用');
  });
});

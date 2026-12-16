import { describe, expect, it } from 'vitest';
import type { Agent } from '../types';
import { expertDefinitionSections, expertMethodIssue, workMethodMenuEntries, filterExperts } from './expertPresentation';

const expert = (id: string, extra: Partial<Agent> = {}): Agent => ({
  id, name: `专家 ${id}`, description: '业务判断', markdownDoc: '规则',
  avatar: 'yunbao-form:f_00', lastModified: '', deliverables: [], profileKind: 'expert', ...extra,
});

describe('expert presentation does not reinterpret execution or favorites', () => {
  it('keeps the selected nonfavorite once and preserves favorite order and deleted identities', () => {
    const agents = [expert('a'), expert('b'), expert('executor', { profileKind: 'execution' })];
    expect(workMethodMenuEntries({ agents, favoriteIds: ['b', 'gone', 'b'] }, 'a').map(item => item.target))
      .toEqual(['a', 'b', 'gone'].map(id => ({ kind: 'expert', id })));
    expect(workMethodMenuEntries({ agents, favoriteIds: ['a', 'b'] }, 'a')).toHaveLength(2);
    expect(workMethodMenuEntries({ agents, favoriteIds: ['executor'] }, null)[0].agent).toBeUndefined();
  });
  it('searches real descriptions and tags, excludes old execution profiles, and filters favorites without selecting', () => {
    const agents = [expert('a', { tags: ['云方案'] }), expert('b'), expert('c', { profileKind: undefined })];
    expect(filterExperts(agents, '云方案', false, [])).toEqual([agents[0]]);
    expect(filterExperts(agents, '', true, ['b'])).toEqual([agents[1]]);
  });
  it('distinguishes unknown registry, missing required, optional and no binding', () => {
    const role = expert('a', { skills: ['exact/key'], skillUsage: { 'exact/key': { required: true, when: '分析时' } } });
    expect(expertMethodIssue(role, null)).toContain('尚未核对');
    expect(expertMethodIssue(role, [])).toContain('exact/key');
    expect(expertMethodIssue(role, ['other/key'])).toContain('exact/key');
    expect(expertMethodIssue(role, ['exact/key'])).toBeNull();
    expect(expertMethodIssue(expert('b', { skills: ['optional'] }), [])).toBeNull();
    expect(expertMethodIssue(expert('c'), null)).toBeNull();
  });
  it('projects explicit definition chapters without inventing summaries for legacy prose', () => {
    const role = expert('a', { markdownDoc: '# 角色\n\n## 适用任务\n业务范围\n\n## 关键判断\n先核查事实\n\n### 取舍\n保留证据\n\n## 验证方式\n实际测试\n' });
    expect(expertDefinitionSections(role)).toEqual({ purpose: '业务范围', approach: '先核查事实\n\n### 取舍\n保留证据', verification: '实际测试' });
    expect(expertDefinitionSections(expert('b', { markdownDoc: '没有标题的旧定义' }))).toEqual({});
    expect(expertDefinitionSections(expert('c', { markdownDoc: '```md\n## 验证方式\n这是代码示例\n```' }))).toEqual({});
  });
});

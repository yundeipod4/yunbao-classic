import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectExpert } from '@yunbao/workstation-shared-types';
import type { Agent } from '../../types';
import type { ExpertControls } from '../../services/expertPresentation';
import { ExpertDefinitionPanel } from './ExpertDefinitionPanel';
import { ExpertAvatar } from '../ExpertAvatar';
import { ExpertCatalog } from '../ExpertCatalog';

const role: Agent = { id: 'role', name: '云宝全栈交付专家', profileKind: 'expert', description: '业务链路与集成结果',
  avatar: 'yunbao-form:f_05', markdownDoc: '## 适用任务\n业务链路核查与交付\n\n## 关键判断\n先取证，再实施。\n\n## 验证方式\n实际运行。', lastModified: '', deliverables: [], skills: ['exact/key'] };
const controls: ExpertControls = { scope: 'task', agents: [role], selectedId: undefined, favoriteIds: [], skillKeys: [],
  running: false, busy: false, loading: false, error: null, notice: null, disabledReason: null,
  onRefresh: vi.fn(), onFavorite: vi.fn(), onInspect: vi.fn(), onBrowse: vi.fn(), onSelect: vi.fn(), onUseNewChat: vi.fn() };

describe('expert definition uses one live identity and explicit actions', () => {
  it('offers independent copies for packaged experts without edit/delete or changing summon', () => {
    const builtin = { ...role, builtin: true };
    const actions = { ...controls, agents: [builtin], skillKeys: ['exact/key'], onEdit: vi.fn(), onDelete: vi.fn() };
    const detail = renderToStaticMarkup(<ExpertDefinitionPanel agent={builtin} controls={actions} />);
    expect(detail).toContain('内置专家 · 原稿只读');
    expect(detail).toContain('aria-label="更多专家操作"');
    expect(detail).not.toContain('>编辑<');
    const cards = renderToStaticMarkup(<ExpertCatalog controls={actions} onClose={vi.fn()} />);
    expect(cards).toContain(`aria-label="更多操作：${role.name}"`);
    expect(cards).not.toContain(`aria-label="删除 ${role.name}"`);
    expect(cards).not.toContain(`aria-label="编辑 ${role.name}"`);
    expect(cards).toContain('>本次使用<');
    expect(cards).toContain('aria-label="设为常用"');
  });
  it('starts with readable chapters and leaves the full protocol collapsed', () => {
    const html = renderToStaticMarkup(<ExpertDefinitionPanel agent={role} controls={controls} />);
    expect(html).toContain('能帮你做什么');
    expect(html).toContain('怎样做');
    expect(html).toContain('如何核对结果');
    expect(html).toMatch(/<details class="g2-expert-definition__disclosure"><summary>.*?完整角色正文.*?<\/summary>/u);
    expect(html).not.toContain('<details open');
    expect(html).toContain('aria-label="更多专家操作"');
    expect(html).toMatch(/<details class="g2-expert-definition__disclosure"><summary>.*?工作方法与核验.*?<\/summary>/u);
    expect(html).toContain('data-form="f_05"');
    expect(html).toContain('g2-expert-definition__identity');
    expect(html.indexOf('g2-expert-definition__identity')).toBeLessThan(html.indexOf('能帮你做什么'));
    expect(html.indexOf('使用的方法')).toBeLessThan(html.indexOf('完整角色正文'));
  });
  it('refreshes by ID and keeps deleted definitions readable without active summon actions', () => {
    expect(renderToStaticMarkup(<ExpertDefinitionPanel agent={role} controls={{ ...controls, agents: [{ ...role, description: '已更新说明' }] }} />))
      .toContain('已更新说明');
    const deleted = renderToStaticMarkup(<ExpertDefinitionPanel agent={role} controls={{ ...controls, agents: [] }} />);
    expect(deleted).toContain('专家已删除或不可用');
    expect(deleted).toContain('先取证，再实施');
    expect(deleted).not.toContain('>本次使用<');
  });
  it('reads real tags and exact registry labels while retaining binding identity and usage conditions', () => {
    const html = renderToStaticMarkup(<ExpertDefinitionPanel agent={{ ...role, tags: ['业务核查'],
      skillUsage: { 'exact/key': { required: true, when: '需要核对来源时使用' } } }}
      controls={{ ...controls, agents: [], error: '暂时保留已读定义', skillCatalog: [
        { key: 'other/key', label: '不能按近似键替代', desc: '其他能力' },
        { key: 'exact/key', label: '材料核对', desc: '注册表简介' },
      ] }} />);
    expect(html).toContain('业务核查');
    expect(html).toContain('材料核对');
    expect(html).toContain('exact/key');
    expect(html).toContain('需要核对来源时使用');
    expect(html).not.toContain('不能按近似键替代');
    expect(html).not.toContain('注册表简介');
    expect(html).toContain('<footer class="g2-expert-definition__actions">');
  });
  it('does not duplicate the introduction or invent questions when no dedicated chapters exist', () => {
    const html = renderToStaticMarkup(<ExpertDefinitionPanel agent={{ ...role, skills: [], markdownDoc: '直接保留原始角色正文。' }} />);
    expect(html.match(/业务链路与集成结果/gu)).toHaveLength(1);
    expect(html).not.toContain('能帮你做什么');
    expect(html).not.toContain('试试这样问');
    expect(html).not.toContain('使用的方法');
  });
  it('uses the original Yunbao form across avatar sizes without depending on the expert name', () => {
    for (const size of ['card', 'detail', 'menu', 'dock'] as const) {
      const html = renderToStaticMarkup(<ExpertAvatar agent={role} size={size} />);
      expect(html).toContain('data-form="f_05"');
      expect(html).toContain(`data-size="${size}"`);
    }
    expect(renderToStaticMarkup(<ExpertAvatar agent={{ ...role, avatar: '' }} />)).toContain('data-form="base"');
  });
  it('keeps an imported business introduction once and uses its existing purpose chapter', () => {
    const native: ProjectExpert = { ...role, profileKind: 'expert', scope: role.description, deliverables: ['科研核验记录'],
      projectSource: { projectId: 'workmethods', revision: 1, ref: 'expert:0123456789abcdef' },
      runtime: null, configurationIssue: null };
    const html = renderToStaticMarkup(<ExpertDefinitionPanel agent={native} />);
    expect(html).toContain('科研核验记录');
    expect(html.match(/业务链路与集成结果/gu)).toHaveLength(1);
    expect(html).toContain('能帮你做什么');
    expect(html).toContain('业务链路核查与交付');
    const distinct = renderToStaticMarkup(<ExpertDefinitionPanel agent={{ ...native, scope: '独立的职责范围' }} />);
    expect(distinct).toContain('独立的职责范围');
    const unstructured = renderToStaticMarkup(<ExpertDefinitionPanel agent={{ ...native, markdownDoc: '原始角色正文' }} />);
    expect(unstructured.match(/业务链路与集成结果/gu)).toHaveLength(1);
    expect(unstructured).not.toContain('能帮你做什么');
  });
});

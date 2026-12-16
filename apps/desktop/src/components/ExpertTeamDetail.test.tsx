import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Agent, SavedExpertTeam } from '@yunbao/workstation-shared-types';
import { ExpertTeamDetail } from './ExpertTeamDetail';

const lead: Agent = { id: 'lead', name: '协调专家', profileKind: 'expert', description: '核对证据',
  avatar: 'yunbao-form:f_05', markdownDoc: '', lastModified: '', deliverables: [], skills: [] };
const member: Agent = { ...lead, id: 'member', name: '实施专家' };
const team: SavedExpertTeam = { source: { projectId: 'workmethods', revision: 4, ref: 'team:3333333333333333' },
  name: '交付团队', description: '按证据交付', coordinatorId: 'lead', memberIds: ['member'], instructions: 'LAZY_WORKMETHOD_BODY', missingRefs: [],
  roleRefs: { coordinator: 'expert:1111111111111111', members: ['expert:2222222222222222'] },
  referenceView: { maxConcurrency: 3, maxDepth: 4, spawnRefs: {}, interactRefs: {}, contexts: [
    { ref: 'context-store:4444444444444444', name: '原始依据', namespace: 'evidence', required: true, kind: 'task-file',
      mode: 'whitelist', expertRefs: ['expert:2222222222222222'] },
  ] } };
const render = (value: SavedExpertTeam, agents = [lead, member]) => renderToStaticMarkup(<ExpertTeamDetail
  team={value} agents={agents} disabled={false} canPrepare titleRef={{ current: null }} onBack={vi.fn()}
  onPrepare={vi.fn()} onEdit={vi.fn()} onRepair={vi.fn()} onInspect={vi.fn()} />);

describe('original team scope is readable without opening its editor', () => {
  it('starts with purpose and people, not a selected permission panel', () => {
    const html = render(team);
    expect(html).toContain('按证据交付');
    expect(html).toContain('团队成员');
    expect(html).toContain('准备任务');
    expect(html).toContain('运行与来源');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('可委派给');
    expect(html).not.toContain('可交互对象');
    expect(html).not.toContain('LAZY_WORKMETHOD_BODY');
  });
  it.each([
    ['all', '全体角色可见（含协调者）'],
    ['whitelist', '仅以下角色可见：实施专家'],
    ['blacklist', '排除以下角色：实施专家'],
  ] as const)('renders %s truthfully, without the upstream always-all summary', (mode, text) => {
    const context = { ...team.referenceView!.contexts[0], mode, expertRefs: mode === 'all' ? [] : team.roleRefs.members };
    const html = render({ ...team, referenceView: { ...team.referenceView!, contexts: [context] } });
    expect(html).toContain(text);
    if (mode !== 'all') expect(html).not.toContain('全体角色可见（含协调者）');
    if (mode === 'blacklist') expect(html).toContain('实际可见：协调专家');
    expect(html).not.toContain('LAZY_WORKMETHOD_BODY');
  });
  it('retains a missing member scope instead of identifying a same-named replacement', () => {
    const html = render({ ...team, memberIds: [''], missingRefs: team.roleRefs.members }, [lead, { ...member, id: 'replacement' }]);
    expect(html).toContain('仅以下角色可见：成员 1 不可用');
    expect(html).toContain('expert:2222222222222222');
    expect(html).not.toContain('实施专家');
  });
  it('does not invent coordinator permissions or visibility when the original projection is unavailable', () => {
    const html = render({ ...team, referenceView: undefined });
    expect(html).toContain('尚未取得原资料范围');
    expect(html).not.toContain('全体角色可见');
    expect(html).not.toContain('未授权任何对象');
  });
});

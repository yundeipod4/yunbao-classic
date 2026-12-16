import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expertShortcutKey, readExpertShortcuts, type SavedExpertTeam } from '@yunbao/workstation-shared-types';
import { fetchPreferences, saveWorkMethodShortcut } from './themeApi';
import { sidecarFetch } from './sidecarUrl';
import { teamShortcutIssue, workMethodMenuEntries, type ExpertControls } from './expertPresentation';
import { NewTaskExpertShortcuts } from '../components/chat/NewTaskExpertShortcuts';

vi.mock('./sidecarUrl', () => ({ SIDECAR_BASE: 'http://test', sidecarFetch: vi.fn() }));
afterEach(() => vi.resetAllMocks());
const expert = { kind: 'expert' as const, id: 'lead' };
const target = { kind: 'team' as const, projectId: 'workmethods' as const, ref: 'team:1111111111111111' };
const nativeTarget = { kind: 'project-expert' as const, projectId: 'workmethods' as const, ref: 'expert:2222222222222222' };
const team: SavedExpertTeam = { source: { projectId: target.projectId, ref: target.ref, revision: 5 }, name: '核查团队', description: '材料核查',
  coordinatorId: 'lead', memberIds: ['member'], instructions: '', missingRefs: [], roleRefs: { coordinator: 'expert:2222222222222222', members: ['expert:3333333333333333'] } };
const controls: ExpertControls = { scope: 'draft', agents: [{ id: 'lead', name: '协调专家', profileKind: 'expert', avatar: 'yunbao-form:f_00',
  markdownDoc: '', description: '按证据判断', skills: [], deliverables: [], lastModified: '' }], favoriteIds: ['lead'],
  shortcuts: [expert, target], selectedId: 'lead', teamLibrary: { projectId: 'workmethods', revision: 5, teams: [team] },
  skillKeys: [], running: false, busy: false, loading: false, error: null, notice: null, disabledReason: null,
  onRefresh: vi.fn(), onSelect: vi.fn(), onFavorite: vi.fn(), onPrepareTeam: vi.fn(), onInspect: vi.fn(), onBrowse: vi.fn() };

describe('expert and team favorites share identity without execution bindings', () => {
  it('reads legacy order and validates the typed response without falling back to stale IDs', async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ expert_shortcut_ids: ['b', 'b', 'a'] })));
    expect((await fetchPreferences()).expert_shortcuts).toEqual([{ kind: 'expert', id: 'b' }, { kind: 'expert', id: 'a' }]);
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ expert_shortcuts: [target, expert, target], expert_shortcut_ids: ['stale'] })));
    expect((await fetchPreferences()).expert_shortcuts).toEqual([target, expert]);
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ expert_shortcuts: null, expert_shortcut_ids: ['stale'] })));
    await expect(fetchPreferences()).rejects.toThrow('读取失败');
  });
  it.each([{ ...target, projectId: 'other' }, { ...target, ref: 'expert:1111111111111111' }, { ...target, revision: 2 }, { ...expert, id: ' lead ' },
    { ...nativeTarget, ref: target.ref }, { ...nativeTarget, revision: 2 }, { ...nativeTarget, projectId: 'other' }])('rejects malformed resource identity %j', item => {
    expect(() => readExpertShortcuts([item])).toThrow('身份无效');
  });
  it('keeps native expert identity separate from same-ID legacy roles and Team references', () => {
    expect(readExpertShortcuts([nativeTarget, target, expert, nativeTarget])).toEqual([nativeTarget, target, expert]);
    expect(expertShortcutKey(nativeTarget)).not.toBe(expertShortcutKey({ kind: 'expert', id: nativeTarget.ref }));
  });
  it('waits for an explicit saved list; does not attach model, workspace, permission or revision', async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ expert_shortcuts: [expert, target] })));
    expect(await saveWorkMethodShortcut(target, true)).toEqual([expert, target]);
    expect(sidecarFetch).toHaveBeenCalledWith('http://test/api/preferences/expert-shortcuts', expect.objectContaining({ body: JSON.stringify({ target, pinned: true }) }));
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response(JSON.stringify({ detail: { message: '不能写入偏好' } }), { status: 500 }));
    await expect(saveWorkMethodShortcut(target, false)).rejects.toThrow('不能写入偏好');
    vi.mocked(sidecarFetch).mockResolvedValueOnce(new Response('{}'));
    await expect(saveWorkMethodShortcut(target, false)).rejects.toThrow('读取失败');
  });
  it('preserves mixed order and the same team identity across rename and revision without same-name substitution', () => {
    const entries = workMethodMenuEntries({ ...controls, shortcuts: [target, expert, target] });
    expect(entries.map(item => item.target)).toEqual([target, expert]);
    expect(entries[0].team).toBe(team);
    const changed = { ...team, name: '新名称', source: { ...team.source, revision: 6 } };
    const next = workMethodMenuEntries({ ...controls, teamLibrary: { ...controls.teamLibrary!, teams: [changed] } });
    expect(next[1].team?.name).toBe('新名称');
    expect(next[1].key).toBe(entries[0].key);
    expect(expertShortcutKey({ kind: 'expert', id: target.ref })).not.toBe(expertShortcutKey(target));
    const missing = workMethodMenuEntries({ ...controls, teamLibrary: { ...controls.teamLibrary!, teams: [{ ...team, source: { ...team.source, ref: 'team:9999999999999999' } }] } });
    expect(missing[1].team).toBeUndefined();
    expect(teamShortcutIssue(controls, missing[1].team)).toContain('删除');
  });
  it('does not inherit single-expert CLI/workflow restrictions when preparing an independent team', () => {
    const html = renderToStaticMarkup(<NewTaskExpertShortcuts controls={{ ...controls, supportsExperts: false, disabledReason: '当前使用工作流' }} language="zh" />);
    expect((html.match(/disabled=""/gu) ?? [])).toHaveLength(1);
    expect(html).toContain('data-home-team-ref="team:1111111111111111"');
    expect(html).toContain('aria-label="准备任务 核查团队"');
    expect(controls.onPrepareTeam).not.toHaveBeenCalled();
    expect(controls.onSelect).not.toHaveBeenCalled();
  });
  it.each([{ teamsLoading: true }, { teamLibraryError: '离线' }, { teamLibrary: { ...controls.teamLibrary!, teams: [{ ...team, missingRefs: ['deleted'] }] } }])('disables stale/missing teams without dropping favorites: %j', state => {
    const html = renderToStaticMarkup(<NewTaskExpertShortcuts controls={{ ...controls, ...state }} language="zh" />);
    expect(html).toContain('核查团队');
    expect((html.match(/disabled=""/gu) ?? [])).toHaveLength(1);
  });
  it('does not label the previous single role as selected after a team has been prepared', () => {
    const html = renderToStaticMarkup(<NewTaskExpertShortcuts controls={{ ...controls, teamTask: {
      workspaceId: 'task-workspace', coordinator: { expertId: 'lead', modelId: 'model' }, members: [], instructions: '', source: team.source,
    } }} language="zh" />);
    expect((html.match(/aria-pressed="true"/gu) ?? [])).toHaveLength(1);
    expect(html).toContain('专家团 · 已准备');
  });
});

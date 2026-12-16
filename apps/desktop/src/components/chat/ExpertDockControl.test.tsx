import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ExpertControls } from '../../services/expertPresentation';
import { AcceptedExpertIdentity, ExpertDockControl } from './ExpertDockControl';
import { decodePragmaRuntime, type PragmaMissionRead } from '../../services/pragmaRuntimeDecoder';

const controls: ExpertControls = {
  scope: 'legacy', agents: [], favoriteIds: [], skillKeys: [], selectedId: undefined,
  running: false, loading: false, busy: false, error: null, notice: null, disabledReason: null,
  onRefresh: vi.fn(), onSelect: vi.fn(), onFavorite: vi.fn(), onInspect: vi.fn(), onBrowse: vi.fn(),
};
const previousExpert = { id: 'old-single', name: '原单专家', profileKind: 'expert' as const,
  description: '', markdownDoc: '', lastModified: '', avatar: 'cloud', deliverables: [] };

describe('expert dock reports the effective role without changing execution identity', () => {
  it('offers removal for a selected draft, never for an accepted native mission or CLI', () => {
    const selected = { ...controls, selectedId: previousExpert.id, agents: [previousExpert] };
    expect(renderToStaticMarkup(<ExpertDockControl controls={selected} />)).toContain('aria-label="移除专家"');
    for (const locked of [{ runtimeSource: { executorKind: 'expert' as const } }, { supportsExperts: false }]) {
      expect(renderToStaticMarkup(<ExpertDockControl controls={{ ...selected, ...locked }} />)).not.toContain('aria-label="移除专家"');
    }
    expect(renderToStaticMarkup(<ExpertDockControl controls={controls} />)).not.toContain('aria-label="移除专家"');
  });
  it('can remove a prepared team but locks removal while selection is busy', () => {
    const team: ExpertControls = { ...controls, teamTask: { workspaceId: 'research', coordinator: { expertId: 'research', modelId: 'model' }, members: [], instructions: '' } };
    expect(renderToStaticMarkup(<ExpertDockControl controls={team} />)).toContain('aria-label="移除专家团"');
    const html = renderToStaticMarkup(<ExpertDockControl controls={{ ...team, busy: true }} />);
    expect(html).toMatch(/aria-label="移除专家团" disabled=""/);
  });
  it.each(['submitting', 'unknown'] as const)('locks removal while the original submission is %s', state => {
    const html = renderToStaticMarkup(<ExpertDockControl controls={{ ...controls,
      selectedId: previousExpert.id, agents: [previousExpert],
      teamSubmission: { state, submitted: { inputValue: '保留原稿', attachments: [] },
        request: { request_id: 'original-request', workspace_id: 'research', title: '核验', prompt: '保留原稿',
          coordinator: { expert_id: previousExpert.id, model_id: 'model' }, members: [], instructions: '',
          permission_mode: 'read_only', skill_invocations: [], attachments: [] } },
    }} />);
    expect(html).toMatch(/aria-label="移除专家" disabled=""/);
  });
  it('retains the existing explicit selection lock on the remove action', () => {
    const html = renderToStaticMarkup(<ExpertDockControl controls={{ ...controls,
      selectedId: previousExpert.id, agents: [previousExpert], disabledReason: '当前任务身份不可修改',
    }} />);
    expect(html).toMatch(/aria-label="移除专家" disabled=""/);
  });
  it('shows the legacy custom execution role until a role is explicitly selected', () => {
    expect(renderToStaticMarkup(<ExpertDockControl controls={{ ...controls, legacyExecutionLabel: '旧研发角色' }} />))
      .toContain('专家：旧研发角色');
    expect(renderToStaticMarkup(<ExpertDockControl controls={{ ...controls, selectedId: null, legacyExecutionLabel: '旧研发角色' }} />))
      .toContain('选专家');
  });
  it('does not pretend a saved expert is active in CLI mode', () => {
    const html = renderToStaticMarkup(<ExpertDockControl controls={{ ...controls, selectedId: 'research', supportsExperts: false }} />);
    expect(html).toContain('专家：CLI 不使用专家');
    expect(html).not.toContain('专家不可用');
  });
  it.each(['running', 'succeeded'] as const)('uses the accepted team after preparation clears, including %s and reload', status => {
    const read: PragmaMissionRead = { runId: 'team-task', missionId: 'original-mission', executorKind: 'team',
      coordinatorName: '原科研协调专家', scope: { kind: 'root' },
      execution: { executionId: 'original-execution', rootInvocationId: 'root', status, lastAppliedSequence: 2 },
      invocations: [{ invocationId: 'root', contextId: 'original-context', status }], histories: [], pendingInteraction: null, issues: [] };
    const runtimeSource = decodePragmaRuntime(JSON.parse(JSON.stringify(read))).runtimeSource;
    const html = renderToStaticMarkup(<ExpertDockControl controls={{ ...controls,
      selectedId: 'old-single', agents: [previousExpert], running: status === 'running', runtimeSource,
      legacyExecutionLabel: '专家任务' }} />);
    expect(html).toBe('');
    expect(renderToStaticMarkup(<AcceptedExpertIdentity source={runtimeSource!} />)).toContain('专家团：原科研协调专家 · 专家团');
    expect(html).not.toContain('专家不可用');
    expect(html).not.toContain('下轮：');
    expect(html).not.toContain('原单专家');
    expect(html).not.toContain('g2-expert-avatar');
  });
  it('keeps explicit preparation and the next draft selection independent from the accepted mission', () => {
    const previous = { ...controls, agents: [previousExpert], selectedId: previousExpert.id };
    const prepared = renderToStaticMarkup(<ExpertDockControl controls={{ ...previous,
      runtimeSource: { executorKind: 'team', coordinatorName: '已接受协调者' },
      teamTask: { executorKind: 'expert', workspaceId: 'research', coordinator: { expertId: previousExpert.id, modelId: 'model' },
        members: [], instructions: '' } }} />);
    expect(prepared).toContain('专家：原单专家');
    expect(prepared).not.toContain('已接受协调者');
    expect(renderToStaticMarkup(<ExpertDockControl controls={previous} />)).toContain('专家：原单专家');
  });
  it.each([['expert', '专家任务'], ['team', '专家团任务'], ['flow', '流程任务'], [undefined, '专家任务']] as const)(
    'keeps the native %s identity when historical names are absent', (executorKind, label) => {
      const html = renderToStaticMarkup(<ExpertDockControl controls={{ ...controls, selectedId: 'old-single',
        runtimeSource: { executorKind }, running: true }} />);
      expect(html).toBe('');
      expect(renderToStaticMarkup(<AcceptedExpertIdentity source={{ executorKind }} />)).toContain(label);
      expect(html).not.toContain('专家不可用');
      expect(html).not.toContain('下轮：');
    });
});

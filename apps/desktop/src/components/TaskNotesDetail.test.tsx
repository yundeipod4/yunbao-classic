import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskNoteExperienceContent, TaskNotesDocument, TaskNoteWatch } from '@yunbao/workstation-shared-types';
import fixture from '../../../../packages/shared-types/fixtures/task-notes.json';
import example from '../../../../packages/shared-types/fixtures/task-note-experience.json';
import * as hooks from '../hooks/useTaskNotes';
import { taskNoteExperienceText } from '../services/taskNoteMaterial';
import { LanguageProvider } from './LanguageContext';
import { TaskNotesDetail } from './TaskNotesDetail';

function renderSaved(revisions: number[], nativeTask = false, watch: TaskNoteWatch | null = null, modelId: string | null = 'accepted-connection') {
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'workspace_lang' ? 'zh' : null });
  const document = structuredClone(fixture.document) as TaskNotesDocument;
  document.experiences = revisions.map(revision => {
    const content = { ...example.content, title: `经验 ${revision}`, body: `完整做法 ${revision}` } as TaskNoteExperienceContent;
    return { id: `saved-${revision}`, revisions: [{ created_revision: revision, experience: {
      selection_id: `selection-${revision}`, origin: 'user_selection', content, text: taskNoteExperienceText(content), sources: [],
      context: { kind: 'live', run_id: document.run_id, document_id: document.id, revision },
      reference: { run_id: document.run_id, document_id: document.id, experience_id: `saved-${revision}`, revision },
    } }] };
  });
  const before = structuredClone(document.experiences);
  vi.spyOn(hooks, 'useTaskNotes').mockReturnValue({ document, runId: document.run_id, loaded: true, loading: false, saving: false,
    operation: null, notice: null, error: null, lastUpdateMeasurement: null, failedModelRequests: null, watch, configureWatch: async () => {},
    refresh: async () => {}, observe: async () => false, update: async () => false, retryUpdate: undefined, retryPurpose: undefined, retryOptions: undefined,
    extract: async () => null, saveExperience: async () => null, cancel: async () => {},
  });
  const html = renderToStaticMarkup(<LanguageProvider><TaskNotesDetail runId={document.run_id} view="trace" active nativeTask={nativeTask} modelId={modelId ?? undefined} onViewChange={() => {}} /></LanguageProvider>);
  return { html, saved: document.experiences, before };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('saved experience reading in the actual detail host', () => {
  it('opens the same native record views without offering unsupported Classic ranges or watch actions', () => {
    const { html } = renderSaved([], true);
    for (const label of ['概况', '脉络', '复盘', '更新记录', '检查', '整理模型：accepted-connection', '最近 100 条公开来源']) expect(html).toContain(label);
    expect(html.indexOf('整理模型：accepted-connection')).toBeGreaterThan(html.indexOf('<summary>整理选项</summary>'));
    for (const label of ['刷新会话材料', '起始消息 ID', '结束消息 ID', '开启自动检查', '自动体检']) expect(html).not.toContain(label);
  });
  it('starts with only the latest three short cards without mutating stored order', () => {
    const { html, saved, before } = renderSaved([2, 8, 5, 11, 3]);
    expect(html.match(/data-saved-experience=/g)).toHaveLength(3);
    expect(html.indexOf('data-saved-experience="saved-11"')).toBeLessThan(html.indexOf('data-saved-experience="saved-8"'));
    expect(html.indexOf('data-saved-experience="saved-8"')).toBeLessThan(html.indexOf('data-saved-experience="saved-5"'));
    expect(html).not.toContain('data-saved-experience="saved-2"');
    expect(html).not.toContain('完整做法');
    expect(html).toContain('查看更早的经验 · 2');
    expect(saved).toEqual(before);
  });
  it('does not add pagination for a short record or render full bodies by default', () => {
    const { html } = renderSaved([2, 5]);
    expect(html.match(/data-saved-experience=/g)).toHaveLength(2);
    expect(html).not.toContain('查看更早的经验');
    expect(html).not.toContain('完整做法');
  });
  it.each([true, false])('keeps only an accepted watch reachable without an organizing model: enabled=%s', enabled => {
    const { html } = renderSaved([], false, {
      enabled, model_id: 'accepted-watch-model', remaining: 2, reason: null,
      limits: { input_tokens: 27904, output_tokens: 16384, max_checks: 4 },
    }, null);
    expect(html.includes('检查方式 · 持续观察，剩余 2 次')).toBe(enabled);
    expect(html).not.toContain('开启本次持续观察');
    expect(html).not.toContain('整理模型：');
    const organize = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g)?.find(button => button.includes('更新记录'));
    expect(organize).toContain('disabled=""');
  });
});

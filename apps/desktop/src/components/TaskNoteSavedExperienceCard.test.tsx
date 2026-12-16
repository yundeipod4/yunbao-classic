import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { TaskNoteExperience, TaskNoteExperienceContent, TaskNoteSavedExperience } from '@yunbao/workstation-shared-types';
import example from '../../../../packages/shared-types/fixtures/task-note-experience.json';
import { TaskNoteSavedExperienceCard } from './TaskNoteSavedExperienceCard';
import { TaskNoteExperienceHistory } from './TaskNoteExperienceHistory';
import { taskNoteExperienceText } from '../services/taskNoteMaterial';
import * as api from '../services/taskNotesApi';

function version(revision: number) {
  const content = { ...example.content, title: `做法修订 ${revision}`, body: `具体做法 ${revision}` } as TaskNoteExperienceContent;
  const experience: TaskNoteExperience = { content, sources: example.sources as TaskNoteExperience['sources'], text: taskNoteExperienceText(content),
    context: { kind: 'live', run_id: 'agreement-task', document_id: 'record', revision: 1 }, origin: 'user_selection', selection_id: `saved-${revision}`,
    reference: { run_id: 'agreement-task', document_id: 'record', experience_id: 'practice', revision } };
  return { created_revision: revision, experience };
}

describe('saved experience revisions in the original reader', () => {
  it('shows a short saved card before mounting its full output or associated reads', () => {
    const renderHistory = vi.fn(() => <p>关联使用正文</p>);
    const renderRevision = vi.fn(() => <p>修订编辑器</p>);
    const html = renderToStaticMarkup(<TaskNoteSavedExperienceCard saved={{ id: 'practice', revisions: [version(2), version(5)] }}
      compact active renderUseHistory={renderHistory} renderRevision={renderRevision} />);
    expect(html).toContain('做法修订 5');
    expect(html).toContain(example.content.when_to_use);
    expect(html).toContain('检查清单');
    expect(html).toContain('结果待核对');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('具体做法 5');
    expect(html).not.toContain('做法修订 2');
    expect(renderHistory).not.toHaveBeenCalled();
    expect(renderRevision).not.toHaveBeenCalled();
  });
  it('does not turn a recorded result into verified reuse on a short card', () => {
    const latest = version(5);
    latest.experience.content!.result = { text: '助手说已经完成', basis: 'source', sources: example.sources as TaskNoteExperience['sources'] };
    const html = renderToStaticMarkup(<TaskNoteSavedExperienceCard saved={{ id: 'practice', revisions: [latest] }} compact active />);
    expect(html).toContain('有结果记录，复用待核对');
    expect(html).not.toContain('已有效');
    expect(html).not.toContain('具体做法 5');
  });
  it('leaves an inactive compact card closed with its toggle disabled', () => {
    const html = renderToStaticMarkup(<TaskNoteSavedExperienceCard saved={{ id: 'practice', revisions: [version(5)] }} compact active={false} />);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-expanded="false"/);
    expect(html).not.toContain('具体做法 5');
  });
  it('shows the latest saved content and a collapsed history, not a form or new proposal', () => {
    const saved: TaskNoteSavedExperience = { id: 'practice', revisions: [version(2), version(5)] };
    const html = renderToStaticMarkup(<TaskNoteSavedExperienceCard saved={saved} active />);
    expect(html).toContain('最新保存 · 修订 5');
    expect(html).toContain('过往修订 · 1');
    expect(html).toContain('具体做法 5');
    expect(html).not.toContain('具体做法 2');
    expect(html).not.toContain('提炼建议 · 待你核对');
    expect(html).not.toContain('<textarea'); expect(html).not.toContain('<input');
  });
  it('does not add empty history controls or fetch other tasks on first render', () => {
    const read = vi.spyOn(api, 'readTaskNoteExperienceHistory');
    const renderHistory = vi.fn((reference, active) => <TaskNoteExperienceHistory origin={{ reference }} active={active} />);
    const html = renderToStaticMarkup(<TaskNoteSavedExperienceCard saved={{ id: 'practice', revisions: [version(2)] }} active renderUseHistory={renderHistory} />);
    expect(html).not.toContain('过往修订');
    expect(html).toContain('后来怎么用');
    expect(renderHistory).toHaveBeenCalledWith(version(2).experience.reference, true);
    expect(read).not.toHaveBeenCalled(); read.mockRestore();
  });
  it('a fixed snapshot has no live use lookup, saving or receiving actions without host capabilities', () => {
    const html = renderToStaticMarkup(<TaskNoteSavedExperienceCard saved={{ id: 'practice', revisions: [version(2), version(5)] }} active />);
    expect(html).toContain('过往修订 · 1');
    expect(html).not.toContain('后来怎么用');
    expect(html).not.toContain('作为参考带回对话');
    expect(html).not.toContain('保存到本次记录');
    expect(html).not.toContain('编辑具体内容');
  });
  it('an inactive embedded host keeps the content but cannot receive focus or clicks', () => {
    const html = renderToStaticMarkup(<TaskNoteSavedExperienceCard saved={{ id: 'practice', revisions: [version(2), version(5)] }} active={false} />);
    expect(html).toContain('具体做法 5'); expect(html.slice(0, html.indexOf('>') + 1)).toContain('inert=""');
  });
});

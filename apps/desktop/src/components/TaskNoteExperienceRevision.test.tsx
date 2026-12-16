import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TaskNoteExperience } from '@yunbao/workstation-shared-types';
import example from '../../../../packages/shared-types/fixtures/task-note-experience.json';
import { TaskNoteExperienceRevision } from './TaskNoteExperienceRevision';
import { reviseTaskNoteExperience, taskNoteCollectionRevisionRequest, taskNoteCollectRequest, taskNoteExperienceText } from '../services/taskNoteMaterial';

const original: TaskNoteExperience = {
  ...example, context: { kind: 'live', run_id: 'task', document_id: 'record', revision: 1 },
  reference: { run_id: 'task', document_id: 'record', experience_id: 'practice', revision: 2 },
} as TaskNoteExperience;

describe('explicit experience revision, not an overwrite or a large form', () => {
  it('keeps revision editing collapsed and only shows one clear action', () => {
    const html = renderToStaticMarkup(<TaskNoteExperienceRevision experience={original} active onSave={async () => 'practice'} />);
    expect(html).toContain('修订这条经验');
    expect(html).not.toContain('<textarea'); expect(html).not.toContain('<input');
    expect(html).not.toContain('保存为新修订');
  });
  it('an inactive host has no reachable editing action', () => {
    const html = renderToStaticMarkup(<TaskNoteExperienceRevision experience={original} active={false} onSave={async () => 'practice'} />);
    expect(html.slice(0, html.indexOf('>') + 1)).toContain('inert=""');
    expect(html).toContain('disabled=""');
  });
  it('a record already read-only offers no new editing action', () => {
    const html = renderToStaticMarkup(<TaskNoteExperienceRevision experience={original} active readOnly onSave={async () => 'practice'} />);
    expect(html).not.toContain('修订这条经验'); expect(html).not.toContain('<textarea');
  });
  it('new content loses the old saved identity and verified result without changing the original', () => {
    const before = structuredClone(original);
    const content = { ...original.content!, result: { text: '原范围验证通过', sources: original.sources, basis: 'source' as const } };
    const withResult = { ...original, content, text: taskNoteExperienceText(content) };
    const changed = reviseTaskNoteExperience(withResult, '只补安装验证，不重新开发。');
    expect(changed.selection_id).not.toBe(withResult.selection_id);
    expect(changed.reference).toBeUndefined();
    expect(changed.content!.body).toBe('只补安装验证，不重新开发。');
    expect(changed.content!.result).toBeNull();
    expect(changed.content!.unknowns).toEqual(withResult.content!.unknowns);
    expect(changed.text).toBe(taskNoteExperienceText(changed.content!));
    expect(changed.context).toEqual(original.context); expect(changed.sources).toEqual(original.sources);
    expect(original).toEqual(before); expect(withResult.content.result).toEqual(content.result);
  });
  it('only an explicit new collection revision binds the fixed parent, with a stable retry request', () => {
    const parent = { id: 'original-collection', type: 'task-note' as const, title: '可改的标题', room: '', created_at: 'then',
      content: { kind: 'experience' as const, experience: original } };
    const changed = reviseTaskNoteExperience(original, '只补安装验证。');
    const request = taskNoteCollectionRevisionRequest(parent, changed);
    expect(request.revises).toBe(parent.id);
    expect(request.experience.context).toEqual({ kind: 'collection', artifact_id: parent.id });
    expect(request.experience.sources[0]).toEqual({ key: { kind: 'artifact', artifact_id: parent.id, content_id: original.selection_id }, excerpt: '' });
    expect(taskNoteCollectionRevisionRequest({ ...parent, title: '改名不改原内容' }, changed)).toEqual(request);
    expect(request.request_id).toBe(changed.selection_id);
    expect(request.experience.reference).toBeUndefined(); expect(request.experience.content!.result).toBeNull();
    expect(taskNoteCollectRequest({ kind: 'experience', experience: request.experience })).not.toHaveProperty('revises');
    expect(parent.content.experience).toEqual(original);
  });
});

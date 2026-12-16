import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TaskNoteExperienceHistory } from './TaskNoteExperienceHistory';
import { TaskNoteExperienceLinkStatus } from './TaskNoteExperienceLinkStatus';
import * as api from '../services/taskNotesApi';

describe('source experience later use, not another results store', () => {
  it('starts collapsed without filling fields, loading targets or reading source chats', () => {
    const read = vi.spyOn(api, 'readTaskNoteExperienceHistory');
    const html = renderToStaticMarkup(<TaskNoteExperienceHistory origin={{ artifact_id: 'fixed' }} active />);
    expect(html).toContain('后来怎么用');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('<textarea'); expect(html).not.toContain('<input');
    expect(html).not.toContain('全部有效'); expect(read).not.toHaveBeenCalled();
    read.mockRestore();
  });
  it('pending association is an explicit pointer-only retry, never sending or a model action', () => {
    const html = renderToStaticMarkup(<TaskNoteExperienceLinkStatus pointer={{ message: { kind: 'message', run_id: 'target', message_id: 'sent' }, material_id: 'fixed' }}
      initialErrors={['已发送，源经验关联待补']} active linkable />);
    expect(html).toContain('补源经验关联'); expect(html).toContain('不重发消息');
    expect(html).not.toContain('已采用'); expect(html).not.toContain('data-icon-name="send"');
  });
  it('unsaved material never claims a source association or offers an impossible repair', () => {
    const html = renderToStaticMarkup(<TaskNoteExperienceLinkStatus pointer={{ message: { kind: 'message', run_id: 'target', message_id: 'sent' }, material_id: 'draft' }} active linkable={false} />);
    expect(html).toContain('尚无已保存的源经验'); expect(html).not.toContain('<button');
    expect(html).not.toContain('源经验已关联');
  });
});

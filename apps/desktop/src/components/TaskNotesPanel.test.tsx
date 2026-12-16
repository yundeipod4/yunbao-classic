import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { TaskNoteCollection, TaskNotesDocument } from '@yunbao/workstation-shared-types';
import fixture from '../../../../packages/shared-types/fixtures/task-notes.json';
import example from '../../../../packages/shared-types/fixtures/task-note-experience.json';
import { taskNoteExperienceText } from '../services/taskNoteMaterial';
import type { TaskNoteExperienceContent, TaskNoteSourceRef } from '@yunbao/workstation-shared-types';
import { EntryDetails, EvidenceLinks, TaskNoteMaterialPreview, TaskNotesPanel, TaskNoteOperationStatus, taskNoteNeedsAttention, taskNoteSelectionChanged } from './TaskNotesPanel';

const document = fixture.document as TaskNotesDocument;
describe('task record reader', () => {
  it('shows failed request evidence separately without inventing a saved record', () => {
    const html = renderToStaticMarkup(<TaskNotesPanel document={null} error="读取超时，本次结果未保存"
      failedModelRequests={{ requests: [{ id: 'failed-request', sequence: 1, provider: 'custom', model: 'test',
        purpose: 'task_record_update', status: 'failed', attempts: [{ number: 1, transport: 'stream',
          startedAt: '2026-10-30T01:00:00Z', elapsedMs: 180000, status: 'failed', usage: null,
          errorType: 'ReadTimeout', failurePhase: 'stream_read' }] }], omitted: 0, incomplete: 0 }} />);
    expect(html).toContain('查看本次未完成请求');
    expect(html).not.toContain('failed-request'); // Details mount only on expansion.
    expect(html).not.toContain('最近一次已保存整理');
  });

  it('uses the original operation start for elapsed waiting, including cancellation, and leaves unknown time unknown', () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-26T12:03:10Z'));
    try {
      const operation = { request_id: 'original', status: 'generating' as const, started_at: '2026-10-26T12:02:00Z' };
      const html = renderToStaticMarkup(<TaskNoteOperationStatus operation={operation} />);
      expect(html).toContain('整理目标与脉络'); expect(html).toContain('>1:10</span>');
      expect(html).not.toContain('%'); expect(html).not.toContain('progressbar');
      const cancel = renderToStaticMarkup(<TaskNoteOperationStatus operation={{ ...operation, status: 'cancelling' }} />);
      expect(cancel).toContain('正在取消'); expect(cancel).toContain('>1:10</span>');
      const legacy = renderToStaticMarkup(<TaskNoteOperationStatus operation={{ request_id: 'old', status: 'generating' }} />);
      expect(legacy).not.toContain('role="timer"');
    } finally { vi.useRealTimers(); }
  });
  it('leads a captured fragment with its reading card, retaining the original text and deferring technical provenance', () => {
    const text = '## 核对追加材料的数据口径\n\n（来源记录）\n追加访谈与原资料口径不同，需要先确认可比范围。\n\n整理时状态：待核验／决定（不是实时执行状态）\n\n### 当时的用户指示\n（来源记录）\n新增材料仅作补充，未经核实的数字不要合并。\n\n### 助手选择与行动\n（来源记录）\n在初稿中保留差异说明，暂不据此给出量化排名。\n\n### 结果与验证范围\n本段解释未记录此项，不代表原对话缺失。\n\n### 仍待核对\n第三个方案的统计周期仍需确认。\n\n### 选材范围与时点\n仅含本段当前解释，不是完整走向快照。';
    const collection: TaskNoteCollection = { id: 'fragment', type: 'task-note', title: '任务记录 · 经验', room: '', created_at: '2026-10-26T00:00:00Z',
      content: { kind: 'experience', experience: { selection_id: 'fragment-body', text, sources: [], origin: 'user_selection', context: { kind: 'live', run_id: 'internal-task-id', document_id: 'internal-record-id', revision: 2 } } } };
    const html = renderToStaticMarkup(<TaskNotesPanel document={null} collection={collection} />);
    expect(html.indexOf('核对追加材料的数据口径')).toBeLessThan(html.indexOf('internal-task-id'));
    expect(html).toContain('task-record-excerpt-card');
    expect(html).toContain('<summary>阅读全文与评论</summary>');
    expect(html).toContain('<summary>来源与记录信息</summary>');
    expect(html).toContain('第三个方案的统计周期仍需确认。');
    expect(html).toContain('新增材料仅作补充，未经核实的数字不要合并。');
    expect(collection.content.kind === 'experience' && collection.content.experience.text).toBe(text);
  });
  it('shows the frozen chosen purpose and real prerequisites before provenance without adding required fields', () => {
    const content = example.content as TaskNoteExperienceContent;
    const material = { kind: 'experience' as const, experience: { content, text: taskNoteExperienceText(content), sources: [],
      context: { kind: 'collection' as const, artifact_id: 'museum' }, selection_id: 'chosen', origin: 'user_selection' as const },
      use: { purpose: 'make' as const, text: '制作检查清单，核对前提后再执行。' } };
    const html = renderToStaticMarkup(<TaskNoteMaterialPreview material={material} onClose={() => {}} onConfirm={() => {}} />);
    expect(html).toContain('这次怎么用'); expect(html).toContain(material.use.text);
    expect(html).toContain('先核对适用条件');
    expect(html.indexOf(material.use.text)).toBeLessThan(html.indexOf('来源藏品'));
    expect(html.indexOf('task-experience-card')).toBeLessThan(html.indexOf('来源藏品'));
    expect(html).toContain('<summary>来源与使用边界</summary>');
    const buttons: string[] = html.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
    const attach = buttons.find(button => button.includes('附到当前输入框'));
    expect(attach).toContain('task-check-start');
    expect(html).not.toContain('<textarea'); expect(html).not.toContain('已采用');
    for (const condition of content.applicable_when) expect(html).toContain(condition);
  });
  it('makes fixed experience reuse and side-chat actions recognizable without changing their labels', () => {
    const collection: TaskNoteCollection = { id: 'icon-example', type: 'task-note', title: '固定经验', room: '', created_at: '2026-10-02T00:00:00Z',
      content: { kind: 'experience', experience: { selection_id: 'fixed', context: { kind: 'collection', artifact_id: 'original' }, text: '已有依据，尚待验证', sources: [], origin: 'user_selection' } } };
    const html = renderToStaticMarkup(<TaskNotesPanel document={null} collection={collection} onChooseTarget={() => {}} onDiscussMaterial={() => {}} />);
    const buttons: string[] = html.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
    for (const [label, icon] of [['添加到对话', 'reply'], ['在侧聊中核查', 'chat_bubble']]) {
      const button = buttons.find(markup => markup.includes(label));
      expect(button).toContain(`data-icon-name="${icon}"`);
      expect(button).toContain('aria-hidden="true"');
    }
    expect(html).not.toContain('data-icon-name="send"');
  });
  it('reads a structured museum experience as the same practical card, without a new blank form', () => {
    const content = example.content as TaskNoteExperienceContent;
    const collection: TaskNoteCollection = { id: 'museum', type: 'task-note', title: content.title, room: '', created_at: '2026-10-01T00:00:00Z',
      content: { kind: 'experience', experience: { content, text: taskNoteExperienceText(content), sources: example.sources as TaskNoteSourceRef[],
        context: { kind: 'live', run_id: 'agreement-task', document_id: 'record', revision: 1 }, selection_id: 'fixed', origin: 'user_selection' } } };
    const html = renderToStaticMarkup(<TaskNotesPanel document={null} collection={collection} />);
    expect(html).toContain('task-experience-card'); expect(html).toContain(content.title); expect(html).toContain('推荐用法');
    expect(html).toContain('已保存素材'); expect(html).not.toContain('提炼建议');
    expect(html).not.toContain('<textarea'); expect(html).not.toContain('保存到本次记录');
  });
  it('places host revision actions below a structured collection, never in a legacy or complete snapshot', () => {
    const content = example.content as TaskNoteExperienceContent;
    const experience = { content, text: taskNoteExperienceText(content), sources: [],
      context: { kind: 'collection' as const, artifact_id: 'original' }, selection_id: 'original-body', origin: 'user_selection' as const };
    const collection: TaskNoteCollection = { id: 'fixed', type: 'task-note', title: content.title, room: '', created_at: '2026-10-03T00:00:00Z',
      content: { kind: 'experience', experience } };
    const actions = <p>明确另存新收藏</p>;
    const html = renderToStaticMarkup(<TaskNotesPanel document={null} collection={collection} experienceActions={actions} />);
    expect(html.indexOf(content.title)).toBeLessThan(html.indexOf('明确另存新收藏'));
    expect(html).toContain('明确另存新收藏');
    const legacy = { ...collection, content: { kind: 'experience' as const, experience: { ...experience, content: undefined } } };
    expect(renderToStaticMarkup(<TaskNotesPanel document={null} collection={legacy} experienceActions={actions} />)).not.toContain('明确另存新收藏');
    expect(renderToStaticMarkup(<TaskNotesPanel document={null} collection={{ ...collection, content: { kind: 'task_note_snapshot', document } }} experienceActions={actions} />)).not.toContain('明确另存新收藏');
  });
  it('passes an explicit check action and the same scoped update controls to the reading surface', () => {
    let controls: { onCheck?: () => Promise<boolean>; disabled: boolean; scopeLabel: string } | undefined;
    const update = async () => true;
    const html = renderToStaticMarkup(<TaskNotesPanel document={document} onUpdate={update}
      readingContent={value => { controls = value; return <p>对照目标与验证</p>; }} />);
    expect(html).toContain('对照目标与验证');
    expect(controls?.onCheck).toBeTypeOf('function');
    expect(controls?.disabled).toBe(false);
    expect(controls?.scopeLabel).toBe('当前保留的任务来源');
    const frozen = renderToStaticMarkup(<TaskNotesPanel document={document}
      readingContent={value => <p>{value.onCheck ? '可以检查' : '只读记录'}</p>} />);
    expect(frozen).toContain('只读记录');
    expect(frozen).not.toContain('可以检查');
  });
  it('reads a complete museum snapshot without offering a live update or treating it as a sendable material', () => {
    const collection: TaskNoteCollection = { id: 'saved', type: 'task-note', title: '历程', room: '', created_at: '2026-09-27T00:00:00Z',
      content: { kind: 'task_note_snapshot', document } };
    const html = renderToStaticMarkup(<TaskNotesPanel document={null} collection={collection} readingContent={<p>已保存主线</p>} />);
    expect(html).toContain('已保存主线');
    expect(html).toContain(document.entries[0].title);
    expect(html).toContain('完整记录快照');
    expect(html).not.toContain('整理任务记录');
    expect(html).not.toContain('核对来源记录');
  });
  it('puts the evolution first while keeping old records behind an explicit supporting-details action', () => {
    const html = renderToStaticMarkup(<TaskNotesPanel document={document} readingContent={<p>主线与关键变化</p>} />);
    expect(html).toContain('主线与关键变化');
    expect(html).toContain('过程记录与回用');
    expect(html).toContain('hidden=""');
    expect(html.indexOf('主线与关键变化')).toBeLessThan(html.indexOf(document.entries[0].title));
  });
  it('leads with the task story, keeping update available and management after reading', () => {
    const html = renderToStaticMarkup(<TaskNotesPanel document={document} readingContent={<p>主线与关键变化</p>}
      onRefresh={() => {}} onObserve={async () => true} onUpdate={async () => true} />);
    const story = html.indexOf('主线与关键变化');
    expect(html).toContain('更新记录');
    expect(html.indexOf('更新记录')).toBeLessThan(story);
    for (const secondary of ['记录保存于', '刷新已保存记录', '添加观察', '整理范围']) {
      expect(html.indexOf(secondary)).toBeGreaterThan(story);
    }
  });
  it('keeps cancellation and failure visible before the story instead of hiding them with management', () => {
    const html = renderToStaticMarkup(<TaskNotesPanel document={document} readingContent={<p>主线与关键变化</p>}
      operation={{ request_id: 'once', status: 'cancelling' }} error="尚未确认取消" onCancel={() => {}} onRefresh={() => {}} />);
    for (const important of ['正在取消', '重试取消整理', '尚未确认取消']) {
      expect(html).toContain(important);
      expect(html.indexOf(important)).toBeLessThan(html.indexOf('主线与关键变化'));
    }
    const buttons: string[] = html.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
    const refresh = buttons.filter(button => button.includes('刷新已保存记录'));
    expect(refresh).toHaveLength(1);
    expect(refresh[0]).toContain('disabled=""');
    expect(html.indexOf('刷新已保存记录')).toBeGreaterThan(html.indexOf('主线与关键变化'));
  });
  it('refreshes a retained reader in the existing button without inserting a status row', () => {
    const html = renderToStaticMarkup(<TaskNotesPanel document={document} loading
      readingContent={<p>主线与关键变化</p>} onUpdate={async () => true} />);
    expect(html).toContain('class="sr-only" role="status">正在读取，原内容仍可阅读');
    expect(html).toContain('data-button-loading="true"');
    expect(html).toContain('aria-busy="true"');
    const initial = renderToStaticMarkup(<TaskNotesPanel document={null} loading
      readingContent={<p>尚未整理</p>} onUpdate={async () => true} />);
    expect(initial).toContain('class="task-record-meta" role="status">正在读取');
    const snapshot = renderToStaticMarkup(<TaskNotesPanel document={document} loading
      snapshotLabel="固定快照" readingContent={<p>主线与关键变化</p>} />);
    expect(snapshot).toContain('class="task-record-meta" role="status">正在读取');
    expect(snapshot).not.toContain('data-button-loading="true"');
  });
  it.each([true, false])('offers one read-only recovery next to a failure, retaining the saved record (story: %s)', withStory => {
    const error = '检查未确认：Load failed。';
    const html = renderToStaticMarkup(<TaskNotesPanel document={document} error={error} onRefresh={() => {}}
      readingContent={withStory ? <p>主线与关键变化</p> : undefined} />);
    expect(html.match(/刷新已保存记录/g)).toHaveLength(1);
    expect(html.indexOf('刷新已保存记录')).toBeGreaterThan(html.indexOf(error));
    expect(html).toContain(document.entries[0].title);
    if (withStory) expect(html.indexOf('刷新已保存记录')).toBeLessThan(html.indexOf('主线与关键变化'));
  });
  it('keeps relationship targets unmounted until explicit disclosure', () => {
    const entry = { ...document.entries[0], relations: [{ kind: 'recurrence_of' as const, entry_id: 'original' }] };
    const target = { ...entry, id: 'original', title: 'deferred original title' };
    const html = renderToStaticMarkup(<EntryDetails entry={entry} relationContext={{ entries: [entry, target] }} />);
    expect(html).toContain('事项关系 · 1');
    expect(html).not.toContain('deferred original title');
    expect(html).not.toContain('recurrence_of');
  });
  it('defers linked evidence bodies instead of exposing internal IDs as the explanation', () => {
    const evidence = [{ ...document.entries[0].evidence[0], id: 'internal-evidence-id', text: 'lazy evidence body' }];
    const html = renderToStaticMarkup(<EvidenceLinks ids={['internal-evidence-id']} evidence={evidence} />);
    expect(html).toContain('关联证据 · 1');
    expect(html).not.toContain('internal-evidence-id');
    expect(html).not.toContain('lazy evidence body');
  });
  it('does not mount historical review bodies before their disclosure is opened', () => {
    const entry = structuredClone(document.entries[0]);
    entry.reviews[0].text = '旧判断专属正文';
    entry.reviews.push({ ...entry.reviews[0], text: '最新判断专属正文', state: 'resolved', remaining_questions: [], next_steps: [] });
    const html = renderToStaticMarkup(<EntryDetails entry={entry} />);
    expect(html).toContain('最新判断专属正文');
    expect(html).toContain('过往判断 · 1');
    expect(html).not.toContain('旧判断专属正文');
  });
  it('exposes the existing source action for a fixed experience', () => {
    const collection: TaskNoteCollection = { id: 'saved', type: 'task-note', title: '经验', room: '', created_at: '2026-09-15T00:00:00Z', content: { kind: 'experience', experience: {
      selection_id: 'selection', context: { kind: 'collection', artifact_id: 'old' }, origin: 'user_selection', text: '固定经验',
      sources: [{ key: { kind: 'message', run_id: 'original', message_id: 'message' }, excerpt: '原摘录' }],
    } } };
    expect(renderToStaticMarkup(<TaskNotesPanel document={null} collection={collection} onReadSource={() => {}} />)).toContain('定位消息');
  });
  it('reads a fixed collection without a fabricated live document or update action', () => {
    const collection: TaskNoteCollection = { id: 'saved-a', type: 'task-note', title: '固定记录', room: '', created_at: '2026-09-12T00:00:00Z', content: { kind: 'task_note_selection', selection: { selection_id: 'picked-a', selected_at: '2026-09-11T00:00:00Z', source: { kind: 'live', run_id: 'run-a', document_id: document.id, revision: 1 }, entries: document.entries } } };
    const html = renderToStaticMarkup(<TaskNotesPanel document={null} collection={collection} />);
    expect(html).toContain(document.entries[0].title);
    expect(html).toContain('收藏于');
    expect(html).toContain('run-a');
    expect(html).not.toContain('整理任务记录');
    expect(html).not.toContain('iframe');
  });
  it('reads selected experience as text and provenance, without inventing five-part records', () => {
    const collection: TaskNoteCollection = { id: 'experience-a', type: 'task-note', title: '经验', room: '', created_at: '2026-09-12T00:00:00Z', content: { kind: 'experience', experience: { selection_id: 'picked-b', context: { kind: 'collection', artifact_id: 'original' }, text: '回归已通过，安装还未验收', sources: [], origin: 'user_selection' } } };
    const html = renderToStaticMarkup(<TaskNotesPanel document={null} collection={collection} />);
    expect(html).toContain('回归已通过，安装还未验收');
    expect(html).toContain('original');
    expect(html).not.toContain('尚未整理');
    expect(html).not.toContain('当时在做什么');
  });
  it('does not pretend opening generated a record or expose a working empty update action', () => {
    const html = renderToStaticMarkup(<TaskNotesPanel document={null} />);
    expect(html).toContain('尚未整理');
    expect(html).toContain('当前任务没有可直接调用的整理模型');
    expect(html).not.toContain('PanelHeader');
  });
  it('exposes manual organization only with a real action and keeps old rows during cancellation', () => {
    const html = renderToStaticMarkup(<TaskNotesPanel document={document} onUpdate={async () => true} onCancel={() => {}} operation={{ request_id: 'once', status: 'cancelling' }} />);
    expect(html).toContain('正在取消');
    expect(html).toContain(document.entries[0].title);
    expect(html).not.toContain('整理功能尚未接入');
    expect(html).toContain('整理选项');
  });
  it('keeps summary rows bounded and does not eagerly render full evidence Markdown', () => {
    const entries = Array.from({ length: 45 }, (_, i) => ({ ...document.entries[0], id: `entry-${i}`, title: `事项 ${i}` }));
    const html = renderToStaticMarkup(<TaskNotesPanel document={{ ...document, entries }} />);
    expect(html.match(/data-task-note-entry=/g)).toHaveLength(20);
    expect(html).toContain('再显示 20 项');
    expect(html).not.toContain('data-task-note-evidence');
  });
  it('uses the latest review, not historical green status, and does not label a plain observation', () => {
    const entry = document.entries[0];
    expect(taskNoteNeedsAttention({ ...entry, reviews: [] })).toBe(false);
    expect(taskNoteNeedsAttention({ ...entry, reviews: [{ ...entry.reviews[0], state: 'resolved' }, { ...entry.reviews[0], state: 'reopened' }] })).toBe(true);
  });
  it('only invalidates a selected changed or removed item, not every document revision', () => {
    const [entry] = document.entries;
    expect(taskNoteSelectionChanged({ [entry.id]: entry.updated_revision }, document.entries)).toBe(false);
    expect(taskNoteSelectionChanged({ [entry.id]: entry.updated_revision - 1 }, document.entries)).toBe(true);
    expect(taskNoteSelectionChanged({ deleted: 1 }, document.entries)).toBe(true);
  });
});

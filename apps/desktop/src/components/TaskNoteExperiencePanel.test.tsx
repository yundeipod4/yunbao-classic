import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TaskNoteExperience, TaskNoteExperienceContent } from '@yunbao/workstation-shared-types';
import example from '../../../../packages/shared-types/fixtures/task-note-experience.json';
import { TaskNoteExperienceCard, TaskNoteExperiencePanel } from './TaskNoteExperiencePanel';
import { taskNoteExperienceText } from '../services/taskNoteMaterial';
import { renderChatMarkdown } from './chatContentRender';

const content = example.content as TaskNoteExperienceContent;
const experience: TaskNoteExperience = { content, sources: example.sources as TaskNoteExperience['sources'], text: taskNoteExperienceText(content),
  context: { kind: 'live', run_id: 'agreement-task', document_id: 'record', revision: 1 }, origin: 'user_selection', selection_id: 'draft' };

describe('practical experience, not another large form', () => {
  it('starts from one explicit extraction action, not model calls or a blank form', () => {
    const html = renderToStaticMarkup(<TaskNoteExperiencePanel draft={{ candidates: [], reason: null }} onExtract={async () => null} onChange={() => {}} disabled={false} />);
    expect(html).toContain('整理为项目经验');
    expect(html).not.toContain('<textarea'); expect(html).not.toContain('<input');
  });
  it('shows the specific output, use scene, concrete body and recommendation before asking to save', () => {
    const html = renderToStaticMarkup(<TaskNoteExperienceCard experience={experience} onSave={async () => 'saved'} />);
    for (const text of ['检查清单', content.title, content.when_to_use, '具体内容', '推荐用法', content.recommendation.reason, '保存到本次记录']) expect(html).toContain(text);
    expect(html).toContain('<details');
    expect(html).not.toContain('<textarea'); expect(html).not.toContain('已验证经验');
    expect(html).not.toContain('更正理解');
  });
  it('keeps the approved reading order: named output and scene, visible artifact, then use and save', () => {
    const reason = '所选片段只包含一份值得保留的检查清单。';
    const html = renderToStaticMarkup(<TaskNoteExperiencePanel draft={{ candidates: [experience], reason }} onExtract={async () => null} onChange={() => {}} onSave={async () => 'saved'} />);
    const beforeDetails = html.slice(0, html.indexOf('<details'));
    for (const text of [content.title, content.when_to_use, '适用时机', '建议产物', content.body, '文档／清单', content.unknowns[0], '保存到本次记录']) expect(beforeDetails).toContain(text);
    const readingOrder = [content.title, content.when_to_use, '建议产物', content.body, '推荐用法', '保存到本次记录'].map(text => beforeDetails.indexOf(text));
    expect(readingOrder).toEqual([...readingOrder].sort((a, b) => a - b));
    expect(beforeDetails).not.toMatch(/\s(?:hidden|inert)=/);
    expect(html).not.toContain('预览具体内容');
    expect(html).not.toContain('交付证据核对单.md');
    expect(html).not.toContain('项目记忆');
    for (const text of [reason, content.recommendation.reason, content.scenario]) {
      expect(beforeDetails).not.toContain(text);
      expect(html.slice(html.indexOf('<details'))).toContain(text);
    }
    expect(html.match(/<details/g)).toHaveLength(1);
    expect(html).not.toContain('<textarea');
  });
  it('still explains why nothing was extracted without hiding the empty result in details', () => {
    const reason = '所选片段没有可复用做法，只有未确认的建议。';
    const html = renderToStaticMarkup(<TaskNoteExperiencePanel draft={{ candidates: [], reason }} onExtract={async () => null} onChange={() => {}} />);
    expect(html).toContain(reason);
    expect(html).not.toContain('<details');
    expect(html).not.toContain('保存到本次记录');
  });
  it('restores an unfinished editor in the artifact without a duplicate body or unsafe save', () => {
    const html = renderToStaticMarkup(<TaskNoteExperiencePanel draft={{ candidates: [experience], reason: null, editors: { draft: '未保存的调整' } }} onExtract={async () => null} onChange={() => {}} onUse={() => {}} onSave={async () => 'saved'} />);
    expect(html).toContain('未保存的调整</textarea>');
    expect(html).not.toContain(content.body);
    const buttons: string[] = html.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
    const save = buttons.find(markup => markup.includes('保存到本次记录'));
    expect(save).toContain('disabled');
  });
  it('styles the original Markdown output, retaining ordered, nested, and code content', () => {
    const body = '3. 保留出处。\n   - 待核对条件不丢。\n4. 核对结果。\n\n```sh\necho "still pending"\n```';
    const value = { ...experience, content: { ...content, body } };
    const html = renderToStaticMarkup(<TaskNoteExperienceCard experience={value} renderText={renderChatMarkdown} />);
    expect(html).toContain('class="task-experience-output"');
    expect(html).toContain('g2-markdown-list--ordered" start="3"');
    expect(html).toContain('待核对条件不丢');
    expect(html).toContain('still pending');
    expect(value.content.body).toBe(body);
  });
  it('keeps a read-only saved card readable but without editing or saving actions', () => {
    const html = renderToStaticMarkup(<TaskNoteExperienceCard experience={experience} />);
    expect(html).toContain(content.title); expect(html).not.toContain('保存到本次记录'); expect(html).not.toContain('编辑具体内容');
  });
  it('continues below an existing summary without repeating its identity or hiding practical content', () => {
    const html = renderToStaticMarkup(<TaskNoteExperienceCard experience={experience} showHeading={false} onUse={() => {}} onSource={() => {}} />);
    expect(html).not.toContain(`<h4>${content.title}</h4>`);
    expect(html).not.toContain('class="task-experience-kind"');
    for (const text of [content.when_to_use, content.body, content.recommendation.reason, content.unknowns[0], example.sources[0].excerpt,
      '作为参考带回对话', '制作检查清单', '查看原来源']) expect(html).toContain(text);
    expect(html).not.toContain('<textarea');
  });
  it('omits only the use scene when the saved-card summary already displays it', () => {
    const html = renderToStaticMarkup(<TaskNoteExperienceCard experience={experience} showHeading={false} showWhenToUse={false} onUse={() => {}} onSource={() => {}} />);
    expect(html).not.toContain('task-experience-scene');
    expect(html).not.toContain(content.when_to_use);
    for (const text of [content.body, content.scenario, content.recommendation.reason, content.unknowns[0], example.sources[0].excerpt,
      '作为参考带回对话', '制作检查清单', '查看原来源']) expect(html).toContain(text);
  });
  it('a persisted reference is saved material, not a new extraction proposal', () => {
    const html = renderToStaticMarkup(<TaskNoteExperienceCard experience={{ ...experience,
      reference: { run_id: 'agreement-task', document_id: 'record', experience_id: 'practice', revision: 2 } }} />);
    expect(html).toContain('已保存素材，尚不表示生效');
    expect(html).not.toContain('提炼建议 · 待你核对');
  });
  it('pairs reusable actions with G2 semantic icons and keeps text, without implying direct send', () => {
    const html = renderToStaticMarkup(<TaskNoteExperienceCard experience={experience} onCollect={async () => 'museum'} onUse={() => {}} onChange={() => {}} />);
    const buttons: string[] = html.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
    for (const [label, icon] of [['收藏到博物馆', 'bookmark_add'], ['作为参考带回对话', 'reply'], ['制作检查清单', 'description'], ['编辑具体内容', 'edit']]) {
      const button = buttons.find(markup => markup.includes(label));
      expect(button).toContain(`data-icon-name="${icon}"`);
      expect(button).toContain('data-icon-source="lucide"');
      expect(button).toContain('aria-hidden="true"');
    }
    expect(html).not.toContain('data-icon-name="send"');
  });
  it('names a concrete next output and keeps use actions unavailable when the host cannot receive them', () => {
    for (const [kind, label] of [['prompt', '整理为提示词'], ['script', '制作脚本'], ['rule', '整理规则差异']] as const) {
      const value = { ...experience, content: { ...content, kind } };
      const html = renderToStaticMarkup(<TaskNoteExperienceCard experience={value} onUse={() => {}} />);
      expect(html).toContain(label);
      expect(html).toContain('先预览，再附到你选择的输入框；不会自动发送或启用。');
      expect(renderToStaticMarkup(<TaskNoteExperienceCard experience={value} />)).not.toContain(label);
    }
  });
});

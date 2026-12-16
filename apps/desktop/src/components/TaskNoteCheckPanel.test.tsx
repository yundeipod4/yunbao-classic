import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TaskNoteCheckFinding, TaskNotesDocument } from '@yunbao/workstation-shared-types';
import fixture from '../../../../packages/shared-types/fixtures/task-notes.json';
import { TaskNoteCheckPanel } from './TaskNoteCheckPanel';
import { researchWritingDocument } from '../testSupport/taskNoteResearchFixture';

const original = fixture.document as TaskNotesDocument;
const finding = (n: number): TaskNoteCheckFinding => ({
  id: `private-finding-${n}`, target: null, requirement_refs: [],
  conclusion: { text: `发现 ${n}：完成声明仍缺安装核验`, basis: 'inference', sources: [] },
  agreement: { text: '原约定只在展开后读取', basis: 'source', sources: [] },
  change: { text: '本次覆盖范围未找到安装核验', basis: 'inference', sources: [] },
  impact: { text: '还不能核销安装体验', basis: 'inference', sources: [] },
  next_step: { text: '保留已有修复，补安装验证', basis: 'inference', sources: [], kind: 'execute' },
});
const checked = (count = 4): TaskNotesDocument => ({ ...original, revision: 3, checks: [{
  request_id: 'private-request', created_revision: 3, source_range: original.source_range,
  range: null, entry_ids: null, focus: null, findings: Array.from({ length: count }, (_, n) => finding(n + 1)),
  unknowns: [{ text: '缺失信息正文按需读取', basis: 'inference', sources: [] }],
}] });

describe('manual task check reading', () => {
  it('does not promote a stage summary or unrelated whole-task scope into a local judgment', () => {
    const document = { ...structuredClone(researchWritingDocument), revision: 4, checks: checked(1).checks };
    const summary = document.evolution!.nodes.find(node => node.id === 'draft')!.reports.at(-1)!.summary.text;
    const before = JSON.stringify(document);
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={document} focus={{ node_id: 'draft', report_revision: 2 }}
      onOpenTaskCheck={() => {}} onCheck={async () => true} renderReview={guide => guide} />);
    expect(html).not.toContain(summary);
    expect(html).not.toContain('<h4>本段尚未分析</h4>');
    expect(html).toContain('简报初稿'); expect(html).toContain('据助手回复，尚待核实');
    expect(html).toContain('建议顺序是否符合负责人的决策重点？');
    expect(html).toContain('查看已有任务检查');
    expect(html).not.toContain('本次分析范围与依据');
    expect(html).not.toContain('建议仍基于上次检查');
    expect(html).not.toContain('发现 1');
    expect(JSON.stringify(document)).toBe(before);
  });
  it('keeps a zero-finding local check distinct from its stage summary and from acceptance', () => {
    const document = { ...structuredClone(researchWritingDocument), checks: checked(0).checks };
    document.checks![0].focus = { node_id: 'draft', report_revision: 2 };
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={document} focus={document.checks![0].focus!} renderReview={guide => guide} />);
    expect(html).toContain('<h4>这段暂未发现问题，交付仍需单独验收</h4>');
    expect(html).toContain('检查结果 · 待核对');
    expect(html).not.toContain('尚未分析本段');
    expect(html).not.toContain(document.evolution!.nodes.find(node => node.id === 'draft')!.reports.at(-1)!.summary.text);
    expect(html).toContain('本次分析范围与依据');
    expect(html).toContain('缺失信息正文按需读取');
    expect(html).not.toContain('建议下一步');
  });
  it('composes one judgment, scoped result comparison and next step without mounting corrective forms', () => {
    const document = { ...researchWritingDocument, checks: checked(1).checks };
    document.checks![0].findings[0].target = { node_id: 'draft', report_revision: 2 };
    const before = JSON.stringify(document);
    let calls = 0;
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={document} focus={{ node_id: 'draft', report_revision: 2 }}
      onCheck={async () => { calls++; return true; }} onAttach={() => { calls++; return true; }}
      onInspectWork={() => { calls++; }} onSource={() => { calls++; }} renderReview={(guide) => <>{guide}</>} />);
    expect(html).toContain('本段判断'); expect(html).toContain('建议下一步');
    expect(html).toContain('简报初稿'); expect(html).toContain('据助手回复，尚待核实');
    expect(html).toContain('建议顺序是否符合负责人的决策重点？');
    expect(html).toContain('追加材料的数据口径尚未核实。');
    expect(html).toContain('aria-label="已记录结果"');
    expect(html).toContain('aria-label="仍待核对"');
    expect(html).toContain('2 项');
    expect(html).not.toContain('接下来怎么做？'); expect(html).not.toContain('处理这条发现');
    expect(html).not.toContain('带回主对话'); expect(html).not.toContain('<textarea');
    expect(html).toContain('本次分析范围与依据');
    expect(html).not.toContain('data-check-comparison');
    for (const field of ['agreement', 'change', 'impact'] as const) {
      expect(html).not.toContain(document.checks![0].findings[0][field].text);
    }
    expect(calls).toBe(0); expect(JSON.stringify(document)).toBe(before);
  });
  it('keeps every referenced result and its own outcome, including a later failed check', () => {
    const document = structuredClone(researchWritingDocument);
    document.entries[0].evidence[1].kind = 'human_check';
    document.entries[0].evidence[1].outcome = 'failed';
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={document} focus={{ node_id: 'draft', report_revision: 2 }} renderReview={guide => guide} />);
    expect(html).toContain('简报初稿');
    expect(html).toContain('据助手回复，尚待核实');
    expect(html).toContain('数据口径与建议');
    expect(html).toContain('人工核验 · 失败');
    expect(html).toContain('data-tone="failed"');
    expect(html).not.toContain('该范围通过');
  });
  it('keeps long result lists behind their count without hiding a failed result signal', () => {
    const document = structuredClone(researchWritingDocument);
    const entry = document.entries[0];
    const report = document.evolution!.nodes.find(node => node.id === 'draft')!.reports[0];
    const failed = { ...entry.evidence[0], id: 'later-failed-check', scope: '后续安装核验未通过', kind: 'human_check' as const, outcome: 'failed' as const };
    entry.evidence.push(failed);
    report.evidence_refs.push({ entry_id: entry.id, evidence_id: failed.id });
    const before = JSON.stringify(document);
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={document} focus={{ node_id: 'draft', report_revision: 2 }} renderReview={guide => guide} />);
    expect(html).toContain('3 项 · 1 项失败');
    expect(html).toContain('<details><summary>还有 1 项结果</summary>');
    expect(html.indexOf('还有 1 项结果')).toBeLessThan(html.indexOf(failed.scope));
    expect(html).toContain('人工核验 · 失败');
    expect(html).toContain('建议顺序是否符合负责人的决策重点？');
    expect(JSON.stringify(document)).toBe(before);
  });
  it('makes additional questions readable locally, with the original words intact', () => {
    const document = structuredClone(researchWritingDocument);
    const report = document.evolution!.nodes.find(node => node.id === 'draft')!.reports[0];
    report.remaining_questions.push({ ...report.remaining_questions[0], text: '第三项：新增资料尚未说明统计周期，不能默认为同一口径。' });
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={document} focus={{ node_id: 'draft', report_revision: 2 }} renderReview={guide => guide} />);
    expect(html).toContain('3 项');
    expect(html).toContain('还有 1 项待核对');
    for (const question of report.remaining_questions) expect(html).toContain(question.text);
  });
  it('does not manufacture a second emphasis surface when no questions are recorded', () => {
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={researchWritingDocument} focus={{ node_id: 'audience', report_revision: 2 }} renderReview={guide => guide} />);
    expect(html).toContain('aria-label="已记录结果"');
    expect(html).not.toContain('aria-label="仍待核对"');
    expect(html).toContain('尚无已记录疑问，不代表已验收');
    expect(html).toContain('已记录，核验范围见依据');
  });
  it('keeps missing results explicit without painting an empty result card', () => {
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={researchWritingDocument} focus={{ node_id: 'data', report_revision: 2 }} renderReview={guide => guide} />);
    expect(html).not.toContain('aria-label="已记录结果"');
    expect(html).toContain('本段结果尚未记录');
    expect(html).toContain('aria-label="仍待核对"');
    expect(html).toContain('第三个方案是否采用相同统计周期？');
  });
  it('scopes review findings to the selected node and shows the next step without another finding expansion', () => {
    const document = checked(2);
    document.checks![0].findings[0].target = { node_id: 'selected', report_revision: 3 };
    document.checks![0].findings[1].target = { node_id: 'other', report_revision: 3 };
    let calls = 0;
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={document} focus={{ node_id: 'selected', report_revision: 3 }}
      onAttach={() => { calls++; return true; }} onCheck={async () => { calls++; return true; }} />);
    expect(html).toContain('发现 1'); expect(html).not.toContain('发现 2');
    expect(html).toContain('建议下一步'); expect(html).toContain('带回主对话');
    expect(html).not.toContain('<textarea'); expect(calls).toBe(0);
  });
  it('does not borrow another stage diagnosis or treat an unscoped finding as belonging to this node', () => {
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={checked(2)} focus={{ node_id: 'selected', report_revision: 3 }}
      onCheck={async () => true} />);
    expect(html).not.toContain('本段尚未分析');
    expect(html).toContain('分析这一段，给出建议'); expect(html).not.toContain('发现 1');
  });
  it('offers the original task check without assigning its global findings to this stage', () => {
    const document = checked(2);
    const before = JSON.stringify(document);
    let calls = 0;
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={document} focus={{ node_id: 'selected', report_revision: 3 }}
      onOpenTaskCheck={() => { calls++; }} onCheck={async () => { calls++; return true; }} />);
    expect(html).toContain('查看已有任务检查');
    expect(html).not.toContain('本段尚未分析');
    expect(html).not.toContain('发现 1'); expect(html).not.toContain('发现 2');
    expect(calls).toBe(0); expect(JSON.stringify(document)).toBe(before);
  });
  it('does not advertise absent global advice or revive findings superseded by an empty check', () => {
    const document = checked(2);
    document.checks!.push({ ...document.checks![0], request_id: 'new-empty-check', findings: [] });
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={document} focus={{ node_id: 'selected', report_revision: 3 }} onOpenTaskCheck={() => {}} />);
    expect(html).not.toContain('查看已有任务检查');
  });
  it('reads the explicit check scope when a finding does not repeat its node target', () => {
    const document = checked(1);
    const focus = { node_id: 'selected', report_revision: 3 };
    document.checks![0].focus = focus;
    const before = JSON.stringify(document);
    let calls = 0;
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={document} focus={focus}
      onAttach={() => { calls++; return true; }} onCheck={async () => { calls++; return true; }} />);
    expect(html).toContain('发现 1');
    expect(html).toContain('保留已有修复，补安装验证');
    expect(html).toContain('带回主对话');
    expect(html).toContain('重新分析这一段');
    expect(html).not.toContain('本段尚未分析');
    expect(html).not.toContain('这段已有新解释');
    expect(html).not.toContain('<textarea');
    expect(calls).toBe(0);
    expect(JSON.stringify(document)).toBe(before);
    const other = renderToStaticMarkup(<TaskNoteCheckPanel document={document} focus={{ ...focus, node_id: 'other' }} />);
    expect(other).not.toContain('发现 1');
    expect(other).not.toContain('本段尚未分析');
  });
  it.each([true, false])('keeps old focused conclusions dated without borrowing another check (target=%s)', targeted => {
    const document = checked(1);
    document.checks![0].focus = { node_id: 'selected', report_revision: 2 };
    document.checks![0].findings[0].target = targeted ? { node_id: 'selected', report_revision: 2 } : null;
    document.checks!.push({ ...document.checks![0], request_id: 'other-check', focus: { node_id: 'other', report_revision: 3 }, findings: [finding(2)] });
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={document} focus={{ node_id: 'selected', report_revision: 3 }} />);
    expect(html).toContain('这段已有新解释'); expect(html).toContain('发现 1'); expect(html).not.toContain('发现 2');
  });
  it('does not revive a local finding when a later whole-task check has no link to this stage', () => {
    const document = checked(1);
    document.checks![0].focus = { node_id: 'selected', report_revision: 2 };
    document.checks!.push({ ...document.checks![0], request_id: 'later-check', focus: null, findings: [finding(2)] });
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={document} focus={{ node_id: 'selected', report_revision: 3 }} />);
    expect(html).not.toContain('发现 1');
    expect(html).not.toContain('发现 2');
    expect(html).not.toContain('本段尚未分析');
  });
  it('distinguishes a completed scoped check with no findings from never checking the stage', () => {
    const document = checked(0);
    document.checks![0].focus = { node_id: 'selected', report_revision: 3 };
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={document} focus={document.checks![0].focus!} />);
    expect(html).toContain('这段暂未发现问题');
    expect(html).toContain('交付仍需单独验收');
    expect(html).not.toContain('本段尚未分析');
    expect(html).toContain('仍缺哪些信息');
  });
  it('keeps captured MD bodies deferred and distinguishes read from unavailable', () => {
    const document = checked();
    document.checks![0].document_reads = ['read', 'unavailable'].map((status, index) => ({
      key: { kind: 'file', run_id: document.run_id, document_id: document.id, request_id: 'private-request', path: `plan-${index}.md` },
      title: `private-title-${index}`, captured_at: '2026-10-03T02:00:00Z', status: status as 'read' | 'unavailable',
      total_lines: status === 'read' ? 1 : null,
      segments: status === 'read' ? [{ first_line: 1, last_line: 1, text: 'private-MD-body' }] : [], limitations: ['历史版本未知'],
    }));
    let calls = 0;
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={document} onSource={() => { calls++; }} />);
    expect(html).toContain('本次回读 1 份文档 · 1 份未读');
    expect(html).not.toContain('private-title'); expect(html).not.toContain('private-MD-body');
    expect(html).not.toContain('plan-0.md'); expect(calls).toBe(0);
  });
  it('does not claim old checks have read their registered paths', () => {
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={checked()} />);
    expect(html).not.toContain('本次回读');
    expect(html).not.toContain('已对照方案');
  });
  it('shows a scoped count with deferred exact positions, never a total or accuracy score', () => {
    const document = checked();
    document.checks![0].source_range = { ...document.checks![0].source_range, coverage: 'partial', compactions: [
      { key: { kind: 'message', run_id: document.run_id, message_id: 'private-first-compression' }, time: '2026-10-01T02:00:00Z', turn_id: 'private-turn' },
      { key: { kind: 'message', run_id: document.run_id, message_id: 'private-second-compression' }, time: null, turn_id: null },
    ] };
    let calls = 0;
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={document} onSource={() => { calls++; }} />);
    expect(html).toContain('本次可定位 2 次压缩');
    expect(html).not.toContain('private-first-compression');
    expect(html).not.toContain('private-turn');
    expect(html).not.toContain('累计'); expect(html).not.toContain('精确度');
    expect(html).not.toContain('压缩导致'); expect(calls).toBe(0);
  });
  it('does not present absent compaction history as zero events', () => {
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={checked()} />);
    expect(html).not.toContain('0 次压缩');
    expect(html).not.toContain('未发生压缩');
    expect(html).not.toContain('本次可定位');
  });
  it('does not trigger a model or mount explanations while reading; starts with at most three short findings', () => {
    let calls = 0;
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={checked()} onCheck={async () => { calls++; return true; }} />);
    expect(calls).toBe(0);
    expect(html).toContain('检查一次');
    for (const n of [1, 2, 3]) expect(html).toContain(`发现 ${n}`);
    expect(html).not.toContain('发现 4');
    expect(html).toContain('再看 1 条发现');
    expect(html).not.toContain('还不能核销安装体验');
    expect(html).not.toContain('保留已有修复，补安装验证');
    expect(html).not.toContain('原约定只在展开后读取');
    expect(html).not.toContain('缺失信息正文按需读取');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('inert=""');
    expect(html).not.toContain('<textarea');
  });
  it('keeps a collected record read-only and never presents absence of findings as a health score or acceptance', () => {
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={checked(0)} />);
    expect(html).not.toContain('>检查一次<');
    expect(html).toContain('这次检查的范围内暂未发现问题');
    expect(html).toContain('交付是否通过，要看验收结果');
    expect(html).toContain('覆盖范围与限制');
  });
  it('shows old checks as dated analysis, not live execution state, and does not mount past bodies', () => {
    const document = checked();
    document.revision = 4;
    document.checks!.unshift({ ...document.checks![0], request_id: 'old-check', created_revision: 2,
      findings: [{ ...finding(1), id: 'old-private', conclusion: { ...finding(1).conclusion, text: '历史检查正文延迟读取' } }] });
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={document} />);
    expect(html).toContain('记录已有后续变化');
    expect(html).toContain('过去检查 · 1 次');
    expect(html).not.toContain('历史检查正文延迟读取');
  });
  it('reads actual accepted correction material without starting a request or showing input forms', () => {
    const document = checked();
    const material = { kind: 'experience' as const, experience: { selection_id: 'sent-material', origin: 'user_selection' as const,
      context: { kind: 'live' as const, run_id: document.run_id, document_id: document.id, revision: 3 },
      text: '只补安装验证', sources: [], correction: { target: null, check: { request_id: 'private-request', finding_id: 'private-finding-1' }, requirement_refs: [] } } };
    let calls = 0;
    const message = { messageId: 'sent-user', turnId: 'sent-user', origin: 'user' as const, transportText: '保留修复，只补安装', taskNoteMaterials: [material] };
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={document} messages={[message]} onAttach={() => { calls++; return true; }} onRespond={async () => { calls++; return true; }} />);
    expect(html).toContain('已提出，后续行动待核对');
    expect(html).not.toContain('<textarea');
    expect(html).not.toContain('>带回主对话<');
    expect(calls).toBe(0);
    const assistant = renderToStaticMarkup(<TaskNoteCheckPanel document={document} messages={[{ ...message, origin: 'assistant' }]} />);
    expect(assistant).not.toContain('纠偏回查');
    const saved = renderToStaticMarkup(<TaskNoteCheckPanel document={document} />);
    expect(saved).not.toContain('>准备纠偏<'); expect(saved).not.toContain('>保存到记录<');
  });
  it('does not downgrade a correction with actual action when another scope only has an assistant response', () => {
    const document = structuredClone(checked(1));
    const entry = document.entries[0];
    const fact = entry.task_context;
    const scopes = ['install', 'regression'].map(requirement_id => ({ entry_id: entry.id, requirement_id, revision: document.revision }));
    const correction = { target: null, check: { request_id: 'private-request', finding_id: 'private-finding-1' }, requirement_refs: scopes,
      material_id: 'sent-material', message: { kind: 'message' as const, run_id: document.run_id, message_id: 'sent-user' }, response: fact, action: null };
    entry.reviews.push(...scopes.map((requirement_ref, index) => ({ ...fact, state: 'needs_check' as const, requirement_ref,
      evidence_ids: [], remaining_questions: [], next_steps: [], correction: { ...correction, action: index === 0 ? fact : null } })));
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={document} />);
    expect(html).toContain('已见行动，验证仍待核对');
    expect(html).not.toContain('已有回应，行动仍待核对');
    expect(html).not.toContain('<textarea');
  });
  it('does not let an older verified correction hide the later correction awaiting followup', () => {
    const document = structuredClone(checked(1));
    const entry = document.entries[0];
    const fact = entry.task_context;
    const scope = { entry_id: entry.id, requirement_id: 'install', revision: document.revision };
    const correction = { target: null, check: { request_id: 'private-request', finding_id: 'private-finding-1' }, requirement_refs: [scope] };
    const messages = ['older', 'newer'].map(id => ({ messageId: `${id}-user`, turnId: `${id}-turn`, origin: 'user' as const,
      transportText: `${id} correction`, taskNoteMaterials: [{ kind: 'experience' as const, experience: {
        selection_id: `${id}-material`, origin: 'user_selection' as const, text: `${id} correction`, sources: [], correction,
        context: { kind: 'live' as const, run_id: document.run_id, document_id: document.id, revision: document.revision },
      } }] }));
    entry.reviews.push({ ...fact, state: 'needs_check', requirement_ref: scope, evidence_ids: [], remaining_questions: [], next_steps: [],
      correction: { ...correction, material_id: 'newer-material', message: { kind: 'message', run_id: document.run_id, message_id: 'newer-user' }, response: fact, action: null } });
    const proof = { ...entry.evidence[0], id: 'older-proof', kind: 'human_check' as const, outcome: 'passed' as const };
    document.entries.push({ ...structuredClone(entry), id: 'older-result-entry', evidence: [proof], reviews: [{ ...fact,
      state: 'resolved', requirement_ref: scope, evidence_ids: [proof.id], remaining_questions: [], next_steps: [],
      correction: { ...correction, material_id: 'older-material', message: { kind: 'message', run_id: document.run_id, message_id: 'older-user' }, response: fact, action: fact } }] });
    const html = renderToStaticMarkup(<TaskNoteCheckPanel document={document} messages={messages} />);
    expect(html).toContain('纠偏回查 · 已有回应，行动仍待核对');
    expect(html).not.toContain('纠偏回查 · 本次关联范围已核验');
    expect(html).not.toContain('<textarea');
  });
});

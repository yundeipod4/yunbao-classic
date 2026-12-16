import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TaskNoteEvolutionReport, TaskNotesDocument } from '@yunbao/workstation-shared-types';
import fixture from '../../../../packages/shared-types/fixtures/task-notes.json';
import agreementStory from '../../../../packages/shared-types/fixtures/task-note-agreements.json';
import { Statement, TaskNoteEvolutionReader } from './TaskNoteEvolutionReader';
import { taskNoteAgreements, projectTaskNoteEvolution, taskNoteKeyDocuments } from './taskNoteRelations';
import { canonicalSnapshotForMessages } from '../testSupport/canonicalProjectionFixtures';
import { projectTaskNoteExecution } from './taskNoteExecution';
import { researchWritingDocument } from '../testSupport/taskNoteResearchFixture';
import { captureEvolutionMaterial } from '../services/taskNoteMaterial';

const statement = (text: string) => ({ text, basis: 'source' as const, sources: [{ key: { kind: 'message' as const, run_id: 'external-task', message_id: 'instruction' }, excerpt: '保留原主线' }] });
const report = (status: TaskNoteEvolutionReport['status']): TaskNoteEvolutionReport => ({
  summary: statement('为核对兼容性临时展开'), instruction: statement('用户要求先保留主线'), choice: statement('助手选择先排查兼容性'),
  result: statement('只完成源码修复，安装未验'), status, evidence_refs: [], remaining_questions: [statement('安装验证仍缺')], return_to_node_id: 'delivery', created_revision: 2,
});
export const evolutionDocument: TaskNotesDocument = {
  ...fixture.document as TaskNotesDocument, run_id: 'external-task', evolution: {
    summaries: [{ statement: statement('主线已完成源码，兼容支线仍待安装核验'), source_range: { captured_at: '2026-09-21T00:00:00Z', first_message_id: 'start', last_message_id: 'end', coverage: 'partial', limitations: ['早期对话未保留'] }, created_revision: 2 }],
    mainline: ['goal', 'delivery'], nodes: [
      { id: 'goal', kind: 'goal', title: '交付可读任务走向', origin_node_id: null, reports: [{ ...report('running'), return_to_node_id: null }] },
      { id: 'compat', kind: 'branch', title: '兼容性排查', origin_node_id: 'goal', reports: [report('blocked'), report('awaiting')] },
      { id: 'delivery', kind: 'stage', title: '回到主线交付', origin_node_id: null, reports: [{ ...report('running'), return_to_node_id: null }] },
    ],
  },
};
describe('node source action without replacing inline reading', () => {
  it('labels a read-only stage summary as an overview rather than a task-check conclusion', () => {
    const html = render('diagnosis', 'compat');
    expect(html).toContain('aria-label="阶段概述"');
    expect(html).not.toContain('aria-label="本段判断"');
    expect(html).toContain('为核对兼容性临时展开');
    expect(html).toContain('为什么这样判断？查看过程与依据');
    expect(html).toContain('用户要求先保留主线');
  });
  it('offers the latest stage directly when no branch needs attention, without opening or generating a review', () => {
    const document = structuredClone(researchWritingDocument);
    document.evolution!.nodes = document.evolution!.nodes.filter(node => node.kind !== 'branch');
    let opened = 0;
    const html = renderToStaticMarkup(<TaskNoteEvolutionReader document={document} view="diagnosis" selectedNodeId={null}
      onSelect={() => { opened++; }} onViewChange={() => { opened++; }}
      reviewCheckContent={() => { opened++; return null; }} experienceContent={() => { opened++; return null; }} />);
    expect(html).toContain('想回看哪一段？');
    expect(html).toMatch(/data-evolution-node="draft"[^>]*aria-expanded="false"/);
    expect(html).toContain('简报初稿已整理，等待确认');
    expect(html).not.toContain('也可从脉络选择一段复盘');
    expect(html).not.toContain('本段判断');
    expect(opened).toBe(0);
  });
  it('starts with a few distinct recent stages, changes and concerns instead of a branch-only wall', () => {
    const document = structuredClone(researchWritingDocument);
    for (let index = 0; index < 5; index++) document.evolution!.nodes.push({
      ...document.evolution!.nodes.find(node => node.id === 'data')!, id: `other-${index}`, title: `其他核对 ${index}`,
    });
    const html = render('diagnosis', null, document);
    expect([...html.matchAll(/data-evolution-node="([^"]+)"/g)].map(match => match[1])).toEqual(['draft', 'audience', 'data']);
    expect(html).toContain('展开后续阶段／支线');
    expect(html).not.toContain('aria-expanded="true"');
  });
  it('uses the actual goal as the only entry for a goal-only record and does not invent a stage', () => {
    const document = structuredClone(evolutionDocument);
    document.evolution!.mainline = ['goal'];
    document.evolution!.nodes = [document.evolution!.nodes[0]];
    const html = render('diagnosis', null, document);
    expect([...html.matchAll(/data-evolution-node="([^"]+)"/g)].map(match => match[1])).toEqual(['goal']);
    expect(html).not.toContain('展开后续阶段／支线');
  });
  it('asks for an update only when the saved evolution has no readable nodes', () => {
    const document = structuredClone(evolutionDocument);
    document.evolution!.mainline = [];
    document.evolution!.nodes = [];
    const html = render('diagnosis', null, document);
    expect(html).toContain('尚无可复盘的阶段，请先更新任务记录。');
    expect(html).not.toContain('没有记录为待关注的支线');
  });
  it('guides with the selected-stage judgment and next step before optional actions, without opening forms or extraction', () => {
    let checksRead = 0;
    let extractionsOpened = 0;
    const html = renderToStaticMarkup(<TaskNoteEvolutionReader document={evolutionDocument} view="diagnosis" selectedNodeId="compat"
      onSelect={() => {}} onViewChange={() => {}} onCorrect={async () => true} onReuseNode={() => {}}
      reviewCheckContent={(_target, renderReview) => { checksRead++; return renderReview(<p>本段判断 · 本段建议正文</p>, <p>纠偏草稿正文</p>); }}
      experienceContent={() => { extractionsOpened++; return <p>提炼正文</p>; }} />);
    expect(html).toContain('本段判断');
    expect(html).not.toContain('想回看哪一段？');
    expect(html).toContain('本段建议正文');
    expect(html.indexOf('本段建议正文')).toBeLessThan(html.indexOf('更正这段记录'));
    expect(html).toContain('更正这段记录');
    expect(html).toContain('整理为项目经验');
    expect(html).toContain('准备纠偏');
    expect(html).not.toContain('纠偏草稿正文');
    expect(html).not.toContain('不改变任务执行');
    expect(html).not.toContain('使用这一段');
    expect(html).not.toContain('<textarea');
    expect(html).toContain('<details class="task-review-basis"><summary>为什么这样判断？查看过程与依据</summary>');
    expect(checksRead).toBe(1);
    expect(extractionsOpened).toBe(0);
  });
  it('places the host check strip after the task progress and keeps it hidden and inert on other tabs', () => {
    for (const view of ['overview', 'direction', 'diagnosis'] as const) {
      const html = renderToStaticMarkup(<TaskNoteEvolutionReader document={evolutionDocument} view={view} selectedNodeId={null}
        checkContent={<p>一次任务检查</p>} onSelect={() => {}} onViewChange={() => {}} />);
      if (view === 'overview') {
        expect(html).toContain('一次任务检查');
        expect(html.indexOf('一次任务检查')).toBeGreaterThan(html.indexOf('当前目标'));
        expect(html.indexOf('一次任务检查')).toBeGreaterThan(html.indexOf('主线概览'));
      } else expect(html).toContain('<div hidden="" inert=""><p>一次任务检查</p></div>');
    }
  });
  it('exposes a controlled inline disclosure without mounting every stage detail', () => {
    const html = render('direction', 'compat');
    expect(html).toMatch(/data-evolution-node="compat"[^>]*aria-expanded="true"[^>]*aria-controls="[^"]+"/);
    expect(html).toMatch(/class="task-evolution-local[^"]*"[^>]*aria-hidden="false"/);
    expect(html).toContain('为核对兼容性临时展开');
    const closed = render('direction');
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).not.toContain('为核对兼容性临时展开');
    expect(closed).not.toContain('<textarea');
  });
  it('provides one-step exact chat location only when the host can read the source', () => {
    const withNavigation = renderToStaticMarkup(<TaskNoteEvolutionReader document={evolutionDocument} view="direction" selectedNodeId="compat"
      onSelect={() => {}} onViewChange={() => {}} onSource={() => {}} />);
    expect(withNavigation).toContain('data-evolution-source-of="goal"');
    expect(withNavigation).toContain('定位聊天');
    expect(withNavigation).toContain('task-evolution-local');
    expect(render('direction', 'compat')).not.toContain('定位聊天');
  });
  it('offers named inline choices for multiple exact sources instead of picking a recent message', () => {
    const document = structuredClone(evolutionDocument);
    document.evolution!.nodes[0].reports.at(-1)!.result!.sources = [{ key: { kind: 'message', run_id: document.run_id, message_id: 'result-message' }, excerpt: '测试通过，安装仍未验证' }];
    const html = renderToStaticMarkup(<TaskNoteEvolutionReader document={document} view="direction" selectedNodeId={null}
      onSelect={() => {}} onViewChange={() => {}} onSource={() => {}} />);
    expect(html).toContain('定位聊天 · 2');
    expect(html).toContain('用户指示'); expect(html).toContain('结果');
    expect(html).not.toContain('result-message');
  });
});
const render = (view: 'overview' | 'direction' | 'diagnosis', selectedNodeId: string | null = null, document = evolutionDocument) => renderToStaticMarkup(
  <TaskNoteEvolutionReader document={document} view={view} selectedNodeId={selectedNodeId} onSelect={() => {}} onViewChange={() => {}} />,
);

describe('research and writing use the same task reader', () => {
  it('retains the actual goal, constraints and draft without inventing development phases or acceptance', () => {
    const html = render('overview', null, researchWritingDocument);
    expect(html).toContain('比较三个服务方案，形成有来源的决策简报。');
    expect(html).toContain('保留出处，缺少依据的数字不写成结论。');
    expect(html).toContain('数据口径与建议仍待确认');
    expect(html).toContain('服务方案决策简报');
    expect(html).not.toMatch(/构建|安装|测试通过|<progress|任务已完成/);
  });
  it('keeps an authorised audience change on the mainline and the unresolved source question on its branch', () => {
    const html = render('direction', 'audience', researchWritingDocument);
    expect(html).toContain('用户明确调整受众与篇幅；原比较目标及引用要求不变。');
    expect(html).toMatch(/data-evolution-node="audience"[^>]*data-kind="turn"/);
    expect(html).not.toContain('data-evolution-split="audience"');
    expect(html).toContain('data-evolution-split="data"');
    const branch = render('diagnosis', 'data', researchWritingDocument);
    expect(branch).toContain('返回：简报初稿已整理，等待确认');
    expect(branch).toContain('第三个方案是否采用相同统计周期？');
    expect(branch).toContain('这段还没有记下结果。');
    expect(branch).not.toContain('data-status="verified"');
  });
  it('preserves multiple result scopes and unanswered questions in the expanded review', () => {
    const html = render('diagnosis', 'draft', researchWritingDocument);
    const visibleText = html.replace(/<[^>]*>/g, '');
    for (const text of ['简报初稿 据助手回复，尚待核实', '数据口径与建议 用户反馈 · 结果未确认',
      '建议顺序是否符合负责人的决策重点？', '追加材料的数据口径尚未核实。']) expect(visibleText).toContain(text);
    expect(html.match(/待核验／决定/g)).toHaveLength(2); // One per card, not one per whole record.
    expect(html).not.toContain('<textarea');
  });
  it('groups requirements, actions and results as one comparison before supporting facts and open questions', () => {
    const html = render('diagnosis', 'draft', researchWritingDocument);
    expect(html).toContain('aria-label="本段要求、行动与结果对照"');
    const requirement = html.indexOf('<h4>用户要求</h4>');
    const action = html.indexOf('<h4>助手行动</h4>');
    const result = html.indexOf('<h4>当前结果</h4>');
    const evidence = html.indexOf('结果依据</h4>');
    const questions = html.indexOf('仍待核对</h4>');
    expect(requirement).toBeGreaterThan(0);
    expect(action).toBeGreaterThan(requirement);
    expect(result).toBeGreaterThan(action);
    expect(evidence).toBeGreaterThan(result);
    expect(questions).toBeGreaterThan(evidence);
    const visibleText = html.replace(/<[^>]*>/g, '');
    expect(visibleText).toContain('简报初稿 据助手回复，尚待核实');
    expect(visibleText).toContain('数据口径与建议 用户反馈 · 结果未确认');
    expect(html).not.toMatch(/role="progressbar"|data-status="verified"/);
  });
  it('keeps a missing result explicit in the comparison without substituting a return or claim', () => {
    const html = render('diagnosis', 'data', researchWritingDocument);
    expect(html).toContain('data-part="result" data-recorded="false"');
    expect(html).toContain('这段还没有记下结果。');
    expect(html).toContain('第三个方案是否采用相同统计周期？');
    expect(html).toContain('返回主线或延期不等于问题已解决。');
    expect(html).not.toContain('data-status="verified"');
  });
});

describe('grounded branch links and long-record navigation', () => {
  it('bounds a long overview to two recent groups while keeping the goal, latest result and real returns', () => {
    const document = structuredClone(evolutionDocument);
    const evolution = document.evolution!;
    evolution.mainline = ['goal'];
    for (let index = 1; index <= 24; index++) {
      evolution.mainline.push(`change-${index}`, `result-${index}`);
      evolution.nodes.push(
        { ...evolution.nodes[2], id: `change-${index}`, kind: 'turn', title: `变化 ${index}` },
        { ...evolution.nodes[1], id: `branch-${index}`, title: `支线 ${index}`, origin_node_id: `change-${index}`,
          reports: [{ ...report('awaiting'), return_to_node_id: `result-${index}` }] },
        { ...evolution.nodes[2], id: `result-${index}`, title: `阶段结果 ${index}` },
      );
    }
    // Remove the original short story; the fixture now has one goal and 24 complete groups.
    evolution.nodes = evolution.nodes.filter(node => node.id !== 'compat' && node.id !== 'delivery');
    const original = structuredClone(document);
    const mapSlice = (html: string) => html.slice(html.indexOf('class="task-map-shell"'), html.indexOf('task-overview-blockers'));
    const overview = mapSlice(render('overview', null, document));
    expect([...overview.matchAll(/data-evolution-node="([^"]+)"/g)].map(match => match[1]))
      .toEqual(['goal', 'change-23', 'branch-23', 'result-23', 'change-24', 'branch-24', 'result-24']);
    expect(render('overview', null, document).split('task-overview-blockers')[0]).toContain('另 66 处记录 · 查看完整脉络');
    const selected = mapSlice(render('overview', 'branch-1', document));
    expect([...selected.matchAll(/data-evolution-node="([^"]+)"/g)].map(match => match[1]))
      .toEqual(['goal', 'change-1', 'branch-1', 'result-1', 'change-24', 'branch-24', 'result-24']);
    expect(selected).toContain('data-return-target="result-1"');
    expect(render('direction', 'branch-1', document)).toContain('data-evolution-node="branch-1"');
    expect(document).toEqual(original);
  });
  it('keeps a selected late sibling without expanding all the earlier branches into the overview', () => {
    const document = structuredClone(evolutionDocument);
    for (let index = 1; index <= 30; index++) document.evolution!.nodes.push({
      ...document.evolution!.nodes[1], id: `branch-${index}`, title: `支线 ${index}`, origin_node_id: 'goal',
    });
    const mapBeforeBlockers = (html: string) => html.slice(html.indexOf('class="task-map-shell"'), html.indexOf('task-overview-blockers'));
    const overview = mapBeforeBlockers(render('overview', 'branch-25', document));
    expect([...overview.matchAll(/data-evolution-node="([^"]+)"/g)].map(match => match[1]))
      .toEqual(['goal', 'branch-25', 'branch-30', 'delivery']);
    expect(overview).toContain('另 29 处记录 · 查看完整脉络');
    expect(overview).not.toContain('data-evolution-node="branch-24"');
    const latestSelected = mapBeforeBlockers(render('overview', 'branch-30', document));
    expect([...latestSelected.matchAll(/data-evolution-node="([^"]+)"/g)].map(match => match[1]))
      .toEqual(['goal', 'branch-29', 'branch-30', 'delivery']);
  });
  it('summarises ordinary stages but keeps goals, changes, relationship anchors and the latest position', () => {
    const document = structuredClone(evolutionDocument);
    const evolution = document.evolution!;
    for (let index = 1; index <= 10; index++) {
      const id = `work-${index}`;
      evolution.mainline.push(id);
      evolution.nodes.push({ ...evolution.nodes[2], id, title: `已记录工作 ${index}` });
    }
    evolution.nodes.find(node => node.id === 'work-3')!.kind = 'turn';
    evolution.nodes.push({ ...evolution.nodes[1], id: 'later-branch', title: '后续支线', origin_node_id: 'work-5',
      reports: [{ ...report('awaiting'), return_to_node_id: 'work-7' }] });
    const original = structuredClone(document);
    const html = render('overview', null, document);
    const overview = html.slice(html.indexOf('class="task-map-shell"'), html.indexOf('task-overview-blockers'));
    expect([...overview.matchAll(/data-evolution-node="([^"]+)"/g)].map(match => match[1]))
      .toEqual(['goal', 'work-3', 'work-5', 'later-branch', 'work-7', 'work-10']);
    expect(overview).toContain('另 8 处记录 · 查看完整脉络');
    expect(overview).toContain('最近进展');
    const selected = render('overview', 'work-2', document).slice(html.indexOf('class="task-map-shell"'), render('overview', 'work-2', document).indexOf('task-overview-blockers'));
    expect(selected).toContain('data-evolution-node="work-2"');
    expect(selected).toContain('另 7 处记录 · 查看完整脉络');
    const direction = render('direction', null, document);
    for (const id of evolution.mainline) expect(direction).toContain(`data-evolution-node="${id}"`);
    expect(document).toEqual(original);
  });
  it('retains the last recorded stage beyond the direction pagination without expanding all earlier stages', () => {
    const document = structuredClone(evolutionDocument);
    for (let index = 1; index <= 30; index++) {
      document.evolution!.mainline.push(`work-${index}`);
      document.evolution!.nodes.push({ ...document.evolution!.nodes[2], id: `work-${index}`, title: `已记录工作 ${index}` });
    }
    const html = render('overview', null, document);
    const overview = html.slice(html.indexOf('class="task-map-shell"'), html.indexOf('task-overview-blockers'));
    expect(overview).toContain('data-evolution-node="work-30"');
    expect(overview).not.toContain('data-evolution-node="work-29"');
    expect(overview).toContain('另 29 处记录 · 查看完整脉络');
    expect(render('overview', null, document)).not.toContain('展开后续阶段／支线');
  });
  it('shows sourced branches in the top overview, not only inside the optional concern list', () => {
    const html = render('overview');
    const top = html.slice(0, html.indexOf('task-overview-support'));
    expect(top).toContain('data-evolution-node="compat"');
    expect(top).toContain('data-origin-node="goal"');
  });
  it('keeps legacy changes beside the mainline without inventing a parent or rewriting the record', () => {
    const document = structuredClone(researchWritingDocument);
    const original = structuredClone(document);
    for (const view of ['overview', 'direction'] as const) {
      const html = render(view, null, document);
      expect(html).toContain('data-path-position="pending"');
      expect(html).toContain('关键变化 · 与主线的关系待确认');
      expect(html).toContain('data-origin-node="audience"');
      expect(html).toContain('data-evolution-node="audience"');
    }
    expect(document).toEqual(original);
  });
  it('keeps the overview mini-track as a concise jump strip into direction without duplicating a detail preview box', () => {
    const html = render('overview', 'compat');
    const strip = html.slice(html.indexOf('主线概览'), html.indexOf('task-overview-blockers'));
    expect(strip).toContain('查看完整脉络');
    expect(strip).toContain('点任一节点进入脉络查看过程');
    expect(strip).not.toContain('task-map-focus');
    expect(strip).not.toContain('展开双轨明细');
    expect(render('overview', 'removed')).toContain('所选节点已不在记录中');
  });

  it('keeps the horizontal overview keyboard reachable without changing the detailed path', () => {
    const html = render('overview');
    expect(html).toContain('class="task-evolution-overview-scroll" aria-label="主线概览" tabindex="0"');
    expect(html).toContain('data-evolution-node="goal"');
    expect(html).toContain('data-evolution-node="delivery"');
    expect(html).toContain('仍需关注的支线');
    expect(render('direction')).not.toContain('aria-label="主线概览" tabindex="0"');
  });
  it('exposes the exact split and return identities without implying that returning resolved the issue', () => {
    const html = render('direction', 'compat');
    expect(html).toContain('data-evolution-split="compat"');
    expect(html).toContain('data-evolution-return="compat"');
    expect(html).toContain('data-return-target="delivery"');
    expect(html).toContain('待核验／决定');
    expect(html).not.toContain('data-status="verified"');
  });
  it('leaves unknown and no-longer-mainline returns unconnected instead of drawing a guessed destination', () => {
    const document = structuredClone(evolutionDocument);
    document.evolution!.nodes[1].reports.at(-1)!.return_to_node_id = null;
    expect(render('direction', 'compat', document)).not.toContain('data-evolution-return="compat"');
    document.evolution!.nodes[1].reports.at(-1)!.return_to_node_id = 'removed';
    expect(render('direction', 'compat', document)).not.toContain('data-evolution-return="compat"');
    expect(render('direction', 'compat', document)).toContain('此前记下的返回位置，在当前主线上找不到');
  });
  it('offers saved-stage search for long records, not a search of unorganised messages or live execution', () => {
    const document = structuredClone(evolutionDocument);
    for (let index = 3; index <= 25; index++) {
      const id = `stage-${index}`;
      document.evolution!.mainline.push(id);
      document.evolution!.nodes.push({ ...document.evolution!.nodes[2], id, title: `主线阶段 ${index}` });
    }
    const html = render('direction', null, document);
    expect(html).toContain('定位阶段');
    expect(html).toContain('最近阶段');
    expect(html).not.toContain('返回刚才');
    expect(render('overview', null, document)).not.toContain('定位阶段');
  });
  it('does not fill a short record with unused navigation controls', () => {
    const html = render('direction');
    expect(html).not.toContain('定位阶段');
    expect(html).not.toContain('最近阶段');
    expect(html).not.toContain('返回刚才');
  });
});

describe('live execution accompanies the saved direction rather than overwriting it', () => {
  it('exposes associated rounds on work nodes without counting the goal as work or inventing unknown zeroes', () => {
    const snapshot = canonicalSnapshotForMessages([
      { id: 'instruction', agent: '云宝', turnId: 'actual', text: 'Known source', executionSteps: 2 },
      { id: 'unrelated', agent: '云宝', turnId: 'next', text: 'Another task', executionSteps: 1 },
    ], 'idle', { run_id: evolutionDocument.run_id });
    const linked = projectTaskNoteExecution(snapshot, evolutionDocument);
    for (const view of ['overview', 'direction'] as const) {
      const html = renderToStaticMarkup(<TaskNoteEvolutionReader document={evolutionDocument} view={view} selectedNodeId={null}
        execution={linked} onSelect={() => {}} onViewChange={() => {}} />);
      const work = html.match(/data-evolution-node="compat"[\s\S]*?<\/button>/)![0];
      const goal = html.match(/data-evolution-node="goal"[\s\S]*?<\/button>/)![0];
      expect(work).toContain('涉及 1 轮');
      expect(work).not.toContain('涉及 2 轮');
      expect(goal).not.toContain('task-evolution-rounds');
    }
    for (const unavailable of [undefined, { ...linked, runId: 'another-run' }]) {
      const html = renderToStaticMarkup(<TaskNoteEvolutionReader document={evolutionDocument} view="overview" selectedNodeId={null}
        execution={unavailable} onSelect={() => {}} onViewChange={() => {}} />);
      expect(html).not.toContain('task-evolution-rounds');
      expect(html).not.toContain('涉及 0 轮');
      expect(html).not.toMatch(/分出自[^<]+ · 1 轮 · /);
    }
    const partial = { ...linked, earlierMessages: 50, roundIdsBySource: new Map() };
    for (const view of ['overview', 'direction', 'diagnosis'] as const) {
      const html = renderToStaticMarkup(<TaskNoteEvolutionReader document={evolutionDocument} view={view} selectedNodeId="compat"
        execution={partial} onSelect={() => {}} onViewChange={() => {}} />);
      expect(html).toContain('已加载 1 轮');
      expect(html).not.toMatch(/(?:工作支线 · |状态|分出自[^<]+ · )1 轮/);
    }
  });
  const execution = projectTaskNoteExecution(canonicalSnapshotForMessages([], 'running', {
    run_id: evolutionDocument.run_id,
    assistant_stream: { turn_id: 'current', last_seq: 1, execution_steps: 3, blocks: [] },
  }));
  it('shows actual current steps before any summary or assistant prose exists', () => {
    const html = renderToStaticMarkup(<TaskNoteEvolutionReader document={null} view="direction" selectedNodeId={null}
      execution={execution} following={false} onFollow={() => {}} onSelect={() => {}} onViewChange={() => {}} />);
    expect(html).toContain('执行近况'); expect(html).toContain('第 1 轮');
    expect(html).toContain('已记录 1 轮');
    expect(html).toContain('尚未整理任务脉络');
    expect(html).not.toContain('任务已完成');
  });
  it('does not show unrelated live facts in an archived snapshot or the overview', () => {
    for (const view of ['overview', 'diagnosis'] as const) {
      const html = renderToStaticMarkup(<TaskNoteEvolutionReader document={evolutionDocument} view={view} selectedNodeId={null}
        execution={execution} following={false} onSelect={() => {}} onViewChange={() => {}} />);
      expect(html).not.toContain('执行近况');
    }
    const html = renderToStaticMarkup(<TaskNoteEvolutionReader document={{ ...evolutionDocument, run_id: 'archived' }} view="direction" selectedNodeId={null}
      execution={execution} following={false} onSelect={() => {}} onViewChange={() => {}} />);
    expect(html).not.toContain('执行近况');
  });
  it('keeps cumulative execution across reports while lazily reading the same branch', () => {
    const document = structuredClone(evolutionDocument);
    const branch = document.evolution!.nodes.find(node => node.id === 'compat')!;
    const current = { text: '后续进展', basis: 'source' as const, sources: [{
      key: { kind: 'message' as const, run_id: document.run_id, message_id: 'later' }, excerpt: 'Later source',
    }] };
    branch.reports[1] = { ...branch.reports[1], summary: current, instruction: current, choice: current, result: current };
    const snapshot = canonicalSnapshotForMessages([
      { id: 'instruction', agent: '云宝', turnId: 'actual', text: 'Known source', executionSteps: 2 },
      { id: 'later', agent: '云宝', turnId: 'next', text: 'Later source', executionSteps: 1 },
    ], 'idle', { run_id: evolutionDocument.run_id });
    const linked = projectTaskNoteExecution(snapshot, document);
    const html = renderToStaticMarkup(<TaskNoteEvolutionReader document={document} view="direction" selectedNodeId="compat"
      execution={linked} following={false} onSelect={() => {}} onViewChange={() => {}} />);
    expect(html).toContain('查看这 2 轮');
    expect(html).toContain('兼容性排查');
    expect(html).not.toContain('执行已验证');
    expect(html).not.toContain('data-execution-item');
  });
});

export function keyDocumentDocument(): TaskNotesDocument {
  const document = agreementDocument();
  const caseValue = agreementStory.document_case;
  const source = agreementStory.messages.find(item => item.id === 'design-doc')!;
  const fact = (text: string) => ({ text, basis: 'source' as const,
    sources: [{ key: { kind: 'message' as const, run_id: document.run_id, message_id: source.id }, excerpt: source.text }] });
  document.evolution!.nodes[0].reports[0].choice = fact('沿设计实施手动更新与验收边界');
  document.evolution!.summaries[0].documents = [{ title: caseValue.title, location: caseValue.location,
    purpose: { ...fact(caseValue.purpose), basis: 'inference' }, version: fact(caseValue.version),
    requirement_refs: caseValue.requirement_keys.map(key => ({ entry_id: document.entries[0].id, requirement_id: key, revision: 1 })),
    decision_refs: [{ node_id: document.evolution!.nodes[0].id, report_revision: 2 }] }];
  return document;
}

describe('key documents explain their purpose without another file list or form', () => {
  it('keeps a sourced turn-to-branch correction visible in the direction card without rewriting the saved axis', () => {
    const document = structuredClone(researchWritingDocument);
    // Correct the later turn without rewriting its saved kind or mainline position.
    const node = document.evolution!.nodes.find(item => item.id === 'draft')!;
    node.kind = 'turn';
    node.reports.push({ ...node.reports[0], created_revision: 3, return_to_node_id: null,
      structure: { previous: { kind: 'turn', origin_node_id: null, after_node_id: 'audience', before_node_id: null },
        corrected: { kind: 'branch', origin_node_id: 'audience', after_node_id: null, before_node_id: null },
        reason: statement('先完成简报初稿是从受众调整展开的一条工作路径，仍需核对') } });
    const before = structuredClone(document);
    const html = render('overview', null, document);
    const direction = html.split('aria-label="方向变化"')[1].split('</section>')[0];
    expect(direction).toContain('简报初稿已整理，等待确认');
    expect(direction).toContain('分出自');
    expect(direction).toContain('改为面向负责人的两页简报');
    expect(direction).toContain('还没看到回到哪一步');
    expect(direction).not.toContain('此后重点');
    expect(document).toEqual(before);
  });
  it('keeps a returned branch and its pending outcome distinct in the direction card', () => {
    const html = render('overview', null, researchWritingDocument);
    const direction = html.split('aria-label="方向变化"')[1].split('</section>')[0];
    expect(direction).toContain('核对追加材料的数据口径');
    expect(direction).toContain('回到「简报初稿已整理，等待确认」');
    expect(direction).not.toContain('回归不代表支线已验收');
    expect(direction).toContain('待核验／决定');
    expect(direction).not.toContain('范围内已核验');
  });
  it.each(['missing', 'goal'])('does not replace an invalid return (%s) with a neighbouring stage', target => {
    const document = structuredClone(researchWritingDocument);
    document.evolution!.nodes.find(node => node.id === 'data')!.reports[0].return_to_node_id = target;
    const html = render('overview', null, document);
    const direction = html.split('aria-label="方向变化"')[1].split('</section>')[0];
    expect(direction).toContain('记录里提到已回来，具体回到哪一步还需确认');
    expect(direction).not.toContain('已记录回到');
    expect(direction).not.toContain('还没看到回到哪一步');
  });
  it('shows a check recommendation for its exact branch instead of requiring the last mainline stage', () => {
    const document = structuredClone(researchWritingDocument);
    document.checks = [{ request_id: 'branch-check', created_revision: 2, source_range: document.source_range!,
      range: null, entry_ids: null, focus: null, unknowns: [], findings: [{ id: 'scope-gap',
        conclusion: statement('数据口径仍待确认'), agreement: statement('保留出处'), change: statement('已保留差异说明'),
        impact: statement('未核实数字不能排名'), next_step: { ...statement('只核对追加材料的统计周期'), kind: 'execute' },
        target: { node_id: 'data', report_revision: 2 }, requirement_refs: [] }] }];
    const html = render('overview', null, document);
    const next = html.slice(html.indexOf('aria-label="建议下一步"'), html.indexOf('过程变化'));
    expect(next).toContain('只核对追加材料的统计周期');
    expect(next).toContain('查看建议与依据');
    document.checks[0].findings[0].target!.node_id = 'missing';
    expect(render('overview', null, document)).not.toContain('只核对追加材料的统计周期');
    document.checks[0].findings[0].target!.node_id = 'data';
    // A newer report must not inherit an old recommendation as if it targeted this explanation.
    document.evolution!.nodes.find(node => node.id === 'data')!.reports.push({
      ...document.evolution!.nodes.find(node => node.id === 'data')!.reports[0], created_revision: 3,
    });
    expect(render('overview', null, document)).not.toContain('只核对追加材料的统计周期');
  });
  it.each([null, { node_id: 'data', report_revision: 2 }])('keeps unbound advice in its actual check scope (%j)', focus => {
    const document = structuredClone(researchWritingDocument);
    document.checks = [{ request_id: 'core-check', created_revision: 2, source_range: document.source_range!,
      range: null, entry_ids: null, focus, unknowns: [], findings: [{ id: 'core-gap', target: null, requirement_refs: [],
        conclusion: statement('核心交付尚缺核对，近期只在完善辅助内容'), agreement: statement('先完成主交付'),
        change: statement('后续报告只列辅助工作'), impact: statement('主交付没有列回下一步'),
        next_step: { ...statement('先核对核心交付的缺口，保留已有成果'), kind: 'execute' } }] }];
    const before = structuredClone(document);
    const html = renderToStaticMarkup(<TaskNoteEvolutionReader document={document} view="overview" selectedNodeId={null}
      onSelect={() => {}} onViewChange={() => {}} onOpenTaskCheck={() => {}} />);
    const next = html.slice(html.indexOf('aria-label="建议下一步"'), html.indexOf('过程变化'));
    expect(next).toContain('先核对核心交付的缺口，保留已有成果');
    expect(next).toContain(focus ? '查看建议与依据' : '查看任务检查');
    expect(next).not.toContain('先核对当前阶段，再决定下一步');
    expect(document).toEqual(before);
    document.checks.push({ ...document.checks[0], request_id: 'new-empty-check', findings: [] });
    expect(render('overview', null, document)).not.toContain('先核对核心交付的缺口，保留已有成果');
  });
  it('puts the goal hero first, followed by the horizontal track, blockers, checks and collapsed support', () => {
    const document = keyDocumentDocument();
    const before = structuredClone(document);
    const html = renderToStaticMarkup(<TaskNoteEvolutionReader document={document} view="overview" selectedNodeId={null}
      checkContent={<p>一次任务检查</p>} onSelect={() => {}} onViewChange={() => {}} />);
    const sequence = ['本次要交付', '主线概览', '方向变化', '复盘当前阶段', '一次任务检查',
      'class="task-overview-support"', 'aria-label="交付进展"', 'aria-label="验收进度"', 'class="task-overview-process"', '仍需关注的支线',
      document.evolution!.summaries.at(-1)!.statement.text, '保持不变', '<h3>关键文档</h3>'];
    const positions = sequence.map(text => html.indexOf(text));
    expect(positions.every(position => position >= 0)).toBe(true);
    for (let index = 1; index < positions.length; index += 1) expect(positions[index]).toBeGreaterThan(positions[index - 1]);
    expect(document).toEqual(before);
    expect(html).not.toContain('<textarea');
  });
  it('retains the clean A1 overview hierarchy without inventing changes, progress or next-step facts', () => {
    const document = agreementDocument();
    document.evolution!.nodes = document.evolution!.nodes.filter(node => node.kind !== 'branch');
    for (const entry of document.entries) entry.feedback = [];
    const html = render('overview', null, document);
    expect(html).toContain('task-overview-hero');
    expect(html).toContain('task-overview-blockers');
    expect(html).toContain('task-overview-support');
    expect(html).toContain('去核对');
    expect(html).not.toContain('task-overview-next');
    expect(html).toContain('尚未记录方向变化');
    expect(html).toContain('复盘当前阶段');
    expect(html).not.toContain('先核对当前阶段，再决定下一步');
    expect(html).not.toContain('重新聚焦核心');
    expect(html).not.toContain('已记录 1 处追加要求');
    expect(html).not.toContain('已记录 1 处方向纠偏');
    expect(html).not.toContain('已记录 0 处');
    expect(render('overview')).toContain('范围待核对');
  });
  it('uses the latest recorded instruction for direction change, leaving subsequent result reports in progress', () => {
    const document = structuredClone(evolutionDocument);
    document.evolution!.nodes[2].kind = 'turn';
    document.evolution!.nodes.push({ id: 'reported', kind: 'turn', title: '助手报告完成初稿', origin_node_id: null,
      reports: [{ ...report('awaiting'), instruction: null, return_to_node_id: null }] });
    document.evolution!.mainline.push('reported');
    const html = render('overview', null, document);
    const direction = html.split('aria-label="方向变化"')[1].split('</section>')[0];
    expect(direction).toContain('用户要求先保留主线');
    expect(direction).toContain('回到主线交付');
    expect(direction).not.toContain('助手报告完成初稿');
    expect(html).toContain('助手报告完成初稿');
  });
  it('shows a saved user concern even when the organizer kept its work as a stage', () => {
    const document = agreementDocument();
    document.evolution!.nodes = document.evolution!.nodes.filter(node => node.kind !== 'branch');
    const reminder = statement('检查偏离，聚焦完成');
    for (const entry of document.entries) entry.feedback = [];
    document.entries[0].feedback = [{ ...reminder, intent: 'issue' }];
    const stage = document.evolution!.nodes.find(node => node.kind === 'stage')!;
    for (const node of document.evolution!.nodes) node.reports.at(-1)!.instruction = null;
    stage.reports.at(-1)!.instruction = reminder;
    const before = structuredClone(document);
    const html = render('overview', null, document);
    const direction = html.split('aria-label="方向变化"')[1].split('</section>')[0];
    expect(direction).toContain('用户提醒');
    expect(direction).toContain('检查偏离，聚焦完成');
    expect(direction).toContain(stage.title);
    expect(direction).toContain('回看提醒所在工作');
    expect(direction).not.toContain('尚未记录方向变化');
    expect(direction).not.toContain('此后重点');
    expect(direction).not.toContain('回到这个转折');
    expect(document).toEqual(before);
  });
  it.each(['unrelated', 'ambiguous'] as const)('keeps the reminder source without guessing an %s work link', scenario => {
    const document = agreementDocument();
    document.evolution!.nodes = document.evolution!.nodes.filter(node => node.kind !== 'branch');
    const reminder = statement('检查偏离，聚焦完成');
    for (const entry of document.entries) entry.feedback = [];
    document.entries[0].feedback = [{ ...reminder, intent: 'correct' }];
    for (const node of document.evolution!.nodes) node.reports.at(-1)!.instruction = scenario === 'ambiguous' ? reminder : null;
    const html = render('overview', null, document);
    const direction = html.split('aria-label="方向变化"')[1].split('</section>')[0];
    expect(direction).toContain('检查偏离，聚焦完成');
    expect(direction).toContain('查看依据 · 1');
    expect(direction).not.toContain('回看提醒所在工作');
    expect(direction).not.toContain('此后重点');
  });
  it('does not turn a continue authorization into a direction concern', () => {
    const document = agreementDocument();
    document.evolution!.nodes = document.evolution!.nodes.filter(node => node.kind !== 'branch');
    for (const entry of document.entries) entry.feedback = [];
    document.entries[0].feedback = [{ ...statement('继续按照计划完成'), intent: 'continue' }];
    const html = render('overview', null, document);
    const direction = html.split('aria-label="方向变化"')[1].split('</section>')[0];
    expect(direction).toContain('尚未记录方向变化');
    expect(direction).not.toContain('用户提醒');
  });
  it('shows the concrete purpose and named associations, with version and exact sources disclosed below', () => {
    const document = keyDocumentDocument();
    const html = renderToStaticMarkup(<TaskNoteEvolutionReader document={document} view="overview" selectedNodeId={null}
      onSelect={() => {}} onViewChange={() => {}} onSource={() => {}} />);
    for (const text of ['关键文档', agreementStory.document_case.title, agreementStory.document_case.purpose,
      agreementStory.document_case.location, agreementStory.document_case.version, '支持要求', '当时决定', '记录整理于', '打开原来源']) expect(html).toContain(text);
    expect(html).not.toContain('<textarea');
    expect(html).not.toContain('requirement_id');
    expect(taskNoteKeyDocuments(document)[0].requirements.every(item => item.current)).toBe(true);
  });
  it('retains a document through omitted summaries, appends versions, and leaves saved snapshots unchanged', () => {
    const document = keyDocumentDocument();
    const old = structuredClone(document);
    const first = taskNoteKeyDocuments(document)[0];
    document.evolution!.summaries.push({ ...document.evolution!.summaries.at(-1)!, created_revision: 4,
      documents: [{ ...first.value, version: statement(agreementStory.document_case.updated_version) }] });
    const current = taskNoteKeyDocuments(document)[0];
    expect(current.value.version!.text).toBe(agreementStory.document_case.updated_version);
    expect(current.history).toHaveLength(2);
    expect(current.history[0].value.version!.text).toBe(agreementStory.document_case.version);
    expect(taskNoteKeyDocuments(old)[0].value.version!.text).toBe(agreementStory.document_case.version);
    expect(render('overview', null, document)).toContain('此前记录 · 1');
  });
  it('flags an old agreement association instead of erasing the document or inheriting completion', () => {
    const document = keyDocumentDocument();
    document.entries[0].requirements.push({ ...statement(agreementStory.replacement_goal), id: 'g2', revision: 4,
      state: 'confirmed', purpose: 'goal', applicability: { kind: 'task', detail: null },
      replaces: { entry_id: document.entries[0].id, requirement_id: 'g1', revision: 1 }, change_reason: statement('用户明确替代原目标') });
    expect(taskNoteKeyDocuments(document)[0].requirements[0].current).toBe(false);
    const html = render('overview', null, document);
    expect(html).toContain('适用性待核对');
    expect(html).toContain(agreementStory.document_case.title);
    expect(html).toContain('范围待核对');
  });
  it('reads legacy records without fabricating documents or known versions', () => {
    expect(taskNoteKeyDocuments(evolutionDocument)).toEqual([]);
    const document = keyDocumentDocument();
    document.evolution!.summaries[0].documents![0].version = null;
    expect(render('overview', null, document)).toContain('当时版本未记录');
  });
});

export function structureDocument(): TaskNotesDocument {
  const document = structuredClone(evolutionDocument);
  document.run_id = agreementStory.run_id;
  document.evolution!.mainline = [...agreementStory.structure_case.mainline];
  document.evolution!.nodes = agreementStory.structure_case.nodes.map(node => ({
    ...node, kind: node.kind as 'goal' | 'stage' | 'branch', reports: [{ ...report('blocked'), created_revision: 1,
      return_to_node_id: node.kind === 'branch' ? 'delivery' : null }],
  }));
  return document;
}

describe('sourced structural corrections, not rewritten execution', () => {
  it('reads a branch correction and new return saved together without treating return as acceptance', () => {
    const document = structureDocument();
    document.revision = 2;
    const evolution = document.evolution!;
    evolution.nodes = evolution.nodes.filter(node => node.id !== 'regression');
    const old = structuredClone(document);
    const branch = evolution.nodes[1];
    branch.reports.push({ ...branch.reports[0], created_revision: 2, status: 'awaiting', return_to_node_id: 'progress',
      structure: {
        previous: { kind: 'stage', origin_node_id: null, after_node_id: 'goal', before_node_id: null },
        corrected: { kind: 'branch', origin_node_id: 'goal', after_node_id: null, before_node_id: null },
        reason: statement('原阶段应作为支线保留，主目标已有后续进展'),
      } });
    evolution.mainline.push('progress');
    evolution.nodes.push({ id: 'progress', kind: 'stage', title: '继续核对主目标', origin_node_id: null,
      reports: [{ ...report('awaiting'), created_revision: 2, return_to_node_id: null }] });
    const before = structuredClone(document);
    expect(projectTaskNoteEvolution(evolution).mainline).toEqual(['goal', 'progress']);
    const overview = render('overview', null, document);
    expect(overview).toContain('回到「继续核对主目标」');
    expect(overview).not.toContain('回归不代表支线已验收');
    const direction = render('direction', 'delivery', document);
    expect(direction).toContain('阶段 → 工作支线');
    expect(direction).toContain('返回：继续核对主目标');
    expect(direction).toContain('安装验证仍缺');
    const material = captureEvolutionMaterial(document, 'delivery', '2026-10-14T00:00:00Z');
    expect(material.experience.text).toContain('回归：继续核对主目标');
    expect(material.experience.text).toContain('安装验证仍缺');
    expect(document).toEqual(before);
    expect(projectTaskNoteEvolution(old.evolution!).mainline).toEqual(['goal', 'delivery']);
  });
  it('projects the same node onto the mainline, preserves its unresolved state and later reports inherit it', () => {
    const document = structureDocument();
    const old = structuredClone(document);
    const node = document.evolution!.nodes[1];
    node.reports.push({ ...node.reports[0], created_revision: 2, return_to_node_id: null,
      structure: agreementStory.structure_case.correction as NonNullable<TaskNoteEvolutionReport['structure']> });
    node.reports.push({ ...node.reports[0], created_revision: 3, return_to_node_id: null, summary: statement('继续核对，不恢复旧归属') });
    const effective = projectTaskNoteEvolution(document.evolution!);
    expect(effective.mainline).toEqual(agreementStory.structure_case.expected_mainline);
    expect(effective.nodes[1]).toMatchObject({ id: 'regression', kind: 'stage', origin_node_id: null });
    expect(document.evolution!.nodes[1].kind).toBe('branch');
    const html = render('direction', 'regression', document);
    expect(html.indexOf('确认目标')).toBeLessThan(html.indexOf('自动回归'));
    expect(html.indexOf('自动回归')).toBeLessThan(html.lastIndexOf('安装体验'));
    expect(html).toContain('归属已更正');
    expect(html).toContain('工作支线 → 阶段');
    expect(html).toContain('阻塞／失败未解');
    expect(html).not.toContain('task-evolution-branches');
    expect(render('direction', 'regression', old)).toContain('工作支线');
    expect(projectTaskNoteEvolution(old.evolution!).mainline).toEqual(agreementStory.structure_case.mainline);
    expect(node.reports[0]).toEqual(old.evolution!.nodes[1].reports[0]);
    document.evolution!.mainline = ['goal', 'extra', 'delivery'];
    document.evolution!.nodes.push({ id: 'extra', kind: 'stage', title: '补充验证', origin_node_id: null,
      reports: [{ ...node.reports.at(-1)!, created_revision: 4 }] });
    document.evolution!.nodes.push({ id: 'child', kind: 'branch', title: '回归的必要修复', origin_node_id: 'regression',
      reports: [{ ...node.reports.at(-1)!, created_revision: 4 }] });
    expect(projectTaskNoteEvolution(document.evolution!).mainline).toEqual(['goal', 'regression', 'extra', 'delivery']);
    expect(render('direction', 'child', document)).toContain('分出自：自动回归');
  });
});

function agreementDocument(): TaskNotesDocument {
  const document = structuredClone(evolutionDocument);
  const entry = document.entries[0];
  const refs = (key: string) => ({ entry_id: entry.id, requirement_id: key, revision: 1 });
  entry.requirements = agreementStory.requirements.map(item => ({ ...statement(item.text), id: item.key,
    revision: 1, state: 'confirmed', purpose: item.purpose as 'goal' | 'constraint' | 'acceptance',
    applicability: { kind: 'task', detail: null } }));
  document.evolution!.summaries[0].acceptance = { ...statement('完整验收为自动回归、安装体验'),
    requirement_refs: [refs('a1'), refs('a2')], goal_refs: [refs('g1')] };
  entry.requirements.push({ ...statement(agreementStory.local_requirement.text), id: 'l1', revision: 2,
    state: 'confirmed', purpose: 'constraint', applicability: { kind: 'stage', detail: statement('当前配色阶段') } });
  document.evolution!.summaries.push({ ...document.evolution!.summaries[0], created_revision: 3,
    statement: statement('现在只调颜色；助手声称全部完成'), acceptance: undefined });
  entry.reviews.push({ ...statement('自动回归通过，安装体验未验'), requirement_ref: refs('a1'),
    state: 'resolved', evidence_ids: ['e-pass'], remaining_questions: [], next_steps: [] });
  return document;
}

describe('current agreements from the shared long-task story', () => {
  it('uses acceptance items rather than recent stages in the delivery card', () => {
    const document = agreementDocument();
    const card = render('overview', null, document).match(/<section class="task-overview-card" aria-label="交付进展">[\s\S]*?<\/section>/)![0];
    expect(card).toContain('自动回归');
    expect(card).toContain('安装体验');
    expect(card).toContain('已核验');
    expect(card).toContain('待核验');
    expect(card).not.toContain('已保存阶段和状态');
    expect(taskNoteAgreements(document).acceptanceItems.map(item => item.verified)).toEqual([true, false]);
  });
  it('retains earlier recorded gaps when the latest stage has no questions', () => {
    const document = structuredClone(evolutionDocument);
    document.evolution!.nodes.find(node => node.id === 'delivery')!.reports.at(-1)!.remaining_questions = [];
    const card = render('overview', null, document).match(/<section class="task-overview-card" aria-label="交付进展">[\s\S]*?<\/section>/)![0];
    expect(card).toContain('已记录结果');
    expect(card).toContain('仍待确认');
    expect(card).toContain('安装验证仍缺');
    expect(card).not.toContain('已保存阶段和状态');
  });
  it('does not mark an acceptance row verified by an assistant claim or ambiguous review owners', () => {
    const claim = agreementDocument();
    claim.entries[0].evidence.find(item => item.id === 'e-pass')!.kind = 'agent_claim';
    expect(taskNoteAgreements(claim).acceptanceItems[0].verified).toBe(false);
    const ambiguous = agreementDocument();
    ambiguous.entries.push({ ...structuredClone(ambiguous.entries[0]), id: 'another-review', requirements: [] });
    expect(taskNoteAgreements(ambiguous).acceptanceItems[0].verified).toBe(false);
    expect(taskNoteAgreements(ambiguous).progress.percent).toBeNull();
  });
  it('only reserves branch lanes when the recorded path has relationships', () => {
    expect(render('direction')).toContain('data-has-relations="true"');
    const document = structuredClone(evolutionDocument);
    document.evolution!.nodes = document.evolution!.nodes.filter(node => node.kind !== 'branch' && node.kind !== 'turn');
    document.evolution!.mainline = document.evolution!.mainline.filter(id => document.evolution!.nodes.some(node => node.id === id));
    expect(render('direction', null, document)).toContain('data-has-relations="false"');
  });
  it('shows the recorded goal when no goal agreement was captured, without calling it a confirmed current goal', () => {
    const document = structuredClone(evolutionDocument);
    document.entries = [];
    const hero = render('overview', null, document).match(/<header class="task-overview-hero"[\s\S]*?<\/header>/)![0];
    expect(hero).toContain('aria-label="已记录目标"');
    expect(hero).toContain('<h2>交付可读任务走向</h2>');
    expect(hero).toContain('来自已保存脉络 · 当前适用范围待核对');
    expect(hero).not.toContain('本次要交付');
    expect(taskNoteAgreements(document).goals).toHaveLength(0);
    expect(taskNoteAgreements(document).progress.percent).toBeNull();
  });
  it('keeps all recorded goals and does not substitute a latest-stage summary', () => {
    const document = structuredClone(evolutionDocument);
    document.entries = [];
    document.evolution!.nodes.push({ ...document.evolution!.nodes[0], id: 'second-goal', title: '另一项已记录目标' });
    document.evolution!.mainline.splice(1, 0, 'second-goal');
    const hero = render('overview', null, document).match(/<header class="task-overview-hero"[\s\S]*?<\/header>/)![0];
    expect(hero).toContain('<h2>交付可读任务走向</h2>');
    expect(hero).toContain('<h2>另一项已记录目标</h2>');
    expect(hero).not.toContain('为核对兼容性临时展开');
  });
  it('does not promote a recorded goal after an explicit cancellation or while a goal proposal is undecided', () => {
    for (const state of ['superseded', 'proposed'] as const) {
      const document = agreementDocument();
      document.entries[0].requirements.push({ ...document.entries[0].requirements[0], revision: 5, state });
      const hero = render('overview', null, document).match(/<header class="task-overview-hero"[\s\S]*?<\/header>/)![0];
      expect(hero).not.toContain('<h2>交付可读任务走向</h2>');
      expect(hero).toContain('当前目标尚未确认适用范围');
    }
    const cancelled = structuredClone(evolutionDocument);
    cancelled.entries = [];
    cancelled.evolution!.nodes[0].reports.at(-1)!.status = 'cancelled';
    expect(render('overview', null, cancelled).match(/<header class="task-overview-hero"[\s\S]*?<\/header>/)![0])
      .not.toContain('<h2>交付可读任务走向</h2>');
  });
  it('keeps the agreement text visible with one source entrance rather than repeated disclosures', () => {
    const html = render('overview', null, agreementDocument());
    for (const item of agreementStory.requirements.filter(item => item.purpose !== 'acceptance')) expect(html).toContain(item.text);
    expect(html).toContain(agreementStory.local_requirement.text);
    expect(html).toContain('查看约定依据 · 4');
    expect(html).not.toContain('核对目标依据');
    expect(html).not.toContain('>核对依据</summary>');
    expect(html).not.toContain('class="task-agreement-evidence-body"');
  });
  it('can display exact statement sources directly inside the already opened evidence group', () => {
    const value = statement('保持初始目标');
    const html = renderToStaticMarkup(<Statement value={value} inlineSources onSource={() => {}} />);
    expect(html).toContain(value.text);
    expect(html).toContain(`<blockquote>${value.sources[0].excerpt}</blockquote>`);
    expect(html).toContain('打开原来源');
    expect(html).not.toContain('<details');
  });
  it('keeps the task goal above a local summary and computes only confirmed acceptance', () => {
    const document = agreementDocument();
    const agreements = taskNoteAgreements(document);
    expect(agreements.goals.map(item => item.requirement.text)).toEqual(['看懂任务主线']);
    expect(agreements.local.map(item => item.requirement.text)).toEqual(['本阶段只调颜色']);
    expect(agreements.progress).toMatchObject(agreementStory.expected);
    const html = render('overview', null, document);
    for (const text of ['当前目标', '看懂任务主线', '保持不变', '手动触发整理', '保留未解问题', '局部调整', '本阶段只调颜色', '50%', '1/2 项', '安装体验']) expect(html).toContain(text);
    expect(html.indexOf('看懂任务主线')).toBeLessThan(html.indexOf('现在只调颜色'));
    expect(html).not.toContain('requirement_id');
  });
  it('does not inherit old progress after an explicit goal replacement', () => {
    const document = agreementDocument();
    document.entries[0].requirements.push({ ...statement(agreementStory.replacement_goal), id: 'g2', revision: 4,
      state: 'confirmed', purpose: 'goal', applicability: { kind: 'task', detail: null },
      replaces: { entry_id: document.entries[0].id, requirement_id: 'g1', revision: 1 }, change_reason: statement('用户明确替代原目标') });
    const current = taskNoteAgreements(document);
    expect(current.goals.map(item => item.requirement.text)).toEqual([agreementStory.replacement_goal]);
    expect(current.constraints).toHaveLength(2);
    expect(current.progress.percent).toBeNull();
    expect(render('overview', null, document)).toContain('目标或验收范围已变化');
  });
  it('keeps a proposal separate and does not let an additional goal overwrite the first', () => {
    const document = agreementDocument();
    document.entries[0].requirements.push({ ...statement('新增目标建议'), id: 'g2', revision: 4, state: 'proposed', purpose: 'goal', applicability: { kind: 'task', detail: null } });
    expect(taskNoteAgreements(document).goals).toHaveLength(1);
    expect(taskNoteAgreements(document).proposed).toHaveLength(1);
    document.entries[0].requirements.at(-1)!.state = 'confirmed';
    expect(taskNoteAgreements(document).progress.percent).toBeNull();
    expect(render('overview', null, document)).toContain('看懂任务主线');
    expect(render('overview', null, document)).toContain('新增目标建议');
  });
  it('never invents a denominator for legacy, an incomplete scope or an unconfirmed acceptance addition', () => {
    expect(taskNoteAgreements(evolutionDocument).progress.percent).toBeNull();
    const document = agreementDocument();
    delete document.evolution!.summaries[0].acceptance;
    expect(render('overview', null, document)).toContain('尚未确认完整验收清单');
    const pending = agreementDocument();
    pending.entries[0].requirements.push({ ...statement('新增性能验收待决定'), id: 'a3', revision: 4,
      state: 'proposed', purpose: 'acceptance', applicability: { kind: 'task', detail: null } });
    expect(taskNoteAgreements(pending).progress.percent).toBeNull();
  });
  it('keeps deferred acceptance in the denominator and invalidates a reopened result', () => {
    const document = agreementDocument();
    document.entries[0].reviews.push({ ...statement('回归再次失败'), requirement_ref: { entry_id: document.entries[0].id, requirement_id: 'a1', revision: 1 },
      state: 'reopened', evidence_ids: ['e-fail'], remaining_questions: [statement('失败未解')], next_steps: [] });
    expect(taskNoteAgreements(document).progress).toMatchObject({ completed: 0, total: 2, percent: 0 });
  });
  it('handles an unidentified acceptance addition without guessing its scope or crashing', () => {
    const document = agreementDocument();
    document.entries[0].requirements.push({ ...statement('旧验收项，无可认领身份'), state: 'confirmed', purpose: 'acceptance' });
    expect(taskNoteAgreements(document).progress.percent).toBeNull();
  });
  it('adjusts the denominator only after explicit cancellation, not omission or deferral', () => {
    const document = agreementDocument();
    document.entries[0].requirements.push({ ...document.entries[0].requirements[4], revision: 4,
      state: 'superseded', change_reason: statement('用户明确取消安装体验验收') });
    expect(taskNoteAgreements(document).progress).toMatchObject({ completed: 1, total: 1, percent: 100, cancelled: 1 });
    expect(render('overview', null, document)).toContain('1 项已明确取消');
  });
  it('does not revive a retired goal when its replacement is later cancelled', () => {
    const document = agreementDocument();
    const replacement = { ...statement(agreementStory.replacement_goal), id: 'g2', revision: 3,
      state: 'confirmed' as const, purpose: 'goal' as const, applicability: { kind: 'task' as const, detail: null },
      replaces: { entry_id: document.entries[0].id, requirement_id: 'g1', revision: 1 }, change_reason: statement('用户明确替代原目标') };
    document.entries[0].requirements.push(replacement, { ...replacement, revision: 4, state: 'superseded', change_reason: statement('取消新目标，没有恢复旧目标') });
    expect(taskNoteAgreements(document).goals).toHaveLength(0);
    expect(taskNoteAgreements(document).progress.percent).toBeNull();
  });
  it('allows multiple compatible goals when the complete scope explicitly confirms both', () => {
    const document = agreementDocument();
    document.entries[0].requirements.push({ ...statement('经验可复用'), id: 'g2', revision: 1, state: 'confirmed', purpose: 'goal', applicability: { kind: 'task', detail: null } });
    document.evolution!.summaries[0].acceptance!.goal_refs.push({ entry_id: document.entries[0].id, requirement_id: 'g2', revision: 1 });
    expect(taskNoteAgreements(document).progress.percent).toBe(50);
    expect(render('overview', null, document)).not.toContain('目标归属待核对');
  });
});
describe('portable task evolution reader', () => {
  it('offers node reuse only through a host capability, without adding a material owner', () => {
    expect(render('direction', 'compat')).not.toContain('使用这一段');
    const html = renderToStaticMarkup(<TaskNoteEvolutionReader document={evolutionDocument} view="direction" selectedNodeId="compat"
      onSelect={() => {}} onViewChange={() => {}} onReuseNode={() => {}} />);
    expect(html).toContain('引用本段内容');
    expect(html).toContain('先预览，再选择附入对话、侧聊或收藏');
  });
  it('shows the saved overview and its own partial scope, not an item wall or runtime completion', () => {
    const html = render('overview');
    expect(html).toContain('主线已完成源码，兼容支线仍待安装核验');
    expect(html).toContain('早期对话未保留');
    expect(html).not.toContain('助手选择先排查兼容性');
    expect(html).not.toContain('起始消息 ID');
  });
  it('keeps branch status separate from return to mainline and selection', () => {
    const html = render('direction', 'compat');
    expect(html).toContain('data-status="awaiting"');
    expect(html).toContain('待核验／决定');
    expect(html).toContain('返回：回到主线交付');
    expect(html).toContain('分出自：交付可读任务走向');
    expect(html).not.toContain('data-status="verified"');
  });
  it('shows saved return state on collapsed branch cards without live execution and avoids duplicating open questions when expanded', () => {
    const collapsedDirection = render('direction', null);
    const collapsedButton = collapsedDirection.match(/data-evolution-node="compat"[\s\S]*?<\/button>/)![0];
    expect(collapsedButton).toContain('已回到主线');
    expect(collapsedButton).toContain('class="task-branch-open-question"');
    expect(collapsedButton).toContain('安装验证仍缺');
    const expandedDirection = render('direction', 'compat');
    const expandedButton = expandedDirection.match(/data-evolution-node="compat"[\s\S]*?<\/button>/)![0];
    expect(expandedButton).not.toContain('class="task-branch-open-question"');
    expect(expandedDirection).toContain('安装验证仍缺');
  });
  it('diagnoses the selected branch with instruction, choice, result and remaining questions', () => {
    const html = render('diagnosis', 'compat');
    for (const text of ['用户要求先保留主线', '助手选择先排查兼容性', '只完成源码修复，安装未验', '安装验证仍缺']) expect(html).toContain(text);
    expect(html).toContain('此前判断');
    expect(html).toContain('宿主未提供来源打开能力');
    expect(html).not.toContain('>定位消息<');
  });
  it('states the selected review status once without hiding its result scope or previous judgments', () => {
    const html = render('diagnosis', 'compat');
    expect(html.match(/待核验／决定/g)).toHaveLength(1);
    expect(html).toMatch(/data-evolution-node="compat"[^>]*data-status="awaiting"/);
    expect(html).toContain('只完成源码修复，安装未验');
    expect(html).toContain('<strong>只完成源码修复，安装未验</strong>');
    expect(html).toContain('安装验证仍缺');
    expect(html).toContain('此前判断 · 1');
  });
  it('expands a review in its original list while leaving other concerns closed', () => {
    const document = structuredClone(evolutionDocument);
    document.evolution!.nodes.push({ id: 'narrow-window', kind: 'branch', title: '窄窗样式调整', origin_node_id: 'goal',
      reports: [{ ...report('awaiting'), instruction: statement('本阶段只修窄窗') }] });
    const html = render('diagnosis', 'compat', document);
    expect(html).toMatch(/data-evolution-node="compat"[^>]*aria-expanded="true"[^>]*aria-controls="[^"]+"/);
    expect(html).toMatch(/data-evolution-node="narrow-window"[^>]*aria-expanded="false"/);
    expect(html).toContain('只完成源码修复，安装未验');
    expect(html).not.toContain('本阶段只修窄窗');
    expect(html).not.toContain('>返回脉络<');
  });
  it('keeps an explicitly chosen mainline stage beside the pending branches', () => {
    const html = render('diagnosis', 'delivery');
    expect(html).toMatch(/data-evolution-node="delivery"[^>]*aria-expanded="true"/);
    expect(html).toMatch(/data-evolution-node="compat"[^>]*aria-expanded="false"/);
    expect(html).toContain('查看脉络位置');
  });
  it('leaves the review list readable without replacing a removed selection', () => {
    const html = render('diagnosis', 'removed');
    expect(html).toContain('所选阶段已不在当前记录中');
    expect(html).toMatch(/data-evolution-node="compat"[^>]*aria-expanded="false"/);
    expect(html).not.toContain('aria-expanded="true"');
  });
  it('keeps review pagination available with a selected concern outside the first batch', () => {
    const document = structuredClone(evolutionDocument);
    for (let index = 1; index <= 24; index++) document.evolution!.nodes.push({ id: `concern-${index}`, kind: 'branch',
      title: `待核对支线 ${index}`, origin_node_id: 'goal', reports: [report('awaiting')] });
    const html = render('diagnosis', 'concern-24', document);
    expect(html).toContain('data-evolution-node="compat"');
    expect(html).toMatch(/data-evolution-node="concern-24"[^>]*aria-expanded="true"/);
    expect(html).toContain('展开后续阶段／支线');
    expect(html).not.toContain('data-evolution-node="concern-23"');
  });
  it('does not fabricate a direction for legacy records or a missing selection', () => {
    const overview = render('overview', null, { ...evolutionDocument, evolution: undefined });
    expect(overview).toContain('已记下');
    expect(overview).toContain(evolutionDocument.entries.at(-1)!.title);
    expect(overview).not.toContain('尚未整理任务脉络');
    expect(render('diagnosis', 'removed')).toContain('所选阶段已不在当前记录中');
    expect(render('diagnosis', 'removed')).not.toContain('助手选择先排查兼容性');
    expect(render('direction', 'removed')).toContain('所选阶段已不在当前记录中');
    expect(render('direction', 'removed')).not.toContain('aria-pressed="true"');
  });
  it('does not paint missing status as running or generate a return path', () => {
    const document = structuredClone(evolutionDocument);
    document.evolution!.nodes[1].reports = [{ ...report('unknown'), return_to_node_id: null }];
    const html = render('direction', 'compat', document);
    expect(html).toContain('data-status="unknown"');
    expect(html).toContain('还没看到回到主线的记录');
  });
  it('marks a corrected interpretation on its own node and overview without rewriting execution status', () => {
    const document = structuredClone(evolutionDocument);
    document.entries.push({ ...document.entries[0], id: 'correction', origin: 'manual',
      task_context: { text: '这是我追加的要求，不是助手自行扩展', basis: 'manual', sources: [] },
      evolution_target: { node_id: 'compat', report_revision: 2 } });
    expect(render('overview', null, document)).toContain('有 1 处解释待回应');
    const html = render('direction', 'compat', document);
    expect(html).toContain('这是我追加的要求，不是助手自行扩展');
    expect(html).toContain('用户更正 · 待后续整理回应');
    expect(html).toContain('data-status="awaiting"');
    expect(html).not.toContain('更正这段理解'); // Read-only external host.
    document.evolution!.nodes[1].reports.push({ ...report('awaiting'), created_revision: 4,
      observation_responses: [{ entry_id: 'correction', response: statement('已按用户追加要求重新解释，安装仍未验证') }] });
    const updated = render('diagnosis', 'compat', document);
    expect(updated).toContain('已有整理回应，仍需核对');
    expect(updated).toContain('已按用户追加要求重新解释，安装仍未验证');
    expect(updated).not.toContain('用户更正 · 待后续整理回应');
    expect(render('overview', null, document)).not.toContain('有 1 处解释待回应');
  });
  it.each(['verified', 'cancelled'] as const)('keeps an unanswered correction discoverable after a branch was %s', status => {
    const document = structuredClone(evolutionDocument);
    const branch = document.evolution!.nodes[1];
    const evidence = document.entries[0].evidence.find(item => item.id === 'e-pass')!;
    const priorReport = { ...report(status), result: evidence, remaining_questions: [],
      evidence_refs: [{ entry_id: document.entries[0].id, evidence_id: evidence.id }] };
    branch.reports = [priorReport];
    expect(render('overview', null, document).split('task-overview-process')[1]).not.toContain('data-evolution-node="compat"');
    document.entries.push({ ...document.entries[0], id: 'new-correction', origin: 'manual',
      task_context: { text: '请核对这段解释的范围，我没有认可整项交付', basis: 'manual', sources: [] },
      evolution_target: { node_id: branch.id, report_revision: 2 } });
    for (const view of ['overview', 'diagnosis'] as const) {
      const html = render(view, null, document);
      expect(html).toContain('data-evolution-node="compat"');
      expect(html).toContain(`data-status="${status}"`);
      expect(html).toContain('解释待回应');
    }
    branch.reports.push({ ...priorReport, created_revision: 5, observation_responses: [
      { entry_id: 'new-correction', response: statement('已明确只核验定向自动回归，不代表整项交付') },
    ] });
    expect(render('overview', null, document).split('task-overview-process')[1]).not.toContain('data-evolution-node="compat"');
    expect(render('direction', branch.id, document)).toContain('已有整理回应，仍需核对');
  });
});

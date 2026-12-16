import type { TaskNoteEvolutionReport, TaskNotesDocument, TaskNoteStatement } from '@yunbao/workstation-shared-types';

// Anonymous, authored reading fixture. It is not generated-model or execution evidence.
const runId = 'research-writing-example';
const fact = (text: string, messageId: string): TaskNoteStatement => ({
  text, basis: 'source', sources: [{ key: { kind: 'message', run_id: runId, message_id: messageId }, excerpt: text }],
});
const report = (summary: string, messageId: string, status: TaskNoteEvolutionReport['status'], extra: Partial<TaskNoteEvolutionReport> = {}): TaskNoteEvolutionReport => ({
  summary: fact(summary, messageId), instruction: null, choice: null, result: null, status,
  evidence_refs: [], remaining_questions: [], return_to_node_id: null, created_revision: 2, ...extra,
});
const sourceRange = {
  captured_at: '2026-10-08T02:00:00Z', first_message_id: 'brief', last_message_id: 'draft',
  coverage: 'partial' as const, limitations: ['匿名阅读样例，仅包含列出的反馈与产物'],
};

export const researchWritingDocument: TaskNotesDocument = {
  id: 'research-writing-record', run_id: runId, revision: 2, updated_at: sourceRange.captured_at,
  last_update_request_id: null, source_range: sourceRange,
  entries: [{
    id: 'brief', title: '调研结论转为决策简报', task_context: fact('比较三个服务方案，为负责人提供决策依据。', 'brief'),
    requirements: [
      { ...fact('比较三个服务方案，形成有来源的决策简报。', 'brief'), id: 'goal', revision: 1,
        state: 'confirmed', purpose: 'goal', applicability: { kind: 'task', detail: null } },
      { ...fact('保留出处，缺少依据的数字不写成结论。', 'brief'), id: 'sources', revision: 1,
        state: 'confirmed', purpose: 'constraint', applicability: { kind: 'task', detail: null } },
    ],
    feedback: [], attempts: [], reviews: [], relations: [], origin: 'machine', created_revision: 1, updated_revision: 2,
    evidence: [
      { ...fact('已按负责人视角改写两页简报，并附资料来源。', 'draft'), id: 'draft-created', kind: 'agent_claim', scope: '简报初稿', outcome: 'reported' },
      { ...fact('还需要确认第三个方案的数据口径与建议顺序。', 'review'), id: 'review-pending', kind: 'user_report', scope: '数据口径与建议', outcome: 'unknown' },
    ],
  }],
  evolution: {
    mainline: ['goal', 'audience', 'draft'],
    summaries: [{
      statement: fact('调研已形成简报初稿；受众调整已纳入，数据口径与建议仍待确认。', 'draft'),
      source_range: sourceRange, created_revision: 2,
      documents: [{ title: '服务方案决策简报', location: 'outputs/服务方案决策简报.md',
        purpose: fact('供负责人比较方案和选择下一步。当前是初稿。', 'draft'),
        requirement_refs: [{ entry_id: 'brief', requirement_id: 'goal', revision: 1 }],
        decision_refs: [{ node_id: 'audience', report_revision: 2 }], version: fact('初稿，尚未确认', 'draft') }],
    }],
    nodes: [
      { id: 'goal', kind: 'goal', title: '比较方案，保留出处', origin_node_id: null,
        reports: [report('目标与引用要求已明确。', 'brief', 'running')] },
      { id: 'audience', kind: 'turn', title: '改为面向负责人的两页简报', origin_node_id: null,
        reports: [report('用户明确调整受众与篇幅；原比较目标及引用要求不变。', 'audience', 'running', {
          instruction: fact('补充这份访谈材料，改为给负责人看的两页简报，保留出处。', 'audience'),
          choice: fact('按成本、适用条件和风险重组内容，缩短背景介绍。', 'outline'),
          result: fact('新提纲已纳入受众和篇幅要求，尚未确认最终内容。', 'outline'),
        })] },
      { id: 'data', kind: 'branch', title: '核对追加材料的数据口径', origin_node_id: 'audience',
        reports: [report('追加访谈与原资料口径不同，需要先确认可比范围。', 'source-gap', 'awaiting', {
          instruction: fact('新增材料仅作补充，未经核实的数字不要合并。', 'source-request'),
          choice: fact('在初稿中保留差异说明，暂不据此给出量化排名。', 'draft'),
          remaining_questions: [fact('第三个方案是否采用相同统计周期？', 'source-gap')], return_to_node_id: 'draft',
        })] },
      { id: 'draft', kind: 'stage', title: '简报初稿已整理，等待确认', origin_node_id: null,
        reports: [report('内容已按新受众修订；形成初稿不等于建议已被认可。', 'draft', 'awaiting', {
          instruction: fact('请保留比较依据，给出清楚的建议和待确认项。', 'brief'),
          choice: fact('先给比较结论，再列适用条件、数据缺口和下一步。', 'draft'),
          result: fact('两页初稿及来源已整理，建议顺序与数据口径仍待确认。', 'review'),
          evidence_refs: [{ entry_id: 'brief', evidence_id: 'draft-created' }, { entry_id: 'brief', evidence_id: 'review-pending' }],
          remaining_questions: [fact('建议顺序是否符合负责人的决策重点？', 'review'), fact('追加材料的数据口径尚未核实。', 'source-gap')],
        })] },
    ],
  },
};

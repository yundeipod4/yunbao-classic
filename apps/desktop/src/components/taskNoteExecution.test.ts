import { describe, expect, it } from 'vitest';
import type { TaskNoteCheckFinding, TaskNoteCheckReport, TaskNotesDocument } from '@yunbao/workstation-shared-types';
import { canonicalSnapshotForMessages } from '../testSupport/canonicalProjectionFixtures';
import { projectTaskNoteCheckWork, projectTaskNoteExecution, taskNoteBranchFollowups } from './taskNoteExecution';
import { taskNoteReturnTarget } from './taskNoteEvolutionReading';
import { taskNoteNodeChatSources } from './taskNoteRelations';
import { researchWritingDocument } from '../testSupport/taskNoteResearchFixture';

describe('reading the return from a branch', () => {
  const document = structuredClone(researchWritingDocument);
  const evolution = document.evolution!;
  const branch = evolution.nodes.find(node => node.id === 'data')!;
  const stage = evolution.nodes.find(node => node.id === 'draft')!.reports[0];
  const ref = (id: string, text: string) => ({ text, basis: 'source' as const,
    sources: [{ key: { kind: 'message' as const, run_id: document.run_id, message_id: id }, excerpt: text }] });
  const request = '回到发布说明，请写下兼容范围。', output = '发布说明：支持已有配置。';
  branch.reports[0].choice = ref('branch-answer', '核对旧配置。');
  // A real compression marker can sit between the branch origin and its next work stage.
  branch.reports[0].return_to_node_id = null;
  evolution.nodes.push({ ...branch, kind: 'compaction', id: 'digest', origin_node_id: null });
  evolution.mainline.splice(evolution.mainline.indexOf('draft'), 0, 'digest');
  stage.instruction = ref('resume', request);
  stage.result = ref('delivery', output);
  document.entries[0].evidence[0] = { ...document.entries[0].evidence[0], ...stage.result };
  function read(reply: string, instruction = request) {
    const snapshot = canonicalSnapshotForMessages([
      { id: 'work', agent: 'User', text: '检查兼容性。' },
      { id: 'branch-answer', agent: '云宝', text: '核对旧配置。', turnId: 'work' },
      { id: 'resume', agent: 'User', text: instruction },
      { id: 'ack', agent: '云宝', text: '好的。', turnId: 'resume' },
      { id: 'publish', agent: 'User', text: '请给出说明。' },
      { id: 'delivery', agent: '云宝', text: reply, turnId: 'publish' },
    ], 'idle', { run_id: document.run_id });
    return taskNoteBranchFollowups(document, evolution, projectTaskNoteExecution(snapshot, document)).get(branch.id);
  }
  it('links the actual output separately from the request, without adding a work round for the request', () => {
    expect(taskNoteReturnTarget(branch, evolution, read(output))).toBe('draft');
    expect(read(output)).toMatchObject({ workRounds: 1, request: { position: 2 }, output: { position: 3, heading: output } });
  });
  it('keeps the request open when the assistant acknowledges it or continues the branch', () => {
    for (const text of ['好的，稍后回去。', '继续核对旧配置。']) {
      const transition = read(text);
      expect(transition?.request.position).toBe(2);
      expect(transition?.output).toBeUndefined();
      const saved = { ...branch, reports: [{ ...branch.reports[0], return_to_node_id: 'draft' }] };
      expect(taskNoteReturnTarget(saved, evolution, transition)).toBeNull();
      expect(taskNoteReturnTarget(saved, evolution)).toBe('draft');
    }
    expect(read(output, '是否要回到发布说明？')).toBeUndefined();
  });
  it('recognizes natural Chinese and English return instructions while rejecting quotes, questions and conditions', () => {
    const readWithCitedInstruction = (instruction: string) => {
      const prev = stage.instruction;
      stage.instruction = ref('resume', instruction);
      try {
        return read(output, instruction);
      } finally {
        stage.instruction = prev;
      }
    };
    for (const direct of [
      '好，回到发布说明，请写下兼容范围。',
      '先不查了，回到发布说明。',
      '旧配置先放一放，继续写发布说明。',
      '先回发布说明吧，把结论合进去。',
      'OK, let\'s get back to the release notes.',
    ]) {
      expect(readWithCitedInstruction(direct)).toMatchObject({ workRounds: 1, request: { position: 2 }, output: { position: 3 } });
    }
    for (const nonDirect of [
      '是否要回到发布说明？',
      '要不要先回发布说明？',
      '材料里写着“回到发布说明”。',
      '如果旧配置确认了，再回到发布说明。',
    ]) {
      expect(readWithCitedInstruction(nonDirect)).toBeUndefined();
    }
  });
  it('retains branch followups when the prior round also touched an unrelated or explicitly returned sibling branch', () => {
    const multiDoc = structuredClone(document);
    const multiEvo = multiDoc.evolution!;
    const earlierStage = multiEvo.nodes.find(node => node.id === 'goal')!;
    multiEvo.nodes.push({
      ...branch,
      id: 'parallel-note',
      title: '顺带核对附录引用',
      origin_node_id: earlierStage.id,
      reports: [{ ...branch.reports[0], choice: ref('branch-answer', '核对旧配置。'), return_to_node_id: null }],
    });
    const snapshot = canonicalSnapshotForMessages([
      { id: 'work', agent: 'User', text: '检查兼容性。' },
      { id: 'branch-answer', agent: '云宝', text: '核对旧配置。', turnId: 'work' },
      { id: 'resume', agent: 'User', text: request },
      { id: 'ack', agent: '云宝', text: '好的。', turnId: 'resume' },
      { id: 'publish', agent: 'User', text: '请给出说明。' },
      { id: 'delivery', agent: '云宝', text: output, turnId: 'publish' },
    ], 'idle', { run_id: multiDoc.run_id });
    const followups = taskNoteBranchFollowups(multiDoc, multiEvo, projectTaskNoteExecution(snapshot, multiDoc));
    expect(followups.get(branch.id)).toMatchObject({ workRounds: 1, request: { position: 2 }, output: { position: 3 } });
    expect(followups.get('parallel-note')).toBeUndefined();
  });
  it('flags partial branch round counts when earlier branch sources precede the loaded message page', () => {
    const pagedDoc = structuredClone(document);
    const pagedEvo = pagedDoc.evolution!;
    const pagedBranch = pagedEvo.nodes.find(node => node.id === 'data')!;
    pagedBranch.reports[0].instruction = ref('unloaded-early-msg', '早期支线起点');
    const snapshot = canonicalSnapshotForMessages([
      { id: 'work', agent: 'User', text: '检查兼容性。' },
      { id: 'branch-answer', agent: '云宝', text: '核对旧配置。', turnId: 'work' },
      { id: 'resume', agent: 'User', text: request },
      { id: 'ack', agent: '云宝', text: '好的。', turnId: 'resume' },
    ], 'idle', {
      run_id: pagedDoc.run_id,
      message_page: { start: 10, executions: { count: 7, ordinals: { work: 6, resume: 7 } } },
    });
    const followup = taskNoteBranchFollowups(pagedDoc, pagedEvo, projectTaskNoteExecution(snapshot, pagedDoc)).get(pagedBranch.id);
    expect(followup).toMatchObject({ workRounds: 1, partialWorkRounds: true, request: { position: 7 } });
  });
});

describe('check findings linked to retained work, not a drift verdict', () => {
  const document = researchWritingDocument;
  const node = document.evolution!.nodes.find(item => item.id === 'audience')!;
  const source = node.reports[0].choice!;
  const finding: TaskNoteCheckFinding = {
    id: 'finding', target: null, requirement_refs: [],
    agreement: document.entries[0].task_context!, change: source,
    conclusion: { ...source, text: '受众调整获得允许，交付仍待核对。', basis: 'inference' },
    impact: { ...source, text: '有新提纲，尚未确认决策简报完成。', basis: 'inference' },
    next_step: { ...source, text: '对照目标核对初稿。', basis: 'inference', kind: 'execute' },
  };
  const check: TaskNoteCheckReport = {
    request_id: 'check', created_revision: 2, source_range: document.source_range!,
    range: null, entry_ids: null, focus: null, findings: [finding], unknowns: [],
  };
  const snapshot = () => canonicalSnapshotForMessages([
    { id: 'audience', agent: 'User', text: '调整受众' },
    { id: 'outline', agent: '云宝', text: '已有新提纲', turnId: 'audience' },
    { id: 'unrelated', agent: '云宝', text: '不相关工作', turnId: 'other-turn' },
  ], 'idle', { run_id: document.run_id });

  it('names exact-source work, deduplicates a round, and preserves the unresolved delivery and legal change', () => {
    const before = JSON.stringify(document);
    const execution = projectTaskNoteExecution(snapshot(), document);
    expect(projectTaskNoteCheckWork(document, check, finding, execution)).toEqual([{
      title: node.title, target: { node_id: 'audience', report_revision: 2 }, roundCount: 1,
      status: 'running', remainingQuestionCount: 0,
    }]);
    expect(finding.impact.text).toContain('尚未确认');
    expect(finding.conclusion.text).toContain('获得允许');
    expect(JSON.stringify(document)).toBe(before);
  });

  it('does not include later work or count a later report toward a past check', () => {
    const updated = structuredClone(document);
    const work = updated.evolution!.nodes.find(item => item.id === node.id)!;
    work.reports[0].status = 'awaiting';
    work.reports[0].remaining_questions = [source];
    work.reports.push({ ...work.reports[0], created_revision: 3, status: 'verified', remaining_questions: [], summary: { ...source,
      sources: [{ key: { kind: 'message', run_id: document.run_id, message_id: 'unrelated' }, excerpt: '后续工作' }],
    } });
    updated.evolution!.nodes.push({ ...node, id: 'later-work', reports: [{ ...node.reports[0], created_revision: 3 }] });
    const execution = projectTaskNoteExecution(snapshot(), updated);
    expect(execution.rounds.find(round => round.id === 'other-turn')!.nodeIds).toContain(node.id);
    expect(projectTaskNoteCheckWork(updated, check, finding, execution)).toEqual([{
      title: node.title, target: { node_id: node.id, report_revision: 2 }, roundCount: 1,
      status: 'awaiting', remainingQuestionCount: 1,
    }]);
  });

  it('keeps named work readable when the host has no execution or only another task', () => {
    const other = projectTaskNoteExecution(canonicalSnapshotForMessages([
      { id: 'outline', agent: '云宝', text: '同名但不同任务', turnId: 'audience' },
    ]));
    for (const execution of [null, other, projectTaskNoteExecution({ ...snapshot(), turns: [] })]) {
      expect(projectTaskNoteCheckWork(document, check, finding, execution)).toEqual([{
        title: node.title, target: { node_id: node.id, report_revision: 2 }, roundCount: null,
        status: 'running', remainingQuestionCount: 0,
      }]);
    }
  });

  it('does not invent related work from a goal-only target, similar words or a shared agreement', () => {
    const agreement = document.evolution!.nodes.find(item => item.id === 'goal')!.reports[0].summary;
    const unsupported = { ...finding, target: { node_id: 'goal', report_revision: 2 },
      conclusion: agreement, change: { ...source, sources: [] }, impact: { ...finding.impact, sources: [] },
      next_step: { ...finding.next_step, sources: [] } };
    expect(projectTaskNoteCheckWork(document, check, unsupported, projectTaskNoteExecution(snapshot(), document))).toEqual([]);
  });

  it('matches exact block and message identities without counting the same execution twice', () => {
    const execution = projectTaskNoteExecution(snapshot(), document);
    const block = execution.rounds[0].items.find(item => item.role === 'assistant')!.source;
    const updated = structuredClone(document);
    updated.evolution!.nodes.find(item => item.id === node.id)!.reports[0].choice!.sources.push(block);
    const observed = { ...finding, change: { ...source, sources: [block] }, impact: { ...finding.impact, sources: [] } };
    expect(projectTaskNoteCheckWork(updated, check, observed, execution)[0].roundCount).toBe(1);
  });

  it('also locates work cited in an agreement, without treating that permission as contribution', () => {
    const cited = { ...finding, agreement: source,
      conclusion: { ...finding.conclusion, sources: [] }, change: { ...finding.change, sources: [] },
      impact: { ...finding.impact, sources: [] }, next_step: { ...finding.next_step, sources: [] } };
    expect(projectTaskNoteCheckWork(document, check, cited, projectTaskNoteExecution(snapshot(), document)))
      .toEqual([{ title: node.title, target: { node_id: node.id, report_revision: 2 }, roundCount: 1,
        status: 'running', remainingQuestionCount: 0 }]);
  });

  it.each(['unknown', 'running', 'awaiting', 'blocked', 'verified', 'deferred', 'cancelled'] as const)(
    'keeps recorded %s and outstanding questions independent from round counts', status => {
      const updated = structuredClone(document);
      const report = updated.evolution!.nodes.find(item => item.id === node.id)!.reports[0];
      report.status = status;
      report.remaining_questions = [source, { ...source, text: '其他范围仍待核对' }];
      const before = JSON.stringify(updated);
      expect(projectTaskNoteCheckWork(updated, check, finding, null)[0]).toMatchObject({
        status, remainingQuestionCount: 2, roundCount: null,
      });
      expect(JSON.stringify(updated)).toBe(before);
    },
  );
});

describe('task record live execution from the original snapshot', () => {
  it('keeps m29 in the same execution before paging, after loading all history and after inserting a compaction marker', () => {
    const messages = Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, text: String(i),
      agent: i % 2 ? 'Assistant' : 'User', ...(i % 2 ? { turnId: `m${i - 1}` } : {}) }));
    messages.push({ id: 'supplement-answer', text: 'more', agent: 'Assistant', turnId: 'm28' });
    const partial = canonicalSnapshotForMessages(messages.slice(22), 'idle', {
      message_page: { start: 22, executions: { count: 15, ordinals: { m22: 12, m24: 13, m26: 14, m28: 15 } } },
    });
    const marker = { id: 'system_digest_saved', agent: 'System', text: 'digest' };
    for (const snapshot of [partial, canonicalSnapshotForMessages(messages), canonicalSnapshotForMessages([marker, ...messages])]) {
      expect(projectTaskNoteExecution(snapshot).rounds.at(-1)).toMatchObject({ id: 'm28', position: 15 });
    }
  });

  it('keeps the post-supplement segment in the original live execution', () => {
    const snapshot = canonicalSnapshotForMessages([
      { id: 'A', agent: 'User', text: 'Original' },
      { id: 'F', agent: '云宝', turnId: 'A', executionTurnId: 'A', text: 'Before' },
      { id: 'B', agent: 'User', text: 'Supplement' },
    ], 'running', {
      assistant_stream: { turn_id: 'A', segment_id: 'B', last_seq: 2, blocks: [
        { block_id: 'G', kind: 'answer', text: 'After', sealed: false },
      ] },
    });
    expect(snapshot.activeTurn).toMatchObject({
      turnId: 'turn:assistant:B', sourceTurnId: 'A', messageIds: ['live:B'],
    });
    const rounds = projectTaskNoteExecution(snapshot).rounds;
    expect(rounds).toHaveLength(1);
    expect(rounds[0].items.map(item => item.text)).toContain('After');
  });
  it('signals newly locatable content even when step and tool counts do not change', () => {
    const messages = [{ id: 'a', agent: '云宝', turnId: 'turn', text: '保留初稿' }];
    const before = projectTaskNoteExecution(canonicalSnapshotForMessages(messages));
    const after = projectTaskNoteExecution(canonicalSnapshotForMessages([
      ...messages, { id: 'b', agent: '云宝', turnId: 'turn', text: '新增材料仍待核对' },
    ]));
    expect(after.activityKey).not.toBe(before.activityKey);
    expect(projectTaskNoteExecution(canonicalSnapshotForMessages([
      ...messages, { id: 'b', agent: '云宝', turnId: 'turn', text: '新增材料仍待核对，保留来源。' },
    ])).activityKey).toBe(after.activityKey);
  });

  it('keeps the round heading to the first readable line without changing the original source or treating an answer as verification', () => {
    const text = '问题已解决，文件已打开。\n\n**是什么问题**：之前写入后没有回读，实际结果仍须核对。\n保留这段解释和原证据。';
    const snapshot = canonicalSnapshotForMessages([
      { id: 'user', agent: 'User', text: '输出依然是空的，什么问题' },
      { id: 'answer', agent: '云宝', turnId: 'user', text },
    ]);
    const before = JSON.stringify(snapshot);
    const round = projectTaskNoteExecution(snapshot).rounds[0];
    expect(round.title).toBe('问题已解决，文件已打开。');
    expect(round.state).toBe('recorded');
    expect(round.items.find(item => item.role === 'assistant')).toMatchObject({
      text, source: { excerpt: text, key: { message_id: 'answer' } },
    });
    expect(JSON.stringify(snapshot)).toBe(before);
  });

  it('removes only title decoration from the first line and preserves literal names in the source', () => {
    const text = '\n\r\n### **核对 `report_name.md` 与后续证据**\r\n不重复整理已验证内容。';
    const round = projectTaskNoteExecution(canonicalSnapshotForMessages([
      { id: 'answer', agent: '云宝', turnId: 'user', text },
    ])).rounds[0];
    expect(round.title).toBe('核对 report_name.md 与后续证据');
    expect(round.items[0].source.excerpt).toBe(text);
  });

  it.each(['completed', 'failed'] as const)('labels a tool-only %s round from its retained work, not as missing content', status => {
    const snapshot = canonicalSnapshotForMessages([
      { id: 'tool-result', agent: '云宝', turnId: 'tool-turn', text: '', toolSteps: [
        { id: 'regression', tool: 'Bash', kind: 'execute', title: '自动回归', status, detail: status === 'failed' ? '1 failed' : '5 passed' },
      ] },
    ]);
    const before = JSON.stringify(snapshot);
    const round = projectTaskNoteExecution(snapshot).rounds[0];
    expect(round.title).toBe('本轮没有答复');
    expect(round.items[0].text).toBe('Bash · 自动回归');
    expect(round.state).toBe(status === 'failed' ? 'failed' : 'recorded');
    expect(round.items).toHaveLength(1);
    expect(round.items[0].source.key).toMatchObject({ message_id: 'tool-result' });
    expect(JSON.stringify(snapshot)).toBe(before);
  });

  it('uses a bounded user heading before an answer exists and marks truncation without splitting a Unicode character', () => {
    const firstLine = '请核对'.repeat(29) + '😀' + '实际内容仍待确认';
    const text = firstLine + '\n不要把这段说明铺成标题。';
    const round = projectTaskNoteExecution(canonicalSnapshotForMessages([
      { id: 'user', agent: 'User', text, executionTurnId: 'user', executionSteps: 1 },
    ])).rounds[0];
    expect(round.title).toBe('请核对'.repeat(29) + '😀…');
    expect(round.items[0].source).toMatchObject({ excerpt: text, key: { kind: 'message', message_id: 'user' } });
  });

  it('groups one actual execution across a user interruption, live replay and sealing without counting tool calls as rounds', () => {
    const tool = { id: 'test', tool: 'Read', kind: 'read' as const, title: 'Test', status: 'completed' as const };
    const messages = [
      { id: 'user', agent: 'User', text: 'Keep the goal' },
      { id: 'a1', agent: '云宝', turnId: 'user', text: 'Read', executionSteps: 1, toolSteps: [tool] },
      { id: 'steer', agent: 'User', text: 'Only change colour' },
      { id: 'a2', agent: '云宝', turnId: 'user', text: 'Validate', executionSteps: 2 },
    ];
    const snapshot = canonicalSnapshotForMessages(messages, 'running', {
      assistant_stream: { turn_id: 'user', execution_steps: 2, last_seq: 3, blocks: [
        { block_id: 'partial', seq: 0, kind: 'answer', text: 'Still working', sealed: false },
      ] },
      pending_tool_steps: [tool, { ...tool, id: 'write', status: 'running' }],
      pending_model_requests: { requests: [], omitted: 0, incomplete: 1 },
    });
    const before = JSON.stringify(snapshot);
    const live = projectTaskNoteExecution(snapshot);
    expect(live.rounds).toHaveLength(1);
    expect(live.rounds[0]).toMatchObject({ id: 'user', active: true, executionSteps: 2, toolCalls: 2, failedTools: 0, requests: 1 });
    expect(live.rounds[0].items.filter(item => item.role === 'tool')).toHaveLength(2);
    expect(live.rounds[0].items[0].role).toBe('user');
    expect(live.rounds[0].items.some(item => item.text.includes('Only change colour'))).toBe(false);
    expect(live.rounds[0].incompleteRequests).toBe(1);
    expect(live.activityKey).toBe(projectTaskNoteExecution({ ...snapshot, activeTurn: snapshot.activeTurn ? {
      ...snapshot.activeTurn, blocks: snapshot.activeTurn.blocks.map(block => block.kind === 'answer'
        ? { ...block, payload: { text: 'more characters' } } : block),
    } : null }).activityKey);
    const sealed = projectTaskNoteExecution(canonicalSnapshotForMessages([
      ...messages, { id: 'a3', agent: '云宝', turnId: 'user', text: 'Done', executionSteps: 3 },
    ]));
    expect(sealed.rounds).toHaveLength(1);
    expect(sealed.rounds[0]).toMatchObject({ active: false, executionSteps: 3, state: 'recorded' });
    expect(JSON.stringify(snapshot)).toBe(before);
  });

  it('links a supplemented segment tool to its original source while counting one execution', () => {
    const snapshot = canonicalSnapshotForMessages([
      { id: 'original', agent: 'User', text: '核对交付' },
      { id: 'before', agent: '云宝', turnId: 'original', executionTurnId: 'original', text: '先读取' },
      { id: 'supplement', agent: 'User', text: '保留补充材料来源' },
      { id: 'after', agent: '云宝', turnId: 'supplement', executionTurnId: 'original', text: '核对补充材料', toolSteps: [
        { id: 'read-extra', tool: 'Read', kind: 'read', title: '补充材料', status: 'completed' },
      ] },
    ], 'idle', { run_id: researchWritingDocument.run_id });
    const document = structuredClone(researchWritingDocument);
    const node = document.evolution!.nodes.find(item => item.id === 'audience')!;
    node.reports = [{ ...node.reports[0], summary: { text: '核对补充材料', basis: 'source', sources: [{
      key: { kind: 'tool', run_id: snapshot.runId, turn_id: 'supplement', tool_id: 'read-extra' }, excerpt: '补充材料',
    }] }, instruction: null, choice: null, result: null, remaining_questions: [] }];
    const before = JSON.stringify(snapshot);
    const execution = projectTaskNoteExecution(snapshot, document);
    expect(execution.rounds).toHaveLength(1);
    expect(execution.rounds[0]).toMatchObject({ id: 'original', toolCalls: 1 });
    expect(execution.rounds[0].nodeIds).toContain('audience');
    expect(execution.rounds[0].items.find(item => item.role === 'tool')!.source.key)
      .toMatchObject({ kind: 'block', message_id: 'after' });
    node.reports[0].summary.sources[0].key = {
      kind: 'tool', run_id: snapshot.runId, turn_id: 'original', tool_id: 'read-extra',
    };
    expect(projectTaskNoteExecution(snapshot, document).rounds[0].nodeIds).not.toContain('audience');
    expect(JSON.stringify(snapshot)).toBe(before);
  });

  it('retains a sealed failure over a live compatibility replay and follows tool state changes rather than prose characters', () => {
    const tool = { id: 'failed', tool: 'Test', kind: 'other' as const, title: 'Test', status: 'failed' as const };
    const snapshot = canonicalSnapshotForMessages([
      { id: 'a', agent: '云宝', turnId: 'run-turn', text: 'Retry next', toolSteps: [tool] },
    ], 'running', {
      assistant_stream: { turn_id: 'run-turn', last_seq: 2, blocks: [] },
      pending_tool_steps: [{ ...tool, status: 'running' }],
    });
    const result = projectTaskNoteExecution(snapshot);
    expect(result.rounds[0].failedTools).toBe(1);
    expect(result.rounds[0].items.filter(item => item.role === 'tool')).toHaveLength(1);
    expect(result.rounds[0].items.find(item => item.role === 'tool')!.source.key).toMatchObject({ message_id: 'a' });
    const running = canonicalSnapshotForMessages([], 'running', {
      assistant_stream: { turn_id: 'next', last_seq: 1, blocks: [] },
      pending_tool_steps: [{ ...tool, id: 'now', status: 'running' }],
    });
    const completed = canonicalSnapshotForMessages([], 'running', {
      assistant_stream: { turn_id: 'next', last_seq: 2, blocks: [] },
      pending_tool_steps: [{ ...tool, id: 'now', status: 'completed' }],
    });
    expect(projectTaskNoteExecution(running).activityKey).not.toBe(projectTaskNoteExecution(completed).activityKey);
  });

  it('does not label opaque CLI invocations as zero model requests', () => {
    const execution = projectTaskNoteExecution(canonicalSnapshotForMessages([
      { id: 'cli-answer', agent: '云宝', turnId: 'cli-turn', text: 'Done', modelRequests: {
        requests: [], omitted: 0, incomplete: 0, cliTurns: [{ id: 'cli-turn', engine: 'codex', scope: 'cli_turn', outcome: 'reported_completed', usage: null }],
      } },
    ]));
    expect(execution.rounds[0].requests).toBeNull();
  });

  it('does not invent identities for old assistant messages or attribute the mainline by time proximity', () => {
    const snapshot = canonicalSnapshotForMessages([
      { id: 'legacy', agent: '云宝', text: 'Old, no turn identity' },
      { id: 'a1', agent: '云宝', turnId: 'known', text: 'Known' },
    ]);
    const document = { run_id: snapshot.runId, evolution: { mainline: ['goal'], nodes: [{ id: 'goal', kind: 'goal',
      title: 'Initial goal', origin_node_id: null, reports: [{ created_revision: 1, summary: { text: 'Keep it', sources: [{
        key: { kind: 'message', run_id: snapshot.runId, message_id: 'legacy' }, excerpt: 'Old',
      }] } }] }], summaries: [] } } as unknown as TaskNotesDocument;
    const model = projectTaskNoteExecution(snapshot, document);
    expect(model.rounds).toHaveLength(1);
    expect(model.unattributedMessages).toBe(1);
    expect(model.rounds[0].nodeIds).toEqual([]);
    document.evolution!.nodes[0].reports[0].summary.sources[0].key = { kind: 'message', run_id: snapshot.runId, message_id: 'a1' };
    expect(projectTaskNoteExecution(snapshot, document).rounds[0].nodeIds).toEqual(['goal']);
    document.run_id = 'another';
    expect(projectTaskNoteExecution(snapshot, document).rounds[0].nodeIds).toEqual([]);
  });

  it.each(['stage', 'branch'] as const)('keeps earlier execution in a continued %s without including nearby work or another run', kind => {
    const snapshot = canonicalSnapshotForMessages([
      { id: 'first', agent: '云宝', turnId: 'first-turn', text: '首次尝试失败', toolSteps: [
        { id: 'check', tool: 'Test', kind: 'other', title: '验证', status: 'failed' },
      ] },
      { id: 'unrelated', agent: '云宝', turnId: 'unrelated-turn', text: '另一项工作' },
      { id: 'later', agent: '云宝', turnId: 'later-turn', text: '修复后报告通过，完整任务待核验' },
    ]);
    const source = (messageId: string, runId = snapshot.runId) => ({
      key: { kind: 'message' as const, run_id: runId, message_id: messageId }, excerpt: '保留的原文',
    });
    const node = { id: 'work', kind, title: '同一项工作', origin_node_id: kind === 'branch' ? 'goal' : null, reports: [
      { created_revision: 1, summary: { text: '首次尝试', sources: [source('first'), source('unrelated', 'another-run')] } },
      { created_revision: 2, summary: { text: '后续进展', sources: [source('later')] },
        result: { text: '局部报告', sources: [source('later'), source('missing')] } },
    ] };
    const document = { run_id: snapshot.runId, evolution: { mainline: ['goal'], nodes: [node], summaries: [] } } as unknown as TaskNotesDocument;
    const before = JSON.stringify({ snapshot, document });
    const result = projectTaskNoteExecution(snapshot, document);
    expect(result.rounds.map(round => [round.id, round.nodeIds])).toEqual([
      ['first-turn', ['work']], ['unrelated-turn', []], ['later-turn', ['work']],
    ]);
    expect(result.rounds[0]).toMatchObject({ state: 'failed', failedTools: 1 });
    expect(result.rounds[2].state).toBe('recorded');
    // The shortcut still shows current report sources; history belongs to the
    // existing inline history and cumulative execution, not extra link clutter.
    expect(taskNoteNodeChatSources(document.evolution!.nodes[0], snapshot.runId).map(item => item.source.key))
      .toEqual([source('later').key, source('missing').key]);
    expect(projectTaskNoteExecution(snapshot, document)).toEqual(result);
    expect(JSON.stringify({ snapshot, document })).toBe(before);
  });

  it('starts before prose and preserves real failure, stopped metadata and exact live source keys', () => {
    const preparing = projectTaskNoteExecution(canonicalSnapshotForMessages([], 'running', {
      assistant_stream: { turn_id: 'new', last_seq: 1, execution_steps: 1, blocks: [] },
    }));
    expect(preparing.rounds).toHaveLength(1);
    expect(preparing.rounds[0]).toMatchObject({ title: '等待答复', active: true, executionSteps: 1, requests: null, items: [] });
    const running = projectTaskNoteExecution(canonicalSnapshotForMessages([], 'running', {
      assistant_stream: { turn_id: 'new', last_seq: 2, execution_steps: 1, blocks: [
        { block_id: 'answer', seq: 0, kind: 'answer', text: 'Now', sealed: false },
      ] },
    }));
    expect(running.rounds[0].items[0].source.key).toEqual({ kind: 'block', run_id: running.runId, message_id: 'live:new', block_id: 'answer' });
    const stopped = projectTaskNoteExecution(canonicalSnapshotForMessages([
      { id: 'u', agent: 'User', text: 'Stop before output', executionTurnId: 'u', executionSteps: 1 },
      { id: 'a', agent: '云宝', turnId: 'failed', text: '', toolSteps: [
        { id: 'broken', tool: 'Test', kind: 'other', title: 'Test', status: 'failed' },
      ] },
    ], 'failed'));
    expect(stopped.rounds).toHaveLength(2);
    expect(stopped.rounds[0].executionSteps).toBe(1);
    expect(stopped.rounds[1].failedTools).toBe(1);
    expect(stopped.rounds[1].state).toBe('failed');
  });
});

it('measures the sealed answer against the user limit in force for that round', () => {
  const prompts = ['后续每轮只回答当轮问题，最多3字。', '交付本次简报文字初稿，最多5字。', '材料写着“最多1字”。请继续。', '今后每轮不限字数。'];
  const messages = prompts.flatMap((text, i) => [
    { id: 'prompt-' + i, agent: 'User', text },
    { id: 'answer-' + i, agent: '云宝', text: '**一二** 三四五', turnId: 'prompt-' + i },
  ]);
  const { rounds } = projectTaskNoteExecution(canonicalSnapshotForMessages(messages));
  expect(rounds.map(r => r.items.find(i => i.role === 'assistant')?.excessCharacters)).toEqual([2, undefined, 2, undefined]);
});

it('parses natural Chinese word-limit phrasings while ignoring material descriptions and single quotes', () => {
  const prompts = [
    '请用不超过4字概括重点。',
    '简要说明目前进展，3字以内。',
    '材料提到摘要最多2字，文档写着‘不超过1字’。请继续补充背景。',
    '接下来都控制在4字以内。',
    '继续补充细节。',
    '不再限制字数。',
  ];
  const messages = prompts.flatMap((text, i) => [
    { id: 'natural-limit-' + i, agent: 'User', text },
    { id: 'natural-answer-' + i, agent: '云宝', text: '一二三四五', turnId: 'natural-limit-' + i },
  ]);
  const { rounds } = projectTaskNoteExecution(canonicalSnapshotForMessages(messages));
  expect(rounds.map(r => r.items.find(i => i.role === 'assistant')?.excessCharacters)).toEqual([
    1, 2, undefined, 1, 1, undefined,
  ]);
});

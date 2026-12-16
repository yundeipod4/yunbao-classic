import { describe, expect, it } from 'vitest';
import type { TaskNoteCapturedSource, TaskNoteDiagnostics, TaskNotesDocument } from '@yunbao/workstation-shared-types';
import fixture from '../../../../packages/shared-types/fixtures/task-note-diagnostics.json';
import notes from '../../../../packages/shared-types/fixtures/task-notes.json';
import { buildTaskNoteTrace, taskNoteSourceIdentity, taskTraceOverview, taskTraceToolStatus, taskTraceToolDuration, taskTraceCallComparisons, taskTraceSkillRead } from './taskNoteTrace';

const diagnostic = fixture as TaskNoteDiagnostics;
describe('bounded task trace read layout', () => {
  it('reads exact native positions and receipts without inventing usage, Skill provenance or user acceptance', () => {
    const native = (sequence: number, message: Record<string, unknown>, execution = 'old'): TaskNoteCapturedSource => ({
      key: { kind: 'native_message', run_id: 'run-a', mission_id: 'mission', execution_id: execution,
        invocation_id: 'root', context_id: 'context', sequence },
      text: JSON.stringify(message), data: { message, agent: 'Runtime' }, limitations: [],
    });
    const source = native(3, { role: 'toolResult', toolName: 'read_skill', toolCallId: 'same', isError: false });
    const user: TaskNoteCapturedSource = { key: { kind: 'native_user', run_id: 'run-a', mission_id: 'mission', execution_id: 'old', message_id: 'user' },
      text: '核对材料', data: { agent: 'User' }, limitations: [] };
    const receipt: TaskNoteCapturedSource = { key: { kind: 'native_interaction', run_id: 'run-a', mission_id: 'mission', execution_id: 'old', interaction_id: 'approve', sequence: 5 },
      text: 'approved', data: { request: { kind: 'approval', data: { toolName: 'apply_patch' } }, response: { approved: true } }, limitations: [] };
    const sources = [user, native(2, { role: 'assistant', content: [{ type: 'text', text: '读取方法' }] }), source, receipt,
      native(3, { role: 'toolResult', toolName: 'read_skill', toolCallId: 'same', isError: true }, 'later')];
    const trace = buildTaskNoteTrace({ ...diagnostic, sources }, null);
    expect(trace.positions).toHaveLength(5);
    expect(trace.positions[1].preview).toBe('读取方法');
    expect(trace.positions[2].signals).toEqual([{ label: '已完成 1', failed: false, tone: 'success' }]);
    expect(trace.positions[4].signals[0].tone).toBe('error');
    expect(trace.positions[3].kind).toBe('execution');
    expect(trace.positions[3].notable).toBe(true);
    expect(trace.positions[3].signals).toEqual([]);
    expect(trace.skills).toHaveLength(2);
    expect(taskTraceSkillRead(source)).toBeNull();
    expect(taskTraceToolDuration(source)).toBeNull();
    expect(taskTraceToolStatus(native(4, { role: 'toolResult', toolName: 'read_file' }))).toBe('状态未知');
    expect(taskTraceToolStatus(native(5, { role: 'bashExecution', cancelled: true, exitCode: 0 }))).toBe('已取消');
    expect(trace.toolStatistics).toBe(diagnostic.tool_statistics);
  });
  it('retains routed Skill reads without mistaking a selection or a tool name for file provenance', () => {
    const input = structuredClone(diagnostic);
    const source = input.sources.find(source => source.key.kind === 'tool' && source.data.tool === 'read_skill')!;
    source.data.tool = 'clutch-tools__read_skill';
    const read = { key: 'skills/review', path: '/skills/review/SKILL.md', readAt: '2026-09-17T00:00:00Z',
      declaredVersion: '2.1', bodyCharacters: 123, source: 'registered_skill_file' as const };
    expect(taskTraceSkillRead(source)).toBeNull();
    source.data.skillRead = read;
    expect(buildTaskNoteTrace(input, null).skills).toContain(source);
    expect(taskTraceSkillRead(source)).toEqual(read);
    const block = { ...source, key: { kind: 'block' as const, run_id: 'run-a', message_id: 'm-a', block_id: 'b-a' }, data: { kind: 'tool', tool: source.data } };
    expect(taskTraceSkillRead(block)).toEqual(read);
    source.data.skillRead = { ...read, declaredVersion: null };
    expect(taskTraceSkillRead(source)?.declaredVersion).toBeNull();
    for (const invalid of [{ ...read, bodyCharacters: '123' }, { ...read, path: null }, { ...read, source: 'selected' }]) {
      source.data.skillRead = invalid;
      expect(taskTraceSkillRead(source)).toBeNull();
    }
    source.data.tool = 'external__load_skill';
    delete source.data.skillRead;
    expect(buildTaskNoteTrace(input, null).skills).toContain(source);
    expect(taskTraceSkillRead(source)).toBeNull();
  });
  it('compares exact retained parameters without treating paging, polling or later success as wasted work or recovery', () => {
    const call = (turn: string, tool: string, args: unknown, status = 'completed'): TaskNoteCapturedSource => ({
      key: { kind: 'tool', run_id: 'run-a', turn_id: turn, tool_id: 'same-id' },
      text: 'retained result', data: { tool, arguments: args, status }, limitations: [],
    });
    const original = call('t1', 'search', { page: 1, query: 'test' }, 'failed');
    const sources = [original, original, call('t2', 'search', { query: 'test', page: 1 }),
      call('t3', 'search', { page: 2, query: 'test' }), call('t4', 'search', undefined),
      call('t5', 'poll', {}), call('t6', 'poll', {}),
      call('t7', 'other-server__search', { page: 1, query: 'test' }),
      { ...original, key: { kind: 'block' as const, run_id: 'run-a', message_id: 'm1', block_id: 'b1' } }];
    const before = JSON.stringify(sources);
    const groups = taskTraceCallComparisons(sources);
    expect(groups.map(group => group.tool)).toEqual(['search', 'poll']);
    expect(groups[0].calls).toHaveLength(4);
    expect(groups[0].variants).toHaveLength(2);
    expect(groups[0].variants[0].sources.map(taskTraceToolStatus)).toEqual(['失败', '已完成']);
    expect(groups[0].variants[0].parameters).toBe('{\n  "page": 1,\n  "query": "test"\n}');
    expect(groups[0].unknown).toHaveLength(1);
    expect(groups[1].variants[0].sources).toHaveLength(2);
    expect(JSON.stringify(sources)).toBe(before);
  });
  it('does not conflate ordered arrays, primitive types, missing parameters or cross-task calls', () => {
    const calls: TaskNoteCapturedSource[] = [
      { items: ['a', 'b'], value: 1 }, { value: '1', items: ['a', 'b'] }, { items: ['b', 'a'], value: 1 }, null, undefined,
    ].map((arguments_, i) => ({ key: { kind: 'tool', run_id: 'run-a', turn_id: `t${i}`, tool_id: 'tool' },
      text: '', data: { tool: 'read', arguments: arguments_ }, limitations: [] }));
    calls.push({ ...calls[0], key: { kind: 'tool', run_id: 'run-b', turn_id: 't0', tool_id: 'tool' } });
    const groups = taskTraceCallComparisons(calls);
    expect(groups).toHaveLength(1);
    expect(groups[0].calls).toHaveLength(5);
    expect(groups[0].variants).toHaveLength(3);
    expect(groups[0].unknown).toHaveLength(2);
  });
  it('shows only measured call duration, not UI lifetime or an invented legacy zero', () => {
    const source = structuredClone(diagnostic.sources.find(source => source.key.kind === 'tool')!);
    expect(taskTraceToolDuration(source)).toBeNull();
    source.data.executionTiming = { startedAt: '2026-09-16T00:00:00Z', finishedAt: '2026-09-16T00:00:01Z', elapsedMs: 125, measurement: 'executor_wall' };
    expect(taskTraceToolDuration(source)).toBe('调用耗时 125 ms');
    expect(taskTraceToolDuration({ ...source, key: { kind: 'block', run_id: 'a', message_id: 'm', block_id: 'b' }, data: { kind: 'tool', tool: source.data } })).toBe('调用耗时 125 ms');
    for (const elapsedMs of [-1, NaN, Infinity, '125']) {
      source.data.executionTiming = { elapsedMs, measurement: 'executor_wall' };
      expect(taskTraceToolDuration(source)).toBeNull();
    }
    source.data.executionTiming = { elapsedMs: 0, measurement: 'executor_wall' };
    expect(taskTraceToolDuration(source)).toBe('调用耗时 0 ms');
  });
  it('indexes retained messages in source order and keeps server statistics untouched', () => {
    const before = JSON.stringify(diagnostic);
    const trace = buildTaskNoteTrace(diagnostic, null);
    expect(trace.positions.map(position => position.source.key)).toEqual(diagnostic.sources.filter(source => source.key.kind === 'message').map(source => source.key));
    expect(trace.toolStatistics).toBe(diagnostic.tool_statistics);
    expect(trace.toolStatistics.total).toBe(6);
    expect(trace.positions[1].sources.filter(source => taskTraceToolStatus(source))).toHaveLength(2);
    expect(trace.unplaced.map(source => source.key)).toEqual([{kind:'tool',run_id:diagnostic.run_id,turn_id:'turn-live',tool_id:'tool-live'}]);
    expect(trace.skills).toHaveLength(2); // explicit selection and actual read, not "followed"
    expect(JSON.stringify(diagnostic)).toBe(before);
  });
  it.each([true, false])('places question receipts by their own identity (canonical=%s)', canonical => {
    const data = structuredClone(diagnostic);
    const run_id = data.run_id;
    const payload = { questionId: 'question-one', question: '核查哪项？', answer: '暂停', status: 'answered', toolCallId: 'not-question' };
    data.sources = [
      { key: { kind: 'message', run_id, message_id: 'question-message' }, text: '提问', data: {
        agent: 'Assistant', ...(canonical ? {} : { legacy_evidence: { question: payload } }),
      }, limitations: [] },
      ...(canonical ? [{ key: { kind: 'block' as const, run_id, message_id: 'question-message', block_id: 'question-block' },
        text: '原问题', data: { kind: 'interaction-receipt', interaction: 'question', payload }, limitations: [] }] : []),
      { key: { kind: 'interaction', run_id, interaction_id: 'question-one' }, text: '原回答', data: payload, limitations: [] },
    ];
    const document = structuredClone(notes.document) as TaskNotesDocument;
    document.run_id = run_id;
    document.entries[0].feedback[0].sources = [{ key: { kind: 'interaction', run_id, interaction_id: 'question-one' }, excerpt: '原回答' }];
    const trace = buildTaskNoteTrace(data, document);
    expect(trace.unplaced).toEqual([]);
    expect(trace.positions[0].sources).toHaveLength(1);
    expect(trace.positions[0].sources.some(source => source.key.kind === 'interaction')).toBe(true);
    expect(trace.positions[0].relatedEntries.map(entry => entry.id)).toEqual([document.entries[0].id]);
  });
  it('shows local call outcomes without counting block aliases or claiming task success', () => {
    const trace = buildTaskNoteTrace(diagnostic, null);
    expect(trace.positions[1].signals).toEqual([
      { label: '失败 1', failed: true, tone: 'error' }, { label: '已完成 1', failed: false, tone: 'success' },
    ]);
    expect(trace.positions[4].signals).toEqual([{ label: '已取消 1', failed: false, tone: 'neutral' }]);
    expect(trace.positions[4].preview).toBe('Bash');
    expect(trace.positions[5].signals).toEqual([{ label: '状态未知 1', failed: false, tone: 'neutral' }]);
    expect(trace.positions.map(position => position.kind)).toEqual(['user', 'execution', 'context', 'execution', 'execution', 'execution']);
    expect(taskTraceOverview(trace.positions).map(bin => bin.kind)).toEqual(['user', 'execution', 'context', 'execution', 'execution', 'execution']);
    const mixed = taskTraceOverview(Array.from({ length: 48 }, (_, index) => trace.positions[index % 2]));
    expect(mixed.every(bin => bin.kind === 'mixed')).toBe(true);
  });
  it('does not collapse same tool ID across turns, promote an empty search or heal a failure after Todo success', () => {
    const trace = buildTaskNoteTrace(diagnostic, null);
    expect(taskTraceToolStatus(trace.positions[1].sources[0])).toBe('失败');
    expect(taskTraceToolStatus(trace.positions[1].sources[1])).toBe('已完成');
    expect(taskTraceToolStatus(trace.positions[3].sources[0])).toBe('已完成');
    expect(taskTraceToolStatus(trace.positions[5].sources[0])).toBe('状态未知');
    expect(trace.positions[1].notable).toBe(true);
    expect(trace.positions[4].notable).toBe(true); // legacy cancelled source is still worth checking
    expect(diagnostic.availability.request_usage).toBe('unavailable');
    expect(diagnostic.sources.some(source => source.text.includes('generated digest'))).toBe(false);
  });
  it('colors only observed local outcomes and never lets completion hide failure, waiting or unknown results', () => {
    const trace = buildTaskNoteTrace(diagnostic, null);
    expect(taskTraceOverview(trace.positions).map(bin => bin.tone)).toEqual(['accent', 'error', 'accent', 'success', 'neutral', 'neutral']);
    const data = structuredClone(diagnostic);
    const tool = data.sources.find(source => source.key.kind === 'tool' && source.key.turn_id === 'turn-b')!;
    tool.data.status = 'awaiting';
    const awaiting = buildTaskNoteTrace(data, null).positions[3];
    expect(awaiting.signals[0].tone).toBe('attention');
    expect(taskTraceOverview([awaiting])[0].tone).toBe('attention');
    const grouped = (left: typeof awaiting, right: typeof awaiting) => taskTraceOverview(Array.from({ length: 48 }, (_, i) => i % 2 ? right : left))[0].tone;
    expect(grouped(trace.positions[1], trace.positions[3])).toBe('error');
    expect(grouped(awaiting, trace.positions[3])).toBe('attention');
    expect(grouped(trace.positions[4], trace.positions[3])).toBe('neutral');
    expect(grouped(trace.positions[5], trace.positions[3])).toBe('neutral');
  });
  it('links existing observations by exact scoped references, not wording or guessed intent', () => {
    const document = structuredClone(notes.document) as TaskNotesDocument;
    document.run_id = diagnostic.run_id;
    document.entries[0].feedback[0].sources = [{key:{kind:'block',run_id:diagnostic.run_id,message_id:'m-failed',block_id:'block:0'},excerpt:'failure'}];
    const trace = buildTaskNoteTrace(diagnostic, document);
    expect(trace.positions[1].relatedEntries.map(entry => entry.id)).toEqual([document.entries[0].id]);
    expect(trace.positions[1].recordLinks.map(link => link.label)).toEqual(['问题反馈']);
    expect(trace.positions[1].recordLinks[0].statement).toBe(document.entries[0].feedback[0]);
    expect(trace.positions[3].relatedEntries).toEqual([]);
    expect(document.entries[0].feedback[1].intent).toBe('continue');
    document.run_id = 'other-run';
    expect(buildTaskNoteTrace(diagnostic, document).positions.every(position => position.relatedEntries.length === 0)).toBe(true);
  });
  it('keeps continued authorization, claims and historical judgments separate without recoloring execution', () => {
    const document = structuredClone(notes.document) as TaskNotesDocument;
    document.run_id = diagnostic.run_id;
    const entry = document.entries[0];
    const source = { key: { kind: 'message' as const, run_id: diagnostic.run_id, message_id: 'm-failed' }, excerpt: 'retained' };
    entry.feedback[1].sources = [source, source];
    entry.evidence = [{ id: 'claim', kind: 'agent_claim', outcome: 'reported', scope: 'B', text: '完成声明不是 A 的核验', basis: 'inference', sources: [source] }];
    entry.reviews = [{ ...entry.reviews[0], sources: [source], state: 'resolved' }, { ...entry.reviews[0], sources: [source], state: 'reopened' }];
    const position = buildTaskNoteTrace(diagnostic, document).positions[1];
    expect(position.recordLinks.map(link => link.label)).toEqual(['授权继续', '据助手回复，尚待核实 · B', '历史记录判断 · 已核销', '当前记录判断 · 再次出现']);
    expect(position.recordLinks[0].statement).toBe(entry.feedback[1]);
    expect(position.signals).toEqual(buildTaskNoteTrace(diagnostic, null).positions[1].signals);
    document.run_id = 'other';
    expect(buildTaskNoteTrace(diagnostic, document).positions.every(position => !position.recordLinks.length)).toBe(true);
  });
  it('does not guess a message when several messages share a turn with no block association', () => {
    const data = structuredClone(diagnostic);
    const original = data.sources.find(source => source.key.kind === 'message' && source.key.message_id === 'm-read')!;
    data.sources.push({...original,key:{kind:'message',run_id:data.run_id,message_id:'same-turn'}});
    data.sources = data.sources.filter(source => !(source.key.kind === 'block' && source.key.message_id === 'm-read'));
    expect(buildTaskNoteTrace(data, null).unplaced.some(source => source.key.kind === 'tool' && source.key.turn_id === 'turn-b')).toBe(true);
  });
  it('keeps replay identity stable and partitions every message into at most 24 overview bins', () => {
    const sources: TaskNoteCapturedSource[] = Array.from({length:100},(_,index)=>({
      key:{kind:'message',run_id:'long',message_id:`m-${index}`},text:'same words',data:{agent:'User'},limitations:[],
    }));
    const data = {...diagnostic,run_id:'long',sources:[...sources,...sources]};
    const trace = buildTaskNoteTrace(data,null), bins = taskTraceOverview(trace.positions);
    expect(trace.positions).toHaveLength(100);
    expect(bins).toHaveLength(24);
    expect(bins.flatMap(bin => Array.from({length:bin.last-bin.first+1},(_,i)=>bin.first+i))).toEqual(Array.from({length:100},(_,i)=>i));
    expect(taskNoteSourceIdentity({kind:'tool',run_id:'a',turn_id:'t',tool_id:'x'})).toBe(taskNoteSourceIdentity({tool_id:'x',turn_id:'t',run_id:'a',kind:'tool'}));
  });
});

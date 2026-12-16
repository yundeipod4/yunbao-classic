import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ToolStepRenderer } from '../components/toolRenderers/ToolStepRenderer';
import type { ToolStep } from '../types';

import { projectChatFeedState, projectCanonicalStructuredMessagePresentation, projectTimelineMessagePresentation, messagePathEvidenceByTurn } from '../components/chatFeedProjection';
import { resolveMessagePath } from './workspacePathLinks';
import { formatDispatchTime } from './formatTime';
import { decodePragmaRuntime, type PragmaMissionRead } from './pragmaRuntimeDecoder';
import { reduceYunbaoRunSnapshot } from './yunbaoRunSnapshotReducer';
import { parseToolStepDetail, toolArgumentsForStep } from './toolSemantics';

const usage = { measurement: 'reported', input: 40, output: 6, cacheRead: 0,
  cacheWrite: 0, totalTokens: 46, cost: { total: 0 } };

function source(overrides: Partial<PragmaMissionRead> = {}): PragmaMissionRead {
  return {
    runId: 'task-a', missionId: 'mission-a', workspacePath: '/task-a',
    scope: { kind: 'root' },
    execution: { executionId: 'execution-a', rootInvocationId: 'lead', status: 'succeeded', lastAppliedSequence: 12,
      terminalText: '协调者结果', usage: { ...usage, input: 80, output: 12, totalTokens: 92 } },
    invocations: [
      { invocationId: 'lead', contextId: 'context-lead', executorId: 'same-name', status: 'succeeded' },
      { invocationId: 'member', parentInvocationId: 'lead', contextId: 'context-member', executorId: 'same-name', status: 'failed' },
    ],
    histories: [
      { invocationId: 'lead', contextId: 'context-lead', messages: [
        { sequence: 1, runId: 'native-lead', message: { role: 'user', content: '核查', timestamp: 1000 } },
        { sequence: 3, runId: 'native-lead', message: { role: 'assistant', timestamp: 2000, stopReason: 'toolUse', usage, content: [
          { type: 'thinking', thinking: '查证' },
          { type: 'text', text: '读取规范' },
          { type: 'toolCall', id: 'call-shared', name: 'read_skill', arguments: { key: 'accepted/evidence' } },
        ] } },
        { sequence: 5, runId: 'native-lead', message: { role: 'toolResult', timestamp: 3000, toolCallId: 'call-shared',
          toolName: 'read_skill', isError: false, content: [{ type: 'text', text: '已读取' }] } },
        { sequence: 11, runId: 'native-lead', message: { role: 'assistant', timestamp: 4000, stopReason: 'stop', usage,
          content: [{ type: 'text', text: '协调者结果' }] } },
      ] },
      { invocationId: 'member', contextId: 'context-member', messages: [
        { sequence: 4, runId: 'native-member', message: { role: 'assistant', timestamp: 2100, stopReason: 'toolUse', content: [
          { type: 'toolCall', id: 'call-shared', name: 'read_skill', arguments: { key: 'accepted/evidence' } },
        ] } },
        { sequence: 6, runId: 'native-member', message: { role: 'toolResult', timestamp: 3200, toolCallId: 'call-shared',
          toolName: 'read_skill', isError: true, content: [{ type: 'text', text: '成员读取失败' }] } },
        { sequence: 7, runId: 'native-member', message: { role: 'assistant', timestamp: 3300, stopReason: 'length', content: [
          { type: 'text', text: '成员部分结果' },
        ] } },
      ] },
    ], issues: [], pendingInteraction: null, ...overrides,
  };
}

describe('Pragma native source to the sole Yunbao projection', () => {
  it('resolves accepted documents by execution when only the delegated member read the attachment', () => {
    const file = (id: string) => ({ id, kind: 'file' as const, name: 'compatibility.log',
      path: `.clutch/attachments/documents/${id.repeat(32)}/compatibility.log` });
    const turn = (id: string, ...files: string[]) => {
      const read = source();
      read.execution = { ...read.execution!, executionId: id };
      read.histories = [read.histories[0]];
      if (files.length) read.acceptedUsers = [{ messageId: 'user-' + id, text: '复核 B', time: '2026-12-12T12:00:00Z',
        attachments: files.map(file) }];
      return read;
    };
    const resolve = (current: PragmaMissionRead, ...past: PragmaMissionRead[]) => {
      current.historyPage = { turns: [...past, current], nextBeforeCursor: null, complete: true };
      const projection = projectChatFeedState(reduceYunbaoRunSnapshot(decodePragmaRuntime(current)));
      const facts = messagePathEvidenceByTurn(projection);
      return (executionId: string) => {
        const message = projection.messageEnvelopes.find(m => m.sourceRef?.executionId === executionId)!;
        const answer = projection.canonicalTurns.find(t => t.messageIds.includes(message.messageId))!;
        return resolveMessagePath('compatibility.log', '/task-a', facts.get(answer.turnId) ?? []);
      };
    };
    const first = turn('first', 'a'), second = turn('second', 'b');
    const seen = resolve(second, turn('before'), first);
    expect(seen('before').kind).toBe('cwd-assumed');
    expect(seen('first')).toEqual({kind:'attachment', path:'/task-a/' + file('a').path});
    expect(seen('second')).toEqual({kind:'attachment', path:'/task-a/' + file('b').path});
    expect(resolve(turn('later'), first)('later')).toEqual(seen('first'));
    expect(resolve(turn('later'), first, second)('later').kind).toBe('ambiguous');
    expect(resolve(turn('same', 'a', 'b'))('same').kind).toBe('ambiguous');
  });
  it('resolves an earlier actual Skill receipt in a later answer without leaking future or other-member reads', () => {
    const old = source();
    old.execution = { ...old.execution!, executionId: 'earlier' };
    old.skillReferences = [{ invocationId: 'member', contextId: 'context-member', sequence: 6, toolCallId: 'method',
      skillRead: { key: 'exact/research', path: '/native/1/references/workflows.md', readAt: '2026-10-29',
        declaredVersion: null, bodyCharacters: 50, source: 'registered_skill_file',
        nativeRevision: { capabilityId: 'research', revision: 1, contentHash: 'original' } } }];
    const current = source();
    current.historyPage = { turns: [old, current], nextBeforeCursor: null, complete: true };
    const projection = projectChatFeedState(reduceYunbaoRunSnapshot(decodePragmaRuntime(current)));
    const facts = messagePathEvidenceByTurn(projection);
    const turn = projection.canonicalTurns.findLast(turn => turn.origin === 'assistant')!;
    expect(resolveMessagePath('workflows.md', '/task-a', facts.get(turn.turnId) ?? [])).toEqual({
      kind: 'skill-source', path: old.skillReferences[0].skillRead.path,
      target: { executionId: 'earlier', invocationId: 'member', sequence: 6 },
    });
    const future = source({ skillReferences: [{ ...old.skillReferences[0], sequence: 100 }] });
    const futureProjection = projectChatFeedState(reduceYunbaoRunSnapshot(decodePragmaRuntime(future)));
    expect([...messagePathEvidenceByTurn(futureProjection).values()].flat()).not.toContainEqual(expect.objectContaining({ skillSource: expect.anything() }));
    // A display turn can carry a trailing event from another execution on
    // reconnect. Its higher sequence must not reveal a future method read.
    const answer = futureProjection.canonicalTurns.findLast(item => item.origin === 'assistant')!;
    const original = futureProjection.messageEnvelopes.find(item => answer.messageIds.includes(item.messageId) && item.sourceRef)!;
    const adjacent = { ...original, messageId: 'other-execution',
      sourceRef: { ...original.sourceRef!, executionId: 'next', sequence: 111 } };
    const mixed = messagePathEvidenceByTurn({ ...futureProjection,
      canonicalTurns: [{...answer, messageIds: [...answer.messageIds, adjacent.messageId]}],
      messageEnvelopes: [...futureProjection.messageEnvelopes, adjacent] });
    expect(mixed.get(answer.turnId)).not.toContainEqual(expect.objectContaining({ skillSource: expect.anything() }));
    const member = source({ scope: { kind: 'invocation', invocationId: 'lead' }, skillReferences: old.skillReferences });
    const memberProjection = projectChatFeedState(reduceYunbaoRunSnapshot(decodePragmaRuntime(member)));
    expect([...messagePathEvidenceByTurn(memberProjection).values()].flat()).not.toContainEqual(expect.objectContaining({ skillSource: expect.anything() }));
  });
  it('routes a root citation to a member receipt and keeps earlier executions separate after cold reload', () => {
    const skillRead = { key: 'exact/research', path: '/native/1/references/workflows.md', relativePath: 'references/workflows.md',
      readAt: '2026-10-29', declaredVersion: null, bodyCharacters: 50, source: 'registered_skill_file' as const,
      nativeRevision: { capabilityId: 'research', revision: 1, contentHash: 'original' } };
    const receipt = { invocationId: 'member', contextId: 'context-member', sequence: 6, toolCallId: 'read', skillRead };
    const current = source({ skillReferences: [receipt] });
    current.histories = [current.histories[0]]; // No member transcript in the root projection.
    const old = source();
    old.execution = { ...old.execution!, executionId: 'earlier' };
    current.historyPage = { turns: [{ ...old }, { ...current }], nextBeforeCursor: null, complete: true };
    const projection = projectChatFeedState(reduceYunbaoRunSnapshot(decodePragmaRuntime(current)));
    const evidence = messagePathEvidenceByTurn(projection);
    for (const turn of projection.canonicalTurns.filter(turn => turn.origin === 'assistant')) {
      const ref = projection.messageEnvelopes.find(message => turn.messageIds.includes(message.messageId))?.sourceRef;
      const resolved = resolveMessagePath('workflows.md', '/task-a', evidence.get(turn.turnId) ?? []);
      if (ref?.executionId === 'execution-a') expect(resolved).toEqual({ kind: 'skill-source', path: skillRead.path,
        target: { executionId: 'execution-a', invocationId: 'member', sequence: 6 } });
      else expect(resolved.kind).toBe('cwd-assumed');
    }
    const tool = current.histories[0].messages[1].message.content;
    if (!Array.isArray(tool)) throw new Error('Missing tool fixture');
    tool[2] = { type: 'toolCall', id: 'call-shared', name: 'read_file', arguments: { path: 'workflows.md' } };
    current.histories[0].messages[2].message.toolName = 'read_file';
    const collision = projectChatFeedState(reduceYunbaoRunSnapshot(decodePragmaRuntime(current)));
    expect([...messagePathEvidenceByTurn(collision).values()].some(facts =>
      resolveMessagePath('workflows.md', '/task-a', facts).kind === 'ambiguous')).toBe(true);
  });

  it('decodes live successful reference receipts, never a failed or claimed Skill read', () => {
    const current = source();
    const result = current.histories[0].messages[2].message;
    result.details = { skillRead: { key: 'exact/research', path: '/native/1/SKILL.md', readAt: '2026-10-29',
      declaredVersion: null, bodyCharacters: 10, source: 'registered_skill_file',
      nativeRevision: { capabilityId: 'research', revision: 1, contentHash: 'original' } } };
    expect(decodePragmaRuntime(current).runtimeSource?.skillReferences).toHaveLength(1);
    result.isError = true;
    expect(decodePragmaRuntime(current).runtimeSource?.skillReferences).toEqual([]);
  });
  it.each(['root', 'invocation'] as const)('renders failed native output after cold reads in %s without a false final answer', kind => {
    const error = 'Final answer exceeds 180 characters.\nRaw output:\n' + '原始依据。'.repeat(80);
    const read = source({ executorKind: 'team', histories: [],
      scope: kind === 'root' ? { kind } : { kind, invocationId: 'member' } });
    read.execution!.status = 'failed';
    delete read.execution!.terminalText;
    read.invocations.forEach(item => { item.status = 'failed'; item.error = item.invocationId === 'lead' && kind !== 'root' ? 'root private error' : error; });
    const first = reduceYunbaoRunSnapshot(decodePragmaRuntime(read));
    const snapshot = reduceYunbaoRunSnapshot(decodePragmaRuntime(read), first);
    const blocks = snapshot.turns.flatMap(turn => turn.blocks);
    expect(snapshot.status).toBe('failed');
    expect(blocks.filter(block => block.kind === 'answer')).toHaveLength(0);
    const errors = blocks.filter(block => block.kind === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].payload).toEqual({ code: 'PRAGMA_EXPERT_FAILED', message: error,
      summary: '回答为 400 字，超过 180 字限制。可在当前任务中继续调整。' });
    expect(decodePragmaRuntime(read).messages.find(message => message.blocks.some(block => block.kind === 'error'))?.sourceRef)
      .toMatchObject({ missionId: 'mission-a', executionId: 'execution-a', invocationId: kind === 'root' ? 'lead' : 'member' });
  });

  it('preserves only an explicit accepted record model connection, not the displayed API model', () => {
    expect(decodePragmaRuntime(source({ recordModelId: 'accepted-connection' })).runtimeSource?.recordModelId).toBe('accepted-connection');
    expect(decodePragmaRuntime(source()).runtimeSource?.recordModelId).toBeUndefined();
  });
  const flow = (value: unknown): PragmaMissionRead => source({ executorKind: 'flow', histories: [],
    invocations: [{ invocationId: 'lead', contextId: 'context-lead', status: 'succeeded' }],
    execution: { executionId: 'mission-a', rootInvocationId: 'lead', status: 'succeeded', lastAppliedSequence: 20,
      updatedAt: '2026-10-11T02:00:00Z', output: { type: 'inline', value } },
  });
  it.each([null, false, 0, { result: 'accept', report: '/not-an-artifact.md' }, '原流程结果'])('renders native Flow output %j through the existing answer projection', value => {
    const decoded = decodePragmaRuntime(flow(value));
    expect(decoded.runtimeSource?.executorKind).toBe('flow');
    const answer = decoded.messages.find(message => message.blocks.some(block => block.kind === 'answer'))!;
    expect(answer).toBeDefined();
    expect(answer.time).toBe(formatDispatchTime('2026-10-11T02:00:00Z'));
    expect(answer.sourceRef).toMatchObject({ missionId: 'mission-a', executionId: 'mission-a', invocationId: 'lead', sequence: 20 });
    expect(answer.blocks[0].payload).toEqual({ text: typeof value === 'string' ? value : `\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\`` });
    const snapshot = reduceYunbaoRunSnapshot(decoded);
    expect(snapshot.turns.flatMap(turn => turn.blocks).filter(block => block.kind === 'answer')).toHaveLength(1);
    expect(projectChatFeedState(snapshot).latestTurnOutputFiles).toEqual([]);
  });
  it('uses the confirmed final human label only for its own single-choice Flow output', () => {
    const read = flow({ selection: 'accept' });
    const question = { header: 'Selection', question: '是否接受？', kind: 'single_choice',
      options: [{ value: 'accept', label: '接受' }, { value: 'revise', label: '返工' }] };
    const request = { missionId: read.missionId, executionId: read.execution!.executionId,
      interactionId: 'human:review', origin: { invocationId: 'review' }, sensitive: false,
      interaction: { kind: 'question', prompt: question.question, questions: [question] } };
    const response = { answers: { '是否接受？': '接受' } };
    const receipt = { request, response, sequence: 30, time: '2026-10-11T02:00:00Z' };
    read.invocations.push({ invocationId: 'review', parentInvocationId: 'lead', contextId: 'review', status: 'succeeded' });
    const answer = () => decodePragmaRuntime(read).messages.at(-1)?.blocks.at(-1)?.payload;
    expect(answer()).toEqual({ text: expect.stringContaining('```json') });
    read.interactionReceipts = [receipt];
    expect(answer()).toEqual({ text: '已选择「接受」' });
    for (const change of [{ interactionId: 'ordinary' }, { sensitive: true }, { origin: { invocationId: 'other' } }]) {
      read.interactionReceipts = [{ ...receipt, request: { ...request, ...change } }];
      expect(answer()).toEqual({ text: expect.stringContaining('```json') });
    }
    read.interactionReceipts = [receipt, { ...receipt, sequence: 34, response: { answers: { '是否接受？': '返工' } } }];
    expect(answer()).toEqual({ text: expect.stringContaining('```json') });
    read.interactionReceipts = [receipt];
    read.execution!.output = { type: 'inline', value: { selection: 'accept', report: '原报告' } };
    expect(answer()).toEqual({ text: expect.stringContaining('原报告') });
    read.execution!.output = { type: 'inline', value: { selection: 'accept' } };
    read.invocations.push({ invocationId: 'report', parentInvocationId: 'lead', contextId: 'report', status: 'succeeded' });
    expect(answer()).toEqual({ text: expect.stringContaining('```json') });
  });
  it('preserves Context output references without reading or turning them into file artifacts', () => {
    const read = flow(null);
    read.execution!.output = { type: 'context', summary: 'Original summary', contexts: [
      { namespace: 'reports', id: 'report', revision: 'exact-r1', mediaType: 'text/markdown', sizeBytes: 100 },
    ] };
    const decoded = decodePragmaRuntime(read);
    const text = JSON.stringify(decoded.messages);
    expect(text).toContain('Original summary');
    expect(text).toContain('未读取正文');
    expect(text).toContain('exact-r1');
    expect(decoded.messageArtifactPaths).toEqual([]);
  });
  it('keeps embedded fences inside JSON and deduplicates the Flow result across source refresh and its single history page', () => {
    const read = flow({ text: '````\nnot a separate Markdown block' });
    read.historyPage = { turns: [{ execution: read.execution, invocations: read.invocations, histories: [] }], nextBeforeCursor: null, complete: true };
    const first = decodePragmaRuntime(read);
    expect(first.messages[0].blocks[0].payload).toEqual({ text: `\`\`\`\`\`json\n${JSON.stringify(read.execution!.output!.type === 'inline' ? read.execution!.output!.value : null, null, 2)}\n\`\`\`\`\`` });
    const snapshot = reduceYunbaoRunSnapshot(decodePragmaRuntime(read), reduceYunbaoRunSnapshot(first));
    expect(snapshot.turns.flatMap(turn => turn.blocks).filter(block => block.kind === 'answer')).toHaveLength(1);
  });
  it.each(['running', 'waiting', 'failed', 'cancelled', 'interrupted'] as const)('never promotes partial output to a Flow final answer when %s', status => {
    const read = flow({ partial: true }); read.execution!.status = status; read.invocations[0].status = status;
    read.invocations[0].error = '原流程返工次数达到上限';
    const decoded = decodePragmaRuntime(read);
    expect(decoded.messages.flatMap(message => message.blocks).filter(block => block.kind === 'answer')).toHaveLength(0);
    const errors = decoded.messages.flatMap(message => message.blocks).filter(block => block.kind === 'error');
    expect(errors).toHaveLength(status === 'failed' ? 1 : 0);
    if (status === 'failed') expect(errors[0].payload).toMatchObject({ message: '原流程返工次数达到上限' });
  });
  it('does not invent output for a Flow without output or leak the root result into member reading', () => {
    const read = flow(undefined); delete read.execution!.output;
    expect(decodePragmaRuntime(read).messages).toEqual([]);
    const member = flow('private root result'); member.scope = { kind: 'invocation', invocationId: 'lead' };
    expect(decodePragmaRuntime(member).messages).toEqual([]);
  });
  it('keeps each wait tied to the names from that execution after a follow-up', () => {
    const turn = (id: string, name: string) => {
      const read = source();
      read.execution!.executionId = id;
      Object.assign(read.invocations[1], { invocationId: id, name, agentId: 'original', status: 'succeeded' });
      read.histories = [{ ...read.histories[0], messages: [
        { sequence: 3, runId: 'native', message: { role: 'assistant', timestamp: 2000, stopReason: 'toolUse',
          content: [{ type: 'toolCall', id: 'wait', name: 'wait_experts', arguments: { invocationIds: [id] } }] } },
        { sequence: 5, runId: 'native', message: { role: 'toolResult', timestamp: 3000, toolCallId: 'wait',
          toolName: 'wait_experts', content: [{ type: 'text', text: JSON.stringify({ timedOut: false, pending: [],
            completed: [{ invocationId: id, status: 'succeeded', output: 'only the actual result' }] }) }] } },
      ] }];
      return read;
    };
    const first = turn('first', '实验基线复核员');
    const current = turn('next', '后续分析员');
    current.historyPage = { turns: [first, current], nextBeforeCursor: null, complete: true };
    const html = decodePragmaRuntime(current).messages.flatMap(message => message.blocks)
      .filter(block => block.kind === 'tool').map(block => renderToStaticMarkup(createElement(ToolStepRenderer,
        { step: block.payload as ToolStep, open: true, onToggle() {}, t: key => key })));
    expect(html).toHaveLength(2);
    expect(html[0]).toContain('实验基线复核员');
    expect(html[0]).not.toContain('后续分析员');
    expect(html[1]).toContain('后续分析员');
    expect(html[1]).not.toContain('实验基线复核员');
  });
  it('distinguishes the first write and rework of the same path by their respective receipt times', () => {
    const file = { invocationId: 'member', contextId: 'context-member', paths: ['A.md'] };
    const read = source({ fileChanges: [
      { ...file, sequence: 6, timestamp: 1797322165910 },
      { ...file, sequence: 8, timestamp: 1797324653128 },
    ] });
    const snapshot = reduceYunbaoRunSnapshot(decodePragmaRuntime(read));
    const files = snapshot.turns.filter(turn => turn.blocks.some(block => block.kind === 'artifact-ref')).map(turn => {
      const envelope = snapshot.messageEnvelopes.find(message => message.messageId === turn.messageIds[0])!;
      return projectTimelineMessagePresentation(envelope, { blocks: turn.blocks }).structured.trailing;
    });
    expect(files.map(f => f.fileChangeTime)).toEqual(read.fileChanges!.map(change =>
      formatDispatchTime(new Date(change.timestamp).toISOString())));
    expect(files.map(f => f.filesChanged)).toEqual([['A.md'], ['A.md']]);
  });
  it('keeps original task permission and actual member changes in the existing file projection, including partial failure', () => {
    const read = source({ permissionMode: 'auto_edit', commandExecution: 'confirm_each_call', fileChanges: [{ invocationId: 'member', contextId: 'context-member',
      sequence: 6, runId: 'native-member', timestamp: 3200, paths: ['.clutch/artifacts/report.md'] }] });
    const decoded = decodePragmaRuntime(read);
    const projected = projectChatFeedState(reduceYunbaoRunSnapshot(decoded));
    expect(decoded.runtimeSource?.permissionMode).toBe('auto_edit');
    expect(decoded.runtimeSource?.commandExecution).toBe('confirm_each_call');
    expect(decoded.messageArtifactPaths).toEqual(['.clutch/artifacts/report.md']);
    expect(projected.latestTurnOutputFiles).toEqual(['.clutch/artifacts/report.md']);
    const files = decoded.messages.find(message => message.blocks.some(block => block.kind === 'artifact-ref'))!;
    expect(files.sourceRef).toMatchObject({ missionId: 'mission-a', executionId: 'execution-a', invocationId: 'member', sequence: 6 });
    expect(JSON.stringify(files)).not.toContain('成员部分结果');
    expect(decodePragmaRuntime(source()).runtimeSource?.permissionMode).toBeUndefined();
    const switched = reduceYunbaoRunSnapshot(decodePragmaRuntime(source({ runId: 'task-b', permissionMode: 'read_only' })), reduceYunbaoRunSnapshot(decoded));
    expect(switched.runtimeSource?.permissionMode).toBe('read_only');
    expect(switched.runtimeSource?.commandExecution).toBeUndefined();
    expect(switched.activeState.artifacts).toEqual([]);
  });
  it.each(['root', 'invocation'] as const)('keeps workspace observations readable without claiming task outputs in %s', kind => {
    const read = source({ scope: kind === 'root' ? { kind } : { kind, invocationId: 'member' },
      fileChanges: [{ invocationId: 'member', contextId: 'context-member', sequence: 6,
        timestamp: 3200, paths: ['other-member.txt', 'own.txt'], provenance: 'workspace-observation' }] });
    const decoded = decodePragmaRuntime(read);
    expect(decoded.messageArtifactPaths).toEqual([]);
    const snapshot = reduceYunbaoRunSnapshot(decoded);
    const projected = projectChatFeedState(snapshot);
    expect(projected.latestTurnOutputFiles).toEqual([]);
    expect(projected.dock.outputFiles).toEqual([]);
    const turn = snapshot.turns.find(turn => turn.blocks.some(block => block.kind === 'artifact-ref'))!;
    expect(turn.blocks[0].payload).toEqual({ paths: ['other-member.txt', 'own.txt'], provenance: 'workspace-observation' });
    for (const hideFiles of [true, false]) {
      const presented = projectCanonicalStructuredMessagePresentation(turn.messageIds[0], turn.blocks, { hideFiles });
      expect(presented.trailing.filesChanged).toEqual([]);
      expect(presented.trailing.workspaceChanges).toEqual(['other-member.txt', 'own.txt']);
      const envelope = snapshot.messageEnvelopes.find(message => message.messageId === turn.messageIds[0])!;
      expect(projectTimelineMessagePresentation(envelope, { blocks: turn.blocks, hideFiles }).renderSurface).toBe(true);
    }
    expect(projectChatFeedState(reduceYunbaoRunSnapshot(decoded, snapshot)).latestTurnOutputFiles).toEqual([]);
  });
  it('keeps file effects on their original execution and before a later user followup', () => {
    const earlier = source({ fileChanges: [{ invocationId: 'member', contextId: 'context-member',
      sequence: 6, timestamp: 3200, paths: ['.clutch/artifacts/earlier.md'] }],
      acceptedUsers: [{ messageId: 'earlier-user', text: 'Earlier request', time: new Date(1000).toISOString() },
        { messageId: 'later-user', text: 'Followup without a file change', time: new Date(3500).toISOString() }] });
    const current = source({ execution: { ...earlier.execution!, executionId: 'next-execution' },
      histories: [], fileChanges: [{ invocationId: 'member', contextId: 'context-member', sequence: 15,
        timestamp: 7000, paths: ['.clutch/artifacts/current.md'] }],
      acceptedUsers: [{ messageId: 'current-user', text: 'Current request', time: new Date(6000).toISOString() }] });
    current.historyPage = { turns: [earlier, current], nextBeforeCursor: null, complete: true };
    const decoded = decodePragmaRuntime(current);
    const files = decoded.messages.filter(message => message.blocks.some(block => block.kind === 'artifact-ref'));
    expect(files.map(message => message.sourceRef?.executionId)).toEqual(['execution-a', 'next-execution']);
    expect(decoded.messages.indexOf(files[0])).toBeLessThan(decoded.messages.findIndex(message => message.messageId === 'later-user'));
    expect(projectChatFeedState(reduceYunbaoRunSnapshot(decoded)).latestTurnOutputFiles).toEqual(['.clutch/artifacts/current.md']);
    current.historyPage.turns[0] = { ...earlier, fileChanges: undefined };
    expect(decodePragmaRuntime(current).messages.filter(message => message.blocks.some(block => block.kind === 'artifact-ref'))).toHaveLength(1);
  });

  it.each(['read_skill','read_file','Bash'])('keeps root native %s evidence inline despite a session and turn ID', toolName => {
    const read=source();
    const body='NATIVE_RESULT'.repeat(600)+'EXACT_NATIVE_TAIL';
    const args=toolName==='read_skill'?{key:'review'}:toolName==='Bash'?{command:'inspect'}:{path:'/task-a/read.md'};
    read.histories[0].messages[1].message.content=[{type:'toolCall',id:'call-shared',name:toolName,arguments:args}];
    Object.assign(read.histories[0].messages[2].message,{toolName,content:[{type:'text',text:body}]});
    const projected=projectChatFeedState(reduceYunbaoRunSnapshot(decodePragmaRuntime(read)));
    const step=projected.toolDetailSteps[0];
    const html=renderToStaticMarkup(createElement(ToolStepRenderer,{step,workspaceRunId:read.runId,open:true,onToggle:()=>{},t:key=>key}));
    expect(html).toContain('EXACT_NATIVE_TAIL');
    expect(html).not.toContain('tool-read-retained-result');
  });
  it.each([0, 1])('adapts native bashExecution output and exit status %s to the same detail owner', exitCode => {
    const read = source();
    read.histories[0].messages = [{ sequence: 3, message: { role: 'bashExecution', timestamp: 1000,
      command: 'inspect', output: '  original output\n', exitCode } }];
    const step = projectChatFeedState(reduceYunbaoRunSnapshot(decodePragmaRuntime(read))).toolDetailSteps[0];
    expect(parseToolStepDetail(step.detail)).toMatchObject({ target: 'inspect', body: 'original output', isError: exitCode !== 0 });
    expect(step.detail?.endsWith('  original output\n')).toBe(true);
    expect(step.result).toMatchObject({ characters: 18, retainedCharacters: 18 });
  });
  it.each(['read_skill', 'read_file', 'custom_tool'])('adapts %s native success/error bodies to the production detail envelope without truncation', toolName => {
    for (const isError of [false, true]) {
      const read = source();
      const args = toolName === 'read_skill' ? { key: 'evidence' } : { path: '/exact/file.md' };
      const body = `  ${isError ? 'failure' : 'result'}\n${'原'.repeat(6500)}\n  `;
      read.histories[0].messages[1].message.content = [{ type: 'toolCall', id: 'call-shared', name: toolName, arguments: args }];
      Object.assign(read.histories[0].messages[2].message, { toolName, isError, content: [{ type: 'text', text: body }] });
      const step = projectChatFeedState(reduceYunbaoRunSnapshot(decodePragmaRuntime(read))).toolDetailSteps[0];
      expect(parseToolStepDetail(step.detail)).toMatchObject({ body: body.trim().slice(0, 6000), isError });
      expect(toolArgumentsForStep(step)).toEqual(args);
      expect(step.detail).toBe(`${JSON.stringify(args)}\n\n── ${isError ? 'error' : 'result'} ──\n${body}`);
      expect(step.result).toMatchObject({ status: 'complete', characters: body.length, retainedCharacters: body.length });
    }
  });
  it('deduplicates the native stop reason without erasing a member error or a failed call', () => {
    const read = source();
    const member = read.invocations[1];
    member.agentId = 'research';
    member.error = 'User requested stop';
    expect(decodePragmaRuntime(read).stateSubtasks[0]).toMatchObject({ status: 'failed', error: member.error });
    member.status = 'interrupted';
    expect(decodePragmaRuntime(read).stateSubtasks[0]).toMatchObject({ status: 'stopped', error: undefined });
    member.error = '连接关闭，未写入文件';
    expect(decodePragmaRuntime(read).stateSubtasks[0].error).toBe(member.error);
  });
  it('projects exact member calls into the existing Dock without leaking their messages to main chat', () => {
    const read = source();
    read.execution!.status = 'running';
    read.invocations.push(...(['queued', 'waiting', 'interrupted', 'cancelled'] as const).map((status, i) => ({
      invocationId: `call-${i}`, contextId: 'shared-member-context', parentInvocationId: 'lead', agentId: 'same-agent',
      executorId: 'same-expert', name: '同名专家', model: 'recorded-model', status, prompt: `任务 ${i}`,
    })));
    const decoded = decodePragmaRuntime(read);
    const projected = projectChatFeedState(reduceYunbaoRunSnapshot(decoded));
    expect(projected.dock.subtasks).toHaveLength(4);
    expect(projected.dock.subtasks.map(card => card.status)).toEqual(['queued', 'waiting', 'stopped', 'cancelled']);
    expect(new Set(projected.dock.subtasks.map(card => card.id)).size).toBe(4);
    expect(projected.dock.subtasks[0]).toMatchObject({ title: '同名专家', goal: '任务 0', model: 'recorded-model',
      memberTarget: { runId: 'task-a', executionId: 'execution-a', invocationId: 'call-0' } });
    expect(JSON.stringify(decoded.messages)).not.toContain('成员部分结果');
    expect(decodePragmaRuntime({ ...read, scope: { kind: 'invocation', invocationId: 'lead' } }).stateSubtasks).toEqual([]);
  });

  it('uses the original member terminal text for its Dock summary and scoped final answer only', () => {
    const read = source();
    read.invocations[1] = { ...read.invocations[1], agentId: 'member-agent', name: '原研发专家',
      status: 'succeeded', terminalText: '成员完成' };
    read.histories[1].messages = [{ sequence: 8, runId: 'native-member', message: { role: 'assistant',
      timestamp: 4000, stopReason: 'stop', content: [{ type: 'text', text: '成员完成' }] } }];
    const root = projectChatFeedState(reduceYunbaoRunSnapshot(decodePragmaRuntime(read)));
    expect(root.dock.subtasks[0]).toMatchObject({ status: 'done', summary: '成员完成' });
    const member = decodePragmaRuntime({ ...read, scope: { kind: 'invocation', invocationId: 'member' } });
    expect(member.messages.flatMap(message => message.blocks).filter(block => block.kind === 'answer'))
      .toMatchObject([{ payload: { text: '成员完成' } }]);
    expect(JSON.stringify(member.messages)).not.toContain('协调者结果');
  });

  it('exposes only an active root exact steer target, never a cold, pending-human or different Execution target', () => {
    const running = source({ execution: { ...source().execution!, status: 'running' },
      steerTarget: { executionId: 'execution-a', turnId: 'original-turn' } });
    expect(decodePragmaRuntime(running).runtimeSource?.steerTarget).toEqual(running.steerTarget);
    for (const read of [source(), { ...running, execution: null, histories: [] },
      { ...running, steerTarget: { executionId: 'another-execution', turnId: 'original-turn' } },
      { ...running, scope: { kind: 'invocation' as const, invocationId: 'lead' } },
      { ...running, pendingInteraction: { missionId: 'mission-a', executionId: 'execution-a', interactionId: 'question',
        interaction: { kind: 'question', prompt: '先确认' } } },
      { ...running, execution: { ...running.execution!, status: 'succeeded' as const } }]) {
      expect(decodePragmaRuntime(read).runtimeSource?.steerTarget).toBeUndefined();
    }
  });

  it('routes original resolved replies once to Dock while a later question remains pending', () => {
    const request = { missionId: 'mission-a', executionId: 'execution-a', interactionId: 'question-1',
      interaction: { kind: 'question', title: '确认范围', prompt: '处理目录？', options: [{ label: '目录 A' }, { label: '目录 B' }] },
      origin: { invocationId: 'member-a', name: '原研发专家', task: '核对材料 A' } };
    const read = source({ execution: { ...source().execution!, status: 'running' },
      interactionReceipts: [{ request, response: { selection: '目录 B' }, sequence: 25, time: new Date(3200).toISOString() }],
      acceptedUsers: [{ messageId: 'initial', text: '原始任务', time: new Date(1000).toISOString() },
        { messageId: 'followup', text: '后续要求', time: new Date(3500).toISOString() }],
      pendingInteraction: { ...request, interactionId: 'question-2',
        origin: { invocationId: 'member-b', name: '原研发专家', task: '核对材料 B' } } });
    const snapshot = reduceYunbaoRunSnapshot(decodePragmaRuntime(read));
    const projected = projectChatFeedState(snapshot);
    expect(snapshot.status).toBe('awaiting_human');
    expect(projected.pendingInteraction?.kind).toBe('question');
    expect(snapshot.activeState.pendingInteraction.question?.source).toEqual({ id: 'member-b', label: '原研发专家', detail: '核对材料 B' });
    expect(projected.dock.questionReceipts).toHaveLength(1);
    expect(projected.dock.questionReceipts[0].card).toMatchObject({ status: 'answered',
      source: { id: 'member-a', label: '原研发专家', detail: '核对材料 A' },
      answers: { q_1: { kind: 'single', optionId: 'option_2' } } });
    const messages = snapshot.messageEnvelopes;
    const receipt = messages.findIndex(message => message.messageId.startsWith('pragma-human:'));
    expect(receipt).toBeGreaterThan(messages.findIndex(message => message.sourceRef?.sequence === 5));
    expect(receipt).toBeLessThan(messages.findIndex(message => message.messageId === 'followup'));
    expect(messages[receipt].sourceRef).toBeUndefined(); // Mission seq is not a Core cursor.
    expect(reduceYunbaoRunSnapshot(decodePragmaRuntime(read), snapshot)).toEqual(snapshot);
    const member = projectChatFeedState(reduceYunbaoRunSnapshot(decodePragmaRuntime({ ...read,
      scope: { kind: 'invocation', invocationId: 'member' } })));
    expect(member.dock.questionReceipts).toEqual([]);
  });

  it('retains exact response identities across history pages without lending current replies to older executions', () => {
    const read = source({ interactionReceipts: [{ request: { missionId: 'mission-a', executionId: 'execution-a',
      interactionId: 'question', interaction: { kind: 'question', title: '原问题' } },
      response: { notes: '本次回答' }, sequence: 20, time: new Date(3200).toISOString() }] });
    const older = source({ execution: { ...read.execution!, executionId: 'older' } });
    read.historyPage = { turns: [older, read], nextBeforeCursor: null, complete: true };
    expect(projectChatFeedState(reduceYunbaoRunSnapshot(decodePragmaRuntime(read))).dock.questionReceipts).toHaveLength(1);
    older.interactionReceipts = [{ ...read.interactionReceipts![0], request: {
      ...read.interactionReceipts![0].request, executionId: 'older' }, response: { notes: '历史回答' } }];
    const snapshot = reduceYunbaoRunSnapshot(decodePragmaRuntime(read));
    expect(projectChatFeedState(snapshot).dock.questionReceipts.map(receipt => receipt.card.note))
      .toEqual(['历史回答', '本次回答']);
    expect(new Set(snapshot.messageEnvelopes.map(message => message.messageId)).size).toBe(snapshot.messageEnvelopes.length);
    expect(() => decodePragmaRuntime({ ...read, interactionReceipts: older.interactionReceipts })).toThrow(/不属于/);
  });

  it('keeps accepted material references out of prose and projects them once through the existing context rail', () => {
    const attachments = [
      { id: 'file-id', kind: 'file' as const, name: 'evidence.md', path: '/task-a/evidence.md' },
      { id: 'directory-id', kind: 'directory' as const, name: 'sources', path: '/task-a/sources' },
    ];
    const read = source({ acceptedUser: { messageId: 'original-user', text: 'Read selected material',
      time: '2026-10-07T01:00:00Z', attachments } });
    const snapshot = reduceYunbaoRunSnapshot(decodePragmaRuntime(read));
    const message = snapshot.messageEnvelopes.find(item => item.messageId === 'original-user')!;
    const block = snapshot.turns.flatMap(turn => turn.blocks).find(item => item.messageId === message.messageId)!;
    expect(block.payload).toEqual({ text: 'Read selected material', attachments });
    const content = projectChatFeedState(snapshot).messagePresentationById[message.messageId].content;
    expect(content.displayText).toBe('Read selected material');
    expect(content.copyText).toBe('Read selected material');
    expect(content.promptContexts).toEqual([
      { id: 'attachment:file-id', icon: 'description', label: 'evidence.md', title: '/task-a/evidence.md' },
      { id: 'attachment:directory-id', icon: 'folder', label: 'sources', title: '/task-a/sources' },
    ]);
    expect(reduceYunbaoRunSnapshot(decodePragmaRuntime(read), snapshot)).toEqual(snapshot);
  });

  it('decodes native execution pages once while retaining current status/control and real followup order', () => {
    const read = source({ acceptedUsers: [
      { messageId: 'current-user', text: 'Current human request', time: new Date(1000).toISOString() },
      { messageId: 'followup-user', text: 'Confirmed human followup', time: new Date(3500).toISOString() },
    ] });
    const older = source({ execution: { ...read.execution!, executionId: 'older-execution', status: 'failed' },
      acceptedUsers: [{ messageId: 'older-user', text: 'Older human request', time: new Date(1000).toISOString() }] });
    read.historyPage = { turns: [older, read], nextBeforeCursor: 'original-cursor', complete: true };
    const snapshot = reduceYunbaoRunSnapshot(decodePragmaRuntime(read));
    expect(snapshot.status).toBe('passed');
    expect(snapshot.usage.sessionTokens).toBe(92);
    expect(snapshot.runtimeSource).toMatchObject({ executionId: 'execution-a', historyScope: 'session-executions',
      history: { nextBeforeCursor: 'original-cursor', loadedExecutions: 2 } });
    const messages = snapshot.messageEnvelopes;
    expect(messages.filter(message => message.origin === 'user').map(message => message.messageId)).toEqual([
      'older-user', 'current-user', 'followup-user',
    ]);
    expect(messages.findIndex(message => message.messageId === 'followup-user')).toBeGreaterThan(
      messages.findIndex(message => message.sourceRef?.executionId === 'execution-a' && message.sourceRef.sequence === 5));
    expect(messages.findIndex(message => message.messageId === 'followup-user')).toBeLessThan(
      messages.findIndex(message => message.sourceRef?.executionId === 'execution-a' && message.sourceRef.sequence === 11));
    expect(new Set(messages.map(message => message.messageId)).size).toBe(messages.length);
    expect(JSON.stringify(snapshot.turns)).not.toContain('核查');
    expect(reduceYunbaoRunSnapshot(decodePragmaRuntime(read), snapshot)).toEqual(snapshot);
  });

  it('a newly accepted request can show prior history without borrowing its terminal result or approval', () => {
    const old = source({ acceptedUsers: [{ messageId: 'older-user', text: 'Earlier', time: new Date(1000).toISOString() }] });
    const read = source({ execution: null, invocations: [], histories: [], acceptedUsers: [
      { messageId: 'queued-user', text: 'New queued request', time: new Date(6000).toISOString() },
    ], historyPage: { turns: [old], nextBeforeCursor: null, complete: true } });
    const snapshot = reduceYunbaoRunSnapshot(decodePragmaRuntime(read));
    expect(snapshot.status).toBe('running');
    expect(snapshot.runtimeSource?.executionId).toBeUndefined();
    expect(snapshot.runtimeSource?.pendingInteraction).toBeNull();
    expect(snapshot.messageEnvelopes.at(-1)?.messageId).toBe('queued-user');
  });

  it('keeps the original human request separate from model context and marks the read scope', () => {
    const read = source({ acceptedUser: { messageId: 'original-user', text: '  原始请求\n保留格式  ',
      time: '2026-10-03T01:00:00Z' } });
    read.histories[0].messages[0].message.content = 'INJECTED_ROLE_AND_TEAM_CONTEXT';
    const snapshot = reduceYunbaoRunSnapshot(decodePragmaRuntime(read));
    expect(snapshot.messageEnvelopes[0]).toMatchObject({ messageId: 'original-user', origin: 'user',
      time: formatDispatchTime('2026-10-03T01:00:00Z'), transportText: '  原始请求\n保留格式  ' });
    expect(snapshot.messageEnvelopes[1].time).toBe(formatDispatchTime(new Date(2000).toISOString()));
    expect(read.acceptedUser!.time).toBe('2026-10-03T01:00:00Z');
    expect(snapshot.turns[0].blocks[0]).toMatchObject({ kind: 'user-text', payload: { text: '  原始请求\n保留格式  ' } });
    expect(projectChatFeedState(snapshot).runtimeSource).toMatchObject({ runtime: 'pragma', historyScope: 'current-execution' });
    expect(JSON.stringify(snapshot.turns)).not.toContain('INJECTED_ROLE_AND_TEAM_CONTEXT');
    expect(reduceYunbaoRunSnapshot(decodePragmaRuntime(read), snapshot)).toEqual(snapshot);
    const member = reduceYunbaoRunSnapshot(decodePragmaRuntime({ ...read, scope: { kind: 'invocation', invocationId: 'member' } }));
    expect(member.messageEnvelopes.some(message => message.origin === 'user')).toBe(false);
  });

  it('uses coordinator history by default, preserving native identities and content order', () => {
    const input = decodePragmaRuntime(source());
    const snapshot = reduceYunbaoRunSnapshot(input);
    expect(snapshot.status).toBe('passed');
    expect(snapshot.messageEnvelopes).toHaveLength(3);
    expect(snapshot.messageEnvelopes[0].sourceRef).toEqual({ runtime: 'pragma', missionId: 'mission-a',
      executionId: 'execution-a', invocationId: 'lead', contextId: 'context-lead', sequence: 3, sourceRunId: 'native-lead' });
    expect(snapshot.turns.flatMap(turn => turn.blocks.map(block => block.kind))).toEqual([
      'thinking', 'narration', 'tool', 'answer',
    ]);
    const projected = projectChatFeedState(snapshot);
    expect(projected.toolDetailSteps).toHaveLength(1);
    expect(projected.toolDetailSteps[0]).toMatchObject({ tool: 'read_skill', status: 'completed' });
    expect(parseToolStepDetail(projected.toolDetailSteps[0].detail).body).toBe('已读取');
    expect(JSON.stringify(snapshot.turns)).not.toContain('成员部分结果');
    expect(snapshot.turns.flatMap(turn => turn.blocks).some(block => block.kind === 'verification')).toBe(false);
    expect(snapshot.usage.contextUsed).toBe(0);
    expect(snapshot.usage.sessionTokens).toBe(92);
    expect(snapshot.executionProgress).toBeNull();
    expect(reduceYunbaoRunSnapshot(decodePragmaRuntime(structuredClone(source())), snapshot)).toEqual(snapshot);
  });

  it('selects a member by its exact Invocation, never by actor name, and scopes tool results', () => {
    const snapshot = reduceYunbaoRunSnapshot(decodePragmaRuntime(source({ scope: { kind: 'invocation', invocationId: 'member' } })));
    expect(snapshot.messageEnvelopes.every(message => message.sourceRef?.contextId === 'context-member')).toBe(true);
    expect(snapshot.status).toBe('failed');
    expect(snapshot.runtimeSource?.executionStatus).toBe('succeeded');
    expect(projectChatFeedState(snapshot).toolDetailSteps[0]).toMatchObject({ status: 'failed' });
    expect(parseToolStepDetail(projectChatFeedState(snapshot).toolDetailSteps[0].detail)).toMatchObject({ body: '成员读取失败', isError: true });
    expect(snapshot.turns.flatMap(turn => turn.blocks).some(block => block.kind === 'error'
      && block.payload.code === 'length')).toBe(true);
    expect(JSON.stringify(snapshot.turns)).not.toContain('协调者结果');
    expect(() => decodePragmaRuntime(source({ scope: { kind: 'invocation', invocationId: 'absent' } }))).toThrow(/Invocation/);
  });

  it('reads the member-only source without borrowing the root tree, output or usage', () => {
    const read = source({ scope: { kind: 'invocation', invocationId: 'member' } });
    const expected = reduceYunbaoRunSnapshot(decodePragmaRuntime(read));
    read.invocations = read.invocations.filter(item => item.invocationId === 'member');
    read.histories = read.histories.filter(item => item.invocationId === 'member');
    delete read.execution!.terminalText;
    delete read.execution!.usage;
    read.acceptedUser = null;
    read.pendingInteraction = null;
    expect(reduceYunbaoRunSnapshot(decodePragmaRuntime(read))).toEqual(expected);
  });

  it('keeps repeated tool call IDs in resumed native runs separate within the same Invocation', () => {
    const read = source();
    read.histories[0].messages.push(
      { sequence: 12, runId: 'native-resumed', message: { role: 'assistant', timestamp: 5000,
        stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'call-shared', name: 'read_skill', arguments: {} }] } },
      { sequence: 13, runId: 'native-resumed', message: { role: 'toolResult', timestamp: 6000,
        toolCallId: 'call-shared', toolName: 'read_skill', isError: true,
        content: [{ type: 'text', text: '恢复后的调用失败' }] } },
    );
    const projected = projectChatFeedState(reduceYunbaoRunSnapshot(decodePragmaRuntime(read)));
    expect(projected.toolDetailSteps).toHaveLength(2);
    expect(projected.toolDetailSteps[0]).toMatchObject({ status: 'completed' });
    expect(projected.toolDetailSteps[1]).toMatchObject({ status: 'failed' });
    expect(projected.toolDetailSteps.map(step => parseToolStepDetail(step.detail).body)).toEqual(['已读取', '恢复后的调用失败']);
    expect(projected.toolDetailSteps[0].id).not.toBe(projected.toolDetailSteps[1].id);
  });

  it('does not treat nested runtime messages or hidden custom context as coordinator prose', () => {
    const read = source();
    read.histories[0].messages.push(
      { sequence: 8, runId: 'nested', source: { parentSessionId: 'parent' }, message: { role: 'assistant', timestamp: 3500,
        stopReason: 'stop', content: [{ type: 'text', text: 'nested-only' }] } },
      { sequence: 9, message: { role: 'custom', display: false, content: 'internal context', timestamp: 3600 } },
    );
    const snapshot = reduceYunbaoRunSnapshot(decodePragmaRuntime(read));
    expect(JSON.stringify(snapshot.turns)).not.toMatch(/nested-only|internal context/);
    expect(snapshot.messageEnvelopes).toHaveLength(3);
  });

  it('presents an exact native decision, including an externally waiting Core execution still marked running', () => {
    const read = source({ execution: { executionId: 'execution-a', rootInvocationId: 'lead', status: 'waiting', lastAppliedSequence: 12 },
      pendingInteraction: { missionId: 'mission-a', executionId: 'execution-a', interactionId: 'approve-member',
        interaction: { kind: 'approval', title: '允许写入？' } } });
    const waiting = reduceYunbaoRunSnapshot(decodePragmaRuntime(read));
    expect(waiting.status).toBe('awaiting_human');
    expect(waiting.runtimeSource?.pendingInteraction).toMatchObject({ interactionId: 'approve-member', executionId: 'execution-a' });
    expect(projectChatFeedState(waiting).pendingInteraction).toMatchObject({ kind: 'question', card: { allowSkip: false } });
    const active = reduceYunbaoRunSnapshot(decodePragmaRuntime({ ...read, execution: { ...read.execution!, status: 'running' } }));
    expect(active.status).toBe('awaiting_human');
    expect(active.runtimeSource?.executionStatus).toBe('running');
    expect(projectChatFeedState(active).pendingInteraction).toMatchObject({ kind: 'question' });
    const cancelled = reduceYunbaoRunSnapshot(decodePragmaRuntime({ ...read,
      execution: { ...read.execution!, status: 'interrupted' } }), waiting);
    expect(cancelled.status).toBe('idle');
    expect(cancelled.awaitingContinue).toBe(true);
    expect(cancelled.runtimeSource?.pendingInteraction).toBeNull();
    expect(projectChatFeedState(cancelled).presentationRows.some(row => row.kind === 'working')).toBe(false);
  });

  it('does not carry a prior execution result into a newly queued task or another Mission', () => {
    const previous = reduceYunbaoRunSnapshot(decodePragmaRuntime(source()));
    const next = reduceYunbaoRunSnapshot(decodePragmaRuntime(source({ runId: 'task-b', missionId: 'mission-b', execution: null,
      invocations: [], histories: [] })), previous);
    expect(next.runId).toBe('task-b');
    expect(next.status).toBe('running');
    expect(next.turns).toEqual([]);
    expect(next.usage.sessionTokens).toBe(0);
    expect(next.runtimeSource?.executionId).toBeUndefined();
  });

  it('retains read messages when control is degraded and reports the actual read failure', () => {
    const snapshot = reduceYunbaoRunSnapshot(decodePragmaRuntime(source({ issues: [
      { code: 'PRAGMA_CONTROL_READ_FAILED', message: 'Permission denied' },
    ] })));
    expect(snapshot.messageEnvelopes).toHaveLength(3);
    expect(snapshot.notices).toContainEqual({ id: 'pragma:PRAGMA_CONTROL_READ_FAILED', severity: 'warning',
      title: '任务读取不完整', message: 'Permission denied', details: [{ label: '错误码', value: 'PRAGMA_CONTROL_READ_FAILED' }] });
  });

  it('does not project model-injected User context or a member task as a human message', () => {
    const read = source();
    read.histories[0].messages[0].message.content = 'INTERNAL_CONTEXT_WITH_TEAM_RULES';
    read.histories[1].messages.unshift({ sequence: 2,
      message: { role: 'user', content: '委派的任务', timestamp: 1500 } });
    const main = reduceYunbaoRunSnapshot(decodePragmaRuntime(read));
    expect(JSON.stringify(main.turns)).not.toContain('INTERNAL_CONTEXT_WITH_TEAM_RULES');
    const member = reduceYunbaoRunSnapshot(decodePragmaRuntime({ ...read, scope: { kind: 'invocation', invocationId: 'member' } }));
    expect(member.messageEnvelopes.some(message => message.origin === 'user')).toBe(false);
    expect(member.turns[0].blocks[0]).toMatchObject({ kind: 'system', payload: { text: '委派的任务' } });
    expect(member.runtimeSource?.historyScope).toBe('current-execution');
  });

  it('does not label rejected attempts, missing tool results or waiting for members as completion', () => {
    const read = source();
    read.histories[0].messages.unshift({ sequence: 2, message: { role: 'assistant', timestamp: 1600,
      stopReason: 'stop', content: [{ type: 'text', text: '尚未接受的尝试' }] } });
    read.histories[0].messages.push({ sequence: 12, message: { role: 'assistant', timestamp: 4100,
      stopReason: 'length', content: [{ type: 'toolCall', id: 'unexecuted', name: 'write_file', arguments: {} }] } });
    const snapshot = reduceYunbaoRunSnapshot(decodePragmaRuntime(read));
    expect(snapshot.turns.flatMap(turn => turn.blocks).filter(block => block.kind === 'answer')).toHaveLength(1);
    expect(snapshot.turns.flatMap(turn => turn.blocks).some(block => block.kind === 'error'
      && block.payload.code === 'PRAGMA_TOOL_RESULT_MISSING')).toBe(true);
    expect(projectChatFeedState(snapshot).toolDetailSteps.every(step => step.status !== 'running')).toBe(true);
    const waiting = reduceYunbaoRunSnapshot(decodePragmaRuntime(source({ execution: {
      executionId: 'execution-a', rootInvocationId: 'lead', status: 'waiting', lastAppliedSequence: 12,
    }, pendingInteraction: null })));
    expect(waiting.status).toBe('running');
  });

  it('does not promote a model completion claim when the original Core result has no matching text', () => {
    const read = source();
    read.execution!.terminalText = '真正的 Core 结果';
    const snapshot = reduceYunbaoRunSnapshot(decodePragmaRuntime(read));
    expect(snapshot.turns.flatMap(turn => turn.blocks).some(block => block.kind === 'answer')).toBe(false);
    expect(snapshot.turns.flatMap(turn => turn.blocks).some(block => block.kind === 'narration'
      && block.payload.text === '协调者结果')).toBe(true);
  });

  it.each([false, true])('keeps a recovered tool neutral in historical=%s, without hiding a real missing result or error', historical => {
    const read = source();
    read.cancelledRunIds = ['old-run'];
    read.histories[0].messages.push(
      { sequence: 6, runId: 'old-run', message: { role: 'assistant', timestamp: 3100, content: [
        { type: 'toolCall', id: 'pending-old', name: 'wait_experts', arguments: {} },
        { type: 'toolCall', id: 'error-old', name: 'read_file', arguments: {} }] } },
      { sequence: 7, runId: 'old-run', message: { role: 'toolResult', timestamp: 3200, toolCallId: 'error-old',
        isError: true, content: 'original failure' } },
      { sequence: 8, runId: 'new-run', message: { role: 'assistant', timestamp: 3300, content: [
        { type: 'toolCall', id: 'missing-new', name: 'write_file', arguments: {} }] } },
    );
    const current = historical ? { ...source(), histories: [], cancelledRunIds: ['new-run'],
      execution: { ...read.execution!, executionId: 'later-execution' },
      historyPage: { turns: [read], nextBeforeCursor: null, complete: true } } : read;
    const snapshot = reduceYunbaoRunSnapshot(decodePragmaRuntime(current));
    const projected = projectChatFeedState(snapshot);
    expect(projected.toolDetailSteps.find(step => step.tool === 'wait_experts')?.status).toBe('cancelled');
    expect(projected.toolDetailSteps.find(step => step.tool === 'read_file')?.status).toBe('failed');
    const missing = snapshot.turns.flatMap(turn => turn.blocks)
      .filter(block => block.kind === 'error' && block.payload.code === 'PRAGMA_TOOL_RESULT_MISSING');
    expect(missing).toHaveLength(1);
    expect(missing[0].payload).toMatchObject({ message: expect.stringContaining('write_file') });
  });

  it.each([false, true])('shows uncertain command effects only when cancelled result is absent: result=%s', hasResult => {
    const read = source();
    read.cancelledRunIds = ['command-run'];
    read.histories[0].messages.push({ sequence: 9, runId: 'command-run', message: {
      role: 'assistant', timestamp: 4000, content: [{ type: 'toolCall', id: 'stopped-command',
        name: 'run_command', arguments: { command: 'write then wait' } }] } });
    if (hasResult) read.histories[0].messages.push({ sequence: 10, runId: 'command-run', message: {
      role: 'toolResult', toolCallId: 'stopped-command', toolName: 'run_command', timestamp: 4100,
      isError: true, content: 'cancelled; partial output retained' } });
    const snapshot = reduceYunbaoRunSnapshot(decodePragmaRuntime(read));
    const unknown = snapshot.turns.flatMap(turn => turn.blocks).filter(block => block.kind === 'error'
      && block.payload.code === 'PRAGMA_COMMAND_RESULT_UNKNOWN');
    expect(unknown).toHaveLength(hasResult ? 0 : 1);
    if (!hasResult) expect(unknown[0].payload).toMatchObject({ message: expect.stringContaining('可能已修改文件或外部资源') });
    const command = projectChatFeedState(snapshot).toolDetailSteps.find(step => step.tool === 'run_command');
    expect(command?.status).toBe(hasResult ? 'failed' : 'cancelled');
    if (hasResult) expect(command?.detail).toContain('partial output retained');
    else expect(command?.result).toBeUndefined();
  });

  it('uses the original scope usage, never adding coordinator/member or terminal usage again', () => {
    const read = source();
    read.execution!.usage = { ...usage, input: 100, output: 20, totalTokens: 120 };
    read.invocations[1].usage = { ...usage, input: 20, output: 4, totalTokens: 24 };
    const main = reduceYunbaoRunSnapshot(decodePragmaRuntime(read));
    const member = reduceYunbaoRunSnapshot(decodePragmaRuntime({ ...read, scope: { kind: 'invocation', invocationId: 'member' } }));
    expect(main.usage.sessionTokens).toBe(120);
    expect(member.usage.sessionTokens).toBe(24);
    delete read.execution!.usage;
    expect(reduceYunbaoRunSnapshot(decodePragmaRuntime(read)).usage.sessionTokens).toBe(0);
    expect(main.messageEnvelopes.every(message => message.actorName === '')).toBe(true);
  });
});
it('member pages preserve full-history text identities and project the existing history affordance', () => {
  const read = source({ scope: { kind: 'invocation', invocationId: 'member' } });
  const history = read.histories.find(item => item.invocationId === 'member')!;
  history.messages = [{ sequence: 20, runId: 'native-member', textOrdinalStart: { assistant: 7, thinking: 3 },
    message: { role: 'assistant', timestamp: 8000, stopReason: 'toolUse', content: [
      { type: 'thinking', thinking: 'latest thought' }, { type: 'text', text: 'latest text' },
      { type: 'text', text: 'another part' } ] } }];
  read.memberPage = { nextBeforeCursor: 'older', complete: false, replayAnchors: [] };
  const decoded = decodePragmaRuntime(read);
  expect(decoded.messages[0].blocks.map(block => block.blockId)).toEqual([
    'pragma-message:["mission-a","execution-a","member","context-member","native-member","thinking",3]',
    'pragma-message:["mission-a","execution-a","member","context-member","native-member","assistant",7]',
    'pragma-message:["mission-a","execution-a","member","context-member","native-member","assistant",8]',
  ]);
  expect(decoded.runtimeSource).toMatchObject({ historyScope: 'invocation',
    history: { nextBeforeCursor: 'older', complete: false, loadedExecutions: 1 } });
});

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readPragmaMissionSource, readPragmaTaskSource, readPragmaContinuation } from '../pragma-mission-source.mjs';
import * as sourceReaders from '../pragma-mission-source.mjs';

test('prepared definition selects the exact retained approval, never caller-provided change sets or current execution', async () => {
  assert.equal(typeof sourceReaders.readPragmaPreparedDefinition, 'function');
  const requested = { missionId: 'mission', executionId: 'old-execution', interactionId: 'approval',
    interaction: { kind: 'approval', data: { toolName: 'commit_dsl_changes', input: { changeSetId: 'original-change' } } } };
  const events = [{ type: 'yunbao.resources.bound', data: { builtin: 'authoring', workspace: { workspace_path: '/selected' } } },
    { type: 'human.interaction.requested', data: requested },
    { type: 'human.interaction.resolved', data: { ...requested, interaction: { decision: 'approve' } } }];
  const args = { missionId: 'mission', executionId: 'old-execution', interactionId: 'approval', ref: 'expert:one',
    offset: 30, limitChars: 40, expectedWorkspacePath: '/selected',
    readMissionSnapshot: async () => ({ events }),
    readPreparedDefinition: async target => { assert.deepEqual(target, { missionId: 'mission', changeSetId: 'original-change',
      ref: 'expert:one', offset: 30, limitChars: 40 }); return { source: { content: 'retained' } }; } };
  assert.equal((await sourceReaders.readPragmaPreparedDefinition(args)).source.content, 'retained');
  for (const change of [{ missionId: 'other' }, { executionId: 'current' }, { interactionId: 'other' },
    { expectedWorkspacePath: '/other' }, { readMissionSnapshot: async () => ({ events: [] }) }]) {
    await assert.rejects(sourceReaders.readPragmaPreparedDefinition({ ...args, ...change }), { code: 'PRAGMA_REVIEW_TARGET_INVALID' });
  }
  requested.interaction.data.toolName = 'read_file';
  await assert.rejects(sourceReaders.readPragmaPreparedDefinition(args), { code: 'PRAGMA_REVIEW_TARGET_INVALID' });
});

test('cold human response accepts only the exact released checkpoint, not a new turn or another question', async () => {
  assert.equal(typeof sourceReaders.readPragmaHumanResponse, 'function');
  const binding = { permissionMode: 'auto_edit', workspace: { workspace_path: '/exact/task' } };
  const pin = { command: 'team.run', executor: { source: 'built_in' }, workspace: { canonicalPath: '/exact/task' } };
  const session = { status: 'idle', executionIds: ['old', 'latest'] };
  const prompt = { mode: 'enqueue', purpose: 'human_checkpoint_recovery', status: 'queued', executionId: 'latest' };
  const args = { missionId: 'mission', executionId: 'latest', interactionId: 'question', expectedWorkspacePath: '/exact/task',
    readMissionSnapshot: async () => ({ snapshot: {}, events: [{ type: 'yunbao.resources.bound', data: binding }] }),
    findMissionPinnedBinding: () => pin, requireReleasedOwner: true,
    readSession: async () => session, listPrompts: async () => [prompt],
    openExecutionView: () => ({ getState: async () => ({ status: 'waiting' }) }),
    readPendingInteraction: async () => ({ missionId: 'mission', executionId: 'latest', interactionId: 'question' }) };
  assert.deepEqual(await sourceReaders.readPragmaHumanResponse(args), { binding, pin });
  for (const change of [
    { executionId: 'old' }, { interactionId: 'other' }, { expectedWorkspacePath: '/other' },
    { readSession: async () => undefined }, { readSession: async () => ({ ...session, status: 'closed' }) },
    { readSession: async () => ({ ...session, activeExecutionId: 'latest' }) },
    { listPrompts: async () => [] }, { listPrompts: async () => [{ ...prompt, purpose: 'user' }] },
    { listPrompts: async () => [{ ...prompt, status: 'running' }] },
    { openExecutionView: () => ({ getState: async () => ({ status: 'cancelled' }) }) },
    { readPendingInteraction: async () => undefined },
    { findMissionPinnedBinding: () => undefined },
    { readMissionSnapshot: async () => ({ snapshot: { lease: { expiresAt: new Date(Date.now() + 60_000).toISOString() } },
      events: [{ type: 'yunbao.resources.bound', data: binding }] }) },
  ]) await assert.rejects(sourceReaders.readPragmaHumanResponse({ ...args, ...change }), { code: 'PRAGMA_RESPONSE_TARGET_CHANGED' });
});

test('explicit ended continuation reads original bindings without recovering or accepting active/closed/stale targets', async () => {
  const binding = { permissionMode: 'read_only', workspace: { workspace_path: '/exact/task' } };
  const pin = { command: 'team.run', executor: { source: 'built_in' }, workspace: { canonicalPath: '/exact/task' } };
  const session = { status: 'idle', executionIds: ['old', 'latest'] };
  const args = { missionId: 'mission', executionId: 'latest', expectedWorkspacePath: '/exact/task',
    readMissionSnapshot: async () => ({ snapshot: {}, events: [{ type: 'yunbao.resources.bound', data: binding }] }),
    findMissionPinnedBinding: () => pin,
    readSession: async () => session, listPrompts: async () => [],
    openExecutionView: () => ({ getState: async () => ({ status: 'succeeded' }) }) };
  for (const status of ['succeeded', 'failed', 'cancelled', 'interrupted']) {
    assert.deepEqual(await readPragmaContinuation({ ...args,
      openExecutionView: () => ({ getState: async () => ({ status }) }) }), { binding, pin });
  }
  binding.permissionMode = 'auto_edit';
  assert.equal((await readPragmaContinuation(args)).binding.permissionMode, 'auto_edit');
  binding.permissionMode = 'full';
  await assert.rejects(readPragmaContinuation(args), { code: 'PRAGMA_CONTINUE_TARGET_CHANGED' });
  binding.permissionMode = 'read_only';
  for (const change of [
    { executionId: 'old' }, { readSession: async () => undefined },
    { readSession: async () => ({ ...session, status: 'closed' }) },
    { readSession: async () => ({ ...session, activeExecutionId: 'latest' }) },
    { listPrompts: async () => [{ status: 'queued' }] }, { listPrompts: async () => [{ status: 'running' }] },
    { openExecutionView: () => ({ getState: async () => ({ status: 'waiting' }) }) },
    { findMissionPinnedBinding: () => undefined },
    { expectedWorkspacePath: '/other' },
    { requireReleasedOwner: true, readMissionSnapshot: async () => ({ snapshot: {
      lease: { expiresAt: new Date(Date.now() + 60_000).toISOString() } }, events: [{ type: 'yunbao.resources.bound', data: binding }] }) },
  ]) await assert.rejects(readPragmaContinuation({ ...args, ...change }), { code: 'PRAGMA_CONTINUE_TARGET_CHANGED' });
});

for (const kind of ['team', 'expert']) test(`saved ${kind} continuation accepts only the original Project, revision and resource identity`, async () => {
  const project = { projectId: 'workmethods', revision: 3, ref: `${kind}:1111111111111111` };
  const binding = { ...(kind === 'expert' ? { executorKind: kind } : {}), project, permissionMode: 'read_only', workspace: { workspace_path: '/exact/task' } };
  const pin = { command: `${kind}.run`, executor: { source: 'project', ref: { kind, id: '1111111111111111' },
    project: { projectId: 'workmethods', revision: 3, fingerprint: 'a'.repeat(64) } }, workspace: { canonicalPath: '/exact/task' } };
  const args = { missionId: 'mission', executionId: 'latest', expectedWorkspacePath: '/exact/task',
    readMissionSnapshot: async () => ({ snapshot: {}, events: [{ type: 'yunbao.resources.bound', data: binding }] }),
    findMissionPinnedBinding: () => pin, readSession: async () => ({ status: 'idle', executionIds: ['latest'] }),
    listPrompts: async () => [], openExecutionView: () => ({ getState: async () => ({ status: 'succeeded' }) }) };
  assert.deepEqual(await readPragmaContinuation(args), { binding, pin });
  await assert.rejects(readPragmaContinuation({ ...args, findMissionPinnedBinding: () => ({ ...pin,
    command: kind === 'expert' ? 'team.run' : 'expert.run' }) }), { code: 'PRAGMA_CONTINUE_TARGET_CHANGED' });
  for (const changed of [{ source: 'built_in' }, { ref: { kind: 'team', id: '2222222222222222' } },
    { project: { ...pin.executor.project, revision: 4 } }, { project: { ...pin.executor.project, projectId: 'another' } }]) {
    await assert.rejects(readPragmaContinuation({ ...args, findMissionPinnedBinding: () => ({ ...pin,
      executor: { ...pin.executor, ...changed } }) }), { code: 'PRAGMA_CONTINUE_TARGET_CHANGED' });
  }
});

test('built-in authoring continuation requires its explicit source and original Expert pin', async () => {
  const binding = { executorKind: 'expert', builtin: 'authoring', permissionMode: 'auto_edit',
    workspace: { workspace_path: '/exact/task' } };
  const pin = { command: 'expert.run', executor: { source: 'built_in',
    ref: { kind: 'expert', id: '0000000000pragma' } }, workspace: { canonicalPath: '/exact/task' } };
  const snapshot = value => async () => ({ snapshot: {}, events: [{ type: 'yunbao.resources.bound', data: value }] });
  const args = { missionId: 'mission', executionId: 'latest', expectedWorkspacePath: '/exact/task',
    readMissionSnapshot: snapshot(binding), findMissionPinnedBinding: () => pin,
    readSession: async () => ({ status: 'idle', executionIds: ['latest'] }), listPrompts: async () => [],
    openExecutionView: () => ({ getState: async () => ({ status: 'succeeded' }) }) };
  assert.deepEqual(await readPragmaContinuation(args), { binding, pin });
  for (const change of [
    { readMissionSnapshot: snapshot({ ...binding, builtin: undefined }) },
    { readMissionSnapshot: snapshot({ ...binding, builtin: 'other' }) },
    { readMissionSnapshot: snapshot({ ...binding, executorKind: 'team' }) },
    { findMissionPinnedBinding: () => ({ ...pin, command: 'team.run' }) },
    { findMissionPinnedBinding: () => ({ ...pin, executor: { ...pin.executor, source: 'project' } }) },
    { findMissionPinnedBinding: () => ({ ...pin, executor: { ...pin.executor, ref: { kind: 'expert', id: 'other' } } }) },
  ]) await assert.rejects(readPragmaContinuation({ ...args, ...change }), { code: 'PRAGMA_CONTINUE_TARGET_CHANGED' });
});

function ports({ status = 'waiting', queued = false, controlError = false } = {}) {
  const reads = [];
  const invocation = { invocationId: 'root', contextId: 'context', executorId: 'expert', status };
  const messages = [{ sequence: 1, message: { role: 'user', content: 'request', timestamp: 1 } }];
  return {
    reads,
    queryMission: async input => {
      reads.push(input);
      if (input.view === 'summary') return { workspace: { canonicalPath: '/exact/task' },
        ...(queued ? {} : { execution: { id: 'execution' } }) };
      if (controlError) throw new Error('Original Host control denied');
      return { interaction: { missionId: 'mission', executionId: 'execution', interactionId: 'approval',
        interaction: { kind: 'approval' } } };
    },
    openExecutionView: id => {
      assert.equal(id, 'execution');
      return {
        getState: async () => ({ executionId: id, rootInvocationId: 'root', status, lastAppliedSequence: 4 }),
        getTree: async () => ({ invocation, children: [] }),
        getMessageHistory: async ({ scope }) => scope.kind === 'invocation' && scope.invocationId !== 'root'
          ? [] : [{ invocationId: 'root', contextId: 'context', messages }],
        getInvocation: async id => id === 'root' ? invocation : undefined,
        listEvents: async () => ({ items: [] }),
      };
    },
    readSession: async () => ({ executionIds: ['execution'] }),
    redact: value => value,
  };
}

test('Composer identity comes from the accepted coordinator even before an Execution exists', async () => {
  const fixture = ports({ queued: true });
  const events = [{ type: 'yunbao.resources.bound', data: {
    coordinator: { role: { id: 'original', name: '原科研协调专家' } },
    members: [{ role: { id: 'member', name: '科研助手' } }],
  } }];
  const args = { ...fixture, runId: 'task', missionId: 'mission', readMissionSnapshot: async () => ({ events }) };
  assert.equal((await readPragmaMissionSource(args)).coordinatorName, '原科研协调专家');
  assert.equal((await readPragmaMissionSource({ ...args,
    readMissionSnapshot: async () => ({ events: [] }) })).coordinatorName, undefined);
});

function flowPorts(status = 'waiting') {
  const fixture = ports({ status });
  const view = fixture.openExecutionView('execution');
  return { ...fixture,
    queryMission: async input => input.view === 'summary'
      ? { executor: { kind: 'flow', id: 'flow-definition' }, workspace: { canonicalPath: '/exact/task' },
        execution: { id: 'mission' } }
      : { interaction: { missionId: 'mission', executionId: 'mission', interactionId: 'review',
        interaction: { kind: 'user_question' } } },
    openExecutionView: id => {
      assert.equal(id, 'mission');
      return { ...view, getState: async () => ({ executionId: id, rootInvocationId: 'root', status }),
        getMessageHistory: async () => [],
      };
    },
    readSession: () => assert.fail('Flow does not own an ExpertSession'),
    listPrompts: () => assert.fail('Flow must not read the expert prompt queue'),
    resolveSteerTarget: () => assert.fail('Flow cannot steer an expert turn'),
    readMissionSnapshot: async () => ({ events: [{ type: 'yunbao.resources.bound',
      occurredAt: '2026-10-11T01:00:00Z', data: { executorKind: 'flow',
        acceptedUser: { messageId: 'user-request', text: 'Produce and review evidence' } } }] }),
  };
}

test('method preview uses exact successful member receipt and original accepted revision after cold reads', async () => {
  const fixture = ports({ status: 'succeeded' }), originalView = fixture.openExecutionView;
  const pin = { capabilityId: 'native-method', revision: 1, contentHash: 'original' };
  const skill = { key: 'exact/research', path: '/native/1/SKILL.md', nativeRevision: pin };
  const read = { key: skill.key, path: '/native/1/references/workflows.md', relativePath: 'references/workflows.md',
    readAt: '2026-10-29', declaredVersion: null, bodyCharacters: 7, source: 'registered_skill_file', nativeRevision: pin };
  const root = { invocationId: 'root', contextId: 'context', messages: [] };
  const member = { invocationId: 'member', contextId: 'member-context', messages: [
    { sequence: 2, message: { role: 'assistant', content: 'private thought claims nonexistent.md', timestamp: 1 } },
    { sequence: 3, message: { role: 'toolResult', toolName: 'read_skill', toolCallId: 'read', timestamp: 2,
      details: { skillRead: read }, content: [{ type: 'text', text: 'private tool body' }] } },
    { sequence: 4, message: { role: 'toolResult', toolName: 'read_skill', toolCallId: 'failed', isError: true,
      timestamp: 3, details: { skillRead: read }, content: [] } },
  ] };
  const invocation = { invocationId: 'member', contextId: 'member-context', executorId: 'research', status: 'succeeded' };
  fixture.openExecutionView = id => ({ ...originalView(id), getInvocation: async key => key === 'member' ? invocation : undefined,
    getMessageHistory: async ({ scope }) => scope.kind === 'all' ? [root, member] : [member] });
  const snapshot = { events: [{ type: 'yunbao.resources.bound', data: { members: [{ role: { id: 'research' }, skills: [skill] }] } }] };
  const args = { ...fixture, runId: 'task', readMissionSnapshot: async () => snapshot,
    getRunRecord: async () => ({ run_id: 'task', runtime_ref: { runtime: 'pragma', missionId: 'mission', workspacePath: '/exact/task' } }),
    target: { executionId: 'execution', invocationId: 'member', sequence: 3 },
    readSkillFile: async actual => { assert.deepEqual(actual, { skill, path: 'references/workflows.md' }); return { content: 'ORIGINAL' }; } };
  const rootRead = await readPragmaTaskSource(args);
  assert.equal(rootRead.skillReferences.length, 1);
  assert.equal(rootRead.skillReferences[0].invocationId, 'member');
  assert.equal(JSON.stringify(rootRead).includes('private'), false);
  assert.deepEqual(await sourceReaders.readPragmaSkillSource(args), {
    name: 'references/workflows.md', content: 'ORIGINAL', key: skill.key, nativeRevision: pin });
  for (const change of [{ sequence: 4 }, { sequence: 999 }, { invocationId: 'other' }, { executionId: 'other' }]) {
    await assert.rejects(sourceReaders.readPragmaSkillSource({ ...args, target: { ...args.target, ...change } }));
  }
  skill.nativeRevision = { ...pin, revision: 2 };
  await assert.rejects(sourceReaders.readPragmaSkillSource(args), { code: 'PRAGMA_SKILL_SOURCE_UNAVAILABLE' });
  skill.nativeRevision = pin;
  delete member.messages[1].message.details;
  await assert.rejects(sourceReaders.readPragmaSkillSource(args), { code: 'PRAGMA_SKILL_SOURCE_UNAVAILABLE' });
});

test('a terminal Flow read includes an approval resolved while the Execution was being opened', async () => {
  const fixture = flowPorts('failed');
  const request = { missionId: 'mission', executionId: 'mission', interactionId: 'rework',
    interaction: { kind: 'approval' } };
  const response = { ...request, interaction: { approved: true, decision: 'approve' } };
  const events = [...(await fixture.readMissionSnapshot()).events,
    { type: 'human.interaction.requested', data: request }];
  const read = await readPragmaMissionSource({ ...fixture, runId: 'task', missionId: 'mission',
    readMissionSnapshot: async () => ({ events: events.slice() }),
    openExecutionView: id => {
      const view = fixture.openExecutionView(id);
      return { ...view, getState: async () => {
        events.push({ type: 'human.interaction.resolved', data: response, sequence: 12, occurredAt: '2026-12-14T12:50:00Z' });
        return view.getState();
      } };
    } });
  assert.equal(read.execution.status, 'failed');
  assert.equal(read.pendingInteraction, null);
  assert.deepEqual(read.interactionReceipts, [{ request, response: response.interaction,
    sequence: 12, time: '2026-12-14T12:50:00Z' }]);
  assert.deepEqual(read.historyPage.turns[0].interactionReceipts, read.interactionReceipts);
});

test('Flow reads its one original Execution and accepted request without inventing an ExpertSession or steer target', async () => {
  for (const status of ['running', 'waiting', 'succeeded', 'failed', 'cancelled']) {
    const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...flowPorts(status) });
    assert.equal(read.execution.executionId, 'mission');
    assert.equal(read.execution.status, status);
    assert.deepEqual(read.acceptedUsers, [read.acceptedUser]);
    assert.equal(read.historyPage.turns.length, 1);
    assert.equal(read.historyPage.turns[0].execution.executionId, 'mission');
    assert.deepEqual(read.historyPage.turns[0].acceptedUsers, [read.acceptedUser]);
    assert.equal(read.historyPage.complete, true);
    assert.equal(read.historyPage.nextBeforeCursor, null);
    assert.deepEqual(read.issues, []);
    assert.equal(read.steerTarget, undefined);
    assert.equal(read.pendingInteraction?.interactionId, ['running', 'waiting'].includes(status) ? 'review' : undefined);
  }
  await assert.rejects(readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...flowPorts(),
    beforeCursor: JSON.stringify(['mission', 'other']) }), { code: 'PRAGMA_HISTORY_CURSOR_INVALID' });
});

test('Flow preserves original typed root outputs without leaking them into member reads', async () => {
  for (const output of [undefined, { type: 'inline', value: null }, { type: 'inline', value: false },
    { type: 'inline', value: 0 }, { type: 'inline', value: { selection: 'accept' } },
    { type: 'context', summary: 'Report', contexts: [{ namespace: 'reports', id: 'exact', revision: 'r1', sizeBytes: 42, mediaType: 'text/plain' }] }]) {
    const fixture = flowPorts('succeeded');
    const originalView = fixture.openExecutionView;
    const args = { ...fixture, runId: 'task', missionId: 'mission', openExecutionView: id => ({
      ...originalView(id), getState: async () => ({ executionId: id, rootInvocationId: 'root',
        status: 'succeeded', updatedAt: '2026-10-11T02:00:00Z', lastAppliedSequence: 10, output }),
    }) };
    const read = await readPragmaMissionSource(args);
    assert.equal(read.executorKind, 'flow');
    assert.deepEqual(read.execution.output, output);
    assert.equal(read.execution.updatedAt, '2026-10-11T02:00:00Z');
    const member = await readPragmaMissionSource({ ...args, executionId: 'mission', scope: { kind: 'invocation', invocationId: 'root' } });
    assert.equal(member.execution.output, undefined);
  }
});

test('Flow member reads use exact native Mission execution ownership and retain scoped reading', async () => {
  const args = { runId: 'task', missionId: 'mission', ...flowPorts(), executionId: 'mission',
    scope: { kind: 'invocation', invocationId: 'root' },
    readMissionSnapshot: () => assert.fail('Member reads cannot read root user messages'),
    readPendingInteraction: () => assert.fail('Member reads cannot read root control') };
  const read = await readPragmaMissionSource(args);
  assert.equal(read.execution.executionId, 'mission');
  assert.equal(read.acceptedUser, null);
  assert.equal(read.historyPage, undefined);
  assert.equal(read.pendingInteraction, null);
  assert.deepEqual(read.issues, []);
  await assert.rejects(readPragmaMissionSource({ ...args, executionId: 'another',
    openExecutionView: () => assert.fail('Cannot open another Mission execution') }),
  { code: 'PRAGMA_MEMBER_EXECUTION_NOT_FOUND' });
  await assert.rejects(readPragmaMissionSource({ ...args, queryMission: async () => ({
    executor: { kind: 'flow', id: 'flow-definition' }, execution: { id: 'another' } }),
    openExecutionView: () => assert.fail('Cannot open a mismatched native Flow execution') }),
  { code: 'RUN_RUNTIME_MISMATCH' });
});

test('Flow root failures retain their original reason without requiring an agent identity or exposing stacks', async () => {
  const fixture = flowPorts('failed');
  const originalView = fixture.openExecutionView;
  for (const error of ['Rework limit reached', { message: 'Rework limit reached', stack: 'private-stack' }]) {
    const read = await readPragmaMissionSource({ ...fixture, runId: 'task', missionId: 'mission',
      openExecutionView: id => ({ ...originalView(id), getTree: async () => ({
        invocation: { invocationId: 'root', contextId: 'context', status: 'failed', error }, children: [],
      }) }) });
    assert.equal(read.invocations[0].error, 'Rework limit reached');
    assert.equal(read.invocations[0].agentId, undefined);
    assert.equal(JSON.stringify(read).includes('private-stack'), false);
  }
});

test('Flow cold response validates original Project pin and pending target without an expert queue', async () => {
  const project = { projectId: 'workmethods', revision: 2, ref: 'flow:1111111111111111' };
  const binding = { executorKind: 'flow', project, permissionMode: 'auto_edit', workspace: { workspace_path: '/exact/task' } };
  const pin = { command: 'flow.run', executor: { source: 'project', ref: { kind: 'flow', id: '1111111111111111' },
    project: { projectId: 'workmethods', revision: 2 } }, workspace: { canonicalPath: '/exact/task' } };
  const snapshot = lease => async () => ({ snapshot: { lease }, events: [{ type: 'yunbao.resources.bound', data: binding }] });
  const args = { missionId: 'mission', executionId: 'mission', interactionId: 'review', expectedWorkspacePath: '/exact/task',
    requireReleasedOwner: true, readMissionSnapshot: snapshot(), findMissionPinnedBinding: () => pin,
    readSession: () => assert.fail('Flow response must not read ExpertSession'),
    listPrompts: () => assert.fail('Flow response must not require a synthetic recovery prompt'),
    openExecutionView: id => { assert.equal(id, 'mission'); return { getState: async () => ({ status: 'waiting' }) }; },
    readPendingInteraction: async () => ({ missionId: 'mission', executionId: 'mission', interactionId: 'review' }) };
  assert.deepEqual(await sourceReaders.readPragmaHumanResponse(args), { binding, pin });
  for (const change of [
    { executionId: 'another' }, { interactionId: 'old-review' }, { expectedWorkspacePath: '/other' },
    { findMissionPinnedBinding: () => ({ ...pin, command: 'team.run' }) },
    { findMissionPinnedBinding: () => ({ ...pin, executor: { ...pin.executor, project: { ...pin.executor.project, revision: 3 } } }) },
    { findMissionPinnedBinding: () => ({ ...pin, executor: { ...pin.executor, source: 'built_in' } }) },
    { readPendingInteraction: async () => undefined },
    { readPendingInteraction: async () => ({ missionId: 'other', executionId: 'mission', interactionId: 'review' }) },
    { openExecutionView: () => ({ getState: async () => ({ status: 'succeeded' }) }) },
    { readMissionSnapshot: snapshot({ expiresAt: new Date(Date.now() + 60_000).toISOString() }) },
  ]) await assert.rejects(sourceReaders.readPragmaHumanResponse({ ...args, ...change }), { code: 'PRAGMA_RESPONSE_TARGET_CHANGED' });
  await assert.rejects(readPragmaContinuation(args), error => error.code === 'PRAGMA_CONTINUE_TARGET_CHANGED' && /Flow/.test(error.message));
});

test('reads exact original Execution/Invocation/Context and workspace, not actor names', async () => {
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...ports() });
  assert.equal(read.workspacePath, '/exact/task');
  assert.equal(read.execution.executionId, 'execution');
  assert.equal(read.histories[0].contextId, 'context');
  assert.equal(read.pendingInteraction.interactionId, 'approval');
});

test('retains scoped Core cancellation facts even after the Mission event tail has been pruned', async () => {
  const fixture = ports({ status: 'succeeded' });
  const root = { invocationId: 'root', contextId: 'root-context', messages: [
    { sequence: 1, runId: 'old-root', message: { role: 'assistant', timestamp: 1000, content: [] } },
    { sequence: 3, runId: 'new-root', message: { role: 'assistant', timestamp: 3000, content: [] } },
  ] };
  const member = { invocationId: 'member', contextId: 'member-context', messages: [
    { sequence: 2, runId: 'old-member', message: { role: 'assistant', timestamp: 2000, content: [] } },
  ] };
  const original = fixture.openExecutionView;
  fixture.openExecutionView = id => ({ ...original(id), getInvocation: async invocationId => ({ invocationId }),
    getMessageHistory: async ({ scope }) => scope.kind === 'all' ? [root, member] : [member],
    listEvents: async ({ scope, after }) => {
      assert.ok(scope.kind === 'all' || (scope.kind === 'invocation' && scope.invocationId === 'member'));
      return after ? { items: [{ type: 'runtime.event', invocationId: scope.kind === 'all' ? 'root' : 'member', data: { type: 'run.cancelled',
        runId: scope.kind === 'all' ? 'old-root' : 'old-member' } },
      { type: 'runtime.event', invocationId: 'member', data: { type: 'run.cancelled', runId: 'new-root' } }] }
        : { items: [{ type: 'runtime.event', data: { type: 'run.completed', runId: 'new-member' } }], nextCursor: 'next' };
    } });
  const readMissionSnapshot = async () => ({ events: [
    { type: 'runtime.event', data: { type: 'run.completed', runId: 'new-root' } },
  ] });
  const args = { ...fixture, readMissionSnapshot, runId: 'task', missionId: 'mission' };
  assert.deepEqual((await readPragmaMissionSource(args)).cancelledRunIds, ['old-root']);
  assert.deepEqual((await readPragmaMissionSource({ ...args, scope: { kind: 'invocation', invocationId: 'member' },
    executionId: 'execution' })).cancelledRunIds, ['old-member']);
});

test('projects accepted permission and only changed-file facts from member tools, never private content or claimed outputs', async () => {
  const fixture = ports({ status: 'succeeded' });
  const root = { invocationId: 'root', contextId: 'context', messages: [] };
  const member = { invocationId: 'member', contextId: 'member-context', messages: [
    { sequence: 2, runId: 'member-run', message: { role: 'assistant', content: 'private member thought: wrote fake.md', timestamp: 2000 } },
    { sequence: 3, runId: 'member-run', message: { role: 'toolResult', timestamp: 3000, isError: true,
      content: [{ type: 'text', text: 'private failure details' }], details: { filesChanged: ['actual.md'] } } },
  ] };
  const originalView = fixture.openExecutionView;
  fixture.openExecutionView = id => ({ ...originalView(id), getInvocation: async invocationId => ({ invocationId }),
    getMessageHistory: async ({ scope }) => scope.kind === 'all' ? [root, member] : scope.kind === 'root' ? [root] : [member] });
  const readMissionSnapshot = async () => ({ events: [{ type: 'yunbao.resources.bound', data: { permissionMode: 'auto_edit', commandExecution: 'confirm_each_call',
    coordinator: { modelSelection: { model: { providerId: 'accepted-connection', modelId: 'api-model' } } } } }] });
  const read = await readPragmaMissionSource({ ...fixture, readMissionSnapshot, runId: 'task', missionId: 'mission' });
  assert.equal(read.permissionMode, 'auto_edit');
  assert.equal(read.recordModelId, 'accepted-connection');
  assert.equal(read.commandExecution, 'confirm_each_call');
  assert.deepEqual(read.histories, [root]);
  assert.deepEqual(read.fileChanges, [{ invocationId: 'member', contextId: 'member-context', sequence: 3,
    runId: 'member-run', timestamp: 3000, paths: ['actual.md'] }]);
  assert.ok(!JSON.stringify(read).includes('private'));
  const memberRead = await readPragmaMissionSource({ ...fixture, readMissionSnapshot, runId: 'task', missionId: 'mission',
    scope: { kind: 'invocation', invocationId: 'member' }, executionId: 'execution' });
  assert.equal(memberRead.permissionMode, undefined);
  assert.equal(memberRead.recordModelId, undefined);
  assert.equal(memberRead.commandExecution, undefined);
  assert.deepEqual(memberRead.fileChanges, read.fileChanges);
  assert.equal((await readPragmaMissionSource({ ...fixture, runId: 'task', missionId: 'mission' })).permissionMode, undefined);
  const oldTask = await readPragmaMissionSource({ ...fixture, runId: 'task', missionId: 'mission',
    readMissionSnapshot: async () => ({ events: [{ type: 'yunbao.resources.bound', data: { permissionMode: 'auto_edit' } }] }) });
  assert.equal(oldTask.commandExecution, 'disabled');
  assert.equal(oldTask.recordModelId, undefined);
});

test('command file observations stay distinct from tool writes, including old command receipts', async () => {
  const fixture = ports({ status: 'succeeded' });
  const history = { invocationId: 'root', contextId: 'context', messages: [
    { sequence: 1, message: { role: 'toolResult', toolName: 'apply_patch', timestamp: 1000,
      details: { filesChanged: ['explicit.md'] } } },
    { sequence: 2, message: { role: 'toolResult', toolName: 'run_command', timestamp: 2000,
      details: { workspaceChanges: ['external.txt', 'own.txt'] } } },
    { sequence: 3, message: { role: 'toolResult', toolName: 'run_command', timestamp: 3000,
      details: { filesChanged: ['legacy.txt'] } } },
  ] };
  const original = fixture.openExecutionView;
  fixture.openExecutionView = id => ({ ...original(id), getMessageHistory: async () => [history] });
  const read = await readPragmaMissionSource({ ...fixture, runId: 'task', missionId: 'mission' });
  assert.deepEqual(read.fileChanges.map(({ paths, provenance }) => ({ paths, provenance })), [
    { paths: ['explicit.md'], provenance: undefined },
    { paths: ['external.txt', 'own.txt'], provenance: 'workspace-observation' },
    { paths: ['legacy.txt'], provenance: 'workspace-observation' },
  ]);
  assert.equal(history.messages[2].message.details.workspaceChanges, undefined, 'Read projection must not rewrite old history');
});

test('member cards read invocation facts and original bound roles, not current expert settings', async () => {
  const fixture = ports({ status: 'running' });
  const originalView = fixture.openExecutionView;
  const time = '2026-10-08T01:00:00Z';
  const member = { invocationId: 'member', parentInvocationId: 'root', agentId: 'agent', executorId: 'expert-1',
    contextId: 'member-context', status: 'interrupted', input: '核对接口', output: '已读接口', createdAt: time, updatedAt: time };
  fixture.openExecutionView = id => ({ ...originalView(id), getTree: async () => ({
    invocation: { invocationId: 'root', contextId: 'context', status: 'running' }, children: [{ invocation: member, children: [] }],
  }) });
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture,
    readMissionSnapshot: async () => ({ events: [{ type: 'yunbao.resources.bound', data: {
      members: [{ role: { id: 'expert-1', name: '原研发专家' }, modelSelection: { model: { modelId: 'original-model' } } }],
    } }] }) });
  assert.deepEqual(read.invocations[1], { invocationId: 'member', parentInvocationId: 'root', agentId: 'agent', executorId: 'expert-1',
    contextId: 'member-context', status: 'interrupted', prompt: '核对接口', terminalText: '已读接口',
    name: '原研发专家', model: 'original-model', createdAt: time, updatedAt: time });
  const flow = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture,
    readMissionSnapshot: async () => ({ events: [{ type: 'yunbao.resources.bound', data: {
      executorKind: 'flow', members: [{ role: { id: 'expert-1', name: '原研发专家' },
        modelSelection: { model: { modelId: 'original-default-not-node-model' } } }],
    } }] }) });
  assert.equal(flow.invocations[1].name, '原研发专家');
  assert.equal(flow.invocations[1].model, undefined, 'A default model cannot prove the actual Flow node model');
});

test('reads a pending human decision while Core keeps its enclosing Execution running', async () => {
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...ports({ status: 'running' }) });
  assert.equal(read.execution.status, 'running');
  assert.equal(read.pendingInteraction.interactionId, 'approval');
});

test('projects native inline member results without reading references or coercing non-text outputs', async () => {
  for (const [output, expected] of [[{ type: 'inline', value: '原生结果' }, '原生结果'], ['旧字符串结果', '旧字符串结果'],
    [{ type: 'inline', value: { private: 'not text' } }, undefined], [{ type: 'context', path: 'private.txt' }, undefined]]) {
    const fixture = ports({ status: 'succeeded' });
    const original = fixture.openExecutionView;
    const member = { invocationId: 'member', contextId: 'member-context', parentInvocationId: 'root', agentId: 'agent',
      executorId: 'expert', status: 'succeeded', input: '核对材料', output };
    fixture.openExecutionView = id => ({ ...original(id), getInvocation: async () => member,
      getTree: async () => ({ invocation: { invocationId: 'root', contextId: 'context', status: 'succeeded' },
        children: [{ invocation: member, children: [] }] }) });
    const args = { ...fixture, runId: 'task', missionId: 'mission' };
    assert.equal((await readPragmaMissionSource(args)).invocations[1].terminalText, expected);
    assert.equal((await readPragmaMissionSource({ ...args, executionId: 'execution',
      scope: { kind: 'invocation', invocationId: 'member' } })).invocations[0].terminalText, expected);
  }
});

test('identical questions and receipts retain exact original member origins across Core event pages', async () => {
  const fixture = ports({ status: 'running' });
  const original = fixture.openExecutionView;
  const members = ['a', 'b'].map(id => ({ invocationId: `member-${id}`, contextId: `context-${id}`,
    parentInvocationId: 'root', agentId: 'agent', executorId: 'same-expert', status: 'waiting', input: `核对材料 ${id}` }));
  const question = id => ({ missionId: 'mission', executionId: 'execution', interactionId: `question-${id}`,
    interaction: { kind: 'question', prompt: '是否继续？' } });
  fixture.openExecutionView = id => ({ ...original(id), getTree: async () => ({
    invocation: { invocationId: 'root', contextId: 'context', status: 'running' },
    children: members.map(invocation => ({ invocation, children: [] })),
  }), listEvents: async ({ scope, after }) => {
    if (scope.kind === 'root') return { items: [] };
    assert.equal(scope.kind, 'all');
    return after ? { items: [{ type: 'human.requested', invocationId: 'member-b',
      data: { interactionId: 'question-b', request: { private: 'not transported' } } }] }
      : { items: [{ type: 'human.requested', invocationId: 'member-a',
        data: { interactionId: 'question-a', request: { private: 'not transported' } } }], nextCursor: 'next' };
  } });
  const read = await readPragmaMissionSource({ ...fixture, runId: 'task', missionId: 'mission',
    readPendingInteraction: async () => question('b'),
    readMissionSnapshot: async () => ({ events: [
      { type: 'yunbao.resources.bound', data: { members: [{ role: { id: 'same-expert', name: '原研发专家' },
        modelSelection: { model: { modelId: 'original-model' } } }] } },
      { type: 'human.interaction.requested', data: question('a') },
      { type: 'human.interaction.resolved', data: { ...question('a'), interaction: { notes: '先停下' } },
        sequence: 5, occurredAt: '2026-10-10T01:00:00Z' },
    ] }) });
  assert.deepEqual(read.pendingInteraction.origin, { invocationId: 'member-b', name: '原研发专家', task: '核对材料 b' });
  assert.deepEqual(read.interactionReceipts[0].request.origin, { invocationId: 'member-a', name: '原研发专家', task: '核对材料 a' });
  assert.equal(read.pendingInteraction.interaction.prompt, '是否继续？');
  assert.ok(!JSON.stringify(read).includes('not transported'));
});

test('coordinator questions use the accepted coordinator role, not a current role or raw call ID', async () => {
  const fixture = ports({ status: 'running' });
  const original = fixture.openExecutionView;
  fixture.openExecutionView = id => ({ ...original(id), listEvents: async () => ({ items: [
    { type: 'human.requested', invocationId: 'root', data: { interactionId: 'approval' } },
  ] }) });
  const read = await readPragmaMissionSource({ ...fixture, runId: 'task', missionId: 'mission',
    readMissionSnapshot: async () => ({ events: [{ type: 'yunbao.resources.bound', data: {
      coordinator: { role: { id: 'expert', name: '原协调专家' } }, members: [],
    } }] }) });
  assert.deepEqual(read.pendingInteraction.origin, { invocationId: 'root', name: '原协调专家' });
});

test('new pending requests read their exact caller after control, not an older tree or journal', async () => {
  for (const native of [true, false]) {
    const fixture = ports({ status: 'running' });
    const original = fixture.openExecutionView;
    const query = fixture.queryMission;
    let requested = false;
    const question = { missionId: 'mission', executionId: 'execution', interactionId: 'new-question',
      interaction: { kind: 'question', prompt: '是否继续？' } };
    const member = { invocationId: 'new-member', contextId: 'member-context', parentInvocationId: 'root',
      executorId: 'expert', status: 'waiting', input: '刚收到的成员任务' };
    const readPending = async () => { requested = true; return question; };
    fixture.queryMission = async input => input.view === 'result' ? { interaction: await readPending() } : query(input);
    fixture.openExecutionView = id => ({ ...original(id),
      getTree: async () => ({ invocation: { invocationId: 'root', status: 'running' },
        children: requested ? [{ invocation: member, children: [] }] : [] }),
      listEvents: async () => ({ items: requested ? [{ type: 'human.requested', invocationId: member.invocationId,
        data: { interactionId: question.interactionId } }] : [] }),
    });
    const read = await readPragmaMissionSource({ ...fixture, runId: 'task', missionId: 'mission',
      ...(native ? { readPendingInteraction: readPending } : {}) });
    assert.deepEqual(read.pendingInteraction.origin, { invocationId: member.invocationId,
      name: undefined, task: member.input });
    assert.equal(read.invocations[1].invocationId, member.invocationId);
  }
});

test('native pending-interaction read supersedes stale Mission projection after a member stop', async () => {
  const fixture = ports({ status: 'running' });
  let pendingReads = 0;
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture,
    readPendingInteraction: async executionId => { assert.equal(executionId, 'execution'); pendingReads++; return undefined; } });
  assert.equal(read.pendingInteraction, null);
  assert.equal(pendingReads, 1);
  assert.deepEqual(read.histories[0].messages[0].message.content, 'request');
  const failed = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture,
    readPendingInteraction: async () => { throw new Error('Original invocation cannot be read'); } });
  assert.equal(failed.pendingInteraction, null);
  assert.equal(failed.histories.length, 1);
  assert.ok(failed.issues.some(issue => issue.code === 'PRAGMA_CONTROL_READ_FAILED'));
});

test('only the active root reader exposes the original strict steer target', async () => {
  const fixture = ports({ status: 'running' });
  const query = fixture.queryMission;
  fixture.queryMission = input => input.view === 'result' ? {} : query(input);
  let resolves = 0;
  const resolveSteerTarget = async input => {
    resolves++;
    assert.deepEqual(input, { missionId: 'mission', expectedExecutionId: 'execution' });
    return { executionId: 'execution', turnId: 'native-turn' };
  };
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture, resolveSteerTarget });
  assert.deepEqual(read.steerTarget, { executionId: 'execution', turnId: 'native-turn' });
  for (const variant of [{ ...ports() }, { ...ports({ status: 'succeeded' }) },
    { ...fixture, scope: { kind: 'invocation', invocationId: 'root' }, executionId: 'execution' }]) {
    const unavailable = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...variant, resolveSteerTarget });
    assert.equal(unavailable.steerTarget, undefined);
  }
  assert.equal(resolves, 1);
  const cold = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture });
  assert.equal(cold.steerTarget, undefined);
});

test('failed strict target reads preserve conversation but cannot lend another turn control', async () => {
  const fixture = ports({ status: 'running' });
  const query = fixture.queryMission;
  fixture.queryMission = input => input.view === 'result' ? {} : query(input);
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture,
    resolveSteerTarget: async () => { throw new Error('Original target unavailable'); } });
  assert.equal(read.steerTarget, undefined);
  assert.equal(read.histories.length, 1);
  assert.ok(read.issues.some(issue => issue.code === 'PRAGMA_STEER_READ_FAILED'));
});

test('native authoring approvals and original receipts read their exact prepared change, keeping failures visible', async () => {
  const request = { missionId: 'mission', executionId: 'execution', interactionId: 'save', interaction: {
    kind: 'approval', title: 'Tool approval', approveOption: 'approve',
    data: { toolName: 'commit_dsl_changes', input: { changeSetId: 'prepared' } },
  } };
  const bound = { type: 'yunbao.resources.bound', data: { builtin: 'authoring' } };
  const calls = [];
  const review = { changeSetId: 'prepared', projectRevision: 0, changes: [] };
  const args = { ...ports({ status: 'running' }), runId: 'task', missionId: 'mission',
    readMissionSnapshot: async () => ({ events: [bound] }), readPendingInteraction: async () => request,
    readAuthoringReview: async target => { calls.push(target); return review; } };
  const read = await readPragmaMissionSource(args);
  assert.deepEqual(calls, [{ missionId: 'mission', changeSetId: 'prepared' }]);
  assert.deepEqual(read.pendingInteraction.authoringReview, { status: 'ready', ...review });
  assert.deepEqual(read.pendingInteraction.interaction, request.interaction, 'native decision data is unchanged');
  const product = await readPragmaTaskSource({ ...args, getRunRecord: async () => ({ run_id: 'task',
    runtime_ref: { runtime: 'pragma', missionId: 'mission', workspacePath: '/exact/task' } }) });
  assert.deepEqual(product.pendingInteraction.authoringReview, read.pendingInteraction.authoringReview);
  const cold = await readPragmaMissionSource({ ...args, ...ports({ status: 'succeeded' }),
    readMissionSnapshot: async () => ({ events: [bound,
      { type: 'human.interaction.requested', data: request },
      { type: 'human.interaction.resolved', data: { ...request, interaction: { approved: false, decision: 'reject' } },
        sequence: 5, occurredAt: '2026-10-11T01:00:00Z' }] }) });
  assert.deepEqual(cold.interactionReceipts[0].request.authoringReview, read.pendingInteraction.authoringReview);
  assert.equal(cold.interactionReceipts[0].response.approved, false);
  const failed = await readPragmaMissionSource({ ...args,
    readAuthoringReview: async () => { throw new Error('Prepared candidate is unavailable'); } });
  assert.equal(failed.pendingInteraction.interactionId, 'save');
  assert.deepEqual(failed.pendingInteraction.authoringReview, { status: 'unavailable', message: 'Prepared candidate is unavailable' });
  calls.length = 0;
  await readPragmaMissionSource({ ...args, readMissionSnapshot: async () => ({ events: [] }) });
  await readPragmaMissionSource({ ...args, readPendingInteraction: async () => ({ ...request,
    interaction: { ...request.interaction, data: { toolName: 'apply_patch' } } }) });
  assert.deepEqual(calls, [], 'ordinary tasks and other tools never read authoring candidates');
});

test('keeps native resolved interaction evidence separate from pending control and ignores orphan/other-execution receipts', async () => {
  const request = { missionId: 'mission', executionId: 'execution', interactionId: 'question', interaction: { kind: 'question', title: '核对' } };
  const response = { ...request, interaction: { notes: '原确认' } };
  const events = [
    { type: 'human.interaction.resolved', data: { ...response, interactionId: 'orphan' }, sequence: 2, occurredAt: '2026-10-08T01:00:00Z' },
    { type: 'human.interaction.requested', data: request },
    { type: 'human.interaction.resolved', data: { ...response, executionId: 'other' }, sequence: 4, occurredAt: '2026-10-08T01:00:01Z' },
    { type: 'human.interaction.resolved', data: response, sequence: 5, occurredAt: '2026-10-08T01:00:02Z' },
  ];
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...ports({ status: 'succeeded' }),
    readMissionSnapshot: async () => ({ events }) });
  assert.deepEqual(read.interactionReceipts, [{ request, response: response.interaction, sequence: 5, time: '2026-10-08T01:00:02Z' }]);
  assert.equal(read.pendingInteraction, null);
});

test('a queued new prompt does not borrow the preceding Execution or invoke a Runtime', async () => {
  const fixture = ports({ queued: true });
  fixture.openExecutionView = () => assert.fail('No execution is bound to this new prompt yet.');
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture });
  assert.equal(read.execution, null);
  assert.deepEqual(read.histories, []);
  assert.deepEqual(fixture.reads.map(input => input.view), ['summary']);
});

test('Core terminal status wins over stale Mission waiting state', async () => {
  const fixture = ports({ status: 'interrupted' });
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture });
  assert.equal(read.execution.status, 'interrupted');
  assert.equal(read.pendingInteraction, null);
  assert.deepEqual(fixture.reads.map(input => input.view), ['summary']);
});

test('control read failure preserves messages and reports degradation', async () => {
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...ports({ controlError: true }) });
  assert.equal(read.histories[0].messages.length, 1);
  assert.equal(read.pendingInteraction, null);
  assert.deepEqual(read.issues, [{ code: 'PRAGMA_CONTROL_READ_FAILED', message: 'Original Host control denied' }]);
});

test('member read targets an exact Invocation and cannot substitute a different member', async () => {
  await assert.rejects(readPragmaMissionSource({ runId: 'task', missionId: 'mission',
    scope: { kind: 'invocation', invocationId: 'absent' }, executionId: 'execution', ...ports() }), {
    code: 'INVOCATION_NOT_FOUND', status: 404,
  });
});

test('does not silently expand a product read to all member Contexts', async () => {
  const fixture = ports();
  await assert.rejects(readPragmaMissionSource({ runId: 'task', missionId: 'mission',
    scope: { kind: 'all' }, ...fixture }), /Unsupported Pragma read scope/);
  assert.deepEqual(fixture.reads, []);
});

test('uses the original Host redactor before any transport output, including queued tasks', async () => {
  for (const queued of [false, true]) {
    let called = false;
    const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...ports({ queued }),
      redact: value => { called = true; return { ...value, workspacePath: 'redacted' }; } });
    assert.ok(called);
    assert.equal(read.workspacePath, 'redacted');
  }
});

test('product task read resolves the durable Mission reference, not a caller supplied native ID', async () => {
  const fixture = ports();
  const read = await readPragmaTaskSource({ runId: 'task', missionId: 'wrong-mission', ...fixture,
    getRunRecord: async runId => ({ run_id: runId, runtime_ref: {
      runtime: 'pragma', missionId: 'mission', workspacePath: '/exact/task',
    } }),
  });
  assert.equal(read.missionId, 'mission');
  assert.ok(fixture.reads.every(input => input.missionId === 'mission'));
});

test('a native task with a mismatched saved workspace never reads Execution messages', async () => {
  const fixture = ports();
  fixture.openExecutionView = () => assert.fail('Do not open a Mission in the wrong workspace.');
  await assert.rejects(readPragmaTaskSource({ runId: 'task', ...fixture,
    getRunRecord: async () => ({ run_id: 'task', runtime_ref: {
      runtime: 'pragma', missionId: 'mission', workspacePath: '/different/task',
    } }),
  }), { code: 'RUN_RUNTIME_MISMATCH', status: 409 });
});

test('missing, legacy and unsupported product sources cannot accidentally query a native Mission', async () => {
  for (const record of [null, { run_id: 'task' }, { run_id: 'other', runtime_ref: {} },
    { run_id: 'task', runtime_ref: { runtime: 'other' } }]) {
    const fixture = ports();
    await assert.rejects(readPragmaTaskSource({ runId: 'task', ...fixture, getRunRecord: async () => record }));
    assert.deepEqual(fixture.reads, []);
  }
});

test('reads the accepted human prompt from the original Mission, not Core injected user messages', async () => {
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...ports(),
    readMissionSnapshot: async () => ({ events: [{ type: 'yunbao.resources.bound', occurredAt: '2026-10-03T01:00:00Z',
      data: { acceptedUser: { messageId: 'accepted', text: 'Human request' } } }] }),
  });
  assert.deepEqual(read.acceptedUser, { messageId: 'accepted', text: 'Human request', time: '2026-10-03T01:00:00Z' });
  const member = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', scope: { kind: 'invocation', invocationId: 'root' },
    executionId: 'execution', ...ports(), readMissionSnapshot: () => assert.fail('A member process is not the human conversation') });
  assert.equal(member.acceptedUser, null);
});

test('old or pruned acceptance records explicitly report the missing original prompt instead of inventing it', async () => {
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...ports(),
    readMissionSnapshot: async () => ({ events: [] }),
  });
  assert.equal(read.acceptedUser, null);
  assert.ok(read.issues.some(issue => issue.code === 'PRAGMA_ACCEPTED_USER_MISSING'));
});

test('accepted task material references use the original prompt schema and survive the user read', async () => {
  const attachments = [{ id: '2fb8e039-e1f4-4e1a-85a1-9e34e474d407', kind: 'file', name: 'evidence.md', path: '/exact/task/evidence.md' }];
  let parsed = 0;
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...ports(),
    readMissionSnapshot: async () => ({ events: [{ type: 'yunbao.resources.bound', occurredAt: '2026-10-07T01:00:00Z',
      data: { acceptedUser: { messageId: 'accepted', text: 'Human request', attachments } } }] }),
    parsePromptInput: input => { parsed++; assert.deepEqual(input, { text: 'Human request', attachments }); return input; },
  });
  assert.equal(parsed, 1);
  assert.deepEqual(read.acceptedUser.attachments, attachments);
  assert.equal(read.acceptedUser.text, 'Human request');
});

test('bad declared material references are not dropped or replaced with model input', async () => {
  await assert.rejects(readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...ports(),
    readMissionSnapshot: async () => ({ events: [{ type: 'yunbao.resources.bound', occurredAt: '2026-10-07T01:00:00Z',
      data: { acceptedUser: { messageId: 'accepted', text: 'Human request', attachments: [{}] } } }] }),
    parsePromptInput: () => { throw new Error('Original prompt schema rejected material'); },
  }), /Original prompt schema rejected material/);
});

test('malformed accepted product messages fail explicitly rather than rendering or guessing model input', async () => {
  for (const user of [null, {}, { messageId: 'accepted', text: '' }, { messageId: 12, text: 'request' }]) {
    await assert.rejects(readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...ports(),
      readMissionSnapshot: async () => ({ events: [{ type: 'yunbao.resources.bound', occurredAt: '2026-10-03T01:00:00Z',
        data: { acceptedUser: user } }] }),
    }), { code: 'PRAGMA_ACCEPTED_USER_INVALID', status: 502 });
  }
});

test('accepted-only reads retain the original user and still pass through the original redaction port', async () => {
  const fixture = ports({ queued: true });
  fixture.openExecutionView = () => assert.fail('Accepted is not an executed task.');
  let redactions = 0;
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture,
    readMissionSnapshot: async () => ({ events: [{ type: 'yunbao.resources.bound', occurredAt: '2026-10-03T01:00:00Z',
      data: { acceptedUser: { messageId: 'accepted', text: 'Sensitive human request' } } }] }),
    redact: result => { redactions++; return { ...result, acceptedUser: { ...result.acceptedUser, text: '[redacted]' } }; },
  });
  assert.equal(read.execution, null);
  assert.equal(read.acceptedUser.text, '[redacted]');
  assert.equal(redactions, 1);
});

function historyPorts() {
  const fixture = ports({ status: 'succeeded' });
  const opened = [];
  const users = ['old', 'middle', 'execution'].map((executionId, index) => ({
    requestId: `request-${index}`, executionId, purpose: 'user', mode: 'enqueue', content: `Human ${index}`,
    createdAt: `2026-10-07T01:00:0${index}Z`, status: 'succeeded',
  }));
  return { ...fixture, opened,
    readSession: async () => ({ executionIds: ['old', 'middle', 'execution'] }),
    listPrompts: async () => users,
    openExecutionView: id => {
      opened.push(id);
      return { getState: async () => ({ executionId: id, rootInvocationId: `${id}-root`, status: 'succeeded', lastAppliedSequence: 2 }),
        listEvents: async () => ({ items: [] }),
        getTree: async () => ({ invocation: { invocationId: `${id}-root`, contextId: `${id}-context`, status: 'succeeded' }, children: [] }),
        getMessageHistory: async ({ scope }) => {
          assert.deepEqual(scope, { kind: 'all' }); // Member bodies are filtered before transport; only actual file facts join root.
          return [{ invocationId: `${id}-root`, contextId: `${id}-context`, messages: [
            { sequence: 1, message: { role: 'user', content: 'Injected model context', timestamp: 1 } },
            { sequence: 2, message: { role: 'assistant', content: [], timestamp: 2 } },
          ] }];
        } };
    },
  };
}

test('pages native session execution order and genuine prompt IDs without another history store', async () => {
  const fixture = historyPorts();
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture, pageLimit: 2 });
  assert.deepEqual(read.historyPage.turns.map(turn => turn.execution.executionId), ['middle', 'execution']);
  assert.deepEqual(read.acceptedUsers.map(user => user.messageId), ['request-2']);
  assert.deepEqual(fixture.opened, ['execution', 'middle']); // Current is not read twice.
  const before = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...historyPorts(),
    pageLimit: 2, beforeCursor: read.historyPage.nextBeforeCursor });
  assert.deepEqual(before.historyPage.turns.map(turn => turn.execution.executionId), ['old']);
  assert.equal(before.historyPage.nextBeforeCursor, null);
  assert.equal(before.execution.executionId, 'execution'); // Old page is not current task status.
});

test('historical requests with the same local ID cannot replace the current caller or invent a missing origin', async () => {
  const fixture = historyPorts();
  const original = fixture.openExecutionView;
  fixture.openExecutionView = id => ({ ...original(id),
    getState: async () => ({ executionId: id, rootInvocationId: `${id}-root`, status: id === 'execution' ? 'running' : 'succeeded' }),
    listEvents: async () => ({ items: id === 'middle' ? [] : [{ type: 'human.requested',
      invocationId: `${id}-root`, data: { interactionId: 'shared' } }] }),
  });
  const question = executionId => ({ missionId: 'mission', executionId, interactionId: 'shared',
    interaction: { kind: 'question', prompt: '是否继续？' } });
  const read = await readPragmaMissionSource({ ...fixture, runId: 'task', missionId: 'mission',
    readPendingInteraction: async () => question('execution'),
    readMissionSnapshot: async () => ({ events: ['old', 'middle'].flatMap(id => [
      { type: 'human.interaction.requested', data: question(id) },
      { type: 'human.interaction.resolved', data: { ...question(id), interaction: { notes: `回答 ${id}` } },
        sequence: 10, occurredAt: '2026-10-10T01:00:00Z' },
    ]) }) });
  assert.equal(read.pendingInteraction.origin.invocationId, 'execution-root');
  assert.equal(read.pendingInteraction.origin.name, undefined);
  assert.equal(read.historyPage.turns[0].interactionReceipts[0].request.origin.invocationId, 'old-root');
  assert.equal(read.historyPage.turns[1].interactionReceipts[0].request.origin, undefined);
});

test('retains each historical execution cancellation facts without borrowing the current run', async () => {
  const fixture = historyPorts();
  const original = fixture.openExecutionView;
  fixture.openExecutionView = id => {
    const view = original(id);
    return { ...view,
      listEvents: async () => ({ items: id === 'middle' ? [] : [{
        type: 'runtime.event', invocationId: `${id}-root`, data: { type: 'run.cancelled', runId: `${id}-run` },
      }] }),
      getMessageHistory: async options => (await view.getMessageHistory(options)).map(history => ({
      ...history, messages: history.messages.map(record => ({ ...record, runId: `${id}-run` })),
    })) };
  };
  fixture.readMissionSnapshot = async () => ({ events: [] });
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture });
  assert.deepEqual(read.cancelledRunIds, ['execution-run']);
  assert.deepEqual(read.historyPage.turns.map(turn => turn.cancelledRunIds), [['old-run'], [], ['execution-run']]);
});

test('steer shares its native execution; recovery and unconfirmed delivery are not projected as consumed User', async () => {
  const fixture = historyPorts();
  const attachments = [{ id: 'bf7bbf70-6406-4516-b50f-9582fa3d8abe', kind: 'file', name: 'original.log', path: 'original.log' }];
  const view = fixture.openExecutionView;
  fixture.parsePromptInput = input => input;
  fixture.openExecutionView = id => ({ ...view(id), getState: async () => ({
    ...await view(id).getState(), input: { text: 'Original text', attachments },
  }) });
  const users = await fixture.listPrompts();
  fixture.listPrompts = async () => [...users,
    { ...users[2], requestId: 'steer', mode: 'steer', content: 'Human followup', deliveryAttempt: { state: 'confirmed', targetExecutionId: 'execution' } },
    { ...users[2], requestId: 'recover', purpose: 'human_checkpoint_recovery', content: 'Internal recovery' },
    { ...users[2], requestId: 'uncertain', mode: 'steer', content: 'Unknown delivery', deliveryAttempt: { state: 'uncertain' } },
  ];
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture });
  assert.deepEqual(read.acceptedUsers.map(user => user.messageId), ['request-2', 'steer']);
  assert.deepEqual(read.acceptedUsers[0].attachments, attachments);
  assert.equal(read.acceptedUsers[1].attachments, undefined);
  assert.equal(read.acceptedUsers[1].steerTurnId, 'execution');
  assert.equal(read.acceptedUsers[1].steerExecutionNumber, 3);
  assert.equal(read.historyPage.turns.filter(turn => turn.execution.executionId === 'execution').length, 1);
  assert.ok(read.issues.some(issue => issue.code === 'PRAGMA_USER_DELIVERY_UNCONFIRMED'));
});

test('history cursor is not a Mission watch cursor and cannot cross task identities or expand a member view', async () => {
  for (const beforeCursor of ['watch-cursor', JSON.stringify(['another-mission', 'middle']), JSON.stringify(['mission', 'absent'])]) {
    await assert.rejects(readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...historyPorts(), beforeCursor }),
      { code: 'PRAGMA_HISTORY_CURSOR_INVALID', status: 400 });
  }
  await assert.rejects(readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...historyPorts(), pageLimit: 21 }),
    { code: 'PRAGMA_HISTORY_LIMIT_INVALID', status: 400 });
  await assert.rejects(readPragmaMissionSource({ runId: 'task', missionId: 'mission', scope: { kind: 'invocation', invocationId: 'root' },
    executionId: 'execution', ...historyPorts(), beforeCursor: JSON.stringify(['mission', 'middle']) }),
    { code: 'PRAGMA_HISTORY_SCOPE_INVALID', status: 400 });
});

test('checkpointed genuine enqueue remains a human request by its original event, not its mutable recovery purpose', async () => {
  const fixture = historyPorts();
  fixture.parsePromptInput = input => input;
  const attachments = [{ id: 'bf7bbf70-6406-4516-b50f-9582fa3d8abe', kind: 'file', name: 'training.log', path: '/workspace/training.log' }];
  const view = fixture.openExecutionView;
  fixture.openExecutionView = id => ({ ...view(id), getState: async () => ({
    ...await view(id).getState(), input: { text: 'Original text', attachments },
  }) });
  const prompts = await fixture.listPrompts();
  fixture.listPrompts = async () => [...prompts.map(prompt => ({ ...prompt, purpose: 'human_checkpoint_recovery' })),
    { ...prompts[2], requestId: 'synthetic-recovery', purpose: 'human_checkpoint_recovery' }];
  fixture.listSessionEvents = async () => prompts.map(prompt => ({ type: 'prompt.enqueued', occurredAt: prompt.createdAt,
    data: { requestId: prompt.requestId, executionId: prompt.executionId, content: prompt.content } }));
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture });
  assert.deepEqual(read.acceptedUsers.map(user => user.messageId), ['request-2']);
  assert.deepEqual(read.acceptedUsers[0].attachments, attachments);
  assert.deepEqual(read.historyPage.turns[1].acceptedUsers[0].attachments, attachments);
  assert.deepEqual(read.historyPage.turns.map(turn => turn.acceptedUsers[0].messageId), ['request-0', 'request-1', 'request-2']);
});

test('native send follows original Session execution ownership instead of a preceding Mission result', async () => {
  const fixture = historyPorts();
  const query = fixture.queryMission;
  fixture.queryMission = async input => input.view === 'summary'
    ? { ...(await query(input)), execution: { id: 'old' } } : query(input);
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture });
  assert.equal(read.execution.executionId, 'execution');
  assert.deepEqual(read.acceptedUsers.map(user => user.messageId), ['request-2']);
  assert.deepEqual(fixture.opened, ['execution', 'old', 'middle']);
});

function memberPorts({ queued = false } = {}) {
  const fixture = ports({ status: 'running', queued });
  const opened = [];
  const invocations = ['old', 'execution'].map(executionId => ({
    invocationId: `${executionId}-member`, parentInvocationId: `${executionId}-root`, agentId: 'agent',
    executorId: 'same-expert', contextId: `${executionId}-context`, status: 'running',
    input: `${executionId} member request`, output: `${executionId} member result`,
    createdAt: '2026-10-08T01:00:00Z', updatedAt: '2026-10-08T01:00:01Z',
  }));
  return { ...fixture, opened,
    readSession: async () => ({ executionIds: ['old', 'execution'], activeExecutionId: 'execution' }),
    openExecutionView: executionId => {
      opened.push(executionId);
      const member = invocations.find(item => item.invocationId === `${executionId}-member`);
      return {
        getState: async () => ({ executionId, rootInvocationId: `${executionId}-root`, status: 'running',
          lastAppliedSequence: 4, output: { type: 'inline', value: 'private root result' } }),
        getInvocation: async invocationId => invocationId === member.invocationId ? member : undefined,
        getTree: async () => ({ invocation: { invocationId: `${executionId}-root`, contextId: 'root-context',
          status: 'running', input: 'private root prompt', output: 'private root output' },
          children: [{ invocation: member, children: [] }, { invocation: { ...member,
            invocationId: `${executionId}-sibling`, input: 'private sibling prompt', output: 'private sibling result' }, children: [] }] }),
        getMessageHistory: async ({ scope }) => [{ invocationId: scope.invocationId, contextId: member.contextId,
          messages: [{ sequence: 3, message: { role: 'assistant', content: member.output, timestamp: 1 } }] }],
        listEvents: async () => ({ items: [] }),
      };
    },
  };
}

test('an old member stays on its exact Execution after the same expert is called again', async () => {
  const fixture = memberPorts();
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture,
    scope: { kind: 'invocation', invocationId: 'old-member' }, executionId: 'old' });
  assert.equal(read.execution.executionId, 'old');
  assert.deepEqual(fixture.opened, ['old']);
  assert.equal(read.histories[0].messages[0].message.content, 'old member result');
  assert.equal(read.historyPage, undefined);
  assert.equal(read.acceptedUser, null);
});

test('an explicit old member remains readable while a newly queued prompt has no summary Execution', async () => {
  const fixture = memberPorts({ queued: true });
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture,
    scope: { kind: 'invocation', invocationId: 'old-member' }, executionId: 'old' });
  assert.equal(read.execution?.executionId, 'old');
  assert.deepEqual(fixture.opened, ['old']);
});

test('member targets require an exact Execution and reject root Execution overrides before reading', async () => {
  const memberScope = { kind: 'invocation', invocationId: 'old-member' };
  for (const target of [
    ...[undefined, null, '', '   ', 12].map(executionId => ({ scope: memberScope, executionId })),
    ...['old', '', null].map(executionId => ({ scope: { kind: 'root' }, executionId })),
    ...[undefined, '', '   ', 12].map(invocationId => ({ scope: { kind: 'invocation', invocationId }, executionId: 'old' })),
  ]) {
    await assert.rejects(readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...memberPorts(), ...target,
      queryMission: () => assert.fail('Invalid targets cannot read a Mission'),
      openExecutionView: () => assert.fail('Invalid targets cannot read an Execution') }),
    { code: 'PRAGMA_MEMBER_TARGET_INVALID', status: 400 });
  }
});

test('member Execution ownership is checked in the original Session before opening any Execution', async () => {
  for (const session of [undefined, { executionIds: ['execution'], activeExecutionId: 'execution' }]) {
    await assert.rejects(readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...memberPorts(),
      scope: { kind: 'invocation', invocationId: 'old-member' }, executionId: 'old',
      readSession: async () => session,
      openExecutionView: () => assert.fail('Unowned member Executions cannot be opened') }),
    { code: 'PRAGMA_MEMBER_EXECUTION_NOT_FOUND', status: 404 });
  }
});

test('member reads return only selected Invocation facts and never root conversation or control', async () => {
  const fixture = memberPorts();
  const originalView = fixture.openExecutionView;
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture,
    scope: { kind: 'invocation', invocationId: 'execution-member' }, executionId: 'execution',
    readMissionSnapshot: () => assert.fail('Member reads cannot read accepted human messages'),
    listPrompts: () => assert.fail('Member reads cannot read root prompt history'),
    readPendingInteraction: () => assert.fail('Member reads cannot read root control'),
    resolveSteerTarget: () => assert.fail('Member reads cannot resolve root control'),
    openExecutionView: id => ({ ...originalView(id), getTree: () => assert.fail('Member reads need only their exact Invocation') }),
  });
  assert.deepEqual(read.invocations.map(item => item.invocationId), ['execution-member']);
  assert.equal(read.invocations[0].prompt, 'execution member request');
  assert.equal(read.invocations[0].terminalText, 'execution member result');
  assert.equal(read.execution.terminalText, undefined);
  assert.equal(read.acceptedUser, null);
  assert.equal(read.acceptedUsers, undefined);
  assert.equal(read.pendingInteraction, null);
  assert.equal(read.steerTarget, undefined);
  assert.deepEqual(read.issues, []);
  assert.deepEqual(fixture.reads.map(input => input.view), ['summary']);
});

test('product member reads forward exact execution identity while the saved task still owns Mission routing', async () => {
  const fixture = memberPorts();
  const read = await readPragmaTaskSource({ runId: 'task', missionId: 'caller-override', ...fixture,
    scope: { kind: 'invocation', invocationId: 'old-member' }, executionId: 'old',
    getRunRecord: async () => ({ run_id: 'task', runtime_ref: {
      runtime: 'pragma', missionId: 'mission', workspacePath: '/exact/task',
    } }) });
  assert.equal(read.missionId, 'mission');
  assert.equal(read.execution.executionId, 'old');
  assert.deepEqual(fixture.opened, ['old']);
});

function pagedMemberPorts() {
  const fixture = ports({ status: 'running' });
  const view = fixture.openExecutionView;
  const records = [
    { sequence: 1, runId: 'native', message: { role: 'assistant', timestamp: 1000, content: [
      { type: 'thinking', thinking: 'old thought' }, { type: 'text', text: 'old text' },
      { type: 'toolCall', id: 'shared', name: 'read', arguments: {} }], stopReason: 'toolUse' } },
    { sequence: 3, runId: 'native', message: { role: 'assistant', timestamp: 2000, content: [
      { type: 'thinking', thinking: 'hidden', redacted: true }, { type: 'text', text: 'middle' }], stopReason: 'toolUse' } },
    { sequence: 4, runId: 'native', message: { role: 'custom', display: false, timestamp: 2500, content: 'PRIVATE' } },
    { sequence: 5, runId: 'native', message: { role: 'toolResult', timestamp: 3000, toolCallId: 'shared', content: 'original result' } },
    { sequence: 6, runId: 'resumed', message: { role: 'toolResult', timestamp: 3100, toolCallId: 'shared', content: 'wrong resumed result' } },
    { sequence: 8, runId: 'native', message: { role: 'assistant', timestamp: 4000, content: [
      { type: 'thinking', thinking: 'last thought' }, { type: 'text', text: 'newest' }], stopReason: 'toolUse' } },
  ];
  return { ...fixture, openExecutionView: id => ({ ...view(id), getMessageHistory: async () => [
    { invocationId: 'root', contextId: 'context', messages: records },
  ] }) };
}

test('member pages retain absolute ordinals, original sequences and full replay anchors without old text bodies', async () => {
  const args = { runId: 'task', missionId: 'mission', executionId: 'execution',
    scope: { kind: 'invocation', invocationId: 'root' }, ...pagedMemberPorts(), pageLimit: 1 };
  const latest = await readPragmaMissionSource(args);
  assert.deepEqual(latest.histories[0].messages.map(record => record.sequence), [8]);
  assert.deepEqual(latest.histories[0].messages[0].textOrdinalStart, { assistant: 2, thinking: 1 });
  assert.equal(latest.memberPage.nextBeforeCursor, JSON.stringify(['mission', 'execution', 'root', 8]));
  assert.equal(latest.memberPage.complete, false);
  assert.deepEqual(latest.memberPage.replayAnchors, [
    { contextId: 'context', runId: 'native', sequence: 1, timestamp: 1000, assistantAfter: 1, thinkingAfter: 1 },
    { contextId: 'context', runId: 'native', sequence: 3, timestamp: 2000, assistantAfter: 2, thinkingAfter: 1 },
    { contextId: 'context', runId: 'native', sequence: 8, timestamp: 4000, assistantAfter: 3, thinkingAfter: 2 },
  ]);
  assert.ok(!JSON.stringify(latest).includes('old text'));
  const middle = await readPragmaMissionSource({ ...args, beforeCursor: latest.memberPage.nextBeforeCursor });
  assert.deepEqual(middle.histories[0].messages.map(record => record.sequence), [3]);
  const oldest = await readPragmaMissionSource({ ...args, beforeCursor: middle.memberPage.nextBeforeCursor });
  assert.deepEqual(oldest.histories[0].messages.map(record => record.sequence), [1, 5]);
  assert.equal(oldest.histories[0].messages[1].message.content, 'original result');
  assert.equal(oldest.memberPage.nextBeforeCursor, null);
  assert.equal(oldest.memberPage.complete, true);
});

test('member page cursors cannot cross exact targets or use an absent, fractional or result-only anchor', async () => {
  for (const cursor of [
    ['other', 'execution', 'root', 8], ['mission', 'other', 'root', 8], ['mission', 'execution', 'other', 8],
    ['mission', 'execution', 'root', 7], ['mission', 'execution', 'root', 1.5], ['mission', 'execution', 'root', 5],
  ]) await assert.rejects(readPragmaMissionSource({ runId: 'task', missionId: 'mission', executionId: 'execution',
    scope: { kind: 'invocation', invocationId: 'root' }, ...pagedMemberPorts(), beforeCursor: JSON.stringify(cursor) }),
  { code: 'PRAGMA_HISTORY_CURSOR_INVALID', status: 400 });
});

test('missing session coverage and an unreadable old execution remain explicit without erasing current messages', async () => {
  const missing = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...historyPorts(), readSession: async () => undefined });
  assert.equal(missing.historyPage, undefined);
  assert.equal(missing.execution.executionId, 'execution');
  assert.ok(missing.issues.some(issue => issue.code === 'PRAGMA_HISTORY_SESSION_MISSING'));
  const fixture = historyPorts();
  const open = fixture.openExecutionView;
  fixture.openExecutionView = id => {
    if (id === 'middle') throw new Error('Execution not found: middle');
    return open(id);
  };
  const read = await readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture });
  assert.equal(read.histories.length, 1);
  assert.equal(read.historyPage.complete, false);
  assert.ok(read.issues.some(issue => issue.code === 'PRAGMA_HISTORY_EXECUTION_MISSING'));
});

test('a corrupt original execution is not disguised as a missing history archive', async () => {
  const fixture = historyPorts();
  const open = fixture.openExecutionView;
  fixture.openExecutionView = id => {
    if (id === 'middle') throw new Error('Original journal is corrupt');
    return open(id);
  };
  await assert.rejects(readPragmaMissionSource({ runId: 'task', missionId: 'mission', ...fixture }),
    /Original journal is corrupt/);
});

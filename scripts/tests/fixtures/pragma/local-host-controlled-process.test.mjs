/** Child-process boundary around original Core / Local Host / PI, fixture Providers only. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { decodePragmaRuntime } from '../../../../apps/desktop/src/services/pragmaRuntimeDecoder.ts';
import { reduceYunbaoRunSnapshot } from '../../../../apps/desktop/src/services/yunbaoRunSnapshotReducer.ts';

const here = dirname(fileURLToPath(import.meta.url));
const worker = join(here, 'local-host-controlled-worker.mjs');
const env = process.env;
assert.ok((env.YUNBAO_PRAGMA_SOURCE || env.YUNBAO_PRAGMA_BUNDLE) && env.YUNBAO_POLICY_PYTHON && env.YUNBAO_POLICY_ROOT);

function child(config) {
  const node = env.YUNBAO_PRAGMA_BUNDLE ? join(env.YUNBAO_PRAGMA_BUNDLE, 'bin/node') : process.execPath;
  const proc = spawn(node, [worker], {
    env: { ...env, HOME: join(config.root, 'empty-home'), PATH: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  const frames = [];
  let stderr = '';
  const exited = new Promise((resolve, reject) => {
    proc.on('error', reject);
    proc.on('exit', (code, signal) => {
      for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error(`Host exited: ${code}/${signal}\n${stderr}`)); }
      pending.clear();
      resolve({ code, signal });
    });
  });
  proc.stderr.on('data', chunk => { stderr += String(chunk); });
  const lines = createInterface({ input: proc.stdout });
  lines.on('line', line => {
    const frame = JSON.parse(line);
    frames.push(frame);
    if (frame.type !== 'reply') return;
    const waiter = pending.get(frame.id);
    if (!waiter) return;
    pending.delete(frame.id);
    clearTimeout(waiter.timer);
    frame.error ? waiter.reject(Object.assign(new Error(frame.error.message), frame.error)) : waiter.resolve(frame.value);
  });
  const request = (method, input = {}) => new Promise((resolve, reject) => {
    const id = randomUUID();
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Controlled Host ${method} reply timed out.`));
    }, 12_000);
    pending.set(id, { resolve, reject, timer });
    proc.stdin.write(`${JSON.stringify({ id, method, input })}\n`);
  });
  const waitForExit = async () => {
    let timer;
    try {
      return await Promise.race([exited, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Controlled Host did not release its process resources.')), 5_000);
      })]);
    } finally {
      clearTimeout(timer);
    }
  };
  return { proc, request, frames, exited, stderr: () => stderr,
    ready: request('boot', config),
    waitForExit,
    close: async () => {
      if (proc.exitCode !== null || proc.signalCode !== null) return await exited;
      await request('shutdown');
      proc.stdin.end();
      return await waitForExit();
    },
  };
}

async function eventually(read, predicate, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (predicate(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 35));
  }
  throw new Error('Original Host did not reach the expected durable boundary.');
}

function reply(res, model, value) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const frame = (delta, finish_reason) => res.write(`data: ${JSON.stringify({
    id: randomUUID(), object: 'chat.completion.chunk', model,
    choices: [{ index: 0, delta, finish_reason }],
  })}\n\n`);
  frame({ role: 'assistant' }, null);
  if (value.call) {
    frame({ tool_calls: [{ index: 0, id: randomUUID(), type: 'function', function: {
      name: value.call.name, arguments: JSON.stringify(value.call.args),
    } }] }, null);
    frame({}, 'tool_calls');
  } else {
    frame({ content: value.text }, null);
    frame({}, 'stop');
  }
  res.end('data: [DONE]\n\n');
}

test('controlled original Node Host boundary', { timeout: 90_000 }, async t => {
  await access(worker);
  for (const scenario of ['checkpoint', 'interrupt', 'eof', 'saved-team-checkpoint']) {
    const savedTeam = scenario === 'saved-team-checkpoint';
    const mode = savedTeam ? 'checkpoint' : scenario;
    await t.test(scenario, { timeout: 45_000 }, async () => {
      const root = await mkdtemp(join(tmpdir(), 'yunbao-controlled-host-'));
      const workspace = join(root, 'workspace');
      await mkdir(workspace);
      await mkdir(join(root, 'empty-home'));
      const artifact = join(workspace, 'proof.mjs');
      const requests = [];
      const children = [];
      const errors = [];
      const server = createServer((req, res) => {
        void (async () => {
          let body = '';
          for await (const chunk of req) body += String(chunk);
          const wire = JSON.parse(body);
          requests.push({ url: req.url, wire });
          const toolMessages = wire.messages.filter(message => message.role === 'tool');
          const text = JSON.stringify(toolMessages);
          const lead = req.url.startsWith('/lead/');
          let value;
          if (lead) {
            if (!text.includes('invocationId')) value = { call: { name: 'spawn_expert', args: {
              expertId: savedTeam ? '2'.repeat(16) : 'builder', task: 'Read the scoped method; build only after the real Host approval.',
            } } };
            else if (toolMessages.some(message => message.content.includes('"status": "failed"'))) {
              value = { text: 'TEAM_MEMBER_FAILED_WITH_EVIDENCE' };
            }
            else if (!text.includes('ARTIFACT_CHECK_PASSED')) {
              const invocationId = text.match(/\\"invocationId\\"\s*:\s*\\"([^\\"]+)\\"/)?.[1];
              assert.ok(invocationId, text);
              value = { call: { name: 'wait_experts', args: { invocationIds: [invocationId], timeoutMs: 30_000 } } };
            } else value = { text: 'TEAM_CONTROLLED_HOST_VERIFIED' };
          } else if (!text.includes('EVIDENCE_METHOD_BODY')) value = { call: { name: 'read_skill', args: { key: 'accepted/evidence' } } };
          else if (!text.includes('ACTUAL_HOST_EVIDENCE')) value = { call: { name: 'verify_artifact', args: { value: 'APPROVED_FIXTURE_ARTIFACT' } } };
          else value = { text: 'ARTIFACT_CHECK_PASSED' };
          reply(res, wire.model, value);
        })().catch(error => { errors.push(error); res.writeHead(500); res.end(error.message); });
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      const config = { root, workspace, mode, savedTeam, endpoints: {
        'selected-lead': `http://127.0.0.1:${server.address().port}/lead/v1`,
        'selected-builder': `http://127.0.0.1:${server.address().port}/builder/v1`,
      } };
      const startId = randomUUID();
      try {
        let client = child(config);
        children.push(client);
        const capability = await client.ready;
        assert.equal(capability.protocol, 'pragma.integration/v2');
        assert.ok(!capability.features.some(feature => /memory|secret|steer|queue/.test(feature)));
        const receipt = await client.request('run', { runId: 'product-controlled-task', requestId: startId,
          prompt: 'Produce a controlled fixture artifact.' });
        const boundTask = await client.request('task_record', { runId: 'product-controlled-task' });
        assert.equal(boundTask.run_id, 'product-controlled-task');
        assert.equal(boundTask.runtime_ref.missionId, receipt.missionId);
        assert.equal(boundTask.runtime_ref.workspacePath, await realpath(workspace));
        const waiting = await eventually(
          () => client.request('query', { missionId: receipt.missionId, view: 'result' }),
          value => Boolean(value.interaction) && (mode !== 'checkpoint' || value.status === 'waiting'),
        );
        assert.equal(waiting.interaction.missionId, receipt.missionId);
        assert.equal(waiting.interaction.executionId, receipt.executionId);
        assert.equal(waiting.interaction.interaction.kind, 'approval');
        assert.equal(errors.length, 0);
        await assert.rejects(access(artifact), { code: 'ENOENT' });
        if (mode === 'checkpoint') {
          assert.equal(waiting.status, 'waiting');
          const checkpoint = await eventually(() => client.frames.find(frame => frame.type === 'outcome'), Boolean);
          assert.equal(checkpoint.outcome.status, 'input_required', JSON.stringify(checkpoint));
          assert.deepEqual(await client.close(), { code: 0, signal: null });
          const before = requests.length;
          client = child(config);
          children.push(client);
          await client.ready;
          const reread = await client.request('query', { missionId: receipt.missionId, view: 'result' });
          assert.equal(reread.interaction.interactionId, waiting.interaction.interactionId);
          assert.deepEqual(await client.request('task_record', { runId: 'product-controlled-task' }), boundTask);
          const restoredSource = await client.request('source', { runId: 'product-controlled-task' });
          const restoredSnapshot = reduceYunbaoRunSnapshot(decodePragmaRuntime(restoredSource));
          assert.equal(restoredSnapshot.runtimeSource.pendingInteraction.interactionId, waiting.interaction.interactionId);
          assert.equal(restoredSnapshot.runtimeSource.executionId, receipt.executionId);
          assert.equal(restoredSnapshot.status, 'awaiting_human');
          assert.ok(restoredSnapshot.messageEnvelopes.length > 0);
          assert.equal(restoredSnapshot.messageEnvelopes[0].messageId, startId);
          assert.ok(restoredSnapshot.messageEnvelopes.filter(message => message.origin !== 'user')
            .every(message => message.sourceRef.invocationId === restoredSource.execution.rootInvocationId));
          if (env.YUNBAO_PRAGMA_BUNDLE) {
            const api = await client.request('api_source', { runId: 'product-controlled-task' });
            assert.equal(api.status, 200, JSON.stringify(api));
            assert.deepEqual(api.body, restoredSource);
            assert.equal(api.body.pendingInteraction.interactionId, waiting.interaction.interactionId);
          }
          assert.equal(requests.length, before, 'Reading after restart must not invoke a model.');
          const decision = { missionId: receipt.missionId, requestId: randomUUID(), kind: 'respond',
            target: { executionId: receipt.executionId, interactionId: waiting.interaction.interactionId },
            payload: { kind: 'respond', response: { approved: true } },
          };
          await client.request('submit', decision);
          const operation = await client.request('operation', { missionId: receipt.missionId, requestId: decision.requestId });
          assert.equal(operation.state, 'applied', JSON.stringify(operation));
          const result = await client.request('execution', { missionId: receipt.missionId, executionId: receipt.executionId });
          assert.equal(result.status, 'succeeded', JSON.stringify(result));
          assert.equal(result.result, 'TEAM_CONTROLLED_HOST_VERIFIED');
          assert.match(await readFile(artifact, 'utf8'), /APPROVED_FIXTURE_ARTIFACT/);
          const count = requests.length;
          await client.request('submit', decision);
          assert.equal((await client.request('operation', { missionId: receipt.missionId, requestId: decision.requestId })).state, 'applied');
          const replay = await client.request('run', { runId: 'product-controlled-task', requestId: startId,
            prompt: 'Produce a controlled fixture artifact.' });
          assert.equal(replay.disposition, 'existing');
          assert.equal(replay.missionId, receipt.missionId);
          assert.equal(requests.length, count, 'Replayed receipt/decision must not rerun successful work.');
          // Core completion and the original ordered Mission projection settle
          // separately; observe the durable projection instead of racing it.
          const events = await eventually(
            () => client.request('query', { missionId: receipt.missionId, view: 'events', limit: 500 }),
            value => value.items.some(item => item.type === 'run.succeeded'),
          );
          assert.equal(events.items.filter(item => item.type === 'human.interaction.requested').length, 1);
          assert.ok(events.items.some(item => item.type === 'human.resumed'));
          assert.equal(events.items.filter(item => item.type === 'run.succeeded').length, 1);
          assert.equal((await client.request('query', { missionId: receipt.missionId, view: 'result' })).status, 'succeeded');
          const originalSource = await client.request('source', { runId: 'product-controlled-task' });
          const canonical = reduceYunbaoRunSnapshot(decodePragmaRuntime(originalSource));
          assert.equal(canonical.status, 'passed');
          assert.equal(canonical.runtimeSource.pendingInteraction, null);
          assert.ok(canonical.turns.flatMap(turn => turn.blocks).some(block => block.kind === 'answer'
            && block.payload.text.includes('TEAM_CONTROLLED_HOST_VERIFIED')));
          assert.equal(canonical.turns.flatMap(turn => turn.blocks).filter(block => block.kind === 'answer').length, 1);
          assert.ok(!canonical.turns.flatMap(turn => turn.blocks).some(block => block.kind === 'verification'));
          const member = originalSource.invocations.find(invocation => invocation.parentInvocationId !== undefined);
          assert.ok(member, 'Read real delegated member identity from the original invocation tree.');
          const memberSource = await client.request('source', { runId: 'product-controlled-task',
            scope: { kind: 'invocation', invocationId: member.invocationId }, executionId: receipt.executionId });
          const memberSnapshot = reduceYunbaoRunSnapshot(decodePragmaRuntime(memberSource));
          assert.ok(memberSnapshot.messageEnvelopes.every(message => message.sourceRef.contextId === member.contextId));
          assert.ok(memberSnapshot.turns.flatMap(turn => turn.blocks).some(block => block.kind === 'tool'
            && block.payload.tool === 'verify_artifact' && block.payload.status === 'completed'));
          assert.ok(!memberSnapshot.turns.flatMap(turn => turn.blocks).some(block => block.kind === 'answer'
            && block.payload.text.includes('TEAM_CONTROLLED_HOST_VERIFIED')));
          assert.deepEqual(reduceYunbaoRunSnapshot(decodePragmaRuntime(originalSource), canonical), canonical);
          if (env.YUNBAO_PRAGMA_BUNDLE) {
            const api = await client.request('api_source', { runId: 'product-controlled-task' });
            assert.equal(api.status, 200, JSON.stringify(api));
            assert.deepEqual(api.body, originalSource);
            const memberApi = await client.request('api_source', { runId: 'product-controlled-task',
              invocationId: member.invocationId, executionId: receipt.executionId });
            assert.equal(memberApi.status, 200, JSON.stringify(memberApi));
            assert.deepEqual(memberApi.body, memberSource);
            const unknownMember = await client.request('api_source', { runId: 'product-controlled-task',
              invocationId: randomUUID(), executionId: receipt.executionId });
            assert.equal(unknownMember.status, 404, JSON.stringify(unknownMember));
            assert.equal(unknownMember.body.detail.code, 'INVOCATION_NOT_FOUND');
            // Same original archive, different saved workspace: fail before message reads.
            const mismatch = spawnSync(join(env.YUNBAO_PRAGMA_BUNDLE, 'bin/node'),
              [join(env.YUNBAO_PRAGMA_BUNDLE, 'host/read-source.mjs')], {
                input: JSON.stringify({ pragmaHome: root, record: { ...boundTask,
                  runtime_ref: { ...boundTask.runtime_ref, workspacePath: `${workspace}/different` } } }),
                env: { ...env, PATH: '', HOME: root }, encoding: 'utf8', timeout: 10_000,
              });
            assert.equal(mismatch.status, 1, String(mismatch.stderr));
            assert.equal(JSON.parse(mismatch.stdout).error.status, 409);
            assert.equal(JSON.parse(mismatch.stdout).error.code, 'RUN_RUNTIME_MISMATCH');
          }
          assert.equal(requests.length, count, 'Source/member/replay reads must not start new model or tool work.');
          const followupId = randomUUID();
          await client.request('submit', { missionId: receipt.missionId, requestId: followupId, kind: 'send',
            payload: { kind: 'send', input: { prompt: 'Summarize the already verified fixture.' } } });
          const sent = await client.request('operation', { missionId: receipt.missionId, requestId: followupId });
          assert.equal(sent.state, 'applied', JSON.stringify(sent));
          const second = await eventually(() => client.request('source', { runId: 'product-controlled-task', pageLimit: 1 }),
            value => value.execution?.executionId !== receipt.executionId && value.execution?.status === 'succeeded');
          assert.equal(second.historyPage.turns.length, 1);
          assert.equal(second.acceptedUsers[0].messageId, followupId);
          const currentInvocation = await client.request('source', { runId: 'product-controlled-task',
            scope: { kind: 'invocation', invocationId: second.execution.rootInvocationId }, executionId: second.execution.executionId });
          assert.equal(currentInvocation.execution.executionId, second.execution.executionId);
          assert.equal(currentInvocation.historyPage, undefined);
          assert.equal(currentInvocation.acceptedUser, null);
          assert.ok(currentInvocation.histories.every(history => history.invocationId === second.execution.rootInvocationId));
          const readCount = requests.length;
          const previous = await client.request('source', { runId: 'product-controlled-task', pageLimit: 1,
            beforeCursor: second.historyPage.nextBeforeCursor });
          assert.equal(previous.historyPage.turns[0].execution.executionId, receipt.executionId);
          assert.equal(previous.historyPage.turns[0].acceptedUsers[0].messageId, startId);
          assert.equal(previous.historyPage.nextBeforeCursor, null);
          assert.equal(previous.execution.executionId, second.execution.executionId);
          assert.equal(requests.length, readCount, 'Paging original archives cannot call a Provider.');
        } else if (mode === 'interrupt') {
          const interrupt = { missionId: receipt.missionId, requestId: randomUUID(), kind: 'interrupt',
            expectedExecutionId: receipt.executionId, payload: { kind: 'interrupt', reason: 'WHOLE_TASK_STOP' } };
          await client.request('submit', interrupt);
          const op = await client.request('operation', { missionId: receipt.missionId, requestId: interrupt.requestId });
          assert.equal(op.state, 'applied', JSON.stringify(op));
          const result = await client.request('execution', { missionId: receipt.missionId, executionId: receipt.executionId });
          assert.ok(['interrupted', 'cancelled'].includes(result.status), JSON.stringify(result));
          const stopped = await eventually(() => {
            const failure = client.frames.find(frame => frame.type === 'host-error');
            if (failure) throw Object.assign(new Error(failure.error.message), failure.error);
            return client.frames.find(frame => frame.type === 'outcome');
          }, Boolean);
          assert.equal(stopped.outcome.status, 'interrupted', JSON.stringify(stopped));
          assert.ok(client.frames.some(frame => frame.type === 'probe' && frame.stage === 'projection-delayed'),
            'The regression must exercise the original Host projection delay.');
          // Shared ownerAccess serializes settlement before the fallback release
          // callback. Verify the actual lease during delayed terminal projection.
          assert.ok(client.frames.some(frame => frame.type === 'probe' && frame.stage === 'projection-owned'
            && frame.missionId === receipt.missionId && frame.liveRun === true),
            'The ordinary Host must retain its original write lease until terminal projection.');
          const events = await client.request('query', { missionId: receipt.missionId, view: 'events', limit: 500 });
          assert.equal(events.items.filter(item => item.type === 'run.interrupted').length, 1);
          assert.ok(events.items.some(item => item.type === 'execution.cancelled'));
          await assert.rejects(access(artifact), { code: 'ENOENT' });
        } else {
          client.proc.stdin.end();
          assert.deepEqual(await client.waitForExit(), { code: 0, signal: null });
          const count = requests.length;
          client = child(config);
          children.push(client);
          await client.ready;
          const stopped = await client.request('query', { missionId: receipt.missionId, view: 'result' });
          assert.equal(stopped.status, 'interrupted');
          assert.equal(requests.length, count);
          await assert.rejects(access(artifact), { code: 'ENOENT' });
        }
        assert.equal(errors.length, 0);
        assert.deepEqual(await client.close(), { code: 0, signal: null });
        assert.ok(children.every(child => !child.frames.some(frame => frame.type === 'host-error')),
          'A successful operation must not hide a later Host finalization error.');
        if (savedTeam) {
          const manifest = JSON.parse(await readFile(join(root, 'data/projects/workmethods/project.json'), 'utf8'));
          assert.equal(manifest.headRevision, 1, 'Restart/reuse must not publish another Team definition.');
          for (const child of children) assert.deepEqual(
            child.frames.filter(frame => frame.type === 'probe' && frame.stage === 'project-loaded'),
            [{ type: 'probe', stage: 'project-loaded', projectId: 'workmethods', revision: 1,
              teamId: 'b'.repeat(16), coordinatorId: '1'.repeat(16), memberIds: ['2'.repeat(16)] }],
          );
          assert.ok(requests.some(({ url, wire }) => url.startsWith('/lead/')
            && JSON.stringify(wire.messages).includes('TEAM_KEEP_ACTUAL_EVIDENCE')));
          assert.ok(requests.some(({ url, wire }) => url.startsWith('/builder/')
            && JSON.stringify(wire.messages).includes('ROLE_BUILDER_ONLY')));
        }
        await assert.rejects(access(join(root, 'data', 'memory')), { code: 'ENOENT' });
        await assert.rejects(access(join(root, 'data', 'secrets')), { code: 'ENOENT' });
        assert.deepEqual(await readdir(join(root, 'empty-home')), []);
      } catch (error) {
        const details = { wireCount: requests.length,
          lastWires: requests.slice(-4).map(({ url, wire }) => ({ url, tools: wire.tools?.map(tool => tool.function.name),
            lastTool: wire.messages.filter(message => message.role === 'tool').at(-1) })),
          fixtureErrors: errors.map(value => value.message), children: children.map(client => ({ frames: client.frames, stderr: client.stderr() })) };
        await writeFile(join(here, `controlled-host-${scenario}-failure.json`), JSON.stringify(details, null, 2));
        process.stderr.write(`${scenario} failure: ${error.message}\nSee controlled-host-${scenario}-failure.json\n`);
        throw error;
      } finally {
        for (const client of children) {
          if (client.proc.exitCode === null && client.proc.signalCode === null) {
            client.proc.kill('SIGTERM');
            const killer = setTimeout(() => client.proc.kill('SIGKILL'), 2_000);
            await client.exited;
            clearTimeout(killer);
          }
        }
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await rm(root, { recursive: true });
      }
    });
  }
});

test('packaged reader rejects missing or invalid native archives without initializing them',
  { skip: !env.YUNBAO_PRAGMA_BUNDLE }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'yunbao-source-missing-'));
    const missionId = randomUUID();
    const record = { run_id: 'missing-original', runtime_ref: {
      runtime: 'pragma', missionId, workspacePath: root,
    } };
    try {
      for (const [pragmaHome, ref, status, code] of [
        [root, record.runtime_ref, 404, 'MISSION_NOT_FOUND'],
        [join(root, 'absent-home'), record.runtime_ref, 404, 'MISSION_NOT_FOUND'],
        [root, { ...record.runtime_ref, missionId: '../../unselected' }, 409, 'PRAGMA_SOURCE_INVALID_REF'],
      ]) {
        const read = spawnSync(join(env.YUNBAO_PRAGMA_BUNDLE, 'bin/node'),
          [join(env.YUNBAO_PRAGMA_BUNDLE, 'host/read-source.mjs')], {
            input: JSON.stringify({ pragmaHome, record: { ...record, runtime_ref: ref } }),
            env: { ...env, PATH: '', HOME: root }, encoding: 'utf8', timeout: 10_000,
          });
        assert.equal(read.status, 1, String(read.stderr));
        assert.equal(JSON.parse(read.stdout).error.status, status);
        assert.equal(JSON.parse(read.stdout).error.code, code);
      }
      for (const path of ['data', 'absent-home']) await assert.rejects(access(join(root, path)), { code: 'ENOENT' });
    } finally {
      await rm(root, { recursive: true });
    }
  });

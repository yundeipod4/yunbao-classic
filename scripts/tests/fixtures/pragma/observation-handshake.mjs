/**
 * Read-only function-level review of the original Pragma watch + Yunbao observe.
 *
 * Executes the actual watch.ts / AsyncPushQueue from the repository's fixed SDK
 * archive and observe() from its Host. It substitutes only storage fixtures,
 * JSON validation of those already-valid fixtures, cursor formatting, and the
 * stdio sink. The sink models the existing 256-frame queue before the observe
 * RPC returns, then an immediately consuming HTTP reader.
 *
 * This is NOT a real SDK boot, HTTP integration, native UI, or model test.
 * No App, workspace data, repository files, credentials, or ports are modified.
 *
 * Current implementation:
 *   node review-mission-replay.mjs --repo /absolute/path/to/expert-integration
 * Reproduce the reviewed older handshake without checking out or editing files:
 *   node review-mission-replay.mjs --repo /absolute/path/to/expert-integration \
 *     --host-ref 0ffdc8f7 --expect-overflow
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import vm from 'node:vm';

const { values } = parseArgs({ options: {
  repo: { type: 'string' },
  'host-ref': { type: 'string' },
  'expect-overflow': { type: 'boolean', default: false },
} });
assert(values.repo && isAbsolute(values.repo), '--repo must be an absolute path');
const repo = values.repo;
const require = createRequire(join(repo, 'apps/desktop/package.json'));
const ts = require('typescript');
const sdkArchive = join(repo, 'vendor/pragma/pragma-sdk-source.tar.gz');
const sdkMetadata = JSON.parse(readFileSync(join(repo, 'vendor/pragma/UPSTREAM.json'), 'utf8'));
const archiveText = path => execFileSync('tar', ['-xOzf', sdkArchive, path], { encoding: 'utf8' });

function loadTypeScript(source, globals = {}) {
  const ast = ts.createSourceFile('review.ts', source, ts.ScriptTarget.Latest, true);
  const code = ast.statements.filter(node => !ts.isImportDeclaration(node))
    .map(node => node.getText(ast)).join('\n');
  const exports = {};
  vm.runInNewContext(ts.transpileModule(code, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText, { exports, performance, setTimeout, clearTimeout, ...globals });
  return exports;
}

const watchModule = loadTypeScript(archiveText('packages/local-host/src/missions/controller/watch.ts'), {
  JsonValueSchema: { parse: value => value },
  // Our durable event fixtures use raw object data, not a scalar envelope.
  MissionScalarEventDataSchema: { safeParse: () => ({ success: false }) },
  makeMissionEventCursor: (mission, sequence) => `${mission}:${sequence}`,
  createIntegrationError: value => Object.assign(new Error(value.message), value),
});
const { AsyncPushQueue } = loadTypeScript(archiveText('packages/core/src/runtime/async-push-queue.ts'));
const hostPath = 'vendor/pragma/host/task-host.mjs';
const hostSource = values['host-ref']
  ? execFileSync('git', ['-C', repo, 'show', `${values['host-ref']}:${hostPath}`], { encoding: 'utf8' })
  : readFileSync(join(repo, hostPath), 'utf8');
const start = hostSource.indexOf('async function observe(input)');
const end = hostSource.indexOf('async function shutdown()', start);
assert(start >= 0 && end > start, 'Cannot locate the original observation functions');
const observeSource = hostSource.slice(start, end);
const queueLimit = 256; // Existing TaskObservation.queue bound; not a new product setting.

async function verify(mode) {
  const observations = new Map();
  const frames = [], subscriptions = [], transportErrors = [];
  let rpcReturned = false, framesBeforeReply = 0, overflow = false;
  const terminal = mode === 'terminal' || mode === 'backlog';
  const backlog = mode === 'backlog' ? 600 : 0;

  function subscription(output) {
    const queue = new AsyncPushQueue();
    if (output) for (let index = 0; index < 600; index++) queue.push({ delta: `delta-${index}` });
    const handle = {
      closed: false,
      [Symbol.asyncIterator]: () => queue[Symbol.asyncIterator](),
      async close() { this.closed = true; queue.close(); },
    };
    subscriptions.push(handle);
    return handle;
  }

  const nativeWatch = watchModule.createMissionWatchApplication({
    pollIntervalMs: 1,
    controller: { async readWatchBarrier(input) {
      if (mode === 'invalid-cursor') {
        // The real owner rejects before onEvent. Verify propagation and cleanup,
        // not cursor parsing (which belongs to the real SDK integration test).
        throw Object.assign(new Error('Original cursor rejected by owner'), {
          code: 'MISSION_CURSOR_INVALID', status: 409,
        });
      }
      if (backlog) assert.equal(input.after, 'mission:0');
      if (mode === 'cancel-before-ready') observations.get('observation').abort.abort();
      return {
        snapshot: { missionId: 'mission', eventSequence: backlog },
        cursor: `mission:${backlog}`, barrierSequence: backlog,
        latestStatusEventType: terminal ? 'run.succeeded' : 'run.started',
        events: Array.from({ length: backlog }, (_, index) => ({
          eventId: `event-${index}`, sequence: index + 1, type: 'run.progress',
          occurredAt: '2026-11-11T00:00:00Z', data: { executionId: 'execution' },
        })),
      };
    } },
  });

  const context = {
    composition: {
      app: { watchMission: input => nativeWatch.watch(input) },
      lifecycle: {}, executions: {}, sessions: {}, binding: {}, runId: 'run',
    },
    observations, touched: new Set(['mission']), AbortController, Buffer,
    readSource: async () => ({
      execution: { executionId: 'execution', status: terminal ? 'succeeded' : 'running' },
      invocations: [{ invocationId: 'root', status: terminal ? 'succeeded' : 'running' }],
    }),
    core: { StoredExecutionView: class {
      async subscribeOutput() { return subscription(true); }
      async subscribeEvents() { return subscription(false); }
    } },
    redactor: { redactJson: value => value },
    encodeError: error => ({ code: error.code ?? 'ERROR', message: error.message }),
    closeFailed: error => transportErrors.push(error),
    process: { stdout: { write(line, callback) {
      const frame = JSON.parse(line);
      frames.push(frame);
      if (!rpcReturned && ++framesBeforeReply > queueLimit) overflow = true;
      queueMicrotask(() => callback(mode === 'pump-error' && frame.event.kind === 'output'
        ? new Error('Transport write failed') : undefined));
      return true;
    } } },
  };
  vm.runInNewContext(observeSource, context);
  let rejected;
  try {
    await context.observe({ id: 'observation', runId: 'run', missionId: 'mission',
      scope: { kind: 'root' }, ...(backlog ? { after: 'mission:0' } : {}) });
    rpcReturned = true;
  } catch (error) {
    if (mode !== 'invalid-cursor') throw error;
    rejected = error.code;
    assert.equal(error.status, 409);
  }
  await Promise.all([...observations.values()].map(item => item.completion));
  assert.equal(observations.size, 0, 'Observation handle leaked');
  assert(subscriptions.every(item => item.closed), 'Core subscription leaked');
  assert.equal(transportErrors.length, 0, 'Unhandled observation error');
  assert.equal(overflow, mode === 'backlog' && values['expect-overflow']);
  const outputs = frames.filter(frame => frame.event.kind === 'output').length;
  const missionReplay = frames.filter(frame => frame.event.kind === 'mission' && frame.event.value.replayable).length;
  const last = frames.at(-1)?.event;
  if (terminal) {
    assert.equal(outputs, 600, 'Accepted output was lost during close');
    assert.equal(last.value.observedStatus, 'succeeded');
  }
  if (backlog) assert.equal(missionReplay, 600, 'Durable replay was dropped');
  if (mode === 'cancel-before-ready') assert.equal(last.value.status, 'detached');
  if (mode === 'invalid-cursor') assert.equal(rejected, 'MISSION_CURSOR_INVALID');
  if (mode === 'pump-error') assert.equal(last.kind, 'error');
  return { mode, rpcReturned, framesBeforeReply, overflow, rejected, outputs, missionReplay,
    final: last?.kind, observationsRemaining: observations.size };
}

console.log(JSON.stringify({ evidence: 'function-level-only', sdkRevision: sdkMetadata.revision,
  host: values['host-ref'] ?? 'current working tree', expectOverflow: values['expect-overflow'] }));
for (const mode of ['backlog', 'terminal', 'cancel-before-ready', 'invalid-cursor', 'pump-error']) {
  let timer;
  try {
    console.log(JSON.stringify(await Promise.race([
      verify(mode),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${mode} did not settle`)), 5000); }),
    ])));
  } finally {
    clearTimeout(timer);
  }
}

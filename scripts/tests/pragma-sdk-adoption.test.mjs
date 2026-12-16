import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const script = join(repo, 'scripts/materialize-pragma-sdk.mjs');
const vendor = join(repo, 'vendor/pragma');
const upstream = JSON.parse(readFileSync(join(vendor, 'UPSTREAM.json'), 'utf8'));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'yunbao-sdk-adoption-test-'));
  t.after(() => rmSync(root, { recursive: true }));
  return { root, target: join(root, 'source') };
}

function materialize(target) {
  return spawnSync(process.execPath, [script, '--target', target], {
    cwd: repo, encoding: 'utf8', timeout: 30_000,
  });
}

test('materializes only the fixed SDK closure and original dependency lock, preserving attribution', t => {
  const { target } = fixture(t);
  const result = materialize(target);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(target, '.yunbao-upstream-revision'), 'utf8').trim(), upstream.revision);
  const names = execFileSync('tar', ['-tzf', join(vendor, upstream.archive)], { encoding: 'utf8' }).split('\n');
  assert.ok(!names.some(name => /^(apps|examples|plugins)\//.test(name)));
  assert.ok(!names.some(name => /^(node_modules|\.git)\//.test(name)));
  assert.ok(!existsSync(join(target, 'apps')));
  assert.ok(!existsSync(join(target, 'node_modules')));
  assert.ok(!existsSync(join(target, 'packages/runtime/codex')));
  assert.match(readFileSync(join(target, 'LICENSE'), 'utf8'), /GNU AFFERO GENERAL PUBLIC LICENSE/);
  assert.match(readFileSync(join(target, 'NOTICE'), 'utf8'), /The Pragma Authors/);
  const originalLock = execFileSync('tar', ['-xOzf', join(vendor, upstream.archive), 'pnpm-lock.yaml'], { encoding: 'utf8' });
  // This fixed upstream already includes the transport correction. Compare
  // the complete lock; no old-parent override or fresh resolution is needed.
  assert.equal(readFileSync(join(target, 'pnpm-lock.yaml'), 'utf8'), originalLock);
  const originalPackage = JSON.parse(execFileSync('tar', ['-xOzf', join(vendor, upstream.archive), 'package.json'], { encoding: 'utf8' }));
  assert.deepEqual(JSON.parse(readFileSync(join(target, 'package.json'), 'utf8')), originalPackage);
  assert.equal(originalPackage.packageManager, upstream.packageManager);
  assert.equal(originalPackage.license, upstream.license);
  const packages = ['shared', 'core', 'evaluation', 'memory', 'context-filesystem',
    'interpreter', 'built-in-agents', 'local-host', 'tsconfig', 'runtime/pi'];
  for (const name of packages) assert.ok(existsSync(join(target, 'packages', name, 'package.json')), name);
  for (const name of upstream.patches) {
    execFileSync('git', ['apply', '--reverse', '--check', join(vendor, 'patches', name)], { cwd: target });
  }
});

test('repeat materialization is read-only and does not discard local changes', t => {
  const { target } = fixture(t);
  const first = materialize(target);
  assert.equal(first.status, 0, first.stderr);
  const extra = join(target, 'local-work.txt');
  writeFileSync(extra, 'keep my work');
  const second = materialize(target);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(readFileSync(extra, 'utf8'), 'keep my work');
  assert.match(second.stdout, /already materialized/);
});

test('existing unrelated target is rejected without modifying it', t => {
  const { root } = fixture(t);
  const sentinel = join(root, 'sentinel.txt');
  writeFileSync(sentinel, 'not owned by the SDK');
  const result = materialize(root);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /existing target|revision/);
  assert.equal(readFileSync(sentinel, 'utf8'), 'not owned by the SDK');
  assert.ok(!existsSync(join(root, 'packages')));
});

test('wrong existing source revision is rejected, never silently upgraded', t => {
  const { target } = fixture(t);
  assert.equal(materialize(target).status, 0);
  const marker = join(target, '.yunbao-upstream-revision');
  writeFileSync(marker, 'different-revision\n');
  const result = materialize(target);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /revision/);
  assert.equal(readFileSync(marker, 'utf8'), 'different-revision\n');
});

test('missing accepted patch is reported without overwriting the source', t => {
  const { target } = fixture(t);
  assert.equal(materialize(target).status, 0);
  const name = upstream.patches.at(-1);
  execFileSync('git', ['apply', '--reverse', join(vendor, 'patches', name)], { cwd: target });
  const unchanged = readFileSync(join(target, 'packages/local-host/src/core-control-adapter.ts'));
  const result = materialize(target);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /patch|apply/);
  assert.deepEqual(readFileSync(join(target, 'packages/local-host/src/core-control-adapter.ts')), unchanged);
});

test('rejects invalid arguments instead of materializing a default target', () => {
  const result = spawnSync(process.execPath, [script, '--target'], { cwd: repo, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Usage/);
});

test('checks source paths inside a checkout without using its Git index', t => {
  const { root, target } = fixture(t);
  execFileSync('git', ['init', '--quiet', root]);
  assert.equal(materialize(target).status, 0);
  const patch = join(vendor, 'patches', upstream.patches.at(-1));
  execFileSync('git', ['apply', '--reverse', patch], {
    cwd: target, env: { ...process.env, GIT_CEILING_DIRECTORIES: root },
  });
  const result = materialize(target);
  assert.notEqual(result.status, 0, 'SDK patch verification must not silently skip subdirectory paths.');
  assert.match(result.stderr, /patch|apply/);
  assert.equal(execFileSync('git', ['status', '--short'], { cwd: root, encoding: 'utf8' }).trim(), '?? source/');
});

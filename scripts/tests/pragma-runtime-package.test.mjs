import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const script = join(repo, 'scripts/build-pragma-runtime.mjs');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'yunbao-runtime-package-test-'));
  t.after(() => rmSync(root, { recursive: true }));
  return root;
}

function build(args) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: repo, encoding: 'utf8', timeout: 15_000,
  });
}

test('requires an explicit absolute new target, never an implicit App resource path', () => {
  for (const args of [[], ['--target'], ['--target', 'relative'], ['--wrong', '/tmp/not-created']]) {
    const result = build(args);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Usage:/);
  }
});

test('preserves an existing target instead of deleting or overwriting it', t => {
  const root = fixture(t);
  const marker = join(root, 'user-work.txt');
  writeFileSync(marker, 'preserve');
  const result = build(['--target', root]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /target already exists/);
  assert.equal(readFileSync(marker, 'utf8'), 'preserve');
});

test('does not fall back to PATH when an explicit Node binary is missing', t => {
  const root = fixture(t);
  const result = build(['--target', join(root, 'new-runtime'), '--node', join(root, 'missing-node')]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /ENOENT|Node executable/);
});

test('the SDK loader rejects ambiguous and relative roots before importing', async () => {
  const { loadPragmaSdk } = await import('../../vendor/pragma/host/sdk.mjs');
  await assert.rejects(loadPragmaSdk({ source: '/one', bundle: '/another' }), /exactly one/);
  await assert.rejects(loadPragmaSdk({ bundle: 'relative' }), /absolute/);
});

test('a missing bundle is an error, not a developer SDK or global module fallback', async t => {
  const { loadPragmaSdk } = await import('../../vendor/pragma/host/sdk.mjs');
  await assert.rejects(loadPragmaSdk({ bundle: join(fixture(t), 'missing') }), error =>
    error.code === 'MODULE_NOT_FOUND' || error.code === 'ENOENT');
});

test('does not load a parent-installed module when an existing bundle is incomplete', async t => {
  const root = fixture(t);
  const bundle = join(root, 'bundle');
  mkdirSync(join(bundle, 'sdk'), { recursive: true });
  writeFileSync(join(bundle, 'sdk/package.json'), '{}');
  const external = join(root, 'node_modules/@pragma/runtime-pi');
  mkdirSync(external, { recursive: true });
  writeFileSync(join(external, 'package.json'), JSON.stringify({
    name: '@pragma/runtime-pi', type: 'module', exports: './index.js',
  }));
  writeFileSync(join(external, 'index.js'), 'throw new Error("unselected module executed");');
  const { loadPragmaSdk } = await import('../../vendor/pragma/host/sdk.mjs');
  await assert.rejects(loadPragmaSdk({ bundle }), /outside the runtime bundle/);
});

test('loads the original import-only PI agent through Node package lookup', async t => {
  const bundle = fixture(t);
  const sdk = join(bundle, 'sdk');
  mkdirSync(sdk);
  writeFileSync(join(sdk, 'package.json'), JSON.stringify({ type: 'module' }));
  function pkg(name, exports) {
    const root = join(sdk, 'node_modules', name);
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name, type: 'module', exports }));
    writeFileSync(join(root, 'index.js'), 'export const marker = "original-module";\n');
    return root;
  }
  for (const name of ['@pragma/core', '@pragma/shared', '@pragma/runtime-pi']) {
    pkg(name, './index.js');
  }
  const interpreter = pkg('@pragma/interpreter', { '.': './index.js', './ast': './index.js' });
  // The runtime aggregate does not declare zod. Resolve the Interpreter's own
  // dependency even when pnpm's deployment does not hoist it to the bundle root.
  const zod = join(interpreter, 'node_modules/zod');
  mkdirSync(zod, { recursive: true });
  writeFileSync(join(zod, 'package.json'), JSON.stringify({ name: 'zod', type: 'module', exports: './index.js' }));
  writeFileSync(join(zod, 'index.js'), 'export const z = { marker: "original-zod" };\n');
  const localHost = pkg('@pragma/local-host', { '.': './index.js', './node-application': './index.js' });
  const builtInAgents = join(localHost, 'node_modules/@pragma/built-in-agents');
  mkdirSync(builtInAgents, { recursive: true });
  writeFileSync(join(builtInAgents, 'package.json'), JSON.stringify({ name: '@pragma/built-in-agents',
    type: 'module', exports: './index.js' }));
  writeFileSync(join(builtInAgents, 'index.js'), 'export const marker = "original-built-in-agents";\n');
  const agent = pkg('@earendil-works/pi-coding-agent', { '.': { import: './index.js' } });
  writeFileSync(join(agent, 'index.js'), 'export function parseFrontmatter() { return "import-only"; }\n');
  const { loadPragmaSdk } = await import('../../vendor/pragma/host/sdk.mjs');
  const modules = await loadPragmaSdk({ bundle });
  assert.equal(modules.parseFrontmatter(), 'import-only');
  assert.equal(modules.pi.marker, 'original-module');
  assert.equal(modules.host.marker, 'original-module');
  assert.equal(modules.builtInAgents.marker, 'original-built-in-agents');
  assert.equal(modules.ast.marker, 'original-module');
  assert.equal(modules.z.marker, 'original-zod');
  assert.equal((await loadPragmaSdk({ source: '', bundle })).pi.marker, 'original-module');
});

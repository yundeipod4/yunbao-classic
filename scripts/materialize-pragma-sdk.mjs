#!/usr/bin/env node
/** Recreate the accepted SDK from repository inputs; never install or launch it. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const vendor = join(repo, 'vendor/pragma');
const upstream = JSON.parse(readFileSync(join(vendor, 'UPSTREAM.json'), 'utf8'));
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--target' || !isAbsolute(args[1]))) {
  throw new Error('Usage: node scripts/materialize-pragma-sdk.mjs [--target /absolute/new/source]');
}
const target = args[1] ?? join(vendor, 'source');

// Git hooks can export GIT_DIR/GIT_INDEX_FILE. Applying SDK patches must not use
// the main checkout's index or worktree; the staging tree is outside any repo.
const env = { ...process.env };
for (const name of execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' }).trim().split('\n')) {
  delete env[name];
}
const patchPaths = upstream.patches.map(name => join(vendor, 'patches', name));
function applyPatch(source, args, path) {
  // The default target lives inside Yunbao's checkout. Stop repository discovery
  // at its parent so git apply checks SDK paths, not skipped main-repo paths.
  execFileSync('git', ['apply', ...args, path], {
    cwd: source, env: { ...env, GIT_CEILING_DIRECTORIES: dirname(source) }, stdio: 'pipe',
  });
}
function checkPatches(source) {
  for (const path of patchPaths) {
    applyPatch(source, ['--reverse', '--check'], path);
  }
}

if (existsSync(target)) {
  const marker = join(target, '.yunbao-upstream-revision');
  if (!existsSync(marker) || readFileSync(marker, 'utf8').trim() !== upstream.revision) {
    throw new Error(`Pragma SDK existing target has an unaccepted revision; preserved: ${target}`);
  }
  checkPatches(target);
  process.stdout.write(`Pragma SDK ${upstream.revision} already materialized: ${target}\n`);
} else {
  const archive = join(vendor, upstream.archive);
  const revision = execFileSync('git', ['get-tar-commit-id'], {
    // get-tar-commit-id reads exactly the first 1024 bytes and closes stdin.
    input: gunzipSync(readFileSync(archive)).subarray(0, 1024), encoding: 'utf8', env,
  }).trim();
  if (revision !== upstream.revision) throw new Error('Pragma SDK archive revision differs from accepted upstream.');
  const staging = mkdtempSync(join(tmpdir(), 'yunbao-pragma-sdk-'));
  try {
    execFileSync('tar', ['-xzf', archive, '-C', staging], { env });
    const pkg = JSON.parse(readFileSync(join(staging, 'package.json'), 'utf8'));
    if (pkg.packageManager !== upstream.packageManager || pkg.license !== upstream.license) {
      throw new Error('Pragma SDK package manager or license differs from accepted upstream.');
    }
    for (const path of patchPaths) {
      applyPatch(staging, ['--check'], path);
      applyPatch(staging, [], path);
    }
    checkPatches(staging);
    writeFileSync(join(staging, '.yunbao-upstream-revision'), `${revision}\n`);
    mkdirSync(dirname(target), { recursive: true });
    // Publish only a complete source tree; no partial SDK is usable on failure.
    renameSync(staging, target);
    process.stdout.write(`Pragma SDK ${revision} materialized: ${target}\n`);
  } finally {
    // Only the directory created by this invocation, never a user target.
    if (existsSync(staging)) rmSync(staging, { recursive: true });
  }
}

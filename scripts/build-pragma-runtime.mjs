#!/usr/bin/env node
/** Package the accepted SDK and build-machine Node; never install or launch an
 * App/Host. pnpm's original deploy owns the dependency closure and module links.
 */
import { execFileSync } from 'node:child_process';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(repo, 'vendor/pragma/source');
const args = process.argv.slice(2);
if ((args.length !== 2 && args.length !== 4) || args[0] !== '--target'
  || !isAbsolute(args[1]) || (args.length === 4 && (args[2] !== '--node' || !isAbsolute(args[3])))) {
  throw new Error('Usage: node scripts/build-pragma-runtime.mjs --target /absolute/new/runtime [--node /absolute/node]');
}
const target = args[1];
try {
  await lstat(target);
  throw new Error(`Runtime target already exists; preserved: ${target}`);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const node = await realpath(args[3] ?? process.execPath);
const env = { ...process.env };
delete env.NODE_OPTIONS;
delete env.NODE_PATH;
for (const name of execFileSync('git', ['rev-parse', '--local-env-vars'], { cwd: repo, encoding: 'utf8' }).trim().split('\n')) {
  delete env[name];
}
const nodeInfo = JSON.parse(execFileSync(node, ['-p', 'JSON.stringify({version:process.version,platform:process.platform,arch:process.arch,packageLookup:typeof require("node:module").findPackageJSON})'], {
  encoding: 'utf8', env,
}));
if (!nodeInfo.version.startsWith('v22.') || nodeInfo.packageLookup !== 'function'
  || nodeInfo.platform !== process.platform || nodeInfo.arch !== process.arch) {
  throw new Error('The bundled Node must be Node 22 with findPackageJSON for this build platform and architecture.');
}
const nodeLicense = join(dirname(dirname(node)), 'LICENSE');
await readFile(nodeLicense); // Distribution license is required, no network fallback.
if (process.platform === 'darwin') {
  const libraries = execFileSync('/usr/bin/otool', ['-L', node], { encoding: 'utf8', env });
  if (libraries.split('\n').slice(1).some(line => line.trim()
    && !/^\s*(\/System\/Library\/|\/usr\/lib\/)/.test(line))) {
    throw new Error('Node links build-machine libraries that are not portable in the App.');
  }
}
execFileSync(node, [join(repo, 'scripts/materialize-pragma-sdk.mjs')], { cwd: repo, env, stdio: 'inherit' });
for (const pkg of ['local-host', 'runtime/pi']) {
  await readFile(join(source, 'packages', pkg, 'dist/index.js'));
}

// New target only. A failed staging tree belongs to this invocation, never the
// user target or any source directory; no reset/cleanup of existing SDK work.
await mkdir(dirname(target), { recursive: true });
const staging = await realpath(await mkdtemp(join(dirname(target), '.yunbao-pragma-runtime-')));
const probeHome = await mkdtemp(join(tmpdir(), 'yunbao-runtime-probe-'));
try {
  // pnpm 10's legacy deploy explicitly disables frozenLockfile and re-resolves
  // ranges, including upstream "latest". Use its shared-lock deployment instead.
  // Only in this disposable build input, mark workspace injection as enabled;
  // package versions/integrities stay as reviewed in the patched source lock.
  const input = join(staging, 'build-input');
  await cp(source, input, { recursive: true,
    filter: path => basename(path) !== 'node_modules' });
  const yaml = createRequire(join(source, 'packages/local-host/package.json'))('yaml');
  const workspaceFile = join(input, 'pnpm-workspace.yaml');
  const workspace = yaml.parse(await readFile(workspaceFile, 'utf8'));
  workspace.injectWorkspacePackages = true;
  workspace.supportedArchitectures = { os: ['current'], cpu: ['current'] };
  await writeFile(workspaceFile, yaml.stringify(workspace));
  const lockFile = join(input, 'pnpm-lock.yaml');
  const lock = yaml.parse(await readFile(lockFile, 'utf8'));
  lock.settings.injectWorkspacePackages = true;
  // A packaging-only aggregate retains one original Core/module identity for
  // Host and PI. Two separate deployments would duplicate shared dependencies.
  // Add only workspace links to the four already accepted entrypoints; all
  // accepted source package snapshots/versions/integrities remain unchanged.
  const aggregate = join(input, 'packages/yunbao-runtime');
  await mkdir(aggregate);
  const entrypoints = { '@pragma/core': '../core', '@pragma/interpreter': '../interpreter',
    '@pragma/local-host': '../local-host', '@pragma/runtime-pi': '../runtime/pi' };
  await writeFile(join(aggregate, 'package.json'), JSON.stringify({
    name: '@yunbao/pragma-runtime', version: '0.0.0', private: true, type: 'module',
    dependencies: Object.fromEntries(Object.keys(entrypoints).map(name => [name, 'workspace:*'])),
  }));
  lock.importers['packages/yunbao-runtime'] = { dependencies:
    Object.fromEntries(Object.entries(entrypoints).map(([name, path]) =>
      [name, { specifier: 'workspace:*', version: `link:${path}` }])),
  };
  await writeFile(lockFile, yaml.stringify(lock));
  execFileSync('corepack', ['pnpm', '--filter', '@yunbao/pragma-runtime', 'deploy', '--prod', '--offline', '--ignore-scripts',
    join(staging, 'sdk')], { cwd: input, env, stdio: 'inherit' });
  await rm(input, { recursive: true });
  await mkdir(join(staging, 'bin'));
  await cp(node, join(staging, 'bin/node'));
  await cp(nodeLicense, join(staging, 'LICENSE.node'));
  await mkdir(join(staging, 'pragma'));
  const vendor = join(repo, 'vendor/pragma');
  const upstream = JSON.parse(await readFile(join(vendor, 'UPSTREAM.json'), 'utf8'));
  for (const name of ['UPSTREAM.json', 'LICENSE', 'NOTICE', 'TRADEMARKS.md', 'patches', upstream.archive]) {
    await cp(join(vendor, name), join(staging, 'pragma', name), { recursive: true });
  }
  await cp(join(vendor, 'host'), join(staging, 'host'), { recursive: true });
  await cp(join(repo, 'scripts/pragma-mission-source.mjs'), join(staging, 'host/pragma-mission-source.mjs'));

  async function checkLinks(path) {
    const info = await lstat(path);
    if (info.isSymbolicLink()) {
      const actual = await realpath(path);
      const location = relative(staging, actual);
      if (location === '..' || location.startsWith('../') || isAbsolute(location)) {
        throw new Error(`Runtime symlink escapes the bundle: ${relative(staging, path)}`);
      }
    } else if (info.isDirectory()) {
      for (const name of await readdir(path)) await checkLinks(join(path, name));
    }
  }
  await checkLinks(staging);
  // No PATH/global module/actual Home dependency. The bootstrap is already in
  // the deployment root, not imported from this checkout or fixture scripts.
  const report = JSON.parse(execFileSync(join(staging, 'bin/node'), [join(staging, 'host/check-runtime.mjs')], {
    cwd: staging, encoding: 'utf8', timeout: 30_000,
    env: { ...env, PATH: '', HOME: probeHome, NODE_PATH: '', NODE_OPTIONS: '' },
  }));
  await rename(staging, target);
  process.stdout.write(`${JSON.stringify({ target, ...report })}\n`);
} finally {
  await rm(staging, { recursive: true, force: true });
  await rm(probeHome, { recursive: true, force: true });
}

/** Import/constructor diagnostic only: never select default Memory or secrets,
 * start a model, bind a Mission, or write user data. Not a production run facade.
 */
import assert from 'node:assert/strict';
import { readFile, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPragmaSdk } from './sdk.mjs';
import { createWorkmethodProject } from './project-store.mjs';
import { createWorkmethodAuthoring } from './project-authoring.mjs';

const bundle = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sdk = await loadPragmaSdk({ bundle });
const requireSdk = createRequire(join(bundle, 'sdk/package.json'));
const corePath = await realpath(requireSdk.resolve('@pragma/core'));
for (const name of ['@pragma/local-host', '@pragma/runtime-pi']) {
  const entry = requireSdk.resolve(name);
  assert.equal(await realpath(createRequire(entry).resolve('@pragma/core')), corePath,
    `${name} must consume the same original Core instance`);
}
for (const value of [sdk.core.defineExpert, sdk.core.defineExpertTeam,
  sdk.core.StoredExecutionView, sdk.host.createLocalHostMissionController,
  sdk.host.createLocalHostCoreStores, sdk.nodeApplication.createLocalHostNodeApplication,
  sdk.pi.createPiRuntime, sdk.parseFrontmatter, sdk.interpreter.PragmaProjectService,
  createWorkmethodProject, createWorkmethodAuthoring,
  sdk.builtInAgents.createPragmaManagementTools]) assert.equal(typeof value, 'function');
assert.ok(['pragma/v5', 'pragma/v6'].includes(sdk.ast.PRAGMA_DSL_WRITE_API_VERSION));
assert.equal(typeof sdk.z.object, 'function');
const runtime = sdk.pi.createPiRuntime({ resourcePolicy: {
  explicitOnly: true, agentDir: join(bundle, 'unused-pi-config'),
} });
assert.equal(runtime.descriptor.id, 'cloud-pi-agent');
const upstream = JSON.parse(await readFile(join(bundle, 'pragma/UPSTREAM.json'), 'utf8'));
process.stdout.write(`${JSON.stringify({ node: process.version, platform: process.platform,
  arch: process.arch, upstream: upstream.revision, runtime: runtime.descriptor.id,
  imports: ['core', 'interpreter', 'local-host', 'runtime-pi', 'project-store', 'project-authoring', 'built-in-agents'],
  sharedCore: true,
  // This diagnostic did not open a model/native session. Feature readiness is
  // still the original descriptor; importing cannot certify provider support.
  modelsStarted: 0 })}\n`);

/** Opt-in regression against the packaged PI dependency, with local HTTP only. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire, findPackageJSON } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

const bundle = process.env.YUNBAO_PRAGMA_BUNDLE;
assert.ok(bundle, 'Select the actual packaged runtime with YUNBAO_PRAGMA_BUNDLE.');
const requireSdk = createRequire(join(bundle, 'sdk/package.json'));
const piEntry = requireSdk.resolve('@pragma/runtime-pi');
const agentManifest = findPackageJSON('@earendil-works/pi-coding-agent', pathToFileURL(piEntry));
const { Agent, Pool } = createRequire(agentManifest)('undici');

test('packaged PI transport retains TLS verification callbacks for per-origin connections', async t => {
  // GHSA-2m5v-pch6-74hx: JSON cloning discarded function-valued tls options.
  // Exercise dispatch to a real local origin and inspect the security options
  // passed to its Pool; no external server, credentials or disabled verification.
  const server = createServer((_req, res) => res.end('ok'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const checkServerIdentity = () => new Error('Certificate rejected by host policy');
  const ca = Buffer.from('host-provided-certificate');
  let factories = 0;
  const agent = new Agent({
    tls: { checkServerIdentity, ca },
    factory(origin, options) {
      factories++;
      assert.equal(options.tls.checkServerIdentity, checkServerIdentity);
      assert.equal(options.tls.ca, ca);
      return new Pool(origin, options);
    },
  });
  // Register before dispatch so the failing old dependency also releases resources.
  t.after(() => agent.destroy());
  const response = await agent.request({
    origin: `http://127.0.0.1:${server.address().port}`, path: '/', method: 'GET',
  });
  assert.equal(await response.body.text(), 'ok');
  assert.equal(factories, 1);
  await agent.close();
});

/** Original cache maintenance during actual import reads, in the test-only Home. */
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
let text = '';
for await (const chunk of process.stdin) text += chunk;
const input = JSON.parse(text);
const module = path => import(pathToFileURL(join(input.bundle, path)).href);
const { loadPragmaSdk } = await module('host/sdk.mjs');
const sdk = await loadPragmaSdk({ bundle: input.bundle });
const { createWorkmethodProject } = await module('host/project-store.mjs');
const { importWorkmethodBundle } = await module('host/bundle-import.mjs');
const { exportWorkmethodBundle } = await module('host/project-bundle.mjs');
const owner = createWorkmethodProject({ sdk, pragmaHome: input.pragmaHome });
const read = owner.repository.readFiles;
let readsDuringMaintenance = 0;
owner.repository.readFiles = async location => {
  await sdk.core.clearRebuildableCache(new sdk.core.PragmaPaths({ pragmaHome: input.pragmaHome }));
  const files = await read(location);
  assert.ok(files.has('pragma.yaml'));
  readsDuringMaintenance++;
  return files;
};
const firstRequest = { operation: 'bundle-import', bytes: input.bytes, baseRevision: 0,
  publicationId: randomUUID(), conflicts: [], externalRoles: [] };
const first = await importWorkmethodBundle(sdk, owner, firstRequest);
const review = await importWorkmethodBundle(sdk, owner, { ...firstRequest, operation: 'bundle-import-review', baseRevision: 1 });
const request = { ...firstRequest, baseRevision: 1, publicationId: randomUUID(),
  conflicts: review.conflicts.map(item => ({ resourceRef: item.ref, action: 'copy', localRefs: [...new Set(item.matches.map(match => match.localRef))] })) };
const second = await importWorkmethodBundle(sdk, owner, request);
assert.deepEqual(await importWorkmethodBundle(sdk, owner, firstRequest), first);
let revision = 2;
if (input.binary) {
  // Ordinary authoring must retain all existing artifacts, not only import.
  owner.repository.readFiles = read;
  const expert = second.snapshot.resources.find(item => `expert:${item.metadata.id}` === second.roots[0]);
  const edited = await owner.service.applyChangeSet({ projectId: owner.projectId, changeSet: { baseRevision: 2,
    upserts: [{ ...expert, spec: { ...expert.spec, instructions: 'Review imported source files without changing them.' } }] } });
  revision = edited.revision;
  await sdk.core.clearRebuildableCache(new sdk.core.PragmaPaths({ pragmaHome: input.pragmaHome }));
}
const exported = await exportWorkmethodBundle(sdk, owner, { revision, ref: second.roots[0], roles: [] });
const location = await owner.repository.getRevision(owner.projectId, revision);
const files = await owner.repository.withCheckout(location, read);
const evidence = [...files].filter(([path]) => path.endsWith('selected.md'));
assert.equal(evidence.length, 2);
assert.ok(evidence.every(([, contents]) => contents.toString() === 'ORIGINAL_SELECTED_EVIDENCE'));
assert.ok([...files.keys()].every(path => !path.endsWith('unselected.md')));
assert.equal(second.snapshot.resources.filter(item => item.kind === 'Expert').length, 2);
assert.ok(second.snapshot.resources.filter(item => item.kind === 'Expert').every(item => item.spec.yunbaoRole.future === true));
assert.ok(readsDuringMaintenance >= 4);
const attachments = [...files].filter(([path]) => path.endsWith('figure.png') || path.endsWith('data.csv'))
  .map(([path, contents]) => [path, Buffer.from(contents).toString('base64')]);
process.stdout.write(JSON.stringify({ exported, readsDuringMaintenance, evidence, attachments, revision }));

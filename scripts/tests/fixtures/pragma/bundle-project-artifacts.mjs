/** Selected-revision artifact fixture via the original Project publication API. */
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
let text = '';
for await (const chunk of process.stdin) text += chunk;
const input = JSON.parse(text);
const { loadPragmaSdk } = await import(pathToFileURL(join(input.bundle, 'host/sdk.mjs')).href);
const sdk = await loadPragmaSdk({ bundle: input.bundle });
const { createWorkmethodProject } = await import(pathToFileURL(join(input.bundle, 'host/project-store.mjs')).href);
const { service, projectId } = createWorkmethodProject({ sdk, pragmaHome: input.pragmaHome });
const resource = (kind, name, spec) => ({ apiVersion: sdk.ast.PRAGMA_DSL_WRITE_API_VERSION, kind,
  metadata: { id: sdk.core.generatePragmaResourceId(), name, description: name, tags: [] }, spec });
const ref = sdk.ast.canonicalPragmaResourceRef;
const context = resource('ContextStore', 'Selected evidence', {
  adapter: 'pragma.context.file@v1', config: { source: { type: 'project', path: 'evidence/selected.md' } },
});
const unrelated = resource('ContextStore', 'Unselected private content', {
  adapter: 'pragma.context.file@v1', config: { source: { type: 'project', path: 'unselected.md' } },
});
const method = resource('Capability', 'Native method', { adapter: 'pragma.capability.host@v1',
  binding: 'binding:fixture.native-method', config: { key: 'native/method' } });
const expert = resource('Expert', 'Artifact reader', { scope: 'Inspect selected evidence', instructions: 'Read evidence.',
  contextStores: [{ ref: ref(context), namespace: 'evidence', required: true }],
  capabilities: [{ ref: ref(method), kind: 'skill' }],
  yunbaoRole: { future: true } });
const resources = [context, unrelated, expert, method];
const artifacts = new Map([['evidence/selected.md', 'ORIGINAL_SELECTED_EVIDENCE'], ['unselected.md', 'UNSELECTED_PRIVATE_EVIDENCE']]);
if (input.binary) {
  const attachments = new Map([
    ['evidence/figure.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGfoAAAAASUVORK5CYII=', 'base64')],
    ['evidence/data.csv', Buffer.from('\uFEFF课题,状态\r\nA,待验证\r\n', 'utf8')],
  ]);
  for (const [path, bytes] of attachments) {
    const attachment = resource('ContextStore', path, {
      adapter: 'pragma.context.file@v1', config: { source: { type: 'project', path } },
    });
    resources.push(attachment);
    expert.spec.contextStores.push({ ref: ref(attachment), namespace: path.endsWith('.png') ? 'figure' : 'data', required: false });
    artifacts.set(path, bytes);
  }
}
await service.publish({ projectId, expectedRevision: 0, resources, artifacts });
artifacts.set('evidence/selected.md', 'LATER_SELECTED_EVIDENCE');
if (input.binary) artifacts.set('evidence/figure.png', Buffer.from('LATER_IMAGE_MUST_NOT_BE_EXPORTED'));
await service.publish({ projectId, expectedRevision: 1, resources, artifacts });
process.stdout.write(JSON.stringify({ projectId, revision: 1, ref: ref(expert) }));

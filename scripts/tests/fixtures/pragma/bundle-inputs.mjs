/** Produce semantically invalid inputs with VALID native ZIP indexes. The test
 * must distinguish schema/YAML errors from checksum corruption or Host failure. */
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
let text = '';
for await (const chunk of process.stdin) text += chunk;
const input = JSON.parse(text);
const { loadPragmaSdk } = await import(pathToFileURL(join(input.bundle, 'host/sdk.mjs')).href);
const sdk = await loadPragmaSdk({ bundle: input.bundle });
const decoded = await sdk.interpreter.decodePragmaBundle({ kind: 'bytes', bytes: Buffer.from(input.bytes, 'base64') });
const { bundleFingerprint, files: fileIndex, ...manifest } = decoded.manifest;
const result = {};
for (const [name, path, content] of [
  ['badLockYaml', 'project/pragma.lock.yaml', 'invalid: ['],
  ['badEntryYaml', 'project/pragma.yaml', 'invalid: ['],
]) {
  const files = new Map(decoded.files);
  files.delete('bundle.json');
  files.set(path, new TextEncoder().encode(content));
  result[name] = Buffer.from((await sdk.interpreter.encodePragmaBundle({ manifest, files })).bytes).toString('base64');
}
process.stdout.write(JSON.stringify(result));

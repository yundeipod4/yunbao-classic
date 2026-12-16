/** Validate with upstream directly, then make invalid inner Skill payloads
 * inside VALID native envelopes. None of these files are installed/executed. */
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
let text = '';
for await (const chunk of process.stdin) text += chunk;
const input = JSON.parse(text);
const { loadPragmaSdk } = await import(pathToFileURL(join(input.bundle, 'host/sdk.mjs')).href);
const sdk = await loadPragmaSdk({ bundle: input.bundle });
const hash = value => {
  const h = createHash('sha256');
  for (const part of Array.isArray(value) ? value : [value]) h.update(part);
  return h.digest('hex');
};
const decoded = await sdk.interpreter.decodePragmaBundle({ kind: 'bytes', bytes: Buffer.from(input.bytes, 'base64') });
const requirement = decoded.manifest.requirements.find(item => item.payload?.codec === 'pragma.skill@v1');
const prefix = requirement.payload.root + '/';
const original = new Map([...decoded.files].filter(([path]) => path.startsWith(prefix)).map(([path, bytes]) => [path.slice(prefix.length), bytes]));
const descriptor = sdk.shared.SkillBundlePayloadDescriptorSchema.parse(JSON.parse(new TextDecoder().decode(original.get('descriptor.json'))));
sdk.shared.assertValidSkillBundlePayload({ descriptor, files: original, sha256: hash, label: 'independent-upstream-validator' });
const variants = {};
for (const kind of ['missing', 'extra', 'tampered', 'descriptor', 'yaml', 'mismatch', 'whitespace', 'wrong-owner', 'wrong-kind']) {
  const payload = new Map(original);
  const changed = structuredClone(descriptor);
  if (kind === 'missing') payload.delete('files/assets/sample.bin');
  if (kind === 'extra') payload.set('files/hidden.txt', Buffer.from('undeclared'));
  if (kind === 'tampered') payload.set('files/assets/sample.bin', Buffer.from('wrong bytes'));
  if (kind === 'descriptor') changed.files[0].executable = 'yes';
  if (['yaml', 'mismatch', 'whitespace'].includes(kind)) {
    const body = kind === 'yaml' ? '---\nname: [\ndescription: broken\n---\n' : kind === 'mismatch'
      ? '---\nname: other\ndescription: other\n---\n'
      : '---\nname: "evidence: check"\ndescription: |\n  Read original\n  evidence carefully.\n---\nMETHOD_allowed\n';
    const bytes = Buffer.from(body);
    payload.set('files/SKILL.md', bytes);
    const entry = changed.files.find(file => file.path === 'SKILL.md');
    entry.sizeBytes = bytes.length;
    entry.sha256 = hash(bytes);
    changed.filesFingerprint = hash(sdk.shared.serializeSkillBundleFileManifest(changed.files));
    changed.contentHash = hash(sdk.shared.skillBundleContentHashChunks(changed.files.map(file => ({ path: file.path, contents: payload.get(`files/${file.path}`) }))));
    changed.fingerprint = hash(sdk.shared.serializeSkillBundleDefinition(changed));
    // Prove these two errors are semantic, not byte corruption.
    sdk.shared.assertValidSkillBundlePayload({ descriptor: changed, files: payload, sha256: hash, label: kind });
  }
  payload.set('descriptor.json', Buffer.from(JSON.stringify(changed)));
  const files = new Map(decoded.files);
  files.delete('bundle.json');
  for (const path of [...files.keys()]) if (path.startsWith(prefix)) files.delete(path);
  for (const [path, bytes] of payload) files.set(prefix + path, bytes);
  const { bundleFingerprint, files: index, ...manifest } = decoded.manifest;
  // Original codec's payload envelope is sorted {path,sha256}; property order
  // below is already the canonical order. Native decode independently checks it.
  const fingerprint = hash(JSON.stringify([...payload].map(([path, bytes]) => ({ path, sha256: hash(bytes) }))
    .sort((a, b) => a.path.localeCompare(b.path))));
  const exported = await sdk.interpreter.encodePragmaBundle({ files, manifest: { ...manifest,
    requirements: manifest.requirements.map(item => item.id === requirement.id
      ? { ...item, ...(kind === 'wrong-owner' ? { ownerRef: decoded.manifest.roots[0] } : {}),
        ...(kind === 'wrong-kind' ? { kind: 'runtime' } : {}),
        payload: { ...item.payload, fingerprint } } : item) } });
  await sdk.interpreter.decodePragmaBundle({ kind: 'bytes', bytes: exported.bytes });
  variants[kind] = Buffer.from(exported.bytes).toString('base64');
}
process.stdout.write(JSON.stringify(variants));

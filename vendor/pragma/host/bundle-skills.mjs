/** Native pragma.skill@v1 payloads. Format, fingerprints and validation come
 * from Pragma shared/skill-bundle.schema, not a Yunbao archive format.
 * Reference: Desktop pragma-bundle-service, pqpo/pragma 5232703. */
import { createHash } from 'node:crypto';

const fail = message => Object.assign(new Error(message), { status: 422, code: 'BUNDLE_SKILL_PAYLOAD_INVALID' });
const sha256 = value => {
  const hash = createHash('sha256');
  for (const part of Array.isArray(value) ? value : [value]) hash.update(part);
  return hash.digest('hex');
};

// Absorb upstream bfe512f's actual YAML parser fix without upgrading the SDK
// or using regex to interpret quoted/multiline metadata. Preserve all body bytes.
function metadata(sdk, bytes, label) {
  const lines = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/u, '').split(/\r?\n/u);
  const closing = lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---');
  if (lines[0]?.trimEnd() !== '---' || closing < 0) throw fail(`${label}: SKILL.md 缺少 YAML frontmatter。`);
  const value = sdk.interpreter.parsePragmaYaml(lines.slice(1, closing).join('\n'));
  return sdk.z.object({ name: sdk.z.string().trim().min(1).max(120),
    description: sdk.z.string().trim().min(1).max(500) }).parse(value);
}

export function createSkillPayload(sdk, input, assetKey) {
  try {
    const files = new Map();
    const entries = input.files.map(file => {
      if (files.has(`files/${file.path}`)) throw fail(`重复方法文件：${file.path}`);
      const bytes = Buffer.from(file.content, 'base64');
      files.set(`files/${file.path}`, bytes);
      return { path: file.path, sizeBytes: bytes.length, sha256: sha256(bytes), executable: file.executable };
    });
    const { name, description } = metadata(sdk, files.get('files/SKILL.md'), input.key);
    const definition = { name, description, entryPath: 'SKILL.md',
      contentHash: sha256(sdk.shared.skillBundleContentHashChunks(entries.map(file =>
        ({ path: file.path, contents: files.get(`files/${file.path}`) })))) };
    const descriptor = sdk.shared.SkillBundlePayloadDescriptorSchema.parse({ ...definition,
      schemaVersion: 'pragma.skill-bundle-payload/v1', assetKey, files: entries,
      filesFingerprint: sha256(sdk.shared.serializeSkillBundleFileManifest(entries)),
      fingerprint: sha256(sdk.shared.serializeSkillBundleDefinition(definition)),
    });
    files.set('descriptor.json', Buffer.from(JSON.stringify(descriptor)));
    sdk.shared.assertValidSkillBundlePayload({ descriptor, files, sha256, label: input.key });
    return { codec: 'pragma.skill@v1', files };
  } catch (error) { throw fail(`方法 ${input.key}：${error.message}`); }
}

/** Metadata only. Inspection never installs, executes or returns file bodies. */
export function inspectSkillPayloads(sdk, decoded, resources) {
  return decoded.manifest.requirements.filter(item => item.payload?.codec === 'pragma.skill@v1').map(requirement => {
    try {
      if (requirement.kind !== 'binding' || !resources.some(item => item.kind === 'Capability'
        && sdk.ast.canonicalPragmaResourceRef(item) === requirement.ownerRef)) {
        throw fail('Skill payload 必须属于原 Capability 绑定依赖。');
      }
      const consumers = resources.filter(item => item.kind === 'Expert')
        .flatMap(item => item.spec.capabilities.filter(binding => binding.ref === requirement.ownerRef));
      // A standalone upstream Skill root need not have an Expert consumer.
      if (consumers.some(binding => binding.kind !== 'skill')) throw fail('Skill payload 的用途与专家能力引用不一致。');
      const prefix = `${requirement.payload.root}/`;
      const files = new Map([...decoded.files].filter(([path]) => path.startsWith(prefix))
        .map(([path, bytes]) => [path.slice(prefix.length), bytes]));
      const descriptor = sdk.shared.SkillBundlePayloadDescriptorSchema.parse(JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(files.get('descriptor.json'))));
      sdk.shared.assertValidSkillBundlePayload({ descriptor, files, sha256, label: requirement.id });
      const actual = metadata(sdk, files.get('files/SKILL.md'), requirement.id);
      // bfe512f treats description whitespace as formatting. Comparison only:
      // keep both original bytes and descriptor metadata/fingerprints intact.
      if (actual.name !== descriptor.name || actual.description.replace(/\s+/gu, '') !== descriptor.description.replace(/\s+/gu, '')) {
        throw fail('SKILL.md 的名称／描述与包内声明不一致。');
      }
      return { requirementId: requirement.id, ownerRef: requirement.ownerRef, codec: requirement.payload.codec,
        name: descriptor.name, description: descriptor.description, files: descriptor.files,
        totalBytes: descriptor.files.reduce((sum, file) => sum + file.sizeBytes, 0) };
    } catch (error) { throw fail(`方法依赖 ${requirement.id}：${error.message}`); }
  });
}

/** Explicit byte transfer to the existing capability-pack installer. The same
 * native decoder/inspector must have accepted this immutable archive first. */
export function selectedSkillPayloads(sdk, decoded, resources, selections, limits) {
  const ids = sdk.z.array(sdk.z.string().min(1)).min(1).parse(selections);
  const inspected = inspectSkillPayloads(sdk, decoded, resources);
  if (new Set(ids).size !== ids.length || ids.some(id => !inspected.some(item => item.requirementId === id))) {
    throw fail('仅可安装包内明确选择的 Skill 依赖，不能重复或按名称替换。');
  }
  const selected = ids.map(id => inspected.find(item => item.requirementId === id));
  if (selected.reduce((sum, item) => sum + item.totalBytes, 0) > limits.maxUnpackedBytes
      || selected.reduce((sum, item) => sum + item.files.length, 0) > limits.maxFiles) {
    throw fail('所选方法物化总量超过原生包的文件／字节上限。');
  }
  return ids.map(id => {
    const item = inspected.find(value => value.requirementId === id);
    const requirement = decoded.manifest.requirements.find(value => value.id === id);
    return { ...item, files: item.files.map(file => ({ path: file.path, executable: file.executable,
      content: Buffer.from(decoded.files.get(`${requirement.payload.root}/files/${file.path}`)).toString('base64') })) };
  });
}

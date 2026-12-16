/** Native Capability revisions behind Yunbao's accepted exact catalog keys.
 * The existing Mission acceptance event owns pins; no second task/role store.
 */
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

function skillStoreOptions(native, pragmaHome) {
  const unsupported = async () => { throw new Error('Task Skill reads cannot mutate capabilities or credentials.'); };
  const credentials = { get: async () => undefined, pending: async () => undefined,
    overlay: () => ({ get: async () => undefined }), prepareMany: unsupported,
    setMany: unsupported, activate: unsupported, finalize: unsupported,
    rollback: unsupported, removeCapability: unsupported, fingerprint: unsupported };
  return { capabilitiesPath: join(pragmaHome, 'data/capabilities'), credentials,
    verify: native.createCapabilityVerifier(credentials),
    mutations: { publish: unsupported, publishHealth: unsupported, mutate: unsupported },
    isReferenced: unsupported };
}

/** Explicit preview of a successful read's accepted revision. No active registry,
 * current revision, credentials, publication recovery or execution is consulted. */
export async function readTaskSkillFile({ sdk, pragmaHome, skill, path }) {
  const pin = skill.nativeRevision;
  if (!pin || pin.capabilityId !== sdk.core.derivePragmaResourceId(`yunbao:capability:skill:${skill.key}`)) {
    throw new Error('This Skill read has no original content revision; current content was not substituted.');
  }
  const native = await sdk.loadDeployment();
  const store = native.createCapabilityStore(skillStoreOptions(native, pragmaHome));
  const capability = await store.get(pin.capabilityId, pin.revision);
  const payload = await store.skillFilesPath(pin.capabilityId, pin.revision);
  if (capability.definition.contentHash !== pin.contentHash
    || await native.hashSkillDirectoryContent(payload) !== pin.contentHash) {
    throw new Error(`Original Skill revision payload is missing or damaged: ${skill.key}@${pin.revision}`);
  }
  return await store.getSkillFile({ id: pin.capabilityId, revision: pin.revision, path });
}

export async function pinTaskSkills({ sdk, pragmaHome, binding, restoring = false }) {
  const members = [...(binding.coordinator ? [binding.coordinator] : []), ...binding.members];
  if (!members.some(member => member.skills.length)) return;
  // Explicit previous-bundle regression support for SDK 5232703. Never let
  // that SDK reinterpret a newer accepted content revision as a live path.
  if (!sdk.builtInAgents.builtInSkill) {
    if (members.some(member => member.skills.some(skill => skill.nativeRevision))) {
      throw new Error('The selected SDK cannot read this task\'s native Skill revisions.');
    }
    return;
  }
  // Pre-revision Missions accepted exact live paths. Preserve that existing
  // contract on upgrade; do not publish today's bytes as a historical revision.
  // A partially missing new pin still falls through to the strict checks below.
  if (restoring && members.every(member => member.skills.every(skill =>
    skill.nativeRevision === undefined && skill.sourcePath === undefined))) return;
  const native = await sdk.loadDeployment();
  // Skills carry no credentials. Reuse the native coordinator with a read-only
  // empty credential port; do not install a separate credential backend.
  const paths = new sdk.core.PragmaPaths({ pragmaHome });
  const project = native.createPragmaProjectStore({ projectsPath: paths.projectsRoot(),
    objectsPath: paths.contentObjectsRoot(), projectViewsPath: paths.projectViewsCacheRoot() });
  let coordinator;
  const options = skillStoreOptions(native, pragmaHome);
  const store = native.createCapabilityStore({ ...options, mutations: { ...options.mutations,
    publish: input => coordinator.publish(input), publishHealth: input => coordinator.publishHealth(input) } });
  coordinator = native.createCapabilityRevisionCoordinator({ journalRoot: join(pragmaHome, 'state/capability-mutations'),
    capabilities: store, project, credentials: options.credentials,
    systemExperts: { listResources: () => [], list: () => [], get: () => undefined } });
  await coordinator.recover();
  const accepted = new Map();
  for (const member of members) for (const skill of member.skills) {
    const id = sdk.core.derivePragmaResourceId(`yunbao:capability:skill:${skill.key}`);
    let capability;
    if (restoring) {
      if (!skill.nativeRevision || skill.nativeRevision.capabilityId !== id) {
        throw new Error(`Original Skill revision was not saved for ${skill.key}; start a new task instead of substituting current content.`);
      }
      capability = await store.get(id, skill.nativeRevision.revision);
      if (capability.definition.contentHash !== skill.nativeRevision.contentHash) {
        throw new Error(`Original Skill revision changed: ${skill.key}`);
      }
    } else if (accepted.has(skill.key)) {
      const previous = accepted.get(skill.key);
      if (skill.path !== previous.sourcePath) throw new Error(`Conflicting accepted Skill sources: ${skill.key}`);
      capability = previous.capability;
    } else {
      // Native import is atomic but has no keyed create/update transaction.
      // Serialize competing first tasks with Core's existing file lock. The
      // native coordinator still owns publication, CAS and recovery.
      const lockRoot = join(pragmaHome, 'state/skill-acceptance');
      await mkdir(lockRoot, { recursive: true });
      capability = await sdk.core.withFileLock(join(lockRoot, `${id}.lock`), async () => {
        const source = dirname(skill.path);
        const currentTree = await native.scanSkillWorkingTree(source);
        const executablePaths = currentTree.entries.filter(entry => entry.executable).map(entry => entry.path);
        if (!await store.exists(id)) {
          const imported = await store.importSkill({ sourcePath: source, name: skill.key.split('/').at(-1),
            description: `Accepted method ${skill.key}` }, { id, executablePaths });
          if ((await native.scanSkillWorkingTree(await store.skillFilesPath(id, 1))).hash !== currentTree.hash) {
            throw new Error(`Skill source changed during acceptance: ${skill.key}`);
          }
          return imported;
        }
        const current = await store.get(id);
        const previousTree = await native.scanSkillWorkingTree(await store.skillFilesPath(id, current.manifest.latestRevision));
        if (previousTree.hash === currentTree.hash) return current;
        return await store.publishSkillRevisionCandidate({ id, baseRevision: current.manifest.latestRevision,
          baseContentHash: current.definition.contentHash, sourcePath: source,
          candidateContentHash: currentTree.hash, executablePaths });
      });
      accepted.set(skill.key, { sourcePath: skill.path, capability });
    }
    const revision = capability.manifest.latestRevision;
    const payload = await store.skillFilesPath(id, revision);
    // Native reader validates the record, not its payload. Verify the original
    // native content identity before exposing any bytes to compiler/Python.
    if (await native.hashSkillDirectoryContent(payload) !== capability.definition.contentHash) {
      throw new Error(`Original Skill revision payload is missing or damaged: ${skill.key}@${revision}`);
    }
    skill.nativeRevision = { capabilityId: id, revision, contentHash: capability.definition.contentHash };
    skill.sourcePath ??= skill.path;
    skill.path = join(payload, 'SKILL.md');
  }
}

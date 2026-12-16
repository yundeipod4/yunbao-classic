/** Adapted from pqpo/pragma 5232703, Desktop bundles/pragma-bundle-resources.ts.
 * Original conflict semantics; SDK owns ref rewriting. Copy IDs use the original
 * derivePragmaResourceId with this publication identity so retries are stable.
 * Copyright The Pragma Authors. See ../LICENSE and ../NOTICE. */
export function findBundleConflicts(sdk, imported, local) {
  const refOf = sdk.ast.canonicalPragmaResourceRef;
  const normalize = sdk.ast.normalizePragmaResourceName;
  return imported.flatMap(resource => {
    const ref = refOf(resource);
    const sameIdentity = local.find(candidate => refOf(candidate) === ref);
    const sameNames = local.filter(candidate => candidate.kind === resource.kind
      && normalize(candidate.metadata.name) === normalize(resource.metadata.name) && refOf(candidate) !== ref);
    const matches = [
      ...(sameIdentity ? [{ kind: 'identity', localRef: refOf(sameIdentity), localName: sameIdentity.metadata.name }] : []),
      ...sameNames.map(candidate => ({ kind: 'name', localRef: refOf(candidate), localName: candidate.metadata.name })),
    ];
    if (!matches.length) return [];
    const updateAllowed = new Set(matches.map(match => match.localRef)).size === 1;
    return [{ ref, resourceKind: resource.kind, importedName: resource.metadata.name, matches, updateAllowed,
      ...(!updateAllowed ? { updateBlockedReason: '导入身份与名称匹配不同对象，请另存副本。' } : {}) }];
  });
}

export function resolveBundleIdentities(sdk, resources, local, resolutions, publicationId) {
  const refOf = sdk.ast.canonicalPragmaResourceRef;
  const normalize = sdk.ast.normalizePragmaResourceName;
  const conflicts = findBundleConflicts(sdk, resources, local);
  const conflictByRef = new Map(conflicts.map(conflict => [conflict.ref, conflict]));
  const actions = new Map(resolutions.map(resolution => [resolution.resourceRef, resolution.action]));
  if (actions.size !== resolutions.length || conflicts.some(conflict => !actions.has(conflict.ref))
      || resolutions.some(resolution => !conflictByRef.has(resolution.resourceRef))) {
    throw new Error('请对每项冲突明确选择一个导入动作。');
  }
  for (const choice of resolutions) {
    const targets = [...new Set(conflictByRef.get(choice.resourceRef).matches.map(item => item.localRef))].sort();
    if (JSON.stringify(targets) !== JSON.stringify([...choice.localRefs].sort())) {
      throw new Error('审阅的冲突目标已变化，请重新检查；未按同名对象替换。');
    }
  }
  const usedIds = new Set([...local, ...resources].map(resource => resource.metadata.id));
  const usedNames = new Set([...local, ...resources.filter(resource => actions.get(refOf(resource)) !== 'copy')]
    .map(resource => `${resource.kind}\0${normalize(resource.metadata.name)}`));
  return resources.flatMap(resource => {
    const ref = refOf(resource), action = actions.get(ref), conflict = conflictByRef.get(ref);
    if (!conflict) return [];
    if (action === 'update' || action === 'keep_local') {
      if (!conflict.updateAllowed) throw new Error(conflict.updateBlockedReason);
      const target = local.find(candidate => refOf(candidate) === conflict.matches[0].localRef);
      return [{ sourceRef: ref, targetId: target.metadata.id }];
    }
    if (action !== 'copy') throw new Error('未知的导入冲突处理动作。');
    let ordinal = 0, id;
    do { id = sdk.core.derivePragmaResourceId(`yunbao:bundle-copy:${publicationId}:${ref}:${ordinal++}`); }
    while (usedIds.has(id));
    usedIds.add(id);
    let name = resource.metadata.name;
    ordinal = 1;
    while (usedNames.has(`${resource.kind}\0${normalize(name)}`)) {
      const suffix = ordinal === 1 ? ' (copy)' : ` (copy ${ordinal})`;
      const key = { Expert: 'expert', ExpertTeam: 'expertTeam', Flow: 'flow', Capability: 'capability',
        ContextStore: 'contextStore', Automation: 'automation' }[resource.kind] ?? 'defaultMetadata';
      const available = sdk.shared.PRAGMA_TEXT_LIMITS[key].name - suffix.length;
      const prefix = key === 'defaultMetadata' ? resource.metadata.name.slice(0, available).replace(/[\uD800-\uDBFF]$/, '')
        : sdk.shared.truncatePragmaUnicode(resource.metadata.name, available);
      name = `${prefix}${suffix}`;
      ordinal++;
    }
    usedNames.add(`${resource.kind}\0${normalize(name)}`);
    return [{ sourceRef: ref, targetId: id, targetName: name }];
  });
}

/** One ordered preference list, separate from selected roles and accepted tasks.
 * Project references follow Pragma HomeFavorites; task bindings are never favorites. */
export type ExpertShortcut = { kind: 'expert'; id: string }
  | { kind: 'project-expert'; projectId: 'workmethods'; ref: string }
  | { kind: 'team'; projectId: 'workmethods'; ref: string };

export function expertShortcutKey(target: ExpertShortcut): string {
  return JSON.stringify(target.kind === 'expert' ? [target.kind, target.id] : [target.kind, target.projectId, target.ref]);
}

/** At the preferences transport boundary; malformed responses are not empty lists. */
export function readExpertShortcuts(value: unknown): ExpertShortcut[] {
  if (!Array.isArray(value)) throw new Error('常用列表读取失败，请重新加载。');
  const result = new Map<string, ExpertShortcut>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('常用资源身份无效。');
    let target: ExpertShortcut;
    if (item.kind === 'expert' && typeof item.id === 'string' && item.id && item.id === item.id.trim()
      && Object.keys(item).length === 2) target = { kind: 'expert', id: item.id };
    else if ((item.kind === 'team' || item.kind === 'project-expert') && item.projectId === 'workmethods' && typeof item.ref === 'string'
      && (item.kind === 'team' ? /^team:[0-9a-hjkmnp-tv-z]{16}$/u : /^expert:[0-9a-hjkmnp-tv-z]{16}$/u).test(item.ref) && Object.keys(item).length === 3) {
      target = { kind: item.kind, projectId: item.projectId, ref: item.ref };
    } else throw new Error('常用资源身份无效。');
    result.set(expertShortcutKey(target), target);
  }
  return [...result.values()];
}

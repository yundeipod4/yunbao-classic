import type { Agent, YunbaoRunSnapshotInput } from '../types';
import { expertMethodIssue, expertShortcutKey, type ExpertDefinition, type ExpertShortcut, type ExpertTeamLibrary, type ExpertNoteSelection, type TaskNoteMaterial, type SavedExpertTeam, type ProjectExpert } from '@yunbao/workstation-shared-types';
import type { ExpertTeamDraft, ExpertTeamSubmission } from './composerTypes';
import type { ScannedSkill } from './skillsApi';
// Compatibility export for existing UI consumers; the implementation is shell-neutral.
export { expertMethodIssue } from '@yunbao/workstation-shared-types';

export function sameProjectRevision(left?: SavedExpertTeam['source'], right?: SavedExpertTeam['source']): boolean {
  return Boolean(left && right && left.projectId === right.projectId && left.ref === right.ref && left.revision === right.revision);
}

/** Keep the coordinator in slot zero, even while the selected revision is loading. */
export function draftExperts(controls: ExpertControls, library = controls.teamLibrary) {
  const task = controls.teamTask;
  if (task?.executorKind === 'flow' || Boolean(task?.builtin) || (!task && controls.runtimeSource)) return [];
  const ids = task ? [task.coordinator.expertId, ...task.members.map(role => role.expertId)] : [controls.selectedId];
  return ids.map(id => {
    const source = task?.source;
    if (source && (task.executorKind === 'expert' || id?.startsWith(`pragma:${source.projectId}:expert:`))) {
      return library?.experts?.find(agent => agent.id === id && agent.projectSource.projectId === source.projectId
        && agent.projectSource.revision === source.revision
        && (task.executorKind !== 'expert' || agent.projectSource.ref === source.ref));
    }
    return controls.agents.find(agent => agent.profileKind === 'expert' && agent.id === id);
  });
}

/** Reading projections of explicit Markdown chapters, not another summary or model call. */
export function expertDefinitionSections(agent: Pick<Agent, 'markdownDoc'>): Partial<Record<'purpose' | 'approach' | 'verification', string>> {
  const sections: { title: string; lines: string[] }[] = [];
  let chapter: typeof sections[number] | null = null;
  let fence = '';
  for (const line of agent.markdownDoc.split('\n')) {
    const delimiter = line.match(/^\s*(`{3,}|~{3,})/u)?.[1];
    const inCode = Boolean(fence);
    if (delimiter && !fence) fence = delimiter;
    else if (delimiter && delimiter[0] === fence[0] && delimiter.length >= fence.length) fence = '';
    const heading = !inCode && !delimiter ? line.match(/^(#{1,2})\s+(.+)$/u) : null;
    if (heading) {
      chapter = heading[1] === '##' ? { title: heading[2], lines: [] } : null;
      if (chapter) sections.push(chapter);
    } else chapter?.lines.push(line);
  }
  const result: ReturnType<typeof expertDefinitionSections> = {};
  for (const { title, lines } of sections) {
    const content = lines.join('\n').trim();
    if (!content) continue;
    const key = /适用|任务范围|能帮|用途/u.test(title) ? 'purpose'
      : /验证|核对|验收|证据/u.test(title) ? 'verification'
        : /判断|工作方式|经验方法|阶段推进|最佳实践/u.test(title) ? 'approach' : null;
    if (key) result[key] = result[key] ? `${result[key]}\n\n### ${title.trim()}\n${content}` : content;
  }
  return result;
}

export function filterExperts<T extends ExpertDefinition>(agents: readonly T[], query: string, favoritesOnly: boolean, favorites: readonly string[]): T[] {
  const text = query.trim().toLocaleLowerCase();
  return agents.filter(agent => agent.profileKind === 'expert'
    && (!favoritesOnly || favorites.includes(agent.id))
    && (!text || [agent.name, agent.description, ...(agent.tags ?? []), ...(agent.examplePrompts ?? []),
      'projectSource' in agent ? agent.scope : ''].join(' ').toLocaleLowerCase().includes(text)));
}

export function projectExpertShortcut(expert: ProjectExpert): Extract<ExpertShortcut, { kind: 'project-expert' }> {
  return { kind: 'project-expert', projectId: expert.projectSource.projectId, ref: expert.projectSource.ref };
}

export function expertIsFavorite(controls: Pick<ExpertControls, 'favoriteIds' | 'shortcuts'>, expert: ExpertDefinition): boolean {
  return 'projectSource' in expert
    ? Boolean(controls.shortcuts?.some(item => expertShortcutKey(item) === expertShortcutKey(projectExpertShortcut(expert))))
    : controls.favoriteIds.includes(expert.id);
}

export function projectExpertShortcutIssue(controls: ExpertControls, expert?: ExpertDefinition): string | null {
  if (controls.teamsLoading) return '正在读取专家…';
  if (controls.teamLibraryError) return '专家读取失败，请刷新后重试';
  if (!expert || !('projectSource' in expert)) return '专家已删除或不在当前库中';
  if (!controls.onPrepareProjectExpert) return '当前不能准备专家任务';
  return expert.configurationIssue ?? expertMethodIssue(expert, controls.skillKeys);
}

/** Same resource ordering for Home and Dock, never a second favorite store. */
export function workMethodMenuEntries(
  controls: Pick<ExpertControls, 'agents' | 'favoriteIds' | 'shortcuts' | 'teamLibrary'>,
  selectedId?: string | null,
) {
  const shortcuts: ExpertShortcut[] = controls.shortcuts ?? controls.favoriteIds.map(id => ({ kind: 'expert', id }));
  const targets = selectedId && !shortcuts.some(item => item.kind === 'expert' && item.id === selectedId)
    ? [{ kind: 'expert' as const, id: selectedId }, ...shortcuts] : shortcuts;
  return [...new Map(targets.map(target => [expertShortcutKey(target), target])).values()].map(target => {
    const team = target.kind === 'team' ? controls.teamLibrary?.teams.find(team => team.source.projectId === target.projectId && team.source.ref === target.ref) : undefined;
    const agent = target.kind === 'project-expert'
      ? controls.teamLibrary?.experts?.find(agent => agent.projectSource.projectId === target.projectId && agent.projectSource.ref === target.ref)
      : target.kind === 'expert' ? controls.agents.find(agent => agent.profileKind === 'expert' && agent.id === target.id)
        : [...controls.agents, ...(controls.teamLibrary?.experts ?? [])].find(agent => agent.profileKind === 'expert' && agent.id === team?.coordinatorId);
    return { key: expertShortcutKey(target), target, team, agent };
  });
}

export function teamShortcutIssue(controls: ExpertControls, team?: SavedExpertTeam): string | null {
  if (controls.teamsLoading) return '正在读取团队…';
  if (controls.teamLibraryError) return '团队读取失败，请刷新后重试';
  if (!team) return '团队已删除或不在当前库中';
  if (team.missingRefs.length) return '团队有专家不可用，请到集合修复引用';
  if (!controls.onPrepareTeam) return '当前不能准备团队任务';
  return null;
}

export interface ExpertControls {
  scope: string;
  agents: Agent[];
  favoriteIds: string[];
  shortcuts?: ExpertShortcut[];
  teamLibrary?: ExpertTeamLibrary | null;
  teamsLoading?: boolean;
  teamLibraryError?: string | null;
  onTeamLibrarySaved?: (library: ExpertTeamLibrary) => void;
  onFavoriteTeam?: (target: Extract<ExpertShortcut, { kind: 'team' }>, pinned: boolean) => Promise<void>;
  onFavoriteProjectExpert?: (target: Extract<ExpertShortcut, { kind: 'project-expert' }>, pinned: boolean) => Promise<void>;
  skillKeys: string[] | null;
  /** Existing registry labels only; binding and availability still use exact keys. */
  skillCatalog?: Pick<ScannedSkill, 'key' | 'label' | 'desc'>[];
  selectedId: string | null | undefined;
  legacyExecutionLabel?: string;
  runtimeSource?: Pick<NonNullable<YunbaoRunSnapshotInput['runtimeSource']>, 'executorKind' | 'coordinatorName'>;
  preparationStartsNewTask?: boolean;
  supportsExperts?: boolean;
  running: boolean;
  loading: boolean;
  busy: boolean;
  error: string | null;
  notice: string | null;
  disabledReason: string | null;
  teamTask?: ExpertTeamDraft;
  teamSubmission?: ExpertTeamSubmission;
  onPrepareTeam?: (saved?: SavedExpertTeam) => void;
  /** Favorites resolve the current definition; inspected/imported definitions retain their revision. */
  onPrepareProjectExpert?: (expert: ProjectExpert, latest?: boolean, examplePrompt?: string) => void;
  onUseExample?: (expert: ExpertDefinition, prompt: string) => void;
  onCreateProjectExpert?: () => void;
  onConfigureProjectExpert?: (expert: ProjectExpert) => void;
  onEditProjectExpert?: (expert: ProjectExpert) => void;
  onCheckTeamSubmission?: () => void;
  onOpenTeamTask?: () => void;
  onUseNewChat?: (id: string) => Promise<boolean>;
  onExitWorkflowDraft?: (id: string) => boolean;
  onEdit?: (agent: Agent) => void;
  onCreate?: () => void;
  onAuthor?: (material?: TaskNoteMaterial | ExpertNoteSelection) => boolean;
  onImport?: () => void;
  importReferenceRequested?: boolean;
  onImportReferenceHandled?: () => void;
  onDelete?: (agent: Agent) => void;
  editAgentId?: string | null;
  onEditHandled?: () => void;
  createMaterial?: TaskNoteMaterial | ExpertNoteSelection | null;
  onCreateMaterialHandled?: (material: TaskNoteMaterial | ExpertNoteSelection, error?: string) => void;
  onRefresh: () => void;
  onSelect: (id: string | null, examplePrompt?: string) => Promise<boolean>;
  onFavorite: (id: string, pinned: boolean) => Promise<void>;
  onInspect: (agent: ExpertDefinition, opener?: HTMLElement) => void;
  onBrowse: () => void;
}

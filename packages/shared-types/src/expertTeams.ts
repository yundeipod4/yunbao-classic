import type { Agent, ExpertNoteSelection, ExpertSkillReference } from './agents';
import type { TaskNoteMaterial } from './taskNotes';

export interface ExpertTeamRole { expertId: string; modelId: string }
/** Original packaged compiler identity; not a user-editable Agent record. */
export const AUTHORING_EXPERT_ID = '0000000000pragma';
export interface SavedTeamSource { projectId: 'workmethods'; revision: number; ref: string }
/** Read-only projection of the original Project. Never an /api/agents record. */
export interface ProjectExpert extends Pick<Agent, 'id' | 'name' | 'description' | 'markdownDoc' | 'avatar' | 'skills' | 'skillUsage' | 'tags' | 'examplePrompts'> {
  profileKind: 'expert';
  projectSource: SavedTeamSource;
  deliverables: string[];
  scope: string;
  runtime: { ref: string; runtimeId?: string; providerId?: string; model?: string; thinkingLevel?: string } | null;
  configurationIssue: string | null;
}
export interface ProjectExpertEditorOptions {
  profiles: Record<string, { name: string; model: string; connection: string; thinking?: string | null }>;
  skills: Record<string, { name: string; key: string; description: string }>;
  methods: NonNullable<Agent['skillUsage']>;
  deliverables: string[];
}
export interface ProjectExpertEdits {
  name?: string; description?: string; tags?: string[]; avatar?: string; examplePrompts?: string[];
  scope?: string; instructions?: string; deliverables?: string[];
  runtimeRef?: string; methods?: ProjectExpertEditorOptions['methods'];
}
export interface NewExpertOptions extends ProjectExpertEditorOptions { revision: number; toolNames: string[] }
export interface CreateProjectExpertRequest { revision: number; changes: ProjectExpertEdits; publication_id: string; tools: string[] }
export type SaveProjectExpertRequest = SavedTeamSource & { publication_id: string; changes: ProjectExpertEdits };
export type ExpertDefinition = Agent | ProjectExpert;
/** Legacy or Project-qualified role IDs; the same transport resolves native refs. */
export interface ExpertTeamCollaboration {
  spawn: Record<string, string[]>; interact: Record<string, string[]>;
  maxConcurrency: number; maxDepth: number;
}
/** Adapted from Pragma 5232703 TeamEditor.pruneTeamPermissions (AGPL-3.0).
 * Only removed participants, coordinator overrides and self-spawn are pruned.
 * Interacting with other invocations of the same expert remains valid. */
export function pruneTeamCollaboration(value: ExpertTeamCollaboration, coordinator: string, members: string[]): ExpertTeamCollaboration {
  const ids = new Set([coordinator, ...members]);
  const prune = (permissions: Record<string, string[]>, allowSelf: boolean) => Object.fromEntries(
    Object.entries(permissions).flatMap(([source, targets]) => ids.has(source) && source !== coordinator
      ? [[source, targets.filter(target => ids.has(target) && (allowSelf || target !== source))]] : []));
  return { ...value, spawn: prune(value.spawn, false), interact: prune(value.interact, true) };
}
export interface ExpertTeamContextVisibility {
  ref: string; mode: 'all' | 'whitelist' | 'blacklist'; expertIds: string[];
}
export interface ExpertTeamContextSource extends Omit<ExpertTeamContextVisibility, 'ref'> {
  ref?: string; name: string; namespace: string; required: boolean; kind: 'task-file' | 'native';
}
/** Read-only Project projection. Full native refs remain readable after a role
 * is deleted; editable collaboration above continues to use real product IDs. */
export interface ExpertTeamReferenceView {
  maxConcurrency: number; maxDepth: number;
  spawnRefs: Record<string, string[]>; interactRefs: Record<string, string[]>;
  contexts: Array<{
    ref: string; name: string | null; namespace: string; required: boolean;
    kind: 'task-file' | 'native' | 'unavailable';
    mode: ExpertTeamContextVisibility['mode']; expertRefs: string[];
  }>;
}
export interface SavedExpertTeam {
  source: SavedTeamSource; name: string; description: string;
  coordinatorId: string; memberIds: string[]; instructions: string; missingRefs: string[];
  /** Exact source identities for explicit repair; never substitutes product role IDs. */
  roleRefs: { coordinator: string; members: string[] };
  referenceView?: ExpertTeamReferenceView;
  collaboration?: ExpertTeamCollaboration | null;
  contextVisibility?: Array<ExpertTeamContextVisibility & { namespace: string; required: boolean }>;
  contextSources?: ExpertTeamContextSource[];
}
/** Display only, matching Pragma 5232703 createTeamDelegationTools. Missing
 * member rules mean no targets; coordinator authority is inherited, not saved. */
export function teamPermissionTargets(team: SavedExpertTeam, sourceRef: string) {
  if (!team.referenceView) return null;
  return sourceRef === team.roleRefs.coordinator
    ? { spawn: team.roleRefs.members, interact: [team.roleRefs.coordinator, ...team.roleRefs.members] }
    : { spawn: team.referenceView.spawnRefs[sourceRef] ?? [], interact: team.referenceView.interactRefs[sourceRef] ?? [] };
}
export function teamContextViewers(team: SavedExpertTeam, context: ExpertTeamReferenceView['contexts'][number]): string[] {
  return [team.roleRefs.coordinator, ...team.roleRefs.members].filter(ref => context.mode === 'all'
    || (context.mode === 'whitelist' ? context.expertRefs.includes(ref) : !context.expertRefs.includes(ref)));
}
/** Directory only. Existence does not prove the dependency closure is runnable. */
export interface SavedExpertFlow {
  source: SavedTeamSource; name: string; description: string; avatar: string; tags: string[];
}
/** The SDK-validated original resource closure, not a converted SOP or Team. */
export interface ExpertFlowSource extends SavedTeamSource {
  resources: Array<{ kind: string; metadata: { id: string; name: string; description?: string; avatarId?: string; tags?: string[] };
    spec: Record<string, unknown> }>;
  externalRefs: string[];
  diagnostics: Array<{ severity: string; message: string; [key: string]: unknown }>;
  preparation: {
    name: string; description: string; inputSchema: FlowInputSchema | null;
    participants: FlowTaskParticipant[];
    contextSources: NonNullable<ExpertRoleTaskDraft['contextSources']>;
  };
}
/** Pragma 5232703's bounded JSON schema vocabulary, display types only. */
export type FlowInputSchema = { description?: string } & (
  { type: 'string' | 'number' | 'integer' | 'boolean' }
  | { type: 'object'; properties: Record<string, FlowInputSchema>; required?: string[]; additionalProperties: false }
  | { type: 'array'; items: FlowInputSchema });
export interface FlowTaskParticipant {
  expertId: string; name: string; native: boolean; modelId: string | null; modelLabel: string | null;
}
export interface ExpertTeamLibrary { projectId: 'workmethods'; revision: number; teams: SavedExpertTeam[]; experts?: ProjectExpert[]; flows?: SavedExpertFlow[]; savedRef?: string }
export interface SaveExpertTeamRequest {
  publication_id: string; base_revision: number; ref?: string;
  name: string; description: string; coordinator_id: string; member_ids: string[]; instructions: string;
  copy_from?: string;
  collaboration?: ExpertTeamCollaboration;
  context_visibility?: ExpertTeamContextVisibility[];
  context_sources?: ExpertTeamContextSource[];
  /** Missing native ref -> explicitly selected product ID, or null to remove a member. */
  repair_refs?: Record<string, string | null>;
}
/** File edits still require an explicit response for every native tool call. */
export type ExpertTeamPermissionMode = 'read_only' | 'auto_edit';
/** Task-local opt-in, never implied by file permission or a bound Skill. */
export type ExpertCommandExecution = 'disabled' | 'confirm_each_call';

/** Creation inputs, not executable Skill bindings. Bodies are read at acceptance. */
export interface ExpertAuthoringMethodSelection {
  skill_keys: string[];
  skill_references: ExpertSkillReference[];
  /** Captured content only; paths and source IDs never authorize rereading. */
  note_selections?: ExpertNoteSelection[];
  task_note_materials?: TaskNoteMaterial[];
}

/** Task-local preparation, not a Runtime instance. The legacy Team name/slot
 * also carries a source-native Expert; it never fabricates a one-person Team. */
export interface ExpertRoleTaskDraft {
  executorKind?: 'team' | 'expert';
  /** Display name at preparation. Execution continues to use the pinned source. */
  name?: string;
  builtin?: 'authoring';
  /** Selected edit intent; not the task executor or a second editable definition. */
  authoringTarget?: { source: SavedTeamSource; name: string; avatar?: string };
  authoringMaterials?: ExpertAuthoringMethodSelection;
  workspaceId: string;
  coordinator: ExpertTeamRole;
  members: ExpertTeamRole[];
  instructions: string;
  permissionMode?: ExpertTeamPermissionMode;
  commandExecution?: ExpertCommandExecution;
  source?: SavedTeamSource;
  contextSources?: Array<{ ref: string; name: string; required: boolean; path: string }>;
}

export interface ExpertFlowTaskDraft {
  executorKind: 'flow'; workspaceId: string; source: SavedTeamSource;
  name: string; description: string; inputSchema: FlowInputSchema | null; flowInput: Record<string, unknown>;
  members: FlowTaskParticipant[]; permissionMode?: ExpertTeamPermissionMode;
  commandExecution?: ExpertCommandExecution;
  contextSources?: ExpertRoleTaskDraft['contextSources'];
  coordinator?: never; instructions?: never; builtin?: never; authoringTarget?: never; authoringMaterials?: never;
}
/** One Composer preparation slot; Flow never fabricates an expert coordinator. */
export type ExpertTeamDraft = ExpertRoleTaskDraft | ExpertFlowTaskDraft;

/** The existing product creation API. Runtime-specific execution stays behind that API. */
export interface ExpertTeamTaskRequest {
  executor_kind?: 'team' | 'expert' | 'flow';
  request_id: string;
  workspace_id: string;
  title: string;
  prompt: string;
  response_max_chars?: number;
  coordinator?: { expert_id: string; model_id: string };
  members: Array<{ expert_id: string; model_id: string | null }>;
  flow_input?: Record<string, unknown>;
  instructions: string;
  permission_mode: ExpertTeamPermissionMode;
  command_execution?: ExpertCommandExecution;
  skill_invocations: string[];
  attachments: Array<{ id: string; kind: 'file' | 'directory'; name: string; path: string }>;
  source?: SavedTeamSource | { builtin: 'authoring'; editTarget?: SavedTeamSource; materials?: ExpertAuthoringMethodSelection };
  context_sources?: Array<{ ref: string; path: string }>;
}

export interface ExpertTeamAccepted { runId: string; missionId: string }

/** Small confirmed model projection; no ModelsManager, credentials or guessed name-based capabilities. */
export interface ExpertTeamModelCapabilities {
  id: string;
  available: boolean;
  modelKind?: 'chat' | 'image' | 'video';
  effectiveCapabilities?: { tools: boolean | null; image?: boolean | null; source?: string };
  requestTransport?: string;
}

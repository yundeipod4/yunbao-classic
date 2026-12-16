import type { ModelRequestMeasurements } from '../index';

/** Read-only, bounded source choices; original message identities are submitted unchanged. */
export interface TaskNoteRangeOption {
  message_id: string;
  position: number;
  role: string;
  time: string | null;
  preview: string;
}
export interface TaskNoteRangeOptions {
  run_id: string;
  captured_at: string;
  items: TaskNoteRangeOption[];
  total: number;
  before_message_id: string | null;
  has_archive: boolean;
  include_archive: boolean;
  limitations: string[];
}

/** Human process records. Runtime facts and the global Notes library remain separate. */
export type TaskNoteSourceKey =
  | { kind: 'message'; run_id: string; message_id: string }
  | { kind: 'block'; run_id: string; message_id: string; block_id: string }
  | { kind: 'tool'; run_id: string; turn_id: string; tool_id: string }
  | { kind: 'interaction'; run_id: string; interaction_id: string }
  | { kind: 'native_message'; run_id: string; mission_id: string; execution_id: string; invocation_id: string; context_id: string; sequence: number }
  | { kind: 'native_user'; run_id: string; mission_id: string; execution_id: string; message_id: string }
  | { kind: 'native_interaction'; run_id: string; mission_id: string; execution_id: string; interaction_id: string; sequence: number }
  | { kind: 'annotation'; annotation_id: string }
  | { kind: 'entry'; run_id: string; document_id: string; entry_id: string }
  | { kind: 'file'; run_id: string; document_id: string; request_id: string; path: string }
  | { kind: 'artifact'; artifact_id: string; content_id: string };
export interface TaskNoteSourceRef {
  key: TaskNoteSourceKey;
  excerpt: string;
}
export interface TaskNoteStatement {
  text: string;
  sources: TaskNoteSourceRef[];
  basis: 'source' | 'inference' | 'manual';
}
export interface TaskNoteRequirementRef {
  entry_id: string;
  requirement_id: string;
  revision: number;
}
export interface TaskNoteRequirement extends TaskNoteStatement {
  state: 'proposed' | 'confirmed' | 'superseded';
  /** Service-owned identity. Missing on unmodified legacy requirements. */
  id?: string;
  revision?: number;
  purpose?: 'goal' | 'constraint' | 'acceptance';
  applicability?: { kind: 'task' | 'stage' | 'condition' | 'unknown'; detail: TaskNoteStatement | null };
  replaces?: TaskNoteRequirementRef;
  change_reason?: TaskNoteStatement;
}
/** An explicitly confirmed complete scope; references, not a second Todo list. */
export interface TaskNoteAcceptance extends TaskNoteStatement {
  requirement_refs: TaskNoteRequirementRef[];
  goal_refs: TaskNoteRequirementRef[];
}
export interface TaskNoteEvidence extends TaskNoteStatement {
  id: string;
  kind: 'user_report' | 'agent_claim' | 'tool_result' | 'human_check';
  scope: string;
  outcome: 'reported' | 'passed' | 'failed' | 'cancelled' | 'unknown';
}
export interface TaskNoteReview extends TaskNoteStatement {
  /** One scope per review; test evidence must not also close installation. */
  requirement_ref?: TaskNoteRequirementRef;
  state: 'open' | 'needs_check' | 'resolved' | 'reopened';
  evidence_ids: string[];
  remaining_questions: TaskNoteStatement[];
  next_steps: (TaskNoteStatement & { kind: 'execute' | 'human_decision' })[];
  /** Bound to an accepted original User material, never a draft/queue receipt. */
  correction?: TaskNoteCorrectionContext & {
    material_id: string;
    message: Extract<TaskNoteSourceKey, { kind: 'message' }>;
    response: TaskNoteStatement | null;
    action: TaskNoteStatement | null;
  };
  /** This target task's follow-up, pinned to the actual sent experience version. */
  experience_use?: TaskNoteExperienceUseRef & {
    action: TaskNoteStatement | null;
    conditions: TaskNoteStatement | null;
    outcome: 'unknown' | 'effective' | 'not_applicable' | 'failed';
    products?: TaskNoteExperienceProduct[];
  };
}
/** Independent evidence references in the target entry; no implied activation. */
export interface TaskNoteExperienceProduct {
  path: string;
  generated_evidence_ids: string[];
  tested_evidence_ids: string[];
  loaded_evidence_ids: string[];
}
export interface TaskNoteExperienceUseRef {
  material_id: string;
  message: Extract<TaskNoteSourceKey, { kind: 'message' }>;
  context: TaskNoteExperience['context'];
  reference?: TaskNoteExperience['reference'];
  purpose: 'reference' | 'make';
  title: string;
}
export interface TaskNoteEvolutionTarget {
  node_id: string;
  report_revision: number;
}
export interface TaskNoteCheckRef { request_id: string; finding_id: string }
/** A current-service reading hint over saved findings, not a drift verdict. */
export interface TaskNoteAttention {
  document_id: string;
  request_id: string;
  finding_ids: string[];
}
export interface TaskNoteCorrectionContext {
  target: TaskNoteEvolutionTarget | null;
  check: TaskNoteCheckRef | null;
  requirement_refs: TaskNoteRequirementRef[];
}
export interface TaskNoteEntry {
  id: string;
  title: string;
  task_context: TaskNoteStatement;
  requirements: TaskNoteRequirement[];
  feedback: (TaskNoteStatement & { intent: 'accept_plan' | 'continue' | 'issue' | 'confirm_result' | 'correct' | 'stop' | 'unclear' })[];
  attempts: (TaskNoteStatement & { id: string; result: string; failure_reason: string | null; evidence_ids: string[] })[];
  evidence: TaskNoteEvidence[];
  reviews: TaskNoteReview[];
  relations: { kind: 'responds_to' | 'supersedes' | 'recurrence_of'; entry_id: string }[];
  origin: 'machine' | 'manual';
  created_revision: number;
  updated_revision: number;
  evolution_target?: TaskNoteEvolutionTarget | null;
}
export interface TaskNoteSourceRange {
  captured_at: string;
  first_message_id: string | null;
  last_message_id: string | null;
  coverage: 'retained_scope' | 'partial';
  limitations: string[];
  input_selection?: {
    requested_range: { first_message_id: string; last_message_id: string } | null;
    included_sources: TaskNoteSourceKey[];
    omitted_source_count: number;
    omitted_report_count: number;
  };
  /** Public positions within this captured range; never a whole-task total or precision score. */
  compactions?: { key: Extract<TaskNoteSourceKey, { kind: 'message' }>; time: string | null; turn_id: string | null }[];
}
export interface TaskNotesDocument {
  id: string;
  run_id: string;
  revision: number;
  updated_at: string;
  last_update_request_id: string | null;
  source_range: TaskNoteSourceRange | null;
  entries: TaskNoteEntry[];
  /** Saved human-readable interpretation; never a live Runtime status. */
  evolution?: TaskNoteEvolution | null;
  /** Append-only check snapshots over the same record; never live execution status. */
  checks?: TaskNoteCheckReport[];
  /** Explicitly saved practical drafts; no rule, Skill or verification activation. */
  experiences?: TaskNoteSavedExperience[];
}
export interface TaskNoteCheckFinding {
  id: string;
  conclusion: TaskNoteStatement;
  agreement: TaskNoteStatement;
  change: TaskNoteStatement;
  impact: TaskNoteStatement;
  next_step: TaskNoteStatement & { kind: 'execute' | 'human_decision' };
  target: TaskNoteEvolutionTarget | null;
  requirement_refs: TaskNoteRequirementRef[];
}
export interface TaskNoteCheckReport {
  request_id: string;
  created_revision: number;
  source_range: TaskNoteSourceRange;
  range: TaskNoteUpdateRequest['range'];
  entry_ids: string[] | null;
  focus: TaskNoteEvolutionTarget | null;
  findings: TaskNoteCheckFinding[];
  unknowns: TaskNoteStatement[];
  /** Actual bounded MD captured by this check, never an alias for the current file. */
  document_reads?: TaskNoteDocumentRead[];
}
export interface TaskNoteDocumentRead {
  key: Extract<TaskNoteSourceKey, { kind: 'file' }>;
  title: string;
  captured_at: string;
  status: 'read' | 'unavailable';
  total_lines: number | null;
  segments: { first_line: number; last_line: number; text: string }[];
  limitations: string[];
}
export interface TaskNoteEvolutionReport {
  /** Append a sourced relationship correction; original nodes and old snapshots stay fixed. */
  structure?: TaskNoteEvolutionStructure | null;
  observation_responses?: { entry_id: string; response: TaskNoteStatement }[];
  summary: TaskNoteStatement;
  instruction: TaskNoteStatement | null;
  choice: TaskNoteStatement | null;
  result: TaskNoteStatement | null;
  status: 'unknown' | 'running' | 'awaiting' | 'blocked' | 'verified' | 'deferred' | 'cancelled';
  evidence_refs: { entry_id: string; evidence_id: string }[];
  remaining_questions: TaskNoteStatement[];
  return_to_node_id: string | null;
  created_revision: number;
}
export interface TaskNoteEvolutionPosition {
  kind: TaskNoteEvolutionNode['kind'];
  origin_node_id: string | null;
  /** Adjacent mainline nodes, null only at a boundary; both null for a branch. */
  after_node_id: string | null;
  before_node_id: string | null;
}
export interface TaskNoteEvolutionStructure {
  previous: TaskNoteEvolutionPosition;
  corrected: TaskNoteEvolutionPosition;
  reason: TaskNoteStatement;
}
export interface TaskNoteEvolutionNode {
  id: string;
  kind: 'goal' | 'stage' | 'turn' | 'branch' | 'compaction';
  title: string;
  origin_node_id: string | null;
  reports: TaskNoteEvolutionReport[];
}
export interface TaskNoteKeyDocument {
  title: string;
  /** Recorded path or URL, never a current-file read or a navigation command. */
  location: string;
  purpose: TaskNoteStatement;
  requirement_refs: TaskNoteRequirementRef[];
  decision_refs: TaskNoteEvolutionTarget[];
  version?: TaskNoteStatement | null;
}
export interface TaskNoteEvolution {
  summaries: { statement: TaskNoteStatement; source_range: TaskNoteSourceRange; created_revision: number; acceptance?: TaskNoteAcceptance; documents?: TaskNoteKeyDocument[] }[];
  mainline: string[];
  nodes: TaskNoteEvolutionNode[];
}
/** Last successful manual update only; not part of selectable task evidence. */
export interface TaskNoteUpdateMeasurement {
  request_id: string;
  document_id: string;
  revision: number;
  measured: ModelRequestMeasurements;
}
/** Bounded read model; data contains only the source adapter's public fields. */
export interface TaskNoteCapturedSource {
  key: TaskNoteSourceKey;
  text: string;
  data: Record<string, unknown> & { modelRequests?: ModelRequestMeasurements };
  limitations: string[];
}
export interface TaskNoteToolStatistics {
  total: number;
  completed: number;
  failed: number;
  cancelled: number;
  awaiting: number;
  running: number;
  rejected: number;
  unknown: number;
  /** failed / (completed + failed); null when there are no terminal outcomes. */
  failure_rate: number | null;
}
export interface TaskNoteDiagnostics {
  run_id: string;
  source_range: TaskNoteSourceRange;
  sources: TaskNoteCapturedSource[];
  tool_statistics: TaskNoteToolStatistics;
  /** Precise history is not available from the current retained sources. */
  availability: {
    tool_duration: 'unavailable' | 'partial';
    request_usage: 'unavailable' | 'partial';
    context_composition: 'unavailable' | 'partial';
    skill_usage: 'explicit_only';
  };
}
export type TaskNoteSelectionSource =
  | { kind: 'live'; run_id: string; document_id: string; revision: number }
  | { kind: 'collection'; artifact_id: string };
export interface TaskNoteSelection {
  selection_id: string;
  source: TaskNoteSelectionSource;
  selected_at: string;
  entries: TaskNoteEntry[];
}
export interface TaskNoteExperience {
  selection_id: string;
  context: TaskNoteSelectionSource | { kind: 'trace'; run_id: string; captured_at: string };
  text: string;
  sources: TaskNoteSourceRef[];
  origin: 'user_selection';
  /** Explicit correction intent on the existing fixed material transport. */
  correction?: TaskNoteCorrectionContext;
  content?: TaskNoteExperienceContent;
  reference?: { run_id: string; document_id: string; experience_id: string; revision: number };
}
export interface TaskNoteExperienceContent {
  kind: 'checklist' | 'workflow' | 'script' | 'prompt' | 'expert_method' | 'decision' | 'rule' | 'test' | 'pitfall' | 'prerequisite' | 'periodic' | 'content' | 'project_memory';
  title: string;
  scenario: string;
  when_to_use: string;
  body: string;
  applicable_when: string[];
  not_applicable_when: string[];
  failed_paths: string[];
  result: TaskNoteStatement | null;
  unknowns: string[];
  recommendation: {
    carrier: 'document' | 'dialogue' | 'skill' | 'agents' | 'workflow' | 'script' | 'test' | 'hook' | 'schedule' | 'expert' | 'project_memory';
    reason: string; location: string | null; trigger: string | null; requirements: string[]; verification: string[];
  };
}
export interface TaskNoteSavedExperience {
  id: string;
  revisions: { created_revision: number; experience: TaskNoteExperience }[];
}
export interface TaskNoteExperienceUsePointer {
  message: Extract<TaskNoteSourceKey, { kind: 'message' }>;
  material_id: string;
  reference?: NonNullable<TaskNoteExperience['reference']>;
}
export type TaskNoteExperienceUsesOrigin = { reference: NonNullable<TaskNoteExperience['reference']> } | { artifact_id: string };
export interface TaskNoteExperienceUseDetail {
  use: NonNullable<TaskNoteReview['experience_use']>;
  source: TaskNoteSourceRef;
  entries: TaskNoteEntry[];
  link_errors: string[];
  source_missing: boolean;
  target_title: string;
}
export interface TaskNoteExperienceExtractRequest {
  request_id: string; model_id: string; document_id: string; expected_revision: number;
  experience: TaskNoteExperience; instruction?: string | null; purpose: 'extract';
}
export interface TaskNoteExperienceSaveRequest {
  request_id: string; document_id: string; expected_revision: number;
  experience: TaskNoteExperience; experience_id?: string | null;
}
export interface TaskNoteExperienceCandidates { candidates: TaskNoteExperience[]; reason: string | null }
export interface TaskNoteExperienceCompareRequest {
  request_id: string; model_id: string; document_id: string | null; expected_revision: number;
  artifact_ids: string[]; workspace_id: string | null; purpose: 'compare';
}
export interface TaskNoteExperienceCondition {
  field: 'applicable_when' | 'not_applicable_when' | 'requirements'; index: number;
  state: 'met' | 'unmet' | 'unknown'; target: TaskNoteStatement | null; suggestion: string | null;
}
export interface TaskNoteExperienceComparison {
  artifact_id: string; fit: 'reference' | 'adapt' | 'not_applicable' | 'unknown';
  reason: TaskNoteStatement | null; step: string | null; conditions: TaskNoteExperienceCondition[];
}
export interface TaskNoteExperienceComparisons {
  run_id: string; document_id: string | null; revision: number;
  source_range: TaskNoteSourceRange; candidates: TaskNoteExperienceComparison[];
}
export type TaskNoteMaterial =
  | { kind: 'task_note_selection'; selection: TaskNoteSelection }
  | { kind: 'experience'; experience: TaskNoteExperience; use?: { purpose: 'reference' | 'make'; text: string; target_run_id?: string; sources?: TaskNoteSourceRef[] } };
export interface TaskNoteUpdateRequest {
  request_id: string;
  model_id: string;
  document_id: string | null;
  expected_revision: number;
  range: { first_message_id: string; last_message_id: string } | null;
  entry_ids: string[] | null;
  /** Omitted means ordinary organization, preserving old request receipts. */
  purpose?: 'organize' | 'check';
  focus?: TaskNoteEvolutionTarget;
}
export interface TaskNoteObservationRequest {
  evolution_target?: TaskNoteEvolutionTarget | null;
  request_id: string;
  document_id: string | null;
  expected_revision: number;
  text: string;
  sources: TaskNoteSourceRef[];
  related_entry_ids: string[];
}
/** Existing clear/delete requests must confirm the product data they remove. */
export interface TaskNoteClearConfirmation {
  document_id: string;
  revision: number;
  entry_count: number;
  observation_count: number;
}
export type TaskNoteCollectRequest = { request_id: string; title: string; room: string } & (
  | { kind: 'entries'; run_id: string; document_id: string; selected: { entry_id: string; revision: number }[] }
  | { kind: 'experience'; experience: TaskNoteExperience; revises?: string }
  | { kind: 'snapshot'; run_id: string; document_id: string; revision: number }
);
export interface TaskNoteCollection {
  id: string; type: 'task-note'; title: string; room: string; created_at: string;
  /** Frozen source project; old/missing sources stay unassociated, never active-window fallback. */
  project?: { workspace_id: string; name: string };
  /** Explicitly saved new collection; never inferred from ordinary provenance. */
  revises?: string;
  /** Whole records are museum-only, never implicitly sent as Composer materials. */
  content: TaskNoteMaterial | { kind: 'task_note_snapshot'; document: TaskNotesDocument };
}
export interface TaskNoteOperation {
  request_id: string;
  started_at?: string;
  status: 'reading' | 'generating' | 'saving' | 'cancelling';
  purpose?: 'organize' | 'check' | 'extract' | 'compare';
  origin?: 'manual' | 'automatic';
}
export interface TaskNoteWatchLimits {
  input_tokens: number;
  output_tokens: number;
  max_checks: 4; // Existing wire name; shared organize/check attempts.
}
export interface TaskNoteWatch {
  enabled: boolean;
  model_id: string;
  limits: TaskNoteWatchLimits;
  remaining: number;
  reason: string | null;
}
export interface TaskNoteWatchRequest {
  enabled: boolean;
  model_id?: string;
  limits?: TaskNoteWatchLimits;
}

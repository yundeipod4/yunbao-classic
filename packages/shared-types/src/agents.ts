/** Product definitions, not a running Agent or a Runtime-specific profile. */
export interface Deliverable {
  name: string;
  content: string;
}

export type AgentType = string;

/** Existing /api/agents record; missing profileKind retains legacy execution semantics. */
export interface Agent {
  id: string;
  name: string;
  description: string;
  markdownDoc: string;
  lastModified: string;
  avatar: string;
  deliverables: Deliverable[];
  mcpTools?: string[];
  mcpServerIds?: string[];
  agentType?: AgentType;
  modelId?: string;
  ollamaModel?: string;
  /** @deprecated use agentType */
  aiEngine?: string;
  skills?: string[];
  /** Experts supply a role; they do not select a model, tools or permissions. */
  profileKind?: 'expert' | 'execution';
  /** Allocated by Pragma on explicit team save; never copy to a new role. */
  pragmaResourceId?: string;
  skillUsage?: Record<string, { required: boolean; when: string; avoid?: string }>;
  tags?: string[];
  /** Saved starter questions for the Composer, not role instructions. */
  examplePrompts?: string[];
  expertSource?: {
    packageId: string;
    rolePath?: string;
    version?: string;
    license?: string;
    adaptationNotes?: string[];
  };
  builtin?: boolean;
}

/** Unsaved authoring advice. Applying it neither registers nor activates a role. */
export type ExpertAuthoringDraft = Pick<Agent, 'name' | 'description' | 'markdownDoc'> & {
  skills: string[];
  skillUsage: NonNullable<Agent['skillUsage']>;
  tags: string[];
  examplePrompts?: string[];
};

/** Explicit, transient selection from the original note editor; never a file-read command. */
export interface ExpertNoteSelection {
  kind: 'note_selection';
  id: string;
  name: string;
  path: string;
  content: string;
  /** Offsets in the original CodeMirror document (UTF-16). */
  from: number;
  to: number;
  captured_at: string;
}

/** Authoring-only reference to one registered Skill's text resource. */
export interface ExpertSkillReference {
  key: string;
  path: string;
}

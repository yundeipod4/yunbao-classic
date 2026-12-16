import type { ExpertFlowSource } from './expertTeams';

/** Display/transport subset of the native codec result; SDK remains its validator. */
export interface WorkmethodRequirement {
  id: string; kind: string; ownerRef: string; path: Array<string | number>;
  name: string; description?: string; required: boolean;
}
export interface WorkmethodBundleReview {
  projectId: string; baseRevision: number;
  resources: ExpertFlowSource['resources'];
  manifest: { roots: string[]; createdAt: string; requirements: WorkmethodRequirement[];
    extensions: Array<{ id: string; version: string; required: boolean }> };
  unboundExperts: string[];
  skillPayloads: Array<{ requirementId: string; ownerRef: string; name: string; description: string;
    files: Array<{ path: string; sizeBytes: number; executable: boolean }>; totalBytes: number }>;
  conflicts: Array<{ ref: string; importedName: string; resourceKind: string; external: boolean;
    matches: Array<{ kind: 'identity' | 'name'; localRef: string; localName: string }>;
    updateAllowed: boolean; updateBlockedReason?: string }>;
  environmentOptions: null | {
    models: Array<{ key: string; name: string; modelId: string; providerName: string; thinkingLevels: string[] }>;
    skills: Array<{ key: string; name: string; description: string }>; toolNames: string[];
  };
}
export type WorkmethodEnvironment =
  | ({ kind: 'runtime'; requirementId: string } & WorkmethodModelChoice)
  | ({ kind: 'expert-runtime'; expertRef: string } & WorkmethodModelChoice)
  | { kind: 'skill'; requirementId: string; key: string }
  | { kind: 'skill-payload' | 'tools' | 'task-file'; requirementId: string };
export interface WorkmethodModelChoice { key: string; modelId: string; thinkingLevel: string | null }
export interface WorkmethodBundleImport {
  content_base64: string; base_revision: number; publication_id: string;
  conflicts: Array<{ resourceRef: string; action: 'copy' | 'update' | 'keep_local'; localRefs: string[] }>;
  environment: WorkmethodEnvironment[];
}
export interface WorkmethodBundleResult {
  snapshot: { projectId: string; revision: number; resources: ExpertFlowSource['resources'] };
  roots: string[]; mappings: Record<string, string>;
  unresolvedRequirements: WorkmethodRequirement[]; unboundExperts: string[];
}

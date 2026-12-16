/** Transport for Pragma's original ProjectService. This is not a second DSL
 * schema: the packaged SDK validates graphs and preserves unknown fields. */
export interface FlowEditorResource {
  apiVersion: string;
  kind: string;
  metadata: { id: string; name: string; [key: string]: unknown };
  spec: Record<string, unknown>;
  [key: string]: unknown;
}

export interface FlowEditorDiagnostic {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  path: Array<string | number>;
  resourceRef?: string;
  source?: string;
}

export interface FlowEditorProject {
  schemaVersion: 'pragma.project-snapshot/v3';
  projectId: 'workmethods';
  revision: number;
  resources: FlowEditorResource[];
  diagnostics: FlowEditorDiagnostic[];
  [key: string]: unknown;
}

export interface FlowEditorDraft {
  base_revision: number;
  resource: FlowEditorResource & { kind: 'Flow' };
  supporting_resources: Array<FlowEditorResource & { kind: 'RuntimeProfile' }>;
  required_unchanged_refs: string[];
}

export interface FlowEditorPublication extends FlowEditorProject { savedRef: string }

/** One explicit publication attempt. Keep these exact bytes when its response
 * is unknown; later edits and layout saves must not change this request. */
export interface FlowPublicationAttempt {
  readonly publicationId: string;
  readonly resourceRef: string;
  readonly baseRevision: number;
  readonly body: string;
}

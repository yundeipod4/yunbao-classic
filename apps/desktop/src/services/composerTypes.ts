import type { TaskNoteMaterial, ExpertTeamDraft, ExpertTeamTaskRequest, ExpertTeamAccepted } from '@yunbao/workstation-shared-types';
export type { ExpertTeamRole, ExpertTeamDraft, ExpertTeamTaskRequest, ExpertTeamAccepted } from '@yunbao/workstation-shared-types';

/** Hidden transport context travels with the same run-scoped Composer draft. */
export interface ComposerEditSource {
  text: string;
  sourceText: string;
}

export interface Attachment {
  id: string;
  kind: 'image' | 'video' | 'file' | 'folder' | 'note' | 'quote' | 'task-record';
  /** Unresolved imports remain removable and cannot be submitted. */
  importState?: 'reading' | 'failed';
  importError?: string;
  taskNoteMaterial?: TaskNoteMaterial;
  name: string;
  path?: string;
  dataUrl?: string;
  mimeType?: string;
  contextMode?: 'extractable' | 'path-only';
  content?: string;
  noteSelection?: { from: number; to: number; lineStart: number; lineEnd: number };
  sourceRunId?: string;
  sourceTitle?: string;
}

export interface ExpertTeamSubmission {
  state: 'submitting' | 'unknown' | 'accepted';
  request: ExpertTeamTaskRequest;
  submitted: { inputValue: string; textRevision?: number; attachments: Attachment[] };
  accepted?: ExpertTeamAccepted;
}

import type { G2FilePreviewFile } from './G2FilePreview';
import type { G2IconName } from './ui/G2IconGlyph';
import type { ExpertDefinition } from '@yunbao/workstation-shared-types';
import type { AnnotationRecord } from '../services/annotationApi';
import type { SessionRecord } from '../services/runApi';
import type { AgentDetailTarget } from './chat/agentDetail';
import type { CompactionDetailTarget } from './chat/compactionDetail';
import type { ToolDiffDetailTarget } from './chat/toolDiffDetail';
import type { CurrentConversationContextSnapshot } from '../services/currentConversationContext';

/** Yunbao handoff semantics projected into the one fixed-G2 detail host. */
export interface WorkspaceHandoffController {
  sessions: SessionRecord[];
  currentRunId: string;
  onInspect: (runId: string) => void;
  onSwitchSession: (runId: string) => void;
  onStartHandoff: (runId: string) => void;
  onFreeze: (runId: string, frozen: boolean) => void;
  onDetach: (runId: string) => void;
  onDelete: (runId: string) => void;
}

/** Annotation data/actions projected out of Timeline into the single detail host. */
export interface WorkspaceAnnotationController {
  records: AnnotationRecord[];
  retentionDays: number;
  busy: boolean;
  error: string | null;
  onRetentionChange: (days: number) => void;
  onToggleStatus: (record: AnnotationRecord) => void;
  onDelete: (recordId: string) => void;
  onLocate: (record: AnnotationRecord) => void;
  onAttach: (recordId: string) => void;
}

export type TaskNotesView = 'records' | 'direction' | 'trace' | 'materials';

/** The one occupant of the fixed-G2 right-side detail track. */
export type WorkspaceDetailTarget =
  | { kind: 'overview' }
  | { kind: 'files' }
  | { kind: 'output' }
  | { kind: 'compaction'; target: CompactionDetailTarget }
  | { kind: 'agent'; target: AgentDetailTarget }
  | { kind: 'expert'; agent: ExpertDefinition }
  | { kind: 'handoff'; inspectedRunId: string }
  | { kind: 'annotations' }
  | { kind: 'currentContext'; snapshot: CurrentConversationContextSnapshot }
  | { kind: 'taskNotes'; runId: string; view: TaskNotesView }
  | { kind: 'sideChat'; runId: string }
  | { kind: 'diff' }
  | { kind: 'toolDiff'; runId: string; target: ToolDiffDetailTarget }
  | { kind: 'file'; file: G2FilePreviewFile; runId: string };

/** A destination keeps its label and glyph in the launcher, add menu and tab. */
export const workspaceTools = {
  diff: { icon: 'git-pull-request', title: 'Changes' },
  sideChat: { icon: 'side-chat', title: 'Side chat' },
  annotations: { icon: 'comment', title: 'Comments' },
  taskNotes: { icon: 'list', title: 'Task records' },
  handoff: { icon: 'git-fork', title: 'Handoff' },
  overview: { icon: 'sliders', title: 'Overview' },
  files: { icon: 'folder', title: 'Files' },
  output: { icon: 'terminal', title: 'Run output' },
} as const satisfies Partial<Record<WorkspaceDetailTarget['kind'], { icon: G2IconName; title: string }>>;

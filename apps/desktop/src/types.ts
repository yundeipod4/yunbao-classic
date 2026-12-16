import type { ChatMessage as SharedChatMessage, ToolStep as SharedToolStep } from '@yunbao/workstation-shared-types';

export type {
  Agent,
  AgentType,
  Deliverable,
  TaskNoteMaterial,
  AgentGoal,
  AgentRole,
  AssistantStreamBlock,
  AssistantStreamBlockKind,
  AssistantStreamSnapshot,
  AssistantStreamTextBlock,
  AssistantStreamToolBlock,
  BackgroundJob,
  ChatMessageContentBlock,
  ChatSourcePrompt,
  ClutchRunStatus,
  ClutchState,
  DiffFileEntry,
  DiffLine,
  DiffSummary,
  DiagnosticIssue,
  DecodedYunbaoActiveTurn,
  DecodedYunbaoBlockSeed,
  DecodedYunbaoMessage,
  DispatchEdge,
  DispatchLaneSession,
  DispatchLogEntry,
  DispatchPreviewPayload,
  EdgeWhen,
  HybridExecutionData,
  HybridExecutionPayload,
  MessageBlockLifecycle,
  McpToolResult,
  NotificationItem,
  NotificationStatus,
  OutputEvent,
  OutputEventType,
  ForegroundShell,
  PendingHandoffDraft,
  PendingPtyInject,
  PlanCard,
  QuestionCard,
  QuestionAnswer,
  QuestionItem,
  QuestionCardStatus,
  QuestionOption,
  QuestionResponse,
  PtyLane,
  PtyOutputData,
  PtySessionStatusData,
  RunStatus,
  RunStats,
  RuntimeNotice,
  RuntimeNoticeDetail,
  SkillActivationFrame,
  StatePatchData,
  SubtaskCard,
  TodoItem,
  ToolStepKind,
  ToolStepStatus,
  UncommittedFile,
  VerificationReport,
  VerificationStep,
  WebSocketEnvelope,
  WebSocketEvent,
  YunbaoActiveRunState,
  YunbaoCanonicalRunBlock,
  YunbaoCanonicalRunBlockKind,
  YunbaoCanonicalRunBlockPayloadMap,
  YunbaoMessageEnvelope,
  YunbaoOrderedBlock,
  YunbaoPendingInteraction,
  YunbaoRunTurn,
  YunbaoRunSnapshot,
  YunbaoRunSnapshotInput,
  YunbaoRunBlockLifecycle,
  YunbaoRunStatus,
  WorkflowDef,
  WorkflowCheck,
  WorkflowNodeType,
  WorkflowStep,
} from '@yunbao/workstation-shared-types';

export interface RepositoryItem {
  name: string;
  time: string;
  isActive?: boolean;
}

export interface RepositoryFolder {
  name: string;
  items: RepositoryItem[];
  collapsed: boolean;
}

/** Chat message with optional user-authored flag for UI. */
export interface ChatMessage extends SharedChatMessage {
  isUser?: boolean;
}

/** Display names from the original Execution, never the active expert picker. */
export interface ToolStep extends SharedToolStep {
  memberNames?: Readonly<Record<string, string>>;
}

export type MainView =
  | 'chat'
  | 'workflows'
  | 'settings'
  | 'agents'
  | 'experts'
  | 'tools'
  | 'skills'
  | 'mcp'
  | 'models'
  | 'appearance'
  | 'archived'
  | 'museum'
  | 'cloudmap'
  | 'notes'
  | 'ctyun';

/**
 * ChatInputBar — Rich chat input with:
 *  - Image paste (chip preview with thumbnail)
 *  - File/folder drag-and-drop from right panel (chip with icon)
 *  - + menu: local attach / project file / skill command / session
 *  - Permission mode selector (4 modes, backend-persisted)
 *  - / command → skill picker popover
 *  - # → session picker popover
 */
import { workflowPermissionLabel } from '../services/permissionApi';
import { ExpertDockControl } from './chat/ExpertDockControl';
import { useDraftExperts } from './chat/useExpertSelection';
import type { ExpertTeamPermissionMode, ExpertCommandExecution } from '@yunbao/workstation-shared-types';
import { emptyComposerDraft, isComposerDraftUnread, readComposerDraft, readComposerDraftPersistenceError, retryComposerDraftPersistence, subscribeComposerDraft, updateComposerDraft } from '../services/composerDraft';
import React, {
  useRef,
  useId,
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  useImperativeHandle,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { useLanguage } from './LanguageContext';
import type { SessionRecord } from '../services/runApi';
import { taskConversationSessions } from '../services/conversationScope';
import { loadConversationReferenceSnapshot } from '../services/conversationReference';
import type { ScannedSkill } from '../services/skillsApi';
import { searchWorkspaceFiles, type FileTreeNode } from '../services/workspaceApi';
import { PERMISSION_MODES, type PermissionMode } from '../services/permissionApi';
import { ComposerDropIndicator } from './ComposerDropIndicator';
import { Banner } from './ui/Banner';
import { Button } from './ui/Button';
import { G2Toast, G2TooltipBubble } from './ui/G2Toast';
import { G2Tooltip } from './ui/G2Tooltip';
import { IconButton } from './ui/IconButton';
import { Input } from './ui/Input';
import { G2Select } from './ui/G2Select';
import { isImeEnter, shouldSubmitChatOnEnter } from './chatInputKeyboard';
import { restoreQueuedPromptSourceText } from './chatFeedProjection';
import type { ComposerEditSource } from '../services/composerTypes';
import { ProviderMark } from './ui/ProviderMark';
import { parseInputAgentMention } from '../services/commandDispatchUtils';
import { CTYUN_SCENARIOS, getStoredScenario, setStoredScenario, scenarioById } from '../services/ctyunScenarios';
import { useVoiceInput } from '../services/useVoiceInput';
import {
  listWorkspaceNotes,
  readObsidianNote,
  searchObsidianNotes,
  type WorkspaceNote,
} from '../services/notesApi';
import { sessionDisplayTitle } from '../services/sessionDisplayTitle';
import {
  NOTE_CONTEXT_EVENT,
  loadComposerNoteContext,
  takeComposerNoteContexts,
  type ComposerNoteContext,
  type PendingComposerNoteContext,
} from '../services/noteComposerContext';
import {
  appendPathAttachment,
  classifyNativeComposerDrop,
  describeAttachmentPath,
  parseWorkspacePathDrop,
  WORKSPACE_PATH_DROP_MIME,
} from './nativeComposerDrop';
import {
  NATIVE_FILE_DROP_EVENT,
  type NativeFileDropDetail,
} from '../services/nativeFileDrop';
import {
  COMPOSER_FILE_EVENT,
  importComposerFiles,
  takePendingComposerFilePaths,
} from '../services/composerAttachmentRouting';
import {
  COMPOSER_TRANSFER_EVENT,
  takeComposerTransfers,
  markComposerTransferAttached,
  failComposerTransfer,
} from '../services/composerTransfer';
import type { CurrentContextLabel } from '../services/currentConversationContext';
import { resolvePlainChatControl } from '../services/chatRunControl';
import {
  filterSlashCommands,
  matchExactSlashCommand,
  type SlashCommand,
  type SlashCommandId,
} from '../services/slashCommands';
import {
  applyComposerPickerSelection,
  collectComposerSkillInvocations,
  removeComposerPickerTrigger,
} from '../services/composerPickerSelection';
import { McpBindingBadge } from './McpBindingBadge';
import { ScheduledTasksBar } from './ScheduledTasksBar';
import type { Attachment } from '../services/composerTypes';
import { checkTaskNoteMaterialSize, taskNoteMaterialAttachment } from '../services/taskNoteMaterial';
import { TaskNoteMaterialButton } from './TaskNotesPanel';
import { NoteMaterialButton } from './NoteMaterialButton';
import {
  ComposerProductContext,
  type ComposerAnnotation,
  type ComposerScratchContext,
} from './ComposerProductContext';
import { resolveYunbaoIconName, YunbaoIcon } from './ui/YunbaoIcon';
import { G2Menu, G2MenuItem, G2MenuSeparator, positionG2AnchoredMenu } from './ui/G2Menu';
import { Dialog } from './ui/Dialog';
import { Kbd } from './ui/Kbd';
import { G2IconGlyph, type G2IconName } from './ui/G2IconGlyph';
import {
  ComposerRuntimeControls,
  type ComposerRuntimeControlsContract,
} from './chat/ComposerRuntimeControls';
import {
  ComposerPickerDescription,
  ComposerPickerIcon,
  ComposerPickerItem,
  ComposerPickerMenu,
  ComposerPickerName,
  ComposerPickerState,
} from './chat/ComposerPickerMenu';

export type { Attachment } from '../services/composerTypes';
export type {
  ComposerAnnotation,
  ComposerScratchContext,
} from './ComposerProductContext';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export type ComposerSubmitIntent = 'submit' | 'steer';
export type ComposerWorkMode = 'goal' | null;

export interface ShellPoolBlocker {
  runId: string;
  title?: string;
  agentName?: string;
}

interface ChatInputBarProps {
  onSendMessage: (
    text: string,
    attachments: Attachment[],
    intent?: ComposerSubmitIntent,
    workMode?: ComposerWorkMode,
    editSource?: ComposerEditSource,
  ) => boolean | void | Promise<boolean | void>;
  isRunning: boolean;
  isPlainLlmChat: boolean;
  queuedPromptCount?: number;
  steerablePromptCount?: number;
  onStopRun?: () => boolean | void | Promise<boolean | void>;
  /** Known native execution can still be stopped when observation is offline. */
  stopExecutionActive?: boolean;
  onContinueRun?: () => void | Promise<void>;
  onRewindFiles?: () => void;
  runtimeSendAvailable?: boolean;
  runtimeSendPending?: boolean;
  runtimeContinuation?: boolean;
  responseLimitAvailable?: boolean;
  runtimeSteerAvailable?: boolean;
  runtimeDeliveryPhase?: 'executing' | 'model' | 'tools' | 'settling';
  runtimeSteerPending?: boolean;
  fileArtifactsAvailable?: boolean;
  awaitingContinue?: boolean;
  /** 笔记右栏模式：场景选择器换成陪写动作菜单（#56） */
  notesMode?: boolean;
  selectedWorkflowId?: string | null;
  selectedWorkflowName?: string;
  onClearSelectedWorkflow?: () => void;
  workspaceFiles?: FileTreeNode[];
  sessions?: SessionRecord[];
  skills?: ScannedSkill[];
  permissionMode: PermissionMode;
  taskPermissionMode?: ExpertTeamPermissionMode | 'unknown';
  taskCommandExecution?: ExpertCommandExecution;
  workflowPermissionMode?: import('../services/permissionApi').WorkflowPermissionMode;
  onPermissionModeChange: (mode: PermissionMode) => void;
  shellSessionStatus?: string;
  shellPoolBlockerRunIds?: string[];
  shellPoolBlockers?: ShellPoolBlocker[];
  shellPoolQueuePosition?: number;
  shellPoolQueueDepth?: number;
  currentRunId?: string;
  draftWorkspacePath?: string;
  resolveAgentLogo?: (agentName: string) => string | undefined;
  onDismissHybridNotice?: () => void;
  isFlowRefining?: boolean;
  workflowAgents?: Array<{ nodeId: string; agentName: string; label?: string }>;
  mentionableAgents?: Array<{ id: string; name: string; logo?: string }>;
  selectedMentionAgentId?: string | null;
  onMentionAgentChange?: (agentId: string | null) => void;
  composerAnnotations?: ComposerAnnotation[];
  composerAnnotationsOpen?: boolean;
  composerAnnotationsBusy?: boolean;
  onChangeComposerAnnotation?: (annotationId: string, comment: string) => void;
  onToggleComposerAnnotations?: () => void;
  onRemoveComposerAnnotation?: (annotationId: string) => void;
  onSaveComposerAnnotation?: (annotationId: string, comment: string) => void | Promise<void>;
  onClearComposerAnnotations?: () => void;
  composerScratchContext?: ComposerScratchContext | null;
  composerScratchOpen?: boolean;
  onToggleComposerScratch?: () => void;
  onClearComposerScratch?: () => void;
  canClearConversation?: boolean;
  onClearConversation?: (confirmation?: import('@yunbao/workstation-shared-types').TaskNoteClearConfirmation) => void;
  onPrepareClearConversation?: () => Promise<import('@yunbao/workstation-shared-types').TaskNoteClearConfirmation | undefined>;
  nativeDropSurfaceRef?: React.RefObject<HTMLElement | null>;
  onSlashCommand?: (id: SlashCommandId) => void | Promise<void>;
  slashNotice?: string | null;
  onDismissSlashNotice: () => void;
  mcpServerIds?: string[];
  showMcpBindingBadge?: boolean;
  onOpenMcpSettings?: () => void;
  onEnableWorktree?: () => void;
  worktreeActive?: boolean;
  onOpenWorkflows?: () => void;
  workflowActive?: boolean;
  showScheduledTasks?: boolean;
  scheduledWorkspacePath?: string;
  scheduledAgentId?: string | null;
  contextIndicator?: React.ReactNode;
  runtimeControls?: ComposerRuntimeControlsContract;
  /** Main chat keeps project, expert and permission in one stable configuration row. */
  workspaceControl?: React.ReactNode;
}

export interface ChatInputBarHandle {
  getCurrentContextLabels(): CurrentContextLabel[];
  loadForEdit(value: string, attachments: readonly Attachment[], options?: { source?: ComposerEditSource; preserveDraft?: boolean }): boolean;
  focus(): void;
  closeTransientSurfaces(): void;
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function uid() {
  return Math.random().toString(36).slice(2, 9);
}

function ComposerAddMenuRow({
  icon,
  name,
  description,
  ...props
}: Omit<React.ComponentProps<typeof G2MenuItem>, 'children'> & {
  icon: G2IconName;
  name: string;
  description: string;
}) {
  return (
    <G2MenuItem {...props} className="g2-composer-add-menu-row">
      <span className="g2-composer-add-menu-row-icon" aria-hidden>
        <G2IconGlyph name={icon} size={14} />
      </span>
      <span className="g2-composer-add-menu-row-name">{name}</span>
      <span className="g2-composer-add-menu-row-description">{description}</span>
    </G2MenuItem>
  );
}

function fileIcon(kind: Attachment['kind']): string {
  if (kind === 'image') return 'image';
  if (kind === 'video') return 'movie';
  if (kind === 'folder') return 'folder';
  if (kind === 'note') return 'edit_note';
  if (kind === 'quote') return 'chat';
  return 'description';
}

function resolveSessionTitle(runId: string, sessions: SessionRecord[]): string {
  const hit = sessions.find((item) => item.run_id === runId);
  const title = hit?.title?.trim();
  if (title) return title;
  return runId.length > 12 ? `${runId.slice(0, 8)}…` : runId;
}

function hybridRejectionNotice(status: string | undefined, lang: 'en' | 'zh'): string | null {
  if (!status?.startsWith('rejected_')) return null;
  const code = status.slice('rejected_'.length);
  // Superseded by pending-message queue (HRT-08).
  if (code === 'run_in_progress') return null;
  const messages: Record<string, { en: string; zh: string }> = {
    session_busy: {
      en: 'Hybrid shell is busy for this chat. Wait or press Stop.',
      zh: '此会话 Hybrid shell 忙碌中。请等待或点击 Stop。',
    },
    pool_full: {
      en: 'All Hybrid shell sessions are busy. Try again when another chat finishes.',
      zh: '所有 Hybrid shell 会话均在忙碌。请待其他会话完成后再试。',
    },
  };
  const entry = messages[code];
  if (!entry) return null;
  return lang === 'zh' ? entry.zh : entry.en;
}

function flattenFileTree(nodes: FileTreeNode[], prefix = ''): string[] {
  const paths: string[] = [];
  for (const node of nodes) {
    const p = prefix ? `${prefix}/${node.name}` : node.name;
    paths.push(p);
    if (node.children) paths.push(...flattenFileTree(node.children, p));
  }
  return paths;
}

// ─────────────────────────────────────────────────────────────────────────────
// Sub-components
// ─────────────────────────────────────────────────────────────────────────────

function AttachmentChip({
  att,
  ordinal,
  onRemove,
}: {
  att: Attachment;
  ordinal?: number;
  onRemove: (id: string) => void;
}) {
  const contextLabel = att.kind === 'file' && att.contextMode
    ? att.contextMode === 'extractable'
      ? '正文'
      : '路径'
    : null;
  return (
    <span className="g2-attachment-chip" data-kind={att.kind}>
      <span className="g2-attachment-tile">
        {att.kind === 'image' && att.dataUrl ? (
          <img
            src={att.dataUrl}
            alt={att.name}
            className="g2-attachment-thumbnail"
          />
        ) : att.kind === 'video' && att.dataUrl ? (
          <video
            src={att.dataUrl}
            aria-label={att.name}
            className="g2-attachment-thumbnail"
            muted
            playsInline
          />
        ) : (
          <YunbaoIcon
            name={resolveYunbaoIconName(fileIcon(att.kind))}
            role="metadata"
          />
        )}
      </span>
      {att.kind === 'task-record' && att.taskNoteMaterial ? <>
        <TaskNoteMaterialButton material={att.taskNoteMaterial} className="g2-attachment-name g2-task-record-attachment" />
      </> : att.kind === 'note' && typeof att.content === 'string'
        ? <NoteMaterialButton attachment={att} />
        : <span className="g2-attachment-name" title={att.name}>{att.name}</span>}
      {ordinal && <span className="g2-attachment-context">#{ordinal}</span>}
      {contextLabel ? (
        <span
          className="g2-attachment-context"
          title={att.contextMode === 'extractable'
            ? '发送时提取正文到当前上下文，不写入长期记忆'
            : '作为本地路径发送；可读取能力由当前 Agent 决定'}
        >
          {contextLabel}
        </span>
      ) : null}
      <button
        type="button"
        onClick={() => onRemove(att.id)}
        className="g2-attachment-remove"
        aria-label={`Remove ${att.name}${ordinal ? ` #${ordinal}` : ''}`}
      >
        <YunbaoIcon name="close" role="control" />
      </button>
    </span>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Main Component
// ─────────────────────────────────────────────────────────────────────────────

export const ChatInputBar = React.forwardRef<ChatInputBarHandle, ChatInputBarProps>(function ChatInputBar({
  onSendMessage,
  isRunning,
  isPlainLlmChat,
  queuedPromptCount = 0,
  steerablePromptCount = queuedPromptCount,
  onStopRun,
  stopExecutionActive = false,
  onContinueRun,
  onRewindFiles,
  runtimeSendAvailable = true,
  runtimeSendPending = false,
  runtimeContinuation = false,
  responseLimitAvailable = false,
  runtimeSteerAvailable = false,
  runtimeDeliveryPhase,
  runtimeSteerPending = false,
  fileArtifactsAvailable = true,
  awaitingContinue = false,
  notesMode = false,
  selectedWorkflowId,
  selectedWorkflowName,
  onClearSelectedWorkflow,
  workspaceFiles = [],
  sessions = [],
  skills = [],
  permissionMode,
  taskPermissionMode,
  taskCommandExecution,
  workflowPermissionMode,
  onPermissionModeChange,
  shellSessionStatus,
  shellPoolBlockerRunIds = [],
  shellPoolBlockers = [],
  shellPoolQueuePosition = 0,
  shellPoolQueueDepth = 0,
  currentRunId = '',
  draftWorkspacePath,
  resolveAgentLogo,
  onDismissHybridNotice,
  isFlowRefining = false,
  workflowAgents = [],
  mentionableAgents = [],
  selectedMentionAgentId = null,
  onMentionAgentChange,
  composerAnnotations = [],
  composerAnnotationsOpen = false,
  composerAnnotationsBusy = false,
  onChangeComposerAnnotation,
  onToggleComposerAnnotations,
  onRemoveComposerAnnotation,
  onSaveComposerAnnotation,
  onClearComposerAnnotations,
  composerScratchContext = null,
  composerScratchOpen = false,
  onToggleComposerScratch,
  onClearComposerScratch,
  canClearConversation = false,
  onClearConversation,
  onPrepareClearConversation,
  nativeDropSurfaceRef,
  onSlashCommand,
  slashNotice = null,
  onDismissSlashNotice,
  mcpServerIds = [],
  showMcpBindingBadge = false,
  onOpenMcpSettings,
  onEnableWorktree,
  worktreeActive = false,
  onOpenWorkflows,
  workflowActive = false,
  showScheduledTasks = false,
  scheduledWorkspacePath = '',
  scheduledAgentId = null,
  contextIndicator,
  runtimeControls,
  workspaceControl,
}, handleRef) {
  const { t, language } = useLanguage();
  const addMenuCopy = language === 'zh'
    ? {
        localFile: { name: '本地文件', description: '上传文件' },
        knowledgeBase: { name: '个人知识库', description: '搜索 Obsidian 笔记' },
        note: { name: '引用笔记', description: '从云宝笔记库选择' },
        file: { name: '文件', description: '上传文件' },
        target: { name: '目标', description: '设定目标并持续推进' },
        plan: { name: '计划', description: '启用计划模式' },
        workflow: { name: '工作流', description: '选择或管理云宝工作流' },
        more: { name: '更多', description: '云宝工作台功能' },
        back: { name: '返回', description: '常用操作' },
        scenario: { name: '天翼云场景' },
        projectFile: { name: '引用文件', description: '从工作区选择' },
        session: { name: '引用会话', description: '关联历史对话' },
        skill: { name: '调用技能', description: '选择云宝已加载技能' },
        rewind: { name: '回退文件', description: '恢复最近一次改动' },
        worktree: { name: 'Worktree 隔离', description: '为任务启用独立工作树' },
        scheduled: { name: '计划任务', description: '查看定时任务' },
        clear: { name: '清空对话', description: '移除当前会话消息' },
        clearConfirm: { name: '再次确认', description: '此操作不可撤销' },
      }
    : {
        localFile: { name: 'Local file', description: 'Upload a file' },
        knowledgeBase: { name: 'Knowledge base', description: 'Search Obsidian notes' },
        note: { name: 'Reference note', description: 'Choose from Yunbao Notes' },
        file: { name: 'File', description: 'Upload a file' },
        target: { name: 'Goal', description: 'Set a goal and keep progressing' },
        plan: { name: 'Plan', description: 'Enable plan mode' },
        workflow: { name: 'Workflow', description: 'Choose or manage Yunbao workflows' },
        more: { name: 'More', description: 'Yunbao Workstation features' },
        back: { name: 'Back', description: 'Common actions' },
        scenario: { name: 'Tianyi Cloud scenario' },
        projectFile: { name: 'Reference file', description: 'Choose from the workspace' },
        session: { name: 'Reference conversation', description: 'Link a previous conversation' },
        skill: { name: 'Use skill', description: 'Choose a loaded Yunbao skill' },
        rewind: { name: 'Rewind files', description: 'Restore the latest edit' },
        worktree: { name: 'Worktree isolation', description: 'Use an isolated worktree' },
        scheduled: { name: 'Scheduled tasks', description: 'View scheduled tasks' },
        clear: { name: 'Clear conversation', description: 'Remove messages from this conversation' },
        clearConfirm: { name: 'Confirm again', description: 'This action cannot be undone' },
      };
  const [dismissedNoticeKey, setDismissedNoticeKey] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // 输入草稿只属于输入组件：键入不再使三千多行 ChatFeed 与全部历史消息重新渲染。
  // The existing per-run draft is now also the mounted input's owner. A late
  // cancellation can restore its original run even after this input unmounts.
  const subscribeDraft = useCallback((listener: () => void) => subscribeComposerDraft(currentRunId, listener), [currentRunId]);
  const getDraft = useCallback(() => readComposerDraft(currentRunId), [currentRunId]);
  const draft = useSyncExternalStore(subscribeDraft, getDraft, getDraft);
  const getDraftError = useCallback(() => readComposerDraftPersistenceError(currentRunId), [currentRunId]);
  const draftPersistenceError = useSyncExternalStore(subscribeDraft, getDraftError, getDraftError);
  const { inputValue, attachments, editSource, editNotice } = draft;
  const [previewRunId, setPreviewRunId] = useState<string | null>(null);
  const canPreviewDraft = inputValue.length >= 1000;
  const currentContextLabelsRef = useRef<CurrentContextLabel[]>([]);
  const setInputValue = useCallback((nextValue: React.SetStateAction<string>) => {
    updateComposerDraft(currentRunId, (previous) => {
      const value = typeof nextValue === 'function' ? nextValue(previous.inputValue) : nextValue;
      return value === previous.inputValue ? previous : { ...previous, inputValue: value };
    });
  }, [currentRunId]);
  const setAttachments = useCallback((
    nextValue: React.SetStateAction<Attachment[]>,
    transfer?: { transferId: string; attachmentId: string },
  ) => {
    updateComposerDraft(currentRunId, previous => {
      const value = typeof nextValue === 'function' ? nextValue(previous.attachments) : nextValue;
      if (!transfer) return value === previous.attachments ? previous : { ...previous, attachments: value };
      return {
        ...previous,
        attachments: value,
        transferCommits: [...(previous.transferCommits ?? []), {
          transferId: transfer.transferId,
          attachment: value.find(item => item.id === transfer.attachmentId)!,
        }],
      };
    });
  }, [currentRunId]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const composerInputWrapRef = useRef<HTMLDivElement>(null);
  const attachButtonRef = useRef<HTMLButtonElement>(null);
  const attachMenuRef = useRef<HTMLDivElement>(null);
  const compositionActiveRef = useRef(false);
  const skillTriggerStartRef = useRef<number | null>(null);
  const sessionTriggerStartRef = useRef<number | null>(null);
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [composerGrown, setComposerGrown] = useState(false);

  const submissionRef = useRef<object | null>(null);
  const [submitting, setSubmitting] = useState(false);
  useImperativeHandle(handleRef, () => ({
    getCurrentContextLabels: () => [...currentContextLabelsRef.current],
    loadForEdit: (value, nextAttachments, options) => {
      updateComposerDraft(currentRunId, current => {
        const previous = options?.preserveDraft ? current : emptyComposerDraft;
        const text = [previous.inputValue, value].filter(Boolean).join('\n\n');
        const context = [previous.editSource, options?.source]
          .flatMap(source => source ? [restoreQueuedPromptSourceText(source, '')] : [])
          .filter(Boolean).join('\n\n');
        return {
          ...previous,
          expertId: current.expertId,
          // Even a deliberate draft replacement must settle its outstanding
          // transfer as removed, not silently forget the source's receipt.
          transferCommits: current.transferCommits,
          inputValue: text,
          attachments: [...previous.attachments, ...nextAttachments.filter(item => !previous.attachments.some(existing => existing.id === item.id))],
          editSource: context ? { text, sourceText: `${context}\n\n${text}` } : undefined,
          editNotice: previous.inputValue || previous.attachments.length
            ? '已撤回到输入框；原草稿与附件保留，撤回内容已追加，请核对后发送。'
            : '已撤回到输入框，请核对后发送。',
        };
      });
      window.requestAnimationFrame(() => {
        const textarea = textareaRef.current;
        if (!textarea?.isConnected || draftRunRef.current !== currentRunId) return;
        textarea.focus();
        const length = readComposerDraft(currentRunId).inputValue.length;
        textarea.setSelectionRange(length, length);
      });
      return true;
    },
    focus: () => textareaRef.current?.focus(),
    closeTransientSurfaces: () => closeComposerTransientSurfaces(),
  }), [currentRunId, setInputValue]);
  currentContextLabelsRef.current = [
    ...attachments.map((attachment): CurrentContextLabel => ({
      kind: attachment.kind === 'note'
        ? 'note_snapshot'
        : attachment.kind === 'quote'
          ? 'message_quote'
          : 'attachment',
      label: attachment.name,
    })),
    ...(composerAnnotations.length > 0
      ? [{
          kind: 'annotation' as const,
          label: `${composerAnnotations.length} 条评论`,
        }]
      : []),
    ...(composerScratchContext
      ? [{ kind: 'scratch' as const, label: '1 条侧聊结论' }]
      : []),
  ];
  const draftRunRef = useRef(currentRunId);
  useLayoutEffect(() => {
    const previousRunId = draftRunRef.current;
    if (previousRunId === currentRunId) return;
    submissionRef.current = null;
    setSubmitting(false);
    draftRunRef.current = currentRunId;
    setAttachmentDropError(null);
    setIsDragging(false);
    setComposerExpanded(false);
    setPreviewRunId(null);
  }, [currentRunId]);
  useEffect(() => () => {
    submissionRef.current = null;
  }, []);
  const [isDragging, setIsDragging] = useState(false);
  const [attachmentDropError, setAttachmentDropError] = useState<string | null>(null);
  const [confirmClearConversation, setConfirmClearConversation] = useState(false);
  const [clearPreparation, setClearPreparation] = useState<{ busy: boolean; error: string | null; confirmation?: import('@yunbao/workstation-shared-types').TaskNoteClearConfirmation }>({ busy: false, error: null });
  const clearPreparationIdRef = useRef(0);
  const [sessionReferenceLoadingId, setSessionReferenceLoadingId] = useState<string | null>(null);

  // Menus
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [attachMenuPage, setAttachMenuPage] = useState<'main' | 'more'>('main');
  const [goalModeArmed, setGoalModeArmed] = useState(false);
  const [scheduledTasksOpen, setScheduledTasksOpen] = useState(false);
  useEffect(() => {
    setAttachMenuPage('main');
    clearPreparationIdRef.current += 1;
    setClearPreparation({ busy: false, error: null });
    setConfirmClearConversation(false);
    setGoalModeArmed(false);
    setNotePickerOpen(false);
    skillTriggerStartRef.current = null;
    sessionTriggerStartRef.current = null;
  }, [currentRunId]);
  // 批次D·Obsidian「入」：个人知识库搜索浮层（搜索→选笔记→内容引用注入输入框）
  const [kbSearchOpen, setKbSearchOpen] = useState(false);
  const [kbQuery, setKbQuery] = useState('');
  const [kbResults, setKbResults] = useState<string[] | null>(null);
  const [kbError, setKbError] = useState<string | null>(null);
  const [kbLoading, setKbLoading] = useState(false);
  const runKbSearch = async () => {
    const q = kbQuery.trim();
    if (!q || kbLoading) return;
    setKbLoading(true);
    setKbError(null);
    try {
      const body = await searchObsidianNotes(q, 10);
      setKbResults(body.results ?? []);
    } catch (err) {
      setKbError(err instanceof Error ? err.message : String(err));
    }
    setKbLoading(false);
  };
  const pickKbNote = async (name: string) => {
    setKbLoading(true);
    try {
      const body = await readObsidianNote(name);
      if (!body.content) {
        setKbError('读取失败');
      } else {
        const excerpt = body.content.slice(0, 2000);
        setInputValue((prev) =>
          `${prev ? `${prev}\n\n` : ''}> 引用知识库「${name}」：\n${excerpt}${body.content.length > 2000 ? '\n…（已截取前 2000 字）' : ''}\n\n`,
        );
        setKbSearchOpen(false);
      }
    } catch (err) {
      setKbError(err instanceof Error ? err.message : String(err));
    }
    setKbLoading(false);
  };
  const [permissionMenuOpen, setPermissionMenuOpen] = useState(false);
  const permissionControlRef = useRef<HTMLDivElement>(null);
  const permissionMenuRef = useRef<HTMLDivElement>(null);
  const [scenarioMenuOpen, setScenarioMenuOpen] = useState(false);
  // Image#114：「AI 帮写」钮（NotesMode 编辑区）→ 打开陪写指令菜单
  useEffect(() => {
    if (!notesMode) return;
    const handler = () => setScenarioMenuOpen(true);
    window.addEventListener('yunbao:open-note-actions', handler);
    return () => window.removeEventListener('yunbao:open-note-actions', handler);
  }, [notesMode]);
  // #56（Image#97 ima 式）：笔记陪写自定义指令（localStorage 持久化）+ 创建指令内联表单
  const [noteCmds, setNoteCmds] = useState<Array<{ name: string; prompt: string }>>(() => {
    try {
      return JSON.parse(localStorage.getItem('yunbao.noteCommands') || '[]');
    } catch {
      return [];
    }
  });
  const [cmdCreating, setCmdCreating] = useState(false);
  const [cmdName, setCmdName] = useState('');
  const [cmdPrompt, setCmdPrompt] = useState('');
  const saveNoteCmds = (next: Array<{ name: string; prompt: string }>) => {
    setNoteCmds(next);
    try {
      localStorage.setItem('yunbao.noteCommands', JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  // 天翼云场景（与云宝设置面板共用 localStorage['ctyun_scenario']，双向互通）
  const [scenarioId, setScenarioId] = useState<string>(() => getStoredScenario());
  const currentScenario = scenarioById(scenarioId);

  // 语音输入（转写 final 时追加到输入框；对标桌宠说话→填入不发送）
  const inputBeforeVoiceRef = useRef('');
  const voice = useVoiceInput((finalText) => {
    const base = inputBeforeVoiceRef.current;
    setInputValue(base ? `${base} ${finalText}` : finalText);
    window.dispatchEvent(new CustomEvent('yunbao:focus-input'));
  });
  useEffect(() => {
    if (voice.listening) inputBeforeVoiceRef.current = inputValue;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice.listening]);

  useEffect(() => {
    if (!canClearConversation || !attachMenuOpen) {
      clearPreparationIdRef.current += 1;
      setClearPreparation({ busy: false, error: null });
      setConfirmClearConversation(false);
    }
  }, [canClearConversation, attachMenuOpen]);

  // Popovers
  const [skillPickerOpen, setSkillPickerOpen] = useState(false);
  const [sessionPickerOpen, setSessionPickerOpen] = useState(false);
  const [notePickerOpen, setNotePickerOpen] = useState(false);
  const [agentPickerOpen, setAgentPickerOpen] = useState(false);
  const [fileBrowserOpen, setFileBrowserOpen] = useState(false);

  const [skillFilter, setSkillFilter] = useState('');
  const [activeSkillKey, setActiveSkillKey] = useState<string | null>(null);
  const skillPickerId = useId();
  useEffect(() => setActiveSkillKey(null), [skillFilter, skillPickerOpen]);
  const skillDescription = useCallback((target: HTMLElement) => <div>{target.dataset.pickerDescription}</div>, []);
  const [sessionFilter, setSessionFilter] = useState('');
  const [noteFilter, setNoteFilter] = useState('');
  const [agentFilter, setAgentFilter] = useState('');
  const [fileFilter, setFileFilter] = useState('');
  const [searchedFiles, setSearchedFiles] = useState<FileTreeNode[]>([]);
  const [fileSearchLoading, setFileSearchLoading] = useState(false);
  const [fileSearchError, setFileSearchError] = useState<string | null>(null);
  const [fileSearchTruncated, setFileSearchTruncated] = useState(false);
  const fileTriggerStartRef = useRef<number | null>(null);
  const fileSearchQuery = agentPickerOpen ? agentFilter : fileFilter;
  useEffect(() => {
    if ((!agentPickerOpen && !fileBrowserOpen) || !fileArtifactsAvailable) return;
    const controller = new AbortController();
    setSearchedFiles([]);
    setFileSearchLoading(true);
    setFileSearchError(null);
    setFileSearchTruncated(false);
    const timer = window.setTimeout(() => {
      void searchWorkspaceFiles(fileSearchQuery, currentRunId, controller.signal).then(result => {
        if (controller.signal.aborted) return;
        setSearchedFiles(result.files);
        setFileSearchTruncated(result.truncated);
      }).catch(error => {
        if (!controller.signal.aborted) setFileSearchError(error instanceof Error ? error.message : String(error));
      }).finally(() => { if (!controller.signal.aborted) setFileSearchLoading(false); });
    }, 120);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [agentPickerOpen, fileBrowserOpen, fileSearchQuery, currentRunId, fileArtifactsAvailable]);
  const [workspaceNotes, setWorkspaceNotes] = useState<WorkspaceNote[]>([]);
  const [notePickerLoading, setNotePickerLoading] = useState(false);
  const [notePickerError, setNotePickerError] = useState<string | null>(null);
  const [noteReferenceLoadingPath, setNoteReferenceLoadingPath] = useState<string | null>(null);

  const closeComposerTransientSurfaces = useCallback(() => {
    setAttachMenuOpen(false);
    setAttachMenuPage('main');
    setPermissionMenuOpen(false);
    setScenarioMenuOpen(false);
    setSkillPickerOpen(false);
    setSessionPickerOpen(false);
    setNotePickerOpen(false);
    setAgentPickerOpen(false);
    setFileBrowserOpen(false);
    setKbSearchOpen(false);
    setScheduledTasksOpen(false);
  }, []);

  const closeAttachMenu = useCallback((restoreFocus = false) => {
    setAttachMenuOpen(false);
    setAttachMenuPage('main');
    if (restoreFocus) {
      window.requestAnimationFrame(() => attachButtonRef.current?.focus());
    }
  }, []);

  const handleAttachMenuKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeAttachMenu(true);
      return;
    }
    if (event.key === 'Tab') {
      closeAttachMenu(false);
    }
  }, [closeAttachMenu]);

  useLayoutEffect(() => {
    if (!attachMenuOpen) return undefined;
    const frame = window.requestAnimationFrame(() => {
      attachMenuRef.current
        ?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
        ?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [attachMenuOpen, attachMenuPage]);

  useLayoutEffect(() => {
    const control = permissionControlRef.current;
    const menu = permissionMenuRef.current;
    if (!permissionMenuOpen || !control || !menu) return;
    const place = () => {
      menu.style.maxHeight = `${Math.max(0, window.innerHeight - 16)}px`;
      const position = positionG2AnchoredMenu(control.getBoundingClientRect(),
        { width: menu.offsetWidth, height: menu.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight });
      menu.style.left = `${position.left}px`;
      menu.style.top = `${position.top}px`;
    };
    place();
    menu.querySelector<HTMLButtonElement>('[role="menuitemradio"][aria-checked="true"]')?.focus({ preventScroll: true });
    const observer = new ResizeObserver(place);
    observer.observe(control);
    observer.observe(menu);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [permissionMenuOpen, taskPermissionMode, workflowPermissionMode]);

  // Close all menus on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)
        && !permissionMenuRef.current?.contains(e.target as Node)) {
        closeComposerTransientSurfaces();
      }
    };
    window.addEventListener('mousedown', handler);
    return () => window.removeEventListener('mousedown', handler);
  }, [closeComposerTransientSurfaces]);

  // 场景在设置面板被改时同步高亮（双向互通）
  useEffect(() => {
    const onScenarioChanged = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (typeof id === 'string') setScenarioId(id);
    };
    window.addEventListener('ctyun:scenario-changed', onScenarioChanged as EventListener);
    return () => window.removeEventListener('ctyun:scenario-changed', onScenarioChanged as EventListener);
  }, []);

  // ChoiceCard 点击填入后抢回焦点 + 光标移末尾（port 桌宠 HermesPetFocusInputField）
  useEffect(() => {
    const onFocusInput = () => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      const end = ta.value.length;
      ta.setSelectionRange(end, end);
    };
    window.addEventListener('yunbao:focus-input', onFocusInput);
    return () => window.removeEventListener('yunbao:focus-input', onFocusInput);
  }, []);

  // Like Kimi's intrinsic editor, CSS owns height. Keep the native textarea for
  // IME/accessibility; never reset its height and force the whole chat to lay out
  // on each key. This observer only controls the existing expand affordance.
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const observer = new ResizeObserver(([entry]) => {
      const minimum = Number.parseFloat(getComputedStyle(textarea).minHeight);
      setComposerGrown(entry.contentRect.height > minimum);
    });
    observer.observe(textarea);
    return () => observer.disconnect();
  }, []);

  // ── Attachment helpers ──────────────────────────────────────────────────────

  const addFilePath = useCallback((path: string, isFolder = false) => {
    const description = describeAttachmentPath(path, isFolder);
    if (description.kind === 'unsupported-legacy-office') {
      setAttachmentDropError(
        language === 'zh'
          ? `暂不支持旧版 Office ${description.extension}；请另存为 ${description.extension}x 后再发送`
          : `Legacy Office ${description.extension} is not supported. Save it as ${description.extension}x and try again.`,
      );
      return false;
    }
    setAttachments(previous => appendPathAttachment(previous, path, isFolder, uid));
    return true;
  }, [language, setAttachments]);

  // Finder → Tauri 2 窗口级原生拖放桥。安装态的 OS drop 先由 App
  // 统一换算为 CSS 坐标，再由输入器按自己的真实 DOM 范围消费。
  useEffect(() => {
    const handleNativeDrop = (event: Event) => {
      const container = containerRef.current;
      if (!container) {
        setIsDragging(false);
        return;
      }
      const surface = nativeDropSurfaceRef?.current ?? container;
      const detail = (event as CustomEvent<NativeFileDropDetail>).detail;
      // The window bridge also reaches inactive panes and covered composers.
      if (detail.type !== 'leave' && !surface.contains(document.elementFromPoint(detail.position.x, detail.position.y))) {
        setIsDragging(false);
        return;
      }
      const action = classifyNativeComposerDrop(detail, surface.getBoundingClientRect());
      if (action.kind === 'hover') {
        setAttachmentDropError(null);
        setIsDragging(true);
        return;
      }
      setIsDragging(false);
      if (action.kind === 'drop') {
        setAttachmentDropError(null);
        for (const path of new Set(action.paths)) {
          if (describeAttachmentPath(path).kind === 'extractable') {
            void importComposerFiles(currentRunId, [path], language, draftWorkspacePath);
          } else {
            addFilePath(path);
          }
        }
      } else if (action.kind === 'reject') {
        setAttachmentDropError(
          language === 'zh'
            ? '未识别到可用文件，请重试或使用“+ 添加附件”'
            : 'No usable file was detected. Try again or use “+ Add attachment”.',
        );
      }
    };
    window.addEventListener(NATIVE_FILE_DROP_EVENT, handleNativeDrop);
    return () => {
      window.removeEventListener(NATIVE_FILE_DROP_EVENT, handleNativeDrop);
    };
  }, [addFilePath, currentRunId, draftWorkspacePath, language, nativeDropSurfaceRef]);

  const addNoteContext = useCallback((context: ComposerNoteContext, transferId?: string) => {
    const attachment: Attachment = {
      id: context.id || uid(),
      kind: 'note',
      name: context.name,
      path: context.path,
      content: context.content,
      noteSelection: context.selection,
      mimeType: 'text/markdown',
    };
    setAttachments((previous) => [
      ...previous.filter(
        (attachment) => !(attachment.kind === 'note' && (attachment.id === context.id
          || (!attachment.noteSelection && !context.selection && attachment.path === context.path))),
      ),
      attachment,
    ], transferId ? { transferId, attachmentId: attachment.id } : undefined);
  }, [setAttachments]);

  const openWorkspaceNotePicker = useCallback(() => {
    closeComposerTransientSurfaces();
    skillTriggerStartRef.current = null;
    sessionTriggerStartRef.current = null;
    setNotePickerOpen(true);
    setNoteFilter('');
    setNotePickerError(null);
    setNotePickerLoading(true);
    void listWorkspaceNotes()
      .then(({ notes }) => setWorkspaceNotes(notes))
      .catch((error) => {
        setNotePickerError(
          error instanceof Error ? error.message : '读取云宝笔记库失败',
        );
      })
      .finally(() => setNotePickerLoading(false));
  }, [closeComposerTransientSurfaces]);

  const insertWorkspaceNote = useCallback((note: WorkspaceNote) => {
    setAttachmentDropError(null);
    setNotePickerError(null);
    setNoteReferenceLoadingPath(note.path);
    void loadComposerNoteContext(note)
      .then((context) => {
        addNoteContext(context);
        setNotePickerOpen(false);
        textareaRef.current?.focus();
      })
      .catch((error) => {
        setNotePickerError(
          error instanceof Error ? error.message : '读取云宝笔记失败',
        );
      })
      .finally(() => setNoteReferenceLoadingPath(null));
  }, [addNoteContext]);

  const addMessageQuote = useCallback((quote: {
    id: string;
    text: string;
    sourceRunId?: string;
    sourceTitle?: string;
  }, transferId?: string) => {
    setAttachments((previous) => [
      ...previous.filter(
        (attachment) => !(attachment.kind === 'quote' && attachment.id === quote.id),
      ),
      {
        id: quote.id,
        kind: 'quote',
        name: quote.sourceRunId === currentRunId
          ? '引用所选内容'
          : quote.sourceTitle
            ? `来自「${quote.sourceTitle}」`
            : '来自另一段对话',
        content: quote.text,
        sourceRunId: quote.sourceRunId,
        sourceTitle: quote.sourceTitle,
      },
    ], transferId ? { transferId, attachmentId: quote.id } : undefined);
  }, [currentRunId, setAttachments]);

  const removeAttachment = useCallback((id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  }, [setAttachments]);

  // 整篇笔记引用按目标会话路由。笔记内容在“引用”时截成不可变快照，
  // 避免返回主界面后因当前笔记切换而把错误内容发送出去。
  useEffect(() => {
    for (const context of takeComposerNoteContexts(currentRunId)) addNoteContext(context);
    const onNoteContext = (event: Event) => {
      const context = (event as CustomEvent<PendingComposerNoteContext>).detail;
      if (!context || context.targetRunId !== currentRunId) return;
      addNoteContext(context);
      // 事件已经被目标输入框消费，同时从挂载缓冲移除，防止重挂载后重复出现。
      takeComposerNoteContexts(currentRunId);
    };
    window.addEventListener(NOTE_CONTEXT_EVENT, onNoteContext as EventListener);
    return () => window.removeEventListener(NOTE_CONTEXT_EVENT, onNoteContext as EventListener);
  }, [addNoteContext, currentRunId]);

  useLayoutEffect(() => {
    // Strict Mode can repeat a committed layout effect. Only settle bindings
    // from this render that the original draft still owns, never newer ones.
    const commits = draft.transferCommits?.filter(pending =>
      readComposerDraft(currentRunId).transferCommits?.includes(pending));
    if (!commits?.length) return;
    for (const pending of commits) {
      if (attachments.includes(pending.attachment)) {
        markComposerTransferAttached(pending.transferId, currentRunId);
      } else {
        failComposerTransfer(pending.transferId, currentRunId,
          '附入前材料已被替换或移除，未确认接收；请核对目标草稿。', true);
      }
    }
    updateComposerDraft(currentRunId, current => {
      const remaining = current.transferCommits?.filter(pending => !commits.includes(pending));
      return { ...current, transferCommits: remaining };
    });
  }, [attachments, currentRunId, draft.transferCommits]);
  useEffect(() => {
    const consumeTransfers = () => {
      for (const envelope of takeComposerTransfers(currentRunId)) {
        if (envelope.kind === 'task_note_selection') {
          const incoming = taskNoteMaterialAttachment(envelope.payload);
          setAttachments((previous) => {
            // A new transfer may reuse an existing immutable material. Its
            // binding still requires a layout commit, not a second chip.
            if (previous.some((item) => item.id === incoming.id)) return previous;
            return [...previous, incoming];
          }, { transferId: envelope.transferId, attachmentId: incoming.id });
          textareaRef.current?.focus({ preventScroll: true });
        } else if (envelope.kind === 'note_snapshot') {
          addNoteContext(envelope.payload, envelope.transferId);
        } else {
          addMessageQuote({
            id: envelope.transferId,
            text: envelope.payload.text,
            sourceRunId: envelope.sourceRunId,
            sourceTitle: envelope.payload.sourceTitle,
          }, envelope.transferId);
        }
      }
    };
    consumeTransfers();
    const onTransfer = (event: Event) => {
      const targetRunId = String(
        (event as CustomEvent<{ targetRunId?: string }>).detail?.targetRunId ?? '',
      );
      if (targetRunId !== currentRunId) return;
      consumeTransfers();
    };
    window.addEventListener(COMPOSER_TRANSFER_EVENT, onTransfer as EventListener);
    return () => window.removeEventListener(
      COMPOSER_TRANSFER_EVENT,
      onTransfer as EventListener,
    );
  }, [addMessageQuote, addNoteContext, currentRunId, setAttachments]);

  // Every queued attachment owns an exact conversation id. Mounting, switching
  // tabs, or opening Notes can therefore never broadcast it into another input.
  useEffect(() => {
    const consumePending = () => {
      for (const paths of takePendingComposerFilePaths(currentRunId)) {
        setAttachmentDropError(null);
        for (const item of paths) {
          if (typeof item === 'string') {
            const base = item.split('/').pop() || item;
            addFilePath(item, !base.includes('.'));
          } else {
            addFilePath(item.path, item.folder);
          }
        }
      }
    };
    consumePending();
    const onAttach = (e: Event) => {
      const detail = (e as CustomEvent<{ targetRunId?: string }>).detail;
      if (detail?.targetRunId !== currentRunId) return;
      consumePending();
    };
    window.addEventListener(COMPOSER_FILE_EVENT, onAttach as EventListener);
    return () => window.removeEventListener(COMPOSER_FILE_EVENT, onAttach as EventListener);
  }, [addFilePath, currentRunId]);

  const addBrowserFiles = useCallback((files: File[]) => {
    setAttachmentDropError(null);
    void importComposerFiles(currentRunId, files, language, draftWorkspacePath);
  }, [currentRunId, language, draftWorkspacePath]);

  const handlePaste = useCallback((event: React.ClipboardEvent) => {
    const files = Array.from(event.clipboardData.files);
    if (!files.length) return;
    event.preventDefault();
    addBrowserFiles(files);
  }, [addBrowserFiles]);

  // ── Drag & Drop handler ─────────────────────────────────────────────────────

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    if (!containerRef.current?.contains(e.relatedTarget as Node)) {
      setIsDragging(false);
    }
  }, []);

  const unresolvedAttachments = attachments.some(attachment => attachment.importState);
  const importingAttachments = attachments.some(attachment => attachment.importState === 'reading');
  const attachmentOrdinals = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { name } of attachments) counts.set(name, (counts.get(name) ?? 0) + 1);
    return attachments.map(({ name }, index) => counts.get(name)! > 1 ? index + 1 : undefined);
  }, [attachments]);
  const failedImports = attachments.flatMap((attachment, index) => {
    if (attachment.importState !== 'failed') return [];
    const ordinal = attachmentOrdinals[index];
    return [`${attachment.name}${ordinal ? ` #${ordinal}` : ''} · ${attachment.importError}`];
  });

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      setAttachmentDropError(null);

      // Files dropped from OS
      if (e.dataTransfer.files.length > 0) {
        void addBrowserFiles(Array.from(e.dataTransfer.files));
        return;
      }

      const raw = e.dataTransfer.getData(WORKSPACE_PATH_DROP_MIME);
      const path = parseWorkspacePathDrop(raw, currentRunId);
      if (path) addFilePath(path.path, path.folder);
      else if (raw) {
        setAttachmentDropError(language === 'zh' ? '该文件来自其他会话的项目，请在原项目中添加。'
          : 'This file is from another conversation. Attach it in its original project.');
      }
    },
    [addBrowserFiles, addFilePath, currentRunId, language],
  );

  // ── Local file picker ───────────────────────────────────────────────────────

  const handleLocalFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      if (!e.target.files) return;
      void addBrowserFiles(Array.from(e.target.files));
      e.target.value = '';
    },
    [addBrowserFiles],
  );

  // ── Send ────────────────────────────────────────────────────────────────────

  const runSlashCommand = useCallback(
    (command: SlashCommand) => {
      skillTriggerStartRef.current = null;
      setSkillPickerOpen(false);
      setInputValue('');
      void onSlashCommand?.(command.id);
      textareaRef.current?.focus();
    },
    [onSlashCommand, setInputValue],
  );

  const handleSend = useCallback(async (intent: ComposerSubmitIntent = 'submit') => {
    if (isComposerDraftUnread(currentRunId)) return;
    const selected = readComposerDraft(currentRunId).attachments;
    const checkingClassicReceipt = intent === 'steer' && runtimeSteerPending && !runtimeContinuation;
    if (submissionRef.current || selected !== attachments || (!checkingClassicReceipt && selected.some(item => item.importState))
      || (intent === 'submit' && !runtimeSendAvailable)) return;
    if (intent === 'steer' && (!isPlainLlmChat || (!runtimeSteerAvailable && !runtimeSteerPending) || (runtimeSendAvailable && !isRunning && !runtimeSteerPending))) {
      setAttachmentDropError('当前执行尚不能接收补充。内容仍在输入框；未自动排队、发送或恢复任务。');
      return;
    }
    if (
      !inputValue.trim()
      && attachments.length === 0
      && composerAnnotations.length === 0
      && !composerScratchContext
      && !(intent === 'steer' && steerablePromptCount > 0)
      && !(intent === 'steer' && runtimeSteerPending)
      && !(intent === 'submit' && runtimeSendPending)
    ) return;
    const slashCommand = matchExactSlashCommand(inputValue);
    if (
      intent === 'submit'
      && slashCommand
      && !draft.teamTask
      && !runtimeContinuation
      && onSlashCommand
      && attachments.length === 0
      && composerAnnotations.length === 0
      && !composerScratchContext
    ) {
      runSlashCommand(slashCommand);
      return;
    }
    const submission = {};
    submissionRef.current = submission;
    setSubmitting(true);
    setAttachmentDropError(null);
    try {
      const materials = attachments.flatMap((item) => item.taskNoteMaterial ? [item.taskNoteMaterial] : []);
      if (!(intent === 'steer' && runtimeSteerPending)) {
        checkTaskNoteMaterialSize(materials);
        if (materials.length && !inputValue.trim()) throw new Error('请写明希望如何使用这些任务记录；选材仍在输入框中。');
      }
      const accepted = await onSendMessage(inputValue, attachments, intent, goalModeArmed ? 'goal' : null, editSource);
      if (accepted === false) return;
      // An accepted send can mount the original approval card before this
      // promise settles. Finish its exact draft even if that unmounts this
      // input; newer edits and other run drafts still belong to their owners.
      updateComposerDraft(currentRunId, current => ({
        ...current,
        attachments: current.attachments.filter(item => !attachments.includes(item)),
        inputValue: current.textRevision === draft.textRevision && current.inputValue === inputValue ? '' : current.inputValue,
        editSource: current.editSource === editSource ? undefined : current.editSource,
        editNotice: current.editSource === editSource ? undefined : current.editNotice,
        responseMaxChars: current.responseMaxChars === draft.responseMaxChars ? undefined : current.responseMaxChars,
      }));
      if (submissionRef.current !== submission) return;
      setGoalModeArmed(false);
      setComposerExpanded(false);
    } catch (error) {
      if (submissionRef.current === submission) setAttachmentDropError(error instanceof Error ? error.message : String(error));
    } finally {
      if (submissionRef.current === submission) { submissionRef.current = null; setSubmitting(false); }
    }
  }, [
    currentRunId,
    editSource,
    inputValue,
    draft.textRevision,
    attachments,
    composerAnnotations.length,
    composerScratchContext,
    goalModeArmed,
    queuedPromptCount,
    steerablePromptCount,
    onSendMessage,
    onSlashCommand,
    runSlashCommand,
    runtimeSendAvailable,
    runtimeSendPending,
    runtimeContinuation,
    runtimeSteerAvailable,
    runtimeSteerPending,
    isRunning,
    isPlainLlmChat,
    setInputValue,
  ]);

  const handleInputChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const val = e.target.value;
      setInputValue(val);

      // Detect slash trigger for skills
      const lastSlash = val.lastIndexOf('/');
      if (lastSlash !== -1 && (lastSlash === 0 || val[lastSlash - 1] === ' ' || val[lastSlash - 1] === '\n')) {
        const fragment = val.slice(lastSlash + 1);
        if (!fragment.includes(' ')) {
          closeComposerTransientSurfaces();
          skillTriggerStartRef.current = lastSlash;
          sessionTriggerStartRef.current = null;
          setSkillFilter(fragment);
          setSkillPickerOpen(true);
          setSessionPickerOpen(false);
          return;
        }
      }
      skillTriggerStartRef.current = null;
      setSkillPickerOpen(false);

      // Detect @ trigger for agent mentions
      const lastAt = val.lastIndexOf('@');
      if (
        lastAt !== -1
        && (lastAt === 0 || val[lastAt - 1] === ' ' || val[lastAt - 1] === '\n')
      ) {
        const fragment = val.slice(lastAt + 1);
        if (!fragment.includes(' ')) {
          closeComposerTransientSurfaces();
          skillTriggerStartRef.current = null;
          sessionTriggerStartRef.current = null;
          setAgentFilter(fragment);
          fileTriggerStartRef.current = lastAt;
          setAgentPickerOpen(true);
          setSessionPickerOpen(false);
          setSkillPickerOpen(false);
          return;
        }
      }
      setAgentPickerOpen(false);
      fileTriggerStartRef.current = null;

      // Detect hash trigger for sessions
      const lastHash = val.lastIndexOf('#');
      if (lastHash !== -1 && (lastHash === 0 || val[lastHash - 1] === ' ' || val[lastHash - 1] === '\n')) {
        const fragment = val.slice(lastHash + 1);
        if (!fragment.includes(' ')) {
          closeComposerTransientSurfaces();
          sessionTriggerStartRef.current = lastHash;
          setSessionFilter(fragment);
          setSessionPickerOpen(true);
          return;
        }
      }
      sessionTriggerStartRef.current = null;
      setSessionPickerOpen(false);
    },
    [closeComposerTransientSurfaces, setInputValue],
  );

  const insertMentionAgent = useCallback(
    (agentName: string) => {
      const lastAt = inputValue.lastIndexOf('@');
      const before = lastAt >= 0 ? inputValue.slice(0, lastAt) : inputValue;
      setInputValue(`${before}@${agentName} `);
      setAgentPickerOpen(false);
      textareaRef.current?.focus();
    },
    [inputValue, setInputValue],
  );

  const insertWorkflowAgent = useCallback(
    (step: { label?: string; agentName: string }) => {
      insertMentionAgent(step.label?.trim() || step.agentName);
    },
    [insertMentionAgent],
  );

  // ── Skill / Session insert ──────────────────────────────────────────────────

  const insertSkill = useCallback(
    (skill: ScannedSkill) => {
      setInputValue(applyComposerPickerSelection(
        inputValue,
        skillTriggerStartRef.current,
        '/',
        `/skill:${skill.key}`,
      ));
      skillTriggerStartRef.current = null;
      setSkillPickerOpen(false);
      textareaRef.current?.focus();
    },
    [inputValue, setInputValue],
  );

  const expertControls = runtimeControls?.expert;
  const draftExperts = useDraftExperts(notesMode ? undefined : expertControls);
  const boundMethods = selectedWorkflowId || runtimeContinuation || expertControls?.runtimeSource
    || expertControls?.supportsExperts === false ? []
    : skills.filter(skill => draftExperts.roles.some(role => role?.skills?.includes(skill.key)));
  const selectedMethods = boundMethods.length ? collectComposerSkillInvocations(inputValue) : [];

  const insertSession = useCallback(
    (session: SessionRecord) => {
      const label = sessionDisplayTitle(session);
      const nextInputValue = removeComposerPickerTrigger(
        inputValue,
        sessionTriggerStartRef.current,
        '#',
      );
      sessionTriggerStartRef.current = null;
      setInputValue(nextInputValue);
      setSessionPickerOpen(false);
      setAttachmentDropError(null);
      setSessionReferenceLoadingId(session.run_id);
      void loadConversationReferenceSnapshot({
            runId: session.run_id,
            title: label,
          })
        .then((content) => {
          setAttachments((previous) => [
            ...previous.filter((attachment) => !(
              attachment.kind === 'quote'
              && attachment.sourceRunId === session.run_id
            )),
            {
              id: `conversation-${session.run_id}-${uid()}`,
              kind: 'quote',
              name: `对话：${label}`,
              content,
              sourceRunId: session.run_id,
              sourceTitle: label,
            },
          ]);
          textareaRef.current?.focus();
        })
        .catch((error) => {
          setAttachmentDropError(
            error instanceof Error ? error.message : '读取关联对话失败',
          );
        })
        .finally(() => setSessionReferenceLoadingId(null));
    },
    [inputValue, setInputValue],
  );

  const insertProjectFile = useCallback(
    (path: string) => {
      setAttachmentDropError(null);
      if (!addFilePath(path)) return;
      if (fileTriggerStartRef.current !== null) {
        setInputValue(removeComposerPickerTrigger(inputValue, fileTriggerStartRef.current, '@'));
        fileTriggerStartRef.current = null;
      }
      setFileBrowserOpen(false);
      setAgentPickerOpen(false);
      textareaRef.current?.focus();
    },
    [addFilePath, inputValue, setInputValue],
  );

  // ── Derived ─────────────────────────────────────────────────────────────────

  const filteredSlashCommands = useMemo(
    () => filterSlashCommands(skillFilter),
    [skillFilter],
  );
  const slashCommandsVisible = skillTriggerStartRef.current !== null
    && inputValue.slice(0, skillTriggerStartRef.current).trim().length === 0;
  const visibleSlashCommands = slashCommandsVisible ? filteredSlashCommands : [];

  const filteredSkills = skills.filter(
    (s) =>
      !skillFilter ||
      s.label.toLowerCase().includes(skillFilter.toLowerCase()) ||
      s.key.toLowerCase().includes(skillFilter.toLowerCase()),
  );
  const skillOptions = [
    ...visibleSlashCommands.map(command => ({key:`command:${command.id}`,select:()=>runSlashCommand(command)})),
    ...filteredSkills.map(skill => ({key:`skill:${skill.key}`,select:()=>insertSkill(skill)})),
  ];
  const activeSkillIndex = Math.max(0, skillOptions.findIndex(item=>item.key===activeSkillKey));
  const handleSkillPickerKey = (event: React.KeyboardEvent, composing: boolean) => {
    if (!skillPickerOpen || composing) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (skillOptions.length) {
        const next = (activeSkillIndex + (event.key === 'ArrowDown' ? 1 : -1) + skillOptions.length) % skillOptions.length;
        setActiveSkillKey(skillOptions[next].key);
      }
      return true;
    }
    if (shouldSubmitChatOnEnter(event.nativeEvent, composing)) {
      event.preventDefault();
      skillOptions[activeSkillIndex]?.select();
      return true;
    }
    return false;
  };
  const filteredSessions = taskConversationSessions(sessions).filter(
    (s) =>
      s.run_id !== currentRunId
      && (
        !sessionFilter
        || (s.title || '').toLowerCase().includes(sessionFilter.toLowerCase())
        || s.run_id.toLowerCase().includes(sessionFilter.toLowerCase())
      ),
  );
  const normalizedNoteFilter = noteFilter.trim().toLowerCase();
  const filteredWorkspaceNotes = workspaceNotes.filter((note) => (
    !normalizedNoteFilter
    || note.name.toLowerCase().includes(normalizedNoteFilter)
    || note.path.toLowerCase().includes(normalizedNoteFilter)
    || note.preview.toLowerCase().includes(normalizedNoteFilter)
  ));
  const filteredWorkflowAgents = workflowAgents.filter((step) => {
    const haystack = `${step.agentName} ${step.label ?? ''}`.toLowerCase();
    return !agentFilter || haystack.includes(agentFilter.toLowerCase());
  });
  const showWorkflowAgentPicker = isFlowRefining && workflowAgents.length > 0;

  useEffect(() => {
    if (!onMentionAgentChange || showWorkflowAgentPicker) return;
    const hit = parseInputAgentMention(inputValue, mentionableAgents);
    onMentionAgentChange(hit?.agentId ?? null);
  }, [inputValue, mentionableAgents, onMentionAgentChange, showWorkflowAgentPicker]);
  const filteredMentionableAgents = mentionableAgents.filter((agent) => {
    const haystack = agent.name.toLowerCase();
    return !agentFilter || haystack.includes(agentFilter.toLowerCase());
  });
  const activeAgentPickerItems = showWorkflowAgentPicker
    ? filteredWorkflowAgents
    : filteredMentionableAgents;
  const allFilePaths = flattenFileTree(fileArtifactsAvailable ? searchedFiles : workspaceFiles);
  const filteredFiles = allFilePaths.filter(
    (p) => !fileFilter || p.toLowerCase().includes(fileFilter.toLowerCase()),
  );

  const hasComposerContent = (
    inputValue.trim().length > 0
    || attachments.length > 0
    || composerAnnotations.length > 0
    || Boolean(composerScratchContext)
  );
  const draftReadable = !isComposerDraftUnread(currentRunId);
  const canSend = draftReadable && !submitting && !unresolvedAttachments && runtimeSendAvailable && (hasComposerContent || runtimeSendPending);
  const sendLabel = runtimeSendPending ? '核对继续回执' : runtimeContinuation ? '继续任务'
    : isRunning && isPlainLlmChat ? (language === 'zh' ? '加入队列' : 'Add to queue') : t('Send');
  const canSteer = draftReadable && !submitting && (runtimeSteerPending && !runtimeContinuation
    || !unresolvedAttachments && (runtimeSteerPending || runtimeSteerAvailable && (hasComposerContent || steerablePromptCount > 0)));
  const [stopPending, setStopPending] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const [continueError, setContinueError] = useState<string | null>(null);
  const continueLabel = queuedPromptCount > 0
    ? (language === 'zh' ? '发送下一条' : 'Send next') : t('Continue');
  const continueAttemptRef = useRef<symbol | null>(null);
  const stopAttemptRef = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    stopAttemptRef.current = null;
    continueAttemptRef.current = null;
    setStopPending(false);
    setStopError(null);
    setContinueError(null);
    return () => { stopAttemptRef.current = null; continueAttemptRef.current = null; };
  }, [currentRunId]);
  useEffect(() => {
    if (!isRunning && !stopExecutionActive) {
      stopAttemptRef.current = null;
      setStopPending(false);
      setStopError(null);
    }
  }, [isRunning, stopExecutionActive]);
  const requestStop = async () => {
    if (!onStopRun || stopAttemptRef.current !== null) return;
    const attempt = Symbol('stop');
    stopAttemptRef.current = attempt;
    setStopError(null);
    setStopPending(true);
    try {
      const accepted = await onStopRun();
      if (stopAttemptRef.current !== attempt) return;
      if (accepted === false) {
        stopAttemptRef.current = null;
        setStopPending(false);
      }
      // Sending the command is not an execution fact. Keep waiting for the
      // existing runtime projection to report that execution is no longer active.
    } catch (error) {
      if (stopAttemptRef.current !== attempt) return;
      stopAttemptRef.current = null;
      setStopPending(false);
      setStopError(`${language === 'zh' ? '停止请求失败' : 'Stop request failed'}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const plainChatControl = resolvePlainChatControl({
    isRunning: isRunning || stopExecutionActive,
    isPlainLlmChat,
    stopPending,
    awaitingContinue,
    canContinue: Boolean(onContinueRun),
  });
  const requestContinue = async () => {
    if (!onContinueRun || continueAttemptRef.current) return;
    const attempt = Symbol('continue');
    continueAttemptRef.current = attempt;
    setContinueError(null);
    try {
      await onContinueRun();
    } catch (error) {
      if (continueAttemptRef.current === attempt) {
        setContinueError(`${continueLabel}失败：${error instanceof Error ? error.message : String(error)}`);
      }
    } finally {
      if (continueAttemptRef.current === attempt) continueAttemptRef.current = null;
    }
  };
  const effectivePermission = workflowPermissionMode ?? permissionMode;
  const currentPermission = PERMISSION_MODES.find((m) => m.id === effectivePermission) ?? PERMISSION_MODES[0];
  const taskPermission = taskPermissionMode === undefined ? undefined : taskCommandExecution === 'confirm_each_call' ? {
    label: '命令需确认', hint: `本次命令逐条确认，可产生文件或外部资源变更；${{
      auto_edit: '文件工具修改也需确认', read_only: '文件工具只读', unknown: '原任务未记录文件工具权限',
    }[taskPermissionMode]}，不改变全局权限。`,
  } : {
    read_only: { label: '本次只读', hint: '本次可读取项目和使用绑定技能；不修改文件或执行命令。' },
    auto_edit: { label: '修改需确认', hint: '本次可修改文件，每次操作前单独确认；不执行命令，不改变全局权限。' },
    unknown: { label: '权限未记录', hint: '原任务未保留权限信息，不能用当前全局配置推断。' },
  }[taskPermissionMode];
  const permissionLocked = Boolean(taskPermission) || workflowPermissionMode !== undefined;
  const permissionLabel = taskPermission?.label ?? (workflowPermissionMode ? workflowPermissionLabel(workflowPermissionMode) : currentPermission.label);
  const hybridNotice = hybridRejectionNotice(shellSessionStatus, language === 'zh' ? 'zh' : 'en');
  const showHybridNotice =
    hybridNotice && dismissedNoticeKey !== (shellSessionStatus ?? '');
  const isPoolQueued = shellSessionStatus === 'queued_pool';
  const poolBlockers = useMemo((): ShellPoolBlocker[] => {
    const fromBackend = shellPoolBlockers.filter(
      (item) => item.runId.trim().length > 0 && item.runId !== currentRunId,
    );
    if (fromBackend.length > 0) return fromBackend;
    return shellPoolBlockerRunIds
      .filter((runId) => runId.trim().length > 0 && runId !== currentRunId)
      .map((runId) => ({
        runId,
        title: resolveSessionTitle(runId, sessions),
        agentName: '',
      }));
  }, [shellPoolBlockers, shellPoolBlockerRunIds, currentRunId, sessions]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      const isComposing =
        compositionActiveRef.current || e.nativeEvent.isComposing || isImeEnter(e.nativeEvent);
      if (isComposing) return;
      if (e.key === 'Escape') {
        skillTriggerStartRef.current = null;
        sessionTriggerStartRef.current = null;
        setSkillPickerOpen(false);
        setSessionPickerOpen(false);
        setNotePickerOpen(false);
        setAgentPickerOpen(false);
        setFileBrowserOpen(false);
        return;
      }

      if (handleSkillPickerKey(e, isComposing)) return;
      if (
        sessionPickerOpen &&
        filteredSessions.length > 0 &&
        shouldSubmitChatOnEnter(e.nativeEvent, isComposing)
      ) {
        e.preventDefault();
        insertSession(filteredSessions[0]);
        return;
      }

      if (
        agentPickerOpen
        && (activeAgentPickerItems.length > 0 || (fileArtifactsAvailable && searchedFiles.length > 0))
        && shouldSubmitChatOnEnter(e.nativeEvent, isComposing)
      ) {
        e.preventDefault();
        if (showWorkflowAgentPicker && filteredWorkflowAgents.length > 0) {
          insertWorkflowAgent(filteredWorkflowAgents[0]);
        } else if (!showWorkflowAgentPicker && filteredMentionableAgents.length > 0) {
          insertMentionAgent(filteredMentionableAgents[0].name);
        } else {
          insertProjectFile(searchedFiles[0].path);
        }
        return;
      }

      // 2.1.1: Enter queues; Cmd/Ctrl+Enter steers. Keep the previous S
      // shortcut as an alias, using the same capability and receipt path.
      if (
        (e.key === 'Enter' || e.key.toLowerCase() === 's')
        && (e.ctrlKey || e.metaKey)
        && !e.shiftKey
        && !e.altKey
      ) {
        if (!runtimeSendPending && isPlainLlmChat && (runtimeSteerPending || isRunning || (!runtimeSendAvailable && runtimeSteerAvailable))) {
          e.preventDefault();
          // Keep capability rejection in the send owner so keyboard attempts
          // retain the draft and explain why nothing was sent.
          void handleSend('steer');
          return;
        }
        if (e.key.toLowerCase() === 's') return;
        e.preventDefault();
        if (canSend) handleSend();
        return;
      }

      // Fixed G2 expanded editor: plain Enter inserts a newline; the send
      // button or Cmd/Ctrl+Enter submits the draft.
      if (
        composerExpanded
        && e.key === 'Enter'
        && !e.shiftKey
        && !e.metaKey
        && !e.ctrlKey
      ) return;

      if (!shouldSubmitChatOnEnter(e.nativeEvent, isComposing)) return;

      e.preventDefault();
      if (canSend) {
        handleSend();
      }
    },
    [
      canSend,
      runtimeSendAvailable,
      runtimeSendPending,
      runtimeSteerAvailable,
      composerExpanded,
      isPlainLlmChat,
      isRunning,
      queuedPromptCount,
      filteredSessions,
      filteredSkills,
      visibleSlashCommands,
      handleSend,
      insertSession,
      insertSkill,
      runSlashCommand,
      sessionPickerOpen,
      agentPickerOpen,
      filteredMentionableAgents,
      filteredWorkflowAgents,
      activeAgentPickerItems,
      fileArtifactsAvailable,
      searchedFiles,
      insertMentionAgent,
      insertWorkflowAgent,
      insertProjectFile,
      showWorkflowAgentPicker,
      skillPickerOpen,
      handleSkillPickerKey,
    ],
  );

  useEffect(() => {
    setDismissedNoticeKey(null);
  }, [shellSessionStatus]);

  // ── Render ──────────────────────────────────────────────────────────────────

  const configurationControls = (
    <>
      {runtimeControls?.expert && !notesMode ? <ExpertDockControl controls={runtimeControls.expert} draft={draftExperts} onOpen={closeComposerTransientSurfaces} /> : null}
      {responseLimitAvailable && !notesMode ? <G2Tooltip content="上限包含标点和引用，不限制成员核查。超限时最多整理一次已有结果，仍超限会保留原文并提示。">
        <G2Select size="sm" className="g2-expert-reply-length" ariaLabel="本次回复篇幅" value={draft.responseMaxChars ?? ''}
          disabled={isRunning || submitting || runtimeSendPending}
          options={[{ value: '', label: '篇幅不限' }, { value: 300, label: '简要 · 300 字符' }, { value: 180, label: '极简 · 180 字符' }]}
          onChange={value => updateComposerDraft(currentRunId, current => ({ ...current,
            responseMaxChars: value === '' ? undefined : Number(value) }))} />
      </G2Tooltip> : null}
      <div className="g2-composer-permission-control" ref={permissionControlRef} onKeyDown={event => {
        if (!permissionMenuOpen || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setPermissionMenuOpen(false);
          permissionControlRef.current?.querySelector<HTMLButtonElement>('.g2-permission-pill')?.focus();
        } else if (event.key === 'Tab') setPermissionMenuOpen(false);
      }}>
        <button
          type="button"
          className="g2-permission-pill"
          data-permission={taskPermissionMode ?? effectivePermission}
          aria-haspopup={permissionLocked ? undefined : 'menu'}
          aria-expanded={!permissionLocked && permissionMenuOpen}
          aria-label={`权限：${permissionLabel}`}
          title={taskPermission?.hint ?? (workflowPermissionMode ? 'SOP 启动时保存的权限；CLI 节点另受其自身权限配置约束。' : `权限：${permissionLabel}`)}
          disabled={permissionLocked}
          onClick={() => {
            const nextOpen = !permissionMenuOpen;
            closeComposerTransientSurfaces();
            setPermissionMenuOpen(nextOpen);
          }}
        >
          <YunbaoIcon name={taskPermission ? 'shield_check' : resolveYunbaoIconName(currentPermission.icon)} role="control" />
          <span className="g2-permission-pill-label">{permissionLabel}</span>
        </button>

        {permissionMenuOpen && !permissionLocked ? createPortal(
          <G2Menu className="g2-permission-dropdown" ref={permissionMenuRef}>
            {PERMISSION_MODES.map((mode) => (
              <button
                key={mode.id}
                type="button"
                role="menuitemradio"
                aria-checked={mode.id === currentPermission.id}
                className="g2-permission-row"
                data-selected={mode.id === currentPermission.id ? 'true' : undefined}
                onClick={() => {
                  onPermissionModeChange(mode.id);
                  setPermissionMenuOpen(false);
                  permissionControlRef.current?.querySelector<HTMLButtonElement>('.g2-permission-pill')?.focus();
                }}
              >
                <span className="g2-permission-check" aria-hidden>
                  {mode.id === currentPermission.id ? (
                    <YunbaoIcon name="check" role="metadata" />
                  ) : null}
                </span>
                <span className="g2-permission-info">
                  <span className="g2-permission-name" data-permission={mode.id}>{mode.label}</span>
                  <span className="g2-permission-description">{mode.description}</span>
                </span>
              </button>
            ))}
          </G2Menu>, document.body,
        ) : null}
      </div>
    </>
  );

  const inputPlaceholder = goalModeArmed
    ? '让智能体完成什么目标？'
    : runtimeSendPending ? '核对原继续回执 · 当前草稿不会重新发送'
    : runtimeContinuation && runtimeSendAvailable ? '填写本次继续或修改的要求，沿用原任务配置'
    : !runtimeSendAvailable
    ? language === 'zh'
      ? runtimeSteerAvailable ? '补充给原协调者 · ⌘/Ctrl+Enter' : '暂不能发送，草稿会保留'
      : runtimeSteerAvailable ? 'Supplement the original coordinator · Cmd/Ctrl+Enter' : 'Sending unavailable; your draft is retained'
    : isRunning && isPlainLlmChat && runtimeDeliveryPhase === 'settling'
    ? language === 'zh' ? '正在同步结果；新输入会加入队列' : 'Syncing results; new input will be queued'
    : isRunning && isPlainLlmChat
    ? language === 'zh'
      ? runtimeSteerAvailable ? '输入会加入队列 · ⌘/Ctrl+Enter 补充当前回合' : '输入会加入队列，当前任务结束后发送'
      : runtimeSteerAvailable ? 'Enter to queue · Cmd/Ctrl+Enter to supplement this turn' : 'Input is queued until the current task finishes'
    : isFlowRefining
    ? t('@Agent your feedback (Hybrid) — auto-continues downstream; Stop to pause')
    : notesMode
    ? (language === 'zh' ? '和云宝一起写…' : 'Write with Yunbao…')
    : selectedWorkflowId
    ? t('Describe what you want this workflow to do...')
    : t('Ask @Agent or describe your workflow...');

  return (
    <div
      ref={containerRef}
      className={`yunbao-composer-card ${
        composerExpanded ? 'is-expanded' : ''
      } ${
        isDragging ? 'composer-surface--drop-active' : ''
      }`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {showScheduledTasks ? (
        <ScheduledTasksBar
          open={scheduledTasksOpen}
          onOpenChange={setScheduledTasksOpen}
          language={language === 'zh' ? 'zh' : 'en'}
          workspacePath={scheduledWorkspacePath}
          agentId={scheduledAgentId}
        />
      ) : null}
      {/* 语音触发提示（桌宠未运行等）——避免点麦克风毫无反应 */}
      {/* 批次D·Obsidian「入」：个人知识库搜索浮层（搜→选→内容引用注入输入框） */}
      {kbSearchOpen && (
        <ComposerPickerMenu
          className="yunbao-kb-picker"
          title="个人知识库"
          headerExtra={(
            <div className="yunbao-kb-picker__search">
              <Input
                data-input-owner="g2-knowledge-base-search"
                autoFocus
                size="sm"
                value={kbQuery}
                onChange={(e) => setKbQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    if (isImeEnter(e.nativeEvent)) return;
                    e.preventDefault();
                    void runKbSearch();
                  } else if (e.key === 'Escape') {
                    setKbSearchOpen(false);
                  }
                }}
                placeholder="搜 Obsidian 笔记…"
                className="composer-picker-filter"
              />
              <Button
                size="sm"
                onClick={() => void runKbSearch()}
                disabled={kbLoading || !kbQuery.trim()}
              >
                {kbLoading ? '…' : '搜索'}
              </Button>
            </div>
          )}
        >
          {kbError ? <ComposerPickerState className="is-error">{kbError}</ComposerPickerState> : null}
          {kbResults && (
            <>
              {kbResults.length === 0 ? (
                <ComposerPickerState>
                  没有命中——换个词试试；若 Obsidian 未运行请先打开它。
                </ComposerPickerState>
              ) : (
                kbResults.map((r) => (
                  <ComposerPickerItem
                    key={r}
                    onClick={() => void pickKbNote(r)}
                    title={r}
                  >
                    <ComposerPickerName>{r.split('/').filter(Boolean).pop() ?? r}</ComposerPickerName>
                    <ComposerPickerDescription>{r}</ComposerPickerDescription>
                  </ComposerPickerItem>
                ))
              )}
            </>
          )}
        </ComposerPickerMenu>
      )}
      {voice.hint && !voice.listening && (
        <G2TooltipBubble className="g2-composer-voice-hint g2-popover-in-up">
          {voice.hint}
        </G2TooltipBubble>
      )}

      {/* 语音输入：全屏 Apple Intelligence 光晕 + 实时字幕（对标桌宠 IntelligenceOverlay + 字幕条） */}
      {/* Image#178 根因：光环/聆听胶囊原地渲染时，祖先链的 transform/过渡把 fixed 劫持成
          「相对聊天列」定位——左边（侧栏区）永远照不到。createPortal 钉到 body = 真视口级四面呼吸。 */}
      {voice.listening && createPortal(
        <>
          <div className="yunbao-voice-glow g2-composer-voice-glow" aria-hidden />
          <G2Toast
            className="g2-composer-voice-toast"
            title={voice.transcript || t('Listening…')}
            dismissLabel={t('Stop dictation')}
            onDismiss={voice.stop}
          />
        </>,
        document.body,
      )}
      {showHybridNotice ? (
        <Banner variant="warning" className="g2-composer-hybrid-notice">
          <span className="g2-composer-hybrid-copy">{hybridNotice}</span>
          <IconButton
            size="sm"
            label={language === 'zh' ? '关闭提示' : 'Dismiss notice'}
            onClick={() => {
              setDismissedNoticeKey(shellSessionStatus ?? '');
              onDismissHybridNotice?.();
            }}
          >
            <YunbaoIcon name="close" role="control" />
          </IconButton>
        </Banner>
      ) : null}
      {isPoolQueued ? (
        <Banner
          variant="info"
          className="g2-composer-pool-notice"
          icon={<YunbaoIcon name="progress_activity" role="metadata" spin />}
        >
          <span className="g2-composer-pool-copy">
            <strong>
              {language === 'zh' ? 'Hybrid shell 排队中' : 'Waiting for Hybrid shell'}
            </strong>
            {poolBlockers.length > 0 ? (
              <span className="g2-composer-pool-section">
                <span className="g2-composer-pool-label">
                  {language === 'zh' ? '等待以下会话释放 shell' : 'Waiting for these sessions'}
                </span>
                <span className="g2-composer-pool-list" role="list">
                  {poolBlockers.map((blocker) => {
                    const title =
                      blocker.title?.trim()
                      || resolveSessionTitle(blocker.runId, sessions);
                    const agentName = blocker.agentName?.trim() ?? '';
                    const logoSrc = agentName ? resolveAgentLogo?.(agentName) : undefined;
                    return (
                      <span
                        key={blocker.runId}
                        className="g2-composer-pool-row"
                        role="listitem"
                      >
                        <ProviderMark
                          src={logoSrc}
                          alt={agentName || title}
                          className="g2-composer-pool-avatar"
                        />
                        <span className="g2-composer-pool-row-copy">
                          <span className="g2-composer-pool-title" title={title}>
                            {title}
                          </span>
                          {agentName ? (
                            <span className="g2-composer-pool-agent" title={agentName}>
                              {agentName}
                            </span>
                          ) : null}
                        </span>
                      </span>
                    );
                  })}
                </span>
              </span>
            ) : (
              <span>
                {language === 'zh'
                  ? 'Shell 槽位已满，等待其他会话释放…'
                  : 'Shell pool is full; waiting for a slot…'}
              </span>
            )}
            {shellPoolQueuePosition > 0 ? (
              <span className="g2-composer-pool-position">
                {language === 'zh'
                  ? `全局队列第 ${shellPoolQueuePosition} 位${
                      shellPoolQueueDepth > 0 ? `（共 ${shellPoolQueueDepth} 条）` : ''
                    }`
                  : `Queue position ${shellPoolQueuePosition}${
                      shellPoolQueueDepth > 0 ? ` of ${shellPoolQueueDepth}` : ''
                    } globally`}
              </span>
            ) : null}
          </span>
        </Banner>
      ) : null}
      {/* Hidden native file input */}
      <input
        data-input-owner="g2-composer-file-picker"
        ref={fileInputRef}
        type="file"
        multiple
        className="g2-composer-file-input"
        onChange={handleLocalFileChange}
      />

      {/* Product/Data contexts are projected once; ChatInputBar only hosts them. */}
      <ComposerProductContext
        annotations={composerAnnotations}
        annotationsOpen={composerAnnotationsOpen}
        annotationsBusy={composerAnnotationsBusy}
        onChangeAnnotation={onChangeComposerAnnotation}
        onToggleAnnotations={onToggleComposerAnnotations}
        onRemoveAnnotation={onRemoveComposerAnnotation}
        onSaveAnnotation={onSaveComposerAnnotation}
        onClearAnnotations={onClearComposerAnnotations}
        scratchContext={composerScratchContext}
        scratchOpen={composerScratchOpen}
        onToggleScratch={onToggleComposerScratch}
        onClearScratch={onClearComposerScratch}
      />

      {boundMethods.length > 0 && <div className="g2-composer-expert-methods" role="group"
        aria-label={language === 'zh' ? '专家方法' : 'Expert methods'}>
        {boundMethods.map(skill => {
          const selected = selectedMethods.includes(skill.key);
          const ambiguous = boundMethods.some(other => other.key !== skill.key && other.label === skill.label);
          const owners = draftExperts.roles.filter(role => role?.skills?.includes(skill.key)).map(role => role?.name);
          return <Button key={skill.key} size="sm" variant="ghost"
            data-selected={selected ? 'true' : undefined}
            disabled={selected || submitting || expertControls?.busy || Boolean(expertControls?.disabledReason)}
            title={[owners.join('、'), skill.desc, skill.key].filter(Boolean).join('\n')} onClick={() => {
              // Keep leading blockquotes, indented evidence and fences out of invocation parsing.
              setInputValue(value => `/skill:${skill.key}${value ? '\n' : ' '}${value}`);
              textareaRef.current?.focus();
            }}>
            <YunbaoIcon name={selected ? 'check' : 'add'} role="metadata" />
            {language === 'zh' ? selected ? '已选用' : '使用' : selected ? 'Selected ' : 'Use '}{skill.label}
            {ambiguous ? <span className="g2-expert-muted"> · {skill.key}</span> : null}
          </Button>;
        })}
      </div>}

      {selectedWorkflowId ? (
        <div className="g2-composer-workflow-row">
          <span className="g2-composer-context-chip g2-composer-workflow-chip">
            <YunbaoIcon name="fork_right" role="metadata" />
            <span className="g2-composer-context-chip__label" title={selectedWorkflowName || selectedWorkflowId}>
              {selectedWorkflowName || selectedWorkflowId}
            </span>
            <button
              type="button"
              onClick={onClearSelectedWorkflow}
              className="g2-composer-context-chip__remove"
              aria-label={t('Remove workflow')}
            >
              <YunbaoIcon name="close" role="metadata" />
            </button>
          </span>
        </div>
      ) : null}

      {/* Attachment chips */}
      {submitting ? <span className="sr-only" role="status">正在提交，草稿保留至发送接口确认。</span> : null}
      {draftPersistenceError ? <Banner variant="warning">
        {draftPersistenceError} <Button size="sm" variant="ghost" onClick={() => retryComposerDraftPersistence(currentRunId)}>重试</Button>
      </Banner> : null}
      {editNotice ? (
        <div className="g2-composer-drop-error-host">
          <Banner>{editNotice}</Banner>
        </div>
      ) : null}
      {attachments.length > 0 && (
        <div className="g2-composer-attachment-list">
          {attachments.map((att, index) => (
            <AttachmentChip key={att.id} att={att} onRemove={removeAttachment}
              ordinal={attachmentOrdinals[index]} />
          ))}
        </div>
      )}

      {/* Drop overlay hint */}
      {isDragging && <ComposerDropIndicator label={t('Drop to attach')} />}
      {importingAttachments ? <div className="g2-composer-drop-error-host" role="status">
        <Banner variant="info" className="g2-composer-drop-error">
          {language === 'zh' ? '正在导入附件…' : 'Importing attachments…'}
        </Banner>
      </div> : null}

      {attachmentDropError || stopError || continueError || failedImports.length ? (
        <div className="g2-composer-drop-error-host" role="alert">
          <Banner variant="danger" className="g2-composer-drop-error">
            {stopError ?? continueError ?? attachmentDropError ?? failedImports.join('；')}
          </Banner>
        </div>
      ) : null}

      {/* Fixed G2 Composer input row: the textarea owns a dedicated cin-wrap;
          the toolbar below is an independent flex surface. */}
      <div ref={composerInputWrapRef} className="yunbao-composer-input-wrap" data-composer-run-id={currentRunId}>
        <div className="yunbao-composer-input-row">
          {goalModeArmed ? (
            <span className="wm-pill" data-work-mode="goal">
              <G2IconGlyph name="target" size={14} aria-hidden />
              <span>目标</span>
              <button
                type="button"
                className="wm-x"
                aria-label="退出目标模式"
                onClick={() => {
                  setGoalModeArmed(false);
                  window.requestAnimationFrame(() => textareaRef.current?.focus());
                }}
              >
                <G2IconGlyph name="close" size={14} aria-hidden />
              </button>
            </span>
          ) : null}
          {/* Textarea */}
          <div className="yunbao-composer-input-sizer" data-value={inputValue || inputPlaceholder}>
          <textarea
            data-textarea-owner="g2-chat-composer"
            ref={textareaRef}
            data-testid="chat-input"
            role={skillPickerOpen ? 'combobox' : undefined}
            aria-expanded={skillPickerOpen || undefined}
            aria-controls={skillPickerOpen ? skillPickerId : undefined}
            aria-activedescendant={skillPickerOpen && skillOptions.length ? `${skillPickerId}-${activeSkillIndex}` : undefined}
            value={inputValue}
            onChange={handleInputChange}
            onCompositionStart={() => {
              compositionActiveRef.current = true;
            }}
            onCompositionEnd={() => {
              compositionActiveRef.current = false;
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            className="yunbao-composer-input"
            placeholder={inputPlaceholder}
            rows={1}
          />
          </div>
          {canPreviewDraft ? (
            <Button variant="ghost" size="sm" data-testid="composer-preview-draft"
              onClick={(event) => {
                // WebKit does not always focus a button after a pointer click.
                // Give the shared Dialog the actual return target before opening.
                event.currentTarget.focus({ preventScroll: true });
                closeComposerTransientSurfaces();
                setPreviewRunId(currentRunId);
              }}>
              {language === 'zh' ? '查看原文' : 'View draft text'}
            </Button>
          ) : null}
          {composerExpanded || composerGrown ? (
            <button
              type="button"
              data-testid="composer-expand-toggle"
              className="g2-composer-expand-toggle"
              aria-label={composerExpanded ? '收起编辑器' : '展开编辑器'}
              title={composerExpanded ? '收起编辑器' : '展开编辑器'}
              onClick={() => {
                setComposerExpanded((expanded) => !expanded);
                window.requestAnimationFrame(() => textareaRef.current?.focus());
              }}
            >
              <YunbaoIcon
                name={composerExpanded ? 'fullscreen_exit' : 'fullscreen'}
                role="metadata"
              />
            </button>
          ) : null}
        </div>
      </div>
      {previewRunId === currentRunId && canPreviewDraft ? (
        <Dialog title={language === 'zh' ? '草稿原文' : 'Draft text'} size="lg"
          purpose="composer-draft-text" onClose={() => setPreviewRunId(null)}
          initialFocus=".composer-draft-text"
          footer={<span className="g2-chat-type-meta"><Kbd keys={['Esc']} /> {language === 'zh' ? '关闭' : 'Close'}</span>}>
          <pre className="composer-draft-text" tabIndex={0}>{inputValue}</pre>
        </Dialog>
      ) : null}

      {draft.teamSubmission && (draft.teamSubmission.state !== 'accepted'
        || draft.teamSubmission.accepted?.runId !== currentRunId) ? <div className="g2-team-task-status" role="status">
        <p>{draft.teamSubmission.state === 'submitting' ? '正在等待任务接受回执；尚未清空草稿。'
          : draft.teamSubmission.state === 'unknown' ? '提交结果尚未确认；核对原任务，不重复发送。'
            : '任务已接受 · 未发送的补充已保留。'}</p>
        {draft.teamSubmission.state === 'unknown' ? <Button size="sm" variant="secondary" onClick={runtimeControls?.expert?.onCheckTeamSubmission}>核对提交</Button> : null}
        {draft.teamSubmission.state === 'accepted' && draft.teamSubmission.accepted?.runId !== currentRunId ? <Button size="sm" variant="ghost" onClick={runtimeControls?.expert?.onOpenTeamTask}>打开已接受的任务</Button> : null}
      </div> : null}
      <div className="yunbao-composer-toolbar">
        <div className="yunbao-composer-toolbar-left">
        {/* + Attach button */}
        <div className="g2-composer-attach">
          <IconButton
            size="md"
            label={t('Attach')}
            ref={attachButtonRef}
            onClick={() => {
              const nextOpen = !attachMenuOpen;
              closeComposerTransientSurfaces();
              skillTriggerStartRef.current = null;
              sessionTriggerStartRef.current = null;
              setAttachMenuOpen(nextOpen);
            }}
            className={attachMenuOpen ? 'is-open' : ''}
            title={t('Attach')}
          >
            <YunbaoIcon name="add" role="control" />
          </IconButton>

          {attachMenuOpen && composerInputWrapRef.current ? createPortal(
            <>{notesMode ? (
            /* 笔记模式（#56，Image#98 ima 式）：本地文件 / 个人知识库 / 笔记 三项简洁菜单 */
            <G2Menu
              ref={attachMenuRef}
              className="g2-composer-add-menu"
              onKeyDown={handleAttachMenuKeyDown}
            >
              <ComposerAddMenuRow
                icon="attachment"
                name={addMenuCopy.localFile.name}
                description={addMenuCopy.localFile.description}
                onClick={() => {
                  setAttachMenuOpen(false);
                  fileInputRef.current?.click();
                }}
              />
              <ComposerAddMenuRow
                icon="lightbulb"
                name={addMenuCopy.knowledgeBase.name}
                description={addMenuCopy.knowledgeBase.description}
                onClick={() => {
                  closeComposerTransientSurfaces();
                  setKbSearchOpen(true);
                  setKbQuery('');
                  setKbResults(null);
                  setKbError(null);
                }}
              />
              <ComposerAddMenuRow
                icon="edit"
                name={addMenuCopy.note.name}
                description={addMenuCopy.note.description}
                onClick={openWorkspaceNotePicker}
              />
              {onRewindFiles ? (
                <ComposerAddMenuRow
                  icon="undo"
                  name={addMenuCopy.rewind.name}
                  description={addMenuCopy.rewind.description}
                  disabled={isRunning || !fileArtifactsAvailable}
                  data-runtime-capability-unavailable={fileArtifactsAvailable
                    ? undefined
                    : 'fileArtifacts'}
                  onClick={() => {
                    setAttachMenuOpen(false);
                    if (fileArtifactsAvailable) onRewindFiles();
                  }}
                />
              ) : null}
              {isPlainLlmChat && showMcpBindingBadge ? (
                <McpBindingBadge
                  mcpServerIds={mcpServerIds}
                  visible
                  variant="menu"
                  onOpenBind={() => {
                    setAttachMenuOpen(false);
                    onOpenMcpSettings?.();
                  }}
                />
              ) : null}
              {isPlainLlmChat && onEnableWorktree && !worktreeActive ? (
                <ComposerAddMenuRow
                  icon="git-fork"
                  name={addMenuCopy.worktree.name}
                  description={addMenuCopy.worktree.description}
                  data-testid="enable-worktree"
                  disabled={isRunning || !fileArtifactsAvailable}
                  data-runtime-capability-unavailable={fileArtifactsAvailable
                    ? undefined
                    : 'fileArtifacts'}
                  onClick={() => {
                    setAttachMenuOpen(false);
                    onEnableWorktree();
                  }}
                />
              ) : null}
              {showScheduledTasks ? (
                <ComposerAddMenuRow
                  icon="calendar-schedule"
                  name={addMenuCopy.scheduled.name}
                  description={addMenuCopy.scheduled.description}
                  data-testid="open-scheduled-tasks"
                  onClick={() => {
                    closeComposerTransientSurfaces();
                    setScheduledTasksOpen(true);
                  }}
                />
              ) : null}
            </G2Menu>
            ) : (
            <G2Menu
              ref={attachMenuRef}
              className="g2-composer-add-menu"
              onKeyDown={handleAttachMenuKeyDown}
            >
              {attachMenuPage === 'main' ? (
                <div className="g2-composer-add-menu-scroll">
                  <ComposerAddMenuRow
                    icon="attachment"
                    name={addMenuCopy.file.name}
                    description={addMenuCopy.file.description}
                    onClick={() => {
                      setAttachMenuOpen(false);
                      fileInputRef.current?.click();
                    }}
                  />
                  <ComposerAddMenuRow
                    icon="target"
                    name={addMenuCopy.target.name}
                    description={addMenuCopy.target.description}
                    active={goalModeArmed}
                    disabled={!isPlainLlmChat || isRunning}
                    onClick={() => {
                      setAttachMenuOpen(false);
                      setGoalModeArmed(true);
                      window.requestAnimationFrame(() => textareaRef.current?.focus());
                    }}
                  />
                  <ComposerAddMenuRow
                    icon="edit"
                    name={addMenuCopy.plan.name}
                    description={addMenuCopy.plan.description}
                    active={effectivePermission === 'plan'}
                    disabled={permissionLocked}
                    onClick={() => {
                      setAttachMenuOpen(false);
                      if (permissionMode !== 'plan') void onSlashCommand?.('plan');
                    }}
                  />
                  <ComposerAddMenuRow
                    icon="node-tree"
                    name={addMenuCopy.workflow.name}
                    description={addMenuCopy.workflow.description}
                    active={workflowActive}
                    disabled={!onOpenWorkflows}
                    onClick={() => {
                      setAttachMenuOpen(false);
                      onOpenWorkflows?.();
                    }}
                  />
                  <G2MenuSeparator />
                  <ComposerAddMenuRow
                    icon="sliders"
                    name={addMenuCopy.more.name}
                    description={addMenuCopy.more.description}
                    onClick={() => setAttachMenuPage('more')}
                  />
                </div>
              ) : (
                <div className="g2-composer-add-menu-scroll">
                  <ComposerAddMenuRow
                    icon="arrow-left"
                    name={addMenuCopy.back.name}
                    description={addMenuCopy.back.description}
                    onClick={() => setAttachMenuPage('main')}
                  />
                  <G2MenuSeparator />
                  <ComposerAddMenuRow
                    icon="cloud"
                    name={addMenuCopy.scenario.name}
                    description={currentScenario.name}
                    data-testid="open-scenario-picker"
                    onClick={() => {
                      closeComposerTransientSurfaces();
                      setScenarioMenuOpen(true);
                    }}
                  />
                  <ComposerAddMenuRow
                    icon="file-plus"
                    name={addMenuCopy.projectFile.name}
                    description={addMenuCopy.projectFile.description}
                    onClick={() => {
                      closeComposerTransientSurfaces();
                      fileTriggerStartRef.current = null;
                      setFileBrowserOpen(true);
                      setFileFilter('');
                    }}
                  />
                  <ComposerAddMenuRow
                    icon="link"
                    name={addMenuCopy.session.name}
                    description={addMenuCopy.session.description}
                    onClick={() => {
                      closeComposerTransientSurfaces();
                      sessionTriggerStartRef.current = null;
                      setSessionPickerOpen(true);
                      setSessionFilter('');
                    }}
                  />
                  <ComposerAddMenuRow
                    icon="bolt"
                    name={addMenuCopy.skill.name}
                    description={addMenuCopy.skill.description}
                    onClick={() => {
                      closeComposerTransientSurfaces();
                      skillTriggerStartRef.current = null;
                      setSkillPickerOpen(true);
                      setSkillFilter('');
                    }}
                  />
                  <ComposerAddMenuRow
                    icon="edit"
                    name={addMenuCopy.note.name}
                    description={addMenuCopy.note.description}
                    onClick={openWorkspaceNotePicker}
                  />
                  {onRewindFiles ? (
                    <ComposerAddMenuRow
                      icon="undo"
                      name={addMenuCopy.rewind.name}
                      description={addMenuCopy.rewind.description}
                      disabled={isRunning || !fileArtifactsAvailable}
                      data-testid="rewind-files-btn"
                      onClick={() => {
                        setAttachMenuOpen(false);
                        if (fileArtifactsAvailable) onRewindFiles();
                      }}
                    />
                  ) : null}
                  {isPlainLlmChat && showMcpBindingBadge ? (
                    <McpBindingBadge
                      mcpServerIds={mcpServerIds}
                      visible
                      variant="menu"
                      onOpenBind={() => {
                        setAttachMenuOpen(false);
                        onOpenMcpSettings?.();
                      }}
                    />
                  ) : null}
                  {isPlainLlmChat && onEnableWorktree && !worktreeActive ? (
                    <ComposerAddMenuRow
                      icon="git-fork"
                      name={addMenuCopy.worktree.name}
                      description={addMenuCopy.worktree.description}
                      disabled={isRunning || !fileArtifactsAvailable}
                      data-testid="enable-worktree"
                      onClick={() => {
                        setAttachMenuOpen(false);
                        onEnableWorktree();
                      }}
                    />
                  ) : null}
                  {showScheduledTasks ? (
                    <ComposerAddMenuRow
                      icon="calendar-schedule"
                      name={addMenuCopy.scheduled.name}
                      description={addMenuCopy.scheduled.description}
                      data-testid="open-scheduled-tasks"
                      onClick={() => {
                        closeComposerTransientSurfaces();
                        setScheduledTasksOpen(true);
                      }}
                    />
                  ) : null}
                  {canClearConversation && onClearConversation ? (
                    <>
                    {clearPreparation.error ? <p className="task-record-clear-notice" role="alert">{clearPreparation.error}</p> : null}
                    {confirmClearConversation && clearPreparation.confirmation ? <p className="task-record-clear-notice" role="status">
                      同时清除任务记录 {clearPreparation.confirmation.entry_count} 项，其中人工观察 {clearPreparation.confirmation.observation_count} 项，以及已保存的总览、主线／支线和解释历史。与消息、相关评论联合备份；记录变化时需重新确认。博物馆收藏不受影响。
                    </p> : null}
                    <G2MenuItem
                      className="g2-composer-add-menu-row"
                      data-testid="clear-conversation-menu-item"
                      danger={confirmClearConversation}
                      disabled={clearPreparation.busy}
                      onClick={async () => {
                        if (!confirmClearConversation) {
                          const requestId = ++clearPreparationIdRef.current;
                          setClearPreparation({ busy: true, error: null });
                          try {
                            const confirmation = await onPrepareClearConversation?.();
                            if (requestId !== clearPreparationIdRef.current) return;
                            setClearPreparation({ busy: false, error: null, confirmation });
                            setConfirmClearConversation(true);
                          } catch (error) {
                            if (requestId !== clearPreparationIdRef.current) return;
                            setClearPreparation({ busy: false, error: error instanceof Error ? error.message : String(error) });
                          }
                          return;
                        }
                        setConfirmClearConversation(false);
                        setAttachMenuOpen(false);
                        onClearConversation(clearPreparation.confirmation);
                      }}
                    >
                      <span className="g2-composer-add-menu-row-icon" aria-hidden>
                        <YunbaoIcon name="delete_sweep" role="metadata" />
                      </span>
                      <span className="g2-composer-add-menu-row-name">
                        {clearPreparation.busy ? '核对任务记录…' : confirmClearConversation
                          ? addMenuCopy.clearConfirm.name
                          : addMenuCopy.clear.name}
                      </span>
                      <span className="g2-composer-add-menu-row-description">
                        {confirmClearConversation ? addMenuCopy.clearConfirm.description : addMenuCopy.clear.description}
                      </span>
                    </G2MenuItem>
                    </>
                  ) : null}
                </div>
              )}
            </G2Menu>
            )}</>,
            composerInputWrapRef.current,
          ) : null}
        </div>

        {/* 天翼云场景选择器（云宝特性：通用=低调 / 选定场景=天翼云红高亮） */}
        <div className="g2-composer-scenario">
          {notesMode || scenarioId !== 'general' ? (
            <button
            type="button"
            title={`${t('Tianyi Cloud Scenario')}: ${currentScenario.name}`}
            onClick={() => {
              const nextOpen = !scenarioMenuOpen;
              closeComposerTransientSurfaces();
              setScenarioMenuOpen(nextOpen);
            }}
            className="g2-composer-scenario-trigger"
            data-active={scenarioId !== 'general' || undefined}
          >
            <YunbaoIcon name={resolveYunbaoIconName(currentScenario.icon)} role="control" />
            {scenarioId !== 'general' && (
              <span className="g2-composer-scenario-label">{currentScenario.name}</span>
            )}
            </button>
          ) : null}

          {scenarioMenuOpen && notesMode && (
            /* 笔记模式（#56，Image#97 ima 式）：简洁指令列表（内置常用+自定义）+「创建指令」 */
            <G2Menu className="g2-composer-add-menu g2-composer-command-menu">
              {[
                { name: '全文纠错', prompt: '只修正当前笔记中的错别字、语法及标点错误，不改变语义与风格。' },
                { name: '智能续写', prompt: '承接当前笔记的末尾，延续语气和术语，自然地续写下去。' },
                { name: '优化表达', prompt: '帮我润色当前这篇笔记，逻辑更清晰、表达更流畅自然，保持原意。' },
                { name: '总结要点', prompt: '用简洁的要点总结当前这篇笔记的核心内容。' },
              ].map((a) => (
                <G2MenuItem
                  key={a.name}
                  onClick={() => {
                    setInputValue(a.prompt);
                    setScenarioMenuOpen(false);
                  }}
                >
                  {a.name}
                </G2MenuItem>
              ))}
              {noteCmds.map((c, i) => (
                <div key={`${c.name}-${i}`} className="g2-composer-command-row">
                  <G2MenuItem
                    onClick={() => {
                      setInputValue(c.prompt);
                      setScenarioMenuOpen(false);
                    }}
                  >
                    {c.name}
                  </G2MenuItem>
                  <button
                    type="button"
                    onClick={() => saveNoteCmds(noteCmds.filter((_, j) => j !== i))}
                    className="g2-composer-command-delete"
                    aria-label="删除指令"
                  >
                    <YunbaoIcon name="close" role="control" />
                  </button>
                </div>
              ))}
              {cmdCreating ? (
                <div className="g2-composer-command-form">
                  <input
                    data-input-owner="g2-composer-command-name"
                    autoFocus
                    value={cmdName}
                    onChange={(e) => setCmdName(e.target.value)}
                    placeholder="指令名称"
                    className="g2-composer-command-input"
                  />
                  <textarea
                    data-textarea-owner="g2-composer-command-prompt"
                    value={cmdPrompt}
                    onChange={(e) => setCmdPrompt(e.target.value)}
                    placeholder="指令内容（要对云宝说的话）"
                    rows={2}
                    className="g2-composer-command-input is-textarea"
                  />
                  <div className="g2-composer-command-actions">
                    <G2MenuItem
                      onClick={() => { setCmdCreating(false); setCmdName(''); setCmdPrompt(''); }}
                      className="g2-composer-command-action"
                    >
                      取消
                    </G2MenuItem>
                    <G2MenuItem
                      onClick={() => {
                        if (!cmdName.trim() || !cmdPrompt.trim()) return;
                        saveNoteCmds([...noteCmds, { name: cmdName.trim(), prompt: cmdPrompt.trim() }]);
                        setCmdCreating(false);
                        setCmdName('');
                        setCmdPrompt('');
                      }}
                      className="g2-composer-command-action is-primary"
                    >
                      保存
                    </G2MenuItem>
                  </div>
                </div>
              ) : (
                <G2MenuItem
                  onClick={() => setCmdCreating(true)}
                >
                  <YunbaoIcon name="add" role="metadata" />
                  创建指令
                </G2MenuItem>
              )}
            </G2Menu>
          )}
          {scenarioMenuOpen && !notesMode && (
            <G2Menu className="g2-composer-add-menu">
              <div className="g2-composer-menu-section-title">
                {t('Tianyi Cloud Scenario')}
              </div>
              {CTYUN_SCENARIOS.map((s) => (
                <G2MenuItem
                  key={s.id}
                  active={s.id === scenarioId}
                  onClick={() => {
                    setScenarioId(s.id);
                    setStoredScenario(s.id);
                    setScenarioMenuOpen(false);
                  }}
                >
                  <YunbaoIcon
                    name={resolveYunbaoIconName(s.icon)}
                    role="metadata"
                  />
                  <span className="g2-composer-menu-item-label">
                    {s.name}
                  </span>
                  {s.id === scenarioId ? <YunbaoIcon name="check" role="metadata" /> : null}
                </G2MenuItem>
              ))}
            </G2Menu>
          )}
        </div>

        {workspaceControl === undefined ? configurationControls : null}
        </div>

        {/* Right controls */}
        <div className="yunbao-composer-toolbar-right">
          {contextIndicator ? (
            <span data-composer-accessory="context" className="g2-composer-context-accessory">
              {contextIndicator}
            </span>
          ) : null}
          {runtimeControls ? <ComposerRuntimeControls contract={runtimeControls} /> : null}
          {/* Yunbao voice remains an optional extension, but its geometry is
              owned by the same fixed-G2 action primitive. */}
          {voice.supported && plainChatControl === 'send' && (
            <button
              type="button"
              onClick={voice.toggle}
              className={`g2-composer-action is-voice ${voice.listening ? 'is-listening' : ''}`}
              title={voice.listening ? t('Stop dictation') : t('Voice input')}
              aria-label={voice.listening ? t('Stop dictation') : t('Voice input')}
            >
              <YunbaoIcon name="mic" role="control" className={voice.listening ? 'yunbao-icon-breathe' : ''} />
            </button>
          )}

          {/* Fixed G2 keeps run interruption independent from message delivery:
              Stop controls the active turn; Send remains available to queue. */}
          {isPlainLlmChat && (isRunning || runtimeSteerAvailable || runtimeSteerPending) ? (
            <Button
              size="sm"
              variant="ghost"
              data-testid="chat-steer"
              disabled={!canSteer || (plainChatControl === 'stopping')}
              onClick={() => { void handleSend('steer'); }}
              title={runtimeSteerPending
                ? '核对原补充回执，不重新发送；当前草稿不会作为新消息提交。'
                : !runtimeSendAvailable
                ? '向原协调者补充纯文字；不停止成员任务，在原运行时支持的边界送达。回执不明时只核对原请求（⌘/Ctrl+Enter）'
                : runtimeSteerAvailable
                ? '补充正在执行的本轮，沿用本轮专家；在模型／工具边界接收。若本轮结束则按提交时配置排队（⌘/Ctrl+Enter）。主动停止后不会自动恢复。'
                : '当前执行尚不能接收补充；可排队发送，或先停止任务再发送'}
            >
              {runtimeSteerPending ? (language === 'zh' ? '核对补充' : 'Check receipt')
                : language === 'zh' ? '补充本轮' : 'Steer this turn'}
            </Button>
          ) : null}
          {plainChatControl === 'stop' ? (
            <button
              type="button"
              data-testid="chat-stop"
              disabled={!onStopRun}
              onClick={() => { void requestStop(); }}
              className="g2-composer-action is-stop"
              title={onStopRun ? t('Stop') : language === 'zh'
                ? '当前运行时尚未接通停止任务；离开观察不会停止执行。'
                : 'Stopping is not connected for this runtime; leaving observation does not stop execution.'}
              aria-label={t('Stop')}
            >
              <span className="g2-composer-stop-glyph" aria-hidden />
            </button>
          ) : plainChatControl === 'stopping' ? (
            <button
              type="button"
              data-testid="chat-stopping"
              disabled
              className="g2-composer-action is-stop is-stopping"
              title={language === 'zh' ? '正在停止…' : 'Stopping…'}
              aria-label={language === 'zh' ? '正在停止…' : 'Stopping…'}
            >
              <YunbaoIcon name="progress_activity" role="control" spin />
            </button>
          ) : plainChatControl === 'continue' ? (
            <button
              type="button"
              data-testid="chat-continue"
              onClick={() => { void requestContinue(); }}
              className="g2-composer-continue"
              title={continueLabel}
              aria-label={continueLabel}
            >
              {continueLabel}
            </button>
          ) : null}

          <button
            type="button"
            data-testid="chat-send"
            onClick={() => handleSend()}
            disabled={!canSend}
            className={`g2-composer-action is-send ${canSend ? '' : 'is-disabled'}`}
            data-runtime-capability-unavailable={runtimeSendAvailable
              ? undefined
              : isRunning && isPlainLlmChat ? 'queue' : 'composerSend'}
            title={!runtimeSendAvailable
              ? t('Current Runtime does not support this action. Existing data is preserved.')
              : submitting ? (language === 'zh' ? '正在提交，等待接收确认' : 'Submitting, awaiting receipt')
              : runtimeSendPending ? '核对继续回执；只查询原请求，不提交当前草稿。' : sendLabel}
            aria-label={!runtimeSendAvailable
              ? t('Current Runtime does not support this action. Existing data is preserved.')
              : submitting ? (language === 'zh' ? '正在提交，等待接收确认' : 'Submitting, awaiting receipt') : sendLabel}
          >
            <YunbaoIcon name={submitting ? 'progress_activity' : 'arrow_upward'} role="control" spin={submitting} />
          </button>
        </div>
      </div>

      {workspaceControl !== undefined ? <div className="g2-composer-configuration" aria-label={language === 'zh' ? '发送配置' : 'Message settings'}>
        {workspaceControl}
        {configurationControls}
      </div> : null}

      {/* ── Agent picker (@) ── */}
      {agentPickerOpen && (
        <ComposerPickerMenu
          title={showWorkflowAgentPicker ? t('Workflow agents') : t('AI Agents')}
        >
          {showWorkflowAgentPicker ? (
            filteredWorkflowAgents.length === 0 ? (
              <ComposerPickerState>{t('No agents in this workflow')}</ComposerPickerState>
            ) : (
              filteredWorkflowAgents.map((step) => (
                <ComposerPickerItem
                  key={step.nodeId}
                  onClick={() => insertWorkflowAgent(step)}
                >
                  <ComposerPickerName>@{step.label?.trim() || step.agentName}</ComposerPickerName>
                  {step.label && step.label !== step.agentName ? (
                    <ComposerPickerDescription>{step.agentName}</ComposerPickerDescription>
                  ) : null}
                </ComposerPickerItem>
              ))
            )
          ) : filteredMentionableAgents.length === 0 ? (
            <ComposerPickerState>{t('No matching agents')}</ComposerPickerState>
          ) : (
            filteredMentionableAgents.map((agent) => (
              <ComposerPickerItem
                key={agent.id}
                active={agent.id === selectedMentionAgentId}
                onClick={() => insertMentionAgent(agent.name)}
              >
                <ComposerPickerIcon aria-hidden>
                  <ProviderMark
                    src={agent.logo}
                    alt=""
                    size="sm"
                  />
                </ComposerPickerIcon>
                <ComposerPickerName>@{agent.name}</ComposerPickerName>
                {agent.id === selectedMentionAgentId ? (
                  <ComposerPickerDescription>
                    <YunbaoIcon name="check" role="metadata" />
                  </ComposerPickerDescription>
                ) : null}
              </ComposerPickerItem>
            ))
          )}
          {fileArtifactsAvailable ? <>
            <ComposerPickerState>{t('Project Files')}</ComposerPickerState>
            {fileSearchError ? <ComposerPickerState>{fileSearchError}</ComposerPickerState>
              : fileSearchLoading ? <ComposerPickerState>{language === 'zh' ? '正在读取文件…' : 'Loading files…'}</ComposerPickerState>
                : searchedFiles.length === 0 ? <ComposerPickerState>{t('No matches')}</ComposerPickerState>
                : searchedFiles.map(file => <ComposerPickerItem key={`file:${file.path}`} onClick={() => insertProjectFile(file.path)}>
                  <ComposerPickerIcon aria-hidden><YunbaoIcon name="description" role="metadata" /></ComposerPickerIcon>
                  <ComposerPickerName>{file.name}</ComposerPickerName>
                  <ComposerPickerDescription>{file.path}</ComposerPickerDescription>
                </ComposerPickerItem>)}
            {fileSearchTruncated ? <ComposerPickerState>{language === 'zh' ? '结果不完整，请输入更具体的文件名或路径' : 'Partial results — narrow the file name or path'}</ComposerPickerState> : null}
          </> : null}
        </ComposerPickerMenu>
      )}

      {/* ── Built-in commands + skill picker ── */}
      {skillPickerOpen && (
        <ComposerPickerMenu
          variant="slash"
          activeIndex={activeSkillIndex}
          listboxId={skillPickerId}
          title={skillTriggerStartRef.current === null
            ? language === 'zh' ? '云宝技能' : 'Yunbao Skills'
            : t('Skills / Commands')}
          hint={skillTriggerStartRef.current === null
            ? language === 'zh' ? '选择已加载技能' : 'Choose a loaded skill'
            : language === 'zh' ? '搜索命令…' : 'Search commands…'}
          data-testid="slash-command-picker"
          headerExtra={skillTriggerStartRef.current === null ? (
            <Input
              data-input-owner="g2-composer-skill-filter"
              type="text"
              size="sm"
              value={skillFilter}
              role="combobox"
              aria-expanded="true"
              aria-controls={skillPickerId}
              aria-activedescendant={skillOptions.length ? `${skillPickerId}-${activeSkillIndex}` : undefined}
              onChange={(event) => setSkillFilter(event.target.value)}
              onKeyDown={(event) => {
                const composing = event.nativeEvent.isComposing || isImeEnter(event.nativeEvent);
                if (composing) return;
                if (event.key === 'Escape') {
                  setSkillPickerOpen(false);
                  window.requestAnimationFrame(() => textareaRef.current?.focus());
                } else handleSkillPickerKey(event, composing);
              }}
              placeholder={language === 'zh' ? '按名称筛选技能' : 'Filter skills by name'}
              className="composer-picker-filter"
              autoFocus
            />
          ) : undefined}
        >
          <G2Tooltip triggerSelector="[data-picker-description]" content={skillDescription} variant="mention" maxWidth={320}>
          {visibleSlashCommands.length > 0 ? (
            <>
              {visibleSlashCommands.map((command, index) => (
                <ComposerPickerItem
                  key={command.id}
                  id={`${skillPickerId}-${index}`}
                  tabIndex={-1}
                  active={activeSkillIndex === index}
                  onMouseEnter={() => setActiveSkillKey(`command:${command.id}`)}
                  data-picker-description={command.description}
                  data-testid={`slash-cmd-${command.id}`}
                  onClick={() => runSlashCommand(command)}
                >
                  <ComposerPickerName>{command.label}</ComposerPickerName>
                  <ComposerPickerDescription>{command.description}</ComposerPickerDescription>
                </ComposerPickerItem>
              ))}
            </>
          ) : null}
          {filteredSkills.length === 0 && visibleSlashCommands.length === 0 ? (
            <ComposerPickerState>
              {skills.length === 0 ? t('No skills loaded') : t('No matches')}
            </ComposerPickerState>
          ) : (
            filteredSkills.map((skill, index) => (
              <ComposerPickerItem
                key={skill.key}
                id={`${skillPickerId}-${visibleSlashCommands.length + index}`}
                tabIndex={-1}
                active={activeSkillIndex === visibleSlashCommands.length + index}
                onMouseEnter={() => setActiveSkillKey(`skill:${skill.key}`)}
                data-picker-description={skill.desc}
                onClick={() => insertSkill(skill)}
              >
                <ComposerPickerName>{skill.label}</ComposerPickerName>
                {skill.desc ? (
                  <ComposerPickerDescription>{skill.desc}</ComposerPickerDescription>
                ) : null}
              </ComposerPickerItem>
            ))
          )}
          </G2Tooltip>
        </ComposerPickerMenu>
      )}

      {slashNotice ? (
        <G2Toast
          data-testid="slash-command-notice"
          className="g2-composer-slash-toast"
          title={slashNotice}
          dismissLabel={language === 'zh' ? '关闭提示' : 'Dismiss notice'}
          onDismiss={onDismissSlashNotice}
        />
      ) : null}

      {/* ── Session picker popover ── */}
      {sessionPickerOpen && (
        <ComposerPickerMenu
          title={t('Sessions')}
          hint={sessionTriggerStartRef.current === null
            ? language === 'zh' ? '关联历史对话' : 'Reference a previous conversation'
            : undefined}
          headerExtra={sessionTriggerStartRef.current === null ? (
            <Input
              data-input-owner="g2-composer-session-filter"
              type="text"
              size="sm"
              value={sessionFilter}
              onChange={(event) => setSessionFilter(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setSessionPickerOpen(false);
                  window.requestAnimationFrame(() => textareaRef.current?.focus());
                } else if (
                  event.key === 'Enter'
                  && !isImeEnter(event.nativeEvent)
                  && filteredSessions.length > 0
                ) {
                  event.preventDefault();
                  insertSession(filteredSessions[0]);
                }
              }}
              placeholder={language === 'zh' ? '按标题筛选会话' : 'Filter sessions by title'}
              className="composer-picker-filter"
              autoFocus
            />
          ) : undefined}
        >
          {filteredSessions.length === 0 ? (
            <ComposerPickerState>{t('No sessions yet')}</ComposerPickerState>
          ) : (
            filteredSessions.slice(0, 12).map((session) => (
              <ComposerPickerItem
                key={session.run_id}
                disabled={sessionReferenceLoadingId !== null}
                onClick={() => insertSession(session)}
              >
                <ComposerPickerName>{sessionDisplayTitle(session)}</ComposerPickerName>
                {sessionReferenceLoadingId === session.run_id ? (
                  <ComposerPickerIcon aria-hidden>
                    <YunbaoIcon name="progress_activity" role="metadata" spin />
                  </ComposerPickerIcon>
                ) : null}
                <ComposerPickerDescription>
                  {session.started_at ? new Date(session.started_at).toLocaleDateString() : ''}
                  {session.workflow_id ? ` · ${session.workflow_id}` : ''}
                </ComposerPickerDescription>
              </ComposerPickerItem>
            ))
          )}
        </ComposerPickerMenu>
      )}

      {/* Yunbao product notes keep their own storage owner; this picker only
          resolves a selected note to the Composer's immutable context chip. */}
      {notePickerOpen && (
        <ComposerPickerMenu
          title={language === 'zh' ? '云宝笔记' : 'Yunbao Notes'}
          hint={language === 'zh' ? '搜索笔记…' : 'Search notes…'}
          data-testid="workspace-note-picker"
          headerExtra={(
            <Input
              data-input-owner="g2-composer-note-filter"
              type="text"
              size="sm"
              value={noteFilter}
              onChange={(event) => setNoteFilter(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setNotePickerOpen(false);
                  window.requestAnimationFrame(() => textareaRef.current?.focus());
                } else if (
                  event.key === 'Enter'
                  && !isImeEnter(event.nativeEvent)
                  && filteredWorkspaceNotes.length > 0
                ) {
                  event.preventDefault();
                  insertWorkspaceNote(filteredWorkspaceNotes[0]);
                }
              }}
              placeholder={language === 'zh' ? '按名称或路径筛选' : 'Filter by name or path'}
              className="composer-picker-filter"
              autoFocus
            />
          )}
        >
          {notePickerLoading ? (
            <ComposerPickerState>
              {language === 'zh' ? '正在读取云宝笔记库…' : 'Loading Yunbao notes…'}
            </ComposerPickerState>
          ) : notePickerError ? (
            <ComposerPickerState>{notePickerError}</ComposerPickerState>
          ) : filteredWorkspaceNotes.length === 0 ? (
            <ComposerPickerState>
              {workspaceNotes.length === 0
                ? language === 'zh' ? '还没有笔记' : 'No notes yet'
                : language === 'zh' ? '没有匹配的笔记' : 'No matching notes'}
            </ComposerPickerState>
          ) : (
            filteredWorkspaceNotes.slice(0, 30).map((note) => (
              <ComposerPickerItem
                key={note.path}
                disabled={noteReferenceLoadingPath !== null}
                onClick={() => insertWorkspaceNote(note)}
              >
                <ComposerPickerIcon aria-hidden>
                  {noteReferenceLoadingPath === note.path ? (
                    <YunbaoIcon name="progress_activity" role="metadata" spin />
                  ) : (
                    <YunbaoIcon name="edit_note" role="metadata" />
                  )}
                </ComposerPickerIcon>
                <ComposerPickerName>{note.name}</ComposerPickerName>
                <ComposerPickerDescription>{note.path}</ComposerPickerDescription>
              </ComposerPickerItem>
            ))
          )}
        </ComposerPickerMenu>
      )}

      {/* ── Project file browser popover ── */}
      {fileBrowserOpen && (
        <ComposerPickerMenu
          title={t('Project Files')}
          hint={language === 'zh' ? '搜索文件…' : 'Search files…'}
          headerExtra={(
            <Input
              data-input-owner="g2-composer-project-file-filter"
              type="text"
              size="sm"
              value={fileFilter}
              onChange={(e) => setFileFilter(e.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setFileBrowserOpen(false);
                  window.requestAnimationFrame(() => textareaRef.current?.focus());
                } else if (
                  event.key === 'Enter'
                  && !isImeEnter(event.nativeEvent)
                  && filteredFiles.length > 0
                ) {
                  event.preventDefault();
                  insertProjectFile(filteredFiles[0]);
                }
              }}
              placeholder={t('Filter files...')}
              className="composer-picker-filter"
              autoFocus
            />
          )}
        >
          {fileSearchError ? <ComposerPickerState>{fileSearchError}</ComposerPickerState>
          : fileSearchLoading ? <ComposerPickerState>{language === 'zh' ? '正在读取文件…' : 'Loading files…'}</ComposerPickerState>
          : filteredFiles.length === 0 ? (
            <ComposerPickerState>
              {allFilePaths.length === 0 ? t('No workspace files loaded') : t('No matches')}
            </ComposerPickerState>
          ) : (
            filteredFiles.slice(0, 30).map((path) => (
              <ComposerPickerItem key={path} onClick={() => insertProjectFile(path)}>
                <ComposerPickerIcon aria-hidden>
                  <YunbaoIcon
                    name={path.endsWith('/') ? 'folder' : 'description'}
                    role="metadata"
                  />
                </ComposerPickerIcon>
                <ComposerPickerName title={path}>
                  {path.split('/').filter(Boolean).pop() ?? path}
                </ComposerPickerName>
                <ComposerPickerDescription>{path}</ComposerPickerDescription>
              </ComposerPickerItem>
            ))
          )}
          {fileSearchTruncated ? <ComposerPickerState>{language === 'zh' ? '结果不完整，请输入更具体的文件名或路径' : 'Partial results — narrow the file name or path'}</ComposerPickerState> : null}
        </ComposerPickerMenu>
      )}
    </div>
  );
});
